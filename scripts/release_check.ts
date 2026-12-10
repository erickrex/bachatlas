// The release gate (plan §5.1, §10, §12 to §15; R1.5, R5.4, R6.3, R7.2,
// R10.3 to R10.5).
//
//   npm run release:check
//
// Runs every step below, in order, even after a failure, then prints a
// pass/fail table and exits 1 if any step failed. Nothing here edits a
// committed file: the catalog is rebuilt into a temporary directory, the
// native store is only opened read-only (by verify:store), and the last step
// proves the committed outputs have the same bytes as before the run.
//
//  1. seed             The seed audit passes and the seed's SHA-256 matches
//                      docs/seed_audit.json (the seed stays unchanged).
//  2. relate-pin       Both Relate packages are exactly 1.4.0 in package.json,
//                      the lockfile and node_modules.
//  3. vault-provenance Every note the converter wrote still exists, and the
//                      fields it owns (IDs, pair endpoints, source_extra_counts,
//                      source hashes) are unchanged. Review edits are expected.
//                      `seed_to_vault --check` is deliberately not run: it fails
//                      on any difference from the converter output, so it fails
//                      on every review edit, and a release needs review edits.
//  4. review-records   The vault compiles (build:catalog's own compiler, into a
//                      temporary file) and re-validates (build:graph's check);
//                      its content hash equals the catalog hash in graph.json
//                      and the manifest, and graph.json is byte-for-byte what
//                      build:graph writes from it, so the committed outputs are
//                      fresh. The release graph has at least one approved
//                      CAN_FOLLOW. Every compiled record names a reviewer who
//                      is neither an automated tool (AUTOMATED_REVIEWER) nor a
//                      placeholder, with an ISO review date between the
//                      candidate catalog's creation (2026-11-29) and today.
//  5. media            check:media --release: every song map, excerpt and
//                      rights record checks out, and every song has documented
//                      rights and labels approved by ear.
//  6. records          docs/media-rights.md and docs/provenance.md exist and are
//                      not empty; docs/validation.md holds at least one real
//                      record (rule: VALIDATION_RULE below).
//  7. test             npm test
//  8. build            npm run build (BASE_PATH passes through unchanged)
//  9. feasibility      The committed graph.json is loaded into in-process
//                      Relate WASM as the browser loads it. For every song the
//                      app offers, the setup bar's own choice space (levels
//                      with reviewed moves, reviewed start states, lengths
//                      4/8/12 the excerpt can hold) goes through
//                      supportedChoices; every published combination is then
//                      planned over several seeds and each routine is checked
//                      by the independent validator. Fails when no song is
//                      release-ready, a release-ready song publishes no
//                      combination, or any published combination fails to plan
//                      or validate (R1.5).
// 10. verify-store     npm run verify:store
// 11. outputs-untouched The committed outputs, seed, vault and song data have
//                      the same bytes as before the run.
//
// No step has a flag that relaxes it.
//
// Usage: node scripts/release_check.ts [--root <dir>]
// Exit status: 0 when every step passes, 1 otherwise, 2 on a usage error.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RelateDb } from '@relate/relate-wasm';
import { canonicalJson, initWasm, sha256Hex } from './_shared.ts';
import { AUTOMATED_REVIEWER, buildCatalog, type Catalog, formatError } from './build_catalog.ts';
import { checkPackageVersions, graphBuild, graphFile, OUTPUTS, RELATE_PACKAGES, renderJson, validateCatalog } from './build_graph.ts';
import { checkMedia, formatReport, INDEX_FILE, RIGHTS_FILE } from './check_media.ts';
import { CANDIDATES_FILE, convert, readVault, SEED_FILE } from './seed_to_vault.ts';
import { parseNote } from './vault_note.ts';
import { LEVELS, SongMap } from '../src/catalog/schema.ts';
import { execute, loadPlan, RELATE_VERSION, toQueryResult } from '../src/graph/engine.ts';
import { planRoutine, type QueryRunner, type SupportedChoice, supportedChoices } from '../src/planner/plan.ts';
import { catalogFacts, validateRoutine } from '../src/planner/validate.ts';
import { lengthsForSong } from '../src/ui/choices.ts';
import { candidateLevels, candidateStartStates, parseGraphFile, parseSongIndex, songOption, STYLE } from '../src/ui/data.ts';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

export interface StepResult {
  ok: boolean;
  /** Readable lines: what was checked, and every failure. */
  details: string[];
}

