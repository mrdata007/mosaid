// 0099 Achats A3d: order lines priced by app._line_amounts (unit price + rate, the order's
// prices_include_vat), the typed-total path kept with its flag, the back-fill of existing lines,
// BCF / BRF printed numbers, the supplier reference, a bill made from an order (received - billed).
// Test values only.
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPglite, type Db } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { seedCatalog, seedCompany, seedPartners, type Role } from '../src/seed.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let L: InvoicingCo; // prices WITHOUT VAT (HT)
let T: InvoicingCo; // prices WITH VAT (TTC)
let B: InvoicingCo; // another company

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Achats HT');
  T = await seedInvoicing(t, 'Achats TTC');
  B = await seedInvoicing(t, 'Autre');
  await t.asAdmin(async (q) => {
    await q('UPDATE companies SET prices_include_vat = false WHERE id = $1', [L.co.companyId]);
    await q('UPDATE companies SET prices_include_vat = true WHERE id = $1', [T.co.companyId]);
    for (const c of [L, T, B]) {
      await q(`INSERT INTO vat_rates (company_id, rate_bp, label) VALUES ($1, 1000, 'dix') ON CONFLICT DO NOTHING`, [c.co.companyId]);
      await q(`INSERT INTO vat_rates (company_id, rate_bp, label, active) VALUES ($1, 700, 'sept', false) ON CONFLICT (company_id, rate_bp) DO UPDATE SET label = excluded.label, active = false`, [c.co.companyId]);
    }
  });
});
afterAll(async () => {
  await t.db.close();
});

async function v<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
const priced = (c: InvoicingCo, item: 'wood' | 'screw', unit: 'piece' | 'box', qty: number, price: number, rate = 2000) => ({
  item_id: c.cat[item],
  unit_id: c.cat[unit],
  qty,
  unit_price_centimes: price,
  vat_rate_bp: rate,
});
const typed = (c: InvoicingCo, qty: number, total: number, vat: number) => ({
  item_id: c.cat.wood,
  unit_id: c.cat.piece,
  qty,
  line_total_centimes: total,
  vat_centimes: vat,
});
async function createPo(c: InvoicingCo, lines: object[], ref: string | null = null, role: Role = 'achats', event = randomUUID()): Promise<string> {
  return v<string>(c.as(role), 'SELECT app.create_purchase_order_once($1, $2, $3::jsonb, NULL, $4)::text AS v', [
    event,
    c.p.supplier,
    JSON.stringify(lines),
    ref,
  ]);
}
const send = (c: InvoicingCo, po: string) => v<number>(c.as('achats'), 'SELECT app.send_purchase_order($1) AS v', [po]);
type L = { t: string; v: string; p: string | null; r: number | null; s: string };
const lines = async (po: string) =>
  t.asAdmin((q) =>
    q<L>(
      `SELECT line_total_centimes::text AS t, vat_centimes::text AS v, unit_price_centimes::text AS p, vat_rate_bp AS r, price_source AS s
         FROM purchase_order_lines WHERE purchase_order_id = $1 ORDER BY position`,
      [po],
    ),
  );

