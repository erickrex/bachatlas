// Swap the selected step with a move that has reviewed CAN_FOLLOW connections
// to both neighboring moves while keeping exact bar length and routine boundaries.
import { useEffect, useRef, useState } from 'preact/hooks';
import { applyReplacement, type Candidate, type ReplaceContext, replacementCandidates } from '../planner/replace';
import type { Routine, RoutineStep } from '../planner/routine';
import { describeError } from './describe';
import { TraceView } from './TraceView';
import { useLoad } from './useLoad';

/** One applied replacement, kept so the page can highlight the changed path. */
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
      onStatus(`Step ${n} swapped from ${moveTitle(step.move_id)} to ${c.move.title} — both neighboring connections verified.`);
    } catch (err) {
      refused(describeError(err));
    }
  }

  const reasonId = 'replace-reason';
  let control;
  let body = null;
  if (load.status === 'loading') {
    control = (
      <button type="button" class="replace-toggle" disabled aria-describedby={reasonId}>
        Checking compatible swaps…
      </button>
    );
  } else if (load.status === 'failed') {
    control = (
      <>
        <button type="button" class="replace-toggle" disabled aria-describedby={reasonId}>
          Swap this move
        </button>
        <p id={reasonId} class="failure">
          Could not check for alternatives. {load.message}
        </p>
      </>
    );
  } else if (!load.value.ok) {
    const { failure } = load.value;
    control = (
      <>
        <button type="button" class="replace-toggle" disabled aria-describedby={reasonId}>
          No compatible swaps
        </button>
        <p id={reasonId} class="note replace-none-inline" data-code={failure.code}>
          {failure.message}
        </p>
      </>
    );
  } else {
    const { candidates, traces } = load.value;
    const neighborSummary =
      before && after
        ? `Fits between ${moveTitle(before.move_id)} and ${moveTitle(after.move_id)}`
        : after
          ? `Starts in ${candidates[0]!.entry.title} and connects into ${moveTitle(after.move_id)}`
          : before
            ? `Connects from ${moveTitle(before.move_id)} and finishes cleanly`
            : `Fits the routine boundaries`;

    control = (
      <div class="replace-bar">
        <div>
          <h3 id="replace-heading">Swap this move</h3>
          <p class="note">{neighborSummary}</p>
        </div>
        <button
          type="button"
          class="replace-toggle primary-outline"
          aria-expanded={open}
          aria-controls="replace-list"
          disabled={busy !== null}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Hide options' : `Show ${plural(candidates.length, 'compatible move')}`}
        </button>
      </div>
    );
    if (open) {
      body = (
        <div id="replace-list" class="replace-list">
          <ul class="alternatives">
            {candidates.map((c) => (
              <li key={c.move.id} class="alternative" data-move={c.move.id}>
                <div class="alt-head">
                  <h4>{c.move.title}</h4>
                  <button
                    type="button"
                    class="use-move primary"
                    disabled={busy !== null}
                    aria-label={busy === c.move.id ? undefined : `Use this move: ${c.move.title}, for step ${n}`}
                    onClick={() => void use(c)}
                  >
                    {busy === c.move.id ? 'Swapping…' : 'Use this move'}
                  </button>
                </div>
                <div class="alt-cues">
                  {c.incoming && before && (
                    <p class="alt-cue-in">
                      <strong>From {moveTitle(before.move_id)}:</strong> {c.incoming.cue}
                    </p>
                  )}
                  {c.outgoing && after && (
                    <p class="alt-cue-out">
                      <strong>Into {moveTitle(after.move_id)}:</strong> {c.outgoing.cue}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {traces[0] && <TraceView trace={traces[0]} summary="Inspect Relate replacement query" />}
        </div>
      );
    }
  }

  return (
    <section
      class="replace"
      aria-labelledby="replace-heading"
      data-state={load.status === 'ready' ? (load.value.ok ? 'offered' : 'none') : load.status}
    >
      {load.status !== 'ready' || !load.value.ok ? <h3 id="replace-heading">Swap this move</h3> : null}
      {control}
      {body}
    </section>
  );
}
