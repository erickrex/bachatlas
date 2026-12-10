// Error text for the page.
import { GraphError } from '../graph/errors.ts';

export function describeError(err: unknown): string {
  if (err instanceof GraphError) {
    const where = err.statementId ? ` in ${err.statementId}` : '';
    return `${err.kind} error${where}: ${err.message}`;
  }
  return err instanceof Error ? err.message : String(err);
}
