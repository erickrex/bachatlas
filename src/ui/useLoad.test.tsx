// @vitest-environment happy-dom
// useLoad never shows the result read for earlier inputs (found by the
// browser smoke test: selecting another step briefly showed the previous
// step's replacement state).
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { type Load, useLoad } from './useLoad';

let root: HTMLElement;
beforeEach(() => {
  root = document.createElement('div');
  document.body.append(root);
});
afterEach(() => {
  render(null, root);
  root.remove();
});

/** Resolve a pending read and let its `then` run inside act. */
const answer = (resolve: (v: string) => void, value: string) =>
  act(async () => {
    resolve(value);
    await Promise.resolve();
  });

const describeLoad = (l: Load<string>) => (l.status === 'ready' ? `ready:${l.value}` : l.status);

it('returns loading, never the previous result, on the render where the inputs change', async () => {
  const seen: string[] = [];
  const pending = new Map<number, (v: string) => void>();
  function Probe({ n }: { n: number }) {
    const load = useLoad([n], () => new Promise<string>((resolve) => pending.set(n, resolve)));
    seen.push(`${n}:${describeLoad(load)}`);
    return null;
  }

  await act(() => render(<Probe n={1} />, root));
  await answer(pending.get(1)!, 'one');
  expect(seen.at(-1)).toBe('1:ready:one');

  seen.length = 0;
  await act(() => render(<Probe n={2} />, root));
  expect(seen).not.toContain('2:ready:one');
  expect(seen[0]).toBe('2:loading');

  // A late answer for the old inputs is ignored.
  await answer(pending.get(1)!, 'late');
  expect(seen.at(-1)).toBe('2:loading');
  await answer(pending.get(2)!, 'two');
  expect(seen.at(-1)).toBe('2:ready:two');
});
