// Independent validator tests (plan §9, §14; R2.1, R2.2, R2.4, R3.4).
// Every approved record here is synthetic test data with a placeholder
// reviewer. Nothing in this file approves a vault record.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { type Catalog, compileCatalog, readVaultNotes } from '../scripts/build_catalog';
import { graphBuild, graphFile, renderJson } from '../scripts/build_graph';
import type { Routine, RoutineRequest, RoutineStep } from '../src/planner/routine';
import {
  type CatalogFacts,
  CatalogFactsError,
  catalogFacts,
  pairKey,
  type SongFacts,
  VIOLATION_CODES,
  type ViolationCode,
  validateRoutine,
} from '../src/planner/validate';
import { compile, move, pair, type Rec, state } from './support/synthetic_catalog';

const root = fileURLToPath(new URL('..', import.meta.url));

// ---------------------------------------------------------------------------
// Synthetic catalog, graph.json and song map
// ---------------------------------------------------------------------------

/** graph.json exactly as build_graph writes it, parsed back from its bytes. */
const graphJsonOf = (catalog: Catalog): Rec => JSON.parse(renderJson(graphFile(catalog, graphBuild(catalog)))) as Rec;

/**
 * M104 starts and ends in S_A like M101, but no pair record names it.
 * M106 is intermediate; M107 is sensual only.
 */
const RULES_CATALOG = compile([
  state('S_A'),
  state('S_B'),
  move('M101', 'S_A', 'S_A'),
  move('M102', 'S_A', 'S_B'),
  move('M103', 'S_B', 'S_A'),
  move('M104', 'S_A', 'S_A', { counts: 16 }),
  move('M105', 'S_A', 'S_A', { counts: 16 }),
  move('M106', 'S_A', 'S_A', { level: 'intermediate' }),
  move('M107', 'S_A', 'S_A', { styles: ['sensual'] }),
  pair('M101', 'M101'),
  pair('M101', 'M102'),
  pair('M102', 'M103'),
  pair('M103', 'M101'),
  pair('M101', 'M105'),
  pair('M105', 'M101'),
  pair('M101', 'M106'),
  pair('M106', 'M101'),
  pair('M101', 'M107'),
  pair('M107', 'M101'),
]);
const RULES_GRAPH = graphJsonOf(RULES_CATALOG);
const FACTS = catalogFacts(RULES_GRAPH);

type Params = Record<string, Rec[]>;
/** Facts from a tampered copy of graph.json. The parameter arrays, keyed by UNWIND name, are edited in place. */
const factsWith = (edit: (p: Params) => void, graph: Rec = RULES_GRAPH): CatalogFacts => {
  const copy = structuredClone(graph) as { load: { statements: { params: Params }[] } };
  const params = Object.assign({}, ...copy.load.statements.map((s) => s.params)) as Params;
  edit(params);
  return catalogFacts(copy);
};
const rowOf = (rows: Rec[] | undefined, key: string, value: string): Rec => {
  const row = rows?.find((r) => r[key] === value);
  if (!row) throw new Error(`no row with ${key} ${value}`);
  return row;
};

/** Four blocks: derecho 0-1, majao 2-3. */
const SONG: SongFacts = {
  id: 'synthetic-song',
  blocks: [0, 1, 2, 3].map((index) => ({ index })),
  sections: [
    { id: 'sec-derecho', kind: 'derecho', start_block: 0, end_block: 2 },
    { id: 'sec-majao', kind: 'majao', start_block: 2, end_block: 4 },
  ],
};

const REQUEST: RoutineRequest = {
  song_id: SONG.id,
  blocks: 4,
  max_level: 0,
  style: 'moderna',
  start_state: 'S_A',
  end_state: 'S_A',
  exclude: [],
  seed: 1,
};

type Spec = string | { id: string; counts?: number; block_count?: number; start_block?: number };

/**
 * Lay moves end to end, filling each step from the catalog facts (or the
 * overrides). Test-side layout only; it chooses nothing.
 */
