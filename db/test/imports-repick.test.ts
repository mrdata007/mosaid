// 0222 imports re-pick: another sheet / header line of the SAME file re-stages the same job in place.
// - same file (same sha-256), the author's own unrun job: lines replaced, mapping reset, no new job, so the
//   20-a-day limit is not used (works even at 20)
// - the same reading again (an upload retry): nothing changes, the mapping stays
// - another file -> invalid_event (a new upload, counted); another person / company -> not_found;
//   a job that ran (importing / done) or ended -> invalid_transition
// Test data only: invented companies and values.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
const SHA = 'd'.repeat(64);
const OTHER_SHA = 'e'.repeat(64);

async function one<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<T>(sql, params));
  return rows[0]!;
}
async function err(c: UserCtx, sql: string, params: unknown[] = []): Promise<string> {
  try {
    await t.asUser(c, (q) => q(sql, params));
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
}

const SHEET1 = [
  ['Client Un', 'Fès'],
  ['Client Deux', 'Agadir'],
];
const SHEET2 = [['Ancien client', 'Oujda', 'x']];

/** A staged job of 2 lines; the company's earlier open jobs are ended first (3 open at most). */
async function stagedJob(c: UserCtx): Promise<string> {
  await t.asAdmin((q) => q(`UPDATE import_jobs SET status = 'cancelled' WHERE company_id = $1 AND status NOT IN ('done', 'cancelled', 'expired')`, [c.companyId]));
  const id = randomUUID();
  await one(c, `SELECT app.import_job_create($1, 'customers', 'clients.xlsx', $2, 'xlsx', 'Clients', NULL, '["Nom","Ville"]'::jsonb, 2, 3)`, [id, SHA]);
  await one(c, 'SELECT app.import_job_stage_rows($1, 2, $2::jsonb)', [id, JSON.stringify(SHEET1)]);
  return id;
}
const RESTAGE = `SELECT app.import_job_restage($1, 'customers', $2, 'xlsx', $3, NULL, $4::jsonb, $5, $6) AS v`;
const restage = (c: UserCtx, id: string, sha = SHA, sheet = 'Archive', headers = '["Nom","Ville","Note"]', rows = 1, headerRow = 1) =>
  t.asUser(c, (q) => q<{ v: { id: string; restaged: boolean } }>(RESTAGE, [id, sha, sheet, headers, rows, headerRow])).then((r) => r[0]!.v);
const job = async (id: string) =>
  (
    await t.asAdmin((q) =>
      q<{ status: string; sheet_name: string | null; header_row: number; headers: string[]; row_count: number; mapping: object; mapping_hash: string | null; cells_kept: number[] | null }>(
        'SELECT status, sheet_name, header_row, headers, row_count, mapping, mapping_hash, cells_kept FROM import_jobs WHERE id = $1',
        [id],
      ),
    )
  )[0]!;
const lines = async (id: string) =>
  (await t.asAdmin((q) => q<{ line: number; cells: unknown[] | null }>('SELECT line, cells FROM import_job_rows WHERE job_id = $1 ORDER BY line', [id]))).map((r) => [r.line, r.cells]);
const jobsToday = async (co: SeededCompany) =>
  Number((await t.asAdmin((q) => q<{ n: string }>('SELECT count(*) AS n FROM import_jobs WHERE company_id = $1', [co.companyId])))[0]!.n);

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Repick Fictif A');
  B = await seedCompany(t, 'Repick Fictif B');
});
afterAll(async () => {
  await t.db.close();
});

