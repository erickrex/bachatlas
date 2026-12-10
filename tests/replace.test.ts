// Replacement tests (task 13; plan §8, §9, §14; R3.1–R3.4).
// Every approved record here is synthetic test data with a placeholder
// reviewer. Nothing in this file approves a vault record.
//
// Each catalog is compiled from synthetic notes, built with build:graph's
// load plan and loaded into the real WASM engine in memory. Replacement reads
// the graph only through the query pack and checks results with the
// independent validator, using facts parsed from the same graph.json.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initSync, RelateDb } from '@relate/relate-wasm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Catalog, compileCatalog, readVaultNotes } from '../scripts/build_catalog';
import { graphBuild, graphFile, renderJson } from '../scripts/build_graph';
import { execute, loadPlan, toQueryResult } from '../src/graph/engine';
import { type PackStatement, QUERIES, QUERY_IDS, type QueryTrace } from '../src/graph/queries';
import { type PlanSong, planRoutine, type QueryRunner } from '../src/planner/plan';
import {
  applyReplacement,
  type Candidate,
  type CandidatesResult,
  type ReplaceContext,
  replacementCandidates,
} from '../src/planner/replace';
import type { Routine, RoutineRequest, RoutineStep } from '../src/planner/routine';
import { type CatalogFacts, catalogFacts, pairKey, validateRoutine } from '../src/planner/validate';
import { compile, move, notesOf, pair, type Rec, state } from './support/synthetic_catalog';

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
  facts: CatalogFacts;
  hash: string;
  run: QueryRunner;
  /** Every statement the runner received, in order. */
  log: PackStatement[];
}

const graphOf = (catalog: Catalog): Graph => {
  const file = JSON.parse(renderJson(graphFile(catalog, graphBuild(catalog)))) as ReturnType<typeof graphFile>;
  const db = new RelateDb();
  dbs.push(db);
  loadPlan(db, file.load);
  const log: PackStatement[] = [];
  const run: QueryRunner = async (s) => {
    log.push(s);
    return toQueryResult(s, execute(db, s));
  };
  return { catalog, facts: catalogFacts(file), hash: file.catalog_hash, run, log };
};

/** Eight blocks in two sections. */
const SONG: PlanSong = {
  id: 'synthetic-song',
  blocks: Array.from({ length: 8 }, (_, index) => ({ index, start_s: index * 4, end_s: (index + 1) * 4 })),
  sections: [
    { id: 'sec-a', kind: 'derecho', start_block: 0, end_block: 4 },
    { id: 'sec-b', kind: 'majao', start_block: 4, end_block: 8 },
  ],
  phrase_end_blocks: [3, 7],
};

const ctxOf = (g: Graph, facts: CatalogFacts = g.facts): ReplaceContext => ({ run: g.run, song: SONG, facts });

const scored = (from: string, to: string, score: number): Rec => ({ ...pair(from, to), score });

/**
 * Two states. Every pair whose boundaries match gets an approved record,
 * except for M409 and M410: they start and end in S_A like the others but no
 * pair record names them (the M104 case). M407 is intermediate, M408 sensual
 * only, M413 intermediate. Scores vary so ranking is visible.
 */
const replaceCatalog = () => {
  const moves = [
    move('M401', 'S_A', 'S_A'),
    move('M402', 'S_A', 'S_A'),
    move('M403', 'S_A', 'S_B'),
    move('M404', 'S_B', 'S_A'),
    move('M405', 'S_A', 'S_A', { counts: 16 }),
    move('M406', 'S_A', 'S_A', { counts: 16 }),
    move('M407', 'S_A', 'S_A', { level: 'intermediate' }),
    move('M408', 'S_A', 'S_A', { styles: ['sensual'] }),
    move('M409', 'S_A', 'S_A'),
    move('M410', 'S_A', 'S_A', { counts: 16 }),
    move('M412', 'S_A', 'S_B'),
    move('M413', 'S_A', 'S_B', { level: 'intermediate' }),
    move('M414', 'S_A', 'S_A'),
  ];
  const unpaired = new Set(['M409', 'M410']);
  const pairs: Rec[] = [];
  for (const a of moves) {
    for (const b of moves) {
      if (unpaired.has(String(a.id)) || unpaired.has(String(b.id)) || a.exit_state !== b.entry_state) continue;
      const n = Number(String(a.id).slice(1)) * 7 + Number(String(b.id).slice(1)) * 3;
      pairs.push(scored(String(a.id), String(b.id), 0.5 + (n % 5) / 10));
    }
  }
  return compile([state('S_A'), state('S_B'), ...moves, ...pairs]);
};

