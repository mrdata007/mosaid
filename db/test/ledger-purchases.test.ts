// Ledger Task 5 (0234): supplier bills, supplier credit notes, supplier openings and expenses post to the ledger.
// Plan: docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md (Task 5 + D4 purchases / expenses rows). Made-up amounts,
// fixed past dates. Every case ends with the purchase checks (app._ledger_checks_purchases, tested directly: the lead
// unions it into ledger_checks later) and expectLedgerClean.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, type Role, type SeededCatalog, type SeededCompany, type SeededPartners } from '../src/seed.js';
import { createTestDb, expectLedgerClean, ledgerOn, lockPeriodForTest, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';
import { mapFixtureExpenseCategory } from './fixtures/ledger-expense.js';
import { useSeedCostBasis } from '../src/seed.js';

// S4: new companies are 'ht' (0727). This suite models an outside-VAT company, stock valued TTC: its pinned
// numbers include the VAT, so it seeds 'ttc' explicitly (the HT behaviour is in cost-basis-default.test.ts).
useSeedCostBasis('ttc');

let t: TestDb;

interface Co {
  co: SeededCompany;
  cat: SeededCatalog;
  p: SeededPartners;
  as: (role: Role) => UserCtx;
  register: string;
  category: string;
}

async function rows<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
  return t.asAdmin((q) => q<T>(sql, params));
}
async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const r = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return r[0]!.v;
}
interface Line {
  txt: string;
  supplier: string | null;
  project: string | null;
  rate: number | null;
  base: string | null;
  cash: string | null;
}
interface Entry {
  journal: string;
  date: string;
  docDate: string;
  origin: string;
  total: string;
  lines: Line[];
}
async function entryOf(company: string, sourceType: string, sourceId: string, event = 'confirm'): Promise<Entry | null> {
  const e = await rows<{ id: string; journal: string; date: string; doc: string; origin: string; total: string }>(
    `SELECT e.id::text, j.code AS journal, e.entry_date::text AS date, e.doc_date::text AS doc, e.origin, e.total_centimes::text AS total
       FROM ledger_entries e JOIN ledger_journals j ON j.id = e.journal_id
      WHERE e.company_id = $1 AND e.source_type = $2 AND e.source_id = $3 AND e.source_event = $4`,
    [company, sourceType, sourceId, event],
  );
  if (e.length === 0) return null;
  const l = await rows<{ dr: string; cr: string; code: string; supplier: string | null; project: string | null; rate: number | null; base: string | null; cash: string | null }>(
    `SELECT l.debit_centimes::text AS dr, l.credit_centimes::text AS cr, a.code, l.supplier_id::text AS supplier, l.project_id::text AS project,
            l.vat_rate_bp AS rate, l.vat_base_centimes::text AS base, l.cash_register_id::text AS cash
       FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.line_no`,
    [e[0]!.id],
  );
  return {
    journal: e[0]!.journal,
    date: e[0]!.date,
    docDate: e[0]!.doc,
    origin: e[0]!.origin,
    total: e[0]!.total,
    lines: l.map((x) => ({ txt: Number(x.dr) > 0 ? `Dr ${x.code} ${x.dr}` : `Cr ${x.code} ${x.cr}`, supplier: x.supplier, project: x.project, rate: x.rate, base: x.base, cash: x.cash })),
  };
}
const texts = (e: Entry | null): string[] => (e ? e.lines.map((x) => x.txt).sort() : []);
// Bills and expenses only: since Task 6 (0235) the cash box opening and the payments post too.
const countEntries = async (company: string): Promise<number> =>
  Number(
    (await rows<{ n: string }>(`SELECT count(*)::text AS n FROM ledger_entries WHERE company_id = $1 AND source_type IN ('supplier_invoice', 'expense')`, [company]))[0]!.n,
  );
const countEvents = async (company: string): Promise<number> =>
  Number(
    (await rows<{ n: string }>(`SELECT count(*)::text AS n FROM ledger_source_events WHERE company_id = $1 AND source_type IN ('supplier_invoice', 'expense')`, [company]))[0]!.n,
  );

interface CheckRow {
  code: string;
  expected: string;
  actual: string;
  diff: string;
  blocking: boolean;
}
const purchaseChecks = (c: UserCtx, asOf: string | null = null): Promise<CheckRow[]> =>
  t.asUser(c, (q) =>
    q<CheckRow>(
      'SELECT code, expected_centimes::text AS expected, actual_centimes::text AS actual, diff_centimes::text AS diff, blocking FROM app._ledger_checks_purchases($1::date)',
      [asOf],
    ),
  );
async function expectClean(c: Co): Promise<void> {
  const r = await purchaseChecks(c.as('owner'));
  expect(r.length).toBeGreaterThan(0);
  expect(r.filter((x) => x.diff !== '0')).toEqual([]);
  await expectLedgerClean(t, c.as('owner'));
}

