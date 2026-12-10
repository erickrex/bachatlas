// Block timeline grouped by section (plan §7, §11; R5.1). One block per eight
// counts; a 16-count move spans two blocks. Block buttons seek to the block's
// start; move buttons select the move by seeking to its first block.
import type { RoutineStep } from '../planner/routine';
import type { Position, TimelineGroup } from './timeline';

export const sectionName = (kind: string) => kind.charAt(0).toUpperCase() + kind.slice(1);

export interface TimelineViewProps {
  groups: readonly TimelineGroup[];
  position: Position;
  moveTitle(id: string): string;
  onSeekBlock(block: number): void;
  onSelectStep(step: RoutineStep): void;
}

export function TimelineView({ groups, position, moveTitle, onSeekBlock, onSelectStep }: TimelineViewProps) {
  return (
    <ol class="timeline" aria-label="Routine timeline by section">
      {groups.map((g) => {
        const width = g.end_block - g.start_block;
        const blocks = Array.from({ length: width }, (_, i) => g.start_block + i);
        return (
          <li class="section" key={g.section_id} data-section={g.section_id} style={{ '--blocks': String(width) }}>
            <h3 class="section-label">
              {sectionName(g.kind)}{' '}
              <span class="section-range">
                {width === 1 ? `block ${g.start_block + 1}` : `blocks ${g.start_block + 1} to ${g.end_block}`}
              </span>
            </h3>
            <div class="section-grid">
              {blocks.map((b) => {
                const active = position.block === b;
                return (
                  <button
                    type="button"
                    key={`b${b}`}
                    class="block"
                    data-block={b}
                    style={{ gridColumn: String(b - g.start_block + 1), gridRow: '1' }}
                    aria-current={active ? 'true' : undefined}
                    aria-label={`Block ${b + 1}: seek to its count 1`}
                    // The playing count is drawn by CSS (with empty alternative text), so the
                    // visible text stays part of the accessible name (WCAG 2.5.3). The readout
                    // announces the count.
                    data-count={active ? String(position.count) : undefined}
                    onClick={() => onSeekBlock(b)}
                  >
                    {b + 1}
                  </button>
                );
              })}
              {g.steps.map((s) => {
                const selected = position.step === s.index;
                return (
                  <button
                    type="button"
                    key={`s${s.index}`}
                    class="step"
                    data-step={s.index}
                    data-move={s.move_id}
                    data-blocks={s.block_count}
                    style={{ gridColumn: `${s.start_block - g.start_block + 1} / span ${s.block_count}`, gridRow: '2' }}
                    aria-pressed={selected}
                    onClick={() => onSelectStep(s)}
                  >
                    <span class="step-title">{moveTitle(s.move_id)}</span>
                    <span class="step-meta">
                      {s.counts} counts
                      {s.block_count === 2 ? `, blocks ${s.start_block + 1} and ${s.start_block + 2}` : `, block ${s.start_block + 1}`}
                    </span>
                  </button>
                );
              })}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
