// Position diagrams from exact state fields (plan §6.1, §11; R9.2, R9.3).
//
// A diagram shows one boundary: where the two dancers stand, which way each
// faces, which foot bears the weight and how the hands connect. It never
// shows the movement between boundaries.
//
// Everything here is pure: `diagramGeometry` turns a state into shapes for the
// SVG, and `describeState` turns the same fields into the text alternative.
// A token outside the drawing vocabulary is never guessed at: it is drawn
// neutrally (no facing arrow, no weighted foot, a dashed connection between
// the dancers) and printed as given in the text.
import type { GraphState } from '../graph/queries.ts';

export interface Vec {
  x: number;
  y: number;
}

export type Side = 'left' | 'right';
export type Role = 'leader' | 'follower';

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

/** A field value as the text shows it. `known` is false for a token outside the vocabulary. */
export interface FieldText {
  token: string;
  text: string;
  known: boolean;
}

const humanize = (token: string) => token.replaceAll('_', ' ').trim();

const FACING_TEXT: Record<string, string> = {
  down_slot: 'down the slot',
  up_slot: 'up the slot',
  diagonal: 'diagonally across the slot',
};

const DISTANCE_TEXT: Record<string, string> = {
  close: 'close distance',
  medium: 'medium distance',
};

const POSITION_TEXT: Record<string, string> = {
  facing_each_other: 'facing each other',
  follower_at_leader_right_side: "follower at the leader's right side",
  follower_in_front_same_direction: 'follower in front, both facing the same way',
  offset_same_direction: 'offset, both facing the same way',
  side_by_side: 'side by side',
};

const HOLD_TEXT: Record<string, string> = {
  closed: 'closed hold',
  cross_hand: 'cross-hand hold',
  hammerlock: 'hammerlock',
  none: 'no hold',
  open_two_hand: 'open two-hand hold',
  shadow: 'shadow position',
  side_by_side: 'side-by-side hold',
  single_hand: 'single-hand hold',
  wrap: 'wrap',
};

const ARM_TOKENS = new Set([
  'arms_crossed_right_over_left',
  'both_arms_forward',
  'closed_frame',
  'follower_arms_crossed_in_front',
  'follower_right_arm_folded_behind_back',
  'free',
  'inside_arms_joined',
  'leader_arms_around_follower_waist',
  'one_arm_forward',
]);

const WEIGHT_TEXT: Record<string, string> = {
  left: 'weight on the left foot',
  right: 'weight on the right foot',
  split: 'weight split between both feet',
};

const field = (token: string, table: Record<string, string> | Set<string>): FieldText => {
  const known = table instanceof Set ? table.has(token) : Object.hasOwn(table, token);
  if (!known) return { token, text: `“${token}” (not a value the diagram can draw)`, known: false };
  return { token, text: table instanceof Set ? humanize(token) : table[token]!, known: true };
};

export const facingText = (token: string) => field(token, FACING_TEXT);
export const distanceText = (token: string) => field(token, DISTANCE_TEXT);
export const positionText = (token: string) => field(token, POSITION_TEXT);
export const holdText = (token: string) => field(token, HOLD_TEXT);
export const armText = (token: string) => field(token, ARM_TOKENS);
export const weightText = (token: string) => field(token, WEIGHT_TEXT);

// ---------------------------------------------------------------------------
// Hand connections
// ---------------------------------------------------------------------------

/**
 * One `hand_connections` entry, parsed:
 * - `hands`: `leader_<side>_to_follower_<side>[_<detail>]`, hand in hand;
 * - `contact`: `<role>_<side>_on_<other role>_<place>`, a hand on the partner;
 * - `none`: `no_hand_connection`;
 * - `unknown`: anything else, drawn as a neutral dashed line.
 */
export type HandConnection =
  | { kind: 'hands'; token: string; leader: Side; follower: Side; detail: string | null }
  | { kind: 'contact'; token: string; role: Role; side: Side; place: string }
  | { kind: 'none'; token: string }
  | { kind: 'unknown'; token: string };

