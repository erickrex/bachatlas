// Catalog record schemas (plan §6 and §7). The vault notes, the catalog
// compiler and the routine validator all parse records through these schemas.
//
// Review rules modelled here:
// - Every record carries an explicit `status`. Nothing defaults to `approved`;
//   a missing status is an error.
// - `approved` and `rejected` are human review decisions, so both require a
//   named reviewer and an ISO review date. Approval comes from one reviewer per
//   record (plan §12); the schema cannot tell a human from a script, so the
//   converter must never write anything but `pending`.
// - An approved transition also needs a cue and `extra_counts: 0` (plan §6.2).
//   Matching state labels never permit a pair; only the approved record does.
//
// Cross-record checks (unknown IDs, duplicate pairs, exact boundary matches)
// belong to the catalog compiler, which sees the whole vault.
import { z } from 'zod';

// ---------------------------------------------------------------------------
// Vocabularies (candidate catalog 0.3.1)
// ---------------------------------------------------------------------------

export const LEVELS = ['beginner', 'intermediate', 'advanced'] as const;
export const ENERGIES = ['low', 'medium', 'high'] as const;
export const STYLES = ['traditional', 'moderna', 'sensual', 'fusion'] as const;
/** Song-map section kinds, also used by a move's `sections` (plan §7). */
export const SECTION_KINDS = ['intro', 'derecho', 'majao', 'mambo', 'outro'] as const;
export const MOMENTS = ['phrase_start', 'accent', 'sustained', 'phrase_end', 'song_end'] as const;
export const REASON_CODES = [
  'state_match',
  'energy_build',
  'energy_release',
  'terminal',
  'phrase_safe',
  'accent_ready',
  'awkward',
] as const;
export const SAFETY_LEVELS = ['low', 'moderate', 'high'] as const;
export const WEIGHT_FEET = ['left', 'right', 'split'] as const;
export const REVIEW_STATUSES = ['pending', 'approved', 'rejected'] as const;
/** Supported move durations in counts (plan §7). */
export const MOVE_COUNTS = [8, 16] as const;

/** Graph property mappings from plan §6.3. */
export const LEVEL_RANK = { beginner: 0, intermediate: 1, advanced: 2 } as const satisfies Record<
  (typeof LEVELS)[number],
  number
>;
export const ENERGY_RANK = { low: 0, medium: 1, high: 2 } as const satisfies Record<
  (typeof ENERGIES)[number],
  number
>;

// ---------------------------------------------------------------------------
// Shared field rules
// ---------------------------------------------------------------------------

/** A string with at least one non-whitespace character. */
export const NonBlankText = z.string().regex(/\S/, 'Must not be blank');
export const SnakeToken = z.string().regex(/^[a-z][a-z0-9_]*$/, 'Must be a snake_case token');
export const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/, 'Must be a lowercase hex SHA-256');
export const NonNegativeInt = z.int().nonnegative();
const text = NonBlankText;
const token = SnakeToken;
const sha256 = Sha256Hex;
const nonnegativeInt = NonNegativeInt;

export const MoveId = z.string().regex(/^M\d{3,}$/, 'Move IDs look like M001');
export const StateId = z.string().regex(/^S_[A-Z0-9_]+$/, 'State IDs look like S_OPEN_TWO');
export const TransitionId = z
  .string()
  .regex(/^transition-M\d{3,}-M\d{3,}$/, 'Transition IDs look like transition-M002-M030');

/** Calendar date, `YYYY-MM-DD`. Rejects impossible dates such as 2026-02-30. */
const reviewDate = z.iso.date();

/** An array whose entries are unique. */
const uniqueArray = <T extends z.ZodType>(item: T) =>
  z.array(item).refine((values) => new Set(values).size === values.length, 'Entries must be unique');

/**
 * A `changes_from_seed` entry carried into a note for the reviewer (plan §4.1).
 * The candidate catalog uses several entry shapes, so only `kind` and `status`
 * are fixed here; the rest is kept as provenance.
 */
export const SeedChange = z.looseObject({ kind: token, status: token });
export type SeedChange = z.infer<typeof SeedChange>;