function lay(specs: Spec[], request: Partial<RoutineRequest> = {}, facts: CatalogFacts = FACTS, song = SONG): Routine {
  let cursor = 0;
  const steps = specs.map((spec, index): RoutineStep => {
    const s = typeof spec === 'string' ? { id: spec } : spec;
    const m = facts.moves.get(s.id);
    const counts = (s.counts ?? m?.counts ?? 8) as RoutineStep['counts'];
    const start = s.start_block ?? cursor;
    const section = song.sections.find((x) => x.start_block <= start && start < x.end_block) ?? song.sections[0]!;
    const p = specs[index - 1];
    const prev = p === undefined ? undefined : typeof p === 'string' ? p : p.id;
    cursor = start + (s.block_count ?? counts / 8);
    return {
      index,
      move_id: s.id,
      start_block: start,
      block_count: (s.block_count ?? counts / 8) as 1 | 2,
      counts,
      entry_state: m?.entry[0] ?? 'S_A',
      exit_state: m?.exit[0] ?? 'S_A',
      pair_in: prev === undefined ? null : `transition-${prev}-${s.id}`,
      section_id: section.id,
      section_kind: section.kind as RoutineStep['section_kind'],
    };
  });
  const req = { ...REQUEST, ...request };
  return { request: req, catalog_hash: facts.catalog_hash, steps, total_blocks: req.blocks };
}

const VALID = () => lay(['M101', 'M102', 'M103', 'M101']);

const codesOf = (result: ReturnType<typeof validateRoutine>): ViolationCode[] =>
  result.ok ? [] : [...new Set(result.violations.map((x) => x.code))].sort();

const edit = (routine: Routine, fn: (r: Routine) => void): Routine => {
  const copy = structuredClone(routine);
  fn(copy);
  return copy;
};

// ---------------------------------------------------------------------------
// Valid routines
// ---------------------------------------------------------------------------

describe('valid routines', () => {
  it('passes a hand-built routine through approved pairs only', () => {
    expect(validateRoutine(VALID(), FACTS, SONG)).toEqual({ ok: true });
  });

  it('passes a 16-count move inside one section, and a repeated basic', () => {
    expect(validateRoutine(lay(['M105', 'M101', 'M101']), FACTS, SONG)).toEqual({ ok: true });
  });

  it('passes a one-step routine with matching start and resting states', () => {
    expect(validateRoutine(lay(['M101'], { blocks: 1 }), FACTS, SONG)).toEqual({ ok: true });
  });
});

// ---------------------------------------------------------------------------
// One fixture per rule
// ---------------------------------------------------------------------------

interface RuleFixture {
  code: ViolationCode;
  name: string;
  routine: () => Routine;
  facts?: () => CatalogFacts;
  song?: () => SongFacts;
  /** Every code the fixture produces. Most produce exactly their own. */
  expected: ViolationCode[];
  step?: number;
}

