// release:check step tests (plan §10, §12 to §14; R1.5, R5.4, R6.3, R10.4, R10.5).
// Each step function runs against temporary fixtures; the whole pipeline is
// never run here. Every approved record is synthetic unit-test data in a
// temporary directory. Nothing in this file approves a vault record or writes
// a validation, review or licence record into the repository.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { graphBuild, graphFile, OUTPUTS, renderJson } from '../scripts/build_graph';
import {
  checkFeasibility,
  checkMediaRelease,
  checkRecords,
  checkRelatePin,
  checkReviewRecords,
  checkSeed,
  checkValidationText,
  checkVaultProvenance,
  compareFingerprints,
  feasibilitySweep,
  fingerprint,
  runReleaseCheck,
  summaryTable,
  type SweepSong,
  validationRecords,
} from '../scripts/release_check';
import { renderNote, parseNote } from '../scripts/vault_note';
import { SongIndex, SongMap } from '../src/catalog/schema';
import { planRoutine } from '../src/planner/plan';
import { FIXTURE_GRAPH_FILE } from '../src/ui/fixture_path';
import { compile, notesOf, pair, type Rec, state, move, syntheticCatalog } from './support/synthetic_catalog';

const root = fileURLToPath(new URL('..', import.meta.url));
const readJson = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf-8')) as unknown;

const temps: string[] = [];
const tempRoot = () => {
  const dir = mkdtempSync(join(tmpdir(), 'bachatlas-release-test-'));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, 'utf-8');
};
const copy = (from: string, to: string, rel: string) => cpSync(join(from, rel), join(to, rel), { recursive: true });

const TODAY = '2026-12-05';

/** Synthetic unit-test reviewer metadata: a name that is not a tool or a placeholder, on a date in the review window. */
const UNIT_REVIEW = { reviewer: 'Jane Roe (unit test data)', reviewed_at: '2026-12-01', evidence: 'Unit test data, not a review decision.' };
const withReview = (records: Rec[], review: Rec = UNIT_REVIEW) => records.map((r) => ({ ...r, ...review }));
const syntheticRecords = (): Rec[] => [
  state('S_A'),
  state('S_B'),
  move('M101', 'S_A', 'S_A'),
  move('M102', 'S_A', 'S_B'),
  move('M103', 'S_B', 'S_A'),
  pair('M101', 'M102'),
  pair('M102', 'M103'),
  pair('M103', 'M101'),
];

/** A root with a vault of these records and graph.json and a manifest compiled from `outputs` (default: the same records). */
const reviewRoot = (records: Rec[], outputs: Rec[] = records) => {
  const dir = tempRoot();
  for (const sub of ['Move', 'State', 'Transition']) mkdirSync(join(dir, 'vault', sub), { recursive: true });
  for (const [path, text] of notesOf(records)) write(join(dir, 'vault', path), text);
  const catalog = compile(outputs);
  write(join(dir, OUTPUTS.graph), renderJson(graphFile(catalog, graphBuild(catalog))));
  write(join(dir, OUTPUTS.manifest), renderJson({ catalog_hash: catalog.content_hash }));
  return dir;
};

