---
id: transition-M014-M030
from_move_id: M014
to_move_id: M030
source_extra_counts: 2
extra_counts: 2
score: 0.89
reasons:
  - state_match
  - phrase_safe
  - energy_release
changes_from_seed:
  - kind: extra_counts
    status: pending_review
    from: M014
    to: M030
    source_extra_counts: 2
    proposed_extra_counts: 0
    reason: Cross-Hand Change performs the hand or position change inside its own 8 counts, so the seed counted it twice.
  - kind: reasons
    status: pending_review
    from: M014
    to: M030
    source:
      - hand_change
      - phrase_safe
    proposed:
      - state_match
      - phrase_safe
      - energy_release
    reason: Recomputed from the data under the candidate reason-code definitions.
source:
  seed_version: 0.1.0
  seed_sha256: 90d2f644d84cb296f7904186ba9ee43f1f317c94230e3ac7db8f8176d22d8d34
  candidates_version: 0.3.1
  candidates_sha256: b657c902c1d7faf45bf92b4fa0e2d78c346b2eb3bd382e122a4eec647e318782
  in_seed: true
status: pending
reviewer: null
reviewed_at: null
evidence: null
cue: null
---

# M014 Follower Left Turn to M030 Cross-Hand Change

[[M014]] ends in [[S_OPEN_TWO]]. [[M030]] starts in [[S_OPEN_TWO]].

The seed counts 2 extra counts for this pair, so `extra_counts` starts at 2 and the pair cannot be approved as is. Any proposed correction is in `changes_from_seed`. Change `extra_counts` only after verifying the timing and boundary states, and record the evidence (plan §6.2).

Pending review. Converted from the candidate catalog; nothing here is approved. The frontmatter is the record; this text is context only.

Matching states do not permit this pair by themselves. Approval needs `extra_counts: 0`, a `cue`, and a reviewer, date and evidence.
