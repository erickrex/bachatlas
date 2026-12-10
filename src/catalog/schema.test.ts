// Schema tests for catalog records and the song map (plan §6, §7).
// Every fixture here is synthetic. Reviewer names and licence text are
// placeholders for tests only, not real review or licence records.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  ENERGIES,
  LEVELS,
  MOMENTS,
  MOVE_COUNTS,
  MoveRecord,
  REASON_CODES,
  SAFETY_LEVELS,
  SECTION_KINDS,
  SongMap,
  StateRecord,
  STYLES,
  TransitionRecord,
  WEIGHT_FEET,
} from './schema';

const PLACEHOLDER_REVIEWER = 'Placeholder Reviewer (synthetic test fixture)';
const PLACEHOLDER_DATE = '2000-01-01';

type Json = Record<string, unknown>;
const approved = { status: 'approved', reviewer: PLACEHOLDER_REVIEWER, reviewed_at: PLACEHOLDER_DATE };

const pendingState = (): Json => ({
  id: 'S_TEST_OPEN',
  title: 'Synthetic open hold',
  description: null,
  hold: 'open_two_hand',
  relative_position: 'facing_each_other',
  hand_connections: ['leader_left_to_follower_right', 'leader_right_to_follower_left'],
  leader_weight_foot: 'right',
  follower_weight_foot: 'left',
  leader_facing: 'down_slot',
  follower_facing: 'up_slot',
  distance: 'medium',
  arm_configuration: 'both_arms_forward',
  changes_from_seed: [],
  source: null,
  status: 'pending',
  reviewer: null,
  reviewed_at: null,
  evidence: null,
});

const pendingMove = (): Json => ({
  id: 'M901',
  title: 'Synthetic test basic',
  family: 'basic',
  level: 'beginner',
  styles: ['moderna'],
  counts: 8,
  energy: 'low',
  entry_state: 'S_TEST_OPEN',
  exit_state: 'S_TEST_OPEN',
  sections: ['derecho'],
  moments: [],
  lead_cue: null,
  follow_cue: null,
  safety_level: 'low',
  prerequisite_codes: ['stable_basic_timing'],
  prerequisite_notes: null,
  changes_from_seed: [{ kind: 'new_moves', status: 'pending_review', moves: ['M901'] }],
  source: null,
  status: 'pending',
  reviewer: null,
  reviewed_at: null,
  evidence: null,
});

const pendingPair = (): Json => ({
  id: 'transition-M901-M902',
  from_move_id: 'M901',
  to_move_id: 'M902',
  source_extra_counts: null,
  extra_counts: 0,
  score: 0.8,
  reasons: ['state_match'],
  changes_from_seed: [],
  source: null,
  status: 'pending',
  cue: null,
  reviewer: null,
  reviewed_at: null,
  evidence: null,
});

const approvedPair = (): Json => ({ ...pendingPair(), ...approved, cue: 'Synthetic cue for tests' });

/** Synthetic provenance; the hashes are placeholders, not real file hashes. */
const source = (in_seed: boolean) => ({
  seed_version: '0.1.0',
  seed_sha256: 'a'.repeat(64),
  candidates_version: '0.3.1',
  candidates_sha256: 'b'.repeat(64),
  in_seed,
});
/** A pair that exists in the seed with 2 extra counts. */
const fromSeed = { source: source(true), source_extra_counts: 2 };

/** Uneven beat spacing: playback must follow timestamps, not a fixed BPM. */
const beats = Array.from({ length: 25 }, (_, i) => Math.round((0.5 + i * 0.4 + (i % 3) * 0.01) * 1000) / 1000);
const block = (index: number) => ({ index, start_s: beats[index * 8], end_s: beats[index * 8 + 8] });
const song = (): Json => ({
  id: 'song-test',
  title: 'Synthetic test excerpt',
  artist: 'Nobody (synthetic test fixture)',
  licence: 'Placeholder for tests; not a licence record',
  source_url: null,
  audio: { path: 'audio/song-test.mp3', sha256: '0'.repeat(64) },
  excerpt: { source_sha256: '1'.repeat(64), start_s: 10, end_s: 75 },
  rights: { status: 'owner_assertion_pending_details', record: 'docs/media-rights.md#song-test' },
  labelling: { status: 'pending', method: 'automated_draft', labeller: null, labelled_at: null, notes: null },
  beats_s: [...beats],
  blocks: [block(0), block(1), block(2)],
  sections: [
    { id: 'sec-intro', kind: 'intro', start_block: 0, end_block: 1 },
    { id: 'sec-derecho', kind: 'derecho', start_block: 1, end_block: 3 },
  ],
  phrase_end_blocks: [0, 2],
});