export interface CheckContext {
  root: string;
  /** Today's date, YYYY-MM-DD (UTC). Injected so tests are stable. */
  today: string;
}

const pass = (details: string[]): StepResult => ({ ok: true, details });
const failWith = (details: string[]): StepResult => ({ ok: false, details });
const readText = (path: string) => readFileSync(path, 'utf-8');
const todayUtc = () => new Date().toISOString().slice(0, 10);

/** Listing at most `n` items, with a count of the rest. */
const some = (items: readonly string[], n = 20) =>
  items.length <= n ? [...items] : [...items.slice(0, n), `... and ${items.length - n} more`];

// ---------------------------------------------------------------------------
// Reviewer and observer names
// ---------------------------------------------------------------------------

/** Names that stand in for a person rather than name one. Synthetic test data uses them. */
export const PLACEHOLDER_NAME =
  /\b(placeholder|synthetic|fixture|dummy|lorem|ipsum|tbd|todo|unknown|anonymous|nobody|none|not recorded|n\/a)\b/i;

/**
 * Review dates cannot predate the candidate catalog the vault was converted
 * from (generated 29 November 2026, docs/provenance.md).
 */
export const REVIEW_NOT_BEFORE = '2026-11-29';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isRealDate = (d: string) => ISO_DATE.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

/** Problems with a named person and a date on a record, or none. */
export function personAndDateProblems(label: string, role: string, name: unknown, date: unknown, today: string): string[] {
  const out: string[] = [];
  if (typeof name !== 'string' || !/\S/.test(name)) out.push(`${label}: no ${role}`);
  else if (AUTOMATED_REVIEWER.test(name)) out.push(`${label}: ${role} "${name}" names an automated tool; it needs a named person`);
  else if (PLACEHOLDER_NAME.test(name)) out.push(`${label}: ${role} "${name}" is a placeholder, not a named person`);
  if (typeof date !== 'string' || !isRealDate(date)) out.push(`${label}: date ${JSON.stringify(date)} is not an ISO date (YYYY-MM-DD)`);
  else if (date < REVIEW_NOT_BEFORE) out.push(`${label}: date ${date} predates the candidate catalog (${REVIEW_NOT_BEFORE})`);
  else if (date > today) out.push(`${label}: date ${date} is in the future (today is ${today})`);
  return out;
}

// ---------------------------------------------------------------------------
// 1. Seed
// ---------------------------------------------------------------------------

export function checkSeed(ctx: CheckContext, python = 'python3'): StepResult {
  const details: string[] = [];
  let ok = true;
  const audit = spawnSync(python, ['scripts/audit_seed.py', '--check', 'docs/seed_audit.json'], { cwd: ctx.root, encoding: 'utf-8' });
  if (audit.error) {
    ok = false;
    details.push(`could not run ${python}: ${audit.error.message}`);
  } else {
    const output = `${audit.stdout}${audit.stderr}`.trim().split('\n').filter(Boolean);
    if (audit.status !== 0) {
      ok = false;
      details.push(`audit_seed.py --check exited ${String(audit.status)}`, ...output);
    } else {
      details.push(...output.map((l) => `audit: ${l}`));
    }
  }
  const reportPath = join(ctx.root, 'docs/seed_audit.json');
  const seedPath = join(ctx.root, SEED_FILE);
  if (!existsSync(reportPath) || !existsSync(seedPath)) {
    return failWith([...details, `${existsSync(seedPath) ? 'docs/seed_audit.json' : SEED_FILE} is missing`]);
  }
  const recorded = (JSON.parse(readText(reportPath)) as { source_sha256?: unknown }).source_sha256;
  const actual = sha256Hex(readFileSync(seedPath));
  if (recorded !== actual) {
    ok = false;
    details.push(`${SEED_FILE} hashes to ${actual}, but docs/seed_audit.json records ${String(recorded)}; the seed must stay byte-for-byte unchanged`);
  } else {
    details.push(`${SEED_FILE} SHA-256 ${actual} matches docs/seed_audit.json`);
  }
  return { ok, details };
}

// ---------------------------------------------------------------------------
// 2. Relate pin
// ---------------------------------------------------------------------------

