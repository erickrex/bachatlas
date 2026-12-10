// The routine planner (plan §7, §9; R1.1–R1.4, R2.4).
//
// The planner reads the graph only through the query pack, by way of an
// injected runner: the browser passes `GraphClient.query`, tests pass the WASM
// engine in-process. Every query that runs is recorded as a QueryTrace.
//
// 1. Explore: `first-move` from the start state, then `follow-up-exit` for
//    every reachable move. Results are cached for the request.
// 2. Feasibility: for each (move, block cursor), whether the requested ending
//    (final move exits in `end_state`, exactly `blocks` blocks filled) is
//    reachable with the same level, style, exclusions, section boundaries and
//    approved pairs. Repetition never affects it.
// 3. Beam search (width BEAM_WIDTH) over block cursors. Every retained choice
//    is proven completable by step 2, so a feasible request always yields a
//    routine. Ranking: reviewed pair score, section fit, energy, repetition,
//    accent bonus, a small seeded jitter, then move IDs as a stable tie-break.
//
// Moves may follow each other only through rows the pack returns, which
// require an approved CAN_FOLLOW with extra_counts = 0. There is no fallback
// through matching states, and nothing in a request is ever relaxed: when no
// routine exists the result is a Failure whose suggestions were each checked
// by re-running feasibility, never applied.
//
// This module must not import the independent validator (task 12).
import { z } from 'zod';
import { LEVELS, MoveId, type SongMap, StateId, STYLES } from '../catalog/schema.ts';
import {
  bindQuery,
  decodeRows,
  type GraphMove,
  type GraphPair,
  type PackStatement,
  type QueryId,
  type QueryRow,
  type QueryTrace,
  traceOf,
} from '../graph/queries.ts';
import type { QueryResult } from '../graph/protocol.ts';
import {
  BEAM_WIDTH,
  type Failure,
  type FailureCode,
  type PlanResult,
  type Routine,
  type RoutineRequest,
  type RoutineStep,
  type SectionKind,
  type Style,
} from './routine.ts';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** Runs one query-pack statement: `GraphClient.query` in the browser, the WASM engine in tests. */
export type QueryRunner = (statement: PackStatement) => Promise<QueryResult>;

/** The parts of a song map the planner reads. */
export type PlanSong = Pick<SongMap, 'id' | 'blocks' | 'sections' | 'phrase_end_blocks'>;

export interface PlanContext {
  run: QueryRunner;
  song: PlanSong;
  /** `graph.json` catalog hash, copied into the routine. */
  catalog_hash: string;
}

/** A request as the UI sends it. `end_state` defaults to `start_state`. */
export type PlanInput = Omit<RoutineRequest, 'end_state'> & { end_state?: string };

// ---------------------------------------------------------------------------
// Scoring (plan §9)
// ---------------------------------------------------------------------------

/**
 * Score weights. Per-block terms are multiplied by the move's block count, so
 * sequences covering the same blocks compare fairly whatever their durations.
 */
export const SCORE_WEIGHTS = {
  /** Per block, times the reviewed pair score (0 to 1). */
  transition: 1,
  /** Per block, the transition term of the first move, which has no pair. */
  first_move: 0.75,
  /** Per block, when the section's kind is in the move's `sections`. */
  section_fit: 0.5,
  /** Per block, times closeness of the move's energy to the section's target (1 exact, 0 two ranks off). */
  energy: 0.3,
  /** Per step, the same move as the previous step. */
  repeat_last: -0.6,
  /** Per step, the same move within the REPEAT_WINDOW steps before that. */
  repeat_recent: -0.3,
  /** Per step, an `accent` or `phrase_end` move whose last block ends a labelled phrase or section. */
  accent: 0.4,
  /** Per step, a seeded zero-centered value in [-jitter/2, +jitter/2). Varies near-ties without biasing move duration. */
  jitter: 0.1,
} as const;

/** Steps looked back over for the repetition penalty. */
export const REPEAT_WINDOW = 3;

