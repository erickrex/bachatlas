// Cut an MP3 excerpt at MPEG frame boundaries, without re-encoding (plan §13).
//
// The source's frames are copied byte for byte. Nothing is decoded or
// re-encoded, so the excerpt's audio is exactly the source's audio between two
// frame boundaries. The only edits are:
// - the source's ID3v2 tag, ID3v1 tag and Xing/Info/VBRI header frame are not
//   copied (the excerpt carries no tags; attribution lives in
//   docs/media-rights.md);
// - the excerpt starts and ends on the frame boundaries nearest to the
//   requested times.
//
// Layer III frames can borrow bits from earlier frames (the bit reservoir).
// When the first copied frame has `main_data_begin > 0`, a decoder cannot
// rebuild that one frame (about 26 ms) and usually outputs silence for it.
// The manifest records the value so a reviewer can choose a lead-in that keeps
// the first beat clear of it.
//
// The cut is deterministic: the same input bytes and times give the same
// output bytes and the same manifest.
//
// Usage:
//   node scripts/cut_excerpt.ts --in <source.mp3> --out <excerpt.mp3> --start <s> --end <s>
//                               [--manifest <file.json>] [--any-length]
// The excerpt must last 60 to 90 seconds (plan §3) unless --any-length is set.
// Prints the manifest as JSON. Exit 1 on an unreadable or unsupported file,
// 2 on a usage error.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256Hex } from './_shared.ts';

export const MIN_EXCERPT_S = 60;
export const MAX_EXCERPT_S = 90;

// ---------------------------------------------------------------------------
// Frame parsing
// ---------------------------------------------------------------------------

/** MPEG audio version: 1, 2 or 2.5. */
type MpegVersion = 1 | 2 | 2.5;

export interface FrameHeader {
  version: MpegVersion;
  sampleRate: number;
  bitrateKbps: number;
  samplesPerFrame: number;
  /** Frame length in bytes, header included. */
  length: number;
  channelMode: number;
  hasCrc: boolean;
}

export interface Frame extends FrameHeader {
  /** Byte offset of the frame in the file. */
  offset: number;
  /** Layer III `main_data_begin`: bytes borrowed from earlier frames. */
  mainDataBegin: number;
}

export interface ParsedMp3 {
  /** Bytes of the leading ID3v2 tag (0 when absent). */
  id3v2Bytes: number;
  /** Whether a 128-byte ID3v1 tag ends the file. */
  id3v1: boolean;
  /** A Xing, Info or VBRI header frame, which carries no audio. */
  infoFrame: Frame | null;
  /** Audio frames, in order, excluding the info frame. */
  frames: Frame[];
  sampleRate: number;
  samplesPerFrame: number;
}

