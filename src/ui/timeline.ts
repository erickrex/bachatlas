// Time -> block -> step mapping for the audio timeline (plan §7, §11; R5.1–R5.3).
//
// Pure functions over the song map's timestamps. Nothing here assumes a fixed
// BPM: blocks are the song map's half-open intervals [start_s, end_s) and
// counts are its labelled beats, so uneven beat spacing is followed exactly.
//
// - The routine window is the first N complete blocks: it starts at block 0's
//   start (the first beat) and ends at block N-1's end.
// - Every time is clamped to the window, so a short routine never lets the
//   timeline run into the rest of the excerpt.
// - One block's end equals the next block's start; a time on that boundary
//   belongs to the next block. The window's final boundary belongs to the last
//   block (playback stops there).
// - A 16-count move occupies two blocks, so a time in either block selects it.
import type { SongMap } from '../catalog/schema.ts';
import type { RoutineStep } from '../planner/routine.ts';

/** The song-map fields the timeline reads. */
export type TimelineSong = Pick<SongMap, 'beats_s' | 'blocks' | 'sections'>;

/** The part of the excerpt a routine plays. */
export interface PlayWindow {
  /** Number of blocks, N. */
  blocks: number;
  /** Block 0's start: the window's first beat. */
  start_s: number;
  /** Block N-1's end: the window's final boundary. */
  end_s: number;
}

/**
 * Media clocks report positions with limited precision. A time this close
 * below a boundary counts as on it, so seeking to a block's start and reading
 * the position back selects that block, not the one before.
 */
export const BOUNDARY_SNAP_S = 0.001;

export function playWindow(song: Pick<TimelineSong, 'blocks'>, blocks: number): PlayWindow {
  if (!Number.isInteger(blocks) || blocks < 1 || blocks > song.blocks.length) {
    throw new RangeError(`A routine window needs 1 to ${song.blocks.length} blocks, not ${blocks}`);
  }
  return { blocks, start_s: song.blocks[0]!.start_s, end_s: song.blocks[blocks - 1]!.end_s };
}

/** Clamp a time into the window. A non-finite time reads as the window's start. */
export function clampToWindow(win: PlayWindow, t: number): number {
  if (!Number.isFinite(t)) return win.start_s;
  return Math.min(win.end_s, Math.max(win.start_s, t));
}

/** Whether `t` is at (or past) the window's final boundary. */
export const atWindowEnd = (win: PlayWindow, t: number): boolean =>
  Number.isFinite(t) && t >= win.end_s - BOUNDARY_SNAP_S;

/** The block holding time `t`, after clamping to the window. */
export function blockAt(song: Pick<TimelineSong, 'blocks'>, win: PlayWindow, t: number): number {
  const time = clampToWindow(win, t);
  // Binary search for the last block whose start is at or before the time.
  let lo = 0;
  let hi = win.blocks - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (song.blocks[mid]!.start_s - BOUNDARY_SNAP_S <= time) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The count, 1 to 8, of block `block` at time `t`: how many of its labelled beats have sounded. */
export function countAt(song: Pick<TimelineSong, 'beats_s' | 'blocks'>, block: number, t: number): number {
  const b = song.blocks[block];
  if (!b) throw new RangeError(`No block ${block}`);
  let count = 0;
  for (const beat of song.beats_s) {
    if (beat < b.start_s - BOUNDARY_SNAP_S || beat >= b.end_s - BOUNDARY_SNAP_S) continue;
    if (beat - BOUNDARY_SNAP_S <= t) count += 1;
  }
  return Math.min(8, Math.max(1, count));
}

/** The index of the step that occupies block `block`, or null if none does. */
export function stepAtBlock(steps: readonly Pick<RoutineStep, 'index' | 'start_block' | 'block_count'>[], block: number): number | null {
  const step = steps.find((s) => s.start_block <= block && block < s.start_block + s.block_count);
  return step ? step.index : null;
}

/** Where the playhead is. */
export interface Position {
  /** The time, clamped to the window. */
  time_s: number;
  block: number;
  /** 1 to 8 within the block. */
  count: number;
  /** Index of the active routine step, or null. */
  step: number | null;
  /** At the window's final boundary, where playback stops. */
  at_end: boolean;
}

export function positionAt(
  song: Pick<TimelineSong, 'beats_s' | 'blocks'>,
  win: PlayWindow,
  steps: readonly Pick<RoutineStep, 'index' | 'start_block' | 'block_count'>[],
  t: number,
): Position {
  const time_s = clampToWindow(win, t);
  const at_end = atWindowEnd(win, time_s);
  const block = blockAt(song, win, time_s);
  const count = at_end ? 8 : countAt(song, block, time_s);
  return { time_s, block, count, step: stepAtBlock(steps, block), at_end };
}

/**
 * The time to seek to for a keyboard step: the next or previous labelled beat
 * (`unit: 'beat'`) or block start (`unit: 'block'`) inside the window. From
 * the middle of a beat or block, stepping back goes to its start.
 */
export function stepTime(
  song: Pick<TimelineSong, 'beats_s' | 'blocks'>,
  win: PlayWindow,
  t: number,
  direction: 1 | -1,
  unit: 'beat' | 'block',
): number {
  const time = clampToWindow(win, t);
  const marks = (unit === 'beat' ? song.beats_s : song.blocks.slice(0, win.blocks).map((x) => x.start_s))
    .filter((m) => m >= win.start_s - BOUNDARY_SNAP_S && m <= win.end_s + BOUNDARY_SNAP_S)
    .concat(win.end_s);
  if (direction === 1) {
    const next = marks.find((m) => m > time + BOUNDARY_SNAP_S);
    return clampToWindow(win, next ?? win.end_s);
  }
  const previous = marks.filter((m) => m < time - BOUNDARY_SNAP_S).at(-1);
  return clampToWindow(win, previous ?? win.start_s);
}

/** Start time of a block, for seeking to it. */
export function blockStart(song: Pick<TimelineSong, 'blocks'>, block: number): number {
  const b = song.blocks[block];
  if (!b) throw new RangeError(`No block ${block}`);
  return b.start_s;
}

/** One section of the window, with the blocks and steps inside it. */
export interface TimelineGroup {
  section_id: string;
  kind: SongMap['sections'][number]['kind'];
  /** First block of the section inside the window. */
  start_block: number;
  /** One past the last block of the section inside the window. */
  end_block: number;
  steps: RoutineStep[];
}

/**
 * Group the window's blocks and the routine's steps by section. Sections are
 * clipped to the window. Throws if a step crosses a section boundary or leaves
 * the window, which a validated routine never does.
 */
export function timelineGroups(song: Pick<TimelineSong, 'sections'>, win: PlayWindow, steps: readonly RoutineStep[]): TimelineGroup[] {
  const groups: TimelineGroup[] = [];
  for (const s of song.sections) {
    const start_block = Math.max(0, s.start_block);
    const end_block = Math.min(win.blocks, s.end_block);
    if (start_block >= end_block) continue;
    groups.push({ section_id: s.id, kind: s.kind, start_block, end_block, steps: [] });
  }
  for (const step of steps) {
    const group = groups.find((g) => g.start_block <= step.start_block && step.start_block < g.end_block);
    if (!group || step.start_block + step.block_count > group.end_block) {
      throw new RangeError(`Step ${step.index} (${step.move_id}) does not fit one section of the window`);
    }
    group.steps.push(step);
  }
  return groups;
}

/** `m:ss` for a duration in seconds. */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds + 1e-6));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