export function checkRelatePin(ctx: CheckContext): StepResult {
  const problems: string[] = [];
  const pkg = JSON.parse(readText(join(ctx.root, 'package.json'))) as Record<string, Record<string, string> | undefined>;
  const lock = JSON.parse(readText(join(ctx.root, 'package-lock.json'))) as {
    packages?: Record<string, { version?: string; optionalDependencies?: Record<string, string> }>;
  };
  for (const name of RELATE_PACKAGES) {
    const spec = pkg.dependencies?.[name] ?? pkg.devDependencies?.[name];
    if (spec !== RELATE_VERSION) problems.push(`package.json pins ${name} as ${JSON.stringify(spec)}, not exactly ${RELATE_VERSION}`);
  }
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    if (!/(^|\/)node_modules\/@relate\/relate[^/]*$/.test(path)) continue;
    if (entry.version !== RELATE_VERSION) problems.push(`package-lock.json has ${path} at ${String(entry.version)}`);
    for (const [dep, version] of Object.entries(entry.optionalDependencies ?? {})) {
      if (dep.startsWith('@relate/') && version !== RELATE_VERSION) problems.push(`package-lock.json: ${path} wants ${dep}@${version}`);
    }
  }
  for (const name of RELATE_PACKAGES) {
    if (!lock.packages?.[`node_modules/${name}`]) problems.push(`package-lock.json has no entry for ${name}`);
  }
  try {
    checkPackageVersions(ctx.root);
  } catch (e) {
    problems.push((e as Error).message);
  }
  return problems.length > 0
    ? failWith(problems)
    : pass([`${RELATE_PACKAGES.join(' and ')} are exactly ${RELATE_VERSION} in package.json, package-lock.json and node_modules`]);
}

// ---------------------------------------------------------------------------
// 3. Vault provenance
// ---------------------------------------------------------------------------

/** Frontmatter fields the converter owns. A reviewer edits other fields, never these. */
export const CONVERTER_OWNED: Record<'Move' | 'State' | 'Transition' | 'README', readonly string[]> = {
  State: ['id', 'source'],
  Move: ['id', 'source'],
  Transition: ['id', 'from_move_id', 'to_move_id', 'source_extra_counts', 'source'],
  README: ['source'],
};

export function checkVaultProvenance(ctx: CheckContext): StepResult {
  let expected: Map<string, string>;
  try {
    expected = convert(readFileSync(join(ctx.root, SEED_FILE)), readFileSync(join(ctx.root, CANDIDATES_FILE)));
  } catch (e) {
    return failWith([`the converter refused the seed and candidate files: ${(e as Error).message}`]);
  }
  const actual = readVault(join(ctx.root, 'vault'));
  const problems: string[] = [];
  let edited = 0;
  for (const [path, text] of expected) {
    const current = actual.get(path);
    if (current === undefined) {
      problems.push(`vault/${path} is missing; mark a record rejected instead of deleting its note`);
      continue;
    }
    if (current === text) continue;
    edited++;
    const kind = (path === 'README.md' ? 'README' : path.split('/')[0]) as keyof typeof CONVERTER_OWNED;
    let mine: Record<string, unknown>;
    let theirs: Record<string, unknown>;
    try {
      mine = parseNote(text).frontmatter as Record<string, unknown>;
      theirs = parseNote(current).frontmatter as Record<string, unknown>;
    } catch (e) {
      problems.push(`vault/${path}: ${(e as Error).message}`);
      continue;
    }
    if (typeof theirs !== 'object' || theirs === null) {
      problems.push(`vault/${path}: frontmatter is not a mapping`);
      continue;
    }
    for (const field of CONVERTER_OWNED[kind] ?? []) {
      const want = canonicalJson(mine[field] ?? null);
      const got = canonicalJson(theirs[field] ?? null);
      if (want !== got) problems.push(`vault/${path}: ${field} is ${got}; the converter wrote ${want} and only the converter sets it`);
    }
  }
  const added = [...actual.keys()].filter((p) => !expected.has(p));
  const missing = [...expected.keys()].filter((p) => !actual.has(p)).length;
  const summary =
    `${expected.size} converter notes: ${expected.size - edited - missing} unchanged, ${edited} with review edits, ` +
    `${missing} missing; ${added.length} note(s) added by reviewers`;
  return problems.length > 0 ? failWith([...some(problems), summary]) : pass([summary, 'converter-owned fields (IDs, pair endpoints, source_extra_counts, source hashes) are unchanged']);
}

// ---------------------------------------------------------------------------
// 4. Review records
// ---------------------------------------------------------------------------

