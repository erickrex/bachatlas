// Regenerate the synthetic browser fixture graph (task 14; used by
// `npm run dev:fixture` and the browser smoke test).
//
//   tests/fixtures/browser/catalog.ts   synthetic records, placeholder reviewer
//     -> compileCatalog (the real compiler) -> graphBuild + graphFile (build:graph's own functions)
//     -> tests/fixtures/browser/graph.json
//
// The output is deterministic: the same records give the same bytes. Before
// writing, the load plan runs in an in-memory Relate WASM store and must pass
// every check, as it would in the browser worker. Nothing here touches the
// vault, build/, public/ or data/: the fixture never enters the release.
//
// Usage:
//   node scripts/build_browser_fixture.ts           write the fixture
//   node scripts/build_browser_fixture.ts --check   exit 1 if the committed file differs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RelateDb } from '@relate/relate-wasm';
import { initWasm } from './_shared.ts';
import { graphBuild, graphFile, renderJson } from './build_graph.ts';
import { loadPlan } from '../src/graph/engine.ts';
import { FIXTURE_GRAPH_FILE } from '../src/ui/fixture_path.ts';
import { browserFixtureCatalog } from '../tests/fixtures/browser/catalog.ts';

/** The fixture graph file's text. Throws if the plan does not load and pass its checks. */
export function browserFixtureGraphText(): string {
  const catalog = browserFixtureCatalog();
  const build = graphBuild(catalog);
  initWasm();
  const db = new RelateDb();
  try {
    loadPlan(db, build.plan);
  } finally {
    db.free();
  }
  const graph = graphFile(catalog, build);
  return renderJson({ ...graph, load: { ...graph.load, label: `SYNTHETIC FIXTURE, not reviewed by an instructor: ${graph.load.label}` } });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const out = join(root, FIXTURE_GRAPH_FILE);
  const args = process.argv.slice(2);
  if (args.some((a) => a !== '--check')) {
    console.error('usage: node scripts/build_browser_fixture.ts [--check]');
    process.exit(2);
  }
  const text = browserFixtureGraphText();
  if (args.includes('--check')) {
    let current = '';
    try {
      current = readFileSync(out, 'utf-8');
    } catch {
      // Missing counts as different.
    }
    if (current !== text) {
      console.error(`build_browser_fixture: ${FIXTURE_GRAPH_FILE} is out of date; run npm run build:fixture`);
      process.exit(1);
    }
    console.log(`build_browser_fixture: ${FIXTURE_GRAPH_FILE} is up to date`);
  } else {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, text, 'utf-8');
    console.log(`build_browser_fixture: wrote ${FIXTURE_GRAPH_FILE}`);
  }
}
