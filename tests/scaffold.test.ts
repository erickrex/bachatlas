import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(root + path);
const readJson = <T>(path: string): T => JSON.parse(read(path).toString('utf-8')) as T;

type PackageJson = {
  engines: { node: string };
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
};
type Lockfile = { packages: Record<string, { version?: string }> };

const pkg = readJson<PackageJson>('package.json');
const lock = readJson<Lockfile>('package-lock.json');
const RELATE_VERSION = '1.4.0';

describe('dependency pins (plan §5.1, R7.3)', () => {
  it('declares every direct dependency with an exact version', () => {
    const all = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const [name, version] of Object.entries(all)) {
      expect(version, name).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  it('pins both Relate packages to exactly 1.4.0 in package.json', () => {
    expect(pkg.dependencies['@relate/relate-wasm']).toBe(RELATE_VERSION);
    expect(pkg.devDependencies['@relate/relate']).toBe(RELATE_VERSION);
  });

  it('resolves Relate and its native platform packages to 1.4.0 in the lockfile', () => {
    const relateEntries = Object.entries(lock.packages).filter(([path]) =>
      path.startsWith('node_modules/@relate/'),
    );
    const names = relateEntries.map(([path]) => path);
    expect(names).toContain('node_modules/@relate/relate');
    expect(names).toContain('node_modules/@relate/relate-wasm');
    // CI runs on ubuntu x64, so the lockfile must carry the Linux binary too.
    expect(names).toContain('node_modules/@relate/relate-linux-x64');
    for (const [path, entry] of relateEntries) {
      expect(entry.version, path).toBe(RELATE_VERSION);
    }
  });

  it('pins the Node.js version in .nvmrc within the engines range', () => {
    const nvmrc = read('.nvmrc').toString('utf-8').trim();
    expect(nvmrc).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.engines.node).toBe(`>=${nvmrc} <${Number(nvmrc.split('.')[0]) + 1}`);
  });
});

describe('seed preservation (plan §4)', () => {
  it('keeps the seed byte-for-byte identical to the audited source hash', () => {
    const audit = readJson<{ source_sha256: string }>('docs/seed_audit.json');
    const digest = createHash('sha256')
      .update(read('bachata_knowledge_base.example.json'))
      .digest('hex');
    expect(digest).toBe(audit.source_sha256);
  });
});
