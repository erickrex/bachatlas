// Run an async read whenever its inputs change, ignoring results that arrive
// after the inputs moved on.
//
// The result is tied to the inputs it was read for: on the render where the
// inputs change, before the effect starts the new read, the hook already
// returns `loading` rather than the previous inputs' result.
import { useEffect, useState } from 'preact/hooks';
import { describeError } from './describe.ts';

export type Load<T> = { status: 'loading' } | { status: 'ready'; value: T } | { status: 'failed'; message: string };

const LOADING = { status: 'loading' } as const;

const sameInputs = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

export function useLoad<T>(inputs: readonly unknown[], load: () => Promise<T>): Load<T> {
  const [state, setState] = useState<{ inputs: readonly unknown[]; load: Load<T> }>({ inputs, load: LOADING });
  useEffect(() => {
    let current = true;
    setState({ inputs, load: LOADING });
    load().then(
      (value) => {
        if (current) setState({ inputs, load: { status: 'ready', value } });
      },
      (err: unknown) => {
        if (current) setState({ inputs, load: { status: 'failed', message: describeError(err) } });
      },
    );
    return () => {
      current = false;
    };
  }, inputs);
  return sameInputs(state.inputs, inputs) ? state.load : LOADING;
}
