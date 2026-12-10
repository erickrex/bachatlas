// verify:store tests (plan §10, §14; R7.2).
// Every approved record here is synthetic test data with a placeholder
// reviewer. Nothing in this file approves a vault record. Stores are tampered
// with only in temporary copies, never the committed data/bachatlas.rl.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type Catalog, compileCatalog, readVaultNotes, renderCatalog } from '../scripts/build_catalog';
import { type GraphFile, manifestHash, OUTPUTS, type StoreManifest } from '../scripts/build_graph';
import { canonical, compareResults } from '../scripts/verify_store';
import { EMPTY_COUNTS, syntheticCatalog } from './support/synthetic_catalog';

const root = fileURLToPath(new URL('..', import.meta.url));
const BUILD = join(root, 'scripts/build_graph.ts');
const VERIFY = join(root, 'scripts/verify_store.ts');
const RELATE_NATIVE = join(root, 'node_modules/@relate/relate');
const FIXTURE = join(root, 'tests/fixtures/same-state-extra-count');

// ---------------------------------------------------------------------------
// Temporary output roots and child processes
// ---------------------------------------------------------------------------

const temps: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'bachatlas-verify-'));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Build all three outputs for a catalog into a fresh output root. */
const buildOutputs = (catalog: Catalog, dir = mkdtempSync(join(tmpdir(), 'bachatlas-verify-base-'))) => {
  const catalogFile = join(dir, 'catalog.json');
  writeFileSync(catalogFile, renderCatalog(catalog), 'utf-8');
  const out = join(dir, 'out');
  const run = spawnSync(process.execPath, [BUILD, '--catalog', catalogFile, '--out-root', out], { encoding: 'utf-8' });
  if (run.status !== 0) throw new Error(`build_graph failed:\n${run.stderr}`);
  return out;
};

const verify = (outRoot: string, extra: string[] = []) =>
  spawnSync(process.execPath, [VERIFY, '--root', outRoot, ...extra], { encoding: 'utf-8' });

/** Run a CommonJS snippet in a fresh Node process with the native client as `Database`. */
const native = (code: string, store: string) => {
  const result = spawnSync(
    process.execPath,
    ['--input-type=commonjs', '-e', `const { Database } = require(process.env.RELATE_NATIVE);\n${code}`],
    { encoding: 'utf-8', env: { ...process.env, RELATE_NATIVE, STORE: store } },
  );
  if (result.status !== 0) throw new Error(`native snippet failed:\n${result.stderr}`);
};

/** Open a copied store writable, run one statement, checkpoint. */
const tamperStore = (outRoot: string, statement: string) =>
  native(
    `const db = Database.open(process.env.STORE); db.connect().query(${JSON.stringify(statement)}); db.checkpoint();`,
    join(outRoot, OUTPUTS.store),
  );

const sha256Hex = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const renderJson = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const readJson = <T>(file: string) => JSON.parse(readFileSync(file, 'utf-8')) as T;

/** Edit the manifest and recompute its hash, so only the edited field can fail. */
const editManifest = (outRoot: string, fn: (m: StoreManifest) => void, reseal = true) => {
  const file = join(outRoot, OUTPUTS.manifest);
  const manifest = readJson<StoreManifest>(file);
  fn(manifest);
  if (reseal) manifest.manifest_hash = manifestHash(manifest);
  writeFileSync(file, renderJson(manifest), 'utf-8');
};

/** Edit graph.json, then record its new SHA-256 in the manifest and reseal it. */
const editGraph = (outRoot: string, fn: (g: GraphFile) => void) => {
  const file = join(outRoot, OUTPUTS.graph);
  const graph = readJson<GraphFile>(file);
  fn(graph);
  const text = renderJson(graph);
  writeFileSync(file, text, 'utf-8');
  editManifest(outRoot, (m) => {
    m.graph_json.sha256 = sha256Hex(text);
  });
};

const fingerprint = (outRoot: string) => ({
  sha256: sha256Hex(readFileSync(join(outRoot, OUTPUTS.store))),
  files: readdirSync(join(outRoot, 'data')).sort(),
});

// One build of the synthetic catalog; each test verifies a private copy.
let syntheticBase: string;
beforeAll(() => {
  syntheticBase = buildOutputs(syntheticCatalog());
});
afterAll(() => {
  rmSync(join(syntheticBase, '..'), { recursive: true, force: true });
});
const syntheticCopy = () => {
  const out = join(tempDir(), 'out');
  cpSync(syntheticBase, out, { recursive: true });
  return out;
};

