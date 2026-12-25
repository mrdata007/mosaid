// Block D (D1, D2, D3, D4, D6) API integration tests.
// Test companies and amounts are made up.
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync, inflateSync } from 'node:zlib';
import { readSheet } from 'read-excel-file/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { approveInvoiceText, chairLine, seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import { runOp, type Session, type SessionResolver } from '../src/executor.js';
import { openingVatNotes } from '../src/export/reports.js';
import { legalLines, nameIncludesForm, partyOf, renderPdf } from '../src/pdf/render.js';
import { invoiceLayoutV1, invoiceLayoutV2, postedInvoiceFileId, salesPdfDoc, type Header, type LegalAnswer } from '../src/pdf/routes.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let dir: string;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role): string => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
async function op<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  if (res.statusCode !== 200) throw new Error(`${name} ${res.statusCode} ${res.body}`);
  return (res.json() as { data: T }).data;
}
async function val<T>(u: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(u, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}

/** Extract uncompressed or deflate entries from a ZIP (xlsx) archive by filename. */
function unzipEntries(buf: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  let off = 0;
  while (off + 30 <= buf.length && buf.readUInt32LE(off) === 0x04034b50) {
    const method = buf.readUInt16LE(off + 8);
    const compSize = buf.readUInt32LE(off + 18);
    const nameLen = buf.readUInt16LE(off + 26);
    const extraLen = buf.readUInt16LE(off + 28);
    const name = buf.subarray(off + 30, off + 30 + nameLen).toString('utf8');
    const dataStart = off + 30 + nameLen + extraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);
    const text = method === 0 ? raw.toString('utf8') : inflateRawSync(raw).toString('utf8');
    out.set(name, text);
    off = dataStart + compSize;
  }
  return out;
}

/** Find a sheet's XML inside an xlsx buffer by its display name. */
function sheetXml(xlsx: Buffer, sheetName: string): string {
  const entries = unzipEntries(xlsx);
  const wb = entries.get('xl/workbook.xml') ?? '';
  const m = [...wb.matchAll(/<sheet name="([^"]+)" sheetId="(\d+)"/g)].find((x) => x[1] === sheetName);
  if (!m) throw new Error(`sheet not found: ${sheetName}`);
  return entries.get(`xl/worksheets/sheet${m[2]}.xml`) ?? '';
}

const WIN = new Map([[0x97, '—'], [0x96, '–'], [0x92, '’'], [0x80, '€']]);
function pdfText(buf: Buffer): string {
  const s = buf.toString('latin1');
  const pieces: string[] = [];
  for (const m of s.matchAll(/\[((?:<[0-9a-fA-F]*>\s*-?[\d.]*\s*)+)\]\s*TJ/g)) {
    let piece = '';
    for (const h of m[1]!.matchAll(/<([0-9a-fA-F]*)>/g)) {
      for (const b of Buffer.from(h[1]!, 'hex')) piece += WIN.get(b) ?? String.fromCharCode(b);
    }
    pieces.push(piece);
  }
  return pieces.join('\n');
}

