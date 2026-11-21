// Ledger Task 3 (0232): posting rules, frozen item nature (and its reclass entry), company settings.
// Plan: docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md + the QA notes T6-T10 (customer_advances / supplier_advances,
// cheques_issued as a control key, stock_posting switch, reclass in both modes, no account code in function bodies).
// Stock values are stored values (opening movements); "today" is the database's app.today().
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, seedProduction, type Role, type SeededCatalog, type SeededCompany, type SeededPartners, type SeededProduction } from '../src/seed.js';
import { createTestDb, expectLedgerClean, ledgerOn, lockPeriodForTest, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let C: SeededCompany;
let cat: SeededCatalog;
let prod: SeededProduction;
let partners: SeededPartners;

const as = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId });
const owner = (): UserCtx => as(A, 'owner');

async function rows<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
  return t.asAdmin((q) => q<T>(sql, params));
}
async function idOf(company: SeededCompany, code: string): Promise<string> {
  return (await rows<{ id: string }>('SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = $2', [company.companyId, code]))[0]!.id;
}
/** The account code a rule resolves to, as admin (the internal resolver). */
async function resolve(company: SeededCompany, key: string, scope: [string, string] | [null, null] = [null, null], rate: number | null = null): Promise<{ code: string; vat_deductible: boolean }> {
  const r = await rows<{ code: string; vat_deductible: boolean }>(
    `SELECT a.code, r.vat_deductible FROM app._ledger_rule($1, $2, $3, $4::uuid, $5) r JOIN ledger_accounts a ON a.id = r.account_id`,
    [company.companyId, key, scope[0], scope[1], rate],
  );
  return r[0]!;
}
const saveRule = (c: UserCtx, key: string, scope: [string, string] | [null, null], rate: number | null, account: string | null, deductible = true) =>
  t.asUser(c, (q) => q<{ id: string }>('SELECT app.save_ledger_rule($1, $2, $3::uuid, $4, $5::uuid, $6)::text AS id', [key, scope[0], scope[1], rate, account, deductible]));
const saveAcc = (c: UserCtx, fields: object, id: string | null = null) =>
  t.asUser(c, (q) => q<{ id: string }>('SELECT app.save_ledger_account($1, $2::jsonb)::text AS id', [id, JSON.stringify(fields)]));
const saveSettings = (c: UserCtx, fields: object) => t.asUser(c, (q) => q('SELECT app.save_ledger_settings($1::jsonb)', [JSON.stringify(fields)]));
const setNature = (c: UserCtx, event: string, item: string, nature: string) =>
  t.asUser(c, (q) => q<{ id: string }>('SELECT app.set_item_ledger_nature_once($1, $2, $3)::text AS id', [event, item, nature]));
const today = async (): Promise<string> => (await rows<{ d: string }>('SELECT app.today()::text AS d'))[0]!.d;
const natureEntries = (itemNatureRowId: string) =>
  rows<{ dr: string; cr: string; amount: string; entry_date: string; journal: string }>(
    `SELECT da.code AS dr, ca.code AS cr, d.debit_centimes::text AS amount, e.entry_date::text, j.code AS journal
       FROM ledger_entries e
       JOIN ledger_journals j ON j.id = e.journal_id
       JOIN ledger_lines d ON d.entry_id = e.id AND d.debit_centimes > 0
       JOIN ledger_lines c ON c.entry_id = e.id AND c.credit_centimes > 0
       JOIN ledger_accounts da ON da.id = d.account_id JOIN ledger_accounts ca ON ca.id = c.account_id
      WHERE e.source_type = 'ledger_item_nature' AND e.source_id = $1 ORDER BY e.seq`,
    [itemNatureRowId],
  );