/** Target `energy_rank` per section kind: low 0, medium 1, high 2. */
export const SECTION_ENERGY: Readonly<Record<SectionKind, number>> = {
  intro: 0,
  derecho: 1,
  majao: 1,
  mambo: 2,
  outro: 0,
};

const ACCENT_MOMENTS = ['accent', 'phrase_end'];

/** Seeded PRNG (mulberry32). Same seed, same sequence. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Whether the song map labels block `block` as the end of a phrase or of a section. */
export function endsPhraseOrSection(song: PlanSong, block: number): boolean {
  return song.phrase_end_blocks.includes(block) || song.sections.some((s) => s.end_block - 1 === block);
}

/**
 * Accent bonus: only for a move with `accent` or `phrase_end` in its moments,
 * and only when its last block is a labelled phrase or section ending.
 */
export function accentBonus(move: Pick<GraphMove, 'moments'>, lastBlock: number, song: PlanSong): number {
  if (!move.moments.some((m) => ACCENT_MOMENTS.includes(m))) return 0;
  return endsPhraseOrSection(song, lastBlock) ? SCORE_WEIGHTS.accent : 0;
}

/** Score of one placed step, without jitter. `previous` lists earlier move IDs, oldest first. */
export function scoreStep(args: {
  move: Pick<GraphMove, 'id' | 'counts' | 'sections' | 'moments' | 'energy_rank'>;
  pair: Pick<GraphPair, 'score'> | null;
  start_block: number;
  section_kind: SectionKind;
  previous: readonly string[];
  song: PlanSong;
}): number {
  const { move, pair, start_block, section_kind, previous, song } = args;
  const k = blocksOf(move.counts);
  const w = SCORE_WEIGHTS;
  const transition = pair === null ? w.first_move : w.transition * pair.score;
  const fit = move.sections.includes(section_kind) ? w.section_fit : 0;
  const energy = w.energy * (1 - Math.min(2, Math.abs(move.energy_rank - SECTION_ENERGY[section_kind])) / 2);
  let repetition = 0;
  if (previous.at(-1) === move.id) repetition = w.repeat_last;
  else if (previous.slice(-1 - REPEAT_WINDOW, -1).includes(move.id)) repetition = w.repeat_recent;
  return k * (transition + fit + energy) + repetition + accentBonus(move, start_block + k - 1, song);
}

const blocksOf = (counts: number): 1 | 2 => (counts === 16 ? 2 : 1);

// ---------------------------------------------------------------------------
// Queries, cached per request
// ---------------------------------------------------------------------------

type Filters = { max_level: 0 | 1 | 2; style: Style; exclude: string[] };

/** One way to place a move: the move, its boundary states and the pair into it (null for a first move). */
interface Option {
  move: GraphMove;
  entry: string;
  exit: string;
  pair: GraphPair | null;
}

class Session {
  readonly traces: QueryTrace[] = [];
  private readonly memo = new Map<string, unknown>();
  // Explicit fields, not parameter properties, here and in Feasibility, so
  // Node's type stripping can run this module (the release check's sweep does).
  private readonly run: QueryRunner;
  constructor(run: QueryRunner) {
    this.run = run;
  }

  /** Run a pack statement once per request, record its trace, and decode its rows. */
  async rows<Q extends QueryId>(statement: PackStatement<Q>): Promise<QueryRow<Q>[]> {
    const key = `${statement.id} ${JSON.stringify(statement.params)}`;
    if (this.memo.has(key)) return this.memo.get(key) as QueryRow<Q>[];
    const result = await this.run(statement);
    if (result.id !== statement.id || result.statement !== statement.statement) {
      throw new Error(`The runner returned ${result.id} for ${statement.id}`);
    }
    // traceOf refuses anything that is not the pack's exact statement.
    this.traces.push(traceOf(result));
    const rows = decodeRows(statement.id, result);
    this.memo.set(key, rows);
    return rows;
  }
}

/** The reviewed moves reachable from a start state under one set of filters. */
interface Reach {
  firsts: Option[];
  next: Map<string, Option[]>;
}

