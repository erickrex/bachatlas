// Every `execute()` result goes through `checkEnvelope` (R8.2, plan §5.1).
// Relate reports parse, planning and execution failures in the envelope's
// `error` field; the JavaScript call itself does not throw.
import { GraphError } from './errors.ts';
import type { Envelope } from './protocol.ts';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Return the envelope if it reports success. Throw a GraphError if its `error`
 * is set, or if it is not a well-formed envelope. A missing `error` key counts
 * as a failure: success is only an explicit `null`.
 */
export function checkEnvelope(value: unknown, statementId: string): Envelope {
  if (!isRecord(value)) {
    throw new GraphError('protocol', 'Relate returned a result that is not an envelope', statementId);
  }
  if (!('error' in value)) {
    throw new GraphError('protocol', 'Relate envelope has no error field', statementId);
  }
  if (value.error !== null) {
    const message = typeof value.error === 'string' ? value.error : JSON.stringify(value.error);
    throw new GraphError('engine', message, statementId);
  }
  const { columns, rows, stats } = value;
  if (
    !Array.isArray(columns) ||
    !columns.every((c) => typeof c === 'string') ||
    !Array.isArray(rows) ||
    !rows.every(isRecord) ||
    !isRecord(stats)
  ) {
    throw new GraphError('protocol', 'Relate envelope is missing columns, rows or stats', statementId);
  }
  return value as unknown as Envelope;
}

/** Parse the JSON text `RelateDb.execute()` returns, then check it. */
export function parseEnvelope(text: string, statementId: string): Envelope {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new GraphError('protocol', 'Relate returned text that is not JSON', statementId);
  }
  return checkEnvelope(value, statementId);
}
