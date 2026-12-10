// Timeline mapping tests (plan §7, §14; R5.1–R5.3). Synthetic song maps only.
import { describe, expect, it } from 'vitest';
import type { RoutineStep } from '../planner/routine';
import {
  BOUNDARY_SNAP_S,
  blockAt,
  blockStart,
  clampToWindow,
  countAt,
  formatClock,
  playWindow,
  positionAt,
  stepAtBlock,
  stepTime,
  type TimelineSong,
  timelineGroups,
} from './timeline';

/** Uneven beats: each block's spacing differs, and spacing drifts within a block. */
function unevenSong(blockCount: number): TimelineSong {
  const beats: number[] = [];
  let t = 0.5;
  for (let b = 0; b < blockCount; b++) {
    for (let i = 0; i < 8; i++) {
      beats.push(Math.round(t * 1000) / 1000);
      t += 0.4 + b * 0.05 + (i % 3) * 0.02;
    }
  }
  beats.push(Math.round(t * 1000) / 1000); // the next block's count 1 closes the last block
  const blocks = Array.from({ length: blockCount }, (_, i) => ({ index: i, start_s: beats[i * 8]!, end_s: beats[i * 8 + 8]! }));
  return {
    beats_s: beats,
    blocks,
    sections: [
      { id: 'sec-a', kind: 'derecho', start_block: 0, end_block: 2 },
      { id: 'sec-b', kind: 'majao', start_block: 2, end_block: 4 },
      { id: 'sec-c', kind: 'mambo', start_block: 4, end_block: blockCount },
    ],
  };
}

const step = (index: number, start_block: number, block_count: 1 | 2, section_id: string): RoutineStep => ({
  index,
  move_id: `M90${index}`,
  start_block,
  block_count,
  counts: block_count === 2 ? 16 : 8,
  entry_state: 'S_A',
  exit_state: 'S_A',
  pair_in: index === 0 ? null : `transition-M90${index - 1}-M90${index}`,
  section_id,
  section_kind: section_id === 'sec-a' ? 'derecho' : section_id === 'sec-b' ? 'majao' : 'mambo',
});

const song = unevenSong(6);
const win = playWindow(song, 4);
// Block 0: 8 counts. Blocks 1: 8 counts. Blocks 2-3: one 16-count move.
const steps = [step(0, 0, 1, 'sec-a'), step(1, 1, 1, 'sec-a'), step(2, 2, 2, 'sec-b')];
const b = (i: number) => song.blocks[i]!;

describe('playWindow', () => {
  it('starts at block 0 and ends at the last requested block', () => {
    expect(win).toEqual({ blocks: 4, start_s: b(0).start_s, end_s: b(3).end_s });
    expect(win.end_s).toBeLessThan(b(5).end_s);
  });

  it('refuses a window the song cannot hold', () => {
    expect(() => playWindow(song, 0)).toThrow(RangeError);
    expect(() => playWindow(song, 7)).toThrow(RangeError);
    expect(() => playWindow(song, 2.5)).toThrow(RangeError);
  });
});

describe('seeking selects the right step', () => {
  it.each([0, 1, 2, 3])('the start of block %i selects its step', (block) => {
    const p = positionAt(song, win, steps, blockStart(song, block));
    expect(p.block).toBe(block);
    expect(p.count).toBe(1);
    expect(p.step).toBe(stepAtBlock(steps, block));
  });

  it('keeps a 16-count move active across both of its blocks', () => {
    for (const t of [b(2).start_s, (b(2).start_s + b(2).end_s) / 2, b(2).end_s, b(3).start_s + 0.3, b(3).end_s - 0.01]) {
      expect(positionAt(song, win, steps, t).step, `t=${t}`).toBe(2);
    }
    expect(positionAt(song, win, steps, b(2).end_s).block).toBe(3);
    expect(positionAt(song, win, steps, b(2).end_s - 0.01).block).toBe(2);
  });

  it('gives a boundary to the next block: one block end equals the next block start', () => {
    expect(b(0).end_s).toBe(b(1).start_s);
    const p = positionAt(song, win, steps, b(0).end_s);
    expect([p.block, p.count, p.step]).toEqual([1, 1, 1]);
    const before = positionAt(song, win, steps, b(0).end_s - 0.01);
    expect([before.block, before.count, before.step]).toEqual([0, 8, 0]);
  });

  it('snaps a read-back time just below a boundary onto it', () => {
    const p = positionAt(song, win, steps, b(1).start_s - BOUNDARY_SNAP_S / 2);
    expect([p.block, p.count]).toEqual([1, 1]);
  });

  it('counts from the labelled beats, not a fixed tempo', () => {
    const beats = song.beats_s.slice(16, 24); // block 2
    beats.forEach((beat, i) => {
      expect(countAt(song, 2, beat)).toBe(i + 1);
      expect(countAt(song, 2, beat + 0.001)).toBe(i + 1);
    });
    // Just before count 5 is still count 4, wherever a fixed BPM would put it.
    expect(countAt(song, 2, beats[4]! - 0.01)).toBe(4);
    // Spacing really is uneven.
    const gaps = beats.slice(1).map((t, i) => Math.round((t - beats[i]!) * 1000));
    expect(new Set(gaps).size).toBeGreaterThan(1);
  });
});

