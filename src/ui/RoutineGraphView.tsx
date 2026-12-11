// Focused Relate Graph Map: shows partner holds, the active routine's
// traversal path, green-highlighted replacement reroutes, and explicitly
// rejected transitions without background-edge spaghetti.
import { useMemo, useState } from 'preact/hooks';
import type { Routine, RoutineStep } from '../planner/routine';
import type { CatalogFacts } from '../planner/validate';
import type { RejectedTransition, StateInfo } from './data';
import type { RoutineEdit } from './ReplacePanel';

export interface RoutineGraphViewProps {
  facts: CatalogFacts;
  states: readonly StateInfo[];
  routine: Routine;
  activeStepIndex: number | null;
  /** Explicitly rejected vault transitions (never inferred from missing edges). */
  rejected?: readonly RejectedTransition[];
  /** Most recent replacement applied to this routine, highlighted on the graph. */
  lastEdit?: RoutineEdit | null;
  moveTitle?(id: string): string;
  onSelectStep(step: RoutineStep): void;
}

interface NodePos {
  id: string;
  title: string;
  entry: string;
  exit: string;
  isBridge: boolean;
  x: number;
  y: number;
  steps: number[];
}

interface ClusterBox {
  id: string;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  accent: string;
  fill: string;
}

const STATE_PALETTE = [
  { accent: '#1d4ed8', fill: '#eff6ff' },
  { accent: '#047857', fill: '#ecfdf5' },
  { accent: '#6d28d9', fill: '#f5f3ff' },
  { accent: '#b45309', fill: '#fffbeb' },
] as const;

const WIDTH = 880;
const HEIGHT = 400;

function shortTitle(title: string): string {
  const cleaned = title.replace(/\s*\(synthetic fixture\)$/i, '');
  return cleaned.length > 20 ? `${cleaned.slice(0, 19)}…` : cleaned;
}

function edgePath(a: NodePos, b: NodePos, curve = 0): string {
  if (a.id === b.id) {
    const r = 22;
    return `M ${a.x - 10} ${a.y - 14} C ${a.x - 32} ${a.y - 14 - r * 2}, ${a.x + 32} ${a.y - 14 - r * 2}, ${a.x + 10} ${a.y - 14}`;
  }
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy) || 1;
  const padStart = 20;
  const padEnd = 22;
  const sx = a.x + (dx / dist) * padStart;
  const sy = a.y + (dy / dist) * padStart;
  const ex = b.x - (dx / dist) * padEnd;
  const ey = b.y - (dy / dist) * padEnd;
  const mx = (sx + ex) / 2;
  const my = (sy + ey) / 2;
  const nx = -dy / dist;
  const ny = dx / dist;
  const bend = curve === 0 ? Math.min(26, dist * 0.12) : curve;
  return `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${(mx + nx * bend).toFixed(1)} ${(my + ny * bend).toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`;
}

function conciseReason(reason: string): string {
  return reason.replace(/^Reviewed as bachata expert;\s*/i, '').replace(/\.$/, '');
}

