---
id: S_OPEN_SINGLE
title: Open, one hand
description: Partners face each other, connected only by the leader's left and the follower's right hand.
hold: single_hand
relative_position: facing_each_other
hand_connections:
  - leader_left_to_follower_right
leader_weight_foot: right
follower_weight_foot: left
leader_facing: down_slot
follower_facing: up_slot
distance: medium
arm_configuration: one_arm_forward
changes_from_seed:
  - kind: state
    status: pending_review
    state: S_OPEN_SINGLE
    fields:
      arm_configuration:
        source: null
        proposed: one_arm_forward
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

# S_OPEN_SINGLE: Open, one hand

Partners face each other, connected only by the leader's left and the follower's right hand.

Pending review. Converted from the candidate catalog; nothing here is approved. The frontmatter is the record; this text is context only.

Check hands, arm configuration, facing and weight-bearing foot (plan §12). Record a reviewer, date and evidence for a decision.