describe('review records', () => {
  it('passes when the vault compiles to the committed outputs and every approval names a person', () => {
    const result = checkReviewRecords({ root: reviewRoot(withReview(syntheticRecords())), today: TODAY });
    expect(result.details.join('\n')).toContain('match the vault');
    expect(result.ok).toBe(true);
    expect(result.details.join('\n')).toContain('8 approved record(s), each with a named reviewer and date: Jane Roe (unit test data)');
  });

  it('fails when the committed outputs carry a stale catalog hash', () => {
    const records = withReview(syntheticRecords());
    const result = checkReviewRecords({ root: reviewRoot(records, records.slice(0, 5)), today: TODAY });
    expect(result.ok).toBe(false);
    expect(result.details.join('\n')).toMatch(/graph\.json has catalog_hash [0-9a-f]{64}, but the vault compiles to .*stale/);
    expect(result.details.join('\n')).toMatch(/store-manifest\.json has catalog_hash .*stale/);
  });

  it('fails when graph.json has the right hash but other content', () => {
    const dir = reviewRoot(withReview(syntheticRecords()));
    const graph = JSON.parse(readFileSync(join(dir, OUTPUTS.graph), 'utf-8')) as { load: { label: string } };
    graph.load.label = 'edited';
    write(join(dir, OUTPUTS.graph), renderJson(graph));
    const result = checkReviewRecords({ root: dir, today: TODAY });
    expect(result.ok).toBe(false);
    expect(result.details[0]).toMatch(/right catalog_hash but is not what build:graph writes/);
  });

  it('fails on an empty release graph', () => {
    const pending = syntheticRecords().map((r) => ({ ...r, status: 'pending', reviewer: null, reviewed_at: null, evidence: null, ...(String(r.id).startsWith('transition-') ? { cue: null } : {}) }));
    const result = checkReviewRecords({ root: reviewRoot(pending), today: TODAY });
    expect(result.ok).toBe(false);
    expect(result.details[0]).toMatch(/^the release graph is empty: 0 approved CAN_FOLLOW pairs/);
  });

  it('fails when approved moves and states exist but no pair does', () => {
    const records = withReview(syntheticRecords().filter((r) => !String(r.id).startsWith('transition-')));
    const result = checkReviewRecords({ root: reviewRoot(records), today: TODAY });
    expect(result.ok).toBe(false);
    expect(result.details[0]).toMatch(/release graph is empty: 0 approved CAN_FOLLOW pairs \(3 moves, 2 states compile\)/);
  });

  it.each(['Kiro', 'build_catalog script', 'GitHub Actions', 'ChatGPT'])('fails when the reviewer is the automated tool "%s"', (reviewer) => {
    const records = withReview(syntheticRecords()).map((r) => (r.id === 'transition-M101-M102' ? { ...r, reviewer } : r));
    // The outputs come from the unmodified records, so only the reviewer can fail.
    const result = checkReviewRecords({ root: reviewRoot(records, withReview(syntheticRecords())), today: TODAY });
    expect(result.ok).toBe(false);
    expect(result.details.join('\n')).toMatch(/\[automated-reviewer\]/);
  });

  it('fails when the reviewer is a synthetic placeholder', () => {
    const result = checkReviewRecords({ root: reviewRoot(syntheticRecords()), today: TODAY });
    expect(result.ok).toBe(false);
    expect(result.details.join('\n')).toMatch(/reviewer "Placeholder Reviewer \(synthetic test fixture\)" is a placeholder/);
  });

  it.each([
    ['2026-11-28', /predates the candidate catalog/],
    ['2026-12-06', /is in the future/],
  ])('fails on the review date %s', (reviewed_at, reason) => {
    const records = withReview(syntheticRecords(), { ...UNIT_REVIEW, reviewed_at });
    const result = checkReviewRecords({ root: reviewRoot(records), today: TODAY });
    expect(result.ok).toBe(false);
    expect(result.details.join('\n')).toMatch(reason);
  });

  it('fails when the vault does not compile', () => {
    const records = withReview(syntheticRecords()).map((r) => (r.id === 'transition-M101-M102' ? { ...r, extra_counts: 2 } : r));
    const result = checkReviewRecords({ root: reviewRoot(records, withReview(syntheticRecords())), today: TODAY });
    expect(result.ok).toBe(false);
    expect(result.details[0]).toMatch(/the vault does not compile/);
    expect(result.details.join('\n')).toMatch(/approved-pair-extra-counts/);
  });
});

