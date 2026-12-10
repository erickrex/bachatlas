// A validated routine: audio controls, block timeline and detail area
// (plan §7, §11; R5.1–R5.3). Only the App renders this, and only after the
// independent validator accepted the routine.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { SongMap } from '../catalog/schema';
import type { Routine } from '../planner/routine';
import type { MoveClipPreview } from './data';
import { Attribution, SongStatus } from './SongPicker';
import type { RoutineEdit } from './ReplacePanel';
import { StepDetail, type StepGraph } from './StepDetail';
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

export function RoutineView({ routine, song, audioUrl, moveTitle, stateTitle, moveClip, graph, edits = [] }: RoutineViewProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const statusRef = useRef<HTMLParagraphElement | null>(null);
  const [status, setStatus] = useState('');
  // A newly generated routine (no edits yet) starts without a replacement message.
  useEffect(() => {
    if (edits.length === 0) setStatus('');
  }, [routine]);
  const focusStatus = useRef(false);
  const announce = (message: string) => {
    setStatus(message);
    focusStatus.current = true;
  };
  // Keep keyboard focus near the result once it is shown: the list it came from is replaced.
  useEffect(() => {
    if (focusStatus.current && status !== '') statusRef.current?.focus();
    focusStatus.current = false;
  }, [status]);
  const win = useMemo(() => playWindow(song, routine.total_blocks), [song, routine.total_blocks]);
  const groups = useMemo(() => timelineGroups(song, win, routine.steps), [song, win, routine.steps]);
  const playback = usePlayback(audioRef, win);
  const position = positionAt(song, win, routine.steps, playback.time);
  const step = position.step === null ? null : routine.steps[position.step]!;
  const duration = win.end_s - win.start_s;
  const elapsed = position.time_s - win.start_s;
  const where = `${formatClock(elapsed)} of ${formatClock(duration)}, block ${position.block + 1} of ${win.blocks}, count ${position.count}`;

  return (
    <section class="routine" aria-labelledby="routine-heading" data-catalog={routine.catalog_hash.slice(0, 12)}>
      <h2 id="routine-heading">
        Routine: {routine.steps.length} moves, {routine.total_blocks} blocks
      </h2>
      <p class="routine-meta">
        Seed <code>{routine.request.seed}</code>. Every step passed the independent validator.
      </p>
      {edits.length > 0 && (
        <p class="routine-meta edited" data-edits={edits.length}>
          Changed after generation:{' '}
          {edits.map((e, i) => `${i > 0 ? '; ' : ''}step ${e.index + 1} now uses ${moveTitle(e.to)} (was ${moveTitle(e.from)})`)}. The
          page link still regenerates the routine of seed {routine.request.seed}, without these changes.
        </p>
      )}

      <div class="player">
        <audio ref={audioRef} src={audioUrl} preload="metadata" />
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
        <p class="readout" data-block={position.block} data-count={position.count}>
          <span>
            {formatClock(elapsed)} / {formatClock(duration)}
          </span>
          <span>
            Block {position.block + 1} of {win.blocks}
          </span>
          <span class="count">Count {position.count}</span>
        </p>
        {playback.audioError && (
          <p class="failure" role="alert">
            {playback.audioError}
          </p>
        )}
        <div class="now-playing">
          <p>
            Excerpt: “{song.title}” by {song.artist}
          </p>
          <SongStatus song={song} />
          <Attribution song={song} />
        </div>
      </div>

      <TimelineView
        groups={groups}
        position={position}
        moveTitle={moveTitle}
        onSeekBlock={(b) => playback.seek(blockStart(song, b))}
        onSelectStep={(s) => playback.seek(blockStart(song, s.start_block))}
      />

      <p class="replace-status" role="status" aria-live="polite" tabIndex={-1} ref={statusRef}>
        {status}
      </p>

      {step && (
        <StepDetail
          routine={routine}
          step={step}
          moveTitle={moveTitle}
          stateTitle={stateTitle}
          moveClip={moveClip}
          graph={graph}
          song={song}
          onStatus={announce}
        />
      )}
    </section>
  );
}
