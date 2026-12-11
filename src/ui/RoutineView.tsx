// A validated routine: beat-synced follow-along video stage, compact audio
// transport, 8-count timeline, and a calm 3-tab dancer/graph workspace
// (Practice & Swap | Relate Graph | Positions & Queries).
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { SongMap } from '../catalog/schema';
import type { Routine } from '../planner/routine';
import { pairKey } from '../planner/validate';
import { ChoreographyStage } from './ChoreographyStage';
import { type MoveClipPreview, type RejectedTransition, type StateInfo, songNotes } from './data';
import type { RoutineEdit } from './ReplacePanel';
import { RoutineGraphView } from './RoutineGraphView';
import { Attribution, SongStatus } from './SongPicker';
import { StepDetail, type StepGraph, type StepTab } from './StepDetail';
import { TimelineView } from './TimelineView';
import { blockStart, formatClock, playWindow, positionAt, stepTime, timelineGroups } from './timeline';
import { usePlayback } from './usePlayback';

export interface RoutineViewProps {
  routine: Routine;
  song: SongMap;
  audioUrl: string;
  moveTitle(id: string): string;
  stateTitle(id: string): string;
  moveClip?: (id: string) => MoveClipPreview | null;
  /** Reviewed states in load order, for the interactive Relate graph view. */
  states?: readonly StateInfo[];
  /** Explicitly rejected transitions exported from vault review records. */
  rejected?: readonly RejectedTransition[];
  /** Graph access for the detail area. Without it, the detail area shows the step only. */
  graph?: StepGraph;
  /** Replacements applied since the routine was generated, oldest first. */
  edits?: readonly RoutineEdit[];
}

const SEEK_KEYS: Record<string, [1 | -1, 'beat' | 'block']> = {
  ArrowRight: [1, 'beat'],
  ArrowUp: [1, 'beat'],
  ArrowLeft: [-1, 'beat'],
  ArrowDown: [-1, 'beat'],
  PageUp: [1, 'block'],
  PageDown: [-1, 'block'],
};

type WorkspaceTab = 'practice' | 'graph' | 'inspect';