const BITRATES_KBPS: Record<'v1' | 'v2', number[]> = {
  // Layer III only. Index 0 (free format) and 15 (bad) are unsupported.
  v1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  v2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const SAMPLE_RATES: Record<string, number[]> = {
  '1': [44100, 48000, 32000],
  '2': [22050, 24000, 16000],
  '2.5': [11025, 12000, 8000],
};

/** Parse a Layer III frame header at `offset`, or return null if there is none. */
export function parseFrameHeader(buf: Uint8Array, offset: number): FrameHeader | null {
  if (offset + 4 > buf.length) return null;
  const b1 = buf[offset]!;
  const b2 = buf[offset + 1]!;
  const b3 = buf[offset + 2]!;
  const b4 = buf[offset + 3]!;
  if (b1 !== 0xff || (b2 & 0xe0) !== 0xe0) return null;
  const versionBits = (b2 >> 3) & 0b11;
  const layerBits = (b2 >> 1) & 0b11;
  if (versionBits === 0b01 || layerBits !== 0b01) return null; // reserved version, or not Layer III
  const version: MpegVersion = versionBits === 0b11 ? 1 : versionBits === 0b10 ? 2 : 2.5;
  const bitrateIndex = b3 >> 4;
  const sampleRateIndex = (b3 >> 2) & 0b11;
  if (bitrateIndex === 0 || bitrateIndex === 15 || sampleRateIndex === 3) return null;
  const bitrateKbps = BITRATES_KBPS[version === 1 ? 'v1' : 'v2'][bitrateIndex]!;
  const sampleRate = SAMPLE_RATES[String(version)]![sampleRateIndex]!;
  const padding = (b3 >> 1) & 1;
  const samplesPerFrame = version === 1 ? 1152 : 576;
  const length = Math.floor(((samplesPerFrame / 8) * bitrateKbps * 1000) / sampleRate) + padding;
  return {
    version,
    sampleRate,
    bitrateKbps,
    samplesPerFrame,
    length,
    channelMode: b4 >> 6,
    hasCrc: (b2 & 1) === 0,
  };
}

function sideInfoOffset(frame: FrameHeader): number {
  return 4 + (frame.hasCrc ? 2 : 0);
}

function readMainDataBegin(buf: Uint8Array, offset: number, header: FrameHeader): number {
  const at = offset + sideInfoOffset(header);
  if (header.version === 1) return (buf[at]! << 1) | (buf[at + 1]! >> 7); // 9 bits
  return buf[at]!; // 8 bits
}

function isInfoFrame(buf: Uint8Array, offset: number, header: FrameHeader): boolean {
  const frameEnd = offset + header.length;
  const mono = header.channelMode === 3;
  const sideInfo = header.version === 1 ? (mono ? 17 : 32) : mono ? 9 : 17;
  const at = offset + sideInfoOffset(header) + sideInfo;
  const tag = at + 4 <= frameEnd ? String.fromCharCode(...buf.subarray(at, at + 4)) : '';
  const vbri = offset + 40 <= frameEnd ? String.fromCharCode(...buf.subarray(offset + 36, offset + 40)) : '';
  return tag === 'Xing' || tag === 'Info' || vbri === 'VBRI';
}

function id3v2Size(buf: Uint8Array): number {
  if (buf.length < 10 || buf[0] !== 0x49 || buf[1] !== 0x44 || buf[2] !== 0x33) return 0; // "ID3"
  const synchsafe = ((buf[6]! & 0x7f) << 21) | ((buf[7]! & 0x7f) << 14) | ((buf[8]! & 0x7f) << 7) | (buf[9]! & 0x7f);
  const footer = (buf[5]! & 0x10) !== 0 ? 10 : 0;
  return 10 + synchsafe + footer;
}

/**
 * Parse every frame of a Layer III file. Every byte between the tags must
 * belong to a frame: the parser does not skip junk, so a cut can never copy
 * bytes it did not understand.
 */
export function parseMp3(buf: Uint8Array): ParsedMp3 {
  const id3v2Bytes = id3v2Size(buf);
  const id3v1 =
    buf.length >= 128 && buf[buf.length - 128] === 0x54 && buf[buf.length - 127] === 0x41 && buf[buf.length - 126] === 0x47;
  const end = buf.length - (id3v1 ? 128 : 0);
  const frames: Frame[] = [];
  let infoFrame: Frame | null = null;
  let offset = id3v2Bytes;
  while (offset < end) {
    const header = parseFrameHeader(buf, offset);
    if (!header) throw new Error(`No MPEG Layer III frame header at byte ${offset}`);
    if (offset + header.length > end) {
      throw new Error(`Truncated frame at byte ${offset}: needs ${header.length} bytes, ${end - offset} left`);
    }
    const first = frames[0] ?? infoFrame;
    if (first && (header.sampleRate !== first.sampleRate || header.version !== first.version)) {
      throw new Error(`Frame at byte ${offset} changes the sample rate or MPEG version`);
    }
    const frame: Frame = { ...header, offset, mainDataBegin: readMainDataBegin(buf, offset, header) };
    if (frames.length === 0 && infoFrame === null && isInfoFrame(buf, offset, header)) infoFrame = frame;
    else frames.push(frame);
    offset += header.length;
  }
  const reference = frames[0];
  if (!reference) throw new Error('No audio frames');
  return {
    id3v2Bytes,
    id3v1,
    infoFrame,
    frames,
    sampleRate: reference.sampleRate,
    samplesPerFrame: reference.samplesPerFrame,
  };
}

// ---------------------------------------------------------------------------
// Cutting
// ---------------------------------------------------------------------------

export interface ExcerptManifest {
  source_sha256: string;
  source_bytes: number;
  source_frames: number;
  source_duration_s: number;
  sample_rate: number;
  samples_per_frame: number;
  /** Requested times, in source seconds. */
  requested_start_s: number;
  requested_end_s: number;
  /** Frame-aligned times actually used, in source seconds. */
  start_s: number;
  end_s: number;
  duration_s: number;
  /** Audio frame indices in the source (info frame excluded); end is exclusive. */
  start_frame: number;
  end_frame: number;
  first_frame_main_data_begin: number;
  output_sha256: string;
  output_bytes: number;
  edits: string[];
}

/** Seconds rounded to microseconds, so the manifest is stable text. */
const seconds = (frames: number, parsed: ParsedMp3) =>
  Math.round(((frames * parsed.samplesPerFrame) / parsed.sampleRate) * 1e6) / 1e6;

/** Cut [startS, endS) of the source to the nearest frame boundaries. */
export function cutExcerpt(source: Uint8Array, startS: number, endS: number): { bytes: Uint8Array; manifest: ExcerptManifest } {
  if (!(Number.isFinite(startS) && Number.isFinite(endS) && startS >= 0 && endS > startS)) {
    throw new Error(`Invalid excerpt window ${startS} to ${endS}`);
  }
  const parsed = parseMp3(source);
  const frameS = parsed.samplesPerFrame / parsed.sampleRate;
  const startFrame = Math.round(startS / frameS);
  const endFrame = Math.round(endS / frameS);
  if (endFrame > parsed.frames.length) {
    throw new Error(`The source ends at ${seconds(parsed.frames.length, parsed)} s; cannot cut to ${endS} s`);
  }
  if (endFrame <= startFrame) throw new Error('The excerpt window is shorter than one frame');
  const first = parsed.frames[startFrame]!;
  const last = parsed.frames[endFrame - 1]!;
  const bytes = source.slice(first.offset, last.offset + last.length);
  const edits = [
    `Kept source audio frames ${startFrame} to ${endFrame - 1} byte for byte; no decoding or re-encoding`,
  ];
  if (parsed.id3v2Bytes > 0) edits.push('Dropped the ID3v2 tag');
  if (parsed.id3v1) edits.push('Dropped the ID3v1 tag');
  if (parsed.infoFrame) edits.push('Dropped the Xing/Info/VBRI header frame');
  return {
    bytes,
    manifest: {
      source_sha256: sha256Hex(source),
      source_bytes: source.length,
      source_frames: parsed.frames.length,
      source_duration_s: seconds(parsed.frames.length, parsed),
      sample_rate: parsed.sampleRate,
      samples_per_frame: parsed.samplesPerFrame,
      requested_start_s: startS,
      requested_end_s: endS,
      start_s: seconds(startFrame, parsed),
      end_s: seconds(endFrame, parsed),
      duration_s: seconds(endFrame - startFrame, parsed),
      start_frame: startFrame,
      end_frame: endFrame,
      first_frame_main_data_begin: first.mainDataBegin,
      output_sha256: sha256Hex(bytes),
      output_bytes: bytes.length,
      edits,
    },
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const usage = () => {
    console.error(
      'cut_excerpt: usage: node scripts/cut_excerpt.ts --in <source.mp3> --out <excerpt.mp3> --start <s> --end <s> [--manifest <file.json>] [--any-length]',
    );
    process.exit(2);
  };
  const args = process.argv.slice(2);
  const options: Record<string, string> = {};
  let anyLength = false;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (flag === '--any-length') {
      anyLength = true;
      continue;
    }
    const value = args[++i];
    if (!['--in', '--out', '--start', '--end', '--manifest'].includes(flag) || value === undefined) usage();
    options[flag] = value!;
  }
  if (!options['--in'] || !options['--out'] || !options['--start'] || !options['--end']) usage();
  const start = Number(options['--start']);
  const end = Number(options['--end']);
  if (!Number.isFinite(start) || !Number.isFinite(end)) usage();
  try {
    const { bytes, manifest } = cutExcerpt(readFileSync(resolve(options['--in']!)), start, end);
    if (!anyLength && (manifest.duration_s < MIN_EXCERPT_S || manifest.duration_s > MAX_EXCERPT_S)) {
      throw new Error(`The excerpt lasts ${manifest.duration_s} s; it must last ${MIN_EXCERPT_S} to ${MAX_EXCERPT_S} s`);
    }
    const out = resolve(options['--out']!);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, bytes);
    const text = `${JSON.stringify(manifest, null, 2)}\n`;
    if (options['--manifest']) {
      const manifestFile = resolve(options['--manifest']);
      mkdirSync(dirname(manifestFile), { recursive: true });
      writeFileSync(manifestFile, text);
    }
    process.stdout.write(text);
  } catch (error) {
    console.error(`cut_excerpt: ${(error as Error).message}`);
    process.exit(1);
  }
}
