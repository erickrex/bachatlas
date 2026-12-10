// Catalog compiler tests (plan §6.2, §10, §14; R2.1 to R2.3, R6.2, R6.3).
// Every approved record here is synthetic test data with a placeholder
// reviewer. Nothing in this file approves a vault record.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  canonicalJson,
  type CatalogError,
  compileCatalog,
  type CompileResult,
  contentHash,
  readVaultNotes,
  renderCatalog,
  type Rule,
} from '../scripts/build_catalog';
import { CANDIDATES_FILE, convert, SEED_FILE } from '../scripts/seed_to_vault';
import { parseNote, renderNote } from '../scripts/vault_note';

const root = fileURLToPath(new URL('..', import.meta.url));
const FIXTURE = join(root, 'tests/fixtures/same-state-extra-count');
const SCRIPT = join(root, 'scripts/build_catalog.ts');

const PLACEHOLDER = {
  reviewer: 'Placeholder Reviewer (synthetic test fixture)',
  reviewed_at: '2000-01-01',
  evidence: 'Synthetic test fixture, not a review decision.',
};
const PENDING = { status: 'pending', reviewer: null, reviewed_at: null, evidence: null };
const APPROVED = { status: 'approved', ...PLACEHOLDER };
const REJECTED = { status: 'rejected', ...PLACEHOLDER };

type Rec = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Synthetic records
// ---------------------------------------------------------------------------

const state = (id: string, extra: Rec = {}): Rec => ({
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
  ...extra,
});

const move = (id: string, entry: string, exit: string, extra: Rec = {}): Rec => ({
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

const pair = (from: string, to: string, extra: Rec = {}): Rec => ({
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
  ...extra,
});

const dirOf = (id: string) => (id.startsWith('transition-') ? 'Transition' : id.startsWith('S_') ? 'State' : 'Move');
const pathOf = (r: Rec) => `${dirOf(String(r.id))}/${String(r.id)}.md`;
const note = (r: Rec) => renderNote(r, `# ${String(r.id)}\n\nSynthetic test record.`);
const notesOf = (records: Rec[]) => new Map(records.map((r) => [pathOf(r), note(r)]));

/** Three approved moves over two approved states, linked in a cycle by three approved pairs. */
const baseRecords = (): Rec[] => [
  state('S_A'),
  state('S_B'),
  move('M101', 'S_A', 'S_A'),
  move('M102', 'S_A', 'S_B'),
  move('M103', 'S_B', 'S_A'),
  pair('M101', 'M102'),
  pair('M102', 'M103'),
  pair('M103', 'M101'),
];

/** Base records with the record of the given ID replaced by `fn(record)`, or removed when it returns null. */
const edit = (id: string, fn: (r: Rec) => Rec | null, records = baseRecords()): Rec[] =>
  records.flatMap<Rec>((r) => (r.id === id ? (fn(r) ?? []) : [r]));

const compiled = (result: CompileResult) => {
  if (!result.ok) throw new Error(`expected a compiled catalog, got:\n${result.errors.map((e) => e.message).join('\n')}`);
  return result.catalog;
};
const failed = (result: CompileResult): CatalogError[] => {
  if (result.ok) throw new Error('expected the compiler to reject the vault');
  return result.errors;
};
const edges = (result: CompileResult) => compiled(result).can_follow.map((e) => `${e.from}>${e.to}`);

// ---------------------------------------------------------------------------
// Temporary directories
// ---------------------------------------------------------------------------

const temps: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'bachatlas-catalog-'));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const writeNotes = (dir: string, notes: Map<string, string>) => {
  for (const sub of ['Move', 'State', 'Transition']) mkdirSync(join(dir, sub), { recursive: true });
  for (const [path, text] of notes) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text, 'utf-8');
  }
};

/** The recorded fixture's notes, with optional edits to its frontmatter. */
const fixtureNotes = (edits: Record<string, ((r: Rec) => Rec) | null> = {}) => {
  const { notes, errors } = readVaultNotes(FIXTURE);
  expect(errors).toEqual([]);
  for (const [path, fn] of Object.entries(edits)) {
    const text = notes.get(path);
    if (text === undefined) throw new Error(`no fixture note ${path}`);
    if (fn === null) {
      notes.delete(path);
    } else {
      const { frontmatter, body } = parseNote(text);
      notes.set(path, renderNote(fn(frontmatter as Rec), body));
    }
  }
  return notes;
};
const FIXTURE_PAIR = 'Transition/transition-M002-M030.md';