describe('vault provenance', () => {
  const vaultRoot = () => {
    const dir = tempRoot();
    for (const rel of ['bachata_knowledge_base.example.json', 'bachata_knowledge_base.candidates.json', 'vault']) copy(root, dir, rel);
    return dir;
  };
  const editNote = (dir: string, rel: string, edit: (fm: Record<string, unknown>) => void) => {
    const file = join(dir, 'vault', rel);
    const note = parseNote(readFileSync(file, 'utf-8'));
    const fm = note.frontmatter as Record<string, unknown>;
    edit(fm);
    writeFileSync(file, renderNote(fm, note.body), 'utf-8');
  };

  it('accepts review edits to fields the reviewer owns', () => {
    const dir = vaultRoot();
    const before = checkVaultProvenance({ root: dir, today: TODAY });
    expect(before.ok).toBe(true);
    const beforeEdits = Number(before.details[0]?.match(/(\d+) with review edits/)?.[1] ?? NaN);
    // A review-style edit in a temporary copy, to prove such edits do not fail provenance. Not a review decision.
    editNote(dir, 'Transition/transition-M002-M030.md', (fm) => {
      fm.status = 'rejected';
      fm.reviewer = 'Jane Roe (unit test data)';
      fm.reviewed_at = '2026-12-01';
    });
    const result = checkVaultProvenance({ root: dir, today: TODAY });
    expect(result.ok).toBe(true);
    expect(result.details[0]).toMatch(new RegExp(`${beforeEdits + 1} with review edits, 0 missing`));
  });

  it('fails when a converter-owned field changes', () => {
    const dir = vaultRoot();
    editNote(dir, 'Transition/transition-M002-M030.md', (fm) => {
      fm.source_extra_counts = 0;
    });
    const result = checkVaultProvenance({ root: dir, today: TODAY });
    expect(result.ok).toBe(false);
    expect(result.details[0]).toMatch(/transition-M002-M030\.md: source_extra_counts is 0; the converter wrote 2/);
  });

  it('fails when a converter note is deleted', () => {
    const dir = vaultRoot();
    rmSync(join(dir, 'vault/Move/M030.md'));
    const result = checkVaultProvenance({ root: dir, today: TODAY });
    expect(result.ok).toBe(false);
    expect(result.details[0]).toMatch(/vault\/Move\/M030\.md is missing; mark a record rejected/);
  });
});

describe('seed and Relate pin', () => {
  const seedRoot = () => {
    const dir = tempRoot();
    for (const rel of ['bachata_knowledge_base.example.json', 'scripts/audit_seed.py', 'docs/seed_audit.json']) copy(root, dir, rel);
    return dir;
  };

  it('passes on the unchanged seed', () => {
    const result = checkSeed({ root: seedRoot(), today: TODAY });
    expect(result.details.join('\n')).toMatch(/matches docs\/seed_audit\.json/);
    expect(result.ok).toBe(true);
  });

  it('fails when one seed byte changes', () => {
    const dir = seedRoot();
    const file = join(dir, 'bachata_knowledge_base.example.json');
    writeFileSync(file, `${readFileSync(file, 'utf-8')} `);
    const result = checkSeed({ root: dir, today: TODAY });
    expect(result.ok).toBe(false);
    expect(result.details.join('\n')).toMatch(/must stay byte-for-byte unchanged/);
  });

  it('passes on the repository pin and fails on a range', () => {
    expect(checkRelatePin({ root, today: TODAY }).ok).toBe(true);
    const dir = tempRoot();
    const pkg = readJson('package.json') as { devDependencies: Record<string, string> };
    pkg.devDependencies['@relate/relate'] = '^1.4.0';
    write(join(dir, 'package.json'), JSON.stringify(pkg));
    copy(root, dir, 'package-lock.json');
    const result = checkRelatePin({ root: dir, today: TODAY });
    expect(result.ok).toBe(false);
    expect(result.details[0]).toMatch(/pins @relate\/relate as "\^1\.4\.0", not exactly 1\.4\.0/);
  });
});

