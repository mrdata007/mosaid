// W3-A1: the official-invoicing gaps (PR #67 "GAP": VAT per rate, payment terms) and GA-09 (the discount kept on
// an invoice made from a delivery) on the printed invoice / credit note. Amounts are test values only.
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { runOp } from '../src/executor.js';
import { renderPdf } from '../src/pdf/render.js';
import { invoiceLayoutV1, invoiceLayoutV3, postedInvoiceFileId, salesPdfDoc, type Header, type LegalAnswer } from '../src/pdf/routes.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: InvoicingCo; // not live
let L: InvoicingCo; // live
let pool: DbPool;
let dir: string;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role) => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
async function op<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  if (res.statusCode !== 200) throw new Error(`${name} ${res.statusCode} ${res.body}`);
  return (res.json() as { data: T }).data;
}
const pdf = (token: string, kind: string, id: string) => app.inject({ method: 'POST', url: `/v1/documents/${kind}/${id}/pdf`, headers: bearer(token) });
const download = (token: string, id: string) => app.inject({ method: 'GET', url: `/v1/files/${id}`, headers: bearer(token) });

const WIN = new Map([[0x97, '—'], [0x96, '–'], [0x92, '’'], [0x80, '€']]);
/** Text drawn by the PDF: every <hex> string of a Tj / TJ, decoded as WinAnsi, one TJ array = one piece (as pdf.test.ts). */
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
const textOf = async (token: string, kind: string, id: string) => {
  const r = await pdf(token, kind, id);
  expect(r.statusCode).toBe(200);
  return pdfText((await download(token, (r.json() as { fileId: string }).fileId)).rawPayload);
};
const line = (qty: number, price: number) => ({ description: 'Table chêne', qty, unitPriceCentimes: price, vatRateBp: 2000 });

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Atelier A', { live: false });
  L = await seedInvoicing(t, 'Atelier L', { live: true });
  for (const c of [A, L]) await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  await t.asAdmin((q) =>
    q(`INSERT INTO vat_rates (company_id, rate_bp, label) VALUES ($1, 1000, '10 %') ON CONFLICT (company_id, rate_bp) DO UPDATE SET active = true`, [L.co.companyId]),
  );
  pool = poolFor(t, 4);
  dir = mkdtempSync(join(tmpdir(), 'erp-pdf-w3a1-'));
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir }), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function postWithCheck(c: InvoicingCo, id: string): Promise<void> {
  const ventes = tok(c, 'ventes');
  const { checkId } = await op<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: id });
  await op('checks.decide', tok(c, 'checker'), { checkId, approve: true });
  await op('invoices.post', ventes, { invoiceId: id });
}

