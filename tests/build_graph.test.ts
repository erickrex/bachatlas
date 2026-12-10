// Graph build tests (plan §5, §6.3, §10; R7.1).
// Every approved record here is synthetic test data with a placeholder
// reviewer. Nothing in this file approves a vault record.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initSync, RelateDb } from '@relate/relate-wasm';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type Catalog, compileCatalog, contentHash, readVaultNotes, renderCatalog } from '../scripts/build_catalog';
import {
  type GraphFile,
  graphBuild,
  graphFile,
  manifestHash,
  OUTPUTS,
  type StoreManifest,
  validateCatalog,
} from '../scripts/build_graph';
import { execute, loadPlan, RELATE_VERSION } from '../src/graph/engine';
import {
  APPROVED,
  compile,
  EMPTY_COUNTS,
  move,
  pair,
  type Rec,
  state,
  SYNTHETIC_COUNTS,
  syntheticCatalog,
} from './support/synthetic_catalog';

const root = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = join(root, 'scripts/build_graph.ts');
const RELATE_NATIVE = join(root, 'node_modules/@relate/relate');

beforeAll(() => {
  initSync({ module: readFileSync(join(root, 'node_modules/@relate/relate-wasm/relate_bg.wasm')) });
});

// ---------------------------------------------------------------------------
// Synthetic catalog
// ---------------------------------------------------------------------------

// Records and the synthetic catalog live in tests/support/synthetic_catalog.ts.

/** A copy of the catalog with `fn` applied, and the content hash recomputed so only the edited rule can fail. */
const tampered = (catalog: Catalog, fn: (c: Catalog) => void, rehash = true): Catalog => {
  const copy = structuredClone(catalog);
  fn(copy);
  if (rehash) copy.content_hash = contentHash(copy);
  return copy;
};

// ---------------------------------------------------------------------------
// Temporary directories and child processes
// ---------------------------------------------------------------------------

const temps: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'bachatlas-graph-'));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const writeCatalog = (dir: string, catalog: unknown) => {
  const file = join(dir, 'catalog.json');
  writeFileSync(file, typeof catalog === 'string' ? catalog : renderCatalog(catalog as Catalog), 'utf-8');
  return file;
};

const runBuild = (catalogFile: string, outRoot: string) =>
  spawnSync(process.execPath, [SCRIPT, '--catalog', catalogFile, '--out-root', outRoot], { encoding: 'utf-8' });

const readOutputs = (outRoot: string) => ({
  graphText: readFileSync(join(outRoot, OUTPUTS.graph), 'utf-8'),
  manifestText: readFileSync(join(outRoot, OUTPUTS.manifest), 'utf-8'),
  graph: JSON.parse(readFileSync(join(outRoot, OUTPUTS.graph), 'utf-8')) as GraphFile,
  manifest: JSON.parse(readFileSync(join(outRoot, OUTPUTS.manifest), 'utf-8')) as StoreManifest,
});

/** Run a CommonJS snippet in a fresh Node process with the native client as `Database`. */
const native = (code: string, store: string) => {
  const result = spawnSync(
    process.execPath,
    ['--input-type=commonjs', '-e', `const { Database } = require(process.env.RELATE_NATIVE);\n${code}`],
    { encoding: 'utf-8', env: { ...process.env, RELATE_NATIVE, STORE: store } },
  );
  if (result.status !== 0) throw new Error(`native snippet failed:\n${result.stderr}`);
  return JSON.parse(result.stdout) as Record<string, unknown>;
};

/** Open the store read-only in a separate process and report what it holds. */
const inspectStore = (store: string) =>
  native(
    `const c = Database.open(process.env.STORE, { readOnly: true }).connect();
     const q = (s) => c.query(s).rows;
     console.log(JSON.stringify({
       nodes: q('MATCH (x) RETURN count(x) AS n')[0].n,
       relationships: q('MATCH ()-[r]->() RETURN count(r) AS n')[0].n,
       labels: q('MATCH (x) UNWIND labels(x) AS l RETURN DISTINCT l ORDER BY l').map((r) => r.l),
       can_follow: q('MATCH (a:Move)-[t:CAN_FOLLOW]->(b:Move) RETURN a.id + ">" + b.id AS p ORDER BY p').map((r) => r.p),
       first_pair: q('MATCH (:Move)-[t:CAN_FOLLOW]->(:Move) RETURN t.id AS id, t.extra_counts AS extra_counts, t.cue AS cue, t.reviewer AS reviewer, t.score AS score ORDER BY id LIMIT 1'),
     }));`,
    store,
  );

