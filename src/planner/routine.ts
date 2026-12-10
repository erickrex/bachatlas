// Routine data contract shared by the planner, the independent validator,
// replacement and the UI (plan §7, §9).
//
// This file holds types and plain constants only. It contains no planning or
// validation logic, so the validator can import it without depending on
// planner code (task 12).
import type { MOVE_COUNTS, SECTION_KINDS, STYLES } from '../catalog/schema.ts';
import type { QueryTrace } from '../graph/queries.ts';

export type Style = (typeof STYLES)[number];
export type MoveCounts = (typeof MOVE_COUNTS)[number];
export type SectionKind = (typeof SECTION_KINDS)[number];

/** Beam width from plan §9. */
export const BEAM_WIDTH = 8;

/** What the user asks for. Nothing in it is ever relaxed to make a routine fit. */
export interface RoutineRequest {
  /** `SongMap.id` of the excerpt. */
  song_id: string;
  /** Number of eight-count blocks, taken from the start of the excerpt. */
  blocks: number;
  /** Highest `level_rank` allowed: beginner 0, intermediate 1, advanced 2. */
  max_level: 0 | 1 | 2;
  style: Style;
  start_state: string;
  /** Allowed resting state for the final move. Defaults to `start_state`. */
  end_state: string;
  /** Move IDs that must not appear. */
  exclude: string[];
  /** Reproducible random seed (32-bit unsigned integer). */
  seed: number;
}

/** One move placed on the timeline. */
export interface RoutineStep {
  /** Position in the routine, 0-based. */
  index: number;
  move_id: string;
  /** First block the move occupies. */
  start_block: number;
  /** 1 for an 8-count move, 2 for a 16-count move. */
  block_count: 1 | 2;
  counts: MoveCounts;
  entry_state: string;
  exit_state: string;
  /** `CAN_FOLLOW` id from the previous step, or null for the first step. */
  pair_in: string | null;
  /** Section the step sits in (it never crosses a section boundary). */
  section_id: string;
  section_kind: SectionKind;
}

export interface Routine {
  request: RoutineRequest;
  /** `graph.json` catalog hash the routine was planned against. */
  catalog_hash: string;
  steps: RoutineStep[];
  /** Always equals `request.blocks` for a valid routine. */
  total_blocks: number;
}

/** Why no routine (or no replacement) could be produced. */
export type FailureCode =
  | 'unknown-song'
  | 'not-enough-blocks'
  | 'unknown-state'
  | 'no-first-move'
  | 'no-complete-routine'
  | 'invalid-request'
  | 'no-replacement'
  | 'validation-failed';

export interface Failure {
  code: FailureCode;
  message: string;
  /** Explicit changes the user may choose, e.g. another length or removing an exclusion. */
  suggestions: string[];
}

export type PlanResult =
  | { ok: true; routine: Routine; traces: QueryTrace[] }
  | { ok: false; failure: Failure; traces: QueryTrace[] };