describe('media and records', () => {
  it('fails when a song is not release-ready', () => {
    const dir = tempRoot();
    for (const rel of ['public/data/songs', 'public/audio', 'docs/media-rights.md']) copy(root, dir, rel);
    // Force the copies into a not-ready state, whatever the committed status is.
    const index = SongIndex.parse(readJson('public/data/songs/index.json'));
    for (const entry of index.songs) {
      const file = join(dir, 'public', entry.path);
      const song = JSON.parse(readFileSync(file, 'utf-8')) as { rights: { status: string } };
      song.rights.status = 'owner_assertion_pending_details';
      writeFileSync(file, JSON.stringify(song));
    }
    const result = checkMediaRelease({ root: dir, today: TODAY });
    expect(result.ok).toBe(false);
    expect(result.details[0]).toBe('not every song is release-ready (check:media --release)');
    expect(result.details.join('\n')).toMatch(/not ready: rights are owner_assertion_pending_details/);
  });

  it('fails when an approved song names a placeholder labeller or out-of-range date', () => {
    const dir = tempRoot();
    for (const rel of ['public/data/songs', 'public/audio', 'docs/media-rights.md']) copy(root, dir, rel);
    const index = SongIndex.parse(readJson('public/data/songs/index.json'));
    for (const entry of index.songs) {
      const file = join(dir, 'public', entry.path);
      const song = JSON.parse(readFileSync(file, 'utf-8')) as {
        rights: { status: string };
        labelling: { status: string; method: string; labeller: string | null; labelled_at: string | null; notes: string | null };
      };
      song.rights.status = 'documented';
      song.labelling = { status: 'approved', method: 'by_ear', labeller: 'Placeholder', labelled_at: '2000-01-01', notes: null };
      writeFileSync(file, JSON.stringify(song));
    }
    const result = checkMediaRelease({ root: dir, today: TODAY });
    expect(result.ok).toBe(false);
    expect(result.details.join('\n')).toMatch(/labeller "Placeholder" is a placeholder/);
    expect(result.details.join('\n')).toMatch(/predates the candidate catalog/);
  });

  it('fails when the rights record is missing', () => {
    const dir = tempRoot();
    for (const rel of ['public/data/songs', 'public/audio']) copy(root, dir, rel);
    const result = checkMediaRelease({ root: dir, today: TODAY });
    expect(result.ok).toBe(false);
    expect(result.details.join('\n')).toMatch(/docs\/media-rights\.md is missing/);
  });

  it('fails when validation.md or provenance.md is missing', () => {
    const dir = tempRoot();
    copy(root, dir, 'docs/media-rights.md');
    const result = checkRecords({ root: dir, today: TODAY });
    expect(result.ok).toBe(false);
    expect(result.details).toEqual(expect.arrayContaining(['docs/provenance.md is missing', 'docs/validation.md is missing']));
  });
});

describe('validation records', () => {
  const trial = (fields: Record<string, string> = {}, heading = '2026-12-04: Class trial') => {
    const all = {
      Kind: 'trial',
      Observer: 'Jane Roe (unit test data)',
      'What was tried': 'Unit test data',
      Observations: 'Unit test data',
      ...fields,
    };
    return `### ${heading}\n${Object.entries(all).map(([k, v]) => `- ${k}: ${v}`).join('\n')}\n`;
  };
  const doc = (...records: string[]) => `# Validation\n\n## Records\n\n${records.join('\n')}`;

  it('fails on an empty template and passes on the committed validation records', () => {
    const emptyTemplate = doc('No records yet.');
    expect(validationRecords(emptyTemplate)).toEqual([]);
    const emptyResult = checkValidationText(emptyTemplate, TODAY);
    expect(emptyResult.ok).toBe(false);
    expect(emptyResult.details[0]).toMatch(/no records yet/);

    const committed = readFileSync(join(root, 'docs/validation.md'), 'utf-8');
    const records = validationRecords(committed);
    expect(records.length).toBeGreaterThanOrEqual(1);
    expect(checkValidationText(committed, new Date().toISOString().slice(0, 10)).ok).toBe(true);
  });

  it('ignores records inside fenced code blocks and HTML comments', () => {
    const text = doc('```markdown', trial(), '```', '<!--', trial(), '-->');
    expect(validationRecords(text)).toEqual([]);
    expect(checkValidationText(text, TODAY).ok).toBe(false);
  });

  it('passes a complete trial record', () => {
    const result = checkValidationText(doc(trial(), trial({ Kind: 'technical' }, '2026-12-05: Phone check')), TODAY);
    expect(result).toEqual({ ok: true, details: ['2 validation record(s), 1 trial(s)'] });
  });

  it.each([
    ['an automated observer', trial({ Observer: 'Kiro' }), /names an automated tool/],
    ['a placeholder observer', trial({ Observer: 'Placeholder' }), /is a placeholder/],
    ['an empty observation', trial({ Observations: '' }), /"observations" is missing/],
    ['an unknown kind', trial({ Kind: 'testimonial' }), /Kind must be trial or technical/],
    ['a future date', trial({}, '2026-12-06: Later'), /in the future/],
    ['no date', trial({}, 'Class trial'), /not an ISO date/],
    ['only a technical record', trial({ Kind: 'technical' }), /no trial record/],
  ])('fails on %s', (_name, record, reason) => {
    const result = checkValidationText(doc(record), TODAY);
    expect(result.ok).toBe(false);
    expect(result.details.join('\n')).toMatch(reason);
  });

  it('fails when any record is incomplete, even beside a complete one', () => {
    expect(checkValidationText(doc(trial(), trial({ Observer: '' }, '2026-12-03: Second')), TODAY).ok).toBe(false);
  });
});