describe('W3-A1 invoice PDF', () => {
  it('invoice and credit note: base HT and VAT for each rate present (0 / 10 / 20 %), the payment terms beside the due date', async () => {
    const ventes = tok(L, 'ventes');
    // 20 %: 2 x 333,33 = 666,66 -> VAT 133,33 (133,332); 10 %: 1 x 50,05 -> VAT 5,01 (5,005); 0 %: 1 x 100,00.
    const { id } = await op<{ id: string }>('invoices.create', ventes, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      lines: [line(2, 33333), { ...line(1, 5005), vatRateBp: 1000 }, { ...line(1, 10000), vatRateBp: 0 }],
    });
    const { lines } = await op<{ lines: { lineId: string }[] }>('invoices.get', ventes, { invoiceId: id });
    await op('invoices.update', ventes, {
      invoiceId: id,
      paymentTermsText: '30 jours fin de mois, par virement',
      vatExemptions: [{ lineId: lines[2]!.lineId, outOfScope: true, reference: 'REF-W3A1' }],
    });
    await postWithCheck(L, id);
    const inv = await op<{ dueDate: string; paymentTermsText: string | null; vatBreakdown: unknown; vatCentimes: number }>('invoices.get', ventes, { invoiceId: id });
    expect(inv.paymentTermsText).toBe('30 jours fin de mois, par virement');
    expect(inv.vatBreakdown).toEqual([
      { vatRateBp: 0, htCentimes: 10000, vatCentimes: 0 },
      { vatRateBp: 1000, htCentimes: 5005, vatCentimes: 501 },
      { vatRateBp: 2000, htCentimes: 66666, vatCentimes: 13333 },
    ]);
    expect(inv.vatCentimes).toBe(13834);

    const text = await textOf(ventes, 'invoice', id);
    expect(text).toContain('Prix unitaire HT');
    const rows = text.split('\n');
    for (const h of ['Taux TVA', 'Base HT', 'Montant TVA']) expect(rows, h).toContain(h);
    // one row per rate: rate, base, VAT (in that order)
    for (const [rate, base, vat] of [['0 %', '100,00 DH', '0,00 DH'], ['10 %', '50,05 DH', '5,01 DH'], ['20 %', '666,66 DH', '133,33 DH']] as const) {
      const i = rows.lastIndexOf(rate);
      expect(rows.slice(i, i + 3), rate).toEqual([rate, base, vat]);
    }
    expect(text).toContain('816,71 DH'); // Total HT = 100,00 + 50,05 + 666,66
    expect(text).toContain('138,34 DH'); // TVA = the stored total
    const [y, m, d] = inv.dueDate.split('-');
    const due = `Échéance : ${d}/${m}/${y}`;
    expect(rows.indexOf('Conditions de paiement : 30 jours fin de mois, par virement')).toBe(rows.indexOf(due) + 1);

    // A credit note of one unit of the 20 % line: its own breakdown.
    const cn = await op<{ id: string }>('credit_notes.create', ventes, {
      clientEventId: randomUUID(), invoiceId: id, lines: [{ invoiceLineId: lines[0]!.lineId, qty: 1 }], date: null,
    });
    await op('credit_notes.post', ventes, { clientEventId: randomUUID(), creditNoteId: cn.id });
    expect((await op<{ vatBreakdown: unknown }>('invoices.get', ventes, { invoiceId: cn.id })).vatBreakdown).toEqual([
      { vatRateBp: 2000, htCentimes: 33333, vatCentimes: 6667 },
    ]);
    const cnRows = (await textOf(ventes, 'invoice', cn.id)).split('\n');
    expect(cnRows).toContain('Taux TVA');
    expect(cnRows).toContain('Prix unitaire HT');
    const i = cnRows.lastIndexOf('20 %');
    expect(cnRows.slice(i, i + 3)).toEqual(['20 %', '333,33 DH', '66,67 DH']);
  });

  it('a quote PDF has no VAT-per-rate block; an invoice without terms prints none', async () => {
    const ventes = tok(A, 'ventes');
    const { id } = await op<{ id: string }>('quotes.create', ventes, { customerId: A.p.customer, lines: [line(1, 1000)] });
    expect(await textOf(ventes, 'quote', id)).not.toContain('Taux TVA');
    const { id: inv } = await op<{ id: string }>('invoices.create', ventes, { clientEventId: randomUUID(), customerId: A.p.customer, lines: [line(1, 1000)] });
    const text = await textOf(ventes, 'invoice', inv);
    expect(text).toContain('Taux TVA');
    expect(text).not.toContain('Conditions de paiement');
  });

  it('GA-09: the invoice made from a delivery keeps the 6 % discount and 15,79 DH before VAT', async () => {
    const owner = L.as('owner');
    await t.asUser(owner, (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 50, 100000, 'test', NULL)`, [L.chair, L.cat.warehouse]));
    const order = (await t.asUser(owner, (q) =>
      q<{ v: string }>('SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
        L.p.customer,
        JSON.stringify([{ item_id: L.chair, qty: 4, unit_price_centimes: 395, list_price_centimes: 420, discount_bp: 600, price_source: 'manual', vat_rate_bp: 2000 }]),
      ]),
    ))[0]!.v;
    const ol = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1', [order])))[0]!.id;
    const dn = (await t.asUser(owner, (q) =>
      q<{ v: string }>('SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
        L.p.customer, JSON.stringify([{ item_id: L.chair, qty: 4, sales_order_line_id: ol }]), order, L.cat.warehouse,
      ]),
    ))[0]!.v;
    await t.asUser(owner, (q) => q('SELECT app.post_delivery_note($1)', [dn]));
    const ventes = tok(L, 'ventes');
    const { id } = await op<{ id: string }>('invoices.create_from_deliveries', ventes, { clientEventId: randomUUID(), deliveryNoteIds: [dn] });
    const inv = await op<{ htCentimes: number; lines: { listPriceCentimes: number | null; discountBp: number | null; unitPriceCentimes: number; htCentimes: number }[] }>(
      'invoices.get', ventes, { invoiceId: id },
    );
    expect(inv.lines.map((l) => [l.listPriceCentimes, l.discountBp, l.unitPriceCentimes, l.htCentimes])).toEqual([[420, 600, 395, 1579]]);
    expect(inv.htCentimes).toBe(1579);
    const rows = (await textOf(ventes, 'invoice', id)).split('\n');
    expect(rows).toContain('Rem. %');
    const i = rows.indexOf('Chaise');
    expect(rows.slice(i, i + 6)).toEqual(['Chaise', '4', '4,20', '6 %', '20 %', '15,79']);
  });

  it('N1: a posted invoice already printed with layout v1 is served from that stored file (byte-identical re-print)', async () => {
    const ventes = tok(L, 'ventes');
    const { id } = await op<{ id: string }>('invoices.create', ventes, { clientEventId: randomUUID(), customerId: L.p.customer, lines: [line(1, 4500)] });
    await postWithCheck(L, id);
    // The v1 file as the server stored it before W3-A1: the v1 rendering of this invoice at the v1 id.
    const exec = { pool, sessions, now: () => new Date() };
    const h = (await runOp(exec, REGISTRY.get('invoices.get')!, ventes, { invoiceId: id })) as Header;
    const legal = (await runOp(exec, INTERNAL_REGISTRY.get('documents.legal')!, ventes, { customerId: h.customerId, invoiceId: id })) as LegalAnswer;
    const v1Bytes = await renderPdf(invoiceLayoutV1(salesPdfDoc('invoice', h, legal, new Date()).doc));
    expect(pdfText(v1Bytes)).not.toContain('Taux TVA');
    const key = createHmac('sha256', testConfig().pinPepper).update('mosaid-pdf-file-id').digest();
    const v1 = postedInvoiceFileId(id, key, 'v1');
    const up = await app.inject({ method: 'POST', url: `/v1/files?id=${v1}&kind=document`, headers: { ...bearer(ventes), 'content-type': 'application/pdf' }, payload: v1Bytes });
    expect(up.statusCode).toBe(200);
    const r = await pdf(ventes, 'invoice', id);
    expect(r.statusCode).toBe(200);
    expect((r.json() as { fileId: string }).fileId).toBe(v1);
    expect((await download(ventes, v1)).rawPayload.equals(v1Bytes)).toBe(true);
  });

  it('retains a genuine v3 print at the old id and keeps its bytes intact', async () => {
    const ventes = tok(L, 'ventes');
    const { id } = await op<{ id: string }>('invoices.create', ventes, { clientEventId: randomUUID(), customerId: L.p.customer, lines: [line(1, 4500)] });
    await postWithCheck(L, id);
    const exec = { pool, sessions, now: () => new Date() };
    const h = (await runOp(exec, REGISTRY.get('invoices.get')!, ventes, { invoiceId: id })) as Header;
    const legal = (await runOp(exec, INTERNAL_REGISTRY.get('documents.legal')!, ventes, { customerId: h.customerId, invoiceId: id })) as LegalAnswer;
    const bytes = await renderPdf(invoiceLayoutV3(salesPdfDoc('invoice', h, legal, new Date()).doc));
    expect(pdfText(bytes).split('\n')).toContain('Prix unitaire');
    const key = createHmac('sha256', testConfig().pinPepper).update('mosaid-pdf-file-id').digest();
    const v3 = postedInvoiceFileId(id, key, 'v3');
    expect(v3).not.toBe(postedInvoiceFileId(id, key));
    const up = await app.inject({ method: 'POST', url: `/v1/files?id=${v3}&kind=document`, headers: { ...bearer(ventes), 'content-type': 'application/pdf' }, payload: bytes });
    expect(up.statusCode).toBe(200);
    const r = await pdf(ventes, 'invoice', id);
    expect(r.statusCode).toBe(200);
    expect(r.json().fileId).toBe(v3);
    expect((await download(ventes, v3)).rawPayload.equals(bytes)).toBe(true);
  });

  it('labels the stored TTC unit price independently of current company defaults, beside the actual HT amount', async () => {
    const ventes = tok(L, 'ventes');
    await t.asUser(L.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(true)'));
    try {
      const { id } = await op<{ id: string }>('invoices.create', ventes, {
        clientEventId: randomUUID(), customerId: L.p.customer, lines: [line(1, 123456789)],
      });
      await postWithCheck(L, id);
      await t.asUser(L.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
      const text = await textOf(ventes, 'invoice', id);
      for (const value of ['Prix unitaire TTC', 'Montant HT', '1 234 567,89', '1 028 806,57', '205 761,32']) expect(text).toContain(value);
      expect(text).not.toContain('Prix unitaire HT');
    } finally {
      await t.asUser(L.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
    }
  });

  it('layout v2 + M1: another file at the v1 id (not the v1 rendering of this invoice) is never served; the v2 file is made, no 409', async () => {
    const ventes = tok(L, 'ventes');
    const { id } = await op<{ id: string }>('invoices.create', ventes, { clientEventId: randomUUID(), customerId: L.p.customer, lines: [line(1, 4000)] });
    await postWithCheck(L, id);
    const key = createHmac('sha256', testConfig().pinPepper).update('mosaid-pdf-file-id').digest();
    const h = createHmac('sha256', key).update(`mosaid-pdf:invoice:${id}`).digest('hex');
    const v1 = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
    expect(postedInvoiceFileId(id, key, 'v1')).toBe(v1);
    const old = Buffer.from('%PDF-1.7\n% not the v1 rendering of this invoice\n');
    const up = await app.inject({ method: 'POST', url: `/v1/files?id=${v1}&kind=document`, headers: { ...bearer(ventes), 'content-type': 'application/pdf' }, payload: old });
    expect(up.statusCode).toBe(200);
    const r = await pdf(ventes, 'invoice', id);
    expect(r.statusCode).toBe(200);
    const { fileId } = r.json() as { fileId: string };
    expect(fileId).toBe(postedInvoiceFileId(id, key));
    expect(fileId).not.toBe(v1);
    expect(pdfText((await download(ventes, fileId)).rawPayload)).toContain('Taux TVA');
  });
});
