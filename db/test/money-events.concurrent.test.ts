// 0047, PG 16 ONLY: 10 callers record the same customer payment (same client event id) at once ->
// one payment, one event row, the same id to everyone.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany, seedPartners, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

const url = process.env.TEST_DATABASE_URL;
const CALLERS = 10;

describe.skipIf(!url)('money events under 10 parallel callers (real Postgres)', () => {
  let t: TestDb;
  let A: SeededCompany;
  let customer = '';
  const conns: Db[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Atelier argent');
    customer = (await seedPartners(t, A)).customer;
    for (let i = 0; i < CALLERS; i++) conns.push(await openPg(t.url as string));
  });
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  it('record_customer_payment_once: one payment, one id', async () => {
    const ev = randomUUID();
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
          return (
            await c.query<{ v: string }>(
              `SELECT app.record_customer_payment_once($1, $2, 'transfer', 1000, current_date, '{}'::jsonb, NULL, '[]'::jsonb)::text AS v`,
              [ev, customer],
            )
          )[0]!.v;
        } finally {
          await c.exec('COMMIT');
        }
      }),
    );
    expect(new Set(ids).size).toBe(1);
    const n = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM payments WHERE company_id = $1', [A.companyId]));
    expect(n[0]!.n).toBe(1);
  });
});
