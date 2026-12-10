// Write both graph outputs from the validated catalog (plan §5, §6.3, §10; R7.1).
//
//   build/catalog.json
//     -> public/data/graph.json     browser transport: the ordered load statements,
//                                   their parameters and the verification checks a
//                                   fresh WASM worker runs (src/graph/engine.ts)
//     -> data/bachatlas.rl          native single-file Relate store, rebuilt from
//                                   scratch through @relate/relate
//     -> data/store-manifest.json   catalog hash, counts, engine version
//
// Both graphs come from the same statements and parameters, so they hold the
// same records. Only records in the catalog's `states`, `moves` and
// `can_follow` arrays enter the graph. CAN_FOLLOW relationships come from
// `can_follow` and nothing else: there is no state-match fallback.
//
// The catalog is re-validated before anything is written: its shape, every
// review and pair rule the compiler enforces (approved with a named human
// reviewer, extra_counts 0, a cue, one exact shared state, known IDs, no
// duplicates), its counts, and its content hash, recomputed from its content.
// A catalog that fails any check is refused and no output is touched.
//
// Order of work:
// 1. Validate the catalog and derive the load plan.
// 2. Load the plan into an in-memory Relate WASM store, checking every
//    envelope's `error`, every statement's mutation counters and every check.
// 3. Delete data/bachatlas.rl and any sidecar files, then load the same plan
//    into a fresh native store. The native client throws a RelateError
//    whenever the engine reports an error (it reads the result's error flag),
//    and the result shape is checked too. Checkpoint, then rerun the checks
//    and query the counts from the store.
// 4. Write graph.json and the manifest. If step 3 or 4 fails, all three
//    outputs are removed, so no half-built store or stale manifest remains.
//
// Determinism: Relate writes different .rl bytes for the same graph (file
// layout and WAL contents vary between runs), so the store file is not hashed.
// `manifest_hash` is a SHA-256 over the canonical JSON of every other manifest
// field: the catalog hash, the graph.json hash, the engine versions and the
// counts queried from both engines. Two runs from the same catalog give the
// same graph.json bytes and the same manifest bytes.
//
// Usage:
//   node scripts/build_graph.ts [--catalog <file>] [--out-root <dir>]
// Defaults: --catalog build/catalog.json, --out-root the repository root.
// Outputs go to <out-root>/public/data/graph.json, <out-root>/data/bachatlas.rl
// and <out-root>/data/store-manifest.json.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RelateDb } from '@relate/relate-wasm';
import { z } from 'zod';
import { byCodeUnit, canonicalJson, initWasm, sha256Hex } from './_shared.ts';
import {
  AUTOMATED_REVIEWER,
  CATALOG_FORMAT,
  CATALOG_FORMAT_VERSION,
  type Catalog,
  contentHash,
} from './build_catalog.ts';
import {
  ENERGIES,
  ENERGY_RANK,
  LEVEL_RANK,
  LEVELS,
  MOMENTS,
  MOVE_COUNTS,
  MoveId,
  NonBlankText,
  NonNegativeInt,
  REASON_CODES,
  SAFETY_LEVELS,
  SECTION_KINDS,
  Sha256Hex,
  SnakeToken,
  StateId,
  STYLES,
  TransitionId,
  WEIGHT_FEET,
} from '../src/catalog/schema.ts';
import { execute as wasmExecute, RELATE_VERSION, sameRows, VERSION_CHECK } from '../src/graph/engine.ts';
import type { Check, LoadPlan, Row, Statement } from '../src/graph/protocol.ts';

export const GRAPH_FORMAT = 'bachatlas-graph';
export const GRAPH_FORMAT_VERSION = 1;
export const MANIFEST_FORMAT = 'bachatlas-store-manifest';
export const MANIFEST_FORMAT_VERSION = 1;

/** Output paths relative to the output root (plan §5, §15). */
export const OUTPUTS = {
  graph: 'public/data/graph.json',
  store: 'data/bachatlas.rl',
  manifest: 'data/store-manifest.json',
} as const;

