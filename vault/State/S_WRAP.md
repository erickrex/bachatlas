---
id: S_WRAP
title: Wrap (cuddle)
description: The follower stands at the leader's right side with her arms crossed in front of her body.
hold: wrap
relative_position: follower_at_leader_right_side
hand_connections:
  - leader_left_to_follower_right_across_follower_front
  - leader_right_to_follower_left_at_follower_waist
leader_weight_foot: right
follower_weight_foot: left
leader_facing: down_slot
follower_facing: down_slot
distance: close
arm_configuration: follower_arms_crossed_in_front
changes_from_seed:
  - kind: state
    status: pending_review
    state: S_WRAP
    fields:
      arm_configuration:
        source: null
        proposed: follower_arms_crossed_in_front
      hand_connections:
        source:
          - leader_left_to_follower_right
          - leader_right_to_follower_left
        proposed:
          - leader_left_to_follower_right_across_follower_front
          - leader_right_to_follower_left_at_follower_waist
      hold:
        source: closed
        proposed: wrap
      relative_position:
        source: offset_same_direction
        proposed: follower_at_leader_right_side
    reason: The seed wrap was identical to shadow; hold, position and hands rewritten.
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

# S_WRAP: Wrap (cuddle)

The follower stands at the leader's right side with her arms crossed in front of her body.

Pending review. Converted from the candidate catalog; nothing here is approved. The frontmatter is the record; this text is context only.

Check hands, arm configuration, facing and weight-bearing foot (plan §12). Record a reviewer, date and evidence for a decision.
