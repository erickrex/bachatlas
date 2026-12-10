// @vitest-environment happy-dom
// Component tests for the setup bar, the timeline and the routine view
// (R1.5, R5.1–R5.3, R9.2). All data here is synthetic.
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongMap } from '../catalog/schema';
import type { SupportedChoice } from '../planner/plan';
import type { Routine, RoutineStep } from '../planner/routine';
import { isSupported, type Selection } from './choices';
import type { SongOption } from './data';
import { RoutineView } from './RoutineView';
import { EmptyState, SetupBar } from './SetupBar';
import { SongPicker } from './SongPicker';
import { playWindow, positionAt, timelineGroups } from './timeline';
import { TimelineView } from './TimelineView';

let root: HTMLElement;
beforeEach(() => {
  root = document.createElement('div');
  document.body.append(root);
});
afterEach(() => {
  render(null, root);
  root.remove();
});

const mount = (node: preact.ComponentChild) => act(() => render(node, root));
const $ = <T extends Element = HTMLElement>(selector: string) => {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`No ${selector}`);
  return el;
};
const $$ = <T extends Element = HTMLElement>(selector: string) => [...root.querySelectorAll<T>(selector)];
const optionValues = (id: string) => $$<HTMLOptionElement>(`#${id} option`).map((o) => o.value);

