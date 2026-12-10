// Converter tests (plan §4, §4.1, §6.2; R6.1). They convert the real seed and
// candidate files into a temporary vault, so they stay valid after review
// edits change the committed vault.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { MoveRecord, StateRecord, TransitionRecord } from '../src/catalog/schema';
import {
  CANDIDATES_FILE,
  convert,
  readVault,
  SEED_FILE,
  vaultDigest,
  writeVault,
} from '../scripts/seed_to_vault';
import { parseNote } from '../scripts/vault_note';

const root = fileURLToPath(new URL('..', import.meta.url));
const seedBytes = readFileSync(join(root, SEED_FILE));
const candidatesBytes = readFileSync(join(root, CANDIDATES_FILE));
const seed = JSON.parse(seedBytes.toString('utf-8')) as {
  moves: { id: string; ordered_next: [string, number, number, string[]][] }[];
};
const candidates = JSON.parse(candidatesBytes.toString('utf-8')) as {
  knowledge_base: { derived_from: { sha256: string } };
  moves: { id: string; safety: { prerequisites: string[] }; ordered_next: [string, number, number, string[]][] }[];
  canonical_states: { id: string }[];
  changes_from_seed: { kind: string; from?: string; to?: string; proposed_extra_counts?: number }[];
};

const SEED_SHA256 = '90d2f644d84cb296f7904186ba9ee43f1f317c94230e3ac7db8f8176d22d8d34';

let files: Map<string, string>;
let moves: MoveRecord[];
let states: StateRecord[];
let pairs: TransitionRecord[];

beforeAll(() => {
  files = convert(seedBytes, candidatesBytes);
  const records = (dir: string) =>
    [...files].filter(([path]) => path.startsWith(`${dir}/`)).map(([path, text]) => ({ path, ...parseNote(text) }));
  moves = records('Move').map((n) => MoveRecord.parse(n.frontmatter));
  states = records('State').map((n) => StateRecord.parse(n.frontmatter));
  pairs = records('Transition').map((n) => TransitionRecord.parse(n.frontmatter));
});

