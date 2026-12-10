// Compile the reviewed vault into build/catalog.json (plan §5, §6, §10).
//
//   vault/Move/*.md, vault/State/*.md, vault/Transition/*.md
//     -> build/catalog.json   validated states, moves and CAN_FOLLOW pairs,
//                             with a SHA-256 over their canonical JSON
//
// What enters the compiled graph (plan §6.2, R2.1 to R2.3):
// - A state only when its record is approved.
// - A move only when its record is approved and both of its exact boundary
//   states are approved.
// - A CAN_FOLLOW pair only when its own record is approved (with extra_counts
//   0, a cue and reviewer metadata) and both moves compile. The source exit
//   state and the target entry state must be the same exact state.
// Matching states are necessary, never sufficient: a pair compiles only from
// its own approved transition record. There is no state-label fallback.
//
// What fails the build (R6.2), with every error listed, not only the first:
// - Notes that cannot be read, fail their schema, or are named after another ID.
// - Duplicate IDs and duplicate pairs.
// - Unknown state or move IDs.
// - Moves without exactly one entry state and one exit state.
// - Boundary mismatches: a pending or approved pair whose source exit differs
//   from the target entry. A rejected pair may record a mismatch; rejection is
//   the review decision that keeps it out.
// - Approved or rejected records without a named reviewer and review date, or
//   whose reviewer names an automated tool (R6.3).
// - Approved pairs with nonzero extra_counts, without a cue, or that change the
//   seed's extra counts without evidence.
//
// The compiler never approves, edits or infers anything. Approved records whose
// dependencies are still pending or rejected stay out, and are listed with the
// reason under `review.excluded`.
//
// Output is deterministic: records sorted by ID, fixed key order, no
// timestamps. `content_hash` covers the compiled graph only, so review progress
// that does not change the graph does not change the hash.
//
// Usage:
//   node scripts/build_catalog.ts [--vault <dir>] [--out <file>]
// Defaults: --vault vault, --out build/catalog.json. On any error the command
// prints every error, removes a stale output file, and exits 1.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { z } from 'zod';
import {
  AUTOMATED_NAME,
  ENERGY_RANK,
  LEVEL_RANK,
  MoveRecord,
  StateRecord,
  TransitionRecord,
} from '../src/catalog/schema.ts';
import { byCodeUnit, canonicalJson, sha256Hex } from './_shared.ts';
import { parseNote } from './vault_note.ts';

export { canonicalJson };

export const CATALOG_FORMAT = 'bachatlas-catalog';
export const CATALOG_FORMAT_VERSION = 1;
export const NOTE_DIRS = ['Move', 'State', 'Transition'] as const;
type NoteDir = (typeof NOTE_DIRS)[number];

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export const RULES = [
  'vault-layout',
  'note-format',
  'schema',
  'file-name',
  'duplicate-id',
  'duplicate-pair',
  'unknown-id',
  'boundary-count',
  'boundary-mismatch',
  'review-metadata',
  'automated-reviewer',
  'approved-pair-extra-counts',
  'approved-pair-cue',
  'extra-count-evidence',
] as const;
export type Rule = (typeof RULES)[number];

export interface CatalogError {
  rule: Rule;
  /** Vault-relative POSIX path of the note, or null for a vault-level error. */
  file: string | null;
  message: string;
}

export const formatError = (e: CatalogError) => `${e.file ?? 'vault'}: [${e.rule}] ${e.message}`;

/**
 * Reviewer names that identify a tool rather than a person. Approval comes
 * only from a named human reviewer (plan §12, R6.3). The compiler cannot prove
 * a name belongs to a human, but it refuses the obvious automated ones.
 */
export const AUTOMATED_REVIEWER = AUTOMATED_NAME;

// ---------------------------------------------------------------------------
// Compiled catalog shape
// ---------------------------------------------------------------------------

