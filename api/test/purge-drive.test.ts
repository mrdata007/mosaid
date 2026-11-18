// 0101 `npm run purge-drive` (api/src/cli/purge-drive.ts) on PGlite with a real disk store in a temp
// folder: the dry run removes nothing (rows, bytes); the real run deletes the rows AND the bytes and
// empties the queue; a file already missing on disk counts as removed; a removal that fails stays
// queued and is retried by the next run (exit code 2 in the CLI).
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { purgeDrive } from '../src/cli/purge-drive.js';
import { diskStore, type FileStore } from '../src/files/store.js';

let t: TestDb;
let A: SeededCompany;
let dir = '';
let store: FileStore;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const as = (role: Role): UserCtx => ({ userId: A.userIds[role], companyId: A.companyId });
async function one<T>(ctx: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(ctx, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}
async function driveFile(ctx: UserCtx, onDisk = true): Promise<string> {
  const id = randomUUID();
  const key = await one<string>(ctx, 'SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)', [`k1:${'A'.repeat(80)}`]);
  await one(ctx, `SELECT app.register_file($1, 'drive', 'application/pdf', 100, $2, 'aesgcm-v1', $3)::text AS v`, [id, sha(id), key]);
  if (onDisk) await store.put(A.companyId, id, Buffer.from(`encrypted bytes of ${id}`));
  return id;
}
const onDisk = (file: string) => existsSync(join(dir, A.companyId, file));
const queued = async () => (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM drive_purge_queue')))[0]!.n;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Purge CLI');
  dir = mkdtempSync(join(tmpdir(), 'erp-purge-'));
  store = diskStore(dir);
});

afterAll(async () => {
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('purge-drive CLI', () => {
  it('dry run: counts, nothing removed; real run: rows and bytes gone, queue empty', async () => {
    const folder = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM drive_folders WHERE company_id = $1 AND system_key = 'ventes'`, [A.companyId])))[0]!.id;
    const binFile = await driveFile(as('ventes'));
    const doc = await one<string>(as('ventes'), 'SELECT app.drive_create_document_once($1, $2, $3, $4, NULL, NULL, NULL, NULL, NULL)::text AS v', [
      randomUUID(),
      folder,
      'Vieux devis',
      binFile,
    ]);
    await t.asUser(as('owner'), (q) => q('SELECT app.drive_trash_document($1)', [doc]));
    const loose = await driveFile(as('ventes'));
    const lostOnDisk = await driveFile(as('ventes'), false);
    const keep = await driveFile(as('ventes'));
    // Back-date: in the bin for 31 days; two uploads 2 days old; one fresh upload stays.
    await t.asAdmin(async (q) => {
      await q(`UPDATE drive_documents SET trashed_at = now() - interval '31 days' WHERE id = $1`, [doc]);
      await q(`UPDATE files SET created_at = now() - interval '3 days' WHERE id = ANY($1::uuid[])`, [[loose, lostOnDisk]]);
    });

    const dry = await purgeDrive(t.db, store, { dryRun: true });
    expect(dry).toMatchObject({ dryRun: true, files: { bin: 1, unattached: 2, refused_id: 0, refused_face: 0, left_worker: 0 }, bytes: 300, removed: 0, stillQueued: 0 });
    expect([onDisk(binFile), onDisk(loose)]).toEqual([true, true]);
    expect((await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM files WHERE id = ANY($1::uuid[])', [[binFile, loose, lostOnDisk]])))[0]!.n).toBe(3);

    const real = await purgeDrive(t.db, store, { dryRun: false });
    expect(real).toMatchObject({ dryRun: false, files: { bin: 1, unattached: 2 }, bytes: 300, removed: 3, stillQueued: 0 });
    expect([onDisk(binFile), onDisk(loose), onDisk(keep)]).toEqual([false, false, true]);
    expect((await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM files WHERE id = ANY($1::uuid[])', [[binFile, loose, lostOnDisk, keep]])))[0]!.n).toBe(1);
    expect(await queued()).toBe(0);
    // Nothing left to do.
    expect(await purgeDrive(t.db, store, { dryRun: false })).toMatchObject({ bytes: 0, removed: 0, stillQueued: 0 });
  });

  it('a removal that fails stays queued; the next run removes it', async () => {
    const f = await driveFile(as('ventes'));
    await t.asAdmin((q) => q(`UPDATE files SET created_at = now() - interval '3 days' WHERE id = $1`, [f]));
    const broken: FileStore = { ...store, remove: async () => Promise.reject(new Error('disk busy')) };
    expect(await purgeDrive(t.db, broken, { dryRun: false })).toMatchObject({ files: { unattached: 1 }, removed: 0, stillQueued: 1 });
    expect(onDisk(f)).toBe(true);
    expect(await purgeDrive(t.db, store, { dryRun: false })).toMatchObject({ bytes: 0, removed: 1, stillQueued: 0 });
    expect(onDisk(f)).toBe(false);
  });

  it('app_user cannot run the purge nor read its queue', async () => {
    await expect(t.asUser(as('owner'), (q) => q('SELECT * FROM app.purge_drive(true)'))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(as('owner'), (q) => q('SELECT * FROM drive_purge_queue'))).rejects.toThrow(/permission denied/);
  });
});