const temps: string[] = [];
const tempVault = () => {
  const dir = mkdtempSync(join(tmpdir(), 'bachatlas-vault-'));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const seedExtraPairs = seed.moves.flatMap((m) =>
  m.ordered_next.filter(([, , extra]) => extra > 0).map(([to, , extra]) => ({ id: `transition-${m.id}-${to}`, extra })),
);
const seedPairIds = new Set(seed.moves.flatMap((m) => m.ordered_next.map(([to]) => `transition-${m.id}-${to}`)));

describe('seed_to_vault', () => {
  it('writes one note per move, state and candidate pair, each named by its ID', () => {
    const candidatePairs = candidates.moves.reduce((n, m) => n + m.ordered_next.length, 0);
    expect(moves).toHaveLength(candidates.moves.length);
    expect(states).toHaveLength(candidates.canonical_states.length);
    expect(pairs).toHaveLength(candidatePairs);
    expect([moves.length, states.length, pairs.length]).toEqual([66, 9, 347]);
    for (const record of [...moves, ...states, ...pairs]) {
      const dir = 'from_move_id' in record ? 'Transition' : 'counts' in record ? 'Move' : 'State';
      expect(files.has(`${dir}/${record.id}.md`)).toBe(true);
    }
  });

  it('writes every record pending, with no reviewer, date, evidence, cues or notes', () => {
    for (const record of [...moves, ...states, ...pairs]) {
      expect(record).toMatchObject({ status: 'pending', reviewer: null, reviewed_at: null, evidence: null });
    }
    for (const pair of pairs) expect(pair.cue).toBeNull();
    for (const move of moves) {
      expect(move).toMatchObject({ lead_cue: null, follow_cue: null, prerequisite_notes: null });
    }
  });

  it('keeps the 11 seed extra-count pairs at 2, with the proposed 0 only in changes_from_seed', () => {
    expect(seedExtraPairs).toHaveLength(11);
    for (const { id, extra } of seedExtraPairs) {
      const pair = pairs.find((p) => p.id === id)!;
      expect(extra).toBe(2);
      expect(pair).toMatchObject({ source_extra_counts: 2, extra_counts: 2, status: 'pending' });
      const proposals = pair.changes_from_seed.filter((c) => c.kind === 'extra_counts');
      expect(proposals).toEqual([expect.objectContaining({ source_extra_counts: 2, proposed_extra_counts: 0 })]);
    }
    // Every extra_counts proposal in the candidate file landed on one of these pairs.
    const proposed = candidates.changes_from_seed.filter((c) => c.kind === 'extra_counts');
    expect(proposed.map((c) => `transition-${c.from}-${c.to}`).sort()).toEqual(seedExtraPairs.map((p) => p.id).sort());
  });

  it('gives pairs without a seed source source_extra_counts null and the candidate extra counts', () => {
    const unsourced = pairs.filter((p) => !seedPairIds.has(p.id));
    expect(unsourced).toHaveLength(207);
    const candidateExtra = new Map(
      candidates.moves.flatMap((m) => m.ordered_next.map(([to, , extra]) => [`transition-${m.id}-${to}`, extra])),
    );
    for (const pair of unsourced) {
      expect(pair.source_extra_counts).toBeNull();
      expect(pair.source?.in_seed).toBe(false);
      expect(pair.extra_counts).toBe(candidateExtra.get(pair.id));
    }
  });

  it('keeps the seed extra counts as provenance on every seed pair', () => {
    const seedExtra = new Map(
      seed.moves.flatMap((m) => m.ordered_next.map(([to, , extra]) => [`transition-${m.id}-${to}`, extra])),
    );
    expect(seedExtra.size).toBe(140);
    for (const [id, extra] of seedExtra) {
      const pair = pairs.find((p) => p.id === id)!;
      expect(pair).toMatchObject({ source_extra_counts: extra, extra_counts: extra });
      expect(pair.source?.in_seed).toBe(true);
    }
  });

  it('keeps seed IDs and the seed source hash', () => {
    expect(candidates.knowledge_base.derived_from.sha256).toBe(SEED_SHA256);
    const candidatesSha = createHash('sha256').update(candidatesBytes).digest('hex');
    for (const record of [...moves, ...states, ...pairs]) {
      expect(record.source).toMatchObject({ seed_sha256: SEED_SHA256, candidates_sha256: candidatesSha });
    }
    const seedMoveIds = seed.moves.map((m) => m.id);
    expect(moves.filter((m) => m.source?.in_seed).map((m) => m.id)).toEqual(seedMoveIds);
    expect(moves.filter((m) => !m.source?.in_seed).map((m) => m.id)).toEqual(
      Array.from({ length: 16 }, (_, i) => `M0${51 + i}`),
    );
    expect(states.every((s) => s.source?.in_seed)).toBe(true);
  });

  it('carries safety.prerequisites as prerequisite_codes', () => {
    for (const move of candidates.moves) {
      expect(moves.find((m) => m.id === move.id)!.prerequisite_codes).toEqual(move.safety.prerequisites);
    }
    expect(moves.find((m) => m.id === 'M010')!.prerequisite_codes).toEqual(['stable_basic_timing', 'syncopated_timing']);
  });

  it('places every changes_from_seed entry on a record or the vault README', () => {
    const readme = parseNote(files.get('README.md')!).frontmatter as { changes_from_seed: { kind: string }[] };
    const all = [...moves, ...states, ...pairs].flatMap((r) => r.changes_from_seed);
    const kinds = new Set([...all, ...readme.changes_from_seed].map((c) => c.kind));
    expect(kinds).toEqual(new Set(candidates.changes_from_seed.map((c) => c.kind)));
    // Record-scoped kinds appear once per record they name.
    const count = (kind: string) => all.filter((c) => c.kind === kind).length;
    expect(count('reasons')).toBe(87);
    expect(count('musical_fit')).toBe(50);
    expect(count('state')).toBe(9);
    expect(count('new_pairs')).toBe(207);
    expect(count('new_moves')).toBe(16);
    expect(readme.changes_from_seed.map((c) => c.kind)).toEqual(['schema', 'reason_code_definitions']);
  });

  it('produces identical bytes on every run, and a rerun writes nothing', () => {
    expect(vaultDigest(convert(seedBytes, candidatesBytes))).toBe(vaultDigest(files));
    const dir = tempVault();
    expect(writeVault(dir, files)).toBe('created');
    const first = vaultDigest(readVault(dir));
    expect(first).toBe(vaultDigest(files));
    expect(writeVault(dir, convert(seedBytes, candidatesBytes))).toBe('unchanged');
    expect(vaultDigest(readVault(dir))).toBe(first);
  });

  it('refuses to overwrite a vault with edits unless forced', () => {
    const dir = tempVault();
    writeVault(dir, files);
    const note = join(dir, 'Transition/transition-M002-M030.md');
    const edited = readFileSync(note, 'utf-8').replace('cue: null', 'cue: Reviewer draft');
    writeFileSync(note, edited);
    expect(() => writeVault(dir, files)).toThrow(/differs from the converter output/);
    expect(readFileSync(note, 'utf-8')).toBe(edited);
    expect(writeVault(dir, files, { force: true })).toBe('replaced');
    expect(vaultDigest(readVault(dir))).toBe(vaultDigest(files));
  });

  it('rejects a candidate file whose recorded seed hash does not match the seed', () => {
    const altered = Buffer.concat([seedBytes, Buffer.from('\n')]);
    expect(() => convert(altered, candidatesBytes)).toThrow(/hashes to/);
  });
});
