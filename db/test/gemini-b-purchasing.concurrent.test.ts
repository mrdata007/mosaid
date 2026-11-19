// 0130 (H11), PG 16 ONLY: purchasing paths take their row locks in id order, so two of them that
// touch the same rows in opposite line orders wait instead of deadlocking (40P01).
// Method: connection A holds the row of the HIGHER id; connection B runs the path on a document whose
// lines are in the order [higher, lower]; once B waits, A asks for the LOWER row with NOWAIT. With id
// order B already holds the lower row (A gets 55P03); in line order B would hold nothing yet.
// Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('purchasing lock order (real Postgres)', () => {
  let t: TestDb;
  let L: InvoicingCo;
  let A: Db;
  let B: Db;
  let hi: string;
  let lo: string;

  beforeAll(async () => {
    t = await createTestDb();
    L = await seedInvoicing(t, 'Achats ordre des verrous');
    A = await openPg(t.url as string);
    B = await openPg(t.url as string);
    [lo, hi] = [L.cat.wood, L.cat.screw].sort() as [string, string];
    for (const item of [lo, hi]) {
      await t.asUser(L.as('owner'), (q) =>
        q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 100, 100000, 'test', NULL)`, [item, L.cat.warehouse]),
      );
    }
  });
  afterAll(async () => {
    await A?.close();
    await B?.close();
    await t?.db.close();
  });

  const one = async <T>(role: 'admin' | 'achats' | 'magasin', sql: string, params: unknown[] = []) =>
    (await t.asUser(L.as(role), (q) => q<{ v: T }>(sql, params)))[0]!.v;
  const beginAs = async (c: Db, role: 'admin' | 'achats') => {
    await c.exec('BEGIN');
    await c.exec('SET LOCAL ROLE app_user');
    await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [L.co.userIds[role], L.co.companyId]);
  };
  const piece = (item: string, qty: number, total: number, extra: object = {}) => ({
    item_id: item,
    unit_id: L.cat.piece,
    qty,
    line_total_centimes: total,
    vat_centimes: 0,
    ...extra,
  });
  /** A draft receipt (no order) with priced lines, in this order. */
  async function draftReceipt(lines: object[]): Promise<string> {
    const r = await one<string>('magasin', `SELECT app.draft_receipt($1, $2, 'test/bl.jpg', NULL, '[]'::jsonb)::text AS v`, [randomUUID(), L.p.supplier]);
    await t.asUser(L.as('admin'), (q) => q('SELECT app.update_receipt_draft($1, $2, $3::jsonb)', [r, '{}', JSON.stringify(lines)]));
    return r;
  }
  const lineIds = async (receipt: string) =>
    (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM receipt_lines WHERE receipt_id = $1 ORDER BY position', [receipt]))).map((x) => x.id);

  /**
   * A takes `hold` (FOR UPDATE), B runs `action` (as `role`) and waits; then A tries `probe` with
   * NOWAIT. Returns whether the probe found the row already locked (by B), then lets both finish.
   */
  async function probe(hold: [string, unknown[]], action: [string, unknown[]], probeSql: [string, unknown[]], role: 'admin' | 'achats' = 'admin') {
    await A.exec('BEGIN');
    await A.query(hold[0], hold[1]);
    await beginAs(B, role);
    const running = B.query(action[0], action[1]).then(
      () => 'ok',
      (e: Error) => e.message,
    );
    // Wait until B is blocked on a lock.
    for (let i = 0; i < 200; i++) {
      const w = await t.db.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query = $1`,
        [action[0]],
      );
      if (w[0]!.n !== '0') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    let locked = false;
    try {
      await A.exec('SAVEPOINT p');
      await A.query(probeSql[0], probeSql[1]);
    } catch (e) {
      locked = (e as { code?: string }).code === '55P03';
      await A.exec('ROLLBACK TO SAVEPOINT p');
    }
    await A.exec('ROLLBACK');
    const res = await running;
    await B.exec(res === 'ok' ? 'COMMIT' : 'ROLLBACK');
    return { locked, res };
  }
  const costRow = (item: string, nowait = false) =>
    [`SELECT 1 FROM item_costs WHERE item_id = $1 FOR UPDATE${nowait ? ' NOWAIT' : ''}`, [item]] as [string, unknown[]];

  it('receipts.post: item costs locked by item id, not line order', async () => {
    const r = await draftReceipt([piece(hi, 1, 1000), piece(lo, 1, 1000)]);
    const got = await probe(costRow(hi), ['SELECT app.post_receipt($1)', [r]], costRow(lo, true));
    expect(got).toEqual({ locked: true, res: 'ok' });
  });

  it('receipts.cancel: item costs locked by item id before the mirrors', async () => {
    const r = await draftReceipt([piece(hi, 1, 1000), piece(lo, 1, 1000)]);
    await t.asUser(L.as('admin'), (q) => q('SELECT app.post_receipt($1)', [r]));
    const got = await probe(costRow(hi), [`SELECT app.cancel_receipt($1, 'erreur')`, [r]], costRow(lo, true));
    expect(got).toEqual({ locked: true, res: 'ok' });
  });

  it('bills.confirm: item costs locked by item id before the price differences', async () => {
    const r = await draftReceipt([piece(hi, 1, 1000), piece(lo, 1, 1000)]);
    await t.asUser(L.as('admin'), (q) => q('SELECT app.post_receipt($1)', [r]));
    const [rh, rlo] = await lineIds(r);
    const b = await one<string>('achats', `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb)::text AS v`, [
      randomUUID(),
      JSON.stringify({ supplier_id: L.p.supplier, supplier_ref: `C-${randomUUID()}`, invoice_date: '2026-01-15', total_centimes: 2400, vat_centimes: 0 }),
      JSON.stringify([piece(hi, 1, 1200, { receipt_line_id: rh }), piece(lo, 1, 1200, { receipt_line_id: rlo })]),
    ]);
    const got = await probe(costRow(hi), ['SELECT app.confirm_supplier_invoice($1)', [b]], costRow(lo, true));
    expect(got).toEqual({ locked: true, res: 'ok' });
  });

  it('bills.confirm: receipt lines locked by id, not line order', async () => {
    const r = await draftReceipt([piece(lo, 1, 1000), piece(lo, 1, 1000)]);
    await t.asUser(L.as('admin'), (q) => q('SELECT app.post_receipt($1)', [r]));
    const [r1, r2] = (await lineIds(r)).sort() as [string, string];
    const b = await one<string>('achats', `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb)::text AS v`, [
      randomUUID(),
      JSON.stringify({ supplier_id: L.p.supplier, supplier_ref: `C-${randomUUID()}`, invoice_date: '2026-01-15', total_centimes: 2000, vat_centimes: 0 }),
      // the higher receipt line first
      JSON.stringify([piece(lo, 1, 1000, { receipt_line_id: r2 }), piece(lo, 1, 1000, { receipt_line_id: r1 })]),
    ]);
    const rlRow = (id: string, nowait = false) => [`SELECT 1 FROM receipt_lines WHERE id = $1 FOR UPDATE${nowait ? ' NOWAIT' : ''}`, [id]] as [string, unknown[]];
    const got = await probe(rlRow(r2), ['SELECT app.confirm_supplier_invoice($1)', [b]], rlRow(r1, true));
    expect(got).toEqual({ locked: true, res: 'ok' });
  });

  it('bills.propose naming receipt lines of two orders: the orders locked by id before any line', async () => {
    const order = async () => {
      const po = await one<string>('achats', 'SELECT app.create_purchase_order_once($1, $2, $3::jsonb, NULL, NULL)::text AS v', [
        randomUUID(),
        L.p.supplier,
        JSON.stringify([{ item_id: lo, unit_id: L.cat.piece, qty: 2, unit_price_centimes: 1000, vat_rate_bp: 2000 }]),
      ]);
      await t.asUser(L.as('achats'), (q) => q('SELECT app.send_purchase_order($1)', [po]));
      const pol = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM purchase_order_lines WHERE purchase_order_id = $1', [po])))[0]!.id;
      const r = await one<string>('magasin', 'SELECT app.draft_receipt($1, $2, $3, NULL, $4::jsonb, $5)::text AS v', [
        randomUUID(),
        L.p.supplier,
        'test/bl.jpg',
        JSON.stringify([{ item_id: lo, unit_id: L.cat.piece, qty: 2, po_line_id: pol }]),
        po,
      ]);
      await t.asUser(L.as('admin'), (q) => q('SELECT app.post_receipt($1)', [r]));
      return { po, rl: (await lineIds(r))[0]! };
    };
    const [x, y] = [await order(), await order()].sort((a, b) => (a.po < b.po ? -1 : 1)) as [{ po: string; rl: string }, { po: string; rl: string }];
    const poRow = (id: string, nowait = false) => [`SELECT 1 FROM purchase_orders WHERE id = $1 FOR UPDATE${nowait ? ' NOWAIT' : ''}`, [id]] as [string, unknown[]];
    const action: [string, unknown[]] = [
      `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb)::text`,
      [
        randomUUID(),
        JSON.stringify({ supplier_id: L.p.supplier, supplier_ref: `P-${randomUUID()}`, invoice_date: '2026-01-15', total_centimes: 4800, vat_centimes: 800 }),
        // the line on the higher order first
        JSON.stringify([piece(lo, 2, 2400, { vat_centimes: 400, receipt_line_id: y.rl }), piece(lo, 2, 2400, { vat_centimes: 400, receipt_line_id: x.rl })]),
      ],
    ];
    const got = await probe(poRow(y.po), action, poRow(x.po, true), 'achats');
    expect(got).toEqual({ locked: true, res: 'ok' });
  });
});