/**
 * Where a converted record came from (plan §4: keep the original IDs and the
 * source hash). `in_seed` says whether the seed file holds this record under
 * the same ID or, for a pair, the same endpoints. A record a reviewer authors
 * in the vault, such as a connector move (plan §6.2), has `source: null`.
 */
export const RecordSource = z.strictObject({
  seed_version: text,
  seed_sha256: sha256,
  candidates_version: text,
  candidates_sha256: sha256,
  in_seed: z.boolean(),
});
export type RecordSource = z.infer<typeof RecordSource>;

/**
 * Review fields for one record. Pending records may hold partial notes;
 * approved and rejected records need a named reviewer and a review date.
 */
const pendingReview = {
  status: z.literal('pending'),
  reviewer: text.nullable(),
  reviewed_at: reviewDate.nullable(),
  evidence: text.nullable(),
};
const decidedReview = (status: 'approved' | 'rejected') => ({
  status: z.literal(status),
  reviewer: text,
  reviewed_at: reviewDate,
  evidence: text.nullable(),
});

// ---------------------------------------------------------------------------
// State (plan §6.1, §6.3)
// ---------------------------------------------------------------------------

const stateFields = {
  id: StateId,
  title: text,
  description: text.nullable(),
  hold: token,
  relative_position: token,
  /** Each entry names whose hand connects to whose, e.g. leader_left_to_follower_right. */
  hand_connections: uniqueArray(token).min(1, 'At least one entry; use no_hand_connection for none'),
  leader_weight_foot: z.enum(WEIGHT_FEET),
  follower_weight_foot: z.enum(WEIGHT_FEET),
  leader_facing: token,
  follower_facing: token,
  distance: token,
  arm_configuration: token,
  /** Present only on a state that ends the routine, such as S_FREE_POSE. */
  terminal: z.literal(true).optional(),
  changes_from_seed: z.array(SeedChange),
  source: RecordSource.nullable(),
};

export const StateRecord = z.discriminatedUnion('status', [
  z.strictObject({ ...stateFields, ...pendingReview }),
  z.strictObject({ ...stateFields, ...decidedReview('approved') }),
  z.strictObject({ ...stateFields, ...decidedReview('rejected') }),
]);
export type StateRecord = z.infer<typeof StateRecord>;

// ---------------------------------------------------------------------------
// Move (plan §6.1, §6.3, §7)
// ---------------------------------------------------------------------------

const moveFields = {
  id: MoveId,
  title: text,
  family: token,
  level: z.enum(LEVELS),
  styles: uniqueArray(z.enum(STYLES)).min(1),
  /** 8 or 16 counts. A 16-count move occupies two blocks. */
  counts: z.literal(MOVE_COUNTS),
  energy: z.enum(ENERGIES),
  /** Exactly one entry state and one exit state, as single IDs. */
  entry_state: StateId,
  exit_state: StateId,
  sections: uniqueArray(z.enum(SECTION_KINDS)),
  moments: uniqueArray(z.enum(MOMENTS)),
  /** Present only on a move that ends the routine, such as a closing pose. */
  terminal: z.literal(true).optional(),
  lead_cue: text.nullable(),
  follow_cue: text.nullable(),
  safety_level: z.enum(SAFETY_LEVELS),
  /** `safety.prerequisites` codes, kept as provenance (plan §6.3). */
  prerequisite_codes: uniqueArray(token),
  /** Readable notes the reviewer writes from the codes. Never generated. */
  prerequisite_notes: text.nullable(),
  changes_from_seed: z.array(SeedChange),
  source: RecordSource.nullable(),
};

export const MoveRecord = z
  .discriminatedUnion('status', [
    z.strictObject({ ...moveFields, ...pendingReview }),
    z.strictObject({ ...moveFields, ...decidedReview('approved') }),
    z.strictObject({ ...moveFields, ...decidedReview('rejected') }),
  ])
  .superRefine((move, ctx) => {
    if (move.status === 'approved' && move.prerequisite_codes.length > 0 && move.prerequisite_notes === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['prerequisite_notes'],
        message: 'An approved move with prerequisite codes needs reviewer-written prerequisite notes',
      });
    }
  });
export type MoveRecord = z.infer<typeof MoveRecord>;

// ---------------------------------------------------------------------------
// Transition review record (plan §6.2)
// ---------------------------------------------------------------------------