export const RELATE_PACKAGES = ['@relate/relate', '@relate/relate-wasm'] as const;

// ---------------------------------------------------------------------------
// Catalog validation
// ---------------------------------------------------------------------------

const text = NonBlankText;
const token = SnakeToken;
const sha256 = Sha256Hex;
const count = NonNegativeInt;

/** Review fields every compiled record carries: an approval by a named human. */
const reviewed = {
  reviewed: z.literal(true),
  reviewer: text.refine((name) => !AUTOMATED_REVIEWER.test(name), 'Reviewer names an automated tool'),
  reviewed_at: z.iso.date(),
  evidence: text.nullable(),
};

const CatalogStateSchema = z.strictObject({
  id: StateId,
  title: text,
  description: text.nullable(),
  hold: token,
  relative_position: token,
  hand_connections: z.array(token).min(1),
  leader_weight_foot: z.enum(WEIGHT_FEET),
  follower_weight_foot: z.enum(WEIGHT_FEET),
  leader_facing: token,
  follower_facing: token,
  distance: token,
  arm_configuration: token,
  terminal: z.boolean(),
  ...reviewed,
});

const CatalogMoveSchema = z.strictObject({
  id: MoveId,
  title: text,
  family: token,
  level: z.enum(LEVELS),
  level_rank: count,
  styles: z.array(z.enum(STYLES)).min(1),
  counts: z.literal(MOVE_COUNTS),
  energy: z.enum(ENERGIES),
  energy_rank: count,
  entry_state: StateId,
  exit_state: StateId,
  sections: z.array(z.enum(SECTION_KINDS)),
  moments: z.array(z.enum(MOMENTS)),
  terminal: z.boolean(),
  lead_cue: text.nullable(),
  follow_cue: text.nullable(),
  safety_level: z.enum(SAFETY_LEVELS),
  prerequisite_notes: text.nullable(),
  ...reviewed,
});

const CatalogCanFollowSchema = z.strictObject({
  id: TransitionId,
  from: MoveId,
  to: MoveId,
  state: StateId,
  score: z.number().min(0).max(1),
  extra_counts: z.literal(0, 'A CAN_FOLLOW pair must have extra_counts 0'),
  source_extra_counts: count.nullable(),
  cue: text,
  reasons: z.array(z.enum(REASON_CODES)),
  ...reviewed,
});

const CatalogFileSchema = z.strictObject({
  format: z.literal(CATALOG_FORMAT),
  format_version: z.literal(CATALOG_FORMAT_VERSION),
  content_hash: sha256,
  counts: z.strictObject({ states: count, moves: count, can_follow: count }),
  states: z.array(CatalogStateSchema),
  moves: z.array(CatalogMoveSchema),
  can_follow: z.array(CatalogCanFollowSchema),
  /** Review progress. Not part of the graph or the hash, and not loaded. */
  review: z.record(z.string(), z.unknown()),
});

export type CatalogCheck = { ok: true; catalog: Catalog } | { ok: false; errors: string[] };

function duplicates(values: string[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const v of values) (seen.has(v) ? repeated : seen).add(v);
  return [...repeated];
}

/**
 * Re-validate a compiled catalog. Lists every problem found. The graph build
 * runs only on a catalog that passes, so nothing outside the catalog's
 * approved records can reach either graph.
 */
