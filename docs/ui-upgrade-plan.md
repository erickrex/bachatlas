# BachAtlas UI & Experience Upgrade Plan

> **Goal:** Turn BachAtlas from a metadata-heavy graph debugger into an immediately useful, music-synced **Bachata Follow-Along Choreography Player** backed by an **Interactive Relate Graph Map** — without breaking any existing Relate parity, validator, accessibility, or unit/E2E test contracts.

---

## 1. Problem Statement (Why the Current UI Feels Underwhelming)

Today, the backend engineering is strong (native `data/bachatlas.rl` + in-memory `@relate/relate-wasm` parity, parameterized Cypher queries, independent validator, 38 imported `bachata_buddy` video clips, and the original 132 BPM `ElevenBachata` track), but the UI hides that value:

1. **Metadata overload:** Selecting a move renders ~15 fields (`Move ID`, duplicated `Counts`, `Level`, `Energy`, `Lead cue`, `Follow cue`, `Prerequisites`, abstract top-down circles, and repeated Cypher toggles) before the user sees or feels a dance sequence.
2. **Audio and video are disconnected:** Pressing **Play** advances a highlight over 4 text boxes while the move's `<video>` sits static and muted further down the page. You cannot *watch* the generated routine flow to the music.
3. **The graph is invisible:** For a **Relate by Neo4j Hackathon** entry, judges never see the actual connected graph of partner states (`Closed`, `Open`, `Shadow`) and approved vs. blocked `CAN_FOLLOW` transitions unless they expand raw Cypher strings.
4. **Plain default first impression:** The default setup picks `Beginner`, `S_CLOSED`, `4 blocks` (`Closed Basic → Open Break → Open Basic → Close the Frame`), where 2 of the 4 steps (`M051`, `M052`) currently lack video clips and no turns/Cross-Body Lead/Shadow transitions appear.

---

## 2. Target User Experience

When a user (or hackathon judge) opens BachAtlas and clicks **Generate** (or loads the page):

1. **Top Hero — Live Follow-Along Choreography Stage:**
   - Plays `ElevenBachata` while **automatically switching the main video clip on every 8-count** to match the active move in the routine.
   - Displays a bold, dance-floor-readable **8-count beat strip** (`1 2 3 4 · 5 6 7 8`) synced to `audio.currentTime`.
   - Shows the current move title + one-line lead/follow cue.
   - On **counts 5–8**, surfaces an **"Up Next" callout** with the next move and the reviewed Relate `CAN_FOLLOW` transition cue — mirroring how a real instructor calls combos right before beat 1.
   - Provides quick transport controls (Play/Pause, Loop current step, Scrub bar, Swap current move).
2. **Compact 8-Count Routine Strip (Timeline):**
   - Clean horizontal routine timeline right under the video stage; clicking any move jumps audio + video directly to count 1 of that step.
3. **Interactive Relate Graph View:**
   - Visualizes the compiled Relate graph (3 state clusters: `Closed`, `Open`, `Shadow`, and the 15 approved moves).
   - Highlights the active routine's traversal path (`1 → 2 → 3 → …`) and pulses the currently playing node/edge in real time.
   - Includes a **"Show blocked same-state transitions"** toggle that renders rejected pairs (`Cross-Body Lead ↛ Cross-Body Lead`, `Cross-Body Inside Turn ↛ Leader Right Turn`) as dashed red edges — visually proving the core Relate thesis (*matching states are necessary, never sufficient*).
   - Clicking a node in the active routine seeks playback to that step.
4. **De-cluttered Technical Inspector & Step Swap:**
   - Removes duplicated fields (`Counts` shown once).
   - Keeps **Swap Move** (`ReplacePanel`), **Lead/Follow Cues**, **Entry/Exit Position Diagrams**, and **Relate Cypher Trace** cleanly organized in a compact two-column / collapsible inspector below the stage so dancers stay focused on dancing while judges can inspect every Cypher query and parameter with one click.

---

## 3. Detailed Implementation Plan

