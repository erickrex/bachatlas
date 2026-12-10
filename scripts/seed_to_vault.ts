// Convert the candidate catalog into pending vault notes (plan §4, §4.1, §6).
//
//   vault/Move/<id>.md          one note per move
//   vault/State/<id>.md         one note per boundary state
//   vault/Transition/<id>.md    one review record per candidate pair
//   vault/README.md             source hashes and catalog-level seed changes
//
// Rules this converter keeps:
// - Every record is `pending` with no reviewer, date, evidence or cue. Approval
//   comes only from a named human reviewer editing one note (plan §12).
// - `source_extra_counts` comes from the seed by pair, or null when the seed
//   has no such pair. `extra_counts` is the seed value where a seed pair
//   exists, otherwise the candidate value. A proposed correction stays in the
//   pair's `changes_from_seed` entry; only the reviewer edits `extra_counts`
//   (plan §6.2, R6.1).
// - Seed IDs and the seed SHA-256 are kept. The converter refuses a candidate
//   file whose recorded seed hash does not match the seed on disk.
// - Output is deterministic: sorted files, fixed key order, no timestamps.
//
// The vault is the reviewed source once review starts. A rerun therefore
// writes nothing when the vault already matches, and refuses to overwrite a
// vault that differs (for example one with review edits) unless --force.
//
// Usage:
//   node scripts/seed_to_vault.ts            create, or confirm unchanged
//   node scripts/seed_to_vault.ts --check    exit 1 if the vault differs
//   node scripts/seed_to_vault.ts --force    replace a differing vault
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {
  MoveRecord,
  type RecordSource,
  type SeedChange,
  StateRecord,
  TransitionRecord,
} from '../src/catalog/schema.ts';
import { parseNote, renderNote } from './vault_note.ts';

export const SEED_FILE = 'bachata_knowledge_base.example.json';
export const CANDIDATES_FILE = 'bachata_knowledge_base.candidates.json';
export const NOTE_DIRS = ['Move', 'State', 'Transition'] as const;
export const VAULT_README = 'README.md';

// ---------------------------------------------------------------------------
// Input shapes (only the fields the converter reads)
// ---------------------------------------------------------------------------

type EdgeTuple = [target: string, score: number, extraCounts: number, reasons: string[]];

interface SourceState {
  id: string;
  name?: string;
  description?: string;
  hold: string;
  relative_position: string;
  hand_connections: string[];
  leader_weight_foot: string;
  follower_weight_foot: string;
  leader_facing: string;
  follower_facing: string;
  distance: string;
  arm_configuration?: string;
  terminal?: boolean;
}

interface SourceMove {
  id: string;
  name: string;
  family: string;
  styles: string[];
  difficulty: string;
  duration_beats: number;
  energy: string;
  entry_state: string;
  exit_state: string;
  musical_fit: string[];
  musical_moments?: string[];
  safety: { level: string; prerequisites: string[] };
  terminal?: boolean;
  ordered_next: EdgeTuple[];
}

interface SourceFile {
  knowledge_base: { version: string; derived_from?: { file: string; version: string; sha256: string } };
  edge_tuple_schema: string[];
  canonical_states: SourceState[];
  moves: SourceMove[];
  changes_from_seed?: (SeedChange & Record<string, unknown>)[];
}

// ---------------------------------------------------------------------------
// Conversion
// ---------------------------------------------------------------------------

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const pairKey = (from: string, to: string) => `${from}>${to}`;
const fail = (message: string): never => {
  throw new Error(`seed_to_vault: ${message}`);
};

/** `changes_from_seed` entries sorted onto the records they describe. */
interface PlacedChanges {
  moves: Map<string, SeedChange[]>;
  states: Map<string, SeedChange[]>;
  pairs: Map<string, SeedChange[]>;
  catalog: SeedChange[];
}

/**
 * Put every `changes_from_seed` entry on the record it describes, in file
 * order. Entries that list many records (`new_moves`, `new_pairs`) are carried
 * to each listed record without the list, since the note is the record.
 * Entries scoped to all states, all moves or all seed moves go to each of
 * them. Entries about the catalog format go to the vault README. An unknown
 * kind or scope is an error, so no entry is silently dropped.
 */