function pdfFlateStreams(buf: Buffer): string {
  const text = buf.toString('latin1');
  const out: string[] = [];
  for (const m of text.matchAll(/<<[^<>]*\/Filter \/FlateDecode[^<>]*>>\s*stream\r?\n/g)) {
    const start = m.index + m[0].length;
    const end = text.indexOf('endstream', start);
    out.push(inflateSync(buf.subarray(start, end)).toString('latin1'));
  }
  return out.join('\n');
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atlas Négoce SARL', { live: true });
  await t.asUser(L.as('owner'), async (q) => {
    await q('SELECT app.set_company_prices_include_vat(false)');
    await q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 500, 19000000, 'test', NULL)`, [L.chair, L.cat.warehouse]);
    await q('SELECT app.save_item($1::jsonb)', [JSON.stringify({ id: L.chair, invoice_policy: 'delivery' })]);
  });
  await t.asAdmin((q) =>
    q(
      `UPDATE public.company_legal_details
          SET legal_name = 'Atlas Négoce SARL', legal_form = 'SARL', capital_text = '100 000 DH',
              trade_register = '12345', trade_register_city = 'Casablanca'
        WHERE company_id = $1`,
      [L.co.companyId],
    ),
  );
  pool = poolFor(t, 4);
  dir = mkdtempSync(join(tmpdir(), 'erp-p1d-'));
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir }), sessions: mirrorSessions(sessions) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('D2 + D4: Dossier comptable subtotals, Factures fournisseurs HT, and opening-balance VAT notes', () => {
  it('no SUBTOTAL on Rapport de taxes or Soldes d\'ouverture, tax footers match standalone export, Factures fournisseurs has Montant HT, and opening payment notes appear in vat.summary + PDF + xlsx + Dossier', async () => {
    const office = L.as('office');
    const admin = L.as('admin');
    const owner = tok(L, 'owner');

    // Create a normal March 2025 customer invoice (300 HT, 60 TVA = 360 TTC), supplier bill (10 000 TTC, 1 666,67 TVA -> 8 333,33 HT)
    const invId = await val<string>(office, `SELECT app.create_invoice($1, $2::jsonb, '2025-03-05'::date)::text AS v`, [
      L.p.customer,
      JSON.stringify([chairLine(L, 3, 10000)]),
    ]);
    await approveInvoiceText(t, L, invId);
    await t.asUser(office, (q) => q('SELECT app.post_invoice($1, $2)', [invId, L.cat.warehouse]));
    await t.asUser(office, (q) =>
      q(`SELECT app.record_customer_payment($1, 'transfer', 36000, '2025-03-08', '{}'::jsonb, NULL, $2::jsonb)`, [
        L.p.customer,
        JSON.stringify([{ document_id: invId, amount_centimes: 36000 }]),
      ]),
    );

    const billId = await val<string>(admin, `SELECT app.propose_supplier_invoice($1, 'test/b.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice')::text AS v`, [
      randomUUID(),
      JSON.stringify({ supplier_id: L.p.supplier, supplier_ref: 'F-D2', invoice_date: '2025-03-10', total_centimes: 1_000_000, vat_centimes: 166_667 }),
      JSON.stringify([{ description: 'Matière', line_total_centimes: 1_000_000, vat_centimes: 166_667, vat_rate_bp: 2000 }]),
    ]);
    await t.asUser(admin, (q) => q('SELECT app.confirm_supplier_invoice($1)', [billId]));

    // Opening customer invoice + opening supplier bill paid in March 2025
    const custOpen = await val<string>(office, `SELECT app.set_customer_opening_balance($1, 250000, '2025-01-15')::text AS v`, [L.p.customer]);
    const suppOpen = await val<string>(admin, `SELECT app.set_supplier_opening_balance($1, 500000, '2025-01-15')::text AS v`, [L.p.supplier]);
    await t.asUser(office, (q) =>
      q(`SELECT app.record_customer_payment($1, 'transfer', 120000, '2025-03-20', '{}'::jsonb, NULL, $2::jsonb)`, [
        L.p.customer,
        JSON.stringify([{ document_id: custOpen, amount_centimes: 120000 }]),
      ]),
    );
    await t.asUser(admin, (q) =>
      q(`SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'transfer', 80000, '2025-03-22', '{}'::jsonb, NULL, $2::jsonb)`, [
        L.p.supplier,
        JSON.stringify([{ document_id: suppOpen, amount_centimes: 80000 }]),
      ]),
    );

    // 1. vat.summary returns openingSettled counts & totals while settled VAT only counts the normal invoice (60 DH)
    const vat = await op<{
      settled: { side: string; vatCentimes: number }[];
      openingSettled?: { side: string; count: number; totalCentimes: number }[];
    }>('vat.summary', owner, { year: 2025, month: 3 });
    expect(vat.settled).toEqual([{ side: 'collected', vatCentimes: 6000 }]);
    expect(vat.openingSettled).toEqual([
      { side: 'collected', count: 1, totalCentimes: 120000 },
      { side: 'deductible', count: 1, totalCentimes: 80000 },
    ]);

    // 2. Standalone tax report xlsx & PDF (FR)
    const taxXlsxRes = await app.inject({
      method: 'POST',
      url: '/v1/export/report',
      headers: bearer(owner),
      payload: { report: 'tax_report', params: { year: 2025, month: 3 }, format: 'xlsx', lang: 'fr' },
    });
    expect(taxXlsxRes.statusCode).toBe(200);
    const standaloneRows = (await readSheet(taxXlsxRes.rawPayload, 'Rapport de taxes')) as (string | number | null)[][];
    const standaloneFooters = standaloneRows.slice(1).filter((r) => typeof r[0] === 'string' && r[0].startsWith('Total '));
    expect(standaloneFooters.length).toBeGreaterThanOrEqual(2);
    expect(standaloneRows.flat().some((v) => typeof v === 'string' && v.includes("1 200,00 DH encaissés ce mois sur des factures d'avant Mosaid"))).toBe(true);
    expect(standaloneRows.flat().some((v) => typeof v === 'string' && v.includes("800,00 DH réglés ce mois sur des factures fournisseurs d'avant Mosaid"))).toBe(true);

    const taxPdfRes = await app.inject({
      method: 'POST',
      url: '/v1/export/report',
      headers: bearer(owner),
      payload: { report: 'tax_report', params: { year: 2025, month: 3 }, format: 'pdf', lang: 'fr' },
    });
    expect(taxPdfRes.statusCode).toBe(200);
    const pdfHex = pdfFlateStreams(taxPdfRes.rawPayload).replace(/>\s*-?[\d.]*\s*</g, '');
    expect(pdfHex).toContain(Buffer.from('1 200,00 DH').toString('hex'));
    expect(pdfHex).toContain(Buffer.from('800,00 DH').toString('hex'));

    // 3. Dossier comptable xlsx
    const dossierRes = await app.inject({
      method: 'POST',
      url: '/v1/export/accountant',
      headers: bearer(owner),
      payload: { from: '2025-03-01', to: '2025-03-31', lang: 'fr' },
    });
    expect(dossierRes.statusCode).toBe(200);
    const book = dossierRes.rawPayload;

    // No SUBTOTAL on Rapport de taxes OR Soldes d'ouverture
    expect(sheetXml(book, 'Rapport de taxes')).not.toContain('SUBTOTAL');
    expect(sheetXml(book, "Soldes d'ouverture")).not.toContain('SUBTOTAL');

    // Dossier tax sheet footers match standalone export (ignoring the leading 'Mois' column)
    const dossierTaxRows = (await readSheet(book, 'Rapport de taxes')) as (string | number | null)[][];
    const dossierFooters = dossierTaxRows
      .slice(1)
      .filter((r) => typeof r[1] === 'string' && r[1].startsWith('Total '))
      .map((r) => r.slice(1));
    expect(dossierFooters).toEqual(standaloneFooters);
    expect(dossierTaxRows.flat().some((v) => typeof v === 'string' && v.includes("1 200,00 DH encaissés ce mois sur des factures d'avant Mosaid"))).toBe(true);
    expect(dossierTaxRows.flat().some((v) => typeof v === 'string' && v.includes("800,00 DH réglés ce mois sur des factures fournisseurs d'avant Mosaid"))).toBe(true);

    // Factures fournisseurs has Montant HT = 8 333,33 DH
    const billRows = (await readSheet(book, 'Factures fournisseurs')) as (string | number | null)[][];
    const head = billRows[0]!.map(String);
    const htIdx = head.indexOf('Montant HT');
    expect(htIdx).toBeGreaterThan(-1);
    const fRow = billRows.slice(1).find((r) => r[head.indexOf('Référence fournisseur')] === 'F-D2')!;
    expect(fRow[htIdx]).toBe(8333.33);

    // Soldes d'ouverture has separate Client and Fournisseur total rows (no combined sum of 7500)
    const openRows = (await readSheet(book, "Soldes d'ouverture")) as (string | number | null)[][];
    const openTotals = openRows.slice(1).filter((r) => r[1] === 'Total');
    expect(openTotals.map((r) => [r[0], r[5]])).toEqual([
      ['Client', 2500],
      ['Fournisseur', 5000],
    ]);

    // F5: range wording ("sur la période" / "خلال الفترة") on { from, to } standalone + partial Dossier, and <= 0 skipped
    expect(
      openingVatNotes(
        [
          { side: 'collected', count: 0, totalCentimes: -10000 },
          { side: 'deductible', count: 0, totalCentimes: 0 },
        ],
        'fr',
      ),
    ).toEqual([]);
    expect(openingVatNotes([{ side: 'collected', count: 1, totalCentimes: 120000 }], 'fr', true)).toEqual([
      "1 200,00 DH encaissés sur la période sur des factures d'avant Mosaid : leur TVA n'est pas calculée ici. Voyez avec votre comptable.",
    ]);
    expect(openingVatNotes([{ side: 'deductible', count: 1, totalCentimes: 80000 }], 'ar', true)).toEqual([
      'تم أداء 800,00 DH خلال الفترة عن فواتير مورّدين ما قبل Mosaid: لا تُحتسب ضريبتها على القيمة المضافة هنا. يُرجى مراجعة محاسبكم.',
    ]);
    const rangeXlsxRes = await app.inject({
      method: 'POST',
      url: '/v1/export/report',
      headers: bearer(owner),
      payload: { report: 'tax_report', params: { from: '2025-03-01', to: '2025-03-25' }, format: 'xlsx', lang: 'fr' },
    });
    expect(rangeXlsxRes.statusCode).toBe(200);
    const rangeRows = (await readSheet(rangeXlsxRes.rawPayload, 'Rapport de taxes')) as (string | number | null)[][];
    expect(rangeRows.flat().some((v) => typeof v === 'string' && v.includes("1 200,00 DH encaissés sur la période sur des factures d'avant Mosaid"))).toBe(true);
    const partialDossierRes = await app.inject({
      method: 'POST',
      url: '/v1/export/accountant',
      headers: bearer(owner),
      payload: { from: '2025-03-01', to: '2025-03-25', lang: 'fr' },
    });
    expect(partialDossierRes.statusCode).toBe(200);
    const partialTaxRows = (await readSheet(partialDossierRes.rawPayload, 'Rapport de taxes')) as (string | number | null)[][];
    expect(partialTaxRows.flat().some((v) => typeof v === 'string' && v.includes("1 200,00 DH encaissés sur la période sur des factures d'avant Mosaid"))).toBe(true);
  });
});

describe('D1: unpaid invoice list footer openCentimes equals Accueil On vous doit', () => {
  it('invoice 1 000 DH with 300 DH paid -> unpaid footer due = 700 DH, matching accounting.dashboard', async () => {
    const owner = tok(L, 'owner');
    const beforeDash = await op<{ sales: { unpaid: { centimes: number } } }>('accounting.dashboard', owner);
    const beforeList = await op<{ totals: { openCentimes: number } }>('invoices.list', owner, { filters: ['invoices', 'unpaid'], limit: 80 });
    expect(beforeList.totals.openCentimes).toBe(beforeDash.sales.unpaid.centimes);

    // Invoice 1 000,00 DH TTC (0% out-of-scope = 100000 exact)
    const { id: inv } = await op<{ id: string }>('invoices.create', owner, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      lines: [{ description: 'Prestation test', qty: 1, unitPriceCentimes: 100000, vatRateBp: 0 }],
    });
    const { lines } = await op<{ lines: { lineId: string }[] }>('invoices.get', owner, { invoiceId: inv });
    await op('invoices.update', owner, {
      invoiceId: inv,
      vatExemptions: [{ lineId: lines[0]!.lineId, outOfScope: true, reference: 'REF-D1' }],
    });
    await op('invoices.post', owner, { invoiceId: inv });

    // Pay 300,00 DH (30 000 centimes)
    const today = (await t.asUser(L.as('owner'), (q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
    await op('payments.record', owner, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method: 'transfer',
      amountCentimes: 30000,
      paidOn: today,
      allocations: [{ documentId: inv, amountCentimes: 30000 }],
    });

    const afterDash = await op<{ sales: { unpaid: { centimes: number } } }>('accounting.dashboard', owner);
    const afterList = await op<{ rows: { id: string; ttcCentimes: number; openCentimes: number }[]; totals: { ttcCentimes: number; openCentimes: number } }>(
      'invoices.list',
      owner,
      { filters: ['invoices', 'unpaid'], limit: 80 },
    );
    const row = afterList.rows.find((r) => r.id === inv)!;
    expect(row.ttcCentimes).toBe(100000);
    expect(row.openCentimes).toBe(70000);
    expect(afterList.totals.openCentimes - beforeList.totals.openCentimes).toBe(70000);
    expect(afterList.totals.openCentimes).toBe(afterDash.sales.unpaid.centimes);
  });
});

describe('D3: one credit-note rule across orders.get, orders.list and Accueil orders.aggregate', () => {
  async function deliveredInvoicedOrder(orderedQty: number, deliveredQty: number, invoicedQty: number) {
    const owner = tok(L, 'owner');
    const { id: q } = await op<{ id: string }>('quotes.create', owner, {
      customerId: L.p.customer,
      lines: [{ itemId: L.chair, qty: orderedQty, unitPriceCentimes: 10000, vatRateBp: 2000 }],
    });
    await op('quotes.send', owner, { quoteId: q });
    const { orderId } = await op<{ orderId: string }>('quotes.accept', owner, { quoteId: q });
    const { id: dn } = await op<{ id: string }>('deliveries.create', owner, {
      customerId: L.p.customer,
      lines: [{ itemId: L.chair, qty: deliveredQty }],
      salesOrderId: orderId,
      locationId: L.cat.warehouse,
    });
    await op('deliveries.post', owner, { deliveryNoteId: dn });
    const ord = await op<{ lines: { orderLineId: string }[] }>('orders.get', owner, { orderId });
    const { id: inv } = await op<{ id: string }>('invoices.create', owner, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      salesOrderId: orderId,
      lines: [{ itemId: L.chair, qty: invoicedQty, unitPriceCentimes: 10000, vatRateBp: 2000, salesOrderLineId: ord.lines[0]!.orderLineId }],
    });
    await op('invoices.post', owner, { invoiceId: inv });
    return { orderId, inv };
  }

  async function postCredit(inv: string, qty: number, returnTo?: 'stock' | 'damaged') {
    const owner = tok(L, 'owner');
    const { lines } = await op<{ lines: { lineId: string }[] }>('invoices.get', owner, { invoiceId: inv });
    const { id } = await op<{ id: string }>('credit_notes.create', owner, {
      clientEventId: randomUUID(),
      invoiceId: inv,
      lines: [{ invoiceLineId: lines[0]!.lineId, qty, ...(returnTo ? { returnTo } : {}) }],
      date: null,
    });
    await op('credit_notes.post', owner, { clientEventId: randomUUID(), creditNoteId: id });
  }

  const unbilledTotal = async () =>
    (await op<{ totals: { notInvoicedHtCentimes: number } }>('orders.aggregate', tok(L, 'owner'), { rows: 'month' })).totals.notInvoicedHtCentimes;

  it('(a) deliver 3, invoice 3, credit 1 WITH return -> order fully invoiced, Accueil 0', async () => {
    const owner = tok(L, 'owner');
    const before = await unbilledTotal();
    const { orderId, inv } = await deliveredInvoicedOrder(3, 3, 3);
    await postCredit(inv, 1, 'stock');

    const ord = await op<{
      invoiceStatus: string;
      toInvoiceQty: string;
      toInvoiceHtCentimes: number;
      lines: { deliveredQty: string; invoicedQty: string; toInvoiceQty: string; returnedLineQty?: string }[];
    }>('orders.get', owner, { orderId });
    expect(ord.invoiceStatus).toBe('fully_invoiced');
    expect(ord.toInvoiceQty).toBe('0.000');
    expect(ord.toInvoiceHtCentimes).toBe(0);
    expect(ord.lines[0]).toMatchObject({ deliveredQty: '2.000', invoicedQty: '2.000', toInvoiceQty: '0.000', returnedLineQty: '1.000' });
    expect(await unbilledTotal()).toBe(before);
  });

  it('(b) deliver 3, invoice 3, credit 1 WITHOUT return -> 1 to invoice on both order and Accueil', async () => {
    const owner = tok(L, 'owner');
    const before = await unbilledTotal();
    const { orderId, inv } = await deliveredInvoicedOrder(3, 3, 3);
    await postCredit(inv, 1);

    const ord = await op<{
      invoiceStatus: string;
      toInvoiceQty: string;
      toInvoiceHtCentimes: number;
      lines: { deliveredQty: string; invoicedQty: string; toInvoiceQty: string; returnedLineQty?: string }[];
    }>('orders.get', owner, { orderId });
    expect(ord.invoiceStatus).toBe('to_invoice');
    expect(ord.toInvoiceQty).toBe('1.000');
    expect(ord.toInvoiceHtCentimes).toBe(10000);
    expect(ord.lines[0]).toMatchObject({ deliveredQty: '3.000', invoicedQty: '2.000', toInvoiceQty: '1.000', returnedLineQty: '0.000' });
    expect((await unbilledTotal()) - before).toBe(10000);
  });

  it('(c) partial delivery (3 of 5) + credit 1 with return + credit 1 without return', async () => {
    const owner = tok(L, 'owner');
    const before = await unbilledTotal();
    const { orderId, inv } = await deliveredInvoicedOrder(5, 3, 3);
    await postCredit(inv, 1, 'stock');
    // 2 units undelivered remain unbilled on Accueil; nothing delivered left to invoice on the order
    expect((await unbilledTotal()) - before).toBe(20000);
    const mid = await op<{ invoiceStatus: string; toInvoiceQty: string; lines: { returnedLineQty?: string }[] }>('orders.get', owner, { orderId });
    expect(mid.invoiceStatus).toBe('nothing_to_invoice');
    expect(mid.toInvoiceQty).toBe('0.000');
    expect(mid.lines[0]!.returnedLineQty).toBe('1.000');

    await postCredit(inv, 1);
    // Now 1 delivered unit can be re-invoiced, and Accueil shows 3 units unbilled (2 undelivered + 1 re-opened)
    const after = await op<{ invoiceStatus: string; toInvoiceQty: string; toInvoiceHtCentimes: number }>('orders.get', owner, { orderId });
    expect(after.invoiceStatus).toBe('to_invoice');
    expect(after.toInvoiceQty).toBe('1.000');
    expect(after.toInvoiceHtCentimes).toBe(10000);
    expect((await unbilledTotal()) - before).toBe(30000);
  });

  it('extra D3: draft and cancelled credit notes have zero effect on orders.get and Accueil notInvoicedHtCentimes', async () => {
    const owner = tok(L, 'owner');
    const before = await unbilledTotal();
    const { orderId, inv } = await deliveredInvoicedOrder(3, 3, 3);
    const { lines } = await op<{ lines: { lineId: string }[] }>('invoices.get', owner, { invoiceId: inv });
    const { id: cnDraft } = await op<{ id: string }>('credit_notes.create', owner, {
      clientEventId: randomUUID(),
      invoiceId: inv,
      lines: [{ invoiceLineId: lines[0]!.lineId, qty: 1, returnTo: 'stock' }],
      date: null,
    });
    const ordDraft = await op<{ invoiceStatus: string; toInvoiceQty: string; lines: { deliveredQty: string; returnedLineQty?: string }[] }>('orders.get', owner, { orderId });
    expect(ordDraft.invoiceStatus).toBe('fully_invoiced');
    expect(ordDraft.toInvoiceQty).toBe('0.000');
    expect(ordDraft.lines[0]).toMatchObject({ deliveredQty: '3.000', returnedLineQty: '0.000' });
    expect(await unbilledTotal()).toBe(before);

    await op('invoices.cancel_draft', owner, { invoiceId: cnDraft });
    const ordCancel = await op<{ invoiceStatus: string; toInvoiceQty: string; lines: { deliveredQty: string; returnedLineQty?: string }[] }>('orders.get', owner, { orderId });
    expect(ordCancel.invoiceStatus).toBe('fully_invoiced');
    expect(ordCancel.toInvoiceQty).toBe('0.000');
    expect(ordCancel.lines[0]).toMatchObject({ deliveredQty: '3.000', returnedLineQty: '0.000' });
    expect(await unbilledTotal()).toBe(before);
  });

  it('extra D3: one invoice covering two orders + posted credit note with return updates each order accurately', async () => {
    const owner = tok(L, 'owner');
    const before = await unbilledTotal();
    const mkOrderAndDeliver = async (qty: number) => {
      const { id: q } = await op<{ id: string }>('quotes.create', owner, {
        customerId: L.p.customer,
        lines: [{ itemId: L.chair, qty, unitPriceCentimes: 10000, vatRateBp: 2000 }],
      });
      await op('quotes.send', owner, { quoteId: q });
      const { orderId } = await op<{ orderId: string }>('quotes.accept', owner, { quoteId: q });
      const { id: dn } = await op<{ id: string }>('deliveries.create', owner, {
        customerId: L.p.customer,
        lines: [{ itemId: L.chair, qty }],
        salesOrderId: orderId,
        locationId: L.cat.warehouse,
      });
      await op('deliveries.post', owner, { deliveryNoteId: dn });
      const ord = await op<{ lines: { orderLineId: string }[] }>('orders.get', owner, { orderId });
      return { orderId, dn, lineId: ord.lines[0]!.orderLineId };
    };
    const o1 = await mkOrderAndDeliver(2);
    const o2 = await mkOrderAndDeliver(3);
    const inv = await val<string>(L.as('owner'), 'SELECT app.create_invoice_from_delivery_notes(ARRAY[$1::uuid, $2::uuid])::text AS v', [o1.dn, o2.dn]);
    await op('invoices.post', owner, { invoiceId: inv });

    const { lines } = await op<{ lines: { lineId: string; salesOrderLineId: string | null }[] }>('invoices.get', owner, { invoiceId: inv });
    const l1 = lines.find((l) => l.salesOrderLineId === o1.lineId)!;
    const l2 = lines.find((l) => l.salesOrderLineId === o2.lineId)!;
    const { id: cn } = await op<{ id: string }>('credit_notes.create', owner, {
      clientEventId: randomUUID(),
      invoiceId: inv,
      lines: [
        { invoiceLineId: l1.lineId, qty: 1, returnTo: 'stock' },
        { invoiceLineId: l2.lineId, qty: 1 },
      ],
      date: null,
    });
    await op('credit_notes.post', owner, { clientEventId: randomUUID(), creditNoteId: cn });

    const r1 = await op<{ invoiceStatus: string; toInvoiceQty: string; lines: { deliveredQty: string; invoicedQty: string; returnedLineQty?: string }[] }>('orders.get', owner, { orderId: o1.orderId });
    const r2 = await op<{ invoiceStatus: string; toInvoiceQty: string; lines: { deliveredQty: string; invoicedQty: string; returnedLineQty?: string }[] }>('orders.get', owner, { orderId: o2.orderId });
    expect(r1.invoiceStatus).toBe('fully_invoiced');
    expect(r1.toInvoiceQty).toBe('0.000');
    expect(r1.lines[0]).toMatchObject({ deliveredQty: '1.000', invoicedQty: '1.000', returnedLineQty: '1.000' });
    expect(r2.invoiceStatus).toBe('to_invoice');
    expect(r2.toInvoiceQty).toBe('1.000');
    expect(r2.lines[0]).toMatchObject({ deliveredQty: '3.000', invoicedQty: '2.000', returnedLineQty: '0.000' });
    expect((await unbilledTotal()) - before).toBe(10000);
  });
});

describe('D6: official invoice / credit note PDF header (name once, no duplicate legal form, RC city)', () => {
  it('unit: nameIncludesForm and partyOf handle SARL, S.A.R.L., non-matching prefixes, and RC city', () => {
    expect(nameIncludesForm('Atlas Négoce SARL', 'SARL')).toBe(true);
    expect(nameIncludesForm('Atlas Négoce S.A.R.L.', 'SARL')).toBe(true);
    expect(nameIncludesForm('Atlas Négoce SARL AU', 'SARL')).toBe(true);
    expect(nameIncludesForm('Sarma Distribution', 'SA')).toBe(false);
    expect(nameIncludesForm('Atlas Négoce', 'SARL')).toBe(false);

    const p1 = partyOf({ legal_name: 'Atlas Négoce SARL', legal_form: 'SARL', capital_text: '100 000 DH', trade_register: '12345', trade_register_city: 'Casablanca' }, 'Fallback');
    expect(p1.name).toBe('Atlas Négoce SARL');
    expect(p1.lines).toEqual(['capital 100 000 DH', 'RC : 12345 Casablanca']);

    const p2 = partyOf({ legal_name: 'Atlas Négoce', legal_form: 'SARL', capital_text: '100 000 DH', trade_register: '12345', trade_register_city: 'Rabat' }, 'Fallback');
    expect(p2.name).toBe('Atlas Négoce');
    expect(p2.lines).toEqual(['SARL — capital 100 000 DH', 'RC : 12345 Rabat']);

    // Arabic name containing SARL
    const p3 = partyOf({ legal_name: 'شركة الأطلس SARL', legal_form: 'SARL', trade_register: '9988', trade_register_city: 'الدار البيضاء' }, 'Fallback');
    expect(p3.name).toBe('شركة الأطلس SARL');
    expect(p3.lines).toEqual(['RC : 9988 الدار البيضاء']);
    expect(legalLines({ legal_name: 'Atlas SARL', legal_form: 'SARL', trade_register: '12345', trade_register_city: 'Casablanca' }, { printedName: 'Atlas SARL' })).toEqual([
      'RC : 12345 Casablanca',
    ]);
  });

  it('F3 + F4: legacy mode (v1/v2) matches frozen origin/main literal output for seller and buyer (padded & empty legal_name)', () => {
    // Frozen literal expected output copied from origin/main's legalLines (legal_name — legal_form — capital, RC without city)
    const fullSeller = {
      legal_name: 'Atlas Négoce SARL',
      legal_form: 'SARL',
      capital_text: '100 000 DH',
      address: '12 rue Atlas',
      city: 'Casablanca',
      ice: '001122334000055',
      tax_id: '12345678',
      trade_register: '12345',
      trade_register_city: 'Casablanca',
      professional_tax: '50123456',
      cnss_number: '9876543',
      phone: '0522001122',
      email: 'contact@atlas.ma',
    };
    expect(legalLines(fullSeller, { legacy: true })).toEqual([
      'Atlas Négoce SARL — SARL — capital 100 000 DH',
      '12 rue Atlas, Casablanca',
      'ICE : 001122334000055',
      'IF : 12345678',
      'RC : 12345',
      'Patente : 50123456',
      'CNSS : 9876543',
      '0522001122 — contact@atlas.ma',
    ]);

    const baseHeader: Header = {
      status: 'posted',
      kind: 'invoice',
      number: 1,
      year: 2025,
      displayNumber: 'FA-2025-0001',
      invoiceDate: '2025-03-05',
      customerId: '00000000-0000-4000-8000-000000000001',
      customerName: 'Client Fallback',
      lines: [{ description: 'Ligne', qty: '1.000', unitPriceCentimes: 10000, vatRateBp: 2000, htCentimes: 10000 }],
      htCentimes: 10000,
      vatCentimes: 2000,
      ttcCentimes: 12000,
    };

    // Buyer with padded legal_name: legacy preserves exact untrimmed string & omits RC city; v3 trims & appends RC city
    const paddedLegal: LegalAnswer = {
      companyName: 'Atlas',
      seller: fullSeller,
      buyer: { legal_name: '  Société X  ', trade_register: '555', trade_register_city: 'Rabat', ice: '009988776000011' },
      sellerSnapshot: fullSeller,
      buyerSnapshot: { legal_name: '  Société X  ', trade_register: '555', trade_register_city: 'Rabat', ice: '009988776000011' },
    };
    const paddedDoc = salesPdfDoc('invoice', baseHeader, paddedLegal, new Date('2025-03-05T00:00:00Z')).doc;
    expect(paddedDoc.buyer).toEqual({ name: 'Société X', lines: ['ICE : 009988776000011', 'RC : 555 Rabat'] });
    expect(paddedDoc.legacyBuyer).toEqual({ name: '  Société X  ', lines: ['ICE : 009988776000011', 'RC : 555'] });
    expect(invoiceLayoutV2(paddedDoc).buyer).toEqual({ name: '  Société X  ', lines: ['ICE : 009988776000011', 'RC : 555'] });
    expect(invoiceLayoutV1(paddedDoc).buyer).toEqual({ name: '  Société X  ', lines: ['ICE : 009988776000011', 'RC : 555'] });

    // Buyer with empty-string legal_name: legacy used `'' ?? customerName === ''`; v3 falls back to customerName
    const emptyLegal: LegalAnswer = {
      companyName: 'Atlas',
      seller: fullSeller,
      buyer: { legal_name: '', city: 'Fès' },
      sellerSnapshot: fullSeller,
      buyerSnapshot: { legal_name: '', city: 'Fès' },
    };
    const emptyDoc = salesPdfDoc('invoice', baseHeader, emptyLegal, new Date('2025-03-05T00:00:00Z')).doc;
    expect(emptyDoc.buyer).toEqual({ name: 'Client Fallback', lines: ['Fès'] });
    expect(emptyDoc.legacyBuyer).toEqual({ name: '', lines: ['Fès'] });
    expect(invoiceLayoutV2(emptyDoc).buyer).toEqual({ name: '', lines: ['Fès'] });
    expect(invoiceLayoutV1(emptyDoc).buyer).toEqual({ name: '', lines: ['Fès'] });
  });

  it('posted invoice and credit note PDFs print seller name once, omit repeated SARL, print RC with city, and keep v2 stored PDFs byte-identical', async () => {
    const ventes = tok(L, 'ventes');
    const { id: inv } = await op<{ id: string }>('invoices.create', ventes, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      lines: [{ description: 'Bureau chêne', qty: 1, unitPriceCentimes: 20000, vatRateBp: 2000 }],
    });
    await op('invoices.post', ventes, { invoiceId: inv });

    const r1 = await app.inject({ method: 'POST', url: `/v1/documents/invoice/${inv}/pdf`, headers: bearer(ventes) });
    expect(r1.statusCode).toBe(200);
    const text = pdfText((await app.inject({ method: 'GET', url: `/v1/files/${(r1.json() as { fileId: string }).fileId}`, headers: bearer(ventes) })).rawPayload);
    const lines = text.split('\n');
    expect(lines.filter((l) => l.includes('Atlas Négoce SARL'))).toHaveLength(1);
    expect(text).not.toContain('SARL — SARL');
    expect(text).toContain('capital 100 000 DH');
    expect(text).toContain('RC : 12345 Casablanca');

    // Credit note PDF also has clean header and RC city
    const { lines: invLines } = await op<{ lines: { lineId: string }[] }>('invoices.get', ventes, { invoiceId: inv });
    const { id: cn } = await op<{ id: string }>('credit_notes.create', ventes, {
      clientEventId: randomUUID(),
      invoiceId: inv,
      lines: [{ invoiceLineId: invLines[0]!.lineId, qty: 1 }],
      date: null,
    });
    await op('credit_notes.post', ventes, { clientEventId: randomUUID(), creditNoteId: cn });
    const rCn = await app.inject({ method: 'POST', url: `/v1/documents/invoice/${cn}/pdf`, headers: bearer(ventes) });
    expect(rCn.statusCode).toBe(200);
    const cnText = pdfText((await app.inject({ method: 'GET', url: `/v1/files/${(rCn.json() as { fileId: string }).fileId}`, headers: bearer(ventes) })).rawPayload);
    expect(cnText.split('\n').filter((l) => l.includes('Atlas Négoce SARL'))).toHaveLength(1);
    expect(cnText).not.toContain('SARL — SARL');
    expect(cnText).toContain('RC : 12345 Casablanca');

    // A posted invoice already printed under layout v2 is re-served byte-identical (no 409)
    const { id: inv2 } = await op<{ id: string }>('invoices.create', ventes, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      lines: [{ description: 'Chaise chêne', qty: 1, unitPriceCentimes: 10000, vatRateBp: 2000 }],
    });
    await op('invoices.post', ventes, { invoiceId: inv2 });
    const exec = { pool, sessions, now: () => new Date() };
    const h = (await runOp(exec, REGISTRY.get('invoices.get')!, ventes, { invoiceId: inv2 })) as Header;
    const legal = (await runOp(exec, INTERNAL_REGISTRY.get('documents.legal')!, ventes, { customerId: h.customerId, invoiceId: inv2 })) as LegalAnswer;
    const v2Bytes = await renderPdf(invoiceLayoutV2(salesPdfDoc('invoice', h, legal, new Date()).doc));
    const key = createHmac('sha256', testConfig().pinPepper).update('mosaid-pdf-file-id').digest();
    const v2Id = postedInvoiceFileId(inv2, key, 'v2');
    const up = await app.inject({
      method: 'POST',
      url: `/v1/files?id=${v2Id}&kind=document`,
      headers: { ...bearer(ventes), 'content-type': 'application/pdf' },
      payload: v2Bytes,
    });
    expect(up.statusCode).toBe(200);
    const reprint = await app.inject({ method: 'POST', url: `/v1/documents/invoice/${inv2}/pdf`, headers: bearer(ventes) });
    expect(reprint.statusCode).toBe(200);
    expect((reprint.json() as { fileId: string }).fileId).toBe(v2Id);
    expect(createHash('sha256').update((await app.inject({ method: 'GET', url: `/v1/files/${v2Id}`, headers: bearer(ventes) })).rawPayload).digest('hex')).toBe(
      createHash('sha256').update(v2Bytes).digest('hex'),
    );
  });
});