const RULE_FIXTURES: RuleFixture[] = [
  {
    code: 'malformed-routine',
    name: 'max_level outside 0..2',
    routine: () => edit(VALID(), (r) => ((r.request as { max_level: number }).max_level = 5)),
    expected: ['malformed-routine'],
  },
  {
    code: 'malformed-song-map',
    name: 'song section kind outside the vocabulary',
    routine: VALID,
    song: () => ({ ...SONG, sections: [{ id: 'x', kind: 'chorus', start_block: 0, end_block: 4 }] }),
    expected: ['malformed-song-map'],
  },
  {
    code: 'catalog-hash-mismatch',
    name: 'routine planned against another catalog',
    routine: () => edit(VALID(), (r) => (r.catalog_hash = '0'.repeat(64))),
    expected: ['catalog-hash-mismatch'],
  },
  {
    code: 'unknown-song',
    name: 'request names another song',
    routine: () => edit(VALID(), (r) => (r.request.song_id = 'another-song')),
    expected: ['unknown-song'],
  },
  {
    code: 'exceeds-song',
    name: 'six blocks requested from a four-block song map',
    routine: () => lay(['M101', 'M101', 'M101', 'M101', 'M101', 'M101'], { blocks: 6 }),
    // Blocks 4 and 5 do not exist, so no section contains them either.
    expected: ['exceeds-song', 'section-mismatch'],
  },
  {
    code: 'empty-routine',
    name: 'no steps',
    routine: () => edit(VALID(), (r) => (r.steps = [])),
    expected: ['empty-routine'],
  },
  {
    code: 'step-index-mismatch',
    name: 'step index out of order',
    routine: () => edit(VALID(), (r) => (r.steps[2]!.index = 7)),
    expected: ['step-index-mismatch'],
    step: 2,
  },
  {
    code: 'unknown-move',
    name: 'move missing from the catalog',
    routine: () => edit(VALID(), (r) => (r.steps[1]!.move_id = 'M999')),
    expected: ['unknown-move'],
    step: 1,
  },
  {
    code: 'move-not-reviewed',
    name: 'move row not reviewed',
    routine: VALID,
    facts: () => factsWith((p) => (rowOf(p.moves, 'id', 'M102').reviewed = false)),
    expected: ['move-not-reviewed'],
    step: 1,
  },
  {
    code: 'move-boundaries',
    name: 'move without a STARTS_IN state',
    routine: VALID,
    facts: () => factsWith((p) => p.starts_in!.splice(p.starts_in!.indexOf(rowOf(p.starts_in, 'move', 'M102')), 1)),
    expected: ['move-boundaries'],
    step: 1,
  },
  {
    code: 'unknown-state',
    name: 'requested resting state missing from the catalog',
    routine: () => lay(['M101', 'M102', 'M103', 'M101'], { end_state: 'S_NOWHERE' }),
    expected: ['end-state-mismatch', 'unknown-state'],
  },
  {
    code: 'state-not-reviewed',
    name: 'boundary state not reviewed',
    routine: VALID,
    facts: () => factsWith((p) => (rowOf(p.states, 'id', 'S_B').reviewed = false)),
    expected: ['state-not-reviewed'],
    step: 1,
  },
  {
    code: 'step-state-mismatch',
    name: 'step records the wrong exit state',
    routine: () => edit(VALID(), (r) => (r.steps[1]!.exit_state = 'S_A')),
    expected: ['step-state-mismatch'],
    step: 1,
  },
  {
    code: 'level-exceeded',
    name: 'intermediate move in a beginner routine',
    routine: () => lay(['M101', 'M106', 'M101', 'M101']),
    expected: ['level-exceeded'],
    step: 1,
  },
  {
    code: 'style-mismatch',
    name: 'sensual-only move in a moderna routine',
    routine: () => lay(['M101', 'M107', 'M101', 'M101']),
    expected: ['style-mismatch'],
    step: 1,
  },
  {
    code: 'excluded-move',
    name: 'excluded move used',
    routine: () => lay(['M101', 'M102', 'M103', 'M101'], { exclude: ['M102'] }),
    expected: ['excluded-move'],
    step: 1,
  },
  {
    code: 'unsupported-duration',
    name: 'catalog move lasts 12 counts',
    routine: VALID,
    facts: () => factsWith((p) => (rowOf(p.moves, 'id', 'M101').counts = 12)),
    // The steps still record 8, which also disagrees with the catalog.
    expected: ['counts-mismatch', 'unsupported-duration'],
    step: 0,
  },
  {
    code: 'counts-mismatch',
    name: '16-count move recorded as 8 counts',
    routine: () => lay([{ id: 'M105', counts: 8 }, 'M101', 'M101'], { blocks: 3 }),
    expected: ['counts-mismatch'],
    step: 0,
  },
  {
    code: 'block-count-mismatch',
    name: '8-count move recorded as two blocks',
    routine: () => lay([{ id: 'M101', block_count: 2 }, 'M102', 'M103']),
    expected: ['block-count-mismatch'],
    step: 0,
  },
  {
    code: 'off-block-boundary',
    name: 'move starts half way through a block',
    routine: () => edit(VALID(), (r) => (r.steps[1]!.start_block = 0.5)),
    expected: ['off-block-boundary'],
    step: 1,
  },
  {
    code: 'not-contiguous',
    name: 'gap between steps',
    routine: () => lay(['M101', { id: 'M102', start_block: 2 }, 'M103']),
    expected: ['not-contiguous'],
    step: 1,
  },
  {
    code: 'total-blocks-mismatch',
    name: 'three blocks of steps for a four-block request',
    routine: () => lay(['M101', 'M102', 'M103']),
    expected: ['total-blocks-mismatch'],
  },
  {
    code: 'crosses-section',
    name: '16-count move across the derecho/majao boundary',
    routine: () => lay(['M101', 'M105', 'M101']),
    expected: ['crosses-section'],
    step: 1,
  },
  {
    code: 'section-mismatch',
    name: 'step labelled with the wrong section',
    routine: () => edit(VALID(), (r) => Object.assign(r.steps[2]!, { section_id: 'sec-derecho', section_kind: 'derecho' })),
    expected: ['section-mismatch'],
    step: 2,
  },
  {
    code: 'no-approved-pair',
    name: 'matching states (S_A to S_A) without a pair record',
    routine: () => lay(['M104', 'M101', 'M101']),
    expected: ['no-approved-pair'],
    step: 1,
  },
  {
    code: 'pair-not-reviewed',
    name: 'pair row not reviewed',
    routine: VALID,
    facts: () => factsWith((p) => (rowOf(p.can_follow, 'id', 'transition-M102-M103').reviewed = false)),
    expected: ['pair-not-reviewed'],
    step: 2,
  },
  {
    code: 'pair-extra-counts',
    name: 'pair costs 2 extra counts',
    routine: VALID,
    facts: () => factsWith((p) => (rowOf(p.can_follow, 'id', 'transition-M102-M103').extra_counts = 2)),
    expected: ['pair-extra-counts'],
    step: 2,
  },
  {
    code: 'pair-no-cue',
    name: 'pair cue is blank',
    routine: VALID,
    facts: () => factsWith((p) => (rowOf(p.can_follow, 'id', 'transition-M102-M103').cue = '   ')),
    expected: ['pair-no-cue'],
    step: 2,
  },
  {
    code: 'pair-no-reviewer',
    name: 'pair has no reviewer',
    routine: VALID,
    facts: () => factsWith((p) => (rowOf(p.can_follow, 'id', 'transition-M102-M103').reviewer = null)),
    expected: ['pair-no-reviewer'],
    step: 2,
  },
  {
    code: 'pair-in-mismatch',
    name: 'step names a pair that is not the catalog pair',
    routine: () => edit(VALID(), (r) => (r.steps[1]!.pair_in = 'transition-M103-M102')),
    expected: ['pair-in-mismatch'],
    step: 1,
  },
  {
    code: 'boundary-mismatch',
    name: 'a pair row exists but M102 ends in S_B and starts in S_A',
    routine: () => lay(['M101', 'M102', 'M102'], { blocks: 3, end_state: 'S_B' }),
    facts: () =>
      factsWith((p) => p.can_follow!.push({ ...rowOf(p.can_follow, 'id', 'transition-M101-M102'), id: 'transition-M102-M102', from: 'M102', to: 'M102' })),
    expected: ['boundary-mismatch'],
    step: 2,
  },
  {
    code: 'start-state-mismatch',
    name: 'first move starts in S_B',
    routine: () => lay(['M103', 'M101', 'M101', 'M101']),
    expected: ['start-state-mismatch'],
    step: 0,
  },
  {
    code: 'end-state-mismatch',
    name: 'last move ends in S_B',
    routine: () => lay(['M101', 'M101', 'M101', 'M102']),
    expected: ['end-state-mismatch'],
    step: 3,
  },
];

