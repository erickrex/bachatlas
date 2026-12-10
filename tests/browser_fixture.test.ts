// The synthetic browser fixture (tests/fixtures/browser/) used by
// `npm run dev:fixture` and the browser smoke test. SYNTHETIC: placeholder
// reviewer, not a review decision; it never enters the release graph.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initSync, RelateDb } from '@relate/relate-wasm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserFixtureGraphText } from '../scripts/build_browser_fixture';
import { SongIndex, SongMap } from '../src/catalog/schema';
import { execute, loadPlan, toQueryResult } from '../src/graph/engine';
import { bindQuery, decodeRows } from '../src/graph/queries';
import { planRoutine, type QueryRunner, supportedChoices } from '../src/planner/plan';
import { catalogFacts, validateRoutine } from '../src/planner/validate';
import { FIXTURE_GRAPH_FILE } from '../src/ui/fixture_path';
import { FIXTURE_SIXTEEN_COUNT_MOVE, FIXTURE_START_STATES } from './fixtures/browser/catalog';

const root = fileURLToPath(new URL('..', import.meta.url));
const readJson = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf-8')) as unknown;
const committed = readFileSync(join(root, FIXTURE_GRAPH_FILE), 'utf-8');
const graph = JSON.parse(committed) as { load: Parameters<typeof loadPlan>[1]; catalog_hash: string };
const songs = SongIndex.parse(readJson('public/data/songs/index.json')).songs.map((e) => SongMap.parse(readJson(`public/${e.path}`)));

let db: RelateDb;
let run: QueryRunner;
beforeAll(() => {
  initSync({ module: readFileSync(join(root, 'node_modules/@relate/relate-wasm/relate_bg.wasm')) });
  db = new RelateDb();
  loadPlan(db, graph.load);
  run = async (s) => toQueryResult(s, execute(db, s));
});
afterAll(() => db.free());

describe('browser fixture graph', () => {
  it('is up to date with its synthetic catalog (npm run build:fixture)', () => {
    expect(browserFixtureGraphText()).toBe(committed);
  });

  it('is labelled synthetic in its load label and every title and reviewer', () => {
    expect(graph.load.label).toMatch(/^SYNTHETIC FIXTURE, not reviewed by an instructor/);
    const params = graph.load.statements.flatMap((s) => Object.values(s.params ?? {}).flat()) as Record<string, unknown>[];
    for (const row of params.filter((r) => 'title' in r)) expect(String(row.title)).toMatch(/\(synthetic fixture\)$/);
    for (const row of params.filter((r) => 'reviewer' in r)) expect(String(row.reviewer)).toMatch(/Placeholder Reviewer \(synthetic fixture\)/);
  });

  it('gives no pair between same-state moves without a pair record', async () => {
    const rows = decodeRows('follow-up', await run(bindQuery('follow-up', { from: 'M905', max_level: 2, style: 'moderna', exclude: [] })));
    expect(rows.map((r) => r.move.id)).not.toContain('M905');
  });

  it.each(songs.map((s) => [s.id, s]))('supports 4, 8 and 12 blocks from both start states at both levels for %s', async (_id, song) => {
    const { choices } = await supportedChoices(run, song, {
      levels: [0, 1],
      start_states: [...FIXTURE_START_STATES],
      lengths: [4, 8, 12],
      style: 'moderna',
    });
    expect(choices).toHaveLength(12);
    const facts = catalogFacts(graph);
    let sixteen = 0;
    for (const c of choices) {
      for (const seed of [1, 2, 3]) {
        const result = await planRoutine({ run, song, catalog_hash: graph.catalog_hash }, { song_id: song.id, style: 'moderna', exclude: [], seed, ...c });
        if (!result.ok) throw new Error(result.failure.message);
        expect(validateRoutine(result.routine, facts, song)).toEqual({ ok: true });
        if (result.routine.steps.some((s) => s.move_id === FIXTURE_SIXTEEN_COUNT_MOVE)) sixteen += 1;
      }
    }
    // The 16-count move appears in some routines, so seeking across both its blocks can be tried.
    expect(sixteen).toBeGreaterThan(0);
  });
});
