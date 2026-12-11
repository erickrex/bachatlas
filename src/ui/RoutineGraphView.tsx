// Clean linear Relate Graph view: displays the routine as a scannable
// step-by-step chain of :Move nodes linked by verified [:CAN_FOLLOW] edges
// through shared :State holds, highlights swapped moves and re-verified
// neighbor links in green, and lists explicitly rejected same-state pairs.
import type { Routine, RoutineStep } from '../planner/routine';
import { type CatalogFacts, pairKey } from '../planner/validate';
import type { RejectedTransition, StateInfo } from './data';
import type { RoutineEdit } from './ReplacePanel';

export interface RoutineGraphViewProps {
  facts: CatalogFacts;
  states: readonly StateInfo[];
  routine: Routine;
  activeStepIndex: number | null;
  /** Explicitly rejected vault transitions (never inferred from missing edges). */
  rejected?: readonly RejectedTransition[];
  /** Most recent replacement applied to this routine, highlighted in green. */
  lastEdit?: RoutineEdit | null;
  moveTitle?(id: string): string;
  stateTitle?(id: string): string;
  onSelectStep(step: RoutineStep): void;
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
  stateTitle,
  onSelectStep,
}: RoutineGraphViewProps) {
  const stateById = new Map(states.map((s) => [s.id, s.title.replace(/\s*\(synthetic fixture\)$/i, '')]));
  const titleOf = (id: string) => moveTitle?.(id) ?? facts.moves.get(id)?.title ?? id;
  const holdOf = (id: string) => stateTitle?.(id) ?? stateById.get(id) ?? id;
  const linkCount = Math.max(0, routine.steps.length - 1);

  return (
    <section class="graph-view" aria-labelledby="graph-view-heading">
      <div class="graph-view-head">
        <h3 id="graph-view-heading">Routine path</h3>
        <span class="graph-summary">
          {routine.steps.length} moves · {linkCount} verified {linkCount === 1 ? 'link' : 'links'}
        </span>
      </div>

      <ol class="graph-chain" aria-label="Connected moves in this routine">
        {routine.steps.map((step, i) => {
          const isActive = activeStepIndex === step.index;
          const isReplaced = lastEdit !== null && lastEdit.index === step.index;
          const next = routine.steps[i + 1] ?? null;
          const edge = next ? facts.pairs.get(pairKey(step.move_id, next.move_id)) ?? null : null;
          const isReplacedEdge =
            lastEdit !== null && (i === lastEdit.index || i === lastEdit.index - 1);
          const holdChanged = step.entry_state !== step.exit_state;

          return (
            <li key={`${step.index}-${step.move_id}`} class="chain-item">
              <button
                type="button"
                class={`chain-node${isActive ? ' active' : ''}${isReplaced ? ' replaced' : ''}`}
                data-move={step.move_id}
                data-step={step.index}
                onClick={() => onSelectStep(step)}
              >
                <span class="chain-num" aria-hidden="true">
                  {step.index + 1}
                </span>
                <span class="chain-main">
                  <span class="chain-title">{titleOf(step.move_id)}</span>
                  <span class="chain-hold">
                    {holdChanged
                      ? `${holdOf(step.entry_state)} → ${holdOf(step.exit_state)}`
                      : holdOf(step.entry_state)}
                  </span>
                </span>
                {isReplaced && lastEdit && (
                  <span class="chain-swapped-tag">Swapped from {titleOf(lastEdit.from)}</span>
                )}
              </button>

              {next && (
                <div
                  class={`chain-edge${isReplacedEdge ? ' replaced' : ''}`}
                  data-replaced={isReplacedEdge ? 'true' : undefined}
                >
                  <span class="chain-arrow" aria-hidden="true">
                    ↓
                  </span>
                  <span class="chain-edge-body">
                    <span class="chain-edge-badge">
                      <code>CAN_FOLLOW</code> · {holdOf(step.exit_state)}
                    </span>
                    {edge?.cue && <span class="chain-edge-cue">{edge.cue}</span>}
                  </span>
                </div>
              )}
            </li>
          );
        })}
      </ol>

      {rejected.length > 0 && (
        <div class="rejected-reasons" aria-label="Explicitly rejected transitions">
          <h4>Blocked by Relate (even though the hold matches)</h4>
          <ul>
            {rejected.map((record) => (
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
