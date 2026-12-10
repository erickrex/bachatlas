// The contract between the query pack and `npm run verify:store` (plan §10,
// §14; R7.2). verify:store runs every parity case on the native store and on
// a WASM instance loaded from graph.json, and fails on any difference.
//
// Extension point: if `src/graph/queries.ts` exists, verify:store imports it
// and calls its exported `parityCases(sample)` (named by
// QUERY_PACK_PARITY_EXPORT). The file existing without that export is a
// failure, so a query pack cannot be skipped silently.
//
// Types only, plus pure helpers: nothing here touches an engine.
import type { Row, Statement } from './protocol.ts';

/**
 * One read-only statement run on both engines. Mutation counters must all be
 * zero, so a parity case cannot change either graph.
 */
export interface ParityCase extends Statement {
  /**
   * `exact` (the default): rows must come back in the same order, as ranked
   * results do. `any`: rows are compared as a sorted multiset.
   */
  order?: 'exact' | 'any';
  /**
   * Names a row in difference reports, so a changed property reads as
   * "CAN_FOLLOW transition-M101-M102: properties.score". Rows that share a
   * key are compared as a multiset within that key.
   */
  key?: (row: Row) => string;
  /** Applied to every row from both engines before comparison. */
  normalize?: (row: Row) => Row;
}

/** IDs and shapes taken from the loaded WASM graph, so the query pack can choose its parameters. */
export interface ParitySample {
  /** State IDs, sorted. */
  states: string[];
  /** Moves sorted by ID, with their boundary states (`null` if a boundary is missing). */
  moves: {
    id: string;
    counts: number;
    level_rank: number;
    styles: string[];
    entry: string | null;
    exit: string | null;
  }[];
  /** CAN_FOLLOW relationships sorted by ID. */
  pairs: { id: string; from: string; to: string }[];
}

export type ParityCaseSource = (sample: ParitySample) => ParityCase[];

/** The export verify:store reads from `src/graph/queries.ts`. */
export const QUERY_PACK_PARITY_EXPORT = 'parityCases';

const asText = (value: unknown) => (value === null || value === undefined ? '(none)' : String(value));

/** Turn a `[[key, type], ...]` list into an object, so key order from the engine does not matter. */
const pairsToObject = (value: unknown): unknown =>
  Array.isArray(value) && value.every((p) => Array.isArray(p) && p.length === 2 && typeof p[0] === 'string')
    ? Object.fromEntries(value as [string, unknown][])
    : value;

const normalizeTypes = (row: Row): Row => ({ ...row, types: pairsToObject(row.types) });

/**
 * Structural cases: every node with its labels, properties and property
 * types, and every relationship with its type, endpoints, properties and
 * property types. Engine-internal numeric and element IDs are not compared;
 * they are not part of the graph contract and differ between engines.
 */
export const STRUCTURAL_CASES: ParityCase[] = [
  {
    id: 'structure-nodes',
    statement:
      'MATCH (n) RETURN n.id AS id, labels(n) AS labels, properties(n) AS properties, ' +
      '[k IN keys(n) | [k, valueType(n[k])]] AS types',
    params: null,
    order: 'any',
    key: (row) => `node ${Array.isArray(row.labels) ? row.labels.join(':') : asText(row.labels)} ${asText(row.id)}`,
    normalize: normalizeTypes,
  },
  {
    id: 'structure-relationships',
    statement:
      'MATCH (a)-[r]->(b) RETURN type(r) AS type, r.id AS id, a.id AS source, labels(a) AS source_labels, ' +
      'b.id AS target, labels(b) AS target_labels, properties(r) AS properties, ' +
      '[k IN keys(r) | [k, valueType(r[k])]] AS types',
    params: null,
    order: 'any',
    // Keyed by the relationship's own ID where it has one, so a moved endpoint
    // shows as a changed source or target rather than a missing edge.
    key: (row) =>
      row.id === null || row.id === undefined
        ? `${asText(row.type)} ${asText(row.source)}->${asText(row.target)}`
        : `${asText(row.type)} ${asText(row.id)}`,
    normalize: normalizeTypes,
  },
];

/** Per-move cases that bind a parameter, so parameter handling is compared too. */
export function neighbourCases(sample: ParitySample): ParityCase[] {
  return sample.moves.map((m) => ({
    id: `structure-neighbours-${m.id}`,
    statement:
      'MATCH (m:Move {id: $id}) OPTIONAL MATCH (m)-[t:CAN_FOLLOW]->(b:Move) ' +
      'RETURN m.id AS move, t.id AS pair, b.id AS next, t.score AS score ORDER BY pair',
    params: { id: m.id },
    order: 'exact',
  }));
}
