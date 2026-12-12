// 0080, PG 16 ONLY (real parallel transactions; PGlite has one connection):
//   - the same worker put "present" on N different sites for the same day by N callers at once:
//     exactly ONE sheet keeps him (advisory lock per employee and day), the others get worker_busy
//   - the same worker as a half-day on N sites at once: exactly TWO succeed (two half-days = one day)
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

const url = process.env.TEST_DATABASE_URL;
const CALLERS = 6;

describe.skipIf(!url)('pointage under parallel callers (real Postgres)', () => {
  let t: TestDb;
  let A: SeededCompany;
  const sites: string[] = [];
  const conns: Db[] = [];
  let today = '';

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'BTP pointage parallèle');
    const owner = { userId: A.userIds.owner, companyId: A.companyId };
    for (let i = 0; i < CALLERS; i++) {
      const r = await t.asUser(owner, (q) =>
        q<{ v: string }>(`SELECT app.create_chantier_once($1, NULL, $2, NULL, '{}'::jsonb, 'direct', NULL)::text AS v`, [randomUUID(), `Site ${i}`]),
      );
      sites.push(r[0]!.v);
    }
    today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
    for (let i = 0; i < CALLERS; i++) conns.push(await openPg(t.url as string));
  });
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  it('only one device may replace revision 1 of the same site and day', async () => {
    const owner = { userId: A.userIds.owner, companyId: A.companyId };
    const sql = "SELECT app.attendance_sheet_save_once($1,$2,app.today()-1,NULL,NULL,'[]'::jsonb,$3)";
    await t.asUser(owner, q => q(sql, [randomUUID(), sites[0], 0]));
    const results = await Promise.allSettled(conns.slice(0, 2).map(async c => {
      await c.exec('BEGIN');
      try {
        await c.exec('SET LOCAL ROLE app_user');
        await c.query("SELECT set_config('app.user_id',$1,true),set_config('app.company_id',$2,true)", [owner.userId, owner.companyId]);
        await c.query(sql, [randomUUID(), sites[0], 1]);
        await c.exec('COMMIT');
      } catch (error) {
        await c.exec('ROLLBACK');
        throw error;
      }
    }));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(r => r.status === 'rejected')).toMatchObject([{ reason: { message: 'stale' } }]);
    await expect(t.asUser(owner, q => q(sql, [randomUUID(), sites[0], 1]))).rejects.toThrow('stale');
  });

  async function race(employee: string, state: string): Promise<PromiseSettledResult<string>[]> {
    await Promise.all(
      conns.map(async (c) => {
        await c.exec('BEGIN');
        await c.exec('SET LOCAL ROLE app_user');
        await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.owner, A.companyId]);
      }),
    );
    return Promise.allSettled(
      conns.map(async (c, i) => {
        try {
          const v = (
            await c.query<{ v: string }>(
              `SELECT app.attendance_sheet_save_once($1, $2, $3::date, NULL, NULL, $4::jsonb)::text AS v`,
              [randomUUID(), sites[i], today, JSON.stringify([{ employee_id: employee, state }])],
            )
          )[0]!.v;
          await c.exec('COMMIT');
          return v;
        } catch (e) {
          await c.exec('ROLLBACK');
          throw e;
        }
      }),
    );
  }

  const newWorker = async (name: string) =>
    (
      await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) =>
        q<{ v: string }>(`SELECT app.save_employee($1::jsonb)::text AS v`, [JSON.stringify({ display_name: name, face_photo_path: `file:${randomUUID()}` })]),
      )
    )[0]!.v;
  const live = async (employee: string) =>
    (
      await t.asAdmin((q) =>
        q<{ n: number }>(`SELECT count(*)::int AS n FROM attendance_days WHERE employee_id = $1 AND state <> 'absent'`, [employee]),
      )
    )[0]!.n;

  it('present on N sites at once: one wins, the rest worker_busy', async () => {
    const w = await newWorker('Parallèle plein');
    const res = await race(w, 'present');
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of res) if (r.status === 'rejected') expect(String(r.reason)).toMatch(/worker_busy/);
    expect(await live(w)).toBe(1);
  });

  it('half-day on N sites at once: exactly two win', async () => {
    const w = await newWorker('Parallèle demi');
    const res = await race(w, 'demi');
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    for (const r of res) if (r.status === 'rejected') expect(String(r.reason)).toMatch(/worker_busy/);
    expect(await live(w)).toBe(2);
  });
});