interface ReviewMetadata {
  reviewed: true;
  reviewer: string;
  reviewed_at: string;
  evidence: string | null;
}

export interface CatalogState extends ReviewMetadata {
  id: string;
  title: string;
  description: string | null;
  hold: string;
  relative_position: string;
  hand_connections: string[];
  leader_weight_foot: string;
  follower_weight_foot: string;
  leader_facing: string;
  follower_facing: string;
  distance: string;
  arm_configuration: string;
  terminal: boolean;
}

export interface CatalogMove extends ReviewMetadata {
  id: string;
  title: string;
  family: string;
  level: string;
  level_rank: number;
  styles: string[];
  counts: number;
  energy: string;
  energy_rank: number;
  entry_state: string;
  exit_state: string;
  sections: string[];
  moments: string[];
  terminal: boolean;
  lead_cue: string | null;
  follow_cue: string | null;
  safety_level: string;
  prerequisite_notes: string | null;
}

export interface CatalogCanFollow extends ReviewMetadata {
  id: string;
  from: string;
  to: string;
  /** The exact state the source move ends in and the target move starts in. */
  state: string;
  score: number;
  extra_counts: 0;
  /** Seed extra counts, kept as provenance after a documented correction (plan §6.2). */
  source_extra_counts: number | null;
  cue: string;
  reasons: string[];
}

export interface ExcludedRecord {
  kind: 'state' | 'move' | 'transition';
  id: string;
  reason: string;
}

type StatusCounts = { approved: number; pending: number; rejected: number; compiled: number };

export interface Catalog {
  format: typeof CATALOG_FORMAT;
  format_version: typeof CATALOG_FORMAT_VERSION;
  /** SHA-256 of the canonical JSON of format, format_version, states, moves and can_follow. */
  content_hash: string;
  counts: { states: number; moves: number; can_follow: number };
  states: CatalogState[];
  moves: CatalogMove[];
  can_follow: CatalogCanFollow[];
  /** Review progress. Not part of the graph or the hash. */
  review: {
    states: StatusCounts;
    moves: StatusCounts;
    transitions: StatusCounts;
    excluded: ExcludedRecord[];
  };
}

export type CompileResult = { ok: true; catalog: Catalog } | { ok: false; errors: CatalogError[] };

// ---------------------------------------------------------------------------
// Hashing
// ---------------------------------------------------------------------------

export function contentHash(catalog: Pick<Catalog, 'format' | 'format_version' | 'states' | 'moves' | 'can_follow'>): string {
  const { format, format_version, states, moves, can_follow } = catalog;
  return sha256Hex(canonicalJson({ format, format_version, states, moves, can_follow }));
}

// ---------------------------------------------------------------------------
// Reading the vault
// ---------------------------------------------------------------------------

/**
 * Read every note under Move/, State/ and Transition/ as vault-relative POSIX
 * paths. Dotfiles are ignored; any other non-note entry is a layout error.
 */
export function readVaultNotes(vaultDir: string): { notes: Map<string, string>; errors: CatalogError[] } {
  const notes = new Map<string, string>();
  const errors: CatalogError[] = [];
  if (!existsSync(vaultDir)) {
    errors.push({ rule: 'vault-layout', file: null, message: `vault directory ${vaultDir} does not exist` });
    return { notes, errors };
  }
  for (const dir of NOTE_DIRS) {
    const path = join(vaultDir, dir);
    if (!existsSync(path)) {
      errors.push({ rule: 'vault-layout', file: `${dir}/`, message: `missing ${dir}/ directory` });
      continue;
    }
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const rel = `${dir}/${entry.name}`;
      if (!entry.isFile() || !entry.name.endsWith('.md')) {
        errors.push({ rule: 'vault-layout', file: rel, message: `unexpected entry; ${dir}/ holds only .md notes` });
        continue;
      }
      notes.set(rel, readFileSync(join(path, entry.name), 'utf-8'));
    }
  }
  return { notes, errors };
}

