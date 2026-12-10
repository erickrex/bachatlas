// A small, clearly labelled engine fixture (plan §16, Mon 30 Nov). It proves the
// worker loads data and answers a parameterized query. It uses its own labels
// (FixtureNode, FIXTURE_LINK) so it can never be mistaken for Move, State or
// CAN_FOLLOW records, and it carries no review or approval fields.
import type { LoadPlan, Statement } from '../../src/graph/protocol.ts';

export interface FixtureNode {
  id: string;
  title: string;
}

export interface FixtureLink {
  from: string;
  to: string;
  position: number;
}

export interface Fixture {
  fixture: true;
  label: string;
  nodes: FixtureNode[];
  links: FixtureLink[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Validate `tests/fixtures/engine/fixture.json`. Throws on anything that is not a labelled fixture. */
export function parseFixture(value: unknown): Fixture {
  if (!isRecord(value) || value.fixture !== true) {
    throw new Error('Fixture file must set "fixture": true');
  }
  if (typeof value.label !== 'string' || !/fixture/i.test(value.label)) {
    throw new Error('Fixture file must carry a label that names it a fixture');
  }
  const { nodes, links } = value;
  if (!Array.isArray(nodes) || !Array.isArray(links)) {
    throw new Error('Fixture file needs nodes and links arrays');
  }
  const ids = new Set<string>();
  for (const node of nodes) {
    if (!isRecord(node) || typeof node.id !== 'string' || typeof node.title !== 'string') {
      throw new Error('Every fixture node needs a string id and title');
    }
    if (ids.has(node.id)) throw new Error(`Duplicate fixture node ${node.id}`);
    ids.add(node.id);
  }
  for (const link of links) {
    if (
      !isRecord(link) || typeof link.from !== 'string' || typeof link.to !== 'string' ||
      !Number.isInteger(link.position)
    ) {
      throw new Error('Every fixture link needs from, to and an integer position');
    }
    if (!ids.has(link.from) || !ids.has(link.to)) {
      throw new Error(`Fixture link ${link.from} -> ${link.to} names an unknown node`);
    }
  }
  return value as unknown as Fixture;
}

/** Statements that load the fixture, and checks that prove all of it arrived. */
export function fixtureLoadPlan(fixture: Fixture): LoadPlan {
  return {
    label: fixture.label,
    statements: [
      {
        id: 'fixture-load-nodes',
        statement: 'UNWIND $nodes AS n CREATE (:FixtureNode {id: n.id, title: n.title, fixture: true})',
        params: { nodes: fixture.nodes },
      },
      {
        id: 'fixture-load-links',
        statement:
          'UNWIND $links AS l MATCH (a:FixtureNode {id: l.from}), (b:FixtureNode {id: l.to}) ' +
          'CREATE (a)-[:FIXTURE_LINK {position: l.position}]->(b)',
        params: { links: fixture.links },
      },
    ],
    checks: [
      {
        id: 'fixture-check-nodes',
        statement: 'MATCH (n:FixtureNode) RETURN count(n) AS nodes',
        params: null,
        expectRows: [{ nodes: fixture.nodes.length }],
      },
      {
        id: 'fixture-check-links',
        statement: 'MATCH (:FixtureNode)-[l:FIXTURE_LINK]->(:FixtureNode) RETURN count(l) AS links',
        params: null,
        expectRows: [{ links: fixture.links.length }],
      },
      {
        id: 'fixture-check-other-labels',
        statement: 'MATCH (n) WHERE NOT n:FixtureNode RETURN count(n) AS other',
        params: null,
        expectRows: [{ other: 0 }],
      },
    ],
  };
}

/** The one query the page shows once the fixture is loaded. */
export const FIXTURE_QUERY: Statement = {
  id: 'fixture-links-from',
  statement:
    'MATCH (a:FixtureNode {id: $from})-[l:FIXTURE_LINK]->(b:FixtureNode) ' +
    'RETURN b.id AS id, b.title AS title, l.position AS position ORDER BY position, id',
  params: { from: 'fixture-a' },
};