let n = 0;
/** A company with catalog, partners, a cash box, an expense category and the ledger on. */
async function fresh(opts: { basis?: 'ht' | 'ttc'; on?: boolean } = {}): Promise<Co> {
  n += 1;
  const co = await seedCompany(t, `Atelier P${n}`);
  const cat = await seedCatalog(t, co.companyId);
  const p = await seedPartners(t, co);
  const as = (role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
  if ((opts.basis ?? 'ht') === 'ht') await t.asUser(as('owner'), (q) => q(`SELECT app.set_company_cost_basis('ht')`));
  // The seeded supplier has an ICE only; the tax rule wants its IF too.
  await rows(`UPDATE suppliers SET tax_id = '12345678' WHERE id = $1`, [p.supplier]);
  const register = await val<string>(as('admin'), `SELECT app.create_cash_register('Caisse')::text AS v`);
  const category = (
    await rows<{ id: string }>(`INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, 'Téléphone', 'icons/phone.svg') RETURNING id::text AS id`, [co.companyId])
  )[0]!.id;
  // With the ledger on, the box is opened after go-live: an opening before the start has no carry-in yet (Task 8) and would
  // show as a cash box difference.
  if (opts.on !== false) await ledgerOn(t, co.companyId);
  await t.asUser(as('admin'), (q) => q(`SELECT app.post_cash_movement($1, 'opening', 1000000, '2025-01-05')`, [register]));
  return { co, cat, p, as, register, category };
}

const propose = (c: Co, header: object, lines: object[], kind = 'invoice'): Promise<string> =>
  val<string>(c.as('achats'), `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, $4::app.payable_kind)::text AS v`, [
    randomUUID(),
    JSON.stringify(header),
    JSON.stringify(lines),
    kind,
  ]);
const confirmBill = (c: Co, id: string): Promise<number> => val<number>(c.as('achats'), 'SELECT app.confirm_supplier_invoice($1) AS v', [id]);
let refNo = 0;
const header = (c: Co, total: number, vat: number, date = '2025-03-10', extra: object = {}): object => ({
  supplier_id: c.p.supplier,
  supplier_ref: `F-${(refNo += 1)}`,
  invoice_date: date,
  total_centimes: total,
  vat_centimes: vat,
  ...extra,
});
const goodsLine = (c: Co, total: number, vat: number): object => ({ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 10, line_total_centimes: total, vat_centimes: vat, vat_rate_bp: 2000 });
const freeLine = (total: number, vat: number, extra: object = {}): object => ({ description: 'Sous-traitance', line_total_centimes: total, vat_centimes: vat, vat_rate_bp: 2000, ...extra });
const bill = async (c: Co, total: number, vat: number, lines: object[], date = '2025-03-10', kind = 'invoice', extra: object = {}): Promise<string> => {
  const id = await propose(c, header(c, total, vat, date, extra), lines, kind);
  await confirmBill(c, id);
  return id;
};
const lineIds = async (id: string): Promise<string[]> =>
  (await rows<{ id: string }>('SELECT id::text FROM supplier_invoice_lines WHERE supplier_invoice_id = $1 ORDER BY position', [id])).map((r) => r.id);
const accountId = async (c: Co, code: string): Promise<string> =>
  (await rows<{ id: string }>('SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = $2', [c.co.companyId, code]))[0]!.id;
const addAccount = (c: Co, code: string, name: string): Promise<string> =>
  val<string>(c.as('owner'), `SELECT app.save_ledger_account(NULL, $1::jsonb)::text AS v`, [JSON.stringify({ code, name })]);
const saveRule = (c: Co, key: string, scope: [string, string] | [null, null], account: string, deductible = true): Promise<unknown> =>
  t.asUser(c.as('owner'), (q) => q('SELECT app.save_ledger_rule($1, $2, $3::uuid, NULL, $4::uuid, $5)', [key, scope[0], scope[1], account, deductible]));
const setLineAccount = (c: UserCtx, line: string, account: string, deductible: boolean, ev = randomUUID()): Promise<{ v: string }> =>
  t.asUser(c, (q) => q<{ v: string }>('SELECT app.set_bill_line_account_once($1, $2, $3, $4)::text AS v', [ev, line, account, deductible])).then((r) => r[0]!);
const setOption = (c: UserCtx, target: string, id: string, option: string, value: string, ev = randomUUID()): Promise<{ v: string }> =>
  t.asUser(c, (q) => q<{ v: string }>('SELECT app.set_ledger_document_option_once($1, $2, $3, $4, $5)::text AS v', [ev, target, id, option, value])).then((r) => r[0]!);

const expenseFields = (c: Co, extra: object = {}): object => ({
  total_centimes: 24000,
  vat_centimes: 4000,
  vat_rate_bp: 2000,
  expense_date: '2025-03-12',
  paid_from: 'cash',
  cash_register_id: c.register,
  category_id: c.category,
  supplier_id: c.p.supplier,
  ...extra,
});
const proposeExpense = (c: Co): Promise<string> =>
  val<string>(c.as('driver'), 'SELECT app.propose_expense($1, $2, NULL, $3::jsonb)::text AS v', [randomUUID(), 'test/ticket.jpg', '{}']);
const confirmExpense = async (c: Co, fields: object): Promise<string> => {
  const id = await proposeExpense(c);
  await t.asUser(c.as('admin'), (q) => q('SELECT app.confirm_expense($1, $2::jsonb)', [id, JSON.stringify(fields)]));
  return id;
};

let A: Co; // basis ht, ledger on
let T: Co; // basis ttc, ledger on
let O: Co; // ledger off
let X: Co; // another company (isolation)

beforeAll(async () => {
  t = await createTestDb();
  A = await fresh();
  T = await fresh({ basis: 'ttc' });
  O = await fresh({ on: false });
  X = await fresh();
});
afterAll(async () => {
  await t.db.close();
});

describe('supplier bills, basis ht', () => {
  it('goods bill: Dr purchases HT, Dr recoverable VAT, Cr suppliers TTC (supplier set)', async () => {
    const id = await bill(A, 120000, 20000, [goodsLine(A, 120000, 20000)]);
    const e = await entryOf(A.co.companyId, 'supplier_invoice', id);
    expect(e).toMatchObject({ journal: 'AC', date: '2025-03-10', docDate: '2025-03-10', origin: 'auto', total: '120000' });
    expect(texts(e)).toEqual(['Cr 4411 120000', 'Dr 34552 20000', 'Dr 6111 100000']);
    expect(e!.lines.find((l) => l.txt.startsWith('Cr 4411'))!.supplier).toBe(A.p.supplier);
    expect(e!.lines.find((l) => l.txt.startsWith('Dr 34552'))).toMatchObject({ rate: 2000, base: '100000' });
    await expectClean(A);
  });

  it('line without item on a project: Dr 6126 with the project, Dr 34552', async () => {
    const project = await val<string>(A.as('owner'), `SELECT app.create_project('Cuisine', 'test/c.jpg')::text AS v`);
    const id = await bill(A, 6000, 1000, [freeLine(6000, 1000, { project_id: project })]);
    const e = await entryOf(A.co.companyId, 'supplier_invoice', id);
    expect(texts(e)).toEqual(['Cr 4411 6000', 'Dr 34552 1000', 'Dr 6126 5000']);
    expect(e!.lines.find((l) => l.txt.startsWith('Dr 6126'))!.project).toBe(project);
    await expectClean(A);
  });

  it('line account chosen for the line (rent 6131); a supplier rule applies when no line account is set', async () => {
    const id = await bill(A, 12000, 2000, [freeLine(12000, 2000)]);
    expect(texts(await entryOf(A.co.companyId, 'supplier_invoice', id))).toEqual(['Cr 4411 12000', 'Dr 34552 2000', 'Dr 6126 10000']);

    // the line account must be chosen before confirmation
    const draft = await propose(A, header(A, 12000, 2000), [freeLine(12000, 2000)]);
    const [line] = await lineIds(draft);
    await setLineAccount(A.as('achats'), line!, await accountId(A, '6131'), true);
    await confirmBill(A, draft);
    expect(texts(await entryOf(A.co.companyId, 'supplier_invoice', draft))).toEqual(['Cr 4411 12000', 'Dr 34552 2000', 'Dr 6131 10000']);

    // a supplier rule (no line account)
    const S = await fresh();
    await saveRule(S, 'purchase_no_item', ['supplier', S.p.supplier], await accountId(S, '6136'));
    const id2 = await bill(S, 12000, 2000, [freeLine(12000, 2000)]);
    expect(texts(await entryOf(S.co.companyId, 'supplier_invoice', id2))).toEqual(['Cr 4411 12000', 'Dr 34552 2000', 'Dr 6136 10000']);
    await expectClean(A);
    await expectClean(S);
  });

  it('equipment: chosen class 2 account takes the VAT on 34551', async () => {
    const draft = await propose(A, header(A, 240000, 40000), [freeLine(240000, 40000)]);
    const [line] = await lineIds(draft);
    await setLineAccount(A.as('achats'), line!, await accountId(A, '2355'), true);
    await confirmBill(A, draft);
    expect(texts(await entryOf(A.co.companyId, 'supplier_invoice', draft))).toEqual(['Cr 4411 240000', 'Dr 2355 200000', 'Dr 34551 40000']);
    await expectClean(A);
  });

  it('not deductible: the VAT stays in the line account, no VAT line', async () => {
    const draft = await propose(A, header(A, 12000, 2000), [freeLine(12000, 2000)]);
    const [line] = await lineIds(draft);
    await setLineAccount(A.as('achats'), line!, await accountId(A, '6131'), false);
    await confirmBill(A, draft);
    expect(texts(await entryOf(A.co.companyId, 'supplier_invoice', draft))).toEqual(['Cr 4411 12000', 'Dr 6131 12000']);
    await expectClean(A);
  });

  it('two lines, two rates: one VAT line per rate with its base', async () => {
    const id = await bill(A, 175000, 25000, [goodsLine(A, 120000, 20000), freeLine(55000, 5000, { vat_rate_bp: 1000 })]);
    const e = await entryOf(A.co.companyId, 'supplier_invoice', id);
    expect(texts(e)).toEqual(['Cr 4411 175000', 'Dr 34552 20000', 'Dr 34552 5000', 'Dr 6111 100000', 'Dr 6126 50000']);
    expect(e!.lines.filter((l) => l.txt.startsWith('Dr 34552')).map((l) => [l.rate, l.base]).sort()).toEqual([
      [1000, '50000'],
      [2000, '100000'],
    ]);
    await expectClean(A);
  });
});

describe('supplier bills, basis ttc', () => {
  it('the account takes the TTC, no VAT line', async () => {
    const id = await bill(T, 120000, 20000, [goodsLine(T, 120000, 20000)]);
    const e = await entryOf(T.co.companyId, 'supplier_invoice', id);
    expect(texts(e)).toEqual(['Cr 4411 120000', 'Dr 6111 120000']);
    await expectClean(T);
  });
});

describe('supplier credit notes and openings', () => {
  it('reason return (default): the bill\'s accounts, sides swapped', async () => {
    const id = await bill(A, 1200, 200, [freeLine(1200, 200)], '2025-03-11', 'credit_note');
    const e = await entryOf(A.co.companyId, 'supplier_invoice', id);
    expect(e).toMatchObject({ journal: 'AC' });
    expect(texts(e)).toEqual(['Cr 34552 200', 'Cr 6126 1000', 'Dr 4411 1200']);
    expect(e!.lines.find((l) => l.txt.startsWith('Dr 4411'))!.supplier).toBe(A.p.supplier);
    await expectClean(A);
  });

  it('routes each discount by the original posted charge or asset account, with exact VAT credits', async () => {
    const E = await fresh();
    const goods = goodsLine(E, 12000, 2000);
    const charge = (description: string) => freeLine(12000, 2000, { description });
    const original = await propose(E, header(E, 60000, 10000), [
      goods, charge('Matières'), charge('Loyer'), charge('Transport'), charge('Installation'),
    ]);
    const [, , rent, transport, asset] = await lineIds(original);
    await setLineAccount(E.as('owner'), rent!, await accountId(E, '6131'), true);
    await setLineAccount(E.as('owner'), transport!, await accountId(E, '6142'), true);
    await setLineAccount(E.as('owner'), asset!, await accountId(E, '2355'), true);
    await confirmBill(E, original);
    const originalPosting = await entryOf(E.co.companyId, 'supplier_invoice', original);
    const stock = () => rows(`SELECT total_qty_base::text AS qty, total_value_centimes::text AS value
                                FROM item_costs WHERE company_id = $1 AND item_id = $2`, [E.co.companyId, E.cat.wood]);
    const stockBefore = await stock();
    const physical = await propose(E, header(E, 1200, 200, '2025-03-12', { corrects_id: original }), [
      { ...goodsLine(E, 1200, 200), return_qty: 1 },
    ], 'credit_note');
    await setOption(E.as('achats'), 'supplier_invoice', physical, 'credit_note_reason', 'discount');
    await expect(confirmBill(E, physical)).rejects.toThrow('supplier_discount_stock_return');
    expect(await stock()).toEqual(stockBefore);
    expect(await entryOf(E.co.companyId, 'supplier_invoice', physical)).toBeNull();
    expect(await rows('SELECT id FROM stock_movements WHERE source_id = $1', [(await lineIds(physical))[0]])).toEqual([]);

    // A later supplier rule edit must not change how the already-posted invoice is credited.
    await saveRule(E, 'purchase_no_item', ['supplier', E.p.supplier], await accountId(E, '6142'));
    const discount = (description: string) => freeLine(1200, 200, { description });
    const cn = await propose(E, header(E, 6000, 1000, '2025-03-12', { corrects_id: original }), [
      { ...goodsLine(E, 1200, 200), qty: 1 },
      discount('Matières'), discount('Loyer'), discount('Transport'), discount('Installation'),
    ], 'credit_note');
    await setOption(E.as('achats'), 'supplier_invoice', cn, 'credit_note_reason', 'discount');
    await confirmBill(E, cn);
    const credited = await entryOf(E.co.companyId, 'supplier_invoice', cn);
    expect(credited).toMatchObject({ journal: 'AC', total: '6000' });
    expect(texts(credited)).toEqual([
      'Cr 34551 200', 'Cr 34552 800', 'Cr 2355 1000',
      'Cr 6119 1000', 'Cr 6129 1000', 'Cr 6149 2000', 'Dr 4411 6000',
    ].sort());
    expect(await entryOf(E.co.companyId, 'supplier_invoice', original)).toEqual(originalPosting);
    expect(await stock()).toEqual(stockBefore);
    await expect(setOption(E.as('achats'), 'supplier_invoice', cn, 'credit_note_reason', 'return')).rejects.toThrow('already_decided');
    await expectClean(E);
  });

  it('refuses off-invoice discounts without an original bill and writes no posting', async () => {
    const E = await fresh();
    const cn = await propose(E, header(E, 1200, 200), [freeLine(1200, 200)], 'credit_note');
    await setOption(E.as('achats'), 'supplier_invoice', cn, 'credit_note_reason', 'discount');
    await expect(confirmBill(E, cn)).rejects.toThrow('supplier_discount_original_required');
    expect(await entryOf(E.co.companyId, 'supplier_invoice', cn)).toBeNull();
    expect(await rows('SELECT status FROM supplier_invoices WHERE id = $1', [cn])).toEqual([{ status: 'proposed' }]);
    await expectClean(E);
  });

  it('validates a draft discount while off and replays its posted asset provenance on activation', async () => {
    const E = await fresh({ on: false });
    const original = await propose(E, header(E, 24000, 4000, '2025-03-13'), [
      freeLine(12000, 2000), freeLine(12000, 2000),
    ]);
    const [charge, asset] = await lineIds(original);
    await setLineAccount(E.as('owner'), charge!, await accountId(E, '6142'), true);
    await setLineAccount(E.as('owner'), asset!, await accountId(E, '2355'), true);
    await confirmBill(E, original);
    const cn = await propose(E, header(E, 1200, 200, '2025-03-12'), [freeLine(1200, 200)], 'credit_note');
    await setOption(E.as('achats'), 'supplier_invoice', cn, 'credit_note_reason', 'discount');
    await expect(confirmBill(E, cn)).rejects.toThrow('supplier_discount_original_required');
    await t.asUser(E.as('achats'), (q) => q('SELECT app.update_supplier_invoice($1, $2, NULL)', [cn, JSON.stringify({ corrects_id: original })]));
    await expect(confirmBill(E, cn)).rejects.toThrow('supplier_return_link_required');
    const [line] = await lineIds(cn);
    await t.asUser(E.as('achats'), (q) => q('SELECT app.update_supplier_invoice($1, NULL, NULL, $2)', [
      cn, JSON.stringify([{ line_id: line, original_line_id: asset }]),
    ]));
    await confirmBill(E, cn);
    expect(await countEntries(E.co.companyId)).toBe(0);

    await val(E.as('owner'), "SELECT app.ledger_activate('2025-01-01', true, false) AS v");
    const ordering = await rows<{ id: string }>(`SELECT source_id::text AS id FROM ledger_entries
       WHERE company_id = $1 AND source_type = 'supplier_invoice' ORDER BY seq`, [E.co.companyId]);
    expect(ordering).toEqual([{ id: original }, { id: cn }]);
    expect(texts(await entryOf(E.co.companyId, 'supplier_invoice', cn))).toEqual(['Cr 2355 1000', 'Cr 34551 200', 'Dr 4411 1200']);
    await expectClean(E);
  });

  it('routes stock-item discounts from replay postings even on equal or earlier document dates', async () => {
    const E = await fresh({ on: false });
    await t.asUser(E.as('owner'), (q) => q("SELECT app.set_item_ledger_nature_once($1, $2, 'raw_material')", [randomUUID(), E.cat.screw]));
    const goods = goodsLine(E, 12000, 2000);
    const raw = { ...goods, item_id: E.cat.screw };
    const original = await bill(E, 24000, 4000, [goods, raw], '2025-03-15');
    const source = () => rows(`SELECT to_jsonb(s) AS header,
      (SELECT jsonb_agg(to_jsonb(l) ORDER BY position) FROM supplier_invoice_lines l WHERE l.supplier_invoice_id = s.id) AS lines
      FROM supplier_invoices s WHERE id = $1`, [original]);
    const stock = () => rows(`SELECT item_id, total_qty_base::text AS qty, total_value_centimes::text AS value,
                              total_value_centimes / total_qty_base AS cmup FROM item_costs
                             WHERE company_id = $1 ORDER BY item_id`, [E.co.companyId]);
    const before = await source();
    const stockBefore = await stock();
    const credit = async (line: typeof goods, date: string) => {
      const id = await propose(E, header(E, 1200, 200, date, { corrects_id: original }),
        [{ ...line, qty: 1, line_total_centimes: 1200, vat_centimes: 200 }], 'credit_note');
      await setOption(E.as('achats'), 'supplier_invoice', id, 'credit_note_reason', 'discount');
      await confirmBill(E, id);
      return id;
    };
    const early = await credit(goods, '2025-03-14');
    const sameDay = await credit(raw, '2025-03-15');
    const afterCutoff = await credit(goods, '2025-04-02');
    await expect(val(E.as('owner'), "SELECT app.ledger_activate('2025-04-01', true, true) AS v"))
      .rejects.toMatchObject({ message: 'supplier_discount_activation_blocked', detail: afterCutoff + ' supplier_return_posting_unavailable' });
    expect(await stock()).toEqual(stockBefore);
    const activate = (dry: boolean) => val<{ ok: boolean }>(E.as('owner'), "SELECT app.ledger_activate('2025-01-01', true, $1) AS v", [dry]);
    expect((await activate(true)).ok).toBe(true);
    expect(await countEntries(E.co.companyId)).toBe(0);
    expect((await activate(false)).ok).toBe(true);
    const ordering = await rows<{ id: string }>('SELECT source_id::text AS id FROM ledger_entries WHERE company_id = $1 AND source_type = $2 ORDER BY seq',
      [E.co.companyId, 'supplier_invoice']);
    expect(ordering[0]).toEqual({ id: original });
    expect(texts(await entryOf(E.co.companyId, 'supplier_invoice', early))).toEqual(['Cr 34552 200', 'Cr 6119 1000', 'Dr 4411 1200']);
    expect(texts(await entryOf(E.co.companyId, 'supplier_invoice', sameDay))).toEqual(['Cr 34552 200', 'Cr 6129 1000', 'Dr 4411 1200']);
    expect(await source()).toEqual(before);
    expect(await stock()).toEqual(stockBefore);
    await expectClean(E);
  });

  it('preflight identifies a grandfathered discount that has no original invoice', async () => {
    const E = await fresh({ on: false });
    const cn = await bill(E, 1200, 200, [freeLine(1200, 200)], '2025-03-12', 'credit_note');
    // Fixture for a discount confirmed before 0320. The business API still forbids this mutation.
    await rows(`INSERT INTO ledger_document_options (company_id, target_type, target_id, credit_note_reason)
                VALUES ($1, 'supplier_invoice', $2, 'discount')`, [E.co.companyId, cn]);
    await expect(val(E.as('owner'), "SELECT app.ledger_activate('2025-01-01', true, true) AS v"))
      .rejects.toMatchObject({ message: 'supplier_discount_activation_blocked', detail: cn + ' supplier_discount_original_required' });
    expect(await rows('SELECT status FROM supplier_invoices WHERE id = $1', [cn])).toEqual([{ status: 'confirmed' }]);
    expect(await rows('SELECT live FROM ledger_settings WHERE company_id = $1', [E.co.companyId])).toEqual([{ live: false }]);
    expect(await countEntries(E.co.companyId)).toBe(0);

    const activateLater = (dry: boolean) => val<{ ok: boolean }>(E.as('owner'), "SELECT app.ledger_activate('2025-04-01', true, $1) AS v", [dry]);
    expect((await activateLater(true)).ok).toBe(true);
    expect((await activateLater(false)).ok).toBe(true);
    expect(await rows("SELECT reason FROM ledger_source_events WHERE source_id = $1 AND source_type = 'supplier_invoice'", [cn]))
      .toEqual([{ reason: 'before_start' }]);
    expect(await entryOf(E.co.companyId, 'supplier_invoice', cn)).toBeNull();
    await expectClean(E);
  });

  it('the reason: only on a supplier credit note, return | discount, and with a right', async () => {
    const inv = await propose(A, header(A, 1200, 200), [freeLine(1200, 200)]);
    await expect(setOption(A.as('achats'), 'supplier_invoice', inv, 'credit_note_reason', 'discount')).rejects.toThrow('invalid_event');
    const cn = await propose(A, header(A, 1200, 200), [freeLine(1200, 200)], 'credit_note');
    await expect(setOption(A.as('achats'), 'supplier_invoice', cn, 'credit_note_reason', 'rebate')).rejects.toThrow('invalid_event');
    await expect(setOption(A.as('office'), 'supplier_invoice', cn, 'credit_note_reason', 'discount')).rejects.toThrow(/forbidden|permission/);
    await expect(setOption(X.as('achats'), 'supplier_invoice', cn, 'credit_note_reason', 'discount')).rejects.toThrow('not_found');
    const ev = randomUUID();
    const first = await setOption(A.as('achats'), 'supplier_invoice', cn, 'credit_note_reason', 'discount', ev);
    expect((await setOption(A.as('achats'), 'supplier_invoice', cn, 'credit_note_reason', 'discount', ev)).v).toBe(first.v);
  });

  it('supplier opening balance (inserted already confirmed): journal AN, Dr 8900 / Cr 4411', async () => {
    const id = await val<string>(A.as('admin'), `SELECT app.set_supplier_opening_balance($1, 45000, '2025-02-20')::text AS v`, [A.p.supplier]);
    const e = await entryOf(A.co.companyId, 'supplier_invoice', id);
    expect(e).toMatchObject({ journal: 'AN', origin: 'opening', total: '45000' });
    expect(texts(e)).toEqual(['Cr 4411 45000', 'Dr 8900 45000']);
    expect(e!.lines.find((l) => l.txt.startsWith('Cr 4411'))!.supplier).toBe(A.p.supplier);
    await expectClean(A);
  });
});

describe('locked month, off, rejected', () => {
  it('supplier opening dated in a locked month -> period_locked, nothing saved', async () => {
    const L2 = await fresh();
    await lockPeriodForTest(t, L2.co.companyId, 2025, 2);
    await expect(
      val<string>(L2.as('admin'), `SELECT app.set_supplier_opening_balance($1, 45000, '2025-02-20')::text AS v`, [L2.p.supplier]),
    ).rejects.toThrow('period_locked');
    expect(await countEntries(L2.co.companyId)).toBe(0);
    expect(Number((await rows<{ n: string }>('SELECT count(*)::text AS n FROM supplier_invoices WHERE company_id = $1 AND kind = $2', [L2.co.companyId, 'opening']))[0]!.n)).toBe(0);
  });

  it('a bill dated in a locked month is confirmed; the entry slides to the first open day, doc_date = the bill date', async () => {
    const L = await fresh();
    await lockPeriodForTest(t, L.co.companyId, 2025, 2);
    const id = await bill(L, 120000, 20000, [goodsLine(L, 120000, 20000)], '2025-02-10');
    const e = await entryOf(L.co.companyId, 'supplier_invoice', id);
    expect(e).toMatchObject({ date: '2025-03-01', docDate: '2025-02-10' });
    expect(texts(e)).toEqual(['Cr 4411 120000', 'Dr 34552 20000', 'Dr 6111 100000']);
    await expectClean(L);
  });

  it('a bank-paid expense skips consecutive locked months and keeps the receipt date', async () => {
    const L = await fresh();
    await mapFixtureExpenseCategory(t, L.as('owner'), L.category);
    await lockPeriodForTest(t, L.co.companyId, 2025, 2);
    await lockPeriodForTest(t, L.co.companyId, 2025, 3);
    const id = await confirmExpense(L, expenseFields(L, {
      paid_from: 'bank', cash_register_id: null, expense_date: '2025-02-17',
    }));
    expect(await entryOf(L.co.companyId, 'expense', id, 'confirm')).toMatchObject({
      date: '2025-04-01', docDate: '2025-02-17',
    });
    await expectClean(L);
  });

  it('ledger off: confirmed, no entry, no source-event row; rejected bill / rejected expense: nothing', async () => {
    const id = await bill(O, 120000, 20000, [goodsLine(O, 120000, 20000)]);
    expect(await entryOf(O.co.companyId, 'supplier_invoice', id)).toBeNull();
    await mapFixtureExpenseCategory(t, O.as('owner'), O.category);
    const ex = await confirmExpense(O, expenseFields(O));
    expect(await entryOf(O.co.companyId, 'expense', ex)).toBeNull();
    expect(await countEntries(O.co.companyId)).toBe(0);
    expect(await countEvents(O.co.companyId)).toBe(0);

    const before = await countEvents(A.co.companyId);
    const draft = await propose(A, header(A, 1200, 200), [freeLine(1200, 200)]);
    await t.asUser(A.as('achats'), (q) => q('SELECT app.reject_supplier_invoice($1)', [draft]));
    const exp = await proposeExpense(A);
    await t.asUser(A.as('admin'), (q) => q('SELECT app.reject_expense($1)', [exp]));
    expect(await countEvents(A.co.companyId)).toBe(before);
    await expectClean(A);
  });
});

describe('expenses', () => {
  it('category mapped to 6145, supplier with ICE and IF, paid from the cash box: Dr 6145, Dr 34552, Cr 5161 (CS)', async () => {
    const E = await fresh();
    await saveRule(E, 'expense_default', ['expense_category', E.category], await accountId(E, '6145'));
    const id = await confirmExpense(E, expenseFields(E));
    const e = await entryOf(E.co.companyId, 'expense', id);
    expect(e).toMatchObject({ journal: 'CS', date: '2025-03-12', total: '24000' });
    expect(texts(e)).toEqual(['Cr 5161 24000', 'Dr 34552 4000', 'Dr 6145 20000']);
    expect(e!.lines.find((l) => l.txt.startsWith('Cr 5161'))!.cash).toBe(E.register);
    const info = (await purchaseChecks(E.as('owner'))).find((r) => r.code === 'expenses_on_default_account')!;
    expect([info.actual, info.diff, info.blocking]).toEqual(['0', '0', false]);
    await expectClean(E);
  });

  it('requires a mapped category on confirmation, leaving drafts, cash and ledger untouched on refusal', async () => {
    const E = await fresh();
    const id = await proposeExpense(E);
    const confirm = (fields: object) => t.asUser(E.as('admin'), (q) => q('SELECT app.confirm_expense($1, $2::jsonb)', [id, JSON.stringify(fields)]));
    const draft = await rows('SELECT status, number FROM expenses WHERE id = $1', [id]);
    for (const categoryId of [null, E.category]) {
      await expect(confirm(expenseFields(E, { category_id: categoryId }))).rejects.toThrow('expense_category_account_required');
      expect(await entryOf(E.co.companyId, 'expense', id)).toBeNull();
      expect(await rows('SELECT status, number FROM expenses WHERE id = $1', [id])).toEqual(draft);
      expect(await rows('SELECT id FROM cash_movements WHERE source_id = $1', [id])).toEqual([]);
    }
    await saveRule(E, 'expense_default', ['expense_category', E.category], await accountId(E, '6145'));
    await confirm(expenseFields(E));
    expect(texts(await entryOf(E.co.companyId, 'expense', id))).toEqual(['Cr 5161 24000', 'Dr 34552 4000', 'Dr 6145 20000']);
    await expectClean(E);
  });

  it('validates pending expenses at activation and resumes, preserving confirmed history', async () => {
    const E = await fresh({ on: false });
    const historical = await confirmExpense(E, expenseFields(E, { paid_from: 'bank', cash_register_id: null, category_id: null, expense_date: '2025-01-12' }));
    const pending = await confirmExpense(E, expenseFields(E, { paid_from: 'bank', cash_register_id: null }));
    const activation = (dry: boolean) => val(E.as('owner'), "SELECT app.ledger_activate('2025-03-01', true, $1) AS v", [dry]);
    for (const dry of [true, false]) {
      await expect(activation(dry)).rejects.toMatchObject({ message: 'expense_category_account_required', detail: pending });
      expect(await rows('SELECT live FROM ledger_settings WHERE company_id = $1', [E.co.companyId])).toEqual([{ live: false }]);
      expect(await countEntries(E.co.companyId)).toBe(0);
    }
    await saveRule(E, 'expense_default', ['expense_category', E.category], await accountId(E, '6145'));
    await activation(true);
    expect(await countEntries(E.co.companyId)).toBe(0);
    await activation(false);
    expect(await entryOf(E.co.companyId, 'expense', historical)).toBeNull();
    expect(texts(await entryOf(E.co.companyId, 'expense', pending))).toEqual(['Cr 5141 24000', 'Dr 34552 4000', 'Dr 6145 20000']);
    await expectClean(E);

    await t.asUser(E.as('owner'), (q) => q('SELECT app.ledger_pause()'));
    await t.asUser(E.as('owner'), (q) => q("SELECT app.save_ledger_rule('expense_default', 'expense_category', $1, NULL, NULL)", [E.category]));
    const late = await confirmExpense(E, expenseFields(E, { paid_from: 'bank', cash_register_id: null, expense_date: '2025-01-20' }));
    const resume = () => val(E.as('owner'), 'SELECT app.ledger_resume_once($1) AS v', [randomUUID()]);
    await expect(resume()).rejects.toMatchObject({ message: 'expense_category_account_required', detail: late });
    await saveRule(E, 'expense_default', ['expense_category', E.category], await accountId(E, '6145'));
    await resume();
    expect(texts(await entryOf(E.co.companyId, 'expense', late))).toEqual(['Cr 5141 24000', 'Dr 34552 4000', 'Dr 6145 20000']);
    await expectClean(E);
  });

  it('assigns an old uncategorized expense in the ledger without editing the business record', async () => {
    const E = await fresh({ on: false });
    const id = await confirmExpense(E, expenseFields(E, { paid_from: 'bank', cash_register_id: null, category_id: null }));
    const source = () => rows(`SELECT status, number, category_id, total_centimes::text AS total, vat_centimes::text AS vat,
                                    decided_at::text AS decided FROM expenses WHERE id = $1`, [id]);
    const original = await source();
    const activate = () => val(E.as('owner'), "SELECT app.ledger_activate('2025-01-01', true, false) AS v");
    await expect(activate()).rejects.toMatchObject({ message: 'expense_category_account_required', detail: id });
    const account = await accountId(E, '6142');
    const assign = (c: UserCtx, target: string) => t.asUser(c, (q) =>
      q("SELECT app.save_ledger_rule('expense_default', 'expense', $1, NULL, $2)", [target, account]),
    );
    await expect(assign(E.as('admin'), id)).rejects.toThrow('forbidden_role');
    await assign(E.as('owner'), id);
    await activate();
    expect(texts(await entryOf(E.co.companyId, 'expense', id))).toEqual(['Cr 5141 24000', 'Dr 34552 4000', 'Dr 6142 20000']);
    expect(await source()).toEqual(original);
    await expect(assign(E.as('owner'), id)).rejects.toThrow('already_decided');
    await expectClean(E);
  });

  it('without supplier: VAT stays in the charge; with expense_vat_needs_supplier = false it splits again; a supplier missing its IF counts as none', async () => {
    const E = await fresh();
    await saveRule(E, 'expense_default', ['expense_category', E.category], await accountId(E, '6145'));
    const none = await confirmExpense(E, expenseFields(E, { supplier_id: null }));
    expect(texts(await entryOf(E.co.companyId, 'expense', none))).toEqual(['Cr 5161 24000', 'Dr 6145 24000']);

    await rows(`UPDATE suppliers SET tax_id = NULL WHERE id = $1`, [E.p.supplier]);
    const noIf = await confirmExpense(E, expenseFields(E));
    expect(texts(await entryOf(E.co.companyId, 'expense', noIf))).toEqual(['Cr 5161 24000', 'Dr 6145 24000']);

    await rows('UPDATE ledger_settings SET expense_vat_needs_supplier = false WHERE company_id = $1', [E.co.companyId]);
    const off = await confirmExpense(E, expenseFields(E, { supplier_id: null }));
    expect(texts(await entryOf(E.co.companyId, 'expense', off))).toEqual(['Cr 5161 24000', 'Dr 34552 4000', 'Dr 6145 20000']);
    await expectClean(E);
  });

  it('category whose rule says not deductible (Carburant): Dr 612590 for the whole amount', async () => {
    const E = await fresh();
    const fuel = (
      await rows<{ id: string }>(`INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, 'Carburant', 'icons/fuel.svg') RETURNING id::text AS id`, [E.co.companyId])
    )[0]!.id;
    await saveRule(E, 'expense_default', ['expense_category', fuel], await addAccount(E, '612590', 'Carburant'), false);
    const id = await confirmExpense(E, expenseFields(E, { category_id: fuel }));
    expect(texts(await entryOf(E.co.companyId, 'expense', id))).toEqual(['Cr 5161 24000', 'Dr 612590 24000']);
    await expectClean(E);
  });

  it('the hole: paid from the bank -> BQ, Cr 5141', async () => {
    const E = await fresh();
    await saveRule(E, 'expense_default', ['expense_category', E.category], await accountId(E, '6145'));
    const id = await confirmExpense(E, expenseFields(E, { paid_from: 'bank', cash_register_id: null }));
    const e = await entryOf(E.co.companyId, 'expense', id);
    expect(e).toMatchObject({ journal: 'BQ' });
    expect(texts(e)).toEqual(['Cr 5141 24000', 'Dr 34552 4000', 'Dr 6145 20000']);
    await expectClean(E);
  });

  it('a class 2 category account takes the VAT on 34551', async () => {
    const E = await fresh();
    await saveRule(E, 'expense_default', ['expense_category', E.category], await accountId(E, '2355'));
    const id = await confirmExpense(E, expenseFields(E));
    expect(texts(await entryOf(E.co.companyId, 'expense', id))).toEqual(['Cr 5161 24000', 'Dr 2355 20000', 'Dr 34551 4000']);
    await expectClean(E);
  });

  it('basis ttc: no VAT line', async () => {
    await saveRule(T, 'expense_default', ['expense_category', T.category], await accountId(T, '6145'));
    const id = await confirmExpense(T, expenseFields(T));
    expect(texts(await entryOf(T.co.companyId, 'expense', id))).toEqual(['Cr 5161 24000', 'Dr 6145 24000']);
    await expectClean(T);
  });

  it('cancelled: a second entry, the first one\'s sides swapped, dated the cancel day; once only', async () => {
    const E = await fresh();
    await saveRule(E, 'expense_default', ['expense_category', E.category], await accountId(E, '6145'));
    const id = await confirmExpense(E, expenseFields(E));
    await t.asUser(E.as('admin'), (q) => q(`SELECT app.cancel_expense($1, 'doublon')`, [id]));
    const day = (await rows<{ d: string }>(`SELECT app._casablanca_day(cancelled_at)::text AS d FROM expenses WHERE id = $1`, [id]))[0]!.d;
    const first = await entryOf(E.co.companyId, 'expense', id, 'confirm');
    const second = await entryOf(E.co.companyId, 'expense', id, 'cancel');
    expect(second).toMatchObject({ journal: 'CS', total: '24000', docDate: day });
    expect(second!.date >= day).toBe(true);
    expect(texts(second)).toEqual(['Cr 34552 4000', 'Cr 6145 20000'].concat(['Dr 5161 24000']).sort());
    expect(texts(first)).toEqual(['Cr 5161 24000', 'Dr 34552 4000', 'Dr 6145 20000']);
    expect(await countEntries(E.co.companyId)).toBe(2); // the confirm and the cancel (bills and expenses only)
    await expectClean(E);
  });
});

describe('cancel without a confirm entry', () => {
  it('pre-start expense cancelled after go-live: nothing posted, purchase_vat stays 0', async () => {
    const E = await fresh({ on: false });
    await mapFixtureExpenseCategory(t, E.as('owner'), E.category);
    const id = await confirmExpense(E, expenseFields(E, { expense_date: '2025-01-10' }));
    await ledgerOn(t, E.co.companyId, '2025-02-01');
    await t.asUser(E.as('admin'), (q) => q(`SELECT app.cancel_expense($1, 'erreur')`, [id]));
    expect(await countEntries(E.co.companyId)).toBe(0);
    // The purchase rows are clean. The cash box shows its pre-start opening (1 000 000) because the carry-in is Task 8's job.
    const purchase = await purchaseChecks(E.as('owner'));
    expect(purchase.length).toBeGreaterThan(0);
    expect(purchase.filter((x) => x.diff !== '0')).toEqual([]);
  });

  it('a bill choice made after confirmation is refused (option and line account)', async () => {
    const draft = await propose(A, header(A, 12000, 2000), [freeLine(12000, 2000)]);
    const [line] = await lineIds(draft);
    await confirmBill(A, draft);
    await expect(setLineAccount(A.as('achats'), line!, await accountId(A, '6131'), true)).rejects.toThrow('already_decided');
  });

  it('confirmed while the ledger was paused, cancelled while live: no entry, no source-event row, checks clean; a replay would book confirm then cancel', async () => {
    const E = await fresh();
    await rows('UPDATE ledger_settings SET live = false WHERE company_id = $1', [E.co.companyId]);
    await saveRule(E, 'expense_default', ['expense_category', E.category], await accountId(E, '6145'));
    const id = await confirmExpense(E, expenseFields(E));
    await rows('UPDATE ledger_settings SET live = true WHERE company_id = $1', [E.co.companyId]);
    await t.asUser(E.as('admin'), (q) => q(`SELECT app.cancel_expense($1, 'erreur')`, [id]));
    expect(await countEntries(E.co.companyId)).toBe(0);
    expect(await countEvents(E.co.companyId)).toBe(0);
    // The purchase rows are clean; events_posted (Task 8) rightly shows the two unhandled expense events.
    expect((await purchaseChecks(E.as('owner'))).filter((x) => x.diff !== '0')).toEqual([]);
    // the replay path (Task 8): the poster, confirm first, then cancel
    await t.asAdmin((q) => q(`SELECT app._ledger_from_expense($1, 'confirm')`, [id]));
    await t.asAdmin((q) => q(`SELECT app._ledger_from_expense($1, 'cancel')`, [id]));
    expect(await countEntries(E.co.companyId)).toBe(2);
    // the cash movement written while paused is still unhandled; the Task 8 replay takes it (a covered_by_expense skip row)
    await t.asAdmin((q) => q(`SELECT app._ledger_replay($1, '2025-01-01')`, [E.co.companyId]));
    await expectClean(E);
  });
});

describe('rights, isolation, the closed doors', () => {
  it('set_bill_line_account_once: right, draft only, no-item line, class 2 or 6, postable, replay', async () => {
    const draft = await propose(A, header(A, 12000, 2000), [freeLine(12000, 2000)]);
    const [line] = await lineIds(draft);
    const acc = await accountId(A, '6131');
    await expect(setLineAccount(A.as('office'), line!, acc, true)).rejects.toThrow(/forbidden|permission/);
    await expect(setLineAccount(X.as('achats'), line!, await accountId(X, '6131'), true)).rejects.toThrow('not_found');
    await expect(setLineAccount(A.as('achats'), line!, await accountId(A, '5141'), true)).rejects.toThrow('invalid_event'); // class 5
    await expect(setLineAccount(A.as('achats'), line!, await accountId(A, '61'), true)).rejects.toThrow('account_not_postable'); // group
    const ev = randomUUID();
    const first = await setLineAccount(A.as('achats'), line!, acc, true, ev);
    expect((await setLineAccount(A.as('achats'), line!, acc, true, ev)).v).toBe(first.v);
    // an item line cannot take an account
    const goods = await propose(A, header(A, 120000, 20000), [goodsLine(A, 120000, 20000)]);
    const [gl] = await lineIds(goods);
    await expect(setLineAccount(A.as('achats'), gl!, acc, true)).rejects.toThrow('invalid_event');
    // after confirmation
    await confirmBill(A, draft);
    await expect(setLineAccount(A.as('achats'), line!, acc, false)).rejects.toThrow('already_decided');
  });

  it('the chosen lines are visible to ledger.view only, and app_user cannot write them nor call the builders', async () => {
    expect((await t.asUser(A.as('office'), (q) => q('SELECT 1 FROM ledger_line_accounts'))).length).toBe(0);
    expect((await t.asUser(A.as('owner'), (q) => q('SELECT 1 FROM ledger_line_accounts'))).length).toBeGreaterThan(0);
    expect((await t.asUser(X.as('owner'), (q) => q('SELECT 1 FROM ledger_line_accounts'))).length).toBe(0);
    await expect(t.asUser(A.as('owner'), (q) => q(`DELETE FROM ledger_line_accounts`))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(A.as('owner'), (q) => q(`SELECT app._ledger_from_supplier_invoice($1)`, [randomUUID()]))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(A.as('owner'), (q) => q(`SELECT app._ledger_from_expense($1, 'confirm')`, [randomUUID()]))).rejects.toThrow(/permission denied/);
  });

  it('the purchase checks need ledger.view and are empty for a company whose ledger is off', async () => {
    await expect(purchaseChecks(A.as('office'))).rejects.toThrow(/forbidden|permission/);
    expect(await purchaseChecks(O.as('owner'))).toEqual([]);
  });

  it('a posting that would be unbalanced or broken refuses the document too (rule account deactivated -> the confirm fails, nothing saved)', async () => {
    const E = await fresh();
    const acc = await addAccount(E, '612591', 'Téléphone ancien');
    await saveRule(E, 'purchase_no_item', ['supplier', E.p.supplier], acc);
    const draft = await propose(E, header(E, 12000, 2000), [freeLine(12000, 2000)]);
    await rows('UPDATE ledger_accounts SET active = false WHERE id = $1', [acc]);
    await expect(confirmBill(E, draft)).rejects.toThrow('account_not_postable');
    expect((await rows<{ s: string }>('SELECT status::text AS s FROM supplier_invoices WHERE id = $1', [draft]))[0]!.s).toBe('proposed');
    expect(await countEntries(E.co.companyId)).toBe(0);
  });

  it('no 4- to 6-digit account number is quoted inside a function body of 0234 (they live in the seed tables)', () => {
    const sql = readFileSync(`${MIGRATIONS_DIR}0304_ledger_post_purchases.sql`, 'utf-8');
    const bodies = [...sql.matchAll(/\$\$([\s\S]*?)\$\$/g)].map((m) => m[1]!);
    expect(bodies.length).toBeGreaterThan(0);
    for (const b of bodies) expect(b.match(/'[0-9]{4,6}'/g)).toBeNull();
  });
});

describe('the purchase checks see a real difference', () => {
  it('payables and purchase_vat go red when a line is tampered with by the owner role (simulated with a manual-free direct edit as admin)', async () => {
    const E = await fresh();
    await bill(E, 120000, 20000, [goodsLine(E, 120000, 20000)]);
    await expectClean(E);
    // a second bill confirmed while the ledger is paused (live = false) is missing from the books
    await rows('UPDATE ledger_settings SET live = false WHERE company_id = $1', [E.co.companyId]);
    await bill(E, 60000, 10000, [goodsLine(E, 60000, 10000)]);
    await rows('UPDATE ledger_settings SET live = true WHERE company_id = $1', [E.co.companyId]);
    const r = await purchaseChecks(E.as('owner'));
    expect(r.find((x) => x.code === 'payables')).toMatchObject({ expected: '180000', actual: '120000', diff: '-60000', blocking: true });
    expect(r.find((x) => x.code === 'purchase_vat')).toMatchObject({ expected: '30000', actual: '20000', diff: '-10000', blocking: true });
  });
});

describe('purchase_vat_docs (blocking: the VAT of an entry is bounded by its document)', () => {
  it('clean company: the row exists and is 0 for a bill, a credit note, an opening, an expense and its cancel', async () => {
    const E = await fresh();
    await bill(E, 120000, 20000, [goodsLine(E, 120000, 20000)]);
    await bill(E, 24000, 4000, [goodsLine(E, 24000, 4000)], '2025-03-12', 'credit_note');
    await val<string>(E.as('admin'), `SELECT app.set_supplier_opening_balance($1, 45000, '2025-02-20')::text AS v`, [E.p.supplier]);
    await saveRule(E, 'expense_default', ['expense_category', E.category], await accountId(E, '6145'));
    const ex = await confirmExpense(E, expenseFields(E));
    await t.asUser(E.as('admin'), (q) => q(`SELECT app.cancel_expense($1, 'doublon')`, [ex]));
    const row = (await purchaseChecks(E.as('owner'))).find((x) => x.code === 'purchase_vat_docs');
    expect(row).toMatchObject({ expected: '0', actual: '0', diff: '0', blocking: true });
    await expectClean(E);
    // it is part of app.ledger_checks (the union)
    const union = await t.asUser(E.as('owner'), (q) => q<{ code: string }>(`SELECT code FROM app.ledger_checks() WHERE code = 'purchase_vat_docs'`));
    expect(union).toHaveLength(1);
  });

  it('one document whose VAT was changed after posting (entry now above the document) -> the row shows 1 and blocks', async () => {
    const E = await fresh();
    const id = await bill(E, 120000, 20000, [goodsLine(E, 120000, 20000)]);
    await bill(E, 60000, 10000, [goodsLine(E, 60000, 10000)]);
    // administrator tampering with the document (triggers off for this statement only)
    await t.asAdmin(async (q) => {
      await q(`SET LOCAL session_replication_role = replica`);
      await q(`UPDATE supplier_invoices SET vat_centimes = 10000 WHERE id = $1`, [id]);
    });
    const row = (await purchaseChecks(E.as('owner'))).find((x) => x.code === 'purchase_vat_docs');
    expect(row).toMatchObject({ expected: '0', actual: '1', diff: '1', blocking: true });
    await expect(expectLedgerClean(t, E.as('owner'))).rejects.toThrow('purchase_vat_docs');
  });
});
