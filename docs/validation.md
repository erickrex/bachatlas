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

No records yet.