// ---------------------------------------------------------------------------
// What compiles (R2.1 to R2.3)
// ---------------------------------------------------------------------------

describe('build_catalog: compiled graph', () => {
  it('compiles a pending-only vault from the converter to an empty graph', () => {
    const files = convert(readFileSync(join(root, SEED_FILE)), readFileSync(join(root, CANDIDATES_FILE)));
    const notes = new Map([...files].filter(([path]) => path !== 'README.md'));
    const catalog = compiled(compileCatalog(notes));
    expect(catalog.counts).toEqual({ states: 0, moves: 0, can_follow: 0 });
    expect([catalog.states, catalog.moves, catalog.can_follow]).toEqual([[], [], []]);
    expect(catalog.review.states).toEqual({ approved: 0, pending: 9, rejected: 0, compiled: 0 });
    expect(catalog.review.moves).toEqual({ approved: 0, pending: 66, rejected: 0, compiled: 0 });
    expect(catalog.review.transitions).toEqual({ approved: 0, pending: 347, rejected: 0, compiled: 0 });
  });

  it('compiles the committed vault without errors, and only approved records', () => {
    const { notes, errors } = readVaultNotes(join(root, 'vault'));
    const catalog = compiled(compileCatalog(notes, errors));
    for (const record of [...catalog.states, ...catalog.moves, ...catalog.can_follow]) {
      expect(record.reviewed).toBe(true);
      expect(record.reviewer).toMatch(/\S/);
    }
  });

  it('compiles an approved pair with its exact shared state and review metadata', () => {
    const catalog = compiled(compileCatalog(notesOf(baseRecords())));
    expect(catalog.counts).toEqual({ states: 2, moves: 3, can_follow: 3 });
    expect(catalog.can_follow[0]).toEqual({
      id: 'transition-M101-M102',
      from: 'M101',
      to: 'M102',
      state: 'S_A',
      score: 0.9,
      extra_counts: 0,
      source_extra_counts: null,
      cue: 'Synthetic cue for tests',
      reasons: ['state_match'],
      reviewed: true,
      ...PLACEHOLDER,
    });
    expect(catalog.moves.find((m) => m.id === 'M102')).toMatchObject({ level_rank: 0, energy_rank: 0, entry_state: 'S_A', exit_state: 'S_B' });
  });

  it('never creates a pair from matching states alone (R2.2)', () => {
    const records = baseRecords().filter((r) => dirOf(String(r.id)) !== 'Transition');
    const catalog = compiled(compileCatalog(notesOf(records)));
    expect(catalog.counts).toEqual({ states: 2, moves: 3, can_follow: 0 });
  });

  it('keeps pending and rejected pairs out of the graph', () => {
    let records = edit('transition-M101-M102', (r) => ({ ...r, ...PENDING, cue: null }));
    records = edit('transition-M102-M103', (r) => ({ ...r, ...REJECTED }), records);
    expect(edges(compileCatalog(notesOf(records)))).toEqual(['M103>M101']);
  });

  it('keeps an approved pair out when one of its moves is not approved, and says why', () => {
    const records = edit('M102', (r) => ({ ...r, ...PENDING }));
    const catalog = compiled(compileCatalog(notesOf(records)));
    expect(catalog.can_follow.map((e) => e.id)).toEqual(['transition-M103-M101']);
    expect(catalog.review.excluded).toEqual([
      { kind: 'transition', id: 'transition-M101-M102', reason: 'move M102 does not compile' },
      { kind: 'transition', id: 'transition-M102-M103', reason: 'move M102 does not compile' },
    ]);
  });

  it('keeps an approved move and its pairs out when a boundary state is not approved', () => {
    const records = edit('S_B', (r) => ({ ...r, ...REJECTED }));
    const catalog = compiled(compileCatalog(notesOf(records)));
    expect(catalog.states.map((s) => s.id)).toEqual(['S_A']);
    expect(catalog.moves.map((m) => m.id)).toEqual(['M101']);
    expect(catalog.can_follow).toEqual([]);
    expect(catalog.review.excluded.filter((x) => x.kind === 'move')).toEqual([
      { kind: 'move', id: 'M102', reason: 'boundary state S_B is not approved' },
      { kind: 'move', id: 'M103', reason: 'boundary state S_B is not approved' },
    ]);
  });

  it('accepts a rejected pair whose boundaries do not match', () => {
    const records = [...baseRecords(), pair('M101', 'M103', { ...REJECTED })];
    const catalog = compiled(compileCatalog(notesOf(records)));
    expect(catalog.review.transitions).toMatchObject({ rejected: 1, compiled: 3 });
  });
});

