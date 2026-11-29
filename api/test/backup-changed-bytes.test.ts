// Backup (api/src/files/backup.ts), restore drill 2026-11-28: a file whose bytes change under the same id
// (silhouette placeholders) must be copied again, or the copy keeps the old blob while the manifest names
// the new sha256 and the restore fails with restore_mismatch. Disk bytes that do not match their row are
// listed in `mismatch` (real companies only) so the nightly backup fails loudly instead of saying "ok".
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { exportBackup, restoreFile, type Manifest } from '../src/files/backup.js';
import { parseMasterKey } from '../src/files/crypto.js';

let t: TestDb;
let real: SeededCompany;
let test: SeededCompany;
let src: string;
const master = parseMasterKey(randomBytes(32).toString('base64'), 'bk2')!;
const dirs: string[] = [];

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const jpeg = (tag: string) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(tag)]);
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  dirs.push(d);
  return d;
};
const putRow = async (c: SeededCompany, body: Buffer) => {
  const id = randomUUID();
  await t.db.query(
    `INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1,$2,'face','image/jpeg',$3,$4,$5)`,
    [id, c.companyId, body.length, sha(body), c.userIds.owner],
  );
  mkdirSync(join(src, c.companyId), { recursive: true });
  writeFileSync(join(src, c.companyId, id), body);
  return id;
};
/** Replace the bytes on disk and, when `row`, the database row with them (what a regenerated file does). */
const replace = async (c: SeededCompany, id: string, body: Buffer, row: boolean) => {
  writeFileSync(join(src, c.companyId, id), body);
  if (row) await t.db.query('UPDATE public.files SET bytes = $2, sha256 = $3 WHERE id = $1', [id, body.length, sha(body)]);
};

beforeAll(async () => {
  t = await createTestDb();
  real = await seedCompany(t, 'Backup changed real');
  test = await seedCompany(t, 'Backup changed test');
  await t.db.query('INSERT INTO app.test_companies(company_id) VALUES ($1)', [test.companyId]);
  src = tmp('erp-bk2-src-');
});
afterAll(async () => {
  await t.db.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('drive backup: bytes that change under the same id', () => {
  it('a file replaced under the same id is copied again and restores to the new bytes', async () => {
    const out = tmp('erp-bk2-out-');
    const id = await putRow(real, jpeg('old'));
    await exportBackup(t.db, src, out, master);
    const next = jpeg('the new, longer photo bytes');
    await replace(real, id, next, true);
    const r = await exportBackup(t.db, src, out, master);
    expect(r.written).toBeGreaterThanOrEqual(1);
    expect(r.mismatch).toBe(0);
    expect((await restoreFile(out, id, master)).equals(next)).toBe(true);
    // Nothing changed since: the next run writes nothing.
    const again = await exportBackup(t.db, src, out, master);
    expect(again.written).toBe(0);
  });

  it('same size, other bytes: still copied again (the size alone is not trusted)', async () => {
    const out = tmp('erp-bk2-out-');
    const id = await putRow(real, jpeg('AAAA'));
    await exportBackup(t.db, src, out, master);
    await replace(real, id, jpeg('BBBB'), true);
    await exportBackup(t.db, src, out, master);
    expect((await restoreFile(out, id, master)).equals(jpeg('BBBB'))).toBe(true);
  });

  it('a copy made before copiedSha256 existed (stale blob, fresh manifest) is rewritten on the next run', async () => {
    const out = tmp('erp-bk2-out-');
    const id = await putRow(real, jpeg('first'));
    await exportBackup(t.db, src, out, master);
    // Simulate the live state found by the drill: the blob is old, the manifest names the new sha256 and
    // carries no copiedSha256 (written by the previous version of exportBackup).
    const next = jpeg('regenerated');
    await replace(real, id, next, true);
    const m = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')) as Manifest;
    for (const f of m.files) {
      delete f.copiedSha256;
      if (f.id === id) [f.sha256, f.bytes] = [sha(next), next.length];
    }
    writeFileSync(join(out, 'manifest.json'), JSON.stringify(m));
    await expect(restoreFile(out, id, master)).rejects.toThrow('restore_mismatch');
    await exportBackup(t.db, src, out, master);
    expect((await restoreFile(out, id, master)).equals(next)).toBe(true);
  });

  it('disk bytes that do not match their row: listed in mismatch for a real company, not for a test company', async () => {
    const out = tmp('erp-bk2-out-');
    const bad = await putRow(real, jpeg('real ok'));
    const badTest = await putRow(test, jpeg('test ok'));
    await replace(real, bad, jpeg('real changed on disk only'), false);
    await replace(test, badTest, jpeg('test changed on disk only'), false);
    const r = await exportBackup(t.db, src, out, master);
    const m = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')) as Manifest;
    expect(m.mismatch).toContain(bad);
    expect(m.mismatch).not.toContain(badTest);
    expect(r.mismatch).toBe(m.mismatch!.length);
  });
});
