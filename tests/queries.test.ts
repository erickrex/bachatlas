// Query pack tests (plan §8, §9; R2.1, R2.2, R3.1, R4.2).
// Every approved record here is synthetic test data with a placeholder
// reviewer. Nothing in this file approves a vault record.
//
// Each fixture is built with `build:graph` into a temporary output root. The
// WASM engine loads the written graph.json exactly as the browser worker does;
// the native engine opens the written .rl store read-only in a child process
// (the native client has no close(), so one process cannot open two stores).
// Every query runs on both, and the results must match before any
// expectation is checked.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initSync, RelateDb } from '@relate/relate-wasm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Catalog, compileCatalog, readVaultNotes, renderCatalog } from '../scripts/build_catalog';
import { type GraphFile, graphBuild, OUTPUTS } from '../scripts/build_graph';
import { canonical } from '../scripts/verify_store';
import { execute, loadPlan } from '../src/graph/engine';
import type { ParitySample } from '../src/graph/parity';
import type { Envelope, QueryResult, Row } from '../src/graph/protocol';
import {
  decodeRows,
  explanationQuery,
  firstMoveQuery,
  firstStepQuery,
  followUpExitQuery,
  followUpQuery,
  lastStepQuery,
  moveDetailQuery,
  onlyStepQuery,
  type PackStatement,
  parityCases,
  QUERIES,
  QUERY_IDS,
  type QueryId,
  replacementQuery,
  traceOf,
  withoutInternalIds,
} from '../src/graph/queries';
import { compile, move, pair, type Rec, state, syntheticCatalog } from './support/synthetic_catalog';

const root = fileURLToPath(new URL('..', import.meta.url));
const BUILD = join(root, 'scripts/build_graph.ts');
const RELATE_NATIVE = join(root, 'node_modules/@relate/relate');
const FIXTURE = join(root, 'tests/fixtures/same-state-extra-count');

beforeAll(() => {
  initSync({ module: readFileSync(join(root, 'node_modules/@relate/relate-wasm/relate_bg.wasm')) });
});

// ---------------------------------------------------------------------------
// Fixtures on both engines
// ---------------------------------------------------------------------------

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Build graph.json and a fresh .rl store for a catalog. */
const buildOutputs = (catalog: Catalog) => {
  const dir = mkdtempSync(join(tmpdir(), 'bachatlas-queries-'));
  temps.push(dir);
  const catalogFile = join(dir, 'catalog.json');
  writeFileSync(catalogFile, renderCatalog(catalog), 'utf-8');
  const out = join(dir, 'out');
  const run = spawnSync(process.execPath, [BUILD, '--catalog', catalogFile, '--out-root', out], { encoding: 'utf-8' });
  if (run.status !== 0) throw new Error(`build_graph failed:\n${run.stderr}`);
  return { dir, out };
};

type Run = { ok: true; columns: string[]; rows: Row[]; stats: Record<string, unknown> } | { ok: false; error: string };

/** Run statements on the native store, read-only, in a child process. A RelateError is reported as a failed run. */
const runNative = (dir: string, out: string, statements: PackStatement[]): Run[] => {
  const queries = join(dir, 'queries.json');
  const results = join(dir, 'results.json');
  writeFileSync(queries, JSON.stringify(statements), 'utf-8');
  const code = `
    const { Database } = require(process.env.RELATE_NATIVE);
    const fs = require('node:fs');
    const conn = Database.open(process.env.STORE, { readOnly: true }).connect();
    const runs = JSON.parse(fs.readFileSync(process.env.QUERIES, 'utf-8')).map((q) => {
      try {
        const r = conn.query(q.statement, q.params === null ? undefined : q.params);
        return { ok: true, columns: r.columns, rows: r.rows, stats: r.stats };
      } catch (e) {
        return { ok: false, error: String(e && e.code) + ' ' + String(e && e.message) };
      }
    });
    fs.writeFileSync(process.env.RESULTS, JSON.stringify(runs, (k, v) => (typeof v === 'bigint' ? { $int64: String(v) } : v)));`;
  const child = spawnSync(process.execPath, ['--input-type=commonjs', '-e', code], {
    encoding: 'utf-8',
    env: { ...process.env, RELATE_NATIVE, STORE: join(out, OUTPUTS.store), QUERIES: queries, RESULTS: results },
  });
  if (child.status !== 0) throw new Error(`native run failed:\n${child.stderr}`);
  return JSON.parse(readFileSync(results, 'utf-8')) as Run[];
};

/** A WASM store loaded from the written graph.json through the worker's loadPlan. */
const loadWasm = (out: string) => {
  const graph = JSON.parse(readFileSync(join(out, OUTPUTS.graph), 'utf-8')) as GraphFile;
  const db = new RelateDb();
  loadPlan(db, graph.load);
  return db;
};

