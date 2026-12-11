// Media checks (plan §7, §13; R5.4, R10.4): the draft song maps, the excerpt
// cutter, check_media and the labelling tool's model.
//
// The synthetic MP3s below are frame headers around filler bytes. They parse
// as MPEG-1 Layer III but are not meant to decode to sound.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { SongIndex, SongMap } from '../src/catalog/schema';
import { checkMedia, headingSlug, markdownAnchors } from '../scripts/check_media';
import { cutExcerpt, parseMp3 } from '../scripts/cut_excerpt';
import { addBeat, blocksOf, buildSongMap, clearBeats, stateFromSong, validate } from '../tools/label_model';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(join(root, path));
const readJson = <T>(path: string): T => JSON.parse(read(path).toString('utf-8')) as T;
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const index = SongIndex.parse(readJson('public/data/songs/index.json'));
const drafts = index.songs.map((entry) => ({ entry, raw: readJson<Record<string, unknown>>(`public/${entry.path}`) }));

// ---------------------------------------------------------------------------
// Synthetic MP3
// ---------------------------------------------------------------------------

/** MPEG-1 Layer III, 128 kbit/s, 44.1 kHz, joint stereo, no CRC: 417-byte frames. */
const FRAME_BYTES = 417;
function frame(n: number, opts: { info?: boolean; mainDataBegin?: number } = {}): Uint8Array {
  const bytes = new Uint8Array(FRAME_BYTES);
  bytes.set([0xff, 0xfb, 0x90, 0x40]);
  const mdb = opts.mainDataBegin ?? 0;
  bytes[4] = mdb >> 1;
  bytes[5] = (mdb & 1) << 7;
  for (let i = 36; i < FRAME_BYTES; i++) bytes[i] = (i * 31 + n * 7) & 0xff;
  if (opts.info) bytes.set([0x49, 0x6e, 0x66, 0x6f], 36); // "Info"
  return bytes;
}
const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const ID3V2 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 10, ...new Array(10).fill(0)]);
const ID3V1 = (() => {
  const tag = new Uint8Array(128);
  tag.set([0x54, 0x41, 0x47]); // "TAG"
  return tag;
})();
/** ID3v2, an Info frame, `count` audio frames and an ID3v1 tag. */
const synthetic = (count: number) =>
  concat([ID3V2, frame(-1, { info: true }), ...Array.from({ length: count }, (_, n) => frame(n, { mainDataBegin: n % 5 === 0 ? 0 : 300 + n })), ID3V1]);
const FRAME_S = 1152 / 44100;

// ---------------------------------------------------------------------------

describe('committed song maps', () => {
  it.each(drafts)('$entry.id passes the extended schema and points to its rights record', ({ entry, raw }) => {
    const song = SongMap.parse(raw);
    expect(song.id).toBe(entry.id);
    expect(song.rights.status).toBe('documented');
    expect(song.labelling.status).toBe('approved');
    expect(song.labelling.method).toBe('by_ear');
    expect(song.blocks.length).toBeGreaterThanOrEqual(12);
    expect(song.sections.at(-1)!.end_block).toBe(song.blocks.length);
    expect(song.rights.record).toBe(`docs/media-rights.md#${song.id}`);
  });

  it.each(drafts)('$entry.id rejects approval without a labeller, a date or by-ear labelling', ({ raw }) => {
    const labelling = raw.labelling as Record<string, unknown>;
    const approve = (changes: Record<string, unknown>) => SongMap.safeParse({ ...raw, labelling: { ...labelling, status: 'approved', ...changes } });
    expect(approve({ method: 'by_ear', labeller: null, labelled_at: '2026-12-01' }).success).toBe(false);
    expect(approve({ method: 'by_ear', labeller: '  ', labelled_at: '2026-12-01' }).success).toBe(false);
    expect(approve({ method: 'by_ear', labeller: 'Test Person', labelled_at: null }).success).toBe(false);
    expect(approve({ method: 'automated_draft', labeller: 'Test Person', labelled_at: '2026-12-01' }).success).toBe(false);
    expect(approve({ method: 'by_ear', labeller: 'librosa', labelled_at: '2026-12-01' }).success).toBe(false);
    expect(approve({ method: 'by_ear', labeller: 'Test Person', labelled_at: '2026-12-01' }).success).toBe(true);
  });
});

describe('committed excerpts', () => {
  it.each(drafts)('$entry.id is frame-aligned and matches its song map and cut manifest', ({ entry, raw }) => {
    const song = SongMap.parse(raw);
    const bytes = read(`public/${song.audio.path}`);
    expect(sha256(bytes)).toBe(song.audio.sha256);
    const parsed = parseMp3(bytes);
    expect(parsed.id3v2Bytes).toBe(0);
    expect(parsed.id3v1).toBe(false);
    expect(parsed.infoFrame).toBeNull();
    const last = parsed.frames.at(-1)!;
    expect(last.offset + last.length).toBe(bytes.length);

    const manifest = readJson<Record<string, number | string>>(`media/excerpts/${entry.id}.json`);
    expect(manifest.output_sha256).toBe(song.audio.sha256);
    expect(manifest.source_sha256).toBe(song.excerpt.source_sha256);
    expect(manifest.start_s).toBe(song.excerpt.start_s);
    expect(manifest.end_s).toBe(song.excerpt.end_s);
    expect(parsed.frames).toHaveLength((manifest.end_frame as number) - (manifest.start_frame as number));
  });
});

