// npm run inspect tests (plan §10, §15; R10.3).
// Every approved record here is synthetic test data with a placeholder
// reviewer. Nothing in this file approves a vault record. Stores are built in,
// and tampered with only in, temporary directories, never data/bachatlas.rl.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Catalog, renderCatalog } from '../scripts/build_catalog';
import { OUTPUTS } from '../scripts/build_graph';
import { EMPTY_TRANSITIONS_MESSAGE, parseArgs, stripLiterals, writeRefusal } from '../scripts/inspect';
import { compile, syntheticCatalog } from './support/synthetic_catalog';

const root = fileURLToPath(new URL('..', import.meta.url));
const BUILD = join(root, 'scripts/build_graph.ts');
const INSPECT = join(root, 'scripts/inspect.ts');
const RELATE_NATIVE = join(root, 'node_modules/@relate/relate');

const temps: string[] = [];
const tempDir = (prefix = 'bachatlas-inspect-') => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Build all three outputs for a catalog into a fresh output root (a child process: one native open per process). */
const buildOutputs = (catalog: Catalog) => {
  const dir = tempDir();
  const catalogFile = join(dir, 'catalog.json');
  writeFileSync(catalogFile, renderCatalog(catalog), 'utf-8');
  const out = join(dir, 'out');
  const run = spawnSync(process.execPath, [BUILD, '--catalog', catalogFile, '--out-root', out], { encoding: 'utf-8' });
  if (run.status !== 0) throw new Error(`build_graph failed:\n${run.stderr}`);
  return out;
};

const copyRoot = (from: string) => {
  const to = join(tempDir(), 'out');
  cpSync(from, to, { recursive: true });
  return to;
};

const inspect = (outRoot: string, args: string[]) =>
  spawnSync(process.execPath, [INSPECT, '--root', outRoot, ...args], { encoding: 'utf-8' });

const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
/** The store's bytes and the listing of its directory. */
const storeState = (outRoot: string) => ({
  sha256: sha256(join(outRoot, OUTPUTS.store)),
  files: readdirSync(join(outRoot, 'data')).sort(),
});

/** Run inspect and assert the store was not touched. */
const inspectUnchanged = (outRoot: string, args: string[]) => {
  const before = storeState(outRoot);
  const result = inspect(outRoot, args);
  expect(storeState(outRoot)).toEqual(before);
  return result;
};

let synthetic: string;
let empty: string;
beforeAll(() => {
  synthetic = buildOutputs(syntheticCatalog());
  empty = buildOutputs(compile([]));
}, 120_000);

describe('inspect --query transitions', () => {
  it('prints every reviewed connection path from a synthetic store, read-only', () => {
    const run = inspectUnchanged(synthetic, ['--query', 'transitions']);
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    const lines = run.stdout.trim().split('\n');
    expect(lines[0]).toMatch(/^inspect: .*bachatlas\.rl \(read-only\), Relate 1\.4\.0, catalog [0-9a-f]{64}, query transitions$/);
    const review = 'Synthetic cue for tests; Placeholder Reviewer (synthetic test fixture), 2000-01-01';
    expect(lines.slice(1)).toEqual([
      `M101 Synthetic move M101 --[${review}]--> S_A --> M102 Synthetic move M102`,
      `M102 Synthetic move M102 --[${review}]--> S_B --> M103 Synthetic move M103`,
      `M103 Synthetic move M103 --[${review}]--> S_A --> M101 Synthetic move M101`,
      '3 reviewed transition(s)',
    ]);
    // M104 starts in S_A, where M101 and M103 end, but no pair record names it.
    expect(run.stdout).not.toMatch(/--> M104/);
  });

  it('gives the rows as JSON with --json', () => {
    const run = inspectUnchanged(synthetic, ['--query', 'transitions', '--json']);
    expect(run.status).toBe(0);
    const report = JSON.parse(run.stdout) as { ok: boolean; read_only: boolean; relate_version: string; rows: { id: string }[] };
    expect(report.ok).toBe(true);
    expect(report.read_only).toBe(true);
    expect(report.relate_version).toBe('1.4.0');
    expect(report.rows.map((r) => r.id)).toEqual(['transition-M101-M102', 'transition-M102-M103', 'transition-M103-M101']);
  });

  it('says so plainly when the store has no approved records', () => {
    const run = inspectUnchanged(empty, ['--query', 'transitions']);
    expect(run.status).toBe(0);
    expect(run.stdout.trim().split('\n').slice(1)).toEqual([EMPTY_TRANSITIONS_MESSAGE]);
    expect(EMPTY_TRANSITIONS_MESSAGE).toBe('0 reviewed transitions; the catalog has no approved records yet');
  });

  it('fails when a CAN_FOLLOW in the store is not a reviewed path', () => {
    const copy = copyRoot(synthetic);
    const store = join(copy, OUTPUTS.store);
    const tamper = spawnSync(
      process.execPath,
      [
        '--input-type=commonjs',
        '-e',
        'const { Database } = require(process.env.RELATE_NATIVE); const db = Database.open(process.env.STORE); ' +
          "db.connect().query(\"MATCH ()-[t:CAN_FOLLOW {id: 'transition-M102-M103'}]->() SET t.extra_counts = 2\"); db.checkpoint();",
      ],
      { encoding: 'utf-8', env: { ...process.env, RELATE_NATIVE, STORE: store } },
    );
    expect(tamper.status, tamper.stderr).toBe(0);
    const run = inspectUnchanged(copy, ['--query', 'transitions']);
    expect(run.status).toBe(1);
    expect(run.stdout).not.toMatch(/transition-M102-M103|--> M103/);
    expect(run.stderr).toMatch(/3 CAN_FOLLOW relationship\(s\) but only 2 form a reviewed path/);
  });
});

