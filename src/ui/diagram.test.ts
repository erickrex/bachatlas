// Position diagram geometry and text from state fields (R9.2, R9.3). Synthetic states.
import { describe, expect, it } from 'vitest';
import type { GraphState } from '../graph/queries';
import { BODY_R, describeState, diagramGeometry, facingVector, handConnectionText, parseHandConnection } from './diagram';

const state = (over: Partial<GraphState> = {}): GraphState => ({
  id: 'S_TEST',
  title: 'Test state (synthetic)',
  hold: 'open_two_hand',
  relative_position: 'facing_each_other',
  hand_connections: ['leader_left_to_follower_right', 'leader_right_to_follower_left'],
  leader_weight_foot: 'right',
  follower_weight_foot: 'left',
  leader_facing: 'down_slot',
  follower_facing: 'up_slot',
  distance: 'medium',
  arm_configuration: 'both_arms_forward',
  reviewed: true,
  ...over,
});

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

describe('parseHandConnection', () => {
  it.each([
    ['leader_left_to_follower_right', { kind: 'hands', leader: 'left', follower: 'right', detail: null }],
    ['leader_left_to_follower_right_across_follower_front', { kind: 'hands', leader: 'left', follower: 'right', detail: 'across_follower_front' }],
    ['leader_right_to_follower_right_behind_follower_back', { kind: 'hands', leader: 'right', follower: 'right', detail: 'behind_follower_back' }],
    ['leader_right_on_follower_waist', { kind: 'contact', role: 'leader', side: 'right', place: 'waist' }],
    ['follower_left_on_leader_shoulder', { kind: 'contact', role: 'follower', side: 'left', place: 'shoulder' }],
    ['no_hand_connection', { kind: 'none' }],
    ['leader_left_on_leader_hip', { kind: 'unknown' }],
    ['twirl_grip_v2', { kind: 'unknown' }],
  ])('%s', (token, expected) => {
    expect(parseHandConnection(token)).toEqual({ token, ...expected });
  });

  it('says which hand belongs to each dancer', () => {
    expect(handConnectionText(parseHandConnection('leader_left_to_follower_left_below'))).toBe(
      "leader's left hand to follower's left hand (below)",
    );
    expect(handConnectionText(parseHandConnection('follower_left_on_leader_shoulder'))).toBe("follower's left hand on leader's shoulder");
    expect(handConnectionText(parseHandConnection('twirl_grip_v2'))).toContain('“twirl_grip_v2”');
  });
});