describe('cut_excerpt', () => {
  const source = synthetic(400);

  it('parses every frame and skips the tags and the Info frame', () => {
    const parsed = parseMp3(source);
    expect(parsed.id3v2Bytes).toBe(20);
    expect(parsed.id3v1).toBe(true);
    expect(parsed.infoFrame?.offset).toBe(20);
    expect(parsed.frames).toHaveLength(400);
    expect(parsed.frames[1]!.mainDataBegin).toBe(301);
  });

  it('is deterministic: the same input gives the same bytes and manifest', () => {
    const a = cutExcerpt(source, 1.0, 6.0);
    const b = cutExcerpt(Uint8Array.from(source), 1.0, 6.0);
    expect(Buffer.from(a.bytes).equals(Buffer.from(b.bytes))).toBe(true);
    expect(a.manifest).toEqual(b.manifest);
  });

  it('cuts at the nearest frame boundaries and copies frames byte for byte', () => {
    const { bytes, manifest } = cutExcerpt(source, 1.0, 6.0);
    const start = Math.round(1.0 / FRAME_S);
    const end = Math.round(6.0 / FRAME_S);
    expect(manifest).toMatchObject({ start_frame: start, end_frame: end, output_sha256: sha256(bytes), source_sha256: sha256(source) });
    expect(manifest.start_s).toBeCloseTo(start * FRAME_S, 5);
    expect(manifest.first_frame_main_data_begin).toBe(start % 5 === 0 ? 0 : 300 + start);
    expect(bytes.length).toBe((end - start) * FRAME_BYTES);
    const expected = source.subarray(20 + FRAME_BYTES * (1 + start), 20 + FRAME_BYTES * (1 + end));
    expect(Buffer.from(bytes).equals(Buffer.from(expected))).toBe(true);
    const out = parseMp3(bytes);
    expect(out.frames).toHaveLength(end - start);
    expect(out.id3v2Bytes + Number(out.id3v1)).toBe(0);
    expect(out.infoFrame).toBeNull();
  });

  it('refuses junk between frames and windows past the end', () => {
    const junk = concat([frame(0), new Uint8Array([1, 2, 3]), frame(1)]);
    expect(() => parseMp3(junk)).toThrow(/No MPEG Layer III frame header at byte 417/);
    expect(() => cutExcerpt(source, 1, 100)).toThrow(/cannot cut/);
  });

  it('enforces the 60 to 90 s excerpt length on the command line', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bachatlas-cut-'));
    try {
      writeFileSync(join(dir, 'in.mp3'), source);
      const script = join(root, 'scripts/cut_excerpt.ts');
      const run = (...extra: string[]) =>
        spawnSync(process.execPath, [script, '--in', join(dir, 'in.mp3'), '--out', join(dir, 'out.mp3'), '--start', '1', '--end', '6', ...extra], { encoding: 'utf-8' });
      expect(run().status).toBe(1);
      const ok = run('--any-length');
      expect(ok.status, ok.stderr).toBe(0);
      expect(JSON.parse(ok.stdout).output_sha256).toBe(sha256(readFileSync(join(dir, 'out.mp3'))));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('check_media', () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });
  /** A copy of the repository's media files that a test may change. */
  const copy = () => {
    dir = mkdtempSync(join(tmpdir(), 'bachatlas-media-'));
    for (const path of ['public/data/songs', 'public/audio', 'docs/media-rights.md']) {
      cpSync(join(root, path), join(dir, path), { recursive: true });
    }
    return dir;
  };
  const allErrors = (report: ReturnType<typeof checkMedia>) => [...report.errors, ...report.songs.flatMap((s) => s.errors)];

  it('passes the committed release song map and marks it release-ready', () => {
    const report = checkMedia(root);
    expect(allErrors(report)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.releaseReady).toBe(true);
    expect(report.songs.map((s) => [s.id, s.releaseReady])).toEqual(index.songs.map((s) => [s.id, true]));
  });

  it('detects an excerpt whose hash does not match', () => {
    const tmp = copy();
    const song = SongMap.parse(drafts[0]!.raw);
    const audio = join(tmp, 'public', song.audio.path);
    const bytes = readFileSync(audio);
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 0xff;
    writeFileSync(audio, bytes);
    const report = checkMedia(tmp);
    expect(report.ok).toBe(false);
    expect(report.songs[0]!.errors.join('\n')).toMatch(/SHA-256 .* does not match/);
  });

  it('detects a missing rights record', () => {
    const tmp = copy();
    const rights = join(tmp, 'docs/media-rights.md');
    const id = drafts[0]!.entry.id;
    const text = readFileSync(rights, 'utf-8').replace(`<a id="${id}"></a>`, '').replace(/^## ElevenBachata$/m, '## Removed');
    writeFileSync(rights, text);
    const report = checkMedia(tmp);
    expect(report.ok).toBe(false);
    expect(report.songs[0]!.errors).toContain(`docs/media-rights.md has no record #${id}`);
  });

  it('detects a missing audio file, a schema failure and an unlisted song map', () => {
    const tmp = copy();
    const song = SongMap.parse(drafts[0]!.raw);
    rmSync(join(tmp, 'public', song.audio.path));
    writeFileSync(join(tmp, 'public/data/songs/stray.json'), '{}');
    const missingReport = checkMedia(tmp);
    expect(missingReport.songs[0]!.errors.join('\n')).toMatch(/is missing/);
    expect(missingReport.errors.join('\n')).toMatch(/stray\.json is not listed/);

    writeFileSync(
      join(tmp, 'public', drafts[0]!.entry.path),
      JSON.stringify({ ...drafts[0]!.raw, labelling: { status: 'approved', method: 'automated_draft', labeller: null, labelled_at: null, notes: null } }),
    );
    const schemaReport = checkMedia(tmp);
    expect(schemaReport.songs[0]!.errors.join('\n')).toMatch(/labelling/);
  });

  it('exits 0 with --release on ready songs and 1 when a song is still pending', () => {
    const script = join(root, 'scripts/check_media.ts');
    const release = spawnSync(process.execPath, [script, '--release'], { encoding: 'utf-8' });
    expect(release.status, release.stderr).toBe(0);
    expect(release.stdout).toMatch(/eleven-bachata: ready/);

    const tmp = copy();
    const pendingRaw = {
      ...drafts[0]!.raw,
      labelling: { status: 'pending', method: 'automated_draft', labeller: null, labelled_at: null, notes: null },
    };
    writeFileSync(join(tmp, 'public', drafts[0]!.entry.path), JSON.stringify(pendingRaw));
    const failRelease = spawnSync(process.execPath, [script, '--root', tmp, '--release'], { encoding: 'utf-8' });
    expect(failRelease.status).toBe(1);
    expect(failRelease.stderr).toMatch(/not every song is release-ready/);
  });

  it('reads explicit anchors and GitHub heading slugs', () => {
    expect(headingSlug('ElevenBachata, by Rick')).toBe('elevenbachata-by-rick');
    expect([...markdownAnchors('<a id="x-1"></a>\n\n## Two words\n')]).toEqual(['x-1', 'two-words']);
  });
});

describe('labelling tool model', () => {
  it.each(drafts)('$entry.id round-trips through the tool cleanly when re-saved with its approval metadata', ({ raw }) => {
    const song = SongMap.parse(raw);
    const built = buildSongMap(stateFromSong(song), {
      approved: song.labelling.status === 'approved',
      labeller: song.labelling.labeller ?? '',
      date: song.labelling.labelled_at ?? '',
      notes: song.labelling.notes ?? '',
    });
    expect(validate(built)).toEqual([]);
    expect(built).toEqual(song);
  });

  it('saves approved labels only by ear, with a name and a date', () => {
    const song = SongMap.parse(drafts[0]!.raw);
    const state = stateFromSong(song);
    const approved = buildSongMap(state, { approved: true, labeller: 'Test Person', date: '2026-12-01', notes: '' }) as SongMap;
    expect(validate(approved)).toEqual([]);
    expect(approved.labelling).toEqual({ status: 'approved', method: 'by_ear', labeller: 'Test Person', labelled_at: '2026-12-01', notes: null });
    expect(validate(buildSongMap(state, { approved: true, labeller: '', date: '2026-12-01', notes: '' }))).not.toEqual([]);
    expect(validate(buildSongMap(state, { approved: true, labeller: 'Test Person', date: '', notes: '' }))).not.toEqual([]);
  });

  it('builds complete blocks from tapped beats and marks fresh taps as by ear', () => {
    const song = SongMap.parse(drafts[0]!.raw);
    const state = stateFromSong(song);
    clearBeats(state);
    for (let i = 0; i < 20; i++) addBeat(state, 1 + i * 0.45, i === 2);
    const blocks = blocksOf(state);
    expect(blocks).toHaveLength(2); // beats 2..17 form two blocks; 18 and 19 are an incomplete block
    expect(blocks[0]!.start_s).toBe(1.9);
    const built = buildSongMap(state, { approved: false, labeller: '', date: '', notes: '' }) as SongMap;
    expect(built.labelling.method).toBe('by_ear');
    expect(built.sections).toEqual([{ id: 'sec-1', kind: song.sections[0]!.kind, start_block: 0, end_block: 2 }]);
  });
});
