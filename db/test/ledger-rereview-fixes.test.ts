// Codex re-review (6c5d602d) fixes — Finding 1 (VAT by rate on instalments) and Finding 2 (multi-line returns), migration 0315.
// Invented fixtures, fixed 2025 dates, runs on both PGlite and PostgreSQL 16. Every money test checks that each entry it
// looks at balances to the centime, that the ledger checks are clean, and that the source documents' totals never change.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;

async function rows<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
  return t.asAdmin((q) => q<T>(sql, params));
}
async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const r = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return r[0]!.v;
}

let seq = 0;
async function fresh(on = true): Promise<InvoicingCo> {
  seq += 1;
  const c = await seedInvoicing(t, `ReReview ${seq}`, { oldRates: true }); // 2025 sales at 7 %
  await rows('UPDATE companies SET prices_include_vat = false WHERE id = $1', [c.co.companyId]);
  await t.asUser(c.as('owner'), (q) => q(`SELECT app.set_company_cost_basis('ht')`));
  await rows(`UPDATE suppliers SET tax_id = '12345678' WHERE id = $1`, [c.p.supplier]);
  if (on) await ledgerOn(t, c.co.companyId, '2025-01-01');
  return c;
}

const postInv = async (c: InvoicingCo, lines: object[], date: string): Promise<string> => {
  const inv = await createInvoice(t, c.as('office'), c.p.customer, lines, date);
  await approveInvoiceText(t, c, inv);
  await postInvoice(t, c.as('office'), inv, c.cat.warehouse);
  return inv;
};

const custPay = (c: InvoicingCo, amount: number, on: string, inv: string): Promise<string> =>
  val<string>(
    c.as('office'),
    `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, $2, $3::date, '{}'::jsonb, NULL, $4::jsonb, NULL, NULL)::text AS v`,
    [c.p.customer, amount, on, JSON.stringify([{ document_id: inv, amount_centimes: amount }])],
  );

const suppPay = (c: InvoicingCo, amount: number, on: string, bill: string): Promise<string> =>
  val<string>(
    c.as('admin'),
    `SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'transfer'::app.payment_method, $2, $3::date, '{}'::jsonb, NULL, $4::jsonb)::text AS v`,
    [c.p.supplier, amount, on, JSON.stringify([{ document_id: bill, amount_centimes: amount }])],
  );

type BillLine = { description: string; line_total_centimes: number; vat_centimes: number; vat_rate_bp: number };
let billSeq = 0;
const proposeBill = async (c: InvoicingCo, date: string, lines: BillLine[], kind: 'invoice' | 'credit_note' = 'invoice', correctsId?: string): Promise<string> => {
  billSeq += 1;
  const header = {
    supplier_id: c.p.supplier,
    supplier_ref: `RR-${billSeq}`,
    invoice_date: date,
    total_centimes: lines.reduce((s, l) => s + l.line_total_centimes, 0),
    vat_centimes: lines.reduce((s, l) => s + l.vat_centimes, 0),
    ...(correctsId ? { corrects_id: correctsId } : {}),
  };
  return val<string>(
    c.as('achats'),
    `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, $4::app.payable_kind)::text AS v`,
    [randomUUID(), JSON.stringify(header), JSON.stringify(lines), kind],
  );
};
const confirm = (c: InvoicingCo, id: string): Promise<unknown> => val(c.as('achats'), 'SELECT app.confirm_supplier_invoice($1) AS v', [id]);
const billLineIds = async (id: string): Promise<string[]> =>
  (await rows<{ id: string }>('SELECT id::text FROM supplier_invoice_lines WHERE supplier_invoice_id = $1 ORDER BY position', [id])).map((r) => r.id);

const accountId = async (c: InvoicingCo, code: string): Promise<string> =>
  (await rows<{ id: string }>('SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = $2', [c.co.companyId, code]))[0]!.id;

