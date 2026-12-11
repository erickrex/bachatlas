// Hero Follow-Along Choreography Stage: beat-locks the active move's reference
// video clip to the song's beat grid (matching playbackRate and seeking within
// the clip whenever audio seeks), shows a live 8-count beat strip, calls out
// the upcoming move and transition cue on counts 5–8, and supports looping a step.
import { useEffect, useMemo, useRef } from 'preact/hooks';
import type { Routine, RoutineStep } from '../planner/routine';
import type { MoveClipPreview } from './data';
import { sectionName } from './TimelineView';
import type { Position, TimelineSong } from './timeline';
import { computeClipSync } from './videoSync';

export interface ChoreographyStageProps {
  routine: Routine;
  song: TimelineSong;
  step: RoutineStep;
  nextStep: RoutineStep | null;
  position: Position;
  playing: boolean;
  loopStep: boolean;
  onToggleLoop(): void;
  moveTitle(id: string): string;
  stateTitle(id: string): string;
  clip: MoveClipPreview | null;
  nextClip: MoveClipPreview | null;
  /** Reviewed CAN_FOLLOW transition cue from `step` to `nextStep`, when available. */
  nextCue: string | null;
}

const COUNTS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
const DRIFT_TOLERANCE_S = 0.16;

export function ChoreographyStage({
  routine,
  song,
  step,
  nextStep,
  position,
  playing,
  loopStep,
  onToggleLoop,
  moveTitle,
  stateTitle,
  clip,
  nextClip,
  nextCue,
}: ChoreographyStageProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastStepKeyRef = useRef<string>('');
  const lastUrlRef = useRef<string | null>(null);

  const sync = useMemo(
    () => (clip ? computeClipSync(song, step, position.time_s, clip.clip) : null),
    [song, step, position.time_s, clip],
  );

  // Beat-lock video playbackRate and currentTime to the song's beat grid,
  // and force reload + seek whenever either step.index OR step.move_id (swap) changes.
  useEffect(() => {
    const el = videoRef.current;
    if (!el || !sync || !clip) {
      lastStepKeyRef.current = `${step.index}:${step.move_id}`;
      lastUrlRef.current = clip?.url ?? null;
      return;
    }

    const stepKey = `${step.index}:${step.move_id}`;
    const stepOrMoveChanged = lastStepKeyRef.current !== stepKey;
    const urlChanged = lastUrlRef.current !== null && lastUrlRef.current !== clip.url;
    lastStepKeyRef.current = stepKey;
    lastUrlRef.current = clip.url;

    if (urlChanged) {
      // Ensure the browser immediately discards the previous clip's frame buffer on in-place swaps.
      try {
        el.load();
      } catch {
        // Ignore in headless/happy-dom environments.
      }
    }

    if (Math.abs(el.playbackRate - sync.playbackRate) > 0.01) {
      el.playbackRate = sync.playbackRate;
    }

    const outOfWindow = el.currentTime < sync.clipStart - 0.05 || el.currentTime > sync.clipEnd + 0.05;
    const drifted = Math.abs(el.currentTime - sync.videoTime) > DRIFT_TOLERANCE_S;

    // Seek immediately when paused/scrubbing, on step/move swap, or if playback drifts out of beat lock.
    if (!playing || stepOrMoveChanged || urlChanged || outOfWindow || drifted) {
      try {
        el.currentTime = sync.videoTime;
      } catch {
        // Ignore seek before metadata is loaded; loadedmetadata handler below applies it.
      }
    }

    if (playing) {
      if (el.paused) {
        const p = el.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } else if (!el.paused) {
      el.pause();
    }
  }, [step.index, step.move_id, clip?.url, playing, sync]);

  // Apply initial aligned seek + playbackRate as soon as a newly switched clip loads metadata.
  const onLoadedMetadata = () => {
    const el = videoRef.current;
    if (!el || !sync) return;
    el.playbackRate = sync.playbackRate;
    try {
      el.currentTime = sync.videoTime;
    } catch {
      // Ignore media seek errors.
    }
    if (playing && el.paused) {
      const p = el.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }
  };

  // Keep standalone video playback (when user clicks the video's own Play control
  // while the song audio is paused) looping strictly inside the verified 8-beat window.
  const onTimeUpdate = () => {
    const el = videoRef.current;
    if (!el || !sync || playing) return;
    if (el.currentTime < sync.clipStart - 0.05 || el.currentTime >= sync.clipEnd - 0.04) {
      try {
        el.currentTime = sync.clipStart;
      } catch {
        // Ignore seek errors.
      }
    }
  };

  const prepPhase = position.count >= 5;
  const total = routine.steps.length;
  const isStateTransition = step.entry_state !== step.exit_state;

  return (
    <div class="stage" data-active-step={step.index} data-active-move={step.move_id}>
      <div class="stage-visual">
        {clip ? (
          <div class="stage-video-wrap" key={`${step.index}-${step.move_id}-${clip.url}`}>
            <video
              ref={videoRef}
              src={clip.url}
              class="stage-video"
              controls
              muted
              playsInline
              preload="auto"
              onLoadedMetadata={onLoadedMetadata}
              onTimeUpdate={onTimeUpdate}
              aria-label={`Beat-synced dance clip for ${moveTitle(step.move_id)}`}
            />
            <span class="stage-badge" aria-hidden="true">
              {sectionName(step.section_kind)} · {step.counts} counts
            </span>
          </div>
        ) : (
          <div
            class="stage-fallback"
            role="img"
            aria-label={`${moveTitle(step.move_id)}: ${stateTitle(step.entry_state)} to ${stateTitle(step.exit_state)}`}
          >
            <span class="stage-badge">
              {sectionName(step.section_kind)} · {step.counts} counts
            </span>
            <p class="stage-fallback-kicker">{isStateTransition ? 'Position transition' : 'Practice move'}</p>
            <p class="stage-fallback-title">{moveTitle(step.move_id)}</p>
            <div class="stage-fallback-flow">
              <span class="state-pill">{stateTitle(step.entry_state)}</span>
              <span class="state-arrow" aria-hidden="true">→</span>
              <span class="state-pill">{stateTitle(step.exit_state)}</span>
            </div>
            <p class="stage-fallback-note">Follow the lead and follow cues below for this hold change.</p>
          </div>
        )}
        {/* Preload the next step's clip so transitions on count 1 switch seamlessly. */}
        {nextClip && nextClip.url !== clip?.url && (
          <video class="stage-preload" src={nextClip.url} preload="auto" muted aria-hidden="true" tabIndex={-1} />
        )}
      </div>

      <div class="stage-hud">
        <div class="stage-header">
          <p class="stage-kicker">
            Step {step.index + 1} of {total} · {sectionName(step.section_kind)}
          </p>
          <h3 class="stage-move-title">{moveTitle(step.move_id)}</h3>
          <p class="stage-states">
            <span class="state-pill">{stateTitle(step.entry_state)}</span>
            <span class="state-arrow" aria-hidden="true">→</span>
            <span class="state-pill">{stateTitle(step.exit_state)}</span>
          </p>
        </div>

        <div class="beat-strip" aria-hidden="true">
          <div class="beat-half">
            {COUNTS.slice(0, 4).map((c) => (
              <span
                key={c}
                class={`beat-pill${position.count === c ? ' active' : ''}${c === 4 ? ' tap' : ''}`}
                data-beat={c}
              >
                {c}
              </span>
            ))}
          </div>
          <span class="beat-divider">·</span>
          <div class="beat-half">
            {COUNTS.slice(4).map((c) => (
              <span
                key={c}
                class={`beat-pill${position.count === c ? ' active' : ''}${c === 8 ? ' tap' : ''}`}
                data-beat={c}
              >
                {c}
              </span>
            ))}
          </div>
        </div>

        <div class={`stage-next${prepPhase && nextStep ? ' cue-now' : ''}`} data-prep={prepPhase ? 'true' : 'false'}>
          {nextStep ? (
            <>
              <p class="stage-next-label">{prepPhase ? 'Prep on 5–8 · Up next' : 'Up next'}</p>
              <p class="stage-next-title">
                Step {nextStep.index + 1}: <strong>{moveTitle(nextStep.move_id)}</strong>
              </p>
              {nextCue && <p class="stage-next-cue">{nextCue}</p>}
            </>
          ) : (
            <>
              <p class="stage-next-label">Final step</p>
              <p class="stage-next-title">
                Finishes in <strong>{stateTitle(step.exit_state)}</strong> on count 8.
              </p>
            </>
          )}
        </div>

        <div class="stage-controls">
          <button
            type="button"
            class={`loop-toggle${loopStep ? ' active' : ''}`}
            aria-pressed={loopStep}
            onClick={onToggleLoop}
          >
            {loopStep ? 'Looping this step' : 'Loop this step'}
          </button>
          {sync && (
            <span class="stage-sync-note" title="Video speed adjusted to match the song's beat grid">
              Beat-synced ({sync.playbackRate.toFixed(2)}×)
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
