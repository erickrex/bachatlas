// Synthetic catalog records for graph tests (build_graph, verify_store).
// Every approved record here is synthetic test data with a placeholder
// reviewer. Nothing in this file approves a vault record.
import { type Catalog, compileCatalog } from '../../scripts/build_catalog';
import { renderNote } from '../../scripts/vault_note';

export type Rec = Record<string, unknown>;

export const APPROVED = {
  status: 'approved',
  reviewer: 'Placeholder Reviewer (synthetic test fixture)',
  reviewed_at: '2000-01-01',
  evidence: 'Synthetic test fixture, not a review decision.',
};

export const state = (id: string): Rec => ({
  id,
  title: `Synthetic state ${id}`,
  description: null,
  hold: 'open_two_hand',
  relative_position: 'facing_each_other',
  hand_connections: ['leader_left_to_follower_right'],
  leader_weight_foot: 'right',
  follower_weight_foot: 'left',
  leader_facing: 'down_slot',
  follower_facing: 'up_slot',
  distance: 'medium',
  arm_configuration: `arms_${id.toLowerCase()}`,
  changes_from_seed: [],
  source: null,
  ...APPROVED,
});

export const move = (id: string, entry: string, exit: string, extra: Rec = {}): Rec => ({
  id,
  title: `Synthetic move ${id}`,
  family: 'basic',
  level: 'beginner',
  styles: ['moderna'],
  counts: 8,
  energy: 'low',
  entry_state: entry,
  exit_state: exit,
  sections: ['derecho'],
  moments: [],
  lead_cue: null,
  follow_cue: null,
  safety_level: 'low',
  prerequisite_codes: [],
  prerequisite_notes: null,
  changes_from_seed: [],
  source: null,
  ...APPROVED,
  ...extra,
});

export const pair = (from: string, to: string): Rec => ({
  id: `transition-${from}-${to}`,
  from_move_id: from,
  to_move_id: to,
  source_extra_counts: null,
  extra_counts: 0,
  score: 0.9,
  reasons: ['state_match'],
  changes_from_seed: [],
  source: null,
  ...APPROVED,
  cue: 'Synthetic cue for tests',
});

const dirOf = (id: string) => (id.startsWith('transition-') ? 'Transition' : id.startsWith('S_') ? 'State' : 'Move');

export const notesOf = (records: Rec[]) =>
  new Map(records.map((r) => [`${dirOf(String(r.id))}/${String(r.id)}.md`, renderNote(r, `# ${String(r.id)}\n`)]));

export const compile = (records: Rec[]): Catalog => {
  const result = compileCatalog(notesOf(records));
  if (!result.ok) throw new Error(result.errors.map((e) => e.message).join('\n'));
  return result.catalog;
};

/**
 * Two states, four moves, three approved pairs. M104 starts in S_A, where
 * M101 and M103 end, but no pair record names it: it must get no CAN_FOLLOW.
 */
export const syntheticCatalog = () =>
  compile([
    state('S_A'),
    state('S_B'),
    move('M101', 'S_A', 'S_A', { lead_cue: 'Synthetic lead cue', moments: ['accent'] }),
    move('M102', 'S_A', 'S_B'),
    move('M103', 'S_B', 'S_A'),
    move('M104', 'S_A', 'S_A', { counts: 16 }),
    pair('M101', 'M102'),
    pair('M102', 'M103'),
    pair('M103', 'M101'),
  ]);

export const SYNTHETIC_COUNTS = { nodes: 6, relationships: 11, states: 2, moves: 4, starts_in: 4, ends_in: 4, can_follow: 3 };
export const EMPTY_COUNTS = { nodes: 0, relationships: 0, states: 0, moves: 0, starts_in: 0, ends_in: 0, can_follow: 0 };