describe('clamping to the window', () => {
  it('clamps a time before the window to its first beat', () => {
    expect(clampToWindow(win, 0)).toBe(win.start_s);
    expect(clampToWindow(win, -5)).toBe(win.start_s);
    const p = positionAt(song, win, steps, 0.1);
    expect([p.time_s, p.block, p.count, p.step, p.at_end]).toEqual([win.start_s, 0, 1, 0, false]);
  });

  it('clamps a time after the window to its final boundary, on the last step', () => {
    for (const t of [win.end_s, win.end_s + 0.5, b(5).end_s, 1e9]) {
      const p = positionAt(song, win, steps, t);
      expect([p.time_s, p.block, p.count, p.step, p.at_end]).toEqual([win.end_s, 3, 8, 2, true]);
    }
  });

  it('reads a non-finite time as the window start', () => {
    expect(clampToWindow(win, Number.NaN)).toBe(win.start_s);
    expect(positionAt(song, win, steps, Number.NaN).block).toBe(0);
  });

  it('never selects a block past the window, even where the song continues', () => {
    const short = playWindow(song, 1);
    expect(positionAt(song, short, [step(0, 0, 1, 'sec-a')], b(1).start_s + 1)).toMatchObject({ block: 0, step: 0, at_end: true });
  });
});

describe('timelineGroups', () => {
  it('groups the window by section, clipped to the window', () => {
    const groups = timelineGroups(song, win, steps);
    expect(groups.map((g) => [g.section_id, g.kind, g.start_block, g.end_block, g.steps.map((s) => s.index)])).toEqual([
      ['sec-a', 'derecho', 0, 2, [0, 1]],
      ['sec-b', 'majao', 2, 4, [2]],
    ]);
  });

  it('clips a section that runs past the window', () => {
    const w = playWindow(song, 3);
    const groups = timelineGroups(song, w, [step(0, 0, 1, 'sec-a'), step(1, 1, 1, 'sec-a'), step(2, 2, 1, 'sec-b')]);
    expect(groups.at(-1)).toMatchObject({ section_id: 'sec-b', start_block: 2, end_block: 3 });
  });

  it('refuses a step that crosses a section boundary', () => {
    expect(() => timelineGroups(song, win, [step(0, 1, 2, 'sec-a')])).toThrow(RangeError);
  });
});

describe('stepTime (keyboard seeking)', () => {
  it('moves by labelled beats and block starts, inside the window', () => {
    expect(stepTime(song, win, b(1).start_s, 1, 'beat')).toBe(song.beats_s[9]);
    expect(stepTime(song, win, song.beats_s[9]! + 0.1, -1, 'beat')).toBe(song.beats_s[9]);
    expect(stepTime(song, win, b(1).start_s + 0.2, 1, 'block')).toBe(b(2).start_s);
    expect(stepTime(song, win, b(1).start_s, -1, 'block')).toBe(b(0).start_s);
  });

  it('stops at the window edges', () => {
    expect(stepTime(song, win, win.start_s, -1, 'block')).toBe(win.start_s);
    expect(stepTime(song, win, b(3).start_s, 1, 'block')).toBe(win.end_s);
    expect(stepTime(song, win, win.end_s, 1, 'beat')).toBe(win.end_s);
    expect(stepTime(song, win, 1e9, -1, 'block')).toBe(b(3).start_s);
  });
});

it('formats clock times', () => {
  expect([formatClock(0), formatClock(9.99), formatClock(65.2)]).toEqual(['0:00', '0:09', '1:05']);
});
