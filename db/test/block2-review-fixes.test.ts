// 0030: review fixes for Plan 3 Block 2 (purchasing, supplier invoices).
//   1. partial invoices: price difference per unit x invoiced qty; remainder matchable; more than
//      remains -> over_invoiced.
//   2. stock partly consumed: only the on-hand share is posted; the rest stored (consumed).
//   3. item line with no qty -> needs_check no_quantity.
//   4. revaluation rows hidden from roles without purchase prices.
//   5. opening due < as-of -> invalid_event; zero total -> needs_check zero_total; one AI proposal,
//      one document -> document_linked.
// Basis ttc, VAT 0 on the receipts. Fixed past dates.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, type Role, type SeededCatalog, type SeededCompany, type SeededPartners } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

interface Co {
  co: SeededCompany;
  cat: SeededCatalog;
  p: SeededPartners;
  as: (role: Role) => UserCtx;
}

let n = 0;
async function fresh(): Promise<Co> {
  n += 1;
  const co = await seedCompany(t, `Atelier R${n}`);
  const cat = await seedCatalog(t, co.companyId);
  const p = await seedPartners(t, co);
  const as = (role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
  return { co, cat, p, as };
}

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

const DATE = '2026-01-15';

const propose = (c: UserCtx, header: object, lines: object[], kind = 'invoice', ai: string | null = null): Promise<string> =>
  val<string>(c, `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', $2, $3::jsonb, $4::jsonb, $5::app.payable_kind)::text AS v`, [
    crypto.randomUUID(),
    ai,
    JSON.stringify(header),
    JSON.stringify(lines),
    kind,
  ]);

const confirm = (c: UserCtx, id: string): Promise<number> => val<number>(c, 'SELECT app.confirm_supplier_invoice($1) AS v', [id]);

async function inv(id: string): Promise<{ status: string; check_reason: string | null }> {
  const rows = await t.asAdmin((q) =>
    q<{ status: string; check_reason: string | null }>('SELECT status::text, check_reason FROM supplier_invoices WHERE id = $1', [id]),
  );
  return rows[0]!;
}

async function moves(company: string): Promise<{ type: string; value: number }[]> {
  const rows = await t.asAdmin((q) =>
    q<{ type: string; value: string }>(
      'SELECT movement_type::text AS type, value_centimes::text AS value FROM stock_movements WHERE company_id = $1 ORDER BY seq',
      [company],
    ),
  );
  return rows.map((r) => ({ type: r.type, value: Number(r.value) }));
}

async function costs(item: string): Promise<{ qty: string; value: number }> {
  const rows = await t.asAdmin((q) =>
    q<{ qty: string; value: string }>('SELECT total_qty_base::text AS qty, total_value_centimes::text AS value FROM item_costs WHERE item_id = $1', [
      item,
    ]),
  );
  return { qty: rows[0]!.qty, value: Number(rows[0]!.value) };
}

interface Diff {
  diff: string | null;
  posted: boolean | null;
  unposted: string | null;
  reason: string | null;
  matched: string | null;
}
async function lineDiff(invoice: string): Promise<Diff> {
  const rows = await t.asAdmin((q) =>
    q<Diff>(
      `SELECT price_diff_centimes::text AS diff, price_diff_posted AS posted, price_diff_unposted_centimes::text AS unposted,
              price_diff_unposted_reason AS reason, matched_qty_base::text AS matched
         FROM supplier_invoice_lines WHERE supplier_invoice_id = $1`,
      [invoice],
    ),
  );
  return rows[0]!;
}

/** A posted receipt of 10 WOOD at 10000 each (VAT 0). Returns the receipt line id. */
async function postedReceipt(c: Co): Promise<string> {
  const receipt = await val<string>(c.as('magasin'), `SELECT app.draft_receipt($1, $2, 'test/bl.jpg', NULL, $3::jsonb)::text AS v`, [
    crypto.randomUUID(),
    c.p.supplier,
    JSON.stringify([{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 10 }]),
  ]);
  await t.asUser(c.as('admin'), (q) =>
    q('SELECT app.update_receipt_draft($1, $2, $3::jsonb)', [
      receipt,
      '{}',
      JSON.stringify([{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 10, line_total_centimes: 100000, vat_centimes: 0 }]),
    ]),
  );
  await t.asUser(c.as('admin'), (q) => q('SELECT app.post_receipt($1)', [receipt]));
  return (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM receipt_lines WHERE receipt_id = $1', [receipt])))[0]!.id;
}

/** An invoice of `qty` WOOD at `unit` each, matched to the receipt line. */
const matchedInvoice = (c: Co, ref: string, rline: string, qty: number, unit: number): Promise<string> =>
  propose(
    c.as('magasin'),
    { supplier_id: c.p.supplier, supplier_ref: ref, invoice_date: DATE, total_centimes: qty * unit, vat_centimes: 0 },
    [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty, line_total_centimes: qty * unit, vat_centimes: 0, receipt_line_id: rline }],
  );

const openQty = (c: UserCtx, rline: string): Promise<string> => val<string>(c, 'SELECT app.receipt_line_open_qty($1)::text AS v', [rline]);

describe('1. partial invoices: unit price difference x invoiced qty', () => {
  it('receipt 10 @ 10000; invoice 5 @ 10000 -> nothing; 5 left; invoice 5 @ 11000 -> +5000; then 1 more -> over_invoiced', async () => {
    const c = await fresh();
    const rline = await postedReceipt(c);
    expect(await openQty(c.as('admin'), rline)).toBe('10.000');

    const s1 = await matchedInvoice(c, 'P-1', rline, 5, 10000);
    expect(await inv(s1)).toEqual({ status: 'proposed', check_reason: null });
    await confirm(c.as('admin'), s1);
    expect((await moves(c.co.companyId)).map((m) => m.type)).toEqual(['receipt']);
    expect(await costs(c.cat.wood)).toEqual({ qty: '10.000', value: 100000 });
    expect(await lineDiff(s1)).toEqual({ diff: '0', posted: null, unposted: null, reason: null, matched: '5.000' });
    expect(await openQty(c.as('admin'), rline)).toBe('5.000');

    const s2 = await matchedInvoice(c, 'P-2', rline, 5, 11000);
    await confirm(c.as('admin'), s2);
    expect(await moves(c.co.companyId)).toEqual([
      { type: 'receipt', value: 100000 },
      { type: 'revaluation', value: 5000 },
    ]);
    expect(await costs(c.cat.wood)).toEqual({ qty: '10.000', value: 105000 });
    expect(await lineDiff(s2)).toEqual({ diff: '5000', posted: true, unposted: '0', reason: null, matched: '5.000' });
    expect(await openQty(c.as('admin'), rline)).toBe('0.000');

    const s3 = await matchedInvoice(c, 'P-3', rline, 1, 10000);
    await expect(confirm(c.as('admin'), s3)).rejects.toThrow('over_invoiced');
    expect(await inv(s3)).toMatchObject({ status: 'proposed' });
    // A receipt still being invoiced cannot be cancelled.
    const receipt = (await t.asAdmin((q) => q<{ id: string }>('SELECT receipt_id::text AS id FROM receipt_lines WHERE id = $1', [rline])))[0]!.id;
    await expect(t.asUser(c.as('admin'), (q) => q(`SELECT app.cancel_receipt_once(gen_random_uuid(), $1, 'x')`, [receipt]))).rejects.toThrow('document_linked');
  });

  it('one invoice of 11 on a receipt line of 10 -> over_invoiced; two lines of 6 + 5 on it -> over_invoiced; nothing posted', async () => {
    const c = await fresh();
    const rline = await postedReceipt(c);
    const big = await matchedInvoice(c, 'B-1', rline, 11, 10000);
    await expect(confirm(c.as('admin'), big)).rejects.toThrow('over_invoiced');
    const line = (qty: number) => ({
      item_id: c.cat.wood,
      unit_id: c.cat.piece,
      qty,
      line_total_centimes: qty * 10000,
      vat_centimes: 0,
      receipt_line_id: rline,
    });
    const split = await propose(
      c.as('magasin'),
      { supplier_id: c.p.supplier, supplier_ref: 'B-2', invoice_date: DATE, total_centimes: 110000, vat_centimes: 0 },
      [line(6), line(5)],
    );
    await expect(confirm(c.as('admin'), split)).rejects.toThrow('over_invoiced');
    expect((await moves(c.co.companyId)).map((m) => m.type)).toEqual(['receipt']);
    expect(await openQty(c.as('admin'), rline)).toBe('10.000');
  });

  it('receipt_line_open_qty: purchases.view only; another company -> not_found', async () => {
    const c = await fresh();
    const rline = await postedReceipt(c);
    await expect(openQty(c.as('office'), rline)).rejects.toThrow('forbidden_role');
    const other = await fresh();
    await expect(openQty(other.as('admin'), rline)).rejects.toThrow('not_found');
  });
});

describe('2. stock partly consumed: only the on-hand share is revalued', () => {
  it('receipt 10 @ 10000, issue 4, invoice 10 @ 12000 -> revaluation +12000; 8000 stored as consumed', async () => {
    const c = await fresh();
    const rline = await postedReceipt(c);
    await t.asUser(c.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'issue_production', 4, NULL, 'test', NULL)`, [c.cat.wood, c.cat.warehouse]),
    );
    const s = await matchedInvoice(c, 'C-1', rline, 10, 12000);
    await confirm(c.as('admin'), s);
    expect(await moves(c.co.companyId)).toEqual([
      { type: 'receipt', value: 100000 },
      { type: 'issue_production', value: -40000 },
      { type: 'revaluation', value: 12000 },
    ]);
    expect(await costs(c.cat.wood)).toEqual({ qty: '6.000', value: 72000 });
    expect(await lineDiff(s)).toEqual({ diff: '20000', posted: true, unposted: '8000', reason: 'consumed', matched: '10.000' });
  });

  it('all 10 issued -> nothing posted; whole difference stored as consumed', async () => {
    const c = await fresh();
    const rline = await postedReceipt(c);
    await t.asUser(c.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'issue_production', 10, NULL, 'test', NULL)`, [c.cat.wood, c.cat.warehouse]),
    );
    const s = await matchedInvoice(c, 'C-2', rline, 10, 12000);
    await confirm(c.as('admin'), s);
    expect((await moves(c.co.companyId)).map((m) => m.type)).toEqual(['receipt', 'issue_production']);
    expect(await lineDiff(s)).toEqual({ diff: '20000', posted: false, unposted: '20000', reason: 'consumed', matched: '10.000' });
  });
});