function placeChanges(candidates: SourceFile, seedMoveIds: Set<string>): PlacedChanges {
  const moveIds = candidates.moves.map((m) => m.id);
  const stateIds = candidates.canonical_states.map((s) => s.id);
  const pairIds = new Set(candidates.moves.flatMap((m) => m.ordered_next.map((e) => pairKey(m.id, e[0]))));
  const placed: PlacedChanges = {
    moves: new Map(moveIds.map((id) => [id, []])),
    states: new Map(stateIds.map((id) => [id, []])),
    pairs: new Map([...pairIds].map((key) => [key, []])),
    catalog: [],
  };
  const put = (target: Map<string, SeedChange[]>, key: string, entry: SeedChange, what: string) =>
    (target.get(key) ?? fail(`changes_from_seed names unknown ${what} ${key}`)).push(entry);
  const without = (entry: Record<string, unknown>, field: string) =>
    Object.fromEntries(Object.entries(entry).filter(([k]) => k !== field)) as SeedChange;

  for (const entry of candidates.changes_from_seed ?? []) {
    const e = entry as Record<string, unknown>;
    switch (entry.kind) {
      case 'extra_counts':
      case 'reasons':
        put(placed.pairs, pairKey(String(e.from), String(e.to)), entry, 'pair');
        break;
      case 'level':
      case 'prerequisite':
      case 'style':
      case 'musical_fit':
        put(placed.moves, String(e.move), entry, 'move');
        break;
      case 'state':
        put(placed.states, String(e.state), entry, 'state');
        break;
      case 'new_moves':
        for (const id of e.moves as string[]) put(placed.moves, id, without(e, 'moves'), 'move');
        break;
      case 'new_pairs':
        for (const [from, to] of e.pairs as [string, string][]) {
          put(placed.pairs, pairKey(from, to), without(e, 'pairs'), 'pair');
        }
        break;
      case 'new_field':
      case 'removed_fields': {
        const scope = String(e.scope);
        const targets =
          scope === 'all canonical_states'
            ? stateIds.map((id) => [placed.states, id] as const)
            : scope === 'all moves'
              ? moveIds.map((id) => [placed.moves, id] as const)
              : scope === 'all seed moves'
                ? [...seedMoveIds].map((id) => [placed.moves, id] as const)
                : fail(`unknown ${entry.kind} scope "${scope}"`);
        for (const [target, id] of targets) put(target, id, entry, 'record');
        break;
      }
      case 'schema':
      case 'reason_code_definitions':
        placed.catalog.push(entry);
        break;
      default:
        fail(`unknown changes_from_seed kind "${entry.kind}"`);
    }
  }
  return placed;
}

const pendingReview = { status: 'pending', reviewer: null, reviewed_at: null, evidence: null } as const;

