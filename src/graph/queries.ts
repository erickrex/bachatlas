// The query pack (plan §8, §9; R2.1, R2.2, R3.1, R4.2).
//
// Every decision a user can inspect comes from one of these parameterized,
// read-only Cypher statements. Each query has a stable ID, a fixed statement
// and a typed parameter schema. User values only ever travel as bound
// parameters: a statement's text never changes with its input.
//
// Permission rules, the same in every query that relates two moves:
// - A move follows another only through a `CAN_FOLLOW` relationship that is
//   reviewed and has `extra_counts = 0`, between reviewed moves whose exit and
//   entry are the same reviewed `State` node.
// - The shared state is necessary, never sufficient. There is no query, and no
//   fallback, that relates two moves through matching states alone.
// - Level, style and exclusions are applied as given. A query returns fewer
//   rows, or none, rather than relaxing them.
//
// The worker returns each result with the ID, exact statement and bound
// parameters (QueryResult in protocol.ts). `traceOf` turns that into what the
// explanation view shows, and `decodeRows` turns rows into typed records.
//
// `parityCases(sample)` is read by `npm run verify:store` (parity.ts): every
// query here runs on the native store and on the WASM graph, and any
// difference fails the check.
import { z } from 'zod';
import { LEVEL_RANK, MOVE_COUNTS, MoveId, StateId, STYLES, TransitionId } from '../catalog/schema.ts';
import { GraphError } from './errors.ts';
import type { ParityCase, ParitySample } from './parity.ts';
import type { Params, QueryResult, Row, Statement } from './protocol.ts';

// ---------------------------------------------------------------------------
// Parameters
// ---------------------------------------------------------------------------

/** Request filters every move-selecting query applies. None is ever relaxed. */
const filters = {
  /** Highest `level_rank` allowed: beginner 0, intermediate 1, advanced 2. */
  max_level: z.int().min(0).max(LEVEL_RANK.advanced),
  /** The move must list this style. */
  style: z.enum(STYLES),
  /** Move IDs that must not be returned. Bound sorted and without repeats. */
  exclude: z.array(MoveId).transform((ids) => [...new Set(ids)].sort()),
};
/** The replaced step's duration in counts. Replacement keeps it (plan §9). */
const counts = z.literal(MOVE_COUNTS);

/** Parameter schemas, one per query. Keys are the Cypher parameter names, in binding order. */
export const QUERY_PARAMS = {
  'first-move': z.strictObject({ start_state: StateId, ...filters }),
  'follow-up': z.strictObject({ from: MoveId, ...filters }),
  'follow-up-exit': z.strictObject({ from: MoveId, ...filters }),
  replacement: z.strictObject({ before: MoveId, after: MoveId, counts, ...filters }),
  'first-step': z.strictObject({ start_state: StateId, after: MoveId, counts, ...filters }),
  'last-step': z.strictObject({ before: MoveId, end_state: StateId, counts, ...filters }),
  'only-step': z.strictObject({ start_state: StateId, end_state: StateId, counts, ...filters }),
  explanation: z.strictObject({ from: MoveId, to: MoveId }),
  'move-detail': z.strictObject({ id: MoveId }),
} as const;

export type QueryId = keyof typeof QUERY_PARAMS;
/** What a caller passes. */
export type QueryParams<Q extends QueryId> = z.input<(typeof QUERY_PARAMS)[Q]>;
/** What is bound: validated, with `exclude` sorted and deduplicated. */
export type BoundParams<Q extends QueryId> = z.output<(typeof QUERY_PARAMS)[Q]>;

export const QUERY_IDS = Object.keys(QUERY_PARAMS) as QueryId[];

// ---------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------

const lines = (...text: string[]) => text.join('\n');

/**
 * Statement text per query. `follow-up` and `replacement` are plan §8
 * verbatim; `follow-up-exit` is `follow-up` plus the next move's exit state. The others follow the same rules for the cases plan §8 names:
 * the first move of a routine, a first-step and a last-step replacement, and a
 * one-step routine, which applies both boundary rules.
 */
