// Ledger Task 4 (0233): invoices, credit notes, openings and marché holdbacks post to the ledger.
// Plan: docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md (Task 4 + D4 sales rows). Ledger on, prices without VAT
// (so the figures are the plan's), made-up amounts, fixed past dates. Every case ends with the sales checks
// (app._ledger_checks_sales, tested directly: the lead unions it into ledger_checks later) and expectLedgerClean.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, expectLedgerClean, ledgerOn, lockPeriodForTest, type TestDb, type UserCtx } from '../src/testing.js';
import { approveTerms, createContract, M001_LINES, priceLines, runDecompte, seedContractsCo, type ContractsCo } from './fixtures/contracts.js';
import { addZeroRateEvidence, approveAndPostWithExemptions, approveInvoiceText, approveLegacyInvoiceText, createInvoice, postInvoice, postLegacyInvoice, seedInvoicing, serviceLine, chairLine, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let M: ContractsCo; // main: prices without VAT, ledger on
let N: InvoicingCo; // prices with VAT, ledger on
let L: InvoicingCo; // locked month
let O: InvoicingCo; // ledger off
let P: InvoicingCo; // payments (advance rate option)
let B: SeededCompany; // another company

const owner = (c: { as: (r: 'owner') => UserCtx }): UserCtx => c.as('owner');

async function rows<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
  return t.asAdmin((q) => q<T>(sql, params));
}
async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const r = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return r[0]!.v;
}
interface Line {
  txt: string;
  customer: string | null;
  project: string | null;
  rate: number | null;
  base: string | null;
}
interface Entry {
  journal: string;
  date: string;
  origin: string;
  total: string;
  lines: Line[];
}
/** The entry a source event wrote ([] shape: null when none), lines as `Dr 3421 175000`. */
async function entryOf(company: string, sourceType: string, sourceId: string, event = 'post'): Promise<Entry | null> {
  const e = await rows<{ id: string; journal: string; date: string; origin: string; total: string }>(
    `SELECT e.id::text, j.code AS journal, e.entry_date::text AS date, e.origin, e.total_centimes::text AS total
       FROM ledger_entries e JOIN ledger_journals j ON j.id = e.journal_id
      WHERE e.company_id = $1 AND e.source_type = $2 AND e.source_id = $3 AND e.source_event = $4`,
    [company, sourceType, sourceId, event],
  );
  if (e.length === 0) return null;
  const l = await rows<{ dr: string; cr: string; code: string; customer: string | null; project: string | null; rate: number | null; base: string | null }>(
    `SELECT l.debit_centimes::text AS dr, l.credit_centimes::text AS cr, a.code, l.customer_id::text AS customer, l.project_id::text AS project,
            l.vat_rate_bp AS rate, l.vat_base_centimes::text AS base
       FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.line_no`,
    [e[0]!.id],
  );
  return {
    journal: e[0]!.journal,
    date: e[0]!.date,
    origin: e[0]!.origin,
    total: e[0]!.total,
    lines: l.map((x) => ({ txt: Number(x.dr) > 0 ? `Dr ${x.code} ${x.dr}` : `Cr ${x.code} ${x.cr}`, customer: x.customer, project: x.project, rate: x.rate, base: x.base })),
  };
}
const texts = (e: Entry | null): string[] => (e ? e.lines.map((x) => x.txt).sort() : []);
const countEntries = async (company: string): Promise<number> =>
  Number((await rows<{ n: string }>('SELECT count(*)::text AS n FROM ledger_entries WHERE company_id = $1', [company]))[0]!.n);
const countEvents = async (company: string): Promise<number> =>
  Number((await rows<{ n: string }>('SELECT count(*)::text AS n FROM ledger_source_events WHERE company_id = $1', [company]))[0]!.n);

