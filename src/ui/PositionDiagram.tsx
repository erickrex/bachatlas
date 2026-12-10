// One boundary position as a hand-drawn SVG with its text alternative
// (plan §11; R9.2, R9.3). Shapes come from `diagramGeometry`, the text from
// `describeState`, both from the state's exact fields. Shape and labels carry
// the meaning, never colour alone: the leader is a rounded square marked L,
// the follower a circle marked F, a pointer shows facing, a filled foot bears
// the weight, and numbered lines are the hand connections listed below.
import type { GraphState } from '../graph/queries';
import { type DancerGeometry, describeState, diagramGeometry, type Vec } from './diagram';

const pts = (...ps: Vec[]) => ps.map((p) => `${p.x},${p.y}`).join(' ');

function Dancer({ d }: { d: DancerGeometry }) {
  const { x, y } = d.centre;
  const foot = (side: 'left' | 'right') => {
    const p = d.feet[side];
    const weighted = d.weight === side || d.weight === 'split';
    return (
      <ellipse
        class={`foot${weighted ? ' weighted' : ''}${d.weight === null ? ' unknown' : ''}`}
        data-foot={side}
        cx={p.x}
        cy={p.y}
        rx={5}
        ry={3.2}
        transform={`rotate(${d.angle} ${p.x} ${p.y})`}
      />
    );
  };
  return (
    <g class={`dancer ${d.role}`} data-role={d.role}>
      {d.role === 'leader' ? (
        <rect class="body" x={x - 14} y={y - 14} width={28} height={28} rx={6} transform={`rotate(${d.angle} ${x} ${y})`} />
      ) : (
        <circle class="body" cx={x} cy={y} r={15} />
      )}
      {foot('left')}
      {foot('right')}
      {d.arrow && <polygon class="facing" points={pts(d.arrow.tip, ...d.arrow.base)} />}
      {d.facingMark && (
        <text class="mark" x={d.facingMark.x} y={d.facingMark.y}>
          ?
        </text>
      )}
      <text class="role" x={d.label.x} y={d.label.y}>
        {d.role === 'leader' ? 'L' : 'F'}
      </text>
    </g>
  );
}

export interface PositionDiagramProps {
  /** "Entry" or "Exit". */
  label: string;
  state: GraphState;
}

export function PositionDiagram({ label, state }: PositionDiagramProps) {
  const g = diagramGeometry(state);
  const d = describeState(state);
  const base = `diagram-${label.toLowerCase()}`;
  return (
    <figure class="diagram" data-state={state.id} data-diagram={label.toLowerCase()}>
      <svg
        class="diagram-svg"
        role="img"
        viewBox={`0 0 ${g.width} ${g.height}`}
        aria-labelledby={`${base}-title`}
        aria-describedby={`${base}-desc`}
      >
        <title id={`${base}-title`}>
          {label} position: {state.title}
        </title>
        <line class="slot" x1={g.slot.from.x} y1={g.slot.from.y} x2={g.slot.to.x} y2={g.slot.to.y} />
        <polygon class="slot-head" points={pts(g.slot.to, { x: g.slot.to.x - 7, y: g.slot.to.y - 4 }, { x: g.slot.to.x - 7, y: g.slot.to.y + 4 })} />
        <text class="slot-label start" x={g.slot.from.x} y={g.slot.from.y - 5}>
          up the slot
        </text>
        <text class="slot-label end" x={g.slot.to.x} y={g.slot.to.y - 5}>
          down the slot
        </text>
        <Dancer d={g.leader} />
        <Dancer d={g.follower} />
        {g.connections.map((c) => (
          <g class={`connection ${c.kind}`} key={c.n} data-connection={c.n} data-kind={c.kind}>
            <line x1={c.from.x} y1={c.from.y} x2={c.to.x} y2={c.to.y} />
            {c.kind !== 'unknown' && <circle class="hand" cx={c.from.x} cy={c.from.y} r={3} />}
            {c.kind === 'hands' && <circle class="hand" cx={c.to.x} cy={c.to.y} r={3} />}
            {c.kind === 'contact' && <rect class="hand" x={c.to.x - 3} y={c.to.y - 3} width={6} height={6} />}
            <text class="number" x={c.label.x} y={c.label.y}>
              {c.n}
            </text>
          </g>
        ))}
      </svg>
      <figcaption id={`${base}-desc`} class="diagram-text">
        <p class="diagram-name">
          <strong>{label}:</strong> {state.title}
        </p>
        <ul>
          <li>Leader (L): {d.leader}</li>
          <li>Follower (F): {d.follower}</li>
          <li>Position: {d.position}</li>
          <li>Hold: {d.hold}</li>
          <li>
            Hands:
            <ul class="hands">
              {d.hands.map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ul>
          </li>
          <li>Arms: {d.arms}</li>
        </ul>
        {d.unknown.length > 0 && (
          <p class="diagram-unknown">
            Outside the diagram vocabulary: {d.unknown.map((t, i) => [i > 0 ? ', ' : '', <code key={t}>{t}</code>])}.
            These are drawn neutrally, or not at all, and printed as recorded.
          </p>
        )}
      </figcaption>
    </figure>
  );
}