export function validateCatalog(value: unknown): CatalogCheck {
  const parsed = CatalogFileSchema.safeParse(value);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => `${i.path.length > 0 ? i.path.join('.') : '(catalog)'}: ${i.message}`),
    };
  }
  const catalog = parsed.data;
  const errors: string[] = [];

  for (const [name, records] of [
    ['states', catalog.states],
    ['moves', catalog.moves],
    ['can_follow', catalog.can_follow],
  ] as const) {
    if (catalog.counts[name] !== records.length) {
      errors.push(`counts.${name} is ${catalog.counts[name]} but the catalog holds ${records.length}`);
    }
    for (const id of duplicates(records.map((r) => r.id))) errors.push(`${name}: duplicate ID ${id}`);
  }
  for (const pair of duplicates(catalog.can_follow.map((p) => `${p.from} to ${p.to}`))) {
    errors.push(`can_follow: duplicate pair ${pair}`);
  }

  const states = new Set(catalog.states.map((s) => s.id));
  const moves = new Map(catalog.moves.map((m) => [m.id, m]));
  for (const m of catalog.moves) {
    if (m.level_rank !== LEVEL_RANK[m.level]) errors.push(`${m.id}: level_rank ${m.level_rank} does not match level ${m.level}`);
    if (m.energy_rank !== ENERGY_RANK[m.energy]) errors.push(`${m.id}: energy_rank ${m.energy_rank} does not match energy ${m.energy}`);
    for (const key of ['entry_state', 'exit_state'] as const) {
      if (!states.has(m[key])) errors.push(`${m.id}: ${key} ${m[key]} is not an approved state in the catalog`);
    }
  }
  for (const p of catalog.can_follow) {
    if (p.id !== `transition-${p.from}-${p.to}`) errors.push(`${p.id}: ID must be transition-${p.from}-${p.to}`);
    const from = moves.get(p.from);
    const to = moves.get(p.to);
    if (!from) errors.push(`${p.id}: source move ${p.from} is not in the catalog`);
    if (!to) errors.push(`${p.id}: target move ${p.to} is not in the catalog`);
    if (from && from.exit_state !== p.state) errors.push(`${p.id}: ${p.from} ends in ${from.exit_state}, not ${p.state}`);
    if (to && to.entry_state !== p.state) errors.push(`${p.id}: ${p.to} starts in ${to.entry_state}, not ${p.state}`);
  }

  const recomputed = contentHash(catalog);
  if (recomputed !== catalog.content_hash) {
    errors.push(`content_hash ${catalog.content_hash} does not match the catalog content (${recomputed})`);
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, catalog: catalog as Catalog };
}

// ---------------------------------------------------------------------------
// Load plan (plan §6.3 runtime schema)
// ---------------------------------------------------------------------------

/** Node and relationship properties from plan §6.3. A null value leaves the property unset. */
export const STATE_PROPERTIES = [
  'id', 'title', 'hold', 'relative_position', 'hand_connections', 'leader_weight_foot',
  'follower_weight_foot', 'leader_facing', 'follower_facing', 'distance', 'arm_configuration', 'reviewed',
] as const;
export const MOVE_PROPERTIES = [
  'id', 'title', 'level_rank', 'styles', 'counts', 'energy_rank', 'sections', 'moments',
  'lead_cue', 'follow_cue', 'prerequisite_notes', 'reviewed',
] as const;
export const CAN_FOLLOW_PROPERTIES = [
  'id', 'score', 'extra_counts', 'cue', 'reasons', 'reviewed', 'reviewer', 'reviewed_at',
] as const;

export interface GraphCounts {
  nodes: number;
  relationships: number;
  states: number;
  moves: number;
  starts_in: number;
  ends_in: number;
  can_follow: number;
}

/** One query per count. Run as checks in both engines, and to fill the manifest. */
export const COUNT_QUERIES: Record<keyof GraphCounts, string> = {
  nodes: 'MATCH (x) RETURN count(x) AS n',
  relationships: 'MATCH ()-[r]->() RETURN count(r) AS n',
  states: 'MATCH (x:State) RETURN count(x) AS n',
  moves: 'MATCH (x:Move) RETURN count(x) AS n',
  starts_in: 'MATCH (:Move)-[r:STARTS_IN]->(:State) RETURN count(r) AS n',
  ends_in: 'MATCH (:Move)-[r:ENDS_IN]->(:State) RETURN count(r) AS n',
  can_follow: 'MATCH (:Move)-[r:CAN_FOLLOW]->(:Move) RETURN count(r) AS n',
};
const COUNT_KEYS = Object.keys(COUNT_QUERIES) as (keyof GraphCounts)[];