### Phase 1 — 100% Video Coverage & Stronger Default Routine
- **Complete clip coverage for the 15 approved moves:**
  - Map the 2 remaining bridge moves in `public/data/move-clips.json` (and copy from `bachata_buddy/data/Bachata_steps/`):
    - `M051` (*Close the Frame*) → e.g. `basic/slow_basic.mp4` (or `basic/sensual_basic2.mp4`)
    - `M052` (*Open Break*) → e.g. `basic/front_step.mp4` (or `basic/energetic_basic2.mp4`)
  - Result: **15/15 (100%)** of approved moves in `data/bachatlas.rl` have real `.mp4` clips, so playback never hits a blank video frame.
  - Update `docs/provenance.md` to record the 2 added clips (40 total).
- **Richer default setup selection (`src/ui/choices.ts` & `src/ui/App.tsx`):**
  - Keep `reconcile(choices, wanted)` behavior 100% deterministic and backwards-compatible for existing tests.
  - Add a `defaultSelection(choices)` helper (used only when the URL hash specifies no `level`/`start`/`blocks`) that prefers `Intermediate` (`max_level: 1`), `S_OPEN_TWO` (or `S_CLOSED`), and `8 blocks` whenever supported — falling back cleanly to `reconcile(choices)` otherwise.
  - Result: Clicking **Generate** immediately produces a dynamic 8-block combo featuring turns, Cross-Body Lead, and Shadow transitions.