async function choose(id: string, value: string) {
  const select = $<HTMLSelectElement>(`#${id}`);
  await act(() => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

// ---------------------------------------------------------------------------
// Setup bar
// ---------------------------------------------------------------------------

describe('SetupBar', () => {
  const choices: SupportedChoice[] = [
    { max_level: 0, start_state: 'S_A', blocks: 4 },
    { max_level: 0, start_state: 'S_A', blocks: 8 },
    { max_level: 0, start_state: 'S_B', blocks: 4 },
    { max_level: 1, start_state: 'S_A', blocks: 12 },
  ];

  /** Render the bar as the App does, keeping the selection it reports. */
  async function bar(initial: Selection, extra: Partial<Parameters<typeof SetupBar>[0]> = {}) {
    let selection = initial;
    const onSelection = vi.fn((next: Selection) => {
      selection = next;
      draw();
    });
    const draw = () =>
      render(
        <SetupBar
          choices={choices}
          selection={selection}
          onSelection={onSelection}
          stateTitle={(id) => `Title of ${id}`}
          lengthSeconds={(n) => n * 4}
          seedText="7"
          onSeedText={() => undefined}
          seedError={null}
          onGenerate={() => undefined}
          onNewSeed={() => undefined}
          busy={false}
          {...extra}
        />,
        root,
      );
    await act(draw);
    return { onSelection, current: () => selection };
  }

  /** Every combination the selects can reach from the current values. */
  const reachable = (current: Selection): Selection[] => [
    ...optionValues('setup-level').map((v) => ({ ...current, max_level: Number(v) as 0 | 1 })),
    ...optionValues('setup-start').map((v) => ({ ...current, start_state: v })),
    ...optionValues('setup-length').map((v) => ({ ...current, blocks: Number(v) })),
  ];

  it('offers only levels, start positions and lengths from proven combinations', async () => {
    await bar({ max_level: 0, start_state: 'S_A', blocks: 4 });
    expect(optionValues('setup-level')).toEqual(['0', '1']);
    expect($$('#setup-level option').map((o) => o.textContent)).toEqual(['Beginner', 'Intermediate']);
    expect(optionValues('setup-start')).toEqual(['S_A', 'S_B']);
    expect($$('#setup-start option').map((o) => o.textContent)).toEqual(['Title of S_A', 'Title of S_B']);
    expect(optionValues('setup-length')).toEqual(['4', '8']);
    expect($('#setup-length option').textContent).toBe('4 blocks (32 counts, 16 s)');
  });

  it('keeps every selection a proven combination as fields change', async () => {
    const { onSelection, current } = await bar({ max_level: 0, start_state: 'S_A', blocks: 8 });
    // From S_A at 8 blocks, starting in S_B allows only 4.
    await choose('setup-start', 'S_B');
    expect(onSelection).toHaveBeenLastCalledWith({ max_level: 0, start_state: 'S_B', blocks: 4 });
    expect(optionValues('setup-length')).toEqual(['4']);
    // Intermediate is proven only from S_A at 12 blocks.
    await choose('setup-level', '1');
    expect(current()).toEqual({ max_level: 1, start_state: 'S_A', blocks: 12 });
    expect(optionValues('setup-start')).toEqual(['S_A']);
    expect(optionValues('setup-length')).toEqual(['12']);
    for (const s of [current(), ...onSelection.mock.calls.map((c) => c[0])]) expect(isSupported(choices, s)).toBe(true);
  });

  it('never shows an option that, with the other current values, is unproven, except where the bar moves the others', async () => {
    const { current } = await bar({ max_level: 0, start_state: 'S_A', blocks: 4 });
    // Length options always complete a proven combination with the current level and start.
    for (const s of reachable(current()).filter((s) => s.max_level === current().max_level && s.start_state === current().start_state)) {
      expect(isSupported(choices, s), JSON.stringify(s)).toBe(true);
    }
  });

  it('disables Generate and explains an invalid seed', async () => {
    await bar({ max_level: 0, start_state: 'S_A', blocks: 4 }, { seedText: 'abc', seedError: 'Enter a whole number.' });
    expect($<HTMLButtonElement>('button[type=submit]').disabled).toBe(true);
    expect($('#setup-seed').getAttribute('aria-invalid')).toBe('true');
    expect($('#setup-seed-error').textContent).toBe('Enter a whole number.');
  });

  it('generates on submit and asks for a new seed', async () => {
    const onGenerate = vi.fn();
    const onNewSeed = vi.fn();
    await bar({ max_level: 0, start_state: 'S_A', blocks: 4 }, { onGenerate, onNewSeed });
    await act(() => $('button[type=submit]').click());
    await act(() => $$<HTMLButtonElement>('button').find((b) => b.textContent === 'New seed')!.click());
    expect(onGenerate).toHaveBeenCalledTimes(1);
    expect(onNewSeed).toHaveBeenCalledTimes(1);
  });
});

describe('EmptyState', () => {
  const counts = { nodes: 0, relationships: 0, states: 0, moves: 0, starts_in: 0, ends_in: 0, can_follow: 0 };

  it('says that nothing is reviewed yet, with the catalog counts', async () => {
    await mount(<EmptyState counts={counts} approvedMoves={0} songTitle="Song" lengths={[4, 8, 12]} />);
    expect($('.empty').textContent).toContain(
      'No reviewed routine is available yet: the catalog has 0 approved moves. Moves and transitions are waiting for instructor review.',
    );
    expect($$('.counts dd').map((d) => d.textContent)).toEqual(['0', '0', '0']);
    expect($$('select')).toHaveLength(0);
  });

  it('gives the reason when approved moves exist but none fits the song', async () => {
    await mount(<EmptyState counts={{ ...counts, moves: 3, can_follow: 2 }} approvedMoves={3} songTitle="Song" lengths={[4, 8]} />);
    expect($('.empty').textContent).toContain('No reviewed routine fits “Song” yet.');
    expect($('.empty').textContent).toContain('3 approved moves and 2 approved transitions');
    expect($('.empty').textContent).toContain('4, 8 blocks');
  });
});

// ---------------------------------------------------------------------------
// Song picker
// ---------------------------------------------------------------------------

/** A synthetic song map: uneven beats, sections of two blocks. */
function syntheticSong(over: Partial<SongMap> = {}): SongMap {
  const beats: number[] = [];
  let t = 0.5;
  for (let i = 0; i < 6 * 8 + 1; i++) {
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
    blocks: Array.from({ length: 6 }, (_, i) => ({ index: i, start_s: beats[i * 8]!, end_s: beats[i * 8 + 8]! })),
    sections: [
      { id: 'sec-1', kind: 'derecho', start_block: 0, end_block: 2 },
      { id: 'sec-2', kind: 'majao', start_block: 2, end_block: 4 },
      { id: 'sec-3', kind: 'mambo', start_block: 4, end_block: 6 },
    ],
    phrase_end_blocks: [],
    ...over,
  };
}

describe('SongPicker', () => {
  it('shows each song honestly, with the attribution, and lists refused songs as not offered', async () => {
    const cc = syntheticSong({
      id: 'cc',
      attribution: {
        line: '"Synthetic song" by Nobody (synthetic) (https://example.org/track), licensed under Placeholder licence (synthetic) (https://example.org/licence). Cut.',
        licence_url: 'https://example.org/licence',
        changes: 'Cut.',
      },
    });
    const pending = syntheticSong({ id: 'pending', rights: { status: 'owner_assertion_pending_details', record: 'docs/media-rights.md#p' } });
    const options: SongOption[] = [
      { id: 'cc', title: cc.title, artist: cc.artist, song: cc, problem: null },
      { id: 'pending', title: pending.title, artist: pending.artist, song: pending, problem: null },
      { id: 'broken', title: 'Broken', artist: 'X', song: null, problem: 'Its song map failed its checks (blocks: bad).' },
    ];
    const onSelect = vi.fn();
    await mount(<SongPicker options={options} selected="cc" onSelect={onSelect} />);
    const songs = $$('.song');
    expect(songs).toHaveLength(2);
    expect(songs[0]!.textContent).toContain('Beat grid: automated draft, not yet checked by ear');
    expect(songs[0]!.textContent).not.toContain('Rights details pending');
    expect(songs[1]!.textContent).toContain('Rights details pending');
    const links = [...songs[0]!.querySelectorAll('.attribution a')].map((a) => [a.textContent, a.getAttribute('href')]);
    expect(links).toEqual([
      ['source page', 'https://example.org/track'],
      ['Placeholder licence (synthetic)', 'https://example.org/licence'],
    ]);
    expect(songs[0]!.querySelector('.attribution')!.textContent).toContain('“Synthetic song” by Nobody (synthetic)');
    expect(songs[1]!.querySelector('.attribution')).toBeNull();
    expect($('.note').textContent).toContain('Not offered: Broken by X.');
    expect($$('input[type=radio]').map((r) => r.getAttribute('value'))).toEqual(['cc', 'pending']);
    await act(() => $$<HTMLInputElement>('input[type=radio]')[1]!.click());
    expect(onSelect).toHaveBeenCalledWith('pending');
  });
});

// ---------------------------------------------------------------------------
// Timeline and routine view
// ---------------------------------------------------------------------------

const step = (index: number, start_block: number, block_count: 1 | 2, section: [string, RoutineStep['section_kind']]): RoutineStep => ({
  index,
  move_id: `M90${index + 1}`,
  start_block,
  block_count,
  counts: block_count === 2 ? 16 : 8,
  entry_state: 'S_A',
  exit_state: 'S_A',
  pair_in: index === 0 ? null : `transition-M90${index}-M90${index + 1}`,
  section_id: section[0],
  section_kind: section[1],
});

const song = syntheticSong();
// Blocks 0, 1: 8-count moves. Blocks 2-3: one 16-count move.
const steps = [step(0, 0, 1, ['sec-1', 'derecho']), step(1, 1, 1, ['sec-1', 'derecho']), step(2, 2, 2, ['sec-2', 'majao'])];
const routine: Routine = {
  request: { song_id: song.id, blocks: 4, max_level: 0, style: 'moderna', start_state: 'S_A', end_state: 'S_A', exclude: [], seed: 7 },
  catalog_hash: 'f'.repeat(64),
  steps,
  total_blocks: 4,
};
const title = (id: string) => `Move ${id}`;

describe('TimelineView', () => {
  const win = playWindow(song, 4);
  const groups = timelineGroups(song, win, steps);

  it('groups blocks by section, with labels, and spans a 16-count move over two blocks', async () => {
    await mount(
      <TimelineView groups={groups} position={positionAt(song, win, steps, song.blocks[3]!.start_s)} moveTitle={title} onSeekBlock={() => undefined} onSelectStep={() => undefined} />,
    );
    const sections = $$('.section');
    expect(sections.map((s) => s.querySelector('.section-label')!.textContent)).toEqual(['Derecho blocks 1 to 2', 'Majao blocks 3 to 4']);
    expect(sections.map((s) => [...s.querySelectorAll('.block')].map((b) => b.getAttribute('data-block')))).toEqual([
      ['0', '1'],
      ['2', '3'],
    ]);
    const long = $('.step[data-blocks="2"]');
    expect(long.style.gridColumn).toMatch(/^1 \/ span 2$/);
    expect(long.closest('.section')!.getAttribute('data-section')).toBe('sec-2');
    expect(long.textContent).toContain('16 counts, blocks 3 and 4');
    // The playhead is in block 4, the second block of the 16-count move.
    expect(long.getAttribute('aria-pressed')).toBe('true');
    expect($$('.step[aria-pressed="true"]')).toHaveLength(1);
    expect($('.block[aria-current="true"]').getAttribute('data-block')).toBe('3');
  });

  it('seeks to a block and selects a move from its buttons', async () => {
    const onSeekBlock = vi.fn();
    const onSelectStep = vi.fn();
    await mount(<TimelineView groups={groups} position={positionAt(song, win, steps, 0)} moveTitle={title} onSeekBlock={onSeekBlock} onSelectStep={onSelectStep} />);
    await act(() => $('.block[data-block="3"]').click());
    await act(() => $('.step[data-step="1"]').click());
    expect(onSeekBlock).toHaveBeenCalledWith(3);
    expect(onSelectStep).toHaveBeenCalledWith(steps[1]);
    // Every control is a native button with a text label, so it is keyboard accessible.
    for (const b of $$('.section button')) {
      expect(b.tagName).toBe('BUTTON');
      expect(b.getAttribute('aria-label') ?? b.textContent).toMatch(/\S/);
    }
  });
});

describe('RoutineView', () => {
  const view = () => <RoutineView routine={routine} song={song} audioUrl="/audio/synthetic.mp3" moveTitle={title} stateTitle={(id) => `State ${id}`} />;
  const detailMove = () => $('.detail').getAttribute('data-move');

  it('selects the move under the playhead when a block is clicked, across both blocks of a 16-count move', async () => {
    await mount(view());
    expect(detailMove()).toBe('M901');
    const expected: Record<string, string> = { '0': 'M901', '1': 'M902', '2': 'M903', '3': 'M903' };
    for (const [block, move] of Object.entries(expected)) {
      await act(() => $(`.block[data-block="${block}"]`).click());
      expect(detailMove(), `block ${block}`).toBe(move);
      expect($('.readout').getAttribute('data-block')).toBe(block);
      expect($('.readout').getAttribute('data-count')).toBe('1');
    }
    expect($('.detail h2').textContent).toBe('Step 3 of 3: Move M903');
    expect($('.detail').textContent).toContain('16 (blocks 3 and 4)');
  });

  it('clamps the seek control to the routine window and follows the beat grid', async () => {
    await mount(view());
    const seek = $<HTMLInputElement>('#seek');
    const win = playWindow(song, 4);
    expect(Number(seek.max)).toBeCloseTo(win.end_s - win.start_s, 6);
    const seekTo = (offset: number) =>
      act(() => {
        seek.value = String(offset);
        seek.dispatchEvent(new Event('input', { bubbles: true }));
      });
    // The fifth beat of block 2 (the 16-count move's first block).
    await seekTo(song.beats_s[2 * 8 + 4]! - win.start_s);
    expect([detailMove(), $('.readout').getAttribute('data-block'), $('.readout').getAttribute('data-count')]).toEqual(['M903', '2', '5']);
    // Past the end: clamped to the final boundary, on the last step.
    await act(() => {
      seek.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });
    expect([detailMove(), $('.readout').getAttribute('data-block'), $('.readout').getAttribute('data-count')]).toEqual(['M903', '3', '8']);
    expect(seek.getAttribute('aria-valuetext')).toMatch(/block 4 of 4, count 8$/);
    await act(() => {
      seek.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    expect(detailMove()).toBe('M901');
    // A keyboard step moves one labelled beat.
    await act(() => {
      seek.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect($('.readout').getAttribute('data-count')).toBe('2');
  });

  it('has a labelled play control and the song credit while playing', async () => {
    await mount(view());
    expect($('button.play').getAttribute('aria-label')).toBe('Play the routine excerpt');
    expect($('label[for=seek]').textContent).toBe('Position in the routine');
    expect($('.now-playing').textContent).toContain('Beat grid: automated draft, not yet checked by ear');
  });
});
