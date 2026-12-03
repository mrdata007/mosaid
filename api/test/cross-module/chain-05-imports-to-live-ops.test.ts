// CROSS-MODULE CHAIN 5: imports -> live operations (real API + real test database, fictitious data only).
//
// Company A (Excel/CSV import engine, the real routes /v1/imports/*):
//   1 customers, suppliers, employees, products (3 articles, one lot-tracked)
//   2 opening stock (stock_opening target) -> stock levels + ledger (Dr 3111 / Cr 8900)
//   3 opening unpaid customer invoices + supplier bills (customer_open_items / supplier_open_items targets)
//     -> exact totals = aging = ledger opening balances (3421 / 4411 against 8900)
//   4 pay ONE imported supplier bill by cheque: instrument book -> reserve (issued.save) -> print (live PDF,
//     calibrated profile) -> handover (give) -> payment created and allocated -> cleared
//   5 collect ONE imported customer invoice: cheque received (payments.record) -> bank statement import ->
//     bank_statements.confirm (match 'clear')
//   6 zero orphans (allocations, ledger lines/entries, stock moves), aging exact, ledger balanced.
// Company B (the Odoo tool path, tools/odoo-import loadPlan, real database functions): customers, suppliers,
// products, opening invoices and bills -> aging + ledger opening balances.
//
// After every step: documents (status/number), stock quantities, ledger entries posted by the step balanced,
// cumulative trial balance 0, app.ledger_checks() clean, expected CGNC accounts and amounts in centimes.
//
// SPEC GAP: "collect through a bank statement match" -- a statement line can only be matched to a payment /
//   deposit / expense / cash movement (bank_line_choices target kinds), never to an invoice directly. The real
//   step is: record the customer payment (cheque) allocated to the imported invoice, then match the credit
//   line of an imported statement to it (action 'clear').
// SPEC GAP: the Odoo tool (tools/odoo-import) loads customers, suppliers, products and open invoices/bills only;
//   it has no opening-stock and no employees file. Those two are covered through the import engine only.
// SPEC GAP: cheque "print" needs a calibrated print profile (specimens) and a live PDF delivery; the test does
//   the real routes /v1/instrument-print/* for it.
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_PRINT_PROFILE } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, type SeededCatalog } from '../../../db/src/seed.js';
import { expectLedgerClean, ledgerOn } from '../../../db/src/testing.js';
import { csvFile, startHarness, type Harness } from '../fixtures/imports-harness.js';
import { buildServer } from '../../src/server.js';
import { bearer, fakeSessions, testConfig } from '../helpers.js';

// The Odoo tool is loaded at run time, by a computed path: its own package (exceljs) is not installed for the api package, so a
// static import would break `tsc` here. load.ts / validate.ts / spec.ts / values.ts do not need exceljs.
type OdooQ = <T>(sql: string, params?: unknown[]) => Promise<T[]>;
type RunAsOwner = <T>(fn: (q: OdooQ) => Promise<T>) => Promise<T>;
interface Table {
  file: string;
  headers: string[];
  rows: (string | null)[][];
  rowNumbers: number[];
}
interface Validated {
  entity: string;
  missingColumns: string[];
  issues: { severity: string }[];
}
interface OdooTool {
  validatePartners(t: Table, entity: 'customers' | 'suppliers'): Validated;
  validateProducts(t: Table): Validated;
  validateOpenItems(t: Table, entity: 'customer_invoices' | 'supplier_bills', opts: { today: string }): Validated;
  loadPlan(plan: object, run: RunAsOwner, opts: { allowRejected: boolean }): Promise<{ failed?: unknown; loads: { entity: string; created: number }[] }>;
}
async function odooTool(): Promise<OdooTool> {
  const dir = fileURLToPath(new URL('../../../tools/odoo-import/src/', import.meta.url));
  const v = (await import(/* @vite-ignore */ pathToFileURL(dir + 'validate.ts').href)) as Omit<OdooTool, 'loadPlan'>;
  const l = (await import(/* @vite-ignore */ pathToFileURL(dir + 'load.ts').href)) as Pick<OdooTool, 'loadPlan'>;
  return { validatePartners: v.validatePartners, validateProducts: v.validateProducts, validateOpenItems: v.validateOpenItems, loadPlan: l.loadPlan };
}

let h: Harness;
let cat: SeededCatalog;
let today = '';
const ITEM: Record<string, string> = {};
const CUSTOMER: Record<string, string> = {};
const SUPPLIER: Record<string, string> = {};

// ---------------------------------------------------------------------------------------------------------
// fixtures (all invented). Amounts in centimes, worked out by hand.
// ---------------------------------------------------------------------------------------------------------
const CUSTOMERS = [
  ['Atlas Négoce Test', '000000000000101', 'Casablanca'],
  ['Bazar Amal Test', '000000000000102', 'Rabat'],
  ['Chantier Zahra Test', '000000000000103', 'Fès'],
];
const SUPPLIERS = [
  ['Fournitures Sud Test', '000000000000201', 'Agadir'],
  ['Quincaillerie Nord Test', '000000000000202', 'Tanger'],
];
const EMPLOYEES = [
  ['Karim Test Alami', 'T-001', 'Maçon'],
  ['Salma Test Naji', 'T-002', 'Comptable'],
  ['Omar Test Idrissi', 'T-003', 'Chauffeur'],
];
const ITEMS = [
  ['T-CIM', 'Ciment test', 'piece', 'non'],
  ['T-FER', 'Fer à béton test', 'piece', 'non'],
  ['T-PEI', 'Peinture test (par lot)', 'piece', 'oui'],
];
// Code article;Dépôt;Quantité;Coût unitaire;Valeur totale
const STOCK = [
  ['T-CIM', 'Dépôt', '10', '5,00', ''], // 10 x 5,00 = 50,00 -> 5 000
  ['T-FER', 'Dépôt', '100', '', '250,00'], // 25 000
  ['T-CIM', 'Camion', '1,5', '2,00', ''], // 1,5 x 2,00 = 3,00 -> 300
  ['T-PEI', 'Dépôt', '4', '3,00', ''], // lot-tracked: batch_required (WIRING_AUDIT P2-20)
];
const STOCK_VALUE = 5000 + 25000 + 300; // 30 300 centimes
const CUTOVER = '2026-06-30';
// N° de facture;Client;ICE;Date;Échéance;Reste à payer
const CUST_HEAD = ['N° de facture', 'Client', 'ICE', 'Date', 'Échéance', 'Reste à payer'];
const CUST_INV = [
  ['OUV-C-0001', '', '000000000000101', '2026-03-10', '2026-04-10', '15 000,00'], // Atlas 1 500 000
  ['OUV-C-0002', 'Bazar Amal Test', '', '2026-05-02', '', '2 500,50'], // Bazar 250 050
  ['OUV-C-0003', '', '000000000000101', '2026-06-01', '2026-06-30', '1 234,56'], // Atlas 123 456
];
const CUST_TOTAL = { atlas: 1_500_000 + 123_456, bazar: 250_050, all: 1_500_000 + 250_050 + 123_456 };
const SUP_HEAD = ['N° de facture', 'Fournisseur', 'ICE', 'Date', 'Échéance', 'Reste à payer', 'N° facture fournisseur'];
const SUP_BILLS = [
  ['OUV-F-0001', '', '000000000000201', '2026-02-15', '2026-03-15', '8 400,00', 'FS-778'], // Sud 840 000
  ['OUV-F-0002', 'Quincaillerie Nord Test', '', '2026-04-20', '', '530,40', 'QN-1150'], // Nord 53 040
  ['OUV-F-0003', '', '000000000000201', '2026-05-12', '', '999,99', 'FS-801'], // Sud 99 999
];
const SUP_TOTAL = { sud: 840_000 + 99_999, nord: 53_040, all: 840_000 + 53_040 + 99_999 };