const HANDS = /^leader_(left|right)_to_follower_(left|right)(?:_([a-z0-9_]+))?$/;
const CONTACT = /^(leader|follower)_(left|right)_on_(leader|follower)_([a-z0-9_]+)$/;

export function parseHandConnection(token: string): HandConnection {
  if (token === 'no_hand_connection') return { kind: 'none', token };
  const hands = HANDS.exec(token);
  if (hands) return { kind: 'hands', token, leader: hands[1] as Side, follower: hands[2] as Side, detail: hands[3] ?? null };
  const contact = CONTACT.exec(token);
  if (contact && contact[1] !== contact[3]) {
    return { kind: 'contact', token, role: contact[1] as Role, side: contact[2] as Side, place: contact[4]! };
  }
  return { kind: 'unknown', token };
}

const other = (role: Role): Role => (role === 'leader' ? 'follower' : 'leader');

export function handConnectionText(c: HandConnection): string {
  switch (c.kind) {
    case 'hands':
      return `leader's ${c.leader} hand to follower's ${c.follower} hand${c.detail ? ` (${humanize(c.detail)})` : ''}`;
    case 'contact':
      return `${c.role}'s ${c.side} hand on ${other(c.role)}'s ${humanize(c.place)}`;
    case 'none':
      return 'no hand connection';
    case 'unknown':
      return `“${c.token}” (not a connection the diagram can draw; shown as a dashed line)`;
  }
}

// ---------------------------------------------------------------------------
// Text alternative
// ---------------------------------------------------------------------------

