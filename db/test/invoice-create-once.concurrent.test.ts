// 0074 / A3b, PG 16 ONLY: 10 callers send the same invoices.create (same client event id, same
// content) at once -> one draft invoice, one event row, the same id to everyone (the advisory lock of
// app._event_begin, 0047). Fable verdict A3, "missing test".
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany, seedPartners, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

const url = process.env.TEST_DATABASE_URL;
const CALLERS = 10;

describe.skipIf(!url)('create_invoice_once under 10 parallel callers (real Postgres)', () => {
  let t: TestDb;
  let A: SeededCompany;
  let customer = '';
  const conns: Db[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Atelier facture');
    customer = (await seedPartners(t, A)).customer;
    for (let i = 0; i < CALLERS; i++) conns.push(await openPg(t.url as string));
  });
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  it('same event + same content: one draft, one event row, one id', async () => {
    const ev = randomUUID();
    const lines = JSON.stringify([{ description: 'Pose', qty: 1, unit_price_centimes: 12000, vat_rate_bp: 2000 }]);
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
            await c.query<{ v: string }>(`SELECT app.create_invoice_once($1, $2, $3::jsonb, NULL, NULL, NULL)::text AS v`, [ev, customer, lines])
          )[0]!.v;
        } finally {
          await c.exec('COMMIT');
        }
      }),
    );
    expect(new Set(ids).size).toBe(1);
    const n = await t.asAdmin((q) =>
      q<{ inv: number; ev: number }>(
        `SELECT (SELECT count(*)::int FROM invoices WHERE company_id = $1) AS inv,
                (SELECT count(*)::int FROM client_events WHERE company_id = $1 AND client_event_id = $2) AS ev`,
        [A.companyId, ev],
      ),
    );
    expect(n[0]).toEqual({ inv: 1, ev: 1 });
  });
});
