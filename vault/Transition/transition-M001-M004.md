---
id: transition-M001-M004
from_move_id: M001
to_move_id: M004
source_extra_counts: 0
extra_counts: 0
score: 0.97
reasons:
  - state_match
  - phrase_safe
changes_from_seed:
  - kind: reasons
    status: pending_review
    from: M001
    to: M004
    source:
      - state_match
      - phrase_safe
      - camera_continuity
    proposed:
      - state_match
      - phrase_safe
    reason: Recomputed from the data under the candidate reason-code definitions.
source:
  seed_version: 0.1.0
  seed_sha256: 90d2f644d84cb296f7904186ba9ee43f1f317c94230e3ac7db8f8176d22d8d34
  candidates_version: 0.3.1
  candidates_sha256: b657c902c1d7faf45bf92b4fa0e2d78c346b2eb3bd382e122a4eec647e318782
  in_seed: true
status: approved
reviewer: "Rick"
reviewed_at: 2026-12-10
evidence: "Reviewed as bachata expert"
cue: "From the count-8 tap in closed hold, shift chest connection softly forward to lead Forward-and-Back Basic on count 1."
---

# M001 Closed Basic to M004 Forward-and-Back Basic

[[M001]] ends in [[S_CLOSED]]. [[M004]] starts in [[S_CLOSED]].

Pending review. Converted from the candidate catalog; nothing here is approved. The frontmatter is the record; this text is context only.

Matching states do not permit this pair by themselves. Approval needs `extra_counts: 0`, a `cue`, and a reviewer, date and evidence.
