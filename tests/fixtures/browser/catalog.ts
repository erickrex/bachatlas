// Synthetic catalog for trying the UI before instructor review
// (`npm run dev:fixture`) and for the browser smoke test (task 20).
//
// SYNTHETIC. Every record here is invented test data with a placeholder
// reviewer. Nothing in this file is a review decision, and nothing here
// approves a vault record: these records never enter vault/ or the release
// graph. Move IDs use the M9xx range and state IDs the S_SYNTH_ prefix, and
// every title says "(synthetic fixture)".
//
// Two states and six moves, including one 16-count move, so that both start
// states can fill 4, 8 and 12 blocks of the committed song maps (sections of
// four blocks) at beginner and intermediate level. The synthetic pairs are
// still explicit records: two moves that share a state but have no pair
// record here never follow each other.
//
// Imports carry `.ts` extensions so that Node runs this file directly
// (scripts/build_browser_fixture.ts).
import { type Catalog, compileCatalog } from '../../../scripts/build_catalog.ts';
import { renderNote } from '../../../scripts/vault_note.ts';

type Rec = Record<string, unknown>;

export const FIXTURE_REVIEW = {
  status: 'approved',
  reviewer: 'Placeholder Reviewer (synthetic fixture)',
  reviewed_at: '2000-01-01',
  evidence: 'Synthetic fixture for UI development. Not a review decision.',
} as const;

const SECTIONS = ['intro', 'derecho', 'majao', 'mambo', 'outro'];

const state = (id: string, title: string, fields: Rec): Rec => ({
  id,
  title: `${title} (synthetic fixture)`,
  description: 'Synthetic fixture state. Not reviewed by an instructor.',
  leader_weight_foot: 'right',
  follower_weight_foot: 'left',
  leader_facing: 'down_slot',
  follower_facing: 'up_slot',
  changes_from_seed: [],
  source: null,
  ...fields,
  ...FIXTURE_REVIEW,
});

const move = (id: string, title: string, entry: string, exit: string, extra: Rec = {}): Rec => ({
  id,
  title: `${title} (synthetic fixture)`,
  family: 'basic',
  level: 'beginner',
  styles: ['moderna'],
  counts: 8,
  energy: 'medium',
  entry_state: entry,
  exit_state: exit,
  sections: SECTIONS,
  moments: [],
  lead_cue: 'Synthetic lead cue (fixture, not reviewed).',
  follow_cue: 'Synthetic follow cue (fixture, not reviewed).',
  safety_level: 'low',
  prerequisite_codes: [],
  prerequisite_notes: null,
  changes_from_seed: [],
  source: null,
  ...FIXTURE_REVIEW,
  ...extra,
});

const pair = (from: string, to: string, score: number): Rec => ({
  id: `transition-${from}-${to}`,
  from_move_id: from,
  to_move_id: to,
  source_extra_counts: null,
  extra_counts: 0,
  score,
  reasons: ['state_match'],
  changes_from_seed: [],
  source: null,
  ...FIXTURE_REVIEW,
  cue: `Synthetic cue from ${from} to ${to} (fixture, not reviewed).`,
});

export const FIXTURE_START_STATES = ['S_SYNTH_OPEN', 'S_SYNTH_CLOSED'] as const;
export const FIXTURE_SIXTEEN_COUNT_MOVE = 'M905';

export function browserFixtureRecords(): Rec[] {
  return [
    state('S_SYNTH_OPEN', 'Synthetic open hold', {
      hold: 'open_two_hand',
      relative_position: 'facing_each_other',
      hand_connections: ['leader_left_to_follower_right', 'leader_right_to_follower_left'],
      distance: 'medium',
      arm_configuration: 'synthetic_open_arms',
    }),
    state('S_SYNTH_CLOSED', 'Synthetic closed hold', {
      hold: 'closed',
      relative_position: 'facing_each_other',
      hand_connections: ['leader_left_to_follower_right'],
      distance: 'close',
      arm_configuration: 'synthetic_closed_frame',
    }),
    move('M901', 'Synthetic open basic', 'S_SYNTH_OPEN', 'S_SYNTH_OPEN', { energy: 'low' }),
    move('M902', 'Synthetic close-in', 'S_SYNTH_OPEN', 'S_SYNTH_CLOSED'),
    move('M903', 'Synthetic closed basic', 'S_SYNTH_CLOSED', 'S_SYNTH_CLOSED', { energy: 'low' }),
    move('M904', 'Synthetic open-out', 'S_SYNTH_CLOSED', 'S_SYNTH_OPEN'),
    move('M905', 'Synthetic 16-count shine', 'S_SYNTH_OPEN', 'S_SYNTH_OPEN', {
      counts: 16,
      energy: 'high',
      family: 'shine',
      moments: ['phrase_end'],
    }),
    move('M906', 'Synthetic inside turn', 'S_SYNTH_OPEN', 'S_SYNTH_OPEN', { level: 'intermediate', family: 'turn' }),
    pair('M901', 'M901', 0.8),
    pair('M901', 'M902', 0.85),
    pair('M901', 'M905', 0.95),
    pair('M901', 'M906', 0.9),
    pair('M902', 'M903', 0.85),
    pair('M902', 'M904', 0.9),
    pair('M903', 'M903', 0.8),
    pair('M903', 'M904', 0.85),
    pair('M904', 'M901', 0.85),
    pair('M904', 'M902', 0.8),
    pair('M904', 'M905', 0.95),
    pair('M904', 'M906', 0.9),
    pair('M905', 'M901', 0.9),
    pair('M905', 'M902', 0.85),
    pair('M905', 'M906', 0.9),
    pair('M906', 'M901', 0.9),
    pair('M906', 'M902', 0.85),
    pair('M906', 'M905', 0.95),
  ];
}

const dirOf = (id: string) => (id.startsWith('transition-') ? 'Transition' : id.startsWith('S_') ? 'State' : 'Move');

/** Compile the synthetic records with the real catalog compiler. */
export function browserFixtureCatalog(): Catalog {
  const notes = new Map(
    browserFixtureRecords().map((r) => [
      `${dirOf(String(r.id))}/${String(r.id)}.md`,
      renderNote(r, `# ${String(r.id)}\n\nSynthetic fixture record. Not reviewed by an instructor.\n`),
    ]),
  );
  const result = compileCatalog(notes);
  if (!result.ok) throw new Error(result.errors.map((e) => e.message).join('\n'));
  return result.catalog;
}
