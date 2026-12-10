// Replace one step of a routine (plan §8, §9; R3.1–R3.4).
//
// Replacement keeps the selected step's duration and timeline position and
// does no wider replanning. Candidates come only from the query pack, chosen
// by the step's position:
//
// - middle (a step before and after): `replacement`, an approved pair from
//   the previous move and an approved pair into the next move;
// - first, with a following step: `first-step`, the routine's start state and
//   an approved pair into the next move;
// - last, with a preceding step: `last-step`, an approved pair from the
//   previous move and the routine's resting state;
// - the only step: `only-step`, both boundary rules and no pair.
//
// Every query applies the routine request's level, style and exclusions as
// given, plus the current move, so a different move is offered. Matching
// states never permit a pair: the queries require approved CAN_FOLLOW records
// with zero extra counts, and nothing here falls back to state labels.
//
// Each candidate is pre-checked: the replaced routine (same index, start
// block, block count and section; recomputed incoming pairs for this step and
// the next) must pass the independent validator. `applyReplacement` queries
// and validates again before it returns a new routine. The input routine is
// never mutated, and on any failure it is returned unchanged with a reason.
//
// `stepIndex` is 0-based, as in RoutineStep.index. Messages number steps from
// 1, as the page does ("Step 2 of 4").
import { LEVELS } from '../catalog/schema.ts';
import {
  bindQuery,
  decodeRows,
  type GraphMove,
  type GraphPair,
  type GraphState,
  type PackStatement,
  QUERIES,
  type QueryTrace,
  traceOf,
} from '../graph/queries.ts';
import type { PlanSong, QueryRunner } from './plan.ts';
import type { Failure, FailureCode, Routine, RoutineRequest, RoutineStep } from './routine.ts';
import { type CatalogFacts, validateRoutine, type Violation } from './validate.ts';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface ReplaceContext {
  /** Runs one query-pack statement: `GraphClient.query` in the browser, the WASM engine in tests. */
  run: QueryRunner;
  /** The song map the routine was planned on. */
  song: PlanSong;
  /** Catalog facts from `graph.json` (`catalogFacts`), for the independent validator. */
  facts: CatalogFacts;
}

/** Where the step sits, which decides the query. */
export type StepPosition = 'middle' | 'first' | 'last' | 'only';

export type ReplacementQueryId = 'replacement' | 'first-step' | 'last-step' | 'only-step';

export const QUERY_FOR_POSITION: Readonly<Record<StepPosition, ReplacementQueryId>> = {
  middle: 'replacement',
  first: 'first-step',
  last: 'last-step',
  only: 'only-step',
};

/** One move that may replace the step. */
export interface Candidate {
  move: GraphMove;
  /** The state the move starts in: the previous move's exit, or the routine's start state. */
  entry: GraphState;
  /** The state the move ends in: the next move's entry, or the routine's resting state. */
  exit: GraphState;
  /** Approved pair from the previous move (cue, reasons, reviewer). Null for the first step. */
  incoming: GraphPair | null;
  /** Approved pair into the next move (cue, reasons, reviewer). Null for the last step. */
  outgoing: GraphPair | null;
  /** The step as it would be placed: same index, start block, block count and section. */
  step: RoutineStep;
  /** The query that returned this move. */
  trace: QueryTrace;
}

/** A move the query returned that the validator rejected. Not offered. */
export interface DroppedCandidate {
  move_id: string;
  violations: Violation[];
}

export type CandidatesResult =
  | {
      ok: true;
      position: StepPosition;
      query: ReplacementQueryId;
      /** In the order the query returns them. */
      candidates: Candidate[];
      /** Query rows that failed validation. Empty when graph and facts agree. */
      dropped: DroppedCandidate[];
      traces: QueryTrace[];
    }
  | { ok: false; failure: Failure; dropped: DroppedCandidate[]; traces: QueryTrace[] };

