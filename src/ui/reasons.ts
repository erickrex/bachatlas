// Plain-language text for pair reasons and the planner's ranking terms
// (plan §8, §9; R4.3).
//
// Compatibility comes from the reviewed CAN_FOLLOW record alone. Reason codes
// and ranking terms explain why the planner preferred a permitted move; the
// view labels them "Musical scoring, not a compatibility requirement" and
// never presents them as a rule.
import { ENERGIES, LEVELS } from '../catalog/schema.ts';
import type { GraphMove, GraphPair } from '../graph/queries.ts';
import { accentBonus, type PlanSong, SCORE_WEIGHTS, SECTION_ENERGY } from '../planner/plan.ts';
import type { RoutineStep } from '../planner/routine.ts';

export type ReasonKind =
  /** About the shared state. Not musical, and not what permits the pair. */
  | 'state'
  /** Musical scoring. */
  | 'musical'
  /** A code this version does not know. Shown as given. */
  | 'unknown';

export interface ReasonText {
  code: string;
  kind: ReasonKind;
  text: string;
}

const REASONS: Record<string, { kind: ReasonKind; text: string }> = {
  state_match: {
    kind: 'state',
    text: 'Exit and entry share the exact state; the reviewed pair, not the match, permits it.',
  },
  energy_build: { kind: 'musical', text: 'Energy builds: the later move has higher energy than the earlier one.' },
  energy_release: { kind: 'musical', text: 'Energy releases: the later move has lower energy than the earlier one.' },
  terminal: { kind: 'musical', text: 'The later move can end the routine.' },
  phrase_safe: { kind: 'musical', text: 'The pair resolves cleanly at an eight-count boundary.' },
  accent_ready: { kind: 'musical', text: 'The later move offers a clear moment to hit a musical accent.' },
  awkward: { kind: 'musical', text: 'Ranked down: the lead may be unclear or the flow may stall here.' },
};

export function reasonText(code: string): ReasonText {
  const known = Object.hasOwn(REASONS, code) ? REASONS[code]! : null;
  return known ? { code, ...known } : { code, kind: 'unknown', text: `Unrecognised reason code “${code}”.` };
}

/** A pair's reasons, split into the state note and the musical scoring reasons (unknown codes go with scoring). */
export function splitReasons(reasons: readonly string[]): { state: ReasonText[]; scoring: ReasonText[] } {
  const all = reasons.map(reasonText);
  return { state: all.filter((r) => r.kind === 'state'), scoring: all.filter((r) => r.kind !== 'state') };
}

export const levelText = (rank: number) => LEVELS[rank] ?? `level rank ${rank}`;
export const energyText = (rank: number) => ENERGIES[rank] ?? `energy rank ${rank}`;

const points = (n: number) => `${n >= 0 ? '+' : ''}${Math.round(n * 100) / 100}`;
const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The planner's ranking terms for a placed step (plan §9, `scoreStep`), in
 * words. Repetition and the seeded variation depend on the whole sequence and
 * are summarised, not computed here.
 */
export function rankingFactors(
  move: Pick<GraphMove, 'counts' | 'sections' | 'moments' | 'energy_rank'>,
  pair: Pick<GraphPair, 'score'> | null,
  step: Pick<RoutineStep, 'start_block' | 'block_count' | 'section_kind'>,
  song: PlanSong,
): string[] {
  const w = SCORE_WEIGHTS;
  const k = step.block_count;
  const per = k === 1 ? 'for its one block' : `per block, ${k} blocks`;
  const section = titleCase(step.section_kind);
  const out: string[] = [];
  out.push(
    pair === null
      ? `First move: a fixed ${points(w.first_move)} ${per}, since no pair precedes it.`
      : `Reviewed pair score ${pair.score}: ${points(w.transition * pair.score)} ${per}.`,
  );
  out.push(
    move.sections.includes(step.section_kind)
      ? `Section fit: ${section} is one of this move's sections, ${points(w.section_fit)} ${per}.`
      : `Section fit: ${section} is not one of this move's sections, no bonus.`,
  );
  const target = SECTION_ENERGY[step.section_kind];
  const energy = w.energy * (1 - Math.min(2, Math.abs(move.energy_rank - target)) / 2);
  out.push(`Energy: the move is ${energyText(move.energy_rank)} and ${section} aims for ${energyText(target)}, ${points(energy)} ${per}.`);
  const marks = move.moments.filter((m) => m === 'accent' || m === 'phrase_end');
  if (marks.length > 0) {
    const bonus = accentBonus(move, step.start_block + k - 1, song);
    out.push(
      bonus > 0
        ? `Accent: the move marks a ${marks.join(' or ').replaceAll('_', ' ')} and its last block ends a labelled phrase or section, ${points(bonus)}.`
        : `Accent: the move marks a ${marks.join(' or ').replaceAll('_', ' ')}, but its last block does not end a labelled phrase or section, no bonus.`,
    );
  }
  out.push('The planner also lowers the score of a recently repeated move and adds a small seeded variation between near-ties.');
  return out;
}
