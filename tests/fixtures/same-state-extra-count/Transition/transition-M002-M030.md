---
id: transition-M002-M030
from_move_id: M002
to_move_id: M030
source_extra_counts: 2
extra_counts: 2
score: 0.89
reasons:
  - state_match
  - phrase_safe
changes_from_seed:
  - kind: extra_counts
    status: pending_review
    from: M002
    to: M030
    source_extra_counts: 2
    proposed_extra_counts: 0
    reason: Cross-Hand Change performs the hand or position change inside its own 8 counts, so the seed counted it twice.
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

# Recorded fixture: M002 Open Basic to M030 Cross-Hand Change

The seed pair costs 2 extra counts although both boundaries are `S_OPEN_TWO`. Synthetic test data; see the fixture README.
