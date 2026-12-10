---
id: S_SHADOW
title: Shadow
description: The follower stands in front of the leader, both facing the same way.
hold: shadow
relative_position: follower_in_front_same_direction
hand_connections:
  - leader_right_on_follower_waist
  - leader_left_to_follower_left_low
leader_weight_foot: right
follower_weight_foot: left
leader_facing: down_slot
follower_facing: down_slot
distance: close
arm_configuration: leader_arms_around_follower_waist
changes_from_seed:
  - kind: state
    status: pending_review
    state: S_SHADOW
    fields:
      arm_configuration:
        source: null
        proposed: leader_arms_around_follower_waist
      hand_connections:
        source:
          - leader_left_to_follower_right
          - leader_right_to_follower_left
        proposed:
          - leader_right_on_follower_waist
          - leader_left_to_follower_left_low
      relative_position:
        source: offset_same_direction
        proposed: follower_in_front_same_direction
    reason: The seed shadow was identical to wrap; position and hands rewritten.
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
status: approved
reviewer: "Rick"
reviewed_at: 2026-12-10
evidence: "Reviewed as bachata expert"
---

# S_SHADOW: Shadow

The follower stands in front of the leader, both facing the same way.

Pending review. Converted from the candidate catalog; nothing here is approved. The frontmatter is the record; this text is context only.

Check hands, arm configuration, facing and weight-bearing foot (plan §12). Record a reviewer, date and evidence for a decision.
