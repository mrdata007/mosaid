// 0130 (review fixes, group B): purchasing, supplier bills, settled VAT.
//   H3   bills.update cannot silently drop the receipt link of a line (invalid_event).
//   H16  the Checker's hash covers the receipt link and the project of each line.
//   H4a  two bill lines of one item never revalue the same on-hand units twice.
//   H5   settled VAT: an allocation counts from greatest(cleared day, day the clearing was recorded,
//        document date, day it was made); a release by hand is taken back on its release day (0036).
//   M4   receipt / order links checked (draft order, other order, other supplier).
//   M5b  over_credit also on the VAT.  M5d  bill line unit without a conversion.
//   M7b  one batch number received with two expiry dates keeps the earliest.
// Basis ttc, VAT 0 on the receipts unless said. Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, chairLine, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.db.close();
});

let n = 0;
const fresh = async (): Promise<InvoicingCo> => {
  n += 1;
  return seedInvoicing(t, `Gemini B ${n}`);
};

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
const DATE = '2026-01-15';

/** A posted receipt (no order) of the given lines, each { item, qty, total }. Returns the receipt and its line ids. */
async function receipt(c: InvoicingCo, rows: { item: string; qty: number; total: number; batch?: string; expiry?: string }[]) {
  const id = await val<string>(c.as('magasin'), `SELECT app.draft_receipt($1, $2, 'test/bl.jpg', NULL, '[]'::jsonb)::text AS v`, [
    randomUUID(),
    c.p.supplier,
  ]);
  await t.asUser(c.as('admin'), (q) =>
    q('SELECT app.update_receipt_draft($1, $2, $3::jsonb)', [
      id,
      '{}',
      JSON.stringify(
        rows.map((r) => ({
          item_id: r.item,
          unit_id: c.cat.piece,
          qty: r.qty,
          line_total_centimes: r.total,
          vat_centimes: 0,
          ...(r.batch ? { batch_number: r.batch } : {}),
          ...(r.expiry ? { expiry_date: r.expiry } : {}),
        })),
      ),
    ]),
  );
  await t.asUser(c.as('admin'), (q) => q('SELECT app.post_receipt($1)', [id]));
  const lines = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM receipt_lines WHERE receipt_id = $1 ORDER BY position', [id]))).map(
    (r) => r.id,
  );
  return { id, lines };
}

const propose = (c: InvoicingCo, header: object, lines: object[], kind = 'invoice'): Promise<string> =>
  val<string>(c.as('achats'), `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, $4::app.payable_kind)::text AS v`, [
    randomUUID(),
    JSON.stringify({ supplier_id: c.p.supplier, invoice_date: DATE, ...header }),
    JSON.stringify(lines),
    kind,
  ]);
const update = (c: InvoicingCo, id: string, lines: object[] | null, header: object = {}) =>
  t.asUser(c.as('admin'), (q) => q('SELECT app.update_supplier_invoice($1, $2::jsonb, $3::jsonb)', [id, JSON.stringify(header), lines && JSON.stringify(lines)]));
const confirm = (c: InvoicingCo, id: string) => t.asUser(c.as('admin'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [id]));
const woodLine = (c: InvoicingCo, qty: number, total: number, rline?: string) => ({
  item_id: c.cat.wood,
  unit_id: c.cat.piece,
  qty,
  line_total_centimes: total,
  vat_centimes: 0,
  ...(rline ? { receipt_line_id: rline } : {}),
});
const costs = async (item: string) =>
  (await t.asAdmin((q) => q<{ qty: string; value: string }>('SELECT total_qty_base::text AS qty, total_value_centimes::text AS value FROM item_costs WHERE item_id = $1', [item])))[0]!;
const receiptCount = async (c: InvoicingCo) =>
  Number((await t.asAdmin((q) => q<{ n: string }>(`SELECT count(*)::text AS n FROM receipts WHERE company_id = $1 AND status = 'posted'`, [c.co.companyId])))[0]!.n);

