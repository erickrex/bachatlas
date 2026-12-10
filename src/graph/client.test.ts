import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GraphClient, type WorkerEvents, type WorkerHandle } from './client';
import { GraphError } from './errors';
import type { Envelope, LoadPlan, LoadReport, Statement, WorkerRequest } from './protocol';

// A stand-in for the browser Worker: records what the client posts and lets the
// test reply, fail or stay silent.
class FakeWorker implements WorkerHandle {
  readonly posted: WorkerRequest[] = [];
  terminated = false;
  constructor(readonly events: WorkerEvents) {}
  post(request: WorkerRequest): void {
    this.posted.push(request);
  }
  terminate(): void {
    this.terminated = true;
  }
  last(): WorkerRequest {
    const request = this.posted.at(-1);
    if (!request) throw new Error('nothing posted');
    return request;
  }
  reply(response: unknown): void {
    this.events.message(response);
  }
}

const PLAN: LoadPlan = {
  label: 'Test fixture',
  statements: [{ id: 'load', statement: 'CREATE (:FixtureNode)', params: null }],
  checks: [],
};
const REPORT: LoadReport = { label: 'Test fixture', engineVersion: '1.4.0', statementsRun: 1, checksPassed: 1 };
const QUERY: Statement = { id: 'q', statement: 'MATCH (n) RETURN n.id AS id', params: { from: 'x' } };
const okEnvelope = (rows: Envelope['rows']): Envelope => ({ columns: ['id'], rows, stats: {}, error: null });

const LOAD_DEADLINE = 1_000;
const QUERY_DEADLINE = 100;

function setup() {
  const workers: FakeWorker[] = [];
  const client = new GraphClient({
    createWorker: (events) => {
      const worker = new FakeWorker(events);
      workers.push(worker);
      return worker;
    },
    loadDeadlineMs: LOAD_DEADLINE,
    queryDeadlineMs: QUERY_DEADLINE,
  });
  const current = () => {
    const worker = workers.at(-1);
    if (!worker) throw new Error('no worker');
    return worker;
  };
  const ready = async () => {
    const started = client.start(PLAN);
    current().reply({ requestId: current().last().requestId, type: 'loaded', report: REPORT });
    await started;
  };
  return { client, workers, current, ready };
}

describe('GraphClient load', () => {
  it('reports ready only after the worker confirms the load', async () => {
    const { client, current } = setup();
    const started = client.start(PLAN);
    expect(client.state.status).toBe('loading');
    expect(current().last()).toMatchObject({ type: 'load', plan: PLAN });
    current().reply({ requestId: current().last().requestId, type: 'loaded', report: REPORT });
    await expect(started).resolves.toEqual(REPORT);
    expect(client.state).toEqual({ status: 'ready', report: REPORT });
  });

  it('discards the worker when a load statement fails', async () => {
    const { client, current } = setup();
    const started = client.start(PLAN);
    current().reply({
      requestId: current().last().requestId,
      type: 'failed',
      error: { kind: 'engine', message: 'syntax error', statementId: 'load' },
    });
    await expect(started).rejects.toMatchObject({ kind: 'engine', statementId: 'load' });
    expect(current().terminated).toBe(true);
    expect(client.state.status).toBe('failed');
  });

  it('discards the worker when the worker script errors', async () => {
    const { client, current } = setup();
    const started = client.start(PLAN);
    current().events.error('Failed to fetch relate.js');
    await expect(started).rejects.toMatchObject({ kind: 'worker', message: 'Failed to fetch relate.js' });
    expect(current().terminated).toBe(true);
    expect(client.state.status).toBe('failed');
  });

  it('refuses queries before the graph is ready, without posting', async () => {
    const { client, current } = setup();
    void client.start(PLAN).catch(() => undefined);
    await expect(client.query(QUERY)).rejects.toMatchObject({ kind: 'protocol' });
    expect(current().posted).toHaveLength(1);
    client.dispose();
  });
});

