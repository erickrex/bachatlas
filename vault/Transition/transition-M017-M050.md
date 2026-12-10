---
id: transition-M017-M050
from_move_id: M017
to_move_id: M050
source_extra_counts: 2
extra_counts: 2
score: 0.84
reasons:
  - state_match
  - energy_release
  - terminal
changes_from_seed:
  - kind: extra_counts
    status: pending_review
    from: M017
    to: M050
    source_extra_counts: 2
    proposed_extra_counts: 0
    reason: Closing Pose performs the hand or position change inside its own 8 counts, so the seed counted it twice.
  - kind: reasons
    status: pending_review
    from: M017
    to: M050
    source:
      - position_change
      - terminal
    proposed:
      - state_match
      - energy_release
      - terminal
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

# M017 Follower Double Right Turn to M050 Closing Pose

[[M017]] ends in [[S_OPEN_TWO]]. [[M050]] starts in [[S_OPEN_TWO]].

The seed counts 2 extra counts for this pair, so `extra_counts` starts at 2 and the pair cannot be approved as is. Any proposed correction is in `changes_from_seed`. Change `extra_counts` only after verifying the timing and boundary states, and record the evidence (plan §6.2).

Pending review. Converted from the candidate catalog; nothing here is approved. The frontmatter is the record; this text is context only.

Matching states do not permit this pair by themselves. Approval needs `extra_counts: 0`, a `cue`, and a reviewer, date and evidence.
