# BachAtlas submission checklist

This checklist tracks evidence to collect while implementing the [MVP plan](../bachata_graph_coach.md). An unchecked item is unfinished. The seed audit is a mechanical check, not an approval of the dance content.

## Establish eligibility and provenance

- [ ] Confirm participant age, location, affiliations, and team size against the [official rules](https://relate.devpost.com/rules).
- [ ] Verify Devpost registration before submitting.
- [ ] Record when the new BachAtlas application started and which work occurred during the contest.
- [ ] Disclose the historical seed's ChoreoGraph Director origin and any other reused assets in `docs/provenance.md`.
- [ ] Resolve the new-project requirement with the organizers if the entry continues the earlier product.
- [ ] List significant AI assistance and third-party dependencies accurately.
- [ ] Include the project licence, dependency notices, audio rights, and performer permissions.

## Verify the complete MVP

- [ ] Review every released move, exact state, and move pair. Record who reviewed each item and when.
- [ ] Keep unresolved extra-count transitions outside the runtime graph.
- [ ] Generate a complete routine for every advertised level, start state, and length.
- [ ] Reject unapproved pairs even when their boundary states match.
- [ ] Play the rights-cleared excerpt with a synchronized timeline.
- [ ] Show the actual graph path, transition cue, query, and parameters for a selected connection.
- [ ] Replace a move while preserving both neighbors, duration, and routine boundaries.
- [ ] Explain impossible requests without weakening constraints.
- [ ] Verify the deployed app on a phone and desktop.
- [ ] Record actual dancer and teacher observations in `docs/validation.md`.

## Make the Relate integration reproducible

- [ ] Commit `data/bachatlas.rl`, its manifest, browser data, the song map, and licensed audio.
- [ ] Verify native and WASM graph contents and query results against the same catalog.
- [x] Document both modes: native single-file store for inspection and in-memory WASM graph in the browser. (README "How it uses Relate", 30 Nov 2026.)
- [ ] Test the README from a fresh clone using the pinned dependencies.
  - 30 Nov 2026: Kiro followed the README in a temporary clone (`npm ci`, `npm test`, `npm run build`, `npm run inspect`, the MCP command, `npm run dev:fixture` to a synthetic routine in headless Chrome). Another person still has to reach a first routine from the README (plan §16, task 22).
- [x] Verify the documented store-inspection command. (`npm run inspect -- --query transitions|moves|states|summary` and `relate serve --mcp stdio --database data/bachatlas.rl --read-only` with relate CLI 1.4.0, store bytes unchanged, 30 Nov 2026.)
- [ ] Keep the core workflow usable without accounts or API keys.
- [ ] Run the required catalog, query, planner, replacement, audio, and browser checks.

## Prepare and submit the entry

- [ ] Publish the application repository and add the required GitHub topic `relate`.
- [ ] Add the recommended topic `relate-neo4j-hackathon`.
- [ ] Confirm that the hosted demo and repository open without a login.
- [ ] Describe the user problem, which relationships matter, and why Relate supports the workflow.
- [ ] Provide a 90 to 120 second video using actual application behavior and rights-cleared media.
- [ ] Show the recorded generated sequence being danced and preserve its reproducible inputs.
- [ ] Name the Relate capabilities, third-party tools, and AI tools used in the entry.
- [ ] Recheck the [submission checklist](https://relate.devpost.com/#requirements) and formal rules for changes.
- [ ] Submit by Friday 11 December 2026 at 21:00 CET. The official deadline is Saturday 12 December at 03:00 CET.
- [ ] Verify Devpost's submission confirmation and save the entry URL.
- [ ] Keep the repository public with its required topic through judging and the winner announcement.