/** Mutation counters each load statement must report. */
export type ExpectedStats = Record<string, { nodes_created: number; relationships_created: number }>;

export interface GraphBuild {
  plan: LoadPlan;
  expectedStats: ExpectedStats;
  counts: GraphCounts;
}

function pick<K extends string>(record: Record<string, unknown>, keys: readonly K[]): Record<K, unknown> {
  return Object.fromEntries(keys.map((k) => [k, record[k]])) as Record<K, unknown>;
}

const propertyMap = (keys: readonly string[]) => `{${keys.map((k) => `${k}: r.${k}`).join(', ')}}`;

/** The ordered statements and checks that build the runtime graph from a validated catalog. */
export function graphBuild(catalog: Catalog): GraphBuild {
  const states = catalog.states.map((s) => pick(s as unknown as Record<string, unknown>, STATE_PROPERTIES));
  const moves = catalog.moves.map((m) => pick(m as unknown as Record<string, unknown>, MOVE_PROPERTIES));
  const startsIn = catalog.moves.map((m) => ({ move: m.id, state: m.entry_state }));
  const endsIn = catalog.moves.map((m) => ({ move: m.id, state: m.exit_state }));
  const canFollow = catalog.can_follow.map((p) => ({
    from: p.from,
    to: p.to,
    ...pick(p as unknown as Record<string, unknown>, CAN_FOLLOW_PROPERTIES),
  }));

  const statements: Statement[] = [
    {
      id: 'graph-load-states',
      statement: `UNWIND $states AS r CREATE (:State ${propertyMap(STATE_PROPERTIES)})`,
      params: { states },
    },
    {
      id: 'graph-load-moves',
      statement: `UNWIND $moves AS r CREATE (:Move ${propertyMap(MOVE_PROPERTIES)})`,
      params: { moves },
    },
    {
      id: 'graph-load-starts-in',
      statement: 'UNWIND $starts_in AS r MATCH (m:Move {id: r.move}), (s:State {id: r.state}) CREATE (m)-[:STARTS_IN]->(s)',
      params: { starts_in: startsIn },
    },
    {
      id: 'graph-load-ends-in',
      statement: 'UNWIND $ends_in AS r MATCH (m:Move {id: r.move}), (s:State {id: r.state}) CREATE (m)-[:ENDS_IN]->(s)',
      params: { ends_in: endsIn },
    },
    {
      // Only the catalog's approved pairs. Matching states never create one.
      id: 'graph-load-can-follow',
      statement:
        'UNWIND $can_follow AS r MATCH (a:Move {id: r.from}), (b:Move {id: r.to}) ' +
        `CREATE (a)-[:CAN_FOLLOW ${propertyMap(CAN_FOLLOW_PROPERTIES)}]->(b)`,
      params: { can_follow: canFollow },
    },
  ];

  const expectedStats: ExpectedStats = {
    'graph-load-states': { nodes_created: states.length, relationships_created: 0 },
    'graph-load-moves': { nodes_created: moves.length, relationships_created: 0 },
    'graph-load-starts-in': { nodes_created: 0, relationships_created: startsIn.length },
    'graph-load-ends-in': { nodes_created: 0, relationships_created: endsIn.length },
    'graph-load-can-follow': { nodes_created: 0, relationships_created: canFollow.length },
  };

  const counts: GraphCounts = {
    nodes: states.length + moves.length,
    relationships: startsIn.length + endsIn.length + canFollow.length,
    states: states.length,
    moves: moves.length,
    starts_in: startsIn.length,
    ends_in: endsIn.length,
    can_follow: canFollow.length,
  };

  const checks: Check[] = [
    ...COUNT_KEYS.map((key) => ({
      id: `graph-check-count-${key.replaceAll('_', '-')}`,
      statement: COUNT_QUERIES[key],
      params: null,
      expectRows: [{ n: counts[key] }],
    })),
    {
      id: 'graph-check-boundaries',
      statement:
        'MATCH (entry:State)<-[:STARTS_IN]-(m:Move)-[:ENDS_IN]->(exit:State) ' +
        'RETURN m.id AS move, entry.id AS entry, exit.id AS exit ORDER BY move',
      params: null,
      expectRows: [...catalog.moves]
        .sort((a, b) => byCodeUnit(a.id, b.id))
        .map((m) => ({ move: m.id, entry: m.entry_state, exit: m.exit_state })),
    },
    {
      id: 'graph-check-can-follow-pairs',
      statement: 'MATCH (a:Move)-[t:CAN_FOLLOW]->(b:Move) RETURN t.id AS id, a.id AS source, b.id AS target ORDER BY id',
      params: null,
      expectRows: [...catalog.can_follow]
        .sort((a, b) => byCodeUnit(a.id, b.id))
        .map((p) => ({ id: p.id, source: p.from, target: p.to })),
    },
    {
      id: 'graph-check-can-follow-rules',
      statement:
        'MATCH (a:Move)-[t:CAN_FOLLOW]->(b:Move), (a)-[:ENDS_IN]->(x:State), (b)-[:STARTS_IN]->(y:State) ' +
        'WHERE x.id <> y.id OR t.extra_counts <> 0 OR t.reviewed <> true OR t.cue IS NULL ' +
        'OR a.reviewed <> true OR b.reviewed <> true OR x.reviewed <> true ' +
        'RETURN count(t) AS violations',
      params: null,
      expectRows: [{ violations: 0 }],
    },
  ];

  return {
    plan: { label: `BachAtlas catalog ${catalog.content_hash.slice(0, 12)}`, statements, checks },
    expectedStats,
    counts,
  };
}