// ---------------------------------------------------------------------------
// Rejection rules (plan §6.2, R6.2, R6.3)
// ---------------------------------------------------------------------------

describe('build_catalog: rejection rules', () => {
  const withoutKey = (key: string) => (r: Rec) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== key));
  const cases: [string, () => Map<string, string>, Rule, string][] = [
    ['unknown entry state', () => notesOf(edit('M101', (r) => ({ ...r, entry_state: 'S_MISSING' }))), 'unknown-id', 'Move/M101.md'],
    ['unknown exit state', () => notesOf(edit('M103', (r) => ({ ...r, exit_state: 'S_MISSING' }))), 'unknown-id', 'Move/M103.md'],
    ['unknown source move', () => notesOf([...baseRecords(), pair('M999', 'M101')]), 'unknown-id', 'Transition/transition-M999-M101.md'],
    ['unknown target move', () => notesOf([...baseRecords(), pair('M101', 'M999')]), 'unknown-id', 'Transition/transition-M101-M999.md'],
    [
      'duplicate pair',
      () => {
        const notes = notesOf(baseRecords());
        notes.set('Transition/transition-M101-M102-copy.md', note(pair('M101', 'M102', { score: 0.5 })));
        return notes;
      },
      'duplicate-pair',
      'Transition/transition-M101-M102.md',
    ],
    [
      'duplicate move ID',
      () => {
        const notes = notesOf(baseRecords());
        notes.set('Move/M101-copy.md', note(move('M101', 'S_A', 'S_A')));
        return notes;
      },
      'duplicate-id',
      'Move/M101.md',
    ],
    ['move with two entry states', () => notesOf(edit('M101', (r) => ({ ...r, entry_state: ['S_A', 'S_B'] }))), 'boundary-count', 'Move/M101.md'],
    ['move with no entry state', () => notesOf(edit('M101', (r) => ({ ...r, entry_state: null }))), 'boundary-count', 'Move/M101.md'],
    ['move with no exit state', () => notesOf(edit('M102', withoutKey('exit_state'))), 'boundary-count', 'Move/M102.md'],
    ['approved pair with mismatched boundaries', () => notesOf([...baseRecords(), pair('M101', 'M103')]), 'boundary-mismatch', 'Transition/transition-M101-M103.md'],
    [
      'pending pair with mismatched boundaries',
      () => notesOf([...baseRecords(), pair('M101', 'M103', { ...PENDING, cue: null })]),
      'boundary-mismatch',
      'Transition/transition-M101-M103.md',
    ],
    ['approved state without a reviewer', () => notesOf(edit('S_A', (r) => ({ ...r, reviewer: null }))), 'review-metadata', 'State/S_A.md'],
    ['approved move with a blank reviewer', () => notesOf(edit('M101', (r) => ({ ...r, reviewer: '  ' }))), 'review-metadata', 'Move/M101.md'],
    ['approved move without a review date', () => notesOf(edit('M102', withoutKey('reviewed_at'))), 'review-metadata', 'Move/M102.md'],
    ['approved pair without a review date', () => notesOf(edit('transition-M101-M102', (r) => ({ ...r, reviewed_at: null }))), 'review-metadata', 'Transition/transition-M101-M102.md'],
    ['rejected pair without a reviewer', () => notesOf(edit('transition-M101-M102', (r) => ({ ...r, ...REJECTED, reviewer: null }))), 'review-metadata', 'Transition/transition-M101-M102.md'],
    ['approval by an automated tool', () => notesOf(edit('transition-M101-M102', (r) => ({ ...r, reviewer: 'Kiro' }))), 'automated-reviewer', 'Transition/transition-M101-M102.md'],
    ['approval by a script', () => notesOf(edit('M101', (r) => ({ ...r, reviewer: 'bulk approval script' }))), 'automated-reviewer', 'Move/M101.md'],
    ['approved pair with extra counts', () => notesOf(edit('transition-M101-M102', (r) => ({ ...r, extra_counts: 2 }))), 'approved-pair-extra-counts', 'Transition/transition-M101-M102.md'],
    ['approved pair without a cue', () => notesOf(edit('transition-M101-M102', (r) => ({ ...r, cue: null }))), 'approved-pair-cue', 'Transition/transition-M101-M102.md'],
    ['approved pair with a blank cue', () => notesOf(edit('transition-M101-M102', (r) => ({ ...r, cue: ' ' }))), 'approved-pair-cue', 'Transition/transition-M101-M102.md'],
    [
      'note named after another ID',
      () => {
        const notes = notesOf(edit('M103', () => null));
        notes.set('Move/M104.md', note(move('M103', 'S_B', 'S_A')));
        return notes;
      },
      'file-name',
      'Move/M104.md',
    ],
    [
      'note without frontmatter',
      () => {
        const notes = notesOf(baseRecords());
        notes.set('Move/M101.md', '# M101\n\nNo frontmatter.\n');
        return notes;
      },
      'note-format',
      'Move/M101.md',
    ],
    ['record with an unknown field', () => notesOf(edit('S_A', (r) => ({ ...r, approved_by_default: true }))), 'schema', 'State/S_A.md'],
  ];

  it.each(cases)('rejects %s', (_name, notes, rule, file) => {
    const errors = failed(compileCatalog(notes()));
    expect(errors.map((e) => [e.rule, e.file])).toContainEqual([rule, file]);
  });

  it('accepts a pending record with a partial review note', () => {
    const records = edit('transition-M101-M102', (r) => ({ ...r, ...PENDING, cue: 'Draft cue', reviewer: 'Placeholder Reviewer (synthetic test fixture)' }));
    expect(edges(compileCatalog(notesOf(records)))).toEqual(['M102>M103', 'M103>M101']);
  });

  it('lists every error, not only the first', () => {
    let records = edit('M101', (r) => ({ ...r, entry_state: 'S_MISSING' }));
    records = edit('S_B', (r) => ({ ...r, reviewer: null }), records);
    records = edit('transition-M102-M103', (r) => ({ ...r, extra_counts: 2, cue: null }), records);
    records.push(pair('M101', 'M999'));
    const errors = failed(compileCatalog(notesOf(records)));
    expect(errors.map((e) => `${e.rule} ${e.file}`).sort()).toEqual(
      [
        'approved-pair-cue Transition/transition-M102-M103.md',
        'approved-pair-extra-counts Transition/transition-M102-M103.md',
        'review-metadata State/S_B.md',
        'unknown-id Move/M101.md',
        'unknown-id Transition/transition-M101-M999.md',
      ].sort(),
    );
  });

  it('does not report a pair as unknown when its move note exists but is invalid', () => {
    const errors = failed(compileCatalog(notesOf(edit('M101', (r) => ({ ...r, entry_state: ['S_A', 'S_B'] })))));
    expect(errors.map((e) => e.rule)).toEqual(['boundary-count']);
  });
});

