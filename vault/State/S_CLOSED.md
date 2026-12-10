---
id: S_CLOSED
title: Closed
description: "Close embrace: one pair of hands joined, the leader's right hand on the follower's back."
hold: closed
relative_position: facing_each_other
hand_connections:
  - leader_left_to_follower_right
  - leader_right_on_follower_back
  - follower_left_on_leader_shoulder
leader_weight_foot: right
follower_weight_foot: left
leader_facing: down_slot
follower_facing: up_slot
distance: close
arm_configuration: closed_frame
changes_from_seed:
  - kind: state
    status: pending_review
    state: S_CLOSED
    fields:
      arm_configuration:
        source: null
        proposed: closed_frame
      hand_connections:
        source:
          - leader_left_to_follower_right
          - leader_right_to_follower_left
        proposed:
          - leader_left_to_follower_right
          - leader_right_on_follower_back
          - follower_left_on_leader_shoulder
    reason: "Closed hold rewritten: the leader's right hand is on the follower's back and the follower's left hand on the leader's shoulder, instead of two joined hands."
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

# S_CLOSED: Closed

Close embrace: one pair of hands joined, the leader's right hand on the follower's back.

Pending review. Converted from the candidate catalog; nothing here is approved. The frontmatter is the record; this text is context only.

Check hands, arm configuration, facing and weight-bearing foot (plan §12). Record a reviewer, date and evidence for a decision.