describe('rule fixtures', () => {
  it.each(RULE_FIXTURES.map((f) => [f.code, f.name, f] as const))('%s: %s', (code, _name, fixture) => {
    const result = validateRoutine(fixture.routine(), fixture.facts?.() ?? FACTS, fixture.song?.() ?? SONG);
    expect(result.ok).toBe(false);
    expect(codesOf(result)).toEqual([...fixture.expected].sort());
    if (result.ok) return;
    const own = result.violations.filter((x) => x.code === code);
    expect(own.length).toBeGreaterThan(0);
    for (const x of own) expect(x.message).toMatch(/\S/);
    if (fixture.step !== undefined) expect(own.map((x) => x.step)).toContain(fixture.step);
  });

  it('has a fixture for every violation code', () => {
    expect(new Set(RULE_FIXTURES.map((f) => f.code))).toEqual(new Set(VIOLATION_CODES));
  });

  it('reports every violation, not only the first', () => {
    const routine = lay(['M103', 'M106', 'M107', 'M102'], { exclude: ['M107'] });
    routine.catalog_hash = 'f'.repeat(64);
    expect(codesOf(validateRoutine(routine, FACTS, SONG))).toEqual(
      ['catalog-hash-mismatch', 'end-state-mismatch', 'excluded-move', 'level-exceeded', 'no-approved-pair', 'start-state-mismatch', 'style-mismatch'].sort(),
    );
  });

  it('names the step and pair in messages', () => {
    const result = validateRoutine(lay(['M104', 'M101', 'M101']), FACTS, SONG);
    expect(result).toEqual({
      ok: false,
      violations: [
        {
          code: 'no-approved-pair',
          step: 1,
          message: 'Steps 0 to 1 (M104 to M101): no approved CAN_FOLLOW pair from M104 to M101; matching states never permit one',
        },
      ],
    });
  });

  it('rejects an approved pair with no review date, or an invalid one', () => {
    for (const reviewed_at of [null, 'yesterday', '2026-02-30']) {
      const facts = factsWith((p) => (rowOf(p.can_follow, 'id', 'transition-M102-M103').reviewed_at = reviewed_at as unknown as Rec[string]));
      expect(codesOf(validateRoutine(VALID(), facts, SONG))).toEqual(['pair-no-reviewer']);
    }
  });

  it('rejects a cue of null, and a first step that claims an incoming pair', () => {
    const facts = factsWith((p) => (rowOf(p.can_follow, 'id', 'transition-M102-M103').cue = null));
    expect(codesOf(validateRoutine(VALID(), facts, SONG))).toEqual(['pair-no-cue']);
    const routine = edit(VALID(), (r) => (r.steps[0]!.pair_in = 'transition-M101-M101'));
    expect(validateRoutine(routine, FACTS, SONG)).toMatchObject({ ok: false, violations: [{ code: 'pair-in-mismatch', step: 0 }] });
  });

  it('rejects a routine whose recorded total_blocks disagrees with the request', () => {
    expect(codesOf(validateRoutine(edit(VALID(), (r) => (r.total_blocks = 3)), FACTS, SONG))).toEqual(['total-blocks-mismatch']);
  });

  it('rejects overlapping steps', () => {
    const routine = lay(['M101', 'M102', { id: 'M103', start_block: 1 }, 'M101'], { blocks: 3 });
    expect(codesOf(validateRoutine(routine, FACTS, SONG))).toEqual(['not-contiguous']);
  });
});