// ---------------------------------------------------------------------------
// Catalog re-validation
// ---------------------------------------------------------------------------

describe('build_graph: catalog validation', () => {
  it('accepts a compiled catalog, including an empty one', () => {
    expect(validateCatalog(syntheticCatalog()).ok).toBe(true);
    expect(validateCatalog(compile([])).ok).toBe(true);
  });

  const refusals: [string, (c: Catalog) => void, RegExp, boolean?][] = [
    ['content edited without updating the hash', (c) => { c.can_follow[0]!.cue = 'Edited cue'; }, /content_hash/, false],
    ['a pair with extra counts', (c) => { (c.can_follow[0] as { extra_counts: number }).extra_counts = 2; }, /extra_counts/],
    ['a pair without a cue', (c) => { (c.can_follow[0] as { cue: string | null }).cue = null; }, /cue/],
    ['a pair whose moves do not share its state', (c) => { c.can_follow[0]!.state = 'S_B'; }, /ends in S_A, not S_B/],
    ['a pair to a move outside the catalog', (c) => { c.can_follow[0]!.to = 'M999'; c.can_follow[0]!.id = 'transition-M101-M999'; }, /M999 is not in the catalog/],
    ['a duplicate pair', (c) => { c.can_follow.push(structuredClone(c.can_follow[0]!)); c.counts.can_follow++; }, /duplicate/],
    ['a move whose state is not in the catalog', (c) => { c.states.pop(); c.counts.states--; }, /not an approved state/],
    ['a record not marked reviewed', (c) => { (c.moves[0] as { reviewed: boolean }).reviewed = false; }, /reviewed/],
    ['approval by an automated tool', (c) => { c.can_follow[0]!.reviewer = 'build_catalog script'; }, /automated/],
    ['counts that do not match the records', (c) => { c.counts.moves = 9; }, /counts\.moves/],
    ['an unknown field', (c) => { (c.moves[0] as unknown as Rec).approved_by_default = true; }, /approved_by_default|Unrecognized/],
  ];
  it.each(refusals)('refuses %s', (_name, fn, message, rehash = true) => {
    const result = validateCatalog(tampered(syntheticCatalog(), fn, rehash));
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.errors.join('\n')).toMatch(message);
  });
});

// ---------------------------------------------------------------------------
// Load plan, run as the browser worker runs it
// ---------------------------------------------------------------------------

const canFollowPairs = (db: RelateDb) =>
  execute(db, {
    id: 'pairs',
    statement: 'MATCH (a:Move)-[t:CAN_FOLLOW]->(b:Move) RETURN a.id + ">" + b.id AS p ORDER BY p',
    params: null,
  }).rows.map((r) => r.p);

