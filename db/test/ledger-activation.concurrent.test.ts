// Ledger Task 8 (0237), PG 16 ONLY (skipped on PGlite, which has one connection):
// activation while a payment and a stock receipt are in flight, each ends with exactly ONE entry and nobody deadlocks.
//   1. in flight BEFORE: a payment and a receipt are written and not yet committed (their ledger triggers see the ledger off
//      and hold the settings row FOR SHARE); the activation waits for them (FOR UPDATE), they commit, it then replays them.
//   2. in flight DURING: the activation holds the settings row FOR UPDATE; a payment and a receipt started now wait at their
//      trigger, and once it commits they see the ledger live and post themselves; the replay never saw them.
// Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, serviceLine, createInvoice, approveInvoiceText, postInvoice, type InvoicingCo } from './fixtures/invoicing.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('activation next to postings in flight (real Postgres)', () => {
  let t: TestDb;
  const conns: Db[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    for (let i = 0; i < 3; i++) conns.push(await openPg(t.url as string));
  }, 300_000);
  afterEach(async () => {
    for (const c of conns) await c.exec('ROLLBACK').catch(() => undefined);
  });
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  const begin = async (c: Db, co: InvoicingCo, role: 'owner' | 'office' | 'admin', asAdmin = false): Promise<void> => {
    await c.exec('BEGIN');
    if (!asAdmin) await c.exec('SET LOCAL ROLE app_user');
    await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [co.co.userIds[role], co.co.companyId]);
  };
  const company = async (name: string): Promise<InvoicingCo> => {
    const c = await seedInvoicing(t, name);
    await t.asAdmin((q) => q("UPDATE companies SET prices_include_vat = false, cost_basis = 'ht' WHERE id = $1", [c.co.companyId]));
    const inv = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(100000, 'Pose')], '2024-03-01');
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('office'), inv, c.cat.warehouse);
    return c;
  };
  const entries = async (c: InvoicingCo, type: string, id: string): Promise<number> =>
    Number((await t.asAdmin((q) => q<{ n: string }>(`SELECT count(*)::text AS n FROM ledger_entries WHERE company_id = $1 AND source_type = $2 AND source_id = $3`, [c.co.companyId, type, id])))[0]!.n);
  const pay = async (db: Db, c: InvoicingCo): Promise<string> =>
    (await db.query<{ v: string }>(`SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, 5000, '2026-02-02'::date, '{}'::jsonb, NULL, '[]'::jsonb, NULL, NULL)::text AS v`, [c.p.customer]))[0]!.v;
  const receipt = async (db: Db, c: InvoicingCo): Promise<string> =>
    (await db.query<{ id: string }>(
      `SELECT app._post_stock_movement($1, $2, NULL, 'receipt'::app.movement_type, 2::numeric, 20000::bigint, 'test', NULL, NULL, '2026-02-03T10:00:00Z'::timestamptz, 0::bigint)::text AS id`,
      [c.cat.wood, c.cat.warehouse],
    ))[0]!.id;
  const withTimeout = <T>(p: Promise<T>, ms: number, what: string): Promise<T> =>
    Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`timeout: ${what}`)), ms))]);

  it('1. in flight before: the activation waits, then replays both: one entry each, no deadlock', async () => {
    const c = await company('Concurrent avant');
    const [p, r, a] = conns as [Db, Db, Db];
    await begin(p, c, 'office');
    const payment = await pay(p, c);
    await begin(r, c, 'owner', true); // _post_stock_movement is internal: the table owner calls it (as the stock tests do)
    const mv = await receipt(r, c);
    await begin(a, c, 'owner');
    const activation = a.query(`SELECT app.ledger_activate_once($1, '2026-01-01'::date, true)::text AS v`, [randomUUID()]);
    await new Promise((res) => setTimeout(res, 500)); // the activation is now waiting for the share locks
    await p.exec('COMMIT');
    await r.exec('COMMIT');
    await withTimeout(activation, 60_000, 'activation');
    await a.exec('COMMIT');
    expect(await entries(c, 'payment', payment)).toBe(1);
    // monthly stock: the receipt is marked, no entry per movement
    const reason = (await t.asAdmin((q) => q<{ reason: string }>(`SELECT reason FROM ledger_source_events WHERE source_type = 'stock_movement' AND source_id = $1`, [mv])))[0]?.reason;
    expect(reason).toBe('monthly_stock');
    const open = await t.asUser(c.as('owner'), (q) => q<{ code: string; diff_centimes: string }>(`SELECT code, diff_centimes::text FROM app.ledger_checks() WHERE blocking AND diff_centimes <> 0`));
    expect(open).toEqual([]);
  }, 120_000);

  it('2. in flight during: both wait for the activation, then post themselves: one entry each', async () => {
    const c = await company('Concurrent pendant');
    const [p, r, a] = conns as [Db, Db, Db];
    await begin(a, c, 'owner', true); // the table owner can lock the row by hand, as the activation does inside
    // Same order as ledger_activate (0730): the company row FOR NO KEY UPDATE, then the settings row. A receipt takes the
    // company row FOR SHARE first (0728), so it waits there; the payment waits at its trigger on the settings row.
    await a.query('SELECT 1 FROM companies WHERE id = $1 FOR NO KEY UPDATE', [c.co.companyId]);
    await a.query('SELECT 1 FROM ledger_settings WHERE company_id = $1 FOR UPDATE', [c.co.companyId]);
    await begin(p, c, 'office');
    const pPay = pay(p, c); // blocks at its trigger on the settings row
    await begin(r, c, 'owner', true);
    const rMv = receipt(r, c);
    await new Promise((res) => setTimeout(res, 500));
    await a.query(`SELECT app.ledger_activate_once($1, '2026-01-01'::date, true)::text AS v`, [randomUUID()]);
    await a.exec('COMMIT');
    const payment = await withTimeout(pPay, 60_000, 'payment');
    const mv = await withTimeout(rMv, 60_000, 'receipt');
    await p.exec('COMMIT');
    await r.exec('COMMIT');
    expect(await entries(c, 'payment', payment)).toBe(1);
    const reason = (await t.asAdmin((q) => q<{ reason: string }>(`SELECT reason FROM ledger_source_events WHERE source_type = 'stock_movement' AND source_id = $1`, [mv])))[0]?.reason;
    expect(reason).toBe('monthly_stock');
    const open = await t.asUser(c.as('owner'), (q) => q<{ code: string; diff_centimes: string }>(`SELECT code, diff_centimes::text FROM app.ledger_checks() WHERE blocking AND diff_centimes <> 0`));
    expect(open).toEqual([]);
  }, 120_000);
});