const STATEMENTS: Record<QueryId, string> = {
  // A reviewed move starting in the chosen state. Nothing precedes it, so no
  // pair is involved. The exit state is returned for the planner.
  'first-move': lines(
    'MATCH (m:Move)-[:STARTS_IN]->(entry:State {id: $start_state})',
    'MATCH (m)-[:ENDS_IN]->(exit:State)',
    'WHERE m.reviewed = true AND entry.reviewed = true AND exit.reviewed = true',
    '  AND m.level_rank <= $max_level',
    '  AND $style IN m.styles',
    '  AND NOT m.id IN $exclude',
    'RETURN m, entry, exit',
    'ORDER BY m.id',
  ),
  'follow-up': lines(
    'MATCH (a:Move {id: $from})-[:ENDS_IN]->(s:State)<-[:STARTS_IN]-(b:Move)',
    'MATCH (a)-[t:CAN_FOLLOW]->(b)',
    'WHERE a.reviewed = true AND s.reviewed = true AND b.reviewed = true',
    '  AND t.reviewed = true AND t.extra_counts = 0',
    '  AND b.level_rank <= $max_level',
    '  AND $style IN b.styles',
    '  AND NOT b.id IN $exclude',
    'RETURN b, s, t',
    'ORDER BY t.score DESC, b.id',
  ),
  // `follow-up` with one more read: the state the next move ends in. The
  // planner needs it to place the move after next and to check the resting
  // state. Same permission rules and filters; plan §8's `follow-up` statement
  // stays verbatim above.
  'follow-up-exit': lines(
    'MATCH (a:Move {id: $from})-[:ENDS_IN]->(s:State)<-[:STARTS_IN]-(b:Move)',
    'MATCH (a)-[t:CAN_FOLLOW]->(b)',
    'MATCH (b)-[:ENDS_IN]->(exit:State)',
    'WHERE a.reviewed = true AND s.reviewed = true AND b.reviewed = true',
    '  AND exit.reviewed = true',
    '  AND t.reviewed = true AND t.extra_counts = 0',
    '  AND b.level_rank <= $max_level',
    '  AND $style IN b.styles',
    '  AND NOT b.id IN $exclude',
    'RETURN b, s, t, exit',
    'ORDER BY t.score DESC, b.id',
  ),
  replacement: lines(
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
  ),
  // Replace the first step: keep the routine's start state, and an approved
  // pair into the next move.
  'first-step': lines(
    'MATCH (m:Move)-[:STARTS_IN]->(entry:State {id: $start_state})',
    'MATCH (m)-[:ENDS_IN]->(exit:State)<-[:STARTS_IN]-(b:Move {id: $after})',
    'MATCH (m)-[outgoing:CAN_FOLLOW]->(b)',
    'WHERE b.reviewed = true AND m.reviewed = true',
    '  AND entry.reviewed = true AND exit.reviewed = true',
    '  AND outgoing.reviewed = true AND outgoing.extra_counts = 0',
    '  AND m.counts = $counts AND m.level_rank <= $max_level',
    '  AND $style IN m.styles AND NOT m.id IN $exclude',
    'RETURN m, entry, exit, outgoing',
    'ORDER BY outgoing.score DESC, m.id',
  ),
  // Replace the last step: an approved pair from the previous move, and the
  // routine's resting state.
  'last-step': lines(
    'MATCH (a:Move {id: $before})-[:ENDS_IN]->(entry:State)<-[:STARTS_IN]-(m:Move)',
    'MATCH (a)-[incoming:CAN_FOLLOW]->(m)',
    'MATCH (m)-[:ENDS_IN]->(exit:State {id: $end_state})',
    'WHERE a.reviewed = true AND m.reviewed = true',
    '  AND entry.reviewed = true AND exit.reviewed = true',
    '  AND incoming.reviewed = true AND incoming.extra_counts = 0',
    '  AND m.counts = $counts AND m.level_rank <= $max_level',
    '  AND $style IN m.styles AND NOT m.id IN $exclude',
    'RETURN m, entry, exit, incoming',
    'ORDER BY incoming.score DESC, m.id',
  ),
  // Replace the only step of a one-step routine: both boundary rules, no pair.
  'only-step': lines(
    'MATCH (m:Move)-[:STARTS_IN]->(entry:State {id: $start_state})',
    'MATCH (m)-[:ENDS_IN]->(exit:State {id: $end_state})',
    'WHERE m.reviewed = true AND entry.reviewed = true AND exit.reviewed = true',
    '  AND m.counts = $counts AND m.level_rank <= $max_level',
    '  AND $style IN m.styles AND NOT m.id IN $exclude',
    'RETURN m, entry, exit',
    'ORDER BY m.id',
  ),
  // One connection: previous move, exit state, pair record, next move. No row
  // means the two moves are not an approved pair, whatever their states.
  explanation: lines(
    'MATCH (a:Move {id: $from})-[:ENDS_IN]->(s:State)<-[:STARTS_IN]-(b:Move {id: $to})',
    'MATCH (a)-[t:CAN_FOLLOW]->(b)',
    'WHERE a.reviewed = true AND s.reviewed = true AND b.reviewed = true',
    '  AND t.reviewed = true AND t.extra_counts = 0',
    'RETURN a, s, t, b',
  ),
  // One move with its entry and exit states, for the move panel and the
  // position diagrams. It relates no two moves, so no pair is involved.
  'move-detail': lines(
    'MATCH (m:Move {id: $id})-[:STARTS_IN]->(entry:State)',
    'MATCH (m)-[:ENDS_IN]->(exit:State)',
    'WHERE m.reviewed = true AND entry.reviewed = true AND exit.reviewed = true',
    'RETURN m, entry, exit',
    'ORDER BY m.id',
  ),
};

