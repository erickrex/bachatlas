// Startup data and setup-choice helpers (R1.3, R1.5, R8.3).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  formatHash,
  isCompleteHash,
  lengthsForSong,
  parseHash,
  parseSeed,
  randomSeed,
  reconcile,
} from './choices';
import {
  approvedMoveCount,
  candidateLevels,
  candidateStartStates,
  DataError,
  defaultSongId,
  loadSongs,
  parseGraphFile,
  parseSongIndex,
  songNotes,
  songOption,
} from './data';
import { FIXTURE_GRAPH_FILE } from './fixture_path';

const root = fileURLToPath(new URL('../..', import.meta.url));
const readJson = (path: string) => JSON.parse(readFileSync(`${root}${path}`, 'utf-8')) as unknown;

describe('parseGraphFile', () => {
  it('reads the release graph, which has no reviewed records yet', () => {
    const bundle = parseGraphFile(readJson('public/data/graph.json'));
    expect(bundle.counts.moves).toBe(approvedMoveCount(bundle.facts));
    expect(bundle.plan.statements.map((s) => s.id)).toContain('graph-load-can-follow');
    expect(bundle.plan.checks.length).toBeGreaterThan(0);
    if (bundle.counts.moves === 0) {
      expect(candidateLevels(bundle.facts)).toEqual([]);
      expect(candidateStartStates(bundle)).toEqual([]);
    }
  });

  it('reads the synthetic fixture: its states and the levels its moves use', () => {
    const bundle = parseGraphFile(readJson(FIXTURE_GRAPH_FILE));
    expect(candidateStartStates(bundle)).toEqual(['S_SYNTH_CLOSED', 'S_SYNTH_OPEN']); // catalog order, by ID
    expect(bundle.states.map((s) => s.title)).toEqual(['Synthetic closed hold (synthetic fixture)', 'Synthetic open hold (synthetic fixture)']);
    expect(candidateLevels(bundle.facts)).toEqual([0, 1]);
    expect(candidateLevels(bundle.facts, 'sensual')).toEqual([]);
  });

  it('refuses a file that is not a graph', () => {
    expect(() => parseGraphFile({})).toThrow(DataError);
    const graph = readJson('public/data/graph.json') as Record<string, unknown>;
    expect(() => parseGraphFile({ ...graph, counts: { moves: -1 } })).toThrow(DataError);
    expect(() => parseGraphFile({ ...graph, load: { ...(graph.load as object), checks: 'none' } })).toThrow(DataError);
  });
});

describe('songs', () => {
  const index = parseSongIndex(readJson('public/data/songs/index.json'));
  const options = index.songs.map((e) => songOption(e, readJson(`public/${e.path}`)));

  it('offers every committed song map, with honest notes', () => {
    expect(options.map((o) => [o.id, o.problem])).toEqual(index.songs.map((s) => [s.id, null]));
    for (const o of options) {
      const notes = songNotes(o.song!);
      expect(notes.includes('Beat grid: automated draft, not yet checked by ear')).toBe(o.song!.labelling.status !== 'approved');
      expect(notes.includes('Rights details pending')).toBe(o.song!.rights.status !== 'documented');
    }
  });

  it('selects a song with documented rights first', () => {
    const base = options[0]!.song!;
    const pendingOpt = {
      id: 'pending-song',
      title: 'Pending',
      artist: 'Someone',
      problem: null,
      song: { ...base, id: 'pending-song', rights: { ...base.rights, status: 'owner_assertion_pending_details' as const } },
    };
    const docOpt = options[0]!;
    expect(defaultSongId([pendingOpt, docOpt])).toBe(docOpt.id);
    expect(defaultSongId([pendingOpt])).toBe('pending-song');
    expect(defaultSongId([])).toBeNull();
  });

  it('does not offer a song map that fails its schema, does not match the index or does not load', async () => {
    const entry = index.songs[0]!;
    const raw = readJson(`public/${entry.path}`) as Record<string, unknown>;
    expect(songOption(entry, { ...raw, blocks: [] }).song).toBeNull();
    expect(songOption(entry, { ...raw, title: 'Other' }).problem).toMatch(/does not match the song index/);
    const loaded = await loadSongs(
      async (url) => {
        if (url.endsWith(`${entry.id}.json`)) throw new DataError('404');
        return readJson(`public/${url.replace(/^\//, '')}`);
      },
      '/',
      index,
    );
    expect(loaded.map((o) => o.song === null)).toEqual(index.songs.map((s) => s.id === entry.id));
    expect(loaded[0]!.problem).toMatch(/did not load \(404\)/);
    expect(defaultSongId(loaded)).not.toBe(entry.id);
  });
});

describe('choices', () => {
  const choices = [
    { max_level: 0 as const, start_state: 'S_A', blocks: 4 },
    { max_level: 0 as const, start_state: 'S_B', blocks: 8 },
    { max_level: 1 as const, start_state: 'S_B', blocks: 12 },
  ];

  it('reconciles a wanted selection to a proven combination', () => {
    expect(reconcile([], {})).toBeNull();
    expect(reconcile(choices)).toEqual(choices[0]);
    expect(reconcile(choices, { max_level: 0, start_state: 'S_B', blocks: 4 })).toEqual(choices[1]);
    expect(reconcile(choices, { max_level: 1, start_state: 'S_A', blocks: 4 })).toEqual(choices[2]);
    expect(reconcile(choices, { max_level: 2, start_state: 'S_Z', blocks: 99 })).toEqual(choices[0]);
  });

  it('offers 4, 8 and 12 blocks only where the song has them', () => {
    expect(lengthsForSong({ blocks: Array(16) })).toEqual([4, 8, 12]);
    expect(lengthsForSong({ blocks: Array(9) })).toEqual([4, 8]);
    expect(lengthsForSong({ blocks: Array(3) })).toEqual([]);
  });

  it('parses seeds from 0 to 4294967295 only', () => {
    expect(['0', ' 42 ', '4294967295'].map(parseSeed)).toEqual([0, 42, 4294967295]);
    expect(['', '-1', '1.5', '4294967296', '1e3', 'abc'].map(parseSeed)).toEqual([null, null, null, null, null, null]);
    const r = randomSeed();
    expect(Number.isInteger(r) && r >= 0 && r <= 4294967295).toBe(true);
  });

  it('round-trips a complete request through the URL hash and ignores malformed fields', () => {
    const request = { song: 'elijah-k-bachata', max_level: 1 as const, start_state: 'S_OPEN_TWO', blocks: 8, seed: 123 };
    const parsed = parseHash(formatHash(request));
    expect(parsed).toEqual(request);
    expect(isCompleteHash(parsed)).toBe(true);
    expect(parseHash('#song=../x&level=5&start=open&blocks=-1&seed=-3')).toEqual({});
    expect(isCompleteHash(parseHash('#song=a&seed=1'))).toBe(false);
  });
});