export function checkReviewRecords(ctx: CheckContext): StepResult {
  const tmp = mkdtempSync(join(tmpdir(), 'bachatlas-release-'));
  try {
    const catalogFile = join(tmp, 'catalog.json');
    const compiled = buildCatalog(join(ctx.root, 'vault'), catalogFile);
    if (!compiled.ok) {
      return failWith([
        `the vault does not compile (${compiled.errors.length} error(s)):`,
        ...some(compiled.errors.map(formatError)),
      ]);
    }
    const revalidated = validateCatalog(JSON.parse(readText(catalogFile)));
    if (!revalidated.ok) return failWith(['the compiled catalog fails build:graph re-validation:', ...some(revalidated.errors)]);
    const catalog: Catalog = revalidated.catalog;
    const problems: string[] = [];
    const details: string[] = [];
    const r = compiled.catalog.review;
    details.push(
      `vault compiles: ${catalog.counts.states} states, ${catalog.counts.moves} moves, ${catalog.counts.can_follow} CAN_FOLLOW ` +
        `(approved/pending/rejected: states ${r.states.approved}/${r.states.pending}/${r.states.rejected}, ` +
        `moves ${r.moves.approved}/${r.moves.pending}/${r.moves.rejected}, ` +
        `transitions ${r.transitions.approved}/${r.transitions.pending}/${r.transitions.rejected}; ${r.excluded.length} approved but excluded)`,
      `content_hash ${catalog.content_hash}`,
    );

    // The committed outputs come from this catalog.
    const graphPath = join(ctx.root, OUTPUTS.graph);
    const manifestPath = join(ctx.root, OUTPUTS.manifest);
    if (!existsSync(graphPath)) problems.push(`${OUTPUTS.graph} is missing; run npm run build:catalog && npm run build:graph`);
    if (!existsSync(manifestPath)) problems.push(`${OUTPUTS.manifest} is missing; run npm run build:catalog && npm run build:graph`);
    if (existsSync(graphPath) && existsSync(manifestPath)) {
      const graphText = readText(graphPath);
      const graphHash = (JSON.parse(graphText) as { catalog_hash?: unknown }).catalog_hash;
      const manifestHash = (JSON.parse(readText(manifestPath)) as { catalog_hash?: unknown }).catalog_hash;
      for (const [name, hash] of [
        [OUTPUTS.graph, graphHash],
        [OUTPUTS.manifest, manifestHash],
      ] as const) {
        if (hash !== catalog.content_hash) {
          problems.push(
            `${name} has catalog_hash ${String(hash)}, but the vault compiles to ${catalog.content_hash}; ` +
              'the committed outputs are stale: run npm run build:catalog && npm run build:graph',
          );
        }
      }
      if (graphHash === catalog.content_hash && renderJson(graphFile(catalog, graphBuild(catalog))) !== graphText) {
        problems.push(`${OUTPUTS.graph} has the right catalog_hash but is not what build:graph writes from it; run npm run build:graph`);
      }
      if (problems.length === 0) details.push(`${OUTPUTS.graph} and ${OUTPUTS.manifest} match the vault`);
    }

    // A release needs a graph to plan with.
    if (catalog.counts.can_follow === 0) {
      problems.push(
        `the release graph is empty: 0 approved CAN_FOLLOW pairs (${catalog.counts.moves} moves, ${catalog.counts.states} states compile)`,
        'a named human reviewer approves moves, states and pairs one record at a time (plan §12)',
      );
    }

    // Every approval names a person, on a plausible date.
    const records = [
      ...catalog.states.map((s) => ({ label: `state ${s.id}`, ...s })),
      ...catalog.moves.map((m) => ({ label: `move ${m.id}`, ...m })),
      ...catalog.can_follow.map((p) => ({ label: `pair ${p.id}`, ...p })),
    ];
    const reviewProblems = records.flatMap((rec) => personAndDateProblems(rec.label, 'reviewer', rec.reviewer, rec.reviewed_at, ctx.today));
    problems.push(...some(reviewProblems));
    if (records.length > 0 && reviewProblems.length === 0) {
      const reviewers = [...new Set(records.map((rec) => rec.reviewer))].sort();
      details.push(`${records.length} approved record(s), each with a named reviewer and date: ${reviewers.join(', ')}`);
    }
    return problems.length > 0 ? failWith([...problems, ...details]) : pass(details);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 5. Media
// ---------------------------------------------------------------------------

export function checkMediaRelease(ctx: CheckContext): StepResult {
  const report = checkMedia(ctx.root);
  const lines = formatReport(report).map((l) => l.replace(/^check_media: /, ''));
  if (!report.ok) return failWith(lines);
  if (!report.releaseReady) return failWith(['not every song is release-ready (check:media --release)', ...lines]);
  const index = parseSongIndex(JSON.parse(readText(join(ctx.root, INDEX_FILE))));
  const labellingProblems: string[] = [];
  for (const entry of index.songs) {
    const song = SongMap.parse(JSON.parse(readText(join(ctx.root, 'public', entry.path))));
    labellingProblems.push(
      ...personAndDateProblems(`song ${entry.id}`, 'labeller', song.labelling.labeller, song.labelling.labelled_at, ctx.today),
    );
  }
  if (labellingProblems.length > 0) return failWith([...some(labellingProblems), ...lines]);
  return pass(lines);
}

// ---------------------------------------------------------------------------
// 6. Records: provenance, media rights, validation
// ---------------------------------------------------------------------------

export const VALIDATION_FILE = 'docs/validation.md';
export const PROVENANCE_FILE = 'docs/provenance.md';

/** Kept in sync with the instructions in docs/validation.md. */
export const VALIDATION_RULE =
  'docs/validation.md needs at least one record under "## Records", and every record there must be complete: ' +
  'a "### YYYY-MM-DD: title" heading (not before 2026-11-29, not after today), "- Kind: trial" or "- Kind: technical", ' +
  'an "- Observer:" naming the person who recorded it (not a tool or placeholder), and non-empty "- What was tried:" ' +
  'and "- Observations:" fields. At least one record must be a trial. Fenced code blocks and HTML comments are ignored.';

export interface ValidationRecord {
  heading: string;
  date: string | null;
  fields: Record<string, string>;
}

/** The records under "## Records", with fenced code and HTML comments removed. */
export function validationRecords(markdown: string): ValidationRecord[] {
  // HTML comments, including an unclosed one, then fenced code blocks, line by line.
  const uncommented = markdown.replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?(-->|$)/g, '');
  const lines: string[] = [];
  let fence: string | null = null;
  for (const line of uncommented.split('\n')) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === null && marker) fence = marker[0]!.repeat(marker.length);
    else if (fence !== null && marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null;
    else if (fence === null) lines.push(line);
  }
  const start = lines.findIndex((l) => /^##\s+Records\s*$/i.test(l));
  if (start === -1) return [];
  const records: ValidationRecord[] = [];
  let current: ValidationRecord | null = null;
  for (const line of lines.slice(start + 1)) {
    if (/^##\s/.test(line)) break;
    const heading = /^###\s+(.+?)\s*$/.exec(line);
    if (heading) {
      const date = /^(\d{4}-\d{2}-\d{2})\b/.exec(heading[1]!)?.[1] ?? null;
      current = { heading: heading[1]!, date, fields: {} };
      records.push(current);
      continue;
    }
    const field = /^[-*]\s+([A-Za-z][A-Za-z ]*?):\s*(.*)$/.exec(line);
    if (field && current) current.fields[field[1]!.trim().toLowerCase()] = field[2]!.trim();
  }
  return records;
}

export function checkValidationText(markdown: string, today: string): { ok: boolean; details: string[] } {
  const records = validationRecords(markdown);
  const problems: string[] = [];
  if (records.length === 0) problems.push('docs/validation.md has no records yet (the template alone does not count)');
  for (const rec of records) {
    const label = `record "${rec.heading}"`;
    problems.push(...personAndDateProblems(label, 'observer', rec.fields.observer, rec.date, today));
    const kind = rec.fields.kind?.toLowerCase();
    if (kind !== 'trial' && kind !== 'technical') problems.push(`${label}: Kind must be trial or technical, not ${JSON.stringify(rec.fields.kind ?? null)}`);
    for (const key of ['what was tried', 'observations']) {
      const value = rec.fields[key];
      if (value === undefined || !/\S/.test(value) || PLACEHOLDER_NAME.test(value)) problems.push(`${label}: "${key}" is missing or a placeholder`);
    }
  }
  if (records.length > 0 && !records.some((r) => r.fields.kind?.toLowerCase() === 'trial')) {
    problems.push('docs/validation.md has no trial record: a teacher or dancer trial is required (plan §12)');
  }
  return problems.length > 0
    ? { ok: false, details: [...some(problems), `rule: ${VALIDATION_RULE}`] }
    : { ok: true, details: [`${records.length} validation record(s), ${records.filter((r) => r.fields.kind?.toLowerCase() === 'trial').length} trial(s)`] };
}

export function checkRecords(ctx: CheckContext): StepResult {
  const problems: string[] = [];
  const details: string[] = [];
  for (const file of [RIGHTS_FILE, PROVENANCE_FILE]) {
    const path = join(ctx.root, file);
    if (!existsSync(path)) problems.push(`${file} is missing`);
    else if (!/\S/.test(readText(path))) problems.push(`${file} is empty`);
    else details.push(`${file} present`);
  }
  const validation = join(ctx.root, VALIDATION_FILE);
  if (!existsSync(validation)) {
    problems.push(`${VALIDATION_FILE} is missing`);
  } else {
    const result = checkValidationText(readText(validation), ctx.today);
    (result.ok ? details : problems).push(...result.details);
  }
  return problems.length > 0 ? failWith([...problems, ...details]) : pass(details);
}

// ---------------------------------------------------------------------------
// 9. Feasibility sweep
// ---------------------------------------------------------------------------

export const SWEEP_SEEDS = [0, 1, 2, 3, 0xffffffff] as const;

export interface SweepSong {
  song: SongMap;
  releaseReady: boolean;
}

export interface SweepOptions {
  seeds?: readonly number[];
  /** Injected for tests; the real planner and validator by default. */
  plan?: typeof planRoutine;
  validate?: typeof validateRoutine;
}

export interface SweepResult extends StepResult {
  /** Supported combinations per song. */
  choices: Record<string, SupportedChoice[]>;
}

/** The supported-combinations table for one song. */
export function choicesTable(songId: string, levels: readonly number[], states: readonly string[], lengths: readonly number[], choices: readonly SupportedChoice[]): string[] {
  if (levels.length === 0 || states.length === 0 || lengths.length === 0) {
    return [`${songId}: nothing to offer (${levels.length} level(s) with reviewed moves, ${states.length} reviewed start state(s), ${lengths.length} length(s) the excerpt holds)`];
  }
  const width = Math.max(...states.map((s) => s.length), 'start state'.length);
  const lines = [`${songId}:`, `  ${'level'.padEnd(13)} ${'start state'.padEnd(width)} ${lengths.map((n) => `${n} blocks`.padStart(10)).join('')}`];
  for (const level of levels) {
    for (const state of states) {
      const cells = lengths.map((n) =>
        (choices.some((c) => c.max_level === level && c.start_state === state && c.blocks === n) ? 'yes' : 'no').padStart(10),
      );
      lines.push(`  ${(LEVELS[level] ?? String(level)).padEnd(13)} ${state.padEnd(width)} ${cells.join('')}`);
    }
  }
  return lines;
}

/**
 * Load graph.json into a fresh in-memory WASM store and sweep every offered
 * song's published combinations, as the setup bar computes them.
 */
export async function feasibilitySweep(graphJson: unknown, songs: readonly SweepSong[], options: SweepOptions = {}): Promise<SweepResult> {
  const seeds = options.seeds ?? SWEEP_SEEDS;
  const plan = options.plan ?? planRoutine;
  const validate = options.validate ?? validateRoutine;
  const problems: string[] = [];
  const details: string[] = [];
  const choicesBySong: Record<string, SupportedChoice[]> = {};

  let bundle;
  try {
    bundle = parseGraphFile(graphJson);
  } catch (e) {
    return { ok: false, details: [`graph.json does not parse: ${(e as Error).message}`], choices: {} };
  }
  const facts = catalogFacts(graphJson);
  initWasm();
  const db = new RelateDb();
  try {
    try {
      // The browser worker's own load: every envelope's error is checked, then every verification check.
      loadPlan(db, bundle.plan);
    } catch (e) {
      return { ok: false, details: [`graph.json does not load into Relate WASM: ${(e as Error).message}`], choices: {} };
    }
    const run: QueryRunner = async (statement) => toQueryResult(statement, execute(db, statement));
    const levels = candidateLevels(bundle.facts, STYLE);
    const states = candidateStartStates(bundle);
    details.push(`graph ${bundle.catalog_hash}: ${bundle.counts.moves} moves, ${bundle.counts.states} states, ${bundle.counts.can_follow} CAN_FOLLOW`);
    if (songs.length === 0) problems.push('the app offers no song');
    if (!songs.some((s) => s.releaseReady)) problems.push('no song is release-ready, so no release combination can be published');

    let planned = 0;
    for (const { song, releaseReady } of songs) {
      const lengths = lengthsForSong(song);
      const { choices } = await supportedChoices(run, song, { levels, start_states: states, lengths, style: STYLE });
      choicesBySong[song.id] = choices;
      details.push(...choicesTable(`${song.id}${releaseReady ? '' : ' (not release-ready)'}`, levels, states, lengths, choices));
      if (releaseReady && choices.length === 0) problems.push(`${song.id}: the published choice set is empty`);
      for (const choice of choices) {
        for (const seed of seeds) {
          const label = `${song.id} ${LEVELS[choice.max_level]} from ${choice.start_state}, ${choice.blocks} blocks, seed ${seed}`;
          let result;
          try {
            result = await plan(
              { run, song, catalog_hash: bundle.catalog_hash },
              { song_id: song.id, blocks: choice.blocks, max_level: choice.max_level, style: STYLE, start_state: choice.start_state, exclude: [], seed },
            );
          } catch (e) {
            problems.push(`${label}: the planner failed: ${(e as Error).message}`);
            continue;
          }
          planned++;
          if (!result.ok) {
            problems.push(`${label}: published but not plannable: ${result.failure.code}: ${result.failure.message}`);
            continue;
          }
          const verdict = validate(result.routine, facts, song);
          if (!verdict.ok) {
            problems.push(`${label}: the validator rejects the routine: ${verdict.violations.map((v) => `${v.code}: ${v.message}`).join('; ')}`);
          }
        }
      }
    }
    if (songs.length > 0 && Object.values(choicesBySong).every((c) => c.length === 0)) {
      problems.push('the graph publishes no level, start state and length combination for any song');
    }
    details.push(`planned ${planned} routine(s) over seeds ${seeds.join(', ')} and validated each independently`);
  } finally {
    db.free();
  }
  return { ok: problems.length === 0, details: [...some(problems, 40), ...details], choices: choicesBySong };
}

/** The songs the app offers, with their release readiness from check:media. */
export function offeredSongs(root: string): { songs: SweepSong[]; problems: string[] } {
  const problems: string[] = [];
  const index = parseSongIndex(JSON.parse(readText(join(root, INDEX_FILE))));
  const media = checkMedia(root);
  const songs: SweepSong[] = [];
  for (const entry of index.songs) {
    const option = songOption(entry, JSON.parse(readText(join(root, 'public', entry.path))));
    if (option.song === null) {
      problems.push(`${entry.id}: not offered: ${option.problem ?? 'unknown problem'}`);
      continue;
    }
    songs.push({ song: option.song, releaseReady: media.songs.find((s) => s.id === entry.id)?.releaseReady === true });
  }
  return { songs, problems };
}

export async function checkFeasibility(ctx: CheckContext): Promise<StepResult> {
  const graphPath = join(ctx.root, OUTPUTS.graph);
  if (!existsSync(graphPath)) return failWith([`${OUTPUTS.graph} is missing`]);
  const { songs, problems } = offeredSongs(ctx.root);
  const result = await feasibilitySweep(JSON.parse(readText(graphPath)), songs);
  return { ok: problems.length === 0 && result.ok, details: [...problems, ...result.details] };
}

// ---------------------------------------------------------------------------
// 7, 8, 10. npm scripts
// ---------------------------------------------------------------------------

/** Run `npm run <script>` with output streamed through. */
export function npmRun(ctx: CheckContext, script: string): StepResult {
  const npmCli = process.env.npm_execpath;
  const [command, args] = npmCli && /npm-cli\.[cm]?js$/.test(npmCli)
    ? [process.execPath, [npmCli, 'run', script]]
    : ['npm', ['run', script]];
  const started = Date.now();
  const result = spawnSync(command, args, { cwd: ctx.root, stdio: 'inherit', env: process.env });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (result.error) return failWith([`could not run npm run ${script}: ${result.error.message}`]);
  return result.status === 0
    ? pass([`npm run ${script} passed (${seconds} s)`])
    : failWith([`npm run ${script} exited ${String(result.status ?? result.signal)} (${seconds} s); see its output above`]);
}

// ---------------------------------------------------------------------------
// 11. Committed outputs untouched
// ---------------------------------------------------------------------------

/** Files a release check must never change. Directories are listed recursively. */
export const PROTECTED_PATHS = [
  OUTPUTS.graph,
  OUTPUTS.store,
  OUTPUTS.manifest,
  SEED_FILE,
  CANDIDATES_FILE,
  'docs',
  'vault',
  'public/data/songs',
  'public/audio',
] as const;

function listFiles(path: string): string[] {
  if (!existsSync(path)) return [];
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true })
    .flatMap((e) => listFiles(join(path, e.name)))
    .sort();
}

