// 0196 imports BUG-12 (privacy): only the mapped columns' cells stay stored once a test starts.
// - the first test chunk saved (check from 0) blanks every unmapped column, records cells_kept
// - a later remap to a pruned column -> import_column_pruned; among the kept columns it still works
// - import_job_refused_cells: the author's error lines, cells NOT masked, mapped columns only;
//   another person / company -> not_found, no data.import -> forbidden_role, older than 24 h -> []
// - the rows stay unreadable to anyone but the author (RLS)
// - S3-1 import_job_expire_unrun: ends the author's job only while unrun (never an importing one)
// Test data only: invented companies and values.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
const SHA = 'c'.repeat(64);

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
const setMapping = async (c: UserCtx, id: string, mapping: object) =>
  (await one<{ h: string }>(c, `SELECT app.import_job_set_mapping($1, $2::jsonb, '{}'::jsonb) AS h`, [id, JSON.stringify(mapping)])).h;
const results = (from: number, statuses: string[]) => JSON.stringify(statuses.map((s, i) => ({ line: from + 2 + i, status: s, code: s === 'error' ? 'invalid_ice' : null })));
const save = (c: UserCtx, id: string, phase: string, from: number, hash: string, statuses: string[]) =>
  one<{ v: { status: string } }>(c, 'SELECT app.import_chunk_save($1, $2, $3, $4, $5::jsonb) AS v', [id, phase, from, hash, results(from, statuses)]);
const begin = (c: UserCtx, id: string, phase: string, from: number, hash: string, size = 3) =>
  one<{ v: { rows: { line: number; cells: unknown[] }[] } }>(c, `SELECT app.import_chunk_begin($1, 'customers', $2, $3, $4, $5) AS v`, [id, phase, from, size, hash]);
const stored = async (id: string) =>
  (await t.asAdmin((q) => q<{ cells: unknown[] | null }>('SELECT cells FROM import_job_rows WHERE job_id = $1 ORDER BY line', [id]))).map((r) => r.cells);
const kept = async (id: string) => (await t.asAdmin((q) => q<{ k: number[] | null }>('SELECT cells_kept AS k FROM import_jobs WHERE id = $1', [id])))[0]!.k;
const refused = (c: UserCtx, id: string) => one<{ v: { line: number; cells: unknown[] }[] }>(c, 'SELECT app.import_job_refused_cells($1) AS v', [id]);

const LINES = [
  ['Client Un', '001234567000189', 'AB123456', 'note 1'],
  ['Client Deux', '00123456700009', 'CD123456', 'note 2'],
  ['Client Trois', '001234567000289', 'EF123456', 'note 3'],
];

/** A job of 3 lines, 4 columns (the 3rd a CIN-like one), staged by the owner of A. */
async function stagedJob(c: UserCtx): Promise<string> {
  const id = randomUUID();
  await one(c, `SELECT app.import_job_create($1, 'customers', 'clients.csv', $2, 'csv', NULL, NULL, '["Nom","ICE","CIN gérant","Notes"]'::jsonb, 3)`, [id, SHA]);
  await one(c, 'SELECT app.import_job_stage_rows($1, 2, $2::jsonb)', [id, JSON.stringify(LINES)]);
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Prune Fictif A');
  B = await seedCompany(t, 'Prune Fictif B');
});
afterAll(async () => {
  await t.db.close();
});