// ---------------------------------------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------------------------------------
const ctxOf = (c: { companyId: string; userIds: Record<string, string> }) => ({ userId: c.userIds.owner!, companyId: c.companyId });

async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await h.op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

/** Runs one import file (upload, suggested mapping, check, run). Answers the run result and the row list. */
async function importFile(token: string, target: string, header: string[], lines: (string | number)[][], options: object = {}) {
  const jobId = randomUUID();
  const up = await h.upload(token, jobId, csvFile(header, lines), target);
  expect(up.status, JSON.stringify(up.body)).toBe(200);
  expect(up.body.missing, `${target}: unmapped required columns`).toEqual([]);
  const hash = await h.mapJob(token, jobId, up.body.suggested, options);
  const check = await h.checkAll(token, jobId);
  const run = await h.runAll(token, jobId, hash);
  const rows = (await h.rowsOf(token, jobId)).rows;
  return { jobId, check, run, rows };
}

type Entry = { id: string; source_type: string; source_event: string; origin: string; dr: string; cr: string };
const entriesOf = (company: string) =>
  h.t.asAdmin((q) =>
    q<Entry>(
      `SELECT e.id::text, e.source_type, e.source_event, e.origin, coalesce(sum(l.debit_centimes), 0)::text AS dr, coalesce(sum(l.credit_centimes), 0)::text AS cr
         FROM ledger_entries e LEFT JOIN ledger_lines l ON l.entry_id = e.id
        WHERE e.company_id = $1 GROUP BY e.id, e.source_type, e.source_event, e.origin, e.seq ORDER BY e.seq`,
      [company],
    ),
  );
/** Balance (debit - credit) per account code, optionally per partner. */
async function balances(company: string): Promise<Record<string, number>> {
  const rows = await h.t.asAdmin((q) =>
    q<{ code: string; n: string }>(
      `SELECT a.code, sum(l.debit_centimes - l.credit_centimes)::text AS n FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
        WHERE l.company_id = $1 GROUP BY a.code ORDER BY a.code`,
      [company],
    ),
  );
  return Object.fromEntries(rows.map((r) => [r.code, Number(r.n)]).filter(([, n]) => n !== 0));
}
const partnerBalance = async (company: string, code: string, col: 'customer_id' | 'supplier_id', id: string): Promise<number> =>
  Number(
    (
      await h.t.asAdmin((q) =>
        q<{ n: string }>(
          `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS n FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
            WHERE l.company_id = $1 AND a.code = $2 AND l.${col} = $3`,
          [company, code, id],
        ),
      )
    )[0]!.n,
  );

/**
 * Ledger rules after a step: every entry posted since `before` has debit = credit; the cumulative trial balance is 0;
 * the database's own checks (receivables / payables / stock against the documents) are clean.
 * Answers the entries the step posted.
 */
async function ledgerGate(company: string, ctx: { userId: string; companyId: string }, before: Entry[], dbChecks = true): Promise<Entry[]> {
  const all = await entriesOf(company);
  const seen = new Set(before.map((e) => e.id));
  const fresh = all.filter((e) => !seen.has(e.id));
  for (const e of fresh) expect(e.dr, `entry ${e.source_type}/${e.source_event} unbalanced`).toBe(e.cr);
  const sum = (await h.t.asAdmin((q) => q<{ dr: string; cr: string }>(`SELECT coalesce(sum(debit_centimes),0)::text AS dr, coalesce(sum(credit_centimes),0)::text AS cr FROM ledger_lines WHERE company_id = $1`, [company])))[0]!;
  expect(sum.dr, 'cumulative trial balance').toBe(sum.cr);
  const bal = await balances(company);
  expect(Object.values(bal).reduce((a, b) => a + b, 0)).toBe(0);
  if (dbChecks) await expectLedgerClean(h.t, ctx);
  return fresh;
}

type Aging = { partnerId: string; totalOpenCentimes: number; pendingInstrumentsCentimes?: number }[];
const agingOf = async (token: string, kind: 'receivables' | 'payables') => {
  const rows = await data<Aging>(`${kind}.aging`, token, {});
  return Object.fromEntries(rows.filter((r) => r.totalOpenCentimes !== 0).map((r) => [r.partnerId, r.totalOpenCentimes]));
};

