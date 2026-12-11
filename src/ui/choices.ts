// Setup-bar options and the shareable request in the URL hash (plan §3, §11; R1.3, R1.5).
//
// The setup bar offers only combinations in the `supportedChoices` result for
// the chosen song: each one was proven feasible by the planner's own
// feasibility check against the loaded graph. Nothing here widens that set.
import type { SupportedChoice } from '../planner/plan.ts';

/** Lengths the MVP offers, in eight-count blocks (plan §3). */
export const LENGTHS = [4, 8, 12] as const;

/** The supported lengths a song has enough complete blocks for. */
export const lengthsForSong = (song: { blocks: readonly unknown[] }): number[] =>
  LENGTHS.filter((n) => n <= song.blocks.length);

export type Level = SupportedChoice['max_level'];

export interface Selection {
  max_level: Level;
  start_state: string;
  blocks: number;
}

const unique = <T>(values: T[]): T[] => [...new Set(values)];

/** Levels with at least one supported combination, in the order given. */
export const levelsOf = (choices: readonly SupportedChoice[]): Level[] => unique(choices.map((c) => c.max_level));

/** Start states supported at `level`. */
export const statesFor = (choices: readonly SupportedChoice[], level: Level): string[] =>
  unique(choices.filter((c) => c.max_level === level).map((c) => c.start_state));

/** Lengths supported at `level` from `state`, ascending. */
export const lengthsFor = (choices: readonly SupportedChoice[], level: Level, state: string): number[] =>
  unique(choices.filter((c) => c.max_level === level && c.start_state === state).map((c) => c.blocks)).sort((a, b) => a - b);

export const isSupported = (choices: readonly SupportedChoice[], s: Selection): boolean =>
  choices.some((c) => c.max_level === s.max_level && c.start_state === s.start_state && c.blocks === s.blocks);

/**
 * A supported selection that keeps as much of `wanted` as possible: its level
 * if supported, then its start state, then its length. Null when nothing is
 * supported. The result is always one of `choices`.
 */
export function reconcile(choices: readonly SupportedChoice[], wanted: Partial<Selection> = {}): Selection | null {
  const levels = levelsOf(choices);
  if (levels.length === 0) return null;
  const max_level = wanted.max_level !== undefined && levels.includes(wanted.max_level) ? wanted.max_level : levels[0]!;
  const states = statesFor(choices, max_level);
  const start_state = wanted.start_state !== undefined && states.includes(wanted.start_state) ? wanted.start_state : states[0]!;
  const lengths = lengthsFor(choices, max_level, start_state);
  const blocks = wanted.blocks !== undefined && lengths.includes(wanted.blocks) ? wanted.blocks : lengths[0]!;
  return { max_level, start_state, blocks };
}

/**
 * Showcase default when the user has not chosen options yet: prefers an 8-block
 * intermediate routine from open two-hand hold so turns, Cross-Body Lead and
 * Shadow transitions appear right away, falling back cleanly via `reconcile`.
 */
export function defaultSelection(choices: readonly SupportedChoice[], wanted: Partial<Selection> = {}): Selection | null {
  const hasWanted = wanted.max_level !== undefined || wanted.start_state !== undefined || wanted.blocks !== undefined;
  if (hasWanted) return reconcile(choices, wanted);
  const preferred: Partial<Selection> = { max_level: 1, start_state: 'S_OPEN_TWO', blocks: 8 };
  return reconcile(choices, preferred);
}

// ---------------------------------------------------------------------------
// Seed
// ---------------------------------------------------------------------------

export const MAX_SEED = 0xffffffff;

/** A seed typed by the user: a whole number from 0 to 4294967295, else null. */
export function parseSeed(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,10}$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return n <= MAX_SEED ? n : null;
}

/** A fresh random seed. */
export function randomSeed(): number {
  const buffer = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buffer);
  return buffer[0]!;
}

// ---------------------------------------------------------------------------
// URL hash: #song=<id>&level=<0-2>&start=<state>&blocks=<n>&seed=<n>
// ---------------------------------------------------------------------------

export interface HashRequest {
  song?: string;
  max_level?: Level;
  start_state?: string;
  blocks?: number;
  seed?: number;
}

/** Read the request from a location hash. Unknown or malformed fields are ignored. */
export function parseHash(hash: string): HashRequest {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const out: HashRequest = {};
  const song = params.get('song');
  if (song !== null && /^[a-z0-9][a-z0-9-]*$/.test(song)) out.song = song;
  const level = params.get('level');
  if (level === '0' || level === '1' || level === '2') out.max_level = Number(level) as Level;
  const start = params.get('start');
  if (start !== null && /^S_[A-Z0-9_]+$/.test(start)) out.start_state = start;
  const blocks = params.get('blocks');
  if (blocks !== null && /^\d{1,3}$/.test(blocks) && Number(blocks) > 0) out.blocks = Number(blocks);
  const seed = params.get('seed');
  if (seed !== null) {
    const parsed = parseSeed(seed);
    if (parsed !== null) out.seed = parsed;
  }
  return out;
}

/** The hash for a complete request. */
export function formatHash(r: Required<HashRequest>): string {
  const params = new URLSearchParams({
    song: r.song,
    level: String(r.max_level),
    start: r.start_state,
    blocks: String(r.blocks),
    seed: String(r.seed),
  });
  return `#${params.toString()}`;
}

/** Whether a parsed hash names a complete request. */
export const isCompleteHash = (h: HashRequest): h is Required<HashRequest> =>
  h.song !== undefined && h.max_level !== undefined && h.start_state !== undefined && h.blocks !== undefined && h.seed !== undefined;
