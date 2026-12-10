// Planner tests (plan §7, §9, §14; R1.1–R1.4, R2.4).
// Every approved record here is synthetic test data with a placeholder
// reviewer. Nothing in this file approves a vault record.
//
// Each catalog is compiled from synthetic notes, built with build:graph's
// load plan and loaded into the real WASM engine in memory. The planner reads
// it only through the query pack, by way of an injected runner.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initSync, RelateDb } from '@relate/relate-wasm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Catalog, compileCatalog, readVaultNotes } from '../scripts/build_catalog';
import { graphBuild } from '../scripts/build_graph';
import { SongMap } from '../src/catalog/schema';
import { execute, loadPlan, toQueryResult } from '../src/graph/engine';
import { type PackStatement, QUERIES, QUERY_IDS } from '../src/graph/queries';
import {
  accentBonus,
  endsPhraseOrSection,
  mulberry32,
  type PlanInput,
  type PlanSong,
  planRoutine,
  type QueryRunner,
  SCORE_WEIGHTS,
  scoreStep,
  supportedChoices,
} from '../src/planner/plan';
import { BEAM_WIDTH, type PlanResult, type Routine, type RoutineRequest } from '../src/planner/routine';
import { compile, move, pair, type Rec, state, syntheticCatalog } from './support/synthetic_catalog';

const root = fileURLToPath(new URL('..', import.meta.url));
const FIXTURE = join(root, 'tests/fixtures/same-state-extra-count');

beforeAll(() => {
  initSync({ module: readFileSync(join(root, 'node_modules/@relate/relate-wasm/relate_bg.wasm')) });
});

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const dbs: RelateDb[] = [];
afterAll(() => {
  for (const db of dbs.splice(0)) db.free();
});

interface Graph {
  catalog: Catalog;
  run: QueryRunner;
  /** Every statement the runner received, in order. */
  log: PackStatement[];
}

const graphOf = (catalog: Catalog): Graph => {
  const db = new RelateDb();
  dbs.push(db);
  loadPlan(db, graphBuild(catalog).plan);
  const log: PackStatement[] = [];
  const run: QueryRunner = async (s) => {
    log.push(s);
    return toQueryResult(s, execute(db, s));
  };
  return { catalog, run, log };
};

type SectionSpec = [id: string, kind: SongMap['sections'][number]['kind'], start: number, end: number];

/** A synthetic song map: evenly spaced beats, 4 s per block. Checked against the SongMap rules the planner relies on. */
const songOf = (sections: SectionSpec[], phrase_end_blocks: number[], id = 'synthetic-song'): PlanSong => {
  const n = sections.at(-1)![3];
  const song = {
    id,
    title: 'Synthetic song map (test fixture)',
    artist: 'None (synthetic)',
    licence: 'Synthetic test fixture, no audio',
    source_url: null,
    beats_s: Array.from({ length: n * 8 }, (_, i) => i * 0.5),
    blocks: Array.from({ length: n }, (_, i) => ({ index: i, start_s: i * 4, end_s: (i + 1) * 4 })),
    sections: sections.map(([sid, kind, start_block, end_block]) => ({ id: sid, kind, start_block, end_block })),
    phrase_end_blocks,
  };
  // The media work may add SongMap fields; only the fields the planner reads must be valid here.
  const parsed = SongMap.safeParse(song);
  const relevant = parsed.success
    ? []
    : parsed.error.issues.filter((i) => ['id', 'beats_s', 'blocks', 'sections', 'phrase_end_blocks'].includes(String(i.path[0])));
  expect(relevant).toEqual([]);
  return song;
};

const ctxOf = (g: Graph, song: PlanSong) => ({ run: g.run, song, catalog_hash: g.catalog.content_hash });

const base = (song: PlanSong, over: Partial<PlanInput> = {}): PlanInput => ({
  song_id: song.id,
  blocks: 4,
  max_level: 0,
  style: 'moderna',
  start_state: 'S_A',
  exclude: [],
  seed: 1,
  ...over,
});

const okRoutine = (r: PlanResult): Routine => {
  if (!r.ok) throw new Error(`expected a routine, got ${r.failure.code}: ${r.failure.message}`);
  return r.routine;
};
const moveIds = (r: Routine) => r.steps.map((s) => s.move_id);

/**
 * Independent check of a routine against the catalog itself (not the graph,
 * not the planner): exact blocks, block boundaries, sections, filters, and
 * every adjacent pair an approved CAN_FOLLOW with zero extra counts.
 */
