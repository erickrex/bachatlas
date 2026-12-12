# BachAtlas

<img align="right" src="docs/assets/bachatlas-logo.png" alt="BachAtlas logo with two bachata dancers" width="144">

Plan a bachata practice routine and see why every move may follow the last one.

BachAtlas is an entry for the [Relate by Neo4j Hackathon](https://relate.devpost.com/). It runs in the browser with no backend, account, or API key.

## Use case

Dancers and teachers want a short routine that fits their level, their starting hold, and a song. They also want to know why each move may follow the previous one. BachAtlas does four things:

1. It generates a routine for a level, a start position, and a length in 8-count bars.
2. It plays the routine on the song's beat grid, with a reference clip for each move.
3. It explains every connection with the transition cue and the Relate query that allowed it.
4. It replaces any middle move with one that connects to both neighbours, and shows the rerouted path in the **Relate Graph** tab.

The catalog is small and reviewed by hand:

| Item | Count |
|---|---|
| Partner states (`S_OPEN_TWO`, `S_CLOSED`, `S_SHADOW`) | 3 |
| Moves | 15 |
| Approved `CAN_FOLLOW` transitions | 58 |
| Rejected transitions, with reasons | 2 |
| Moves with a beat-synced reference clip | 11 |

The song is "ElevenBachata", an original track at 132 BPM. Its beats and sections were checked by ear.

A compatible move agrees with the reviewed catalog. That does not guarantee a person can dance it, and it does not replace a teacher.

### Why a graph

A move starts in one exact partner state and ends in one. A state records the hold, the hand connections, which way each partner faces, and which foot carries the weight.

Matching states are necessary but not enough. A move may follow another only through an approved `CAN_FOLLOW` relationship that has zero extra counts, a cue, and a named reviewer. For example, Cross-Body Lead both starts and ends in `S_OPEN_TWO`, but the reviewer rejected Cross-Body Lead into itself because it feels awkward. The app lists that rejection and its reason in the **Relate Graph** tab.

Replacing a move is a two-hop graph question: which moves have an approved transition from the previous step and an approved transition into the next step?

## How it uses Relate

- **Mode.** Single file for the persistent store and in memory for the browser.
- **Why this mode.** A single file lets judges inspect the reviewed catalog with the Relate CLI, Node client, or MCP. The browser loads the same catalog into Relate WebAssembly in a Web Worker, so the app runs without a backend.
- **What the graph models.** Moves, partner positions, and approved transitions. `STARTS_IN` and `ENDS_IN` connect each move to its boundary positions. `CAN_FOLLOW` records which move pairs can follow each other.

![BachAtlas move graph showing 15 moves and 58 approved transitions. Arrows show which moves can follow each other, and loops mark moves that can repeat.](docs/assets/bachatlas-move-graph.png)

The graph model:

```text
(:Move {id, title, level_rank, styles, counts, energy_rank, sections,
        lead_cue, follow_cue, prerequisite_notes, reviewed})
(:State {id, title, hold, relative_position, hand_connections,
         leader_weight_foot, follower_weight_foot, leader_facing,
         follower_facing, distance, arm_configuration, reviewed})
(:Move)-[:STARTS_IN]->(:State)
(:Move)-[:ENDS_IN]->(:State)
(:Move)-[:CAN_FOLLOW {id, score, extra_counts, cue, reasons,
                      reviewed, reviewer, reviewed_at}]->(:Move)
```

In the browser, Relate decides which moves may follow, which replacements fit between two neighbours, and which path explains a connection. The parameterized Cypher is in `src/graph/queries.ts`. A TypeScript planner picks among the rows that Relate returns, and a separate validator checks the whole routine before the page shows it. The worker checks the `error` field of every `execute()` result, because a call that does not throw can still fail.

The pipeline:

```text
vault/  (Markdown review records)
  -> npm run build:catalog  -> build/catalog.json      validated, not committed
  -> npm run build:graph    -> public/data/graph.json  loaded by the browser
                            -> data/bachatlas.rl       rebuilt from scratch every time
                            -> data/store-manifest.json
```

`npm run verify:store` opens the native store read-only, loads `graph.json` into a fresh WebAssembly instance, and compares the two. Today it compares 599 cases and they all match. Both packages, `@relate/relate` and `@relate/relate-wasm`, are pinned to exactly 1.4.0.

## Setup and run

You need Git and Node.js 24.22.2, pinned in `.nvmrc`. The commands below use nvm to install Node.js. Skip `nvm install` if that version is already installed. Python 3 is needed for the seed audit.

```sh
git clone https://github.com/erickrex/bachatlas.git
cd bachatlas
nvm install
npm ci
npm run dev
```

Open <http://localhost:5173/>. The app loads the graph and generates an 8-bar Intermediate routine. Press play, select a step to see its cues and clip, then use **Swap this move** to replace it.

## Where the data lives

The persistent Relate store is [`data/bachatlas.rl`](data/bachatlas.rl). It contains 18 nodes and 88 relationships and is committed with its [manifest](data/store-manifest.json).

The browser loads [`public/data/graph.json`](public/data/graph.json) into memory. Both graph formats are built from the reviewed Markdown notes in [`vault/`](vault/).

## Query the graph yourself

`npm run inspect` opens the store read-only and needs no extra install:

```sh
npm run inspect -- --query summary       # node and relationship counts
npm run inspect -- --query transitions   # every approved transition with its cue
npm run inspect -- --query moves
npm run inspect -- --query states
```

To find the moves that fit between Close the Frame (`M051`) and Open Break (`M052`), run the replacement query:

```sh
npm run inspect -- --cypher "MATCH (:Move {id: 'M051'})-[:CAN_FOLLOW]->(alt:Move)-[:CAN_FOLLOW]->(:Move {id: 'M052'}) RETURN alt.id AS id, alt.title AS alternative ORDER BY id"
```

```text
id | alternative
M001 | Closed Basic
M004 | Forward-and-Back Basic
2 row(s)
```

`inspect` refuses write clauses and fails if the store file changes.

### Use the Relate CLI or MCP

[Install the `relate` CLI](https://relatedb.ai/docs/get-started/install/). It is a separate signed binary. `npx relate` runs an unrelated npm package. The store was written with Relate 1.4.0.

```sh
relate --database data/bachatlas.rl --read-only \
  "MATCH (a:Move)-[t:CAN_FOLLOW]->(b:Move) RETURN a.title, t.cue, b.title LIMIT 10"
```

To give a coding agent read-only access over MCP, add this server to the agent's `mcpServers` configuration:

```json
{
  "mcpServers": {
    "bachatlas": {
      "command": "relate",
      "args": ["serve", "--mcp", "stdio", "--database", "/absolute/path/to/bachatlas/data/bachatlas.rl", "--read-only"]
    }
  }
}
```

In read-only mode the server offers two tools, `read_cypher` and `get_schema`, and `read_cypher` rejects writes. The app itself has no agent or LLM features.

## Check the build

```sh
npm test               # Vitest: catalog, queries, planner, validator, UI
npm run test:e2e       # Playwright: generate, play, explain, and replace in a real browser
npm run verify:store   # native store and browser graph match
npm run build          # type check and static build into dist/
npm run release:check  # all 11 release gates
```

`npm run test:e2e` needs Playwright's browsers. To use an installed Google Chrome instead, set `PLAYWRIGHT_CHROMIUM_CHANNEL=chrome`.

`npm run release:check` runs every gate and prints a pass or fail table. It has no flag that skips a gate. The gates check that the seed is unchanged, that both Relate packages are pinned to 1.4.0, that every approval names a reviewer and a date, that the song has documented rights and approved labels, that the tests and build pass, that every level, start position, and length the app offers produces a valid routine, that the two stores match, and that the run changed no committed file.

## Change the catalog

Each move, state, and transition is one Markdown note in `vault/Move/`, `vault/State/`, or `vault/Transition/`. A person approves one note at a time:

1. Open the note and read what the candidate catalog proposes.
2. In the frontmatter, set `status: approved`, `reviewer: <full name>`, `reviewed_at: <YYYY-MM-DD>`, and `evidence`.
3. For a move, write `lead_cue` and `follow_cue`. For a transition, write `cue` and set `extra_counts: 0` only after you check the timing.
4. To exclude a record, set `status: rejected` with the reviewer and the date.
5. Rebuild and compare the stores:

```sh
npm run build:catalog && npm run build:graph && npm run verify:store
```

A move compiles only when both of its states are approved. To check beats and sections of a song by ear, run `npm run dev` and open <http://localhost:5173/tools/label.html>.

## Repository layout

```text
vault/              Move, State, and Transition review records
data/bachatlas.rl   Native single-file Relate store
public/data/        Browser graph, song map, move clips, rejected transitions
media/source/       Original ElevenBachata recording
public/audio/       Song excerpt
public/videos/      Reference clips
src/graph/          Worker, engine adapter, query pack
src/planner/        Planner, replacement, validator
src/ui/             Preact interface
scripts/            Catalog, graph, store, media, and release scripts
tools/              Song-map labelling tool
tests/, e2e/        Vitest and Playwright suites
docs/               Provenance, media rights, validation records
```

## Provenance and licence

I recorded and own all the dance footage in BachAtlas. I reviewed all 15 moves and approved the 58 transitions in the app.

See [how I built the catalog and used AI](docs/provenance.md), [media rights](docs/media-rights.md), and [practice and test results](docs/validation.md).

BachAtlas is licensed under Apache-2.0. See [LICENSE](LICENSE).