/** SHA-256 of every protected file, keyed by its path under `root`. Also lists the files beside the store. */
export function fingerprint(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of PROTECTED_PATHS) {
    for (const file of listFiles(join(root, p))) out[relative(root, file)] = sha256Hex(readFileSync(file));
  }
  const dataDir = join(root, 'data');
  out['(data/ listing)'] = existsSync(dataDir) ? readdirSync(dataDir).sort().join(',') : '';
  return out;
}

export function compareFingerprints(before: Record<string, string>, after: Record<string, string>): StepResult {
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((k) => before[k] !== after[k])
    .sort()
    .map((k) => (before[k] === undefined ? `${k} appeared` : after[k] === undefined ? `${k} disappeared` : `${k} changed`));
  return changed.length > 0
    ? failWith([...some(changed), 'the release check must not modify committed files'])
    : pass([`${Object.keys(before).length - 1} committed file(s) unchanged`]);
}

// ---------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------

export interface Step {
  id: string;
  title: string;
  run: (ctx: CheckContext) => StepResult | Promise<StepResult>;
}

export const STEPS: readonly Step[] = [
  { id: 'seed', title: 'Seed audit and seed bytes', run: (ctx) => checkSeed(ctx) },
  { id: 'relate-pin', title: 'Relate pinned to 1.4.0', run: checkRelatePin },
  { id: 'vault-provenance', title: 'Vault provenance', run: checkVaultProvenance },
  { id: 'review-records', title: 'Review records and fresh outputs', run: checkReviewRecords },
  { id: 'media', title: 'Media rights and labelling (check:media --release)', run: checkMediaRelease },
  { id: 'records', title: 'Provenance, media-rights and validation records', run: checkRecords },
  { id: 'test', title: 'npm test', run: (ctx) => npmRun(ctx, 'test') },
  { id: 'build', title: 'npm run build', run: (ctx) => npmRun(ctx, 'build') },
  { id: 'feasibility', title: 'Feasibility sweep', run: checkFeasibility },
  { id: 'verify-store', title: 'npm run verify:store', run: (ctx) => npmRun(ctx, 'verify:store') },
];