const DEFAULTS: Record<string, string> = {
  customers: '3421', customer_notes: '3425', customer_holdbacks: '3423', suppliers: '4411', supplier_notes: '4415', supplier_accruals: '4417',
  customer_advances: '4421', supplier_advances: '3411', vat_collected: '4455', vat_deductible: '34552', vat_deductible_assets: '34551',
  vat_due: '4456', vat_credit: '3456', vat_withheld: '34581', vat_on_advances: '34582', vat_lost_charge: '6165', bank: '5141', cash: '5161',
  cheques_in_hand: '51111', cheques_deposited: '51112', notes_deposited: '51132', cheques_issued: '51419', sales_goods: '7111', sales_finished: '7121',
  sales_no_item: '7124', sales_discount_goods: '7119', sales_discount_other: '7129', purchase_discount_goods: '6119', purchase_discount_materials: '6129',
  purchase_goods: '6111', purchase_raw: '6121', purchase_consumable: '6122', purchase_packaging: '6123', purchase_no_item: '6126',
  stock_goods: '3111', stock_raw: '3121', stock_consumable: '3122', stock_packaging: '3123', stock_finished: '3151',
  var_goods: '6114', var_raw: '61241', var_consumable: '61242', var_packaging: '61243', var_finished: '71321',
  expense_default: '61251', contract_penalties: '6581', holdback_other: '3497', cash_shortage: '3497', cash_surplus: '4497',
  opening_balance: '8900', result_profit: '1191', result_loss: '1199',
};

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  C = await seedCompany(t, 'Atelier C');
  cat = await seedCatalog(t, A.companyId);
  prod = await seedProduction(t, A.companyId);
  partners = await seedPartners(t, A);
  await ledgerOn(t, A.companyId);
  await ledgerOn(t, C.companyId);
  const post = (item: string, qty: number, value: number) =>
    t.asUser(owner(), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', $3, $4, 'test', NULL)`, [item, cat.warehouse, qty, value]));
  await post(cat.wood, 10, 60000);
  await post(cat.screw, 400, 40000);
});

afterAll(async () => {
  await t.db.close();
});