const expectValid = (catalog: Catalog, song: PlanSong, request: RoutineRequest, routine: Routine) => {
  const byId = new Map(catalog.moves.map((m) => [m.id, m]));
  const pairs = new Map(catalog.can_follow.map((p) => [`${p.from}>${p.to}`, p]));
  const sectionOf = (b: number) => song.sections.findIndex((s) => s.start_block <= b && b < s.end_block);
  expect(routine.request).toEqual(request);
  expect(routine.catalog_hash).toBe(catalog.content_hash);
  let cursor = 0;
  routine.steps.forEach((step, i) => {
    const m = byId.get(step.move_id)!;
    expect(m, step.move_id).toBeDefined();
    expect(step.index).toBe(i);
    expect(step.start_block).toBe(cursor);
    expect(step.counts).toBe(m.counts);
    expect(step.block_count).toBe(m.counts / 8);
    expect([step.entry_state, step.exit_state]).toEqual([m.entry_state, m.exit_state]);
    expect(sectionOf(step.start_block + step.block_count - 1), `${step.move_id} crosses a section`).toBe(sectionOf(step.start_block));
    expect(song.sections[sectionOf(step.start_block)]).toMatchObject({ id: step.section_id, kind: step.section_kind });
    expect(m.level_rank).toBeLessThanOrEqual(request.max_level);
    expect(m.styles).toContain(request.style);
    expect(request.exclude).not.toContain(m.id);
    if (i === 0) {
      expect(step.pair_in).toBeNull();
      expect(step.entry_state).toBe(request.start_state);
    } else {
      const prev = routine.steps[i - 1]!;
      const p = pairs.get(`${prev.move_id}>${step.move_id}`);
      expect(p, `${prev.move_id} -> ${step.move_id} is not an approved pair`).toBeDefined();
      expect(p).toMatchObject({ id: step.pair_in, extra_counts: 0, reviewed: true, state: step.entry_state });
      expect(p!.cue).toMatch(/\S/);
      expect(p!.reviewer).toMatch(/\S/);
      expect(prev.exit_state).toBe(step.entry_state);
    }
    cursor += step.block_count;
  });
  expect(cursor).toBe(request.blocks);
  expect(routine.total_blocks).toBe(request.blocks);
  expect(routine.steps.at(-1)!.exit_state).toBe(request.end_state);
};

/** Brute-force feasibility straight from the catalog records, independent of the planner. */
const bruteFeasible = (catalog: Catalog, song: PlanSong, r: RoutineRequest): boolean => {
  if (r.blocks > song.blocks.length) return false;
  const allowed = (m: Catalog['moves'][number]) => m.level_rank <= r.max_level && m.styles.includes(r.style) && !r.exclude.includes(m.id);
  const sectionOf = (b: number) => song.sections.findIndex((s) => s.start_block <= b && b < s.end_block);
  const k = (m: Catalog['moves'][number]) => m.counts / 8;
  const fitsAt = (m: Catalog['moves'][number], c: number) => c + k(m) <= r.blocks && sectionOf(c) === sectionOf(c + k(m) - 1);
  const memo = new Map<string, boolean>();
  const done = (m: Catalog['moves'][number], c: number): boolean => {
    if (c === r.blocks) return m.exit_state === r.end_state;
    const key = `${m.id}@${c}`;
    if (!memo.has(key)) {
      const next = catalog.can_follow.filter((p) => p.from === m.id).map((p) => catalog.moves.find((x) => x.id === p.to)!);
      memo.set(key, next.some((n) => allowed(n) && fitsAt(n, c) && done(n, c + k(n))));
    }
    return memo.get(key)!;
  };
  return catalog.moves.some((m) => m.entry_state === r.start_state && allowed(m) && fitsAt(m, 0) && done(m, k(m)));
};

const fullRequest = (input: PlanInput): RoutineRequest => ({
  ...input,
  end_state: input.end_state ?? input.start_state,
  exclude: [...new Set(input.exclude)].sort(),
});

// ---------------------------------------------------------------------------
// Catalogs and song maps
// ---------------------------------------------------------------------------

const scored = (from: string, to: string, score: number): Rec => ({ ...pair(from, to), score });

/**
 * Three states, mixed durations, levels, styles, sections and moments. M309
 * starts and ends in S_A like M301 but has no pair record at all. M308 is
 * fusion only. M306 and M307 are intermediate; S_C is reachable only through them.
 */
