// Shared helpers for the Node CLI scripts in scripts/.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { initSync } from '@relate/relate-wasm';

/** Deterministic UTF-16 code-unit sort, independent of OS locale. */
export const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export const sha256Hex = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');

export const sha256File = (path: string): string => sha256Hex(readFileSync(path));

/** JSON with object keys sorted at every level and no whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const out = JSON.stringify(value);
    if (out === undefined) throw new Error(`Cannot canonicalize ${typeof value}`);
    return out;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => byCodeUnit(a, b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** The store's bytes and the names of the files beside it, to prove read-only commands changed neither. */
export function storeFingerprint(storePath: string): string {
  return canonicalJson({ sha256: sha256File(storePath), files: readdirSync(dirname(storePath)).sort(byCodeUnit) });
}

/** Mutation counters that are not zero. */
export const nonzeroStats = (stats: Record<string, unknown>): string[] =>
  Object.entries(stats)
    .filter(([, v]) => typeof v === 'number' && v !== 0)
    .map(([k, v]) => `${k} ${String(v)}`);

let wasmInitialized = false;
/** Initialize the in-process Relate WASM module once per Node process. */
export function initWasm(): void {
  if (wasmInitialized) return;
  const require = createRequire(import.meta.url);
  initSync({ module: readFileSync(require.resolve('@relate/relate-wasm/relate_bg.wasm')) });
  wasmInitialized = true;
}
