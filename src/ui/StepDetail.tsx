// Clean, dancer-first StepDetail: concise Lead & Follow cues, plain-English
// "Why it connects" bridge (incoming & outgoing transition cues), and the
// "Swap this move" panel for graph-verified replacements.
import type { PlanSong, QueryRunner } from '../planner/plan';
import type { Routine, RoutineStep } from '../planner/routine';
import type { CatalogFacts } from '../planner/validate';
import { ReplacePanel, type RoutineEdit } from './ReplacePanel';
import { type Connection, loadStepGraph } from './stepGraph';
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
  onStatus(message: string): void;
}

function connectionLine(c: Connection, direction: 'in' | 'out', stateTitle: (id: string) => string): { label: string; cue: string } {
  if (c.kind === 'pair') {
    const title = direction === 'in' ? `From ${c.previous.title}` : `Into ${c.next.title}`;
    return {
      label: `${title} · via ${c.state.title}`,
      cue: c.pair.cue,
    };
  }
  if (c.kind === 'start') {
    return {
      label: `Opening move · starts in ${c.state.title}`,
      cue: `Begins cleanly from ${c.state.title} on count 1.`,
    };
  }
  if (c.kind === 'rest') {
    const resting = stateTitle(c.state_id);
    return {
      label: `Closing move · finishes in ${resting}`,
      cue: `Settles back into ${resting} on count 8.`,
    };
  }
  return {
    label: direction === 'in' ? 'Incoming connection' : 'Outgoing connection',
    cue: stateTitle(c.kind),
  };
}

export function StepExtras({ graph, ...props }: StepExtrasProps) {
  if (!graph) return null;
  return <GraphExtras graph={graph} {...props} />;
}

function GraphExtras({
  routine,
  step,
  graph,
  song,
  moveTitle,
  stateTitle,
  onStatus,
}: StepExtrasProps & { graph: StepGraph }) {
  const data = useLoad([routine, step.index], () => loadStepGraph(graph.run, routine, step.index));
  const ctx = { run: graph.run, song, facts: graph.facts };

  const move = data.status === 'ready' ? data.value.detail?.move ?? null : null;
  const incoming = data.status === 'ready' ? connectionLine(data.value.incoming, 'in', stateTitle) : null;
  const outgoing = data.status === 'ready' ? connectionLine(data.value.outgoing, 'out', stateTitle) : null;

  return (
    <div class="practice-panel">
      {data.status === 'loading' && <p class="note">Loading cues…</p>}
      {data.status === 'failed' && (
        <div class="failure" role="alert">
          <p>Could not load cues for this step. {data.message}</p>
        </div>
      )}
      {data.status === 'ready' && move && (
        <div class="practice-grid">
          <section class="cue-card" aria-labelledby="cues-heading">
            <h3 id="cues-heading">How to dance it</h3>
            <dl class="cue-list">
              <div>
                <dt>Lead</dt>
                <dd class="move-lead-cue">{move.lead_cue ?? 'No lead cue recorded.'}</dd>
              </div>
              <div>
                <dt>Follow</dt>
                <dd class="move-follow-cue">{move.follow_cue ?? 'No follow cue recorded.'}</dd>
              </div>
            </dl>
          </section>

          <section class="bridge-card" aria-labelledby="connect-heading">
            <h3 id="connect-heading">Why it connects</h3>
            <div class="bridge-items">
              {incoming && (
                <div class="bridge-item" data-direction="in">
                  <p class="bridge-label">{incoming.label}</p>
                  <p class="bridge-cue">{incoming.cue}</p>
                </div>
              )}
              {outgoing && (
                <div class="bridge-item" data-direction="out">
                  <p class="bridge-label">{outgoing.label}</p>
                  <p class="bridge-cue">{outgoing.cue}</p>
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      <ReplacePanel
        ctx={ctx}
        routine={routine}
        step={step}
        moveTitle={moveTitle}
        onReplace={graph.onReplace}
        onStatus={onStatus}
      />
    </div>
  );
}

export interface StepDetailProps {
  routine: Routine;
  step: RoutineStep;
  moveTitle(id: string): string;
  stateTitle(id: string): string;
  graph?: StepGraph;
  song: PlanSong;
  onStatus(message: string): void;
}

export function StepDetail({
  routine,
  step,
  moveTitle,
  stateTitle,
  graph,
  song,
  onStatus,
}: StepDetailProps) {
  const total = routine.steps.length;
  const blocks =
    step.block_count === 2 ? `bars ${step.start_block + 1}–${step.start_block + 2}` : `bar ${step.start_block + 1}`;
  return (
    <section class="detail" aria-labelledby="detail-heading" data-step={step.index} data-move={step.move_id}>
      <div class="detail-head">
        <h2 id="detail-heading">
          <span class="detail-index">
            Step {step.index + 1} of {total}:
          </span>{' '}
          {moveTitle(step.move_id)}
        </h2>
        <p class="detail-sub">
          {step.counts} counts ({blocks}) · {sectionName(step.section_kind)} · {stateTitle(step.entry_state)} →{' '}
          {stateTitle(step.exit_state)}
        </p>
      </div>
      <div class="step-extras">
        <StepExtras
          routine={routine}
          step={step}
          graph={graph}
          song={song}
          moveTitle={moveTitle}
          stateTitle={stateTitle}
          onStatus={onStatus}
        />
      </div>
    </section>
  );
}
