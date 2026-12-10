// Page-side client for the Relate worker (R8.2, R8.3, plan §5.1, §17).
//
// - Every request has a response deadline. Relate has no statement timeout,
//   so a missed deadline terminates the worker, which is the only way to stop
//   a runaway statement.
// - A load runs in a fresh worker. The client reports ready only after every
//   load statement and verification query succeeded. Any load failure discards
//   the worker so a partially loaded graph is never exposed.
// - Every query envelope is checked for a non-null `error`. An engine error
//   leaves the worker usable; a trap, deadline, worker error or malformed
//   message discards it. `restart()` loads the same plan into a new worker.
import { toQueryResult } from './engine.ts';
import { checkEnvelope } from './envelope.ts';
import { GraphError } from './errors.ts';
import type {
  GraphErrorKind,
  LoadPlan,
  LoadReport,
  QueryResult,
  Statement,
  WireError,
  WorkerRequest,
  WorkerResponse,
} from './protocol.ts';

/** Covers fetching and compiling the 7 MB engine on a slow phone connection. */
export const LOAD_DEADLINE_MS = 45_000;
/** A query-pack statement on the MVP catalog takes milliseconds. */
export const QUERY_DEADLINE_MS = 5_000;

export interface WorkerHandle {
  post(request: WorkerRequest): void;
  terminate(): void;
}

export interface WorkerEvents {
  message(data: unknown): void;
  error(message: string): void;
}

export type WorkerFactory = (events: WorkerEvents) => WorkerHandle;

export type ClientState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; report: LoadReport }
  | { status: 'failed'; error: GraphError };

export interface GraphClientOptions {
  createWorker: WorkerFactory;
  loadDeadlineMs?: number;
  queryDeadlineMs?: number;
  onStateChange?: (state: ClientState) => void;
}

type RequestBody =
  | { type: 'load'; plan: LoadPlan }
  | { type: 'query'; query: Statement };

interface Pending {
  timer: ReturnType<typeof setTimeout>;
  resolve(response: WorkerResponse): void;
  reject(error: GraphError): void;
}

