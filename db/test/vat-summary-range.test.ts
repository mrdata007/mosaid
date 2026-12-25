// 0601: app.vat_summary_range / app.vat_settled_summary_range, the two VAT summaries of 0036 over an
// inclusive day range [from, to]. The month functions now call them with the month's first and last day.
// Checked here: a whole month by range = the same month by (year, month), centime for centime, for both
// summaries; a partial range sums only its days; two halves add up to the month; bad bounds; vat.view.
// Test rate 2000 bp (test value only). Fixed past dates. Hand-computed, March 2025:
//   invoice 3 CHAIR at 10000 TTC on 03-05            -> collected invoice      25000 / 5000
//   credit note 1 CHAIR on 03-20                     -> collected credit_note  -8333 / -1667
//   supplier invoice 120000 / 20000 on 03-10         -> deductible supplier_invoice 100000 / 20000
//   expense 24000 / 4000 on 03-12                    -> deductible expense     20000 / 4000
//   settled (money date), invoice net of the credit note after 03-20: T 20000, V 3333:
//     transfer 15000 on 03-08: settled(03-15) = round(15000 x 5000 / 30000) = 2500
//     transfer  5000 on 03-25: settled(03-31) = 20000 >= T -> V = 3333; second half 3333 - 2500 = 833
//     supplier transfer 60000 on 03-28: round(60000 x 20000 / 120000) = 10000 deductible
//     expense 03-12: 4000 deductible
//   1599: beside each expense above, the same one without a supplier (VAT not recoverable), on no line of any range.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, chairLine, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { giveFixtureSupplierTaxId } from './fixtures/ledger-expense.js';

let t: TestDb;
let c: InvoicingCo;
let cancelledDay: string;

type Line = [string, string, number | null, number, number];