describe('H3 bills.update keeps the receipt link', () => {
  it('lines sent back without receiptLineId (same item) -> invalid_event; nothing changed; confirm makes no second receipt', async () => {
    const c = await fresh();
    const r = await receipt(c, [{ item: c.cat.wood, qty: 10, total: 100000 }]);
    const b = await propose(c, { supplier_ref: 'H3-1', total_centimes: 100000, vat_centimes: 0 }, [woodLine(c, 10, 100000, r.lines[0])]);
    await expect(update(c, b, [woodLine(c, 10, 100000)])).rejects.toThrow('invalid_event');
    const kept = await t.asAdmin((q) => q<{ rl: string }>('SELECT receipt_line_id::text AS rl FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [b]));
    expect(kept).toEqual([{ rl: r.lines[0] }]);
    // The same lines WITH the link: accepted (a price change), still linked.
    await update(c, b, [woodLine(c, 10, 110000, r.lines[0])], { total_centimes: 110000 });
    await confirm(c, b);
    expect(await receiptCount(c)).toBe(1);
    expect(await costs(c.cat.wood)).toEqual({ qty: '10.000', value: '110000' });
  });

  it('a linked line removed altogether (no unlinked line of that item) is allowed', async () => {
    const c = await fresh();
    const r = await receipt(c, [{ item: c.cat.wood, qty: 10, total: 100000 }]);
    const b = await propose(c, { supplier_ref: 'H3-2', total_centimes: 100000, vat_centimes: 0 }, [woodLine(c, 10, 100000, r.lines[0])]);
    await update(c, b, [{ description: 'Transport', line_total_centimes: 5000, vat_centimes: 0 }], { total_centimes: 5000 });
    const st = await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM supplier_invoices WHERE id = $1', [b]));
    expect(st[0]!.s).toBe('proposed');
  });

  it('QA-M3 two edits (drop the linked line, then add the item back unlinked) -> confirm invalid_event, no second receipt', async () => {
    const c = await fresh();
    const r = await receipt(c, [{ item: c.cat.wood, qty: 10, total: 100000 }]);
    const b = await propose(c, { supplier_ref: 'H3-3', total_centimes: 100000, vat_centimes: 0 }, [woodLine(c, 10, 100000, r.lines[0])]);
    await update(c, b, [{ description: 'Transport', line_total_centimes: 5000, vat_centimes: 0 }], { total_centimes: 5000 });
    await update(c, b, [woodLine(c, 10, 100000)], { total_centimes: 100000 });
    await expect(confirm(c, b)).rejects.toThrow('invalid_event');
    expect(await receiptCount(c)).toBe(1);
    expect(await costs(c.cat.wood)).toEqual({ qty: '10.000', value: '100000' });
    // Linked again: confirms, still one receipt.
    await update(c, b, [woodLine(c, 10, 100000, r.lines[0])]);
    await confirm(c, b);
    expect(await receiptCount(c)).toBe(1);
  });

  it('QA-M3 a direct bill (never linked) of an item with an open receipt still confirms (goods received on the spot)', async () => {
    const c = await fresh();
    await receipt(c, [{ item: c.cat.wood, qty: 10, total: 100000 }]);
    const b = await propose(c, { supplier_ref: 'H3-4', total_centimes: 50000, vat_centimes: 0 }, [woodLine(c, 5, 50000)]);
    await confirm(c, b);
    expect(await receiptCount(c)).toBe(2);
    expect(await costs(c.cat.wood)).toEqual({ qty: '15.000', value: '150000' });
  });
});

describe('H16 the Checker hash covers receipt links and projects', () => {
  const noFile = (c: InvoicingCo, lines: object[], total: number) =>
    val<string>(c.as('achats'), 'SELECT app.propose_supplier_bill_once($1, NULL, $2::app.payable_kind, $3::jsonb, $4::jsonb)::text AS v', [
      randomUUID(),
      'invoice',
      JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: `NF-${randomUUID()}`, invoice_date: DATE, total_centimes: total, vat_centimes: 0 }),
      JSON.stringify(lines),
    ]);
  const approve = async (c: InvoicingCo, id: string) => {
    const chk = await val<string>(c.as('achats'), 'SELECT app.request_supplier_invoice_check($1)::text AS v', [id]);
    await t.asUser(c.as('checker'), (q) => q('SELECT app.decide_text_check($1, true)', [chk]));
  };

  it('approved, then the line moved to another receipt line -> confirm check_required', async () => {
    const c = await fresh();
    const r = await receipt(c, [
      { item: c.cat.wood, qty: 10, total: 100000 },
      { item: c.cat.wood, qty: 10, total: 100000 },
    ]);
    const b = await noFile(c, [woodLine(c, 10, 100000, r.lines[0])], 100000);
    await approve(c, b);
    await update(c, b, [woodLine(c, 10, 100000, r.lines[1])]);
    await expect(confirm(c, b)).rejects.toThrow('check_required');
  });

  it('approved bill of goods received now (no link typed): confirm still passes (the link it makes itself is not content)', async () => {
    const c = await fresh();
    const b = await noFile(c, [woodLine(c, 2, 20000)], 20000);
    await approve(c, b);
    await confirm(c, b);
    expect(await receiptCount(c)).toBe(1);
  });

  it('the project of a line is part of the hash', async () => {
    const c = await fresh();
    const p = (
      await t.asAdmin((q) =>
        q<{ id: string }>(
          `INSERT INTO projects (company_id, number, year, name, photo_path, status, created_by) VALUES ($1, 1, 2026, 'P', 'test/p.jpg', 'accepted', $2) RETURNING id::text AS id`,
          [c.co.companyId, c.co.userIds.owner],
        ),
      )
    )[0]!.id;
    const b = await noFile(c, [{ description: 'Pose', line_total_centimes: 5000, vat_centimes: 0 }], 5000);
    const hash = () => t.asAdmin((q) => q<{ h: string }>('SELECT app._supplier_invoice_content_hash($1) AS h', [b]));
    const before = (await hash())[0]!.h;
    await t.asAdmin((q) => q('UPDATE supplier_invoice_lines SET project_id = $2 WHERE supplier_invoice_id = $1', [b, p]));
    expect((await hash())[0]!.h).not.toBe(before);
  });
});