// ---------------------------------------------------------------------------
// invalid_transition_examples (candidate catalog; the seed has none)
// ---------------------------------------------------------------------------

interface CandidateMove {
  id: string;
  entry_state: string;
  exit_state: string;
  duration_beats: number;
  ordered_next: [string, number, number, string[]][];
}
const candidates = JSON.parse(readFileSync(join(root, 'bachata_knowledge_base.candidates.json'), 'utf-8')) as {
  moves: CandidateMove[];
  invalid_transition_examples: { from: string; to: string; why: string }[];
};
const seed = JSON.parse(readFileSync(join(root, 'bachata_knowledge_base.example.json'), 'utf-8')) as Record<string, unknown>;
const EXAMPLES = candidates.invalid_transition_examples;

/**
 * What each example says is wrong, as the rule it breaks. Six name a
 * boundary mismatch ("ends in X; Y needs Z"). "Nothing follows" the closing
 * pose means no approved pair may leave it; it also ends in S_FREE_POSE,
 * which the next move does not start in.
 */
const EXAMPLE_RULE: Record<string, ViolationCode> = {
  'M031->M036': 'boundary-mismatch',
  'M025->M013': 'boundary-mismatch',
  'M001->M049': 'boundary-mismatch',
  'M039->M036': 'boundary-mismatch',
  'M030->M011': 'boundary-mismatch',
  'M050->M002': 'no-approved-pair',
  'M035->M026': 'boundary-mismatch',
};

