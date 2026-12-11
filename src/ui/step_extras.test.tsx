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
import { ConnectionView } from './Explanation';
import { MovePanel } from './MovePanel';
import { RoutineView } from './RoutineView';
import { loadStepGraph } from './stepGraph';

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

async function renderStepInspect(routine: Routine, index: number) {
  const step = routine.steps[index]!;
  const loaded = await loadStepGraph(run, routine, index);
  await act(() =>
    render(
      <div class="inspect-panel">
        {loaded.detail && <MovePanel detail={loaded.detail} />}
        <div class="connections-grid">
          <ConnectionView
            direction="in"
            connection={loaded.incoming}
            move={loaded.detail?.move ?? null}
            step={step}
            song={SONG}
            stateTitle={stateTitle}
          />
          <ConnectionView
            direction="out"
            connection={loaded.outgoing}
            move={loaded.detail?.move ?? null}
            step={step}
            song={SONG}
            stateTitle={stateTitle}
          />
        </div>
      </div>,
      root,
    ),
  );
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

describe('explanation', () => {
  it('shows the path, the compatibility record and, separately, musical scoring for the connection into a middle step', async () => {
    const routine = await plan('S_SYNTH_OPEN', 4);
    await renderStepInspect(routine, 1);
    const [prev, cur] = [routine.steps[0]!, routine.steps[1]!];
    const into = $('.connection-view[data-direction="in"]');
    expect(into.getAttribute('data-kind')).toBe('pair');
    expect($$('.path li', into).map((li) => li.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      `Previous move ${moveTitle(prev.move_id)}`,
      `Exit state ${stateTitle(prev.exit_state)}`,
      `This move ${moveTitle(cur.move_id)}`,
    ]);
    const record = $('.record', into);
    expect(text('h5', record)).toBe('Compatibility record');
    expect(text('.pair-id', record)).toBe(cur.pair_in);
    expect(text('.pair-cue', record)).toBe(`Synthetic cue from ${prev.move_id} to ${cur.move_id} (fixture, not reviewed).`);
    expect(text('.pair-reviewer', record)).toBe('Placeholder Reviewer (synthetic fixture)');
    expect(text('.pair-date', record)).toBe('2000-01-01');
    // The fixture pair's only reason, state_match, is a note on the record, not a musical reason.
    expect(text('[data-reason="state_match"]', record)).toContain('the reviewed pair, not the match, permits it');
    const scoring = $('.scoring', into);
    expect(text('h5', scoring)).toBe('Musical scoring, not a compatibility requirement');
    expect(scoring.contains(record)).toBe(false);
    expect(scoring.querySelector('[data-reason="state_match"]')).toBeNull();
    expect(scoring.textContent).toContain('No musical scoring reasons are recorded for this pair.');
    expect(text('.factors', scoring)).toContain('Reviewed pair score');
  });

  it('shows the exact statement and bound parameters the worker ran, in an expandable query', async () => {
    const routine = await plan('S_SYNTH_OPEN', 4);
    await renderStepInspect(routine, 1);
    const trace = $<HTMLDetailsElement>('.connection-view[data-direction="in"] details.trace');
    expect(trace.tagName).toBe('DETAILS');
    expect(trace.open).toBe(false);
    expect(text('summary', trace)).toBe('Show the Relate query (Connection)');
    const ran = loggedOf('explanation').find((s) => s.params.to === routine.steps[1]!.move_id)!;
    expect(ran.params).toEqual({ from: routine.steps[0]!.move_id, to: routine.steps[1]!.move_id });
    expect(text('.trace-id', trace)).toBe('explanation');
    expect($('.trace-statement', trace).textContent).toBe(ran.statement);
    expect($('.trace-statement', trace).textContent).toBe(QUERIES.explanation.statement);
    expect(JSON.parse($('.trace-params', trace).textContent!)).toEqual(ran.params);
    // The move details come from their own query, also traced.
    const detailTrace = $('.move-panel details.trace');
    expect(text('.trace-id', detailTrace)).toBe('move-detail');
    expect(JSON.parse($('.trace-params', detailTrace).textContent!)).toEqual({ id: routine.steps[1]!.move_id });
  });

  it('explains the first step from the start state with the first-move query, and the last step as ending in the resting state', async () => {
    const routine = await plan('S_SYNTH_OPEN', 4);
    await renderStepInspect(routine, 0);
    const into = $('.connection-view[data-direction="in"]');
    expect(into.getAttribute('data-kind')).toBe('start');
    expect(into.textContent).toContain('The routine starts in the chosen start position, Synthetic open hold (synthetic fixture).');
    const params = JSON.parse($('.trace-params', into).textContent!);
    expect(params).toEqual({ start_state: 'S_SYNTH_OPEN', max_level: 0, style: 'moderna', exclude: [] });
    expect(text('.trace-id', into)).toBe('first-move');
    expect(text('.factors', into)).toContain('First move: a fixed +0.75');
    // Step 1's outgoing connection is the approved pair into step 2.
    const out = $('.connection-view[data-direction="out"]');
    expect(out.getAttribute('data-kind')).toBe('pair');
    expect(out.querySelector('.factors')).toBeNull();

    const last = routine.steps.length - 1;
    await renderStepInspect(routine, last);
    const end = $('.connection-view[data-direction="out"]');
    expect(end.getAttribute('data-kind')).toBe('rest');
    expect(end.textContent).toContain('This is the last step. It ends in Synthetic open hold (synthetic fixture)');
  });
});

describe('move panel and diagrams', () => {
  it('shows title, counts, cues, prerequisite notes, level and energy from the graph', async () => {
    const routine = await plan('S_SYNTH_OPEN', 4);
    await renderStepInspect(routine, 0);
    const id = routine.steps[0]!.move_id;
    const panel = $('.move-panel');
    expect(panel.getAttribute('data-move')).toBe(id);
    expect(text('h3', panel)).toBe(`Move: ${moveTitle(id)}`);
    expect(text('.move-counts', panel)).toMatch(/^(8 counts \(one block\)|16 counts \(two blocks\))$/);
    expect(text('.move-lead-cue', panel)).toBe('Synthetic lead cue (fixture, not reviewed).');
    expect(text('.move-follow-cue', panel)).toBe('Synthetic follow cue (fixture, not reviewed).');
    expect(text('.move-prerequisites', panel)).toBe('No prerequisite notes.');
    expect(text('.move-level', panel)).toBe('Beginner');
    expect(['Low', 'Medium', 'High']).toContain(text('.move-energy', panel));
  });

  it('draws entry and exit diagrams with a title and a text description from the state fields', async () => {
    const routine = await plan('S_SYNTH_OPEN', 4);
    await renderStepInspect(routine, 0);
    const step = routine.steps[0]!;
    const svgs = $$('svg.diagram-svg');
    expect(svgs).toHaveLength(2);
    for (const [svg, label, stateId] of [
      [svgs[0]!, 'Entry', step.entry_state],
      [svgs[1]!, 'Exit', step.exit_state],
    ] as const) {
      expect(svg.getAttribute('role')).toBe('img');
      const title = $('title', svg);
      expect(svg.getAttribute('aria-labelledby')).toBe(title.id);
      expect(title.textContent).toBe(`${label} position: ${stateTitle(stateId)}`);
      const desc = document.getElementById(svg.getAttribute('aria-describedby')!)!;
      expect(desc.closest('figure')).toBe(svg.closest('figure'));
      expect(desc.textContent).toContain('Leader (L): Faces down the slot, weight on the right foot.');
      expect(desc.textContent).toContain('Follower (F): Faces up the slot, weight on the left foot.');
    }
    // The open hold joins two hands; both are drawn and listed, numbered alike.
    const entry = svgs[0]!.closest('figure')!;
    expect(entry.getAttribute('data-state')).toBe('S_SYNTH_OPEN');
    expect($$('.connection', entry).map((c) => c.getAttribute('data-kind'))).toEqual(['hands', 'hands']);
    expect($$('.hands li', entry).map((li) => li.textContent)).toEqual([
      "1. Leader's left hand to follower's right hand.",
      "2. Leader's right hand to follower's left hand.",
    ]);
    expect($$('.foot.weighted', entry).map((f) => [f.closest('.dancer')!.getAttribute('data-role'), f.getAttribute('data-foot')])).toEqual([
      ['leader', 'right'],
      ['follower', 'left'],
    ]);
    // The fixture's arm configuration is not in the drawing vocabulary: printed as recorded.
    expect(text('.diagram-unknown', entry)).toContain('synthetic_open_arms');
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
