// Move details and boundary diagrams for the selected step (plan §6.3, §11;
// R9.1, R9.3), from the `move-detail` query: the move node and the exact
// states it starts and ends in.
import type { MoveClipPreview } from './data';
import { PositionDiagram } from './PositionDiagram';
import { energyText, levelText } from './reasons';
import type { MoveDetail } from './stepGraph';
import { TraceView } from './TraceView';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function MovePanel({
  detail,
  clip,
  hideVideo = false,
}: {
  detail: MoveDetail;
  clip?: MoveClipPreview | null;
  hideVideo?: boolean;
}) {
  const { move, entry, exit, trace } = detail;
  const blocks = move.counts === 16 ? 'two blocks' : 'one block';
  return (
    <>
      <section class="move-panel" aria-labelledby="move-panel-heading" data-move={move.id}>
        <h3 id="move-panel-heading">Move: {move.title}</h3>
        {clip && !hideVideo && (
          <figure class="move-video" data-clip={clip.clip.clip_id}>
            <video key={clip.url} src={clip.url} controls playsInline loop muted preload="metadata" />
            <figcaption class="note">
              Reference clip: <code>{clip.clip.clip_id}</code> ({clip.clip.move_label}, ~{clip.clip.estimated_tempo} BPM,
              imported from <code>bachata_buddy</code>).
            </figcaption>
          </figure>
        )}
        <dl class="facts">
          <div>
            <dt>Lead cue</dt>
            <dd class="move-lead-cue">{move.lead_cue ?? 'No lead cue recorded.'}</dd>
          </div>
          <div>
            <dt>Follow cue</dt>
            <dd class="move-follow-cue">{move.follow_cue ?? 'No follow cue recorded.'}</dd>
          </div>
          <div>
            <dt>Prerequisites</dt>
            <dd class="move-prerequisites">{move.prerequisite_notes ?? 'No prerequisite notes.'}</dd>
          </div>
          <div>
            <dt>Counts</dt>
            <dd class="move-counts">
              {move.counts} counts ({blocks})
            </dd>
          </div>
          <div>
            <dt>Level</dt>
            <dd class="move-level">{cap(levelText(move.level_rank))}</dd>
          </div>
          <div>
            <dt>Energy</dt>
            <dd class="move-energy">{cap(energyText(move.energy_rank))}</dd>
          </div>
        </dl>
        <TraceView trace={trace} />
      </section>
      <section class="positions" aria-labelledby="positions-heading">
        <h3 id="positions-heading">Entry and exit positions</h3>
        <p class="note">Seen from above. The diagrams show where the move starts and ends, not the movement in between.</p>
        <div class="diagrams">
          <PositionDiagram label="Entry" state={entry} />
          <PositionDiagram label="Exit" state={exit} />
        </div>
      </section>
    </>
  );
}
