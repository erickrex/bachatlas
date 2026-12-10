// How the selected step connects to its neighbours (plan §8, §11; R4.1–R4.3).
//
// Compatibility and musical scoring are shown apart. The compatibility record
// is the reviewed CAN_FOLLOW pair: its cue, reviewer and date. Pair reasons
// and the planner's ranking terms sit under "Musical scoring, not a
// compatibility requirement": they explain a preference among permitted
// moves, never a permission.
import type { GraphMove, GraphPair } from '../graph/queries';
import type { PlanSong } from '../planner/plan';
import type { RoutineStep } from '../planner/routine';
import { rankingFactors, splitReasons } from './reasons';
import type { Connection } from './stepGraph';
import { TraceView } from './TraceView';

interface ScoringProps {
  pair: GraphPair | null;
  /** The planner's ranking terms, for the connection into the selected step. */
  factors: string[] | null;
}

function Scoring({ pair, factors }: ScoringProps) {
  const scoring = pair ? splitReasons(pair.reasons).scoring : [];
  return (
    <div class="scoring">
      <h5>Musical scoring, not a compatibility requirement</h5>
      {pair &&
        (scoring.length > 0 ? (
          <ul class="reasons">
            {scoring.map((r) => (
              <li key={r.code} data-reason={r.code} data-kind={r.kind}>
                {r.text} <code>{r.code}</code>
              </li>
            ))}
          </ul>
        ) : (
          <p>No musical scoring reasons are recorded for this pair.</p>
        ))}
      {factors && (
        <>
          <p>How the planner ranked this move among the permitted ones:</p>
          <ul class="factors">
            {factors.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function Record({ pair }: { pair: GraphPair }) {
  const { state } = splitReasons(pair.reasons);
  return (
    <div class="record">
      <h5>Compatibility record</h5>
      <p>
        Approved pair <code class="pair-id">{pair.id}</code> with {pair.extra_counts} extra counts. This record, not the shared
        state, permits the connection.
      </p>
      <dl class="facts">
        <div>
          <dt>Review cue</dt>
          <dd class="pair-cue">{pair.cue}</dd>
        </div>
        <div>
          <dt>Reviewed by</dt>
          <dd class="pair-reviewer">{pair.reviewer}</dd>
        </div>
        <div>
          <dt>Reviewed on</dt>
          <dd class="pair-date">{pair.reviewed_at}</dd>
        </div>
      </dl>
      {state.map((r) => (
        <p key={r.code} class="note" data-reason={r.code}>
          {r.text} <code>{r.code}</code>
        </p>
      ))}
    </div>
  );
}

const Kind = ({ children }: { children: string }) => <span class="path-kind">{children}</span>;

export interface ConnectionViewProps {
  direction: 'in' | 'out';
  connection: Connection;
  /** The selected step's move, for the planner's ranking terms. */
  move: GraphMove | null;
  step: RoutineStep;
  song: PlanSong;
  stateTitle(id: string): string;
}

export function ConnectionView({ direction, connection: c, move, step, song, stateTitle }: ConnectionViewProps) {
  const heading = direction === 'in' ? 'Into this step' : 'Out of this step';
  const id = `connection-${direction}`;
  const factors = (pair: GraphPair | null) => (direction === 'in' && move ? rankingFactors(move, pair, step, song) : null);
  return (
    <section class="connection-view" aria-labelledby={id} data-direction={direction} data-kind={c.kind}>
      <h4 id={id}>{heading}</h4>
      {c.kind === 'pair' && (
        <>
          <ol class="path" aria-label="Connection path">
            <li>
              <Kind>{direction === 'in' ? 'Previous move' : 'This move'}</Kind> {c.previous.title}
            </li>
            <li>
              <Kind>Exit state</Kind> {c.state.title}
            </li>
            <li>
              <Kind>{direction === 'in' ? 'This move' : 'Next move'}</Kind> {c.next.title}
            </li>
          </ol>
          <Record pair={c.pair} />
          <Scoring pair={c.pair} factors={factors(c.pair)} />
          <TraceView trace={c.trace} />
        </>
      )}
      {c.kind === 'start' && (
        <>
          <ol class="path" aria-label="Connection path">
            <li>
              <Kind>Start position</Kind> {c.state.title}
            </li>
            <li>
              <Kind>This move</Kind> {c.move.title}
            </li>
          </ol>
          <p>
            The routine starts in the chosen start position, {c.state.title}. No move comes before this one, so no pair
            record is involved: the first-move query returned this move as a reviewed move starting there, within the
            routine’s level, style and exclusions.
          </p>
          <Scoring pair={null} factors={factors(null)} />
          <TraceView trace={c.trace} />
        </>
      )}
      {c.kind === 'rest' && (
        <p>
          This is the last step. It ends in {stateTitle(c.state_id)}, the routine’s resting position, so no pair follows
          it. The move details query above returns its exit state.
        </p>
      )}
      {c.kind === 'missing' && (
        <div class="failure" role="alert">
          <p>
            {c.from === null
              ? `The first-move query did not return ${c.to} from the start position, so this step cannot be explained.`
              : `The graph returned no approved pair from ${c.from} to ${c.to}, so this connection cannot be explained.`}{' '}
            Matching states alone never permit a connection.
          </p>
          <TraceView trace={c.trace} />
        </div>
      )}
    </section>
  );
}
