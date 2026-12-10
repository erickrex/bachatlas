// Replace the selected step (plan §9, §11; R3.1–R3.4).
//
// Candidates come from `replacementCandidates`, checked as soon as the step is
// selected so the control can be disabled with the reason when there are none
// (R3.3). Choosing one runs `applyReplacement`, which queries and validates
// again; the page then runs the independent validator once more before it
// shows the changed routine. Nothing is relaxed: when no move fits, the
// routine stays as it is and the reason is shown.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Routine, RoutineStep } from '../planner/routine';
import { applyReplacement, type Candidate, type ReplaceContext, replacementCandidates } from '../planner/replace';
import { describeError } from './describe';
import { energyText, levelText } from './reasons';
import { TraceView } from './TraceView';
import { useLoad } from './useLoad';

/** One applied replacement, kept so the page can say how the routine differs from its seed. */
export interface RoutineEdit {
  index: number;
  from: string;
  to: string;
}

export interface ReplacePanelProps {
  ctx: ReplaceContext;
  routine: Routine;
  step: RoutineStep;
  moveTitle(id: string): string;
  /** Validate and show `next`, the replaced `previous`. Returns null when shown, else why not. */
  onReplace(previous: Routine, next: Routine, edit: RoutineEdit): string | null;
  /** Announce a replacement result (polite live region). */
  onStatus(message: string): void;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function ReplacePanel({ ctx, routine, step, moveTitle, onReplace, onStatus }: ReplacePanelProps) {
  const load = useLoad([routine, step.index], () => replacementCandidates(ctx, routine, step.index));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const activeRef = useRef({ routine, index: step.index });
  activeRef.current = { routine, index: step.index };
  useEffect(() => {
    setOpen(false);
    setBusy(null);
  }, [routine, step.index]);

  const n = step.index + 1;
  const before = routine.steps[step.index - 1];
  const after = routine.steps[step.index + 1];

  async function use(c: Candidate) {
    setBusy(c.move.id);
    const isCurrent = () => activeRef.current.routine === routine && activeRef.current.index === step.index;
    const refused = (why: string) => {
      if (!isCurrent()) return;
      setBusy(null);
      onStatus(`Step ${n} was not replaced. ${why}`);
    };
    try {
      const result = await applyReplacement(ctx, routine, step.index, c.move.id);
      if (!isCurrent()) return;
      if (!result.ok) return refused(result.failure.message);
      const reason = onReplace(routine, result.routine, { index: step.index, from: step.move_id, to: c.move.id });
      if (reason !== null) return refused(reason);
      onStatus(
        `Step ${n} now uses ${c.move.title} instead of ${moveTitle(step.move_id)}. The changed routine passed the independent validator.`,
      );
    } catch (err) {
      refused(describeError(err));
    }
  }

  const reasonId = 'replace-reason';
  let control;
  let body = null;
  if (load.status === 'loading') {
    control = (
      <>
        <button type="button" class="replace-toggle" disabled aria-describedby={reasonId}>
          Replace this move
        </button>
        <p id={reasonId} class="note">
          Checking for reviewed alternatives…
        </p>
      </>
    );
  } else if (load.status === 'failed') {
    control = (
      <>
        <button type="button" class="replace-toggle" disabled aria-describedby={reasonId}>
          Replace this move
        </button>
        <p id={reasonId} class="failure">
          Could not check for alternatives. {load.message}
        </p>
      </>
    );
  } else if (!load.value.ok) {
    const { failure, traces } = load.value;
    control = (
      <>
        <button type="button" class="replace-toggle" disabled aria-describedby={reasonId}>
          Replace this move
        </button>
        <div id={reasonId} class="replace-none" data-code={failure.code}>
          <p>
            <strong>No replacement is available.</strong> {failure.message} The routine stays as it is.
          </p>
          {failure.suggestions.length > 0 && (
            <>
              <p>You could:</p>
              <ul>
                {failure.suggestions.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      </>
    );
    if (traces[0]) body = <TraceView trace={traces[0]} summary="Show the Relate query for alternatives" />;
  } else {
    const { candidates, dropped, traces } = load.value;
    control = (
      <button
        type="button"
        class="replace-toggle"
        aria-expanded={open}
        aria-controls="replace-list"
        disabled={busy !== null}
        onClick={() => setOpen(!open)}
      >
        Replace this move ({plural(candidates.length, 'alternative')})
      </button>
    );
    if (open) {
      const boundaryNote =
        before && after
          ? 'and has reviewed pairs with both neighbours'
          : after
            ? 'keeps the start position, and has a reviewed pair into the next move'
            : before
              ? 'has a reviewed pair from the previous move, and ends in the resting position'
              : 'keeps the start position and ends in the resting position';
      body = (
        <div id="replace-list" class="replace-list">
          <p class="note">
            Each alternative keeps this step’s {step.counts} counts and its place on the timeline, {boundaryNote}.
          </p>
          <ul class="alternatives">
            {candidates.map((c) => (
              <li key={c.move.id} class="alternative" data-move={c.move.id}>
                <h4>{c.move.title}</h4>
                <p class="alt-meta">
                  {c.move.counts} counts, {levelText(c.move.level_rank)}, {energyText(c.move.energy_rank)} energy
                </p>
                <dl class="facts">
                  {c.incoming && before ? (
                    <div>
                      <dt>Cue from {moveTitle(before.move_id)}</dt>
                      <dd class="alt-cue-in">{c.incoming.cue}</dd>
                    </div>
                  ) : (
                    <div>
                      <dt>Starts in</dt>
                      <dd>{c.entry.title}, the start position</dd>
                    </div>
                  )}
                  {c.outgoing && after ? (
                    <div>
                      <dt>Cue into {moveTitle(after.move_id)}</dt>
                      <dd class="alt-cue-out">{c.outgoing.cue}</dd>
                    </div>
                  ) : (
                    <div>
                      <dt>Ends in</dt>
                      <dd>{c.exit.title}, the resting position</dd>
                    </div>
                  )}
                </dl>
                <button
                  type="button"
                  class="use-move"
                  disabled={busy !== null}
                  // The name starts with the visible text (WCAG 2.5.3) and says which move and step.
                  aria-label={busy === c.move.id ? undefined : `Use this move: ${c.move.title}, for step ${n}`}
                  onClick={() => void use(c)}
                >
                  {busy === c.move.id ? 'Checking…' : 'Use this move'}
                </button>
              </li>
            ))}
          </ul>
          {dropped.length > 0 && (
            <p class="note">
              Not offered because the independent validator rejected them: {dropped.map((d) => d.move_id).join(', ')}.
            </p>
          )}
          {traces[0] && <TraceView trace={traces[0]} summary="Show the Relate query for alternatives" />}
        </div>
      );
    }
  }

  return (
    <section class="replace" aria-labelledby="replace-heading" data-state={load.status === 'ready' ? (load.value.ok ? 'offered' : 'none') : load.status}>
      <h3 id="replace-heading">Replace this move</h3>
      {control}
      {body}
    </section>
  );
}
