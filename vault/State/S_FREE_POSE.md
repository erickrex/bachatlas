---
id: S_FREE_POSE
title: Final pose
description: End of the routine. No move starts here.
hold: none
relative_position: offset_same_direction
hand_connections:
  - no_hand_connection
leader_weight_foot: split
follower_weight_foot: split
leader_facing: diagonal
follower_facing: diagonal
distance: medium
arm_configuration: free
terminal: true
changes_from_seed:
  - kind: state
    status: pending_review
    state: S_FREE_POSE
    fields:
      arm_configuration:
        source: null
        proposed: free
      hold:
        source: transitioning
        proposed: none
      terminal:
        source: null
        proposed: true
    reason: Hold changed from transitioning to none because no move starts here; arm configuration added.
  - kind: new_field
    status: pending_review
    scope: all canonical_states
    field:
      - name
      - description
    reason: Readable labels for review and the UI. All text is synthetic.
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
---

# S_FREE_POSE: Final pose

End of the routine. No move starts here.

Pending review. Converted from the candidate catalog; nothing here is approved. The frontmatter is the record; this text is context only.

Check hands, arm configuration, facing and weight-bearing foot (plan §12). Record a reviewer, date and evidence for a decision.