// ---------------------------------------------------------------------------
// Per-note checks
// ---------------------------------------------------------------------------

type Raw = Record<string, unknown>;
const isBlank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !/\S/.test(v));
const isRaw = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Rule-specific checks on the raw frontmatter, so that the most important
 * failures carry a clear rule code. Returns the top-level keys they cover;
 * schema issues on those keys are then not repeated.
 */
function preCheck(dir: NoteDir, raw: Raw, file: string, errors: CatalogError[]): Set<string> {
  const covered = new Set<string>();
  const label = typeof raw.id === 'string' ? raw.id : file;
  const add = (rule: Rule, keys: string[], message: string) => {
    errors.push({ rule, file, message: `${label}: ${message}` });
    for (const k of keys) covered.add(k);
  };

  if (dir === 'Move') {
    for (const [key, name] of [
      ['entry_state', 'entry'],
      ['exit_state', 'exit'],
    ] as const) {
      const value = raw[key];
      if (value === undefined || value === null) {
        add('boundary-count', [key], `has no ${name} state; a move needs exactly one ${name} state`);
      } else if (Array.isArray(value)) {
        add('boundary-count', [key], `lists ${value.length} ${name} states; a move needs exactly one ${name} state`);
      }
    }
  }

  const status = raw.status;
  if (status === 'approved' || status === 'rejected') {
    if (isBlank(raw.reviewer)) add('review-metadata', ['reviewer'], `is ${status} without a named reviewer`);
    if (isBlank(raw.reviewed_at)) add('review-metadata', ['reviewed_at'], `is ${status} without a review date`);
    if (typeof raw.reviewer === 'string' && AUTOMATED_REVIEWER.test(raw.reviewer)) {
      add('automated-reviewer', ['reviewer'], `reviewer "${raw.reviewer}" names an automated tool; approval needs a named human reviewer`);
    }
  }

  if (dir === 'Transition' && status === 'approved') {
    if (raw.extra_counts !== 0) {
      add('approved-pair-extra-counts', ['extra_counts'], `is approved with extra_counts ${String(raw.extra_counts)}; only 0 can be approved`);
    }
    if (isBlank(raw.cue)) add('approved-pair-cue', ['cue'], 'is approved without a cue');
    if (
      typeof raw.source_extra_counts === 'number' &&
      raw.source_extra_counts !== raw.extra_counts &&
      isBlank(raw.evidence)
    ) {
      add(
        'extra-count-evidence',
        ['evidence'],
        `changes the seed's ${raw.source_extra_counts} extra counts to ${String(raw.extra_counts)} without evidence of the timing review`,
      );
    }
  }
  return covered;
}

const schemaFor = { Move: MoveRecord, State: StateRecord, Transition: TransitionRecord } as const;

function schemaErrors(issues: z.core.$ZodIssue[], covered: Set<string>, file: string, label: string): CatalogError[] {
  return issues
    .filter((issue) => !(issue.path.length > 0 && covered.has(String(issue.path[0]))))
    .map((issue) => ({
      rule: 'schema' as const,
      file,
      message: `${label}: ${issue.path.length > 0 ? issue.path.join('.') : '(record)'}: ${issue.message}`,
    }));
}

// ---------------------------------------------------------------------------
// Compiling
// ---------------------------------------------------------------------------

const reviewOf = (r: { reviewer: string; reviewed_at: string; evidence: string | null }): ReviewMetadata => ({
  reviewed: true,
  reviewer: r.reviewer,
  reviewed_at: r.reviewed_at,
  evidence: r.evidence,
});

const emptyCounts = (): StatusCounts => ({ approved: 0, pending: 0, rejected: 0, compiled: 0 });

/**
 * Compile vault notes, given as vault-relative paths mapped to note text.
 * Pure: the same notes always give the same result, whatever the map order.
 */
