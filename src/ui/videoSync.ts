// Beat-locked synchronization between the song map's real beat timestamps and
// each move clip's reviewed 8-beat window [clip_start_s, clip_end_s].
//
// - Computes piecewise musical progress across the step's beats (so uneven beat
//   spacing in the song map is followed accurately).
// - Maps that progress directly into the clip's aligned beat window so seeking
//   or scrubbing the audio immediately seeks the dancer to the matching count.
// - Scales playbackRate cleanly (clamped to [0.5, 2.0]) so a 108 BPM clip
//   finishes its 8 counts right on count 8 of a 132 BPM song.
import type { RoutineStep } from '../planner/routine';
import type { MoveClipInfo } from './data';
import { BOUNDARY_SNAP_S, type TimelineSong } from './timeline';

export interface ClipSyncTarget {
  /** Target timestamp inside the clip video (seconds). */
  videoTime: number;
  /** Playback rate that aligns clip tempo to the active step's musical tempo. */
  playbackRate: number;
  /** Clip window start (seconds). */
  clipStart: number;
  /** Clip window end (seconds). */
  clipEnd: number;
  /** Normalized progress across the active step, in [0, 1]. */
  progress: number;
}

const MIN_RATE = 0.5;
const MAX_RATE = 2.0;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Collect the ordered beat timestamps spanning `step` (including its final end boundary). */
function stepBeats(song: TimelineSong, step: RoutineStep): number[] {
  const first = song.blocks[step.start_block];
  const last = song.blocks[step.start_block + step.block_count - 1];
  if (!first || !last) return [];
  const beats = song.beats_s.filter(
    (b) => b >= first.start_s - BOUNDARY_SNAP_S && b < last.end_s - BOUNDARY_SNAP_S,
  );
  if (beats.length === 0) return [first.start_s, last.end_s];
  return [...beats, last.end_s];
}

/**
 * Compute piecewise-linear musical progress in [0, 1] across `step` at audio time `timeS`.
 * Beat boundaries map linearly to 0, 1/N, 2/N, ..., 1.
 */
export function stepProgress(song: TimelineSong, step: RoutineStep, timeS: number): number {
  const beats = stepBeats(song, step);
  if (beats.length < 2) return 0;
  const start = beats[0]!;
  const end = beats[beats.length - 1]!;
  if (timeS <= start) return 0;
  if (timeS >= end) return 1;
  const segments = beats.length - 1;
  for (let i = 0; i < segments; i++) {
    const a = beats[i]!;
    const b = beats[i + 1]!;
    if (timeS <= b || i === segments - 1) {
      const span = Math.max(0.001, b - a);
      const frac = clamp((timeS - a) / span, 0, 1);
      return (i + frac) / segments;
    }
  }
  return 1;
}

/** Map current song playback time onto the clip's aligned beat window and tempo ratio. */
export function computeClipSync(
  song: TimelineSong,
  step: RoutineStep,
  timeS: number,
  clip: MoveClipInfo,
): ClipSyncTarget {
  const first = song.blocks[step.start_block];
  const last = song.blocks[step.start_block + step.block_count - 1];
  const stepDuration = first && last ? Math.max(0.1, last.end_s - first.start_s) : 4;

  const clipBpm = clip.clip_bpm ?? clip.estimated_tempo;
  const clipBeats = clip.clip_beats ?? 8;
  const clipStart = clip.clip_start_s ?? 0;
  const clipEnd =
    clip.clip_end_s !== undefined && clip.clip_end_s > clipStart
      ? clip.clip_end_s
      : clipStart + clipBeats * (60 / Math.max(60, clipBpm));
  const clipWindow = Math.max(0.5, clipEnd - clipStart);

  const progress = stepProgress(song, step, timeS);
  const cycles = step.counts / clipBeats;
  // Keep progress = 1 at the end of the clip window rather than wrapping to 0 at exact step end.
  const rawPhase = progress * cycles;
  const phase = rawPhase >= cycles ? 1 : rawPhase % 1;
  const videoTime = Number((clipStart + phase * clipWindow).toFixed(3));
  const playbackRate = Number(clamp((clipWindow * cycles) / stepDuration, MIN_RATE, MAX_RATE).toFixed(3));

  return { videoTime, playbackRate, clipStart, clipEnd, progress };
}