async function explore(session: Session, start_state: string, filters: Filters): Promise<Reach> {
  const firsts = (await session.rows(bindQuery('first-move', { start_state, ...filters }))).map(
    (r): Option => ({ move: r.move, entry: r.entry.id, exit: r.exit.id, pair: null }),
  );
  const next = new Map<string, Option[]>();
  let frontier = [...new Set(firsts.map((o) => o.move.id))];
  while (frontier.length > 0) {
    const batch = frontier.filter((id) => !next.has(id));
    if (batch.length === 0) break;
    const results = await Promise.all(
      batch.map((from) => session.rows(bindQuery('follow-up-exit', { from, ...filters }))),
    );
    const upcoming: string[] = [];
    for (let i = 0; i < batch.length; i++) {
      const from = batch[i]!;
      const options = results[i]!.map((r): Option => ({ move: r.move, entry: r.state.id, exit: r.exit.id, pair: r.pair }));
      next.set(from, options);
      for (const o of options) {
        if (!next.has(o.move.id)) upcoming.push(o.move.id);
      }
    }
    frontier = [...new Set(upcoming)];
  }
  return { firsts, next };
}

// ---------------------------------------------------------------------------
// Block layout and feasibility
// ---------------------------------------------------------------------------

/** The first `blocks` blocks of the song, with the section of each. */
interface Layout {
  blocks: number;
  sectionOf: number[];
}

function layoutOf(song: PlanSong, blocks: number): Layout | string {
  const sectionOf: number[] = [];
  for (let b = 0; b < blocks; b++) {
    const i = song.sections.findIndex((s) => s.start_block <= b && b < s.end_block);
    if (i < 0) return `The song map labels no section for block ${b}.`;
    sectionOf.push(i);
  }
  return { blocks, sectionOf };
}

/** A move of `k` blocks may start at `c`: it fits the window and does not cross a section boundary. */
const fits = (layout: Layout, k: number, c: number) =>
  c + k <= layout.blocks && layout.sectionOf[c] === layout.sectionOf[c + k - 1];

class Feasibility {
  private readonly memo = new Map<string, boolean>();
  private readonly reach: Reach;
  readonly layout: Layout;
  private readonly end_state: string;
  constructor(reach: Reach, layout: Layout, end_state: string) {
    this.reach = reach;
    this.layout = layout;
    this.end_state = end_state;
  }

  /** Whether an option placed at `c` fits and can be completed to the requested ending. */
  placeable(o: Option, c: number): boolean {
    const k = blocksOf(o.move.counts);
    return fits(this.layout, k, c) && this.completes(o, c + k);
  }

  /** Whether a routine whose last move so far is `o`, with the cursor at `cursor`, can reach the ending. */
  private completes(o: Option, cursor: number): boolean {
    if (cursor === this.layout.blocks) return o.exit === this.end_state;
    const key = `${o.move.id}@${cursor}`;
    const cached = this.memo.get(key);
    if (cached !== undefined) return cached;
    // The cursor strictly increases, so this recursion is finite even when moves repeat.
    const ok = (this.reach.next.get(o.move.id) ?? []).some((n) => this.placeable(n, cursor));
    this.memo.set(key, ok);
    return ok;
  }

  feasible(): boolean {
    return this.reach.firsts.some((o) => this.placeable(o, 0));
  }
}

// ---------------------------------------------------------------------------
// Beam search
// ---------------------------------------------------------------------------

interface Beam {
  options: Option[];
  starts: number[];
  ids: string[];
  score: number;
}

const compareIds = (a: readonly string[], b: readonly string[]) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  }
  return a.length - b.length;
};

const rank = (a: Beam, b: Beam) => b.score - a.score || compareIds(a.ids, b.ids);