/** Paths of every issue the schema reports, joined with dots. */
const issuePaths = (schema: z.ZodType, value: unknown): string[] => {
  const result = schema.safeParse(value);
  expect(result.success, 'expected the fixture to be rejected').toBe(false);
  return result.error!.issues.map((issue) => issue.path.join('.'));
};

type Case = [rule: string, build: () => Json, path: string];

// ---------------------------------------------------------------------------

describe('StateRecord', () => {
  it('accepts a pending state', () => {
    expect(StateRecord.parse(pendingState()).status).toBe('pending');
  });

  it('accepts an approved state with reviewer metadata, and a terminal state', () => {
    expect(StateRecord.parse({ ...pendingState(), ...approved }).status).toBe('approved');
    expect(StateRecord.parse({ ...pendingState(), terminal: true }).terminal).toBe(true);
  });

  it.each<Case>([
    ['status has no default', () => ({ ...pendingState(), status: undefined }), 'status'],
    ['status is a known value', () => ({ ...pendingState(), status: 'auto_approved' }), 'status'],
    ['approval needs a reviewer', () => ({ ...pendingState(), status: 'approved', reviewed_at: PLACEHOLDER_DATE }), 'reviewer'],
    ['approval needs a review date', () => ({ ...pendingState(), status: 'approved', reviewer: PLACEHOLDER_REVIEWER }), 'reviewed_at'],
    ['rejection needs a reviewer', () => ({ ...pendingState(), status: 'rejected', reviewed_at: PLACEHOLDER_DATE }), 'reviewer'],
    ['id has the S_ form', () => ({ ...pendingState(), id: 'open-two' }), 'id'],
    ['title is not blank', () => ({ ...pendingState(), title: '  ' }), 'title'],
    ['hand connections are not empty', () => ({ ...pendingState(), hand_connections: [] }), 'hand_connections'],
    ['hand connections are unique', () => ({ ...pendingState(), hand_connections: ['a_b', 'a_b'] }), 'hand_connections'],
    ['weight foot is left, right or split', () => ({ ...pendingState(), leader_weight_foot: 'both' }), 'leader_weight_foot'],
    ['facing is a token', () => ({ ...pendingState(), follower_facing: 'Up Slot' }), 'follower_facing'],
    ['arm configuration is required', () => ({ ...pendingState(), arm_configuration: undefined }), 'arm_configuration'],
    ['terminal is true or absent', () => ({ ...pendingState(), terminal: false }), 'terminal'],
    ['unknown fields are rejected', () => ({ ...pendingState(), reviwer: PLACEHOLDER_REVIEWER }), ''],
  ])('rejects: %s', (_rule, build, path) => {
    expect(issuePaths(StateRecord, build())).toContain(path);
  });
});

