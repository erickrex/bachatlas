// Graph reads for the selected step (plan §8, §11; R4.1, R4.2, R9.3).
//
// Everything the detail area shows about a step comes from query-pack
// statements run through the worker, each with the trace the worker returned:
// - `move-detail`: the move with its exact entry and exit states;
// - incoming: `explanation` from the previous move, or, for the first step,
//   `first-move` from the routine's start state with the request's filters;
// - outgoing: `explanation` into the next move. The last step has none: it
//   ends in the routine's resting state, which `move-detail` returns.
//
// A missing row is reported, never filled in: for a validated routine every
// connection has an approved pair, so "no row" means the graph and the
// routine disagree.
import {
  bindQuery,
  decodeRows,
  type GraphMove,
  type GraphPair,
  type GraphState,
  type PackStatement,
  type QueryId,
  type QueryRow,
  type QueryTrace,
  traceOf,
} from '../graph/queries.ts';
import type { QueryRunner } from '../planner/plan.ts';
import type { Routine } from '../planner/routine.ts';

/** Run one pack statement and decode it, keeping the trace of what ran. */
export async function runPack<Q extends QueryId>(run: QueryRunner, statement: PackStatement<Q>): Promise<{ rows: QueryRow<Q>[]; trace: QueryTrace }> {
  const result = await run(statement);
  if (result.id !== statement.id || result.statement !== statement.statement) {
    throw new Error(`The graph returned ${result.id} for ${statement.id}`);
  }
  // traceOf refuses any statement that is not the pack's.
  return { rows: decodeRows(statement.id, result), trace: traceOf(result) };
}

export interface MoveDetail {
  move: GraphMove;
  entry: GraphState;
  exit: GraphState;
  trace: QueryTrace;
}

export type Connection =
  /** An approved pair: previous move, the state between them, the pair record and the next move. */
  | { kind: 'pair'; previous: GraphMove; state: GraphState; pair: GraphPair; next: GraphMove; trace: QueryTrace }
  /** The first step: the first-move query returned this move from the start state. */
  | { kind: 'start'; state: GraphState; move: GraphMove; trace: QueryTrace }
  /** The last step: it ends in the routine's resting state. No pair follows. */
  | { kind: 'rest'; state_id: string }
  /** The query returned no row for this connection. */
  | { kind: 'missing'; from: string | null; to: string; trace: QueryTrace };

export interface StepGraphData {
  /** Null when move-detail returned no row. */
  detail: MoveDetail | null;
  detailTrace: QueryTrace;
  incoming: Connection;
  outgoing: Connection;
}

async function connection(run: QueryRunner, from: string, to: string): Promise<Connection> {
  const { rows, trace } = await runPack(run, bindQuery('explanation', { from, to }));
  const row = rows[0];
  if (!row) return { kind: 'missing', from, to, trace };
  return { kind: 'pair', ...row, trace };
}

/** Read everything the detail area shows for step `index`. Rejects only when the graph itself fails. */
export async function loadStepGraph(run: QueryRunner, routine: Routine, index: number): Promise<StepGraphData> {
  const { steps, request } = routine;
  const step = steps[index];
  if (!step) throw new Error(`Step ${index} is not in the routine`);
  const before = steps[index - 1];
  const after = steps[index + 1];

  const incomingPromise: Promise<Connection> = before
    ? connection(run, before.move_id, step.move_id)
    : runPack(
        run,
        bindQuery('first-move', { start_state: request.start_state, max_level: request.max_level, style: request.style, exclude: request.exclude }),
      ).then((first) => {
        const row = first.rows.find((r) => r.move.id === step.move_id);
        return row
          ? { kind: 'start', state: row.entry, move: row.move, trace: first.trace }
          : { kind: 'missing', from: null, to: step.move_id, trace: first.trace };
      });
  const outgoingPromise: Promise<Connection> = after
    ? connection(run, step.move_id, after.move_id)
    : Promise.resolve({ kind: 'rest', state_id: request.end_state });

  const [detailRun, incoming, outgoing] = await Promise.all([
    runPack(run, bindQuery('move-detail', { id: step.move_id })),
    incomingPromise,
    outgoingPromise,
  ]);
  const d = detailRun.rows[0];
  const detail = d ? { ...d, trace: detailRun.trace } : null;
  return { detail, detailTrace: detailRun.trace, incoming, outgoing };
}