// ---------------------------------------------------------------------------
// Recorded fixture: the same-state, extra-count bug (plan §4, §14)
// ---------------------------------------------------------------------------

describe('build_catalog: recorded same-state, extra-count fixture', () => {
  it('records two moves that share S_OPEN_TWO and a seed pair costing 2 extra counts', () => {
    const notes = fixtureNotes();
    const m002 = parseNote(notes.get('Move/M002.md')!).frontmatter as Rec;
    const m030 = parseNote(notes.get('Move/M030.md')!).frontmatter as Rec;
    const t = parseNote(notes.get(FIXTURE_PAIR)!).frontmatter as Rec;
    expect(m002.exit_state).toBe('S_OPEN_TWO');
    expect(m030.entry_state).toBe('S_OPEN_TWO');
    expect(t).toMatchObject({ status: 'pending', source_extra_counts: 2, extra_counts: 2, cue: null, reviewer: null });
  });

  it('compiles the pending pair to no CAN_FOLLOW, though both moves and states are approved', () => {
    const catalog = compiled(compileCatalog(fixtureNotes()));
    expect(catalog.counts).toEqual({ states: 2, moves: 2, can_follow: 0 });
    expect(catalog.review.transitions).toEqual({ approved: 0, pending: 1, rejected: 0, compiled: 0 });
  });

  it('cannot reappear through a state-only fallback when the pair record is removed', () => {
    const catalog = compiled(compileCatalog(fixtureNotes({ [FIXTURE_PAIR]: null })));
    expect(catalog.counts).toEqual({ states: 2, moves: 2, can_follow: 0 });
  });

  it('rejects approving the pair with its 2 extra counts', () => {
    const notes = fixtureNotes({ [FIXTURE_PAIR]: (r) => ({ ...r, ...APPROVED, cue: 'Synthetic cue for tests' }) });
    expect(failed(compileCatalog(notes)).map((e) => e.rule)).toEqual(['approved-pair-extra-counts']);
  });

  it('rejects setting the extra counts to 0 without evidence of the timing review', () => {
    const notes = fixtureNotes({
      [FIXTURE_PAIR]: (r) => ({ ...r, ...APPROVED, evidence: null, extra_counts: 0, cue: 'Synthetic cue for tests' }),
    });
    expect(failed(compileCatalog(notes)).map((e) => e.rule)).toEqual(['extra-count-evidence']);
  });

  it('compiles only after a documented review decision, keeping the seed cost as provenance', () => {
    const notes = fixtureNotes({
      [FIXTURE_PAIR]: (r) => ({ ...r, ...APPROVED, extra_counts: 0, cue: 'Synthetic cue for tests' }),
    });
    const catalog = compiled(compileCatalog(notes));
    expect(catalog.can_follow).toHaveLength(1);
    expect(catalog.can_follow[0]).toMatchObject({ from: 'M002', to: 'M030', state: 'S_OPEN_TWO', extra_counts: 0, source_extra_counts: 2 });
  });
});