export interface PipelineResult {
  ok: boolean;
  results: { id: string; title: string; result: StepResult }[];
}

/** Run every step (a throwing step is a failed step), then the untouched-outputs check. */
export async function runReleaseCheck(
  ctx: CheckContext,
  steps: readonly Step[] = STEPS,
  log: (line: string) => void = console.log,
): Promise<PipelineResult> {
  const before = fingerprint(ctx.root);
  const results: PipelineResult['results'] = [];
  const all = [
    ...steps,
    { id: 'outputs-untouched', title: 'Committed files untouched', run: (c: CheckContext) => compareFingerprints(before, fingerprint(c.root)) },
  ];
  for (const [i, step] of all.entries()) {
    log(`\nrelease_check: [${i + 1}/${all.length}] ${step.title}`);
    let result: StepResult;
    try {
      result = await step.run(ctx);
    } catch (e) {
      result = failWith([`the step threw: ${(e as Error).stack ?? String(e)}`]);
    }
    for (const line of result.details) log(`  ${line}`);
    log(`release_check: ${step.id}: ${result.ok ? 'PASS' : 'FAIL'}`);
    results.push({ id: step.id, title: step.title, result });
  }
  return { ok: results.every((r) => r.result.ok), results };
}

export function summaryTable(results: PipelineResult['results']): string[] {
  const width = Math.max(...results.map((r) => r.id.length));
  return [
    'release_check: summary',
    ...results.map((r, i) => {
      const reason = r.result.ok ? '' : `  ${r.result.details[0] ?? ''}`;
      return `  ${String(i + 1).padStart(2)}. ${r.id.padEnd(width)}  ${r.result.ok ? 'PASS' : 'FAIL'}${reason.length > 160 ? `${reason.slice(0, 157)}...` : reason}`;
    }),
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let root = REPO_ROOT;
  if (args.length === 2 && args[0] === '--root') root = resolve(REPO_ROOT, args[1]!);
  else if (args.length > 0) {
    console.error('release_check: usage: node scripts/release_check.ts [--root <dir>]');
    process.exit(2);
  }
  const { ok, results } = await runReleaseCheck({ root, today: todayUtc() });
  console.log('');
  for (const line of summaryTable(results)) console.log(line);
  const failed = results.filter((r) => !r.result.ok).map((r) => r.id);
  console.log(ok ? 'release_check: PASS, every step passed' : `release_check: FAIL (${failed.join(', ')})`);
  if (!ok) process.exit(1);
}