// ---------------------------------------------------------------------------
// Running the plan on either engine
// ---------------------------------------------------------------------------

/** One executed statement: columns, rows and mutation counters from a result that reported success. */
export type Executed = { columns: string[]; rows: Row[]; stats: Record<string, unknown>; queryType?: string };
export type Exec = (statement: Statement) => Executed;

export class GraphBuildError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GraphBuildError';
  }
}

/** The catalog failed re-validation. Nothing was written. */
export class CatalogRefused extends GraphBuildError {
  readonly errors: string[];
  constructor(errors: string[]) {
    super(`the catalog failed validation with ${errors.length} error(s)`);
    this.name = 'CatalogRefused';
    this.errors = errors;
  }
}

/** Run the version check, every statement (with counter checks) and every check. Returns the queried counts. */
function runPlan(engine: string, exec: Exec, build: GraphBuild): { version: string; counts: GraphCounts } {
  const versionRows = exec(VERSION_CHECK).rows;
  const version = versionRows[0]?.version;
  if (versionRows.length !== 1 || version !== RELATE_VERSION) {
    throw new GraphBuildError(`${engine}: expected Relate ${RELATE_VERSION}, the engine reports ${JSON.stringify(version)}`);
  }
  for (const statement of build.plan.statements) {
    const { stats } = exec(statement);
    const expected = build.expectedStats[statement.id];
    if (!expected) throw new GraphBuildError(`${engine}: no expected counters for ${statement.id}`);
    for (const [key, want] of Object.entries({ ...expected, nodes_deleted: 0, relationships_deleted: 0 })) {
      if (stats[key] !== want) {
        throw new GraphBuildError(`${engine}: ${statement.id} reported ${key} ${String(stats[key])}, expected ${want}`);
      }
    }
  }
  verifyChecks(engine, exec, build);
  const counts = queryCounts(engine, exec);
  if (canonicalJson(counts) !== canonicalJson(build.counts)) {
    throw new GraphBuildError(`${engine}: counts ${JSON.stringify(counts)} differ from the catalog's ${JSON.stringify(build.counts)}`);
  }
  return { version, counts };
}