describe('GraphClient error envelopes (R8.2)', () => {
  it('rejects a result whose envelope has a non-null error, and keeps the worker', async () => {
    const { client, current, ready } = setup();
    await ready();
    const pending = client.query(QUERY);
    current().reply({
      requestId: current().last().requestId,
      type: 'result',
      statementId: 'q',
      envelope: { columns: [], rows: [], stats: {}, error: 'semantic error: ParameterMissing' },
    });
    const error = await pending.catch((err: unknown) => err);
    expect(error).toBeInstanceOf(GraphError);
    expect(error).toMatchObject({ kind: 'engine', message: 'semantic error: ParameterMissing', statementId: 'q' });
    expect(current().terminated).toBe(false);
    expect(client.state.status).toBe('ready');
  });

  it('treats an envelope without an error field as a failure, not a success', async () => {
    const { client, current, ready } = setup();
    await ready();
    const pending = client.query(QUERY);
    current().reply({
      requestId: current().last().requestId,
      type: 'result',
      statementId: 'q',
      envelope: { columns: ['id'], rows: [{ id: 'a' }], stats: {} },
    });
    await expect(pending).rejects.toMatchObject({ kind: 'protocol' });
    expect(current().terminated).toBe(true);
    expect(client.state.status).toBe('failed');
  });

  it('rejects an engine failure reported by the worker and keeps the worker', async () => {
    const { client, current, ready } = setup();
    await ready();
    const pending = client.query(QUERY);
    current().reply({
      requestId: current().last().requestId,
      type: 'failed',
      error: { kind: 'engine', message: 'syntax error', statementId: 'q' },
    });
    await expect(pending).rejects.toMatchObject({ kind: 'engine' });
    expect(current().terminated).toBe(false);
  });

  it('discards the worker after a trap', async () => {
    const { client, current, ready } = setup();
    await ready();
    const pending = client.query(QUERY);
    current().reply({
      requestId: current().last().requestId,
      type: 'failed',
      error: { kind: 'trap', message: 'unreachable' },
    });
    await expect(pending).rejects.toMatchObject({ kind: 'trap' });
    expect(current().terminated).toBe(true);
    expect(client.state.status).toBe('failed');
  });

  it('returns rows, statement and parameters for a successful envelope', async () => {
    const { client, current, ready } = setup();
    await ready();
    const pending = client.query(QUERY);
    current().reply({
      requestId: current().last().requestId,
      type: 'result',
      statementId: 'q',
      envelope: okEnvelope([{ id: 'a' }]),
    });
    await expect(pending).resolves.toEqual({
      id: 'q',
      statement: QUERY.statement,
      params: QUERY.params,
      columns: ['id'],
      rows: [{ id: 'a' }],
    });
  });
});

describe('GraphClient deadlines and restart (R8.3)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('fails the load and discards the worker when the load deadline passes', async () => {
    const { client, current } = setup();
    const started = client.start(PLAN);
    const outcome = started.catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(LOAD_DEADLINE - 1);
    expect(client.state.status).toBe('loading');
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toMatchObject({ kind: 'deadline' });
    expect(current().terminated).toBe(true);
    expect(client.state.status).toBe('failed');
  });

  it('discards a silent worker after the query deadline, then restarts in a fresh worker', async () => {
    const { client, workers, current, ready } = setup();
    await ready();
    const first = current();

    const outcome = client.query(QUERY).catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(QUERY_DEADLINE);
    expect(await outcome).toMatchObject({ kind: 'deadline', statementId: 'q' });
    expect(first.terminated).toBe(true);
    expect(client.state.status).toBe('failed');

    const restarted = client.restart();
    expect(workers).toHaveLength(2);
    const second = current();
    expect(second).not.toBe(first);
    expect(second.last()).toMatchObject({ type: 'load', plan: PLAN });

    // A late answer from the discarded worker must not reach the new one.
    first.reply({ requestId: second.last().requestId, type: 'loaded', report: { ...REPORT, label: 'stale' } });
    expect(client.state.status).toBe('loading');

    second.reply({ requestId: second.last().requestId, type: 'loaded', report: REPORT });
    await expect(restarted).resolves.toEqual(REPORT);
    expect(client.state.status).toBe('ready');
    expect(client.workersStarted).toBe(2);

    const pending = client.query(QUERY);
    second.reply({ requestId: second.last().requestId, type: 'result', statementId: 'q', envelope: okEnvelope([]) });
    await expect(pending).resolves.toMatchObject({ id: 'q', rows: [] });
  });

  it('cannot restart before a first start', async () => {
    const { client } = setup();
    await expect(client.restart()).rejects.toMatchObject({ kind: 'protocol' });
  });
});
