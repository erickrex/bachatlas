# BachAtlas

<img align="right" src="docs/assets/bachatlas-logo.png" alt="BachAtlas logo with two bachata dancers" width="144">

Plan a bachata practice routine. See how every move connects.

An entry for the [Relate by Neo4j Hackathon](https://relate.devpost.com/). The implementation plan is `bachata_graph_coach.md` in the parent workspace; this README describes what the repository does today.

## Use case

Dancers and teachers want a short practice sequence that fits a level, a starting position and a song excerpt, and they want to know why each move may follow the previous one. BachAtlas generates that routine, plays the excerpt on an 8-count timeline, explains every connection with the Relate query that allowed it, and replaces a move while keeping both neighbouring connections valid.

The relationships that matter:

- Each move starts in one exact partner state and ends in one (`STARTS_IN`, `ENDS_IN`). A state records hand connections, hold, facing, weight-bearing foot and arm configuration.
- A move may follow another only through a reviewed `CAN_FOLLOW` pair with zero extra counts and a cue. Matching states are necessary but never sufficient: two moves that share a state still cannot follow each other without an approved pair record.
- Replacement needs an approved pair on both sides of the replaced step.

Compatibility means agreement with the reviewed catalog. It is not a guarantee that a person can perform a move, and it does not replace instruction. There are no dancer profiles, skill assessment or accounts.

### Current state

- **Reviewed starter graph is live:** 3 partner states (`S_OPEN_TWO`, `S_CLOSED`, `S_SHADOW`), 15 moves (`M001`–`M052`), 58 zero-extra-count `CAN_FOLLOW` pairs, and 2 explicitly rejected same-state transitions (`transition-M021-M021`, `transition-M022-M011`) have been reviewed in `vault/` by Rick (`2026-12-10`) and compiled into `data/bachatlas.rl` and `public/data/graph.json` (`18 nodes, 88 relationships`, verified 599/599 by `npm run verify:store`).
- **Release-ready original song:** `ElevenBachata` (`132.0 BPM`, original track by Rick) has its beat grid, count 1 (`0.000 s`), and Intro / Derecho / Majao sections verified by ear (`labelling.status: approved`, `rights.status: documented`).
- **Beat-synced reference stage:** 11 of the 15 approved moves have 8-beat-aligned reference clips (`public/data/move-clips.json`) whose playback rate and seek position follow the active song's beat grid, with granular per-clip review metadata recorded in the manifest. `M011`, `M015`, `M022`, and `M035` remain honestly unmapped with clean fallback cards.
- **Interactive graph & replacement:** Selecting any middle step reveals alternatives compatible with both neighbors, replaces the move in place (updating both video and audio timeline), highlights the rerouted path in the Relate graph tab, and distinguishes explicitly rejected transitions (with recorded reasons) from unreviewed pairs.
- **Release verification:** `npm run release:check` passes all **11 of 11 gates** (`seed`, `relate-pin`, `vault-provenance`, `review-records`, `media`, `records` via [docs/validation.md](docs/validation.md), `test`, `build`, `feasibility`, `verify-store`, and `outputs-untouched`).

## How it uses Relate

![BachAtlas move graph showing 15 moves and 58 approved transitions. Arrows show which moves can follow each other, and loops mark moves that can repeat.](docs/assets/bachatlas-move-graph.png)

- Mode: single file (`data/bachatlas.rl`) for judges, plus in memory in the browser.
- Why this mode: one committed file that judges can open read-only, with the CLI, the Node client or an agent over MCP. The browser build cannot open `.rl` files, so the page rebuilds the same catalog in memory, with Relate WebAssembly in a dedicated module worker.
- What the graph models: moves, exact partner states, and reviewed `CAN_FOLLOW` pairs.

```text
(:Move {id, title, level_rank, styles, counts, energy_rank, sections, moments,
        lead_cue, follow_cue, prerequisite_notes, reviewed})
(:State {id, title, hold, relative_position, hand_connections, leader_weight_foot,
         follower_weight_foot, leader_facing, follower_facing, distance,
         arm_configuration, reviewed})
(:Move)-[:STARTS_IN]->(:State)
(:Move)-[:ENDS_IN]->(:State)
(:Move)-[:CAN_FOLLOW {id, score, extra_counts, cue, reasons, reviewed, reviewer, reviewed_at}]->(:Move)
```

Both graphs come from one validated catalog:

```text
vault/ (Markdown review records)
  -> npm run build:catalog -> build/catalog.json (validated, content-hashed; not committed)
  -> npm run build:graph   -> public/data/graph.json    browser transport, loaded into in-memory WASM
                           -> data/bachatlas.rl         native single-file store, rebuilt from scratch
                           -> data/store-manifest.json  catalog hash, counts, engine versions
```

`build:graph` deletes the old store and writes a new one each time; it never appends. `npm run verify:store` opens the native store read-only, loads `graph.json` into a fresh WASM instance the way the browser worker does, and compares every node, relationship, property and query-pack result between the two. Both engines are `@relate/relate` and `@relate/relate-wasm` pinned to exactly 1.4.0.

In the browser, Relate decides which moves may follow, which replacements fit between two neighbours, and returns the explanation path. The parameterized Cypher lives in `src/graph/queries.ts`, and the page shows each statement and its parameters next to the connection it explains. Every WASM `execute()` envelope's `error` field is checked; a failed load discards the worker and offers Retry. The TypeScript planner chooses among the rows Relate returns, and an independent validator checks the whole routine before it is shown.

## Setup and run

Prerequisites: Node.js 24.22.2 (pinned in `.nvmrc`; `.npmrc` sets `engine-strict`, so `npm ci` enforces the pinned major version), and Python 3 for the seed audit. No account, API key or backend.

```sh
git clone <this repository's URL> bachatlas
cd bachatlas
nvm install          # or install Node 24.22.2 another way
npm ci
```

Reach a first routine with the synthetic fixture (works before any review):

```sh
npm run dev:fixture
```

Open <http://localhost:5173/>. The page shows the banner "Synthetic fixture data — not reviewed by an instructor". Pick a song, level, start position and length, then press Generate. Select any step to read its Lead/Follow cues and transition bridge, swap it for a compatible alternative, or open **Relate Graph** to see the rerouted path.

Run the app on the committed release data:

```sh
npm run dev
```

Open <http://localhost:5173/>. The app loads the reviewed Relate graph (`15` moves, `3` states, `58` reviewed transitions) and `ElevenBachata` (`132 BPM`, verified by ear), generating an 8-bar Intermediate routine on startup. Select any step to watch the beat-synced reference clip, swap it for a graph-verified alternative, or open the **Relate Graph** tab to inspect the rerouted path and explicitly rejected transitions.

Checks:

```sh
python3 scripts/audit_seed.py --check docs/seed_audit.json   # the seed is unchanged
npm test                                     # Vitest: catalog, queries, planner, validator, UI
npm run test:e2e                             # Playwright browser smoke test on the built site (mobile emulation)
npm run check:media                          # song maps, excerpt hashes, rights records
npm run verify:store                         # native store and browser graph hold the same graph
npm run build                                # type check and static build into dist/
npm run release:check                        # the release gate
```

`npm run test:e2e` drives generate, play, explain and replace in a real browser. It needs Playwright's browsers; see `playwright.config.ts` for the projects it runs. `PLAYWRIGHT_CHROMIUM_CHANNEL=chrome` uses an installed Google Chrome for the Chromium project instead.

`npm run release:check` runs all 11 release gates (passing 11/11 today, with no flags that relax a check) and prints a pass/fail table:

1. `seed`: the seed audit passes and the seed's SHA-256 is unchanged.
2. `relate-pin`: both Relate packages are exactly 1.4.0 in `package.json`, the lockfile and `node_modules`.
3. `vault-provenance`: fields the converter owns (IDs, pair endpoints, `source_extra_counts`, source hashes) are unchanged.
4. `review-records`: the vault compiles, matches the committed outputs, has at least one approved `CAN_FOLLOW`, and every approval names a person and a valid date.
5. `media`: every active song has documented rights and labels approved by ear.
6. `records`: `docs/media-rights.md` and `docs/provenance.md` exist, and `docs/validation.md` holds at least one real trial record.
7. `test`: `npm test`.
8. `build`: `npm run build`.
9. `feasibility`: every level, start position and length the app offers plans and validates over several seeds.
10. `verify-store`: `npm run verify:store`.
11. `outputs-untouched`: committed outputs, seed, vault and song data are byte-for-byte unchanged by the run.

The hosted demo deploys to GitHub Pages from `main` through `.github/workflows/pages.yml`. Its URL will be added here once the repository is public.

### Data pipeline commands

| Command | What it does |
|---|---|
| `node scripts/seed_to_vault.ts` | Converts the candidate catalog into pending vault notes. Writes nothing if the vault already matches, and refuses to overwrite review edits unless `--force`. `--check` reports differences. |
| `npm run build:catalog` | Compiles `vault/` into `build/catalog.json`. Lists every schema, ID, boundary and review error; records whose dependencies are not approved are listed under `review.excluded` with the reason. |
| `npm run build:graph` | Writes `public/data/graph.json`, a fresh `data/bachatlas.rl` and `data/store-manifest.json` from the catalog. |
| `npm run verify:store` | Compares the native store and the browser graph, read-only. |
| `npm run inspect -- --query <name>` | Queries the committed store read-only ([Where the data lives](#where-the-data-lives)). |
| `npm run check:media` | Checks song maps, excerpt hashes and rights records. `-- --release` also requires release-ready songs. |
| `npm run cut:excerpt -- --in <src.mp3> --out <excerpt.mp3> --start <s> --end <s> [--manifest <file>]` | Cuts an MP3 at frame boundaries without re-encoding. |
| `npm run build:fixture` | Regenerates the synthetic fixture `tests/fixtures/browser/graph.json`. `-- --check` fails if it differs. |
| `npm run dev`, then <http://localhost:5173/tools/label.html> | Labelling tool to verify beats, blocks and sections by ear and download a corrected song map. |

### Review workflow

Approval comes from a named person, one record at a time. Never approve records in bulk or with a script, and never mark synthetic or automated checks as review.

1. Open one note in `vault/State/`, `vault/Move/` or `vault/Transition/`. The note body and its `changes_from_seed` entries explain what the candidate catalog proposes.
2. Edit its frontmatter:
   - every approval: `status: approved`, `reviewer: <full name>`, `reviewed_at: <YYYY-MM-DD>`, and `evidence` describing what was checked;
   - a state: confirm or correct its hands, hold, facing, weight-bearing feet and arm configuration;
   - a move: write `lead_cue`, `follow_cue` and, when `prerequisite_codes` is not empty, readable `prerequisite_notes`. A move compiles only when both of its states are approved;
   - a pair: write the `cue` and set `extra_counts: 0` only after verifying the timing. If that differs from `source_extra_counts` (the 11 seed pairs with two extra counts), `evidence` must explain the timing review. Leave `source_extra_counts` as it is.
   - To keep a record out, use `status: rejected` with the reviewer and date, or leave it `pending`.
3. Rebuild and check:

```sh
npm run build:catalog && npm run build:graph && npm run verify:store
npm run inspect -- --query transitions
```

Song labels follow the same rule: open the labelling tool, check every beat and section by ear, and record the labeller's name and date.

## Where the data lives

| Path | Content |
|---|---|
| `data/bachatlas.rl` | Persistent native Relate store, single file, Relate 1.4.0 |
| `data/store-manifest.json` | Catalog hash, counts queried from both engines, engine versions |
| `public/data/graph.json` | Browser transport: load statements, parameters and checks for the in-memory WASM graph |
| `vault/` | Review records, the source of the catalog |
| `public/data/songs/` | Active song map (`eleven-bachata.json`) and song index (`index.json`) |
| `public/audio/` | Audio excerpt (`eleven-bachata-excerpt.mp3`) |

The browser never reads `data/bachatlas.rl`; it reconstructs the same graph in memory from `graph.json` on every load. Routines stay in page memory.

Inspect the store, read-only:

```sh
npm run inspect -- --query transitions   # reviewed connection paths
npm run inspect -- --query moves         # moves with level, counts, styles, boundary states
npm run inspect -- --query states        # exact boundary states
npm run inspect -- --query summary       # counts from the store against the manifest
npm run inspect -- --cypher "MATCH (n) RETURN count(n) AS nodes"
```

`inspect` opens the store with `readOnly: true`, refuses write clauses before they reach the engine, requires the engine plan to be a read, and fails if the file's bytes or its directory listing change. Sample output from the committed store (`58` reviewed transitions):

```text
inspect: data/bachatlas.rl (read-only), Relate 1.4.0, catalog 703cb4278dee17e60a4c08db920df20f10e3cc69ce02f0226dc196bfcbad6213, query transitions
M001 Closed Basic --[On the count-8 tap in closed hold, settle weight smoothly to begin Closed Basic on count 1.; Rick, 2026-12-10]--> S_CLOSED --> M001 Closed Basic
M001 Closed Basic --[From the count-8 tap in closed hold, shift chest connection softly forward to lead Forward-and-Back Basic on count 1.; Rick, 2026-12-10]--> S_CLOSED --> M004 Forward-and-Back Basic
M001 Closed Basic --[From Closed Basic's count-8 tap in closed hold, keep the frame supple and guide the follower into Shadow Entry on count 1.; Rick, 2026-12-10]--> S_CLOSED --> M035 Shadow Entry
```

### Try a live replacement query in Relate

Paste this read-only Cypher query directly into the `relate` CLI (or `npm run inspect -- --cypher "..."`) to find every move that can legally bridge **Close the Frame (`M051`)** and **Open Break (`M052`)** with zero extra counts:

```sh
relate --database data/bachatlas.rl --read-only \
  "MATCH (prev:Move {id: 'M051'})-[t1:CAN_FOLLOW {extra_counts: 0}]->(alt:Move)-[t2:CAN_FOLLOW {extra_counts: 0}]->(next:Move {id: 'M052'}) MATCH (alt)-[:STARTS_IN]->(s:State) RETURN alt.id AS id, alt.title AS alternative, s.title AS hold, t1.cue AS entry_cue, t2.cue AS exit_cue ORDER BY t1.score + t2.score DESC"
```

Returns both reviewed alternatives (`M001` Closed Basic and `M004` Forward-and-Back Basic) with their shared `Closed` hold and both transition cues:

```text
id   | alternative            | hold   | entry_cue                                                                                                                | exit_cue
M001 | Closed Basic           | Closed | Settle comfortably into closed frame on count 8 of Close the Frame and continue directly into Closed Basic on count 1.   | At count 8 of Closed Basic, lighten right-hand back contact to transition seamlessly into Open Break on count 1.
M004 | Forward-and-Back Basic | Closed | From the count-8 tap in closed hold, shift chest connection softly forward to lead Forward-and-Back Basic on count 1.    | Release excess upper-back pressure on count 8 in closed hold to transition smoothly into Open Break on count 1.
```

## Use it from your agent

Your coding agent can query the same store over MCP. This is documentation only; the app has no agent or LLM features.

The `relate` CLI is a separate signed binary, not part of the npm packages, and `npx relate` runs an unrelated npm package with that name. Install the CLI from [relatedb.ai](https://relatedb.ai/docs/get-started/install/):

```sh
curl -sSfL https://relatedb.ai/install.sh | bash   # verifies the release signature and SHA-256; installs to ~/.local/bin
relate --version                                   # tested with: Relate v1.4.0
relate skill install                               # optional: the relate skill for detected agents (or --agent <name>)
```

`install.sh` installs the latest release; this section was tested with v1.4.0, the version that wrote the store. A read-only open never writes, checkpoints or migrates the store.

Start the MCP server on stdio from the repository root:

```sh
relate serve --mcp stdio --database data/bachatlas.rl --read-only
```

Read-only, the server lists two tools, `read_cypher` and `get_schema`. There is no `write_cypher`, and `read_cypher` rejects writes. Check it from a shell:

```sh
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"shell","version":"0"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"read_cypher","arguments":{"statement":"MATCH (n) RETURN count(n) AS nodes"}}}' \
  '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"read_cypher","arguments":{"statement":"CREATE (:Move {id: \"X\"})"}}}' \
  | relate serve --mcp stdio --database data/bachatlas.rl --read-only 2>/dev/null
```

The `initialize` reply names `relate-mcp` 1.4.0, the count returns `{"nodes":18}` (`3` states and `15` moves), and the `CREATE` comes back with `"isError":true` and "Only MATCH queries are allowed for read-query".

Host configuration. Claude Code starts servers in the project folder, so `.mcp.json` at the repository root can use the relative path:

```json
{
  "mcpServers": {
    "bachatlas": {
      "command": "relate",
      "args": ["serve", "--mcp", "stdio", "--database", "./data/bachatlas.rl", "--read-only"]
    }
  }
}
```

Other hosts with an `mcpServers` file (Kiro's `.kiro/settings/mcp.json`, Claude Desktop, Cursor) may start the server elsewhere, so use the absolute path to the store, and the absolute path to `relate` if the host's `PATH` lacks `~/.local/bin`:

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

An `AGENTS.md` block for the repository:

```markdown
## BachAtlas graph (relate)

- Store: `data/bachatlas.rl`, a single-file Relate 1.4.0 store. Never write to it; `npm run build:graph` regenerates it from `vault/`.
- Query: `relate --database data/bachatlas.rl --read-only --mode envelope "MATCH (a:Move)-[t:CAN_FOLLOW]->(b:Move) RETURN a.id, t.cue, b.id LIMIT 25"`
- MCP, read-only: `relate serve --mcp stdio --database data/bachatlas.rl --read-only`
- Without the CLI: `npm run inspect -- --query transitions`
- A move may follow another only through an approved `CAN_FOLLOW` pair. Matching states alone never permit a pair.
- Install the CLI: `curl -sSfL https://relatedb.ai/install.sh | bash`; skill: `relate skill install`. Docs: https://relatedb.ai/docs/llms.txt
```

## Repository layout

```text
vault/                     Move, State and Transition review records (Markdown + YAML frontmatter)
scripts/                   seed_to_vault, build_catalog, build_graph, verify_store, inspect,
                           check_media, cut_excerpt, build_browser_fixture, release_check,
                           sync_relate, audit_seed.py
data/bachatlas.rl          Persistent native Relate store
data/store-manifest.json   Catalog hash, counts, engine versions
public/data/graph.json     Browser graph transport
public/data/songs/         Song maps (index.json plus one map per excerpt)
public/audio/              Audio excerpt (eleven-bachata-excerpt.mp3)
public/relate/             Relate WASM files, copied from the pinned package on dev and build (not committed)
media/excerpts/            Cut manifests; media/source/ holds full recordings and is not committed
src/catalog/               Shared zod schemas
src/graph/                 Worker, engine adapter, envelope checks, parameterized query pack
src/planner/               Planner, replacement, independent validator
src/ui/                    Setup, timeline, move details, explanation, replacement
tools/                     Song-map labelling tool (tools/label.html)
tests/                     Vitest suites and fixtures, including the same-state extra-count failure fixture
e2e/                       Playwright browser smoke test
docs/                      provenance.md, media-rights.md, validation.md, seed_audit.json, submission_checklist.md
bachata_knowledge_base.example.json      Historical seed, kept unchanged
bachata_knowledge_base.candidates.json   Synthetic candidate catalog, review input only
```

## Provenance and licences

> **Release note added on 12 December 2026**
>
> I recorded and own all the dance footage in BachAtlas. I reviewed all 15 moves and approved the 58 transitions in the app.
>
> See [how I built the catalog and used AI](docs/provenance.md), [media rights](docs/media-rights.md), and [practice and test results](docs/validation.md).

- **Audio:** recorded in [docs/media-rights.md](docs/media-rights.md). Full source recording is not committed.
  - "ElevenBachata", original track by Rick (`132.0 BPM`), excerpt `0:00.000` to `1:17.208` cut at MP3 frame boundaries without re-encoding (`labelling.status: approved`, `rights.status: documented`).
- **Dependencies:** `@relate/relate` and `@relate/relate-wasm` 1.4.0 (Apache-2.0), Preact, zod, Vite, Vitest, Playwright and others pinned in `package.json` and `package-lock.json`.
- **Licence:** Apache-2.0 ([LICENSE](LICENSE)).
- **Eligibility:** the formal rules say pre-existing projects are not accepted and permit disclosed reuse. The reuse is disclosed in `docs/provenance.md`; the organizer question in the plan is still open. Submission deadline: Friday 11 December 2026, 18:00 PST.