const expectFailure = (result: ReturnType<typeof verify>, ...messages: RegExp[]) => {
  expect(result.status, result.stdout + result.stderr).toBe(1);
  expect(result.stderr).toMatch(/FAILED with \d+ difference/);
  for (const m of messages) expect(result.stderr).toMatch(m);
};

// ---------------------------------------------------------------------------
// Passing outputs
// ---------------------------------------------------------------------------

describe('verify_store: matching outputs pass', () => {
  it('passes on the synthetic catalog, opening the store read-only and leaving it unchanged', () => {
    const out = syntheticCopy();
    const before = fingerprint(out);
    const result = verify(out);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toMatch(/2 states, 4 moves, 3 CAN_FOLLOW, 4 STARTS_IN, 4 ENDS_IN \(6 nodes, 11 relationships\)/);
    expect(result.stdout).toMatch(/2 structural, 4 per-move neighbour/);
    expect(result.stdout).toMatch(/checked 10 graph\.json check\(s\) on both engines/);
    expect(result.stdout).toMatch(/OK, both graphs match/);
    expect(fingerprint(out)).toEqual(before);
  });

  it('passes on the recorded same-state, extra-count fixture, which compiles to no CAN_FOLLOW', () => {
    const { notes, errors } = readVaultNotes(FIXTURE);
    expect(errors).toEqual([]);
    const compiled = compileCatalog(notes);
    if (!compiled.ok) throw new Error('the recorded fixture must compile');
    const out = buildOutputs(compiled.catalog, tempDir());
    const result = verify(out);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/2 states, 2 moves, 0 CAN_FOLLOW/);
  });

  it('passes on the empty graph from a pending-only catalog', () => {
    const compiled = compileCatalog(new Map());
    if (!compiled.ok) throw new Error('an empty catalog must compile');
    const out = buildOutputs(compiled.catalog, tempDir());
    expect(readJson<StoreManifest>(join(out, OUTPUTS.manifest)).store.counts).toEqual(EMPTY_COUNTS);
    const result = verify(out);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/0 states, 0 moves, 0 CAN_FOLLOW/);
  });
});

// ---------------------------------------------------------------------------
// Differences between the two graphs
// ---------------------------------------------------------------------------

describe('verify_store: differences fail', () => {
  it('fails when one relationship property is altered in the store', () => {
    const out = syntheticCopy();
    tamperStore(out, "MATCH ()-[t:CAN_FOLLOW {id: 'transition-M101-M102'}]->() SET t.score = 0.5");
    expectFailure(
      verify(out),
      /structure-relationships: CAN_FOLLOW transition-M101-M102: properties\.score: native 0\.5, wasm 0\.9/,
      /structure-neighbours-M101: row only in the native store/,
    );
  });

  it('fails when one relationship property is altered in graph.json, with the manifest resealed', () => {
    const out = syntheticCopy();
    editGraph(out, (g) => {
      const load = g.load.statements.find((s) => s.id === 'graph-load-can-follow')!;
      const pairs = load.params!.can_follow as Record<string, unknown>[];
      pairs.find((p) => p.id === 'transition-M102-M103')!.cue = 'Altered cue';
    });
    const result = verify(out);
    expectFailure(
      result,
      /CAN_FOLLOW transition-M102-M103: properties\.cue: native "Synthetic cue for tests", wasm "Altered cue"/,
    );
    // Only the graph content differs: the resealed manifest still matches graph.json.
    expect(result.stderr).not.toMatch(/manifest:/);
  });

  it('fails when a property keeps its value but changes type', () => {
    const out = syntheticCopy();
    tamperStore(out, "MATCH ()-[t:CAN_FOLLOW {id: 'transition-M103-M101'}]->() SET t.extra_counts = 0.0");
    expectFailure(
      verify(out),
      /CAN_FOLLOW transition-M103-M101: types\.extra_counts: native "FLOAT NOT NULL", wasm "INTEGER NOT NULL"/,
    );
  });

  it('fails on a missing node and its edges', () => {
    const out = syntheticCopy();
    tamperStore(out, "MATCH (m:Move {id: 'M104'}) DETACH DELETE m");
    expectFailure(
      verify(out),
      /structure-nodes: node Move M104 is only in the WASM graph/,
      /structure-relationships: STARTS_IN M104->S_A is only in the WASM graph/,
      /native: counts .* differ from manifest store\.counts/,
      /native: check graph-check-count-moves returned/,
    );
  });

  it('fails on an extra edge', () => {
    const out = syntheticCopy();
    tamperStore(
      out,
      "MATCH (a:Move {id: 'M103'}), (b:Move {id: 'M104'}) CREATE (a)-[:CAN_FOLLOW {id: 'transition-M103-M104', score: 0.9, " +
        "extra_counts: 0, cue: 'Synthetic cue for tests', reviewed: true}]->(b)",
    );
    expectFailure(verify(out), /structure-relationships: CAN_FOLLOW transition-M103-M104 is only in the native store/);
  });

  it('fails on a changed endpoint with every property kept', () => {
    const out = syntheticCopy();
    tamperStore(
      out,
      "MATCH (a:Move {id: 'M103'})-[t:CAN_FOLLOW]->(:Move {id: 'M101'}), (c:Move {id: 'M104'}) " +
        'CREATE (a)-[n:CAN_FOLLOW]->(c) SET n = properties(t) DELETE t',
    );
    expectFailure(
      verify(out),
      /structure-relationships: CAN_FOLLOW transition-M103-M101: target: native "M104", wasm "M101"/,
      /native: check graph-check-can-follow-pairs returned/,
    );
  });

  it('fails on a missing node in graph.json', () => {
    const out = syntheticCopy();
    editGraph(out, (g) => {
      const load = g.load.statements.find((s) => s.id === 'graph-load-moves')!;
      load.params!.moves = (load.params!.moves as { id: string }[]).filter((m) => m.id !== 'M104');
    });
    expectFailure(
      verify(out),
      /wasm: graph\.json fails the browser load checks/,
      /structure-nodes: node Move M104 is only in the native store/,
    );
  });
});