const request = (over: Partial<RoutineRequest> = {}): RoutineRequest => ({
  song_id: SONG.id,
  blocks: 0,
  max_level: 0,
  style: 'moderna',
  start_state: 'S_A',
  end_state: 'S_A',
  exclude: [],
  seed: 1,
  ...over,
});

/** A routine of the given moves, laid out from block 0 with catalog states and pairs. Checked valid. */
const routineOf = (g: Graph, ids: string[], over: Partial<RoutineRequest> = {}): Routine => {
  let cursor = 0;
  const steps: RoutineStep[] = ids.map((id, index) => {
    const m = g.catalog.moves.find((x) => x.id === id)!;
    const block_count = (m.counts / 8) as 1 | 2;
    const section = SONG.sections.find((s) => s.start_block <= cursor && cursor < s.end_block)!;
    const prev = ids[index - 1];
    const step: RoutineStep = {
      index,
      move_id: id,
      start_block: cursor,
      block_count,
      counts: m.counts as 8 | 16,
      entry_state: m.entry_state,
      exit_state: m.exit_state,
      pair_in: prev === undefined ? null : (g.facts.pairs.get(pairKey(prev, id))?.id ?? null),
      section_id: section.id,
      section_kind: section.kind,
    };
    cursor += block_count;
    return step;
  });
  const routine: Routine = { request: request({ blocks: cursor, ...over }), catalog_hash: g.hash, steps, total_blocks: cursor };
  expect(validateRoutine(routine, g.facts, SONG), `fixture routine ${ids.join(' ')}`).toEqual({ ok: true });
  return routine;
};

const okCandidates = (r: CandidatesResult) => {
  if (!r.ok) throw new Error(`expected candidates, got ${r.failure.code}: ${r.failure.message}`);
  return r;
};
const idsOf = (cs: readonly Candidate[]) => cs.map((c) => c.move.id);

/**
 * Independent checks on one candidate: same duration and position, both
 * neighbours joined by approved pairs in the catalog facts, boundary states
 * kept, filters respected, ranking as the query's ORDER BY.
 */
const expectCandidate = (g: Graph, routine: Routine, i: number, c: Candidate) => {
  const old = routine.steps[i]!;
  const { request: r, steps } = routine;
  const m = g.facts.moves.get(c.move.id)!;
  expect(c.move.id).not.toBe(old.move_id);
  expect(m.counts).toBe(old.counts);
  expect(c.step).toMatchObject({
    index: i,
    start_block: old.start_block,
    block_count: old.block_count,
    counts: old.counts,
    section_id: old.section_id,
    section_kind: old.section_kind,
    move_id: c.move.id,
    entry_state: m.entry[0],
    exit_state: m.exit[0],
  });
  expect(m.level_rank).toBeLessThanOrEqual(r.max_level);
  expect(m.styles).toContain(r.style);
  expect(r.exclude).not.toContain(c.move.id);
  const approved = (from: string, to: string, record: Candidate['incoming']) => {
    const p = g.facts.pairs.get(pairKey(from, to));
    expect(p, `${from} -> ${to} must be an approved pair`).toBeDefined();
    expect(p).toMatchObject({ reviewed: true, extra_counts: 0, id: record!.id });
    expect(p!.cue).toMatch(/\S/);
    expect(p!.reviewer).toMatch(/\S/);
    expect(record).toMatchObject({ cue: p!.cue, reviewer: p!.reviewer, reviewed: true, extra_counts: 0 });
    expect(record!.reasons.length).toBeGreaterThan(0);
  };
  if (i === 0) {
    expect(c.incoming).toBeNull();
    expect(c.step.pair_in).toBeNull();
    expect(c.entry.id).toBe(r.start_state);
  } else {
    approved(steps[i - 1]!.move_id, c.move.id, c.incoming);
    expect(c.step.pair_in).toBe(c.incoming!.id);
    expect(c.entry.id).toBe(steps[i - 1]!.exit_state);
  }
  if (i === steps.length - 1) {
    expect(c.outgoing).toBeNull();
    expect(c.exit.id).toBe(r.end_state);
  } else {
    approved(c.move.id, steps[i + 1]!.move_id, c.outgoing);
    expect(c.exit.id).toBe(steps[i + 1]!.entry_state);
  }
};