// ---------------------------------------------------------------------------
// Property: CAN_FOLLOW is exactly the fully approved pairs (R2.1 to R2.3)
// ---------------------------------------------------------------------------

/** mulberry32: a small seeded PRNG so every run checks the same vaults. */
const prng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe('build_catalog: property over random review states', () => {
  // **Validates: Requirements 2.1, 2.2, 2.3**
  it('compiles a pair exactly when the pair, both moves and their shared state are approved', () => {
    const rand = prng(20261201);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
    const status = () => pick([APPROVED, APPROVED, PENDING, REJECTED] as const);

    for (let run = 0; run < 200; run++) {
      const stateIds = ['S_A', 'S_B', 'S_C'].slice(0, 1 + Math.floor(rand() * 3));
      const states = stateIds.map((id) => state(id, status()));
      const moves = Array.from({ length: 2 + Math.floor(rand() * 6) }, (_, i) =>
        move(`M${String(201 + i)}`, pick(stateIds), pick(stateIds), status()),
      );
      const records: Rec[] = [...states, ...moves];
      for (const a of moves) {
        for (const b of moves) {
          // Only boundary-consistent pairs; some pairs have no record at all.
          if (a.exit_state !== b.entry_state || rand() < 0.25) continue;
          const s = status();
          const extra = s.status === 'approved' ? 0 : pick([0, 2]);
          records.push(pair(String(a.id), String(b.id), { ...s, extra_counts: extra, cue: s === PENDING ? null : 'Synthetic cue for tests' }));
        }
      }

      const approved = new Set(records.filter((r) => r.status === 'approved').map((r) => String(r.id)));
      const moveById = new Map(moves.map((m) => [String(m.id), m]));
      const moveOk = (id: string) => {
        const m = moveById.get(id)!;
        return approved.has(id) && approved.has(String(m.entry_state)) && approved.has(String(m.exit_state));
      };
      const expected = records
        .filter((r) => dirOf(String(r.id)) === 'Transition')
        .filter((r) => approved.has(String(r.id)) && moveOk(String(r.from_move_id)) && moveOk(String(r.to_move_id)))
        .map((r) => `${String(r.from_move_id)}>${String(r.to_move_id)}`)
        .sort();

      const catalog = compiled(compileCatalog(notesOf(records)));
      expect(catalog.can_follow.map((e) => `${e.from}>${e.to}`).sort(), `run ${run}`).toEqual(expected);
      const compiledMoves = new Map(catalog.moves.map((m) => [m.id, m]));
      const compiledStates = new Set(catalog.states.map((s) => s.id));
      for (const e of catalog.can_follow) {
        const from = compiledMoves.get(e.from)!;
        const to = compiledMoves.get(e.to)!;
        expect(e.state).toBe(from.exit_state);
        expect(e.state).toBe(to.entry_state);
        expect(compiledStates.has(e.state)).toBe(true);
        expect(e.extra_counts).toBe(0);
        expect(e.cue).toMatch(/\S/);
        expect(e.reviewer).toMatch(/\S/);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Determinism and the content hash
// ---------------------------------------------------------------------------

describe('build_catalog: deterministic output', () => {
  it('gives the same bytes whatever the note order', () => {
    const notes = notesOf(baseRecords());
    const reversed = new Map([...notes].reverse());
    expect(renderCatalog(compiled(compileCatalog(reversed)))).toBe(renderCatalog(compiled(compileCatalog(notes))));
  });

  it('hashes the canonical JSON of the compiled graph', () => {
    const catalog = compiled(compileCatalog(notesOf(baseRecords())));
    expect(catalog.content_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(contentHash(catalog)).toBe(catalog.content_hash);
    const changed = compiled(compileCatalog(notesOf(edit('transition-M101-M102', (r) => ({ ...r, cue: 'Another cue' })))));
    expect(changed.content_hash).not.toBe(catalog.content_hash);
  });

  it('keeps the hash when only pending review records change', () => {
    const base = compiled(compileCatalog(notesOf(baseRecords())));
    const withPending = compiled(compileCatalog(notesOf([...baseRecords(), pair('M101', 'M101', { ...PENDING, cue: null })])));
    expect(withPending.content_hash).toBe(base.content_hash);
    expect(withPending.review.transitions.pending).toBe(1);
  });

  it('sorts object keys at every level in canonical JSON', () => {
    expect(canonicalJson({ b: [{ d: 1, c: null }], a: 'x' })).toBe('{"a":"x","b":[{"c":null,"d":1}]}');
  });
});

// ---------------------------------------------------------------------------
// Command line (npm run build:catalog)
// ---------------------------------------------------------------------------

describe('build_catalog: command line', () => {
  const run = (vault: string, out: string) =>
    spawnSync(process.execPath, [SCRIPT, '--vault', vault, '--out', out], { encoding: 'utf-8' });

  it('writes the catalog and exits 0 on a valid vault', () => {
    const out = join(tempDir(), 'build', 'catalog.json');
    const result = run(FIXTURE, out);
    expect(result.status, result.stderr).toBe(0);
    const catalog = JSON.parse(readFileSync(out, 'utf-8')) as { counts: unknown; content_hash: string };
    expect(catalog.counts).toEqual({ states: 2, moves: 2, can_follow: 0 });
    expect(result.stdout).toContain(catalog.content_hash);
  });

  it('exits 1, lists every error and removes a stale catalog on an invalid vault', () => {
    const dir = tempDir();
    const vault = join(dir, 'vault');
    let records = edit('M101', (r) => ({ ...r, entry_state: 'S_MISSING' }));
    records = edit('transition-M102-M103', (r) => ({ ...r, cue: null }), records);
    writeNotes(vault, notesOf(records));
    writeFileSync(join(vault, 'Move', 'notes.txt'), 'stray file', 'utf-8');
    const out = join(dir, 'catalog.json');
    writeFileSync(out, '{"stale": true}\n', 'utf-8');

    const result = run(vault, out);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('[unknown-id]');
    expect(result.stderr).toContain('[approved-pair-cue]');
    expect(result.stderr).toContain('[vault-layout]');
    expect(result.stderr).toContain('3 error(s); no catalog written');
    expect(existsSync(out)).toBe(false);
  });

  it('exits 1 when a note directory is missing', () => {
    const vault = tempDir();
    mkdirSync(join(vault, 'Move'));
    mkdirSync(join(vault, 'State'));
    const result = run(vault, join(vault, 'catalog.json'));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('missing Transition/ directory');
  });
});
