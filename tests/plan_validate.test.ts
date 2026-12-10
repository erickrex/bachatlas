// Every planner output passes the independent validator (task 12; plan §9, §14).
// Every approved record here is synthetic test data with a placeholder
// reviewer. Nothing in this file approves a vault record.
//
// The planner (src/planner/plan.ts) is built in parallel with the validator.
// It is loaded only if the file exists, so this suite skips with a message
// until then. The validator itself never imports planner code.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { initSync, RelateDb } from '@relate/relate-wasm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { graphBuild, graphFile, renderJson } from '../scripts/build_graph';
import { execute, loadPlan, toQueryResult } from '../src/graph/engine';
import type { QueryResult, Statement } from '../src/graph/protocol';
import type { PlanResult, RoutineRequest } from '../src/planner/routine';
import { catalogFacts, type SongFacts, validateRoutine } from '../src/planner/validate';
import { compile, move, pair, state } from './support/synthetic_catalog';

const root = fileURLToPath(new URL('..', import.meta.url));
const PLANNER = join(root, 'src/planner/plan.ts');
const HAS_PLANNER = existsSync(PLANNER);

/** The planner API this suite relies on (src/planner/plan.ts). */
interface PlannerModule {
  planRoutine(
    ctx: { run: (statement: Statement) => Promise<QueryResult>; song: unknown; catalog_hash: string },
    input: Omit<RoutineRequest, 'end_state'> & { end_state?: string },
  ): Promise<PlanResult>;
}

// A synthetic catalog with branches, a 16-count move, a level step, a second
// style, a move that shares states with others but has no pair (M204), and a
// second resting state (S_B).
const CATALOG = compile([
  state('S_A'),
  state('S_B'),
  move('M201', 'S_A', 'S_A', { sections: ['intro', 'derecho', 'majao', 'outro'] }),
  move('M202', 'S_A', 'S_B', { energy: 'medium', sections: ['derecho', 'majao'] }),
  move('M203', 'S_B', 'S_A', { energy: 'medium', sections: ['derecho', 'majao'], moments: ['accent'] }),
  move('M204', 'S_A', 'S_A', { counts: 16 }),
  move('M205', 'S_A', 'S_A', { counts: 16, sections: ['derecho', 'majao'] }),
  move('M206', 'S_A', 'S_A', { level: 'intermediate', energy: 'high', sections: ['majao'], moments: ['phrase_end'] }),
  move('M207', 'S_B', 'S_B', { styles: ['moderna', 'sensual'] }),
  move('M208', 'S_A', 'S_A', { styles: ['sensual'] }),
  pair('M201', 'M201'),
  pair('M201', 'M202'),
  pair('M202', 'M203'),
  pair('M202', 'M207'),
  pair('M207', 'M207'),
  pair('M207', 'M203'),
  pair('M203', 'M201'),
  pair('M203', 'M205'),
  pair('M201', 'M205'),
  pair('M205', 'M201'),
  pair('M205', 'M202'),
  pair('M201', 'M206'),
  pair('M206', 'M201'),
  pair('M206', 'M202'),
  pair('M201', 'M208'),
  pair('M208', 'M201'),
]);
const GRAPH = JSON.parse(renderJson(graphFile(CATALOG, graphBuild(CATALOG)))) as ReturnType<typeof graphFile>;
const FACTS = catalogFacts(GRAPH);

/** Twelve evenly spaced blocks in four sections, in the SongMap shape. */
const SONG = (() => {
  const beat = 0.5;
  const beats_s = Array.from({ length: 12 * 8 }, (_, i) => i * beat);
  return {
    id: 'synthetic-song',
    title: 'Synthetic song',
    artist: 'Synthetic test fixture',
    licence: 'Synthetic test fixture',
    source_url: null,
    beats_s,
    blocks: Array.from({ length: 12 }, (_, index) => ({ index, start_s: index * 8 * beat, end_s: (index + 1) * 8 * beat })),
    sections: [
      { id: 'sec-intro', kind: 'intro', start_block: 0, end_block: 2 },
      { id: 'sec-derecho', kind: 'derecho', start_block: 2, end_block: 6 },
      { id: 'sec-majao', kind: 'majao', start_block: 6, end_block: 9 },
      { id: 'sec-outro', kind: 'outro', start_block: 9, end_block: 12 },
    ],
    phrase_end_blocks: [1, 5, 8, 11],
  } satisfies SongFacts & Record<string, unknown>;
})();

let db: RelateDb | undefined;
beforeAll(() => {
  if (!HAS_PLANNER) return;
  initSync({ module: readFileSync(join(root, 'node_modules/@relate/relate-wasm/relate_bg.wasm')) });
  db = new RelateDb();
  loadPlan(db, GRAPH.load);
});
afterAll(() => db?.free());

const run = async (statement: Statement): Promise<QueryResult> => toQueryResult(statement, execute(db!, statement));

describe('every planner output passes the validator', () => {
  if (!HAS_PLANNER) {
    it.skip('src/planner/plan.ts does not exist yet; this suite runs once the planner lands', () => {});
    return;
  }

  it('validates every routine planned across lengths, levels, styles, end states, exclusions and seeds', async () => {
    const { planRoutine } = (await import(/* @vite-ignore */ pathToFileURL(PLANNER).href)) as PlannerModule;
    const ctx = { run, song: SONG, catalog_hash: GRAPH.catalog_hash };
    let planned = 0;
    let refused = 0;
    let withSixteen = 0;
    for (const blocks of [1, 2, 3, 4, 5, 8, 12]) {
      for (const max_level of [0, 1, 2] as const) {
        for (const style of ['moderna', 'sensual'] as const) {
          for (const end_state of ['S_A', 'S_B']) {
            for (const exclude of [[], ['M202'], ['M201']]) {
              for (const seed of [0, 7, 4242]) {
                const input = { song_id: SONG.id, blocks, max_level, style, start_state: 'S_A', end_state, exclude, seed };
                const result = await planRoutine(ctx, input);
                if (!result.ok) {
                  refused += 1;
                  continue;
                }
                planned += 1;
                if (result.routine.steps.some((s) => s.counts === 16)) withSixteen += 1;
                const verdict = validateRoutine(result.routine, FACTS, SONG);
                expect(verdict, JSON.stringify({ input, steps: result.routine.steps })).toEqual({ ok: true });
              }
            }
          }
        }
      }
    }
    // Guard against a vacuous pass: the catalog supports many of these requests
    // (339 of 756 when this suite was written), some with 16-count moves.
    expect(planned).toBeGreaterThan(100);
    expect(withSixteen).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
  }, 60_000);
});