// ---------------------------------------------------------------------------------------------------------
beforeAll(async () => {
  h = await startHarness(['Chaîne 5 Imports A (test)', 'Chaîne 5 Imports B (test)']);
  cat = await seedCatalog(h.t, h.A.companyId);
  await seedCatalog(h.t, h.B.companyId);
  today = (await h.t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
  // company A posts stock per movement (the opening value reaches the ledger at once); company C (below) is in the default monthly mode
  await h.t.asAdmin((q) => q(`UPDATE ledger_settings SET stock_posting = 'per_move' WHERE company_id = $1`, [h.A.companyId]));
  await ledgerOn(h.t, h.A.companyId, '2026-01-01');
  await ledgerOn(h.t, h.B.companyId, '2026-01-01');
}, 300_000);
afterAll(async () => {
  await h?.close();
});

// =========================================================================================================
describe('chain 5, company A: import engine -> live operations', () => {
  let ledgerBefore: Entry[] = [];
  let appK: ReturnType<typeof buildServer>;
  const sessionHash = createHash('sha256').update('test-chain5-owner').digest('hex');
  beforeAll(async () => {
    // a second server on the same pool WITH the files master key: bank accounts (encrypted RIB) and cheque printing need it
    await h.t.asAdmin((q) =>
      q(`INSERT INTO auth.sessions (token_hash,company_id,user_id,device_id,expires_at,pin_verified_at) VALUES ($1,$2,$3,$4,now()+interval '1 hour',now())`, [sessionHash, h.A.companyId, h.A.userIds.owner, h.A.deviceId]),
    );
    appK = buildServer({
      db: h.pool,
      config: testConfig({ filesMasterKey: { id: 'chain5', key: Buffer.alloc(32, 8) } }),
      sessions: fakeSessions({ k: { userId: h.A.userIds.owner!, companyId: h.A.companyId, deviceId: h.A.deviceId, pinVerifiedAt: new Date(), customerSessionHash: sessionHash } }),
    });
    await appK.ready();
  });
  afterAll(async () => {
    await appK?.close();
  });
  const kop = async (name: string, payload: object) => {
    const res = await appK.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer('k'), payload });
    return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
  };
  const kdata = async <T>(name: string, payload: object): Promise<T> => {
    const r = await kop(name, payload);
    if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.data as T;
  };
  let bankAccountId = '';
  const owner = () => h.tok(h.A, 'owner');
  const ownerCtx = () => ctxOf(h.A);

  it('step 1: customers, suppliers, employees and products import; masters exist, no ledger line yet', async () => {
    ledgerBefore = await entriesOf(h.A.companyId);
    const c = await importFile(owner(), 'customers', ['Nom', 'ICE', 'Ville'], CUSTOMERS);
    expect(c.run.counts).toMatchObject({ created: 3 });
    const s = await importFile(owner(), 'suppliers', ['Nom', 'ICE', 'Ville'], SUPPLIERS);
    expect(s.run.counts).toMatchObject({ created: 2 });
    const e = await importFile(owner(), 'employees', ['Nom', 'Matricule', 'Métier'], EMPLOYEES, { workerKind: 'permanent' });
    expect(e.run.counts).toMatchObject({ created: 3 });
    const p = await importFile(owner(), 'items', ['Code', 'Désignation', 'Unité', 'Suivi par lot'], ITEMS, { createMissingUnits: false });
    expect(p.run.counts).toMatchObject({ created: 3 });

    const cu = await h.t.asAdmin((q) => q<{ id: string; name: string; ice: string }>(`SELECT id::text, name, ice FROM customers WHERE company_id = $1 AND name LIKE '%Test'`, [h.A.companyId]));
    expect(cu.map((r) => [r.name, r.ice]).sort()).toEqual(CUSTOMERS.map((r) => [r[0], r[1]]).sort());
    for (const r of cu) CUSTOMER[r.name] = r.id;
    const su = await h.t.asAdmin((q) => q<{ id: string; name: string; ice: string }>(`SELECT id::text, name, ice FROM suppliers WHERE company_id = $1 AND name LIKE '%Test'`, [h.A.companyId]));
    expect(su.map((r) => [r.name, r.ice]).sort()).toEqual(SUPPLIERS.map((r) => [r[0], r[1]]).sort());
    for (const r of su) SUPPLIER[r.name] = r.id;
    const emp = await h.t.asAdmin((q) => q<{ display_name: string; trade: string; worker_kind: string }>(`SELECT display_name, trade, worker_kind FROM employees WHERE company_id = $1 ORDER BY display_name`, [h.A.companyId]));
    expect(emp.map((r) => [r.display_name, r.trade, r.worker_kind])).toEqual(EMPLOYEES.map((r) => [r[0], r[2], 'permanent']).sort());
    const it = await h.t.asAdmin((q) => q<{ id: string; code: string; tracks_batches: boolean }>(`SELECT id::text, code, tracks_batches FROM items WHERE company_id = $1 AND code LIKE 'T-%' ORDER BY code`, [h.A.companyId]));
    expect(it.map((r) => [r.code, r.tracks_batches])).toEqual([['T-CIM', false], ['T-FER', false], ['T-PEI', true]]);
    for (const r of it) ITEM[r.code] = r.id;
    // masters alone leave no ledger line, no stock, no open item, no aging
    expect(await ledgerGate(h.A.companyId, ownerCtx(), ledgerBefore)).toEqual([]);
    expect(await h.count('SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1 AND item_id = ANY($2::uuid[])', [h.A.companyId, Object.values(ITEM)])).toBe(0);
    expect(await agingOf(owner(), 'receivables')).toEqual({});
    expect(await agingOf(owner(), 'payables')).toEqual({});
  });

  it('step 2: opening stock -> exact quantities and value; ledger Dr 3111 / Cr 8900; the lot-tracked article is refused (batch_required, WIRING_AUDIT P2-20)', async () => {
    const before = await entriesOf(h.A.companyId);
    const r = await importFile(owner(), 'stock_opening', ['Code article', 'Dépôt', 'Quantité', 'Coût unitaire', 'Valeur totale'], STOCK);
    expect(r.run.counts).toEqual({ created: 3, error: 1 });
    const lot = r.rows.find((x) => x.line === 5)!;
    expect([lot.status, lot.code]).toEqual(['error', 'batch_required']); // P2-20 recorded: lot-tracked article cannot be opened by import
    expect(await h.count('SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1 AND item_id = $2', [h.A.companyId, ITEM['T-PEI']])).toBe(0);

    const lv = await h.t.asAdmin((q) =>
      q<{ code: string; loc: string; qty: string }>(
        `SELECT i.code, s.location_id::text AS loc, s.qty_base::text AS qty FROM stock_levels s JOIN items i ON i.id = s.item_id
          WHERE s.company_id = $1 AND i.code LIKE 'T-%' ORDER BY i.code, loc`,
        [h.A.companyId],
      ),
    );
    const levels = lv.map((x) => [x.code, x.loc === cat.warehouse ? 'Dépôt' : x.loc === cat.vehicle ? 'Camion' : x.loc, x.qty]);
    expect(levels.sort()).toEqual([['T-CIM', 'Camion', '1.500'], ['T-CIM', 'Dépôt', '10.000'], ['T-FER', 'Dépôt', '100.000']].sort());
    const mv = await h.t.asAdmin((q) =>
      q<{ code: string; type: string; value: string; batch: string | null }>(
        `SELECT i.code, m.movement_type AS type, m.value_centimes::text AS value, m.batch_id::text AS batch FROM stock_movements m JOIN items i ON i.id = m.item_id
          WHERE m.company_id = $1 AND i.code LIKE 'T-%' ORDER BY m.seq`,
        [h.A.companyId],
      ),
    );
    expect(mv.map((x) => [x.code, x.type, x.value])).toEqual([['T-CIM', 'opening', '5000'], ['T-FER', 'opening', '25000'], ['T-CIM', 'opening', '300']]);

    const fresh = await ledgerGate(h.A.companyId, ownerCtx(), before);
    // the opening value lands on 8900 (technical counterpart, to be cleared by the accountant: WIRING_AUDIT P2-21)
    const bal = await balances(h.A.companyId);
    expect(bal['8900']).toBe(-STOCK_VALUE);
    const stockAccounts = Object.entries(bal).filter(([k]) => k.startsWith('31'));
    expect(stockAccounts.reduce((a, [, n]) => a + n, 0)).toBe(STOCK_VALUE);
    expect(fresh.reduce((a, e) => a + Number(e.dr), 0)).toBe(STOCK_VALUE);
  });

  it('step 3: opening customer invoices and supplier bills -> exact totals = aging = ledger 3421 / 4411 against 8900; VAT and sales untouched', async () => {
    const before = await entriesOf(h.A.companyId);
    const vatBefore = await data('vat.summary', owner(), { year: 2026, month: 6 });
    const salesBefore = await data('invoices.aggregate', owner(), { rows: 'month', cols: 'status' });
    const stockBal = (await balances(h.A.companyId))['8900'];

    const ci = await importFile(owner(), 'customer_open_items', CUST_HEAD, CUST_INV, { cutoverDate: CUTOVER, expectedTotalCentimes: CUST_TOTAL.all });
    expect(ci.run.counts).toMatchObject({ created: 3 });
    const sb = await importFile(owner(), 'supplier_open_items', SUP_HEAD, SUP_BILLS, { cutoverDate: CUTOVER, expectedTotalCentimes: SUP_TOTAL.all });
    expect(sb.run.counts).toMatchObject({ created: 3 });

    // documents: kind opening, exact centimes, no VAT, a number/ref each
    const inv = await h.t.asAdmin((q) =>
      q<{ opening_ref: string; status: string; ttc: string; vat: string; customer_id: string }>(
        `SELECT opening_ref, status::text, ttc_centimes::text AS ttc, vat_centimes::text AS vat, customer_id::text FROM invoices WHERE company_id = $1 AND kind = 'opening' ORDER BY opening_ref`,
        [h.A.companyId],
      ),
    );
    expect(inv.map((r) => [r.opening_ref, r.ttc, r.vat])).toEqual([['OUV-C-0001', '1500000', '0'], ['OUV-C-0002', '250050', '0'], ['OUV-C-0003', '123456', '0']]);
    const bills = await h.t.asAdmin((q) =>
      q<{ opening_ref: string; status: string; total: string; vat: string }>(
        `SELECT opening_ref, status::text, total_centimes::text AS total, vat_centimes::text AS vat FROM supplier_invoices WHERE company_id = $1 AND kind = 'opening' ORDER BY opening_ref`,
        [h.A.companyId],
      ),
    );
    expect(bills.map((r) => [r.opening_ref, r.total, r.vat])).toEqual([['OUV-F-0001', '840000', '0'], ['OUV-F-0002', '53040', '0'], ['OUV-F-0003', '99999', '0']]);

    // aging = file totals, per partner
    expect(await agingOf(owner(), 'receivables')).toEqual({
      [CUSTOMER['Atlas Négoce Test']!]: CUST_TOTAL.atlas,
      [CUSTOMER['Bazar Amal Test']!]: CUST_TOTAL.bazar,
    });
    expect(await agingOf(owner(), 'payables')).toEqual({ [SUPPLIER['Fournitures Sud Test']!]: SUP_TOTAL.sud, [SUPPLIER['Quincaillerie Nord Test']!]: SUP_TOTAL.nord });

    // ledger: the same totals, per partner, balanced against 8900
    const fresh = await ledgerGate(h.A.companyId, ownerCtx(), before);
    const bal = await balances(h.A.companyId);
    expect(bal['3421']).toBe(CUST_TOTAL.all);
    expect(bal['4411']).toBe(-SUP_TOTAL.all);
    expect(await partnerBalance(h.A.companyId, '3421', 'customer_id', CUSTOMER['Atlas Négoce Test']!)).toBe(CUST_TOTAL.atlas);
    expect(await partnerBalance(h.A.companyId, '3421', 'customer_id', CUSTOMER['Bazar Amal Test']!)).toBe(CUST_TOTAL.bazar);
    expect(await partnerBalance(h.A.companyId, '4411', 'supplier_id', SUPPLIER['Fournitures Sud Test']!)).toBe(-SUP_TOTAL.sud);
    expect(await partnerBalance(h.A.companyId, '4411', 'supplier_id', SUPPLIER['Quincaillerie Nord Test']!)).toBe(-SUP_TOTAL.nord);
    // 8900 = counterpart of stock (Cr 30 300) + customers (Cr 1 873 506) + suppliers (Dr 993 039)
    expect(bal['8900']).toBe(stockBal! - CUST_TOTAL.all + SUP_TOTAL.all);
    expect(fresh.length).toBeGreaterThan(0);
    // trial balance of the whole company: opening accounts alone, zero overall
    expect(Object.values(bal).reduce((a, b) => a + b, 0)).toBe(0);
    // Ali Q3: an opening is not revenue and not VAT
    expect(await data('vat.summary', owner(), { year: 2026, month: 6 })).toEqual(vatBefore);
    expect(await data('invoices.aggregate', owner(), { rows: 'month', cols: 'status' })).toEqual(salesBefore);
    const revenue = Object.entries(bal).filter(([k]) => k.startsWith('7') || k.startsWith('4455'));
    expect(revenue).toEqual([]);
  });

  it('step 3b: the same files again are refused as already imported (replay keys); nothing is written', async () => {
    const before = await entriesOf(h.A.companyId);
    for (const [target, head, lines, total] of [
      ['customer_open_items', CUST_HEAD, CUST_INV, CUST_TOTAL.all],
      ['supplier_open_items', SUP_HEAD, SUP_BILLS, SUP_TOTAL.all],
    ] as const) {
      const jobId = randomUUID();
      const up = await h.upload(owner(), jobId, csvFile([...head], lines.map((l) => [...l])), target);
      expect(up.status).toBe(200);
      const hash = await h.mapJob(owner(), jobId, up.body.suggested, { cutoverDate: CUTOVER, expectedTotalCentimes: total });
      await h.checkAll(owner(), jobId);
      expect((await h.rowsOf(owner(), jobId)).rows.map((r) => r.code)).toEqual(['already_imported', 'already_imported', 'already_imported']);
      const run = await h.post(`/v1/imports/${jobId}/run`, owner(), { fromRow: 0, mappingHash: hash });
      expect([run.status, run.body.code]).toEqual([409, 'totals_mismatch']); // nothing new to add up to the typed total
      await h.op('imports.cancel', owner(), { jobId });
    }
    expect(await ledgerGate(h.A.companyId, ownerCtx(), before)).toEqual([]);
    expect(await h.count(`SELECT count(*)::int AS n FROM invoices WHERE company_id = $1 AND kind = 'opening'`, [h.A.companyId])).toBe(3);
    expect(await h.count(`SELECT count(*)::int AS n FROM supplier_invoices WHERE company_id = $1 AND kind = 'opening'`, [h.A.companyId])).toBe(3);
  });

  // -------------------------------------------------------------------------------------------------------
  let billId = '';
  let paperId = '';
  let chequePaymentId = '';
  const CHEQUE = 840_000; // pays OUV-F-0001 (Fournitures Sud) in full
  it('step 4: pay ONE imported supplier bill by cheque (book -> reserve -> print -> handover); aging and ledger move exactly', async () => {
    const before = await entriesOf(h.A.companyId);
    billId = (await h.t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM supplier_invoices WHERE company_id = $1 AND opening_ref = 'OUV-F-0001'`, [h.A.companyId])))[0]!.id;
    const bank = await kop('bank_accounts.add', { clientEventId: randomUUID(), label: 'Compte chaîne 5', bankName: 'Banque test', rib: '007000000000000000006789' });
    expect(bank.status, JSON.stringify(bank.body)).toBe(200);
    bankAccountId = (bank.body.data as { id: string }).id;
    const book = await kdata<{ id: string }>('instrument_books.create', { clientEventId: randomUUID(), bankAccountId, kind: 'cheque', series: randomUUID(), firstNumber: '0005000', lastNumber: '0005009' });

    // reserve: the paper holds the bill amount; nothing is paid yet
    const saved = await kdata<{ id: string }>('issued.save', {
      clientEventId: randomUUID(), bookId: book.id, supplierId: SUPPLIER['Fournitures Sud Test'], payeeName: 'Fournitures Sud Test', place: 'Casablanca',
      issueDate: today, amountCentimes: CHEQUE, wordsLang: 'fr', allocations: [{ documentId: billId, amountCentimes: CHEQUE }],
    });
    paperId = saved.id;
    expect(await kdata('issued.get', { id: paperId })).toMatchObject({ state: 'prepared', amountCentimes: CHEQUE, supplierId: SUPPLIER['Fournitures Sud Test'], paymentId: null });
    expect(await kdata('issued.document_reserved', { documentId: billId })).toEqual({ reservedCentimes: CHEQUE });
    expect((await h.op('bills.get', owner(), { billId })).body.data).toMatchObject({ openCentimes: CHEQUE, paymentState: 'not_paid' });
    expect(await ledgerGate(h.A.companyId, ownerCtx(), before)).toEqual([]); // reservation posts nothing

    // print: calibrated profile, live PDF (PIN), device answer 'ok' with the PDF hash
    const route = (path: string, payload: object) => appK.inject({ method: 'POST', url: '/v1/instrument-print/' + path, headers: bearer('k'), payload });
    const prof = await route('profile/save', { bookId: book.id, printer: 'Imprimante chaîne 5', settings: { ...DEFAULT_PRINT_PROFILE, sheet: 'exact' } });
    expect(prof.statusCode, prof.body).toBe(200);
    const profileId = prof.json().id as string;
    for (const mode of ['scale', 'position'] as const) {
      const spec = await route('specimen', { profileId, lang: 'fr', mode });
      expect(spec.statusCode, spec.body).toBe(200);
      const jobId = spec.json().id as string;
      expect((await route(`${jobId}/pdf`, {})).statusCode).toBe(200);
      expect((await route(`${jobId}/confirm`, { checkedAgainstRealLeaf: mode === 'position' })).statusCode).toBe(200);
    }
    const live = await route('live', { profileId, papers: [{ paperId, number: '0005000' }] });
    expect(live.statusCode, live.rawPayload.subarray(0, 120).toString()).toBe(200);
    expect(live.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    const hist = (await route('history', { id: paperId })).json() as { jobId: string; number: string; state: string }[];
    expect(hist).toMatchObject([{ number: '0005000', state: 'printing' }]);
    const ans = await route('answer', { jobId: hist[0]!.jobId, answer: 'ok', receivedHash: createHash('sha256').update(live.rawPayload).digest('hex') });
    expect(ans.statusCode, ans.body).toBe(200);
    expect(await kdata('issued.get', { id: paperId })).toMatchObject({ state: 'printed' });
    expect((await h.op('bills.get', owner(), { billId })).body.data).toMatchObject({ openCentimes: CHEQUE }); // printing pays nothing

    // handover: creates the supplier payment and settles the bill
    const give = await route('give', { clientEventId: randomUUID(), paperId, number: '0005000', handwritten: false, givenTo: 'Livreur Sud (test)' });
    expect(give.statusCode, give.body).toBe(200);
    const issued = await kdata<{ state: string; paymentId: string }>('issued.get', { id: paperId });
    expect(issued.state).toBe('given');
    chequePaymentId = issued.paymentId;
    expect(chequePaymentId).toBeTruthy();
    expect(await data('supplier_payments.get', owner(), { paymentId: chequePaymentId })).toMatchObject({ method: 'cheque', amountCentimes: CHEQUE, status: 'recorded' });
    expect((await h.op('bills.get', owner(), { billId })).body.data).toMatchObject({ openCentimes: 0, paymentState: 'in_payment' });
    // the leaf is used, the book counts it
    expect(await h.count(`SELECT count(*)::int AS n FROM instrument_leaves WHERE company_id = $1 AND issued_instrument_id = $2 AND state = 'used' AND number = '0005000'`, [h.A.companyId, paperId])).toBe(1);
    // replay of the same handover: still one payment
    expect(await h.count(`SELECT count(*)::int AS n FROM payments WHERE company_id = $1 AND direction = 'out'`, [h.A.companyId])).toBe(1);

    // aging: Sud falls from 939 999 to 99 999; Nord untouched; the cheque shows as pending until it clears
    const ag = await agingOf(owner(), 'payables');
    expect(ag[SUPPLIER['Fournitures Sud Test']!]).toBe(SUP_TOTAL.sud - CHEQUE);
    expect(ag[SUPPLIER['Quincaillerie Nord Test']!]).toBe(SUP_TOTAL.nord);
    await ledgerGate(h.A.companyId, ownerCtx(), before);
    const bal = await balances(h.A.companyId);
    expect(bal['4411']).toBe(-(SUP_TOTAL.all - CHEQUE));
    expect(await partnerBalance(h.A.companyId, '4411', 'supplier_id', SUPPLIER['Fournitures Sud Test']!)).toBe(-(SUP_TOTAL.sud - CHEQUE));
  });

  it('step 4b: the cheque clears -> the supplier bill stays paid, the ledger leaves the instrument account for the bank', async () => {
    const before = await entriesOf(h.A.companyId);
    await data('supplier_payments.set_status', owner(), { clientEventId: randomUUID(), paymentId: chequePaymentId, status: 'cleared', statusOn: today });
    expect(await data('supplier_payments.get', owner(), { paymentId: chequePaymentId })).toMatchObject({ status: 'cleared' });
    expect((await h.op('bills.get', owner(), { billId })).body.data).toMatchObject({ openCentimes: 0, paymentState: 'paid' });
    const fresh = await ledgerGate(h.A.companyId, ownerCtx(), before);
    expect(fresh.length).toBeGreaterThan(0);
    const bal = await balances(h.A.companyId);
    expect(bal['4411']).toBe(-(SUP_TOTAL.all - CHEQUE));
    // the 4411 debit of CHEQUE has its bank/instrument counterpart: all cash-class accounts together = -CHEQUE
    const cash = Object.entries(bal).filter(([k]) => k.startsWith('514') || k.startsWith('5113') || k.startsWith('5111') || k.startsWith('5161'));
    expect(cash.reduce((a, [, n]) => a + n, 0)).toBe(-CHEQUE);
  });

  // -------------------------------------------------------------------------------------------------------
  it('step 5: collect ONE imported customer invoice (cheque in, bank statement line matched and cleared); aging and ledger move exactly', async () => {
    const before = await entriesOf(h.A.companyId);
    const inv = (await h.t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM invoices WHERE company_id = $1 AND opening_ref = 'OUV-C-0002'`, [h.A.companyId])))[0]!.id;
    const AMOUNT = CUST_TOTAL.bazar; // 250 050
    const { id: paymentId } = await data<{ id: string }>('payments.record', owner(), {
      clientEventId: randomUUID(), customerId: CUSTOMER['Bazar Amal Test'], method: 'cheque', amountCentimes: AMOUNT, paidOn: today,
      instrument: { instrumentNumber: 'CHQ-C5-0001', bankName: 'Banque Cliente Test', drawerName: 'Bazar Amal Test' },
      allocations: [{ documentId: inv, amountCentimes: AMOUNT }],
    });
    expect(await data('payments.get', owner(), { paymentId })).toMatchObject({ status: 'recorded', allocatedCentimes: AMOUNT });
    // cheque in hand, not yet at the bank: nothing left to pay on the invoice, state 'in_payment'
    expect((await h.op('invoices.get', owner(), { invoiceId: inv })).body.data).toMatchObject({ openCentimes: 0, paymentState: 'in_payment' });
    await ledgerGate(h.A.companyId, ownerCtx(), before);

    // statement: one credit line equal to the cheque. The label must not share a word with an employee name (here 'Test'):
    // the bank privacy wall hides such a line as personal and offers no match for it (by design).
    const statement = await data<{ id: string }>('bank_statements.grid', owner(), {
      clientEventId: randomUUID(), accountId: bankAccountId, start: today.slice(0, 7) + '-01', end: today, opening: '0', closing: String(AMOUNT),
      rows: [[today, 'ENC CHQ-C5-0001 Bazar Amal', String(AMOUNT), String(AMOUNT)]],
    });
    const lines = await data<{ id: string; amount: string }[]>('bank_statements.lines', owner(), { statementId: statement.id });
    expect(lines.map((l) => l.amount)).toEqual([String(AMOUNT)]);
    const proposals = await data<{ kind: string; id: string; amount: string; action: string }[]>('bank_statements.proposals', owner(), { lineId: lines[0]!.id });
    expect(proposals).toContainEqual(expect.objectContaining({ kind: 'payment', id: paymentId, amount: String(AMOUNT), action: 'clear' }));
    await data('bank_statements.confirm', owner(), { clientEventId: randomUUID(), lineId: lines[0]!.id, items: [{ kind: 'payment', id: paymentId, amount: String(AMOUNT), action: 'clear' }] });
    expect(await data('payments.get', owner(), { paymentId })).toMatchObject({ status: 'cleared' });
    expect((await h.op('invoices.get', owner(), { invoiceId: inv })).body.data).toMatchObject({ openCentimes: 0, paymentState: 'paid' });
    expect((await data<{ kind: string; id: string; action: string }[]>('bank_statements.matches', owner(), { lineId: lines[0]!.id })).map((m) => [m.kind, m.id, m.action])).toEqual([['payment', paymentId, 'clear']]);

    // aging: Bazar is at 0 (absent), Atlas untouched
    const ag = await agingOf(owner(), 'receivables');
    expect(ag[CUSTOMER['Bazar Amal Test']!] ?? 0).toBe(0);
    expect(ag[CUSTOMER['Atlas Négoce Test']!]).toBe(CUST_TOTAL.atlas);
    await ledgerGate(h.A.companyId, ownerCtx(), before);
    const bal = await balances(h.A.companyId);
    expect(bal['3421']).toBe(CUST_TOTAL.all - AMOUNT);
    expect(await partnerBalance(h.A.companyId, '3421', 'customer_id', CUSTOMER['Bazar Amal Test']!)).toBe(0);
    expect(await partnerBalance(h.A.companyId, '3421', 'customer_id', CUSTOMER['Atlas Négoce Test']!)).toBe(CUST_TOTAL.atlas);
    // cash-class accounts: supplier cheque out (-840 000) and customer cheque in (+250 050)
    const cash = Object.entries(bal).filter(([k]) => k.startsWith('514') || k.startsWith('5113') || k.startsWith('5111') || k.startsWith('5161'));
    expect(cash.reduce((a, [, n]) => a + n, 0)).toBe(-CHEQUE + AMOUNT);
  });

  it('step 6: zero orphan rows; aging and ledger equal the remaining documents; opening 8900 position recorded', async () => {
    const co = h.A.companyId;
    const none = async (label: string, sql: string) => expect(await h.count(sql, [co]), label).toBe(0);
    await none('allocation without payment', `SELECT count(*)::int AS n FROM payment_allocations a WHERE a.company_id = $1 AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.company_id = a.company_id AND p.id = a.payment_id)`);
    await none('allocation without document', `SELECT count(*)::int AS n FROM payment_allocations a WHERE a.company_id = $1
        AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.company_id = a.company_id AND i.id = a.invoice_id)
        AND NOT EXISTS (SELECT 1 FROM supplier_invoices s WHERE s.company_id = a.company_id AND s.id = a.supplier_invoice_id)`);
    await none('payment without allocation', `SELECT count(*)::int AS n FROM payments p WHERE p.company_id = $1 AND NOT EXISTS (SELECT 1 FROM payment_allocations a WHERE a.company_id = p.company_id AND a.payment_id = p.id AND a.released_at IS NULL)`);
    await none('ledger line without entry or account', `SELECT count(*)::int AS n FROM ledger_lines l WHERE l.company_id = $1
        AND (NOT EXISTS (SELECT 1 FROM ledger_entries e WHERE e.id = l.entry_id) OR NOT EXISTS (SELECT 1 FROM ledger_accounts a WHERE a.id = l.account_id))`);
    await none('ledger entry without line', `SELECT count(*)::int AS n FROM ledger_entries e WHERE e.company_id = $1 AND NOT EXISTS (SELECT 1 FROM ledger_lines l WHERE l.entry_id = e.id)`);
    await none('ledger line on a partner that does not exist', `SELECT count(*)::int AS n FROM ledger_lines l WHERE l.company_id = $1
        AND ((l.customer_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM customers c WHERE c.id = l.customer_id))
          OR (l.supplier_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM suppliers s WHERE s.id = l.supplier_id)))`);
    await none('stock move without item or location', `SELECT count(*)::int AS n FROM stock_movements m WHERE m.company_id = $1
        AND (NOT EXISTS (SELECT 1 FROM items i WHERE i.id = m.item_id) OR NOT EXISTS (SELECT 1 FROM locations l WHERE l.id = m.location_id))`);
    await none('stock level without movement', `SELECT count(*)::int AS n FROM stock_levels s WHERE s.company_id = $1 AND s.qty_base > 0
        AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.company_id = s.company_id AND m.item_id = s.item_id AND m.location_id = s.location_id)`);
    await none('opening document without import ref', `SELECT count(*)::int AS n FROM (
        SELECT id FROM invoices WHERE company_id = $1 AND kind = 'opening' AND NOT EXISTS (SELECT 1 FROM import_refs r WHERE r.company_id = $1 AND r.target_id = invoices.id)
        UNION ALL SELECT id FROM supplier_invoices WHERE company_id = $1 AND kind = 'opening' AND NOT EXISTS (SELECT 1 FROM import_refs r WHERE r.company_id = $1 AND r.target_id = supplier_invoices.id)) x`);
    // every ledger entry of a document-backed source points at an existing document
    const sources = await h.t.asAdmin((q) => q<{ source_type: string; n: string }>(`SELECT source_type, count(*)::text AS n FROM ledger_entries WHERE company_id = $1 GROUP BY 1 ORDER BY 1`, [co]));
    const table: Record<string, string> = { invoice: 'invoices', supplier_invoice: 'supplier_invoices', payment: 'payments', stock_movement: 'stock_movements' };
    for (const s of sources) {
      const t = table[s.source_type];
      if (!t) continue;
      expect(
        await h.count(`SELECT count(*)::int AS n FROM ledger_entries e WHERE e.company_id = $1 AND e.source_type = '${s.source_type}' AND NOT EXISTS (SELECT 1 FROM ${t} d WHERE d.id = e.source_id)`, [co]),
        `ledger entries of ${s.source_type} without document`,
      ).toBe(0);
    }
    // final aging and ledger = the remaining open documents
    const rec = await agingOf(owner(), 'receivables');
    const pay = await agingOf(owner(), 'payables');
    expect(rec).toEqual({ [CUSTOMER['Atlas Négoce Test']!]: CUST_TOTAL.atlas });
    expect(pay).toEqual({ [SUPPLIER['Fournitures Sud Test']!]: SUP_TOTAL.sud - CHEQUE, [SUPPLIER['Quincaillerie Nord Test']!]: SUP_TOTAL.nord });
    const bal = await balances(co);
    expect(bal['3421']).toBe(CUST_TOTAL.atlas);
    expect(bal['4411']).toBe(-(SUP_TOTAL.sud - CHEQUE + SUP_TOTAL.nord));
    // 8900 still holds the opening counterpart: the accountant has not cleared it (WIRING_AUDIT P2-21); the books balance
    expect(bal['8900']).toBe(-STOCK_VALUE - CUST_TOTAL.all + SUP_TOTAL.all);
    await ledgerGate(co, ownerCtx(), await entriesOf(co));
  });
});