/** Candidates in the query's order: summed pair score descending, then move ID. */
const expectRanked = (cs: readonly Candidate[]) => {
  const key = (c: Candidate) => (c.incoming?.score ?? 0) + (c.outgoing?.score ?? 0);
  const sorted = [...cs].sort((a, b) => key(b) - key(a) || (a.move.id < b.move.id ? -1 : 1));
  expect(idsOf(cs)).toEqual(idsOf(sorted));
};

/** Apply each candidate and check the result; returns the routines. */
const applyAll = async (g: Graph, routine: Routine, i: number, cs: readonly Candidate[]) => {
  const snapshot = structuredClone(routine);
  const out: Routine[] = [];
  for (const c of cs) {
    const applied = await applyReplacement(ctxOf(g), routine, i, c.move.id);
    if (!applied.ok) throw new Error(`${c.move.id}: ${applied.failure.message}`);
    expect(validateRoutine(applied.routine, g.facts, SONG)).toEqual({ ok: true });
    expect(applied.routine.steps[i]).toEqual(c.step);
    expect(applied.routine.steps.map((s) => [s.index, s.start_block, s.block_count, s.section_id])).toEqual(
      routine.steps.map((s) => [s.index, s.start_block, s.block_count, s.section_id]),
    );
    // Only this step changes, and the next step's incoming pair.
    applied.routine.steps.forEach((s, j) => {
      if (j !== i && j !== i + 1) expect(s).toEqual(routine.steps[j]);
      if (j === i + 1) expect({ ...s, pair_in: null }).toEqual({ ...routine.steps[j]!, pair_in: null });
    });
    expect(applied.routine.request).toEqual(routine.request);
    expect(applied.routine.total_blocks).toBe(routine.total_blocks);
    out.push(applied.routine);
  }
  expect(routine).toEqual(snapshot);
  return out;
};

// ---------------------------------------------------------------------------
// Positions
// ---------------------------------------------------------------------------

