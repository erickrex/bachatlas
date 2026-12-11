// @vitest-environment happy-dom
// Component & unit tests for ChoreographyStage, beat-locked videoSync,
// RoutineGraphView (rejected vs unreviewed + replacement reroute), and defaultSelection.
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Routine, RoutineStep } from '../planner/routine';
import { type CatalogFacts, pairKey } from '../planner/validate';
import { ChoreographyStage } from './ChoreographyStage';
import { defaultSelection } from './choices';
import type { MoveClipPreview, RejectedTransition, StateInfo } from './data';
import { RoutineGraphView } from './RoutineGraphView';
import type { TimelineSong } from './timeline';
import { computeClipSync, stepProgress } from './videoSync';

let root: HTMLElement;
beforeEach(() => {
  root = document.createElement('div');
  document.body.append(root);
});
afterEach(() => {
  render(null, root);
  root.remove();
});

function sampleSong132(): TimelineSong {
  const per = 60 / 132; // 0.454545s per beat; 8 beats = 3.63636s
  const beats = Array.from({ length: 17 }, (_, i) => Number((i * per).toFixed(3)));
  return {
    beats_s: beats,
    blocks: [
      { index: 0, start_s: beats[0]!, end_s: beats[8]! },
      { index: 1, start_s: beats[8]!, end_s: beats[16]! },
    ],
    sections: [{ id: 'sec-1', kind: 'derecho', start_block: 0, end_block: 2 }],
  };
}

function sampleStep(index: number, move_id: string, entry: string, exit: string): RoutineStep {
  return {
    index,
    move_id,
    start_block: index,
    block_count: 1,
    counts: 8,
    entry_state: entry,
    exit_state: exit,
    section_id: 'sec-1',
    section_kind: 'derecho',
    pair_in: index === 0 ? null : `transition-prev-${move_id}`,
  };
}

function sampleRoutine(): Routine {
  return {
    catalog_hash: 'a'.repeat(64),
    request: {
      song_id: 'eleven-bachata',
      blocks: 2,
      max_level: 1,
      style: 'moderna',
      start_state: 'S_OPEN_TWO',
      end_state: 'S_OPEN_TWO',
      exclude: [],
      seed: 42,
    },
    total_blocks: 2,
    steps: [
      sampleStep(0, 'M002', 'S_OPEN_TWO', 'S_OPEN_TWO'),
      sampleStep(1, 'M013', 'S_OPEN_TWO', 'S_OPEN_TWO'),
    ],
  };
}

describe('defaultSelection', () => {
  const choices = [
    { max_level: 0 as const, start_state: 'S_CLOSED', blocks: 4 },
    { max_level: 0 as const, start_state: 'S_OPEN_TWO', blocks: 8 },
    { max_level: 1 as const, start_state: 'S_CLOSED', blocks: 8 },
    { max_level: 1 as const, start_state: 'S_OPEN_TWO', blocks: 4 },
    { max_level: 1 as const, start_state: 'S_OPEN_TWO', blocks: 8 },
    { max_level: 1 as const, start_state: 'S_SHADOW', blocks: 8 },
  ];

  it('prefers an 8-block intermediate open-hold showcase when nothing is specified', () => {
    expect(defaultSelection(choices)).toEqual({ max_level: 1, start_state: 'S_OPEN_TWO', blocks: 8 });
  });

  it('respects explicit user/hash preferences instead of overriding them', () => {
    expect(defaultSelection(choices, { max_level: 0 })).toEqual({ max_level: 0, start_state: 'S_CLOSED', blocks: 4 });
  });
});