const studioCatalog = () =>
  compile([
    state('S_A'),
    state('S_B'),
    state('S_C'),
    move('M301', 'S_A', 'S_A', { sections: ['intro', 'derecho', 'outro'] }),
    move('M302', 'S_A', 'S_B', { energy: 'medium', sections: ['derecho', 'majao'] }),
    move('M303', 'S_B', 'S_A', { energy: 'medium', sections: ['derecho', 'majao'] }),
    move('M304', 'S_A', 'S_A', { counts: 16, energy: 'medium', sections: ['derecho', 'majao'], moments: ['phrase_end'] }),
    move('M305', 'S_B', 'S_B', { energy: 'high', sections: ['majao', 'mambo'], moments: ['accent'] }),
    move('M306', 'S_A', 'S_C', { level: 'intermediate', energy: 'medium' }),
    move('M307', 'S_C', 'S_A', { level: 'intermediate', counts: 16, energy: 'high', sections: ['mambo'] }),
    move('M308', 'S_A', 'S_A', { styles: ['fusion'] }),
    move('M309', 'S_A', 'S_A'),
    scored('M301', 'M301', 0.7),
    scored('M301', 'M302', 0.9),
    scored('M301', 'M304', 0.85),
    scored('M301', 'M306', 0.8),
    scored('M301', 'M308', 0.9),
    scored('M302', 'M303', 0.9),
    scored('M302', 'M305', 0.8),
    scored('M303', 'M301', 0.9),
    scored('M303', 'M304', 0.8),
    scored('M303', 'M306', 0.75),
    scored('M304', 'M301', 0.85),
    scored('M304', 'M302', 0.8),
    scored('M305', 'M303', 0.85),
    scored('M305', 'M305', 0.6),
    scored('M306', 'M307', 0.9),
    scored('M307', 'M301', 0.85),
    scored('M308', 'M301', 0.9),
  ]);

/** Three interchangeable S_A moves with equal pair scores, except that M701 carries an accent moment. */
const tieCatalog = () =>
  compile([
    state('S_A'),
    move('M701', 'S_A', 'S_A', { moments: ['accent'] }),
    move('M702', 'S_A', 'S_A'),
    move('M703', 'S_A', 'S_A'),
    ...['M701', 'M702', 'M703'].flatMap((a) => ['M701', 'M702', 'M703'].map((b) => scored(a, b, 0.8))),
  ]);

/** Twelve blocks; the derecho section has an odd length, so a 16-count move cannot start at block 4. */
const studioSong = () =>
  songOf(
    [
      ['intro-1', 'intro', 0, 2],
      ['derecho-1', 'derecho', 2, 5],
      ['majao-1', 'majao', 5, 8],
      ['mambo-1', 'mambo', 8, 11],
      ['outro-1', 'outro', 11, 12],
    ],
    [3, 7, 9],
  );

// ---------------------------------------------------------------------------
// Determinism and validity
// ---------------------------------------------------------------------------

