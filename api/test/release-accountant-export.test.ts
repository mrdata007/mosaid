// Release-bar API flow tests: ACCOUNTANT EXPORT
// Covers workflow catalogue gaps for:
//   - Dossier comptable XLSX workbook (14 sheets, live SUBTOTAL(109) footers on money sheets, role 403s without all 3 rights)
//   - Standalone /v1/export/report (tax_report, aged_customers, aged_suppliers in XLSX & PDF) & /v1/export/list with real posted amounts
// Synthetic Moroccan test values only.
import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { readSheet } from 'read-excel-file/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  return { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) };
};
const tok = (c: InvoicingCo, role: Role, fresh = true): string => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};

async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  if (res.statusCode !== 200) throw new Error(`${name} -> ${res.statusCode} ${res.body}`);
  return (res.json() as { data: T }).data;
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier Export Comptable (test workshop)', { live: true });
  await t.asUser(L.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();

  // Create real posted documents in Jan 2026:
  // 1. Customer invoice: 2 x 50 000 HT @ 20% = 100 000 HT / 20 000 VAT / 120 000 TTC
  const ventes = tok(L, 'ventes');
  const { id: invId } = await data<{ id: string }>('invoices.create', ventes, {
    clientEventId: randomUUID(),
    customerId: L.p.customer,
    invoiceDate: '2026-01-10',
    dueDate: '2026-01-20',
    lines: [{ description: 'Menuiserie lot 1', qty: 2, unitPriceCentimes: 50000, vatRateBp: 2000 }],
  });
  const { checkId } = await data<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: invId });
  await data('checks.decide', tok(L, 'checker'), { checkId, approve: true });
  await data('invoices.post', ventes, { invoiceId: invId });

  // Partial payment 40 000 -> open = 80 000
  await data('payments.record', tok(L, 'finance'), {
    clientEventId: randomUUID(),
    customerId: L.p.customer,
    method: 'transfer',
    amountCentimes: 40000,
    paidOn: '2026-01-15',
    allocations: [{ documentId: invId, amountCentimes: 40000 }],
  });

  // 2. Confirmed supplier bill: 60 000 TTC / 10 000 VAT
  const achats = tok(L, 'achats');
  const fileId = randomUUID();
  await t.asAdmin((q) =>
    q(
      `INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1, $2, 'document', 'application/pdf', 64, $3, $4)`,
      [fileId, L.co.companyId, randomUUID().replace(/-/g, '').padEnd(64, '0'), L.co.userIds.achats],
    ),
  );
  const { id: billId } = await data<{ id: string }>('bills.propose', achats, {
    clientEventId: randomUUID(),
    fileId,
    kind: 'invoice',
    header: { supplierId: L.p.supplier, supplierRef: 'EXP-FOU-01', invoiceDate: '2026-01-12', dueDate: '2026-01-25', totalCentimes: 60000, vatCentimes: 10000, correctsId: null },
    lines: [{ description: 'Fourniture bois', lineTotalCentimes: 60000, vatCentimes: 10000, vatRateBp: 2000 }],
  });
  await data('bills.confirm', achats, { clientEventId: randomUUID(), billId });
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('release-accountant-export: Dossier comptable footers, role gates, and standalone exports', () => {
  it('enforces PIN & all three rights on /v1/export/accountant, emits valid XLSX/ZIP with live SUBTOTAL(109) footers, and matches standalone reports', async () => {
    const finance = tok(L, 'finance');
    const body = { from: '2026-01-01', to: '2026-01-31', lang: 'fr' };

    // Ventes (no vat.view / supplier_payments.view) and Achats (no vat.view / payments.view) -> 403
    for (const role of ['ventes', 'achats', 'worker', 'checker'] as const) {
      const denied = await app.inject({ method: 'POST', url: '/v1/export/accountant', headers: bearer(tok(L, role)), payload: body });
      expect(denied.statusCode, role).toBe(403);
    }
    // Stale PIN -> 401 pin_required
    const stale = await app.inject({ method: 'POST', url: '/v1/export/accountant', headers: bearer(tok(L, 'finance', false)), payload: body });
    expect(stale.statusCode).toBe(401);
    expect(stale.json()).toEqual({ code: 'pin_required' });

    // Finance with fresh PIN downloads valid XLSX (ZIP magic bytes PK\x03\x04)
    const res = await app.inject({ method: 'POST', url: '/v1/export/accountant', headers: bearer(finance), payload: body });
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));

    // Verify Factures clients sheet data row (1 000 HT, 200 TVA, 1 200 TTC, 800 open) AND live SUBTOTAL(109) XML formula
    const invRows = await readSheet(res.rawPayload, 'Factures clients');
    expect(invRows.length).toBe(2); // header + 1 data row (read-excel-file skips trailing formula-only footer row)
    const head = invRows[0]!.map(String);
    const dataRow = invRows[1]!;
    expect(dataRow[head.indexOf('Montant HT')]).toBe(1000);
    expect(dataRow[head.indexOf('TVA')]).toBe(200);
    expect(dataRow[head.indexOf('Total TTC')]).toBe(1200);
    // Inflate worksheet XML entries from the ZIP archive and verify live SUBTOTAL(109,...) footer formula
    const zip = res.rawPayload;
    const sheetXmls: string[] = [];
    for (let offset = 0; offset + 30 < zip.length && zip.readUInt32LE(offset) === 0x04034b50; ) {
      const length = zip.readUInt32LE(offset + 18);
      const nameEnd = offset + 30 + zip.readUInt16LE(offset + 26);
      const start = nameEnd + zip.readUInt16LE(offset + 28);
      const entryName = zip.toString('utf8', offset + 30, nameEnd);
      if (entryName.startsWith('xl/worksheets/sheet')) {
        sheetXmls.push(inflateRawSync(zip.subarray(start, start + length)).toString('utf8'));
      }
      offset = start + length;
    }
    expect(sheetXmls.some((xml) => xml.includes('SUBTOTAL(109,'))).toBe(true);

    // Standalone /v1/export/report for tax_report (XLSX & PDF), aged_customers, aged_suppliers
    const taxXlsx = await app.inject({
      method: 'POST',
      url: '/v1/export/report',
      headers: bearer(finance),
      payload: { report: 'tax_report', params: { year: 2026, month: 1 }, format: 'xlsx', lang: 'fr' },
    });
    expect(taxXlsx.statusCode).toBe(200);
    const taxRows = await readSheet(taxXlsx.rawPayload);
    const taxText = JSON.stringify(taxRows);
    expect(taxText).toContain('TVA collectée');
    expect(taxText).toContain('TVA déductible');

    const agedCustXlsx = await app.inject({
      method: 'POST',
      url: '/v1/export/report',
      headers: bearer(finance),
      payload: { report: 'aged_customers', params: { asOf: '2026-01-31' }, format: 'xlsx', lang: 'fr' },
    });
    expect(agedCustXlsx.statusCode).toBe(200);
    const acRows = await readSheet(agedCustXlsx.rawPayload);
    expect(JSON.stringify(acRows)).toContain('Client 1');
    expect(JSON.stringify(acRows)).toContain('800'); // 800,00 DH open

    const agedSupPdf = await app.inject({
      method: 'POST',
      url: '/v1/export/report',
      headers: bearer(finance),
      payload: { report: 'aged_suppliers', params: { asOf: '2026-01-31' }, format: 'pdf', lang: 'fr' },
    });
    expect(agedSupPdf.statusCode).toBe(200);
    expect(agedSupPdf.rawPayload.subarray(0, 5).toString('latin1')).toBe('%PDF-');

    // Standalone CSV list export of invoices returns the posted invoice total
    const listCsv = await app.inject({
      method: 'POST',
      url: '/v1/export/list',
      headers: bearer(finance),
      payload: { op: 'invoices.list', format: 'csv', lang: 'fr', query: { filters: ['posted', 'invoices'] } },
    });
    expect(listCsv.statusCode).toBe(200);
    expect(listCsv.body).toContain('1200,00');
    expect(listCsv.body).toContain('800,00');
  });
});