describe('0222 import_job_restage', () => {
  it('same file, own tested job: re-staged in place, mapping and results reset, no new job', async () => {
    const c = as(A, 'owner');
    const id = await stagedJob(c);
    await one(c, `SELECT app.import_job_set_mapping($1, '{"name":0,"city":1}'::jsonb, '{}'::jsonb)`, [id]);
    const before = await jobsToday(A);
    expect(await restage(c, id)).toEqual({ id, restaged: true });
    expect(await job(id)).toMatchObject({ status: 'uploaded', sheet_name: 'Archive', header_row: 1, headers: ['Nom', 'Ville', 'Note'], row_count: 1, mapping: {}, mapping_hash: null, cells_kept: null });
    expect(await lines(id)).toEqual([]);
    await one(c, 'SELECT app.import_job_stage_rows($1, 2, $2::jsonb)', [id, JSON.stringify(SHEET2)]);
    expect(await lines(id)).toEqual([[2, SHEET2[0]]]);
    expect(await jobsToday(A)).toBe(before);
  });

  it('the same reading again (a retry): nothing changes, the mapping stays', async () => {
    const c = as(A, 'owner');
    const id = await stagedJob(c);
    const hash = (await one<{ h: string }>(c, `SELECT app.import_job_set_mapping($1, '{"name":0}'::jsonb, '{}'::jsonb) AS h`, [id])).h;
    expect(await restage(c, id, SHA, 'Clients', '["Nom","Ville"]', 2, 3)).toEqual({ id, restaged: false });
    expect(await job(id)).toMatchObject({ status: 'mapped', mapping_hash: hash });
    expect(await lines(id)).toHaveLength(2);
  });

  it('at 20 uploads today a re-pick still works; a new upload (another file) is refused', async () => {
    const C = await seedCompany(t, 'Repick Fictif Quota');
    const c = as(C, 'owner');
    const id = await stagedJob(c);
    for (let i = 0; i < 19; i++) {
      const other = randomUUID();
      await one(c, `SELECT app.import_job_create($1, 'customers', 'x.csv', $2, 'csv', NULL, NULL, '["a"]', 1)`, [other, OTHER_SHA]);
      await one(c, 'SELECT app.import_job_cancel($1)', [other]);
    }
    expect(await jobsToday(C)).toBe(20);
    expect(await err(c, `SELECT app.import_upload_check($1, 'customers')`, [id])).toBe('ok');
    expect(await restage(c, id)).toEqual({ id, restaged: true });
    expect(await restage(c, id, SHA, 'Clients', '["Nom","Ville"]', 2, 3)).toEqual({ id, restaged: true });
    expect(await jobsToday(C)).toBe(20);
    expect(await err(c, `SELECT app.import_upload_check(gen_random_uuid(), 'customers')`)).toBe('quota_exceeded');
  });

  it('another file on the job -> invalid_event, nothing changed', async () => {
    const c = as(A, 'owner');
    const id = await stagedJob(c);
    expect(await err(c, RESTAGE, [id, OTHER_SHA, 'Archive', '["Nom"]', 1, 1])).toBe('invalid_event');
    expect(await err(c, `SELECT app.import_job_restage($1, 'suppliers', $2, 'xlsx', 'Archive', NULL, '["Nom"]'::jsonb, 1, 1)`, [id, SHA])).toBe('invalid_event');
    expect(await job(id)).toMatchObject({ sheet_name: 'Clients', row_count: 2 });
    expect(await lines(id)).toHaveLength(2);
  });

  it("another person's job, another company's, an unknown id -> not_found; no data.import -> forbidden_role", async () => {
    const id = await stagedJob(as(A, 'owner'));
    expect(await err(as(A, 'admin'), RESTAGE, [id, SHA, 'Archive', '["Nom"]', 1, 1])).toBe('not_found');
    expect(await err(as(B, 'owner'), RESTAGE, [id, SHA, 'Archive', '["Nom"]', 1, 1])).toBe('not_found');
    expect(await err(as(A, 'owner'), RESTAGE, [randomUUID(), SHA, 'Archive', '["Nom"]', 1, 1])).toBe('not_found');
    expect(await err(as(A, 'ventes'), RESTAGE, [id, SHA, 'Archive', '["Nom"]', 1, 1])).toBe('forbidden_role');
    expect(await lines(id)).toHaveLength(2);
  });

  it('a job that ran or ended -> invalid_transition, its lines kept', async () => {
    const c = as(A, 'owner');
    for (const status of ['importing', 'done']) {
      const id = await stagedJob(c);
      await t.asAdmin((q) => q('UPDATE import_jobs SET status = $2 WHERE id = $1', [id, status]));
      expect(await err(c, RESTAGE, [id, SHA, 'Archive', '["Nom"]', 1, 1]), status).toBe('invalid_transition');
      expect(await lines(id)).toHaveLength(2);
    }
    const cancelled = await stagedJob(c);
    await one(c, 'SELECT app.import_job_cancel($1)', [cancelled]);
    expect(await err(c, RESTAGE, [cancelled, SHA, 'Archive', '["Nom"]', 1, 1])).toBe('invalid_transition');
    const old = await stagedJob(c);
    await t.asAdmin((q) => q(`UPDATE import_jobs SET created_at = now() - interval '25 hours' WHERE id = $1`, [old]));
    expect(await err(c, RESTAGE, [old, SHA, 'Archive', '["Nom"]', 1, 1])).toBe('invalid_transition');
  });

  it('bad input -> invalid_event', async () => {
    const c = as(A, 'owner');
    const id = await stagedJob(c);
    expect(await err(c, RESTAGE, [id, SHA, 'Archive', '[]', 1, 1])).toBe('invalid_event');
    expect(await err(c, RESTAGE, [id, SHA, 'Archive', '["Nom"]', 0, 1])).toBe('invalid_event');
    expect(await err(c, RESTAGE, [id, 'nothex', 'Archive', '["Nom"]', 1, 1])).toBe('invalid_event');
  });
});