export function RoutineView({
  routine,
  song,
  audioUrl,
  moveTitle,
  stateTitle,
  moveClip,
  states,
  rejected = [],
  graph,
  edits = [],
}: RoutineViewProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const statusRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState('');
  const [loopStepIndex, setLoopStepIndex] = useState<number | null>(null);
  const [tab, setTab] = useState<WorkspaceTab>('practice');

  // A freshly generated routine resets loop and replacement announcement.
  useEffect(() => {
    if (edits.length === 0) setStatus('');
    setLoopStepIndex(null);
  }, [routine]);

  const focusStatus = useRef(false);
  const announce = (message: string) => {
    setStatus(message);
    focusStatus.current = true;
  };
  useEffect(() => {
    if (focusStatus.current && status !== '') statusRef.current?.focus();
    focusStatus.current = false;
  }, [status]);

  const win = useMemo(() => playWindow(song, routine.total_blocks), [song, routine.total_blocks]);
  const groups = useMemo(() => timelineGroups(song, win, routine.steps), [song, win, routine.steps]);
  const playback = usePlayback(audioRef, win);
  const position = positionAt(song, win, routine.steps, playback.time);
  const step = position.step === null ? null : routine.steps[position.step]!;
  const nextStep = step && step.index + 1 < routine.steps.length ? routine.steps[step.index + 1]! : null;
  const duration = win.end_s - win.start_s;
  const elapsed = position.time_s - win.start_s;
  const where = `${formatClock(elapsed)} of ${formatClock(duration)}, block ${position.block + 1} of ${win.blocks}, count ${position.count}`;

  // Loop the locked step cleanly while playing.
  useEffect(() => {
    if (loopStepIndex === null || !playback.playing) return;
    const locked = routine.steps[loopStepIndex];
    if (!locked) return;
    const startS = blockStart(song, locked.start_block);
    const endBlock = song.blocks[locked.start_block + locked.block_count - 1];
    if (!endBlock) return;
    if (playback.time >= endBlock.end_s - 0.06 || playback.time < startS - 0.08) {
      playback.seek(startS);
    }
  }, [loopStepIndex, playback.playing, playback.time, routine, song, playback.seek]);

  const activeClip = step && moveClip ? moveClip(step.move_id) : null;
  const nextClip = nextStep && moveClip ? moveClip(nextStep.move_id) : null;
  const nextCue =
    step && nextStep && graph
      ? graph.facts.pairs.get(pairKey(step.move_id, nextStep.move_id))?.cue ?? null
      : null;
  const lastEdit = edits.length > 0 ? edits[edits.length - 1]! : null;
  const hasGraphView = Boolean(graph && states && states.length > 0);
  const showSongCredit = songNotes(song).length > 0 || Boolean(song.attribution);

  const seekToStep = (target: (typeof routine.steps)[number]) => {
    if (loopStepIndex !== null && loopStepIndex !== target.index) setLoopStepIndex(null);
    playback.seek(blockStart(song, target.start_block));
  };

  const detailTab: StepTab = tab === 'inspect' ? 'inspect' : 'practice';

  return (
    <section class="routine" aria-labelledby="routine-heading" data-catalog={routine.catalog_hash.slice(0, 12)}>
      <div class="routine-top">
        <h2 id="routine-heading">
          {routine.steps.length}-move routine · {routine.total_blocks} bars
        </h2>
        {edits.length > 0 && (
          <p class="routine-meta edited" data-edits={edits.length}>
            Customized ({edits.length} {edits.length === 1 ? 'swap' : 'swaps'}:{' '}
            {edits.map((e, i) => `${i > 0 ? ', ' : ''}step ${e.index + 1} → ${moveTitle(e.to)}`)})
          </p>
        )}
      </div>

      <div class="hero-card">
        {step && (
          <ChoreographyStage
            routine={routine}
            song={song}
            step={step}
            nextStep={nextStep}
            position={position}
            playing={playback.playing}
            loopStep={loopStepIndex === step.index}
            onToggleLoop={() => setLoopStepIndex((cur) => (cur === step.index ? null : step.index))}
            moveTitle={moveTitle}
            stateTitle={stateTitle}
            clip={activeClip}
            nextClip={nextClip}
            nextCue={nextCue}
          />
        )}

        <div class="player">
          <audio ref={audioRef} src={audioUrl} preload="metadata" />
          <div class="player-row">
            <button
              type="button"
              class="primary play"
              onClick={playback.playing ? playback.pause : playback.play}
              aria-label={playback.playing ? 'Pause' : 'Play the routine excerpt'}
            >
              {playback.playing ? 'Pause' : 'Play'}
            </button>
            <div class="seek">
              <label for="seek">Position in the routine</label>
              <input
                id="seek"
                type="range"
                min={0}
                max={duration}
                step="any"
                value={elapsed}
                aria-valuetext={where}
                onInput={(e) => playback.seek(win.start_s + Number(e.currentTarget.value))}
                onKeyDown={(e) => {
                  const key = SEEK_KEYS[e.key];
                  if (key) {
                    e.preventDefault();
                    playback.seek(stepTime(song, win, position.time_s, key[0], key[1]));
                  } else if (e.key === 'Home' || e.key === 'End') {
                    e.preventDefault();
                    playback.seek(e.key === 'Home' ? win.start_s : win.end_s);
                  }
                }}
              />
            </div>
          </div>
          <p class="readout" data-block={position.block} data-count={position.count}>
            <span>
              {formatClock(elapsed)} / {formatClock(duration)}
            </span>
            <span>
              Bar {position.block + 1} of {win.blocks}
            </span>
            <span class="count">Count {position.count}</span>
          </p>
          {playback.audioError && (
            <p class="failure" role="alert">
              {playback.audioError}
            </p>
          )}
          {showSongCredit && (
            <div class="now-playing">
              <SongStatus song={song} />
              <Attribution song={song} />
            </div>
          )}
        </div>
      </div>

      <TimelineView
        groups={groups}
        position={position}
        moveTitle={moveTitle}
        onSeekBlock={(b) => {
          setLoopStepIndex(null);
          playback.seek(blockStart(song, b));
        }}
        onSelectStep={seekToStep}
      />

      {status && (
        <div class="replace-status-bar" role="status" aria-live="polite" tabIndex={-1} ref={statusRef}>
          <p class="replace-status">{status}</p>
          {hasGraphView && lastEdit && tab !== 'graph' && (
            <button type="button" class="link-btn" onClick={() => setTab('graph')}>
              See updated graph path →
            </button>
          )}
        </div>
      )}

      {graph && (
        <div class="view-tabs" role="tablist" aria-label="Routine views">
          <button
            type="button"
            role="tab"
            class="view-tab"
            aria-selected={tab === 'practice'}
            onClick={() => setTab('practice')}
          >
            Practice &amp; Swap
          </button>
          {hasGraphView && (
            <button
              type="button"
              role="tab"
              class="view-tab"
              aria-selected={tab === 'graph'}
              onClick={() => setTab('graph')}
            >
              Relate Graph{lastEdit ? ' · Updated' : ''}
            </button>
          )}
          <button
            type="button"
            role="tab"
            class="view-tab"
            aria-selected={tab === 'inspect'}
            onClick={() => setTab('inspect')}
          >
            Positions &amp; Queries
          </button>
        </div>
      )}

      {tab === 'graph' && hasGraphView && graph && states && (
        <RoutineGraphView
          facts={graph.facts}
          states={states}
          routine={routine}
          activeStepIndex={step?.index ?? null}
          rejected={rejected}
          lastEdit={lastEdit}
          moveTitle={moveTitle}
          stateTitle={stateTitle}
          onSelectStep={seekToStep}
        />
      )}

      {step && tab !== 'graph' && (
        <StepDetail
          routine={routine}
          step={step}
          tab={detailTab}
          moveTitle={moveTitle}
          stateTitle={stateTitle}
          moveClip={moveClip}
          hideVideo
          graph={graph}
          song={song}
          onStatus={announce}
        />
      )}
    </section>
  );
}