type Kind = 'move' | 'state' | 'pair';

/** Result fields per query: field name, then the returned column and what it holds. In RETURN order. */
const RESULT_FIELDS = {
  'first-move': { move: ['m', 'move'], entry: ['entry', 'state'], exit: ['exit', 'state'] },
  'follow-up': { move: ['b', 'move'], state: ['s', 'state'], pair: ['t', 'pair'] },
  'follow-up-exit': { move: ['b', 'move'], state: ['s', 'state'], pair: ['t', 'pair'], exit: ['exit', 'state'] },
  replacement: {
    move: ['m', 'move'],
    entry: ['entry', 'state'],
    exit: ['exit', 'state'],
    incoming: ['incoming', 'pair'],
    outgoing: ['outgoing', 'pair'],
  },
  'first-step': { move: ['m', 'move'], entry: ['entry', 'state'], exit: ['exit', 'state'], outgoing: ['outgoing', 'pair'] },
  'last-step': { move: ['m', 'move'], entry: ['entry', 'state'], exit: ['exit', 'state'], incoming: ['incoming', 'pair'] },
  'only-step': { move: ['m', 'move'], entry: ['entry', 'state'], exit: ['exit', 'state'] },
  explanation: { previous: ['a', 'move'], state: ['s', 'state'], pair: ['t', 'pair'], next: ['b', 'move'] },
  'move-detail': { move: ['m', 'move'], entry: ['entry', 'state'], exit: ['exit', 'state'] },
} as const satisfies Record<QueryId, Record<string, readonly [string, Kind]>>;

/** What the explanation view shows about a query, besides its bound parameters. */
export interface QueryDefinition {
  id: QueryId;
  title: string;
  purpose: string;
  statement: string;
  /** Cypher parameter names, in binding order. */
  params: readonly string[];
  /** Returned columns, in order. */
  columns: readonly string[];
}

const DESCRIPTIONS: Record<QueryId, { title: string; purpose: string }> = {
  'first-move': {
    title: 'First move',
    purpose: 'Reviewed moves that start in the chosen state, within the level, style and exclusions.',
  },
  'follow-up': {
    title: 'Follow-up moves',
    purpose:
      'Moves that may follow this move: an approved pair with zero extra counts, through the exact state where this move ends.',
  },
  'follow-up-exit': {
    title: 'Follow-up moves and their exits',
    purpose:
      'The follow-up moves, with the state each one ends in, so the planner can place the next move and check the resting state.',
  },
  replacement: {
    title: 'Replacement',
    purpose:
      'Moves of the same duration with an approved pair from the previous move and an approved pair into the next move.',
  },
  'first-step': {
    title: 'First-step replacement',
    purpose: 'Moves of the same duration that start in the routine\u2019s start state and have an approved pair into the next move.',
  },
  'last-step': {
    title: 'Last-step replacement',
    purpose: 'Moves of the same duration with an approved pair from the previous move that end in the routine\u2019s resting state.',
  },
  'only-step': {
    title: 'One-step replacement',
    purpose: 'Moves of the same duration that start in the start state and end in the resting state.',
  },
  explanation: {
    title: 'Connection',
    purpose: 'The previous move, the state it ends in, the approved pair record with its review cue, and the next move.',
  },
  'move-detail': {
    title: 'Move details',
    purpose: 'One reviewed move with the exact states it starts and ends in, for the move panel and position diagrams.',
  },
};