describe('replacement by position', () => {
  let g: Graph;
  beforeAll(() => {
    g = graphOf(replaceCatalog());
  });

  it('a middle step: approved pairs with both neighbours, same duration and position', async () => {
    const routine = routineOf(g, ['M401', 'M402', 'M403', 'M404']);
    const r = okCandidates(await replacementCandidates(ctxOf(g), routine, 1));
    expect(r.position).toBe('middle');
    expect(r.query).toBe('replacement');
    expect(r.dropped).toEqual([]);
    // 8-count S_A -> S_A, beginner, moderna, paired both ways. Not M402 itself,
    // not intermediate M407, not sensual M408, not unpaired M409, not 16-count M405.
    expect(new Set(idsOf(r.candidates))).toEqual(new Set(['M401', 'M414']));
    expectRanked(r.candidates);
    for (const c of r.candidates) {
      expectCandidate(g, routine, 1, c);
      expect(c.trace.id).toBe('replacement');
      expect(c.trace.params).toMatchObject({ before: 'M401', after: 'M403', counts: 8, max_level: 0, style: 'moderna', exclude: ['M402'] });
    }
    const applied = await applyAll(g, routine, 1, r.candidates);
    // The next step's incoming pair is recomputed for the new move.
    for (const [k, a] of applied.entries()) expect(a.steps[2]!.pair_in).toBe(r.candidates[k]!.outgoing!.id);
  });

  it('the first step keeps the start state and pairs into the next move', async () => {
    const routine = routineOf(g, ['M401', 'M403', 'M404', 'M402']);
    const r = okCandidates(await replacementCandidates(ctxOf(g), routine, 0));
    expect([r.position, r.query]).toEqual(['first', 'first-step']);
    expect(new Set(idsOf(r.candidates))).toEqual(new Set(['M402', 'M414']));
    const byOutgoing = [...r.candidates].sort((a, b) => b.outgoing!.score - a.outgoing!.score || (a.move.id < b.move.id ? -1 : 1));
    expect(idsOf(r.candidates)).toEqual(idsOf(byOutgoing));
    for (const c of r.candidates) {
      expectCandidate(g, routine, 0, c);
      expect(c.entry.id).toBe('S_A');
      expect(c.trace.params).toMatchObject({ start_state: 'S_A', after: 'M403', counts: 8, exclude: ['M401'] });
    }
    await applyAll(g, routine, 0, r.candidates);
  });

  it('the last step keeps the resting state, including one that differs from the start state', async () => {
    const routine = routineOf(g, ['M401', 'M403', 'M404', 'M402']);
    const r = okCandidates(await replacementCandidates(ctxOf(g), routine, 3));
    expect([r.position, r.query]).toEqual(['last', 'last-step']);
    expect(new Set(idsOf(r.candidates))).toEqual(new Set(['M401', 'M414']));
    for (const c of r.candidates) expectCandidate(g, routine, 3, c);
    await applyAll(g, routine, 3, r.candidates);

    const toB = routineOf(g, ['M401', 'M403'], { end_state: 'S_B' });
    const last = okCandidates(await replacementCandidates(ctxOf(g), toB, 1));
    expect(idsOf(last.candidates)).toEqual(['M412']);
    expect(last.candidates[0]!.exit.id).toBe('S_B');
    expect(last.candidates[0]!.trace.params).toMatchObject({ before: 'M401', end_state: 'S_B' });
    expectCandidate(g, toB, 1, last.candidates[0]!);
    await applyAll(g, toB, 1, last.candidates);
  });

  it('a one-step routine applies both boundary rules and needs no pair', async () => {
    const routine = routineOf(g, ['M401'], { blocks: 1 });
    const r = okCandidates(await replacementCandidates(ctxOf(g), routine, 0));
    expect([r.position, r.query]).toEqual(['only', 'only-step']);
    // No pair is involved, so M409 (which has no pair records) is a valid whole routine.
    expect(idsOf(r.candidates)).toEqual(['M402', 'M409', 'M414']);
    for (const c of r.candidates) {
      expectCandidate(g, routine, 0, c);
      expect([c.incoming, c.outgoing, c.step.pair_in]).toEqual([null, null, null]);
    }
    await applyAll(g, routine, 0, r.candidates);

    const toB = routineOf(g, ['M403'], { blocks: 1, end_state: 'S_B' });
    expect(idsOf(okCandidates(await replacementCandidates(ctxOf(g), toB, 0)).candidates)).toEqual(['M412']);
    const higher = routineOf(g, ['M403'], { blocks: 1, end_state: 'S_B', max_level: 1 });
    expect(idsOf(okCandidates(await replacementCandidates(ctxOf(g), higher, 0)).candidates)).toEqual(['M412', 'M413']);
  });

  it('a 16-count step stays 16 counts, two blocks, in place', async () => {
    for (const [ids, i] of [[['M405', 'M401', 'M402'], 0], [['M401', 'M405', 'M402'], 1], [['M401', 'M402', 'M405'], 2]] as const) {
      const routine = routineOf(g, [...ids]);
      const r = okCandidates(await replacementCandidates(ctxOf(g), routine, i));
      // M406 only: M410 is a 16-count S_A move with no pair record.
      expect(idsOf(r.candidates)).toEqual(['M406']);
      expect(r.candidates[0]!.step).toMatchObject({ counts: 16, block_count: 2, start_block: routine.steps[i]!.start_block });
      expectCandidate(g, routine, i, r.candidates[0]!);
      await applyAll(g, routine, i, r.candidates);
    }
    // Eight-count steps are never offered a 16-count move, and the reverse.
    const eight = okCandidates(await replacementCandidates(ctxOf(g), routineOf(g, ['M401', 'M402', 'M401']), 1));
    expect(eight.candidates.every((c) => c.move.counts === 8)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Filters and approval
// ---------------------------------------------------------------------------

describe('replacement respects the request and approval', () => {
  let g: Graph;
  beforeAll(() => {
    g = graphOf(replaceCatalog());
  });

  it('never offers an excluded move', async () => {
    const routine = routineOf(g, ['M401', 'M402', 'M403', 'M404'], { exclude: ['M414'] });
    const r = okCandidates(await replacementCandidates(ctxOf(g), routine, 1));
    expect(idsOf(r.candidates)).toEqual(['M401']);
    expect(r.candidates[0]!.trace.params).toMatchObject({ exclude: ['M402', 'M414'] });
    const refused = await applyReplacement(ctxOf(g), routine, 1, 'M414');
    expect(refused.ok).toBe(false);
  });

  it('respects level and style: intermediate only when allowed, sensual-only never in moderna', async () => {
    const beginner = routineOf(g, ['M401', 'M402', 'M401']);
    const intermediate = routineOf(g, ['M401', 'M402', 'M401'], { max_level: 1 });
    const b = okCandidates(await replacementCandidates(ctxOf(g), beginner, 1));
    const i = okCandidates(await replacementCandidates(ctxOf(g), intermediate, 1));
    expect(idsOf(b.candidates)).not.toContain('M407');
    expect(idsOf(i.candidates)).toContain('M407');
    for (const r of [b, i]) expect(idsOf(r.candidates)).not.toContain('M408');
    expect(new Set(idsOf(i.candidates))).toEqual(new Set([...idsOf(b.candidates), 'M407']));
    for (const c of i.candidates) expectCandidate(g, intermediate, 1, c);
  });

  it('a move that shares both states but has no approved pair (M104 style) is never offered next to another move', async () => {
    for (const [ids, i] of [[['M401', 'M402', 'M401'], 1], [['M401', 'M402'], 0], [['M401', 'M402'], 1]] as const) {
      const routine = routineOf(g, [...ids]);
      const r = okCandidates(await replacementCandidates(ctxOf(g), routine, i));
      expect(idsOf(r.candidates)).not.toContain('M409');
      const refused = await applyReplacement(ctxOf(g), routine, i, 'M409');
      expect(refused.ok).toBe(false);
      if (!refused.ok) {
        expect(refused.failure.code).toBe('no-replacement');
        expect(refused.failure.message).toContain('M409');
        expect(refused.routine).toBe(routine);
      }
    }
  });

  it('recorded fixture: M030 is never offered after M002, although M002 ends where M030 starts', async () => {
    const { notes, errors } = readVaultNotes(FIXTURE);
    expect(errors).toEqual([]);
    // Synthetic additions: M031 has the same boundaries as M030 and an approved pair from M002.
    const extra = notesOf([move('M031', 'S_OPEN_TWO', 'S_CROSS_HAND'), pair('M002', 'M031')]);
    const compiled = compileCatalog(new Map([...notes, ...extra]));
    if (!compiled.ok) throw new Error(compiled.errors.map((e) => e.message).join('\n'));
    expect(compiled.catalog.can_follow.map((p) => `${p.from}>${p.to}`)).toEqual(['M002>M031']);
    const fx = graphOf(compiled.catalog);
    const routine = routineOf(fx, ['M002', 'M031'], { start_state: 'S_OPEN_TWO', end_state: 'S_CROSS_HAND' });
    const snapshot = structuredClone(routine);

    const r = await replacementCandidates(ctxOf(fx), routine, 1);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.failure.code).toBe('no-replacement');
      expect(r.failure.message).toContain('M002');
      expect(r.failure.message).toContain('S_CROSS_HAND');
      expect(r.dropped).toEqual([]);
    }
    const refused = await applyReplacement(ctxOf(fx), routine, 1, 'M030');
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.routine).toEqual(snapshot);
    expect(routine).toEqual(snapshot);
  });
});

// ---------------------------------------------------------------------------
// No candidate, rejected applications, no mutation
// ---------------------------------------------------------------------------

describe('replacement refuses with a reason and keeps the routine', () => {
  let g: Graph;
  beforeAll(() => {
    g = graphOf(replaceCatalog());
  });

  it('no candidate: explains why, and each suggestion is proven, not applied', async () => {
    const routine = routineOf(g, ['M401', 'M403', 'M404'], { exclude: ['M412'] });
    const snapshot = structuredClone(routine);
    const r = await replacementCandidates(ctxOf(g), routine, 1);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.failure.code).toBe('no-replacement');
    expect(r.failure.message).toBe(
      'No replacement for step 2 (M403): no other reviewed 8-count moderna move at beginner level or below ' +
        'has approved pairs both from M401 before it and into M404 after it once M412 is excluded.',
    );
    expect(r.failure.suggestions).toEqual([
      'Remove M412 from the exclusions.',
      'Allow intermediate moves.',
      expect.stringMatching(/^Generate the routine again with another seed/),
    ]);
    expect(routine).toEqual(snapshot);
    // The main query ran at the routine's own settings; suggestions re-queried with one change each.
    expect(r.traces[0]).toMatchObject({ id: 'replacement', params: { max_level: 0, exclude: ['M403', 'M412'] } });
    // Prove each suggestion independently.
    const removed = routineOf(g, ['M401', 'M403', 'M404']);
    expect(idsOf(okCandidates(await replacementCandidates(ctxOf(g), removed, 1)).candidates)).toEqual(['M412']);
    const raised = routineOf(g, ['M401', 'M403', 'M404'], { exclude: ['M412'], max_level: 1 });
    expect(idsOf(okCandidates(await replacementCandidates(ctxOf(g), raised, 1)).candidates)).toEqual(['M413']);
  });

  it('no candidate at a boundary, with nothing to remove or raise', async () => {
    const routine = routineOf(g, ['M401', 'M403', 'M404']);
    const r = await replacementCandidates(ctxOf(g), routine, 2);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.failure.code).toBe('no-replacement');
    expect(r.failure.message).toBe(
      'No replacement for step 3 (M404): no other reviewed 8-count moderna move at beginner level or below ' +
        'has an approved pair from M403 before it and ends in the resting state S_A.',
    );
    expect(r.failure.suggestions).toEqual([expect.stringMatching(/^Generate the routine again with another seed/)]);
  });

  it('apply rejects a move the query does not offer and returns the original unchanged', async () => {
    const routine = routineOf(g, ['M401', 'M402', 'M403', 'M404']);
    const snapshot = structuredClone(routine);
    for (const id of ['M405', 'M407', 'M408', 'M409', 'M403', 'M999']) {
      const res = await applyReplacement(ctxOf(g), routine, 1, id);
      expect(res.ok, id).toBe(false);
      if (res.ok) continue;
      expect(res.failure.code).toBe('no-replacement');
      expect(res.failure.message).toMatch(new RegExp(`^${id} cannot replace step 2 \\(M402\\)`));
      expect(res.routine).toBe(routine);
    }
    const same = await applyReplacement(ctxOf(g), routine, 1, 'M402');
    expect(same.ok ? null : same.failure.code).toBe('invalid-request');
    for (const i of [-1, 4, 1.5]) {
      expect((await replacementCandidates(ctxOf(g), routine, i)).ok).toBe(false);
      const res = await applyReplacement(ctxOf(g), routine, i, 'M414');
      expect(res.ok ? null : res.failure.code).toBe('invalid-request');
    }
    expect(routine).toEqual(snapshot);
  });

  it('apply re-validates: a candidate the catalog facts reject is dropped and cannot be applied', async () => {
    const routine = routineOf(g, ['M401', 'M402', 'M403', 'M404']);
    const snapshot = structuredClone(routine);
    // Facts in which M401 -> M414 is not reviewed; the graph still has it approved.
    const pairs = new Map(g.facts.pairs);
    const key = pairKey('M401', 'M414');
    pairs.set(key, { ...pairs.get(key)!, reviewed: false });
    const facts: CatalogFacts = { ...g.facts, pairs };

    const r = okCandidates(await replacementCandidates(ctxOf(g, facts), routine, 1));
    expect(idsOf(r.candidates)).toEqual(['M401']);
    expect(r.dropped.map((d) => [d.move_id, d.violations.map((v) => v.code)])).toEqual([['M414', ['pair-not-reviewed']]]);

    const res = await applyReplacement(ctxOf(g, facts), routine, 1, 'M414');
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.failure.code).toBe('validation-failed');
      expect(res.failure.message).toContain('not reviewed');
      expect(res.routine).toBe(routine);
    }
    expect(routine).toEqual(snapshot);
    // Every row dropped: no candidate, with the validator's reason.
    pairs.set(pairKey('M401', 'M401'), { ...pairs.get(pairKey('M401', 'M401'))!, reviewed: false });
    const none = await replacementCandidates(ctxOf(g, facts), routine, 1);
    expect(none.ok).toBe(false);
    if (!none.ok) {
      expect(none.failure.code).toBe('no-replacement');
      expect(none.failure.message).toMatch(/fail validation/);
      expect(none.dropped).toHaveLength(2);
    }
  });

  it('an invalid input routine is refused before any replacement', async () => {
    const routine = routineOf(g, ['M401', 'M402', 'M403', 'M404']);
    const broken: Routine = { ...routine, steps: routine.steps.map((s, j) => (j === 2 ? { ...s, pair_in: null } : s)) };
    const r = await replacementCandidates(ctxOf(g), broken, 1);
    expect(r.ok ? null : r.failure.code).toBe('validation-failed');
    const a = await applyReplacement(ctxOf(g), broken, 1, 'M414');
    expect(a.ok ? null : a.failure.code).toBe('validation-failed');
    if (!a.ok) expect(a.routine).toBe(broken);
  });

  it('every trace is a query-pack query, and the main query matches the position', async () => {
    const routine = routineOf(g, ['M401', 'M403', 'M404', 'M402'], { exclude: ['M414'] });
    const before = g.log.length;
    const traces: QueryTrace[] = [];
    for (let i = 0; i < routine.steps.length; i++) {
      const r = await replacementCandidates(ctxOf(g), routine, i);
      traces.push(...r.traces);
      expect(r.traces[0]!.id).toBe(['first-step', 'replacement', 'replacement', 'last-step'][i]);
      if (r.ok) for (const c of r.candidates) expect(c.trace).toEqual(r.traces[0]);
      const a = await applyReplacement(ctxOf(g), routine, i, 'M402');
      traces.push(...a.traces);
    }
    const ran = g.log.slice(before);
    expect(ran.length).toBe(traces.length);
    for (const [k, s] of ran.entries()) {
      expect(QUERY_IDS).toContain(s.id);
      expect(s.statement).toBe(QUERIES[s.id].statement);
      expect(traces[k]).toMatchObject({ id: s.id, statement: s.statement, params: s.params });
    }
    expect(new Set(ran.map((s) => s.id))).toEqual(new Set(['first-step', 'replacement', 'last-step']));
  });
});