export type ApplyResult =
  | { ok: true; routine: Routine; replaced: Candidate; traces: QueryTrace[] }
  /** `routine` is the input routine, unchanged. */
  | { ok: false; failure: Failure; routine: Routine; traces: QueryTrace[] };

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

type Filters = Pick<RoutineRequest, 'max_level' | 'style' | 'exclude'>;

/** A query row in one shape for all four replacement queries. */
interface Row {
  move: GraphMove;
  entry: GraphState;
  exit: GraphState;
  incoming: GraphPair | null;
  outgoing: GraphPair | null;
}

export function positionOf(routine: Routine, stepIndex: number): StepPosition {
  const last = routine.steps.length - 1;
  if (last === 0) return 'only';
  if (stepIndex === 0) return 'first';
  if (stepIndex === last) return 'last';
  return 'middle';
}

/** The pack statement for replacing step `i` under `filters`. The current move is always excluded. */
function statementFor(routine: Routine, i: number, filters: Filters): PackStatement {
  const { steps, request } = routine;
  const step = steps[i]!;
  const f = {
    max_level: filters.max_level,
    style: filters.style,
    exclude: [...filters.exclude, step.move_id],
    counts: step.counts,
  };
  switch (positionOf(routine, i)) {
    case 'middle':
      return bindQuery('replacement', { before: steps[i - 1]!.move_id, after: steps[i + 1]!.move_id, ...f });
    case 'first':
      return bindQuery('first-step', { start_state: request.start_state, after: steps[i + 1]!.move_id, ...f });
    case 'last':
      return bindQuery('last-step', { before: steps[i - 1]!.move_id, end_state: request.end_state, ...f });
    case 'only':
      return bindQuery('only-step', { start_state: request.start_state, end_state: request.end_state, ...f });
  }
}

async function runRows(run: QueryRunner, statement: PackStatement, traces: QueryTrace[]): Promise<{ rows: Row[]; trace: QueryTrace }> {
  const result = await run(statement);
  if (result.id !== statement.id || result.statement !== statement.statement) {
    throw new Error(`The runner returned ${result.id} for ${statement.id}`);
  }
  // traceOf refuses anything that is not the pack's exact statement.
  const trace = traceOf(result);
  traces.push(trace);
  let rows: Row[];
  switch (statement.id) {
    case 'replacement':
      rows = decodeRows('replacement', result);
      break;
    case 'first-step':
      rows = decodeRows('first-step', result).map((r) => ({ ...r, incoming: null }));
      break;
    case 'last-step':
      rows = decodeRows('last-step', result).map((r) => ({ ...r, outgoing: null }));
      break;
    case 'only-step':
      rows = decodeRows('only-step', result).map((r) => ({ ...r, incoming: null, outgoing: null }));
      break;
    default:
      throw new Error(`${statement.id} is not a replacement query`);
  }
  return { rows, trace };
}

// ---------------------------------------------------------------------------
// Building and checking the replaced routine
// ---------------------------------------------------------------------------

/**
 * The routine with step `i` replaced by `row`'s move. Index, start block,
 * duration and section stay; the step's states and incoming pair, and the next
 * step's incoming pair, come from the row. Returns new objects throughout.
 */
function replacedRoutine(routine: Routine, i: number, row: Row, request: RoutineRequest = routine.request): Routine {
  const old = routine.steps[i]!;
  const step: RoutineStep = {
    ...old,
    move_id: row.move.id,
    entry_state: row.entry.id,
    exit_state: row.exit.id,
    pair_in: i === 0 ? null : (row.incoming?.id ?? null),
  };
  const steps = routine.steps.map((s, j) => {
    if (j === i) return step;
    if (j === i + 1) return { ...s, pair_in: row.outgoing?.id ?? null };
    return { ...s };
  });
  return { ...routine, request: { ...request, exclude: [...request.exclude] }, steps };
}