function beamSearch(feas: Feasibility, reach: Reach, song: PlanSong, seed: number): Beam | null {
  const { layout } = feas;
  const random = mulberry32(seed);
  const buckets: Beam[][] = Array.from({ length: layout.blocks + 1 }, () => []);
  buckets[0]!.push({ options: [], starts: [], ids: [], score: 0 });
  for (let c = 0; c < layout.blocks; c++) {
    const beams = buckets[c]!.sort(rank).slice(0, BEAM_WIDTH);
    for (const beam of beams) {
      const last = beam.options.at(-1);
      const candidates = last === undefined ? reach.firsts : (reach.next.get(last.move.id) ?? []);
      for (const o of candidates) {
        // Only choices proven to complete the routine are kept.
        if (!feas.placeable(o, c)) continue;
        const k = blocksOf(o.move.counts);
        const kind = song.sections[layout.sectionOf[c]!]!.kind;
        const step = scoreStep({ move: o.move, pair: o.pair, start_block: c, section_kind: kind, previous: beam.ids, song });
        buckets[c + k]!.push({
          options: [...beam.options, o],
          starts: [...beam.starts, c],
          ids: [...beam.ids, o.move.id],
          score: beam.score + step + SCORE_WEIGHTS.jitter * (random() - 0.5),
        });
      }
    }
  }
  return buckets[layout.blocks]!.sort(rank)[0] ?? null;
}

// ---------------------------------------------------------------------------
// Routine shape
// ---------------------------------------------------------------------------

/** Structural checks on the planner's own output. The independent validator (task 12) checks the full rules. */
function shapeProblem(routine: Routine, song: PlanSong): string | null {
  const { steps, request } = routine;
  let cursor = 0;
  for (const [i, s] of steps.entries()) {
    if (s.index !== i) return `Step ${i} has index ${s.index}.`;
    if (s.start_block !== cursor) return `Step ${i} starts at block ${s.start_block}, expected ${cursor}.`;
    if (s.block_count !== blocksOf(s.counts)) return `Step ${i} has ${s.counts} counts but ${s.block_count} blocks.`;
    const section = song.sections.find((x) => x.id === s.section_id);
    if (!section || s.start_block < section.start_block || s.start_block + s.block_count > section.end_block) {
      return `Step ${i} (${s.move_id}) crosses a section boundary.`;
    }
    if ((i === 0) !== (s.pair_in === null)) return `Step ${i} has an unexpected incoming pair.`;
    if (i > 0 && s.entry_state !== steps[i - 1]!.exit_state) return `Step ${i} does not start where step ${i - 1} ends.`;
    cursor += s.block_count;
  }
  if (cursor !== request.blocks || routine.total_blocks !== request.blocks) {
    return `The routine fills ${cursor} blocks, not ${request.blocks}.`;
  }
  if (steps[0]?.entry_state !== request.start_state) return 'The routine does not start in the start state.';
  if (steps.at(-1)?.exit_state !== request.end_state) return 'The routine does not end in the resting state.';
  return null;
}

// ---------------------------------------------------------------------------
// Request handling
// ---------------------------------------------------------------------------

const PlanInputSchema = z.object({
  song_id: z.string().regex(/\S/),
  blocks: z.int().min(1),
  max_level: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  style: z.enum(STYLES),
  start_state: StateId,
  end_state: StateId.optional(),
  exclude: z.array(MoveId),
  seed: z.int().min(0).max(0xffffffff),
});

const normalize = (input: z.output<typeof PlanInputSchema>): RoutineRequest => ({
  song_id: input.song_id,
  blocks: input.blocks,
  max_level: input.max_level,
  style: input.style,
  start_state: input.start_state,
  end_state: input.end_state ?? input.start_state,
  exclude: [...new Set(input.exclude)].sort(),
  seed: input.seed,
});

const filtersOf = (r: Pick<RoutineRequest, 'max_level' | 'style' | 'exclude'>): Filters => ({
  max_level: r.max_level,
  style: r.style,
  exclude: [...new Set(r.exclude)].sort(),
});

/** Whether `request` (with every field as given) can be completed. Runs feasibility only. */
async function feasibleFor(session: Session, song: PlanSong, request: RoutineRequest): Promise<boolean> {
  if (request.blocks > song.blocks.length) return false;
  const layout = layoutOf(song, request.blocks);
  if (typeof layout === 'string') return false;
  const reach = await explore(session, request.start_state, filtersOf(request));
  return new Feasibility(reach, layout, request.end_state).feasible();
}