describe('MoveRecord', () => {
  it('accepts a pending move', () => {
    expect(MoveRecord.parse(pendingMove()).status).toBe('pending');
  });

  it('accepts an approved 16-count move with reviewer metadata and notes', () => {
    const move = MoveRecord.parse({
      ...pendingMove(),
      ...approved,
      counts: 16,
      prerequisite_notes: 'Synthetic note for tests',
    });
    expect(move.counts).toBe(16);
  });

  it.each<Case>([
    ['status has no default', () => ({ ...pendingMove(), status: undefined }), 'status'],
    ['approval needs a reviewer', () => ({ ...pendingMove(), status: 'approved', reviewed_at: PLACEHOLDER_DATE, prerequisite_notes: 'x' }), 'reviewer'],
    ['reviewer is not blank', () => ({ ...pendingMove(), ...approved, reviewer: ' ', prerequisite_notes: 'x' }), 'reviewer'],
    ['review date is a real calendar date', () => ({ ...pendingMove(), ...approved, reviewed_at: '2026-02-30', prerequisite_notes: 'x' }), 'reviewed_at'],
    ['approved prerequisite codes need notes', () => ({ ...pendingMove(), ...approved }), 'prerequisite_notes'],
    ['id has the M form', () => ({ ...pendingMove(), id: 'move-1' }), 'id'],
    ['level is known', () => ({ ...pendingMove(), level: 'expert' }), 'level'],
    ['styles are known', () => ({ ...pendingMove(), styles: ['salsa'] }), 'styles.0'],
    ['styles are not empty', () => ({ ...pendingMove(), styles: [] }), 'styles'],
    ['counts are 8 or 16', () => ({ ...pendingMove(), counts: 10 }), 'counts'],
    ['energy is known', () => ({ ...pendingMove(), energy: 'extreme' }), 'energy'],
    ['exactly one entry state', () => ({ ...pendingMove(), entry_state: ['S_TEST_OPEN', 'S_TEST_CLOSED'] }), 'entry_state'],
    ['exactly one exit state', () => ({ ...pendingMove(), exit_state: undefined }), 'exit_state'],
    ['sections use the song-map vocabulary', () => ({ ...pendingMove(), sections: ['verse'] }), 'sections.0'],
    ['moments are known', () => ({ ...pendingMove(), moments: ['drop'] }), 'moments.0'],
    ['safety level is known', () => ({ ...pendingMove(), safety_level: 'none' }), 'safety_level'],
    ['prerequisite codes are tokens', () => ({ ...pendingMove(), prerequisite_codes: ['Stable timing'] }), 'prerequisite_codes.0'],
    ['seed changes name their kind', () => ({ ...pendingMove(), changes_from_seed: [{ status: 'pending_review' }] }), 'changes_from_seed.0.kind'],
    ['unknown fields are rejected', () => ({ ...pendingMove(), clip_ref: 'gs://replace-me' }), ''],
  ])('rejects: %s', (_rule, build, path) => {
    expect(issuePaths(MoveRecord, build())).toContain(path);
  });
});

