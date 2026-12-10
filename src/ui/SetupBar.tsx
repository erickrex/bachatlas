// Setup bar (plan §3, §11; R1.5): level, start position and length, offering
// only the combinations `supportedChoices` proved feasible for the chosen song.
// Every option a select shows, together with the other current values, is one
// of those combinations, so no selectable combination can silently fail.
import { LEVELS } from '../catalog/schema';
import type { SupportedChoice } from '../planner/plan';
import { type Level, lengthsFor, levelsOf, reconcile, type Selection, statesFor } from './choices';
import type { GraphCounts } from './data';

export const levelName = (level: Level) => {
  const name = LEVELS[level];
  return name.charAt(0).toUpperCase() + name.slice(1);
};

export interface SetupBarProps {
  choices: readonly SupportedChoice[];
  selection: Selection;
  onSelection(selection: Selection): void;
  stateTitle(id: string): string;
  /** Seconds of music for the first `blocks` blocks. */
  lengthSeconds(blocks: number): number;
  seedText: string;
  onSeedText(text: string): void;
  /** Null when the seed text is valid. */
  seedError: string | null;
  onGenerate(): void;
  onNewSeed(): void;
  busy: boolean;
}

export function SetupBar(props: SetupBarProps) {
  const { choices, selection, onSelection, stateTitle, lengthSeconds, seedText, onSeedText, seedError, onGenerate, onNewSeed, busy } = props;
  const levels = levelsOf(choices);
  const states = statesFor(choices, selection.max_level);
  const lengths = lengthsFor(choices, selection.max_level, selection.start_state);
  // Changing one field keeps the others where a proven combination allows it.
  const change = (wanted: Partial<Selection>) => {
    const next = reconcile(choices, { ...selection, ...wanted });
    if (next) onSelection(next);
  };
  return (
    <form
      class="setup-bar"
      aria-label="Routine setup"
      onSubmit={(e) => {
        e.preventDefault();
        if (seedError === null && !busy) onGenerate();
      }}
    >
      <div class="field">
        <label for="setup-level">Highest level</label>
        <select id="setup-level" value={String(selection.max_level)} onChange={(e) => change({ max_level: Number(e.currentTarget.value) as Level })}>
          {levels.map((l) => (
            <option key={l} value={String(l)}>
              {levelName(l)}
            </option>
          ))}
        </select>
      </div>
      <div class="field">
        <label for="setup-start">Start position</label>
        <select id="setup-start" value={selection.start_state} onChange={(e) => change({ start_state: e.currentTarget.value })}>
          {states.map((s) => (
            <option key={s} value={s}>
              {stateTitle(s)}
            </option>
          ))}
        </select>
      </div>
      <div class="field">
        <label for="setup-length">Length</label>
        <select id="setup-length" value={String(selection.blocks)} onChange={(e) => change({ blocks: Number(e.currentTarget.value) })}>
          {lengths.map((n) => (
            <option key={n} value={String(n)}>
              {n} blocks ({n * 8} counts, {Math.round(lengthSeconds(n))} s)
            </option>
          ))}
        </select>
      </div>
      <div class="field seed">
        <label for="setup-seed">Seed</label>
        <input
          id="setup-seed"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={seedText}
          aria-invalid={seedError !== null}
          aria-describedby={seedError ? 'setup-seed-error' : undefined}
          onInput={(e) => onSeedText(e.currentTarget.value)}
        />
        {seedError && (
          <p id="setup-seed-error" class="field-error">
            {seedError}
          </p>
        )}
      </div>
      <div class="actions">
        <button type="submit" class="primary" disabled={busy || seedError !== null}>
          Generate
        </button>
        <button type="button" disabled={busy} onClick={onNewSeed}>
          New seed
        </button>
      </div>
    </form>
  );
}

export interface EmptyStateProps {
  counts: GraphCounts;
  approvedMoves: number;
  songTitle: string;
  lengths: readonly number[];
}

/** Shown when no combination is proven feasible. Nothing is relaxed to make one appear. */
export function EmptyState({ counts, approvedMoves, songTitle, lengths }: EmptyStateProps) {
  return (
    <div class="empty" role="status">
      {approvedMoves === 0 ? (
        <p>
          <strong>No reviewed routine is available yet: the catalog has 0 approved moves.</strong> Moves and transitions
          are waiting for instructor review.
        </p>
      ) : (
        <p>
          <strong>No reviewed routine fits “{songTitle}” yet.</strong> With {approvedMoves} approved moves and{' '}
          {counts.can_follow} approved transitions, no level and start position can fill{' '}
          {lengths.length > 0 ? `${lengths.join(', ')} blocks` : 'a supported length'} of this excerpt. Levels, approval
          and section boundaries are never relaxed to make a routine fit.
        </p>
      )}
      <dl class="counts" aria-label="Catalog counts from graph.json">
        <div>
          <dt>Moves</dt>
          <dd>{counts.moves}</dd>
        </div>
        <div>
          <dt>Positions</dt>
          <dd>{counts.states}</dd>
        </div>
        <div>
          <dt>Transitions</dt>
          <dd>{counts.can_follow}</dd>
        </div>
      </dl>
    </div>
  );
}