async function val<T>(u: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(u, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

const lines = (rows: { side: string; source: string; rate: number | null; base: string; vat: string }[]): Line[] =>
  rows.map((r) => [r.side, r.source, r.rate, Number(r.base), Number(r.vat)]);
const cols = `side, source, vat_rate_bp AS rate, base_ht_centimes::text AS base, vat_centimes::text AS vat`;

const month = async (u: UserCtx, y: number, m: number) =>
  lines(await t.asUser(u, (q) => q(`SELECT ${cols} FROM app.vat_summary($1::int, $2::int)`, [y, m])));
const range = async (u: UserCtx, from: string, to: string) =>
  lines(await t.asUser(u, (q) => q(`SELECT ${cols} FROM app.vat_summary_range($1::date, $2::date)`, [from, to])));
const settledMonth = async (u: UserCtx, y: number, m: number): Promise<[string, number][]> =>
  (await t.asUser(u, (q) => q<{ side: string; vat: string }>('SELECT side, vat_centimes::text AS vat FROM app.vat_settled_summary($1::int, $2::int)', [y, m]))).map(
    (r) => [r.side, Number(r.vat)],
  );
const settledRange = async (u: UserCtx, from: string, to: string): Promise<[string, number][]> =>
  (
    await t.asUser(u, (q) =>
      q<{ side: string; vat: string }>('SELECT side, vat_centimes::text AS vat FROM app.vat_settled_summary_range($1::date, $2::date)', [from, to]),
    )
  ).map((r) => [r.side, Number(r.vat)]);

/** Adds the lines of several ranges per (side, source, rate), as the month would group them. */
function add(...parts: Line[][]): Line[] {
  const sum = new Map<string, Line>();
  for (const l of parts.flat()) {
    const key = `${l[0]}|${l[1]}|${l[2]}`;
    const prev = sum.get(key);
    sum.set(key, prev ? [l[0], l[1], l[2], prev[3] + l[3], prev[4] + l[4]] : [...l]);
  }
  return [...sum.values()].filter((l) => l[3] !== 0 || l[4] !== 0).sort((a, b) => (`${a[0]}|${a[1]}` < `${b[0]}|${b[1]}` ? -1 : 1));
}
function addSettled(...parts: [string, number][][]): [string, number][] {
  const sum = new Map<string, number>();
  for (const [side, v] of parts.flat()) sum.set(side, (sum.get(side) ?? 0) + v);
  return [...sum.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Atelier VR');
  await giveFixtureSupplierTaxId(t, c.p.supplier);
  const office = c.as('office'),
    admin = c.as('admin');
  await t.asUser(c.as('owner'), (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 10, 380000, 'test', NULL)`, [c.chair, c.cat.warehouse]),
  );
  const inv = await val<string>(office, 'SELECT app.create_invoice($1, $2::jsonb, $3::date)::text AS v', [
    c.p.customer,
    JSON.stringify([chairLine(c, 3, 10000)]),
    '2025-03-05',
  ]);
  await approveInvoiceText(t, c, inv);
  await t.asUser(office, (q) => q('SELECT app.post_invoice($1, $2)', [inv, c.cat.warehouse]));
  const pay = (amount: number, on: string) =>
    t.asUser(office, (q) =>
      q(`SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, $2, $3::date, '{}'::jsonb, NULL, $4::jsonb)`, [
        c.p.customer,
        amount,
        on,
        JSON.stringify([{ document_id: inv, amount_centimes: amount }]),
      ]),
    );
  await pay(15000, '2025-03-08');
  const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
  const cn = await val<string>(office, `SELECT app.create_credit_note($1, $2::jsonb, '2025-03-20')::text AS v`, [
    inv,
    JSON.stringify([{ invoice_line_id: line, qty: 1 }]),
  ]);
  await t.asUser(office, (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]));
  await pay(5000, '2025-03-25');
  const sinv = await val<string>(admin, `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb)::text AS v`, [
    crypto.randomUUID(),
    JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: 'F-R1', invoice_date: '2025-03-10', total_centimes: 120000, vat_centimes: 20000 }),
    JSON.stringify([{ description: 'Service', line_total_centimes: 120000, vat_centimes: 20000, vat_rate_bp: 2000 }]),
  ]);
  await t.asUser(admin, (q) => q('SELECT app.confirm_supplier_invoice($1)', [sinv]));
  await t.asUser(admin, (q) =>
    q(`SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'transfer', 60000, '2025-03-28', '{}'::jsonb, NULL, $2::jsonb)`, [
      c.p.supplier,
      JSON.stringify([{ document_id: sinv, amount_centimes: 60000 }]),
    ]),
  );
  const expense = async (date: string, supplier: string | null = c.p.supplier) => {
    const e = await val<string>(c.as('driver'), `SELECT app.propose_expense($1, 'test/t.jpg', NULL, '{"total_centimes": 24000, "vat_centimes": 4000}'::jsonb)::text AS v`, [
      crypto.randomUUID(),
    ]);
    await t.asUser(admin, (q) => q(`SELECT app.confirm_expense($1, $2::jsonb)`, [e, JSON.stringify({ expense_date: date, paid_from: 'bank', supplier_id: supplier })]));
    return e;
  };
  await expense('2025-03-12');
  await expense('2025-03-12', null); // 1599: on no line
  // A second expense in April, cancelled today: kept in April, reversed on the day of its cancellation.
  const gone = await expense('2025-04-14');
  const goneToo = await expense('2025-04-14', null); // 1599: on no line, neither day
  for (const e of [gone, goneToo]) await t.asUser(admin, (q) => q(`SELECT app.cancel_expense($1, 'doublon')`, [e]));
  cancelledDay = (
    await t.asAdmin((q) => q<{ d: string }>(`SELECT ((cancelled_at AT TIME ZONE 'Africa/Casablanca')::date)::text AS d FROM expenses WHERE id = $1`, [gone]))
  )[0]!.d;
});

afterAll(async () => {
  await t.db.close();
});

const MARCH: Line[] = [
  ['collected', 'credit_note', 2000, -8333, -1667],
  ['collected', 'invoice', 2000, 25000, 5000],
  ['deductible', 'expense', null, 20000, 4000],
  ['deductible', 'supplier_invoice', 2000, 100000, 20000],
];

describe('a whole month by range = the same month by (year, month)', () => {
  it('March 2025 (hand-computed), both summaries', async () => {
    const u = c.as('admin');
    expect(await month(u, 2025, 3)).toEqual(MARCH);
    expect(await range(u, '2025-03-01', '2025-03-31')).toEqual(MARCH);
    expect(await settledMonth(u, 2025, 3)).toEqual([
      ['collected', 3333],
      ['deductible', 14000],
    ]);
    expect(await settledRange(u, '2025-03-01', '2025-03-31')).toEqual(await settledMonth(u, 2025, 3));
  });

  it('every month from January 2025 to the month of the cancellation (empty, leap-free and 30-day months included)', async () => {
    const u = c.as('admin');
    const [ly, lm] = cancelledDay.split('-').map(Number) as [number, number];
    for (let y = 2025, m = 1; y < ly || (y === ly && m <= lm); m === 12 ? ((y += 1), (m = 1)) : (m += 1)) {
      const from = `${y}-${String(m).padStart(2, '0')}-01`;
      const to = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      expect(await range(u, from, to), from).toEqual(await month(u, y, m));
      expect(await settledRange(u, from, to), from).toEqual(await settledMonth(u, y, m));
    }
  });

  it('February of a leap year: 2024-02-01 .. 2024-02-29 = (2024, 2)', async () => {
    const u = c.as('admin');
    expect(await range(u, '2024-02-01', '2024-02-29')).toEqual(await month(u, 2024, 2));
    expect(await settledRange(u, '2024-02-01', '2024-02-29')).toEqual(await settledMonth(u, 2024, 2));
  });
});

describe('a partial month sums only its days', () => {
  it('1-15 March: the invoice, the supplier invoice and the expense; not the credit note of the 20th', async () => {
    expect(await range(c.as('admin'), '2025-03-01', '2025-03-15')).toEqual([
      ['collected', 'invoice', 2000, 25000, 5000],
      ['deductible', 'expense', null, 20000, 4000],
      ['deductible', 'supplier_invoice', 2000, 100000, 20000],
    ]);
    expect(await settledRange(c.as('admin'), '2025-03-01', '2025-03-15')).toEqual([
      ['collected', 2500],
      ['deductible', 4000],
    ]);
  });

  it('16-31 March: the credit note only; settled 3333 - 2500 = 833 collected, 10000 deductible', async () => {
    expect(await range(c.as('admin'), '2025-03-16', '2025-03-31')).toEqual([['collected', 'credit_note', 2000, -8333, -1667]]);
    expect(await settledRange(c.as('admin'), '2025-03-16', '2025-03-31')).toEqual([
      ['collected', 833],
      ['deductible', 10000],
    ]);
  });

  it('both ends count: one day (the 5th) is the invoice; the 6th to the 9th, nothing by document date', async () => {
    expect(await range(c.as('admin'), '2025-03-05', '2025-03-05')).toEqual([['collected', 'invoice', 2000, 25000, 5000]]);
    expect(await range(c.as('admin'), '2025-03-06', '2025-03-09')).toEqual([]);
    expect(await settledRange(c.as('admin'), '2025-03-08', '2025-03-08')).toEqual([['collected', 2500]]);
  });

  it('cuts at any day add up to the month, centime for centime', async () => {
    const u = c.as('admin');
    for (const cut of ['2025-03-01', '2025-03-07', '2025-03-08', '2025-03-15', '2025-03-20', '2025-03-24', '2025-03-30']) {
      const next = new Date(Date.parse(cut + 'T00:00:00Z') + 86_400_000).toISOString().slice(0, 10);
      expect(add(await range(u, '2025-03-01', cut), await range(u, next, '2025-03-31')), cut).toEqual(MARCH);
      expect(addSettled(await settledRange(u, '2025-03-01', cut), await settledRange(u, next, '2025-03-31')), cut).toEqual([
        ['collected', 3333],
        ['deductible', 14000],
      ]);
    }
  });

  it('a range over two months = the two months added', async () => {
    const u = c.as('admin');
    expect(add(await range(u, '2025-03-01', '2025-04-30'))).toEqual(add(await month(u, 2025, 3), await month(u, 2025, 4)));
    expect(await settledRange(u, '2025-03-01', '2025-04-30')).toEqual(addSettled(await settledMonth(u, 2025, 3), await settledMonth(u, 2025, 4)));
  });

  it('a cancelled expense: kept on its date, reversed on its cancellation day (Africa/Casablanca)', async () => {
    const u = c.as('admin');
    expect(await range(u, '2025-04-14', '2025-04-14')).toEqual([['deductible', 'expense', null, 20000, 4000]]);
    expect(await range(u, cancelledDay, cancelledDay)).toEqual([['deductible', 'expense_cancelled', null, -20000, -4000]]);
    expect(await settledRange(u, cancelledDay, cancelledDay)).toEqual([['deductible', -4000]]);
  });
});

describe('bounds and access', () => {
  it('from after to, or a missing bound -> invalid_event', async () => {
    const u = c.as('admin');
    await expect(range(u, '2025-03-02', '2025-03-01')).rejects.toThrow('invalid_event');
    await expect(settledRange(u, '2025-03-02', '2025-03-01')).rejects.toThrow('invalid_event');
    await expect(t.asUser(u, (q) => q('SELECT * FROM app.vat_summary_range(NULL, $1::date)', ['2025-03-01']))).rejects.toThrow('invalid_event');
    await expect(t.asUser(u, (q) => q('SELECT * FROM app.vat_settled_summary_range($1::date, NULL)', ['2025-03-01']))).rejects.toThrow(
      'invalid_event',
    );
  });

  it('without vat.view -> forbidden_role on both, before the bounds are looked at', async () => {
    const u = c.as('office');
    await expect(range(u, '2025-03-01', '2025-03-31')).rejects.toThrow('forbidden_role');
    await expect(settledRange(u, '2025-03-01', '2025-03-31')).rejects.toThrow('forbidden_role');
    await expect(range(u, '2025-03-02', '2025-03-01')).rejects.toThrow('forbidden_role');
  });

  it('the month functions keep their checks: month 13 -> invalid_event, office -> forbidden_role', async () => {
    await expect(month(c.as('admin'), 2025, 13)).rejects.toThrow('invalid_event');
    await expect(month(c.as('office'), 2025, 3)).rejects.toThrow('forbidden_role');
  });

  it('another company sees none of these figures', async () => {
    const other = await seedInvoicing(t, 'Atelier VR autre');
    expect(await range(other.as('admin'), '2025-03-01', '2025-03-31')).toEqual([]);
    expect(await settledRange(other.as('admin'), '2025-03-01', '2025-03-31')).toEqual([]);
  });
});
