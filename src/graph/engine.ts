// Load and query logic that runs inside the worker. It depends only on the
// `execute()` method of a RelateDb, so tests run it against the real WASM
// engine in Node.
import { parseEnvelope } from './envelope.ts';
import { GraphError } from './errors.ts';
import type { Envelope, LoadPlan, LoadReport, QueryResult, Row, Statement } from './protocol.ts';

/** Both Relate packages are pinned to this version (R7.3). */
export const RELATE_VERSION = '1.4.0';

export interface RelateDbLike {
  execute(query: string, paramsJson?: string | null): string;
}

export const VERSION_CHECK: Statement = {
  id: 'engine-version',
  statement:
    "CALL dbms.components() YIELD name, versions WHERE name = 'Relate' RETURN versions[0] AS version",
  params: null,
};

/** Run one statement and check its envelope. Throws GraphError on a set `error`. */
export function execute(db: RelateDbLike, statement: Statement): Envelope {
  const params = statement.params === null ? null : JSON.stringify(statement.params);
  return parseEnvelope(db.execute(statement.statement, params), statement.id);
}

// Rows are compared by value with sorted keys, so column order does not matter.
const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => byCodeUnit(a, b))
        .map(([k, v]) => [k, canonical(v)]),
    );
  }
  return value;
}

export function sameRows(actual: Row[], expected: Row[]): boolean {
  return JSON.stringify(canonical(actual)) === JSON.stringify(canonical(expected));
}

/**
 * Load a plan into an empty in-memory store. Stops at the first failure.
 * The browser has no multi-statement transaction, so a failure leaves a
 * partial graph; the caller must discard the worker (plan §5.1).
 */
export function loadPlan(db: RelateDbLike, plan: LoadPlan): LoadReport {
  const version = execute(db, VERSION_CHECK);
  const engineVersion = version.rows[0]?.version;
  if (version.rows.length !== 1 || engineVersion !== RELATE_VERSION) {
    throw new GraphError(
      'verification',
      `Expected Relate ${RELATE_VERSION}, the engine reports ${JSON.stringify(engineVersion)}`,
      VERSION_CHECK.id,
    );
  }
  for (const statement of plan.statements) {
    execute(db, statement);
  }
  for (const check of plan.checks) {
    const envelope = execute(db, check);
    if (!sameRows(envelope.rows, check.expectRows)) {
      throw new GraphError(
        'verification',
        `Check ${check.id} returned ${JSON.stringify(envelope.rows)}, expected ${JSON.stringify(check.expectRows)}`,
        check.id,
      );
    }
  }
  return {
    label: plan.label,
    engineVersion,
    statementsRun: plan.statements.length,
    checksPassed: plan.checks.length + 1,
  };
}

export function toQueryResult(statement: Statement, envelope: Envelope): QueryResult {
  return {
    id: statement.id,
    statement: statement.statement,
    params: statement.params,
    columns: envelope.columns,
    rows: envelope.rows,
  };
}