describe('H4a one item on two bill lines: the on-hand units are revalued once', () => {
  it('receipt 10 + 10 @ 10000, 10 issued; bill 2 x 10 @ 15000 -> +50000 in total (CMUP 15000), not +100000', async () => {
    const c = await fresh();
    const r = await receipt(c, [
      { item: c.cat.wood, qty: 10, total: 100000 },
      { item: c.cat.wood, qty: 10, total: 100000 },
    ]);
    await t.asUser(c.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement($1, $2, NULL, 'issue_production', 10, NULL, 'test', NULL)`, [c.cat.wood, c.cat.warehouse]),
    );
    expect(await costs(c.cat.wood)).toEqual({ qty: '10.000', value: '100000' });
    const b = await propose(c, { supplier_ref: 'H4-1', total_centimes: 300000, vat_centimes: 0 }, [
      woodLine(c, 10, 150000, r.lines[0]),
      woodLine(c, 10, 150000, r.lines[1]),
    ]);
    await confirm(c, b);
    expect(await costs(c.cat.wood)).toEqual({ qty: '10.000', value: '150000' });
    const d = await t.asAdmin((q) =>
      q<{ diff: string; un: string }>(
        `SELECT price_diff_centimes::text AS diff, price_diff_unposted_centimes::text AS un FROM supplier_invoice_lines WHERE supplier_invoice_id = $1 ORDER BY position`,
        [b],
      ),
    );
    expect(d).toEqual([
      { diff: '50000', un: '25000' },
      { diff: '50000', un: '25000' },
    ]);
  });

  it('a single line keeps the 0030 rule (receipt 10, issue 4, +20000 diff -> +12000)', async () => {
    const c = await fresh();
    const r = await receipt(c, [{ item: c.cat.wood, qty: 10, total: 100000 }]);
    await t.asUser(c.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement($1, $2, NULL, 'issue_production', 4, NULL, 'test', NULL)`, [c.cat.wood, c.cat.warehouse]),
    );
    const b = await propose(c, { supplier_ref: 'H4-2', total_centimes: 120000, vat_centimes: 0 }, [woodLine(c, 10, 120000, r.lines[0])]);
    await confirm(c, b);
    expect(await costs(c.cat.wood)).toEqual({ qty: '6.000', value: '72000' });
  });
});