type Line = { code: string; debit: number; credit: number; rate: number | null };
/** The entry of one source document, its lines (code, debit, credit, VAT rate), and a check that it balances. */
async function entryOf(c: InvoicingCo, sourceType: string, sourceId: string): Promise<Line[]> {
  const ls = await rows<{ code: string; debit: string; credit: string; rate: number | null }>(
    `SELECT a.code, l.debit_centimes::text AS debit, l.credit_centimes::text AS credit, l.vat_rate_bp AS rate
       FROM ledger_entries e
       JOIN ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
       JOIN ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
      WHERE e.company_id = $1 AND e.source_type = $2 AND e.source_id = $3
      ORDER BY l.line_no`,
    [c.co.companyId, sourceType, sourceId],
  );
  const out = ls.map((l) => ({ code: l.code, debit: Number(l.debit), credit: Number(l.credit), rate: l.rate }));
  expect(out.length).toBeGreaterThan(1);
  expect(out.reduce((s, l) => s + l.debit, 0)).toBe(out.reduce((s, l) => s + l.credit, 0));
  return out;
}
/** Net (debit - credit) per account code over one entry's lines. */
const net = (ls: Line[]): Record<string, number> =>
  ls.reduce<Record<string, number>>((m, l) => ({ ...m, [l.code]: (m[l.code] ?? 0) + l.debit - l.credit }), {});
/** Net (debit - credit) of one account over the whole company ledger. */
const balance = async (c: InvoicingCo, code: string): Promise<number> =>
  Number(
    (
      await rows<{ b: string }>(
        `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS b
           FROM ledger_lines l JOIN ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
          WHERE l.company_id = $1 AND a.code = $2`,
        [c.co.companyId, code],
      )
    )[0]!.b,
  );
/** Whole-ledger debits = credits, to the centime. */
async function expectBooksBalance(c: InvoicingCo): Promise<void> {
  const r = (
    await rows<{ d: string; k: string }>(
      'SELECT coalesce(sum(debit_centimes), 0)::text AS d, coalesce(sum(credit_centimes), 0)::text AS k FROM ledger_lines WHERE company_id = $1',
      [c.co.companyId],
    )
  )[0]!;
  expect(r.d).toBe(r.k);
}
const invoiceTotals = async (ids: string[]): Promise<string> =>
  JSON.stringify(
    await rows(
      `SELECT i.id, i.ht_centimes::text, i.vat_centimes::text, i.ttc_centimes::text,
              (SELECT jsonb_agg(jsonb_build_array(l.ht_centimes, l.vat_centimes, l.ttc_centimes) ORDER BY l.position) FROM invoice_lines l WHERE l.invoice_id = i.id) AS lines
         FROM invoices i WHERE i.id = ANY($1::uuid[]) ORDER BY i.id`,
      [ids],
    ),
  );
const billTotals = async (ids: string[]): Promise<string> =>
  JSON.stringify(
    await rows(
      `SELECT s.id, s.total_centimes::text, s.vat_centimes::text,
              (SELECT jsonb_agg(jsonb_build_array(l.line_total_centimes, l.vat_centimes, l.vat_rate_bp) ORDER BY l.position) FROM supplier_invoice_lines l WHERE l.supplier_invoice_id = s.id) AS lines
         FROM supplier_invoices s WHERE s.id = ANY($1::uuid[]) ORDER BY s.id`,
      [ids],
    ),
  );

type VatRow = { side: string; line: string; vat_rate_bp: number | null; vat_centimes: string };
const vatReturn = (c: InvoicingCo, year: number, period: number): Promise<VatRow[]> =>
  t.asUser(c.as('owner'), (q) => q<VatRow>('SELECT * FROM app.ledger_vat_return($1, $2, NULL)', [year, period]));
const declare = (c: InvoicingCo, year: number, period: number): Promise<unknown> =>
  t.asUser(c.as('owner'), (q) => q('SELECT app.declare_vat_return_once($1, $2, $3)', [randomUUID(), year, period]));
/** VAT per rate on one side (collected sales / deductible) of a return. */
const byRate = (r: VatRow[], side: string, rates: number[]): number[] =>
  rates.map((rate) => r.filter((x) => x.side === side && x.vat_rate_bp === rate && (side !== 'collected' || x.line === 'sales')).reduce((s, x) => s + Number(x.vat_centimes), 0));

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