/**
 * Synthetic records for the example moves: the candidate's exact entry and
 * exit states and duration, with every other field relaxed (beginner, all
 * styles) so that only the transition can fail. Pairs: the candidate's
 * zero-count, same-state `ordered_next` entries between these moves, so each
 * source move does have approved successors, just not the example's target.
 */
function exampleCatalog(): Catalog {
  const ids = new Set(EXAMPLES.flatMap((e) => [e.from, e.to]));
  const moves = candidates.moves.filter((m) => ids.has(m.id));
  const byId = new Map(moves.map((m) => [m.id, m]));
  const states = new Set(moves.flatMap((m) => [m.entry_state, m.exit_state]));
  const pairs = moves.flatMap((m) =>
    m.ordered_next
      .filter(([to, , extra]) => extra === 0 && byId.get(to)?.entry_state === m.exit_state)
      .map(([to]) => pair(m.id, to)),
  );
  return compile([
    ...[...states].map((s) => state(s)),
    ...moves.map((m) =>
      move(m.id, m.entry_state, m.exit_state, { counts: m.duration_beats, styles: ['traditional', 'moderna', 'sensual', 'fusion'] }),
    ),
    ...pairs,
  ]);
}

describe('invalid_transition_examples', () => {
  const facts = catalogFacts(graphJsonOf(exampleCatalog()));

  it('reads seven examples from the candidates; the seed has none', () => {
    expect(EXAMPLES).toHaveLength(7);
    expect(seed).not.toHaveProperty('invalid_transition_examples');
    expect(new Set(EXAMPLES.map((e) => pairKey(e.from, e.to)))).toEqual(new Set(Object.keys(EXAMPLE_RULE)));
  });

  it.each(EXAMPLES.map((e) => [e.from, e.to, e.why] as const))('%s to %s fails: %s', (from, to) => {
    const a = facts.moves.get(from)!;
    const b = facts.moves.get(to)!;
    expect(facts.pairs.has(pairKey(from, to))).toBe(false);
    const routine = lay([from, to], { blocks: (a.counts + b.counts) / 8, max_level: 2, start_state: a.entry[0]!, end_state: b.exit[0]! }, facts);
    const result = validateRoutine(routine, facts, SONG);
    expect(codesOf(result)).toEqual(['boundary-mismatch', 'no-approved-pair']);
    expect(codesOf(result)).toContain(EXAMPLE_RULE[pairKey(from, to)]);
    if (result.ok) return;
    for (const x of result.violations) {
      expect(x.step).toBe(1);
      expect(x.message).toContain(`${from} to ${to}`);
    }
    expect(result.violations.find((x) => x.code === 'boundary-mismatch')!.message).toContain(`${from} ends in ${a.exit[0]}, but ${to} starts in ${b.entry[0]}`);
  });
});

// ---------------------------------------------------------------------------
// Recorded fixture: same state, 2 extra counts, pair pending
// ---------------------------------------------------------------------------

describe('recorded fixture same-state-extra-count', () => {
  const { notes, errors } = readVaultNotes(join(root, 'tests/fixtures/same-state-extra-count'));
  const compiled = compileCatalog(notes, errors);
  if (!compiled.ok) throw new Error(compiled.errors.map((e) => e.message).join('\n'));
  const facts = catalogFacts(graphJsonOf(compiled.catalog));

  it('M002 to M030 share S_OPEN_TWO but fail for the missing pair alone', () => {
    expect(facts.moves.get('M002')!.exit).toEqual(['S_OPEN_TWO']);
    expect(facts.moves.get('M030')!.entry).toEqual(['S_OPEN_TWO']);
    expect(facts.pairs.size).toBe(0);
    const routine = lay(['M002', 'M030'], { blocks: 2, start_state: 'S_OPEN_TWO', end_state: 'S_CROSS_HAND' }, facts);
    expect(validateRoutine(routine, facts, SONG)).toEqual({
      ok: false,
      violations: [
        {
          code: 'no-approved-pair',
          step: 1,
          message: 'Steps 0 to 1 (M002 to M030): no approved CAN_FOLLOW pair from M002 to M030; matching states never permit one',
        },
      ],
    });
  });

  it('still fails if the pending pair were loaded at 2 extra counts with no cue or reviewer', () => {
    const graph = graphJsonOf(compiled.catalog);
    const tampered = factsWith(
      (p) =>
        p.can_follow!.push({
          from: 'M002',
          to: 'M030',
          id: 'transition-M002-M030',
          score: 0.89,
          extra_counts: 2,
          cue: null,
          reasons: ['state_match', 'phrase_safe'],
          reviewed: false,
          reviewer: null,
          reviewed_at: null,
        }),
      graph,
    );
    const routine = lay(['M002', 'M030'], { blocks: 2, start_state: 'S_OPEN_TWO', end_state: 'S_CROSS_HAND' }, tampered);
    expect(codesOf(validateRoutine(routine, tampered, SONG))).toEqual(['pair-extra-counts', 'pair-no-cue', 'pair-no-reviewer', 'pair-not-reviewed']);
  });
});