/** Run on WASM; engine.execute throws when the envelope's `error` is set. */
const runWasm = (db: RelateDb, s: PackStatement): Run => {
  try {
    const e: Envelope = execute(db, s);
    return { ok: true, columns: e.columns, rows: e.rows, stats: e.stats };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
};

const sampleOf = (catalog: Catalog): ParitySample => ({
  states: catalog.states.map((s) => s.id).sort(),
  moves: [...catalog.moves]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((m) => ({ id: m.id, counts: m.counts, level_rank: m.level_rank, styles: [...m.styles], entry: m.entry_state, exit: m.exit_state })),
  pairs: [...catalog.can_follow].sort((a, b) => (a.id < b.id ? -1 : 1)).map((p) => ({ id: p.id, from: p.from, to: p.to })),
});

const isWrite = (stats: Record<string, unknown>) => Object.values(stats).some((v) => typeof v === 'number' && v !== 0);

interface Fixture {
  catalog: Catalog;
  /** Run statements on both engines, require identical results, and return them as QueryResults. */
  run(statements: PackStatement[]): QueryResult[];
  /** The parity cases' statements and their results. */
  packResults: { statement: PackStatement; result: QueryResult }[];
}

const fixture = (catalog: Catalog, extra: PackStatement[] = []): Fixture => {
  const { dir, out } = buildOutputs(catalog);
  const db = loadWasm(out);
  const run = (statements: PackStatement[]): QueryResult[] => {
    const natives = runNative(dir, out, statements);
    return statements.map((s, i) => {
      const n = natives[i]!;
      const w = runWasm(db, s);
      if (!n.ok) throw new Error(`native ${s.id} failed: ${n.error}`);
      if (!w.ok) throw new Error(`wasm ${s.id} failed: ${w.error}`);
      if (isWrite(n.stats) || isWrite(w.stats)) throw new Error(`${s.id} is not read-only`);
      expect(n.columns, s.id).toEqual(w.columns);
      expect(n.rows.map(withoutInternalIds).map(canonical), `${s.id} ${canonical(s.params)}`).toEqual(
        w.rows.map(withoutInternalIds).map(canonical),
      );
      return { id: s.id, statement: s.statement, params: s.params, columns: w.columns, rows: w.rows };
    });
  };
  // The parity cases verify:store runs, under their query IDs.
  const statements = parityCases(sampleOf(catalog)).map(
    (c) => ({ id: queryIdOf(c.statement), statement: c.statement, params: c.params }) as PackStatement,
  );
  const results = run([...statements, ...extra]);
  return {
    catalog,
    run,
    packResults: statements.map((statement, i) => ({ statement, result: results[i]! })),
  };
};

/** The pack query a statement text belongs to. */
const queryIdOf = (statement: string): QueryId => {
  const id = QUERY_IDS.find((q) => QUERIES[q].statement === statement);
  if (!id) throw new Error(`not a pack statement: ${statement}`);
  return id;
};

const ids = (rows: { move: { id: string } }[]) => rows.map((r) => r.move.id);
const BROAD = { max_level: 2, style: 'moderna' as const, exclude: [] as string[] };
const BEGINNER = { max_level: 0, style: 'moderna' as const, exclude: [] as string[] };

// ---------------------------------------------------------------------------
// Synthetic catalog: M104 shares S_A with M101 and M103 but has no pair record
// ---------------------------------------------------------------------------

describe('queries: synthetic catalog on both engines', () => {
  let fx: Fixture;
  beforeAll(() => {
    fx = fixture(syntheticCatalog());
  }, 60_000);

  it('runs every pack query, with matching results on both engines', () => {
    const ran = new Set(fx.packResults.map((r) => r.statement.id));
    expect([...ran].sort()).toEqual([...QUERY_IDS].sort());
    // Some cases return rows, so the comparison is not over empty results only.
    expect(fx.packResults.filter((r) => r.result.rows.length > 0).length).toBeGreaterThan(20);
  });

  it('first-move: reviewed moves starting in the chosen state', () => {
    const [all, excluded, none] = fx.run([
      firstMoveQuery({ start_state: 'S_A', ...BEGINNER }),
      firstMoveQuery({ start_state: 'S_A', ...BEGINNER, exclude: ['M104', 'M101'] }),
      firstMoveQuery({ start_state: 'S_A', ...BEGINNER, style: 'sensual' }),
    ]);
    const rows = decodeRows('first-move', all!);
    expect(ids(rows)).toEqual(['M101', 'M102', 'M104']);
    expect(rows.map((r) => [r.entry.id, r.exit.id])).toEqual([['S_A', 'S_A'], ['S_A', 'S_B'], ['S_A', 'S_A']]);
    expect(ids(decodeRows('first-move', excluded!))).toEqual(['M102']);
    expect(decodeRows('first-move', none!)).toEqual([]);
  });

  it('follow-up: only approved pairs; M104 never follows although it starts where M101 and M103 end', () => {
    const [from101, from103, from104] = fx.run([
      followUpQuery({ from: 'M101', ...BROAD }),
      followUpQuery({ from: 'M103', ...BROAD }),
      followUpQuery({ from: 'M104', ...BROAD }),
    ]);
    const rows = decodeRows('follow-up', from101!);
    expect(ids(rows)).toEqual(['M102']);
    expect(rows[0]!.state.id).toBe('S_A');
    expect(rows[0]!.pair).toMatchObject({ id: 'transition-M101-M102', extra_counts: 0, cue: 'Synthetic cue for tests', reviewed: true });
    expect(ids(decodeRows('follow-up', from103!))).toEqual(['M101']);
    expect(decodeRows('follow-up', from104!)).toEqual([]);
  });

  it('follow-up-exit: the follow-up rows, each with the next move\u2019s exit state', () => {
    const statements = ['M101', 'M102', 'M103', 'M104'].flatMap((from) => [
      followUpQuery({ from, ...BROAD }),
      followUpExitQuery({ from, ...BROAD }),
      followUpQuery({ from, ...BEGINNER, exclude: ['M102'] }),
      followUpExitQuery({ from, ...BEGINNER, exclude: ['M102'] }),
    ]);
    const results = fx.run(statements);
    for (let i = 0; i < results.length; i += 2) {
      const plain = decodeRows('follow-up', results[i]!);
      const withExit = decodeRows('follow-up-exit', results[i + 1]!);
      expect(withExit.map(({ move, state, pair }) => ({ move, state, pair }))).toEqual(plain);
    }
    const [, from101, , , , from102] = results;
    expect(decodeRows('follow-up-exit', from101!).map((r) => [r.move.id, r.exit.id])).toEqual([['M102', 'S_B']]);
    expect(decodeRows('follow-up-exit', from102!).map((r) => [r.move.id, r.exit.id])).toEqual([['M103', 'S_A']]);
  });

  it('replacement, first-step, last-step: never offer M104, which has no pairs', () => {
    const [middle, middle16, first, first16, last, last16] = fx.run([
      replacementQuery({ before: 'M103', after: 'M102', counts: 8, ...BROAD }),
      replacementQuery({ before: 'M103', after: 'M102', counts: 16, ...BROAD }),
      firstStepQuery({ start_state: 'S_A', after: 'M102', counts: 8, ...BROAD }),
      firstStepQuery({ start_state: 'S_A', after: 'M102', counts: 16, ...BROAD }),
      lastStepQuery({ before: 'M103', end_state: 'S_A', counts: 8, ...BROAD }),
      lastStepQuery({ before: 'M103', end_state: 'S_A', counts: 16, ...BROAD }),
    ]);
    const m = decodeRows('replacement', middle!);
    expect(ids(m)).toEqual(['M101']);
    expect([m[0]!.incoming.id, m[0]!.outgoing.id]).toEqual(['transition-M103-M101', 'transition-M101-M102']);
    expect(decodeRows('replacement', middle16!)).toEqual([]);
    expect(ids(decodeRows('first-step', first!))).toEqual(['M101']);
    expect(decodeRows('first-step', first16!)).toEqual([]);
    expect(ids(decodeRows('last-step', last!))).toEqual(['M101']);
    expect(decodeRows('last-step', last16!)).toEqual([]);
  });

  it('replacement: the current move is excluded, leaving no candidate', () => {
    const [r] = fx.run([replacementQuery({ before: 'M103', after: 'M102', counts: 8, ...BROAD, exclude: ['M101'] })]);
    expect(decodeRows('replacement', r!)).toEqual([]);
  });

  it('only-step: both boundary states and the duration, with no pair involved', () => {
    const [sixteen, eight, other] = fx.run([
      onlyStepQuery({ start_state: 'S_A', end_state: 'S_A', counts: 16, ...BROAD }),
      onlyStepQuery({ start_state: 'S_A', end_state: 'S_A', counts: 8, ...BROAD, exclude: ['M101'] }),
      onlyStepQuery({ start_state: 'S_A', end_state: 'S_B', counts: 8, ...BROAD }),
    ]);
    expect(ids(decodeRows('only-step', sixteen!))).toEqual(['M104']);
    expect(decodeRows('only-step', eight!)).toEqual([]);
    expect(ids(decodeRows('only-step', other!))).toEqual(['M102']);
  });

  it('explanation: previous move, exit state, pair record and next move; nothing for a same-state non-pair', () => {
    const [ok, ...nonPairs] = fx.run([
      explanationQuery({ from: 'M101', to: 'M102' }),
      explanationQuery({ from: 'M101', to: 'M104' }),
      explanationQuery({ from: 'M103', to: 'M104' }),
      explanationQuery({ from: 'M104', to: 'M101' }),
      explanationQuery({ from: 'M102', to: 'M101' }),
    ]);
    const [row] = decodeRows('explanation', ok!);
    expect(row).toMatchObject({
      previous: { id: 'M101', lead_cue: 'Synthetic lead cue', follow_cue: null },
      state: { id: 'S_A' },
      pair: { id: 'transition-M101-M102', cue: 'Synthetic cue for tests', reasons: ['state_match'], reviewer: 'Placeholder Reviewer (synthetic test fixture)' },
      next: { id: 'M102' },
    });
    for (const r of nonPairs) expect(decodeRows('explanation', r)).toEqual([]);
  });

  it('move-detail: one move with its entry and exit states, including a move without pairs', () => {
    const [m101, m102, m104, absent] = fx.run([
      moveDetailQuery({ id: 'M101' }),
      moveDetailQuery({ id: 'M102' }),
      moveDetailQuery({ id: 'M104' }),
      moveDetailQuery({ id: 'M999' }),
    ]);
    const [row] = decodeRows('move-detail', m101!);
    expect(row).toMatchObject({
      move: { id: 'M101', lead_cue: 'Synthetic lead cue', follow_cue: null, moments: ['accent'] },
      entry: { id: 'S_A' },
      exit: { id: 'S_A' },
    });
    expect(decodeRows('move-detail', m102!).map((r) => [r.move.id, r.entry.id, r.exit.id])).toEqual([['M102', 'S_A', 'S_B']]);
    expect(decodeRows('move-detail', m104!).map((r) => r.move.counts)).toEqual([16]);
    expect(decodeRows('move-detail', absent!)).toEqual([]);
  });

  it('no pack result relates M104 to another move', () => {
    for (const { statement, result } of fx.packResults) {
      // These read one move and its states; they relate no two moves.
      if (statement.id === 'first-move' || statement.id === 'only-step' || statement.id === 'move-detail') continue;
      const text = canonical(result.rows.map(withoutInternalIds));
      expect(text, `${statement.id} ${canonical(statement.params)}`).not.toMatch(/M104/);
    }
  });
});

// ---------------------------------------------------------------------------
// Recorded fixture: pending same-state pair M002 -> M030 (2 extra counts)
// ---------------------------------------------------------------------------

describe('queries: recorded same-state, extra-count fixture on both engines', () => {
  let fx: Fixture;
  beforeAll(() => {
    const { notes, errors } = readVaultNotes(FIXTURE);
    expect(errors).toEqual([]);
    const compiled = compileCatalog(notes);
    if (!compiled.ok) throw new Error('the recorded fixture must compile');
    expect(compiled.catalog.can_follow).toEqual([]);
    fx = fixture(compiled.catalog);
  }, 60_000);

  it('runs every pack query, with matching results on both engines', () => {
    expect([...new Set(fx.packResults.map((r) => r.statement.id))].sort()).toEqual([...QUERY_IDS].sort());
  });

  it('M030 never follows M002, although M002 ends in S_OPEN_TWO where M030 starts', () => {
    const results = fx.run([
      followUpQuery({ from: 'M002', ...BROAD }),
      followUpQuery({ from: 'M002', max_level: 2, style: 'fusion', exclude: [] }),
      followUpExitQuery({ from: 'M002', ...BROAD }),
      explanationQuery({ from: 'M002', to: 'M030' }),
      lastStepQuery({ before: 'M002', end_state: 'S_CROSS_HAND', counts: 8, ...BROAD }),
      firstStepQuery({ start_state: 'S_OPEN_TWO', after: 'M030', counts: 8, ...BROAD }),
      replacementQuery({ before: 'M002', after: 'M030', counts: 8, ...BROAD }),
      replacementQuery({ before: 'M002', after: 'M002', counts: 8, ...BROAD }),
    ]);
    for (const r of results) expect(r.rows, `${r.id} ${canonical(r.params)}`).toEqual([]);
  });

  it('first-move still offers both moves from S_OPEN_TWO, since a first move has no predecessor', () => {
    const [r] = fx.run([firstMoveQuery({ start_state: 'S_OPEN_TWO', ...BEGINNER })]);
    expect(ids(decodeRows('first-move', r!))).toEqual(['M002', 'M030']);
  });

  it('no pack query relates two moves at all', () => {
    for (const { statement, result } of fx.packResults) {
      // These read one move and its states; they relate no two moves.
      if (statement.id === 'first-move' || statement.id === 'only-step' || statement.id === 'move-detail') continue;
      expect(result.rows, `${statement.id} ${canonical(statement.params)}`).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// Filters and ranking: level, style, exclusions, duration, scores
// ---------------------------------------------------------------------------

/**
 * M201 is the previous move and M209 the next. Candidates between them, all
 * starting and ending in S_A: M202 intermediate, M203 fusion only, M204 and
 * M206 beginner moderna with different scores, M205 16 counts, M207 with only
 * an incoming pair, M208 with no pairs.
 */
const filterCatalog = () => {
  const scored = (from: string, to: string, score: number): Rec => ({ ...pair(from, to), score });
  return compile([
    state('S_A'),
    move('M201', 'S_A', 'S_A'),
    move('M202', 'S_A', 'S_A', { level: 'intermediate' }),
    move('M203', 'S_A', 'S_A', { styles: ['fusion'] }),
    move('M204', 'S_A', 'S_A'),
    move('M205', 'S_A', 'S_A', { counts: 16 }),
    move('M206', 'S_A', 'S_A'),
    move('M207', 'S_A', 'S_A'),
    move('M208', 'S_A', 'S_A'),
    move('M209', 'S_A', 'S_A'),
    ...['M202', 'M203', 'M205', 'M207'].map((m) => scored('M201', m, 0.9)),
    ...['M202', 'M203', 'M205'].map((m) => scored(m, 'M209', 0.9)),
    scored('M201', 'M204', 0.95),
    scored('M204', 'M209', 0.95),
    scored('M201', 'M206', 0.9),
    scored('M206', 'M209', 0.85),
  ]);
};

describe('queries: filters and ranking on both engines', () => {
  let fx: Fixture;
  beforeAll(() => {
    fx = fixture(filterCatalog());
  }, 60_000);

  it('follow-up: ranks by score then ID, and applies level, style and exclusions as given', () => {
    const [beginner, intermediate, fusion, excluded] = fx.run([
      followUpQuery({ from: 'M201', ...BEGINNER }),
      followUpQuery({ from: 'M201', ...BEGINNER, max_level: 1 }),
      followUpQuery({ from: 'M201', ...BEGINNER, style: 'fusion' }),
      followUpQuery({ from: 'M201', ...BEGINNER, exclude: ['M204', 'M207', 'M204'] }),
    ]);
    expect(ids(decodeRows('follow-up', beginner!))).toEqual(['M204', 'M205', 'M206', 'M207']);
    expect(ids(decodeRows('follow-up', intermediate!))).toEqual(['M204', 'M202', 'M205', 'M206', 'M207']);
    expect(ids(decodeRows('follow-up', fusion!))).toEqual(['M203']);
    expect(ids(decodeRows('follow-up', excluded!))).toEqual(['M205', 'M206']);
  });

  it('replacement: same duration, approved pairs on both sides, ranked by the sum of scores', () => {
    const [beginner, intermediate, sixteen, excluded] = fx.run([
      replacementQuery({ before: 'M201', after: 'M209', counts: 8, ...BEGINNER }),
      replacementQuery({ before: 'M201', after: 'M209', counts: 8, ...BEGINNER, max_level: 1 }),
      replacementQuery({ before: 'M201', after: 'M209', counts: 16, ...BEGINNER }),
      replacementQuery({ before: 'M201', after: 'M209', counts: 8, ...BEGINNER, exclude: ['M204'] }),
    ]);
    // M207 has no pair into M209 and M208 has none at all, though both share S_A.
    expect(ids(decodeRows('replacement', beginner!))).toEqual(['M204', 'M206']);
    expect(ids(decodeRows('replacement', intermediate!))).toEqual(['M204', 'M202', 'M206']);
    expect(ids(decodeRows('replacement', sixteen!))).toEqual(['M205']);
    expect(ids(decodeRows('replacement', excluded!))).toEqual(['M206']);
  });

  it('first-step and last-step: one approved neighbour pair plus the boundary state', () => {
    const [first, last, lastFusion] = fx.run([
      firstStepQuery({ start_state: 'S_A', after: 'M209', counts: 8, ...BEGINNER }),
      lastStepQuery({ before: 'M201', end_state: 'S_A', counts: 8, ...BEGINNER }),
      lastStepQuery({ before: 'M201', end_state: 'S_A', counts: 8, ...BEGINNER, style: 'fusion' }),
    ]);
    expect(ids(decodeRows('first-step', first!))).toEqual(['M204', 'M206']);
    expect(ids(decodeRows('last-step', last!))).toEqual(['M204', 'M206', 'M207']);
    expect(ids(decodeRows('last-step', lastFusion!))).toEqual(['M203']);
  });
});

// ---------------------------------------------------------------------------
// Unreviewed edges added to a graph by hand are ignored (WASM)
// ---------------------------------------------------------------------------

describe('queries: approval and extra counts are required, never inferred', () => {
  it('ignores a CAN_FOLLOW that is unreviewed or has extra counts', () => {
    const db = new RelateDb();
    loadPlan(db, graphBuild(filterCatalog()).plan);
    // Hand-made edges in a throwaway in-memory graph; no catalog record is approved.
    execute(db, {
      id: 'tamper',
      statement:
        "MATCH (a:Move {id: 'M201'}), (b:Move {id: 'M208'}), (c:Move {id: 'M209'}) " +
        "CREATE (a)-[:CAN_FOLLOW {id: 'transition-M201-M208', score: 1.0, extra_counts: 0, cue: 'x', reviewed: false}]->(b), " +
        "(b)-[:CAN_FOLLOW {id: 'transition-M208-M209', score: 1.0, extra_counts: 2, cue: 'x', reviewed: true}]->(c)",
      params: null,
    });
    const rows = (s: PackStatement) => execute(db, s).rows.map(withoutInternalIds);
    const mentions208 = (s: PackStatement) => canonical(rows(s)).includes('M208');
    expect(mentions208(followUpQuery({ from: 'M201', ...BROAD }))).toBe(false);
    expect(mentions208(replacementQuery({ before: 'M201', after: 'M209', counts: 8, ...BROAD }))).toBe(false);
    expect(mentions208(lastStepQuery({ before: 'M201', end_state: 'S_A', counts: 8, ...BROAD }))).toBe(false);
    expect(mentions208(firstStepQuery({ start_state: 'S_A', after: 'M209', counts: 8, ...BROAD }))).toBe(false);
    expect(rows(explanationQuery({ from: 'M201', to: 'M208' }))).toEqual([]);
    expect(rows(explanationQuery({ from: 'M208', to: 'M209' }))).toEqual([]);
    db.free();
  });

  // **Validates: Requirements 2.1, 2.2, 3.1**
  it('property: over random catalogs, results are exactly the approved pairs, never same-state non-pairs', () => {
    let seed = 20261202;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pickOne = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;
    for (let run = 0; run < 25; run++) {
      const stateIds = ['S_A', 'S_B', 'S_C'].slice(0, 1 + Math.floor(rand() * 3));
      const moves = Array.from({ length: 2 + Math.floor(rand() * 6) }, (_, i) =>
        move(`M${String(401 + i)}`, pickOne(stateIds), pickOne(stateIds), {
          counts: pickOne([8, 8, 16]),
          level: pickOne(['beginner', 'intermediate']),
        }),
      );
      const pairs: Rec[] = [];
      for (const a of moves) {
        for (const b of moves) {
          // About half of the boundary-consistent pairs get a record; the rest share states only.
          if (a.exit_state === b.entry_state && rand() < 0.5) {
            pairs.push({ ...pair(String(a.id), String(b.id)), score: pickOne([0.8, 0.85, 0.9]) });
          }
        }
      }
      const catalog = compile([...stateIds.map(state), ...moves, ...pairs]);
      const db = new RelateDb();
      loadPlan(db, graphBuild(catalog).plan);
      const level = (id: string) => (catalog.moves.find((m) => m.id === id)!.level_rank);
      const countsOf = (id: string) => catalog.moves.find((m) => m.id === id)!.counts;
      const scoreOf = new Map(catalog.can_follow.map((p) => [`${p.from}>${p.to}`, p.score]));
      const max_level = pickOne([0, 1]);
      const filtersNow = { max_level, style: 'moderna' as const, exclude: [] as string[] };
      const byRank = (score: (id: string) => number) => (x: string, y: string) => score(y) - score(x) || (x < y ? -1 : 1);

      for (const a of catalog.moves) {
        const got = decodeRows('follow-up', { id: 'follow-up', ...execute(db, followUpQuery({ from: a.id, ...filtersNow })) });
        const want = catalog.moves
          .map((b) => b.id)
          .filter((b) => scoreOf.has(`${a.id}>${b}`) && level(b) <= max_level)
          .sort(byRank((b) => scoreOf.get(`${a.id}>${b}`)!));
        expect(ids(got), `run ${run} follow-up ${a.id}`).toEqual(want);
        for (const r of got) expect(r.pair.id).toBe(`transition-${a.id}-${r.move.id}`);

        for (const c of catalog.moves) {
          const explained = execute(db, explanationQuery({ from: a.id, to: c.id })).rows.length;
          expect(explained, `run ${run} explanation ${a.id}>${c.id}`).toBe(scoreOf.has(`${a.id}>${c.id}`) ? 1 : 0);
          for (const n of [8, 16] as const) {
            const res = decodeRows('replacement', {
              id: 'replacement',
              ...execute(db, replacementQuery({ before: a.id, after: c.id, counts: n, ...filtersNow })),
            });
            const sum = (m: string) => scoreOf.get(`${a.id}>${m}`)! + scoreOf.get(`${m}>${c.id}`)!;
            const expected = catalog.moves
              .map((m) => m.id)
              .filter((m) => scoreOf.has(`${a.id}>${m}`) && scoreOf.has(`${m}>${c.id}`) && countsOf(m) === n && level(m) <= max_level)
              .sort(byRank(sum));
            expect(ids(res), `run ${run} replacement ${a.id}>?>${c.id} (${n})`).toEqual(expected);
          }
        }
      }
      db.free();
    }
  });
});

// ---------------------------------------------------------------------------
// Parameters, statements and traces
// ---------------------------------------------------------------------------

describe('queries: parameters and statements', () => {
  it('every query has an ID, a fixed statement and typed parameters', () => {
    expect(QUERY_IDS).toEqual([
      'first-move', 'follow-up', 'follow-up-exit', 'replacement', 'first-step', 'last-step', 'only-step', 'explanation',
      'move-detail',
    ]);
    for (const id of QUERY_IDS) {
      const def = QUERIES[id];
      expect(def.id).toBe(id);
      expect(def.title).not.toBe('');
      // Every declared parameter is used, and every used parameter is declared.
      const used = [...new Set([...def.statement.matchAll(/\$([a-z_]+)/g)].map((m) => m[1]))].sort();
      expect(used, id).toEqual([...def.params].sort());
      // RETURN lists exactly the declared columns, in order.
      expect(def.statement.match(/^RETURN (.+)$/m)![1]!.split(', '), id).toEqual(def.columns);
    }
  });

  it('follow-up and replacement are the plan §8 statements verbatim', () => {
    expect(QUERIES['follow-up'].statement).toBe(
      [
        'MATCH (a:Move {id: $from})-[:ENDS_IN]->(s:State)<-[:STARTS_IN]-(b:Move)',
        'MATCH (a)-[t:CAN_FOLLOW]->(b)',
        'WHERE a.reviewed = true AND s.reviewed = true AND b.reviewed = true',
        '  AND t.reviewed = true AND t.extra_counts = 0',
        '  AND b.level_rank <= $max_level',
        '  AND $style IN b.styles',
        '  AND NOT b.id IN $exclude',
        'RETURN b, s, t',
        'ORDER BY t.score DESC, b.id',
      ].join('\n'),
    );
    expect(QUERIES.replacement.statement).toBe(
      [
        'MATCH (a:Move {id: $before})-[:ENDS_IN]->(entry:State)<-[:STARTS_IN]-(m:Move)',
        'MATCH (a)-[incoming:CAN_FOLLOW]->(m)',
        'MATCH (m)-[:ENDS_IN]->(exit:State)<-[:STARTS_IN]-(b:Move {id: $after})',
        'MATCH (m)-[outgoing:CAN_FOLLOW]->(b)',
        'WHERE a.reviewed = true AND b.reviewed = true AND m.reviewed = true',
        '  AND entry.reviewed = true AND exit.reviewed = true',
        '  AND incoming.reviewed = true AND outgoing.reviewed = true',
        '  AND incoming.extra_counts = 0 AND outgoing.extra_counts = 0',
        '  AND m.counts = $counts AND m.level_rank <= $max_level',
        '  AND $style IN m.styles AND NOT m.id IN $exclude',
        'RETURN m, entry, exit, incoming, outgoing',
        'ORDER BY incoming.score + outgoing.score DESC, m.id',
      ].join('\n'),
    );
  });

  it('every move-to-move adjacency goes through a reviewed CAN_FOLLOW with zero extra counts', () => {
    const adjacencies: Record<QueryId, number> = {
      'first-move': 0, 'follow-up': 1, 'follow-up-exit': 1, replacement: 2, 'first-step': 1, 'last-step': 1, 'only-step': 0, explanation: 1,
      'move-detail': 0,
    };
    for (const id of QUERY_IDS) {
      const s = QUERIES[id].statement;
      const edges = [...s.matchAll(/\[(\w+):CAN_FOLLOW\]/g)].map((m) => m[1]!);
      expect(edges.length, id).toBe(adjacencies[id]);
      for (const e of edges) {
        expect(s, `${id} ${e}`).toContain(`${e}.reviewed = true`);
        expect(s, `${id} ${e}`).toContain(`${e}.extra_counts = 0`);
      }
      // One CAN_FOLLOW per adjacent pair of Move variables: no two moves are
      // related through their shared state alone.
      const moveVars = new Set([...s.matchAll(/\((\w+):Move\b/g)].map((m) => m[1]));
      expect(edges.length, id).toBe(moveVars.size - 1);
    }
  });

  it('statements are read-only and do not change with their parameters', () => {
    for (const id of QUERY_IDS) {
      expect(QUERIES[id].statement, id).not.toMatch(/\b(CREATE|MERGE|SET|DELETE|DETACH|REMOVE|CALL|LOAD|FOREACH)\b/i);
    }
    const a = followUpQuery({ from: 'M101', ...BROAD });
    const b = followUpQuery({ from: 'M999', max_level: 0, style: 'fusion', exclude: ['M001'] });
    expect(a.statement).toBe(b.statement);
    expect(a.statement).not.toContain('M101');
  });

  it('binds validated parameters, with exclusions sorted and deduplicated', () => {
    const s = replacementQuery({ before: 'M101', after: 'M103', counts: 8, max_level: 1, style: 'moderna', exclude: ['M104', 'M102', 'M104'] });
    expect(s).toEqual({
      id: 'replacement',
      statement: QUERIES.replacement.statement,
      params: { before: 'M101', after: 'M103', counts: 8, max_level: 1, style: 'moderna', exclude: ['M102', 'M104'] },
    });
    expect(Object.keys(s.params)).toEqual(QUERIES.replacement.params);
  });

  it.each([
    ['an injected ID', () => followUpQuery({ from: "M101'}) DETACH DELETE (n) //", ...BROAD }), /from/],
    ['an unknown parameter', () => explanationQuery({ from: 'M101', to: 'M102', extra: 1 } as never), /extra|Unrecognized/],
    ['a missing parameter', () => followUpQuery({ from: 'M101', max_level: 0, style: 'moderna' } as never), /exclude/],
    ['a level above advanced', () => followUpQuery({ from: 'M101', ...BROAD, max_level: 3 }), /max_level/],
    ['a fractional level', () => followUpQuery({ from: 'M101', ...BROAD, max_level: 0.5 }), /max_level/],
    ['an unknown style', () => followUpQuery({ from: 'M101', ...BROAD, style: 'salsa' as never }), /style/],
    ['an unsupported duration', () => replacementQuery({ before: 'M101', after: 'M102', counts: 12 as never, ...BROAD }), /counts/],
    ['a malformed state', () => firstMoveQuery({ start_state: 'open two', ...BROAD }), /start_state/],
    ['an excluded non-ID', () => followUpQuery({ from: 'M101', ...BROAD, exclude: ['x'] }), /exclude/],
  ])('rejects %s before it reaches the engine', (_name, bind, message) => {
    expect(bind).toThrow(expect.objectContaining({ kind: 'protocol', message: expect.stringMatching(message) }));
  });

  it('traceOf exposes the query ID, exact statement and bound parameters', () => {
    const s = lastStepQuery({ before: 'M103', end_state: 'S_A', counts: 8, ...BROAD });
    const result: QueryResult = { ...s, columns: [...QUERIES['last-step'].columns], rows: [] };
    expect(traceOf(result)).toEqual({
      id: 'last-step',
      title: QUERIES['last-step'].title,
      purpose: QUERIES['last-step'].purpose,
      statement: QUERIES['last-step'].statement,
      params: { before: 'M103', end_state: 'S_A', counts: 8, max_level: 2, style: 'moderna', exclude: [] },
    });
    expect(() => traceOf({ ...result, id: 'fixture-links-from' })).toThrow(/not a query-pack query/);
    expect(() => traceOf({ ...result, statement: `${result.statement} LIMIT 1` })).toThrow(/differs from the query pack/);
  });

  it('decodeRows refuses a result of another query or a pair that is not approved', () => {
    const row = {
      b: { kind: 'node', id: 1, labels: ['Move'], properties: { id: 'M102', title: 't', level_rank: 0, styles: ['moderna'], counts: 8, energy_rank: 0, sections: [], moments: [], reviewed: true } },
      s: { kind: 'node', id: 0, labels: ['State'], properties: { id: 'S_A', title: 't', hold: 'h', relative_position: 'r', hand_connections: ['x'], leader_weight_foot: 'right', follower_weight_foot: 'left', leader_facing: 'f', follower_facing: 'f', distance: 'd', arm_configuration: 'a', reviewed: true } },
      t: { kind: 'relationship', id: 2, type: 'CAN_FOLLOW', properties: { id: 'transition-M101-M102', score: 0.9, extra_counts: 0, cue: 'c', reasons: [], reviewed: true, reviewer: 'r', reviewed_at: '2000-01-01' } },
    };
    const result = { id: 'follow-up', columns: ['b', 's', 't'], rows: [row] };
    expect(decodeRows('follow-up', result)[0]!.move).toMatchObject({ id: 'M102', lead_cue: null });
    expect(() => decodeRows('replacement', result)).toThrow(/Expected a result of replacement/);
    const extra = structuredClone(row);
    extra.t.properties.extra_counts = 2;
    expect(() => decodeRows('follow-up', { ...result, rows: [extra] })).toThrow(/extra_counts/);
    const pending = structuredClone(row);
    pending.t.properties.reviewed = false;
    expect(() => decodeRows('follow-up', { ...result, rows: [pending] })).toThrow(/reviewed/);
  });
});

describe('queries: parity cases for verify:store', () => {
  it('cover every query with unique IDs, an exact order and the internal-ID normalizer', () => {
    const cases = parityCases(sampleOf(syntheticCatalog()));
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    expect([...new Set(cases.map((c) => queryIdOf(c.statement)))].sort()).toEqual([...QUERY_IDS].sort());
    for (const c of cases) {
      expect(c.order).toBe('exact');
      expect(c.normalize).toBe(withoutInternalIds);
      expect(c.id.startsWith(`pack-${queryIdOf(c.statement)}-`)).toBe(true);
    }
  });

  it('still run every statement on an empty graph', () => {
    const cases = parityCases({ states: [], moves: [], pairs: [] });
    expect(cases.map((c) => queryIdOf(c.statement))).toEqual(QUERY_IDS);
  });

  it('bounds combinatorial growth on a full-size catalog and respects non-moderna styles', () => {
    const states = Array.from({ length: 9 }, (_, i) => `S_STATE_${i}`);
    const moves = Array.from({ length: 66 }, (_, i) => ({
      id: `M${String(i + 1).padStart(3, '0')}`,
      counts: i % 5 === 0 ? 16 : 8,
      level_rank: i % 3,
      styles: ['traditional', 'sensual'],
      entry: states[i % states.length]!,
      exit: states[(i + 1) % states.length]!,
    }));
    const pairs: { id: string; from: string; to: string }[] = [];
    for (const a of moves) {
      for (const b of moves) {
        if (a.exit === b.entry && pairs.length < 347) pairs.push({ id: `transition-${a.id}-${b.id}`, from: a.id, to: b.id });
      }
    }
    const cases = parityCases({ states, moves, pairs });
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    expect([...new Set(cases.map((c) => queryIdOf(c.statement)))].sort()).toEqual([...QUERY_IDS].sort());
    expect(cases.length).toBeLessThan(2000);
    // Uses styles present in the catalog rather than hardcoding moderna.
    const usedStyles = new Set(cases.map((c) => c.params?.style).filter(Boolean));
    expect(usedStyles.has('traditional') || usedStyles.has('sensual')).toBe(true);
  });

  it('withoutInternalIds keeps labels, type and properties of both engine shapes', () => {
    const native = { m: { elementId: '4:rl-id:n3', id: 3, labels: ['Move'], properties: { id: 'M1' }, kind: 'node' } };
    const wasm = { m: { kind: 'node', id: 7, labels: ['Move'], properties: { id: 'M1' } } };
    expect(withoutInternalIds(native)).toEqual(withoutInternalIds(wasm));
    const nRel = { t: { elementId: '5:r', id: 8, type: 'CAN_FOLLOW', startId: 2, endId: 3, startElementId: 'a', endElementId: 'b', properties: { id: 'p' }, kind: 'relationship' } };
    const wRel = { t: { kind: 'relationship', id: 1, type: 'CAN_FOLLOW', start_node: 5, end_node: 6, properties: { id: 'p' } } };
    expect(withoutInternalIds(nRel)).toEqual(withoutInternalIds(wRel));
    expect(withoutInternalIds({ t: { ...wRel.t, properties: { id: 'q' } } })).not.toEqual(withoutInternalIds(wRel));
  });
});
