import type { GraphErrorKind, WireError } from './protocol.ts';

export class GraphError extends Error {
  readonly kind: GraphErrorKind;
  readonly statementId: string | undefined;

  constructor(kind: GraphErrorKind, message: string, statementId?: string) {
    super(message);
    this.name = 'GraphError';
    this.kind = kind;
    this.statementId = statementId;
  }

  static fromWire(wire: WireError): GraphError {
    return new GraphError(wire.kind, wire.message, wire.statementId);
  }

  toWire(): WireError {
    return this.statementId === undefined
      ? { kind: this.kind, message: this.message }
      : { kind: this.kind, message: this.message, statementId: this.statementId };
  }
}