const transitionFields = {
  id: TransitionId,
  from_move_id: MoveId,
  to_move_id: MoveId,
  /** Extra counts in the seed pair, or null when the pair has no seed source. Provenance only. */
  source_extra_counts: nonnegativeInt.nullable(),
  /** Extra counts the reviewer accepts. Only 0 can be approved. */
  extra_counts: nonnegativeInt,
  score: z.number().min(0).max(1),
  reasons: uniqueArray(z.enum(REASON_CODES)),
  changes_from_seed: z.array(SeedChange),
  source: RecordSource.nullable(),
};

export const TransitionRecord = z
  .discriminatedUnion('status', [
    z.strictObject({ ...transitionFields, ...pendingReview, cue: text.nullable() }),
    z.strictObject({
      ...transitionFields,
      ...decidedReview('approved'),
      extra_counts: z.literal(0, 'An approved pair must have extra_counts 0'),
      cue: text,
    }),
    z.strictObject({ ...transitionFields, ...decidedReview('rejected'), cue: text.nullable() }),
  ])
  .superRefine((pair, ctx) => {
    const expected = `transition-${pair.from_move_id}-${pair.to_move_id}`;
    if (pair.id !== expected) {
      ctx.addIssue({ code: 'custom', path: ['id'], message: `Transition ID must be ${expected}` });
    }
    // Plan §6.2: source_extra_counts is provenance. A seed pair keeps its seed
    // value; a pair without a seed source has null.
    const fromSeed = pair.source?.in_seed ?? false;
    if (fromSeed !== (pair.source_extra_counts !== null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['source_extra_counts'],
        message: fromSeed
          ? 'A pair from the seed keeps the seed extra counts in source_extra_counts'
          : 'A pair without a seed source has source_extra_counts null',
      });
    }
    // Plan §6.2 and §14: a seed cost may drop to 0 only through a documented review decision.
    if (
      pair.status === 'approved' &&
      pair.source_extra_counts !== null &&
      pair.source_extra_counts !== pair.extra_counts &&
      pair.evidence === null
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['evidence'],
        message: 'Approving a change from source_extra_counts needs evidence of the timing review',
      });
    }
  });
export type TransitionRecord = z.infer<typeof TransitionRecord>;

// ---------------------------------------------------------------------------
// Song map (plan §7)
// ---------------------------------------------------------------------------

/** One complete eight-count block, a half-open interval [start_s, end_s). */
export const SongBlock = z.strictObject({
  index: nonnegativeInt,
  start_s: z.number().nonnegative(),
  end_s: z.number().positive(),
});
export type SongBlock = z.infer<typeof SongBlock>;

/** A section over blocks [start_block, end_block). */
export const SongSection = z.strictObject({
  id: text,
  kind: z.enum(SECTION_KINDS),
  start_block: nonnegativeInt,
  end_block: nonnegativeInt,
});
export type SongSection = z.infer<typeof SongSection>;

export const BEATS_PER_BLOCK = 8;
/** Excerpt length limits in seconds (plan §3: roughly 60 to 90 seconds). */
export const EXCERPT_MIN_S = 60;
export const EXCERPT_MAX_S = 90;
/** Allowed gap, in seconds, between the last block's end and the excerpt's end (MP3 frame rounding). */
const EXCERPT_END_TOLERANCE_S = 0.05;

/** The excerpt file, relative to `public/`. Only plain names under `audio/`; no `..` segments. */
export const SongAudio = z.strictObject({
  path: z
    .string()
    .regex(/^audio\/[a-z0-9][a-z0-9_-]*(?:\.[a-z0-9_-]+)*\.mp3$/, 'Must be audio/<name>.mp3 under public/'),
  sha256,
});
export type SongAudio = z.infer<typeof SongAudio>;

/** Where the excerpt sits in its source recording, in source seconds (plan §13). */
export const SongExcerpt = z
  .strictObject({
    source_sha256: sha256,
    start_s: z.number().nonnegative(),
    end_s: z.number().positive(),
  })
  .superRefine((excerpt, ctx) => {
    const length = excerpt.end_s - excerpt.start_s;
    if (length < EXCERPT_MIN_S || length > EXCERPT_MAX_S) {
      ctx.addIssue({
        code: 'custom',
        path: ['end_s'],
        message: `The excerpt must last ${EXCERPT_MIN_S} to ${EXCERPT_MAX_S} s; it lasts ${length} s`,
      });
    }
  });