export const QUERIES: Readonly<Record<QueryId, QueryDefinition>> = Object.fromEntries(
  QUERY_IDS.map((id) => [
    id,
    {
      id,
      ...DESCRIPTIONS[id],
      statement: STATEMENTS[id],
      params: Object.keys(QUERY_PARAMS[id].shape),
      columns: (Object.values(RESULT_FIELDS[id]) as (readonly [string, Kind])[]).map(([column]) => column),
    } satisfies QueryDefinition,
  ]),
) as unknown as Record<QueryId, QueryDefinition>;

// ---------------------------------------------------------------------------
// Binding
// ---------------------------------------------------------------------------

/** A statement from the pack: its ID is the query ID, its parameters are validated. */
export interface PackStatement<Q extends QueryId = QueryId> extends Statement {
  id: Q;
  params: BoundParams<Q> & Params;
}

/**
 * Validate the parameters and return the statement to send to the worker.
 * Throws GraphError (`protocol`) on a missing, extra or malformed parameter,
 * so a bad value never reaches the engine.
 */
export function bindQuery<Q extends QueryId>(id: Q, params: QueryParams<Q>): PackStatement<Q> {
  const schema = QUERY_PARAMS[id] as unknown as z.ZodType<BoundParams<Q>>;
  if (schema === undefined) throw new GraphError('protocol', `Unknown query ${String(id)}`);
  const parsed = schema.safeParse(params);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(params)'}: ${i.message}`);
    throw new GraphError('protocol', `Invalid parameters for ${id}: ${issues.join('; ')}`, id);
  }
  return { id, statement: STATEMENTS[id], params: parsed.data as BoundParams<Q> & Params };
}

export const firstMoveQuery = (p: QueryParams<'first-move'>) => bindQuery('first-move', p);
export const followUpQuery = (p: QueryParams<'follow-up'>) => bindQuery('follow-up', p);
export const followUpExitQuery = (p: QueryParams<'follow-up-exit'>) => bindQuery('follow-up-exit', p);
export const replacementQuery = (p: QueryParams<'replacement'>) => bindQuery('replacement', p);
export const firstStepQuery = (p: QueryParams<'first-step'>) => bindQuery('first-step', p);
export const lastStepQuery = (p: QueryParams<'last-step'>) => bindQuery('last-step', p);
export const onlyStepQuery = (p: QueryParams<'only-step'>) => bindQuery('only-step', p);
export const explanationQuery = (p: QueryParams<'explanation'>) => bindQuery('explanation', p);
export const moveDetailQuery = (p: QueryParams<'move-detail'>) => bindQuery('move-detail', p);

// ---------------------------------------------------------------------------
// Explanation metadata (R4.2)
// ---------------------------------------------------------------------------

/** The query ID, exact statement and bound parameters that produced a result. */
export interface QueryTrace {
  id: QueryId;
  title: string;
  purpose: string;
  statement: string;
  params: Params;
}

const isQueryId = (id: string): id is QueryId => Object.hasOwn(QUERY_PARAMS, id);

/**
 * The trace for a result. Throws if the result does not come from the pack,
 * or if its statement differs from the pack's, so the view never shows a
 * statement other than the one that ran.
 */
export function traceOf(result: Pick<QueryResult, 'id' | 'statement' | 'params'>): QueryTrace {
  if (!isQueryId(result.id)) throw new GraphError('protocol', `${result.id} is not a query-pack query`, result.id);
  const def = QUERIES[result.id];
  if (result.statement !== def.statement) {
    throw new GraphError('protocol', `The statement for ${result.id} differs from the query pack`, result.id);
  }
  return { id: def.id, title: def.title, purpose: def.purpose, statement: result.statement, params: result.params ?? {} };
}

// ---------------------------------------------------------------------------
// Typed results
// ---------------------------------------------------------------------------

/** An unset graph property comes back absent; it reads as null. */
const unset = z
  .string()
  .nullable()
  .optional()
  .transform((v) => v ?? null);