describe('TransitionRecord', () => {
  it('accepts a pending pair with no seed source (source_extra_counts: null)', () => {
    const pair = TransitionRecord.parse(pendingPair());
    expect(pair.source_extra_counts).toBeNull();
    expect(pair.status).toBe('pending');
  });

  it('accepts the plan §6.2 example: a pending seed pair with 2 extra counts', () => {
    const pair = TransitionRecord.parse({
      ...pendingPair(),
      id: 'transition-M002-M030',
      from_move_id: 'M002',
      to_move_id: 'M030',
      ...fromSeed,
      extra_counts: 2,
    });
    expect(pair.extra_counts).toBe(2);
  });

  it('accepts a converted pair without a seed source', () => {
    expect(TransitionRecord.parse({ ...pendingPair(), source: source(false) }).source?.in_seed).toBe(false);
  });

  it('accepts an approved pair with a cue, reviewer metadata and extra_counts 0', () => {
    expect(TransitionRecord.parse(approvedPair()).status).toBe('approved');
  });

  it('accepts a documented correction from 2 extra counts to 0, keeping the source value', () => {
    const pair = TransitionRecord.parse({
      ...approvedPair(),
      ...fromSeed,
      evidence: 'Synthetic evidence for tests',
    });
    expect(pair.source_extra_counts).toBe(2);
    expect(pair.extra_counts).toBe(0);
  });

  it('accepts a rejected pair that keeps its extra counts', () => {
    const pair = { ...pendingPair(), status: 'rejected', reviewer: PLACEHOLDER_REVIEWER, reviewed_at: PLACEHOLDER_DATE };
    expect(TransitionRecord.parse({ ...pair, ...fromSeed, extra_counts: 2 }).status).toBe('rejected');
  });

  it.each<Case>([
    ['source_extra_counts is required (null, not missing)', () => ({ ...pendingPair(), source_extra_counts: undefined }), 'source_extra_counts'],
    ['source_extra_counts is nonnegative', () => ({ ...pendingPair(), source_extra_counts: -2 }), 'source_extra_counts'],
    ['source_extra_counts is an integer', () => ({ ...pendingPair(), source_extra_counts: 1.5 }), 'source_extra_counts'],
    ['source_extra_counts is a number', () => ({ ...pendingPair(), source_extra_counts: '2' }), 'source_extra_counts'],
    ['extra_counts is never null', () => ({ ...pendingPair(), extra_counts: null }), 'extra_counts'],
    ['extra_counts is nonnegative', () => ({ ...pendingPair(), extra_counts: -1 }), 'extra_counts'],
    ['extra_counts is an integer', () => ({ ...pendingPair(), extra_counts: 0.5 }), 'extra_counts'],
    ['approval needs extra_counts 0', () => ({ ...approvedPair(), ...fromSeed, extra_counts: 2 }), 'extra_counts'],
    ['approval needs a cue', () => ({ ...approvedPair(), cue: null }), 'cue'],
    ['approval needs a non-blank cue', () => ({ ...approvedPair(), cue: '' }), 'cue'],
    ['approval needs a reviewer', () => ({ ...approvedPair(), reviewer: null }), 'reviewer'],
    ['approval needs a review date', () => ({ ...approvedPair(), reviewed_at: null }), 'reviewed_at'],
    ['approving a changed seed cost needs evidence', () => ({ ...approvedPair(), ...fromSeed }), 'evidence'],
    ['a seed pair keeps its seed extra counts', () => ({ ...pendingPair(), source: source(true) }), 'source_extra_counts'],
    ['a pair without a seed source has no source extra counts', () => ({ ...pendingPair(), source: source(false), source_extra_counts: 2 }), 'source_extra_counts'],
    ['a pair authored in the vault has no source extra counts', () => ({ ...pendingPair(), source_extra_counts: 2 }), 'source_extra_counts'],
    ['source is required (null, not missing)', () => ({ ...pendingPair(), source: undefined }), 'source'],
    ['source hashes are SHA-256', () => ({ ...pendingPair(), source: { ...source(false), seed_sha256: 'abc' } }), 'source.seed_sha256'],
    ['status has no default', () => ({ ...pendingPair(), status: undefined }), 'status'],
    ['id matches the endpoints', () => ({ ...pendingPair(), id: 'transition-M901-M999' }), 'id'],
    ['endpoint IDs have the M form', () => ({ ...pendingPair(), from_move_id: 'S_TEST_OPEN' }), 'from_move_id'],
    ['score is between 0 and 1', () => ({ ...pendingPair(), score: 1.2 }), 'score'],
    ['reasons are known codes', () => ({ ...pendingPair(), reasons: ['hand_change'] }), 'reasons.0'],
    ['reasons are unique', () => ({ ...pendingPair(), reasons: ['state_match', 'state_match'] }), 'reasons'],
    ['unknown fields are rejected', () => ({ ...pendingPair(), bridge_beats: 0 }), ''],
  ])('rejects: %s', (_rule, build, path) => {
    expect(issuePaths(TransitionRecord, build())).toContain(path);
  });

  it('never turns a pending pair into an approved one, whatever its reasons say', () => {
    const pair = TransitionRecord.parse({ ...pendingPair(), reasons: ['state_match', 'phrase_safe'], cue: 'x' });
    expect(pair.status).toBe('pending');
  });
});

