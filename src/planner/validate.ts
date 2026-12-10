// Independent routine validator (plan §9; R2.1, R2.4, R3.4).
//
// Checks a `Routine` against plain catalog facts and the song map. It does not
// use planner code, the query pack or Relate: the facts come straight from the
// `load` plan parameters in `public/data/graph.json` (the same UNWIND rows a
// worker loads into the engine), parsed here with their own schemas.
//
// Rules (plan §9), each with its own violation code:
// - Every move and boundary state exists and is reviewed.
// - Every adjacent pair has an approved CAN_FOLLOW record (reviewed,
//   extra_counts 0, a non-blank cue, reviewer metadata) AND exact matching
//   boundaries. Matching states without a pair record fail: there is no
//   state-label fallback, and a pair record never excuses a state mismatch.
// - Every move respects the requested level, style and exclusions. Nothing is
//   relaxed.
// - Every move lasts 8 or 16 counts, its block count agrees, it starts on a
//   block boundary and the steps run contiguously from block 0.
// - The steps fill exactly the requested blocks, which fit in the song map. No
//   move crosses a section boundary, and each step names its real section.
// - The first move starts in the requested start state and the last move ends
//   in the requested resting state.
// - The step's recorded states, counts and incoming pair agree with the
//   catalog, and the routine was planned against this catalog hash.
//
// Every violation is returned, not just the first. Step numbers in `step` and
// in messages are the 0-based `RoutineStep.index` positions.
import { z } from 'zod';
import { MOVE_COUNTS, SECTION_KINDS, STYLES } from '../catalog/schema.ts';
import type { Routine } from './routine.ts';

// ---------------------------------------------------------------------------
// Result
// ---------------------------------------------------------------------------

export const VIOLATION_CODES = [
  'malformed-routine',
  'malformed-song-map',
  'catalog-hash-mismatch',
  'unknown-song',
  'exceeds-song',
  'empty-routine',
  'step-index-mismatch',
  'unknown-move',
  'move-not-reviewed',
  'move-boundaries',
  'unknown-state',
  'state-not-reviewed',
  'step-state-mismatch',
  'level-exceeded',
  'style-mismatch',
  'excluded-move',
  'unsupported-duration',
  'counts-mismatch',
  'block-count-mismatch',
  'off-block-boundary',
  'not-contiguous',
  'total-blocks-mismatch',
  'crosses-section',
  'section-mismatch',
  'no-approved-pair',
  'pair-not-reviewed',
  'pair-extra-counts',
  'pair-no-cue',
  'pair-no-reviewer',
  'pair-in-mismatch',
  'boundary-mismatch',
  'start-state-mismatch',
  'end-state-mismatch',
] as const;
export type ViolationCode = (typeof VIOLATION_CODES)[number];

export interface Violation {
  code: ViolationCode;
  /** `RoutineStep.index` of the offending step; for a pair, the later step. */
  step?: number;
  message: string;
}

export type ValidationResult = { ok: true } | { ok: false; violations: Violation[] };

// ---------------------------------------------------------------------------
// Catalog facts from graph.json
// ---------------------------------------------------------------------------

export interface StateFact {
  id: string;
  reviewed: boolean;
}

export interface MoveFact {
  id: string;
  title: string;
  level_rank: number;
  styles: string[];
  counts: number;
  reviewed: boolean;
  /** STARTS_IN targets. A valid catalog has exactly one. */
  entry: string[];
  /** ENDS_IN targets. A valid catalog has exactly one. */
  exit: string[];
}

export interface PairFact {
  id: string;
  from: string;
  to: string;
  score: number;
  extra_counts: number;
  cue: string | null;
  reviewed: boolean;
  reviewer: string | null;
  reviewed_at: string | null;
}

export interface CatalogFacts {
  catalog_hash: string;
  states: ReadonlyMap<string, StateFact>;
  moves: ReadonlyMap<string, MoveFact>;
  /** Keyed by `pairKey(from, to)`. Only explicit CAN_FOLLOW rows; never derived from states. */
  pairs: ReadonlyMap<string, PairFact>;
}

export const pairKey = (from: string, to: string) => `${from}->${to}`;

export class CatalogFactsError extends Error {
  constructor(message: string) {
    super(`graph.json: ${message}`);
    this.name = 'CatalogFactsError';
  }
}

