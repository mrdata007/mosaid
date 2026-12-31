// #188 (A1 Option 2, MONEY - Fable review): moving a payment from invoice A to invoice B after a VAT return
// has been filed for A's period regularises the change at the release date in the open period; the closed period
// stays frozen (byte-identical) and A and B are never both settled by the same money at the same time.
//
// Also aligns late_supplier_bills.settled_on (0167:511) with app._document_open_rows (0906) so a held
// allocation's payment date is never leaked onto a past day.
//
// Rule (1050, aligned with 0906):
//   An allocation made after a release on the same payment OR the same document never counts before that
//   release day, whether or not the released money has been re-used yet.
// Accepted limits (matching 0906:23-29, never a double count):
//   * Over-hold: a held allocation waits for the release day even when the payment had other free money that day
//     (payment 100, 30 on A released in March, 40 on B dated February allocated in April -> end of February shows B
//     open and 70 unallocated instead of 40 on B and 30 unallocated; net open - unallocated is unchanged and
//     unallocated is never negative; only the split between "open" and "on account" differs on those days).
//   * Chains across payments and documents (A released, re-allocated, released again, ...) take the latest prior
//     release day on the same payment or document, so an allocation may be held to a later release day than strictly needed.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, ledgerOn, lockPeriodForTest, type TestDb } from '../src/testing.js';
import { dbTodayAwayFromMidnight } from './fixtures/db-day.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let db: TestDb;
let today = '';

interface MonthWindow {
  y: number;
  m: number;
  start: string;
  end: string;
  day: (d: number) => string;
}

function monthWindow(iso: string, offsetMonths: number): MonthWindow {
  const baseY = Number(iso.slice(0, 4));
  const baseM = Number(iso.slice(5, 7)) - 1;
  const dt = new Date(Date.UTC(baseY, baseM + offsetMonths, 1));
  const y = dt.getUTCFullYear();
  const m = dt.getUTCMonth() + 1;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const ym = `${y}-${String(m).padStart(2, '0')}`;
  return {
    y,
    m,
    start: `${ym}-01`,
    end: `${ym}-${String(lastDay).padStart(2, '0')}`,
    day: (d: number) => `${ym}-${String(d).padStart(2, '0')}`,
  };
}

beforeAll(async () => {
  db = await createTestDb();
  today = await dbTodayAwayFromMidnight(db);
}, 300_000);

beforeEach(async () => {
  today = await dbTodayAwayFromMidnight(db);
});

afterAll(async () => {
  await db?.db.close();
});

type Dir = 'in' | 'out';
const owner = <T extends object>(c: InvoicingCo, sql: string, args: unknown[] = []) => db.asUser(c.as('owner'), (q) => q<T>(sql, args));
const admin = <T extends object>(sql: string, args: unknown[] = []) => db.asAdmin((q) => q<T>(sql, args));

async function company(booksStart: string, opts: { live?: boolean } = {}): Promise<InvoicingCo & { register: string }> {
  const c = await seedInvoicing(db, `VAT Realloc #188 ${randomUUID()}`);
  await admin('UPDATE companies SET prices_include_vat = false WHERE id = $1', [c.co.companyId]);
  await owner(c, "SELECT app.set_company_cost_basis('ht')");
  await admin("UPDATE suppliers SET tax_id = '1223344', ice = '000000000000007' WHERE id = $1", [c.p.supplier]);
  const [reg] = await owner<{ id: string }>(c, "SELECT app.create_cash_register('Caisse')::text AS id");
  if (opts.live ?? true) {
    await ledgerOn(db, c.co.companyId, booksStart);
    await owner(c, "SELECT app.post_cash_movement($1, 'opening', 50000000, $2::date)", [reg!.id, booksStart]);
  }
  return { ...c, register: reg!.id };
}

async function invoice(c: InvoicingCo, ht: number, rateBp: number, date: string, operation: string | null = null): Promise<string> {
  const id = await createInvoice(db, c.as('owner'), c.p.customer, [serviceLine(ht, 'Prestation', { vat_rate_bp: rateBp })], date);
  if (operation) await owner(c, "SELECT app.set_cgi_operation('in', $1, $2)", [id, operation]);
  await approveInvoiceText(db, c, id);
  await postInvoice(db, c.as('owner'), id);
  return id;
}

async function bill(c: InvoicingCo, gross: number, vat: number, rateBp: number, date: string, operation = 'GOODS'): Promise<string> {
  const header = { supplier_id: c.p.supplier, supplier_ref: `F-${randomUUID().slice(0, 8)}`, invoice_date: date, total_centimes: gross, vat_centimes: vat };
  const lines = [{ description: 'Prestation fournisseur', line_total_centimes: gross, vat_centimes: vat, vat_rate_bp: rateBp }];
  const [row] = await owner<{ id: string }>(
    c,
    "SELECT app.propose_supplier_invoice($1, 'scan/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice') AS id",
    [randomUUID(), JSON.stringify(header), JSON.stringify(lines)],
  );
  await owner(c, "SELECT app.set_cgi_operation('out', $1, $2)", [row!.id, operation]);
  await owner(c, 'SELECT app.confirm_supplier_invoice($1)', [row!.id]);
  return row!.id;
}