describe('3. item line without a quantity', () => {
  it('-> needs_check no_quantity; confirm -> invalid_quantity, nothing posted; a quantity given -> proposed', async () => {
    const c = await fresh();
    const header = { supplier_id: c.p.supplier, supplier_ref: 'Q-1', invoice_date: DATE, total_centimes: 120000, vat_centimes: 20000 };
    const noQty = { item_id: c.cat.wood, unit_id: c.cat.piece, line_total_centimes: 120000, vat_centimes: 20000 };
    const s = await propose(c.as('magasin'), header, [noQty]);
    expect(await inv(s)).toEqual({ status: 'needs_check', check_reason: 'no_quantity' });
    await expect(confirm(c.as('admin'), s)).rejects.toThrow('invalid_quantity');
    expect(await moves(c.co.companyId)).toEqual([]);
    await t.asUser(c.as('admin'), (q) => q('SELECT app.update_supplier_invoice($1, NULL, $2::jsonb)', [s, JSON.stringify([{ ...noQty, qty: 10 }])]));
    expect(await inv(s)).toEqual({ status: 'proposed', check_reason: null });
  });

  it('a quantity removed as invalid keeps its own reason (invalid_qty)', async () => {
    const c = await fresh();
    const s = await propose(
      c.as('magasin'),
      { supplier_id: c.p.supplier, supplier_ref: 'Q-2', invoice_date: DATE, total_centimes: 100, vat_centimes: 0 },
      [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: -1, line_total_centimes: 100, vat_centimes: 0 }],
    );
    expect(await inv(s)).toEqual({ status: 'needs_check', check_reason: 'invalid_qty' });
  });
});