describe('feasibility sweep', () => {
  const fixtureGraph = JSON.parse(readFileSync(join(root, FIXTURE_GRAPH_FILE), 'utf-8')) as unknown;
  const songs = (ready: boolean): SweepSong[] =>
    SongIndex.parse(readJson('public/data/songs/index.json')).songs.map((e) => ({
      song: SongMap.parse(readJson(`public/${e.path}`)),
      releaseReady: ready,
    }));

  it('passes on the synthetic browser fixture, planning and validating every published combination', async () => {
    const allSongs = songs(true);
    const result = await feasibilitySweep(fixtureGraph, allSongs, { seeds: [0, 1, 2] });
    expect(result.details.slice(0, 3).join('\n')).not.toMatch(/empty|not plannable|rejects/);
    expect(result.ok).toBe(true);
    for (const s of allSongs) expect(result.choices[s.song.id]).toHaveLength(12);
    expect(result.details).toContain(`planned ${allSongs.length * 12 * 3} routine(s) over seeds 0, 1, 2 and validated each independently`);
    expect(result.details.join('\n')).toMatch(/beginner\s+S_SYNTH_OPEN\s+yes\s+yes\s+yes/);
  }, 60_000);

  it('fails when a published combination cannot be planned', async () => {
    const result = await feasibilitySweep(fixtureGraph, songs(true), {
      seeds: [0],
      plan: async (ctx, input) =>
        input.blocks === 8 && input.start_state === 'S_SYNTH_OPEN' && input.max_level === 0
          ? { ok: false, failure: { code: 'no-complete-routine', message: 'injected failure', suggestions: [] }, traces: [] }
          : planRoutine(ctx, input),
    });
    expect(result.ok).toBe(false);
    expect(result.details[0]).toMatch(/beginner from S_SYNTH_OPEN, 8 blocks, seed 0: published but not plannable: no-complete-routine: injected failure/);
  }, 60_000);

  it('fails when the independent validator rejects a planned routine', async () => {
    const result = await feasibilitySweep(fixtureGraph, songs(true), {
      seeds: [0],
      validate: () => ({ ok: false, violations: [{ code: 'unapproved-pair', message: 'injected violation' } as never] }),
    });
    expect(result.ok).toBe(false);
    expect(result.details[0]).toMatch(/the validator rejects the routine: unapproved-pair: injected violation/);
  }, 60_000);

  it('fails on an empty graph: nothing is published', async () => {
    const catalog = compile([]);
    const list = songs(true);
    const result = await feasibilitySweep(JSON.parse(renderJson(graphFile(catalog, graphBuild(catalog)))), list);
    expect(result.ok).toBe(false);
    expect(result.details).toEqual(expect.arrayContaining([`${list[0]!.song.id}: the published choice set is empty`]));
    expect(result.details).toEqual(expect.arrayContaining(['the graph publishes no level, start state and length combination for any song']));
  });

  it('fails when no song is release-ready, even on a feasible graph', async () => {
    const result = await feasibilitySweep(fixtureGraph, songs(false), { seeds: [0] });
    expect(result.ok).toBe(false);
    expect(result.details[0]).toBe('no song is release-ready, so no release combination can be published');
  }, 60_000);

  it('fails on a graph.json that does not load', async () => {
    const result = await feasibilitySweep({ nope: true }, songs(true));
    expect(result.ok).toBe(false);
    expect(result.details[0]).toMatch(/graph\.json does not parse/);
  });

  it('reads the committed graph and songs through checkFeasibility', async () => {
    const dir = tempRoot();
    for (const rel of ['public/data/songs', 'public/audio', 'docs/media-rights.md']) copy(root, dir, rel);
    const catalog = syntheticCatalog();
    write(join(dir, OUTPUTS.graph), renderJson(graphFile(catalog, graphBuild(catalog))));
    const result = await checkFeasibility({ root: dir, today: TODAY });
    expect(result.details.join('\n')).toMatch(/graph [0-9a-f]{64}: 4 moves, 2 states, 3 CAN_FOLLOW/);
  }, 60_000);

  it('fails checkFeasibility when any indexed song map fails to parse, even if another song succeeds', async () => {
    const dir = tempRoot();
    for (const rel of ['public/data/songs', 'public/audio', 'docs/media-rights.md']) copy(root, dir, rel);
    const index = SongIndex.parse(readJson('public/data/songs/index.json'));
    // Add a corrupted second song entry while the first remains valid and release-ready.
    const nextIndex = {
      songs: [
        ...index.songs,
        { id: 'corrupt-song', title: 'Corrupt', artist: 'Test', path: 'data/songs/corrupt-song.json' },
      ],
    };
    writeFileSync(join(dir, 'public/data/songs/index.json'), JSON.stringify(nextIndex));
    writeFileSync(join(dir, 'public/data/songs/corrupt-song.json'), '{}');
    write(join(dir, OUTPUTS.graph), readFileSync(join(root, FIXTURE_GRAPH_FILE), 'utf-8'));
    const result = await checkFeasibility({ root: dir, today: TODAY });
    expect(result.ok).toBe(false);
    expect(result.details[0]).toMatch(/not offered/);
  }, 60_000);
});