function verifyChecks(engine: string, exec: Exec, build: GraphBuild): void {
  for (const check of build.plan.checks) {
    const { rows } = exec(check);
    if (!sameRows(rows, check.expectRows)) {
      throw new GraphBuildError(
        `${engine}: check ${check.id} returned ${JSON.stringify(rows)}, expected ${JSON.stringify(check.expectRows)}`,
      );
    }
  }
}

/** Query every count from a loaded store. */
export function queryCounts(engine: string, exec: Exec): GraphCounts {
  const counts = {} as GraphCounts;
  for (const key of COUNT_KEYS) {
    const rows = exec({ id: `count-${key}`, statement: COUNT_QUERIES[key], params: null }).rows;
    const n = rows[0]?.n;
    if (rows.length !== 1 || typeof n !== 'number' || !Number.isInteger(n)) {
      throw new GraphBuildError(`${engine}: count query for ${key} returned ${JSON.stringify(rows)}`);
    }
    counts[key] = n;
  }
  return counts;
}

// The native client is loaded on demand, so importing this module for its pure
// functions does not load the native library.
const require = createRequire(import.meta.url);
type NativeRelate = typeof import('@relate/relate');
type NativeConnection = import('@relate/relate').Connection;
/** Catalog parameters are plain JSON values, which the native client binds as themselves. */
type NativeParams = { [name: string]: import('@relate/relate').ParamValue };

/** The installed version, read from the package.json beside the package entry point. */
function packageVersion(name: string, req: NodeRequire): string {
  const file = join(dirname(req.resolve(name)), 'package.json');
  const pkg = JSON.parse(readFileSync(file, 'utf-8')) as { name: string; version: string };
  if (pkg.name !== name) throw new GraphBuildError(`${file} belongs to ${pkg.name}, not ${name}`);
  return pkg.version;
}

/** Both Relate packages must be installed at exactly the pinned version (R7.3). */
export function checkPackageVersions(root?: string): Record<(typeof RELATE_PACKAGES)[number], string> {
  const req = root && existsSync(join(root, 'node_modules')) ? createRequire(join(root, 'package.json')) : require;
  const versions = Object.fromEntries(RELATE_PACKAGES.map((name) => [name, packageVersion(name, req)])) as Record<
    (typeof RELATE_PACKAGES)[number],
    string
  >;
  for (const [name, version] of Object.entries(versions)) {
    if (version !== RELATE_VERSION) {
      throw new GraphBuildError(`${name} is ${version}; both Relate packages must be exactly ${RELATE_VERSION}`);
    }
  }
  return versions;
}

/** An executor over the native client. A failed statement throws RelateError; that and a malformed result both fail here. */
export function nativeExec(conn: NativeConnection): Exec {
  return (statement) => {
    let result;
    try {
      result = conn.query(statement.statement, (statement.params ?? undefined) as NativeParams);
    } catch (e) {
      const err = e as { code?: unknown; message?: unknown };
      throw new GraphBuildError(`native: ${statement.id} failed: ${String(err.code ?? '')} ${String(err.message ?? e)}`.trim());
    }
    if (!Array.isArray(result.columns) || !Array.isArray(result.rows) || typeof result.stats !== 'object' || result.stats === null) {
      throw new GraphBuildError(`native: ${statement.id} returned a malformed result`);
    }
    return {
      columns: result.columns,
      rows: result.rows as Row[],
      stats: result.stats as unknown as Record<string, unknown>,
      ...(typeof result.queryType === 'string' ? { queryType: result.queryType } : {}),
    };
  };
}

/** Load the plan into a fresh in-memory WASM store, as the browser worker does. */
function buildWasm(build: GraphBuild): { version: string; counts: GraphCounts } {
  initWasm();
  const db = new RelateDb();
  try {
    // engine.execute parses the envelope and throws when its `error` is not null.
    return runPlan('wasm', (statement) => wasmExecute(db, statement), build);
  } finally {
    db.free();
  }
}