const violationText = (violations: readonly Violation[], max = 3) =>
  violations.slice(0, max).map((v) => v.message).join('; ') + (violations.length > max ? `; and ${violations.length - max} more` : '');

const failure = (code: FailureCode, message: string, suggestions: string[] = []): Failure => ({ code, message, suggestions });

/** Step index in range, and the routine as given passes the validator. */
function precheck(ctx: ReplaceContext, routine: Routine, stepIndex: number): Failure | null {
  if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= routine.steps.length) {
    return failure('invalid-request', `Step index ${stepIndex} is not in the routine, which has ${routine.steps.length} steps.`);
  }
  const verdict = validateRoutine(routine, ctx.facts, ctx.song);
  if (!verdict.ok) {
    return failure(
      'validation-failed',
      `The routine does not pass validation, so step ${stepIndex + 1} cannot be replaced: ${violationText(verdict.violations)}`,
    );
  }
  return null;
}

// ---------------------------------------------------------------------------
// Explanations
// ---------------------------------------------------------------------------

const listText = (xs: readonly string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} or ${xs.at(-1)!}`);

/** What the position's query requires, in words. */
function requirement(routine: Routine, i: number): string {
  const { steps, request } = routine;
  switch (positionOf(routine, i)) {
    case 'middle':
      return `has approved pairs both from ${steps[i - 1]!.move_id} before it and into ${steps[i + 1]!.move_id} after it`;
    case 'first':
      return `starts in the start state ${request.start_state} and has an approved pair into ${steps[i + 1]!.move_id} after it`;
    case 'last':
      return `has an approved pair from ${steps[i - 1]!.move_id} before it and ends in the resting state ${request.end_state}`;
    case 'only':
      return `starts in the start state ${request.start_state} and ends in the resting state ${request.end_state}`;
  }
}

function movesText(routine: Routine, i: number): string {
  const { request } = routine;
  const step = routine.steps[i]!;
  return `reviewed ${step.counts}-count ${request.style} move at ${LEVELS[request.max_level]} level or below`;
}

function exclusionText(request: RoutineRequest): string {
  if (request.exclude.length === 0) return '';
  return ` once ${listText(request.exclude)} ${request.exclude.length === 1 ? 'is' : 'are'} excluded`;
}

/** Whether the query, with `request` in place of the routine's, offers a move whose routine validates. */
async function offersUnder(ctx: ReplaceContext, routine: Routine, i: number, request: RoutineRequest, traces: QueryTrace[]): Promise<boolean> {
  const { rows } = await runRows(ctx.run, statementFor(routine, i, request), traces);
  return rows.some((row) => validateRoutine(replacedRoutine(routine, i, row, request), ctx.facts, ctx.song).ok);
}

/**
 * Explicit changes the user may choose, each proven by re-running the query
 * with that one change and validating the result. None is applied.
 */
async function suggestions(ctx: ReplaceContext, routine: Routine, i: number, traces: QueryTrace[]): Promise<string[]> {
  const { request } = routine;
  const out: string[] = [];
  for (const id of request.exclude) {
    const without = { ...request, exclude: request.exclude.filter((x) => x !== id) };
    if (await offersUnder(ctx, routine, i, without, traces)) out.push(`Remove ${id} from the exclusions.`);
  }
  for (let level = request.max_level + 1; level <= 2; level++) {
    if (await offersUnder(ctx, routine, i, { ...request, max_level: level as 0 | 1 | 2 }, traces)) {
      out.push(`Allow ${LEVELS[level]} moves.`);
      break;
    }
  }
  out.push('Generate the routine again with another seed; different neighbouring moves may allow a replacement here.');
  return out;
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

/**
 * The moves that may replace step `stepIndex`, in query order, each with its
 * incoming and outgoing pair records and the query trace. Resolves to a
 * `no-replacement` Failure with a reason when there are none; rejects only
 * when the graph itself fails (GraphError from the runner).
 */
export async function replacementCandidates(ctx: ReplaceContext, routine: Routine, stepIndex: number): Promise<CandidatesResult> {
  const traces: QueryTrace[] = [];
  const pre = precheck(ctx, routine, stepIndex);
  if (pre !== null) return { ok: false, failure: pre, dropped: [], traces };

  const position = positionOf(routine, stepIndex);
  const statement = statementFor(routine, stepIndex, routine.request);
  const { rows, trace } = await runRows(ctx.run, statement, traces);

  const candidates: Candidate[] = [];
  const dropped: DroppedCandidate[] = [];
  for (const row of rows) {
    const next = replacedRoutine(routine, stepIndex, row);
    const verdict = validateRoutine(next, ctx.facts, ctx.song);
    if (!verdict.ok) {
      dropped.push({ move_id: row.move.id, violations: verdict.violations });
      continue;
    }
    candidates.push({ ...row, step: next.steps[stepIndex]!, trace });
  }

  if (candidates.length > 0) {
    return { ok: true, position, query: QUERY_FOR_POSITION[position], candidates, dropped, traces };
  }

  const current = routine.steps[stepIndex]!.move_id;
  const head = `No replacement for step ${stepIndex + 1} (${current})`;
  if (dropped.length > 0) {
    // The graph and the catalog facts disagree. Reported, never patched.
    const ids = dropped.map((d) => d.move_id);
    return {
      ok: false,
      failure: failure(
        'no-replacement',
        `${head}: the ${QUERIES[statement.id].title.toLowerCase()} query returned ${listText(ids)}, but ${ids.length === 1 ? 'it fails' : 'they fail'} validation: ${violationText(dropped.flatMap((d) => d.violations))}`,
      ),
      dropped,
      traces,
    };
  }
  const message = `${head}: no other ${movesText(routine, stepIndex)} ${requirement(routine, stepIndex)}${exclusionText(routine.request)}.`;
  return {
    ok: false,
    failure: failure('no-replacement', message, await suggestions(ctx, routine, stepIndex, traces)),
    dropped,
    traces,
  };
}

/**
 * Replace step `stepIndex` with `moveId`. The move must be one the position's
 * query offers, and the whole replaced routine must pass the validator.
 * Otherwise the input routine is returned unchanged with the reason. The
 * input is never mutated.
 */
export async function applyReplacement(ctx: ReplaceContext, routine: Routine, stepIndex: number, moveId: string): Promise<ApplyResult> {
  const traces: QueryTrace[] = [];
  const refuse = (f: Failure): ApplyResult => ({ ok: false, failure: f, routine, traces });

  const pre = precheck(ctx, routine, stepIndex);
  if (pre !== null) return refuse(pre);
  const current = routine.steps[stepIndex]!.move_id;
  if (moveId === current) return refuse(failure('invalid-request', `Step ${stepIndex + 1} already is ${moveId}.`));

  const statement = statementFor(routine, stepIndex, routine.request);
  const { rows, trace } = await runRows(ctx.run, statement, traces);
  const row = rows.find((r) => r.move.id === moveId);
  if (row === undefined) {
    return refuse(
      failure(
        'no-replacement',
        `${moveId} cannot replace step ${stepIndex + 1} (${current}): it is not a ${movesText(routine, stepIndex)} that ${requirement(routine, stepIndex)}${exclusionText(routine.request)}.`,
      ),
    );
  }

  const next = replacedRoutine(routine, stepIndex, row);
  const verdict = validateRoutine(next, ctx.facts, ctx.song);
  if (!verdict.ok) {
    return refuse(
      failure('validation-failed', `Replacing step ${stepIndex + 1} (${current}) with ${moveId} fails validation: ${violationText(verdict.violations)}`),
    );
  }
  return { ok: true, routine: next, replaced: { ...row, step: next.steps[stepIndex]!, trace }, traces };
}