export type SongExcerpt = z.infer<typeof SongExcerpt>;

/**
 * Rights status of the excerpt. `documented` means docs/media-rights.md holds
 * a complete licence or permission record. `owner_assertion_pending_details`
 * means the project owner has said permission exists but its grantor, date,
 * form and scope are not recorded yet; such a song is not release-ready.
 */
export const RIGHTS_STATUSES = ['documented', 'owner_assertion_pending_details'] as const;
export const SongRights = z.strictObject({
  status: z.enum(RIGHTS_STATUSES),
  record: z.string().regex(/^docs\/media-rights\.md#[a-z0-9][a-z0-9-]*$/, 'Must be docs/media-rights.md#<anchor>'),
});
export type SongRights = z.infer<typeof SongRights>;

/**
 * Names that identify a tool rather than a person. Approved records and labels
 * come from a named human (plan §3, §7, §12); the schema cannot prove a name
 * is human, but it refuses the obvious automated ones.
 */
export const AUTOMATED_NAME =
  /\b(kiro|codex|claude|gpt|chatgpt|copilot|llm|ai|bot|robot|script|scripted|automated|automation|auto|converter|seed_to_vault|build_catalog|librosa|aubio|ci|github[ _-]?actions?)\b/i;

export const AUTOMATED_LABELLER = AUTOMATED_NAME;

/**
 * The credit line a licence requires, copied verbatim from the song's record
 * in docs/media-rights.md (plan §13). The app shows it wherever the song is
 * offered or playing. `line` must name the song's title, artist, licence,
 * source URL and `licence_url`, and must state the edits in `changes`.
 * Optional: a song whose licence needs no credit, or whose credit line is not
 * recorded yet, has none.
 */
export const SongAttribution = z.strictObject({
  /** The full attribution line, verbatim from the rights record. */
  line: text,
  /** The licence deed, e.g. https://creativecommons.org/licenses/by/4.0/. */
  licence_url: z.url(),
  /** The edits made to the source, as worded in `line`. */
  changes: text,
});
export type SongAttribution = z.infer<typeof SongAttribution>;

export const LABELLING_METHODS = ['by_ear', 'automated_draft'] as const;
/**
 * Who labelled the beats and sections, and how. Nothing defaults to approved:
 * `approved` needs method `by_ear`, a named labeller and an ISO date. An
 * automated draft stays `pending` until a person verifies it by ear.
 */
export const SongLabelling = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('pending'),
    method: z.enum(LABELLING_METHODS),
    labeller: text.nullable(),
    labelled_at: reviewDate.nullable(),
    notes: text.nullable(),
  }),
  z.strictObject({
    status: z.literal('approved'),
    method: z.literal('by_ear', 'Approved labels must be verified by ear'),
    labeller: text.refine((name) => !AUTOMATED_LABELLER.test(name), 'Labeller names an automated tool'),
    labelled_at: reviewDate,
    notes: text.nullable(),
  }),
]);
export type SongLabelling = z.infer<typeof SongLabelling>;