describe('rules: defaults and resolution', () => {
  it('every key of the list resolves for a fresh company, to the D4 default (incl. customer_advances 4421, supplier_advances 3411)', async () => {
    const keys = (await rows<{ key: string }>('SELECT key FROM ledger_rule_defaults ORDER BY key')).map((r) => r.key);
    expect(keys).toEqual(Object.keys(DEFAULTS).sort());
    for (const [key, code] of Object.entries(DEFAULTS)) expect([key, (await resolve(A, key)).code]).toEqual([key, code]);
    expect((await rows<{ n: string }>('SELECT count(*)::text AS n FROM ledger_account_rules WHERE company_id = $1', [B.companyId]))[0]!.n).toBe(String(keys.length));
    // spot checks named by the plan
    expect((await resolve(A, 'var_finished')).code).toBe('71321');
    expect((await resolve(A, 'cheques_issued')).code).toBe('51419');
  });

  it('a key that has no row -> rule_missing (never silently another account)', async () => {
    await expect(rows(`SELECT app._ledger_rule($1, 'not_a_key')`, [A.companyId])).rejects.toThrow('rule_missing');
  });

  it('vat_collected narrowed to rate 2000 -> sub-account 44551; rate 1000 -> still 4455, and a line on 4455 is accepted', async () => {
    const sub = (await saveAcc(owner(), { code: '44551', name: 'TVA facturée 20 %' }))[0]!.id;
    await saveRule(owner(), 'vat_collected', [null, null], 2000, sub);
    expect((await resolve(A, 'vat_collected', [null, null], 2000)).code).toBe('44551');
    expect((await resolve(A, 'vat_collected', [null, null], 1000)).code).toBe('4455');
    expect((await resolve(A, 'vat_collected')).code).toBe('4455');
    const a = await idOf(A, '4455');
    const counter = await idOf(A, '7111');
    const id = await rows<{ id: string }>(
      `SELECT app._ledger_post($1, 'OD', '2025-02-10', '2025-02-10', 'auto', 'test', gen_random_uuid(), 'post', 'x', $2::jsonb, 'refuse')::text AS id`,
      [A.companyId, JSON.stringify([{ account_id: a, credit: 100 }, { account_id: counter, debit: 100 }])],
    );
    expect(id[0]!.id).toEqual(expect.any(String));
  });

  it('expense_default narrowed to category "Carburant" -> company sub-account 612590, not deductible; another category -> default, deductible', async () => {
    const carb = (await rows<{ id: string }>(`INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, 'Carburant', 'fuel') RETURNING id::text AS id`, [A.companyId]))[0]!.id;
    const other = (await rows<{ id: string }>(`INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, 'Papeterie', 'pen') RETURNING id::text AS id`, [A.companyId]))[0]!.id;
    const sub = (await saveAcc(owner(), { code: '612590', name: 'Carburant (TVA non récupérable)' }))[0]!.id;
    await saveRule(owner(), 'expense_default', ['expense_category', carb], null, sub, false);
    expect(await resolve(A, 'expense_default', ['expense_category', carb])).toEqual({ code: '612590', vat_deductible: false });
    expect(await resolve(A, 'expense_default', ['expense_category', other])).toEqual({ code: '61251', vat_deductible: true });
    // used by a rule: cannot be deactivated
    await expect(saveAcc(owner(), { active: false }, sub)).rejects.toThrow('account_in_use');
    // removing the narrowed rule frees it
    await saveRule(owner(), 'expense_default', ['expense_category', carb], null, null);
    expect((await resolve(A, 'expense_default', ['expense_category', carb])).code).toBe('61251');
    await saveAcc(owner(), { active: false }, sub);
  });

  it('purchase_no_item narrowed to supplier "Loueur" -> 6131; scope must exist in the company', async () => {
    await saveRule(owner(), 'purchase_no_item', ['supplier', partners.supplier], null, await idOf(A, '6131'));
    expect((await resolve(A, 'purchase_no_item', ['supplier', partners.supplier])).code).toBe('6131');
    expect((await resolve(A, 'purchase_no_item')).code).toBe('6126');
    await expect(saveRule(owner(), 'purchase_no_item', ['supplier', randomUUID()], null, await idOf(A, '6131'))).rejects.toThrow('not_found');
  });

  it('scope and rate together: the supplier rule beats the rate rule', async () => {
    const sub = (await saveAcc(owner(), { code: '61259', name: 'Achats divers 7 %' }))[0]!.id;
    await saveRule(owner(), 'purchase_no_item', [null, null], 700, sub);
    expect((await resolve(A, 'purchase_no_item', [null, null], 700)).code).toBe('61259');
    expect((await resolve(A, 'purchase_no_item', ['supplier', partners.supplier], 700)).code).toBe('6131');
  });

  it('refusals: defaults cannot be removed or blanked; group / inactive / unknown targets; stock keys take no item scope; unknown key', async () => {
    await expect(saveRule(owner(), 'customers', [null, null], null, null)).rejects.toThrow('invalid_event');
    await expect(saveRule(owner(), 'customers', [null, null], null, await idOf(A, '342'))).rejects.toThrow('account_not_postable');
    await expect(saveRule(owner(), 'customers', [null, null], null, randomUUID())).rejects.toThrow('not_found');
    await expect(saveRule(owner(), 'stock_goods', ['item', cat.wood], null, await idOf(A, '3111'))).rejects.toThrow('invalid_event');
    await expect(saveRule(owner(), 'made_up', [null, null], null, await idOf(A, '3421'))).rejects.toThrow('invalid_event');
    await expect(saveRule(owner(), 'sales_goods', [null, null], null, await idOf(A, '7111'), false)).rejects.toThrow('invalid_event'); // vat_deductible only on purchase / expense rules
    await expect(saveRule(as(A, 'office'), 'customers', [null, null], null, await idOf(A, '3421'))).rejects.toThrow('forbidden_role');
    await expect(saveRule(as(B, 'owner'), 'purchase_no_item', ['supplier', partners.supplier], null, await idOf(B, '6131'))).rejects.toThrow('not_found'); // A's supplier
  });

  it('control accounts: stock, cash, cheque and note keys; cheques_issued only while it is not the bank account (QA T7)', async () => {
    const ctl = async (code: string): Promise<boolean> => (await rows<{ c: boolean }>('SELECT app._ledger_is_control($1) AS c', [await idOf(C, code)]))[0]!.c;
    for (const code of ['3111', '3121', '3151', '5161', '51111', '51112', '51132', '3425', '4415', '51419']) expect([code, await ctl(code)]).toEqual([code, true]);
    for (const code of ['5141', '3421', '4411', '6126', '7111']) expect([code, await ctl(code)]).toEqual([code, false]);
    // the accountant prefers the bank credited at once: cheques_issued -> 5141, then 5141 is not a control account
    await saveRule(as(C, 'owner'), 'cheques_issued', [null, null], null, await idOf(C, '5141'));
    expect(await ctl('5141')).toBe(false);
    expect(await ctl('51419')).toBe(false);
    // and back
    await saveRule(as(C, 'owner'), 'cheques_issued', [null, null], null, await idOf(C, '51419'));
    expect(await ctl('51419')).toBe(true);
  });

  it('a control key cannot be re-pointed while its account has a balance (account_in_use); free once it is zero', async () => {
    const own = as(C, 'owner');
    const s1 = await idOf(C, '3111');
    const other = await idOf(C, '6126');
    // a stock balance on 3111 (test entry)
    const e = await rows<{ id: string }>(
      `SELECT app._ledger_post($1, 'ST', '2025-03-05', '2025-03-05', 'auto', 'test', gen_random_uuid(), 'post', 'x', $2::jsonb, 'refuse')::text AS id`,
      [C.companyId, JSON.stringify([{ account_id: s1, debit: 500 }, { account_id: other, credit: 500 }])],
    );
    expect(e[0]!.id).toEqual(expect.any(String));
    await expect(saveRule(own, 'stock_goods', [null, null], null, await idOf(C, '3122'))).rejects.toThrow('account_in_use');
    // a non-control key is free to move
    await saveRule(own, 'sales_no_item', [null, null], null, await idOf(C, '7121'));
    expect((await resolve(C, 'sales_no_item')).code).toBe('7121');
    // 5161 (cash) has no lines: free
    await saveRule(own, 'cash', [null, null], null, await idOf(C, '5141'));
    await saveRule(own, 'cash', [null, null], null, await idOf(C, '5161'));
    await expectLedgerClean(t, own);
  });
});

