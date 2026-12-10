// Check every song map, its excerpt audio and its rights record (plan §7, §13;
// R5.4, R10.4).
//
// For each entry of public/data/songs/index.json:
// - the song map parses against SongMap (src/catalog/schema.ts), and its ID,
//   title and artist match the index entry;
// - the excerpt file public/<audio.path> exists and its SHA-256 matches;
// - docs/media-rights.md has the anchor named by rights.record.
// Every JSON file in public/data/songs/ must be listed in the index.
//
// A song is release-ready only when its rights are `documented` AND its
// labelling is `approved` (by ear, with a named labeller and date). Readiness
// is reported separately from errors:
// - exit 1 when any song fails the checks above;
// - with --release, exit 1 also when any song is not release-ready
//   (release:check uses --release).
//
// Usage:
//   node scripts/check_media.ts [--root <dir>] [--release]
// Defaults: --root the repository root. Exit 2 on a usage error.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { z } from 'zod';
import { sha256File } from './_shared.ts';
import { SongIndex, SongMap } from '../src/catalog/schema.ts';

export const SONGS_DIR = join('public', 'data', 'songs');
export const INDEX_FILE = join(SONGS_DIR, 'index.json');
export const RIGHTS_FILE = join('docs', 'media-rights.md');

export interface SongReport {
  id: string;
  errors: string[];
  /** Null when the song map could not be parsed. */
  rights: SongMap['rights']['status'] | null;
  labelling: SongMap['labelling']['status'] | null;
  releaseReady: boolean;
  /** Why the song is not release-ready; empty when it is. */
  blockers: string[];
}

export interface MediaReport {
  /** Errors that do not belong to one song (index, rights file, orphans). */
  errors: string[];
  songs: SongReport[];
  ok: boolean;
  releaseReady: boolean;
}

const zodIssues = (error: z.ZodError) =>
  error.issues.map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : '(root)'}: ${issue.message}`);

/** GitHub's heading anchor: lowercase, punctuation dropped, spaces to hyphens. */
export function headingSlug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

/** Every anchor a Markdown file defines: explicit `id="..."` attributes and heading slugs. */
export function markdownAnchors(markdown: string): Set<string> {
  const anchors = new Set<string>();
  for (const match of markdown.matchAll(/\bid="([^"]+)"/g)) anchors.add(match[1]!);
  for (const match of markdown.matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) anchors.add(headingSlug(match[1]!));
  return anchors;
}

function readJson(path: string): { value?: unknown; error?: string } {
  try {
    return { value: JSON.parse(readFileSync(path, 'utf-8')) as unknown };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

export function checkMedia(root: string): MediaReport {
  const errors: string[] = [];
  const songs: SongReport[] = [];
  const finish = (): MediaReport => {
    const ok = errors.length === 0 && songs.every((s) => s.errors.length === 0);
    return { errors, songs, ok, releaseReady: ok && songs.length > 0 && songs.every((s) => s.releaseReady) };
  };

  const indexPath = join(root, INDEX_FILE);
  if (!existsSync(indexPath)) {
    errors.push(`${INDEX_FILE} is missing`);
    return finish();
  }
  const indexJson = readJson(indexPath);
  if (indexJson.error) {
    errors.push(`${INDEX_FILE}: ${indexJson.error}`);
    return finish();
  }
  const index = SongIndex.safeParse(indexJson.value);
  if (!index.success) {
    for (const issue of zodIssues(index.error)) errors.push(`${INDEX_FILE}: ${issue}`);
    return finish();
  }

  const rightsPath = join(root, RIGHTS_FILE);
  const anchors = existsSync(rightsPath) ? markdownAnchors(readFileSync(rightsPath, 'utf-8')) : null;
  if (!anchors) errors.push(`${RIGHTS_FILE} is missing`);

  const listed = new Set(index.data.songs.map((entry) => entry.path));
  for (const name of readdirSync(join(root, SONGS_DIR)).sort()) {
    if (name === 'index.json' || !name.endsWith('.json')) continue;
    if (!listed.has(`data/songs/${name}`)) errors.push(`${join(SONGS_DIR, name)} is not listed in ${INDEX_FILE}`);
  }

  for (const entry of index.data.songs) {
    const report: SongReport = { id: entry.id, errors: [], rights: null, labelling: null, releaseReady: false, blockers: [] };
    songs.push(report);
    const file = join('public', entry.path);
    const mapPath = join(root, file);
    if (!existsSync(mapPath)) {
      report.errors.push(`${file} is missing`);
      continue;
    }
    const json = readJson(mapPath);
    if (json.error) {
      report.errors.push(`${file}: ${json.error}`);
      continue;
    }
    const parsed = SongMap.safeParse(json.value);
    if (!parsed.success) {
      for (const issue of zodIssues(parsed.error)) report.errors.push(`${file}: ${issue}`);
      continue;
    }
    const song = parsed.data;
    report.rights = song.rights.status;
    report.labelling = song.labelling.status;
    for (const key of ['id', 'title', 'artist'] as const) {
      if (song[key] !== entry[key]) report.errors.push(`${file}: ${key} "${song[key]}" differs from the index ("${entry[key]}")`);
    }

    const audioFile = join('public', song.audio.path);
    const audioPath = join(root, audioFile);
    if (!existsSync(audioPath)) {
      report.errors.push(`${audioFile} is missing`);
    } else {
      const digest = sha256File(audioPath);
      if (digest !== song.audio.sha256) {
        report.errors.push(`${audioFile}: SHA-256 ${digest} does not match the song map's ${song.audio.sha256}`);
      }
    }

    const anchor = song.rights.record.slice(song.rights.record.indexOf('#') + 1);
    if (anchors && !anchors.has(anchor)) report.errors.push(`${RIGHTS_FILE} has no record #${anchor}`);

    if (song.rights.status !== 'documented') report.blockers.push(`rights are ${song.rights.status}`);
    if (song.labelling.status !== 'approved') {
      report.blockers.push(`labelling is ${song.labelling.status} (${song.labelling.method}); it needs approval by ear`);
    }
    report.releaseReady = report.errors.length === 0 && report.blockers.length === 0;
  }
  return finish();
}

/** Human-readable lines for a report. */
export function formatReport(report: MediaReport): string[] {
  const lines = report.errors.map((error) => `check_media: error: ${error}`);
  for (const song of report.songs) {
    for (const error of song.errors) lines.push(`check_media: ${song.id}: error: ${error}`);
  }
  lines.push(`check_media: ${report.ok ? 'all song maps, excerpts and rights records check out' : 'FAILED'}`);
  lines.push('check_media: release readiness (rights documented AND labelling approved by ear):');
  for (const song of report.songs) {
    const detail = song.releaseReady ? 'ready' : `not ready: ${song.blockers.join('; ') || 'fails the checks above'}`;
    lines.push(`check_media:   ${song.id}: ${detail}`);
  }
  return lines;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let root = fileURLToPath(new URL('..', import.meta.url));
  let release = false;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (flag === '--release') release = true;
    else if (flag === '--root' && args[i + 1] !== undefined) root = resolve(args[++i]!);
    else {
      console.error('check_media: usage: node scripts/check_media.ts [--root <dir>] [--release]');
      process.exit(2);
    }
  }
  const report = checkMedia(root);
  const lines = formatReport(report);
  for (const line of lines) (line.includes('error:') || line.endsWith('FAILED') ? console.error : console.log)(line);
  if (!report.ok) process.exit(1);
  if (release && !report.releaseReady) {
    console.error('check_media: --release: not every song is release-ready');
    process.exit(1);
  }
}
