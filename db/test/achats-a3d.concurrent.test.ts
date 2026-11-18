// 0099 review fix, PG 16 ONLY: every bill path naming a receipt line of an order takes the order's row lock.
//   - two bills of 2 on one received line of 2, confirmed at once from two connections -> one confirmed,
//     the other over_invoiced (without the lock both could pass the check: 0030 locked receipts FOR SHARE);
//   - a bill from the order holds the lock: a proposal by hand on the same receipt line waits for it.
// Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('one order lock for every bill path (real Postgres)', () => {
  let t: TestDb;
  let L: InvoicingCo;
  const conns: Db[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    L = await seedInvoicing(t, 'Achats verrou');
    await t.asAdmin((q) => q('UPDATE companies SET prices_include_vat = false WHERE id = $1', [L.co.companyId]));
    for (let i = 0; i < 2; i++) conns.push(await openPg(t.url as string));
  });
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  const v = async <T>(role: 'achats' | 'admin' | 'magasin', sql: string, params: unknown[]) =>
    (await t.asUser(L.as(role), (q) => q<{ v: T }>(sql, params)))[0]!.v;
  const begin = async (c: Db, role: 'achats' | 'admin') => {
    await c.exec('BEGIN');
    await c.exec('SET LOCAL ROLE app_user');
    await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [L.co.userIds[role], L.co.companyId]);
  };

  /** A sent order of `qty` wood at 1000 HT + 20 %, `qty` received and posted. Returns the order and the receipt line. */
  async function received(qty: number): Promise<{ po: string; rline: string }> {
    const po = await v<string>('achats', 'SELECT app.create_purchase_order_once($1, $2, $3::jsonb, NULL, NULL)::text AS v', [
      randomUUID(),
      L.p.supplier,
      JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, qty, unit_price_centimes: 1000, vat_rate_bp: 2000 }]),
    ]);
    await v('achats', 'SELECT app.send_purchase_order($1) AS v', [po]);
    const pol = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM purchase_order_lines WHERE purchase_order_id = $1', [po])))[0]!.id;
    const r = await v<string>('magasin', 'SELECT app.draft_receipt($1, $2, $3, NULL, $4::jsonb, $5)::text AS v', [
      randomUUID(),
      L.p.supplier,
      `test/bl-${randomUUID()}.jpg`,
      JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, qty, po_line_id: pol }]),
      po,
    ]);
    await v('admin', 'SELECT app.post_receipt($1) AS v', [r]);
    const rline = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM receipt_lines WHERE receipt_id = $1', [r])))[0]!.id;
    return { po, rline };
  }
  /** A proposed bill (with a photo: no Checker needed) of `qty` on the receipt line. */
  const manual = (rline: string, qty: number) =>
    v<string>('achats', `SELECT app.propose_supplier_invoice($1, $2, NULL, $3::jsonb, $4::jsonb, 'invoice')::text AS v`, [
      randomUUID(),
      `test/f-${randomUUID()}.jpg`,
      JSON.stringify({ supplier_id: L.p.supplier, supplier_ref: `R-${randomUUID()}`, invoice_date: '2026-01-15', total_centimes: qty * 1200, vat_centimes: qty * 200 }),
      JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, qty, line_total_centimes: qty * 1200, vat_centimes: qty * 200, receipt_line_id: rline }]),
    ]);

  it('two confirmations of the same received quantity at once: one confirmed, the other over_invoiced', async () => {
    const { rline } = await received(2);
    const b1 = await manual(rline, 2);
    const b2 = await manual(rline, 2);
    await Promise.all(conns.map((c) => begin(c, 'admin')));
    const res = await Promise.all(
      [b1, b2].map(async (b, i) => {
        const c = conns[i]!;
        try {
          await c.query('SELECT app.confirm_supplier_invoice($1)', [b]);
          await c.exec('COMMIT');
          return 'ok';
        } catch (e) {
          await c.exec('ROLLBACK');
          return (e as Error).message;
        }
      }),
    );
    expect(res.sort()).toEqual(['ok', 'over_invoiced']);
    const st = await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM supplier_invoices WHERE id = ANY($1::uuid[]) ORDER BY 1', [[b1, b2]]));
    expect(st.map((r) => r.s).sort()).toEqual(['confirmed', 'proposed']);
  });

  it('a bill from the order holds the order lock: a proposal by hand on its receipt line waits until it commits', async () => {
    const { po, rline } = await received(3);
    const [c1, c2] = conns as [Db, Db];
    await begin(c1, 'achats');
    await c1.query(`SELECT app.propose_supplier_bill_once($1, NULL, 'invoice', $2::jsonb, '[]'::jsonb, $3)`, [
      randomUUID(),
      JSON.stringify({ supplier_id: L.p.supplier }),
      po,
    ]);
    await begin(c2, 'achats');
    let done = false;
    const second = c2
      .query(`SELECT app.propose_supplier_invoice($1, $2, NULL, $3::jsonb, $4::jsonb, 'invoice')`, [
        randomUUID(),
        `test/f-${randomUUID()}.jpg`,
        JSON.stringify({ supplier_id: L.p.supplier }),
        JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, qty: 1, receipt_line_id: rline }]),
      ])
      .then(() => {
        done = true;
      });
    await new Promise((r) => setTimeout(r, 700));
    expect(done).toBe(false); // waiting on the order row
    await c1.exec('COMMIT');
    await second;
    expect(done).toBe(true);
    await c2.exec('COMMIT');
    // And a second bill from the order now finds nothing left (the first bill and the hand one hold it all).
    await expect(
      v('achats', `SELECT app.propose_supplier_bill_once($1, NULL, 'invoice', $2::jsonb, '[]'::jsonb, $3)::text AS v`, [
        randomUUID(),
        JSON.stringify({ supplier_id: L.p.supplier }),
        po,
      ]),
    ).rejects.toThrow('empty_document');
  });
});