// -----------------------------------------------------------------------------------------------
// Finding 1: VAT by rate on instalments never goes backwards on a positive receipt
// -----------------------------------------------------------------------------------------------
describe('Finding 1: monotone VAT split by rate', () => {
  it('the split is exact, bounded by each weight and never lowers a part when the total grows (exhaustive)', async () => {
    const sets = [[3, 1, 3], [7, 5, 11], [1, 1, 1], [100, 1, 37], [0, 4, 9], [2, 2, 2, 2, 5], [13, 0, 1, 6]];
    for (const w of sets) {
      const sum = w.reduce((a, b) => a + b, 0);
      const res = await rows<{ t: number; s: string[] }>(
        `SELECT g AS t, app._ledger_vat_split_mono(g::bigint, $1::bigint[])::text[] AS s FROM generate_series(0, $2::int) g ORDER BY g`,
        [w, sum],
      );
      let prev = w.map(() => 0);
      for (const r of res) {
        const s = r.s.map(Number);
        expect(s.reduce((a, b) => a + b, 0)).toBe(r.t);
        s.forEach((x, i) => {
          expect(x).toBeGreaterThanOrEqual(prev[i]!);
          expect(x).toBeLessThanOrEqual(w[i]!);
          // within one centime of the exact proportional share (no rate starved or overfed)
          expect(Math.abs(x - (r.t * w[i]!) / sum)).toBeLessThan(1 + 1e-9);
        });
        prev = s;
      }
      expect(prev).toEqual(w);
    }
  });

  it("sales, Codex's case: 43/3 at 7%, 10/1 at 10%, 15/3 at 20%, received 32 / 11 / 32 over three declared months -> no negative rate", async () => {
    const c = await fresh();
    const inv = await postInv(
      c,
      [serviceLine(43, 'R7', { vat_rate_bp: 700 }), serviceLine(10, 'R10', { vat_rate_bp: 1000 }), serviceLine(15, 'R20', { vat_rate_bp: 2000 })],
      '2025-01-05',
    );
    const docs = await invoiceTotals([inv]);
    const lines = await rows<{ vat: string }>('SELECT vat_centimes::text AS vat FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv]);
    expect(lines.map((l) => Number(l.vat))).toEqual([3, 1, 3]);
    await custPay(c, 32, '2025-01-10', inv);
    await custPay(c, 11, '2025-02-10', inv);
    await custPay(c, 32, '2025-03-10', inv);

    const months: number[][] = [];
    for (const m of [1, 2, 3]) {
      const r = await vatReturn(c, 2025, m);
      months.push(byRate(r, 'collected', [700, 1000, 2000]));
      await declare(c, 2025, m);
    }
    for (const m of months) for (const v of m) expect(v).toBeGreaterThanOrEqual(0);
    // cumulative entitlement: round(32*7/75)=3, round(43*7/75)=4, 7
    expect(months.map((m) => m.reduce((a, b) => a + b, 0))).toEqual([3, 1, 3]);
    expect([0, 1, 2].map((i) => months.reduce((s, m) => s + m[i]!, 0))).toEqual([3, 1, 3]);
    expect(await invoiceTotals([inv])).toBe(docs);
    await expectBooksBalance(c);
    await expectLedgerClean(t, c.as('owner'));
  });

  it('sales, three rates over three months with uneven receipts: every rate rises or stays, totals exact; a cancelled receipt reverses in its own month', async () => {
    const c = await fresh();
    // 997 @ 7% (70 VAT), 1234 @ 10% (123 VAT), 4321 @ 20% (864 VAT): 8 609 TTC, 1 057 VAT
    const inv = await postInv(
      c,
      [serviceLine(997, 'A', { vat_rate_bp: 700 }), serviceLine(1234, 'B', { vat_rate_bp: 1000 }), serviceLine(4321, 'C', { vat_rate_bp: 2000 })],
      '2025-01-03',
    );
    const vats = (await rows<{ vat: string }>('SELECT vat_centimes::text AS vat FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv])).map((l) => Number(l.vat));
    const ttc = Number((await rows<{ v: string }>('SELECT ttc_centimes::text AS v FROM invoices WHERE id = $1', [inv]))[0]!.v);
    const vatTotal = vats.reduce((a, b) => a + b, 0);
    const docs = await invoiceTotals([inv]);
    const pays = [
      ['2025-01-07', 1], ['2025-01-08', 2], ['2025-01-20', 1999],
      ['2025-02-02', 7], ['2025-02-15', 3001],
      ['2025-03-04', ttc - 1 - 2 - 1999 - 7 - 3001],
    ] as const;
    for (const [d, a] of pays) await custPay(c, a, d, inv);
    const months: number[][] = [];
    for (const m of [1, 2, 3]) {
      months.push(byRate(await vatReturn(c, 2025, m), 'collected', [700, 1000, 2000]));
      await declare(c, 2025, m);
    }
    for (const m of months) for (const v of m) expect(v).toBeGreaterThanOrEqual(0);
    expect([0, 1, 2].map((i) => months.reduce((s, m) => s + m[i]!, 0))).toEqual(vats);
    const cum = (paid: number) => Math.round((paid * vatTotal) / ttc);
    expect(months[0]!.reduce((a, b) => a + b, 0)).toBe(cum(2002));
    expect(months[1]!.reduce((a, b) => a + b, 0)).toBe(cum(5010) - cum(2002));

    // A real reversal: a second invoice paid in April, the receipt cancelled in May -> May declares the April VAT back, negative.
    const inv2 = await postInv(c, [serviceLine(500, 'D', { vat_rate_bp: 700 }), serviceLine(500, 'E', { vat_rate_bp: 2000 })], '2025-04-02');
    const pay2 = await custPay(c, 1135, '2025-04-10', inv2);
    const apr = byRate(await vatReturn(c, 2025, 4), 'collected', [700, 2000]);
    expect(apr).toEqual([35, 100]);
    await declare(c, 2025, 4);
    await t.asUser(c.as('admin'), (q) => q(`SELECT app.set_payment_status($1, 'cancelled'::app.payment_status, '2025-05-06'::date)`, [pay2]));
    expect(byRate(await vatReturn(c, 2025, 5), 'collected', [700, 2000])).toEqual([-35, -100]);
    expect(await invoiceTotals([inv])).toBe(docs);
    await expectBooksBalance(c);
    await expectLedgerClean(t, c.as('owner'));
  });

  it("purchases, Codex's three rates paid 32 / 11 / 32 over three declared months -> no negative deductible rate", async () => {
    const c = await fresh();
    const bill = await proposeBill(c, '2025-01-05', [
      { description: 'R7', line_total_centimes: 46, vat_centimes: 3, vat_rate_bp: 700 },
      { description: 'R10', line_total_centimes: 11, vat_centimes: 1, vat_rate_bp: 1000 },
      { description: 'R20', line_total_centimes: 18, vat_centimes: 3, vat_rate_bp: 2000 },
    ]);
    await confirm(c, bill);
    const docs = await billTotals([bill]);
    await suppPay(c, 32, '2025-01-10', bill);
    await suppPay(c, 11, '2025-02-10', bill);
    await suppPay(c, 32, '2025-03-10', bill);
    const months: number[][] = [];
    for (const m of [1, 2, 3]) {
      months.push(byRate(await vatReturn(c, 2025, m), 'deductible', [700, 1000, 2000]));
      await declare(c, 2025, m);
    }
    for (const m of months) for (const v of m) expect(v).toBeGreaterThanOrEqual(0);
    expect(months.map((m) => m.reduce((a, b) => a + b, 0))).toEqual([3, 1, 3]);
    expect([0, 1, 2].map((i) => months.reduce((s, m) => s + m[i]!, 0))).toEqual([3, 1, 3]);
    expect(await billTotals([bill])).toBe(docs);
    await expectBooksBalance(c);
    await expectLedgerClean(t, c.as('owner'));
  });

  it('purchases, three rates over three months with uneven payments: every rate rises or stays, totals exact', async () => {
    const c = await fresh();
    const lines: BillLine[] = [
      { description: 'A', line_total_centimes: 1067, vat_centimes: 70, vat_rate_bp: 700 },
      { description: 'B', line_total_centimes: 1357, vat_centimes: 123, vat_rate_bp: 1000 },
      { description: 'C', line_total_centimes: 5185, vat_centimes: 864, vat_rate_bp: 2000 },
    ];
    const bill = await proposeBill(c, '2025-01-03', lines);
    await confirm(c, bill);
    const docs = await billTotals([bill]);
    const total = 1067 + 1357 + 5185;
    for (const [d, a] of [['2025-01-07', 1], ['2025-01-08', 2], ['2025-01-20', 1999], ['2025-02-02', 7], ['2025-02-15', 3001], ['2025-03-04', total - 5010]] as const) {
      await suppPay(c, a, d, bill);
    }
    const months: number[][] = [];
    for (const m of [1, 2, 3]) {
      months.push(byRate(await vatReturn(c, 2025, m), 'deductible', [700, 1000, 2000]));
      await declare(c, 2025, m);
    }
    for (const m of months) for (const v of m) expect(v).toBeGreaterThanOrEqual(0);
    expect([0, 1, 2].map((i) => months.reduce((s, m) => s + m[i]!, 0))).toEqual([70, 123, 864]);
    expect(await billTotals([bill])).toBe(docs);
    await expectBooksBalance(c);
    await expectLedgerClean(t, c.as('owner'));
  });
});

// -----------------------------------------------------------------------------------------------
// Finding 2: a return reverses each original line's own accounts, per line and per VAT rate
// -----------------------------------------------------------------------------------------------
describe('Finding 2: multi-line returns', () => {
  const creditNote = async (c: InvoicingCo, inv: string, lines: { invoice_line_id: string; qty: number }[], date: string): Promise<string> => {
    const cn = await val<string>(c.as('office'), `SELECT app.create_credit_note($1, $2::jsonb, $3::date)::text AS v`, [inv, JSON.stringify(lines), date]);
    const before = await invoiceTotals([cn, inv]);
    await t.asUser(c.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]));
    expect(await invoiceTotals([cn, inv])).toBe(before);
    return cn;
  };
  const invLines = async (inv: string): Promise<string[]> =>
    (await rows<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv])).map((r) => r.id);

  it("sales, Codex's case: two 7124 lines merged; after a rule change, returning only the second debits 7124 10,000 and 4455 2,000", async () => {
    const c = await fresh();
    const inv = await postInv(c, [serviceLine(3000, 'Conseil'), serviceLine(10000, 'Audit')], '2025-01-10');
    const docs = await invoiceTotals([inv]);
    expect(net(await entryOf(c, 'invoice', inv))).toEqual({ '3421': 15600, '7124': -13000, '4455': -2600 });
    const acc7111 = await accountId(c, '7111');
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.save_ledger_rule('sales_no_item', NULL, NULL, NULL, $1::uuid)`, [acc7111]));
    const [, second] = await invLines(inv);
    const cn = await creditNote(c, inv, [{ invoice_line_id: second!, qty: 1 }], '2025-01-20');
    expect(net(await entryOf(c, 'invoice', cn))).toEqual({ '3421': -12000, '7124': 10000, '4455': 2000 });
    expect(await balance(c, '7124')).toBe(-3000);
    expect(await balance(c, '7111')).toBe(0);
    expect(await balance(c, '4455')).toBe(-600);
    expect(await invoiceTotals([inv])).toBe(docs);
    await expectBooksBalance(c);
    await expectLedgerClean(t, c.as('owner'));
  });

  it('sales, multi-line multi-rate on two revenue accounts: partial then full returns after every rule moved to 7111', async () => {
    const c = await fresh();
    // Rate-scoped rule: 10% service lines on 7121 at invoice time, 20% ones on 7124 (the default).
    const acc7121 = await accountId(c, '7121');
    await t.asUser(c.as('owner'), async (q) => q(`SELECT app.save_ledger_rule('sales_no_item', NULL, NULL, 1000, $1::uuid)`, [acc7121]));
    const inv = await postInv(
      c,
      [serviceLine(10000, 'Pose', { vat_rate_bp: 2000 }), serviceLine(5000, 'Etude', { vat_rate_bp: 1000 }), serviceLine(2000, 'Suivi', { vat_rate_bp: 2000 })],
      '2025-02-03',
    );
    const docs = await invoiceTotals([inv]);
    expect(net(await entryOf(c, 'invoice', inv))).toEqual({ '3421': 19900, '7124': -12000, '7121': -5000, '4455': -2900 });
    const vat20 = (await entryOf(c, 'invoice', inv)).find((l) => l.code === '4455' && l.rate === 2000)!;
    expect(vat20.credit).toBe(2400);

    const acc7111 = await accountId(c, '7111');
    await t.asUser(c.as('owner'), async (q) => {
      await q(`SELECT app.save_ledger_rule('sales_no_item', NULL, NULL, NULL, $1::uuid)`, [acc7111]);
      await q(`SELECT app.save_ledger_rule('sales_no_item', NULL, NULL, 1000, $1::uuid)`, [acc7111]);
    });
    const [l1, l2, l3] = await invLines(inv);

    // Partial: half of line 1 (5,000 + 1,000 VAT), 40% of line 2 (2,000 + 200 VAT)
    const cn1 = await creditNote(c, inv, [{ invoice_line_id: l1!, qty: 0.5 }, { invoice_line_id: l2!, qty: 0.4 }], '2025-02-10');
    const e1 = await entryOf(c, 'invoice', cn1);
    expect(net(e1)).toEqual({ '3421': -8200, '7124': 5000, '7121': 2000, '4455': 1200 });
    expect(e1.filter((l) => l.code === '4455').map((l) => [l.rate, l.debit]).sort()).toEqual([[1000, 200], [2000, 1000]]);

    // The rest of everything
    const cn2 = await creditNote(c, inv, [{ invoice_line_id: l1!, qty: 0.5 }, { invoice_line_id: l2!, qty: 0.6 }, { invoice_line_id: l3!, qty: 1 }], '2025-02-20');
    expect(net(await entryOf(c, 'invoice', cn2))).toEqual({ '3421': -11700, '7124': 7000, '7121': 3000, '4455': 1700 });
    for (const code of ['3421', '7124', '7121', '4455', '7111']) expect(await balance(c, code)).toBe(0);
    expect(await invoiceTotals([inv])).toBe(docs);
    await expectBooksBalance(c);
    await expectLedgerClean(t, c.as('owner'));
  });

  it("purchases, Codex's case: 13,000 on the default account and 2,000 on 6142; returning only the second line credits its own account and its VAT", async () => {
    const c = await fresh();
    const bill = await proposeBill(c, '2025-01-10', [
      { description: 'Entretien', line_total_centimes: 3600, vat_centimes: 600, vat_rate_bp: 2000 },
      { description: 'Maintenance', line_total_centimes: 12000, vat_centimes: 2000, vat_rate_bp: 2000 },
      { description: 'Transport', line_total_centimes: 2400, vat_centimes: 400, vat_rate_bp: 2000 },
    ]);
    const [, , l3] = await billLineIds(bill);
    const acc6142 = await accountId(c, '6142');
    await t.asUser(c.as('owner'), async (q) => q('SELECT app.set_bill_line_account_once($1, $2, $3, true)', [randomUUID(), l3, acc6142]));
    await confirm(c, bill);
    const docs = await billTotals([bill]);
    const orig = net(await entryOf(c, 'supplier_invoice', bill));
    const def = Object.keys(orig).find((k) => orig[k] === 13000)!;
    expect(orig).toEqual({ '4411': -18000, [def]: 13000, '6142': 2000, '34552': 3000 });

    const acc61251 = await accountId(c, '61251');
    await t.asUser(c.as('owner'), async (q) => q(`SELECT app.save_ledger_rule('purchase_no_item', NULL, NULL, NULL, $1::uuid, true)`, [acc61251]));
    const cn = await proposeBill(c, '2025-01-20', [{ description: 'Maintenance', line_total_centimes: 12000, vat_centimes: 2000, vat_rate_bp: 2000 }], 'credit_note', bill);
    const cnDocs = await billTotals([cn]);
    await confirm(c, cn);
    expect(net(await entryOf(c, 'supplier_invoice', cn))).toEqual({ '4411': 12000, [def]: -10000, '34552': -2000 });
    expect(await balance(c, '6142')).toBe(2000);
    expect(await balance(c, '61251')).toBe(0);
    expect(await balance(c, '34552')).toBe(1000);
    expect(await billTotals([bill])).toBe(docs);
    expect(await billTotals([cn])).toBe(cnDocs);
    await expectBooksBalance(c);
    await expectLedgerClean(t, c.as('owner'));
  });

  it('purchases, multi-rate with a non-deductible line: partial then full returns keep each line account, VAT account and tax treatment', async () => {
    const c = await fresh();
    const lines: BillLine[] = [
      { description: 'Pieces', line_total_centimes: 12000, vat_centimes: 2000, vat_rate_bp: 2000 },
      { description: 'Transport', line_total_centimes: 11000, vat_centimes: 1000, vat_rate_bp: 1000 },
      { description: 'Cadeaux', line_total_centimes: 6000, vat_centimes: 1000, vat_rate_bp: 2000 },
    ];
    const bill = await proposeBill(c, '2025-03-03', lines);
    const [, l2, l3] = await billLineIds(bill);
    const acc6142 = await accountId(c, '6142');
    const acc6143 = await accountId(c, '6143');
    await t.asUser(c.as('owner'), async (q) => {
      await q('SELECT app.set_bill_line_account_once($1, $2, $3, true)', [randomUUID(), l2, acc6142]);
      await q('SELECT app.set_bill_line_account_once($1, $2, $3, false)', [randomUUID(), l3, acc6143]);
    });
    await confirm(c, bill);
    const docs = await billTotals([bill]);
    const e = await entryOf(c, 'supplier_invoice', bill);
    expect(net(e)).toEqual({ '4411': -29000, '6126': 10000, '6142': 10000, '6143': 6000, '34552': 3000 });

    const acc61251 = await accountId(c, '61251');
    await t.asUser(c.as('owner'), async (q) => q(`SELECT app.save_ledger_rule('purchase_no_item', NULL, NULL, NULL, $1::uuid, true)`, [acc61251]));

    // Partial: half of each line (lines in another order than the bill's)
    const cn1 = await proposeBill(c, '2025-03-10', [
      { description: 'Cadeaux', line_total_centimes: 3000, vat_centimes: 500, vat_rate_bp: 2000 },
      { description: 'Transport', line_total_centimes: 5500, vat_centimes: 500, vat_rate_bp: 1000 },
      { description: 'Pieces', line_total_centimes: 6000, vat_centimes: 1000, vat_rate_bp: 2000 },
    ], 'credit_note', bill);
    await confirm(c, cn1);
    const e1 = await entryOf(c, 'supplier_invoice', cn1);
    expect(net(e1)).toEqual({ '4411': 14500, '6126': -5000, '6142': -5000, '6143': -3000, '34552': -1500 });
    expect(e1.filter((l) => l.code === '34552').map((l) => [l.rate, l.credit]).sort()).toEqual([[1000, 500], [2000, 1000]]);

    // The rest
    const cn2 = await proposeBill(c, '2025-03-20', lines.map((l) => ({ ...l, line_total_centimes: l.line_total_centimes / 2, vat_centimes: l.vat_centimes / 2 })), 'credit_note', bill);
    await confirm(c, cn2);
    expect(net(await entryOf(c, 'supplier_invoice', cn2))).toEqual({ '4411': 14500, '6126': -5000, '6142': -5000, '6143': -3000, '34552': -1500 });
    for (const code of ['4411', '6126', '6142', '6143', '34552', '61251']) expect(await balance(c, code)).toBe(0);
    expect(await billTotals([bill])).toBe(docs);
    await expectBooksBalance(c);
    await expectLedgerClean(t, c.as('owner'));
  });

  it('purchases: ambiguity blocks confirmation before activation and linking leaves the source ready for replay', async () => {
    const c = await fresh(false);
    const line = { description: 'Prestation', line_total_centimes: 6000, vat_centimes: 1000, vat_rate_bp: 2000 };
    const bill = await proposeBill(c, '2025-04-03', [line, line]);
    await confirm(c, bill);
    const cn = await proposeBill(c, '2025-04-10', [line], 'credit_note', bill);
    await expect(confirm(c, cn)).rejects.toThrow('supplier_return_link_required');
    const [returnLine] = await billLineIds(cn);
    const [, second] = await billLineIds(bill);
    await t.asUser(c.as('achats'), (q) => q('SELECT app.update_supplier_invoice($1, NULL, NULL, $2)', [
      cn, JSON.stringify([{ line_id: returnLine, original_line_id: second }]),
    ]));
    await confirm(c, cn);
    await val(c.as('owner'), "SELECT app.ledger_activate('2025-01-01', true, false) AS v");
    expect(net(await entryOf(c, 'supplier_invoice', cn))).toEqual({ '4411': 6000, '6126': -5000, '34552': -1000 });
    await expectLedgerClean(t, c.as('owner'));
  });

  it('purchases: an ambiguous credit-note line requires an original line; identical linked lines retain their own accounts', async () => {
    const c = await fresh();
    const bill = await proposeBill(c, '2025-04-03', [
      { description: 'Prestation', line_total_centimes: 6000, vat_centimes: 1000, vat_rate_bp: 2000 },
      { description: 'Prestation', line_total_centimes: 6000, vat_centimes: 1000, vat_rate_bp: 2000 },
      { description: 'Prestation', line_total_centimes: 5500, vat_centimes: 500, vat_rate_bp: 1000 },
    ]);
    const [, l2, differentRate] = await billLineIds(bill);
    const acc6142 = await accountId(c, '6142');
    await t.asUser(c.as('owner'), async (q) => q('SELECT app.set_bill_line_account_once($1, $2, $3, true)', [randomUUID(), l2, acc6142]));
    await confirm(c, bill);
    expect(net(await entryOf(c, 'supplier_invoice', bill))).toEqual({ '4411': -17500, '6126': 10000, '6142': 5000, '34552': 2500 });

    const line = { description: 'Prestation', line_total_centimes: 4800, vat_centimes: 800, vat_rate_bp: 2000 };
    const cn = await proposeBill(c, '2025-04-10', [line], 'credit_note', bill);
    const docs = await billTotals([bill, cn]);
    await expect(confirm(c, cn)).rejects.toThrow('supplier_return_link_required');
    expect(await rows('SELECT status FROM supplier_invoices WHERE id = $1', [cn])).toEqual([{ status: 'proposed' }]);
    expect(await rows('SELECT id FROM ledger_entries WHERE source_id = $1', [cn])).toEqual([]);

    const [returnLine] = await billLineIds(cn);
    const wrongBill = await proposeBill(c, '2025-04-04', [line]);
    await confirm(c, wrongBill);
    const [wrongLine] = await billLineIds(wrongBill);
    const link = (original: string) => t.asUser(c.as('achats'), (q) => q('SELECT app.update_supplier_invoice($1, NULL, NULL, $2)', [
      cn, JSON.stringify([{ line_id: returnLine, original_line_id: original }]),
    ]));
    await expect(link(wrongLine!)).rejects.toThrow('supplier_return_link_invalid');
    await expect(link(differentRate!)).rejects.toThrow('supplier_return_link_invalid');
    await link(l2!);
    await confirm(c, cn);
    expect(net(await entryOf(c, 'supplier_invoice', cn))).toEqual({ '4411': 4800, '6142': -4000, '34552': -800 });
    expect(await billTotals([bill, cn])).toBe(docs);

    // A discount across ambiguous lines also needs the link to route by the original charge.
    const disc = await proposeBill(c, '2025-04-12', [{ description: 'Prestation', line_total_centimes: 1200, vat_centimes: 200, vat_rate_bp: 2000 }], 'credit_note', bill);
    await t.asUser(c.as('owner'), (q) =>
      q(`SELECT app.set_ledger_document_option_once($1, 'supplier_invoice', $2, 'credit_note_reason', 'discount')`, [randomUUID(), disc]),
    );
    await expect(confirm(c, disc)).rejects.toThrow('supplier_return_link_required');
    const [discountLine] = await billLineIds(disc);
    await t.asUser(c.as('achats'), (q) => q('SELECT app.update_supplier_invoice($1, NULL, NULL, $2)', [
      disc, JSON.stringify([{ line_id: discountLine, original_line_id: l2 }]),
    ]));
    await confirm(c, disc);
    expect(net(await entryOf(c, 'supplier_invoice', disc))).toEqual({ '4411': 1200, '6149': -1000, '34552': -200 });
    await expectBooksBalance(c);
    await expectLedgerClean(t, c.as('owner'));
  });
});