const ERROR_KINDS: ReadonlySet<string> = new Set<GraphErrorKind>([
  'engine',
  'trap',
  'verification',
  'init',
  'deadline',
  'worker',
  'protocol',
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function isWireError(value: unknown): value is WireError {
  return isRecord(value) && typeof value.kind === 'string' && ERROR_KINDS.has(value.kind) &&
    typeof value.message === 'string';
}

function isLoadReport(value: unknown): value is LoadReport {
  return isRecord(value) && typeof value.label === 'string' &&
    typeof value.engineVersion === 'string' && typeof value.statementsRun === 'number' &&
    typeof value.checksPassed === 'number';
}

const asGraphError = (err: unknown): GraphError =>
  err instanceof GraphError ? err : new GraphError('worker', err instanceof Error ? err.message : String(err));

export class GraphClient {
  readonly #createWorker: WorkerFactory;
  readonly #loadDeadlineMs: number;
  readonly #queryDeadlineMs: number;
  readonly #onStateChange: ((state: ClientState) => void) | undefined;

  #worker: WorkerHandle | null = null;
  /** Increments whenever a worker is discarded, so late messages from it are ignored. */
  #generation = 0;
  #nextRequestId = 1;
  #pending = new Map<number, Pending>();
  #plan: LoadPlan | null = null;
  #state: ClientState = { status: 'idle' };
  #workersStarted = 0;

  constructor(options: GraphClientOptions) {
    this.#createWorker = options.createWorker;
    this.#loadDeadlineMs = options.loadDeadlineMs ?? LOAD_DEADLINE_MS;
    this.#queryDeadlineMs = options.queryDeadlineMs ?? QUERY_DEADLINE_MS;
    this.#onStateChange = options.onStateChange;
  }

  get state(): ClientState {
    return this.#state;
  }

  /** How many workers this client has created. */
  get workersStarted(): number {
    return this.#workersStarted;
  }

  /** Load `plan` into a fresh worker. Resolves only after every statement and check passed. */
  async start(plan: LoadPlan): Promise<LoadReport> {
    this.#plan = plan;
    this.#discard(new GraphError('worker', 'The worker was replaced by a fresh one'));
    this.#setState({ status: 'loading' });
    const generation = this.#spawn();
    try {
      const response = await this.#request(generation, { type: 'load', plan }, this.#loadDeadlineMs);
      if (response.type !== 'loaded' || !isLoadReport(response.report)) {
        throw new GraphError('protocol', `Expected a load report, received ${response.type}`);
      }
      if (generation === this.#generation) {
        this.#setState({ status: 'ready', report: response.report });
      }
      return response.report;
    } catch (err) {
      const error = asGraphError(err);
      if (generation === this.#generation) this.#fail(error);
      throw error;
    }
  }

  /** Discard the current worker and load the last plan into a new one. */
  restart(): Promise<LoadReport> {
    if (this.#plan === null) {
      return Promise.reject(new GraphError('protocol', 'Nothing to restart: start() was never called'));
    }
    return this.start(this.#plan);
  }

  async query(statement: Statement): Promise<QueryResult> {
    if (this.#state.status !== 'ready' || this.#worker === null) {
      throw new GraphError('protocol', 'The graph is not ready', statement.id);
    }
    const generation = this.#generation;
    try {
      const response = await this.#request(generation, { type: 'query', query: statement }, this.#queryDeadlineMs);
      if (response.type !== 'result' || response.statementId !== statement.id) {
        throw new GraphError('protocol', `Expected the result of ${statement.id}`, statement.id);
      }
      // R8.2: check the envelope's `error` field, even though the worker checked it too.
      return toQueryResult(statement, checkEnvelope(response.envelope, statement.id));
    } catch (err) {
      const error = asGraphError(err);
      // An engine error leaves the engine usable. Anything else may not.
      if (error.kind !== 'engine' && generation === this.#generation) this.#fail(error);
      throw error;
    }
  }

  dispose(): void {
    this.#discard(new GraphError('worker', 'The graph client was disposed'));
    this.#setState({ status: 'idle' });
  }

  #setState(state: ClientState): void {
    this.#state = state;
    this.#onStateChange?.(state);
  }

  #spawn(): number {
    const generation = this.#generation;
    this.#worker = this.#createWorker({
      message: (data) => {
        if (generation === this.#generation) this.#receive(data);
      },
      error: (message) => {
        if (generation === this.#generation) this.#fail(new GraphError('worker', message));
      },
    });
    this.#workersStarted += 1;
    return generation;
  }

  #request(generation: number, body: RequestBody, deadlineMs: number): Promise<WorkerResponse> {
    const worker = this.#worker;
    if (worker === null || generation !== this.#generation) {
      return Promise.reject(new GraphError('worker', 'The worker was discarded'));
    }
    const requestId = this.#nextRequestId++;
    const statementId = body.type === 'query' ? body.query.id : undefined;
    return new Promise<WorkerResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(requestId);
        reject(new GraphError('deadline', `The graph worker did not respond within ${deadlineMs} ms`, statementId));
      }, deadlineMs);
      this.#pending.set(requestId, { timer, resolve, reject });
      try {
        worker.post({ requestId, ...body } as WorkerRequest);
      } catch (err) {
        clearTimeout(timer);
        this.#pending.delete(requestId);
        reject(new GraphError('protocol', `Could not send ${body.type} to the worker: ${asGraphError(err).message}`, statementId));
      }
    });
  }

  #receive(data: unknown): void {
    if (!isRecord(data) || typeof data.requestId !== 'number' || typeof data.type !== 'string') {
      this.#fail(new GraphError('protocol', 'The graph worker sent a malformed message'));
      return;
    }
    const pending = this.#pending.get(data.requestId);
    if (pending === undefined) return; // Already timed out.
    clearTimeout(pending.timer);
    this.#pending.delete(data.requestId);
    if (data.type === 'failed') {
      pending.reject(
        isWireError(data.error)
          ? GraphError.fromWire(data.error)
          : new GraphError('protocol', 'The graph worker sent a malformed failure'),
      );
      return;
    }
    pending.resolve(data as unknown as WorkerResponse);
  }

  #fail(error: GraphError): void {
    this.#discard(error);
    this.#setState({ status: 'failed', error });
  }

  #discard(reason: GraphError): void {
    this.#generation += 1;
    this.#worker?.terminate();
    this.#worker = null;
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(reason);
    }
    this.#pending.clear();
  }
}