describe('diagramGeometry', () => {
  it('places the dancers facing each other on the slot, at the recorded distance', () => {
    const medium = diagramGeometry(state());
    const close = diagramGeometry(state({ distance: 'close' }));
    expect(medium.leader.facing).toEqual({ x: 1, y: 0 });
    expect(medium.follower.facing).toEqual({ x: -1, y: 0 });
    expect(medium.leader.centre.x).toBeLessThan(medium.follower.centre.x);
    expect(medium.leader.centre.y).toBe(medium.follower.centre.y);
    expect(dist(close.leader.centre, close.follower.centre)).toBeLessThan(dist(medium.leader.centre, medium.follower.centre));
    expect([medium.positionKnown, medium.distanceKnown]).toEqual([true, true]);
  });

  it('points each facing pointer the way the dancer faces, without the pointers meeting at close distance', () => {
    const g = diagramGeometry(state({ distance: 'close' }));
    expect(g.leader.arrow!.tip.x).toBeGreaterThan(g.leader.centre.x + BODY_R);
    expect(g.follower.arrow!.tip.x).toBeLessThan(g.follower.centre.x - BODY_R);
    expect(g.leader.arrow!.tip.x).toBeLessThan(g.follower.arrow!.tip.x);
  });

  it('marks the weight-bearing foot of each dancer', () => {
    const g = diagramGeometry(state({ leader_weight_foot: 'split', follower_weight_foot: 'left' }));
    expect(g.leader.weight).toBe('split');
    expect(g.follower.weight).toBe('left');
    // The leader faces down the slot (+x), so the right foot is below on screen (+y).
    const leader = diagramGeometry(state()).leader;
    expect(leader.feet.right.y).toBeGreaterThan(leader.feet.left.y);
  });

  it('joins the named hands: leader left to follower right is on the same side of the slot when facing each other', () => {
    const g = diagramGeometry(state());
    const [one, two] = g.connections;
    expect(one).toMatchObject({ n: 1, kind: 'hands', from: g.leader.hands.left, to: g.follower.hands.right });
    expect(two).toMatchObject({ n: 2, kind: 'hands', from: g.leader.hands.right, to: g.follower.hands.left });
    expect(one!.from.y).toBe(one!.to.y);
    expect(one!.from.y).not.toBe(two!.from.y);
  });

  it('draws a hand on the partner to the partner’s body, and draws nothing for no hand connection', () => {
    const g = diagramGeometry(state({ hold: 'closed', hand_connections: ['leader_right_on_follower_back', 'no_hand_connection'] }));
    expect(g.connections).toHaveLength(1);
    expect(g.connections[0]).toMatchObject({ kind: 'contact', from: g.leader.hands.right });
    expect(dist(g.connections[0]!.to, g.follower.centre)).toBeLessThan(BODY_R);
  });

  it('puts the follower beside the leader for a side position, facing the same way', () => {
    const g = diagramGeometry(state({ relative_position: 'follower_at_leader_right_side', follower_facing: 'down_slot' }));
    expect(g.follower.centre.x).toBe(g.leader.centre.x);
    expect(g.follower.centre.y).toBeGreaterThan(g.leader.centre.y);
    expect(g.follower.facing).toEqual(g.leader.facing);
  });

  it('turns a diagonal facing 45 degrees off the slot', () => {
    const v = facingVector('diagonal', { x: 1, y: 0 })!;
    expect(v.x).toBeCloseTo(Math.SQRT1_2, 6);
    expect(v.y).toBeCloseTo(-Math.SQRT1_2, 6);
  });

  it('draws unknown tokens neutrally: no pointer, no weighted foot, a dashed line between the dancers', () => {
    const g = diagramGeometry(
      state({ leader_facing: 'spiral', follower_weight_foot: 'toes', distance: 'far_away', relative_position: 'orbit', hand_connections: ['twirl_grip_v2'] }),
    );
    expect(g.leader.arrow).toBeNull();
    expect(g.leader.facingMark).not.toBeNull();
    expect(g.follower.weight).toBeNull();
    expect([g.positionKnown, g.distanceKnown]).toEqual([false, false]);
    expect(g.connections).toEqual([expect.objectContaining({ kind: 'unknown', from: g.leader.centre, to: g.follower.centre })]);
  });

  it('is deterministic', () => {
    expect(diagramGeometry(state())).toEqual(diagramGeometry(state()));
  });
});

describe('describeState', () => {
  it('describes facing, weight foot, position, hold, numbered hands and arms', () => {
    expect(describeState(state())).toEqual({
      leader: 'Faces down the slot, weight on the right foot.',
      follower: 'Faces up the slot, weight on the left foot.',
      position: 'Facing each other, medium distance.',
      hold: 'Open two-hand hold.',
      hands: ["1. Leader's left hand to follower's right hand.", "2. Leader's right hand to follower's left hand."],
      arms: 'Both arms forward.',
      unknown: [],
    });
  });

  it('says when there is no hand connection', () => {
    expect(describeState(state({ hold: 'none', hand_connections: ['no_hand_connection'] })).hands).toEqual(['No hand connection.']);
  });

  it('prints unknown tokens as recorded', () => {
    const d = describeState(state({ leader_facing: 'spiral', arm_configuration: 'synthetic_open_arms', hand_connections: ['twirl_grip_v2'] }));
    expect(d.leader).toBe('Facing “spiral” (not a value the diagram can draw), weight on the right foot.');
    expect(d.arms).toContain('“synthetic_open_arms”');
    expect(d.hands[0]).toContain('“twirl_grip_v2”');
    expect(d.unknown).toEqual(['spiral', 'synthetic_open_arms', 'twirl_grip_v2']);
  });
});

describe('connection labels', () => {
  it('number each line on its outer side, never between the dancers', () => {
    const g = diagramGeometry(state());
    const [one, two] = g.connections;
    expect(one!.label.y).toBeLessThan(one!.from.y);
    expect(two!.label.y).toBeGreaterThan(two!.from.y);
  });
});