interface CheckRow {
  code: string;
  expected: string;
  actual: string;
  diff: string;
}
const salesChecks = (c: UserCtx, asOf: string | null = null): Promise<CheckRow[]> =>
  t.asUser(c, (q) =>
    q<CheckRow>(
      'SELECT code, expected_centimes::text AS expected, actual_centimes::text AS actual, diff_centimes::text AS diff FROM app._ledger_checks_sales($1::date)',
      [asOf],
    ),
  );
async function expectClean(c: InvoicingCo): Promise<void> {
  const r = await salesChecks(owner(c));
  expect(r.length).toBeGreaterThan(0);
  expect(r.filter((x) => x.diff !== '0')).toEqual([]);
  await expectLedgerClean(t, owner(c));
}

const post = async (c: InvoicingCo, lines: object[], date: string, project: string | null = null): Promise<string> => {
  const inv = project
    ? await val<string>(c.as('office'), 'SELECT app.create_invoice($1, $2::jsonb, $3::date, NULL, NULL, $4)::text AS v', [c.p.customer, JSON.stringify(lines), date, project])
    : await createInvoice(t, c.as('office'), c.p.customer, lines, date);
  await addZeroRateEvidence(t, c.as('office'), inv); // 0543: a 0 % line posts only with its Art. 92 (default kind) evidence
  await approveInvoiceText(t, c, inv);
  await postInvoice(t, c.as('office'), inv, c.cat.warehouse);
  return inv;
};
const lineIds = async (invoice: string): Promise<string[]> =>
  (await rows<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [invoice])).map((r) => r.id);
const woodLine = (c: InvoicingCo, qty: number, price: number): object => ({ item_id: c.cat.wood, qty, unit_price_centimes: price, vat_rate_bp: 2000 });
const createCredit = (c: InvoicingCo, invoice: string, lines: object[], date: string): Promise<string> =>
  val<string>(c.as('office'), 'SELECT app.create_credit_note_once($1, $2, $3::jsonb, $4::date)::text AS v', [randomUUID(), invoice, JSON.stringify(lines), date]);
const postCredit = (c: InvoicingCo, cn: string): Promise<unknown> => val(c.as('office'), 'SELECT app.post_credit_note_once(gen_random_uuid(), $1) AS v', [cn]);
const setOption = (c: UserCtx, target: string, id: string, option: string, value: string, ev = randomUUID()): Promise<{ v: string }> =>
  t.asUser(c, (q) => q<{ v: string }>('SELECT app.set_ledger_document_option_once($1, $2, $3, $4, $5)::text AS v', [ev, target, id, option, value])).then((r) => r[0]!);
const customerBalance = async (c: InvoicingCo, code: string): Promise<number> =>
  Number(
    (
      await rows<{ n: string }>(
        `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS n
           FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
          WHERE l.company_id = $1 AND a.code = $2 AND l.customer_id = $3`,
        [c.co.companyId, code, c.p.customer],
      )
    )[0]!.n,
  );

