// Prove the native store and the browser graph hold the same graph (plan §10,
// §14; R7.2).
//
// The native store (data/bachatlas.rl) is opened read-only through
// @relate/relate. A fresh in-memory Relate WASM instance is loaded from
// public/data/graph.json exactly as the browser worker loads it (loadPlan in
// src/graph/engine.ts). Both are then queried, and any difference fails:
//
// 1. Files: graph.json and data/store-manifest.json have the shapes
//    build:graph writes; the manifest hash recomputes; the manifest's catalog
//    hash, graph.json SHA-256, paths, engine versions and counts match
//    graph.json and the installed packages (both exactly 1.4.0).
// 2. Engines: both report Relate 1.4.0. Every WASM envelope's `error` is
//    checked (engine.execute); a native RelateError is a failure.
// 3. graph.json's own verification checks, on both engines.
// 4. Counts queried from both engines, against graph.json and the manifest.
// 5. Parity cases, run on both engines and compared canonically:
//    - every node: ID, labels, properties and property types;
//    - every relationship: type, ID, endpoints, properties and property types;
//    - each move's CAN_FOLLOW neighbours, through a bound parameter;
//    - the query pack, when src/graph/queries.ts exists: its exported
//      `parityCases(sample)` (src/graph/parity.ts). The file existing without
//      that export is a failure.
//    Every parity case must be read-only: any nonzero mutation counter fails.
// 6. The store file's bytes and its directory listing are unchanged.
//
// Engine-internal numeric and element IDs are not compared: they are not part
// of the graph contract and the two engines number entities differently.
//
// Usage:
//   node scripts/verify_store.ts [--root <dir>] [--query-pack <file>]
// Defaults: --root the repository root (reads <root>/public/data/graph.json,
// <root>/data/bachatlas.rl and <root>/data/store-manifest.json);
// --query-pack <repository>/src/graph/queries.ts.
// Exit status: 0 when everything matches, 1 on any difference or engine
// error, 2 on a usage error.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RelateDb } from '@relate/relate-wasm';
import { z } from 'zod';
import { canonicalJson, initWasm, nonzeroStats, sha256Hex, storeFingerprint } from './_shared.ts';
import {
  checkPackageVersions,
  COUNT_QUERIES,
  type Exec,
  type Executed,
  GRAPH_FORMAT,
  GRAPH_FORMAT_VERSION,
  type GraphCounts,
  MANIFEST_FORMAT,
  MANIFEST_FORMAT_VERSION,
  manifestHash,
  nativeExec,
  OUTPUTS,
  queryCounts,
  STORE_NOTE,
} from './build_graph.ts';
import { NonNegativeInt, Sha256Hex } from '../src/catalog/schema.ts';
import { execute as wasmExecute, loadPlan, RELATE_VERSION, sameRows, VERSION_CHECK } from '../src/graph/engine.ts';
import { GraphError } from '../src/graph/errors.ts';
import {
  neighbourCases,
  type ParityCase,
  type ParityCaseSource,
  type ParitySample,
  QUERY_PACK_PARITY_EXPORT,
  STRUCTURAL_CASES,
} from '../src/graph/parity.ts';
import type { LoadPlan, Row, Statement } from '../src/graph/protocol.ts';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
export const DEFAULT_QUERY_PACK = join(REPO_ROOT, 'src/graph/queries.ts');

// ---------------------------------------------------------------------------
// Canonical values and row comparison
// ---------------------------------------------------------------------------

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

/**
 * Map an engine value to plain JSON that keeps the distinctions JSON would
 * lose: an int64 beyond the safe range (a native bigint), a non-finite float,
 * a typed value object (e.g. a native CypherDate) and an undefined value.
 */
export function plainValue(value: unknown): unknown {
  if (typeof value === 'bigint') return { $int64: value.toString() };
  if (typeof value === 'number' && !Number.isFinite(value)) return { $float: String(value) };
  if (value === undefined) return { $undefined: true };
  if (Array.isArray(value)) return value.map(plainValue);
  if (typeof value === 'object' && value !== null) {
    const fields = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plainValue(v)]));
    return isPlainObject(value) ? fields : { $type: value.constructor?.name ?? 'object', ...fields };
  }
  return value;
}

