---
id: S_SIDE_BY_SIDE
title: Side by side
description: Partners stand next to each other facing the same way, inside hands joined.
hold: side_by_side
relative_position: side_by_side
hand_connections:
  - leader_left_to_follower_right
leader_weight_foot: right
follower_weight_foot: left
leader_facing: down_slot
follower_facing: down_slot
distance: medium
arm_configuration: inside_arms_joined
changes_from_seed:
  - kind: state
    status: pending_review
    state: S_SIDE_BY_SIDE
    fields:
      arm_configuration:
        source: null
        proposed: inside_arms_joined
    reason: Arm configuration added.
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

# S_SIDE_BY_SIDE: Side by side

Partners stand next to each other facing the same way, inside hands joined.

Pending review. Converted from the candidate catalog; nothing here is approved. The frontmatter is the record; this text is context only.

Check hands, arm configuration, facing and weight-bearing foot (plan §12). Record a reviewer, date and evidence for a decision.