describe('build_graph: graph.json load plan on Relate WASM', () => {
  it('loads through the worker loadPlan, passing every check', () => {
    const catalog = syntheticCatalog();
    const graph = graphFile(catalog, graphBuild(catalog));
    expect(graph.counts).toEqual(SYNTHETIC_COUNTS);
    const db = new RelateDb();
    const report = loadPlan(db, graph.load);
    expect(report.engineVersion).toBe(RELATE_VERSION);
    expect(report.statementsRun).toBe(5);
    expect(report.checksPassed).toBe(graph.load.checks.length + 1);
    // M104 shares S_A with M101 and M103, but has no pair record: no edge.
    expect(canFollowPairs(db)).toEqual(['M101>M102', 'M102>M103', 'M103>M101']);
    const rows = execute(db, {
      id: 'props',
      statement:
        'MATCH (a:Move {id: "M101"})-[t:CAN_FOLLOW]->(b:Move) MATCH (a)-[:ENDS_IN]->(s:State) ' +
        'RETURN t.id AS id, t.extra_counts AS extra_counts, t.cue AS cue, t.reviewed AS reviewed, ' +
        't.reviewer AS reviewer, s.id AS state, a.lead_cue AS lead_cue, a.level_rank AS level_rank',
      params: null,
    }).rows;
    expect(rows).toEqual([
      {
        id: 'transition-M101-M102',
        extra_counts: 0,
        cue: 'Synthetic cue for tests',
        reviewed: true,
        reviewer: APPROVED.reviewer,
        state: 'S_A',
        lead_cue: 'Synthetic lead cue',
        level_rank: 0,
      },
    ]);
    db.free();
  });

  it('fails a check if a load statement is altered to add an edge the catalog does not hold', () => {
    const catalog = syntheticCatalog();
    const plan = structuredClone(graphBuild(catalog).plan);
    const pairs = plan.statements.find((s) => s.id === 'graph-load-can-follow')!;
    const extra = { ...(pairs.params!.can_follow as Rec[])[0]!, from: 'M103', to: 'M104', id: 'transition-M103-M104' };
    (pairs.params!.can_follow as Rec[]).push(extra);
    const db = new RelateDb();
    expect(() => loadPlan(db, plan)).toThrow(expect.objectContaining({ kind: 'verification' }));
    db.free();
  });

  // **Validates: Requirements 7.1, 2.2**
  it('property: over random catalogs, the WASM graph holds exactly the catalog pairs and counts', () => {
    let seed = 20261201;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pickOne = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;
    for (let run = 0; run < 25; run++) {
      const stateIds = ['S_A', 'S_B', 'S_C'].slice(0, 1 + Math.floor(rand() * 3));
      const moves = Array.from({ length: 1 + Math.floor(rand() * 6) }, (_, i) =>
        move(`M${String(301 + i)}`, pickOne(stateIds), pickOne(stateIds)),
      );
      const pairs: Rec[] = [];
      for (const a of moves) {
        for (const b of moves) {
          // Many boundary-consistent pairs get no record, so states alone must not create them.
          if (a.exit_state === b.entry_state && rand() < 0.5) pairs.push(pair(String(a.id), String(b.id)));
        }
      }
      const catalog = compile([...stateIds.map(state), ...moves, ...pairs]);
      const build = graphBuild(catalog);
      const db = new RelateDb();
      loadPlan(db, build.plan);
      expect(canFollowPairs(db), `run ${run}`).toEqual(catalog.can_follow.map((p) => `${p.from}>${p.to}`).sort());
      expect(build.counts.can_follow).toBe(pairs.length);
      expect(build.counts.nodes).toBe(stateIds.length + moves.length);
      db.free();
    }
  });
});

// ---------------------------------------------------------------------------
// Command line: both outputs, freshness and determinism
// ---------------------------------------------------------------------------