// The load statements and parameter names written by scripts/build_graph.ts.
const LOADS = {
  states: { id: 'graph-load-states', param: 'states' },
  moves: { id: 'graph-load-moves', param: 'moves' },
  startsIn: { id: 'graph-load-starts-in', param: 'starts_in' },
  endsIn: { id: 'graph-load-ends-in', param: 'ends_in' },
  canFollow: { id: 'graph-load-can-follow', param: 'can_follow' },
} as const;

const GraphFileShape = z.looseObject({
  format: z.literal('bachatlas-graph'),
  format_version: z.literal(1),
  catalog_hash: z.string().regex(/^[0-9a-f]{64}$/),
  load: z.looseObject({
    statements: z.array(
      z.looseObject({ id: z.string(), params: z.record(z.string(), z.unknown()).nullable() }),
    ),
  }),
});
// A null property in the load parameters leaves the graph property unset, so
// review flags may be null; the validator treats anything but `true` as unreviewed.
const StateRow = z.looseObject({ id: z.string(), reviewed: z.boolean().nullable() });
const MoveRow = z.looseObject({
  id: z.string(),
  title: z.string(),
  level_rank: z.int(),
  styles: z.array(z.string()),
  counts: z.int(),
  reviewed: z.boolean().nullable(),
});
const BoundaryRow = z.looseObject({ move: z.string(), state: z.string() });
const PairRow = z.looseObject({
  id: z.string(),
  from: z.string(),
  to: z.string(),
  score: z.number(),
  extra_counts: z.int(),
  cue: z.string().nullable(),
  reviewed: z.boolean().nullable(),
  reviewer: z.string().nullable(),
  reviewed_at: z.string().nullable(),
});

function rows<T extends z.ZodType>(
  statements: { id: string; params: Record<string, unknown> | null }[],
  load: { id: string; param: string },
  row: T,
): z.infer<T>[] {
  const found = statements.filter((s) => s.id === load.id);
  if (found.length !== 1) throw new CatalogFactsError(`expected one ${load.id} statement, found ${found.length}`);
  const parsed = z.array(row).safeParse(found[0]!.params?.[load.param]);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new CatalogFactsError(`${load.id} $${load.param}.${issue.path.join('.')}: ${issue.message}`);
  }
  return parsed.data;
}

function uniqueIds<T>(name: string, records: T[], key: (r: T) => string): void {
  const seen = new Set<string>();
  for (const r of records) {
    const k = key(r);
    if (seen.has(k)) throw new CatalogFactsError(`duplicate ${name} ${k}`);
    seen.add(k);
  }
}

/**
 * Parse the catalog facts from a `graph.json` value. The result holds what
 * the load plan creates: a boundary or pair row whose endpoints do not exist
 * creates nothing in the graph (its MATCH finds no node), so it is left out
 * here too. Throws CatalogFactsError when the file does not have the
 * expected shape or repeats an ID or pair.
 */
export function catalogFacts(graphJson: unknown): CatalogFacts {
  const file = GraphFileShape.safeParse(graphJson);
  if (!file.success) {
    const issue = file.error.issues[0]!;
    throw new CatalogFactsError(`${issue.path.join('.') || '(file)'}: ${issue.message}`);
  }
  const statements = file.data.load.statements;
  const stateRows = rows(statements, LOADS.states, StateRow);
  const moveRows = rows(statements, LOADS.moves, MoveRow);
  const startsIn = rows(statements, LOADS.startsIn, BoundaryRow);
  const endsIn = rows(statements, LOADS.endsIn, BoundaryRow);
  const pairRows = rows(statements, LOADS.canFollow, PairRow);

  uniqueIds('state', stateRows, (s) => s.id);
  uniqueIds('move', moveRows, (m) => m.id);
  uniqueIds('CAN_FOLLOW id', pairRows, (p) => p.id);
  uniqueIds('CAN_FOLLOW pair', pairRows, (p) => pairKey(p.from, p.to));

  const states = new Map<string, StateFact>(stateRows.map((s) => [s.id, { id: s.id, reviewed: s.reviewed === true }]));
  const moves = new Map<string, MoveFact>(
    moveRows.map((m) => [
      m.id,
      {
        id: m.id,
        title: m.title,
        level_rank: m.level_rank,
        styles: [...m.styles],
        counts: m.counts,
        reviewed: m.reviewed === true,
        entry: [],
        exit: [],
      },
    ]),
  );
  for (const [list, key] of [
    [startsIn, 'entry'],
    [endsIn, 'exit'],
  ] as const) {
    for (const r of list) {
      const m = moves.get(r.move);
      if (m && states.has(r.state)) m[key].push(r.state);
    }
  }
  const pairs = new Map<string, PairFact>();
  for (const p of pairRows) {
    if (!moves.has(p.from) || !moves.has(p.to)) continue;
    pairs.set(pairKey(p.from, p.to), {
      id: p.id,
      from: p.from,
      to: p.to,
      score: p.score,
      extra_counts: p.extra_counts,
      cue: p.cue,
      reviewed: p.reviewed === true,
      reviewer: p.reviewer,
      reviewed_at: p.reviewed_at,
    });
  }
  return { catalog_hash: file.data.catalog_hash, states, moves, pairs };
}