/** Move node properties (plan §6.3). */
export const GraphMove = z.object({
  id: MoveId,
  title: z.string(),
  level_rank: z.int(),
  styles: z.array(z.string()),
  counts: z.literal(MOVE_COUNTS),
  energy_rank: z.int(),
  sections: z.array(z.string()),
  moments: z.array(z.string()),
  lead_cue: unset,
  follow_cue: unset,
  prerequisite_notes: unset,
  reviewed: z.literal(true),
});
export type GraphMove = z.output<typeof GraphMove>;

/** State node properties (plan §6.3). */
export const GraphState = z.object({
  id: StateId,
  title: z.string(),
  hold: z.string(),
  relative_position: z.string(),
  hand_connections: z.array(z.string()),
  leader_weight_foot: z.string(),
  follower_weight_foot: z.string(),
  leader_facing: z.string(),
  follower_facing: z.string(),
  distance: z.string(),
  arm_configuration: z.string(),
  reviewed: z.literal(true),
});
export type GraphState = z.output<typeof GraphState>;

/** CAN_FOLLOW relationship properties (plan §6.3). Decoding refuses anything but an approved pair. */
export const GraphPair = z.object({
  id: TransitionId,
  score: z.number(),
  extra_counts: z.literal(0),
  cue: z.string().regex(/\S/),
  /** Musical scoring reasons. Shown apart from compatibility (R4.3). */
  reasons: z.array(z.string()),
  reviewed: z.literal(true),
  reviewer: z.string().regex(/\S/),
  reviewed_at: z.string(),
});
export type GraphPair = z.output<typeof GraphPair>;

interface KindTypes {
  move: GraphMove;
  state: GraphState;
  pair: GraphPair;
}

type Fields<Q extends QueryId> = (typeof RESULT_FIELDS)[Q];
/** One decoded row of a query, e.g. `{ move, state, pair }` for `follow-up`. */
export type QueryRow<Q extends QueryId> = {
  -readonly [F in keyof Fields<Q>]: Fields<Q>[F] extends readonly [string, infer K extends Kind] ? KindTypes[K] : never;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const ENTITY = {
  move: { kind: 'node', name: 'Move', schema: GraphMove },
  state: { kind: 'node', name: 'State', schema: GraphState },
  pair: { kind: 'relationship', name: 'CAN_FOLLOW', schema: GraphPair },
} as const;

function decodeEntity(id: QueryId, column: string, kind: Kind, value: unknown): unknown {
  const want = ENTITY[kind];
  const named = isRecord(value) && value.kind === want.kind &&
    (want.kind === 'node' ? Array.isArray(value.labels) && value.labels.includes(want.name) : value.type === want.name);
  if (!named) throw new GraphError('protocol', `${id}: column ${column} is not a ${want.name}`, id);
  const parsed = want.schema.safeParse(value.properties);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new GraphError('protocol', `${id}: column ${column} has unexpected properties: ${issues.join('; ')}`, id);
  }
  return parsed.data;
}

/** Decode a result of query `id` into typed records. Throws GraphError (`protocol`) on any unexpected shape. */
export function decodeRows<Q extends QueryId>(id: Q, result: Pick<QueryResult, 'id' | 'columns' | 'rows'>): QueryRow<Q>[] {
  if (result.id !== id) throw new GraphError('protocol', `Expected a result of ${id}, received ${result.id}`, id);
  const def = QUERIES[id];
  if (result.columns.length !== def.columns.length || result.columns.some((c, i) => c !== def.columns[i])) {
    throw new GraphError('protocol', `${id}: unexpected columns ${JSON.stringify(result.columns)}`, id);
  }
  const fields = Object.entries(RESULT_FIELDS[id]) as [string, readonly [string, Kind]][];
  return result.rows.map(
    (row) =>
      Object.fromEntries(fields.map(([field, [column, kind]]) => [field, decodeEntity(id, column, kind, row[column])])) as QueryRow<Q>,
  );
}

// ---------------------------------------------------------------------------
// Parity with the native store (parity.ts, npm run verify:store)
// ---------------------------------------------------------------------------

/**
 * Drop engine-internal IDs from returned nodes and relationships. The two
 * engines number entities differently and shape them slightly differently;
 * labels, type and properties are what the graph contract compares. A
 * relationship's endpoints are the nodes in the same row.
 */