describe('videoSync (beat alignment & seeking)', () => {
  const song = sampleSong132();
  const step = sampleStep(0, 'M013', 'S_OPEN_TWO', 'S_OPEN_TWO');
  const slowClip = {
    move_id: 'M013',
    clip_id: 'ladyturn_right',
    video_path: 'videos/M013-ladyturn_right.mp4',
    source_video: 'ladyturn/ladyturn_right.mp4',
    move_label: 'ladyturn',
    energy_level: 'low',
    estimated_tempo: 108,
    difficulty: 'low',
    clip_bpm: 108,
    clip_start_s: 0.11,
    clip_end_s: 4.554, // 4.444 s (8 beats at 108 BPM)
    clip_beats: 8,
  };

  it('scales playbackRate to match a 108 BPM clip to a 132 BPM song and seeks inside the clip window', () => {
    const atBeat1 = computeClipSync(song, step, song.beats_s[0]!, slowClip);
    expect(atBeat1.videoTime).toBeCloseTo(0.11, 2);
    expect(atBeat1.playbackRate).toBeCloseTo(132 / 108, 2); // ~1.222x

    // Beat 5 (index 4 of 8) = exact halfway through the 8-count clip window
    const atBeat5 = computeClipSync(song, step, song.beats_s[4]!, slowClip);
    expect(stepProgress(song, step, song.beats_s[4]!)).toBeCloseTo(0.5, 2);
    expect(atBeat5.videoTime).toBeCloseTo(0.11 + 4.444 * 0.5, 2);
  });
});

