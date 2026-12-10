---
id: S_HAMMERLOCK
title: Hammerlock
description: The follower's right arm is folded behind her back, held by the leader's right hand.
hold: hammerlock
relative_position: offset_same_direction
hand_connections:
  - leader_right_to_follower_right_behind_follower_back
  - leader_left_to_follower_left_in_front
leader_weight_foot: right
follower_weight_foot: left
leader_facing: down_slot
follower_facing: down_slot
distance: close
arm_configuration: follower_right_arm_folded_behind_back
changes_from_seed:
  - kind: state
    status: pending_review
    state: S_HAMMERLOCK
    fields:
      arm_configuration:
        source: null
        proposed: follower_right_arm_folded_behind_back
      hand_connections:
        source:
          - leader_left_to_follower_left
          - leader_right_to_follower_right
        proposed:
          - leader_right_to_follower_right_behind_follower_back
          - leader_left_to_follower_left_in_front
    reason: Hands rewritten to place the right-hand grip behind the follower's back, so hammerlock no longer matches cross-hand.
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

# S_HAMMERLOCK: Hammerlock

The follower's right arm is folded behind her back, held by the leader's right hand.

Pending review. Converted from the candidate catalog; nothing here is approved. The frontmatter is the record; this text is context only.

Check hands, arm configuration, facing and weight-bearing foot (plan §12). Record a reviewer, date and evidence for a decision.