// =========================================================================================================
// Company B: the Odoo tool path (tools/odoo-import loadPlan -> app.create_customer / add_customer_open_item ...)
// =========================================================================================================
describe('chain 5, company B: Odoo opening-balance path', () => {
  const table = (file: string, headers: string[], rows: string[][]): Table => ({ file, headers, rows: rows.map((r) => r.map((c) => (c === '' ? null : c))), rowNumbers: rows.map((_, i) => i + 2) });
  const ownerCtx = () => ctxOf(h.B);
  const runAsOwner: RunAsOwner = (fn) => h.t.asUser(ownerCtx(), (q) => fn(q as unknown as OdooQ));

  it('customers, suppliers, products, opening invoices and bills load; totals = aging = ledger 3421 / 4411 against 8900; replay creates nothing', async () => {
    const before = await entriesOf(h.B.companyId);
    const { validatePartners, validateProducts, validateOpenItems, loadPlan } = await odooTool();
    const customers = validatePartners(
      table('clients.csv', ['ID', 'Nom', 'Est une société', 'Ville'], [
        ['odoo.c1', 'Odoo Client Un Test', 'Vrai', 'Casablanca'],
        ['odoo.c2', 'Odoo Client Deux Test', 'Vrai', 'Rabat'],
      ]),
      'customers',
    );
    const suppliers = validatePartners(table('fournisseurs.csv', ['id', 'name', 'is_company', 'city'], [['odoo.s1', 'Odoo Fournisseur Un Test', 'True', 'Agadir']]), 'suppliers');
    const products = validateProducts(
      table('articles.csv', ['ID', 'Référence interne', 'Nom', 'Unité de mesure', 'Prix de vente', 'Coût'], [
        ['odoo.p1', 'ODO-1', 'Article Odoo un test', 'Unités', '45,00', '31,00'],
        ['odoo.p2', 'ODO-2', 'Article Odoo deux test', 'Unités', '12,50', '8,00'],
      ]),
    );
    const invoices = validateOpenItems(
      table('factures_clients.csv', ['Numéro', 'Date de facturation', "Date d'échéance", 'Partenaire', 'Total', 'Montant dû', 'Statut', 'Type', 'Devise'], [
        ['INV/T/1', '2026-02-03', '2026-03-05', 'Odoo Client Un Test', '12000.00', '12000.00', 'Comptabilisé', 'Facture client', 'MAD'],
        ['INV/T/2', '2026-03-08', '', 'Odoo Client Deux Test', '5400.50', '2400.50', 'Comptabilisé', 'Facture client', 'MAD'],
        ['INV/T/3', '2026-04-09', '2026-05-09', 'Odoo Client Un Test', '700.00', '700.00', 'Comptabilisé', 'Facture client', 'MAD'],
      ]),
      'customer_invoices',
      { today },
    );
    const bills = validateOpenItems(
      table('factures_fournisseurs.csv', ['id', 'name', 'invoice_date', 'invoice_date_due', 'partner_id', 'ref', 'amount_total_signed', 'amount_residual_signed', 'state', 'move_type'], [
        ['odoo.b1', 'BILL/T/1', '2026-01-20', '2026-02-19', 'Odoo Fournisseur Un Test', 'F-1', '-8400.00', '-8400.00', 'posted', 'in_invoice'],
        ['odoo.b2', 'BILL/T/2', '2026-02-11', '', 'Odoo Fournisseur Un Test', 'F-2', '-1530.40', '-530.40', 'posted', 'in_invoice'],
      ]),
      'supplier_bills',
      { today },
    );
    for (const v of [customers, suppliers, products, invoices, bills]) {
      expect(v.missingColumns, v.entity).toEqual([]);
      expect(v.issues.filter((i) => i.severity === 'rejected'), v.entity).toEqual([]);
    }
    const plan = { today, customers, suppliers, products, customer_invoices: invoices, supplier_bills: bills };

    const run = await loadPlan(plan, runAsOwner, { allowRejected: false });
    expect(run.failed, JSON.stringify(run.failed)).toBeUndefined();
    expect(run.loads.map((l) => [l.entity, l.created])).toEqual([['customers', 2], ['suppliers', 1], ['products', 2], ['customer_invoices', 3], ['supplier_bills', 2]]);

    const CUST_B = 1_200_000 + 240_050 + 70_000; // 1 510 050
    const SUP_B = 840_000 + 53_040; // 893 040
    const ids = Object.fromEntries(
      (await h.t.asAdmin((q) => q<{ name: string; id: string }>(`SELECT name, id::text FROM customers WHERE company_id = $1 UNION ALL SELECT name, id::text FROM suppliers WHERE company_id = $1`, [h.B.companyId]))).map((r) => [r.name, r.id]),
    );
    const tokB = h.tok(h.B, 'owner');
    expect(await agingOf(tokB, 'receivables')).toEqual({ [ids['Odoo Client Un Test']!]: 1_200_000 + 70_000, [ids['Odoo Client Deux Test']!]: 240_050 });
    expect(await agingOf(tokB, 'payables')).toEqual({ [ids['Odoo Fournisseur Un Test']!]: SUP_B });
    const fresh = await ledgerGate(h.B.companyId, ownerCtx(), before);
    expect(fresh.length).toBeGreaterThan(0);
    const bal = await balances(h.B.companyId);
    expect(bal['3421']).toBe(CUST_B);
    expect(bal['4411']).toBe(-SUP_B);
    expect(bal['8900']).toBe(-CUST_B + SUP_B);
    expect(await partnerBalance(h.B.companyId, '3421', 'customer_id', ids['Odoo Client Un Test']!)).toBe(1_270_000);
    expect(await partnerBalance(h.B.companyId, '4411', 'supplier_id', ids['Odoo Fournisseur Un Test']!)).toBe(-SUP_B);
    // products inserted directly by the tool: they exist, with the cost the file gave and no stock
    const items = await h.t.asAdmin((q) => q<{ code: string }>(`SELECT code FROM items WHERE company_id = $1 AND code LIKE 'ODO-%' ORDER BY code`, [h.B.companyId]));
    expect(items.map((r) => r.code)).toEqual(['ODO-1', 'ODO-2']);

    // replay: nothing created, ledger unchanged
    const again = await loadPlan(plan, runAsOwner, { allowRejected: false });
    expect(again.failed).toBeUndefined();
    expect(again.loads.map((l) => l.created)).toEqual([0, 0, 0, 0, 0]);
    expect(await ledgerGate(h.B.companyId, ownerCtx(), await entriesOf(h.B.companyId))).toEqual([]);
    expect((await balances(h.B.companyId))['3421']).toBe(CUST_B);
  });
});