export function RoutineGraphView({
  facts,
  states,
  routine,
  activeStepIndex,
  rejected = [],
  lastEdit = null,
  moveTitle,
  onSelectStep,
}: RoutineGraphViewProps) {
  const [showRejected, setShowRejected] = useState(true);

  const layout = useMemo(() => {
    const activeStates = states.filter((s) => s.reviewed);
    const stateOrder = activeStates.length > 0 ? activeStates : states;

    const stepsByMove = new Map<string, number[]>();
    routine.steps.forEach((st) => {
      const list = stepsByMove.get(st.move_id) ?? [];
      list.push(st.index);
      stepsByMove.set(st.move_id, list);
    });

    const reviewedMoves = [...facts.moves.values()].filter((m) => m.reviewed);
    const grouped = new Map<string, typeof reviewedMoves>();
    for (const m of reviewedMoves) {
      const sid = m.entry[0] ?? stateOrder[0]?.id ?? '';
      const arr = grouped.get(sid) ?? [];
      arr.push(m);
      grouped.set(sid, arr);
    }

    // Weight cluster widths by whether a state holds >5 moves (2 sub-columns) so labels never collide.
    const marginX = 20;
    const gapX = 20;
    const weights = stateOrder.map((s) => ((grouped.get(s.id)?.length ?? 0) > 5 ? 1.85 : 1));
    const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
    const usableW = WIDTH - marginX * 2 - gapX * Math.max(0, stateOrder.length - 1);
    let cursorX = marginX;

    const clusters: ClusterBox[] = stateOrder.map((s, idx) => {
      const pal = STATE_PALETTE[idx % STATE_PALETTE.length]!;
      const w = (usableW * weights[idx]!) / totalWeight;
      const box: ClusterBox = {
        id: s.id,
        title: s.title.replace(/\s*\(synthetic fixture\)$/i, ''),
        x: cursorX,
        y: 34,
        w,
        h: HEIGHT - 54,
        accent: pal.accent,
        fill: pal.fill,
      };
      cursorX += w + gapX;
      return box;
    });
    const clusterById = new Map(clusters.map((c) => [c.id, c]));

    const nodes: NodePos[] = [];
    for (const [sid, list] of grouped.entries()) {
      const box = clusterById.get(sid) ?? clusters[0];
      if (!box) continue;
      const sorted = [...list].sort((a, b) => {
        const ab = a.entry[0] !== a.exit[0] ? 1 : 0;
        const bb = b.entry[0] !== b.exit[0] ? 1 : 0;
        return ab !== bb ? ab - bb : a.id.localeCompare(b.id);
      });
      const subCols = sorted.length > 5 ? 2 : 1;
      const rows = Math.ceil(sorted.length / subCols);
      const topPad = 48;
      const bottomPad = 28;
      const usableH = box.h - topPad - bottomPad;
      sorted.forEach((m, i) => {
        const r = Math.floor(i / subCols);
        const c = i % subCols;
        const x = subCols === 1 ? box.x + box.w / 2 : box.x + (box.w / (subCols + 1)) * (c + 1);
        const y = rows === 1 ? box.y + topPad + usableH / 2 : box.y + topPad + (usableH / (rows - 1)) * r;
        nodes.push({
          id: m.id,
          title: m.title,
          entry: m.entry[0] ?? '',
          exit: m.exit[0] ?? '',
          isBridge: m.entry[0] !== m.exit[0],
          x,
          y,
          steps: stepsByMove.get(m.id) ?? [],
        });
      });
    }

    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    // Active routine traversal edges
    const routineEdges: { stepIndex: number; from: NodePos; to: NodePos }[] = [];
    for (let i = 0; i < routine.steps.length - 1; i++) {
      const from = nodeById.get(routine.steps[i]!.move_id);
      const to = nodeById.get(routine.steps[i + 1]!.move_id);
      if (from && to) routineEdges.push({ stepIndex: i, from, to });
    }

    // ONLY explicitly rejected vault transitions (never inferred from missing/unreviewed pairs)
    const rejectedEdges: { record: RejectedTransition; from: NodePos; to: NodePos }[] = [];
    const rejectedNodeIds = new Set<string>();
    for (const r of rejected) {
      const from = nodeById.get(r.from);
      const to = nodeById.get(r.to);
      if (from && to) {
        rejectedEdges.push({ record: r, from, to });
        rejectedNodeIds.add(r.from);
        rejectedNodeIds.add(r.to);
      }
    }

    return { clusters, nodes, nodeById, routineEdges, rejectedEdges, rejectedNodeIds };
  }, [facts, states, routine, rejected]);

  const activeMoveId = activeStepIndex !== null ? routine.steps[activeStepIndex]?.move_id ?? null : null;
  const swappedMoveId = lastEdit ? routine.steps[lastEdit.index]?.move_id ?? null : null;
  const titleOf = (id: string) => moveTitle?.(id) ?? layout.nodeById.get(id)?.title ?? id;

  return (
    <section class="graph-view" aria-labelledby="graph-view-heading">
      <div class="graph-view-head">
        <h3 id="graph-view-heading">Relate graph</h3>
        {layout.rejectedEdges.length > 0 && (
          <label class="blocked-toggle">
            <input
              type="checkbox"
              checked={showRejected}
              onChange={(e) => setShowRejected(e.currentTarget.checked)}
            />
            <span>Rejected ({layout.rejectedEdges.length})</span>
          </label>
        )}
      </div>

      {lastEdit && (
        <div class="graph-reroute-banner" role="status" data-replaced-step={lastEdit.index}>
          <strong>Step {lastEdit.index + 1} swapped:</strong> {titleOf(lastEdit.from)} →{' '}
          <strong>{titleOf(lastEdit.to)}</strong> (both transitions verified by Relate).
        </div>
      )}

      <div class="graph-svg-wrap">
        <svg
          class="graph-svg"
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          role="img"
          aria-label={`Relate graph showing the ${routine.steps.length}-step routine across ${layout.clusters.length} partner holds`}
        >
          <defs>
            <marker id="arrow-active" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#0b57d0" />
            </marker>
            <marker id="arrow-replaced" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#047857" />
            </marker>
            <marker id="arrow-rejected" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#b42318" />
            </marker>
          </defs>

          {/* State clusters */}
          {layout.clusters.map((c) => (
            <g key={c.id} class="graph-cluster" data-state={c.id}>
              <rect x={c.x} y={c.y} width={c.w} height={c.h} rx={10} fill={c.fill} stroke={c.accent} stroke-opacity="0.32" stroke-width="1.5" />
              <text x={c.x + 12} y={c.y + 22} class="graph-cluster-title" fill={c.accent}>
                {c.title}
              </text>
            </g>
          ))}

          {/* Explicitly rejected transitions (real review records) */}
          {showRejected && layout.rejectedEdges.length > 0 && (
            <g class="graph-edges-rejected">
              {layout.rejectedEdges.map((e) => (
                <path
                  key={e.record.id}
                  data-rejected={e.record.id}
                  d={edgePath(e.from, e.to, -30)}
                  fill="none"
                  stroke="#b42318"
                  stroke-width="2"
                  stroke-dasharray="5 4"
                  stroke-opacity="0.85"
                  marker-end="url(#arrow-rejected)"
                />
              ))}
            </g>
          )}

          {/* Active routine traversal path */}
          <g class="graph-edges-routine">
            {layout.routineEdges.map((e, i) => {
              const isReplacedEdge =
                lastEdit !== null && (e.stepIndex === lastEdit.index || e.stepIndex === lastEdit.index - 1);
              const isCurrent = activeStepIndex === e.stepIndex;
              return (
                <path
                  key={`${e.stepIndex}-${e.from.id}-${e.to.id}`}
                  data-replaced={isReplacedEdge ? 'true' : undefined}
                  d={edgePath(e.from, e.to, 22 + (i % 3) * 8)}
                  fill="none"
                  stroke={isReplacedEdge ? '#047857' : isCurrent ? '#0842a0' : '#0b57d0'}
                  stroke-width={isReplacedEdge ? 3.5 : isCurrent ? 3.2 : 2.4}
                  stroke-opacity={isReplacedEdge || isCurrent ? 1 : 0.85}
                  marker-end={isReplacedEdge ? 'url(#arrow-replaced)' : 'url(#arrow-active)'}
                />
              );
            })}
          </g>

          {/* Move nodes */}
          <g class="graph-nodes">
            {layout.nodes.map((n) => {
              const inRoutine = n.steps.length > 0;
              const isActive = n.id === activeMoveId;
              const isReplaced = swappedMoveId !== null && n.id === swappedMoveId;
              const inRejected = showRejected && layout.rejectedNodeIds.has(n.id);
              const targetStep = inRoutine ? routine.steps[n.steps[0]!]! : null;
              const handleJump = () => {
                if (targetStep) onSelectStep(targetStep);
              };
              const fill = isReplaced ? '#047857' : isActive ? '#0b57d0' : inRoutine ? '#ffffff' : inRejected ? '#fef2f2' : '#e7e5e0';
              const stroke = isReplaced ? '#065f46' : isActive ? '#0842a0' : inRoutine ? '#0b57d0' : inRejected ? '#b42318' : '#b8b5ae';
              const textFill = isReplaced || isActive ? '#ffffff' : '#0842a0';
              return (
                <g
                  key={n.id}
                  class={`graph-node${inRoutine ? ' in-routine' : ''}${isActive ? ' active' : ''}${isReplaced ? ' replaced' : ''}`}
                  data-move={n.id}
                  transform={`translate(${n.x}, ${n.y})`}
                  opacity={inRoutine || inRejected ? 1 : 0.52}
                  role={targetStep ? 'button' : undefined}
                  tabIndex={targetStep ? 0 : undefined}
                  aria-label={targetStep ? `Jump to step ${targetStep.index + 1}: ${n.title}` : undefined}
                  onClick={targetStep ? handleJump : undefined}
                  onKeyDown={
                    targetStep
                      ? (ev) => {
                          if (ev.key === 'Enter' || ev.key === ' ') {
                            ev.preventDefault();
                            handleJump();
                          }
                        }
                      : undefined
                  }
                >
                  {(isActive || isReplaced) && (
                    <circle
                      r={20}
                      fill="none"
                      stroke={isReplaced ? '#047857' : '#0b57d0'}
                      stroke-width="2.5"
                      stroke-opacity="0.45"
                    />
                  )}
                  <circle
                    r={inRoutine ? 14 : 7}
                    fill={fill}
                    stroke={stroke}
                    stroke-width={inRoutine ? 2.2 : 1.4}
                  />
                  {inRoutine && (
                    <text y={4} text-anchor="middle" class="graph-node-id" fill={textFill}>
                      {n.steps.map((s) => s + 1).join(',')}
                    </text>
                  )}
                  <text y={inRoutine ? 26 : 20} text-anchor="middle" class="graph-node-label" fill="#1a1a1a">
                    {shortTitle(n.title)}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>
      </div>

      <div class="graph-legend" aria-label="Graph legend">
        <span class="legend-item">
          <span class="legend-swatch routine-swatch" aria-hidden="true" />
          Routine path (click a step to jump)
        </span>
        {lastEdit && (
          <span class="legend-item replaced-legend">
            <span class="legend-swatch replaced-swatch" aria-hidden="true" />
            Swapped link
          </span>
        )}
        {showRejected && layout.rejectedEdges.length > 0 && (
          <span class="legend-item blocked-legend">
            <span class="legend-swatch blocked-swatch" aria-hidden="true" />
            Rejected ({layout.rejectedEdges.length})
          </span>
        )}
      </div>

      {showRejected && layout.rejectedEdges.length > 0 && (
        <div class="rejected-reasons" aria-label="Explicitly rejected transitions">
          <h4>Excluded by review (matching hold, awkward transition)</h4>
          <ul>
            {layout.rejectedEdges.map(({ record }) => (
              <li key={record.id} data-rejected-id={record.id}>
                <strong>
                  {record.from_title} ↛ {record.to_title}
                </strong>{' '}
                — {conciseReason(record.reason)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