// ---------------------------------------------------------------------------
// Song facts
// ---------------------------------------------------------------------------

/** The parts of a `SongMap` the validator reads. A full SongMap satisfies it. */
export interface SongFacts {
  id: string;
  blocks: readonly { index: number }[];
  sections: readonly { id: string; kind: string; start_block: number; end_block: number }[];
}

const SongShape = z.looseObject({
  id: z.string(),
  blocks: z.array(z.looseObject({ index: z.int().nonnegative() })),
  sections: z.array(
    z.looseObject({
      id: z.string(),
      kind: z.enum(SECTION_KINDS),
      start_block: z.int().nonnegative(),
      end_block: z.int().nonnegative(),
    }),
  ),
});

// ---------------------------------------------------------------------------
// Routine shape
// ---------------------------------------------------------------------------

// Shape only. Values that a rule judges (counts, block_count, start_block,
// section labels) are left loose here so the rule reports them by name.
const RoutineShape = z.looseObject({
  request: z.looseObject({
    song_id: z.string(),
    blocks: z.int().positive(),
    max_level: z.union([z.literal(0), z.literal(1), z.literal(2)]),
    style: z.enum(STYLES),
    start_state: z.string(),
    end_state: z.string(),
    exclude: z.array(z.string()),
    seed: z.int().nonnegative().max(0xffffffff),
  }),
  catalog_hash: z.string(),
  steps: z.array(
    z.looseObject({
      index: z.int(),
      move_id: z.string(),
      start_block: z.number(),
      block_count: z.int(),
      counts: z.int(),
      entry_state: z.string(),
      exit_state: z.string(),
      pair_in: z.string().nullable(),
      section_id: z.string(),
      section_kind: z.string(),
    }),
  ),
  total_blocks: z.int(),
});

const issues = (error: z.ZodError) =>
  error.issues.map((i) => `${i.path.length > 0 ? i.path.join('.') : '(value)'}: ${i.message}`);