// ---------------------------------------------------------------------------
// catalogFacts
// ---------------------------------------------------------------------------

describe('catalogFacts', () => {
  it('reads states, moves, boundaries and only the explicit CAN_FOLLOW rows', () => {
    expect(FACTS.catalog_hash).toBe(RULES_CATALOG.content_hash);
    expect(FACTS.states.size).toBe(2);
    expect(FACTS.moves.size).toBe(7);
    expect(FACTS.pairs.size).toBe(10);
    expect(FACTS.moves.get('M102')).toMatchObject({ entry: ['S_A'], exit: ['S_B'], counts: 8, level_rank: 0, reviewed: true });
    // M104 shares S_A with M101 and M103, yet no pair touches it.
    expect([...FACTS.pairs.values()].some((p) => p.from === 'M104' || p.to === 'M104')).toBe(false);
  });

  it('parses the committed public/data/graph.json', () => {
    const graph = JSON.parse(readFileSync(join(root, 'public/data/graph.json'), 'utf-8')) as { catalog_hash: string };
    expect(catalogFacts(graph).catalog_hash).toBe(graph.catalog_hash);
  });

  it('leaves out rows the load would not create (unknown endpoints)', () => {
    const facts = factsWith((p) => {
      p.starts_in!.push({ move: 'M101', state: 'S_NOWHERE' });
      p.can_follow!.push({ ...rowOf(p.can_follow, 'id', 'transition-M101-M102'), id: 'transition-M101-M998', to: 'M998' });
    });
    expect(facts.moves.get('M101')!.entry).toEqual(['S_A']);
    expect(facts.pairs.has(pairKey('M101', 'M998'))).toBe(false);
  });

  it('refuses malformed graph files', () => {
    expect(() => catalogFacts({})).toThrow(CatalogFactsError);
    expect(() => catalogFacts({ ...RULES_GRAPH, catalog_hash: 'nope' })).toThrow(/catalog_hash/);
    expect(() => factsWith((p) => (rowOf(p.moves, 'id', 'M101').counts = 'eight' as unknown as Rec[string]))).toThrow(/graph-load-moves/);
    expect(() => factsWith((p) => p.moves!.push({ ...rowOf(p.moves, 'id', 'M101') }))).toThrow(/duplicate move M101/);
    expect(() =>
      factsWith((p) => p.can_follow!.push({ ...rowOf(p.can_follow, 'id', 'transition-M101-M102'), id: 'transition-M101-M102b' })),
    ).toThrow(/duplicate CAN_FOLLOW pair M101->M102/);
    const missing = structuredClone(RULES_GRAPH) as { load: { statements: { id: string }[] } };
    missing.load.statements = missing.load.statements.filter((s) => s.id !== 'graph-load-can-follow');
    expect(() => catalogFacts(missing)).toThrow(/graph-load-can-follow/);
  });
});

// ---------------------------------------------------------------------------
// Independence
// ---------------------------------------------------------------------------

describe('independence', () => {
  it('validate.ts imports no planner, query pack, graph worker or Relate code', () => {
    const source = readFileSync(join(root, 'src/planner/validate.ts'), 'utf-8');
    const imports = [...source.matchAll(/^import[^;]*?from\s+'([^']+)'/gms)].map((m) => m[1]);
    expect(imports.sort()).toEqual(['../catalog/schema.ts', './routine.ts', 'zod']);
  });
});