async function pay(
  c: InvoicingCo,
  dir: Dir,
  amount: number,
  paidOn: string,
  allocations: object[] = [],
  method: 'transfer' | 'cash' | 'cheque' = 'transfer',
  register: string | null = null,
  instrument: object = {},
): Promise<string> {
  const fn = dir === 'out' ? 'record_supplier_payment_once' : 'record_customer_payment_once';
  const [row] = await owner<{ id: string }>(c, `SELECT app.${fn}($1, $2, $3::app.payment_method, $4, $5::date, $6::jsonb, $7, $8::jsonb) AS id`, [
    randomUUID(),
    dir === 'out' ? c.p.supplier : c.p.customer,
    method,
    amount,
    paidOn,
    JSON.stringify(instrument),
    register,
    JSON.stringify(allocations),
  ]);
  return row!.id;
}

async function allocate(c: InvoicingCo, dir: Dir, payment: string, doc: string, amount: number, fiscal: object = {}): Promise<string> {
  const [row] = await owner<{ id: string }>(c, 'SELECT app.allocate_payment_once($1, $2, $3, $4, $5, $6::jsonb) AS id', [
    randomUUID(),
    dir,
    payment,
    doc,
    amount,
    JSON.stringify(fiscal),
  ]);
  return row!.id;
}

async function release(c: InvoicingCo, dir: Dir, allocation: string): Promise<void> {
  await owner(c, 'SELECT app.release_allocation_once($1, $2, $3)', [randomUUID(), dir, allocation]);
}

async function backdateReleaseTo(allocation: string, day: string): Promise<void> {
  await db.asAdmin(async (q) => {
    await q('ALTER TABLE public.payment_allocations DISABLE TRIGGER USER');
    await q(
      "UPDATE public.payment_allocations SET released_at = ($2 || 'T12:00:00Z')::timestamptz, released_on = $2::date WHERE id = $1",
      [allocation, day],
    );
    await q('ALTER TABLE public.payment_allocations ENABLE TRIGGER USER');
  });
}

const liveAlloc = async (payment: string) =>
  (await admin<{ id: string }>('SELECT id FROM payment_allocations WHERE payment_id = $1 AND released_at IS NULL', [payment]))[0]!.id;

const declareVat = (c: InvoicingCo, mw: MonthWindow) =>
  owner(c, 'SELECT app.declare_vat_return_once($1, $2, $3)', [randomUUID(), mw.y, mw.m]);

const settledSummary = async (c: InvoicingCo, from: string, to: string): Promise<Record<string, number>> => {
  const rows = await owner<{ side: string; vat: string }>(
    c,
    'SELECT side, vat_centimes::text AS vat FROM app.vat_settled_summary_range($1::date, $2::date)',
    [from, to],
  );
  return Object.fromEntries(rows.map((r) => [r.side, Number(r.vat)]));
};

const zeroTotals = [
  { side: 'total', line: 'collected', rate: 0, base: '0', vat: '0' },
  { side: 'total', line: 'credit', rate: 0, base: '0', vat: '0' },
  { side: 'total', line: 'credit_used', rate: 0, base: '0', vat: '0' },
  { side: 'total', line: 'deductible', rate: 0, base: '0', vat: '0' },
  { side: 'total', line: 'due', rate: 0, base: '0', vat: '0' },
  { side: 'total', line: 'lost', rate: 0, base: '0', vat: '0' },
  { side: 'total', line: 'withheld', rate: 0, base: '0', vat: '0' },
];

const ledgerVat = async (c: InvoicingCo, mw: MonthWindow) =>
  owner<{ side: string; line: string; rate: number; base: string; vat: string }>(
    c,
    `SELECT side, line, vat_rate_bp AS rate, base_centimes::text AS base, vat_centimes::text AS vat
       FROM app.ledger_vat_return($1, $2) ORDER BY side, line, vat_rate_bp`,
    [mw.y, mw.m],
  );

const ledgerDed = async (c: InvoicingCo, mw: MonthWindow) =>
  owner<{ doc: string; vat: string; lost: string; rate: number; payment_date: string | null }>(
    c,
    `SELECT d.invoice_no AS doc, d.vat_centimes::text AS vat, d.lost_centimes::text AS lost,
            d.vat_rate_bp AS rate, d.payment_date::text
       FROM app.ledger_vat_deductions($1, $2) d ORDER BY d.order_no`,
    [mw.y, mw.m],
  );

