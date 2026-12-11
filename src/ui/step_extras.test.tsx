// @vitest-environment happy-dom
// Component tests for the step detail area: move panel, position diagrams,
// explanation and replacement (R3.3, R4.1–R4.3, R9.1–R9.3).
//
// The graph is the synthetic browser fixture (tests/fixtures/browser/graph.json,
// placeholder reviewer), loaded into the real WASM engine in memory. Queries
// run in-process instead of in a worker; everything else is the page's code.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { initSync, RelateDb } from '@relate/relate-wasm';
import { render } from 'preact';
import { useState } from 'preact/hooks';
import { act } from 'preact/test-utils';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SongMap } from '../catalog/schema';
import { execute, loadPlan, toQueryResult } from '../graph/engine';
import type { LoadPlan } from '../graph/protocol';
import { type PackStatement, QUERIES } from '../graph/queries';
import { planRoutine, type QueryRunner } from '../planner/plan';
import { replacementCandidates } from '../planner/replace';
import type { Routine } from '../planner/routine';
import { type CatalogFacts, catalogFacts, validateRoutine } from '../planner/validate';
import type { RoutineEdit } from './ReplacePanel';
import { RoutineView } from './RoutineView';

// happy-dom gives import.meta.url an http scheme; vitest runs from the repository root.
const repo = process.cwd();
const graphJson = JSON.parse(readFileSync(join(repo, 'tests/fixtures/browser/graph.json'), 'utf-8')) as { load: LoadPlan; catalog_hash: string };

let db: RelateDb;
let facts: CatalogFacts;
const log: PackStatement[] = [];
const run: QueryRunner = async (s) => {
  log.push(s);
  return toQueryResult(s, execute(db, s));
};

beforeAll(() => {
  initSync({ module: readFileSync(join(repo, 'node_modules/@relate/relate-wasm/relate_bg.wasm')) });
  db = new RelateDb();
  loadPlan(db, graphJson.load);
  facts = catalogFacts(graphJson);
});
afterAll(() => db.free());

let root: HTMLElement;
beforeEach(() => {
  root = document.createElement('div');
  document.body.append(root);
  log.length = 0;
});
afterEach(() => {
  render(null, root);
  root.remove();
});

const $ = <T extends Element = HTMLElement>(selector: string, from: ParentNode = root) => {
  const el = from.querySelector<T>(selector);
  if (!el) throw new Error(`No ${selector}`);
  return el;
};
const $$ = <T extends Element = HTMLElement>(selector: string, from: ParentNode = root) => [...from.querySelectorAll<T>(selector)];
const text = (selector: string, from: ParentNode = root) => $(selector, from).textContent?.replace(/\s+/g, ' ').trim() ?? '';

async function waitFor(check: () => boolean, what: string) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** Eight blocks with uneven beats, two four-block sections, phrase ends at 3 and 7. */
function song(): SongMap {
  const beats: number[] = [];
  let t = 0.5;
  for (let i = 0; i < 8 * 8 + 1; i++) {
    beats.push(Math.round(t * 1000) / 1000);
    t += 0.45 + (i % 4) * 0.02;
  }
  return {
    id: 'synthetic-song',
    title: 'Synthetic song',
    artist: 'Nobody (synthetic)',
    licence: 'Placeholder licence (synthetic)',
    source_url: 'https://example.org/track',
    audio: { path: 'audio/synthetic.mp3', sha256: '0'.repeat(64) },
    excerpt: { source_sha256: '1'.repeat(64), start_s: 0, end_s: 60 },
    rights: { status: 'documented', record: 'docs/media-rights.md#synthetic' },
    labelling: { status: 'pending', method: 'automated_draft', labeller: null, labelled_at: null, notes: null },
    beats_s: beats,
    blocks: Array.from({ length: 8 }, (_, i) => ({ index: i, start_s: beats[i * 8]!, end_s: beats[i * 8 + 8]! })),
    sections: [
      { id: 'sec-1', kind: 'derecho', start_block: 0, end_block: 4 },
      { id: 'sec-2', kind: 'majao', start_block: 4, end_block: 8 },
    ],
    phrase_end_blocks: [3, 7],
  };
}
const SONG = song();

async function plan(start_state: string, blocks: number, seed = 7, max_level: 0 | 1 = 0): Promise<Routine> {
  const result = await planRoutine(
    { run, song: SONG, catalog_hash: graphJson.catalog_hash },
    { song_id: SONG.id, blocks, max_level, style: 'moderna', start_state, exclude: [], seed },
  );
  if (!result.ok) throw new Error(result.failure.message);
  expect(validateRoutine(result.routine, facts, SONG)).toEqual({ ok: true });
  return result.routine;
}

const moveTitle = (id: string) => facts.moves.get(id)?.title ?? id;
const stateTitles: Record<string, string> = {
  S_SYNTH_OPEN: 'Synthetic open hold (synthetic fixture)',
  S_SYNTH_CLOSED: 'Synthetic closed hold (synthetic fixture)',
};
const stateTitle = (id: string) => stateTitles[id] ?? id;