// ---------------------------------------------------------------------------
// Property: every offered replacement yields a valid routine
// ---------------------------------------------------------------------------

describe('replacement over planned routines', () => {
  // **Validates: Requirements 3.1, 3.2, 3.4**
  it('property: for every step of many planned routines, every candidate applied passes the validator', async () => {
    const g = graphOf(replaceCatalog());
    const planCtx = { run: g.run, song: SONG, catalog_hash: g.hash };
    let routines = 0;
    let offered = 0;
    let refused = 0;
    const positions = new Set<string>();
    for (const blocks of [1, 2, 3, 4, 5, 8]) {
      for (const max_level of [0, 1] as const) {
        for (const end_state of ['S_A', 'S_B']) {
          for (const exclude of [[], ['M402'], ['M414', 'M412']]) {
            for (const seed of [0, 3, 99]) {
              const planned = await planRoutine(planCtx, { song_id: SONG.id, blocks, max_level, style: 'moderna', start_state: 'S_A', end_state, exclude, seed });
              if (!planned.ok) continue;
              routines++;
              const routine = planned.routine;
              const snapshot = structuredClone(routine);
              for (let i = 0; i < routine.steps.length; i++) {
                const r = await replacementCandidates(ctxOf(g), routine, i);
                expect(r.dropped).toEqual([]);
                if (!r.ok) {
                  expect(r.failure.code).toBe('no-replacement');
                  expect(r.failure.message).toMatch(/\S/);
                  refused++;
                  continue;
                }
                positions.add(r.position);
                expectRanked(r.candidates);
                for (const c of r.candidates) {
                  expectCandidate(g, routine, i, c);
                  if (routine.steps.length > 1) expect(['M409', 'M410']).not.toContain(c.move.id);
                }
                offered += (await applyAll(g, routine, i, r.candidates)).length;
              }
              expect(routine).toEqual(snapshot);
            }
          }
        }
      }
    }
    expect(routines).toBeGreaterThan(50);
    expect(offered).toBeGreaterThan(200);
    expect(refused).toBeGreaterThan(0);
    expect(positions).toEqual(new Set(['middle', 'first', 'last', 'only']));
  }, 120_000);
});