export const SongMap = z
  .strictObject({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'Song IDs are lowercase kebab-case'),
    title: text,
    artist: text,
    /** Licence name or permission summary; the full record is `rights.record` (plan §13). */
    licence: text,
    source_url: z.url().nullable(),
    audio: SongAudio,
    excerpt: SongExcerpt,
    rights: SongRights,
    /** Required credit line, when the licence requires one (e.g. CC BY). */
    attribution: SongAttribution.optional(),
    labelling: SongLabelling,
    /** Every labelled beat timestamp in seconds. Spacing may be uneven. */
    beats_s: z.array(z.number().nonnegative()).min(BEATS_PER_BLOCK),
    /** Complete blocks only; block 0 starts on the labelled count 1. */
    blocks: z.array(SongBlock).min(1),
    sections: z.array(SongSection).min(1),
    /** Index of each block that ends a musical phrase. */
    phrase_end_blocks: z.array(nonnegativeInt),
  })
  .superRefine((song, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    const { beats_s: beats, blocks, sections } = song;

    if (song.attribution) {
      const { line, licence_url, changes } = song.attribution;
      const required: [string, string][] = [
        ['title', song.title],
        ['artist', song.artist],
        ['licence', song.licence],
        ['licence_url', licence_url],
        ['changes', changes],
      ];
      if (song.source_url !== null) required.push(['source_url', song.source_url]);
      for (const [field, value] of required) {
        if (!line.includes(value)) issue(['attribution', 'line'], `The attribution line must include the ${field} "${value}"`);
      }
    }

    for (let i = 1; i < beats.length; i++) {
      if (beats[i]! <= beats[i - 1]!) issue(['beats_s', i], 'Beat timestamps must strictly increase');
    }
    // Timestamps are excerpt seconds, so every beat lies inside the excerpt.
    const length = song.excerpt.end_s - song.excerpt.start_s;
    const lastBeat = beats[beats.length - 1];
    if (lastBeat !== undefined && lastBeat > length + EXCERPT_END_TOLERANCE_S) {
      issue(['beats_s', beats.length - 1], `Beats must lie inside the ${length} s excerpt`);
    }

    blocks.forEach((block, i) => {
      if (block.index !== i) issue(['blocks', i, 'index'], `Block indices must run 0, 1, 2, ...; expected ${i}`);
      if (block.end_s <= block.start_s) issue(['blocks', i, 'end_s'], 'A block must end after it starts');
      const next = blocks[i + 1];
      if (next && block.end_s !== next.start_s) {
        issue(['blocks', i, 'end_s'], "A block's end must equal the next block's start");
      }
      if (!beats.includes(block.start_s)) issue(['blocks', i, 'start_s'], 'A block must start on a labelled beat');
      const inside = beats.filter((t) => t >= block.start_s && t < block.end_s).length;
      if (inside !== BEATS_PER_BLOCK) {
        issue(['blocks', i], `A block must contain exactly ${BEATS_PER_BLOCK} beats; found ${inside}`);
      }
      if (block.end_s > length + EXCERPT_END_TOLERANCE_S) {
        issue(['blocks', i, 'end_s'], `A block must end inside the ${length} s excerpt`);
      }
    });

    // Sections cover every block once, in order, with no gaps or overlaps.
    let cursor = 0;
    const ids = new Set<string>();
    sections.forEach((section, i) => {
      if (ids.has(section.id)) issue(['sections', i, 'id'], `Duplicate section id ${section.id}`);
      ids.add(section.id);
      if (section.end_block <= section.start_block) {
        issue(['sections', i, 'end_block'], 'A section must contain at least one block');
      }
      if (section.start_block !== cursor) {
        issue(['sections', i, 'start_block'], `Sections must not leave gaps or overlap; expected ${cursor}`);
      }
      cursor = section.end_block;
    });
    if (cursor !== blocks.length) {
      issue(['sections'], `Sections must end at block ${blocks.length}; they end at ${cursor}`);
    }

    song.phrase_end_blocks.forEach((index, i) => {
      if (index >= blocks.length) issue(['phrase_end_blocks', i], `No block ${index}`);
      const previous = song.phrase_end_blocks[i - 1];
      if (previous !== undefined && index <= previous) {
        issue(['phrase_end_blocks', i], 'Phrase ends must be unique and ascending');
      }
    });
  });
export type SongMap = z.infer<typeof SongMap>;

/** One entry of `public/data/songs/index.json`. `path` is relative to `public/`. */
export const SongIndexEntry = z
  .strictObject({
    id: SongMap.shape.id,
    title: text,
    artist: text,
    path: z.string().regex(/^data\/songs\/[a-z0-9][a-z0-9-]*\.json$/, 'Must be data/songs/<id>.json under public/'),
  })
  .superRefine((entry, ctx) => {
    if (entry.path !== `data/songs/${entry.id}.json`) {
      ctx.addIssue({ code: 'custom', path: ['path'], message: `Path must be data/songs/${entry.id}.json` });
    }
  });

/** `public/data/songs/index.json`: every song map the app may offer. */
export const SongIndex = z.strictObject({
  songs: z
    .array(SongIndexEntry)
    .min(1)
    .refine((songs) => new Set(songs.map((s) => s.id)).size === songs.length, 'Song IDs must be unique'),
});
export type SongIndex = z.infer<typeof SongIndex>;