const openDocs = async (c: InvoicingCo, dir: Dir, docs: string[], asOf: string): Promise<number[]> => {
  const rows = await owner<{ id: string; open: string }>(
    c,
    'SELECT document_id::text AS id, open_centimes::text AS open FROM app.document_open($1, $2::uuid[], $3::date)',
    [dir, docs, asOf],
  );
  return docs.map((d) => Number(rows.find((r) => r.id === d)?.open ?? 0));
};

const aging = async (c: InvoicingCo, dir: Dir, asOf: string) => {
  const fn = dir === 'in' ? 'receivables_aging' : 'payables_aging';
  const partner = dir === 'in' ? 'customer_id' : 'supplier_id';
  const rows = await owner<{ total: string; unallocated: string }>(
    c,
    `SELECT total_open_centimes::text AS total, unallocated_centimes::text AS unallocated
       FROM app.${fn}($1::date) WHERE ${partner} = $2`,
    [asOf, dir === 'in' ? c.p.customer : c.p.supplier],
  );
  return { total: Number(rows[0]?.total ?? 0), unallocated: Number(rows[0]?.unallocated ?? 0) };
};

const filedSnapshot = (companyId: string) =>
  admin<{ row: string; chk: string | null }>(
    `SELECT to_jsonb(r)::text AS row, c.allocations::text AS chk
       FROM vat_returns r
       LEFT JOIN app.vat_deduction_checkpoints c ON (c.company_id, c.return_id) = (r.company_id, r.id)
      WHERE r.company_id = $1
      ORDER BY r.period_end`,
    [companyId],
  );

const supplierRas = async (companyId: string, asOf: string): Promise<number> => {
  const rows = await admin<{ amount: string }>('SELECT amount::text FROM app._cgi_supplier_ras($1, $2::date)', [companyId, asOf]);
  return Number(rows[0]?.amount ?? 0);
};

