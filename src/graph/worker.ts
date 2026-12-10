/// <reference lib="webworker" />
// Dedicated module worker that owns the Relate WASM engine (R8.1, plan §5).
//
// - The engine files are served unchanged from public/relate/ and imported by
//   URL at runtime, so Vite never bundles or rewrites the glue.
// - The store is in memory (`new RelateDb()`). The browser cannot open `.rl`
//   files, and the MVP does not use OPFS.
// - Each worker loads exactly one plan. To reload, the page discards this
//   worker and starts a fresh one.
import type * as RelateModule from '@relate/relate-wasm';
import type * as TrapModule from '@relate/relate-wasm/trap.js';
import { execute, loadPlan, type RelateDbLike } from './engine.ts';
import { GraphError } from './errors.ts';
import type { WireError, WorkerRequest, WorkerResponse } from './protocol.ts';

const scope = self as unknown as DedicatedWorkerGlobalScope;

// BASE_URL is "/" locally and "/<repo>/" on GitHub Pages.
const engineUrl = (file: string): string =>
  new URL(`${import.meta.env.BASE_URL}relate/${file}`, scope.location.href).href;

interface Engine {
  RelateDb: typeof RelateModule.RelateDb;
  isWasmTrap: typeof TrapModule.isWasmTrap;
}

// Start loading immediately, but assign onmessage first so no message is lost.
const ready: Promise<Engine> = (async () => {
  const relate = (await import(/* @vite-ignore */ engineUrl('relate.js'))) as typeof RelateModule;
  const trap = (await import(/* @vite-ignore */ engineUrl('trap.js'))) as typeof TrapModule;
  await relate.default({ module_or_path: engineUrl('relate_bg.wasm') });
  return { RelateDb: relate.RelateDb, isWasmTrap: trap.isWasmTrap };
})();
// The failure is reported per request below; avoid an unhandled rejection.
ready.catch(() => undefined);

let db: RelateDbLike | null = null;
let loadStarted = false;
let trapped = false;

const post = (response: WorkerResponse) => scope.postMessage(response);

function toWire(err: unknown, engine: Engine | null): WireError {
  if (err instanceof GraphError) return err.toWire();
  const message = err instanceof Error ? err.message : String(err);
  if (engine?.isWasmTrap(err)) {
    trapped = true;
    return { kind: 'trap', message };
  }
  return { kind: engine ? 'worker' : 'init', message };
}

function handle(engine: Engine, request: WorkerRequest): WorkerResponse {
  if (trapped) {
    throw new GraphError('trap', 'The engine trapped earlier and cannot be used again');
  }
  if (request.type === 'load') {
    if (loadStarted) {
      throw new GraphError('protocol', 'This worker already loaded a plan; start a fresh worker');
    }
    loadStarted = true;
    const store = new engine.RelateDb();
    try {
      const report = loadPlan(store, request.plan);
      db = store;
      return { requestId: request.requestId, type: 'loaded', report };
    } catch (err) {
      try {
        store.free();
      } catch {
        // Ignore cleanup errors if the WASM instance trapped.
      }
      throw err;
    }
  }
  if (db === null) {
    throw new GraphError('protocol', 'Query sent before the graph finished loading', request.query.id);
  }
  // `execute` throws on a set `error`; the client checks the envelope again.
  const envelope = execute(db, request.query);
  return { requestId: request.requestId, type: 'result', statementId: request.query.id, envelope };
}

scope.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  let engine: Engine | null = null;
  try {
    engine = await ready;
    post(handle(engine, request));
  } catch (err) {
    post({ requestId: request.requestId, type: 'failed', error: toWire(err, engine) });
  }
};