const listText = (xs: readonly (string | number)[]) =>
  xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} or ${String(xs.at(-1))}`;

/**
 * Explicit changes that would make the request feasible, each proven by
 * re-running feasibility with that one change. None is applied.
 */
async function suggestions(session: Session, song: PlanSong, request: RoutineRequest): Promise<string[]> {
  const out: string[] = [];

  const lengths: number[] = [];
  for (let n = 1; n <= song.blocks.length; n++) {
    if (n !== request.blocks && (await feasibleFor(session, song, { ...request, blocks: n }))) lengths.push(n);
  }
  if (lengths.length > 0) {
    const nearest = [...lengths].sort((a, b) => Math.abs(a - request.blocks) - Math.abs(b - request.blocks) || a - b);
    const picks = nearest.slice(0, 3).sort((a, b) => a - b);
    const unit = picks.length === 1 && picks[0] === 1 ? 'block' : 'blocks';
    out.push(`Choose ${listText(picks)} ${unit} instead: the same settings can fill ${picks.length === 1 ? 'that length' : 'those lengths'}.`);
  }

  if (request.blocks <= song.blocks.length) {
    let single = false;
    for (const id of request.exclude) {
      if (await feasibleFor(session, song, { ...request, exclude: request.exclude.filter((x) => x !== id) })) {
        out.push(`Remove ${id} from the exclusions.`);
        single = true;
      }
    }
    if (!single && request.exclude.length > 1 && (await feasibleFor(session, song, { ...request, exclude: [] }))) {
      out.push('Clear the exclusions.');
    }
    for (let level = request.max_level + 1; level <= 2; level++) {
      if (await feasibleFor(session, song, { ...request, max_level: level as 0 | 1 | 2 })) {
        out.push(`Allow ${LEVELS[level]} moves.`);
        break;
      }
    }
    if (
      request.end_state !== request.start_state &&
      (await feasibleFor(session, song, { ...request, end_state: request.start_state }))
    ) {
      out.push(`End in the start state ${request.start_state} instead of ${request.end_state}.`);
    }
  }
  return out;
}

/** Whether any reviewed move starts in `state`, at any level and style, with no exclusions. */
async function isStartState(session: Session, state: string): Promise<boolean> {
  for (const style of STYLES) {
    const rows = await session.rows(bindQuery('first-move', { start_state: state, max_level: 2, style, exclude: [] }));
    if (rows.length > 0) return true;
  }
  return false;
}

const fail = (session: Session, code: FailureCode, message: string, suggestions: string[] = []): PlanResult => ({
  ok: false,
  failure: { code, message, suggestions } satisfies Failure,
  traces: session.traces,
});

/**
 * Plan a routine. Resolves to a Failure with a reason when no complete routine
 * exists; rejects only when the graph itself fails (GraphError from the runner).
 */
export async function planRoutine(ctx: PlanContext, input: PlanInput): Promise<PlanResult> {
  const session = new Session(ctx.run);
  const parsed = PlanInputSchema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(request)'}: ${i.message}`);
    return fail(session, 'invalid-request', `The request is not valid: ${issues.join('; ')}`);
  }
  const request = normalize(parsed.data);
  const { song } = ctx;
  if (request.song_id !== song.id) {
    return fail(session, 'unknown-song', `The loaded song map is ${song.id}, not ${request.song_id}.`);
  }
  if (request.blocks > song.blocks.length) {
    return fail(
      session,
      'not-enough-blocks',
      `The excerpt has ${song.blocks.length} complete blocks, so it cannot hold ${request.blocks}.`,
      await suggestions(session, song, request),
    );
  }
  const layout = layoutOf(song, request.blocks);
  if (typeof layout === 'string') return fail(session, 'invalid-request', layout);

  const reach = await explore(session, request.start_state, filtersOf(request));
  if (reach.firsts.length === 0) {
    if (!(await isStartState(session, request.start_state))) {
      return fail(session, 'unknown-state', `No reviewed move starts in ${request.start_state}.`, [
        'Choose one of the start states the setup bar offers.',
      ]);
    }
    return fail(
      session,
      'no-first-move',
      `No reviewed ${request.style} move at ${LEVELS[request.max_level]} level or below starts in ${request.start_state}` +
        (request.exclude.length > 0 ? ` once ${listText(request.exclude)} ${request.exclude.length === 1 ? 'is' : 'are'} excluded.` : '.'),
      await suggestions(session, song, request),
    );
  }

  const feas = new Feasibility(reach, layout, request.end_state);
  if (!feas.feasible()) {
    const reachable = [...reach.firsts, ...[...reach.next.values()].flat()];
    const endReachable = reachable.some((o) => o.exit === request.end_state);
    const reason = endReachable
      ? `No sequence of approved pairs fills exactly ${request.blocks} block${request.blocks === 1 ? '' : 's'} from ${request.start_state} and ends in ${request.end_state} without crossing a section boundary.`
      : `No permitted move reachable from ${request.start_state} ends in ${request.end_state}.`;
    return fail(session, 'no-complete-routine', reason, await suggestions(session, song, request));
  }

  const best = beamSearch(feas, reach, song, request.seed);
  if (best === null) {
    // Unreachable: feasibility guarantees a complete beam. Reported rather than patched.
    return fail(session, 'no-complete-routine', 'The search found no complete routine.');
  }
  const steps: RoutineStep[] = best.options.map((o, index) => {
    const start_block = best.starts[index]!;
    const section = song.sections[layout.sectionOf[start_block]!]!;
    return {
      index,
      move_id: o.move.id,
      start_block,
      block_count: blocksOf(o.move.counts),
      counts: o.move.counts,
      entry_state: o.entry,
      exit_state: o.exit,
      pair_in: o.pair?.id ?? null,
      section_id: section.id,
      section_kind: section.kind,
    };
  });
  const routine: Routine = { request, catalog_hash: ctx.catalog_hash, steps, total_blocks: request.blocks };
  const problem = shapeProblem(routine, song);
  if (problem !== null) return fail(session, 'validation-failed', problem);
  return { ok: true, routine, traces: session.traces };
}