describe('pipeline', () => {
  it('keeps going after a failure and a throw, and reports every step', async () => {
    const dir = tempRoot();
    write(join(dir, OUTPUTS.graph), '{}');
    const log: string[] = [];
    const { ok, results } = await runReleaseCheck(
      { root: dir, today: TODAY },
      [
        { id: 'one', title: 'One', run: () => ({ ok: false, details: ['first failure'] }) },
        { id: 'two', title: 'Two', run: () => { throw new Error('boom'); } },
        { id: 'three', title: 'Three', run: async () => ({ ok: true, details: ['fine'] }) },
      ],
      (line) => log.push(line),
    );
    expect(ok).toBe(false);
    expect(results.map((r) => [r.id, r.result.ok])).toEqual([
      ['one', false],
      ['two', false],
      ['three', true],
      ['outputs-untouched', true],
    ]);
    const table = summaryTable(results).join('\n');
    expect(table).toMatch(/one\s+FAIL\s+first failure/);
    expect(table).toMatch(/two\s+FAIL\s+the step threw: Error: boom/);
    expect(table).toMatch(/three\s+PASS/);
  });

  it('fails when a step changes a committed file', async () => {
    const dir = tempRoot();
    write(join(dir, OUTPUTS.graph), '{}');
    const { results } = await runReleaseCheck(
      { root: dir, today: TODAY },
      [{ id: 'writer', title: 'Writer', run: () => (write(join(dir, OUTPUTS.graph), '{"x":1}'), { ok: true, details: [] }) }],
      () => {},
    );
    expect(results.at(-1)?.id).toBe('outputs-untouched');
    expect(results.at(-1)?.result).toEqual({ ok: false, details: ['public/data/graph.json changed', 'the release check must not modify committed files'] });
  });

  it('compares fingerprints file by file', () => {
    const dir = tempRoot();
    write(join(dir, 'vault/Move/M1.md'), 'a');
    const before = fingerprint(dir);
    write(join(dir, 'vault/Move/M2.md'), 'b');
    expect(compareFingerprints(before, fingerprint(dir)).details[0]).toBe('vault/Move/M2.md appeared');
    expect(compareFingerprints(before, before).ok).toBe(true);
  });
});