export function withoutInternalIds(row: Row): Row {
  const strip = (value: unknown): unknown => {
    if (!isRecord(value)) return value;
    if (value.kind === 'node') return { kind: 'node', labels: value.labels, properties: value.properties };
    if (value.kind === 'relationship') return { kind: 'relationship', type: value.type, properties: value.properties };
    return value;
  };
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, strip(v)]));
}

/** Absent IDs: every query still runs on both engines when the graph is empty. */
const ABSENT_MOVE = 'M000';
const ABSENT_STATE = 'S_NONE';
const ALL_LEVELS = [0, 1, 2] as const;

const paramText = (value: unknown) => (Array.isArray(value) ? (value.length > 0 ? value.join('+') : 'none') : String(value));

/**
 * Parity cases for verify:store. For the loaded graph's IDs, every query runs
 * with parameters that return rows and with parameters that must not: absent
 * IDs, exclusions, every level, and, for the explanation, pairs of moves that
 * share a state without an approved pair. Combinatorial families (2-hop
 * replacements, non-pair explanations, per-pair variants) are deterministically
 * bounded so verify:store stays fast as the approved catalog grows.
 */
const MAX_NON_PAIRS_PER_MOVE = 4;
const MAX_PAIR_VARIANTS = 25;
const MAX_REPLACEMENT_CHAINS = 60;

