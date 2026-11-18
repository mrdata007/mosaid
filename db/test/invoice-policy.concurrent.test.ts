// 0077, PG 16 ONLY: two drafts on the same order line at the same moment. Each would pass alone
// (3 of 4, policy 'order'); app._invoice_over_order locks the order line BEFORE summing, so the
// second caller waits for the first, then sees its 3 and gets over_invoiced. Without the lock both
// would commit (each sum blind to the other's uncommitted lines).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('two concurrent drafts on one order line (real Postgres)', () => {
  let t: TestDb;
  let c: InvoicingCo;
  let order = '';
  let line = '';
  const conns: Db[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    c = await seedInvoicing(t, 'Atelier concurrent');
    const rows = await t.asUser(c.as('ventes'), (q) =>
      q<{ v: string }>('SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
        c.p.customer,
        JSON.stringify([{ item_id: c.chair, qty: 4, unit_price_centimes: 40000, vat_rate_bp: 2000 }]),
      ]),
    );
    order = rows[0]!.v;
    line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1', [order])))[0]!.id;
    for (let i = 0; i < 2; i++) conns.push(await openPg(t.url as string));
  });
  afterAll(async () => {
    await Promise.all(conns.map((x) => x.close()));
    await t?.db.close();
  });

  it('the second waits on the line lock, then over_invoiced; one draft left', async () => {
    const [a, b] = conns as [Db, Db];
    for (const x of [a, b]) {
      await x.exec('BEGIN');
      await x.exec('SET LOCAL ROLE app_user');
      await x.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [c.co.userIds.ventes, c.co.companyId]);
    }
    const lines = JSON.stringify([{ item_id: c.chair, qty: 3, unit_price_centimes: 40000, vat_rate_bp: 2000, sales_order_line_id: line }]);
    const create = (x: Db) => x.query<{ v: string }>('SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)::text AS v', [c.p.customer, lines, order]);

    await create(a); // holds the order line lock until COMMIT
    const second = create(b).then(
      () => 'passed',
      (e: Error) => e.message,
    );
    // b is really blocked on a lock (not merely late) before a commits.
    let waiting = 0;
    for (let i = 0; i < 100 && waiting === 0; i++) {
      const r = await t.asAdmin((q) =>
        q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%app.create_invoice%'`),
      );
      waiting = r[0]!.n;
      if (waiting === 0) await new Promise((r2) => setTimeout(r2, 50));
    }
    expect(waiting).toBe(1);
    await a.exec('COMMIT');
    expect(await second).toContain('over_invoiced');
    await b.exec('ROLLBACK');

    const n = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT count(*)::int AS n FROM invoices WHERE sales_order_id = $1 AND status <> 'cancelled'`, [order]),
    );
    expect(n[0]!.n).toBe(1);
  });

  // Verdict 0077 (Sonnet): FOR UPDATE on the order lines waited on the KEY SHARE every invoice /
  // delivery line insert takes on its order line (foreign key) -> two drafts deadlocked (40P01).
  // FOR NO KEY UPDATE does not wait on it.
  it('an open transaction holding the FK key-share of an order line does not block a draft (lock_timeout 2 s)', async () => {
    const [a, b] = conns as [Db, Db];
    for (const x of [a, b]) {
      await x.exec('BEGIN');
      await x.exec('SET LOCAL ROLE app_user');
      await x.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [c.co.userIds.ventes, c.co.companyId]);
    }
    await a.exec(`SET LOCAL lock_timeout = '2s'`);
    // b: a draft delivery note line on the order line (KEY SHARE on it), transaction left open.
    await b.query('SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)', [
      c.p.customer,
      JSON.stringify([{ item_id: c.chair, qty: 1, sales_order_line_id: line }]),
      order,
      c.cat.warehouse,
    ]);
    const lines = JSON.stringify([{ item_id: c.chair, qty: 1, unit_price_centimes: 40000, vat_rate_bp: 2000, sales_order_line_id: line }]);
    const r = await a.query<{ v: string }>('SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)::text AS v', [c.p.customer, lines, order]);
    expect(r[0]!.v).toMatch(/^[0-9a-f-]{36}$/);
    await a.exec('ROLLBACK');
    await b.exec('ROLLBACK');
  });

  it('two drafts naming two order lines in opposite orders, at once: both pass, no deadlock (x10)', async () => {
    const o2 = (
      await t.asUser(c.as('ventes'), (q) =>
        q<{ v: string }>('SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
          c.p.customer,
          JSON.stringify([
            { item_id: c.chair, qty: 100, unit_price_centimes: 40000, vat_rate_bp: 2000 },
            { description: 'Pose', qty: 100, unit_price_centimes: 10000, vat_rate_bp: 2000 },
          ]),
        ]),
      )
    )[0]!.v;
    const [l1, l2] = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [o2]))).map(
      (r) => r.id,
    ) as [string, string];
    const chairL = { item_id: c.chair, qty: 1, unit_price_centimes: 40000, vat_rate_bp: 2000, sales_order_line_id: l1 };
    const poseL = { description: 'Pose', qty: 1, unit_price_centimes: 10000, vat_rate_bp: 2000, sales_order_line_id: l2 };
    const [a, b] = conns as [Db, Db];
    for (let round = 0; round < 10; round++) {
      const run = async (x: Db, body: object[]) => {
        await x.exec('BEGIN');
        await x.exec('SET LOCAL ROLE app_user');
        await x.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [c.co.userIds.ventes, c.co.companyId]);
        try {
          await x.query('SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)', [c.p.customer, JSON.stringify(body), o2]);
          await x.exec('COMMIT');
          return 'ok';
        } catch (e) {
          await x.exec('ROLLBACK');
          return (e as Error).message;
        }
      };
      expect(await Promise.all([run(a, [chairL, poseL]), run(b, [poseL, chairL])])).toEqual(['ok', 'ok']);
    }
    const n = await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM invoices WHERE sales_order_id = $1`, [o2]));
    expect(n[0]!.n).toBe(20);
  });
});