const blank = (value: string | null) => value === null || !/\S/.test(value);
const isoDate = z.iso.date();
const SUPPORTED_COUNTS: readonly number[] = MOVE_COUNTS;
const BLOCK_COUNTS = 8;

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** Check a routine against the catalog facts and the song map. Returns every violation. */
export function validateRoutine(routine: Routine, facts: CatalogFacts, song: SongFacts): ValidationResult {
  const shape = RoutineShape.safeParse(routine);
  if (!shape.success) {
    return {
      ok: false,
      violations: issues(shape.error).map((message) => ({ code: 'malformed-routine', message: `Routine ${message}` })),
    };
  }
  const songShape = SongShape.safeParse(song);
  if (!songShape.success) {
    return {
      ok: false,
      violations: issues(songShape.error).map((message) => ({ code: 'malformed-song-map', message: `Song map ${message}` })),
    };
  }

  const v: Violation[] = [];
  const add = (code: ViolationCode, message: string, step?: number) =>
    v.push(step === undefined ? { code, message } : { code, step, message });
  const { request, steps } = routine;

  // Catalog and song identity.
  if (routine.catalog_hash !== facts.catalog_hash) {
    add('catalog-hash-mismatch', `Routine was planned against catalog ${routine.catalog_hash}, but graph.json holds ${facts.catalog_hash}`);
  }
  if (request.song_id !== song.id) {
    add('unknown-song', `Request names song ${request.song_id}, but the song map is ${song.id}`);
  }
  const songBlocks = song.blocks.length;
  if (request.blocks > songBlocks) {
    add('exceeds-song', `Request asks for ${request.blocks} blocks, but the song map has ${songBlocks}`);
  }

  // Requested boundary states.
  for (const [label, id] of [
    ['start state', request.start_state],
    ['resting state', request.end_state],
  ] as const) {
    const s = facts.states.get(id);
    if (!s) add('unknown-state', `Requested ${label} ${id} is not in the catalog`);
    else if (!s.reviewed) add('state-not-reviewed', `Requested ${label} ${id} is not reviewed`);
  }

  if (steps.length === 0) {
    add('empty-routine', 'Routine has no steps');
    return { ok: false, violations: v };
  }

  // Per step: the move, its states, level, style, exclusions, duration, timeline and section.
  let cursor = 0;
  const known: (MoveFact | undefined)[] = [];
  steps.forEach((step, i) => {
    const at = `Step ${i} (${step.move_id})`;
    if (step.index !== i) add('step-index-mismatch', `${at} has index ${step.index}, expected ${i}`, i);

    if (request.exclude.includes(step.move_id)) add('excluded-move', `${at} is in the request's exclusions`, i);

    const move = facts.moves.get(step.move_id);
    known.push(move);
    if (!move) {
      add('unknown-move', `${at} is not a move in the catalog`, i);
    } else {
      if (!move.reviewed) add('move-not-reviewed', `${at} is not reviewed`, i);
      if (move.level_rank > request.max_level) {
        add('level-exceeded', `${at} has level rank ${move.level_rank}, above the requested maximum ${request.max_level}`, i);
      }
      if (!move.styles.includes(request.style)) {
        add('style-mismatch', `${at} is not danced in the requested style ${request.style} (it has ${move.styles.join(', ') || 'none'})`, i);
      }
      if (!SUPPORTED_COUNTS.includes(move.counts)) {
        add('unsupported-duration', `${at} lasts ${move.counts} counts in the catalog; only 8 or 16 are supported`, i);
      }
      if (step.counts !== move.counts) {
        add('counts-mismatch', `${at} records ${step.counts} counts, but the catalog move lasts ${move.counts}`, i);
      }
      for (const [key, list, label] of [
        ['entry_state', move.entry, 'STARTS_IN'],
        ['exit_state', move.exit, 'ENDS_IN'],
      ] as const) {
        if (list.length !== 1) {
          add('move-boundaries', `${at} has ${list.length} ${label} states in the catalog; exactly one is required`, i);
          continue;
        }
        const id = list[0]!;
        if (!facts.states.get(id)?.reviewed) add('state-not-reviewed', `${at} ${key} ${id} is not reviewed`, i);
        if (step[key] !== id) add('step-state-mismatch', `${at} records ${key} ${step[key]}, but the catalog says ${id}`, i);
      }
    }

    if (!SUPPORTED_COUNTS.includes(step.counts)) {
      add('unsupported-duration', `${at} records ${step.counts} counts; only 8 or 16 are supported`, i);
    } else if (step.block_count !== step.counts / BLOCK_COUNTS) {
      add('block-count-mismatch', `${at} records ${step.block_count} block(s) for ${step.counts} counts`, i);
    }

    // Timeline: contiguous from block 0, one step after another.
    if (!Number.isInteger(step.start_block) || step.start_block < 0) {
      add('off-block-boundary', `${at} starts at ${step.start_block}, which is not a block boundary`, i);
    } else {
      if (step.start_block !== cursor) {
        add(
          'not-contiguous',
          step.start_block > cursor
            ? `${at} starts at block ${step.start_block}, leaving blocks ${cursor} to ${step.start_block - 1} empty`
            : `${at} starts at block ${step.start_block}, overlapping the previous step, which ends at block ${cursor}`,
          i,
        );
      }
      cursor = step.start_block;
    }

    // The blocks the move really occupies: from the catalog when known, else as recorded.
    const span = move && SUPPORTED_COUNTS.includes(move.counts) ? move.counts / BLOCK_COUNTS : step.block_count;
    const start = cursor;
    const end = start + span;
    if (end > songBlocks) {
      add('exceeds-song', `${at} occupies blocks ${start} to ${end - 1}, past the song map's last block ${songBlocks - 1}`, i);
    }
    const section = song.sections.find((s) => s.start_block <= start && start < s.end_block);
    if (!section) {
      add('section-mismatch', `${at} starts at block ${start}, which no song section contains`, i);
    } else {
      if (end > section.end_block) {
        add('crosses-section', `${at} occupies blocks ${start} to ${end - 1} and crosses the end of section ${section.id} at block ${section.end_block}`, i);
      }
      if (step.section_id !== section.id || step.section_kind !== section.kind) {
        add(
          'section-mismatch',
          `${at} records section ${step.section_id} (${step.section_kind}), but block ${start} is in ${section.id} (${section.kind})`,
          i,
        );
      }
    }
    cursor += step.block_count;
  });

  // Total length.
  if (cursor !== request.blocks) {
    add('total-blocks-mismatch', `Steps end at block ${cursor}, but the request asks for exactly ${request.blocks} blocks`);
  }
  if (routine.total_blocks !== request.blocks) {
    add('total-blocks-mismatch', `Routine records total_blocks ${routine.total_blocks}, but the request asks for ${request.blocks}`);
  }

  // Adjacent pairs: an approved CAN_FOLLOW record and exact boundaries, both required.
  if (steps[0]!.pair_in !== null) {
    add('pair-in-mismatch', `Step 0 (${steps[0]!.move_id}) records incoming pair ${steps[0]!.pair_in}; the first step has none`, 0);
  }
  for (let i = 1; i < steps.length; i++) {
    const a = known[i - 1];
    const b = known[i];
    if (!a || !b) continue; // already reported as unknown-move
    const at = `Steps ${i - 1} to ${i} (${a.id} to ${b.id})`;
    if (a.exit.length === 1 && b.entry.length === 1 && a.exit[0] !== b.entry[0]) {
      add('boundary-mismatch', `${at}: ${a.id} ends in ${a.exit[0]}, but ${b.id} starts in ${b.entry[0]}`, i);
    }
    const pair = facts.pairs.get(pairKey(a.id, b.id));
    if (!pair) {
      add('no-approved-pair', `${at}: no approved CAN_FOLLOW pair from ${a.id} to ${b.id}; matching states never permit one`, i);
      continue;
    }
    if (!pair.reviewed) add('pair-not-reviewed', `${at}: pair ${pair.id} is not reviewed`, i);
    if (pair.extra_counts !== 0) add('pair-extra-counts', `${at}: pair ${pair.id} costs ${pair.extra_counts} extra counts; only 0 is allowed`, i);
    if (blank(pair.cue)) add('pair-no-cue', `${at}: pair ${pair.id} has no cue`, i);
    if (blank(pair.reviewer) || pair.reviewed_at === null || !isoDate.safeParse(pair.reviewed_at).success) {
      add('pair-no-reviewer', `${at}: pair ${pair.id} lacks reviewer metadata (a named reviewer and a review date)`, i);
    }
    if (steps[i]!.pair_in !== pair.id) {
      add('pair-in-mismatch', `${at}: step records incoming pair ${String(steps[i]!.pair_in)}, but the catalog pair is ${pair.id}`, i);
    }
  }

  // Requested start and resting states, from the catalog when the move is known.
  const first = steps[0]!;
  const last = steps[steps.length - 1]!;
  const firstEntry = known[0]?.entry.length === 1 ? known[0].entry[0]! : first.entry_state;
  const lastMove = known[steps.length - 1];
  const lastExit = lastMove?.exit.length === 1 ? lastMove.exit[0]! : last.exit_state;
  if (firstEntry !== request.start_state) {
    add('start-state-mismatch', `Step 0 (${first.move_id}) starts in ${firstEntry}, but the request starts in ${request.start_state}`, 0);
  }
  if (lastExit !== request.end_state) {
    add(
      'end-state-mismatch',
      `Step ${steps.length - 1} (${last.move_id}) ends in ${lastExit}, but the request must rest in ${request.end_state}`,
      steps.length - 1,
    );
  }

  return v.length === 0 ? { ok: true } : { ok: false, violations: v };
}
