// Backup (api/src/files/backup.ts): a file row whose blob is missing on disk fails the backup for a REAL
// company (missing > 0 -> drive-backup exits 2, as before) but is only a warning, listed as missingTest
// in the manifest, for a company registered in app.test_companies (seed-trade, clones).
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { exportBackup, type Manifest } from '../src/files/backup.js';
import { existsSync } from 'node:fs';
import { SILHOUETTE_PNG, SILHOUETTE_SHA256 } from '../src/files/silhouette.js';
import { parseMasterKey } from '../src/files/crypto.js';

let t: TestDb;
let real: SeededCompany;
let test: SeededCompany;
let src: string;
const master = parseMasterKey(randomBytes(32).toString('base64'), 'bk1')!;
const dirs: string[] = [];

const addRow = async (c: SeededCompany, onDisk: boolean) => {
  const id = randomUUID();
  const body = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(id)]);
  await t.db.query(
    `INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1,$2,'face','image/jpeg',$3,$4,$5)`,
    [id, c.companyId, body.length, createHash('sha256').update(body).digest('hex'), c.userIds.owner],
  );
  if (onDisk) {
    mkdirSync(join(src, c.companyId), { recursive: true });
    writeFileSync(join(src, c.companyId, id), body);
  }
  return id;
};
const outDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'erp-bk-out-'));
  dirs.push(d);
  return d;
};
const manifestOf = (out: string) => JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')) as Manifest;

beforeAll(async () => {
  t = await createTestDb();
  real = await seedCompany(t, 'Backup real');
  test = await seedCompany(t, 'Backup test');
  await t.db.query('INSERT INTO app.test_companies(company_id) VALUES ($1)', [test.companyId]);
  src = mkdtempSync(join(tmpdir(), 'erp-bk-src-'));
  dirs.push(src);
});
afterAll(async () => {
  await t.db.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('drive backup and missing blobs', () => {
  it('a missing blob of a TEST company is a warning: listed as missingTest, missing stays 0', async () => {
    const okTest = await addRow(test, true);
    const lostTest = await addRow(test, false);
    const okReal = await addRow(real, true);
    // Only the rows of this test matter: compare ids, the other tests add their own rows.
    const out = outDir();
    const r = await exportBackup(t.db, src, out, master);
    const m = manifestOf(out);
    expect(r.missing).toBe(0);
    expect(r.missingTest).toBe(1);
    expect(m.missing).toEqual([]);
    expect(m.missingTest).toEqual([lostTest]);
    expect(m.files.map((f) => f.id)).toEqual(expect.arrayContaining([okTest, okReal]));
    expect(m.files.map((f) => f.id)).not.toContain(lostTest);
  });

  it('a missing blob of a REAL company is still reported in missing (the CLI exits 2)', async () => {
    const lostReal = await addRow(real, false);
    const out = outDir();
    const r = await exportBackup(t.db, src, out, master);
    const m = manifestOf(out);
    expect(r.missing).toBe(1);
    expect(m.missing).toEqual([lostReal]);
    expect(m.missingTest).toHaveLength(1);
  });

  it('a silhouette (face placeholder) row without a blob is written by the backup, in a real company too', async () => {
    const id = randomUUID();
    await t.db.query(
      `INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1,$2,'face','image/png',$3,$4,$5)`,
      [id, real.companyId, SILHOUETTE_PNG.length, SILHOUETTE_SHA256, real.userIds.owner],
    );
    await t.db.query('INSERT INTO public.face_placeholders(company_id, file_id) VALUES ($1,$2)', [real.companyId, id]);
    expect(existsSync(join(src, real.companyId, id))).toBe(false);
    const out = outDir();
    const r = await exportBackup(t.db, src, out, master);
    const m = manifestOf(out);
    expect(existsSync(join(src, real.companyId, id))).toBe(true);
    expect(readFileSync(join(src, real.companyId, id))).toEqual(SILHOUETTE_PNG);
    expect(r.missingPlaceholder).toBe(0);
    expect(m.files.map((f) => f.id)).toContain(id);
    // the earlier real upload with no blob still counts as missing (the CLI exits 2)
    expect(r.missing).toBe(1);
  });
});
