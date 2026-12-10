import type { WorkerFactory } from './client.ts';

/** Start the Relate engine in a dedicated module worker (R8.1). */
export const createRelateWorker: WorkerFactory = (events) => {
  // Vite detects this exact `new Worker(new URL(...), { type: 'module' })` form
  // and builds worker.ts as a separate ES module chunk.
  const worker = new Worker(new URL('./worker.ts', import.meta.url), {
    type: 'module',
    name: 'bachatlas-relate',
  });
  worker.onmessage = (event: MessageEvent<unknown>) => events.message(event.data);
  worker.onerror = (event: ErrorEvent) => {
    event.preventDefault();
    events.error(event.message || 'The graph worker failed to start');
  };
  worker.onmessageerror = () => events.error('A graph worker message could not be decoded');
  return {
    post: (request) => worker.postMessage(request),
    terminate: () => worker.terminate(),
  };
};
