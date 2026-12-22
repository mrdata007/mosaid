// The accountant workbook holds only booked documents, one kind per sheet (lead ruling 2026-11-26, PR #54 review):
//   Factures fournisseurs = confirmed supplier invoices only; Avoirs fournisseurs = confirmed supplier credit notes;
//   Soldes d'ouverture = opening customer invoices and opening supplier bills; drafts, proposals, rejected,
//   bounced and cancelled documents nowhere; every sheet reconciles with the tax report sheet of the period.
// Period March 2025, fixed past dates, test values only. Hand-computed:
//   supplier invoice 10,000.00 DH TTC (VAT 1,666.67) and supplier credit note 2,000.00 DH (VAT 333.33);
//   customer invoice 3 CHAIR at 100.00 TTC = 300.00 (VAT 50.00), credit note 1 CHAIR = 100.00 (VAT 16.67);
//   expense 240.00 (VAT 40.00, recoverable: its supplier has an ICE and an IF, 1599); expense 120.00 without a supplier (VAT
//   20.00 on the receipt, none recoverable, 1600); customer transfer 150.00 kept, cheque 50.00 bounced left out; supplier transfer 600.00.
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { readSheet } from 'read-excel-file/node';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { approveInvoiceText, chairLine, seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { giveFixtureSupplierTaxId } from '../../db/test/fixtures/ledger-expense.js';
import { mapDbError } from '../src/errors.js';
import { registerExportRoutes } from '../src/export/routes.js';
import { reportData } from '../src/export/reports.js';
import type { BatchTx } from '../src/executor.js';
import { webCookies } from '../src/http.js';
import { bearer, fakeSessions, poolFor } from './helpers.js';

let t: TestDb;
let c: InvoicingCo;
let pool: ReturnType<typeof poolFor>;
let book: Buffer;
const app = Fastify();
const now = () => new Date(Date.UTC(2026, 10, 26, 23, 30));
// Morocco is on GMT (UTC+0) for good since 20/09/2026 (tzdata 2026c). A machine with older time-zone data
// still says UTC+1; the live server and CI have the new data.
const CASA_NEW_RULE = (process.versions.tz ?? '') >= '2026c';

async function val<T>(u: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(u, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Atelier Dossier');
  await giveFixtureSupplierTaxId(t, c.p.supplier);
  pool = poolFor(t);
  const office = c.as('office'),
    admin = c.as('admin');
  await t.asUser(c.as('owner'), (q) =>
    q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 10, 380000, 'test', NULL)`, [c.chair, c.cat.warehouse]),
  );
  const invoice = async (qty: number, date: string, post: boolean, first = false) => {
    const id = await val<string>(office, 'SELECT app.create_invoice($1, $2::jsonb, $3::date)::text AS v', [
      c.p.customer,
      JSON.stringify([chairLine(c, qty, 10000)]),
      date,
    ]);
    if (first) await approveInvoiceText(t, c, id);
    if (post) await t.asUser(office, (q) => q('SELECT app.post_invoice($1, $2)', [id, c.cat.warehouse]));
    return id;
  };
  const inv = await invoice(3, '2025-03-05', true, true);
  const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
  const cn = await val<string>(office, `SELECT app.create_credit_note($1, $2::jsonb, '2025-03-20')::text AS v`, [
    inv,
    JSON.stringify([{ invoice_line_id: line, qty: 1 }]),
  ]);
  await t.asUser(office, (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]));
  await invoice(1, '2025-03-25', false); // a draft: nowhere
  await invoice(1, '2025-04-02', true); // after the period
  await t.asUser(office, (q) => q(`SELECT app.set_customer_opening_balance($1, 250000, '2025-01-15')`, [c.p.customer]));
  await t.asUser(admin, (q) => q(`SELECT app.set_supplier_opening_balance($1, 500000, '2025-01-15')`, [c.p.supplier]));

  const pay = (method: string, amount: number, on: string, instrument: object = {}) =>
    val<string>(office, `SELECT app.record_customer_payment($1, $2::app.payment_method, $3, $4::date, $5::jsonb, NULL, $6::jsonb)::text AS v`, [
      c.p.customer,
      method,
      amount,
      on,
      JSON.stringify(instrument),
      JSON.stringify([{ document_id: inv, amount_centimes: amount }]),
    ]);
  await pay('transfer', 15000, '2025-03-08');
  const cheque = await pay('cheque', 5000, '2025-03-09', { number: 'CH-77' });
  await t.asUser(office, (q) => q(`SELECT app.set_payment_status($1, 'bounced', '2025-03-15')`, [cheque]));

  const bill = async (ref: string, date: string, total: number, vat: number, kind: 'invoice' | 'credit_note', confirm: boolean) => {
    const id = await val<string>(admin, `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, $4)::text AS v`, [
      randomUUID(),
      JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: ref, invoice_date: date, total_centimes: total, vat_centimes: vat }),
      JSON.stringify([{ description: 'Service', line_total_centimes: total, vat_centimes: vat, vat_rate_bp: 2000 }]),
      kind,
    ]);
    if (confirm) await t.asUser(admin, (q) => q('SELECT app.confirm_supplier_invoice($1)', [id]));
    return id;
  };
  const sinv = await bill('F-10000', '2025-03-10', 1_000_000, 166_667, 'invoice', true);
  await bill('AV-2000', '2025-03-18', 200_000, 33_333, 'credit_note', true);
  await bill('F-PROP', '2025-03-12', 50_000, 8_333, 'invoice', false); // proposed: nowhere
  await t.asUser(admin, (q) =>
    q(`SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'transfer', 60000, '2025-03-28', '{}'::jsonb, NULL, $2::jsonb)`, [
      c.p.supplier,
      JSON.stringify([{ document_id: sinv, amount_centimes: 60000 }]),
    ]),
  );

  const expense = async (date: string | null, decide: 'confirm' | 'reject' | null, supplier: string | null = c.p.supplier, total = 24000, vat = 4000) => {
    const id = await val<string>(c.as('driver'), `SELECT app.propose_expense($1, 'test/t.jpg', NULL, $2::jsonb)::text AS v`, [
      randomUUID(),
      JSON.stringify({ total_centimes: total, vat_centimes: vat }),
    ]);
    if (decide === 'confirm') await t.asUser(admin, (q) => q(`SELECT app.confirm_expense($1, $2::jsonb)`, [id, JSON.stringify({ expense_date: date, paid_from: 'bank', supplier_id: supplier })]));
    if (decide === 'reject') await t.asUser(admin, (q) => q('SELECT app.reject_expense($1)', [id]));
  };
  await expense('2025-03-12', 'confirm');
  await expense('2025-03-14', 'confirm', null, 12000, 2000); // no supplier: its VAT cannot be claimed
  await expense('2025-04-12', 'confirm'); // after the period
  await expense(null, null); // proposed: nowhere
  await expense(null, 'reject'); // rejected: nowhere

  app.setErrorHandler((err, _req, reply) => {
    const mapped = mapDbError(err);
    if (!mapped) console.error(err);
    return reply.code(mapped?.status ?? 500).send({ code: mapped?.code ?? 'internal' });
  });
  const sessions = fakeSessions({ owner: { userId: c.co.userIds.owner, companyId: c.co.companyId, deviceId: c.co.deviceId, pinVerifiedAt: now() } });
  registerExportRoutes(app, { pool, sessions, now, cookies: webCookies(false) });
  await app.ready();
  const res = await app.inject({
    method: 'POST',
    url: '/v1/export/accountant',
    payload: { from: '2025-03-01', to: '2025-03-31', lang: 'fr' },
    headers: bearer('owner'),
  });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  book = res.rawPayload;
}, 120_000);

afterAll(async () => {
  await app.close();
  await pool?.end();
  await t?.db.close();
});

type Cell = string | number | boolean | Date | null;
/** A sheet's data rows as objects keyed by the French header (the live SUBTOTAL row left out: it has no id). */
async function sheet(name: string, key = 'Identifiant'): Promise<Record<string, Cell>[]> {
  const [head, ...rows] = (await readSheet(book, name)) as Cell[][];
  return rows.map((r) => Object.fromEntries(head!.map((h, i) => [String(h), r[i] ?? null]))).filter((r) => r[key] != null);
}
/** Sum of a money column in centimes (cells hold dirhams with two decimals). */
const centimes = (rows: Record<string, Cell>[], col: string) => rows.reduce((n, r) => n + Math.round(Number(r[col] ?? 0) * 100), 0);

it('Factures fournisseurs holds the 10,000 invoice only; Avoirs fournisseurs the 2,000 credit note (with a Type column)', async () => {
  const bills = await sheet('Factures fournisseurs');
  expect(bills.map((r) => [r['Référence fournisseur'], r['Type'], r['Total TTC'], r['Statut']])).toEqual([['F-10000', 'Facture', 10000, 'Comptabilisé']]);
  const credits = await sheet('Avoirs fournisseurs');
  expect(credits.map((r) => [r['Référence fournisseur'], r['Type'], r['Total TTC']])).toEqual([['AV-2000', 'Avoir', 2000]]);
});

it("Soldes d'ouverture holds the opening customer invoice and the opening supplier bill, out of the normal sheets", async () => {
  const open = await sheet("Soldes d'ouverture");
  expect(open.map((r) => [r['Type'], r['Montant'], r['Date']])).toEqual([
    ['Client', 2500, new Date('2025-01-15T00:00:00Z')],
    ['Fournisseur', 5000, new Date('2025-01-15T00:00:00Z')],
  ]);
  const ids = new Set(open.map((r) => r['Identifiant']));
  for (const name of ['Factures clients', 'Avoirs clients', 'Factures fournisseurs', 'Avoirs fournisseurs']) {
    expect((await sheet(name)).some((r) => ids.has(r['Identifiant'])), name).toBe(false);
  }
});

it('only booked documents of the period: no draft, proposal, rejected expense, bounced cheque or April document', async () => {
  const invoices = await sheet('Factures clients');
  expect(invoices.map((r) => [r['Total TTC'], r['Statut']])).toEqual([[300, 'Comptabilisé']]);
  expect((await sheet('Avoirs clients')).map((r) => r['Total TTC'])).toEqual([100]);
  expect((await sheet('Paiements clients')).map((r) => r['Montant'])).toEqual([150]);
  expect((await sheet('Paiements fournisseurs')).map((r) => r['Montant'])).toEqual([600]);
  const expenses = await sheet('Dépenses', 'Date');
  expect(expenses.map((r) => [r['Total TTC'], r['TVA sur le reçu'], r['TVA récupérable'], r['Statut']])).toEqual([
    [120, 20, 0, 'Comptabilisé'],
    [240, 40, 40, 'Comptabilisé'],
  ]);
  expect(Object.keys(expenses[0]!)).not.toContain('TVA'); // never one figure for the two (1600)
});

it('every document sheet reconciles with the tax report sheet, centime for centime', async () => {
  const tax = (await sheet('Rapport de taxes', 'Rubrique')).filter((r) => r['Rubrique'] === 'TVA sur pièces');
  const taxVat = (source: string) => centimes(tax.filter((r) => r['Source'] === source), 'TVA');
  const taxBase = (source: string) => centimes(tax.filter((r) => r['Source'] === source), 'Base HT');
  const inv = await sheet('Factures clients'),
    cn = await sheet('Avoirs clients'),
    bills = await sheet('Factures fournisseurs'),
    credits = await sheet('Avoirs fournisseurs'),
    exp = await sheet('Dépenses', 'Date');
  expect(taxVat('Factures clients')).toBe(centimes(inv, 'TVA'));
  expect(taxBase('Factures clients')).toBe(centimes(inv, 'Montant HT'));
  expect(taxVat('Avoirs clients')).toBe(-centimes(cn, 'TVA'));
  expect(taxBase('Avoirs clients')).toBe(-centimes(cn, 'Montant HT'));
  expect(taxVat('Factures fournisseurs')).toBe(centimes(bills, 'TVA'));
  expect(taxBase('Factures fournisseurs')).toBe(centimes(bills, 'Total TTC') - centimes(bills, 'TVA'));
  expect(taxVat('Avoirs fournisseurs')).toBe(-centimes(credits, 'TVA'));
  expect(taxVat('Dépenses')).toBe(centimes(exp, 'TVA récupérable'));
  // the hand-computed figures behind it
  expect([centimes(inv, 'TVA'), centimes(cn, 'TVA'), centimes(bills, 'TVA'), centimes(credits, 'TVA'), centimes(exp, 'TVA récupérable')]).toEqual([
    5000, 1667, 166_667, 33_333, 4000,
  ]);
  expect(centimes(exp, 'TVA sur le reçu')).toBe(6000);
  expect(new Set(tax.map((r) => r['Source']))).toEqual(
    new Set(['Factures clients', 'Avoirs clients', 'Factures fournisseurs', 'Avoirs fournisseurs', 'Dépenses']),
  );
});

it('in Arabic too, the expenses sheet names both VAT figures (1600)', async () => {
  const res = await app.inject({
    method: 'POST',
    url: '/v1/export/accountant',
    payload: { from: '2025-03-01', to: '2025-03-31', lang: 'ar' },
    headers: bearer('owner'),
  });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  const [head, first] = (await readSheet(res.rawPayload, 'المصاريف')) as Cell[][];
  expect(['المجموع مع الضريبة', 'الضريبة حسب الوصل', 'الضريبة القابلة للاسترجاع'].map((name) => first![head!.indexOf(name)])).toEqual([120, 20, 0]);
});

it('Lisez-moi: generated at the Casablanca time, with the row counts of every sheet', async () => {
  const readme = await sheet('Lisez-moi', 'Rubrique');
  expect(readme.find((r) => r['Rubrique'] === 'Généré le')?.['Valeur']).toBe(CASA_NEW_RULE ? '26/11/2026 23:30:00' : '27/11/2026 00:30:00');
  expect(readme.find((r) => r['Rubrique'] === 'Factures fournisseurs')?.['Lignes']).toBe(1);
  expect(readme.find((r) => r['Rubrique'] === "Soldes d'ouverture")?.['Lignes']).toBe(2);
});

it('tax report period label: { year, month } -> 2025-03, { from, to } -> both days', async () => {
  const tx = { run: async () => ({ lines: [], settled: [] }) } as unknown as BatchTx;
  expect((await reportData(tx, 'tax_report', { year: 2025, month: 3 }, 'fr', '2026-11-26')).period).toBe('2025-03');
  expect((await reportData(tx, 'tax_report', { from: '2025-03-05', to: '2025-03-10' }, 'fr', '2026-11-26')).period).toBe('2025-03-05 – 2025-03-10');
});
