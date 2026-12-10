// The query behind a result (plan §8; R4.2): its ID, title, the exact Cypher
// statement and the bound parameters, exactly as the worker returned them.
// The view only ever renders a QueryTrace from `traceOf`, which refuses a
// statement that differs from the query pack, so nothing here is rebuilt or
// hard-coded.
import type { QueryTrace } from '../graph/queries';

export interface TraceViewProps {
  trace: QueryTrace;
  summary?: string;
}

export function TraceView({ trace, summary = 'Show the Relate query' }: TraceViewProps) {
  return (
    <details class="trace" data-query={trace.id}>
      <summary>
        {summary} <span class="trace-name">({trace.title})</span>
      </summary>
      <dl class="trace-facts">
        <div>
          <dt>Query ID</dt>
          <dd>
            <code class="trace-id">{trace.id}</code>
          </dd>
        </div>
        <div>
          <dt>Purpose</dt>
          <dd>{trace.purpose}</dd>
        </div>
      </dl>
      <p class="trace-label">Cypher statement</p>
      <pre class="trace-statement" tabIndex={0} aria-label={`Cypher statement of ${trace.id}`}>
        <code>{trace.statement}</code>
      </pre>
      <p class="trace-label">Bound parameters</p>
      <pre class="trace-params" tabIndex={0} aria-label={`Bound parameters of ${trace.id}`}>
        <code>{JSON.stringify(trace.params, null, 2)}</code>
      </pre>
    </details>
  );
}