describe('SongMap', () => {
  it('accepts a synthetic song map with uneven beats', () => {
    expect(SongMap.parse(song()).blocks).toHaveLength(3);
  });

  /** A placeholder credit line for tests; not a real attribution record. */
  const attribution = () => ({
    line: 'Synthetic test excerpt by Nobody (synthetic test fixture), Placeholder for tests; not a licence record (https://example.org/licence). Cut for tests.',
    licence_url: 'https://example.org/licence',
    changes: 'Cut for tests.',
  });

  it('accepts an optional attribution that names the song, licence and edits', () => {
    expect(SongMap.parse(song()).attribution).toBeUndefined();
    expect(SongMap.parse({ ...song(), attribution: attribution() }).attribution).toEqual(attribution());
  });

  it.each([
    ['title', { line: attribution().line.replace('Synthetic test excerpt', 'Another song') }],
    ['artist', { line: attribution().line.replace('Nobody', 'Somebody') }],
    ['licence', { line: attribution().line.replace('Placeholder for tests', 'Other') }],
    ['licence_url', { licence_url: 'https://example.org/other' }],
    ['changes', { changes: 'Re-encoded.' }],
  ])('rejects an attribution line that omits the %s', (_field, over) => {
    expect(issuePaths(SongMap, { ...song(), attribution: { ...attribution(), ...over } })).toContain('attribution.line');
  });

  it('rejects an attribution line that omits the source URL when there is one', () => {
    const withSource = { ...song(), source_url: 'https://example.org/track', attribution: attribution() };
    expect(issuePaths(SongMap, withSource)).toContain('attribution.line');
  });

  it('rejects an attribution with unknown fields or a non-URL licence link', () => {
    expect(issuePaths(SongMap, { ...song(), attribution: { ...attribution(), extra: 1 } })).toContain('attribution');
    expect(issuePaths(SongMap, { ...song(), attribution: { ...attribution(), licence_url: 'cc-by' } })).toContain('attribution.licence_url');
  });

  it('accepts by-ear labelling with a named labeller and date', () => {
    const labelling = { status: 'approved', method: 'by_ear', labeller: PLACEHOLDER_REVIEWER, labelled_at: PLACEHOLDER_DATE, notes: null };
    expect(SongMap.parse({ ...song(), labelling }).labelling.status).toBe('approved');
  });

  it('rejects approved labelling by a named tool', () => {
    const labelling = { status: 'approved', method: 'by_ear', labeller: 'Kiro', labelled_at: PLACEHOLDER_DATE, notes: null };
    expect(issuePaths(SongMap, { ...song(), labelling })).toContain('labelling.labeller');
  });

  const withBlocks = (blocks: unknown[]) => ({ ...song(), blocks });
  it.each<Case>([
    ['beats strictly increase', () => ({ ...song(), beats_s: [...beats.slice(0, 3), beats[1], ...beats.slice(4)] }), 'beats_s.3'],
    ['block indices run from 0', () => withBlocks([block(0), { ...block(1), index: 2 }, block(2)]), 'blocks.1.index'],
    ['a block ends where the next starts', () => withBlocks([{ ...block(0), end_s: beats[7] }, block(1), block(2)]), 'blocks.0.end_s'],
    ['a block starts on a labelled beat', () => withBlocks([{ ...block(0), start_s: 0.1 }, block(1), block(2)]), 'blocks.0.start_s'],
    ['a block holds exactly 8 beats', () => withBlocks([block(0), block(1), { ...block(2), end_s: beats[24]! + 1 }]), 'blocks.2'],
    ['sections have no gaps', () => ({ ...song(), sections: [{ id: 'a', kind: 'intro', start_block: 0, end_block: 1 }, { id: 'b', kind: 'derecho', start_block: 2, end_block: 3 }] }), 'sections.1.start_block'],
    ['sections do not overlap', () => ({ ...song(), sections: [{ id: 'a', kind: 'intro', start_block: 0, end_block: 2 }, { id: 'b', kind: 'derecho', start_block: 1, end_block: 3 }] }), 'sections.1.start_block'],
    ['sections cover every block', () => ({ ...song(), sections: [{ id: 'a', kind: 'intro', start_block: 0, end_block: 2 }] }), 'sections'],
    ['sections are not empty', () => ({ ...song(), sections: [{ id: 'a', kind: 'intro', start_block: 0, end_block: 0 }, { id: 'b', kind: 'derecho', start_block: 0, end_block: 3 }] }), 'sections.0.end_block'],
    ['section ids are unique', () => ({ ...song(), sections: [{ id: 'a', kind: 'intro', start_block: 0, end_block: 1 }, { id: 'a', kind: 'derecho', start_block: 1, end_block: 3 }] }), 'sections.1.id'],
    ['section kinds use the catalog vocabulary', () => ({ ...song(), sections: [{ id: 'a', kind: 'chorus', start_block: 0, end_block: 3 }] }), 'sections.0.kind'],
    ['phrase ends name existing blocks', () => ({ ...song(), phrase_end_blocks: [0, 3] }), 'phrase_end_blocks.1'],
    ['phrase ends ascend without repeats', () => ({ ...song(), phrase_end_blocks: [2, 2] }), 'phrase_end_blocks.1'],
    ['licence is recorded', () => ({ ...song(), licence: '' }), 'licence'],
    ['source URL is a URL or null', () => ({ ...song(), source_url: 'somewhere' }), 'source_url'],
    ['audio lives under audio/', () => ({ ...song(), audio: { path: '../secret.mp3', sha256: '0'.repeat(64) } }), 'audio.path'],
    ['audio has a SHA-256', () => ({ ...song(), audio: { path: 'audio/a.mp3', sha256: 'abc' } }), 'audio.sha256'],
    ['the excerpt lasts 60 to 90 s', () => ({ ...song(), excerpt: { source_sha256: '1'.repeat(64), start_s: 0, end_s: 30 } }), 'excerpt.end_s'],
    ['beats lie inside the excerpt', () => ({ ...song(), excerpt: { source_sha256: '1'.repeat(64), start_s: 0, end_s: 60 }, beats_s: [...beats.slice(0, 24), 61] }), 'beats_s.24'],
    ['blocks end inside the excerpt', () => ({ ...song(), excerpt: { source_sha256: '1'.repeat(64), start_s: 0, end_s: 60 }, blocks: [block(0), block(1), { ...block(2), end_s: 61 }] }), 'blocks.2.end_s'],
    ['rights point at a media-rights anchor', () => ({ ...song(), rights: { status: 'documented', record: 'README.md' } }), 'rights.record'],
    ['rights status has no default', () => ({ ...song(), rights: { record: 'docs/media-rights.md#a' } }), 'rights.status'],
    ['labelling status has no default', () => ({ ...song(), labelling: { method: 'by_ear', labeller: null, labelled_at: null, notes: null } }), 'labelling.status'],
    ['approved labels need a labeller', () => ({ ...song(), labelling: { status: 'approved', method: 'by_ear', labeller: null, labelled_at: PLACEHOLDER_DATE, notes: null } }), 'labelling.labeller'],
    ['approved labels need a date', () => ({ ...song(), labelling: { status: 'approved', method: 'by_ear', labeller: PLACEHOLDER_REVIEWER, labelled_at: null, notes: null } }), 'labelling.labelled_at'],
    ['approved labels are by ear', () => ({ ...song(), labelling: { status: 'approved', method: 'automated_draft', labeller: PLACEHOLDER_REVIEWER, labelled_at: PLACEHOLDER_DATE, notes: null } }), 'labelling.method'],
  ])('rejects: %s', (_rule, build, path) => {
    expect(issuePaths(SongMap, build())).toContain(path);
  });
});

