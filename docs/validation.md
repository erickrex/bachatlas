# BachAtlas validation records

Actual user observations and technical checks (plan §2, §12, §15; R10.4). Record only what happened. Do not add testimonials, outcome percentages or preparation-time savings unless a real comparison was recorded.

## How to add a record

Add one `###` section per session under "Records" below. `npm run release:check` reads this file and fails until it holds at least one complete record, and at least one of them is a trial with a teacher or dancers. Every record under "Records" must be complete:

- The heading starts with the session date as `YYYY-MM-DD`, then a short title. The date is not before 2026-11-29 and not in the future.
- `- Kind:` is `trial` (a teacher or dancers tried the workflow) or `technical` (for example the phone and desktop check of the deployed app).
- `- Observer:` names the person who recorded the session. A tool or a placeholder name does not count.
- `- What was tried:` and `- Observations:` are not empty.

Other fields are optional for the check but expected for a trial: participants (with their consent to be named, otherwise a role such as "teacher"), the routine's request, seed and catalog hash, what they could perform, what needed correction, whether the explanation helped, and any catalog changes that followed.

The check ignores fenced code blocks and HTML comments, so this example is not a record:

```markdown
### YYYY-MM-DD: Short title
- Kind: trial
- Observer: Full name of the person recording
- Participants: Who took part, or their roles
- What was tried: Song, level, start state, length, seed, catalog hash
- Observations: What they could perform and what happened
- Corrections: What needed correcting in the routine or catalog
- Explanation helped: Their own words, if they said
```

## Records

### 2026-12-11: Instructor trial on ElevenBachata (4-bar Beginner + swap & 8-bar Intermediate)
- Kind: trial
- Observer: Rick
- Participants: Rick (bachata instructor and dancer)
- What was tried: Reviewed the generated 4-bar Beginner routine on `ElevenBachata` (`song=eleven-bachata`, `level=0`, `start=S_OPEN_TWO`, `blocks=4`, `seed=1429128013`, catalog `19c003d32486...`: Open Basic → Close the Frame → Closed Basic → Open Break), tested in-place replacement of Step 3 (Closed Basic → Forward-and-Back Basic), and inspected the default 8-bar Intermediate routine.
- Observations: Verified `ElevenBachata` count 1 (`0.000 s`), `132.0 BPM` tempo, and Intro/Derecho/Majao sections by ear. On the first pass, `Close the Frame` (`M051`) and `Open Break` (`M052`) lacked video clips, swapping Step 3 did not refresh the active `<video>` clip, and several imported clips showed prep basics or mismatched holds. Also found the `Positions & Queries` tab and dense graph background arrows unhelpful for dancers planning a routine.
- Corrections: Visually audited all 15 approved moves against the source footage, remapped 13 moves to exact beat-aligned 8-beat windows (including real hold-change clips for `M051` and `M052`), removed mismatched clips for `M011` and `M022`, fixed in-place `<video>` swap reload and playback window clamping, eliminated the `Positions & Queries` tab, and simplified the `Relate Graph` view. Re-verified that all 4 steps and the Step 3 swap play cleanly on beat.
- Explanation helped: Short Lead/Follow cues, plain-English transition cues, and the highlighted green replacement path on the simplified Relate Graph clearly showed why the swap works with both neighboring moves without needing a separate Positions & Queries tab.

### 2026-12-11: Post-audit cue & clip verification on rebuilt catalog `703cb4278dee`
- Kind: technical
- Observer: Rick
- What was tried: Audited all mapped dance clips against `vault/Move/` and `vault/State/` records, aligned `M013`, `M014`, and `M051` instructional cues to the non-mirrored recordings, re-windowed `M036` to `6.666–10.769 s`, unmapped `M015` and `M035`, deduplicated `M014`/`M051` footage, rebuilt `data/bachatlas.rl` + `public/data/graph.json` (catalog `703cb4278dee17e60a4c08db920df20f10e3cc69ce02f0226dc196bfcbad6213`), and ran `npm run release:check` + Playwright `npm run test:e2e`.
- Observations: All 11/11 release gates passed (`599/599` native vs. WASM parity, `75/75` feasible routines) and Playwright smoke + axe accessibility tests passed across Chromium (Pixel 7) and WebKit (iPhone 15).