describe('#188 (A1 Option 2): regularise payment reallocation at release date after filed VAT return', { timeout: 180_000 }, () => {
  it('customer A -> B after filed VAT return: filed period frozen, intermediate period 0, regularised in release period, never both paid', async () => {
    // Use three completed months (m1, m2, m3) so m2 and m3 can both be declared after the move (v_end <= app.today()).
    const m1 = monthWindow(today, -3);
    const m2 = monthWindow(today, -2);
    const m3 = monthWindow(today, -1);
    const c = await company(m1.start);

    // Invoice A (20%: 100k HT + 20k VAT = 120k TTC), Invoice B (10%: 110k HT + 11k VAT = 121k TTC)
    const invA = await invoice(c, 100_000, 2000, m1.day(5));
    const invB = await invoice(c, 110_000, 1000, m1.day(8));
    // Payment P = 200k: 120k allocated to A (settling A in full), 80k advance (taxed at 20% in m1: round(80000*2000/12000) = 13333)
    const p = await pay(c, 'in', 200_000, m1.day(12), [{ document_id: invA, amount_centimes: 120_000 }]);

    await declareVat(c, m1);
    const frozenM1 = await filedSnapshot(c.co.companyId);
    expect(await settledSummary(c, m1.start, m1.end)).toEqual({ collected: 20_000 });

    // In m3 (day 15), release A and allocate 121k to B (leaving 79k advance).
    const allocA = await liveAlloc(p);
    await release(c, 'in', allocA);
    await backdateReleaseTo(allocA, m3.day(15));
    await allocate(c, 'in', p, invB, 121_000);

    // 1. Filed period m1 stays byte-identical, and vat_settled_summary_range for m1 still counts ONLY A (20k), never A + B.
    expect(await filedSnapshot(c.co.companyId)).toEqual(frozenM1);
    expect(await settledSummary(c, m1.start, m1.end)).toEqual({ collected: 20_000 });
    expect(await ledgerVat(c, m1)).toEqual([
      { side: 'collected', line: 'advance', rate: 2000, base: '66667', vat: '13333' },
      { side: 'collected', line: 'sales', rate: 2000, base: '100000', vat: '20000' },
      { side: 'total', line: 'collected', rate: 0, base: '0', vat: '33333' },
      { side: 'total', line: 'credit', rate: 0, base: '0', vat: '0' },
      { side: 'total', line: 'credit_used', rate: 0, base: '0', vat: '0' },
      { side: 'total', line: 'deductible', rate: 0, base: '0', vat: '0' },
      { side: 'total', line: 'due', rate: 0, base: '0', vat: '33333' },
      { side: 'total', line: 'lost', rate: 0, base: '0', vat: '0' },
      { side: 'total', line: 'withheld', rate: 0, base: '0', vat: '0' },
    ]);

    // 2. Intermediate period m2 (before release in m3): 0 movement in VAT and aging still shows A paid, B open.
    expect(await settledSummary(c, m2.start, m2.end)).toEqual({});
    expect(await ledgerVat(c, m2)).toEqual(zeroTotals);
    expect(await openDocs(c, 'in', [invA, invB], m1.end)).toEqual([0, 121_000]);
    expect(await openDocs(c, 'in', [invA, invB], m2.end)).toEqual([0, 121_000]);
    expect(await aging(c, 'in', m2.end)).toEqual({ total: 121_000, unallocated: 80_000 });

    // 3. Release period m3: A reversed (-20k), B collected (+11k), advance 79k - 80k -> -1k (-166 VAT).
    const expectedM3 = [
      { side: 'collected', line: 'advance', rate: 2000, base: '-834', vat: '-166' },
      { side: 'collected', line: 'sales', rate: 1000, base: '110000', vat: '11000' },
      { side: 'collected', line: 'sales', rate: 2000, base: '-100000', vat: '-20000' },
      { side: 'total', line: 'collected', rate: 0, base: '0', vat: '-9166' },
      { side: 'total', line: 'credit', rate: 0, base: '0', vat: '9166' },
      { side: 'total', line: 'credit_used', rate: 0, base: '0', vat: '0' },
      { side: 'total', line: 'deductible', rate: 0, base: '0', vat: '0' },
      { side: 'total', line: 'due', rate: 0, base: '0', vat: '0' },
      { side: 'total', line: 'lost', rate: 0, base: '0', vat: '0' },
      { side: 'total', line: 'withheld', rate: 0, base: '0', vat: '0' },
    ];
    expect(await settledSummary(c, m3.start, m3.end)).toEqual({ collected: -9_000 });
    expect(await ledgerVat(c, m3)).toEqual(expectedM3);

    // Declare m2 and m3 in order, then verify stored vat_returns rows and cumulative totals (m1 + m2 + m3).
    await declareVat(c, m2);
    await declareVat(c, m3);
    expect((await filedSnapshot(c.co.companyId))[0]).toEqual(frozenM1[0]);
    expect(await ledgerVat(c, m3)).toEqual(expectedM3);

    const storedReturns = await admin<{
      period_end: string;
      collected_centimes: string;
      due_centimes: string;
      credit_centimes: string;
      lines: { side: string; line: string; vat_rate_bp: number; base_centimes: number; vat_centimes: number }[];
    }>(
      `SELECT period_end::text, collected_centimes::text, due_centimes::text, credit_centimes::text, lines
         FROM vat_returns WHERE company_id = $1 ORDER BY period_end`,
      [c.co.companyId],
    );
    expect(storedReturns.map((r) => ({ period: r.period_end, collected: r.collected_centimes, due: r.due_centimes, credit: r.credit_centimes }))).toEqual([
      { period: m1.end, collected: '33333', due: '33333', credit: '0' },
      { period: m2.end, collected: '0', due: '0', credit: '0' },
      { period: m3.end, collected: '-9166', due: '0', credit: '9166' },
    ]);
    expect(storedReturns[2]!.lines).toEqual([
      { side: 'collected', line: 'advance', vat_rate_bp: 2000, base_centimes: -834, vat_centimes: -166, flag: 'advance_rate_unconfirmed' },
      { side: 'collected', line: 'sales', vat_rate_bp: 1000, base_centimes: 110000, vat_centimes: 11000, flag: null },
      { side: 'collected', line: 'sales', vat_rate_bp: 2000, base_centimes: -100000, vat_centimes: -20000, flag: null },
    ]);
    // True cumulative total across (m1 + m2 + m3): 11k VAT on B + 13_167 VAT on 79k unallocated advance = 24_167; invA (20%) nets to 0.
    const sumByKey = new Map<string, number>();
    for (const ret of storedReturns) {
      for (const l of ret.lines) {
        const k = `${l.line}@${l.vat_rate_bp}`;
        sumByKey.set(k, (sumByKey.get(k) ?? 0) + l.vat_centimes);
      }
    }
    expect(Object.fromEntries(sumByKey)).toEqual({ 'sales@2000': 0, 'sales@1000': 11000, 'advance@2000': 13167 });
    expect(storedReturns.reduce((s, r) => s + Number(r.collected_centimes), 0)).toBe(24_167);

    expect(await openDocs(c, 'in', [invA, invB], m3.end)).toEqual([120_000, 0]);
    expect(await aging(c, 'in', m3.end)).toEqual({ total: 120_000, unallocated: 79_000 });
    expect(await openDocs(c, 'in', [invA, invB], today)).toEqual([120_000, 0]);
    expect(await aging(c, 'in', today)).toEqual({ total: 120_000, unallocated: 79_000 });
    await expectLedgerClean(db, c.as('owner'));
  });

  it('customer RAS A -> B after filed VAT return + locked m1 period: withholding & statement regularise on release day', async () => {
    const m1 = monthWindow(today, -2);
    const m2 = monthWindow(today, -1);
    const m3 = monthWindow(today, 0);
    const c = await company(m1.start);

    const invA = await invoice(c, 100_000, 2000, m1.day(5), 'EQUIPMENT_WORKS'); // 120k TTC, 20k VAT
    const invB = await invoice(c, 100_000, 2000, m1.day(8), 'EQUIPMENT_WORKS'); // 120k TTC, 20k VAT
    const p = await pay(c, 'in', 100_000, m1.day(12), [
      { document_id: invA, amount_centimes: 100_000, fiscal: { gross_centimes: 120_000, certificate_ref: 'RAS-A' } },
    ]);
    await declareVat(c, m1);
    await lockPeriodForTest(db, c.co.companyId, m1.y, m1.m);
    const frozenM1 = await filedSnapshot(c.co.companyId);

    // Must succeed even though m1 is locked! Re-allocation's applied_on is today (m3), not m1.
    await release(c, 'in', await liveAlloc(p));
    await allocate(c, 'in', p, invB, 100_000, { gross_centimes: 120_000, certificate_ref: 'RAS-B' });

    expect(await filedSnapshot(c.co.companyId)).toEqual(frozenM1);
    expect(await settledSummary(c, m1.start, m1.end)).toEqual({ collected: 16_667 });
    expect(await settledSummary(c, m2.start, m2.end)).toEqual({});
    expect(await settledSummary(c, m3.start, m3.end)).toEqual({ collected: 0 });
    expect(await ledgerVat(c, m2)).toEqual(zeroTotals);

    const [stmtM1M2] = await owner<{ customer_statement: { lines: { kind: string; number: string | null; date: string }[] } }>(
      c,
      'SELECT app.customer_statement($1, $2::date, $3::date)',
      [c.p.customer, m1.start, m2.end],
    );
    expect(stmtM1M2!.customer_statement.lines.filter((l) => l.kind.startsWith('ras'))).toEqual([
      { date: m1.day(12), kind: 'ras', documentId: p, number: 'RAS-A', method: null, instrumentNumber: null, paymentStatus: null, dueDate: null, debitCentimes: 0, creditCentimes: 20000, balanceCentimes: 120000 },
    ]);
    const [stmtM3] = await owner<{ customer_statement: { lines: { kind: string; number: string | null; date: string }[] } }>(
      c,
      'SELECT app.customer_statement($1, $2::date, $3::date)',
      [c.p.customer, m3.start, today],
    );
    expect(stmtM3!.customer_statement.lines.filter((l) => l.kind.startsWith('ras')).map((l) => [l.date, l.kind, l.number])).toEqual([
      [today, 'ras', 'RAS-B'],
      [today, 'ras_reversed', 'RAS-A'],
    ]);
    await expectLedgerClean(db, c.as('owner'));
  });

  it('supplier bill A (20%) -> bill B (10%) after filed VAT return + locked m1: closed return & checkpoint frozen, regularised in m3', async () => {
    const m1 = monthWindow(today, -2);
    const m2 = monthWindow(today, -1);
    const m3 = monthWindow(today, 0);
    const c = await company(m1.start);

    const bA = await bill(c, 120_000, 20_000, 2000, m1.day(5));
    const bB = await bill(c, 121_000, 11_000, 1000, m1.day(8));
    const p = await pay(c, 'out', 120_000, m1.day(12), [{ document_id: bA, amount_centimes: 120_000 }]);

    await declareVat(c, m1);
    await lockPeriodForTest(db, c.co.companyId, m1.y, m1.m);
    const frozenM1 = await filedSnapshot(c.co.companyId);

    await release(c, 'out', await liveAlloc(p));
    await allocate(c, 'out', p, bB, 120_000);

    expect(await filedSnapshot(c.co.companyId)).toEqual(frozenM1);
    expect(await settledSummary(c, m1.start, m1.end)).toEqual({ deductible: 20_000 });
    expect(await settledSummary(c, m2.start, m2.end)).toEqual({});
    // 120_000 / 121_000 * 11_000 = 10_909 deductible on B minus 20_000 on A = -9_091
    expect(await settledSummary(c, m3.start, m3.end)).toEqual({ deductible: -9_091 });

    expect(await ledgerDed(c, m2)).toEqual([]);
    expect(await ledgerVat(c, m2)).toEqual(zeroTotals);

    // Re-read the relevé via ledger_vat_deductions for full Simpl-TVA reversal fields:
    // Note (0311_ledger_vat.sql:1051): app._ledger_vat_ded_period uses coalesce(c.eff, p_end). Because a released
    // allocation disappears from `cum`, the -20 000 reversal row prints payment_date = m3.end (period end), matching
    // cheque bounces and cancelled expenses in 0311, rather than the release day (`today`) or original payment date.
    const m3Rel = await owner<{
      status: string;
      kind: string;
      vat: string;
      rate: number;
      payment_date: string | null;
      flag: string | null;
    }>(
      c,
      `SELECT d.status, d.kind, d.vat_centimes::text AS vat, d.vat_rate_bp AS rate, d.payment_date::text, d.flag
         FROM app.ledger_vat_deductions($1, $2) d ORDER BY d.vat_rate_bp`,
      [m3.y, m3.m],
    );
    // by rate: on the last day of a month both rows carry the same date, and their order is a draw
    expect(m3Rel).toEqual([
      { status: 'deducted', kind: 'bill', rate: 1000, vat: '10909', payment_date: today, flag: null },
      { status: 'deducted', kind: 'bill', rate: 2000, vat: '-20000', payment_date: m3.end, flag: null },
    ]);
    expect(await openDocs(c, 'out', [bA, bB], m2.end)).toEqual([0, 121_000]);
    expect(await openDocs(c, 'out', [bA, bB], today)).toEqual([120_000, 1_000]);
    await expectLedgerClean(db, c.as('owner'));
  });

  it('supplier RAS & cash loss A -> B after filed VAT return + locked m1: RAS journal & _cgi_supplier_ras move to release day', async () => {
    const m1 = monthWindow(today, -2);
    const m2 = monthWindow(today, -1);
    const m3 = monthWindow(today, 0);
    const c = await company(m1.start);

    // 1. RAS case: Bill A (20%, 120k) -> Bill B (10%, 110k)
    const bA = await bill(c, 120_000, 20_000, 2000, m1.day(5), 'EQUIPMENT_WORKS');
    const bB = await bill(c, 110_000, 10_000, 1000, m1.day(8), 'EQUIPMENT_WORKS');
    const pRas = await pay(c, 'out', 100_000, m1.day(12), [
      { document_id: bA, amount_centimes: 100_000, fiscal: { gross_centimes: 120_000, certificate_ref: 'RAS-SA' } },
    ]);

    // 2. Cash cap case: 600k cash payment (daily cap 500k -> 100k excess -> 16667 lost) on Bill C -> Bill D
    const bC = await bill(c, 600_000, 100_000, 2000, m1.day(6), 'GOODS');
    const bD = await bill(c, 600_000, 100_000, 2000, m1.day(9), 'GOODS');
    const pCash = await pay(
      c,
      'out',
      600_000,
      m1.day(14),
      [{ document_id: bC, amount_centimes: 600_000 }],
      'cash',
      c.register,
    );

    await declareVat(c, m1);
    await lockPeriodForTest(db, c.co.companyId, m1.y, m1.m);
    const frozenM1 = await filedSnapshot(c.co.companyId);

    // Release and reallocate both in m3 (today) while m1 is locked!
    await release(c, 'out', await liveAlloc(pRas));
    await allocate(c, 'out', pRas, bB, 100_000, { gross_centimes: 110_000, certificate_ref: 'RAS-SB' });

    await release(c, 'out', await liveAlloc(pCash));
    await allocate(c, 'out', pCash, bD, 600_000);

    expect(await filedSnapshot(c.co.companyId)).toEqual(frozenM1);
    // Before release day: _cgi_supplier_ras counts A's RAS (20k) only, NEVER A + B (30k)!
    expect(await supplierRas(c.co.companyId, m1.end)).toBe(20_000);
    expect(await supplierRas(c.co.companyId, m2.end)).toBe(20_000);
    // From release day: _cgi_supplier_ras counts B's RAS (10k) only!
    expect(await supplierRas(c.co.companyId, today)).toBe(10_000);

    // Intermediate period m2 has 0 VAT change; m3 shows -20k (20%) + 10k (10%) = -10k net deductible, 0 net cash loss.
    expect(await ledgerDed(c, m2)).toEqual([]);
    const m3Figs = await ledgerVat(c, m3);
    expect(m3Figs.find((r) => r.side === 'total' && r.line === 'deductible')?.vat).toBe('-10000');
    expect(m3Figs.find((r) => r.side === 'total' && r.line === 'lost')?.vat).toBe('0');

    // Every as-of check (m1, m2, today) matches the ledger!
    for (const d of [m1.end, m2.end, today]) {
      const bad = await owner<{ code: string; diff_centimes: string }>(
        c,
        'SELECT code, diff_centimes::text FROM app.ledger_checks($1::date) WHERE blocking AND diff_centimes <> 0',
        [d],
      );
      expect(bad, `blocking checks at ${d}`).toEqual([]);
    }
    await expectLedgerClean(db, c.as('owner'));
  });

  it('document side & opening items: second payment on freed invoice and vat_settled_opening_range wait for release day', async () => {
    const m1 = monthWindow(today, -2);
    const m2 = monthWindow(today, -1);
    const m3 = monthWindow(today, 0);
    const c = await company(m1.start);

    const invA = await invoice(c, 100_000, 2000, m1.day(5)); // 120k TTC
    const p1 = await pay(c, 'in', 120_000, m1.day(10), [{ document_id: invA, amount_centimes: 120_000 }]);
    const p2 = await pay(c, 'in', 120_000, m1.day(15)); // advance in m1 (20k advance VAT)

    const [open1] = await owner<{ id: string }>(
      c,
      "SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, 'OPEN-1', 50000, $2::date, $2::date)::text AS id",
      [c.p.customer, m1.day(2)],
    );
    const [open2] = await owner<{ id: string }>(
      c,
      "SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, 'OPEN-2', 50000, $2::date, $2::date)::text AS id",
      [c.p.customer, m1.day(3)],
    );
    const pOpen = await pay(c, 'in', 50_000, m1.day(18), [{ document_id: open1!.id, amount_centimes: 50_000 }]);

    await declareVat(c, m1);

    // Move p1 off invA and allocate p2 to invA; move pOpen from open1 to open2
    await release(c, 'in', await liveAlloc(p1));
    await allocate(c, 'in', p2, invA, 120_000);

    await release(c, 'in', await liveAlloc(pOpen));
    await allocate(c, 'in', pOpen, open2!.id, 50_000);

    // vat_settled_opening_range: m1 counts pOpen once (50k), m2 = 0, m3 = 0 (-50k + 50k)
    const openingSettled = async (from: string, to: string) =>
      owner<{ side: string; payment_count: number; total_centimes: string }>(
        c,
        'SELECT side, payment_count, total_centimes::text FROM app.vat_settled_opening_range($1::date, $2::date)',
        [from, to],
      );
    expect(await openingSettled(m1.start, m1.end)).toEqual([{ side: 'collected', payment_count: 1, total_centimes: '50000' }]);
    expect(await openingSettled(m2.start, m2.end)).toEqual([]);
    expect(await openingSettled(m3.start, m3.end)).toEqual([]);

    // Regular invoice invA: in m2, p1 still settled invA and p2 stayed an advance -> m2 delta is 0!
    expect(await settledSummary(c, m1.start, m1.end)).toEqual({ collected: 20_000 });
    expect(await settledSummary(c, m2.start, m2.end)).toEqual({});
    expect(await settledSummary(c, m3.start, m3.end)).toEqual({ collected: 0 });
    expect(await ledgerVat(c, m2)).toEqual(zeroTotals);
    await expectLedgerClean(db, c.as('owner'));
  });

  it('late_supplier_bills.settled_on (#188 follow-up) ignores a held allocation on a past day', async () => {
    const m1 = monthWindow(today, -2);
    const m2 = monthWindow(today, -1);
    const c = await company(m1.start, { live: false });

    await owner(c, 'SELECT app.set_late_bill_days(5, 30)');
    const b = await bill(c, 120_000, 20_000, 2000, m1.day(1));
    // Paid on day 12 (11 days late -> > 5). Then in m3, released and replaced by p2 paid on day 25 (24 days late).
    const p1 = await pay(c, 'out', 120_000, m1.day(12), [{ document_id: b, amount_centimes: 120_000 }]);
    const p2 = await pay(c, 'out', 120_000, m1.day(25));

    await release(c, 'out', await liveAlloc(p1));
    await allocate(c, 'out', p2, b, 120_000);

    // On m2.end (before the m3 release), b was settled by p1 (day 12), NOT the held p2 (day 25)!
    const [rowBefore] = await owner<{ settled_on: string; days_to_pay: number }>(
      c,
      'SELECT settled_on::text, days_to_pay FROM app.late_supplier_bills($1::date) WHERE bill_id = $2',
      [m2.end, b],
    );
    expect(rowBefore).toEqual({ settled_on: m1.day(12), days_to_pay: 11 });

    // On today (release day), p2 settled b -> day 25 (24 days).
    const [rowAfter] = await owner<{ settled_on: string; days_to_pay: number }>(
      c,
      'SELECT settled_on::text, days_to_pay FROM app.late_supplier_bills($1::date) WHERE bill_id = $2',
      [today, b],
    );
    expect(rowAfter).toEqual({ settled_on: m1.day(25), days_to_pay: 24 });
  });

  it('multi-hop release chain (A -> B -> C) and set_opening_vat_once after moving from declared opening item', async () => {
    const m1 = monthWindow(today, -2);
    const m2 = monthWindow(today, -1);
    const m3 = monthWindow(today, 0);
    const c = await company(m1.start);

    const invA = await invoice(c, 100_000, 2000, m1.day(2)); // 120k (20k VAT)
    const invB = await invoice(c, 100_000, 1000, m1.day(4)); // 110k (10k VAT)
    const invC = await invoice(c, 200_000, 2000, m1.day(6)); // 240k (40k VAT)
    const p = await pay(c, 'in', 120_000, m1.day(10), [{ document_id: invA, amount_centimes: 120_000 }]);

    const [open1] = await owner<{ id: string }>(
      c,
      "SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, 'OP-A', 60000, $2::date, $2::date)::text AS id",
      [c.p.customer, m1.day(2)],
    );
    const [open2] = await owner<{ id: string }>(
      c,
      "SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, 'OP-B', 60000, $2::date, $2::date)::text AS id",
      [c.p.customer, m1.day(3)],
    );
    await owner(c, "SELECT app.set_opening_vat_once($1, 'invoice', $2, 10000, 2000)", [randomUUID(), open1!.id]);
    const pOpen = await pay(c, 'in', 60_000, m1.day(11), [{ document_id: open1!.id, amount_centimes: 60_000 }]);

    await declareVat(c, m1);

    // Move p from A -> B -> C in m3 (today), and move pOpen from open1 -> open2 in m3 (today)
    await release(c, 'in', await liveAlloc(p));
    const allocB = await allocate(c, 'in', p, invB, 110_000);
    await release(c, 'in', allocB);
    await allocate(c, 'in', p, invC, 120_000);

    await release(c, 'in', await liveAlloc(pOpen));
    await allocate(c, 'in', pOpen, open2!.id, 60_000);

    // open2 was NOT settled in m1 (its allocation waits for today in m3), so set_opening_vat_once on open2 is allowed!
    await owner(c, "SELECT app.set_opening_vat_once($1, 'invoice', $2, 10000, 2000)", [randomUUID(), open2!.id]);

    // m1 and m2 see ONLY invA (20k) + open1 (10k) = 30k; m3 sees -invA (-20k) + invC (+20k) = 0 (open2 - open1 = 0)
    expect(await settledSummary(c, m1.start, m1.end)).toEqual({ collected: 20_000 });
    expect(await settledSummary(c, m2.start, m2.end)).toEqual({});
    expect(await settledSummary(c, m3.start, m3.end)).toEqual({ collected: 0 });
    expect(await ledgerVat(c, m2)).toEqual(zeroTotals);
    expect(await openDocs(c, 'in', [invA, invB, invC], m2.end)).toEqual([0, 110_000, 240_000]);
    expect(await openDocs(c, 'in', [invA, invB, invC], today)).toEqual([120_000, 110_000, 120_000]);
    await expectLedgerClean(db, c.as('owner'));
  });

  it('set_opening_vat_once allows a reallocated uncleared cheque (hold_day <= declared_through) and refuses once cleared <= declared_through', async () => {
    const m1 = monthWindow(today, -2);
    const m2 = monthWindow(today, -1);
    const c = await company(m1.start);

    const [open1] = await owner<{ id: string }>(
      c,
      "SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, 'OP-CHQ-1', 60000, $2::date, $2::date)::text AS id",
      [c.p.customer, m1.day(2)],
    );
    const [open2] = await owner<{ id: string }>(
      c,
      "SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, 'OP-CHQ-2', 60000, $2::date, $2::date)::text AS id",
      [c.p.customer, m1.day(3)],
    );

    const chq = await pay(c, 'in', 60_000, m1.day(10), [{ document_id: open1!.id, amount_centimes: 60_000 }], 'cheque', null, {
      number: 'CHQ-OPEN-1',
      bank_name: 'ATW',
      due_date: m1.day(20),
    });
    const alloc1 = await liveAlloc(chq);
    await release(c, 'in', alloc1);
    // Simulate that the release occurred inside m2 before m2 was filed (so hold_day <= m2.end = v_decl).
    await backdateReleaseTo(alloc1, m2.day(15));
    await allocate(c, 'in', chq, open2!.id, 60_000);

    await declareVat(c, m1);
    await declareVat(c, m2);

    // chq is still uncleared (d.peff IS NULL), so even with hold_day = m2.day(15) <= v_decl = m2.end, open2 is NOT linked to a declared return.
    await owner(c, "SELECT app.set_opening_vat_once($1, 'invoice', $2, 10000, 2000)", [randomUUID(), open2!.id]);

    // Once chq clears inside m2 (m2.day(20) <= m2.end), greatest(m2.day(20), m2.day(15)) <= v_decl -> refused with document_linked.
    await owner(c, "SELECT app.set_payment_status_once($1, $2, 'in', 'cleared'::app.payment_status, $3::date)", [
      randomUUID(),
      chq,
      m2.day(20),
    ]);
    await expect(
      owner(c, "SELECT app.set_opening_vat_once($1, 'invoice', $2, 10000, 2000)", [randomUUID(), open2!.id]),
    ).rejects.toThrow(/document_linked/);
    await expectLedgerClean(db, c.as('owner'));
  });
});