### Phase 2 — Live Synced Choreography Stage (`src/ui/ChoreographyStage.tsx`)
- **Create `src/ui/ChoreographyStage.tsx`:**
  - Props: `routine`, `song`, `position` (active `step`, `block`, `count`), `playback` (`playing`, `play`, `pause`, `seek`), `moveTitle`, `stateTitle`, `moveClip`, `activeCue` (lead/follow cue + outgoing transition cue from the graph), and optional `loopStep` toggle.
  - **Video-to-audio sync behavior:**
    - Renders a prominent `<video>` stage (`muted`, `playsInline`, `loop`, `preload="auto"`) for the active `step.move_id`.
    - When `playback.playing` is `true`, automatically calls `video.play()` and resets `video.currentTime = 0` whenever `step.index` changes so each move clip restarts crisply on beat 1.
    - When `playback.playing` is `false`, pauses the stage video (while still letting the user manually play/scrub the clip if they want to study it).
    - Preloads the *next* step's video URL via a hidden `<link rel="preload" as="video">` or offscreen `<video preload="auto">` element so clip transitions on beat 1 are instant with zero black flash.
    - Graceful fallback card (showing Entry → Exit state + lead/follow cue) if a routine uses synthetic fixture moves without clips (`npm run dev:fixture` & E2E tests).
  - **Live 8-Count Beat Strip:**
    - 8 pills (`1 2 3 4` | `5 6 7 8`) where pill `position.count` lights up in real time (`aria-hidden` visual indicator complementing the accessible `.readout`).
  - **"Up Next" Instructor Callout (Counts 5–8):**
    - When `step.index + 1 < routine.steps.length`, displays the upcoming move name (`Up next: Follower Right Turn`) and its reviewed `CAN_FOLLOW` transition cue; visually emphasizes it during counts 5–8 so dancers can anticipate the lead before beat 1.
  - **Loop Current Step Toggle:**
    - Optional `Loop step` button so a dancer can repeat just the current 8-count move over the music until they nail it (clamping playback or seeking back to `blockStart(song, step.start_block)` when the step's end block is crossed).
- **Pre-fetch step cues (`src/ui/routineCues.ts` or inside `RoutineView.tsx`):**
  - When a routine is generated, run a lightweight batch of existing `move-detail` / `explanation` queries (or read cues from `bundle.facts` + keep graph queries for inspection) so the Stage's "Up Next" transition cue is available instantaneously on beat 5 without waiting for a step click.

### Phase 3 — Interactive Relate Graph View (`src/ui/RoutineGraphView.tsx`)
- **Create `src/ui/RoutineGraphView.tsx`:**
  - Pure, zero-dependency SVG graph component (keeps bundle tiny, crisp at any resolution, fully keyboard-accessible).
  - **Layout:** Three clear visual zones/clusters for the 3 reviewed states (`Closed`, `Open, two hands`, `Shadow`), positioning each state's moves cleanly in an orbital/grid arrangement with bridge moves (`Close the Frame`, `Open Break`, `Shadow Entry`, `Shadow Exit`) placed along the corridors between clusters.
  - **Visual encoding:**
    - Background edges: subtle light-gray directed arrows for all 58 approved `CAN_FOLLOW` edges.
    - **Active routine path:** thick accented curved arrows with numbered step badges (`1`, `2`, `3`, …) tracing the generated routine across states.
    - **Active playing node & outgoing edge:** highlighted ring + pulse synchronized with `position.step`.
    - **Toggle: "Show blocked same-state pairs":** draws rejected same-state edges (`M021 ↛ M021`, `M022 ↛ M011`) as dashed red arrows with an inline legend explaining *"Same state (`Open, two hands`), blocked by instructor — Relate never falls back to state matching alone."*
  - **Interaction:**
    - Clicking any node in the current routine jumps the timeline & video stage to that step.
    - Hovering/focusing any node or edge shows its move title, state, and cue summary.
- **Data source:**
  - Uses the already-loaded `bundle.facts` + `bundle.states` (and optional list of rejected pairs or queried edges from Relate WASM) so zero schema changes are needed.

### Phase 4 — Clean Visual Hierarchy & CSS Polish (`src/ui/RoutineView.tsx`, `StepDetail.tsx`, `MovePanel.tsx`, `app.css`)
- **Layout restructure (Desktop + Mobile responsive):**
  - **Compact Setup Bar:** Keep song picker + level/start/length/Generate sleek and scannable; collapse the numeric `Seed` input behind an inline "Advanced / Seed" disclosure or compact inline control while keeping `<label for="seed">` intact for E2E tests.
  - **Hero Section (RoutineView):**
    1. `ChoreographyStage` (video + 8-count strip + Up Next cue + audio Play/Pause/Scrub inside `.player` so all existing selectors remain valid).
    2. `TimelineView` (compact 8-count blocks directly beneath the stage).
    3. `RoutineGraphView` (visual Relate graph map showing the live path).
  - **De-duplicated Step Inspector (`StepDetail` + `MovePanel` + `Explanation` + `ReplacePanel`):**
    - Remove redundant `Counts` / `Move ID` clutter from the top summary; present **Lead Cue**, **Follow Cue**, and **Swap Move** prominently side-by-side.
    - Tuck **Entry & Exit Position Diagrams** and **Relate Cypher Queries** into clean bordered cards/disclosures so the default viewport feels like a polished dance app while keeping every Cypher trace 1 click away for judges.
    - Remove the duplicate `<video>` inside `MovePanel` when `ChoreographyStage` is already playing the active step's clip (or keep it only as a fallback when `MovePanel` is rendered standalone in tests).
- **Visual design (`src/ui/app.css`):**
  - Upgrade typography, spacing, dark cinema framing for the video stage, high-contrast beat pills (WCAG AA compliant for `@axe-core/playwright`), and clean two-column desktop grid (`>= 56rem`) while preserving single-column mobile usability.

---

## 4. Compatibility & Contract Preservation

To avoid breaking any of the **563 Vitest tests**, **Playwright E2E (`smoke.spec.ts`, `a11y.spec.ts`)**, or **`release:check`**:

| Contract | How we preserve it |
|---|---|
| **Relate native/WASM parity (`verify:store`)** | Zero changes to `vault/` schemas, `build_catalog.ts`, `build_graph.ts`, `data/bachatlas.rl`, or `src/graph/queries.ts`. |
| **Playwright `smoke.spec.ts` selectors** | Keep `.player .readout` (`data-block`, `data-count`), `.player audio`, `Play the routine excerpt` / `Pause` button labels, `.timeline .step` (`data-move`, `data-step`, `data-blocks`, `aria-pressed`), `.timeline .block` (`data-block`, `aria-current`), `.detail` (`data-step`, `#detail-heading`), `.detail .connection-view[data-direction]`, and `.replace` intact. |
| **Accessibility (`a11y.spec.ts`)** | Verify WCAG AA color contrast on dark stage / beat pills / SVG graph labels, proper `<button>` semantics, `aria-label`s on SVG graph controls, and valid heading hierarchy (`h1 → h2 → h3`). |
| **Independent Validator** | Every generated and replaced routine still passes `validateRoutine` before rendering; nothing is relaxed. |

---

## 5. Files to Add / Modify

| Action | File | Purpose |
|---|---|---|
| **Add** | `src/ui/ChoreographyStage.tsx` | Synced routine video player, 8-count beat strip, "Up Next" transition callout, Loop step toggle |
| **Add** | `src/ui/RoutineGraphView.tsx` | Interactive SVG visualization of the Relate move/state graph, active path highlight, and blocked-edge toggle |
| **Add** | `src/ui/stage.test.tsx` | Unit/component tests for `ChoreographyStage` (step switching, beat counter, Up Next cue, fallback without video) and `RoutineGraphView` |
| **Edit** | `src/ui/choices.ts` & `src/ui/App.tsx` | Add `defaultSelection` preferring 8-block Intermediate showcase when supported; pass `states` + rejected-edge metadata to `RoutineView` |
| **Edit** | `src/ui/RoutineView.tsx` | Integrate `ChoreographyStage` (hero) + `TimelineView` + `RoutineGraphView` + streamlined `StepDetail` |
| **Edit** | `src/ui/StepDetail.tsx` & `src/ui/MovePanel.tsx` | De-duplicate metadata, tighten layout, avoid duplicate video when shown in hero stage |
| **Edit** | `src/ui/app.css` | Hero stage styling, 8-count beat pills, SVG graph styling, responsive two-column inspector, WCAG AA contrast |
| **Edit** | `public/data/move-clips.json`, `public/videos/`, `docs/provenance.md` | Add clips for `M051` and `M052` so 15/15 approved moves have video |

---

## 6. Verification Checklist (After Implementation)

1. `npm test` — all Vitest suites pass (including new `stage.test.tsx`).
2. `npm run build` — `tsc --noEmit` and Vite production bundle succeed cleanly.
3. `npm run verify:store` — native `.rl` and WASM parity unchanged (`599/599` cases).
4. `npm run test:e2e` — Playwright `smoke.spec.ts` and `a11y.spec.ts` pass with zero accessibility violations.
5. **Live browser visual check (`http://localhost:5173/`):**
   - Click **Generate** on `ElevenBachata` → confirm 8-block Intermediate combo loads immediately.
   - Click **Play** → confirm video auto-switches on every 8-count, beat pills advance `1..8`, "Up Next" cue appears on counts 5–8, and active node highlights in the Relate Graph View.
   - Toggle **"Show blocked same-state pairs"** → confirm rejected edges (`M021 ↛ M021`, `M022 ↛ M011`) appear clearly.
   - Click **Swap Move** on a step → confirm replacement updates the video stage, timeline, and highlighted graph path live.

---

## 7. Remaining Hackathon Release Steps (Separate from UI Upgrade)

After the UI upgrade is live and verified:
1. Approve `ElevenBachata` beat/section labels by ear via `http://localhost:5173/tools/label.html` (and drop unverified `bubalu` + unlabelled tracks from the release index if not needed) so `check:media --release` and `feasibility` pass.
2. Record one real trial session in `docs/validation.md` so `npm run release:check` passes **11/11**.
3. Add a `LICENSE`, commit and push to a public GitHub repo tagged `relate`, deploy GitHub Pages, and record the 90–120s demo video.