/** The page's routine handling: validate before showing a replaced routine. */
function Harness({ initial, onShown }: { initial: Routine; onShown?: (r: Routine) => void }) {
  const [shown, setShown] = useState<{ routine: Routine; edits: RoutineEdit[] }>({ routine: initial, edits: [] });
  const onReplace = (previous: Routine, next: Routine, edit: RoutineEdit) => {
    if (previous !== shown.routine) return 'stale';
    const verdict = validateRoutine(next, facts, SONG);
    if (!verdict.ok) return verdict.violations.map((v) => v.message).join('; ');
    setShown({ routine: next, edits: [...shown.edits, edit] });
    onShown?.(next);
    return null;
  };
  return (
    <RoutineView
      routine={shown.routine}
      song={SONG}
      audioUrl="/audio/synthetic.mp3"
      moveTitle={moveTitle}
      stateTitle={stateTitle}
      graph={{ run, facts, onReplace }}
      edits={shown.edits}
    />
  );
}

async function mount(routine: Routine, onShown?: (r: Routine) => void) {
  await act(() => render(<Harness initial={routine} onShown={onShown} />, root));
}

async function selectPractice(index: number) {
  await act(() => $(`.step[data-step="${index}"]`).click());
  await waitFor(() => $('.detail').getAttribute('data-step') === String(index), `step ${index}`);
  await waitFor(
    () => root.querySelector('.cue-card') !== null && root.querySelector('.replace[data-state="loading"]') === null,
    'practice cues and swap',
  );
}

const loggedOf = (id: string) => log.filter((s) => s.id === id);

// ---------------------------------------------------------------------------

describe('step detail and connection queries', () => {
  it('shows lead/follow cues, incoming/outgoing bridge cues, and collapsed Relate query trace with provenance for a middle step', async () => {
    const routine = await plan('S_SYNTH_OPEN', 4);
    await mount(routine);
    await selectPractice(1);
    const [prev, cur, next] = [routine.steps[0]!, routine.steps[1]!, routine.steps[2]!];

    expect(text('.move-lead-cue')).toBe('Synthetic lead cue (fixture, not reviewed).');
    expect(text('.move-follow-cue')).toBe('Synthetic follow cue (fixture, not reviewed).');

    const into = $('.bridge-item[data-direction="in"]');
    expect(into.getAttribute('data-kind')).toBe('pair');
    expect(text('.bridge-label', into)).toBe(`From ${moveTitle(prev.move_id)} · via ${stateTitle(prev.exit_state)}`);
    expect(text('.bridge-cue', into)).toBe(`Synthetic cue from ${prev.move_id} to ${cur.move_id} (fixture, not reviewed).`);

    const trace = $<HTMLDetailsElement>('details.trace', into);
    expect(trace.tagName).toBe('DETAILS');
    expect(trace.open).toBe(false);
    expect(text('summary', trace)).toBe('Show the Relate query (Connection)');
    expect(text('.pair-id', trace)).toBe(cur.pair_in);
    expect(text('.pair-reviewer', trace)).toBe('Placeholder Reviewer (synthetic fixture)');
    const ran = loggedOf('explanation').find((s) => s.params.to === cur.move_id)!;
    expect(ran.params).toEqual({ from: prev.move_id, to: cur.move_id });
    expect(text('.trace-id', trace)).toBe('explanation');
    expect($('.trace-statement', trace).textContent).toBe(QUERIES.explanation.statement);
    expect(JSON.parse($('.trace-params', trace).textContent!)).toEqual(ran.params);

    const out = $('.bridge-item[data-direction="out"]');
    expect(out.getAttribute('data-kind')).toBe('pair');
    expect(text('.bridge-label', out)).toBe(`Into ${moveTitle(next.move_id)} · via ${stateTitle(cur.exit_state)}`);
    expect(text('.bridge-cue', out)).toBe(`Synthetic cue from ${cur.move_id} to ${next.move_id} (fixture, not reviewed).`);
  });

  it('explains the first step with the first-move query and the last step as finishing in the resting state', async () => {
    const routine = await plan('S_SYNTH_OPEN', 4);
    await mount(routine);
    await selectPractice(0);
    const into = $('.bridge-item[data-direction="in"]');
    expect(into.getAttribute('data-kind')).toBe('start');
    expect(text('.bridge-label', into)).toContain('Opening move');
    expect(text('.trace-id', into)).toBe('first-move');
    expect(JSON.parse($('.trace-params', into).textContent!)).toEqual({
      start_state: 'S_SYNTH_OPEN',
      max_level: 0,
      style: 'moderna',
      exclude: [],
    });

    const last = routine.steps.length - 1;
    await selectPractice(last);
    const end = $('.bridge-item[data-direction="out"]');
    expect(end.getAttribute('data-kind')).toBe('rest');
    expect(text('.bridge-label', end)).toContain('Closing move');
    expect(end.querySelector('details.trace')).toBeNull();
  });
});