describe('inspect: other named queries', () => {
  it('lists moves and states', () => {
    const moves = inspectUnchanged(synthetic, ['--query', 'moves']);
    expect(moves.status).toBe(0);
    expect(moves.stdout).toContain('M104 Synthetic move M104: beginner, 16 counts, moderna; S_A -> S_A');
    expect(moves.stdout).toContain('4 moves');
    const states = inspectUnchanged(synthetic, ['--query', 'states']);
    expect(states.status).toBe(0);
    expect(states.stdout).toContain('S_B Synthetic state S_B: open_two_hand');
    expect(states.stdout).toContain('2 states');
  });

  it('summarizes counts and the manifest catalog hash', () => {
    const run = inspectUnchanged(synthetic, ['--query', 'summary']);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('counts: 2 states, 4 moves, 3 CAN_FOLLOW, 4 STARTS_IN, 4 ENDS_IN (6 nodes, 11 relationships)');
    expect(run.stdout).toContain(`manifest catalog_hash: ${syntheticCatalog().content_hash}`);
  });

  it('fails the summary when the manifest counts differ from the store', () => {
    const copy = copyRoot(synthetic);
    const file = join(copy, OUTPUTS.manifest);
    const manifest = JSON.parse(readFileSync(file, 'utf-8')) as { store: { counts: { can_follow: number } } };
    manifest.store.counts.can_follow = 4;
    writeFileSync(file, JSON.stringify(manifest), 'utf-8');
    const run = inspectUnchanged(copy, ['--query', 'summary']);
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/differ from the manifest's store\.counts/);
  });
});

describe('inspect --query query (ad-hoc reads)', () => {
  it('runs a read with parameters', () => {
    const run = inspectUnchanged(synthetic, [
      '--cypher',
      'MATCH (a:Move {id: $id})-[t:CAN_FOLLOW]->(b:Move) RETURN b.id AS next',
      '--params',
      '{"id":"M101"}',
    ]);
    expect(run.status).toBe(0);
    expect(run.stdout.trim().split('\n').slice(1)).toEqual(['next', 'M102', '1 row(s)']);
  });

  it.each([
    ['CREATE (:Move {id: "M999"})'],
    ['MATCH (m:Move) SET m.reviewed = false'],
    ['MATCH (m:Move) DETACH DELETE m'],
    ['MERGE (:State {id: "S_X"})'],
  ])('refuses the write %s and leaves the store unchanged', (cypher) => {
    const run = inspectUnchanged(synthetic, ['--query', 'query', '--cypher', cypher]);
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/FAILED: refused: .*inspect runs reads only/);
    // The store still has exactly its moves.
    const check = inspect(synthetic, ['--cypher', 'MATCH (m:Move) WHERE m.reviewed = true RETURN count(m) AS n']);
    expect(check.stdout.trim().split('\n').slice(1)).toEqual(['n', '4', '1 row(s)']);
  });

  it('exits nonzero on an engine error', () => {
    const run = inspectUnchanged(synthetic, ['--cypher', 'MATCH (n RETURN n']);
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/FAILED: engine error: .*SyntaxError/);
  });
});

describe('inspect: errors and arguments', () => {
  it('fails when there is no store', () => {
    const run = inspect(tempDir(), ['--query', 'transitions']);
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/data\/bachatlas\.rl not found/);
  });

  it('exits 2 on a usage error', () => {
    for (const args of [[], ['--query', 'nope'], ['--query', 'moves', '--cypher', 'RETURN 1'], ['--query', 'query'], ['--bogus']]) {
      expect(inspect(synthetic, args).status).toBe(2);
    }
  });

  it('parses arguments', () => {
    expect(parseArgs(['--query', 'transitions'], '/r')).toEqual({ ok: true, root: '/r', json: false, options: { query: 'transitions', params: null } });
    expect(parseArgs(['--cypher', 'RETURN 1', '--params', '{"a":1}', '--json'], '/r')).toEqual({
      ok: true,
      root: '/r',
      json: true,
      options: { query: 'query', cypher: 'RETURN 1', params: { a: 1 } },
    });
    expect(parseArgs(['--cypher', 'RETURN 1', '--params', '[1]'], '/r').ok).toBe(false);
  });
});

describe('writeRefusal', () => {
  it.each([
    'MATCH (n) RETURN n',
    "MATCH (m:Move) WHERE m.title = 'Create a frame; set and remove' RETURN m",
    'MATCH (n) // CREATE (x)\nRETURN n',
    'MATCH (n) /* DELETE n */ RETURN n',
    'MATCH (n) RETURN n.id AS `set`;',
    'CALL dbms.components() YIELD name RETURN name',
  ])('allows the read %s', (cypher) => {
    expect(writeRefusal(cypher)).toBeNull();
  });

  it.each([
    ['CREATE (n)', /CREATE/],
    ['match (n) set n.x = 1', /SET/],
    ['MATCH (n) REMOVE n.x', /REMOVE/],
    ['MATCH (n) DETACH DELETE n', /DETACH/],
    ['LOAD CSV FROM "file:///x" AS row RETURN row', /LOAD CSV/],
    ['MATCH (n) FOREACH (x IN [1] | CREATE (:Y))', /FOREACH|CREATE/],
    ['DROP INDEX x', /DROP/],
    ['MATCH (n) RETURN n; MATCH (m) RETURN m', /one statement/],
    ['   ', /empty/],
  ])('refuses %s', (cypher, reason) => {
    expect(writeRefusal(cypher)).toMatch(reason);
  });

  it('blanks string literals, quoted names and comments', () => {
    expect(stripLiterals("RETURN 'a\\'b' AS `x y` // tail")).toBe('RETURN  ?  AS  ?   ');
  });
});
