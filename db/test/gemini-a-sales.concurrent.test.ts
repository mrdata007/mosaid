// 0120 (Gemini review group A), PG 16 ONLY: the races and lock orders, with real second connections.
//   H10 a draft in progress on an order makes orders.close / orders.cancel wait, then see it.
//   M3  two invoices from the same delivery note at the same moment: the second waits, then document_linked.
//   H11 delivery post / credit note post lock item cost rows in item_id order (not line order);
//       a payment naming a credit note never waits on it.
// Amounts are test values only.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import type { Role } from '../src/seed.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('group A races (real Postgres)', () => {
  let t: TestDb;
  let c: InvoicingCo;
  const conns: Db[] = [];
  // items in id order: lo < hi
  let lo = '';
  let hi = '';

  async function val<T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
    const rows = await t.asUser(who, (q) => q<{ v: T }>(sql, params));
    return rows[0]!.v;
  }
  const json = (o: unknown) => JSON.stringify(o);
  const line = (item: string, qty: number, ol?: string) => ({
    item_id: item,
    qty,
    unit_price_centimes: 1000,
    vat_rate_bp: 2000,
    ...(ol ? { sales_order_line_id: ol } : {}),
  });
  async function order(lines: object[]): Promise<{ id: string; lines: string[] }> {
    const id = await val<string>(c.as('ventes'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [c.p.customer, json(lines)]);
    const rows = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [id]));
    return { id, lines: rows.map((r) => r.id) };
  }
  const newNote = (o: { id: string } | null, lines: object[]) =>
    val<string>(c.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
      c.p.customer,
      json(lines),
      o?.id ?? null,
      c.cat.warehouse,
    ]);
  const draft = (o: { id: string } | null, lines: object[]) =>
    val<string>(c.as('ventes'), 'SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)::text AS v', [c.p.customer, json(lines), o?.id ?? null]);
  const post = (id: string) => t.asUser(c.as('office'), (q) => q('SELECT app.post_invoice($1, $2)', [id, c.cat.warehouse]));

  async function begin(x: Db, role: Role): Promise<void> {
    await x.exec('BEGIN');
    await x.exec('SET LOCAL ROLE app_user');
    await x.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [c.co.userIds[role], c.co.companyId]);
  }
  /** Waits until exactly one backend running `like` is blocked on a lock. */
  async function blocked(like: string): Promise<number> {
    let n = 0;
    for (let i = 0; i < 100 && n === 0; i++) {
      const r = await t.asAdmin((q) =>
        q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE $1`, [`%${like}%`]),
      );
      n = r[0]!.n;
      if (n === 0) await new Promise((r2) => setTimeout(r2, 50));
    }
    return n;
  }
  const outcome = (p: Promise<unknown>) =>
    p.then(
      () => 'passed',
      (e: Error) => e.message,
    );

  beforeAll(async () => {
    t = await createTestDb();
    c = await seedInvoicing(t, 'Atelier Gemini A concurrent');
    [lo, hi] = [c.chair, c.cat.screw].sort() as [string, string];
    await t.asUser(c.as('owner'), async (q) => {
      await q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 500, 500000, 'test', NULL)`, [c.chair, c.cat.warehouse]);
      await q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 500, 50000, 'test', NULL)`, [c.cat.screw, c.cat.warehouse]);
    });
    const first = await draft(null, [{ description: 'Pose', qty: 1, unit_price_centimes: 10000, vat_rate_bp: 2000 }]);
    await approveInvoiceText(t, c, first);
    await t.asUser(c.as('office'), (q) => q('SELECT app.post_invoice($1, NULL)', [first]));
    for (let i = 0; i < 3; i++) conns.push(await openPg(t.url as string));
  });
  // A failed expectation must not leave a connection inside a transaction for the next test.
  afterEach(async () => {
    for (const x of conns) await x.exec('ROLLBACK').catch(() => undefined);
  });
  afterAll(async () => {
    await Promise.all(conns.map((x) => x.close()));
    await t?.db.close();
  });

  it('H10: orders.close waits for a draft being made on the order, then over_invoiced (order stays open)', async () => {
    const [a, b] = conns as [Db, Db];
    const o = await order([line(c.chair, 5)]);
    await begin(a, 'ventes');
    await begin(b, 'ventes');
    await a.query('SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)', [c.p.customer, json([line(c.chair, 5, o.lines[0])]), o.id]);
    const closing = outcome(b.query('SELECT app.close_sales_order($1)', [o.id]));
    expect(await blocked('app.close_sales_order')).toBe(1);
    await a.exec('COMMIT');
    expect(await closing).toContain('over_invoiced');
    await b.exec('ROLLBACK');
    const s = await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM sales_orders WHERE id = $1', [o.id]));
    expect(s[0]!.s).toBe('open');
  });

  it('H10: a draft started while orders.cancel holds the order waits, then invalid_transition (no draft on a cancelled order)', async () => {
    const [a, b] = conns as [Db, Db];
    const o = await order([line(c.chair, 2)]);
    await begin(a, 'ventes');
    await begin(b, 'ventes');
    await b.query('SELECT app.cancel_sales_order($1)', [o.id]);
    const creating = outcome(a.query('SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)', [c.p.customer, json([line(c.chair, 2, o.lines[0])]), o.id]));
    expect(await blocked('app.create_invoice')).toBe(1);
    await b.exec('COMMIT');
    expect(await creating).toContain('invalid_transition');
    await a.exec('ROLLBACK');
    const n = await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM invoices WHERE sales_order_id = $1`, [o.id]));
    expect(n[0]!.n).toBe(0);
  });

  it('M3: two invoices from one delivery note at once: the second waits, then document_linked', async () => {
    const [a, b] = conns as [Db, Db];
    // order 8, note 4: two invoices of 4 stay under the ordered 8, so only the note lock stops the second.
    const o = await order([line(c.chair, 8)]);
    const dn = await newNote(o, [{ item_id: c.chair, qty: 4, sales_order_line_id: o.lines[0] }]);
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.post_delivery_note($1)', [dn]));
    await begin(a, 'ventes');
    await begin(b, 'ventes');
    await a.query('SELECT app.create_invoice_from_delivery_notes($1::uuid[])', [[dn]]);
    const second = outcome(b.query('SELECT app.create_invoice_from_delivery_notes($1::uuid[])', [[dn]]));
    expect(await blocked('app.create_invoice_from_delivery_notes')).toBe(1);
    await a.exec('COMMIT');
    expect(await second).toContain('document_linked');
    await b.exec('ROLLBACK');
  });

  // Deterministic lock-order proof: a holds the LOWER item's cost row; b posts a document whose
  // lines are [higher, lower]. Locking in item_id order, b waits on the lower row WITHOUT holding
  // the higher one, so c can still move the higher item (lock_timeout 2 s). In line order b would
  // hold the higher row and c would time out (the deadlock half).
  async function lockOrderProof(postSql: string, postArg: string, like: string): Promise<void> {
    const [a, b, d] = conns as [Db, Db, Db];
    await begin(a, 'owner');
    await begin(b, 'office');
    await begin(d, 'owner');
    await a.query(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 1, 100, 'test', NULL)`, [lo, c.cat.warehouse]);
    const posting = outcome(b.query(postSql, [postArg]));
    expect(await blocked(like)).toBe(1);
    await d.exec(`SET LOCAL lock_timeout = '2s'`);
    const other = await outcome(d.query(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 1, 100, 'test', NULL)`, [hi, c.cat.warehouse]));
    await d.exec('ROLLBACK');
    await a.exec('ROLLBACK');
    expect(await posting).toBe('passed');
    await b.exec('ROLLBACK');
    expect(other).toBe('passed');
  }

  it('H11/M2: delivery post locks item cost rows in item_id order, not line order', async () => {
    const dn = await newNote(null, [
      { item_id: hi, qty: 1 },
      { item_id: lo, qty: 1 },
    ]);
    await lockOrderProof('SELECT app.post_delivery_note($1)', dn, 'app.post_delivery_note');
  });

  it('H11: delivery cancel locks item cost rows in item_id order, not movement order', async () => {
    const dn = await newNote(null, [
      { item_id: hi, qty: 1 },
      { item_id: lo, qty: 1 },
    ]);
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.post_delivery_note($1)', [dn]));
    await lockOrderProof(`SELECT app.cancel_delivery_note($1, 'erreur')`, dn, 'app.cancel_delivery_note');
  });

  it('H11: credit note post locks item cost rows in item_id order, not line order', async () => {
    const inv = await draft(null, [line(hi, 2), line(lo, 2)]);
    await post(inv);
    const ils = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv]))).map(
      (r) => r.id,
    );
    const cn = await val<string>(c.as('ventes'), 'SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [
      inv,
      json(ils.map((id) => ({ invoice_line_id: id, qty: 1, return_to: 'stock' }))),
    ]);
    await lockOrderProof('SELECT app.post_credit_note($1)', cn, 'app.post_credit_note');
  });

  it('H11: a payment naming a credit note that is being posted answers invalid_event at once (no wait on it)', async () => {
    const [a, b] = conns as [Db, Db];
    const inv = await draft(null, [line(c.chair, 1)]);
    await post(inv);
    const il = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
    const cn = await val<string>(c.as('ventes'), 'SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [inv, json([{ invoice_line_id: il, qty: 1 }])]);
    await begin(a, 'office');
    await begin(b, 'owner');
    await a.query('SELECT app.post_credit_note($1)', [cn]); // holds the credit note and its invoice
    await b.exec(`SET LOCAL lock_timeout = '2s'`);
    const paid = await outcome(
      b.query(
        `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, 100, app.today(), '{}'::jsonb, NULL, $2::jsonb, NULL, NULL)`,
        [c.p.customer, json([{ document_id: cn, amount_centimes: 100 }])],
      ),
    );
    expect(paid).toContain('invalid_event');
    await b.exec('ROLLBACK');
    await a.exec('ROLLBACK');
  });
});