// ---------------------------------------------------------------------------
// Supported choices (setup bar, task 14; feasibility sweep, task 19)
// ---------------------------------------------------------------------------

export interface ChoiceSpace {
  levels: readonly (0 | 1 | 2)[];
  start_states: readonly string[];
  /** Lengths in blocks. Lengths longer than the excerpt are never supported. */
  lengths: readonly number[];
  style: Style;
}

export interface SupportedChoice {
  max_level: 0 | 1 | 2;
  start_state: string;
  blocks: number;
}

/**
 * The level × start state × length combinations that can produce a routine
 * ending in the start state with no exclusions. Feasibility only, so the
 * result does not depend on a seed. In input order.
 */
export async function supportedChoices(
  run: QueryRunner,
  song: PlanSong,
  space: ChoiceSpace,
): Promise<{ choices: SupportedChoice[]; traces: QueryTrace[] }> {
  const session = new Session(run);
  const choices: SupportedChoice[] = [];
  const validLengths = space.lengths.filter((blocks) => Number.isInteger(blocks) && blocks >= 1 && blocks <= song.blocks.length);
  const layouts = new Map<number, Layout>();
  for (const blocks of validLengths) {
    const layout = layoutOf(song, blocks);
    if (typeof layout !== 'string') layouts.set(blocks, layout);
  }
  for (const max_level of space.levels) {
    const filters: Filters = { max_level, style: space.style, exclude: [] };
    for (const start_state of space.start_states) {
      if (!StateId.safeParse(start_state).success) continue;
      if (layouts.size === 0) continue;
      const reach = await explore(session, start_state, filters);
      for (const blocks of validLengths) {
        const layout = layouts.get(blocks);
        if (layout && new Feasibility(reach, layout, start_state).feasible()) {
          choices.push({ max_level, start_state, blocks });
        }
      }
    }
  }
  return { choices, traces: session.traces };
}