describe('4. a price change is invisible without purchase prices', () => {
  it('office, warehouse and checker see no revaluation row; admin and owner do; quantities still visible', async () => {
    const c = await fresh();
    const rline = await postedReceipt(c);
    await confirm(c.as('admin'), await matchedInvoice(c, 'V-1', rline, 10, 12000));
    const types = async (role: Role): Promise<string[]> =>
      (await t.asUser(c.as(role), (q) => q<{ t: string }>('SELECT movement_type::text AS t FROM stock_movements ORDER BY seq'))).map((r) => r.t);
    expect(await types('owner')).toEqual(['receipt', 'revaluation']);
    expect(await types('admin')).toEqual(['receipt', 'revaluation']);
    for (const role of ['office', 'magasin', 'checker'] as const) {
      expect([role, await types(role)]).toEqual([role, ['receipt']]);
    }
    const direct = async (role: Role): Promise<number> =>
      (
        await t.asUser(c.as(role), (q) => q(`SELECT id FROM stock_movements WHERE movement_type = 'revaluation' AND source_type = 'supplier_invoice_line'`))
      ).length;
    expect(await direct('office')).toBe(0);
    expect(await direct('admin')).toBe(1);
  });
});

describe('5. smaller checks', () => {
  it('opening balance: due date before the as-of date -> invalid_event; same day -> fine', async () => {
    const c = await fresh();
    await expect(
      t.asUser(c.as('admin'), (q) => q(`SELECT app.set_supplier_opening_balance($1, 500000, '2025-01-01', '2024-12-31')`, [c.p.supplier])),
    ).rejects.toThrow('invalid_event');
    const id = await val<string>(c.as('admin'), `SELECT app.set_supplier_opening_balance($1, 500000, '2025-01-01', '2025-01-01')::text AS v`, [
      c.p.supplier,
    ]);
    expect(await inv(id)).toEqual({ status: 'confirmed', check_reason: null });
  });

  it('a supplier invoice of total 0 -> needs_check zero_total (a credit note too)', async () => {
    const c = await fresh();
    const s = await propose(c.as('magasin'), { supplier_id: c.p.supplier, supplier_ref: 'Z-1', invoice_date: DATE, total_centimes: 0, vat_centimes: 0 }, [
      { description: 'Echantillon', line_total_centimes: 0, vat_centimes: 0 },
    ]);
    expect(await inv(s)).toEqual({ status: 'needs_check', check_reason: 'zero_total' });
    const cn = await propose(
      c.as('magasin'),
      { supplier_id: c.p.supplier, supplier_ref: 'Z-2', invoice_date: DATE, total_centimes: 0, vat_centimes: 0 },
      [{ description: 'Remise', line_total_centimes: 0, vat_centimes: 0 }],
      'credit_note',
    );
    expect(await inv(cn)).toEqual({ status: 'needs_check', check_reason: 'zero_total' });
  });

  it('one AI proposal feeds one document: a second supplier invoice with it -> document_linked', async () => {
    const c = await fresh();
    const ai = await val<string>(c.as('magasin'), `SELECT app.log_ai_proposal('supplier_invoice', NULL, 'm', 1, 1, 0, '{}'::jsonb)::text AS v`);
    const header = { supplier_id: c.p.supplier, supplier_ref: 'A-1', invoice_date: DATE, total_centimes: 100, vat_centimes: 0 };
    const lines = [{ description: 'x', line_total_centimes: 100, vat_centimes: 0 }];
    await propose(c.as('magasin'), header, lines, 'invoice', ai);
    await expect(propose(c.as('magasin'), { ...header, supplier_ref: 'A-2' }, lines, 'invoice', ai)).rejects.toThrow('document_linked');
    const count = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM supplier_invoices WHERE ai_proposal_id = $1', [ai]));
    expect(count[0]!.n).toBe(1);
  });
});