describe('ChoreographyStage', () => {
  const song = sampleSong132();
  const routine = sampleRoutine();
  const clip: MoveClipPreview = {
    url: '/videos/M002-energetic_basic.mp4',
    clip: {
      move_id: 'M002',
      clip_id: 'energetic_basic',
      video_path: 'videos/M002-energetic_basic.mp4',
      source_video: 'basic/energetic_basic.mp4',
      move_label: 'basic',
      energy_level: 'medium',
      estimated_tempo: 129,
      difficulty: 'low',
      clip_bpm: 130,
      clip_start_s: 0.25,
      clip_end_s: 3.942,
      clip_beats: 8,
    },
  };

  it('renders beat-synced video clip, active beat pill, Up Next prep cue on counts 5-8, and loop toggle', () => {
    const onToggleLoop = vi.fn();
    act(() => {
      render(
        <ChoreographyStage
          routine={routine}
          song={song}
          step={routine.steps[0]!}
          nextStep={routine.steps[1]!}
          position={{ time_s: song.beats_s[5]!, block: 0, count: 6, step: 0, at_end: false }}
          playing={false}
          loopStep={false}
          onToggleLoop={onToggleLoop}
          moveTitle={(id) => (id === 'M002' ? 'Open Basic' : 'Follower Right Turn')}
          stateTitle={() => 'Open, two hands'}
          clip={clip}
          nextClip={null}
          nextCue="Raise left hand smoothly on count 4 to lead Follower Right Turn."
        />,
        root,
      );
    });

    const video = root.querySelector<HTMLVideoElement>('video.stage-video')!;
    expect(video.getAttribute('src')).toBe('/videos/M002-energetic_basic.mp4');
    expect(video.playbackRate).toBeCloseTo(3.692 / 3.636, 2);
    expect(root.querySelector('.beat-pill.active')?.textContent).toBe('6');
    const nextBox = root.querySelector('.stage-next');
    expect(nextBox?.classList.contains('cue-now')).toBe(true);
    expect(nextBox?.textContent).toContain('Follower Right Turn');
    expect(nextBox?.textContent).toContain('Raise left hand smoothly on count 4');

    const loopBtn = root.querySelector<HTMLButtonElement>('button.loop-toggle')!;
    act(() => loopBtn.click());
    expect(onToggleLoop).toHaveBeenCalledTimes(1);
  });

  it('replaces and re-syncs the video immediately when a move is swapped at the same step index', () => {
    const swappedClip: MoveClipPreview = {
      url: '/videos/M004-slow_basic.mp4',
      clip: {
        ...clip.clip,
        move_id: 'M004',
        clip_id: 'slow_basic',
        video_path: 'videos/M004-slow_basic.mp4',
        clip_bpm: 108,
        clip_start_s: 0.0,
        clip_end_s: 4.444,
      },
    };
    const renderStage = (step: RoutineStep, activeClip: MoveClipPreview) => {
      act(() => {
        render(
          <ChoreographyStage
            routine={routine}
            song={song}
            step={step}
            nextStep={routine.steps[1]!}
            position={{ time_s: song.beats_s[0]!, block: 0, count: 1, step: 0, at_end: false }}
            playing={false}
            loopStep={false}
            onToggleLoop={() => {}}
            moveTitle={(id) => (id === 'M004' ? 'Forward-and-Back Basic' : 'Open Basic')}
            stateTitle={() => 'Closed'}
            clip={activeClip}
            nextClip={null}
            nextCue={null}
          />,
          root,
        );
      });
    };

    renderStage(routine.steps[0]!, clip);
    const firstVideo = root.querySelector<HTMLVideoElement>('video.stage-video')!;
    expect(firstVideo.getAttribute('src')).toBe('/videos/M002-energetic_basic.mp4');

    // Swap move at the same step index (0): M002 -> M004
    renderStage(sampleStep(0, 'M004', 'S_CLOSED', 'S_CLOSED'), swappedClip);
    const secondVideo = root.querySelector<HTMLVideoElement>('video.stage-video')!;
    expect(secondVideo).not.toBe(firstVideo);
    expect(secondVideo.getAttribute('src')).toBe('/videos/M004-slow_basic.mp4');
    expect(secondVideo.playbackRate).toBeCloseTo(4.444 / 3.636, 2);
  });

  it('clamps standalone video playback inside the verified [clip_start_s, clip_end_s] window', () => {
    const windowedClip: MoveClipPreview = {
      url: '/videos/M051-ladyturn_left.mp4',
      clip: {
        ...clip.clip,
        move_id: 'M051',
        clip_id: 'ladyturn_left',
        video_path: 'videos/M051-ladyturn_left.mp4',
        clip_bpm: 108,
        clip_start_s: 10.686,
        clip_end_s: 15.13,
      },
    };
    act(() => {
      render(
        <ChoreographyStage
          routine={routine}
          song={song}
          step={sampleStep(0, 'M051', 'S_OPEN_TWO', 'S_CLOSED')}
          nextStep={routine.steps[1]!}
          position={{ time_s: song.beats_s[0]!, block: 0, count: 1, step: 0, at_end: false }}
          playing={false}
          loopStep={false}
          onToggleLoop={() => {}}
          moveTitle={() => 'Close the Frame'}
          stateTitle={(id) => (id === 'S_CLOSED' ? 'Closed' : 'Open, two hands')}
          clip={windowedClip}
          nextClip={null}
          nextCue={null}
        />,
        root,
      );
    });

    const video = root.querySelector<HTMLVideoElement>('video.stage-video')!;
    expect(video.currentTime).toBeCloseTo(10.686, 2);

    // Simulate user playing the <video> past clipEnd while song audio is paused
    video.currentTime = 15.12;
    act(() => {
      video.dispatchEvent(new Event('timeupdate'));
    });
    expect(video.currentTime).toBeCloseTo(10.686, 2);
  });

  it('renders an honest position transition fallback when a move has no mapped clip', () => {
    act(() => {
      render(
        <ChoreographyStage
          routine={routine}
          song={song}
          step={routine.steps[1]!}
          nextStep={null}
          position={{ time_s: song.beats_s[9]!, block: 1, count: 2, step: 1, at_end: false }}
          playing={false}
          loopStep={true}
          onToggleLoop={() => {}}
          moveTitle={() => 'Close the Frame'}
          stateTitle={() => 'Open, two hands'}
          clip={null}
          nextClip={null}
          nextCue={null}
        />,
        root,
      );
    });

    expect(root.querySelector('.stage-fallback')).not.toBeNull();
    expect(root.querySelector('.stage-next')?.textContent).toContain('Final step');
    expect(root.querySelector('button.loop-toggle')?.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('RoutineGraphView', () => {
  const routine = sampleRoutine();
  const states: StateInfo[] = [
    { id: 'S_OPEN_TWO', title: 'Open, two hands', reviewed: true },
    { id: 'S_CLOSED', title: 'Closed', reviewed: true },
  ];
  const facts: CatalogFacts = {
    catalog_hash: 'a'.repeat(64),
    states: new Map([
      ['S_OPEN_TWO', { id: 'S_OPEN_TWO', reviewed: true }],
      ['S_CLOSED', { id: 'S_CLOSED', reviewed: true }],
    ]),
    moves: new Map([
      ['M002', { id: 'M002', title: 'Open Basic', level_rank: 0, styles: ['moderna'], counts: 8, reviewed: true, entry: ['S_OPEN_TWO'], exit: ['S_OPEN_TWO'] }],
      ['M013', { id: 'M013', title: 'Follower Right Turn', level_rank: 0, styles: ['moderna'], counts: 8, reviewed: true, entry: ['S_OPEN_TWO'], exit: ['S_OPEN_TWO'] }],
      ['M021', { id: 'M021', title: 'Cross-Body Lead', level_rank: 0, styles: ['moderna'], counts: 8, reviewed: true, entry: ['S_OPEN_TWO'], exit: ['S_OPEN_TWO'] }],
    ]),
    pairs: new Map([
      [
        pairKey('M002', 'M013'),
        {
          id: 'transition-M002-M013',
          from: 'M002',
          to: 'M013',
          score: 0.95,
          extra_counts: 0,
          cue: 'Lead right turn',
          reviewed: true,
          reviewer: 'Rick',
          reviewed_at: '2026-12-10',
        },
      ],
    ]),
  };
  const rejected: RejectedTransition[] = [
    {
      id: 'transition-M021-M021',
      from: 'M021',
      to: 'M021',
      from_title: 'Cross-Body Lead',
      to_title: 'Cross-Body Lead',
      shared_state: 'S_OPEN_TWO',
      reviewer: 'Rick',
      reviewed_at: '2026-12-10',
      reason: 'Awkward transition excluded despite matching boundary states.',
    },
  ];

  it('distinguishes explicitly rejected transitions (with recorded reasons) from unreviewed pairs and highlights replacements', () => {
    const onSelectStep = vi.fn();
    act(() => {
      render(
        <RoutineGraphView
          facts={facts}
          states={states}
          routine={routine}
          activeStepIndex={0}
          rejected={rejected}
          lastEdit={{ index: 1, from: 'M003', to: 'M013' }}
          onSelectStep={onSelectStep}
        />,
        root,
      );
    });

    expect(root.querySelectorAll('.graph-cluster')).toHaveLength(2);
    // Background spaghetti arrows are omitted; only routine + explicitly rejected edges are drawn
    expect(root.querySelector('.graph-edges-bg')).toBeNull();
    expect(root.querySelectorAll('.graph-edges-rejected path')).toHaveLength(1);
    expect(root.querySelector('.rejected-reasons')?.textContent).toContain('Awkward transition excluded despite matching boundary states');
    expect(root.querySelector('.graph-legend')?.textContent).toContain('Rejected (1)');

    // Replacement banner and green-highlighted edge/node appear
    expect(root.querySelector('.graph-reroute-banner')?.textContent).toContain('Step 2 swapped');
    expect(root.querySelector('.graph-edges-routine path[data-replaced="true"]')).not.toBeNull();
    expect(root.querySelector('.graph-node.replaced[data-move="M013"]')).not.toBeNull();

    // Click node M013 (step 2) to jump playback
    const node = root.querySelector<SVGGElement>('.graph-node[data-move="M013"]')!;
    act(() => {
      node.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onSelectStep).toHaveBeenCalledWith(routine.steps[1]);
  });
});
