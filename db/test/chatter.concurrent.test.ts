// 0045 / 0046, PG 16 ONLY (real parallel transactions; PGlite has one connection): the same
// client_event_id sent by 10 callers at once gives ONE note / ONE activity and the same id to all.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCatalog, seedCompany, type SeededCatalog, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

const url = process.env.TEST_DATABASE_URL;
const CALLERS = 10;

describe.skipIf(!url)('chatter client_event_id under 10 parallel callers (real Postgres)', () => {
  let t: TestDb;
  let A: SeededCompany;
  let cat: SeededCatalog;
  const conns: Db[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Atelier chatter');
    cat = await seedCatalog(t, A.companyId);
    for (let i = 0; i < CALLERS; i++) conns.push(await openPg(t.url as string));
  });
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  /** Every caller opens its transaction as the owner first, then all run `sql` at once, then commit. */
  async function race(sql: string, params: unknown[]): Promise<string[]> {
    await Promise.all(
      conns.map(async (c) => {
        await c.exec('BEGIN');
        await c.exec('SET LOCAL ROLE app_user');
        await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.owner, A.companyId]);
      }),
    );
    const ids = await Promise.all(
      conns.map(async (c) => {
        try {
          return (await c.query<{ v: string }>(sql, params))[0]!.v;
        } finally {
          await c.exec('COMMIT');
        }
      }),
    );
    return ids;
  }

  it('post_note: one row, one id', async () => {
    const ev = randomUUID();
    const ids = await race(`SELECT app.post_note('item', $1, 'même envoi', $2)::text AS v`, [cat.wood, ev]);
    expect(new Set(ids).size).toBe(1);
    const n = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM record_notes WHERE client_event_id = $1', [ev]));
    expect(n[0]!.n).toBe(1);
  });

  it('plan_activity: one row, one id', async () => {
    const ev = randomUUID();
    const ty = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM activity_types WHERE company_id = $1 AND key = 'todo'`, [A.companyId])))[0]!.id;
    const ids = await race(`SELECT app.plan_activity('item', $1, $2, 's', '', current_date, $3, $4)::text AS v`, [cat.wood, ty, A.userIds.owner, ev]);
    expect(new Set(ids).size).toBe(1);
    const n = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM record_activities WHERE client_event_id = $1', [ev]));
    expect(n[0]!.n).toBe(1);
  });
});
