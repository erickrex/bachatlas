// Runs the worker's load and query logic against the real Relate 1.4.0 WASM
// engine in Node, with the committed fixture.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { initSync, RelateDb } from '@relate/relate-wasm';
import { beforeAll, describe, expect, it } from 'vitest';
import { checkEnvelope } from './envelope';
import { execute, loadPlan, RELATE_VERSION } from './engine';
import { FIXTURE_QUERY, fixtureLoadPlan, parseFixture } from '../../tests/support/engine_fixture.ts';
import type { LoadPlan } from './protocol';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = parseFixture(JSON.parse(readFileSync(`${root}tests/fixtures/engine/fixture.json`, 'utf-8')));

beforeAll(() => {
  initSync({ module: readFileSync(`${root}node_modules/@relate/relate-wasm/relate_bg.wasm`) });
});

describe('checkEnvelope', () => {
  it('accepts an envelope whose error is null', () => {
    const envelope = { columns: ['n'], rows: [{ n: 1 }], stats: {}, error: null };
    expect(checkEnvelope(envelope, 's')).toBe(envelope);
  });

  it('throws an engine error when error is set', () => {
    expect(() => checkEnvelope({ columns: [], rows: [], stats: {}, error: 'boom' }, 's')).toThrow(
      expect.objectContaining({ kind: 'engine', message: 'boom', statementId: 's' }),
    );
  });

  it('throws when the error field is missing', () => {
    expect(() => checkEnvelope({ columns: [], rows: [], stats: {} }, 's')).toThrow(
      expect.objectContaining({ kind: 'protocol' }),
    );
  });
});

describe('the committed fixture', () => {
  it('is labelled as a fixture and has no review fields', () => {
    expect(fixture.fixture).toBe(true);
    expect(fixture.label).toMatch(/fixture/i);
    const keys = [...fixture.nodes, ...fixture.links].flatMap((record) => Object.keys(record));
    expect(keys.filter((key) => /review|approv|cue/i.test(key))).toEqual([]);
  });

  it('rejects a file that is not labelled as a fixture', () => {
    expect(() => parseFixture({ ...fixture, fixture: false })).toThrow();
    expect(() => parseFixture({ ...fixture, label: 'Catalog' })).toThrow();
  });
});

describe('loadPlan on Relate WASM', () => {
  it('loads the fixture, passes every check and answers the fixture query', () => {
    const db = new RelateDb();
    const report = loadPlan(db, fixtureLoadPlan(fixture));
    expect(report).toEqual({
      label: fixture.label,
      engineVersion: RELATE_VERSION,
      statementsRun: 2,
      checksPassed: 4,
    });
    expect(execute(db, FIXTURE_QUERY).rows).toEqual([
      { id: 'fixture-b', title: 'Fixture node B', position: 1 },
      { id: 'fixture-c', title: 'Fixture node C', position: 2 },
    ]);
  });

  it('stops at a failing statement, whose envelope sets error without throwing', () => {
    const db = new RelateDb();
    const plan: LoadPlan = {
      label: 'broken',
      statements: [{ id: 'bad-statement', statement: 'CREATE (:FixtureNode {id: $missing})', params: null }],
      checks: [],
    };
    expect(() => loadPlan(db, plan)).toThrow(
      expect.objectContaining({ kind: 'engine', statementId: 'bad-statement' }),
    );
  });

  it('fails verification when a check returns unexpected rows', () => {
    const db = new RelateDb();
    const plan = fixtureLoadPlan(fixture);
    plan.checks[0] = { ...plan.checks[0]!, expectRows: [{ nodes: fixture.nodes.length + 1 }] };
    expect(() => loadPlan(db, plan)).toThrow(
      expect.objectContaining({ kind: 'verification', statementId: 'fixture-check-nodes' }),
    );
  });
});