describe('build_graph: command line', () => {
  it('writes graph.json, a fresh .rl and the manifest; two runs give the same manifest hash and counts', () => {
    const dir = tempDir();
    const catalog = syntheticCatalog();
    const catalogFile = writeCatalog(dir, catalog);
    const out = join(dir, 'out');

    const first = runBuild(catalogFile, out);
    expect(first.status, first.stderr).toBe(0);
    const a = readOutputs(out);
    const storeA = inspectStore(join(out, OUTPUTS.store));

    const second = runBuild(catalogFile, out);
    expect(second.status, second.stderr).toBe(0);
    const b = readOutputs(out);
    const storeB = inspectStore(join(out, OUTPUTS.store));

    // Same bytes for both JSON outputs, so the same manifest hash and counts.
    expect(b.manifestText).toBe(a.manifestText);
    expect(b.graphText).toBe(a.graphText);
    expect(b.manifest.manifest_hash).toBe(a.manifest.manifest_hash);
    expect(b.manifest.manifest_hash).toBe(manifestHash(b.manifest));
    expect(b.manifest.store.counts).toEqual(SYNTHETIC_COUNTS);
    expect(b.manifest.graph_json.counts).toEqual(SYNTHETIC_COUNTS);
    expect(b.manifest.catalog_hash).toBe(catalog.content_hash);
    expect(b.graph.catalog_hash).toBe(catalog.content_hash);
    expect(b.manifest.engine).toEqual({
      name: 'Relate',
      native_version: '1.4.0',
      wasm_version: '1.4.0',
      packages: { '@relate/relate': '1.4.0', '@relate/relate-wasm': '1.4.0' },
    });

    // The second run rebuilt the store rather than appending to it.
    expect(storeA).toEqual(storeB);
    expect(storeB).toMatchObject({
      nodes: 6,
      relationships: 11,
      labels: ['Move', 'State'],
      can_follow: ['M101>M102', 'M102>M103', 'M103>M101'],
      first_pair: [
        { id: 'transition-M101-M102', extra_counts: 0, cue: 'Synthetic cue for tests', reviewer: APPROVED.reviewer, score: 0.9 },
      ],
    });
    // No temporary files left beside the outputs.
    expect(readdirSync(join(out, 'data')).sort()).toEqual(['bachatlas.rl', 'store-manifest.json']);
    expect(readdirSync(join(out, 'public/data'))).toEqual(['graph.json']);
  });

  it('replaces a stale store holding other data, and removes its sidecar files', () => {
    const dir = tempDir();
    const out = join(dir, 'out');
    const store = join(out, OUTPUTS.store);
    mkdirSync(join(out, 'data'), { recursive: true });
    native(
      `const db = Database.open(process.env.STORE); const c = db.connect();
       c.query("CREATE (:Stale {id: 'old'})");
       c.query("CREATE (:Move {id: 'M101', reviewed: true})-[:CAN_FOLLOW {id: 'stale', extra_counts: 0, reviewed: true}]->(:Move {id: 'M104', reviewed: true})");
       db.checkpoint();
       console.log(JSON.stringify({ ok: true }));`,
      store,
    );
    writeFileSync(`${store}-wal`, 'stale sidecar');
    expect(inspectStore(store)).toMatchObject({ nodes: 3, can_follow: ['M101>M104'] });

    const result = runBuild(writeCatalog(dir, syntheticCatalog()), out);
    expect(result.status, result.stderr).toBe(0);
    expect(inspectStore(store)).toMatchObject({
      nodes: 6,
      relationships: 11,
      labels: ['Move', 'State'],
      can_follow: ['M101>M102', 'M102>M103', 'M103>M101'],
    });
    expect(existsSync(`${store}-wal`)).toBe(false);
    expect(readOutputs(out).manifest.store.counts).toEqual(SYNTHETIC_COUNTS);
  });

  it('builds an empty graph from a pending-only catalog', () => {
    const dir = tempDir();
    const result = compileCatalog(new Map());
    if (!result.ok) throw new Error('an empty catalog must compile');
    const out = join(dir, 'out');
    const run = runBuild(writeCatalog(dir, result.catalog), out);
    expect(run.status, run.stderr).toBe(0);
    const { manifest, graph } = readOutputs(out);
    expect(manifest.store.counts).toEqual(EMPTY_COUNTS);
    expect(graph.counts).toEqual(EMPTY_COUNTS);
    expect(inspectStore(join(out, OUTPUTS.store))).toMatchObject({ nodes: 0, relationships: 0 });
  });

  it('refuses an invalid catalog, exits 1 and leaves existing outputs untouched', () => {
    const dir = tempDir();
    const out = join(dir, 'out');
    const good = runBuild(writeCatalog(dir, syntheticCatalog()), out);
    expect(good.status, good.stderr).toBe(0);
    const before = readOutputs(out);
    const storeBefore = readFileSync(join(out, OUTPUTS.store));

    const bad = tampered(syntheticCatalog(), (c) => {
      (c.can_follow[0] as { extra_counts: number }).extra_counts = 2;
    });
    const result = runBuild(writeCatalog(dir, bad), out);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/refusing/);
    expect(result.stderr).toMatch(/extra_counts/);
    expect(readOutputs(out).manifestText).toBe(before.manifestText);
    expect(readOutputs(out).graphText).toBe(before.graphText);
    expect(readFileSync(join(out, OUTPUTS.store)).equals(storeBefore)).toBe(true);
  });

  it('refuses a missing or malformed catalog and writes nothing', () => {
    const dir = tempDir();
    const out = join(dir, 'out');
    const missing = runBuild(join(dir, 'missing.json'), out);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/build:catalog/);
    const malformed = runBuild(writeCatalog(dir, '{"format": "bachatlas-catalog"'), out);
    expect(malformed.status).toBe(1);
    expect(existsSync(out)).toBe(false);
  });
});
