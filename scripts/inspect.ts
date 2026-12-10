// Inspect the committed native store, read-only (plan §10, §15; R10.3).
//
//   npm run inspect -- --query transitions
//
// Opens data/bachatlas.rl through @relate/relate with `readOnly: true`, runs one
// named read-only query and prints the result. The store's bytes and the
// listing of its directory are fingerprinted before and after; any change
// fails the command. The engine must report Relate 1.4.0.
//
// Named queries:
//   transitions  Reviewed connection paths, one per line:
//                M001 Title --[cue; reviewer, date]--> S_STATE --> M002 Title
//                Only paths that meet the release rules are listed (both moves,
//                the shared exact state and the pair reviewed, extra_counts 0).
//                Every CAN_FOLLOW in the store must be such a path; any other
//                fails the command, since build:graph never writes one.
//   moves        Moves with level, counts, styles and exact boundary states.
//   states       Exact boundary states and their fields.
//   summary      Counts queried from the store, the engine version, and the
//                manifest's catalog hash and counts (a mismatch fails).
//   query        An ad-hoc statement given with --cypher (and optional
//                --params as a JSON object). Only reads are run: a statement
//                with a write clause is refused before it reaches the engine,
//                the engine's own plan must classify it as a read (EXPLAIN),
//                the store is open read-only so the engine refuses writes too,
//                and every mutation counter of the result must be zero.
//
// Usage:
//   node scripts/inspect.ts --query <transitions|moves|states|summary|query>
//                           [--cypher <statement>] [--params <json>]
//                           [--root <dir>] [--json]
// Defaults: --root the repository root (reads <root>/data/bachatlas.rl and
// <root>/data/store-manifest.json). `--cypher` alone implies `--query query`.
// Exit status: 0 on success, 1 on an engine error, a refused statement, a
// store that fails its checks or changed, 2 on a usage error.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, nonzeroStats, storeFingerprint } from './_shared.ts';
import { COUNT_QUERIES, type Exec, type GraphCounts, nativeExec, OUTPUTS, queryCounts } from './build_graph.ts';
import { plainValue } from './verify_store.ts';
import { LEVELS } from '../src/catalog/schema.ts';
import { RELATE_VERSION, VERSION_CHECK } from '../src/graph/engine.ts';
import type { Row, Statement } from '../src/graph/protocol.ts';

export { nonzeroStats, storeFingerprint };

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

export const NAMED_QUERY_IDS = ['transitions', 'moves', 'states', 'summary', 'query'] as const;
export type NamedQueryId = (typeof NAMED_QUERY_IDS)[number];

/** Reviewed connection paths, with the same rules as the query pack's follow-up query (plan §8). */
export const TRANSITIONS_QUERY: Statement = {
  id: 'inspect-transitions',
  statement:
    'MATCH (a:Move)-[:ENDS_IN]->(s:State)<-[:STARTS_IN]-(b:Move) ' +
    'MATCH (a)-[t:CAN_FOLLOW]->(b) ' +
    'WHERE a.reviewed = true AND s.reviewed = true AND b.reviewed = true ' +
    'AND t.reviewed = true AND t.extra_counts = 0 ' +
    'RETURN a.id AS from_id, a.title AS from_title, s.id AS state, t.id AS id, t.cue AS cue, ' +
    't.reviewer AS reviewer, t.reviewed_at AS reviewed_at, t.score AS score, b.id AS to_id, b.title AS to_title ' +
    'ORDER BY from_id, to_id',
  params: null,
};

export const MOVES_QUERY: Statement = {
  id: 'inspect-moves',
  statement:
    'MATCH (m:Move) OPTIONAL MATCH (m)-[:STARTS_IN]->(e:State) OPTIONAL MATCH (m)-[:ENDS_IN]->(x:State) ' +
    'RETURN m.id AS id, m.title AS title, m.level_rank AS level_rank, m.counts AS counts, m.styles AS styles, ' +
    'm.reviewed AS reviewed, e.id AS entry, x.id AS exit ORDER BY id',
  params: null,
};

export const STATES_QUERY: Statement = {
  id: 'inspect-states',
  statement:
    'MATCH (s:State) RETURN s.id AS id, s.title AS title, s.hold AS hold, s.relative_position AS relative_position, ' +
    's.hand_connections AS hand_connections, s.leader_facing AS leader_facing, s.follower_facing AS follower_facing, ' +
    's.leader_weight_foot AS leader_weight_foot, s.follower_weight_foot AS follower_weight_foot, ' +
    's.distance AS distance, s.arm_configuration AS arm_configuration, s.reviewed AS reviewed ORDER BY id',
  params: null,
};

export const EMPTY_TRANSITIONS_MESSAGE = '0 reviewed transitions; the catalog has no approved records yet';

