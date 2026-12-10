import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { engineDigests, syncRelate } from '../scripts/sync_relate';

const packageDir = fileURLToPath(new URL('../node_modules/@relate/relate-wasm', import.meta.url));
const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('sync_relate (plan §5.1: engine files served unchanged)', () => {
  it('copies relate.js, relate_bg.wasm, trap.js and snippets byte-for-byte', () => {
    const temp = mkdtempSync(join(tmpdir(), 'bachatlas-relate-'));
    temps.push(temp);
    const dest = join(temp, 'relate');
    const copied = syncRelate(packageDir, dest);
    expect([...copied.keys()]).toEqual(
      expect.arrayContaining(['relate.js', 'relate_bg.wasm', 'trap.js']),
    );
    expect([...copied.keys()].some((file) => file.startsWith('snippets'))).toBe(true);
    expect(copied).toEqual(engineDigests(packageDir));
  });
});