describe('settings', () => {
  it('defaults: stock_posting monthly, vat regime encaissement, cash ceilings 5 000 / 50 000 DH', async () => {
    const s = await rows<Record<string, unknown>>(`SELECT * FROM ledger_settings WHERE company_id = $1`, [B.companyId]);
    expect(s[0]).toMatchObject({
      live: false, stock_posting: 'monthly', vat_regime: 'encaissement', vat_period: 'monthly', instrument_vat_date: 'cleared', vat_prorata_bp: 10000,
      advance_vat_rate_bp: 2000, default_exemption_kind: 'art92_with_deduction', cash_deduction_mode: 'excess', penalty_vat_due: true,
      expense_vat_needs_supplier: true, default_item_nature: 'goods', fiscal_start_month: 1,
    });
    expect(String(s[0]!.cash_deduction_day_limit_centimes)).toBe('500000');
    expect(String(s[0]!.cash_deduction_month_limit_centimes)).toBe('5000000');
  });

  it('save: values are checked (cash_deduction_mode "sometimes" -> invalid_event), unknown keys and live / books_start are refused', async () => {
    const o = as(B, 'owner');
    await expect(saveSettings(o, { cash_deduction_mode: 'sometimes' })).rejects.toThrow('invalid_event');
    await expect(saveSettings(o, { live: true })).rejects.toThrow('invalid_event');
    await expect(saveSettings(o, { books_start: '2025-01-01' })).rejects.toThrow('invalid_event');
    await expect(saveSettings(o, { vat_prorata_bp: 10001 })).rejects.toThrow('invalid_event');
    await expect(saveSettings(o, { vat_regime: 'debit', vat_period: 'weekly' })).rejects.toThrow('invalid_event');
    await expect(saveSettings(as(B, 'office'), { vat_regime: 'debit' })).rejects.toThrow('forbidden_role');
    await saveSettings(o, { vat_regime: 'debit', vat_period: 'quarterly', vat_prorata_bp: 8000, cash_deduction_mode: 'off', penalty_vat_due: false,
      cash_deduction_day_limit_centimes: 600000, default_item_nature: 'raw_material', default_exemption_kind: 'art94_suspension' });
    const s = await rows<Record<string, unknown>>(`SELECT * FROM ledger_settings WHERE company_id = $1`, [B.companyId]);
    expect(s[0]).toMatchObject({ vat_regime: 'debit', vat_period: 'quarterly', vat_prorata_bp: 8000, cash_deduction_mode: 'off', penalty_vat_due: false,
      default_item_nature: 'raw_material', default_exemption_kind: 'art94_suspension' });
    expect(String(s[0]!.cash_deduction_day_limit_centimes)).toBe('600000');
    // the change is audited
    expect((await rows<{ n: string }>(`SELECT count(*)::text AS n FROM audit_log WHERE company_id = $1 AND table_name = 'ledger_settings'`, [B.companyId]))[0]!.n).toBe('1');
    // B stays off and untouched by the other tests: put the default back
    await saveSettings(o, { default_item_nature: 'goods' });
  });

  it('fiscal_start_month: free while no entry exists, locked once one does', async () => {
    await saveSettings(as(B, 'owner'), { fiscal_start_month: 7 });
    await saveSettings(as(B, 'owner'), { fiscal_start_month: 1 });
    // A has entries by now (test entries and the reclass below run before this file ends, but the earlier rule tests posted some)
    await expect(saveSettings(owner(), { fiscal_start_month: 7 })).rejects.toThrow('invalid_transition');
    await saveSettings(owner(), { fiscal_start_month: 1 }); // same value: fine
  });

  it('stock_posting (QA T8): free while the ledger is off; live and a stock movement dated on / after the oldest open month -> invalid_transition; live without stock -> allowed', async () => {
    // B: ledger off, even with a stock movement
    const bCat = await seedCatalog(t, B.companyId);
    await t.asUser(as(B, 'owner'), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 1, 100, 'test', NULL)`, [bCat.wood, bCat.warehouse]));
    await saveSettings(as(B, 'owner'), { stock_posting: 'per_move' });
    await saveSettings(as(B, 'owner'), { stock_posting: 'monthly' });
    // A: live, stock dated today, oldest open month <= today -> refused (a later month with a movement included)
    await expect(saveSettings(owner(), { stock_posting: 'per_move' })).rejects.toThrow('invalid_transition');
    // C: live, no stock movement at all -> allowed both ways
    await saveSettings(as(C, 'owner'), { stock_posting: 'per_move' });
    await saveSettings(as(C, 'owner'), { stock_posting: 'monthly' });
    await expect(saveSettings(as(C, 'owner'), { stock_posting: 'sometimes' })).rejects.toThrow('invalid_event');
  });
});

describe('frozen item nature and the reclass', () => {
  it('an item that is a product\'s stock item is frozen "finished" at the first call; later moving the product link and the company default does not change it', async () => {
    // an item with no movement yet: since Task 7 the first stock movement freezes the nature, so SCREW (opened in beforeAll) is already frozen
    const fin = (await rows<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'FIN', 'Fini', 'test/fin.jpg', $2) RETURNING id::text AS id`, [A.companyId, cat.piece]))[0]!.id;
    await t.asAdmin((q) => q(`UPDATE products SET stock_item_id = $2 WHERE id = $1`, [prod.product, fin]));
    const n1 = (await rows<{ nature: string }>(`SELECT (app._item_nature($1)).nature AS nature`, [fin]))[0]!.nature;
    expect(n1).toBe('finished');
    await t.asAdmin((q) => q(`UPDATE products SET stock_item_id = $2 WHERE id = $1`, [prod.product, cat.wood]));
    await saveSettings(owner(), { default_item_nature: 'packaging' });
    expect((await rows<{ nature: string }>(`SELECT (app._item_nature($1)).nature AS nature`, [fin]))[0]!.nature).toBe('finished');
    // restore the fixtures for the next tests
    await t.asAdmin((q) => q(`UPDATE products SET stock_item_id = NULL WHERE id = $1`, [prod.product]));
    await saveSettings(owner(), { default_item_nature: 'goods' });
    // the frozen row cannot be edited or deleted by hand, for any role
    await expect(t.asAdmin(async (q) => { await q('SET LOCAL ROLE app_owner'); return q(`UPDATE ledger_item_natures SET nature = 'goods'`); })).rejects.toThrow('immutable_row');
    await expect(t.asAdmin(async (q) => { await q('SET LOCAL ROLE app_owner'); return q(`DELETE FROM ledger_item_natures`); })).rejects.toThrow('immutable_row');
  });

  it('an item that is not a product item takes the company default at first use', async () => {
    expect((await rows<{ nature: string }>(`SELECT (app._item_nature($1)).nature AS nature`, [cat.wood]))[0]!.nature).toBe('goods');
  });

  it('monthly mode, no month locked: the books hold no value of this item, so a nature change posts nothing', async () => {
    const ev = randomUUID();
    const id = (await setNature(owner(), ev, cat.screw, 'packaging'))[0]!.id;
    expect(await natureEntries(id)).toEqual([]);
    expect((await rows<{ nature: string }>(`SELECT nature FROM ledger_item_natures WHERE id = $1`, [id]))[0]!.nature).toBe('packaging');
    expect((await setNature(owner(), ev, cat.screw, 'packaging'))[0]!.id).toBe(id); // replay: same id
    await expectLedgerClean(t, owner());
  });

  it('per_move mode: goods -> raw material on an item worth 60000 posts Dr 3121 / Cr 3111 60000 (ST, today); a replay gives the same id and no second entry', async () => {
    await t.asAdmin((q) => q(`UPDATE ledger_settings SET stock_posting = 'per_move' WHERE company_id = $1`, [A.companyId]));
    const ev = randomUUID();
    const id = (await setNature(owner(), ev, cat.wood, 'raw_material'))[0]!.id;
    const d = await today();
    expect(await natureEntries(id)).toEqual([{ dr: '3121', cr: '3111', amount: '60000', entry_date: expect.any(String), journal: 'ST' }]);
    expect((await natureEntries(id))[0]!.entry_date >= d).toBe(true);
    expect((await setNature(owner(), ev, cat.wood, 'raw_material'))[0]!.id).toBe(id);
    expect(await natureEntries(id)).toHaveLength(1);
    // the same nature again under a new event: nothing changes, nothing posts
    expect((await setNature(owner(), randomUUID(), cat.wood, 'raw_material'))[0]!.id).toBe(id);
    expect(await natureEntries(id)).toHaveLength(1);
    // another event id with other content -> invalid_event
    await expect(setNature(owner(), ev, cat.wood, 'packaging')).rejects.toThrow('invalid_event');
    await expectLedgerClean(t, owner());
  });

  it('monthly mode with this month locked: the reclass carries the value the books hold at that month end (40000), dated into the first open day', async () => {
    await t.asAdmin((q) => q(`UPDATE ledger_settings SET stock_posting = 'monthly' WHERE company_id = $1`, [A.companyId]));
    const d = await today();
    const [y, m] = d.split('-').map(Number) as [number, number];
    await lockPeriodForTest(t, A.companyId, y, m);
    const id = (await setNature(owner(), randomUUID(), cat.screw, 'consumable'))[0]!.id;
    const e = await natureEntries(id);
    expect(e).toEqual([{ dr: '3122', cr: '3123', amount: '40000', entry_date: expect.any(String), journal: 'ST' }]);
    expect(e[0]!.entry_date > d).toBe(true); // today's month is locked: it slid to the next open day
  });

  it('refusals: unknown nature -> invalid_event; item of another company -> not_found; office -> forbidden_role', async () => {
    await expect(setNature(owner(), randomUUID(), cat.wood, 'diamond')).rejects.toThrow('invalid_event');
    await expect(setNature(as(B, 'owner'), randomUUID(), cat.wood, 'goods')).rejects.toThrow('not_found');
    await expect(setNature(as(A, 'office'), randomUUID(), cat.wood, 'goods')).rejects.toThrow('forbidden_role');
  });
});