async function prepare(c: InvoicingCo, opts: { inclVat: boolean; on: boolean }): Promise<void> {
  await t.asAdmin((q) => q('UPDATE companies SET prices_include_vat = $2 WHERE id = $1', [c.co.companyId, opts.inclVat]));
  if (opts.on) await ledgerOn(t, c.co.companyId);
}
const openingStock = (c: InvoicingCo, item: string, qty: number, value: number): Promise<unknown> =>
  t.asUser(owner(c), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', $3, $4, 'test', NULL)`, [item, c.cat.warehouse, qty, value]));

beforeAll(async () => {
  t = await createTestDb();
  M = await seedContractsCo(t, 'Atelier M');
  N = await seedInvoicing(t, 'Atelier N');
  L = await seedInvoicing(t, 'Atelier L');
  O = await seedInvoicing(t, 'Atelier O');
  P = await seedInvoicing(t, 'Atelier P', { oldRates: true }); // the advance rate test picks 7 %
  B = await seedCompany(t, 'Atelier B');
  await prepare(M, { inclVat: false, on: true });
  await prepare(N, { inclVat: true, on: true });
  await prepare(L, { inclVat: false, on: true });
  await prepare(O, { inclVat: false, on: false });
  await prepare(P, { inclVat: false, on: true });
  await openingStock(M, M.cat.wood, 100, 500000);
  await openingStock(N, N.chair, 10, 380000);
  await openingStock(O, O.cat.wood, 10, 50000);
});

afterAll(async () => {
  await t.db.close();
});

describe('invoice entry', () => {
  it('goods HT 100000 at 20 % + service HT 50000 at 10 % -> 1 entry in VT with the plan lines, rates and bases', async () => {
    const inv = await post(M, [woodLine(M, 1, 100000), serviceLine(50000, 'Pose', { vat_rate_bp: 1000 })], '2025-02-01');
    const e = await entryOf(M.co.companyId, 'invoice', inv);
    expect(e).not.toBeNull();
    expect(e!.journal).toBe('VT');
    expect(e!.date).toBe('2025-02-01');
    expect(e!.origin).toBe('auto');
    expect(e!.total).toBe('175000');
    expect(texts(e)).toEqual(['Cr 4455 20000', 'Cr 4455 5000', 'Cr 7111 100000', 'Cr 7124 50000', 'Dr 3421 175000'].sort());
    const cust = e!.lines.find((x) => x.txt === 'Dr 3421 175000')!;
    expect(cust.customer).toBe(M.p.customer);
    const v20 = e!.lines.find((x) => x.txt === 'Cr 4455 20000')!;
    expect([v20.rate, v20.base]).toEqual([2000, '100000']);
    const v10 = e!.lines.find((x) => x.txt === 'Cr 4455 5000')!;
    expect([v10.rate, v10.base]).toEqual([1000, '50000']);
    const src = await rows<{ reason: string }>(`SELECT reason FROM ledger_source_events WHERE source_type = 'invoice' AND source_id = $1`, [inv]);
    expect(src).toEqual([{ reason: 'posted' }]);
    await expectClean(M);
  });

  it('historical sale: a line HT 30000 at 0 %: revenue line tagged rate 0, no VAT line; exemption kind: stored on the 0 % line, refused on a 20 % line, locked after posting', async () => {
    const inv = await createInvoice(t, M.as('office'), M.p.customer, [serviceLine(30000, 'Export', { vat_rate_bp: 0 }), serviceLine(10000, 'Pose')], '2025-02-05');
    const [zero, twenty] = await lineIds(inv);
    const opt = await setOption(M.as('office'), 'invoice_line', zero!, 'exemption_kind', 'art91_without_deduction');
    expect(opt.v).toMatch(/^[0-9a-f-]{36}$/);
    const stored = await rows<{ exemption_kind: string }>('SELECT exemption_kind FROM ledger_document_options WHERE id = $1', [opt.v]);
    expect(stored).toEqual([{ exemption_kind: 'art91_without_deduction' }]);
    await expect(setOption(M.as('office'), 'invoice_line', twenty!, 'exemption_kind', 'art91_without_deduction')).rejects.toThrow('invalid_event');
    await approveLegacyInvoiceText(t, M, inv);
    await postLegacyInvoice(t, M.as('office'), inv, M.cat.warehouse);
    const e = await entryOf(M.co.companyId, 'invoice', inv);
    expect(texts(e)).toEqual(['Cr 4455 2000', 'Cr 7124 10000', 'Cr 7124 30000', 'Dr 3421 42000'].sort());
    expect(e!.lines.find((x) => x.txt === 'Cr 7124 30000')!.rate).toBe(0); // 0 % line: revenue tagged rate 0, no VAT line for it
    expect(e!.lines.filter((x) => x.txt.startsWith('Cr 4455')).map((x) => [x.rate, x.base])).toEqual([[2000, '10000']]);
    const snapshot = await rows('SELECT * FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv]);
    expect(snapshot[0]).toMatchObject({ vat_exemption_article: null, vat_exemption_reference: null });
    // Task 13 (0241): a posted line can still be re-tagged until a declared return counted it
    await setOption(M.as('office'), 'invoice_line', zero!, 'exemption_kind', 'out_of_scope');
    expect(await rows('SELECT * FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv])).toEqual(snapshot);
    await expectClean(M);
  });

  it('a price-includes-VAT invoice: the entry uses the stored ht / vat / ttc, no centime differs (chair is a product: 7121)', async () => {
    const inv = await post(N, [chairLine(N, 3, 10000)], '2025-02-03');
    const h = (await rows<{ ht: string; vat: string; ttc: string }>('SELECT ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc FROM invoices WHERE id = $1', [inv]))[0]!;
    expect(h).toEqual({ ht: '25000', vat: '5000', ttc: '30000' });
    const e = await entryOf(N.co.companyId, 'invoice', inv);
    expect(texts(e)).toEqual([`Cr 4455 ${h.vat}`, `Cr 7121 ${h.ht}`, `Dr 3421 ${h.ttc}`].sort());
    await expectClean(N);
  });

  it('an invoice with a project: revenue lines carry the project, the customer line does not', async () => {
    const proj = (
      await rows<{ id: string }>(
        `INSERT INTO projects (company_id, number, year, name, photo_path, created_by) VALUES ($1, 99, 2026, 'Villa Test', 'p.jpg', $2) RETURNING id::text`,
        [M.co.companyId, M.co.userIds.owner],
      )
    )[0]!.id;
    const inv = await post(M, [serviceLine(20000, 'Travaux')], '2025-02-20', proj);
    const e = await entryOf(M.co.companyId, 'invoice', inv);
    expect(e!.lines.find((x) => x.txt.startsWith('Cr 7124'))!.project).toBe(proj);
    expect(e!.lines.find((x) => x.txt.startsWith('Dr 3421'))!.project).toBeNull();
    expect(e!.lines.find((x) => x.txt.startsWith('Cr 4455'))!.project).toBeNull();
    await expectClean(M);
  });
});

describe('credit notes', () => {
  it('reason return (default): the invoice accounts, sides swapped: half the goods line -> Dr 7111 50000, Dr 4455 10000, Cr 3421 60000', async () => {
    const inv = await post(M, [woodLine(M, 2, 50000)], '2025-03-10');
    const [ln] = await lineIds(inv);
    const cn = await createCredit(M, inv, [{ invoice_line_id: ln, qty: 1, return_to: 'stock' }], '2025-03-11');
    await postCredit(M, cn);
    const e = await entryOf(M.co.companyId, 'invoice', cn);
    expect(e!.journal).toBe('VT');
    expect(e!.date).toBe('2025-03-11');
    expect(texts(e)).toEqual(['Cr 3421 60000', 'Dr 4455 10000', 'Dr 7111 50000'].sort());
    await expectClean(M);
  });

  it('reason discount: goods line -> 7119, service line -> 7129, VAT debited; the reason cannot be set after posting', async () => {
    const inv = await post(M, [woodLine(M, 10, 10000), serviceLine(10000, 'Pose', { qty: 5 })], '2025-03-15');
    const [goods, service] = await lineIds(inv);
    const cn = await createCredit(M, inv, [{ invoice_line_id: goods, qty: 1 }, { invoice_line_id: service, qty: 1 }], '2025-03-16');
    await setOption(M.as('office'), 'invoice', cn, 'credit_note_reason', 'discount');
    await postCredit(M, cn);
    const e = await entryOf(M.co.companyId, 'invoice', cn);
    expect(texts(e)).toEqual(['Cr 3421 24000', 'Dr 4455 4000', 'Dr 7119 10000', 'Dr 7129 10000'].sort());
    await expect(setOption(M.as('office'), 'invoice', cn, 'credit_note_reason', 'return')).rejects.toThrow('already_decided');
    await expect(setOption(M.as('office'), 'invoice', inv, 'credit_note_reason', 'discount')).rejects.toThrow('invalid_event');
    await expectClean(M);
  });
});

describe('décompte invoice with holdbacks, and the release of the retenue', () => {
  let inv = '';
  let hbRetenue = '';
  let hbPenalty = '';

  it('L2 VTE-01: saved proof on a real 0% décompte keeps its frozen commercial figures', async () => {
    // runDecompte posts a 2026 invoice. Keep it separate from the shared 2025 sales sequence.
    const company = await seedContractsCo(t, 'Atelier TVA L2');
    await prepare(company, { inclVat: false, on: true });
    const contract = await createContract(t, company, {
      lines: M001_LINES.map((line) => line.price_no ? { ...line, vat_rate_bp: 0 } : line),
    });
    await approveTerms(t, company, contract);
    const prices = await priceLines(t, contract);
    const { id: decompte, invoice } = await runDecompte(t, company, contract, { [prices.l1]: 40 });
    const [zero] = await lineIds(invoice!);
    const figures = () => rows('SELECT frozen_figures FROM decomptes WHERE id = $1', [decompte]);
    const before = await figures();
    await approveAndPostWithExemptions(t, company, invoice!, company.cat.warehouse, '94');
    expect(await figures()).toEqual(before);
    expect(await rows(
      'SELECT vat_exemption_article, ht_centimes::text AS ht, vat_centimes::text AS vat FROM invoice_lines WHERE id = $1', [zero],
    )).toEqual([{ vat_exemption_article: '94', ht: '200000', vat: '0' }]);
    expect(await entryOf(company.co.companyId, 'invoice', invoice!)).toMatchObject({
      journal: 'VT', total: '200000',
    });
    await expectClean(company);
  });

  it('HT 1 000 000 + VAT 200 000 with retenue 70 000, penalty 10 000, advance refund 100 000, retenue à la source 150 000', async () => {
    const K = await createContract(t, M, { number: 'M-LEDGER' });
    await approveTerms(t, M, K);
    const pl = await priceLines(t, K);
    const decompte = (await runDecompte(t, M, K, { [pl.l1]: 400, [pl.l2]: 50 }, { invoice: false })).id;
    inv = await createInvoice(t, M.as('office'), M.p.customer, [serviceLine(1000000, 'Situation')], '2025-06-01');
    await t.asAdmin(async (q) => {
      for (const [kind, amount] of [['retenue_garantie', 70000], ['penalite', 10000], ['avance_remboursement', 100000], ['retenue_source', 150000]] as const) {
        await q(`INSERT INTO invoice_holdbacks (company_id, invoice_id, contract_id, decompte_id, kind, amount_centimes) VALUES ($1, $2, $3, $4, $5, $6)`, [
          M.co.companyId, inv, K, decompte, kind, amount,
        ]);
      }
    });
    await approveInvoiceText(t, M, inv);
    await postInvoice(t, M.as('office'), inv, M.cat.warehouse);
    const e = await entryOf(M.co.companyId, 'invoice', inv);
    expect(e!.total).toBe('1200000');
    expect(texts(e)).toEqual(['Cr 4455 200000', 'Cr 7124 1000000', 'Dr 3421 1120000', 'Dr 3423 70000', 'Dr 6581 10000'].sort());
    expect(e!.lines.find((x) => x.txt === 'Dr 3423 70000')!.customer).toBe(M.p.customer);
    expect(await customerBalance(M, '3421')).toBeGreaterThanOrEqual(1120000);
    hbRetenue = (await rows<{ id: string }>(`SELECT id::text FROM invoice_holdbacks WHERE invoice_id = $1 AND kind = 'retenue_garantie'`, [inv]))[0]!.id;
    hbPenalty = (await rows<{ id: string }>(`SELECT id::text FROM invoice_holdbacks WHERE invoice_id = $1 AND kind = 'penalite'`, [inv]))[0]!.id;
    await expectClean(M);
  });

  it('a locked release date leaves the contractual retention outstanding', async () => {
    await lockPeriodForTest(t, M.co.companyId, 2025, 11);
    await expect(val(M.as('admin'), 'SELECT app.release_holdback_once($1, $2, $3::date)::text AS v',
      [randomUUID(), hbRetenue, '2025-11-10'])).rejects.toThrow('period_locked');
    expect(await rows('SELECT released_on FROM invoice_holdbacks WHERE id = $1', [hbRetenue])).toEqual([{ released_on: null }]);
    expect(await entryOf(M.co.companyId, 'invoice_holdback', hbRetenue, 'release')).toBeNull();
  });

  it('release_holdback_once -> Dr 3421 70000 / Cr 3423 70000; replay = same id; again -> already_decided; penalty -> invalid_event', async () => {
    const ev = randomUUID();
    const rel = (event: string, hb: string, day: string, who: UserCtx = M.as('admin')): Promise<string> =>
      val<string>(who, 'SELECT app.release_holdback_once($1, $2, $3::date)::text AS v', [event, hb, day]);
    const before3423 = await customerBalance(M, '3423');
    const id = await rel(ev, hbRetenue, '2025-09-01');
    expect(await rel(ev, hbRetenue, '2025-09-01')).toBe(id);
    expect(id).toBe(hbRetenue);
    const e = await entryOf(M.co.companyId, 'invoice_holdback', hbRetenue, 'release');
    expect(e!.date).toBe('2025-09-01');
    expect(texts(e)).toEqual(['Cr 3423 70000', 'Dr 3421 70000'].sort());
    expect(await customerBalance(M, '3423')).toBe(before3423 - 70000);
    await expect(rel(randomUUID(), hbRetenue, '2025-09-01')).rejects.toThrow('already_decided');
    await expect(rel(randomUUID(), hbPenalty, '2025-09-01')).rejects.toThrow('invalid_event');
    await expectClean(M);
  });

  it('release date: before the invoice or in the future -> invalid_date; a member without the contracts right -> forbidden_role', async () => {
    const inv2 = await createInvoice(t, M.as('office'), M.p.customer, [serviceLine(100000, 'Situation 2')], '2025-06-10');
    const k = (await rows<{ contract_id: string; decompte_id: string }>('SELECT contract_id::text, decompte_id::text FROM invoice_holdbacks WHERE id = $1', [hbRetenue]))[0]!;
    await t.asAdmin((q) =>
      q(`INSERT INTO invoice_holdbacks (company_id, invoice_id, contract_id, decompte_id, kind, amount_centimes) VALUES ($1, $2, $3, $4, 'retenue_garantie', 7000)`, [M.co.companyId, inv2, k.contract_id, k.decompte_id]),
    );
    await approveInvoiceText(t, M, inv2);
    await postInvoice(t, M.as('office'), inv2, M.cat.warehouse);
    const hb = (await rows<{ id: string }>(`SELECT id::text FROM invoice_holdbacks WHERE invoice_id = $1`, [inv2]))[0]!.id;
    const call = (day: string, who: UserCtx): Promise<string> => val<string>(who, 'SELECT app.release_holdback_once($1, $2, $3::date)::text AS v', [randomUUID(), hb, day]);
    await expect(call('2025-06-09', M.as('admin'))).rejects.toThrow('invalid_date');
    await expect(call('2999-01-01', M.as('admin'))).rejects.toThrow('invalid_date');
    await expect(call('2025-07-01', M.as('checker'))).rejects.toThrow('forbidden_role');
    await expectClean(M);
  });
});

describe('customer opening balance', () => {
  it('80000 on the books start day -> journal AN, origin opening: Dr 3421 / Cr 8900; sales rows untouched', async () => {
    const inv = await val<string>(M.as('office'), `SELECT app.set_customer_opening_balance($1, 80000, '2025-01-01')::text AS v`, [M.p.customer]);
    const e = await entryOf(M.co.companyId, 'invoice', inv);
    expect(e!.journal).toBe('AN');
    expect(e!.origin).toBe('opening');
    expect(texts(e)).toEqual(['Cr 8900 80000', 'Dr 3421 80000'].sort());
    expect(e!.lines.find((x) => x.txt === 'Dr 3421 80000')!.customer).toBe(M.p.customer);
    await expectClean(M);
  });
});

describe('guards', () => {
  it('an invoice dated in a locked month -> period_locked, the invoice stays a draft, nothing written', async () => {
    await lockPeriodForTest(t, L.co.companyId, 2025, 3);
    const inv = await createInvoice(t, L.as('office'), L.p.customer, [serviceLine(10000)], '2025-03-15');
    await approveInvoiceText(t, L, inv);
    await expect(postInvoice(t, L.as('office'), inv, L.cat.warehouse)).rejects.toThrow('period_locked');
    expect((await rows<{ status: string }>('SELECT status::text FROM invoices WHERE id = $1', [inv]))[0]!.status).toBe('draft');
    expect(await countEntries(L.co.companyId)).toBe(0);
    expect(await countEvents(L.co.companyId)).toBe(0);
  });

  it('ledger off: posting works, 0 entries, 0 source-event rows', async () => {
    const inv = await post(O, [woodLine(O, 1, 20000)], '2025-02-01');
    expect((await rows<{ status: string }>('SELECT status::text FROM invoices WHERE id = $1', [inv]))[0]!.status).toBe('posted');
    expect(await countEntries(O.co.companyId)).toBe(0);
    expect(await countEvents(O.co.companyId)).toBe(0);
    expect(await salesChecks(owner(O))).toEqual([]);
  });

  it('posting twice -> already_decided, still 1 entry; a cancelled draft -> 0 entries', async () => {
    const before = await countEntries(M.co.companyId);
    const inv = await post(M, [serviceLine(10000, 'Once')], '2025-07-01');
    await expect(postInvoice(t, M.as('office'), inv, M.cat.warehouse)).rejects.toThrow('already_decided');
    expect(await countEntries(M.co.companyId)).toBe(before + 1);
    const draft = await createInvoice(t, M.as('office'), M.p.customer, [serviceLine(10000, 'Draft')], '2025-07-02');
    await t.asUser(M.as('office'), (q) => q('SELECT app.cancel_draft_invoice($1)', [draft]));
    expect(await entryOf(M.co.companyId, 'invoice', draft)).toBeNull();
    expect(await countEntries(M.co.companyId)).toBe(before + 1);
    await expectClean(M);
  });

  it('a customer payment now posts (Task 6): the receivables check stays at 0 with a transfer of 5000 in the books', async () => {
    await post(N, [serviceLine(40000, 'Check')], '2025-08-01');
    const pay = await val<string>(N.as('office'), `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, 5000, '2025-08-02'::date, '{}'::jsonb, NULL, '[]'::jsonb, NULL, NULL)::text AS v`, [N.p.customer]);
    expect(pay).toMatch(/^[0-9a-f-]{36}$/);
    const r = await salesChecks(owner(N));
    expect(r.find((x) => x.code === 'receivables')!.diff).toBe('0'); // Dr 5141 / Cr 3421 written by 0235
    await expectLedgerClean(t, owner(N));
  });
});

describe('document options on a payment (advance rate)', () => {
  it('an active company rate is stored; an unknown rate -> invalid_rate; a supplier payment or an invoice id -> invalid_event / not_found; forbidden without a right', async () => {
    const pay = await val<string>(P.as('office'), `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, 100000, '2025-02-02'::date, '{}'::jsonb, NULL, '[]'::jsonb, NULL, NULL)::text AS v`, [P.p.customer]);
    const o = await setOption(P.as('office'), 'payment', pay, 'advance_vat_rate_bp', '1000');
    const again = await setOption(P.as('office'), 'payment', pay, 'advance_vat_rate_bp', '700');
    expect(again.v).toBe(o.v);
    expect(await rows('SELECT advance_vat_rate_bp FROM ledger_document_options WHERE id = $1', [o.v])).toEqual([{ advance_vat_rate_bp: 700 }]);
    await expect(setOption(P.as('office'), 'payment', pay, 'advance_vat_rate_bp', '1234')).rejects.toThrow('invalid_rate');
    await expect(setOption(P.as('office'), 'payment', randomUUID(), 'advance_vat_rate_bp', '1000')).rejects.toThrow('not_found');
    await expect(setOption(P.as('office'), 'payment', pay, 'credit_note_reason', 'return')).rejects.toThrow('invalid_event');
    await expect(setOption(P.as('checker'), 'payment', pay, 'advance_vat_rate_bp', '1000')).rejects.toThrow('forbidden_role');
  });

  it('the rate is frozen once the payment is bounced / cancelled, ; a ledger row naming it does not lock it', async () => {
    const mk = (amount: number): Promise<string> =>
      val<string>(P.as('office'), `SELECT app.record_customer_payment($1, 'cheque'::app.payment_method, $2, '2025-02-03'::date, '{"number":"CH-1","bank_name":"Banque Test"}'::jsonb, NULL, '[]'::jsonb, NULL, NULL)::text AS v`, [P.p.customer, amount]);
    const setStatus = (id: string, status: string): Promise<unknown> =>
      t.asUser(P.as('office'), (q) => q('SELECT app.set_payment_status($1, $2::app.payment_status, $3::date)', [id, status, '2025-02-04']));
    const cancelled = await mk(1000);
    await setStatus(cancelled, 'cancelled');
    await expect(setOption(P.as('office'), 'payment', cancelled, 'advance_vat_rate_bp', '1000')).rejects.toThrow('invalid_transition');
    const bounced = await mk(2000);
    await setStatus(bounced, 'bounced');
    await expect(setOption(P.as('office'), 'payment', bounced, 'advance_vat_rate_bp', '1000')).rejects.toThrow('invalid_transition');
    const posted = await mk(3000);
    await setOption(P.as('office'), 'payment', posted, 'advance_vat_rate_bp', '1000');
    // a source-event row written through the ledger's own helper (the path Task 6 will use)
    await t.asAdmin((q) => q(`SELECT app._ledger_skip($1, 'payment_status', $2, 'status:1', 'test')`, [P.co.companyId, posted]));
    await setOption(P.as('office'), 'payment', posted, 'advance_vat_rate_bp', '700'); // ledger rows do not lock the rate (verdict F1)
  });
});

describe('rights and companies', () => {
  it('office sees no row of the new table; B never sees A rows; a call with a document of another company -> not_found', async () => {
    expect(await t.asUser(M.as('office'), (q) => q('SELECT 1 FROM ledger_document_options'))).toEqual([]);
    const bOwner: UserCtx = { userId: B.userIds.owner, companyId: B.companyId };
    expect(await t.asUser(bOwner, (q) => q('SELECT 1 FROM ledger_document_options'))).toEqual([]);
    const inv = await createInvoice(t, N.as('office'), N.p.customer, [serviceLine(1000, 'x', { vat_rate_bp: 0 })], '2025-09-01');
    const [lnId] = await lineIds(inv);
    await expect(setOption(bOwner, 'invoice_line', lnId!, 'exemption_kind', 'out_of_scope')).rejects.toThrow('not_found');
    await expect(salesChecks(bOwner)).resolves.toEqual([]);
  });

  it('the internal builders and posters are not granted to app_user', async () => {
    await expect(t.asUser(M.as('owner'), (q) => q('SELECT app._ledger_from_invoice($1)', [randomUUID()]))).rejects.toThrow();
    await expect(t.asUser(M.as('owner'), (q) => q('SELECT app._ledger_lines_invoice($1)', [randomUUID()]))).rejects.toThrow();
    await expect(t.asUser(M.as('owner'), (q) => q('SELECT app._ledger_from_holdback_release($1)', [randomUUID()]))).rejects.toThrow();
  });
});
