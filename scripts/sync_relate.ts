// Copy the Relate WASM engine into public/relate/, unchanged (plan §5.1).
//
// The browser integration guide serves relate.js, relate_bg.wasm, trap.js and
// snippets/ as plain files from one directory, so the bundler never rewrites the
// glue. The worker imports them by URL at runtime. public/relate/ is generated
// from the pinned package on every dev and build run and is not committed.
//
// Usage: node scripts/sync_relate.ts
import { cpSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { byCodeUnit, sha256File } from './_shared.ts';

export const RELATE_WASM_VERSION = '1.4.0';

/** The package entries the glue loads from beside itself. */
export const ENGINE_ENTRIES = ['relate.js', 'relate_bg.wasm', 'trap.js', 'snippets'] as const;

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(path) : [path];
  });
}

/** Hashes of every engine file, keyed by its path relative to `root`. */
export function engineDigests(root: string): Map<string, string> {
  const digests = new Map<string, string>();
  for (const entry of ENGINE_ENTRIES) {
    const path = join(root, entry);
    const files = statSync(path).isDirectory() ? listFiles(path) : [path];
    for (const file of files) {
      digests.set(relative(root, file), sha256File(file));
    }
  }
  return new Map([...digests].sort(([a], [b]) => byCodeUnit(a, b)));
}

/**
 * Replace `destDir` with a fresh copy of the engine files from `packageDir`,
 * then prove every copied file is byte-identical to its source.
 */
export function syncRelate(packageDir: string, destDir: string): Map<string, string> {
  const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf-8')) as {
    name: string;
    version: string;
  };
  if (pkg.name !== '@relate/relate-wasm' || pkg.version !== RELATE_WASM_VERSION) {
    throw new Error(
      `sync_relate: expected @relate/relate-wasm ${RELATE_WASM_VERSION}, found ${pkg.name} ${pkg.version}`,
    );
  }
  rmSync(destDir, { recursive: true, force: true });
  for (const entry of ENGINE_ENTRIES) {
    cpSync(join(packageDir, entry), join(destDir, entry), { recursive: true });
  }
  const source = engineDigests(packageDir);
  const copied = engineDigests(destDir);
  const sourceKeys = [...source.keys()].join('\n');
  const copiedKeys = [...copied.keys()].join('\n');
  if (sourceKeys !== copiedKeys) {
    throw new Error('sync_relate: copied file list differs from the package');
  }
  for (const [file, digest] of source) {
    if (copied.get(file) !== digest) {
      throw new Error(`sync_relate: ${file} changed while copying`);
    }
  }
  return copied;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const copied = syncRelate(
    join(root, 'node_modules/@relate/relate-wasm'),
    join(root, 'public/relate'),
  );
  console.log(`sync_relate: copied ${copied.size} engine files to public/relate/ unchanged`);
}