/** Remove the store and any file the engine keeps beside it (e.g. `bachatlas.rl-wal`). */
export function removeStore(storePath: string): void {
  rmSync(storePath, { recursive: true, force: true });
  const dir = dirname(storePath);
  const name = basename(storePath);
  if (existsSync(dir)) {
    for (const entry of readdirSync(dir)) {
      if (entry.startsWith(`${name}.`) || entry.startsWith(`${name}-`)) {
        rmSync(join(dir, entry), { recursive: true, force: true });
      }
    }
  }
  if (existsSync(storePath)) throw new GraphBuildError(`could not remove the old store at ${storePath}`);
}

/** Build a fresh single-file native store. Never appends: the old store is deleted first. */
function buildNative(build: GraphBuild, storePath: string): { version: string; counts: GraphCounts } {
  const { Database } = require('@relate/relate') as NativeRelate;
  removeStore(storePath);
  mkdirSync(dirname(storePath), { recursive: true });
  // The client has no close(); the single-writer lease ends with this process.
  const db = Database.open(storePath);
  const exec = nativeExec(db.connect());
  // An empty store is the only acceptable starting point.
  const before = queryCounts('native', exec);
  if (before.nodes !== 0 || before.relationships !== 0) {
    throw new GraphBuildError(`native: the new store at ${storePath} is not empty: ${JSON.stringify(before)}`);
  }
  const loaded = runPlan('native', exec, build);
  db.checkpoint();
  // Re-check after the checkpoint, and take the manifest counts from there.
  verifyChecks('native', exec, build);
  return { version: loaded.version, counts: queryCounts('native', exec) };
}

// ---------------------------------------------------------------------------
// Output files
// ---------------------------------------------------------------------------

export interface GraphFile {
  format: typeof GRAPH_FORMAT;
  format_version: typeof GRAPH_FORMAT_VERSION;
  catalog_hash: string;
  relate_version: string;
  counts: GraphCounts;
  /** Run in order by a fresh worker: `loadPlan(db, graph.load)` in src/graph/engine.ts. */
  load: LoadPlan;
}

export interface StoreManifest {
  format: typeof MANIFEST_FORMAT;
  format_version: typeof MANIFEST_FORMAT_VERSION;
  /** SHA-256 over the canonical JSON of every other field. */
  manifest_hash: string;
  catalog_hash: string;
  engine: {
    name: 'Relate';
    native_version: string;
    wasm_version: string;
    packages: Record<string, string>;
  };
  store: { path: string; mode: 'single-file'; counts: GraphCounts; bytes_hashed: false; note: string };
  graph_json: { path: string; sha256: string; counts: GraphCounts };
}

export const STORE_NOTE =
  'The .rl bytes differ between runs for the same graph, so the store file is not hashed. ' +
  'It is identified by catalog_hash and by the counts queried from the store after it was built.';

export const renderJson = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

export function graphFile(catalog: Catalog, build: GraphBuild): GraphFile {
  return {
    format: GRAPH_FORMAT,
    format_version: GRAPH_FORMAT_VERSION,
    catalog_hash: catalog.content_hash,
    relate_version: RELATE_VERSION,
    counts: build.counts,
    load: build.plan,
  };
}

export function manifestHash(manifest: Omit<StoreManifest, 'manifest_hash'> | StoreManifest): string {
  const { manifest_hash: _ignored, ...rest } = manifest as StoreManifest;
  return sha256Hex(canonicalJson(rest));
}