describe('planner: seeded and deterministic', () => {
  let g: Graph;
  let song: PlanSong;
  beforeAll(() => {
    g = graphOf(studioCatalog());
    song = studioSong();
  });

  it('a fixed seed gives a fixed routine', async () => {
    const input = base(song, { blocks: 8, seed: 42 });
    const first = okRoutine(await planRoutine(ctxOf(g, song), input));
    const second = okRoutine(await planRoutine(ctxOf(g, song), { ...input }));
    expect(second).toEqual(first);
    expect(moveIds(first)).toEqual(['M301', 'M301', 'M304', 'M302', 'M303', 'M304']);
    expect(first.steps.map((s) => [s.start_block, s.block_count, s.section_id])).toEqual([
      [0, 1, 'intro-1'], [1, 1, 'intro-1'], [2, 2, 'derecho-1'], [4, 1, 'derecho-1'], [5, 1, 'majao-1'], [6, 2, 'majao-1'],
    ]);
    expectValid(g.catalog, song, fullRequest(input), first);
  });

  it('a fixed seed gives a fixed routine where the seed decides between near-ties', async () => {
    const ties = graphOf(tieCatalog());
    const s8 = songOf([['a', 'derecho', 0, 8]], [3]);
    const plan = (seed: number) => planRoutine(ctxOf(ties, s8), base(s8, { blocks: 8, seed }));
    const routine = okRoutine(await plan(7));
    expect(okRoutine(await plan(7))).toEqual(routine);
    expect(moveIds(routine)).toEqual(['M703', 'M702', 'M703', 'M701', 'M703', 'M701', 'M702', 'M701']);
  });

  it('different seeds may give different routines, and every one is valid', async () => {
    for (let seed = 0; seed < 40; seed++) {
      const input = base(song, { blocks: 8, seed });
      expectValid(g.catalog, song, fullRequest(input), okRoutine(await planRoutine(ctxOf(g, song), input)));
    }
    // Near-ties are where the seed shows: M702 and M703 are interchangeable.
    const ties = graphOf(tieCatalog());
    const s8 = songOf([['a', 'derecho', 0, 8]], [3]);
    const seen = new Set<string>();
    for (let seed = 0; seed < 40; seed++) {
      const input = base(s8, { blocks: 8, seed });
      const routine = okRoutine(await planRoutine(ctxOf(ties, s8), input));
      expectValid(ties.catalog, s8, fullRequest(input), routine);
      seen.add(moveIds(routine).join(' '));
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  it('mulberry32 is reproducible and seed-dependent', () => {
    const a = mulberry32(7);
    const b = mulberry32(7);
    const c = mulberry32(8);
    const xs = Array.from({ length: 5 }, () => a());
    expect(Array.from({ length: 5 }, () => b())).toEqual(xs);
    expect(Array.from({ length: 5 }, () => c())).not.toEqual(xs);
    for (const x of xs) expect(x >= 0 && x < 1).toBe(true);
  });

  // **Validates: Requirements 1.1, 1.2, 1.3, 2.1, 2.4**
  it('property: over many seeds, levels and lengths, a routine exists exactly when one is possible, and is valid', async () => {
    let routines = 0;
    for (const max_level of [0, 1] as const) {
      for (const start_state of ['S_A', 'S_B', 'S_C']) {
        for (let blocks = 1; blocks <= 12; blocks++) {
          for (let seed = 0; seed < 6; seed++) {
            const input = base(song, { blocks, max_level, start_state, seed: (seed * 2654435761) >>> 0 });
            const request = fullRequest(input);
            const result = await planRoutine(ctxOf(g, song), input);
            expect(result.ok, `${canonicalOf(request)}`).toBe(bruteFeasible(g.catalog, song, request));
            if (!result.ok) {
              expect(result.failure.message).toMatch(/\S/);
              continue;
            }
            routines++;
            expectValid(g.catalog, song, request, result.routine);
            // M309 shares S_A with M301 but has no pair: it can only be a whole one-block routine.
            for (const s of result.routine.steps) if (s.move_id === 'M309') expect([s.index, blocks]).toEqual([0, 1]);
          }
        }
      }
    }
    expect(routines).toBeGreaterThan(200);
  }, 60_000);
});

const canonicalOf = (r: RoutineRequest) => JSON.stringify(r);

// ---------------------------------------------------------------------------
// Random catalogs: planner agrees with brute force
// ---------------------------------------------------------------------------

describe('planner: random catalogs', () => {
  // **Validates: Requirements 1.1, 1.4, 2.1, 2.2, 2.4**
  it('property: ok exactly when brute force finds a routine; every routine uses only approved pairs', async () => {
    const rand = mulberry32(20261203);
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;
    for (let run = 0; run < 15; run++) {
      const stateIds = ['S_A', 'S_B', 'S_C'].slice(0, 1 + Math.floor(rand() * 3));
      const moves = Array.from({ length: 2 + Math.floor(rand() * 6) }, (_, i) =>
        move(`M${String(601 + i)}`, pick(stateIds), pick(stateIds), {
          counts: pick([8, 8, 16]),
          level: pick(['beginner', 'intermediate']),
          sections: [pick(['derecho', 'majao', 'mambo'])],
          moments: pick([[], ['accent'], ['phrase_end']]),
        }),
      );
      const pairs: Rec[] = [];
      for (const a of moves) {
        for (const b of moves) {
          // About half of the boundary-consistent pairs get a record; the rest share states only.
          if (a.exit_state === b.entry_state && rand() < 0.5) pairs.push(scored(String(a.id), String(b.id), pick([0.7, 0.8, 0.9])));
        }
      }
      const g = graphOf(compile([...stateIds.map(state), ...moves, ...pairs]));
      const cut = 1 + Math.floor(rand() * 7);
      const song = songOf([['s1', 'derecho', 0, cut], ['s2', 'majao', cut, 8]], [pick([1, 3, 5])], `random-${run}`);
      for (let blocks = 1; blocks <= 8; blocks++) {
        const input = base(song, {
          blocks,
          max_level: pick([0, 1]),
          start_state: pick(stateIds),
          end_state: pick(stateIds),
          exclude: rand() < 0.3 ? [String(pick(moves).id)] : [],
          seed: Math.floor(rand() * 1000),
        });
        const request = fullRequest(input);
        const result = await planRoutine(ctxOf(g, song), input);
        expect(result.ok, `run ${run} ${canonicalOf(request)}`).toBe(bruteFeasible(g.catalog, song, request));
        if (result.ok) expectValid(g.catalog, song, request, result.routine);
        else expect(result.failure.suggestions.every((s) => /\S/.test(s))).toBe(true);
      }
    }
  }, 60_000);
});

// ---------------------------------------------------------------------------
// Impossible requests
// ---------------------------------------------------------------------------

describe('planner: impossible requests return a reason and never relax the request', () => {
  let g: Graph;
  let song: PlanSong;
  beforeAll(() => {
    g = graphOf(studioCatalog());
    song = studioSong();
  });
  const plan = (over: Partial<PlanInput>) => planRoutine(ctxOf(g, song), base(song, over));
  const failureOf = (r: PlanResult) => {
    if (r.ok) throw new Error(`expected a failure, got ${moveIds(r.routine).join(' ')}`);
    return r.failure;
  };

  it('an unknown start state', async () => {
    const f = failureOf(await plan({ start_state: 'S_NOWHERE' }));
    expect(f.code).toBe('unknown-state');
    expect(f.message).toContain('S_NOWHERE');
    expect(f.suggestions.length).toBeGreaterThan(0);
  });

  it('more blocks than the excerpt holds, with feasible lengths suggested', async () => {
    const f = failureOf(await plan({ blocks: 13 }));
    expect(f.code).toBe('not-enough-blocks');
    expect(f.message).toContain('12');
    expect(f.suggestions).toEqual([expect.stringMatching(/^Choose 10, 11 or 12 blocks instead/)]);
    for (const n of [10, 11, 12]) okRoutine(await plan({ blocks: n }));
  });

  it('every first move excluded: names each exclusion whose removal would work', async () => {
    const exclude = ['M309', 'M304', 'M302', 'M301'];
    const f = failureOf(await plan({ blocks: 4, exclude }));
    expect(f.code).toBe('no-first-move');
    expect(f.message).toContain('M301, M302, M304 or M309');
    // Each suggestion was checked by re-running feasibility; check it again here.
    const removable = f.suggestions.flatMap((s) => /^Remove (M\d+) from the exclusions\.$/.exec(s)?.[1] ?? []);
    expect(removable.length).toBeGreaterThan(0);
    for (const id of removable) okRoutine(await plan({ blocks: 4, exclude: exclude.filter((x) => x !== id) }));
    for (const id of exclude.filter((x) => !removable.includes(x))) {
      expect((await plan({ blocks: 4, exclude: exclude.filter((x) => x !== id) })).ok).toBe(false);
    }
    // Intermediate M306 starts in S_A, but M307 would then cross the intro boundary at
    // block 2, so a higher level is not offered: suggestions are proven, not guessed.
    expect(f.suggestions).not.toContain('Allow intermediate moves.');
    expect((await plan({ blocks: 4, exclude, max_level: 1 })).ok).toBe(false);
  });

  it('a level too low for the start state: offers intermediate, does not raise the level', async () => {
    const r = await plan({ start_state: 'S_C', blocks: 4, max_level: 0 });
    const f = failureOf(r);
    expect(f.code).toBe('no-first-move');
    expect(f.suggestions).toContain('Allow intermediate moves.');
    // Every query ran at the requested level, except the feasibility checks behind the suggestions.
    expect(r.traces[0]).toMatchObject({ id: 'first-move', params: { start_state: 'S_C', max_level: 0 } });
    const raised = okRoutine(await plan({ start_state: 'S_C', blocks: 4, max_level: 1 }));
    expectValid(g.catalog, song, fullRequest(base(song, { start_state: 'S_C', blocks: 4, max_level: 1 })), raised);
  });

  it('an unreachable resting state, with the start state offered instead', async () => {
    const f = failureOf(await plan({ blocks: 4, end_state: 'S_C' }));
    expect(f.code).toBe('no-complete-routine');
    expect(f.message).toContain('S_C');
    expect(f.suggestions).toContain('Allow intermediate moves.');
    expect(f.suggestions).toContain('End in the start state S_A instead of S_C.');
  });

  it('a style with no moves from the start state', async () => {
    const f = failureOf(await plan({ style: 'sensual' }));
    expect(f.code).toBe('no-first-move');
  });

  it('a malformed request or another song', async () => {
    for (const over of [{ blocks: 0 }, { blocks: 1.5 }, { seed: -1 }, { seed: 2 ** 32 }, { exclude: ['x'] }, { start_state: 'open two' }]) {
      expect(failureOf(await plan(over as Partial<PlanInput>)).code, JSON.stringify(over)).toBe('invalid-request');
    }
    expect(failureOf(await plan({ song_id: 'another-song' })).code).toBe('unknown-song');
  });
});

// ---------------------------------------------------------------------------
// Section boundaries
// ---------------------------------------------------------------------------

describe('planner: a 16-count move never crosses a section boundary', () => {
  const sixteens = (withEight: boolean) =>
    compile([
      state('S_A'),
      move('M501', 'S_A', 'S_A', { counts: 16 }),
      move('M502', 'S_A', 'S_A', { counts: 16 }),
      ...(withEight ? [move('M503', 'S_A', 'S_A')] : []),
      scored('M501', 'M502', 0.9),
      scored('M502', 'M501', 0.9),
      ...(withEight ? [scored('M501', 'M503', 0.7), scored('M503', 'M501', 0.7), scored('M502', 'M503', 0.7), scored('M503', 'M502', 0.7)] : []),
    ]);

  it('fills an odd-length section with an eight-count move', async () => {
    const g = graphOf(sixteens(true));
    const song = songOf([['a', 'derecho', 0, 3], ['b', 'majao', 3, 8]], []);
    for (let seed = 0; seed < 25; seed++) {
      const input = base(song, { blocks: 8, seed });
      const routine = okRoutine(await planRoutine(ctxOf(g, song), input));
      expectValid(g.catalog, song, fullRequest(input), routine);
      // Section a has three blocks, so it needs an eight-count move, and a step starts exactly at block 3.
      expect(routine.steps.some((s) => s.section_id === 'a' && s.block_count === 1)).toBe(true);
      expect(routine.steps.some((s) => s.start_block === 3)).toBe(true);
      expect(routine.steps.some((s) => s.start_block === 2 && s.block_count === 2)).toBe(false);
    }
  });

  it('with only 16-count moves, a boundary at block 3 makes 4 blocks impossible; at block 4 it is possible', async () => {
    const g = graphOf(sixteens(false));
    const odd = songOf([['a', 'derecho', 0, 3], ['b', 'majao', 3, 8]], [], 'odd');
    const even = songOf([['a', 'derecho', 0, 4], ['b', 'majao', 4, 8]], [], 'even');
    const fail = await planRoutine(ctxOf(g, odd), base(odd, { blocks: 4 }));
    expect(fail.ok).toBe(false);
    if (!fail.ok) {
      expect(fail.failure.code).toBe('no-complete-routine');
      expect(fail.failure.message).toMatch(/section boundary/);
      // Only 2 blocks fit before the boundary; anything longer leaves block 2 to a 16-count move.
      expect(fail.failure.suggestions).toEqual([expect.stringMatching(/^Choose 2 blocks instead/)]);
    }
    const routine = okRoutine(await planRoutine(ctxOf(g, even), base(even, { blocks: 4 })));
    expect(routine.steps.map((s) => [s.start_block, s.block_count])).toEqual([[0, 2], [2, 2]]);
  });
});

// ---------------------------------------------------------------------------
// Approved pairs only
// ---------------------------------------------------------------------------

describe('planner: matching states never permit a pair', () => {
  it('M104 starts where M101 and M103 end but has no pair: it is never a follow-up', async () => {
    const g = graphOf(syntheticCatalog());
    const song = songOf([['a', 'derecho', 0, 8]], [3, 7]);
    for (let blocks = 1; blocks <= 8; blocks++) {
      for (let seed = 0; seed < 8; seed++) {
        const input = base(song, { blocks, seed });
        const result = await planRoutine(ctxOf(g, song), input);
        expect(result.ok).toBe(bruteFeasible(g.catalog, song, fullRequest(input)));
        if (!result.ok) continue;
        expectValid(g.catalog, song, fullRequest(input), result.routine);
        for (const s of result.routine.steps) if (s.move_id === 'M104') expect([s.index, blocks]).toEqual([0, 2]);
      }
    }
  });

  it('recorded fixture: M030 never follows M002, although M002 ends in S_OPEN_TWO where M030 starts', async () => {
    const { notes, errors } = readVaultNotes(FIXTURE);
    expect(errors).toEqual([]);
    const compiled = compileCatalog(notes);
    if (!compiled.ok) throw new Error('the recorded fixture must compile');
    const g = graphOf(compiled.catalog);
    const song = songOf([['a', 'derecho', 0, 4]], []);
    const ctx = ctxOf(g, song);
    const input = (over: Partial<PlanInput>) => base(song, { start_state: 'S_OPEN_TWO', ...over });

    expect(moveIds(okRoutine(await planRoutine(ctx, input({ blocks: 1 }))))).toEqual(['M002']);
    expect(moveIds(okRoutine(await planRoutine(ctx, input({ blocks: 1, end_state: 'S_CROSS_HAND' }))))).toEqual(['M030']);
    for (const end_state of ['S_OPEN_TWO', 'S_CROSS_HAND']) {
      for (let blocks = 2; blocks <= 4; blocks++) {
        const r = await planRoutine(ctx, input({ blocks, end_state }));
        expect(r.ok, `${blocks} blocks to ${end_state}`).toBe(false);
        if (!r.ok) {
          expect(r.failure.code).toBe('no-complete-routine');
          expect(r.failure.suggestions).toEqual([expect.stringMatching(/^Choose 1 block instead/)]);
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Filters, one-step routines, accents, query pack only
// ---------------------------------------------------------------------------

describe('planner: filters, boundaries, accents and queries', () => {
  let g: Graph;
  let song: PlanSong;
  beforeAll(() => {
    g = graphOf(studioCatalog());
    song = studioSong();
  });

  it('respects exclusions, level and style', async () => {
    const used = new Set<string>();
    for (let seed = 0; seed < 20; seed++) {
      for (const blocks of [4, 8, 12]) {
        const excluded = okRoutine(await planRoutine(ctxOf(g, song), base(song, { blocks, seed, exclude: ['M302'] })));
        expect(moveIds(excluded)).not.toContain('M302');
        const beginner = okRoutine(await planRoutine(ctxOf(g, song), base(song, { blocks, seed })));
        expect(moveIds(beginner).some((id) => ['M306', 'M307', 'M308'].includes(id))).toBe(false);
        const intermediate = okRoutine(await planRoutine(ctxOf(g, song), base(song, { blocks, seed, max_level: 1 })));
        for (const id of moveIds(intermediate)) used.add(id);
        expect(moveIds(intermediate)).not.toContain('M308');
      }
    }
    // The intermediate moves are reachable and the planner does use them when allowed.
    expect(used.has('M306') && used.has('M307')).toBe(true);
  });

  it('one-step routines: entry is the start state, exit the resting state, no pair', async () => {
    const one = okRoutine(await planRoutine(ctxOf(g, song), base(song, { blocks: 1 })));
    expect(one.steps).toHaveLength(1);
    expect(one.steps[0]).toMatchObject({ entry_state: 'S_A', exit_state: 'S_A', pair_in: null, block_count: 1 });
    // Two blocks inside the intro: either one 16-count move or two eight-count moves.
    for (let seed = 0; seed < 10; seed++) {
      const two = okRoutine(await planRoutine(ctxOf(g, song), base(song, { blocks: 2, seed })));
      expectValid(g.catalog, song, fullRequest(base(song, { blocks: 2, seed })), two);
    }
    const synthetic = graphOf(syntheticCatalog());
    const short = songOf([['a', 'derecho', 0, 2]], []);
    const toB = okRoutine(await planRoutine(ctxOf(synthetic, short), base(short, { blocks: 1, end_state: 'S_B' })));
    expect(toB.steps.map((s) => [s.move_id, s.entry_state, s.exit_state, s.pair_in])).toEqual([['M102', 'S_A', 'S_B', null]]);
    const sixteen = okRoutine(await planRoutine(ctxOf(synthetic, short), base(short, { blocks: 2, exclude: ['M101', 'M102'] })));
    expect(sixteen.steps.map((s) => [s.move_id, s.block_count])).toEqual([['M104', 2]]);
  });

  it('accent bonus applies only to accent or phrase_end moves, only at labelled phrase or section endings', () => {
    const accent = { moments: ['accent'] };
    const phraseEnd = { moments: ['phrase_end'] };
    const plain = { moments: ['phrase_start', 'sustained'] };
    // studioSong: phrase ends 3, 7, 9; sections end at 1, 4, 7, 10, 11.
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].filter((b) => endsPhraseOrSection(song, b))).toEqual([1, 3, 4, 7, 9, 10, 11]);
    for (const b of [1, 3, 4, 7, 9, 10, 11]) {
      expect(accentBonus(accent, b, song)).toBe(SCORE_WEIGHTS.accent);
      expect(accentBonus(phraseEnd, b, song)).toBe(SCORE_WEIGHTS.accent);
      expect(accentBonus(plain, b, song)).toBe(0);
    }
    for (const b of [0, 2, 5, 6, 8]) expect(accentBonus(accent, b, song)).toBe(0);
    // A 16-count move is judged at its last block.
    const sixteen = { id: 'M304', counts: 16 as const, sections: ['majao'], moments: ['phrase_end'], energy_rank: 1 };
    const at = (start_block: number) => scoreStep({ move: sixteen, pair: { score: 0.8 }, start_block, section_kind: 'majao', previous: [], song });
    expect(at(6) - at(5)).toBeCloseTo(SCORE_WEIGHTS.accent); // last block 7 vs 6
  });

  it('scoring: pair score, section fit, energy and repetition', () => {
    const m = { id: 'M302', counts: 8 as const, sections: ['derecho'], moments: [], energy_rank: 1 };
    const s = (over: Partial<Parameters<typeof scoreStep>[0]>) =>
      scoreStep({ move: m, pair: { score: 0.9 }, start_block: 2, section_kind: 'derecho', previous: [], song, ...over });
    expect(s({}) - s({ pair: { score: 0.7 } })).toBeCloseTo(0.2 * SCORE_WEIGHTS.transition);
    expect(s({}) - s({ section_kind: 'majao' })).toBeCloseTo(SCORE_WEIGHTS.section_fit);
    expect(s({}) - s({ section_kind: 'mambo' })).toBeCloseTo(SCORE_WEIGHTS.section_fit + SCORE_WEIGHTS.energy / 2);
    expect(s({ previous: ['M301', 'M302'] }) - s({})).toBeCloseTo(SCORE_WEIGHTS.repeat_last);
    expect(s({ previous: ['M302', 'M301'] }) - s({})).toBeCloseTo(SCORE_WEIGHTS.repeat_recent);
    expect(s({ previous: ['M302', 'M301', 'M303', 'M304', 'M305'] })).toBeCloseTo(s({}));
    expect(BEAM_WIDTH).toBe(8);
  });

  it('places an accent move on a phrase ending rather than elsewhere when the rest is equal', async () => {
    const ap = graphOf(tieCatalog());
    const s8 = songOf([['a', 'derecho', 0, 8]], [3]);
    let atEnds = 0;
    let elsewhere = 0;
    for (let seed = 0; seed < 30; seed++) {
      const r = okRoutine(await planRoutine(ctxOf(ap, s8), base(s8, { blocks: 8, seed })));
      for (const st of r.steps) if (st.move_id === 'M701') (endsPhraseOrSection(s8, st.start_block) ? atEnds++ : elsewhere++);
      expect(r.steps.filter((st) => st.start_block === 3 || st.start_block === 7).map((st) => st.move_id)).toEqual(['M701', 'M701']);
    }
    expect(atEnds).toBe(60);
    expect(elsewhere).toBeLessThan(atEnds);
  });

  it('uses only query-pack statements, each run once per request and traced', async () => {
    const before = g.log.length;
    const result = await planRoutine(ctxOf(g, song), base(song, { blocks: 12, max_level: 1, seed: 9 }));
    okRoutine(result);
    const ran = g.log.slice(before);
    expect(ran.length).toBeGreaterThan(0);
    for (const s of ran) {
      expect(QUERY_IDS).toContain(s.id);
      expect(s.statement).toBe(QUERIES[s.id].statement);
    }
    expect(new Set(ran.map((s) => `${s.id} ${JSON.stringify(s.params)}`)).size).toBe(ran.length);
    expect(result.traces.map((t) => t.id)).toEqual(ran.map((s) => s.id));
    expect(result.traces.map((t) => t.params)).toEqual(ran.map((s) => s.params));
    expect(new Set(result.traces.map((t) => t.id))).toEqual(new Set(['first-move', 'follow-up-exit']));
    // Failures trace the queries behind their suggestions too.
    const failed = await planRoutine(ctxOf(g, song), base(song, { blocks: 13 }));
    expect(failed.ok).toBe(false);
    for (const t of failed.traces) expect(t.statement).toBe(QUERIES[t.id].statement);
  });
});

// ---------------------------------------------------------------------------
// Supported choices
// ---------------------------------------------------------------------------

describe('planner: supported choices', () => {
  it('lists exactly the feasible level, start state and length combinations', async () => {
    const g = graphOf(studioCatalog());
    const song = studioSong();
    const space = { levels: [0, 1] as const, start_states: ['S_A', 'S_B', 'S_C', 'S_NOWHERE'], lengths: [4, 8, 12, 13], style: 'moderna' as const };
    const { choices, traces } = await supportedChoices(g.run, song, space);
    expect(traces.length).toBeGreaterThan(0);
    for (const max_level of space.levels) {
      for (const start_state of space.start_states) {
        for (const blocks of space.lengths) {
          const input = base(song, { blocks, max_level, start_state });
          const listed = choices.some((c) => c.max_level === max_level && c.start_state === start_state && c.blocks === blocks);
          expect(listed, JSON.stringify(input)).toBe(bruteFeasible(g.catalog, song, fullRequest(input)));
          for (let seed = 0; seed < 3; seed++) {
            expect((await planRoutine(ctxOf(g, song), { ...input, seed })).ok).toBe(listed);
          }
        }
      }
    }
    expect(choices.some((c) => c.start_state === 'S_C' && c.max_level === 0)).toBe(false);
    expect(choices.some((c) => c.start_state === 'S_C' && c.max_level === 1)).toBe(true);
    expect(choices.some((c) => c.blocks === 13 || c.start_state === 'S_NOWHERE')).toBe(false);
  }, 60_000);
});