function stateBody(state: StateRecord): string {
  return [
    `# ${state.id}: ${state.title}`,
    state.description ?? '',
    'Pending review. Converted from the candidate catalog; nothing here is approved. The frontmatter is the record; this text is context only.',
    'Check hands, arm configuration, facing and weight-bearing foot (plan §12). Record a reviewer, date and evidence for a decision.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function moveBody(move: MoveRecord): string {
  const codes = move.prerequisite_codes.map((code) => `\`${code}\``).join(', ');
  return [
    `# ${move.id}: ${move.title}`,
    `Starts in [[${move.entry_state}]] and ends in [[${move.exit_state}]]. ${move.counts} counts, ${move.level}.`,
    codes
      ? `Prerequisite codes: ${codes}. The reviewer writes \`prerequisite_notes\` from them (plan §6.3).`
      : 'No prerequisite codes.',
    'Pending review. Converted from the candidate catalog; nothing here is approved. The frontmatter is the record; this text is context only.',
    'Write `lead_cue` and `follow_cue`, check the level, duration and boundary states, and record a reviewer, date and evidence for a decision.',
  ].join('\n\n');
}

function transitionBody(pair: TransitionRecord, from: SourceMove, to: SourceMove): string {
  const lines = [
    `# ${from.id} ${from.name} to ${to.id} ${to.name}`,
    `[[${from.id}]] ends in [[${from.exit_state}]]. [[${to.id}]] starts in [[${to.entry_state}]].`,
  ];
  if (pair.source_extra_counts !== null && pair.source_extra_counts > 0) {
    lines.push(
      `The seed counts ${pair.source_extra_counts} extra counts for this pair, so \`extra_counts\` starts at ${pair.extra_counts} and the pair cannot be approved as is. ` +
        'Any proposed correction is in `changes_from_seed`. Change `extra_counts` only after verifying the timing and boundary states, and record the evidence (plan §6.2).',
    );
  }
  lines.push(
    'Pending review. Converted from the candidate catalog; nothing here is approved. The frontmatter is the record; this text is context only.',
    'Matching states do not permit this pair by themselves. Approval needs `extra_counts: 0`, a `cue`, and a reviewer, date and evidence.',
  );
  return lines.join('\n\n');
}

function readmeNote(source: Omit<RecordSource, 'in_seed'>, counts: Record<string, number>, catalog: SeedChange[]): string {
  const body = [
    '# BachAtlas vault',
    `Generated by \`node scripts/seed_to_vault.ts\` from \`${CANDIDATES_FILE}\` ${source.candidates_version}, which derives from \`${SEED_FILE}\` ${source.seed_version}. Every record starts \`pending\`.`,
    '- `Move/`: one note per move. `STARTS_IN` and `ENDS_IN` come from `entry_state` and `exit_state`.\n- `State/`: one note per exact boundary state.\n- `Transition/`: one review record per candidate pair. Only an approved pair becomes `CAN_FOLLOW`.',
    'Review by editing one note at a time: set `status`, `reviewer`, `reviewed_at` and `evidence`, and write the cues. Never approve records in bulk or by script (plan §12).',
    'Once review has started, this vault is the source. Rerunning the converter writes nothing when the vault matches its output and refuses to overwrite review edits unless `--force` is passed.',
    'The frontmatter above records the source hashes and the seed changes that concern the catalog format rather than one record.',
  ].join('\n\n');
  return renderNote({ source, records: counts, changes_from_seed: catalog }, body);
}

/**
 * Convert the seed and candidate files into vault notes. Returns the notes as
 * relative POSIX paths mapped to file contents, sorted by path. Throws when
 * the inputs are inconsistent or any record fails its schema.
 */
export function convert(seedBytes: Uint8Array, candidatesBytes: Uint8Array): Map<string, string> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const seed = JSON.parse(decoder.decode(seedBytes)) as SourceFile;
  const candidates = JSON.parse(decoder.decode(candidatesBytes)) as SourceFile;

  const seedSha = sha256(seedBytes);
  const derived = candidates.knowledge_base.derived_from ?? fail('the candidate file does not name its seed');
  if (derived.sha256 !== seedSha) {
    fail(`the candidate file derives from seed ${derived.sha256}, but ${SEED_FILE} hashes to ${seedSha}`);
  }
  if (derived.version !== seed.knowledge_base.version) {
    fail(`the candidate file derives from seed ${derived.version}, but the seed is ${seed.knowledge_base.version}`);
  }
  // Both files keep extra counts at tuple index 2, under different names.
  if (seed.edge_tuple_schema[2] !== 'bridge_beats' || candidates.edge_tuple_schema[2] !== 'extra_counts') {
    fail('unexpected edge tuple schema; extra counts must be at index 2');
  }

  const base = {
    seed_version: seed.knowledge_base.version,
    seed_sha256: seedSha,
    candidates_version: candidates.knowledge_base.version,
    candidates_sha256: sha256(candidatesBytes),
  };
  const sourceOf = (in_seed: boolean): RecordSource => ({ ...base, in_seed });

  const seedStateIds = new Set(seed.canonical_states.map((s) => s.id));
  const seedMoveIds = new Set(seed.moves.map((m) => m.id));
  const seedPairs = new Map<string, number>();
  for (const move of seed.moves) {
    for (const [to, , extra] of move.ordered_next) seedPairs.set(pairKey(move.id, to), extra);
  }

  const placed = placeChanges(candidates, seedMoveIds);
  const files = new Map<string, string>();
  const add = (path: string, content: string) => {
    if (files.has(path)) fail(`duplicate record ${path}`);
    files.set(path, content);
  };

  for (const s of candidates.canonical_states) {
    const state = StateRecord.parse({
      id: s.id,
      title: s.name,
      description: s.description ?? null,
      hold: s.hold,
      relative_position: s.relative_position,
      hand_connections: s.hand_connections,
      leader_weight_foot: s.leader_weight_foot,
      follower_weight_foot: s.follower_weight_foot,
      leader_facing: s.leader_facing,
      follower_facing: s.follower_facing,
      distance: s.distance,
      arm_configuration: s.arm_configuration,
      ...(s.terminal ? { terminal: true } : {}),
      changes_from_seed: placed.states.get(s.id),
      source: sourceOf(seedStateIds.has(s.id)),
      ...pendingReview,
    });
    add(`State/${state.id}.md`, renderRecord(state, stateBody(state)));
  }

  const movesById = new Map(candidates.moves.map((m) => [m.id, m]));
  for (const m of candidates.moves) {
    const move = MoveRecord.parse({
      id: m.id,
      title: m.name,
      family: m.family,
      level: m.difficulty,
      styles: m.styles,
      counts: m.duration_beats,
      energy: m.energy,
      entry_state: m.entry_state,
      exit_state: m.exit_state,
      sections: m.musical_fit,
      moments: m.musical_moments ?? [],
      ...(m.terminal ? { terminal: true } : {}),
      lead_cue: null,
      follow_cue: null,
      safety_level: m.safety.level,
      prerequisite_codes: m.safety.prerequisites,
      prerequisite_notes: null,
      changes_from_seed: placed.moves.get(m.id),
      source: sourceOf(seedMoveIds.has(m.id)),
      ...pendingReview,
    });
    add(`Move/${move.id}.md`, renderRecord(move, moveBody(move)));
  }

  const converted = new Set<string>();
  for (const from of candidates.moves) {
    for (const [toId, score, candidateExtra, reasons] of from.ordered_next) {
      const key = pairKey(from.id, toId);
      const to = movesById.get(toId) ?? fail(`pair ${key} targets an unknown move`);
      const seedExtra = seedPairs.get(key);
      const pair = TransitionRecord.parse({
        id: `transition-${from.id}-${toId}`,
        from_move_id: from.id,
        to_move_id: toId,
        source_extra_counts: seedExtra ?? null,
        // The seed value wins where a seed pair exists. Never apply a proposed correction.
        extra_counts: seedExtra ?? candidateExtra,
        score,
        reasons,
        changes_from_seed: placed.pairs.get(key),
        source: sourceOf(seedExtra !== undefined),
        status: 'pending',
        cue: null,
        reviewer: null,
        reviewed_at: null,
        evidence: null,
      });
      for (const change of pair.changes_from_seed) {
        if (change.kind === 'extra_counts' && change.source_extra_counts !== pair.source_extra_counts) {
          fail(`${pair.id}: changes_from_seed records ${String(change.source_extra_counts)} seed extra counts, the seed has ${String(seedExtra)}`);
        }
      }
      converted.add(key);
      add(`Transition/${pair.id}.md`, renderRecord(pair, transitionBody(pair, from, to)));
    }
  }
  // Plan §4: a seed pair must stay a review record, never disappear.
  const dropped = [...seedPairs.keys()].filter((key) => !converted.has(key));
  if (dropped.length > 0) fail(`seed pairs missing from the candidate file: ${dropped.join(', ')}`);

  add(
    VAULT_README,
    readmeNote(
      base,
      { moves: candidates.moves.length, states: candidates.canonical_states.length, transitions: converted.size },
      placed.catalog,
    ),
  );
  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Render a record and prove it reads back as the same value. */
function renderRecord(record: Record<string, unknown>, body: string): string {
  const note = renderNote(record, body);
  if (!isDeepStrictEqual(parseNote(note).frontmatter, record)) {
    fail(`${String(record.id)} does not survive a YAML round trip`);
  }
  return note;
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/** Files the converter manages under `vaultDir`, as relative POSIX paths mapped to contents. */
export function readVault(vaultDir: string): Map<string, string> {
  const files = new Map<string, string>();
  const readme = join(vaultDir, VAULT_README);
  if (existsSync(readme)) files.set(VAULT_README, readFileSync(readme, 'utf-8'));
  for (const dir of NOTE_DIRS) {
    const path = join(vaultDir, dir);
    if (!existsSync(path)) continue;
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (entry.isFile()) files.set(`${dir}/${entry.name}`, readFileSync(join(path, entry.name), 'utf-8'));
    }
  }
  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export interface VaultDiff {
  changed: string[];
  missing: string[];
  extra: string[];
}

export function diffVault(expected: Map<string, string>, actual: Map<string, string>): VaultDiff {
  return {
    changed: [...expected].filter(([p, c]) => actual.has(p) && actual.get(p) !== c).map(([p]) => p),
    missing: [...expected.keys()].filter((p) => !actual.has(p)),
    extra: [...actual.keys()].filter((p) => !expected.has(p)),
  };
}

const isClean = (diff: VaultDiff) => diff.changed.length + diff.missing.length + diff.extra.length === 0;

const describeDiff = (diff: VaultDiff) =>
  (['changed', 'missing', 'extra'] as const)
    .filter((k) => diff[k].length > 0)
    .map((k) => `${diff[k].length} ${k} (${diff[k].slice(0, 5).join(', ')}${diff[k].length > 5 ? ', ...' : ''})`)
    .join('; ');

/**
 * Write the notes into `vaultDir`.
 * - `unchanged`: the vault already matches; nothing is written.
 * - `created`: the vault had no managed files; all notes are written.
 * - `replaced`: with `force`, the managed files are deleted and rewritten from scratch.
 * Without `force`, a differing vault is left alone and an error is thrown.
 */
export function writeVault(
  vaultDir: string,
  files: Map<string, string>,
  { force = false }: { force?: boolean } = {},
): 'unchanged' | 'created' | 'replaced' {
  const existing = readVault(vaultDir);
  const diff = diffVault(files, existing);
  if (isClean(diff)) return 'unchanged';
  if (existing.size > 0 && !force) {
    fail(`the vault differs from the converter output: ${describeDiff(diff)}. It may hold review edits. Pass --force to replace it.`);
  }
  const outcome = existing.size > 0 ? 'replaced' : 'created';
  rmSync(join(vaultDir, VAULT_README), { force: true });
  for (const dir of NOTE_DIRS) rmSync(join(vaultDir, dir), { recursive: true, force: true });
  for (const [path, content] of files) {
    const target = join(vaultDir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf-8');
  }
  return outcome;
}

/** SHA-256 over every managed file's path and contents, in path order. */
export function vaultDigest(files: Map<string, string>): string {
  const hash = createHash('sha256');
  for (const [path, content] of files) hash.update(`${path}\0${content}\0`);
  return hash.digest('hex');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const args = new Set(process.argv.slice(2));
  const unknown = [...args].filter((a) => a !== '--check' && a !== '--force');
  if (unknown.length > 0) fail(`unknown arguments: ${unknown.join(' ')}`);

  const files = convert(readFileSync(join(root, SEED_FILE)), readFileSync(join(root, CANDIDATES_FILE)));
  const vaultDir = join(root, 'vault');
  if (args.has('--check')) {
    const diff = diffVault(files, readVault(vaultDir));
    if (!isClean(diff)) {
      console.error(`seed_to_vault: vault differs from the converter output: ${describeDiff(diff)}`);
      process.exit(1);
    }
    console.log(`seed_to_vault: vault matches the converter output (${files.size} files, ${vaultDigest(files)})`);
  } else {
    const outcome = writeVault(vaultDir, files, { force: args.has('--force') });
    console.log(`seed_to_vault: ${outcome}, ${files.size} files, digest ${vaultDigest(files)}`);
  }
}