function writeAtomically(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}`;
  try {
    writeFileSync(temp, contents, 'utf-8');
    renameSync(temp, path);
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
}

export interface BuildGraphResult {
  graph: GraphFile;
  manifest: StoreManifest;
  paths: { graph: string; store: string; manifest: string };
}

/** Validate the catalog file, then write all three outputs under `outRoot`. */
export function buildGraph(catalogFile: string, outRoot: string): BuildGraphResult {
  if (!existsSync(catalogFile)) {
    throw new GraphBuildError(`no catalog at ${catalogFile}; run npm run build:catalog first`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(catalogFile, 'utf-8'));
  } catch (e) {
    throw new GraphBuildError(`${catalogFile} is not JSON: ${(e as Error).message}`);
  }
  const checked = validateCatalog(raw);
  if (!checked.ok) {
    throw new CatalogRefused(checked.errors);
  }
  const { catalog } = checked;
  const packages = checkPackageVersions();
  const build = graphBuild(catalog);

  // Prove the browser transport loads before touching any output.
  const wasm = buildWasm(build);

  const paths = {
    graph: join(outRoot, OUTPUTS.graph),
    store: join(outRoot, OUTPUTS.store),
    manifest: join(outRoot, OUTPUTS.manifest),
  };
  try {
    const native = buildNative(build, paths.store);
    const graph = graphFile(catalog, build);
    const graphText = renderJson(graph);
    const body: Omit<StoreManifest, 'manifest_hash'> = {
      format: MANIFEST_FORMAT,
      format_version: MANIFEST_FORMAT_VERSION,
      catalog_hash: catalog.content_hash,
      engine: { name: 'Relate', native_version: native.version, wasm_version: wasm.version, packages },
      store: { path: OUTPUTS.store, mode: 'single-file', counts: native.counts, bytes_hashed: false, note: STORE_NOTE },
      graph_json: { path: OUTPUTS.graph, sha256: sha256Hex(graphText), counts: wasm.counts },
    };
    const manifest: StoreManifest = {
      format: body.format,
      format_version: body.format_version,
      manifest_hash: manifestHash(body),
      catalog_hash: body.catalog_hash,
      engine: body.engine,
      store: body.store,
      graph_json: body.graph_json,
    };
    writeAtomically(paths.graph, graphText);
    writeAtomically(paths.manifest, renderJson(manifest));
    return { graph, manifest, paths };
  } catch (e) {
    // Never leave a partial store, or outputs that describe a store that is gone.
    removeStore(paths.store);
    rmSync(paths.graph, { force: true });
    rmSync(paths.manifest, { force: true });
    throw e;
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const args = process.argv.slice(2);
  const options: Record<string, string> = { '--catalog': join('build', 'catalog.json'), '--out-root': '.' };
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]!;
    const value = args[i + 1];
    if (!(flag in options) || value === undefined || value.startsWith('--')) {
      console.error('build_graph: usage: node scripts/build_graph.ts [--catalog <file>] [--out-root <dir>]');
      process.exit(2);
    }
    options[flag] = value;
  }
  const catalogFile = resolve(root, options['--catalog']!);
  const outRoot = resolve(root, options['--out-root']!);
  try {
    const { manifest, paths } = buildGraph(catalogFile, outRoot);
    const c = manifest.store.counts;
    console.log(`build_graph: wrote ${paths.graph}`);
    console.log(`build_graph: wrote ${paths.store} (fresh single-file store, Relate ${manifest.engine.native_version})`);
    console.log(`build_graph: wrote ${paths.manifest}`);
    console.log(
      `build_graph: ${c.states} states, ${c.moves} moves, ${c.can_follow} CAN_FOLLOW, ` +
        `${c.starts_in} STARTS_IN, ${c.ends_in} ENDS_IN (${c.nodes} nodes, ${c.relationships} relationships)`,
    );
    console.log(`build_graph: catalog_hash ${manifest.catalog_hash}`);
    console.log(`build_graph: manifest_hash ${manifest.manifest_hash}`);
  } catch (e) {
    if (e instanceof CatalogRefused) {
      for (const error of e.errors) console.error(`build_graph: ${error}`);
      console.error(`build_graph: refusing ${catalogFile}: ${e.message}; no output written`);
    } else {
      console.error(`build_graph: ${(e as Error).message}`);
    }
    process.exit(1);
  }
}