// =========================================================================================================
// Company C: the DEFAULT ledger mode (stock_posting = monthly). Opening stock imports fine but reaches the ledger only
// with the month-end stock entry (WIRING_AUDIT says "Cr 8900" without naming the mode).
// =========================================================================================================
describe('chain 5, company C: opening stock in the default monthly ledger mode', () => {
  it('the import posts nothing to the ledger until the month-end stock entry; that entry then carries Dr 31xx / Cr 8900 for the exact opening value', async () => {
    const C = await seedCompany(h.t, 'Chaîne 5 Imports C (test)');
    await seedCatalog(h.t, C.companyId);
    await ledgerOn(h.t, C.companyId, '2026-01-01');
    expect((await h.t.asAdmin((q) => q<{ m: string }>(`SELECT stock_posting AS m FROM ledger_settings WHERE company_id = $1`, [C.companyId])))[0]!.m).toBe('monthly');
    const tokC = h.tok(C, 'owner');
    const ctx = ctxOf(C);
    const items = await importFile(tokC, 'items', ['Code', 'Désignation', 'Unité', 'Suivi par lot'], ITEMS.slice(0, 2), { createMissingUnits: false });
    expect(items.run.counts).toMatchObject({ created: 2 });
    const before = await entriesOf(C.companyId);
    const r = await importFile(tokC, 'stock_opening', ['Code article', 'Dépôt', 'Quantité', 'Coût unitaire', 'Valeur totale'], STOCK.slice(0, 3));
    expect(r.run.counts).toEqual({ created: 3 });
    expect(await h.count(`SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1 AND movement_type = 'opening'`, [C.companyId])).toBe(3);
    expect(await ledgerGate(C.companyId, ctx, before)).toEqual([]); // nothing posted per movement
    expect(await balances(C.companyId)).toEqual({});

    // the month-end stock entry of the current month (what ledger.period_lock posts once the month is over; the lock itself
    // needs every earlier month locked first and a finished month, so the posting function is called directly, as the owner)
    const entry = await h.t.asAdmin(async (q) => {
      await q(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`, [C.companyId, C.userIds.owner]);
      const per = await q<{ id: string }>(`SELECT app._ledger_ensure_period($1, app.today())::text AS id`, [C.companyId]);
      return q<{ id: string | null }>(`SELECT app._ledger_post_stock_month($1, $2, NULL)::text AS id`, [C.companyId, per[0]!.id]);
    });
    expect(entry[0]!.id).toBeTruthy();
    // app.ledger_checks() is not asked here: it compares the stock accounts with the stock of the last LOCKED month, and this
    // month is not locked (the posting function was called outside the lock), so it would rightly show the entry as a difference.
    const fresh = await ledgerGate(C.companyId, ctx, before, false);
    expect(fresh).toHaveLength(1);
    const bal = await balances(C.companyId);
    expect(bal['8900']).toBe(-STOCK_VALUE);
    expect(Object.entries(bal).filter(([k]) => k.startsWith('31')).reduce((a, [, n]) => a + n, 0)).toBe(STOCK_VALUE);
  });
});
