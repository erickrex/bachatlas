---
id: S_CROSS_HAND
title: Cross-hand
description: Partners face each other with crossed hands, right hands on top.
hold: cross_hand
relative_position: facing_each_other
hand_connections:
  - leader_right_to_follower_right_on_top
  - leader_left_to_follower_left_below
leader_weight_foot: right
follower_weight_foot: left
leader_facing: down_slot
follower_facing: up_slot
distance: medium
arm_configuration: arms_crossed_right_over_left
changes_from_seed:
  - kind: state
    status: pending_review
    state: S_CROSS_HAND
    fields:
      arm_configuration:
        source: null
        proposed: arms_crossed_right_over_left
      hand_connections:
        source:
          - leader_left_to_follower_left
          - leader_right_to_follower_right
        proposed:
          - leader_right_to_follower_right_on_top
          - leader_left_to_follower_left_below
    reason: Hands rewritten to say which pair is on top, so cross-hand no longer matches hammerlock.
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

# S_CROSS_HAND: Cross-hand

Partners face each other with crossed hands, right hands on top.

Pending review. Converted from the candidate catalog; nothing here is approved. The frontmatter is the record; this text is context only.

Check hands, arm configuration, facing and weight-bearing foot (plan §12). Record a reviewer, date and evidence for a decision.
