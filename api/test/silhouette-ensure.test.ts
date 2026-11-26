import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { diskStore } from '../src/files/store.js';
import { ensureSilhouette, SILHOUETTE_PNG } from '../src/files/silhouette.js';

describe('ensureSilhouette', () => {
  it('writes the silhouette when missing, replaces an empty marker, keeps a correct file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sil-'));
    const store = diskStore(root);
    const co = randomUUID();
    const missing = randomUUID();
    await ensureSilhouette(store, co, missing);
    expect(await readFile(join(root, co, missing))).toEqual(SILHOUETTE_PNG);

    const marker = randomUUID();
    await mkdir(join(root, co), { recursive: true });
    await writeFile(join(root, co, marker), Buffer.alloc(0));
    await ensureSilhouette(store, co, marker);
    expect(await readFile(join(root, co, marker))).toEqual(SILHOUETTE_PNG);

    await ensureSilhouette(store, co, marker);
    expect(await readFile(join(root, co, marker))).toEqual(SILHOUETTE_PNG);
  });
});