// ---------------------------------------------------------------------------
// Manifest and file checks
// ---------------------------------------------------------------------------

describe('verify_store: manifest cross-checks', () => {
  it('fails when the catalog hash differs from graph.json', () => {
    const out = syntheticCopy();
    editManifest(out, (m) => {
      m.catalog_hash = '0'.repeat(64);
    });
    expectFailure(verify(out), /manifest: catalog_hash 0{64} differs from graph\.json's/);
  });

  it('fails when the manifest counts differ', () => {
    const out = syntheticCopy();
    editManifest(out, (m) => {
      m.store.counts.moves = 5;
    });
    expectFailure(verify(out), /manifest: store\.counts .* differ from graph\.json counts/, /native: counts .* differ from manifest store\.counts/);
  });

  it('fails when graph.json bytes no longer match the recorded SHA-256', () => {
    const out = syntheticCopy();
    writeFileSync(join(out, OUTPUTS.graph), `${readFileSync(join(out, OUTPUTS.graph), 'utf-8')}\n`, 'utf-8');
    expectFailure(verify(out), /manifest: graph_json\.sha256 .* differs from the SHA-256 of public\/data\/graph\.json/);
  });

  it('fails when the manifest is edited without updating its hash', () => {
    const out = syntheticCopy();
    editManifest(out, (m) => {
      m.engine.native_version = '1.4.1';
    }, false);
    expectFailure(verify(out), /manifest: manifest_hash .* does not match its content/, /engine\.native_version is 1\.4\.1/);
  });

  it('fails when the store is missing', () => {
    const out = syntheticCopy();
    rmSync(join(out, OUTPUTS.store));
    expectFailure(verify(out), /data\/bachatlas\.rl not found .* run npm run build:graph/);
  });
});

// ---------------------------------------------------------------------------
// Query pack extension point
// ---------------------------------------------------------------------------

describe('verify_store: query pack', () => {
  const pack = (source: string) => {
    const file = join(tempDir(), 'queries.mjs');
    writeFileSync(file, source, 'utf-8');
    return file;
  };

  it("runs the pack's parity cases on both engines and reports their differences", () => {
    const file = pack(`export const parityCases = (sample) => sample.pairs.map((p) => ({
      id: 'pack-follow-' + p.from,
      statement: 'MATCH (a:Move {id: $from})-[t:CAN_FOLLOW]->(b:Move) RETURN b.id AS id, t.score AS score ORDER BY score DESC, id',
      params: { from: p.from },
    }));`);
    const out = syntheticCopy();
    const ok = verify(out, ['--query-pack', file]);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toMatch(/3 from the query pack/);

    tamperStore(out, "MATCH ()-[t:CAN_FOLLOW {id: 'transition-M102-M103'}]->() SET t.score = 0.1");
    expectFailure(verify(out, ['--query-pack', file]), /pack-follow-M102: row only in the native store: \{"id":"M103","score":0\.1\}/);
  });

  it('runs the committed query pack by default and reports a changed pair property through it', () => {
    const out = syntheticCopy();
    const ok = verify(out);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toMatch(/[1-9]\d* from the query pack/);

    tamperStore(out, "MATCH ()-[t:CAN_FOLLOW {id: 'transition-M101-M102'}]->() SET t.cue = 'Tampered cue'");
    expectFailure(
      verify(out),
      /pack-follow-up-M101-2-moderna-none: follow-up M102: t\.properties\.cue: native "Tampered cue", wasm "Synthetic cue for tests"/,
      /pack-explanation-M101-M102: explanation M101: t\.properties\.cue/,
    );
  });

  it('fails when the pack exists without the parityCases export', () => {
    const file = pack('export const QUERIES = [];');
    expectFailure(verify(syntheticCopy(), ['--query-pack', file]), /exists but does not export parityCases\(sample\)/);
  });

  it('fails a pack case that writes', () => {
    const file = pack(`export const parityCases = () => [
      { id: 'pack-write', statement: "CREATE (:Stray {id: 'x'})", params: null },
    ];`);
    expectFailure(verify(syntheticCopy(), ['--query-pack', file]), /native: pack-write failed/, /wasm: pack-write is not read-only: nodes_created 1/);
  });
});

// ---------------------------------------------------------------------------
// Row comparison
// ---------------------------------------------------------------------------

describe('verify_store: compareResults', () => {
  const result = (rows: Record<string, unknown>[], columns = ['id', 'v']) => ({ columns, rows });

  it('ignores order for `any` and reports it for `exact`', () => {
    const a = result([{ id: 'x', v: 1 }, { id: 'y', v: 2 }]);
    const b = result([{ id: 'y', v: 2 }, { id: 'x', v: 1 }]);
    expect(compareResults({ id: 'q', order: 'any' }, a, b)).toEqual([]);
    expect(compareResults({ id: 'q' }, a, b)).toEqual([
      'q: rows come back in a different order from row 0: native {"id":"x","v":1}, wasm {"id":"y","v":2}',
    ]);
  });

  it('names keyed rows and the field that differs, including an absent property', () => {
    const key = (row: Record<string, unknown>) => `row ${String(row.id)}`;
    const a = result([{ id: 'x', v: { a: 1, b: 2 } }, { id: 'z', v: null }]);
    const b = result([{ id: 'x', v: { a: 1 } }, { id: 'w', v: null }]);
    expect(compareResults({ id: 'q', order: 'any', key }, a, b)).toEqual([
      'q: row w is only in the WASM graph (1 row(s)): {"id":"w","v":null}',
      'q: row x: v.b: native 2, wasm (absent)',
      'q: row z is only in the native store (1 row(s)): {"id":"z","v":null}',
    ]);
  });

  it('reports column differences and keeps int64 and typed values distinct', () => {
    expect(compareResults({ id: 'q' }, result([], ['a']), result([], ['b']))).toEqual(['q: columns differ: native ["a"], wasm ["b"]']);
    expect(canonical(9007199254740993n)).not.toBe(canonical(9007199254740992));
    expect(compareResults({ id: 'q' }, result([{ id: 'x', v: 1n }]), result([{ id: 'x', v: 1 }]))).toHaveLength(2);
  });

  // **Validates: Requirements 7.2**
  it('property: a shuffled copy matches under `any`, and one altered value never does', () => {
    let seed = 7202612;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const values = [0, 1, 0.5, -2, 'a', 'b', true, false, null, ['x'], ['x', 'y'], { k: 1 }];
    const pick = () => structuredClone(values[Math.floor(rand() * values.length)]);
    for (let run = 0; run < 200; run++) {
      const rows = Array.from({ length: 1 + Math.floor(rand() * 6) }, (_, i) => ({ id: `r${i}`, v: pick(), w: pick() }));
      const shuffled = [...rows].sort(() => rand() - 0.5).map((r) => structuredClone(r));
      const key = (row: Record<string, unknown>) => String(row.id);
      for (const k of [undefined, key]) {
        expect(compareResults({ id: 'q', order: 'any', key: k }, result(rows), result(shuffled)), `run ${run}`).toEqual([]);
        const altered = structuredClone(shuffled);
        const target = altered[Math.floor(rand() * altered.length)]!;
        const before = canonical(target.v);
        do target.v = pick();
        while (canonical(target.v) === before);
        expect(compareResults({ id: 'q', order: 'any', key: k }, result(rows), result(altered)).length, `run ${run}`).toBeGreaterThan(0);
      }
    }
  });
});