export const canonical = (value: unknown) => canonicalJson(plainValue(value));

const show = (value: unknown) => (value === undefined ? '(absent)' : canonical(value));

/** Field-level differences between two values, as `path: native X, wasm Y`. */
function diffValues(path: string, native: unknown, wasm: unknown, out: string[]): void {
  if (native !== undefined && wasm !== undefined && canonical(native) === canonical(wasm)) return;
  if (isPlainObject(native) && isPlainObject(wasm)) {
    const keys = [...new Set([...Object.keys(native), ...Object.keys(wasm)])].sort();
    for (const k of keys) diffValues(path === '' ? k : `${path}.${k}`, native[k], wasm[k], out);
    return;
  }
  out.push(`${path === '' ? '(row)' : path}: native ${show(native)}, wasm ${show(wasm)}`);
}

/** Rows in `a` that are not matched one-for-one in `b`, by canonical text. */
function unmatched(a: string[], b: string[]): string[] {
  const left = new Map<string, number>();
  for (const row of b) left.set(row, (left.get(row) ?? 0) + 1);
  const out: string[] = [];
  for (const row of a) {
    const n = left.get(row) ?? 0;
    if (n > 0) left.set(row, n - 1);
    else out.push(row);
  }
  return out.sort();
}

/** Compare one parity case's results from both engines. Returns one message per difference. */
export function compareResults(
  c: Pick<ParityCase, 'id' | 'order' | 'key' | 'normalize'>,
  native: Pick<Executed, 'columns' | 'rows'>,
  wasm: Pick<Executed, 'columns' | 'rows'>,
): string[] {
  const out: string[] = [];
  if (canonical(native.columns) !== canonical(wasm.columns)) {
    out.push(`${c.id}: columns differ: native ${canonical(native.columns)}, wasm ${canonical(wasm.columns)}`);
  }
  const normalize = c.normalize ?? ((row: Row) => row);
  const nRows = native.rows.map(normalize);
  const wRows = wasm.rows.map(normalize);

  if (c.key) {
    const group = (rows: Row[]) => {
      const groups = new Map<string, Row[]>();
      for (const row of rows) {
        const k = c.key!(row);
        groups.set(k, [...(groups.get(k) ?? []), row]);
      }
      return groups;
    };
    const nGroups = group(nRows);
    const wGroups = group(wRows);
    const keys = [...new Set([...nGroups.keys(), ...wGroups.keys()])].sort();
    for (const k of keys) {
      const n = nGroups.get(k) ?? [];
      const w = wGroups.get(k) ?? [];
      if (w.length === 0) out.push(`${c.id}: ${k} is only in the native store (${n.length} row(s)): ${n.map(canonical).join(' ')}`);
      else if (n.length === 0) out.push(`${c.id}: ${k} is only in the WASM graph (${w.length} row(s)): ${w.map(canonical).join(' ')}`);
      else if (n.length === 1 && w.length === 1) {
        const fields: string[] = [];
        diffValues('', n[0], w[0], fields);
        for (const f of fields) out.push(`${c.id}: ${k}: ${f}`);
      } else {
        const nText = n.map(canonical);
        const wText = w.map(canonical);
        for (const row of unmatched(nText, wText)) out.push(`${c.id}: ${k}: row only in the native store: ${row}`);
        for (const row of unmatched(wText, nText)) out.push(`${c.id}: ${k}: row only in the WASM graph: ${row}`);
      }
    }
  } else {
    const nText = nRows.map(canonical);
    const wText = wRows.map(canonical);
    for (const row of unmatched(nText, wText)) out.push(`${c.id}: row only in the native store: ${row}`);
    for (const row of unmatched(wText, nText)) out.push(`${c.id}: row only in the WASM graph: ${row}`);
  }

  // Same multiset of rows, but ranked results must also share their order.
  if (out.length === 0 && (c.order ?? 'exact') === 'exact') {
    const nText = nRows.map(canonical);
    const wText = wRows.map(canonical);
    const first = nText.findIndex((row, i) => row !== wText[i]);
    if (first !== -1) {
      out.push(`${c.id}: rows come back in a different order from row ${first}: native ${nText[first]}, wasm ${wText[first]}`);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Input files
// ---------------------------------------------------------------------------

const sha256 = Sha256Hex;
const count = NonNegativeInt;
const Counts = z.strictObject(
  Object.fromEntries(Object.keys(COUNT_QUERIES).map((k) => [k, count])) as Record<keyof GraphCounts, typeof count>,
);
const StatementSchema = z.strictObject({
  id: z.string().min(1),
  statement: z.string().min(1),
  params: z.record(z.string(), z.unknown()).nullable(),
});
const fn = z.custom<(row: Row) => unknown>((v) => typeof v === 'function', 'Must be a function');
/** A query pack case: a statement, an optional order, and optional key and normalize functions. */
const PackCaseSchema = z.object({
  id: z.string().min(1),
  statement: z.string().min(1),
  params: z.record(z.string(), z.unknown()).nullable(),
  order: z.enum(['exact', 'any']).optional(),
  key: fn.optional(),
  normalize: fn.optional(),
});
const GraphFileSchema = z.strictObject({
  format: z.literal(GRAPH_FORMAT),
  format_version: z.literal(GRAPH_FORMAT_VERSION),
  catalog_hash: sha256,
  relate_version: z.string(),
  counts: Counts,
  load: z.strictObject({
    label: z.string(),
    statements: z.array(StatementSchema).min(1),
    checks: z.array(StatementSchema.extend({ expectRows: z.array(z.record(z.string(), z.unknown())) })),
  }),
});
const ManifestSchema = z.strictObject({
  format: z.literal(MANIFEST_FORMAT),
  format_version: z.literal(MANIFEST_FORMAT_VERSION),
  manifest_hash: sha256,
  catalog_hash: sha256,
  engine: z.strictObject({
    name: z.literal('Relate'),
    native_version: z.string(),
    wasm_version: z.string(),
    packages: z.record(z.string(), z.string()),
  }),
  store: z.strictObject({
    path: z.string(),
    mode: z.literal('single-file'),
    counts: Counts,
    bytes_hashed: z.literal(false),
    note: z.string(),
  }),
  graph_json: z.strictObject({ path: z.string(), sha256, counts: Counts }),
});
type GraphJson = z.infer<typeof GraphFileSchema>;
type Manifest = z.infer<typeof ManifestSchema>;

/** Cross-check the manifest against graph.json and the installed packages. */
export function checkManifest(
  manifest: Manifest,
  graph: GraphJson,
  graphBytes: Buffer,
  packages: Record<string, string>,
): string[] {
  const out: string[] = [];
  const recomputed = manifestHash(manifest as unknown as Parameters<typeof manifestHash>[0]);
  if (recomputed !== manifest.manifest_hash) {
    out.push(`manifest: manifest_hash ${manifest.manifest_hash} does not match its content (${recomputed})`);
  }
  if (manifest.catalog_hash !== graph.catalog_hash) {
    out.push(`manifest: catalog_hash ${manifest.catalog_hash} differs from graph.json's ${graph.catalog_hash}`);
  }
  const graphSha = sha256Hex(graphBytes);
  if (manifest.graph_json.sha256 !== graphSha) {
    out.push(`manifest: graph_json.sha256 ${manifest.graph_json.sha256} differs from the SHA-256 of ${OUTPUTS.graph} (${graphSha})`);
  }
  if (manifest.graph_json.path !== OUTPUTS.graph) out.push(`manifest: graph_json.path is ${manifest.graph_json.path}, expected ${OUTPUTS.graph}`);
  if (manifest.store.path !== OUTPUTS.store) out.push(`manifest: store.path is ${manifest.store.path}, expected ${OUTPUTS.store}`);
  if (manifest.store.note !== STORE_NOTE) out.push('manifest: store.note differs from the note build:graph writes');
  for (const [field, version] of [
    ['engine.native_version', manifest.engine.native_version],
    ['engine.wasm_version', manifest.engine.wasm_version],
    ['graph.json relate_version', graph.relate_version],
  ] as const) {
    if (version !== RELATE_VERSION) out.push(`manifest: ${field} is ${version}, expected ${RELATE_VERSION}`);
  }
  if (canonical(manifest.engine.packages) !== canonical(packages)) {
    out.push(`manifest: engine.packages ${canonical(manifest.engine.packages)} differ from the installed ${canonical(packages)}`);
  }
  for (const [field, counts] of [
    ['store.counts', manifest.store.counts],
    ['graph_json.counts', manifest.graph_json.counts],
  ] as const) {
    if (canonical(counts) !== canonical(graph.counts)) {
      out.push(`manifest: ${field} ${canonical(counts)} differ from graph.json counts ${canonical(graph.counts)}`);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

export interface VerifyOptions {
  /** The query pack module, or null for none. Defaults to src/graph/queries.ts if it exists. */
  queryPack?: string | null;
}

export interface VerifyReport {
  ok: boolean;
  differences: string[];
  /** What was compared, for the command's output. */
  notes: string[];
}

/** A failure that stops verification: a missing file, a malformed input, an engine that would not open or load. */
class Fatal extends Error {}

const readInput = (path: string, what: string): Buffer => {
  if (!existsSync(path)) throw new Fatal(`${what} not found at ${path}; run npm run build:graph`);
  return readFileSync(path);
};

function parseJson<T>(schema: z.ZodType<T>, bytes: Buffer, name: string): T {
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString('utf-8'));
  } catch (e) {
    throw new Fatal(`${name} is not JSON: ${(e as Error).message}`);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(file)'}: ${i.message}`);
    throw new Fatal(`${name} does not have the shape build:graph writes: ${issues.join('; ')}`);
  }
  return parsed.data;
}

const sampleOf = (exec: Exec): ParitySample => {
  const text = (v: unknown) => (typeof v === 'string' ? v : null);
  const states = exec({ id: 'sample-states', statement: 'MATCH (s:State) RETURN s.id AS id ORDER BY id', params: null })
    .rows.map((r) => text(r.id))
    .filter((id): id is string => id !== null);
  const moves = exec({
    id: 'sample-moves',
    statement:
      'MATCH (m:Move) OPTIONAL MATCH (m)-[:STARTS_IN]->(e:State) OPTIONAL MATCH (m)-[:ENDS_IN]->(x:State) ' +
      'RETURN m.id AS id, m.counts AS counts, m.level_rank AS level_rank, m.styles AS styles, ' +
      'e.id AS entry, x.id AS exit ORDER BY id',
    params: null,
  }).rows.flatMap((r) =>
    typeof r.id === 'string'
      ? [
          {
            id: r.id,
            counts: Number(r.counts),
            level_rank: Number(r.level_rank),
            styles: Array.isArray(r.styles) ? r.styles.map(String) : [],
            entry: text(r.entry),
            exit: text(r.exit),
          },
        ]
      : [],
  );
  const pairs = exec({
    id: 'sample-pairs',
    statement: 'MATCH (a:Move)-[t:CAN_FOLLOW]->(b:Move) RETURN t.id AS id, a.id AS source, b.id AS target ORDER BY id',
    params: null,
  }).rows.map((r) => ({ id: String(r.id), from: String(r.source), to: String(r.target) }));
  return { states, moves, pairs };
};

/** Load the query pack's parity cases. Absent file: none. File without the export, or a bad case: Fatal. */
async function queryPackCases(file: string | null, sample: ParitySample): Promise<ParityCase[] | null> {
  if (file === null || !existsSync(file)) return null;
  let mod: Record<string, unknown>;
  try {
    mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
  } catch (e) {
    throw new Fatal(`query pack ${file} failed to import: ${(e as Error).message}`);
  }
  const source = mod[QUERY_PACK_PARITY_EXPORT];
  if (typeof source !== 'function') {
    throw new Fatal(`query pack ${file} exists but does not export ${QUERY_PACK_PARITY_EXPORT}(sample) (src/graph/parity.ts)`);
  }
  const cases = (source as ParityCaseSource)(sample);
  if (!Array.isArray(cases)) throw new Fatal(`query pack ${QUERY_PACK_PARITY_EXPORT}() did not return an array`);
  for (const c of cases) {
    const parsed = PackCaseSchema.safeParse(c);
    if (!parsed.success) throw new Fatal(`query pack case ${JSON.stringify((c as Statement)?.id)} is not a statement with id, statement and params`);
  }
  return cases;
}

/** Run one statement, turning an engine failure into a message instead of a throw. */
function attempt(exec: Exec, statement: Statement): { ok: true; result: Executed } | { ok: false; error: string } {
  try {
    return { ok: true, result: exec(statement) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Verify the outputs under `root`. Throws only for a usage problem; every failure is in the report. */
export async function verifyStore(root: string, options: VerifyOptions = {}): Promise<VerifyReport> {
  const differences: string[] = [];
  const notes: string[] = [];
  const paths = { graph: join(root, OUTPUTS.graph), store: join(root, OUTPUTS.store), manifest: join(root, OUTPUTS.manifest) };
  let wasmDb: RelateDb | null = null;
  try {
    // 1. Files.
    const graphBytes = readInput(paths.graph, OUTPUTS.graph);
    const manifestBytes = readInput(paths.manifest, OUTPUTS.manifest);
    if (!existsSync(paths.store) || !statSync(paths.store).isFile()) {
      throw new Fatal(`${OUTPUTS.store} not found at ${paths.store}; run npm run build:graph`);
    }
    const graph = parseJson(GraphFileSchema, graphBytes, OUTPUTS.graph);
    const manifest = parseJson(ManifestSchema, manifestBytes, OUTPUTS.manifest);
    let packages: Record<string, string>;
    try {
      packages = checkPackageVersions();
    } catch (e) {
      throw new Fatal((e as Error).message);
    }
    differences.push(...checkManifest(manifest, graph, graphBytes, packages));

    // 2. Engines. The store is opened read-only and fingerprinted around the run.
    const before = storeFingerprint(paths.store);
    const require = createRequire(import.meta.url);
    const { Database } = require('@relate/relate') as typeof import('@relate/relate');
    let native: Exec;
    try {
      // No close(): the read lease ends with this process.
      native = nativeExec(Database.open(paths.store, { readOnly: true }).connect());
    } catch (e) {
      const err = e as { code?: unknown; message?: unknown };
      throw new Fatal(`native: could not open ${paths.store} read-only: ${String(err.code ?? '')} ${String(err.message ?? e)}`);
    }
    initWasm();
    wasmDb = new RelateDb();
    const db = wasmDb;
    const wasm: Exec = (statement) => wasmExecute(db, statement);

    for (const [name, exec] of [['native', native], ['wasm', wasm]] as const) {
      const version = attempt(exec, VERSION_CHECK);
      if (!version.ok) throw new Fatal(`${name}: version check failed: ${version.error}`);
      const v = version.result.rows[0]?.version;
      if (version.result.rows.length !== 1 || v !== RELATE_VERSION) {
        differences.push(`${name}: engine reports Relate ${JSON.stringify(v)}, expected ${RELATE_VERSION}`);
      }
    }

    // Load graph.json as the browser worker does. A failed check still leaves
    // every statement loaded, so the comparison goes on and shows the cause.
    try {
      loadPlan(db, graph.load as LoadPlan);
    } catch (e) {
      if (e instanceof GraphError && e.kind === 'verification') {
        differences.push(`wasm: graph.json fails the browser load checks: ${e.message}`);
      } else {
        throw new Fatal(`wasm: graph.json does not load: ${(e as Error).message}`);
      }
    }

    // 3. graph.json's verification checks, on both engines.
    for (const check of graph.load.checks) {
      for (const [name, exec] of [['native', native], ['wasm', wasm]] as const) {
        const run = attempt(exec, check);
        if (!run.ok) differences.push(`${name}: check ${check.id} failed: ${run.error}`);
        else if (!sameRows(run.result.rows, check.expectRows)) {
          differences.push(`${name}: check ${check.id} returned ${canonical(run.result.rows)}, expected ${canonical(check.expectRows)}`);
        }
      }
    }

    // 4. Counts from both engines.
    for (const [name, exec] of [['native', native], ['wasm', wasm]] as const) {
      let counts: GraphCounts;
      try {
        counts = queryCounts(name, exec);
      } catch (e) {
        differences.push(`${name}: count queries failed: ${(e as Error).message}`);
        continue;
      }
      for (const [label, want] of [
        ['graph.json counts', graph.counts],
        ['manifest store.counts', manifest.store.counts],
        ['manifest graph_json.counts', manifest.graph_json.counts],
      ] as const) {
        if (canonical(counts) !== canonical(want)) {
          differences.push(`${name}: counts ${canonical(counts)} differ from ${label} ${canonical(want)}`);
        }
      }
      if (name === 'native') {
        notes.push(`counts: ${counts.states} states, ${counts.moves} moves, ${counts.can_follow} CAN_FOLLOW, ` +
          `${counts.starts_in} STARTS_IN, ${counts.ends_in} ENDS_IN (${counts.nodes} nodes, ${counts.relationships} relationships)`);
      }
    }

    // 5. Parity cases.
    const sample = sampleOf(wasm);
    const queryPackFile = options.queryPack === undefined ? DEFAULT_QUERY_PACK : options.queryPack;
    const pack = await queryPackCases(queryPackFile, sample);
    const neighbours = neighbourCases(sample);
    const cases: ParityCase[] = [...STRUCTURAL_CASES, ...neighbours, ...(pack ?? [])];
    for (const id of new Set(cases.map((c) => c.id).filter((id, i, all) => all.indexOf(id) !== i))) {
      differences.push(`parity: case ID ${id} is used more than once`);
    }
    for (const c of cases) {
      const n = attempt(native, c);
      const w = attempt(wasm, c);
      for (const [name, run] of [['native', n], ['wasm', w]] as const) {
        if (!run.ok) {
          differences.push(`${name}: ${c.id} failed: ${run.error}`);
          continue;
        }
        const changed = nonzeroStats(run.result.stats);
        if (changed.length > 0) differences.push(`${name}: ${c.id} is not read-only: ${changed.join(', ')}`);
      }
      if (n.ok && w.ok) differences.push(...compareResults(c, n.result, w.result));
    }
    notes.push(
      `compared ${cases.length} parity case(s): ${STRUCTURAL_CASES.length} structural, ${neighbours.length} per-move neighbour, ` +
        (pack === null
          ? `no query pack (${queryPackFile === null ? 'disabled' : `${relative(REPO_ROOT, queryPackFile)} not present`})`
          : `${pack.length} from the query pack`),
    );
    notes.push(`checked ${graph.load.checks.length} graph.json check(s) on both engines`);

    // 6. The store is untouched.
    if (storeFingerprint(paths.store) !== before) {
      differences.push(`native: ${OUTPUTS.store} or the files beside it changed during verification`);
    }
  } catch (e) {
    if (e instanceof Fatal) differences.push(e.message);
    else differences.push(`unexpected error: ${(e as Error).stack ?? String(e)}`);
  } finally {
    wasmDb?.free();
  }
  return { ok: differences.length === 0, differences, notes };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const options: Record<string, string> = { '--root': '.', '--query-pack': DEFAULT_QUERY_PACK };
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]!;
    const value = args[i + 1];
    if (!(flag in options) || value === undefined || value.startsWith('--')) {
      console.error('verify_store: usage: node scripts/verify_store.ts [--root <dir>] [--query-pack <file>]');
      process.exit(2);
    }
    options[flag] = value;
  }
  const root = resolve(REPO_ROOT, options['--root']!);
  const report = await verifyStore(root, { queryPack: resolve(REPO_ROOT, options['--query-pack']!) });
  console.log(`verify_store: native ${join(root, OUTPUTS.store)} (read-only) against WASM loaded from ${join(root, OUTPUTS.graph)}`);
  for (const note of report.notes) console.log(`verify_store: ${note}`);
  if (report.ok) {
    console.log('verify_store: OK, both graphs match');
  } else {
    for (const d of report.differences) console.error(`verify_store: DIFFERENCE ${d}`);
    console.error(`verify_store: FAILED with ${report.differences.length} difference(s)`);
    process.exit(1);
  }
}