describe('vocabularies cover the candidate catalog', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const candidates = JSON.parse(readFileSync(`${root}bachata_knowledge_base.candidates.json`, 'utf-8')) as {
    canonical_states: Json[];
    moves: (Json & { ordered_next: [string, number, number, string[]][]; safety: { level: string } })[];
  };
  const subset = (values: Iterable<unknown>, allowed: readonly unknown[]) =>
    expect([...new Set(values)].filter((v) => !allowed.includes(v))).toEqual([]);

  it('has every move, pair and state value', () => {
    const { moves, canonical_states: states } = candidates;
    subset(moves.map((m) => m.difficulty), LEVELS);
    subset(moves.map((m) => m.energy), ENERGIES);
    subset(moves.map((m) => m.duration_beats), MOVE_COUNTS);
    subset(moves.map((m) => m.safety.level), SAFETY_LEVELS);
    subset(moves.flatMap((m) => m.styles as string[]), STYLES);
    subset(moves.flatMap((m) => m.musical_fit as string[]), SECTION_KINDS);
    subset(moves.flatMap((m) => m.musical_moments as string[]), MOMENTS);
    subset(moves.flatMap((m) => m.ordered_next.flatMap((pair) => pair[3])), REASON_CODES);
    subset(states.flatMap((s) => [s.leader_weight_foot, s.follower_weight_foot]), WEIGHT_FEET);
  });
});