export function parityCases(sample: ParitySample): ParityCase[] {
  const styles = [...new Set(sample.moves.flatMap((m) => m.styles))]
    .filter((s): s is (typeof STYLES)[number] => (STYLES as readonly string[]).includes(s))
    .sort();
  if (styles.length === 0) styles.push('moderna');
  const defaultStyle = styles.includes('moderna') ? 'moderna' : styles[0]!;
  const pairKeys = new Set(sample.pairs.map((p) => `${p.from}>${p.to}`));
  const byId = new Map(sample.moves.map((m) => [m.id, m]));
  const broad = { max_level: LEVEL_RANK.advanced, style: defaultStyle };
  const extraStyles = styles.filter((s) => s !== defaultStyle);
  const pairTargets = new Map<string, string[]>();
  for (const p of sample.pairs) {
    const list = pairTargets.get(p.from);
    if (list) list.push(p.to);
    else pairTargets.set(p.from, [p.to]);
  }

  const statements: PackStatement[] = [];
  const add = <Q extends QueryId>(id: Q, params: QueryParams<Q>) => statements.push(bindQuery(id, params));

  // Always present, so each statement is compiled and run even on an empty graph.
  add('first-move', { start_state: ABSENT_STATE, ...broad, exclude: [] });
  add('follow-up', { from: ABSENT_MOVE, ...broad, exclude: [] });
  add('follow-up-exit', { from: ABSENT_MOVE, ...broad, exclude: [] });
  add('replacement', { before: ABSENT_MOVE, after: ABSENT_MOVE, counts: 8, ...broad, exclude: [] });
  add('first-step', { start_state: ABSENT_STATE, after: ABSENT_MOVE, counts: 8, ...broad, exclude: [] });
  add('last-step', { before: ABSENT_MOVE, end_state: ABSENT_STATE, counts: 8, ...broad, exclude: [] });
  add('only-step', { start_state: ABSENT_STATE, end_state: ABSENT_STATE, counts: 8, ...broad, exclude: [] });
  add('explanation', { from: ABSENT_MOVE, to: ABSENT_MOVE });
  add('move-detail', { id: ABSENT_MOVE });

  for (const m of sample.moves) add('move-detail', { id: m.id });

  for (const state of sample.states) {
    for (const max_level of ALL_LEVELS) add('first-move', { start_state: state, max_level, style: defaultStyle, exclude: [] });
    for (const style of extraStyles) add('first-move', { start_state: state, max_level: broad.max_level, style, exclude: [] });
    const starting = sample.moves.filter((m) => m.entry === state).map((m) => m.id);
    if (starting.length > 0) add('first-move', { start_state: state, ...broad, exclude: starting.slice(0, 1) });
  }

  for (const m of sample.moves) {
    const next = pairTargets.get(m.id) ?? [];
    const altStyle = m.styles.find((s): s is (typeof STYLES)[number] => s !== defaultStyle && (STYLES as readonly string[]).includes(s));
    for (const id of ['follow-up', 'follow-up-exit'] as const) {
      for (const max_level of ALL_LEVELS) add(id, { from: m.id, max_level, style: defaultStyle, exclude: [] });
      if (altStyle) add(id, { from: m.id, max_level: broad.max_level, style: altStyle, exclude: [] });
      if (next.length > 0) {
        add(id, { from: m.id, ...broad, exclude: next.slice(0, 1) });
        add(id, { from: m.id, ...broad, exclude: next });
      }
    }
    if (m.entry !== null && m.exit !== null) {
      add('only-step', { start_state: m.entry, end_state: m.exit, counts: m.counts as 8 | 16, ...broad, exclude: [] });
      add('only-step', { start_state: m.entry, end_state: m.exit, counts: m.counts as 8 | 16, ...broad, exclude: [m.id] });
    }
    // Moves sharing this move's exit state without a pair: the explanation must find nothing.
    let nonPairs = 0;
    for (const b of sample.moves) {
      if (m.exit !== null && b.entry === m.exit && !pairKeys.has(`${m.id}>${b.id}`)) {
        add('explanation', { from: m.id, to: b.id });
        if (++nonPairs >= MAX_NON_PAIRS_PER_MOVE) break;
      }
    }
  }

  let replacementChains = 0;
  for (const [idx, p] of sample.pairs.entries()) {
    add('explanation', { from: p.from, to: p.to });
    const from = byId.get(p.from);
    const to = byId.get(p.to);
    const fullVariants = idx < MAX_PAIR_VARIANTS;
    // p is the outgoing pair of a first step `from`, and the incoming pair of a last step `to`.
    if (from?.entry) {
      const variants = fullVariants
        ? ([[broad.max_level, []], [broad.max_level, [from.id]], [0, []]] as const)
        : ([[broad.max_level, []]] as const);
      for (const [level, exclude] of variants) {
        add('first-step', { start_state: from.entry, after: p.to, counts: from.counts as 8 | 16, max_level: level, style: defaultStyle, exclude: [...exclude] });
      }
    }
    if (to?.exit) {
      const variants = fullVariants
        ? ([[broad.max_level, []], [broad.max_level, [to.id]], [0, []]] as const)
        : ([[broad.max_level, []]] as const);
      for (const [level, exclude] of variants) {
        add('last-step', { before: p.from, end_state: to.exit, counts: to.counts as 8 | 16, max_level: level, style: defaultStyle, exclude: [...exclude] });
      }
    }
    // Chains before -> m -> after through two pairs give middle replacements (bounded for large catalogs).
    if (to && replacementChains < MAX_REPLACEMENT_CHAINS) {
      const afters = pairTargets.get(p.to) ?? [];
      for (const after of afters) {
        if (replacementChains >= MAX_REPLACEMENT_CHAINS) break;
        replacementChains++;
        for (const [level, exclude] of [[broad.max_level, []], [broad.max_level, [to.id]], [0, []]] as const) {
          add('replacement', { before: p.from, after, counts: to.counts as 8 | 16, max_level: level, style: defaultStyle, exclude: [...exclude] });
        }
      }
    }
  }

  // One case per distinct statement and bound parameters, with a unique readable ID.
  const cases = new Map<string, ParityCase>();
  const usedIds = new Set<string>();
  for (const s of statements) {
    const key = `${s.id} ${JSON.stringify(s.params)}`;
    if (cases.has(key)) continue;
    let caseId = `pack-${s.id}-${Object.values(s.params).map(paramText).join('-')}`;
    let suffix = 2;
    while (usedIds.has(caseId)) caseId = `pack-${s.id}-${Object.values(s.params).map(paramText).join('-')}-${suffix++}`;
    usedIds.add(caseId);
    const [primary] = Object.values(RESULT_FIELDS[s.id])[0] as readonly [string, Kind];
    cases.set(key, {
      id: caseId,
      statement: s.statement,
      params: s.params,
      // Every pack query orders its rows completely, so order must match too.
      order: 'exact',
      normalize: withoutInternalIds,
      key: (row) => {
        const value = row[primary];
        const props = isRecord(value) && isRecord(value.properties) ? value.properties : {};
        return `${s.id} ${String(props.id ?? '(no id)')}`;
      },
    });
  }
  return [...cases.values()];
}