describe('H5 settled VAT: a month already declared never changes', () => {
  const settled = async (c: InvoicingCo, y: number, m: number) =>
    (
      await t.asUser(c.as('admin'), (q) => q<{ side: string; vat: string }>('SELECT side, vat_centimes::text AS vat FROM app.vat_settled_summary($1, $2)', [y, m]))
    ).map((r) => [r.side, Number(r.vat)]);
  const thisMonth = async (): Promise<[number, number]> => {
    const r = await t.asAdmin((q) => q<{ y: number; m: number }>('SELECT extract(year FROM app.today())::int AS y, extract(month FROM app.today())::int AS m'));
    return [r[0]!.y, r[0]!.m];
  };
  async function invoiceOn(c: InvoicingCo, date: string): Promise<string> {
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 10, 380000, 'test', NULL)`, [c.chair, c.cat.warehouse]));
    const id = await val<string>(c.as('office'), 'SELECT app.create_invoice($1, $2::jsonb, $3::date)::text AS v', [
      c.p.customer,
      JSON.stringify([chairLine(c, 1, 10000)]), // HT 10000, VAT 2000, TTC 12000
      date,
    ]);
    await approveInvoiceText(t, c, id);
    await t.asUser(c.as('office'), (q) => q('SELECT app.post_invoice($1, $2)', [id, c.cat.warehouse]));
    return id;
  }
  const ttc = async (inv: string) => Number((await t.asAdmin((q) => q<{ v: string }>('SELECT ttc_centimes::text AS v FROM invoices WHERE id = $1', [inv])))[0]!.v);
  const vat = async (inv: string) => Number((await t.asAdmin((q) => q<{ v: string }>('SELECT vat_centimes::text AS v FROM invoices WHERE id = $1', [inv])))[0]!.v);
  const payUnallocated = (c: InvoicingCo, on: string, amount: number) =>
    val<string>(c.as('office'), `SELECT app.record_customer_payment($1, 'transfer', $3, $2::date, '{}'::jsonb, NULL, '[]'::jsonb)::text AS v`, [
      c.p.customer,
      on,
      amount,
    ]);

  it('H5a payment cleared 2025-01-15, invoice of 2025-02-10 allocated today -> nothing in January or February, its VAT this month', async () => {
    const c = await fresh();
    const inv = await invoiceOn(c, '2025-02-10');
    const p = await payUnallocated(c, '2025-01-15', await ttc(inv));
    await val(c.as('office'), 'SELECT app.allocate_payment($1, $2, $3)::text AS v', [p, inv, await ttc(inv)]);
    expect(await settled(c, 2025, 1)).toEqual([]);
    expect(await settled(c, 2025, 2)).toEqual([]);
    const [y, m] = await thisMonth();
    expect(await settled(c, y, m)).toEqual([['collected', await vat(inv)]]);
  });

  // Admin, triggers off: make a row look as if it had been typed on an earlier day (Casablanca noon).
  const typedOn = (sql: string, params: unknown[]) =>
    t.asAdmin(async (q) => {
      await q('SET LOCAL session_replication_role = replica');
      await q(sql, params);
    });
  const allocationTypedOn = (payment: string, day: string) =>
    typedOn(`UPDATE payment_allocations SET created_at = ($2::date + time '12:00') AT TIME ZONE 'Africa/Casablanca' WHERE payment_id = $1`, [payment, day]);
  const historyTypedOn = (payment: string, status: string, day: string) =>
    typedOn(
      `UPDATE payment_status_history SET changed_at = ($3::date + time '12:00') AT TIME ZONE 'Africa/Casablanca' WHERE payment_id = $1 AND status = $2::app.payment_status`,
      [payment, status, day],
    );

  it('H5a cheque allocated 2025-10-28, marked cleared on 2025-11-03 with day 2025-10-30 -> counts in November, not October', async () => {
    const c = await fresh();
    const inv = await invoiceOn(c, '2025-10-01');
    const ch = await val<string>(
      c.as('office'),
      `SELECT app.record_customer_payment($1, 'cheque', $2, '2025-10-28'::date, '{"number": "CH-M1"}'::jsonb, NULL, $3::jsonb)::text AS v`,
      [c.p.customer, await ttc(inv), JSON.stringify([{ document_id: inv, amount_centimes: await ttc(inv) }])],
    );
    await allocationTypedOn(ch, '2025-10-28');
    await historyTypedOn(ch, 'recorded', '2025-10-28');
    await t.asUser(c.as('office'), (q) => q(`SELECT app.set_payment_status($1, 'cleared', '2025-10-30')`, [ch]));
    await historyTypedOn(ch, 'cleared', '2025-11-03'); // the clearing was typed in on 3 November
    expect(await settled(c, 2025, 10)).toEqual([]);
    expect(await settled(c, 2025, 11)).toEqual([['collected', await vat(inv)]]);
  });

  // QA-M2: 0036 behaviour kept. A hand-released allocation counts from its (H5a) date and is taken
  // back on its release day, so a declared month never changes.
  it('H5b an allocation released by hand: January keeps its VAT, this month takes it back', async () => {
    const c = await fresh();
    const inv = await invoiceOn(c, '2025-01-05');
    const p = await payUnallocated(c, '2025-01-15', await ttc(inv));
    await historyTypedOn(p, 'cleared', '2025-01-15');
    const a = await val<string>(c.as('office'), 'SELECT app.allocate_payment($1, $2, $3)::text AS v', [p, inv, await ttc(inv)]);
    await allocationTypedOn(p, '2025-01-15');
    const v = await vat(inv);
    expect(await settled(c, 2025, 1)).toEqual([['collected', v]]);
    await t.asUser(c.as('office'), (q) => q('SELECT app.release_allocation($1)', [a]));
    expect(await settled(c, 2025, 1)).toEqual([['collected', v]]);
    const [y, m] = await thisMonth();
    expect(await settled(c, y, m)).toEqual([['collected', -v]]);
  });
});

describe('M4 receipt and order links', () => {
  async function order(c: InvoicingCo, send: boolean): Promise<{ po: string; line: string }> {
    const po = await val<string>(c.as('achats'), 'SELECT app.create_purchase_order_once($1, $2, $3::jsonb, NULL, NULL)::text AS v', [
      randomUUID(),
      c.p.supplier,
      JSON.stringify([{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 10, unit_price_centimes: 1000, vat_rate_bp: 2000 }]),
    ]);
    if (send) await t.asUser(c.as('achats'), (q) => q('SELECT app.send_purchase_order($1)', [po]));
    const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM purchase_order_lines WHERE purchase_order_id = $1', [po])))[0]!.id;
    return { po, line };
  }
  const draft = (c: InvoicingCo, po: string, line: string, supplier = c.p.supplier) =>
    val<string>(c.as('magasin'), 'SELECT app.draft_receipt($1, $2, $3, NULL, $4::jsonb, $5)::text AS v', [
      randomUUID(),
      supplier,
      'test/bl.jpg',
      JSON.stringify([{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 2, po_line_id: line }]),
      po,
    ]);

  it('M4a a receipt cannot be linked to a draft order; the draft order stays editable', async () => {
    const c = await fresh();
    const { po, line } = await order(c, false);
    const r = await draft(c, po, line);
    const head = await t.asAdmin((q) => q<{ po: string | null; reason: string | null }>('SELECT purchase_order_id::text AS po, check_reason AS reason FROM receipts WHERE id = $1', [r]));
    expect(head[0]).toEqual({ po: null, reason: 'unknown_po' });
    await t.asUser(c.as('achats'), (q) =>
      q('SELECT app.update_purchase_order($1, $2::jsonb, NULL)', [
        po,
        JSON.stringify([{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 3, unit_price_centimes: 1000, vat_rate_bp: 2000 }]),
      ]),
    );
    await expect(
      t.asUser(c.as('admin'), (q) => q('SELECT app.update_receipt_draft($1, $2::jsonb, NULL)', [r, JSON.stringify({ purchase_order_id: po })])),
    ).rejects.toThrow('invalid_transition');
  });

  it('M4a backstop: an order line already named by a receipt line -> update_purchase_order document_linked (not a 500)', async () => {
    const c = await fresh();
    const { po, line } = await order(c, false);
    await t.asAdmin(async (q) => {
      const r = await q<{ id: string }>(
        `INSERT INTO receipts (company_id, supplier_id, purchase_order_id, receipt_date, drafted_by) VALUES ($1, $2, $3, '2026-01-10', $4) RETURNING id::text AS id`,
        [c.co.companyId, c.p.supplier, po, c.co.userIds.admin],
      );
      await q(`INSERT INTO receipt_lines (company_id, receipt_id, position, item_id, unit_id, qty, po_line_id) VALUES ($1, $2, 1, $3, $4, 1, $5)`, [
        c.co.companyId,
        r[0]!.id,
        c.cat.wood,
        c.cat.piece,
        line,
      ]);
    });
    await expect(
      t.asUser(c.as('achats'), (q) =>
        q('SELECT app.update_purchase_order($1, $2::jsonb, NULL)', [
          po,
          JSON.stringify([{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 3, unit_price_centimes: 1000, vat_rate_bp: 2000 }]),
        ]),
      ),
    ).rejects.toThrow('document_linked');
  });

  it('M4b the order changed without new lines while lines point at the old order -> invalid_event', async () => {
    const c = await fresh();
    const a = await order(c, true);
    const b = await order(c, true);
    const r = await draft(c, a.po, a.line);
    await expect(
      t.asUser(c.as('admin'), (q) => q('SELECT app.update_receipt_draft($1, $2::jsonb, NULL)', [r, JSON.stringify({ purchase_order_id: b.po })])),
    ).rejects.toThrow('invalid_event');
    await expect(
      t.asUser(c.as('admin'), (q) => q('SELECT app.update_receipt_draft($1, $2::jsonb, NULL)', [r, JSON.stringify({ purchase_order_id: null })])),
    ).rejects.toThrow('invalid_event');
  });

  it('M4c a priced line on a line of another order (header order cleared) -> post invalid_event', async () => {
    const c = await fresh();
    const a = await order(c, true);
    const r = await draft(c, a.po, a.line);
    await t.asUser(c.as('admin'), (q) =>
      q('SELECT app.update_receipt_draft($1, $2::jsonb, $3::jsonb)', [
        r,
        '{}',
        JSON.stringify([{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 2, po_line_id: a.line, line_total_centimes: 2400, vat_centimes: 400 }]),
      ]),
    );
    await t.asAdmin((q) => q('UPDATE receipts SET purchase_order_id = NULL WHERE id = $1', [r]));
    await expect(t.asUser(c.as('admin'), (q) => q('SELECT app.post_receipt($1)', [r]))).rejects.toThrow('invalid_event');
  });

  it("M4d a receipt of another supplier on the order -> post partner_mismatch", async () => {
    const c = await fresh();
    const a = await order(c, true);
    const other = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`INSERT INTO suppliers (company_id, name, photo_path, created_by) VALUES ($1, 'Autre', 'test/s.jpg', $2) RETURNING id::text AS id`, [
          c.co.companyId,
          c.co.userIds.owner,
        ]),
      )
    )[0]!.id;
    const r = await draft(c, a.po, a.line, other);
    await t.asUser(c.as('admin'), (q) => q(`SELECT app.update_receipt_draft($1, '{}'::jsonb, NULL)`, [r]));
    await expect(t.asUser(c.as('admin'), (q) => q('SELECT app.post_receipt($1)', [r]))).rejects.toThrow('partner_mismatch');
  });
});

describe('M5 supplier credit notes and bill lines', () => {
  it('M5b a credit note within the total but above the VAT -> over_credit', async () => {
    const c = await fresh();
    const b = await propose(c, { supplier_ref: 'M5-1', total_centimes: 12000, vat_centimes: 2000 }, [
      { description: 'Service', line_total_centimes: 12000, vat_centimes: 2000, vat_rate_bp: 2000 },
    ]);
    await confirm(c, b);
    const cn = await propose(
      c,
      { supplier_ref: 'AV-1', total_centimes: 6000, vat_centimes: 3000, corrects_id: b },
      [{ description: 'Avoir', line_total_centimes: 6000, vat_centimes: 3000 }],
      'credit_note',
    );
    await expect(confirm(c, cn)).rejects.toThrow('over_credit');
  });

  it('M5d unit without a conversion: strict edit -> no_conversion; proposal -> stored without its quantity (needs_check)', async () => {
    const c = await fresh();
    const line = { item_id: c.cat.wood, unit_id: c.cat.box, qty: 2, line_total_centimes: 1000, vat_centimes: 0 };
    const b = await propose(c, { supplier_ref: 'M5-2', total_centimes: 1000, vat_centimes: 0 }, [line]);
    const row = await t.asAdmin((q) =>
      q<{ qty: string | null; s: string }>(
        'SELECT l.qty::text AS qty, s.status::text AS s FROM supplier_invoice_lines l JOIN supplier_invoices s ON s.id = l.supplier_invoice_id WHERE s.id = $1',
        [b],
      ),
    );
    expect(row[0]).toEqual({ qty: null, s: 'needs_check' });
    await expect(update(c, b, [line])).rejects.toThrow('no_conversion');
  });

  it('M5d a receipt line of another item -> invalid_event on a strict edit', async () => {
    const c = await fresh();
    const r = await receipt(c, [{ item: c.cat.screw, qty: 10, total: 1000 }]);
    const b = await propose(c, { supplier_ref: 'M5-3', total_centimes: 1000, vat_centimes: 0 }, [woodLine(c, 1, 1000)]);
    await expect(update(c, b, [woodLine(c, 1, 1000, r.lines[0])])).rejects.toThrow('invalid_event');
  });
});

describe('M7b a batch number received with another expiry date keeps the earliest', () => {
  it('LOT-1: none, then 2027-01-01, then 2026-06-01, then 2028-01-01 -> 2026-06-01', async () => {
    const c = await fresh();
    const item = (
      await t.asAdmin((q) =>
        q<{ id: string }>(
          `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches) VALUES ($1, 'LAIT', 'Lait', 'test/l.jpg', $2, true) RETURNING id::text AS id`,
          [c.co.companyId, c.cat.piece],
        ),
      )
    )[0]!.id;
    const exp = async () =>
      (await t.asAdmin((q) => q<{ e: string | null }>(`SELECT expiry_date::text AS e FROM batches WHERE item_id = $1 AND batch_number = 'LOT-1'`, [item])))[0]!.e;
    await receipt(c, [{ item, qty: 1, total: 100, batch: 'LOT-1' }]);
    expect(await exp()).toBe(null);
    await receipt(c, [{ item, qty: 1, total: 100, batch: 'LOT-1', expiry: '2027-01-01' }]);
    expect(await exp()).toBe('2027-01-01');
    await receipt(c, [{ item, qty: 1, total: 100, batch: 'LOT-1', expiry: '2026-06-01' }]);
    expect(await exp()).toBe('2026-06-01');
    await receipt(c, [{ item, qty: 1, total: 100, batch: 'LOT-1', expiry: '2028-01-01' }]);
    expect(await exp()).toBe('2026-06-01');
  });
});