export function compileCatalog(notes: Map<string, string>, layoutErrors: CatalogError[] = []): CompileResult {
  const errors: CatalogError[] = [...layoutErrors];
  const states = new Map<string, { file: string; record: StateRecord }>();
  const moves = new Map<string, { file: string; record: MoveRecord }>();
  const pairs: { file: string; record: TransitionRecord }[] = [];
  /** Every ID that appears in some note, valid or not, so one broken note does not cascade into unknown-ID errors. */
  const seenIds: Record<NoteDir, Set<string>> = { Move: new Set(), State: new Set(), Transition: new Set() };
  const idFiles: Record<NoteDir, Map<string, string>> = { Move: new Map(), State: new Map(), Transition: new Map() };

  for (const [file, text] of [...notes].sort(([a], [b]) => byCodeUnit(a, b))) {
    const dir = NOTE_DIRS.find((d) => file.startsWith(`${d}/`) && !file.slice(d.length + 1).includes('/'));
    if (!dir) {
      errors.push({ rule: 'vault-layout', file, message: 'notes belong directly in Move/, State/ or Transition/' });
      continue;
    }
    let raw: unknown;
    try {
      raw = parseNote(text).frontmatter;
    } catch (e) {
      errors.push({ rule: 'note-format', file, message: (e as Error).message });
      continue;
    }
    if (!isRaw(raw)) {
      errors.push({ rule: 'note-format', file, message: 'frontmatter must be a YAML mapping' });
      continue;
    }
    const label = typeof raw.id === 'string' ? raw.id : file;

    if (typeof raw.id === 'string') {
      seenIds[dir].add(raw.id);
      const expected = `${dir}/${raw.id}.md`;
      if (file !== expected) {
        errors.push({ rule: 'file-name', file, message: `${raw.id}: a note is named after its ID; expected ${expected}` });
      }
      const other = idFiles[dir].get(raw.id);
      if (other !== undefined) {
        errors.push({ rule: 'duplicate-id', file, message: `${raw.id}: duplicate ID, also in ${other}` });
      } else {
        idFiles[dir].set(raw.id, file);
      }
    }

    const covered = preCheck(dir, raw, file, errors);
    const parsed = schemaFor[dir].safeParse(raw);
    if (!parsed.success) {
      errors.push(...schemaErrors(parsed.error.issues, covered, file, label));
      continue;
    }
    // A pre-check may flag a rule that the schema also enforces; never use such a record.
    if (covered.size > 0) continue;

    const record = parsed.data;
    if (dir === 'State') {
      if (!states.has(record.id)) states.set(record.id, { file, record: record as StateRecord });
    } else if (dir === 'Move') {
      if (!moves.has(record.id)) moves.set(record.id, { file, record: record as MoveRecord });
    } else {
      pairs.push({ file, record: record as TransitionRecord });
    }
  }

  // Unknown state IDs on moves.
  for (const { file, record: move } of moves.values()) {
    for (const [key, name] of [
      ['entry_state', 'entry'],
      ['exit_state', 'exit'],
    ] as const) {
      if (!seenIds.State.has(move[key])) {
        errors.push({ rule: 'unknown-id', file, message: `${move.id}: ${name} state ${move[key]} has no State note` });
      }
    }
  }

  // Duplicate pairs, unknown move IDs and boundary mismatches on transitions.
  const pairFiles = new Map<string, string>();
  const uniquePairs: typeof pairs = [];
  for (const pair of pairs) {
    const { file, record } = pair;
    const key = `${record.from_move_id}>${record.to_move_id}`;
    const other = pairFiles.get(key);
    if (other !== undefined) {
      errors.push({
        rule: 'duplicate-pair',
        file,
        message: `${record.id}: duplicate pair ${record.from_move_id} to ${record.to_move_id}, also in ${other}`,
      });
      continue;
    }
    pairFiles.set(key, file);
    uniquePairs.push(pair);

    let known = true;
    for (const [key, name] of [
      ['from_move_id', 'source'],
      ['to_move_id', 'target'],
    ] as const) {
      if (!seenIds.Move.has(record[key])) {
        errors.push({ rule: 'unknown-id', file, message: `${record.id}: ${name} move ${record[key]} has no Move note` });
        known = false;
      }
    }
    const from = moves.get(record.from_move_id)?.record;
    const to = moves.get(record.to_move_id)?.record;
    // An unknown boundary state is already reported on its move; do not repeat it as a mismatch.
    const statesKnown = from && to && seenIds.State.has(from.exit_state) && seenIds.State.has(to.entry_state);
    if (known && from && to && statesKnown && record.status !== 'rejected' && from.exit_state !== to.entry_state) {
      errors.push({
        rule: 'boundary-mismatch',
        file,
        message: `${record.id}: ${from.id} ends in ${from.exit_state} but ${to.id} starts in ${to.entry_state}; the pair needs one exact shared state`,
      });
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  // Everything is consistent. Compile only approved records whose dependencies are approved.
  const excluded: ExcludedRecord[] = [];
  const review = { states: emptyCounts(), moves: emptyCounts(), transitions: emptyCounts(), excluded };

  const compiledStates: CatalogState[] = [];
  for (const { record: s } of [...states.values()].sort((a, b) => byCodeUnit(a.record.id, b.record.id))) {
    review.states[s.status]++;
    if (s.status !== 'approved') continue;
    review.states.compiled++;
    compiledStates.push({
      id: s.id,
      title: s.title,
      description: s.description,
      hold: s.hold,
      relative_position: s.relative_position,
      hand_connections: [...s.hand_connections],
      leader_weight_foot: s.leader_weight_foot,
      follower_weight_foot: s.follower_weight_foot,
      leader_facing: s.leader_facing,
      follower_facing: s.follower_facing,
      distance: s.distance,
      arm_configuration: s.arm_configuration,
      terminal: s.terminal === true,
      ...reviewOf(s),
    });
  }
  const approvedStates = new Set(compiledStates.map((s) => s.id));

  const compiledMoves: CatalogMove[] = [];
  for (const { record: m } of [...moves.values()].sort((a, b) => byCodeUnit(a.record.id, b.record.id))) {
    review.moves[m.status]++;
    if (m.status !== 'approved') continue;
    const unapproved = [m.entry_state, m.exit_state].filter((id, i, all) => all.indexOf(id) === i && !approvedStates.has(id));
    if (unapproved.length > 0) {
      excluded.push({ kind: 'move', id: m.id, reason: `boundary state ${unapproved.join(' and ')} is not approved` });
      continue;
    }
    review.moves.compiled++;
    compiledMoves.push({
      id: m.id,
      title: m.title,
      family: m.family,
      level: m.level,
      level_rank: LEVEL_RANK[m.level],
      styles: [...m.styles],
      counts: m.counts,
      energy: m.energy,
      energy_rank: ENERGY_RANK[m.energy],
      entry_state: m.entry_state,
      exit_state: m.exit_state,
      sections: [...m.sections],
      moments: [...m.moments],
      terminal: m.terminal === true,
      lead_cue: m.lead_cue,
      follow_cue: m.follow_cue,
      safety_level: m.safety_level,
      prerequisite_notes: m.prerequisite_notes,
      ...reviewOf(m),
    });
  }
  const compiledMoveById = new Map(compiledMoves.map((m) => [m.id, m]));

  const compiledPairs: CatalogCanFollow[] = [];
  const sortedPairs = [...uniquePairs].sort(
    (a, b) => byCodeUnit(a.record.from_move_id, b.record.from_move_id) || byCodeUnit(a.record.to_move_id, b.record.to_move_id),
  );
  for (const { record: t } of sortedPairs) {
    review.transitions[t.status]++;
    if (t.status !== 'approved') continue;
    const from = compiledMoveById.get(t.from_move_id);
    const to = compiledMoveById.get(t.to_move_id);
    const missing = [
      from ? null : t.from_move_id,
      to ? null : t.to_move_id,
    ].filter((id): id is string => id !== null);
    if (!from || !to) {
      excluded.push({ kind: 'transition', id: t.id, reason: `move ${missing.join(' and ')} does not compile` });
      continue;
    }
    // Guards for the invariants the checks above already enforce. If one ever
    // fails, the compiler is wrong; stop rather than emit a permissive graph.
    const cue = t.cue;
    if (from.exit_state !== to.entry_state || t.extra_counts !== 0 || cue === null || !/\S/.test(cue)) {
      throw new Error(`internal error: ${t.id} reached compilation without meeting the CAN_FOLLOW rules`);
    }
    review.transitions.compiled++;
    compiledPairs.push({
      id: t.id,
      from: t.from_move_id,
      to: t.to_move_id,
      state: from.exit_state,
      score: t.score,
      extra_counts: 0,
      source_extra_counts: t.source_extra_counts,
      cue,
      reasons: [...t.reasons],
      ...reviewOf(t),
    });
  }
  excluded.sort((a, b) => byCodeUnit(a.kind, b.kind) || byCodeUnit(a.id, b.id));

  const graph = {
    format: CATALOG_FORMAT,
    format_version: CATALOG_FORMAT_VERSION,
    states: compiledStates,
    moves: compiledMoves,
    can_follow: compiledPairs,
  } as const;
  return {
    ok: true,
    catalog: {
      format: graph.format,
      format_version: graph.format_version,
      content_hash: contentHash(graph),
      counts: { states: compiledStates.length, moves: compiledMoves.length, can_follow: compiledPairs.length },
      states: compiledStates,
      moves: compiledMoves,
      can_follow: compiledPairs,
      review,
    },
  };
}

/** The bytes written to build/catalog.json. */
export const renderCatalog = (catalog: Catalog) => `${JSON.stringify(catalog, null, 2)}\n`;

/** Read, compile and write. Returns the result; on failure any existing output file is removed. */
export function buildCatalog(vaultDir: string, outFile: string): CompileResult {
  const { notes, errors } = readVaultNotes(vaultDir);
  const result = compileCatalog(notes, errors);
  if (result.ok) {
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, renderCatalog(result.catalog), 'utf-8');
  } else {
    rmSync(outFile, { force: true });
  }
  return result;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const args = process.argv.slice(2);
  const options: Record<string, string> = { '--vault': 'vault', '--out': join('build', 'catalog.json') };
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]!;
    const value = args[i + 1];
    if (!(flag in options) || value === undefined || value.startsWith('--')) {
      console.error(`build_catalog: usage: node scripts/build_catalog.ts [--vault <dir>] [--out <file>]`);
      process.exit(2);
    }
    options[flag] = value;
  }
  const vaultDir = resolve(root, options['--vault']!);
  const outFile = resolve(root, options['--out']!);
  const result = buildCatalog(vaultDir, outFile);
  if (!result.ok) {
    for (const error of result.errors) console.error(`build_catalog: ${formatError(error)}`);
    console.error(`build_catalog: ${result.errors.length} error(s); no catalog written`);
    process.exit(1);
  }
  const { catalog } = result;
  const r = catalog.review;
  const line = (name: string, c: StatusCounts) =>
    `${name}: ${c.compiled} compiled (${c.approved} approved, ${c.pending} pending, ${c.rejected} rejected)`;
  console.log(`build_catalog: wrote ${outFile}`);
  console.log(`build_catalog: ${line('states', r.states)}`);
  console.log(`build_catalog: ${line('moves', r.moves)}`);
  console.log(`build_catalog: ${line('transitions', r.transitions)}`);
  if (r.excluded.length > 0) console.log(`build_catalog: ${r.excluded.length} approved record(s) excluded; see review.excluded`);
  console.log(`build_catalog: content_hash ${catalog.content_hash}`);
}