describe('isolation, rights, no account number in function bodies', () => {
  it('office sees no rule and no nature; B\'s owner sees only B\'s rules', async () => {
    for (const tb of ['ledger_account_rules', 'ledger_item_natures']) expect((await t.asUser(as(A, 'office'), (q) => q(`SELECT 1 FROM ${tb}`))).length).toBe(0);
    const r = await t.asUser(as(B, 'owner'), (q) => q<{ c: string }>('SELECT DISTINCT company_id::text AS c FROM ledger_account_rules'));
    expect(r).toEqual([{ c: B.companyId }]);
  });

  it('app_user cannot write the rule and nature tables nor call the internal resolver', async () => {
    await expect(t.asUser(owner(), (q) => q(`UPDATE ledger_account_rules SET vat_deductible = false`))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(owner(), (q) => q(`DELETE FROM ledger_item_natures`))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(owner(), (q) => q(`SELECT app._ledger_rule($1, 'customers')`, [A.companyId]))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(owner(), (q) => q('SELECT 1 FROM ledger_rule_defaults'))).rejects.toThrow(/permission denied/);
  });

  it('no 4- to 6-digit account number is quoted inside any function body of 0230, 0231, 0232 (they live in the seed tables)', () => {
    for (const f of ['0230_ledger_core.sql', '0231_cgnc_chart.sql', '0232_ledger_rules.sql']) {
      const sql = readFileSync(`${MIGRATIONS_DIR}${f}`, 'utf-8');
      const bodies = [...sql.matchAll(/\$\$([\s\S]*?)\$\$/g)].map((m) => m[1]!);
      expect(bodies.length).toBeGreaterThan(0);
      for (const b of bodies) expect([f, b.match(/'[0-9]{4,6}'/g)]).toEqual([f, null]);
    }
  });
});