export interface StateDescription {
  leader: string;
  follower: string;
  position: string;
  hold: string;
  /** One entry per drawn connection, numbered as in the diagram. */
  hands: string[];
  arms: string;
  /** Tokens outside the drawing vocabulary, as given. */
  unknown: string[];
}

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The text alternative for a state's diagram: facing, weight foot, position, hold, hands and arms. */
export function describeState(s: GraphState): StateDescription {
  const fields = {
    leaderFacing: facingText(s.leader_facing),
    followerFacing: facingText(s.follower_facing),
    leaderWeight: weightText(s.leader_weight_foot),
    followerWeight: weightText(s.follower_weight_foot),
    position: positionText(s.relative_position),
    distance: distanceText(s.distance),
    hold: holdText(s.hold),
    arms: armText(s.arm_configuration),
  };
  const connections = s.hand_connections.map(parseHandConnection);
  const drawn = connections.filter((c) => c.kind !== 'none');
  const facing = (f: FieldText) => (f.known ? `faces ${f.text}` : `facing ${f.text}`);
  const weight = (f: FieldText) => (f.known ? f.text : `weight foot ${f.text}`);
  return {
    leader: sentence(`${facing(fields.leaderFacing)}, ${weight(fields.leaderWeight)}.`),
    follower: sentence(`${facing(fields.followerFacing)}, ${weight(fields.followerWeight)}.`),
    position: sentence(`${fields.position.text}, ${fields.distance.text}.`),
    hold: sentence(`${fields.hold.text}.`),
    hands:
      drawn.length === 0
        ? ['No hand connection.']
        : drawn.map((c, i) => `${i + 1}. ${sentence(handConnectionText(c))}.`),
    arms: sentence(`${fields.arms.text}.`),
    unknown: [
      ...new Set([
        ...Object.values(fields).filter((f) => !f.known).map((f) => f.token),
        ...connections.filter((c) => c.kind === 'unknown').map((c) => c.token),
      ]),
    ],
  };
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

export const DIAGRAM_WIDTH = 240;
export const DIAGRAM_HEIGHT = 150;
/** Body radius. */
export const BODY_R = 15;
const CENTRE: Vec = { x: DIAGRAM_WIDTH / 2, y: 68 };
/** Slot axis: down the slot is +x, up the slot is -x. Screen y points down. */
const DOWN_SLOT: Vec = { x: 1, y: 0 };
const DISTANCE_PX: Record<string, number> = { close: 46, medium: 78 };
/** Used for an unknown distance: drawn at medium, described with the token. */
const NEUTRAL_DISTANCE = 78;

const add = (a: Vec, b: Vec): Vec => ({ x: a.x + b.x, y: a.y + b.y });
const scale = (a: Vec, k: number): Vec => ({ x: a.x * k, y: a.y * k });
const neg = (a: Vec): Vec => ({ x: -a.x, y: -a.y });
/** The dancer's right, seen from above with y pointing down. */
const rightOf = (f: Vec): Vec => ({ x: -f.y, y: f.x });
const rotate = (a: Vec, deg: number): Vec => {
  const r = (deg * Math.PI) / 180;
  return { x: a.x * Math.cos(r) - a.y * Math.sin(r), y: a.x * Math.sin(r) + a.y * Math.cos(r) };
};
/** One decimal, and never -0. */
const r1 = (n: number) => Math.round(n * 10) / 10 + 0;
const round = (a: Vec): Vec => ({ x: r1(a.x), y: r1(a.y) });

/** Facing vector for a token; null when unknown. `diagonal` turns 45° off the dancer's base direction. */
export function facingVector(token: string, base: Vec): Vec | null {
  switch (token) {
    case 'down_slot':
      return DOWN_SLOT;
    case 'up_slot':
      return neg(DOWN_SLOT);
    case 'diagonal':
      return rotate(base, -45);
    default:
      return null;
  }
}

const SAME_DIRECTION = new Set(['follower_in_front_same_direction', 'offset_same_direction', 'side_by_side', 'follower_at_leader_right_side']);

/** Follower position relative to the leader, as a multiple of the distance, in the leader's frame. */
function followerOffset(position: string, leaderFacing: Vec): { offset: Vec; known: boolean } {
  const f = leaderFacing;
  const r = rightOf(f);
  switch (position) {
    case 'facing_each_other':
    case 'follower_in_front_same_direction':
      return { offset: f, known: true };
    case 'side_by_side':
    case 'follower_at_leader_right_side':
      return { offset: r, known: true };
    case 'offset_same_direction':
      return { offset: add(scale(f, 0.7), scale(r, 0.7)), known: true };
    default:
      return { offset: f, known: false };
  }
}

export interface DancerGeometry {
  role: Role;
  centre: Vec;
  /** Unit facing vector, or null when the facing token is unknown (no arrow is drawn). */
  facing: Vec | null;
  /** Rotation in degrees for the body shape and feet: the facing, or the base direction when unknown. */
  angle: number;
  /** Tip and base corners of the facing pointer, when facing is known. */
  arrow: { tip: Vec; base: [Vec, Vec] } | null;
  /** Where a "?" marks an unknown facing; null when facing is known. */
  facingMark: Vec | null;
  hands: Record<Side, Vec>;
  feet: Record<Side, Vec>;
  /** Which foot bears the weight; null when the token is unknown (neither foot is filled). */
  weight: 'left' | 'right' | 'split' | null;
  /** Where the role letter goes, behind the dancer. */
  label: Vec;
}

export interface ConnectionGeometry {
  /** 1-based, as numbered in the text. */
  n: number;
  kind: 'hands' | 'contact' | 'unknown';
  from: Vec;
  to: Vec;
  /** Where the number goes. */
  label: Vec;
  text: string;
}

export interface DiagramGeometry {
  width: number;
  height: number;
  /** The slot axis, drawn as a dashed line. */
  slot: { from: Vec; to: Vec };
  leader: DancerGeometry;
  follower: DancerGeometry;
  connections: ConnectionGeometry[];
  /** Whether relative position and distance were drawn from known tokens. */
  positionKnown: boolean;
  distanceKnown: boolean;
}

const angleOf = (v: Vec) => Math.round((Math.atan2(v.y, v.x) * 180) / Math.PI);

function dancer(role: Role, centre: Vec, facing: Vec | null, base: Vec, weightToken: string): DancerGeometry {
  const dir = facing ?? base;
  const right = rightOf(dir);
  const side = (s: Side) => (s === 'right' ? right : neg(right));
  const weight = weightToken === 'left' || weightToken === 'right' || weightToken === 'split' ? weightToken : null;
  return {
    role,
    centre: round(centre),
    facing: facing ? round(facing) : null,
    angle: angleOf(dir),
    // A pointer on the body edge. Its tip stays short of the midpoint even at close distance.
    arrow: facing
      ? {
          tip: round(add(centre, scale(facing, BODY_R + 7))),
          base: [
            round(add(add(centre, scale(facing, BODY_R - 3)), scale(right, 6))),
            round(add(add(centre, scale(facing, BODY_R - 3)), scale(right, -6))),
          ],
        }
      : null,
    facingMark: facing ? null : round(add(centre, scale(dir, BODY_R + 9))),
    hands: {
      left: round(add(add(centre, scale(side('left'), BODY_R + 3)), scale(dir, 3))),
      right: round(add(add(centre, scale(side('right'), BODY_R + 3)), scale(dir, 3))),
    },
    feet: { left: round(add(centre, scale(side('left'), 6))), right: round(add(centre, scale(side('right'), 6))) },
    weight,
    label: round(add(centre, scale(dir, -(BODY_R + 10)))),
  };
}

/** Shapes for a state's diagram, from its exact fields. */
export function diagramGeometry(s: GraphState): DiagramGeometry {
  const leaderFacing = facingVector(s.leader_facing, DOWN_SLOT);
  const leaderDir = leaderFacing ?? DOWN_SLOT;
  const { offset, known: positionKnown } = followerOffset(s.relative_position, leaderDir);
  const distanceKnown = Object.hasOwn(DISTANCE_PX, s.distance);
  const d = distanceKnown ? DISTANCE_PX[s.distance]! : NEUTRAL_DISTANCE;
  const leaderAt = add(CENTRE, scale(offset, -d / 2));
  const followerAt = add(CENTRE, scale(offset, d / 2));
  // A follower whose facing is unknown is oriented as the position implies, without an arrow.
  const followerBase = SAME_DIRECTION.has(s.relative_position) ? leaderDir : neg(leaderDir);
  const followerFacing = facingVector(s.follower_facing, followerBase);
  const leader = dancer('leader', leaderAt, leaderFacing, DOWN_SLOT, s.leader_weight_foot);
  const follower = dancer('follower', followerAt, followerFacing, followerBase, s.follower_weight_foot);
  const of = (role: Role) => (role === 'leader' ? leader : follower);

  const connections: ConnectionGeometry[] = [];
  for (const c of s.hand_connections.map(parseHandConnection)) {
    if (c.kind === 'none') continue;
    let from: Vec;
    let to: Vec;
    if (c.kind === 'hands') {
      from = leader.hands[c.leader];
      to = follower.hands[c.follower];
    } else if (c.kind === 'contact') {
      from = of(c.role).hands[c.side];
      // A hand on the partner ends at the partner's body edge, towards the hand.
      const target = of(other(c.role)).centre;
      const dx = from.x - target.x;
      const dy = from.y - target.y;
      const len = Math.hypot(dx, dy) || 1;
      to = round({ x: target.x + (dx / len) * (BODY_R - 4), y: target.y + (dy / len) * (BODY_R - 4) });
    } else {
      from = leader.centre;
      to = follower.centre;
    }
    const n = connections.length + 1;
    const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
    // Numbers sit on the outer side of the line, away from the pair's midpoint, so they never land between the bodies.
    const pairMid = { x: (leader.centre.x + follower.centre.x) / 2, y: (leader.centre.y + follower.centre.y) / 2 };
    const away = { x: mid.x - pairMid.x, y: mid.y - pairMid.y };
    const len = Math.hypot(away.x, away.y);
    const unit = len < 1 ? { x: 0, y: -1 } : { x: away.x / len, y: away.y / len };
    const label = round({ x: mid.x + unit.x * 9, y: mid.y + unit.y * 9 + (unit.y > 0 ? 4 : 0) });
    connections.push({ n, kind: c.kind, from, to, label, text: handConnectionText(c) });
  }

  return {
    width: DIAGRAM_WIDTH,
    height: DIAGRAM_HEIGHT,
    slot: { from: { x: 8, y: DIAGRAM_HEIGHT - 14 }, to: { x: DIAGRAM_WIDTH - 8, y: DIAGRAM_HEIGHT - 14 } },
    leader,
    follower,
    connections,
    positionKnown,
    distanceKnown,
  };
}