// ---------------------------------------------------------------------------
// Ad-hoc statements: refuse anything that is not a read
// ---------------------------------------------------------------------------

/** Clauses that write or administer. Checked outside string literals and comments. */
const WRITE_CLAUSES =
  /\b(CREATE|MERGE|DELETE|DETACH|SET|REMOVE|DROP|FOREACH|ALTER|GRANT|DENY|REVOKE|RENAME|LOAD\s+CSV|IN\s+TRANSACTIONS)\b/i;

/** The statement with string literals, quoted identifiers and comments blanked out. */
export function stripLiterals(cypher: string): string {
  let out = '';
  let i = 0;
  while (i < cypher.length) {
    const ch = cypher[i]!;
    const next = cypher[i + 1];
    if (ch === '/' && next === '/') {
      while (i < cypher.length && cypher[i] !== '\n') i++;
      out += ' ';
    } else if (ch === '/' && next === '*') {
      const end = cypher.indexOf('*/', i + 2);
      i = end === -1 ? cypher.length : end + 2;
      out += ' ';
    } else if (ch === "'" || ch === '"' || ch === '`') {
      i++;
      while (i < cypher.length && cypher[i] !== ch) i += cypher[i] === '\\' && ch !== '`' ? 2 : 1;
      i++;
      out += ' ? ';
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

/** Why an ad-hoc statement is refused before it reaches the engine, or null when it may be classified. */
export function writeRefusal(cypher: string): string | null {
  if (!/\S/.test(cypher)) return 'the statement is empty';
  const bare = stripLiterals(cypher).replace(/;\s*$/, '');
  if (bare.includes(';')) return 'only one statement can be run at a time';
  const match = WRITE_CLAUSES.exec(bare);
  if (match) return `the statement contains the write clause ${match[1]!.toUpperCase().replace(/\s+/g, ' ')}; inspect runs reads only`;
  return null;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const str = (v: unknown) => (v === null || v === undefined ? '(none)' : typeof v === 'string' ? v : canonicalJson(plainValue(v)));

/** One reviewed connection path. */
export function formatTransition(row: Row): string {
  return (
    `${str(row.from_id)} ${str(row.from_title)} --[${str(row.cue)}; ${str(row.reviewer)}, ${str(row.reviewed_at)}]--> ` +
    `${str(row.state)} --> ${str(row.to_id)} ${str(row.to_title)}`
  );
}

export function formatMove(row: Row): string {
  const rank = typeof row.level_rank === 'number' ? (LEVELS[row.level_rank] ?? `level ${row.level_rank}`) : '(no level)';
  const styles = Array.isArray(row.styles) ? row.styles.join(', ') : str(row.styles);
  return `${str(row.id)} ${str(row.title)}: ${rank}, ${str(row.counts)} counts, ${styles}; ${str(row.entry)} -> ${str(row.exit)}`;
}

export function formatState(row: Row): string {
  const hands = Array.isArray(row.hand_connections) ? row.hand_connections.join(' + ') : str(row.hand_connections);
  return (
    `${str(row.id)} ${str(row.title)}: ${str(row.hold)}, ${str(row.relative_position)}, ${str(row.distance)}; ` +
    `hands ${hands}; arms ${str(row.arm_configuration)}; ` +
    `leader faces ${str(row.leader_facing)} on ${str(row.leader_weight_foot)}; follower faces ${str(row.follower_facing)} on ${str(row.follower_weight_foot)}`
  );
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

export interface InspectOptions {
  query: NamedQueryId;
  cypher?: string;
  params?: Record<string, unknown> | null;
}

export interface InspectReport {
  ok: boolean;
  query: NamedQueryId;
  store: string;
  read_only: true;
  relate_version: string | null;
  /** From data/store-manifest.json, or null when it is missing or unreadable. */
  catalog_hash: string | null;
  columns: string[];
  rows: unknown[];
  /** Readable output lines. */
  lines: string[];
  /** Failures: engine errors, refusals, integrity problems. Nonempty means `ok` is false. */
  problems: string[];
}

class Refused extends Error {}

interface ManifestView {
  catalog_hash: string | null;
  counts: GraphCounts | null;
  problem: string | null;
}

function readManifest(path: string): ManifestView {
  if (!existsSync(path)) return { catalog_hash: null, counts: null, problem: `${OUTPUTS.manifest} not found` };
  try {
    const value = JSON.parse(readFileSync(path, 'utf-8')) as { catalog_hash?: unknown; store?: { counts?: unknown } };
    const hash = typeof value.catalog_hash === 'string' ? value.catalog_hash : null;
    const counts = value.store?.counts && typeof value.store.counts === 'object' ? (value.store.counts as GraphCounts) : null;
    return { catalog_hash: hash, counts, problem: hash === null ? `${OUTPUTS.manifest} has no catalog_hash` : null };
  } catch (e) {
    return { catalog_hash: null, counts: null, problem: `${OUTPUTS.manifest} is not JSON: ${(e as Error).message}` };
  }
}

function runNamed(exec: Exec, options: InspectOptions, manifest: ManifestView, report: InspectReport): void {
  const { lines, problems } = report;
  switch (options.query) {
    case 'transitions': {
      const result = exec(TRANSITIONS_QUERY);
      report.columns = result.columns;
      report.rows = result.rows.map(plainValue);
      const counts = queryCounts('native', exec);
      if (result.rows.length === 0) {
        lines.push(
          counts.moves === 0 && counts.states === 0
            ? EMPTY_TRANSITIONS_MESSAGE
            : `0 reviewed transitions; the catalog has ${counts.moves} approved move(s) and ${counts.states} approved state(s) but no approved pairs yet`,
        );
      } else {
        for (const row of result.rows) lines.push(formatTransition(row));
        lines.push(`${result.rows.length} reviewed transition(s)`);
      }
      if (counts.can_follow !== result.rows.length) {
        problems.push(
          `the store has ${counts.can_follow} CAN_FOLLOW relationship(s) but only ${result.rows.length} form a reviewed path ` +
            '(reviewed moves and pair, one shared reviewed exact state, extra_counts 0); build:graph never writes any other',
        );
      }
      return;
    }
    case 'moves':
    case 'states': {
      const statement = options.query === 'moves' ? MOVES_QUERY : STATES_QUERY;
      const result = exec(statement);
      report.columns = result.columns;
      report.rows = result.rows.map(plainValue);
      if (result.rows.length === 0) lines.push(`0 ${options.query}; the catalog has no approved records yet`);
      for (const row of result.rows) lines.push(options.query === 'moves' ? formatMove(row) : formatState(row));
      if (result.rows.length > 0) lines.push(`${result.rows.length} ${options.query}`);
      return;
    }
    case 'summary': {
      const counts = queryCounts('native', exec);
      report.columns = Object.keys(COUNT_QUERIES);
      report.rows = [counts];
      lines.push(
        `counts: ${counts.states} states, ${counts.moves} moves, ${counts.can_follow} CAN_FOLLOW, ` +
          `${counts.starts_in} STARTS_IN, ${counts.ends_in} ENDS_IN (${counts.nodes} nodes, ${counts.relationships} relationships)`,
      );
      lines.push(`manifest catalog_hash: ${manifest.catalog_hash ?? '(missing)'}`);
      if (manifest.problem) problems.push(manifest.problem);
      if (manifest.counts && canonicalJson(manifest.counts) !== canonicalJson(counts)) {
        problems.push(`the store's counts ${canonicalJson(counts)} differ from the manifest's store.counts ${canonicalJson(manifest.counts)}`);
      } else if (!manifest.counts && !manifest.problem) {
        problems.push(`${OUTPUTS.manifest} has no store.counts`);
      }
      return;
    }
    case 'query': {
      const cypher = options.cypher;
      if (cypher === undefined) throw new Refused('--query query needs --cypher <statement>');
      const refusal = writeRefusal(cypher);
      if (refusal) throw new Refused(refusal);
      const body = cypher.trim().replace(/;\s*$/, '');
      const params = options.params ?? null;
      // The engine's plan-time classification, without running the statement.
      const plan = exec({
        id: 'inspect-adhoc-classify',
        statement: `EXPLAIN ${body.replace(/^(EXPLAIN|PROFILE)\s+/i, '')}`,
        params,
      });
      const planType = plan.queryType;
      if (planType !== 'r') {
        throw new Refused(`the engine classifies the statement as ${String(planType ?? 'unknown')}, not a read; inspect runs reads only`);
      }
      const result = exec({ id: 'inspect-adhoc', statement: body, params });
      const resultType = result.queryType;
      const changed = nonzeroStats(result.stats);
      if (changed.length > 0 || resultType !== 'r') {
        problems.push(`the statement was not read-only: ${[...changed, `queryType ${String(resultType ?? 'unknown')}`].join(', ')}`);
      }
      report.columns = result.columns;
      report.rows = result.rows.map(plainValue);
      lines.push(result.columns.join(' | '));
      for (const row of result.rows) lines.push(result.columns.map((c) => str(row[c])).join(' | '));
      lines.push(`${result.rows.length} row(s)`);
      return;
    }
  }
}

/**
 * Open `<root>/data/bachatlas.rl` read-only and run one named query. Never
 * throws for an engine or store problem; those are in `problems`. The native
 * client allows one open per process, so call this once per process.
 */
export function inspectStore(root: string, options: InspectOptions): InspectReport {
  const storePath = join(root, OUTPUTS.store);
  const manifest = readManifest(join(root, OUTPUTS.manifest));
  const report: InspectReport = {
    ok: false,
    query: options.query,
    store: storePath,
    read_only: true,
    relate_version: null,
    catalog_hash: manifest.catalog_hash,
    columns: [],
    rows: [],
    lines: [],
    problems: [],
  };
  if (!existsSync(storePath) || !statSync(storePath).isFile()) {
    report.problems.push(`${OUTPUTS.store} not found at ${storePath}; run npm run build:graph`);
    return report;
  }
  const before = storeFingerprint(storePath);
  try {
    const require = createRequire(import.meta.url);
    const { Database } = require('@relate/relate') as typeof import('@relate/relate');
    let exec: Exec;
    try {
      // Read-only: the engine refuses writes and checkpoints. No close(); the read lease ends with the process.
      exec = nativeExec(Database.open(storePath, { readOnly: true }).connect());
    } catch (e) {
      const err = e as { code?: unknown; message?: unknown };
      throw new Error(`could not open ${storePath} read-only: ${String(err.code ?? '')} ${String(err.message ?? e)}`.trim());
    }
    const version = exec(VERSION_CHECK).rows;
    report.relate_version = typeof version[0]?.version === 'string' ? version[0].version : null;
    if (version.length !== 1 || report.relate_version !== RELATE_VERSION) {
      report.problems.push(`the engine reports Relate ${JSON.stringify(report.relate_version)}, expected ${RELATE_VERSION}`);
    }
    runNamed(exec, options, manifest, report);
  } catch (e) {
    report.problems.push(e instanceof Refused ? `refused: ${e.message}` : `engine error: ${(e as Error).message}`);
  }
  try {
    if (storeFingerprint(storePath) !== before) {
      report.problems.push(`${OUTPUTS.store} or the files beside it changed during inspection`);
    }
  } catch (e) {
    report.problems.push(`could not re-read ${storePath}: ${(e as Error).message}`);
  }
  report.ok = report.problems.length === 0;
  return report;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export const USAGE =
  'usage: node scripts/inspect.ts --query <transitions|moves|states|summary|query> ' +
  '[--cypher <statement>] [--params <json>] [--root <dir>] [--json]';

export type ParsedArgs = { ok: true; root: string; json: boolean; options: InspectOptions } | { ok: false; error: string };

export function parseArgs(args: readonly string[], defaultRoot = REPO_ROOT): ParsedArgs {
  let query: string | undefined;
  let cypher: string | undefined;
  let paramsText: string | undefined;
  let root = defaultRoot;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (flag === '--json') {
      json = true;
      continue;
    }
    const value = args[i + 1];
    if (!['--query', '--cypher', '--params', '--root'].includes(flag)) return { ok: false, error: `unknown argument ${flag}` };
    if (value === undefined || (value.startsWith('--') && flag !== '--cypher')) return { ok: false, error: `${flag} needs a value` };
    i++;
    if (flag === '--query') query = value;
    else if (flag === '--cypher') cypher = value;
    else if (flag === '--params') paramsText = value;
    else root = resolve(defaultRoot, value);
  }
  if (query === undefined && cypher !== undefined) query = 'query';
  if (query === undefined) return { ok: false, error: '--query is required' };
  if (!(NAMED_QUERY_IDS as readonly string[]).includes(query)) {
    return { ok: false, error: `unknown query ${query}; choose one of ${NAMED_QUERY_IDS.join(', ')}` };
  }
  if (query !== 'query' && (cypher !== undefined || paramsText !== undefined)) {
    return { ok: false, error: '--cypher and --params go with --query query' };
  }
  if (query === 'query' && cypher === undefined) return { ok: false, error: '--query query needs --cypher <statement>' };
  let params: Record<string, unknown> | null = null;
  if (paramsText !== undefined) {
    try {
      const value = JSON.parse(paramsText) as unknown;
      if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('not a JSON object');
      params = value as Record<string, unknown>;
    } catch (e) {
      return { ok: false, error: `--params must be a JSON object: ${(e as Error).message}` };
    }
  }
  return { ok: true, root, json, options: { query: query as NamedQueryId, ...(cypher !== undefined ? { cypher } : {}), params } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const parsed = parseArgs(process.argv.slice(2));
  if (!parsed.ok) {
    console.error(`inspect: ${parsed.error}`);
    console.error(`inspect: ${USAGE}`);
    process.exit(2);
  }
  const report = inspectStore(parsed.root, parsed.options);
  if (parsed.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const where = relative(process.cwd(), report.store) || report.store;
    console.log(
      `inspect: ${where} (read-only), Relate ${report.relate_version ?? '(unknown)'}, ` +
        `catalog ${report.catalog_hash ?? '(no manifest)'}, query ${report.query}`,
    );
    for (const line of report.lines) console.log(line);
  }
  for (const problem of report.problems) console.error(`inspect: FAILED: ${problem}`);
  if (!report.ok) process.exit(1);
}