/** Posts a receipt of `qtyBase` (pieces) on the order line `poLine`. Returns the receipt line id. */
async function receive(c: InvoicingCo, po: string, poLine: string, item: string, qtyBase: number): Promise<string> {
  const row = { item_id: item, unit_id: c.cat.piece, qty: qtyBase, po_line_id: poLine };
  const r = await v<string>(c.as('magasin'), 'SELECT app.draft_receipt($1, $2, $3, NULL, $4::jsonb, $5)::text AS v', [
    randomUUID(),
    c.p.supplier,
    `test/bl-${randomUUID()}.jpg`,
    JSON.stringify([row]),
    po,
  ]);
  await t.asUser(c.as('admin'), (q) => q('SELECT app.post_receipt($1)', [r]));
  return (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM receipt_lines WHERE receipt_id = $1', [r])))[0]!.id;
}
const poLineIds = async (po: string) =>
  (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM purchase_order_lines WHERE purchase_order_id = $1 ORDER BY position', [po]))).map(
    (r) => r.id,
  );
/** A 'document' file of the company (a scanned bill), so a confirmation needs no Checker. */
async function docFile(c: InvoicingCo): Promise<string> {
  const id = randomUUID();
  await t.asAdmin((q) =>
    q(`INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1, $2, 'document', 'application/pdf', 1, $3, $4)`, [
      id,
      c.co.companyId,
      randomUUID().replace(/-/g, '').padEnd(64, '0'),
      c.co.userIds.achats,
    ]),
  );
  return id;
}
async function billFromPo(
  c: InvoicingCo,
  po: string,
  header: object = {},
  opts: { event?: string; role?: Role; lines?: object[]; kind?: string; file?: string } = {},
) {
  return v<string>(
    c.as(opts.role ?? 'achats'),
    `SELECT app.propose_supplier_bill_once($1, $6, $2::app.payable_kind, $3::jsonb, $4::jsonb, $5)::text AS v`,
    [
      opts.event ?? randomUUID(),
      opts.kind ?? 'invoice',
      JSON.stringify({ supplier_id: c.p.supplier, ...header }),
      JSON.stringify(opts.lines ?? []),
      po,
      opts.file ?? null,
    ],
  );
}
type BL = { qty: string; t: string; v: string; r: number | null; rl: string; unit: string };
const billLines = (bill: string) =>
  t.asAdmin((q) =>
    q<BL>(
      `SELECT qty::text AS qty, line_total_centimes::text AS t, vat_centimes::text AS v, vat_rate_bp AS r, receipt_line_id::text AS rl, unit_id::text AS unit
         FROM supplier_invoice_lines WHERE supplier_invoice_id = $1 ORDER BY position`,
      [bill],
    ),
  );
const billHead = async (bill: string) =>
  (
    await t.asAdmin((q) =>
      q<{ t: string | null; v: string | null; s: string; reason: string | null; ev: string }>(
        'SELECT total_centimes::text AS t, vat_centimes::text AS v, status::text AS s, check_reason AS reason, client_event_id::text AS ev FROM supplier_invoices WHERE id = $1',
        [bill],
      ),
    )
  )[0]!;

describe('order lines priced as Odoo (app._line_amounts)', () => {
  it('prices without VAT: HT = qty x price, VAT on HT, line by line; a box line in its own unit; to the centime', async () => {
    const po = await createPo(L, [priced(L, 'wood', 'piece', 3, 1250), priced(L, 'screw', 'box', 2, 333, 1000), priced(L, 'wood', 'piece', 2.5, 333)]);
    expect(await lines(po)).toEqual([
      { t: '4500', v: '750', p: '1250', r: 2000, s: 'unit_price' }, // HT 3750
      { t: '733', v: '67', p: '333', r: 1000, s: 'unit_price' }, // HT 666, VAT 66.6 -> 67
      { t: '1000', v: '167', p: '333', r: 2000, s: 'unit_price' }, // HT 832.5 -> 833, VAT 166.6 -> 167
    ]);
    const h = await t.asAdmin((q) => q<{ i: boolean }>('SELECT prices_include_vat AS i FROM purchase_orders WHERE id = $1', [po]));
    expect(h[0]!.i).toBe(false);
  });

  it('prices with VAT: TTC = qty x price, VAT inside; the order keeps the setting it was made with', async () => {
    const po = await createPo(T, [priced(T, 'wood', 'piece', 3, 1199)]);
    // TTC 3597; VAT round(3597 x 2000 / 12000) = round(599.5) = 600; HT 2997.
    expect(await lines(po)).toEqual([{ t: '3597', v: '600', p: '1199', r: 2000, s: 'unit_price' }]);
    await t.asAdmin((q) => q('UPDATE companies SET prices_include_vat = false WHERE id = $1', [T.co.companyId]));
    try {
      await t.asUser(T.as('achats'), (q) =>
        q('SELECT app.update_purchase_order_once($1, $2, $3::jsonb, NULL, NULL)', [randomUUID(), po, JSON.stringify([priced(T, 'wood', 'piece', 2, 1199)])]),
      );
      // Still TTC (copied at creation): 2398, VAT round(399.67) = 400.
      expect(await lines(po)).toEqual([{ t: '2398', v: '400', p: '1199', r: 2000, s: 'unit_price' }]);
    } finally {
      await t.asAdmin((q) => q('UPDATE companies SET prices_include_vat = true WHERE id = $1', [T.co.companyId]));
    }
  });

  it('a stored priced line can only hold the computed amounts (the trigger recomputes them on any write)', async () => {
    const po = await createPo(L, [priced(L, 'wood', 'piece', 2, 1000)]);
    await t.asAdmin((q) => q('UPDATE purchase_order_lines SET line_total_centimes = 1, vat_centimes = 0 WHERE purchase_order_id = $1', [po]));
    expect((await lines(po))[0]).toMatchObject({ t: '2400', v: '400' });
    await t.asAdmin((q) => q('UPDATE purchase_order_lines SET unit_price_centimes = 500 WHERE purchase_order_id = $1', [po]));
    expect((await lines(po))[0]).toMatchObject({ t: '1200', v: '200', p: '500' });
  });

  it('typed totals still accepted (flag typed_total, no price, no rate); mixes and bad values refused', async () => {
    const po = await createPo(L, [typed(L, 3, 1000, 167)]);
    expect(await lines(po)).toEqual([{ t: '1000', v: '167', p: null, r: null, s: 'typed_total' }]);
    const bad = async (line: object) => createPo(L, [line]);
    await expect(bad({ ...priced(L, 'wood', 'piece', 1, 100), line_total_centimes: 120 })).rejects.toThrow('invalid_event');
    await expect(bad({ item_id: L.cat.wood, unit_id: L.cat.piece, qty: 1 })).rejects.toThrow('invalid_event');
    await expect(bad({ ...priced(L, 'wood', 'piece', 1, 100), vat_rate_bp: null })).rejects.toThrow('invalid_event');
    await expect(bad(priced(L, 'wood', 'piece', 1, -1))).rejects.toThrow('invalid_amount');
    await expect(bad(priced(L, 'wood', 'piece', 1, 100, 700))).rejects.toThrow('invalid_rate'); // inactive
    await expect(bad(priced(L, 'wood', 'piece', 1, 100, 1900))).rejects.toThrow('invalid_rate'); // not listed
    await expect(bad(priced(L, 'wood', 'piece', 0, 100))).rejects.toThrow('invalid_quantity');
    await expect(bad({ ...priced(L, 'wood', 'piece', 1, 100), item_id: B.cat.wood })).rejects.toThrow('not_found');
  });

  it('huge price x qty -> invalid_amount (never a numeric overflow), at insert and on a direct update', async () => {
    const bad = async (line: object) => createPo(L, [line]);
    await expect(bad(priced(L, 'wood', 'piece', 99999999999, 1000000000000))).rejects.toThrow('invalid_amount');
    await expect(bad(priced(L, 'wood', 'piece', 2000000, 1000000))).rejects.toThrow('invalid_amount'); // 2 x 10^12
    await expect(bad(priced(L, 'wood', 'piece', 1, 1000000000001))).rejects.toThrow('invalid_amount');
    // At the bound exactly: accepted (10^12 HT; + 20 % fits a bigint).
    const ok = await bad(priced(L, 'wood', 'piece', 1000, 1000000000));
    expect((await lines(ok))[0]).toMatchObject({ t: '1200000000000', v: '200000000000' });
    await expect(
      t.asAdmin((q) => q('UPDATE purchase_order_lines SET qty = 99999999999 WHERE purchase_order_id = $1', [ok])),
    ).rejects.toThrow('invalid_amount');
  });

  it('typed-line switch: off -> create / update wrappers refuse typed lines; priced ones and app.create_purchase_order (site requests) still pass', async () => {
    const setSwitch = (on: boolean) =>
      t.asAdmin((q) => q(`CREATE OR REPLACE FUNCTION app._po_typed_lines_allowed() RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT ${on} $$`));
    await setSwitch(false);
    try {
      await expect(createPo(L, [typed(L, 1, 100, 0)])).rejects.toThrow('invalid_event');
      const po = await createPo(L, [priced(L, 'wood', 'piece', 1, 100)]);
      await expect(
        t.asUser(L.as('achats'), (q) =>
          q('SELECT app.update_purchase_order_once($1, $2, $3::jsonb, NULL, NULL)', [randomUUID(), po, JSON.stringify([typed(L, 1, 100, 0)])]),
        ),
      ).rejects.toThrow('invalid_event');
      const site = await v<string>(L.as('achats'), 'SELECT app.create_purchase_order($1, $2::jsonb, NULL)::text AS v', [L.p.supplier, JSON.stringify([typed(L, 1, 500, 0)])]);
      expect(await lines(site)).toEqual([{ t: '500', v: '0', p: null, r: null, s: 'typed_total' }]);
    } finally {
      await setSwitch(true);
    }
    expect(await createPo(L, [typed(L, 1, 100, 0)])).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('the site request path (0079, typed lines through app.create_purchase_order) is unchanged', async () => {
    const id = await v<string>(L.as('achats'), 'SELECT app.create_purchase_order($1, $2::jsonb, NULL)::text AS v', [
      L.p.supplier,
      JSON.stringify([typed(L, 1, 500, 0)]),
    ]);
    expect(await lines(id)).toEqual([{ t: '500', v: '0', p: null, r: null, s: 'typed_total' }]);
  });
});

describe('printed numbers BCF / BRF', () => {
  const disp = (kind: string, y: number | null, n: number | null) => v<string | null>(L.as('ventes'), 'SELECT app._doc_display_number($1, $2, $3) AS v', [kind, y, n]);
  const m = (kind: string, y: number, n: number, s: string) => v<boolean>(L.as('ventes'), 'SELECT app._doc_number_matches($1, $2, $3, $4) AS v', [kind, y, n, s]);
  it('BCF-YYYY-NNNN for orders, BRF-YYYY-NNNN for receipts, drafts null; the others unchanged', async () => {
    expect(await disp('purchase_order', 2026, 41)).toBe('BCF-2026-0041');
    expect(await disp('receipt', 2026, 12345)).toBe('BRF-2026-12345');
    expect(await disp('purchase_order', null, null)).toBeNull();
    expect(await disp('quote', 2026, 1)).toBe('DV-2026-0001');
    expect(await disp('sales_order', 2026, 1)).toBe('BC-2026-0001');
  });
  it('number search: the prefix of the kind only', async () => {
    for (const s of ['BCF-2026-0041', 'bcf-2026-41', '2026-41', '41']) expect([s, await m('purchase_order', 2026, 41, s)]).toEqual([s, true]);
    for (const s of ['BC-2026-0041', 'BRF-2026-0041', 'BCFX-2026-0041']) expect([s, await m('purchase_order', 2026, 41, s)]).toEqual([s, false]);
    expect(await m('receipt', 2026, 41, 'BRF-2026-0041')).toBe(true);
    expect(await m('sales_order', 2026, 41, 'BCF-2026-0041')).toBe(false);
    expect(await m('quote', 2026, 41, 'DV-2026-0041')).toBe(true);
  });
  it('a confirmed order prints BCF-<year>-0001 (its own series, not the sales orders one)', async () => {
    const po = await createPo(B, [priced(B, 'wood', 'piece', 1, 100)]);
    const n = await send(B, po);
    const r = await t.asAdmin((q) => q<{ d: string; y: number }>(`SELECT app._doc_display_number('purchase_order', year, number) AS d, year AS y FROM purchase_orders WHERE id = $1`, [po]));
    expect(n).toBe(1);
    expect(r[0]!.d).toBe(`BCF-${r[0]!.y}-0001`);
  });
});

describe('supplier reference', () => {
  it('trimmed at creation; set on a sent order; refused on a closed one, empty, too long; replay keeps it in the hash', async () => {
    const ev = randomUUID();
    const po = await createPo(L, [priced(L, 'wood', 'piece', 1, 100)], '  CF-77 ', 'achats', ev);
    const ref = async () => (await t.asAdmin((q) => q<{ r: string | null }>('SELECT supplier_ref AS r FROM purchase_orders WHERE id = $1', [po])))[0]!.r;
    expect(await ref()).toBe('CF-77');
    expect(await createPo(L, [priced(L, 'wood', 'piece', 1, 100)], '  CF-77 ', 'achats', ev)).toBe(po);
    await expect(createPo(L, [priced(L, 'wood', 'piece', 1, 100)], 'CF-78', 'achats', ev)).rejects.toThrow('invalid_event');
    await send(L, po);
    const set = (r: string | null, role: Role = 'achats', id = po) =>
      t.asUser(L.as(role), (q) => q('SELECT app.set_purchase_order_supplier_ref($1, $2)', [id, r]));
    await set('CF-78');
    expect(await ref()).toBe('CF-78');
    await expect(set('   ')).rejects.toThrow('invalid_event');
    await expect(set('x'.repeat(101))).rejects.toThrow('invalid_event');
    await expect(set('X', 'magasin')).rejects.toThrow('forbidden_role');
    await expect(t.asUser(B.as('achats'), (q) => q('SELECT app.set_purchase_order_supplier_ref($1, $2)', [po, 'X']))).rejects.toThrow('not_found');
    await set(null);
    expect(await ref()).toBeNull();
    await t.asUser(L.as('achats'), (q) => q('SELECT app.close_purchase_order($1)', [po]));
    await expect(set('CF-79')).rejects.toThrow('invalid_transition');
    // A sent order's other columns are still frozen.
    await expect(t.asAdmin((q) => q('UPDATE purchase_orders SET note = $2 WHERE id = $1', [po, 'x']))).rejects.toThrow('immutable_row');
  });
  it('update replaces it (null clears); not a draft -> invalid_transition', async () => {
    const po = await createPo(L, [priced(L, 'wood', 'piece', 1, 100)], 'A');
    const upd = (r: string | null) =>
      t.asUser(L.as('achats'), (q) =>
        q('SELECT app.update_purchase_order_once($1, $2, $3::jsonb, NULL, $4)', [randomUUID(), po, JSON.stringify([priced(L, 'wood', 'piece', 1, 100)]), r]),
      );
    await upd(null);
    expect((await t.asAdmin((q) => q<{ r: string | null }>('SELECT supplier_ref AS r FROM purchase_orders WHERE id = $1', [po])))[0]!.r).toBeNull();
    await send(L, po);
    await expect(upd('B')).rejects.toThrow('invalid_transition');
  });
});

describe('bill from an order (received, not billed)', () => {
  it('releases the PO-generated bill for confirmation once its PDF is attached', async () => {
    const po = await createPo(L, [priced(L, 'wood', 'piece', 1, 1250)]);
    await send(L, po);
    await receive(L, po, (await poLineIds(po))[0]!, L.cat.wood, 1);
    const id = await billFromPo(L, po, { supplier_ref: 'PO-ATTACH', invoice_date: '2026-01-15' });
    const buyer = L.as('achats');
    const check = await v<string>(buyer, 'SELECT app.request_supplier_invoice_check($1) AS v', [id]);
    await v(buyer, 'SELECT app.attach_supplier_invoice_file($1,$2) AS v', [id, await docFile(L)]);
    expect(await t.asAdmin((q) => q('SELECT status FROM text_checks WHERE id=$1', [check]))).toEqual([{ status: 'superseded' }]);
    await t.asUser(buyer, (q) => q('SELECT app.confirm_supplier_invoice($1)', [id]));
    expect((await billHead(id)).s).toBe('confirmed');
  });

  it('two receipts of one priced line: one bill line each, shares adding up to the order line to the centime; header = the sums', async () => {
    const po = await createPo(L, [priced(L, 'wood', 'piece', 10, 1250), priced(L, 'screw', 'piece', 7, 333)]);
    await send(L, po);
    const [w, s] = await poLineIds(po);
    const r1 = await receive(L, po, w!, L.cat.wood, 4);
    const r2 = await receive(L, po, w!, L.cat.wood, 6);
    const r3 = await receive(L, po, s!, L.cat.screw, 7);
    const bill = await billFromPo(L, po, { supplier_ref: 'FA-1', invoice_date: '2026-01-15' }, { file: await docFile(L) });
    // wood: HT 12500, VAT 2500, TTC 15000 shared 4/10 -> 6000 / 1000, the rest 9000 / 1500.
    // screw: HT 2331, VAT 466.2 -> 466, TTC 2797.
    expect(await billLines(bill)).toEqual([
      { qty: '4.000', t: '6000', v: '1000', r: 2000, rl: r1, unit: L.cat.piece },
      { qty: '6.000', t: '9000', v: '1500', r: 2000, rl: r2, unit: L.cat.piece },
      { qty: '7.000', t: '2797', v: '466', r: 2000, rl: r3, unit: L.cat.piece },
    ]);
    expect(await billHead(bill)).toMatchObject({ t: '17797', v: '2966', s: 'proposed', reason: null });
    const po_total = await t.asAdmin((q) => q<{ t: string }>('SELECT sum(line_total_centimes)::text AS t FROM purchase_order_lines WHERE purchase_order_id = $1', [po]));
    expect(po_total[0]!.t).toBe('17797');
    // A second click: the proposed bill already holds everything -> nothing to bill.
    await expect(billFromPo(L, po)).rejects.toThrow('empty_document');
    // Confirmed, it still counts; the order's lines are fully billed.
    await t.asUser(L.as('admin'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [bill]));
    await expect(billFromPo(L, po)).rejects.toThrow('empty_document');
  });

  it('partial receipt of a box line: price x the received qty in the line unit (Odoo), confirmed; the rest billed later', async () => {
    const po = await createPo(L, [priced(L, 'screw', 'box', 3, 333, 1000)]);
    await send(L, po);
    const [s] = await poLineIds(po);
    await receive(L, po, s!, L.cat.screw, 150); // 1.5 box
    const b1 = await billFromPo(L, po, { supplier_ref: 'FA-2', invoice_date: '2026-01-15' }, { file: await docFile(L) });
    // 1.5 x 333 = 499.5 -> 500 HT, VAT 50, TTC 550 (the order line: HT 999, VAT 100, TTC 1099).
    expect((await billLines(b1)).map((l) => [l.qty, l.t, l.v])).toEqual([['150.000', '550', '50']]);
    await t.asUser(L.as('admin'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [b1]));
    await receive(L, po, s!, L.cat.screw, 150);
    const b2 = await billFromPo(L, po);
    // Cumulative rounding (0248): PO line is 1099 / 100, b1 billed 550 / 50 -> b2 gets 549 / 50 (sum = 1099 / 100).
    expect((await billLines(b2)).map((l) => [l.qty, l.t, l.v])).toEqual([['150.000', '549', '50']]);
    expect(await billHead(b2)).toMatchObject({ t: '549', v: '50', s: 'needs_check' }); // no reference / date yet
  });

  it('a typed line: pro rata of its TTC and VAT (0025 receipt rule); a rejected bill frees its quantity', async () => {
    const po = await createPo(L, [typed(L, 3, 1000, 167)]);
    await send(L, po);
    const [w] = await poLineIds(po);
    await receive(L, po, w!, L.cat.wood, 1);
    const b = await billFromPo(L, po, { total_centimes: 333 });
    expect((await billLines(b)).map((l) => [l.qty, l.t, l.v, l.r])).toEqual([['1.000', '333', '56', null]]);
    // Only one header amount given: kept as typed (the person checks it), no fill.
    expect(await billHead(b)).toMatchObject({ t: '333', v: null, s: 'needs_check' });
    await t.asUser(L.as('admin'), (q) => q('SELECT app.reject_supplier_invoice($1)', [b]));
    const again = await billFromPo(L, po);
    expect((await billLines(again)).map((l) => [l.qty, l.t])).toEqual([['1.000', '333']]);
  });

  it('carries a uniquely reconstructed typed-total VAT rate to every receipt slice without changing centimes', async () => {
    // Full source: 3 x 166 HT, VAT 99.6 rounded to 100. The middle slice has the rounding centime.
    const po = await createPo(L, [typed(L, 3, 598, 100), typed(L, 1, 10700, 700)]);
    await send(L, po);
    const [split, historical] = await poLineIds(po);
    for (let index = 0; index < 3; index++) await receive(L, po, split!, L.cat.wood, 1);
    await receive(L, po, historical!, L.cat.wood, 1);
    const bill = await billFromPo(L, po);
    expect((await billLines(bill)).map((l) => [l.t, l.v, l.r])).toEqual([
      ['199', '33', 2000],
      ['200', '34', 2000],
      ['199', '33', 2000],
      ['10700', '700', 700],
    ]);
    expect(await lines(po)).toEqual([
      { t: '598', v: '100', p: null, r: null, s: 'typed_total' },
      { t: '10700', v: '700', p: null, r: null, s: 'typed_total' },
    ]);
  });

  it('leaves zero, ambiguous, and other-company-only typed VAT rates unclassified', async () => {
    // 5 TTC / 1 VAT fits both 14% and 20%; 11250 TTC / 1250 VAT fits only the other company's 12.5%.
    await t.asAdmin((q) => q(
      `INSERT INTO vat_rates (company_id, rate_bp, label, active) VALUES ($1, 1250, 'Taux fictif', false)`,
      [B.co.companyId],
    ));
    const po = await createPo(L, [typed(L, 1, 12000, 0), typed(L, 1, 5, 1), typed(L, 1, 11250, 1250)]);
    await send(L, po);
    for (const line of await poLineIds(po)) await receive(L, po, line, L.cat.wood, 1);
    const bill = await billFromPo(L, po);
    expect((await billLines(bill)).map((l) => [l.t, l.v, l.r])).toEqual([
      ['12000', '0', null],
      ['5', '1', null],
      ['11250', '1250', null],
    ]);
  });

  const unverified = (bill: string) =>
    t.asAdmin((q) => q<{ u: boolean; v: string | null; r: number | null }>(
      'SELECT vat_unverified AS u, vat_centimes::text AS v, vat_rate_bp AS r FROM supplier_invoice_lines WHERE supplier_invoice_id = $1 ORDER BY position', [bill]));

  it('P1-16 residual: a typed line with no single fitting rate is flagged to check, its VAT stays as typed; a fitting or zero-VAT line is not', async () => {
    // 5 TTC / 1 VAT fits 14 % and 20 % (ambiguous); 1000 / 50 fits no rate (5 % is not a rate of this company); 12000 / 0 is zero VAT; 598 / 100 fits only 20 %.
    const po = await createPo(L, [typed(L, 1, 5, 1), typed(L, 1, 1000, 50), typed(L, 1, 12000, 0), typed(L, 3, 598, 100)]);
    await send(L, po);
    const ids = await poLineIds(po);
    for (const [n, line] of ids.entries()) await receive(L, po, line, L.cat.wood, n === 3 ? 3 : 1);
    const bill = await billFromPo(L, po, { supplier_ref: 'FA-TV', invoice_date: '2026-01-15' }, { file: await docFile(L) });
    expect(await unverified(bill)).toEqual([
      { u: true, v: '1', r: null },
      { u: true, v: '50', r: null },
      { u: false, v: '0', r: null },
      { u: false, v: '100', r: 2000 },
    ]);
    // The bill waits in the "to check" list, with the VAT total exactly the typed amounts (nothing over-claimed).
    expect(await billHead(bill)).toMatchObject({ t: '13603', v: '151', s: 'needs_check', reason: 'vat_unverified' });
    // A header edit keeps the bill in needs_check: the mark is part of the machine checks.
    await t.asUser(L.as('admin'), (q) => q('SELECT app.update_supplier_invoice($1, $2::jsonb, NULL)', [bill, JSON.stringify({ supplier_ref: 'FA-TV2' })]));
    expect(await billHead(bill)).toMatchObject({ s: 'needs_check', reason: 'vat_unverified' });
  });

  it('P1-16 residual: a bill whose typed lines all fit stays proposed and unflagged', async () => {
    const po = await createPo(T, [typed(T, 3, 300, 50)]);
    await send(T, po);
    const [line] = await poLineIds(po);
    await receive(T, po, line!, T.cat.wood, 3);
    const bill = await billFromPo(T, po, { supplier_ref: 'FA-OK', invoice_date: '2026-01-15' }, { file: await docFile(T) });
    expect(await unverified(bill)).toEqual([{ u: false, v: '50', r: 2000 }]);
    expect(await billHead(bill)).toMatchObject({ s: 'proposed', reason: null });
  });

  it('reconstructs VAT from the saved TTC pricing basis of a typed order', async () => {
    // Three times 100 TTC gives 300 / 50 at 20%; reconstructing from a rounded HT unit gives 299 TTC.
    const po = await createPo(T, [typed(T, 3, 300, 50)]);
    await send(T, po);
    const [line] = await poLineIds(po);
    await receive(T, po, line!, T.cat.wood, 3);
    const bill = await billFromPo(T, po);
    expect((await billLines(bill)).map((l) => [l.t, l.v, l.r])).toEqual([['300', '50', 2000]]);
  });

  it('cumulative rounding across 3 partial bills (typed_total and unit_price): sum matches PO line to the centime (X2-003)', async () => {
    // 1. typed_total: 0.333 @ 100c TTC / 17c VAT, received and billed in 3 x 0.111
    const poTyped = await createPo(L, [typed(L, 0.333, 100, 17)]);
    await send(L, poTyped);
    const [lt] = await poLineIds(poTyped);
    const typedBills: string[] = [];
    for (let k = 0; k < 3; k++) {
      await receive(L, poTyped, lt!, L.cat.wood, 0.111);
      typedBills.push(await billFromPo(L, poTyped));
    }
    const typedRes = await Promise.all(typedBills.map((b) => billLines(b)));
    const typedTtcSum = typedRes.reduce((acc, ls) => acc + Number(ls[0]!.t), 0);
    const typedVatSum = typedRes.reduce((acc, ls) => acc + Number(ls[0]!.v), 0);
    expect([typedTtcSum, typedVatSum]).toEqual([100, 17]);
    expect(typedRes.map((ls) => [ls[0]!.t, ls[0]!.v])).toEqual([
      ['33', '6'],
      ['34', '5'],
      ['33', '6'],
    ]);

    // 2. unit_price (HT): 0.333 @ 335c + 20% VAT -> PO 134c TTC / 22c VAT, received and billed in 3 x 0.111
    const poPriced = await createPo(L, [priced(L, 'wood', 'piece', 0.333, 335, 2000)]);
    await send(L, poPriced);
    const [lp] = await poLineIds(poPriced);
    expect((await lines(poPriced))[0]).toMatchObject({ t: '134', v: '22', s: 'unit_price' });

    await receive(L, poPriced, lp!, L.cat.wood, 0.111);
    const pb1 = await billFromPo(L, poPriced, { supplier_ref: 'FA-P1', invoice_date: '2026-01-15' }, { file: await docFile(L) });
    await t.asUser(L.as('admin'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [pb1]));

    await receive(L, poPriced, lp!, L.cat.wood, 0.111);
    const pb2Rejected = await billFromPo(L, poPriced);
    await t.asUser(L.as('admin'), (q) => q('SELECT app.reject_supplier_invoice($1)', [pb2Rejected]));
    const pb2 = await billFromPo(L, poPriced); // stays needs_check (non-rejected)

    await receive(L, poPriced, lp!, L.cat.wood, 0.111);
    const pb3 = await billFromPo(L, poPriced);

    const pricedRes = await Promise.all([pb1, pb2, pb3].map((b) => billLines(b)));
    const pricedTtcSum = pricedRes.reduce((acc, ls) => acc + Number(ls[0]!.t), 0);
    const pricedVatSum = pricedRes.reduce((acc, ls) => acc + Number(ls[0]!.v), 0);
    expect([pricedTtcSum, pricedVatSum]).toEqual([134, 22]);
    expect(pricedRes.map((ls) => [ls[0]!.t, ls[0]!.v])).toEqual([
      ['44', '7'],
      ['45', '8'],
      ['45', '7'],
    ]);

    // 3. unit_price (TTC company): 0.333 @ 301c incl. 20% VAT -> 3 x 0.111 sums exactly to PO line
    const poTtc = await createPo(T, [priced(T, 'wood', 'piece', 0.333, 301, 2000)]);
    await send(T, poTtc);
    const [poTtcLine] = await lines(poTtc);
    const [lttc] = await poLineIds(poTtc);
    const ttcBills: string[] = [];
    for (let k = 0; k < 3; k++) {
      await receive(T, poTtc, lttc!, T.cat.wood, 0.111);
      ttcBills.push(await billFromPo(T, poTtc));
    }
    const ttcRes = await Promise.all(ttcBills.map((b) => billLines(b)));
    expect(ttcRes.reduce((acc, ls) => acc + Number(ls[0]!.t), 0)).toBe(Number(poTtcLine!.t));
    expect(ttcRes.reduce((acc, ls) => acc + Number(ls[0]!.v), 0)).toBe(Number(poTtcLine!.v));
  });


  it('0249: an earlier bill line with no total counts at its share of the order line, never 0 (no overbilling)', async () => {
    // typed line: 3 pieces, TTC 1000 / VAT 167.
    const po = await createPo(L, [typed(L, 3, 1000, 167)]);
    await send(L, po);
    const [w] = await poLineIds(po);
    const setLine = (bill: string, total: number | null, vat: number | null) =>
      t.asAdmin((q) => q('UPDATE supplier_invoice_lines SET line_total_centimes = $2, vat_centimes = $3 WHERE supplier_invoice_id = $1', [bill, total, vat]));
    await receive(L, po, w!, L.cat.wood, 1);
    const b1 = await billFromPo(L, po);
    expect((await billLines(b1)).map((l) => [l.qty, l.t, l.v])).toEqual([['1.000', '333', '56']]);
    await setLine(b1, null, null); // qty kept, totals wiped (b1 stays needs_check)
    expect((await billLines(b1)).map((l) => [l.qty, l.t, l.v])).toEqual([['1.000', null, null]]);
    await receive(L, po, w!, L.cat.wood, 1);
    const b2 = await billFromPo(L, po);
    // b1 counts as round(1000 x 1/3) = 333 / round(167 x 1/3) = 56; target for 2 pieces 667 / 111 -> 334 / 55.
    // (0248 counted b1 as 0 and gave b2 the whole 667 / 111.)
    expect((await billLines(b2)).map((l) => [l.qty, l.t, l.v])).toEqual([['1.000', '334', '55']]);
    await receive(L, po, w!, L.cat.wood, 1);
    const b3 = await billFromPo(L, po);
    // last piece: target = the order line (1000 / 167) - (333 + 334) / (56 + 55) = 333 / 56.
    expect((await billLines(b3)).map((l) => [l.qty, l.t, l.v])).toEqual([['1.000', '333', '56']]);
    expect(333 + 334 + 333).toBe(1000);
    // A null VAT with a known total: counted at its share, capped at that total.
    await setLine(b1, 20, null);
    await t.asUser(L.as('admin'), (q) => q('SELECT app.reject_supplier_invoice($1)', [b3]));
    const b3bis = await billFromPo(L, po);
    // b1 = 20 / min(20, 56) = 20, b2 = 334 / 55 -> 1000 - 354 = 646, 167 - 75 = 92.
    expect((await billLines(b3bis)).map((l) => [l.qty, l.t, l.v])).toEqual([['1.000', '646', '92']]);
  });

  it('0249: earlier bills above the target -> the next bill gets TTC 0 and VAT 0, never negative', async () => {
    const po = await createPo(L, [typed(L, 3, 1000, 167)]);
    await send(L, po);
    const [w] = await poLineIds(po);
    await receive(L, po, w!, L.cat.wood, 1);
    const b1 = await billFromPo(L, po);
    // The supplier billed 900 / 150 for the first piece (target 333 / 56).
    await t.asAdmin((q) => q('UPDATE supplier_invoice_lines SET line_total_centimes = 900, vat_centimes = 150 WHERE supplier_invoice_id = $1', [b1]));
    await receive(L, po, w!, L.cat.wood, 1);
    const b2 = await billFromPo(L, po);
    // target for 2 pieces 667 / 111, already 900 / 150 -> 0 / 0.
    expect((await billLines(b2)).map((l) => [l.qty, l.t, l.v])).toEqual([['1.000', '0', '0']]);
    await receive(L, po, w!, L.cat.wood, 1);
    const b3 = await billFromPo(L, po);
    // last piece: 1000 - 900 - 0 = 100; VAT min(100, 167 - 150) = 17.
    expect((await billLines(b3)).map((l) => [l.qty, l.t, l.v])).toEqual([['1.000', '100', '17']]);
  });

  it('0249: three partial bills of a priced line sum exactly to the order total, to the centime', async () => {
    // 3 pieces @ 333 HT + 20%: order line HT 999, VAT 199.8 -> 200, TTC 1199.
    const po = await createPo(L, [priced(L, 'wood', 'piece', 3, 333)]);
    await send(L, po);
    const [w] = await poLineIds(po);
    expect((await lines(po))[0]).toMatchObject({ t: '1199', v: '200' });
    await receive(L, po, w!, L.cat.wood, 1);
    const b1 = await billFromPo(L, po, { supplier_ref: 'FA-0249-1', invoice_date: '2026-01-15' }, { file: await docFile(L) });
    await t.asUser(L.as('admin'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [b1]));
    await receive(L, po, w!, L.cat.wood, 1);
    const b2 = await billFromPo(L, po);
    await receive(L, po, w!, L.cat.wood, 1);
    const b3 = await billFromPo(L, po);
    const got = await Promise.all([b1, b2, b3].map(async (b) => (await billLines(b)).map((l) => [l.t, l.v])[0]));
    // 1 piece 400 / 67; 2 pieces 799 / 133 -> 399 / 66; 3 pieces 1199 / 200 -> 400 / 67.
    expect(got).toEqual([
      ['400', '67'],
      ['399', '66'],
      ['400', '67'],
    ]);
    const heads = await Promise.all([b1, b2, b3].map((b) => billHead(b)));
    expect(heads.reduce((a, h) => a + Number(h.t), 0)).toBe(1199);
    expect(heads.reduce((a, h) => a + Number(h.v), 0)).toBe(200);
  });

  it('replay: the same event -> the same bill (even with nothing left); other content -> invalid_event', async () => {
    const po = await createPo(L, [priced(L, 'wood', 'piece', 2, 1000)]);
    await send(L, po);
    const [w] = await poLineIds(po);
    await receive(L, po, w!, L.cat.wood, 2);
    const ev = randomUUID();
    const b = await billFromPo(L, po, {}, { event: ev });
    expect(await billFromPo(L, po, {}, { event: ev })).toBe(b);
    expect((await billHead(b)).ev).toBe(ev);
    await expect(billFromPo(L, po, { supplier_ref: 'X' }, { event: ev })).rejects.toThrow('invalid_event');
    // The same event through the plain 0075 path (no order) is another content.
    await expect(
      v(L.as('achats'), `SELECT app.propose_supplier_bill_once($1, NULL, 'invoice', $2::jsonb, '[]'::jsonb)::text AS v`, [ev, JSON.stringify({ supplier_id: L.p.supplier })]),
    ).rejects.toThrow('invalid_event');
  });

  it('refusals: draft order, other supplier, lines given, credit note, corrects_id, other company, roles', async () => {
    const draft = await createPo(L, [priced(L, 'wood', 'piece', 1, 100)]);
    await expect(billFromPo(L, draft)).rejects.toThrow('invalid_transition');
    const po = await createPo(L, [priced(L, 'wood', 'piece', 1, 100)]);
    await send(L, po);
    await expect(billFromPo(L, po)).rejects.toThrow('empty_document'); // nothing received
    const [w] = await poLineIds(po);
    await receive(L, po, w!, L.cat.wood, 1);
    await expect(billFromPo(L, po, { supplier_id: randomUUID() })).rejects.toThrow('invalid_event');
    await expect(billFromPo(L, po, {}, { lines: [{ description: 'x' }] })).rejects.toThrow('invalid_event');
    await expect(billFromPo(L, po, {}, { kind: 'credit_note' })).rejects.toThrow('invalid_event');
    await expect(billFromPo(L, po, { corrects_id: randomUUID() })).rejects.toThrow('invalid_event');
    await expect(billFromPo(L, po, { bogus: 1 })).rejects.toThrow('invalid_event');
    await expect(
      v(B.as('achats'), `SELECT app.propose_supplier_bill_once($1, NULL, 'invoice', $2::jsonb, '[]'::jsonb, $3)::text AS v`, [
        randomUUID(),
        JSON.stringify({ supplier_id: B.p.supplier }),
        po,
      ]),
    ).rejects.toThrow('not_found');
    // magasin drafts bills but does not see purchases (prices of the order).
    await expect(billFromPo(L, po, {}, { role: 'magasin' })).rejects.toThrow('forbidden_role');
    await expect(billFromPo(L, po, {}, { role: 'ventes' })).rejects.toThrow('forbidden_role');
    // Still billable after all those refusals.
    expect(await billFromPo(L, po)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('po_id null = exactly the 0075 path', async () => {
    const b = await v<string>(L.as('magasin'), `SELECT app.propose_supplier_bill_once($1, NULL, 'invoice', $2::jsonb, '[]'::jsonb, NULL)::text AS v`, [
      randomUUID(),
      JSON.stringify({ supplier_id: L.p.supplier }),
    ]);
    expect(await billHead(b)).toMatchObject({ s: 'needs_check' });
  });
});

// ---- back-fill of lines made before 0099 (PGlite, part-way migration) ---------------------------

async function inTx<T>(db: Db, setup: [string, unknown[]][], fn: (q: Db['query']) => Promise<T>): Promise<T> {
  await db.exec('BEGIN');
  try {
    for (const [s, p] of setup) await db.query(s, p);
    const r = await fn(db.query.bind(db));
    await db.exec('COMMIT');
    return r;
  } catch (e) {
    await db.exec('ROLLBACK');
    throw e;
  }
}

function forTest(db: Db): TestDb {
  return {
    db,
    asAdmin: (fn) => inTx(db, [], fn),
    asUser: (c, fn) =>
      inTx(
        db,
        [
          ['SET LOCAL ROLE app_user', []],
          [`SELECT set_config('app.user_id', $1, true)`, [c.userId]],
          [`SELECT set_config('app.company_id', $1, true)`, [c.companyId]],
          [`SELECT set_config('app.device_id', $1, true)`, [c.deviceId ?? '']],
        ],
        fn,
      ),
  };
}

describe('0099 back-fill', () => {
  it('existing lines: exactly one rate gives the stored amounts back -> unit_price; else typed_total, amounts untouched; sent orders too', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'db-0099-'));
    for (const f of readdirSync(MIGRATIONS_DIR)) if (/^\d{4}_.*\.sql$/.test(f) && f < '0099') copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
    const db = await openPglite();
    try {
      await migrate(db, dir);
      const tt = forTest(db);
      const mk = async (name: string, incl: boolean) => {
        const co = await seedCompany(tt, name);
        const cat = await seedCatalog(tt, co.companyId);
        const p = await seedPartners(tt, co);
        await tt.asAdmin(async (q) => {
          await q('UPDATE companies SET prices_include_vat = $2 WHERE id = $1', [co.companyId, incl]);
          await q(`INSERT INTO vat_rates (company_id, rate_bp, label) VALUES ($1, 1000, 'dix') ON CONFLICT DO NOTHING`, [co.companyId]);
        });
        const as = { userId: co.userIds.admin, companyId: co.companyId };
        const po = async (ls: [number, number, number][], sent: boolean) => {
          const id = (
            await tt.asUser(as, (q) =>
              q<{ v: string }>('SELECT app.create_purchase_order($1, $2::jsonb, NULL)::text AS v', [
                p.supplier,
                JSON.stringify(ls.map(([qty, tot, vat]) => ({ item_id: cat.wood, unit_id: cat.piece, qty, line_total_centimes: tot, vat_centimes: vat }))),
              ]),
            )
          )[0]!.v;
          if (sent) await tt.asUser(as, (q) => q('SELECT app.send_purchase_order($1)', [id]));
          return id;
        };
        return { co, po };
      };
      const ttc = await mk('Avant TTC', true);
      const ht = await mk('Avant HT', false);
      // TTC company: 3 x 1200 incl. 20 % (600) -> fits; 1000 / 167 over 3 -> 333 x 3 = 999, no fit; 1200 / 100 -> no rate.
      const a = await ttc.po([[3, 3600, 600], [3, 1000, 167], [1, 1200, 100]], true);
      // HT company: 2 x 500 HT + 10 % -> 1100 / 100 fits (rate 1000); 0 / 0 fits every rate (two) -> typed.
      const b = await ht.po([[2, 1100, 100], [1, 0, 0]], false);
      copyFileSync(join(MIGRATIONS_DIR, '0099_achats_a3d.sql'), join(dir, '0099_achats_a3d.sql'));
      expect(await migrate(db, dir)).toEqual(['0099']);
      const read = (id: string) =>
        db.query<{ t: string; v: string; p: string | null; r: number | null; s: string; i: boolean }>(
          `SELECT l.line_total_centimes::text AS t, l.vat_centimes::text AS v, l.unit_price_centimes::text AS p, l.vat_rate_bp AS r,
                  l.price_source AS s, o.prices_include_vat AS i
             FROM purchase_order_lines l JOIN purchase_orders o ON o.id = l.purchase_order_id
            WHERE l.purchase_order_id = $1 ORDER BY l.position`,
          [id],
        );
      expect(await read(a)).toEqual([
        { t: '3600', v: '600', p: '1200', r: 2000, s: 'unit_price', i: true },
        { t: '1000', v: '167', p: null, r: null, s: 'typed_total', i: true },
        { t: '1200', v: '100', p: null, r: null, s: 'typed_total', i: true },
      ]);
      expect(await read(b)).toEqual([
        { t: '1100', v: '100', p: '500', r: 1000, s: 'unit_price', i: false },
        { t: '0', v: '0', p: null, r: null, s: 'typed_total', i: false },
      ]);
      // The sent order's lines stay frozen after the back-fill.
      await expect(db.query('UPDATE purchase_order_lines SET qty = 4 WHERE purchase_order_id = $1', [a])).rejects.toThrow('immutable_row');
    } finally {
      await db.close();
    }
  });
});

it('upgrades an edited PO bill with an original reference and date, and leaves a manual receipt-linked bill under review', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'db-0564-'));
  const db = await openPglite();
  try {
    for (const file of readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql') && file < '0564')) {
      copyFileSync(join(MIGRATIONS_DIR, file), join(dir, file));
    }
    await migrate(db, dir);
    const legacy = forTest(db);
    const company = await seedInvoicing(legacy, 'Historique achats', { live: false });
    const buyer = company.as('owner');
    const write = async (sql: string, args: unknown[] = []) =>
      (await legacy.asUser(buyer, (q) => q<{ id: string }>(sql, args)))[0]!.id;
    const po = await write('SELECT app.create_purchase_order_once($1,$2,$3::jsonb,NULL,NULL) AS id', [
      randomUUID(), company.p.supplier, JSON.stringify([priced(company, 'wood', 'piece', 2, 10000)]),
    ]);
    await write('SELECT app.send_purchase_order($1) AS id', [po]);
    const [ordered] = await db.query<{id:string}>('SELECT id FROM purchase_order_lines WHERE purchase_order_id=$1', [po]);
    const item = { item_id: company.cat.wood, unit_id: company.cat.piece };
    const receipt = await write('SELECT app.draft_receipt($1,$2,NULL,NULL,$3::jsonb,$4) AS id', [
      randomUUID(), company.p.supplier, JSON.stringify([{ ...item, qty: 2, po_line_id: ordered!.id }]), po,
    ]);
    await write('SELECT app.post_receipt($1) AS id', [receipt]);
    const [received] = await db.query<{id:string}>('SELECT id FROM receipt_lines WHERE receipt_id=$1', [receipt]);
    const header = { supplier_id: company.p.supplier, supplier_ref: 'ORIGINAL', invoice_date: '2026-03-01',
      due_date: '2026-03-31', total_centimes: null, vat_centimes: null, corrects_id: null };
    const manual = await write("SELECT app.propose_supplier_bill_once($1,NULL,'invoice',$2,$3,NULL) AS id", [
      randomUUID(), JSON.stringify(header), JSON.stringify([{ ...item, receipt_line_id: received!.id, qty: 1, line_total_centimes: 12000, vat_centimes: 2000 }]),
    ]);
    const generated = await write("SELECT app.propose_supplier_bill_once($1,NULL,'invoice',$2,'[]',$3) AS id", [
      randomUUID(), JSON.stringify(header), po,
    ]);
    await write('SELECT app.update_supplier_invoice($1,$2,NULL) AS id', [generated, JSON.stringify({supplier_ref:'CORRIGÉ'})]);
    const migration = '0564_supplier_bill_fixes.sql';
    copyFileSync(join(MIGRATIONS_DIR, migration), join(dir, migration));
    expect(await migrate(db, dir)).toEqual(['0564']);
    expect(await db.query('SELECT id, from_purchase_order FROM supplier_invoices WHERE id IN ($1,$2) ORDER BY from_purchase_order', [manual,generated]))
      .toEqual([{id:manual,from_purchase_order:false},{id:generated,from_purchase_order:true}]);
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// 0676 (STK-04.3, Atelier Bois swarm 2026-11-26): received 15, 2 sent back by a posted supplier return -> the bill
// made from the order takes 13 (HT 13 x 18 000 = 234 000, not 15 x 18 000 = 270 000).
describe('0676: bill from an order minus posted supplier returns', () => {
  it('15 received, 2 returned -> 13 billed; a return after a full bill leaves nothing to bill', async () => {
    const po = await createPo(L, [priced(L, 'wood', 'piece', 15, 18_000)]);
    await send(L, po);
    const [pl] = await poLineIds(po);
    const rl = await receive(L, po, pl!, L.cat.wood, 15);
    const receipt = (await t.asAdmin((q) => q<{ id: string }>('SELECT receipt_id::text AS id FROM receipt_lines WHERE id = $1', [rl])))[0]!.id;
    const ret = await v<string>(L.as('achats'), 'SELECT app.supplier_return_create_once($1, $2, NULL, $3::jsonb, NULL)::text AS v', [
      randomUUID(), receipt, JSON.stringify([{ receipt_line_id: rl, qty_base: 2 }]),
    ]);
    await v<number>(L.as('achats'), 'SELECT app.supplier_return_post_once($1, $2) AS v', [randomUUID(), ret]);
    const bill = await billFromPo(L, po);
    const got = await t.asAdmin((q) => q<{ qty: string; t: string; v: string }>(
      'SELECT qty::text AS qty, line_total_centimes::text AS t, vat_centimes::text AS v FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [bill]));
    // prices without VAT (company L): 13 x 18 000 = 234 000 HT, VAT 20 % 46 800, TTC 280 800
    expect(got).toEqual([{ qty: '13.000', t: '280800', v: '46800' }]);
  });
});

// PR #63 review S2: left to bill = (received - returned) - (billed - credited back).
describe('0676: a credit note that returns goods already billed', () => {
  it('receive 10, bill 10 (confirmed), receive 5, a credit note returns 2 of the 10 -> the next bill takes 5', async () => {
    const po = await createPo(L, [priced(L, 'wood', 'piece', 15, 18_000)]);
    await send(L, po);
    const [pl] = await poLineIds(po);
    await receive(L, po, pl!, L.cat.wood, 10);
    const b1 = await billFromPo(L, po, { supplier_ref: 'FA-S2', invoice_date: '2026-01-15' }, { file: await docFile(L) });
    await t.asUser(L.as('admin'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [b1]));
    await receive(L, po, pl!, L.cat.wood, 5);
    // the supplier's credit note: 2 pieces of the first bill go back (stock moved out by the note itself)
    const cn = await v<string>(L.as('achats'), `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'credit_note')::text AS v`, [
      randomUUID(),
      JSON.stringify({ supplier_id: L.p.supplier, supplier_ref: 'AV-S2', invoice_date: '2026-01-16', total_centimes: 43_200, vat_centimes: 7_200, corrects_id: b1 }),
      JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, line_total_centimes: 43_200, vat_centimes: 7_200, vat_rate_bp: 2000, return_qty: 2 }]),
    ]);
    await t.asUser(L.as('admin'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [cn]));
    const b2 = await billFromPo(L, po);
    const got = await t.asAdmin((q) => q<{ qty: string }>('SELECT qty::text AS qty FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [b2]));
    expect(got.map((r) => r.qty)).toEqual(['5.000']);
  });
});