describe('0196 prune of unmapped cells', () => {
  it('nothing pruned before the test; the first test chunk saved keeps only the mapped columns', async () => {
    const c = as(A, 'owner');
    const id = await stagedJob(c);
    const hash = await setMapping(c, id, { name: 0, ice: 1, city: null });
    expect(await kept(id)).toBeNull();
    expect((await stored(id))[0]).toEqual(LINES[0]);
    await begin(c, id, 'check', 0, hash, 2);
    await save(c, id, 'check', 0, hash, ['ok', 'error']);
    expect(await kept(id)).toEqual([0, 1]);
    expect(await stored(id)).toEqual(LINES.map((l) => [l[0], l[1], null, null]));
    expect(JSON.stringify(await stored(id))).not.toMatch(/[A-Z]{2}123456|note/);
    // the second chunk changes nothing more
    await save(c, id, 'check', 2, hash, ['ok']);
    expect(await kept(id)).toEqual([0, 1]);
    await one(c, 'SELECT app.import_job_cancel($1)', [id]);
  });

  it('a remap to a pruned column is refused; among the kept ones it works and the next test prunes again', async () => {
    const c = as(A, 'owner');
    const id = await stagedJob(c);
    const hash = await setMapping(c, id, { name: 0, ice: 1 });
    await save(c, id, 'check', 0, hash, ['ok', 'ok', 'ok']);
    expect(await err(c, `SELECT app.import_job_set_mapping($1, '{"name": 0, "ice": 2}'::jsonb, '{}'::jsonb)`, [id])).toBe('import_column_pruned');
    expect(await err(c, `SELECT app.import_job_set_mapping($1, '{"name": 0, "ice": 1, "notes": 3}'::jsonb, '{}'::jsonb)`, [id])).toBe('import_column_pruned');
    // the same mapping again, a swap, a subset: fine
    expect(await setMapping(c, id, { name: 0, ice: 1 })).toBe(hash);
    const swapped = await setMapping(c, id, { name: 1, ice: 0 });
    const only = await setMapping(c, id, { name: 0 });
    expect(only).not.toBe(swapped);
    await save(c, id, 'check', 0, only, ['ok', 'ok', 'ok']);
    expect(await kept(id)).toEqual([0]);
    expect((await stored(id))[1]).toEqual(['Client Deux', null, null, null]);
    expect(await err(c, `SELECT app.import_job_set_mapping($1, '{"name": 0, "ice": 1}'::jsonb, '{}'::jsonb)`, [id])).toBe('import_column_pruned');
    await one(c, 'SELECT app.import_job_cancel($1)', [id]);
  });

  it('refused cells after a run: the author only, error lines, not masked, mapped columns only', async () => {
    const c = as(A, 'owner');
    const id = await stagedJob(c);
    // the CIN-like column mapped (customers have no such field: the database does not judge the keys)
    const hash = await setMapping(c, id, { name: 0, ice: 1, idNumber: 2 });
    await save(c, id, 'check', 0, hash, ['ok', 'error', 'ok']);
    await t.asUser(c, async (q) => {
      await q(`SELECT app.import_chunk_begin($1, 'customers', 'run', 0, 3, $2)`, [id, hash]);
      await q('SELECT app.import_chunk_save($1, $2, $3, $4, $5::jsonb)', [id, 'run', 0, hash, results(0, ['created', 'error', 'exists'])]);
      await q('SELECT app.import_job_finish($1)', [id]);
    });
    expect((await refused(c, id)).v).toEqual([{ line: 3, cells: ['Client Deux', '00123456700009', 'CD123456', null] }]);
    // anyone else: not found; no data.import: refused; the rows themselves unreadable
    expect(await err(as(A, 'admin'), 'SELECT app.import_job_refused_cells($1)', [id])).toBe('not_found');
    expect(await err(as(B, 'owner'), 'SELECT app.import_job_refused_cells($1)', [id])).toBe('not_found');
    expect(await err(as(A, 'ventes'), 'SELECT app.import_job_refused_cells($1)', [id])).toBe('forbidden_role');
    for (const who of [as(A, 'admin'), as(B, 'owner')]) {
      const n = await one<{ n: number }>(who, 'SELECT count(*)::int AS n FROM import_job_rows WHERE job_id = $1', [id]);
      expect(n.n).toBe(0);
    }
    // past 24 h (purged or not): nothing
    await t.asAdmin((q) => q(`UPDATE import_jobs SET created_at = now() - interval '25 hours' WHERE id = $1`, [id]));
    expect((await refused(c, id)).v).toEqual([]);
  });

  it('a job not tested yet: refused cells keep only the mapped columns all the same', async () => {
    const c = as(A, 'owner');
    const id = await stagedJob(c);
    await setMapping(c, id, { name: 0 });
    await t.asAdmin((q) => q(`UPDATE import_job_rows SET status = 'error' WHERE job_id = $1 AND line = 2`, [id]));
    expect((await refused(c, id)).v).toEqual([{ line: 2, cells: ['Client Un', null, null, null] }]);
    await one(c, 'SELECT app.import_job_cancel($1)', [id]);
    expect((await refused(c, id)).v).toEqual([]);
  });

  it('S3-1 import_job_expire_unrun: ends an unrun job of the author; an importing / done job is left alone; the user cancel unchanged', async () => {
    const c = as(A, 'owner');
    const expire = async (who: UserCtx, id: string) => (await one<{ v: boolean }>(who, 'SELECT app.import_job_expire_unrun($1) AS v', [id])).v;
    const status = async (id: string) => (await t.asAdmin((q) => q<{ s: string; p: string | null }>('SELECT status AS s, cells_purged_at::text AS p FROM import_jobs WHERE id = $1', [id])))[0]!;
    // uploaded, mapped, checked: ended, cells dropped
    const up = await stagedJob(c);
    expect(await expire(c, up)).toBe(true);
    expect((await status(up)).s).toBe('cancelled');
    expect(await stored(up)).toEqual([null, null, null]);
    expect(await expire(c, up)).toBe(false); // already ended: false, no error
    const checked = await stagedJob(c);
    const h1 = await setMapping(c, checked, { name: 0 });
    await save(c, checked, 'check', 0, h1, ['ok', 'ok', 'ok']);
    expect((await status(checked)).s).toBe('checked');
    expect(await expire(c, checked)).toBe(true);
    // a run started (importing): left alone, cells kept; the user cancel still stops it
    const running = await stagedJob(c);
    const h2 = await setMapping(c, running, { name: 0 });
    await save(c, running, 'check', 0, h2, ['ok', 'ok', 'ok']);
    await t.asUser(c, async (q) => {
      await q(`SELECT app.import_chunk_begin($1, 'customers', 'run', 0, 1, $2)`, [running, h2]);
      await q('SELECT app.import_chunk_save($1, $2, $3, $4, $5::jsonb)', [running, 'run', 0, h2, results(0, ['created'])]);
    });
    expect((await status(running)).s).toBe('importing');
    expect(await expire(c, running)).toBe(false);
    expect(await status(running)).toEqual({ s: 'importing', p: null });
    expect((await stored(running))[1]).toEqual(['Client Deux', null, null, null]);
    // someone else's job (even the owner on an admin's job) / another company: not_found; no data.import: refused
    const adminJob = await stagedJob(as(A, 'admin'));
    expect(await err(c, 'SELECT app.import_job_expire_unrun($1)', [adminJob])).toBe('not_found');
    expect(await err(as(B, 'owner'), 'SELECT app.import_job_expire_unrun($1)', [running])).toBe('not_found');
    expect(await err(as(A, 'ventes'), 'SELECT app.import_job_expire_unrun($1)', [running])).toBe('forbidden_role');
    expect((await one<{ v: boolean }>(c, 'SELECT app.import_job_cancel($1) AS v', [running])).v).toBe(true);
    expect((await status(running)).s).toBe('cancelled');
    await one(as(A, 'admin'), 'SELECT app.import_job_cancel($1)', [adminJob]);
  });

  it('helpers are not callable by app_user', async () => {
    expect(await err(as(A, 'owner'), `SELECT app._import_prune_cells(gen_random_uuid(), '{}'::jsonb)`)).toMatch(/permission denied/);
  });
});
