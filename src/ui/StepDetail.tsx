// Detail area for the selected step (plan §11; R9.1). The selected step is the
// one under the playhead: selecting a move seeks to it, and seeking or playing
// selects the move there.
//
// `StepExtras` adds, from graph queries run through the worker: the move
// details and entry and exit diagrams (task 18), how the step connects to its
// neighbours with the query behind each connection, and the replace control
// (task 15). Without a graph (component tests of the timeline) it renders
// nothing.
import type { PlanSong, QueryRunner } from '../planner/plan';
import type { Routine, RoutineStep } from '../planner/routine';
import type { CatalogFacts } from '../planner/validate';
import type { MoveClipPreview } from './data';
import { ConnectionView } from './Explanation';
import { MovePanel } from './MovePanel';
import { ReplacePanel, type RoutineEdit } from './ReplacePanel';
import { loadStepGraph } from './stepGraph';
import { sectionName } from './TimelineView';
import { useLoad } from './useLoad';

/** What the detail area needs to read the graph and change the routine. */
export interface StepGraph {
  run: QueryRunner;
  /** Catalog facts from graph.json, for the independent validator. */
  facts: CatalogFacts;
  /** Validate and show `next`, the replaced `previous`. Returns null when shown, else why not. */
  onReplace(previous: Routine, next: Routine, edit: RoutineEdit): string | null;
}

export interface StepExtrasProps {
  routine: Routine;
  step: RoutineStep;
  graph?: StepGraph;
  song: PlanSong;
  moveTitle(id: string): string;
  stateTitle(id: string): string;
  moveClip?: (id: string) => MoveClipPreview | null;
  onStatus(message: string): void;
}

export function StepExtras({ graph, ...props }: StepExtrasProps) {
  if (!graph) return null;
  return <GraphExtras graph={graph} {...props} />;
}

function GraphExtras({ routine, step, graph, song, moveTitle, stateTitle, moveClip, onStatus }: StepExtrasProps & { graph: StepGraph }) {
  const data = useLoad([routine, step.index], () => loadStepGraph(graph.run, routine, step.index));
  const ctx = { run: graph.run, song, facts: graph.facts };
  return (
    <>
      {data.status === 'loading' && <p class="note">Reading this step from the graph…</p>}
      {data.status === 'failed' && (
        <div class="failure" role="alert">
          <p>Could not read this step from the graph. {data.message}</p>
        </div>
      )}
      {data.status === 'ready' && (
        <>
          {data.value.detail ? (
            <MovePanel detail={data.value.detail} clip={moveClip?.(data.value.detail.move.id) ?? null} />
          ) : (
            <div class="failure" role="alert">
              <p>The move details query returned no reviewed move {step.move_id} with reviewed entry and exit states.</p>
            </div>
          )}
          <section class="explain" aria-labelledby="explain-heading">
            <h3 id="explain-heading">How this step connects</h3>
            <ConnectionView
              direction="in"
              connection={data.value.incoming}
              move={data.value.detail?.move ?? null}
              step={step}
              song={song}
              stateTitle={stateTitle}
            />
            <ConnectionView
              direction="out"
              connection={data.value.outgoing}
              move={data.value.detail?.move ?? null}
              step={step}
              song={song}
              stateTitle={stateTitle}
            />
          </section>
        </>
      )}
      <ReplacePanel
        ctx={ctx}
        routine={routine}
        step={step}
        moveTitle={moveTitle}
        onReplace={graph.onReplace}
        onStatus={onStatus}
      />
    </>
  );
}

export interface StepDetailProps {
  routine: Routine;
  step: RoutineStep;
  moveTitle(id: string): string;
  stateTitle(id: string): string;
  moveClip?: (id: string) => MoveClipPreview | null;
  graph?: StepGraph;
  song: PlanSong;
  onStatus(message: string): void;
}

export function StepDetail({ routine, step, moveTitle, stateTitle, moveClip, graph, song, onStatus }: StepDetailProps) {
  const total = routine.steps.length;
  const blocks =
    step.block_count === 2 ? `Blocks ${step.start_block + 1} and ${step.start_block + 2}` : `Block ${step.start_block + 1}`;
  return (
    <section class="detail" aria-labelledby="detail-heading" data-step={step.index} data-move={step.move_id}>
      <h2 id="detail-heading">
        <span class="detail-index">
          Step {step.index + 1} of {total}:
        </span>{' '}
        {moveTitle(step.move_id)}
      </h2>
      <dl class="facts">
        <div>
          <dt>Counts</dt>
          <dd>
            {step.counts} ({blocks.toLowerCase()})
          </dd>
        </div>
        <div>
          <dt>Section</dt>
          <dd>{sectionName(step.section_kind)}</dd>
        </div>
        <div>
          <dt>Entry</dt>
          <dd>{stateTitle(step.entry_state)}</dd>
        </div>
        <div>
          <dt>Exit</dt>
          <dd>{stateTitle(step.exit_state)}</dd>
        </div>
        <div>
          <dt>Move ID</dt>
          <dd>
            <code>{step.move_id}</code>
          </dd>
        </div>
      </dl>
      <div class="step-extras">
        <StepExtras
          routine={routine}
          step={step}
          graph={graph}
          song={song}
          moveTitle={moveTitle}
          stateTitle={stateTitle}
          moveClip={moveClip}
          onStatus={onStatus}
        />
      </div>
    </section>
  );
}