describe('replacement', () => {
  it('lists alternatives with both new cues, applies one, revalidates and updates the timeline', async () => {
    // Intermediate level adds M906, so some middle step has another move with reviewed pairs on both sides.
    let routine: Routine | null = null;
    let index = -1;
    for (const seed of [7, 8, 9, 10, 11, 12]) {
      const r = await plan('S_SYNTH_OPEN', 8, seed, 1);
      for (let i = 1; i < r.steps.length - 1 && index < 0; i++) {
        if ((await replacementCandidates({ run, song: SONG, facts }, r, i)).ok) index = i;
      }
      if (index >= 0) {
        routine = r;
        break;
      }
    }
    if (routine === null) throw new Error('No seed gave a replaceable middle step');
    const shown: Routine[] = [];
    await mount(routine, (r) => shown.push(r));
    await selectPractice(index);
    const toggle = $<HTMLButtonElement>('.replace-toggle');
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toMatch(/^Show \d+ compatible moves?$/);
    await act(() => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const items = $$('.alternative');
    expect(items.length).toBeGreaterThan(0);
    const [prev, cur, next] = routine.steps.slice(index - 1, index + 2);
    for (const item of items) {
      const id = item.getAttribute('data-move')!;
      expect(id).not.toBe(cur!.move_id);
      expect(text('h4', item)).toBe(moveTitle(id));
      expect(text('.alt-cue-in', item)).toContain(`Synthetic cue from ${prev!.move_id} to ${id} (fixture, not reviewed).`);
      expect(text('.alt-cue-out', item)).toContain(`Synthetic cue from ${id} to ${next!.move_id} (fixture, not reviewed).`);
    }
    const replaceTrace = $('.replace-list details.trace');
    expect(text('.trace-id', replaceTrace)).toBe('replacement');
    expect($('.trace-statement', replaceTrace).textContent).toBe(QUERIES.replacement.statement);
    expect(JSON.parse($('.trace-params', replaceTrace).textContent!)).toMatchObject({
      before: prev!.move_id,
      after: next!.move_id,
      counts: cur!.counts,
      exclude: [cur!.move_id],
    });

    const chosen = items[0]!.getAttribute('data-move')!;
    await act(() => $<HTMLButtonElement>('.use-move', items[0]!).click());
    await waitFor(() => shown.length === 1, 'the replaced routine');
    const replaced = shown[0]!;
    expect(validateRoutine(replaced, facts, SONG)).toEqual({ ok: true });
    expect(replaced.steps.map((s) => s.move_id)).toEqual(routine.steps.map((s, i) => (i === index ? chosen : s.move_id)));
    expect(replaced.steps.map((s) => [s.start_block, s.block_count])).toEqual(routine.steps.map((s) => [s.start_block, s.block_count]));
    await waitFor(() => $(`.step[data-step="${index}"]`).getAttribute('data-move') === chosen, 'the timeline');
    expect($('.detail').getAttribute('data-move')).toBe(chosen);
    const statusBar = $('.replace-status-bar');
    expect(statusBar.getAttribute('aria-live')).toBe('polite');
    expect($('.replace-status').textContent).toBe(
      `Step ${index + 1} swapped from ${moveTitle(cur!.move_id)} to ${moveTitle(chosen)} — both neighboring connections verified.`,
    );
    expect(text('.routine-meta.edited')).toContain(`step ${index + 1} → ${moveTitle(chosen)}`);
    // Practice view refreshes the transition bridge cues for the newly chosen move.
    await waitFor(
      () =>
        root
          .querySelector('.bridge-item[data-direction="in"] .bridge-cue')
          ?.textContent?.includes(`Synthetic cue from ${prev!.move_id} to ${chosen}`) ?? false,
      'updated bridge cue',
    );
    // Only the polite replacement status is a live region in the detail area.
    expect($$('.detail [aria-live]')).toHaveLength(0);
  });

  it('disables the control with the reason when no move fits, and keeps the routine', async () => {
    // One block from the closed hold, back to it: only M903 fits.
    const routine = await plan('S_SYNTH_CLOSED', 1);
    expect(routine.steps.map((s) => s.move_id)).toEqual(['M903']);
    const shown: Routine[] = [];
    await mount(routine, (r) => shown.push(r));
    await selectPractice(0);
    await waitFor(() => root.querySelector('.replace[data-state="none"]') !== null, 'the replacement check');
    const toggle = $<HTMLButtonElement>('.replace-toggle');
    expect(toggle.disabled).toBe(true);
    const reason = document.getElementById(toggle.getAttribute('aria-describedby')!)!;
    expect(reason.getAttribute('data-code')).toBe('no-replacement');
    expect(reason.textContent).toContain('starts in the start state S_SYNTH_CLOSED and ends in the resting state S_SYNTH_CLOSED');
    expect(root.querySelector('.alternative')).toBeNull();
    expect(shown).toEqual([]);
    expect($('.detail').getAttribute('data-move')).toBe('M903');
  });
});
