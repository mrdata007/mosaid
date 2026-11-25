// 0195 imports: the database side of the Excel / CSV import (plan 2026-11-19 D5-D7).
// - data.import: admin template, owner; refused to others (forbidden_role) on every function
// - jobs: create (idempotent on the id, limits 20 a day / 3 open), staged lines, mapping hash,
//   chunk begin / save state rules (replay, stale, invalid_transition), finish deletes the cells
// - RLS: a job for its author and the owner; its lines (cells) for the author only; another company
//   sees nothing; app_user cannot write the tables
// - import_refs: source 'file', claim once (second claim -> false), never across companies
// - purge: cells of ended / old jobs, expired, old jobs deleted
// Test data only: invented companies and values.
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { migrate } from '../src/migrate.js';
import { openPg } from '../src/db.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
const SHA = 'a'.repeat(64);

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

const create = (c: UserCtx, id: string, rows = 3, target = 'customers', sha = SHA) =>
  one<{ v: { id: string; created: boolean; staged: number } }>(
    c,
    `SELECT app.import_job_create($1, $2, 'clients.xlsx', $3, 'xlsx', 'Feuil1', NULL, '["Nom","ICE"]'::jsonb, $4) AS v`,
    [id, target, sha, rows],
  );
const stage = (c: UserCtx, id: string, first: number, rows: unknown[][]) =>
  one<{ n: number }>(c, 'SELECT app.import_job_stage_rows($1, $2, $3::jsonb) AS n', [id, first, JSON.stringify(rows)]);
const setMapping = (c: UserCtx, id: string, mapping: object = { name: 0, ice: 1 }, options: object = {}) =>
  one<{ h: string }>(c, 'SELECT app.import_job_set_mapping($1, $2::jsonb, $3::jsonb) AS h', [id, JSON.stringify(mapping), JSON.stringify(options)]);
const begin = (c: UserCtx, id: string, phase: string, from: number, hash: string, size = 2, target = 'customers') =>
  one<{ v: { replay: boolean; status: string; nextRow: number; rows: { line: number; cells: unknown[] }[] } }>(
    c,
    'SELECT app.import_chunk_begin($1, $2, $3, $4, $5, $6) AS v',
    [id, target, phase, from, size, hash],
  );
const results = (from: number, statuses: string[]) => JSON.stringify(statuses.map((s, i) => ({ line: from + 2 + i, status: s, code: s === 'error' ? 'invalid_ice' : null })));
const save = (c: UserCtx, id: string, phase: string, from: number, hash: string, statuses: string[], fileIssues: unknown[] | null = null) =>
  one<{ v: { replay: boolean; status: string; nextRow: number; counts: Record<string, number> } }>(
    c,
    'SELECT app.import_chunk_save($1, $2, $3, $4, $5::jsonb, $6::jsonb) AS v',
    [id, phase, from, hash, results(from, statuses), fileIssues === null ? null : JSON.stringify(fileIssues)],
  );
const cancel = (c: UserCtx, id: string) => one<{ ok: boolean }>(c, 'SELECT app.import_job_cancel($1) AS ok', [id]);

/** A job of 3 staged lines, mapped. */
async function mappedJob(c: UserCtx): Promise<{ id: string; hash: string }> {
  const id = randomUUID();
  await create(c, id);
  await stage(c, id, 2, [['Client Un', '001234567000089'], ['Client Deux', null], ['Client Trois', 12]]);
  return { id, hash: (await setMapping(c, id)).h };
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Import Fictif A');
  B = await seedCompany(t, 'Import Fictif B');
});
afterAll(async () => {
  await t.db.close();
});

