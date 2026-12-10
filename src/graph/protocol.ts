// Messages between the page (client.ts) and the Relate worker (worker.ts).
// Everything here must survive structured cloning, so it is plain data.

export type Params = Record<string, unknown>;
export type Row = Record<string, unknown>;

/** One Cypher statement with an ID, so results and failures name their source (plan §8). */
export interface Statement {
  id: string;
  statement: string;
  params: Params | null;
}

/** A verification query and the exact rows it must return before the app appears (R8.3). */
export interface Check extends Statement {
  expectRows: Row[];
}

/** Everything a fresh worker runs before it reports ready. */
export interface LoadPlan {
  /** Human-readable name of the data being loaded, shown in the UI. */
  label: string;
  statements: Statement[];
  checks: Check[];
}

/** The Relate wire envelope returned by `RelateDb.execute()` (as JSON text). */
export interface Envelope {
  columns: string[];
  rows: Row[];
  stats: Record<string, number>;
  /** `null` on success. A call that does not throw can still set this. */
  error: string | null;
}

export interface LoadReport {
  label: string;
  engineVersion: string;
  statementsRun: number;
  checksPassed: number;
}

/** A successful query, with the exact statement and bound parameters that produced it (R4.2). */
export interface QueryResult {
  id: string;
  statement: string;
  params: Params | null;
  columns: string[];
  rows: Row[];
}

export type GraphErrorKind =
  /** The envelope's `error` field was set. The engine is still usable. */
  | 'engine'
  /** The WASM instance trapped. It cannot be used again. */
  | 'trap'
  /** A verification query returned unexpected rows. */
  | 'verification'
  /** The engine files could not be loaded or instantiated. */
  | 'init'
  /** The worker did not answer before the response deadline. */
  | 'deadline'
  /** The worker script failed, or the worker was discarded. */
  | 'worker'
  /** A malformed or out-of-order message. */
  | 'protocol';

export interface WireError {
  kind: GraphErrorKind;
  message: string;
  statementId?: string;
}

export type WorkerRequest =
  | { requestId: number; type: 'load'; plan: LoadPlan }
  | { requestId: number; type: 'query'; query: Statement };

export type WorkerResponse =
  | { requestId: number; type: 'loaded'; report: LoadReport }
  | { requestId: number; type: 'result'; statementId: string; envelope: Envelope }
  | { requestId: number; type: 'failed'; error: WireError };