describe('data.import', () => {
  it('accepts the full product limit, and generates consecutive item codes above 9,999', async () => {
    const owner = as(B, 'owner');
    const id = randomUUID();
    expect((await create(owner, id, 20_000, 'items')).v.created).toBe(true);
    await cancel(owner, id);
    expect(await err(owner, `SELECT app.import_job_create(gen_random_uuid(), 'items', 'synthetic.csv', $1, 'csv', NULL, NULL, '["Nom"]', 20001)`, [SHA])).toBe('invalid_event');
    const { unit } = await one<{ unit: string }>(owner, 'SELECT app.save_unit($1::jsonb) AS unit', [{ code: 'W2' }]);
    const saveItem = (code?: string) => one<{ id: string }>(owner, 'SELECT app.save_item($1::jsonb) AS id', [{ base_unit_id: unit, name: 'W2 test', code }]);
    await saveItem('IT-9999');
    const { id: item } = await saveItem();
    expect((await one<{ code: string }>(owner, 'SELECT code FROM items WHERE id = $1', [item])).code).toBe('IT-10000');
  });

  it.each(['0571', '0574'])('upgrades a populated %s catalog and continues numbering within the code limit', { timeout: 120_000 }, async version => {
    const dir = await mkdtemp(join(tmpdir(), 'catalog-preview-'));
    try {
      await cp(MIGRATIONS_DIR, dir, { recursive: true, filter: (path) => !path.endsWith('.sql') || basename(path).slice(0, 4) <= version });
      const old = await createTestDb(dir);
      try {
        const buyer = as(await seedCompany(old, 'Catalogue fictif'), 'owner');
        const [unit] = await old.asUser(buyer, q => q<{ id: string }>('SELECT app.save_unit($1) AS id', [{ code: 'U' }]));
        const save = async (code?: string) => {
          const [item] = await old.asUser(buyer, q => q<{ id: string }>('SELECT app.save_item($1) AS id', [{ code, name: 'Test catalogue', base_unit_id: unit!.id }]));
          const [created] = await old.asUser(buyer, q => q<{ code: string }>('SELECT code FROM items WHERE id = $1', [item!.id]));
          return created!.code;
        };
        const catalog = () => old.asUser(buyer, q => q<{ id: string; code: string }>('SELECT id, code FROM items ORDER BY id'));
        if (version === '0574') {
          await save('IT-0001');
          await save('IT-' + '9'.repeat(37));
          expect(await save()).toBe('IT-1' + '0'.repeat(37));
        } else {
          await save('IT-999999999');
          await save('IT-999999999999999999999-A');
        }
        const historical = await catalog();
        const applied = await migrate(old.db, MIGRATIONS_DIR);
        expect(await catalog()).toEqual(historical);
        expect(applied.filter(v => v <= '0575')).toEqual(['0572', '0573', '0574', '0575'].filter(v => v > version));
        if (version === '0574') {
          expect(await save()).toBe('IT-0002');
          expect(await save()).toBe('IT-0003');
        } else {
          expect(await save()).toBe('IT-1000000000');
          expect(await save()).toBe('IT-1000000001');
          await save('IT-99999999999999999999');
          expect(await save()).toBe('IT-100000000000000000000');
        }
        expect(await migrate(old.db, MIGRATIONS_DIR)).toEqual([]);
      } finally { await old.db.close(); }
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it.skipIf(!process.env.TEST_DATABASE_URL)('serializes concurrent allocations at the 40-character boundary on two PG connections', async () => {
    const owner = as(await seedCompany(t, 'Catalogue concurrent'), 'owner');
    const { unit } = await one<{ unit: string }>(owner, 'SELECT app.save_unit($1) AS unit', [{ code: 'U' }]);
    for (const code of ['IT-0001', 'IT-' + '9'.repeat(37)]) {
      await one(owner, 'SELECT app.save_item($1)', [{ code, name: code, base_unit_id: unit }]);
    }
    const [first, second] = await Promise.all([openPg(t.url!), openPg(t.url!)]);
    try {
      for (const conn of [first, second]) {
        await conn.exec('BEGIN; SET LOCAL ROLE app_user');
        await conn.query("SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)", [owner.userId, owner.companyId]);
      }
      const save = (conn: typeof first, name: string) => conn.query('SELECT app.save_item($1)', [{ name, base_unit_id: unit }]);
      await save(first, 'Concurrent A');
      const [backend] = await second.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const pending = save(second, 'Concurrent B');
      try {
        await expect.poll(async () => {
          const [row] = await t.db.query<{ waiting: boolean }>("SELECT cardinality(pg_blocking_pids($1)) > 0 AS waiting", [backend!.pid]);
          return row!.waiting;
        }).toBe(true);
      } finally {
        await first.exec('COMMIT');
        await pending;
      }
      await second.exec('COMMIT');
      const generated = await t.asUser(owner, q => q<{ code: string }>("SELECT code FROM items WHERE name LIKE 'Concurrent %' ORDER BY name"));
      expect(generated.map(r => r.code)).toEqual(['IT-0002', 'IT-0003']);
    } finally {
      await Promise.all([first.close(), second.close()]);
    }
  });

  it('owner and admin hold it; others are refused on every function', async () => {
    const codes = await t.asAdmin((q) => q<{ c: string }>(`SELECT permission_code AS c FROM template_role_permissions WHERE permission_code = 'data.import'`));
    expect(codes.map((r) => r.c)).toEqual(['data.import']);
    expect(await err(as(A, 'owner'), `SELECT app.import_upload_check(gen_random_uuid(), 'customers')`)).toBe('ok');
    expect(await err(as(A, 'admin'), `SELECT app.import_upload_check(gen_random_uuid(), 'customers')`)).toBe('ok');
    for (const sql of [
      `SELECT app.import_upload_check(gen_random_uuid(), 'customers')`,
      `SELECT app.import_job_create(gen_random_uuid(), 'customers', 'x.csv', '${SHA}', 'csv', NULL, NULL, '["a"]', 1)`,
      `SELECT app.import_job_head(gen_random_uuid())`,
      `SELECT app.import_refs_find('customer', ARRAY['ice:1'])`,
      `SELECT app.import_targets_context()`,
    ]) {
      expect([sql, await err(as(A, 'ventes'), sql)]).toEqual([sql, 'forbidden_role']);
    }
    const p = await one<{ c: boolean; s: boolean }>(as(A, 'owner'), `SELECT connector_safe AS c, shop_safe AS s FROM permissions WHERE code = 'data.import'`);
    expect(p).toEqual({ c: false, s: false });
  });

  it('import_targets_context: the caller codes and the pack switch', async () => {
    const r = await one<{ v: { permissions: string[]; packOn: boolean } }>(as(A, 'admin'), 'SELECT app.import_targets_context() AS v');
    expect(r.v.packOn).toBe(true);
    expect(r.v.permissions).toContain('data.import');
  });
});

describe('jobs', () => {
  it('create is idempotent on the id; another file, target or person on that id -> invalid_event', async () => {
    const id = randomUUID();
    expect((await create(as(A, 'owner'), id)).v).toEqual({ id, created: true, staged: 0 });
    await stage(as(A, 'owner'), id, 2, [['a', 'b']]);
    expect((await create(as(A, 'owner'), id)).v).toEqual({ id, created: false, staged: 1 });
    expect(await err(as(A, 'owner'), `SELECT app.import_job_create($1, 'customers', 'x.csv', $2, 'csv', NULL, NULL, '["a"]', 3)`, [id, 'b'.repeat(64)])).toBe('invalid_event');
    expect(await err(as(A, 'admin'), `SELECT app.import_job_create($1, 'customers', 'x.csv', $2, 'csv', NULL, NULL, '["a"]', 3)`, [id, SHA])).toBe('invalid_event');
    expect(await err(as(B, 'owner'), `SELECT app.import_job_create($1, 'customers', 'x.csv', $2, 'csv', NULL, NULL, '["a"]', 3)`, [id, SHA])).toBe('invalid_event');
    expect(await err(as(B, 'owner'), `SELECT app.import_upload_check($1, 'customers')`, [id])).toBe('invalid_event');
    // the same id answers the pre-body check without counting a limit
    expect(await err(as(A, 'owner'), `SELECT app.import_upload_check($1, 'customers')`, [id])).toBe('ok');
    await cancel(as(A, 'owner'), id);
  });

  it('bad values -> invalid_event; lines never past row_count, never twice', async () => {
    expect(await err(as(A, 'owner'), `SELECT app.import_job_create(gen_random_uuid(), 'Bad Target', 'x', $1, 'csv', NULL, NULL, '["a"]', 1)`, [SHA])).toBe('invalid_event');
    expect(await err(as(A, 'owner'), `SELECT app.import_job_create(gen_random_uuid(), 'customers', 'x', 'nothex', 'csv', NULL, NULL, '["a"]', 1)`)).toBe('invalid_event');
    expect(await err(as(A, 'owner'), `SELECT app.import_job_create(gen_random_uuid(), 'customers', 'x', $1, 'xls', NULL, NULL, '["a"]', 1)`, [SHA])).toBe('invalid_event');
    expect(await err(as(A, 'owner'), `SELECT app.import_job_create(gen_random_uuid(), 'customers', 'x', $1, 'csv', NULL, NULL, '["a"]', 5001)`, [SHA])).toBe('invalid_event');
    const id = randomUUID();
    await create(as(A, 'owner'), id, 2);
    expect(await err(as(A, 'owner'), 'SELECT app.import_job_stage_rows($1, 2, $2::jsonb)', [id, JSON.stringify([['a'], ['b'], ['c']])])).toBe('invalid_event');
    expect((await stage(as(A, 'owner'), id, 2, [['a'], ['b']])).n).toBe(2);
    expect(await err(as(A, 'owner'), 'SELECT app.import_job_stage_rows($1, 3, $2::jsonb)', [id, JSON.stringify([['b']])])).toBe('invalid_event');
    // another person's job is not found
    expect(await err(as(A, 'admin'), 'SELECT app.import_job_stage_rows($1, 2, $2::jsonb)', [id, JSON.stringify([['a']])])).toBe('not_found');
    await cancel(as(A, 'owner'), id);
  });

  it('set_mapping: hash of mapping + options, same values keep the results, a change clears them', async () => {
    const c = as(A, 'owner');
    const { id, hash } = await mappedJob(c);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect((await setMapping(c, id)).h).toBe(hash);
    expect(await err(c, 'SELECT app.import_job_set_mapping($1, $2::jsonb, $3::jsonb)', [id, '{"name": 7}', '{}'])).toBe('invalid_event');
    expect(await err(c, 'SELECT app.import_job_set_mapping($1, $2::jsonb, $3::jsonb)', [id, '{"name": "x"}', '{}'])).toBe('invalid_event');
    expect(await err(c, 'SELECT app.import_job_set_mapping($1, $2::jsonb, $3::jsonb)', [id, '{"Bad Key": 0}', '{}'])).toBe('invalid_event');
    // a full check, then a mapping change -> mapped, results gone
    await save(c, id, 'check', 0, hash, ['ok', 'error'], [{ line: 3, code: 'duplicate_in_file' }]);
    await save(c, id, 'check', 2, hash, ['ok']);
    const h2 = (await setMapping(c, id, { name: 0, ice: null })).h;
    expect(h2).not.toBe(hash);
    const head = await one<{ v: { status: string; nextRow: number; counts: object; fileIssues: unknown[] } }>(c, 'SELECT app.import_job_head($1) AS v', [id]);
    expect(head.v).toMatchObject({ status: 'mapped', nextRow: 0, counts: {}, fileIssues: [] });
    const left = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM import_job_rows WHERE job_id = $1 AND status IS NOT NULL', [id]));
    expect(left[0]!.n).toBe(0);
    await cancel(c, id);
  });

  it('check chunks: from 0 starts, next_row goes on, below is a replay, above / old hash is stale; last -> checked', async () => {
    const c = as(A, 'owner');
    const { id, hash } = await mappedJob(c);
    expect(await err(c, 'SELECT app.import_chunk_begin($1, $2, $3, $4, $5, $6)', [id, 'customers', 'check', 0, 2, 'f'.repeat(64)])).toBe('stale');
    expect(await err(c, 'SELECT app.import_chunk_begin($1, $2, $3, $4, $5, $6)', [id, 'suppliers', 'check', 0, 2, hash])).toBe('not_found');
    const b0 = (await begin(c, id, 'check', 0, hash)).v;
    expect(b0.replay).toBe(false);
    expect(b0.rows.map((r) => r.line)).toEqual([2, 3]);
    expect(b0.rows[0]!.cells).toEqual(['Client Un', '001234567000089']);
    // begin keeps nothing for a check: the save records it
    expect((await save(c, id, 'check', 0, hash, ['ok', 'warning'], [])).v).toMatchObject({ status: 'checking', nextRow: 2, counts: { ok: 1, warning: 1 } });
    expect((await save(c, id, 'check', 0, hash, ['ok', 'warning'], [])).v).toMatchObject({ status: 'checking', nextRow: 2 });
    expect(await err(c, 'SELECT app.import_chunk_save($1, $2, $3, $4, $5::jsonb)', [id, 'check', 3, hash, results(3, ['ok'])])).toBe('stale');
    // a line out of its place, or a run status in a check -> invalid_event
    expect(await err(c, 'SELECT app.import_chunk_save($1, $2, $3, $4, $5::jsonb)', [id, 'check', 2, hash, results(1, ['ok'])])).toBe('invalid_event');
    expect(await err(c, 'SELECT app.import_chunk_save($1, $2, $3, $4, $5::jsonb)', [id, 'check', 2, hash, results(2, ['created'])])).toBe('invalid_event');
    expect((await begin(c, id, 'check', 2, hash)).v.rows.map((r) => r.line)).toEqual([4]);
    expect((await save(c, id, 'check', 2, hash, ['error'])).v).toMatchObject({ status: 'checked', nextRow: 3, counts: { ok: 1, warning: 1, error: 1 } });
    // replays answer the stored state
    expect((await save(c, id, 'check', 2, hash, ['ok'])).v).toMatchObject({ replay: true, status: 'checked', counts: { error: 1 } });
    expect((await begin(c, id, 'check', 2, hash)).v).toMatchObject({ replay: true, rows: [] });
    await cancel(c, id);
  });

  it('run: only from checked with the same hash; importing goes on; done deletes the cells; a done job replays', async () => {
    const c = as(A, 'owner');
    const { id, hash } = await mappedJob(c);
    expect(await err(c, 'SELECT app.import_chunk_begin($1, $2, $3, $4, $5, $6)', [id, 'customers', 'run', 0, 2, hash])).toBe('invalid_transition');
    await save(c, id, 'check', 0, hash, ['ok', 'ok', 'ok'], []);
    expect(await err(c, 'SELECT app.import_chunk_begin($1, $2, $3, $4, $5, $6)', [id, 'customers', 'run', 0, 2, 'e'.repeat(64)])).toBe('stale');
    // one transaction per run chunk, as the API does
    const chunk = (from: number, statuses: string[], finish: boolean) =>
      t.asUser(c, async (q) => {
        const b = (await q<{ v: { replay: boolean; rows: unknown[] } }>('SELECT app.import_chunk_begin($1, $2, $3, $4, $5, $6) AS v', [id, 'customers', 'run', from, 2, hash]))[0]!.v;
        if (b.replay) return b;
        const s = (await q<{ v: object }>('SELECT app.import_chunk_save($1, $2, $3, $4, $5::jsonb) AS v', [id, 'run', from, hash, results(from, statuses)]))[0]!.v;
        if (!finish) return s;
        return (await q<{ v: object }>('SELECT app.import_job_finish($1) AS v', [id]))[0]!.v;
      });
    expect(await chunk(0, ['created', 'already_imported'], false)).toMatchObject({ status: 'importing', nextRow: 2 });
    expect(await chunk(0, ['created', 'created'], false)).toMatchObject({ replay: true, nextRow: 2 });
    expect(await err(c, 'SELECT app.import_job_finish($1)', [id])).toBe('invalid_transition');
    expect(await chunk(2, ['exists'], true)).toMatchObject({ status: 'done', nextRow: 3 });
    expect(await chunk(2, ['exists'], true)).toMatchObject({ replay: true, status: 'done' });
    const cells = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM import_job_rows WHERE job_id = $1 AND cells IS NOT NULL', [id]));
    expect(cells[0]!.n).toBe(0);
    expect(await err(c, 'SELECT app.import_job_set_mapping($1, $2::jsonb, $3::jsonb)', [id, '{}', '{}'])).toBe('invalid_transition');
    expect(await err(c, 'SELECT app.import_job_cancel($1)', [id])).toBe('invalid_transition');
    expect(await err(c, 'SELECT app.import_job_cells($1)', [id])).toBe('invalid_transition');
  });

  it('limits: 3 open jobs, then quota_exceeded; a cancelled one frees a place; 20 a day', async () => {
    const C = await seedCompany(t, 'Import Fictif Limites');
    const c = as(C, 'owner');
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of ids) await create(c, id, 1);
    expect(await err(c, `SELECT app.import_upload_check(gen_random_uuid(), 'customers')`)).toBe('quota_exceeded');
    expect(await err(c, `SELECT app.import_job_create(gen_random_uuid(), 'customers', 'x', $1, 'csv', NULL, NULL, '["a"]', 1)`, [SHA])).toBe('quota_exceeded');
    await cancel(c, ids[0]!);
    expect(await err(c, `SELECT app.import_upload_check(gen_random_uuid(), 'customers')`)).toBe('ok');
    // 20 created today (cancelled ones count): the 21st is refused
    for (let i = 0; i < 17; i++) {
      const id = randomUUID();
      await create(c, id, 1);
      await cancel(c, id);
    }
    expect(await err(c, `SELECT app.import_upload_check(gen_random_uuid(), 'customers')`)).toBe('quota_exceeded');
  });
});

describe('row security', () => {
  it('a job for its author and the owner; lines for the author only; nothing for B; no write grant', async () => {
    const adm = as(A, 'admin');
    const { id } = await mappedJob(adm);
    const jobsSeen = async (c: UserCtx) => (await t.asUser(c, (q) => q<{ id: string }>('SELECT id::text FROM import_jobs WHERE id = $1', [id]))).length;
    const rowsSeen = async (c: UserCtx) => (await t.asUser(c, (q) => q<{ line: number }>('SELECT line FROM import_job_rows WHERE job_id = $1', [id]))).length;
    expect(await jobsSeen(adm)).toBe(1);
    expect(await jobsSeen(as(A, 'owner'))).toBe(1);
    expect(await jobsSeen(as(A, 'ventes'))).toBe(0);
    expect(await jobsSeen(as(B, 'owner'))).toBe(0);
    expect(await rowsSeen(adm)).toBe(3);
    expect(await rowsSeen(as(A, 'owner'))).toBe(0);
    expect(await rowsSeen(as(B, 'owner'))).toBe(0);
    // the owner may read the head through the function only when he is the author; may cancel
    expect(await err(as(A, 'owner'), 'SELECT app.import_job_head($1)', [id])).toBe('not_found');
    expect(await err(as(B, 'owner'), 'SELECT app.import_job_cancel($1)', [id])).toBe('not_found');
    expect(await err(as(A, 'owner'), `UPDATE import_jobs SET status = 'done' WHERE id = '${id}'`)).toMatch(/permission denied/);
    expect(await err(adm, `DELETE FROM import_job_rows WHERE job_id = '${id}'`)).toMatch(/permission denied/);
    expect((await cancel(as(A, 'owner'), id)).ok).toBe(true);
    expect((await cancel(adm, id)).ok).toBe(true);
  });

  it('pack targets are hidden while the pack is off (not_found), back when on', async () => {
    const c = as(A, 'owner');
    const id = randomUUID();
    await create(c, id, 1, 'tender_lines');
    await stage(c, id, 2, [['x']]);
    await t.asUser(c, (q) => q('SELECT app.set_construction_pack(false)'));
    try {
      // the head stays readable (the API's gate answers pack_off); everything else: not_found
      expect(await err(c, 'SELECT app.import_job_head($1)', [id])).toBe('ok');
      expect(await err(c, 'SELECT app.import_job_cells($1)', [id])).toBe('not_found');
      expect(await err(c, 'SELECT app.import_job_set_mapping($1, $2::jsonb, $3::jsonb)', [id, '{}', '{}'])).toBe('not_found');
      expect((await t.asUser(c, (q) => q('SELECT id FROM import_jobs WHERE id = $1', [id]))).length).toBe(0);
    } finally {
      await t.asUser(c, (q) => q('SELECT app.set_construction_pack(true)'));
    }
    expect(await err(c, 'SELECT app.import_job_head($1)', [id])).toBe('ok');
    const packList = await one<{ v: string[] }>(c, 'SELECT app.import_pack_targets() AS v');
    expect(packList.v).toEqual(['tender_lines', 'site_opening_stock']);
    await cancel(c, id);
  });
});

describe('import_refs (source file)', () => {
  it('claim once per key; the second -> false; B never sees A refs; the record must be in the company', async () => {
    const c = as(A, 'owner');
    const { id } = await mappedJob(c);
    const cust = (await one<{ id: string }>(c, `SELECT app.create_customer('Client Ref', 'placeholder:test', '{}'::jsonb)::text AS id`)).id;
    const custB = (await one<{ id: string }>(as(B, 'owner'), `SELECT app.create_customer('Client Ref B', 'placeholder:test', '{}'::jsonb)::text AS id`)).id;
    const claim = (u: UserCtx, job: string, key: string, target: string) =>
      t.asUser(u, (q) => q<{ ok: boolean }>(`SELECT app.import_ref_claim($1, 'customer', $2, $3) AS ok`, [job, key, target])).then((r) => r[0]!.ok);
    expect(await claim(c, id, 'ice:001234567000089', cust)).toBe(true);
    expect(await claim(c, id, 'ice:001234567000089', cust)).toBe(false);
    expect(await err(c, `SELECT app.import_ref_claim($1, 'customer', 'ice:9', $2)`, [id, custB])).toBe('not_found');
    expect(await err(c, `SELECT app.import_ref_claim($1, 'nothing', 'k', $2)`, [id, cust])).toBe('invalid_event');
    const found = await one<{ v: { key: string; targetId: string }[] }>(c, `SELECT app.import_refs_find('customer', ARRAY['ice:001234567000089', 'ice:x']) AS v`);
    expect(found.v).toEqual([{ key: 'ice:001234567000089', targetId: cust }]);
    const inB = await one<{ v: unknown[] }>(as(B, 'owner'), `SELECT app.import_refs_find('customer', ARRAY['ice:001234567000089']) AS v`);
    expect(inB.v).toEqual([]);
    // B claims the same key for its own record: allowed (another company)
    const { id: jobB } = await mappedJob(as(B, 'owner'));
    expect(await claim(as(B, 'owner'), jobB, 'ice:001234567000089', custB)).toBe(true);
    const src = await t.asAdmin((q) => q<{ source: string; job: string }>(`SELECT source, job_id::text AS job FROM import_refs WHERE target_id = $1`, [cust]));
    expect(src).toEqual([{ source: 'file', job: id }]);
    await cancel(c, id);
    await cancel(as(B, 'owner'), jobB);
  });
});

describe('purge', () => {
  it('a done job keeps the cells of its refused lines (refused-lines file) until 24 h; the others go at the end', async () => {
    const C = await seedCompany(t, 'Import Fictif Garde');
    const c = as(C, 'owner');
    const { id, hash } = await mappedJob(c);
    await save(c, id, 'check', 0, hash, ['ok', 'error', 'ok'], []);
    await t.asUser(c, async (q) => {
      await q('SELECT app.import_chunk_begin($1, $2, $3, $4, $5, $6)', [id, 'customers', 'run', 0, 3, hash]);
      await q('SELECT app.import_chunk_save($1, $2, $3, $4, $5::jsonb)', [id, 'run', 0, hash, results(0, ['created', 'error', 'already_imported'])]);
      await q('SELECT app.import_job_finish($1)', [id]);
    });
    const live = async () =>
      (await t.asAdmin((q) => q<{ line: number }>('SELECT line FROM import_job_rows WHERE job_id = $1 AND cells IS NOT NULL ORDER BY line', [id]))).map((r) => r.line);
    expect(await live()).toEqual([3]);
    await t.asAdmin((q) => q('SELECT app.import_purge(90)'));
    expect(await live()).toEqual([3]);
    await t.asAdmin((q) => q(`UPDATE import_jobs SET created_at = now() - interval '25 hours' WHERE id = $1`, [id]));
    await t.asAdmin((q) => q('SELECT app.import_purge(90)'));
    expect(await live()).toEqual([]);
  });

  it('cells of ended and old jobs, expired, old jobs deleted; only the admin login may run it', async () => {
    const C = await seedCompany(t, 'Import Fictif Purge');
    const c = as(C, 'owner');
    const open = await mappedJob(c);
    const old = await mappedJob(c);
    const ancient = await mappedJob(c);
    await t.asAdmin(async (q) => {
      await q(`UPDATE import_jobs SET created_at = now() - interval '25 hours' WHERE id = $1`, [old.id]);
      await q(`UPDATE import_jobs SET created_at = now() - interval '100 days', status = 'done' WHERE id = $1`, [ancient.id]);
    });
    expect(await err(c, 'SELECT app.import_purge(90)')).toMatch(/permission denied/);
    const r = await t.asAdmin((q) => q<{ v: { cellsPurged: number; expired: number; deleted: number } }>('SELECT app.import_purge(90) AS v'));
    expect(r[0]!.v.expired).toBeGreaterThanOrEqual(1);
    expect(r[0]!.v.deleted).toBeGreaterThanOrEqual(1);
    const state = await t.asAdmin((q) =>
      q<{ id: string; status: string; cells: number }>(
        `SELECT j.id::text, j.status, (SELECT count(*)::int FROM import_job_rows r WHERE r.job_id = j.id AND r.cells IS NOT NULL) AS cells
           FROM import_jobs j WHERE j.company_id = $1`,
        [C.companyId],
      ),
    );
    const by = new Map(state.map((s) => [s.id, s]));
    expect(by.get(open.id)).toMatchObject({ status: 'mapped', cells: 3 });
    expect(by.get(old.id)).toMatchObject({ status: 'expired', cells: 0 });
    expect(by.has(ancient.id)).toBe(false);
    expect(await err(c, 'SELECT app.import_job_set_mapping($1, $2::jsonb, $3::jsonb)', [old.id, '{}', '{}'])).toBe('invalid_transition');
    await expect(t.asAdmin((q) => q('SELECT app.import_purge(10)'))).rejects.toThrow('invalid_event');
  });
});
