// Plan 4b V9 (server half of old Task 19): PDFs of quotes, delivery notes and invoices.
// Text is read back from the PDF (uncompressed streams, standard-font hex strings).
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { money, qtyFr } from '../src/pdf/render.js';
import { postedInvoiceFileId } from '../src/pdf/routes.js';
import { buildServer } from '../src/server.js';
import { pdfTextLayer } from './pdf-text.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { dbYearMonth } from '../../db/test/fixtures/db-day.js';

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
const pdf = (token: string | null, kind: string, id: string, body?: object) =>
  app.inject({ method: 'POST', url: `/v1/documents/${kind}/${id}/pdf`, headers: token ? bearer(token) : {}, ...(body ? { payload: body } : {}) });
const download = (token: string, id: string) => app.inject({ method: 'GET', url: `/v1/files/${id}`, headers: bearer(token) });

const WIN = new Map([[0x97, '—'], [0x96, '–'], [0x92, '’'], [0x80, '€']]);
/** Text drawn by the PDF: every <hex> string of a Tj / TJ, decoded as WinAnsi, one TJ array = one piece. */
function pdfText(buf: Buffer): string {
  const s = buf.toString('latin1');
  const pieces: string[] = [];
  for (const m of s.matchAll(/\[((?:<[0-9a-fA-F]*>\s*-?[\d.]*\s*)+)\]\s*TJ/g)) {
    let piece = '';
    for (const h of m[1]!.matchAll(/<([0-9a-fA-F]*)>/g)) {
      const bytes = Buffer.from(h[1]!, 'hex');
      for (const b of bytes) piece += WIN.get(b) ?? String.fromCharCode(b);
    }
    pieces.push(piece);
  }
  return pieces.join('\n');
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Atelier A', { live: false });
  L = await seedInvoicing(t, 'Atelier L', { live: true });
  for (const c of [A, L]) await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  pool = poolFor(t, 4);
  dir = mkdtempSync(join(tmpdir(), 'erp-pdf-'));
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir }), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

const line = (qty: number, price: number) => ({ description: 'Table chêne', qty, unitPriceCentimes: price, vatRateBp: 2000 });

describe('PDFs', () => {
  it('money() formats centimes the French way', () => {
    expect(money(9072000)).toBe('90 720,00');
    expect(money(5)).toBe('0,05');
    expect([qtyFr('2.000'), qtyFr('2.500'), qtyFr('0.125'), qtyFr('10.000'), qtyFr('7')]).toEqual(['2', '2,5', '0,125', '10', '7']);
  });

  it('draft quote: BROUILLON — sans valeur, no number, lines and totals from the database; served by GET /v1/files', async () => {
    const ventes = tok(A, 'ventes');
    const { id } = await op<{ id: string }>('quotes.create', ventes, { customerId: A.p.customer, lines: [line(2, 150000)] });
    const r = await pdf(ventes, 'quote', id);
    expect(r.statusCode).toBe(200);
    const { fileId, bytes } = r.json() as { fileId: string; bytes: number };
    const f = await download(ventes, fileId);
    expect(f.statusCode).toBe(200);
    expect(f.headers['content-type']).toBe('application/pdf');
    expect(f.rawPayload.length).toBe(bytes);
    const text = pdfText(f.rawPayload);
    expect(text).toContain('BROUILLON — sans valeur');
    expect(text).toContain('Devis');
    expect(text).not.toMatch(/DV-/);
    expect(text).toContain('Table chêne');
    // W10c: the currency label is DH, never MAD.
    expect(text).toContain('3 000,00 DH'); // HT 300000
    expect(text).toContain('3 600,00 DH'); // TTC
    expect(text).not.toContain('MAD');
    expect(text).toContain('Client 1 SARL');
  });

  it('T02-001: an Arabic item label goes through the route and embeds IBM Plex Sans Arabic', async () => {
    const ventes = tok(A, 'ventes');
    const { id } = await op<{ id: string }>('quotes.create', ventes, {
      customerId: A.p.customer,
      lines: [{ ...line(1, 1000), description: 'طاولة خشب البلوط 180 cm' }],
    });
    const r = await pdf(ventes, 'quote', id);
    expect(r.statusCode).toBe(200);
    const raw = (await download(ventes, (r.json() as { fileId: string }).fileId)).rawPayload.toString('latin1');
    expect(raw).toMatch(/\/BaseFont \/[A-Z]{6}\+IBMPlexSansArabic-Regular/);
    expect(pdfText(Buffer.from(raw, 'latin1'))).toContain('Client 1 SARL');
  });

  it('cancelled quote: ANNULÉ mark (not BROUILLON); without a number if cancelled as a draft, with it if it was sent', async () => {
    const ventes = tok(A, 'ventes');
    const textOf = async (id: string) => {
      const r = await pdf(ventes, 'quote', id);
      expect(r.statusCode).toBe(200);
      return pdfText((await download(ventes, (r.json() as { fileId: string }).fileId)).rawPayload);
    };
    const { id: d } = await op<{ id: string }>('quotes.create', ventes, { customerId: A.p.customer, lines: [line(1, 1000)] });
    await op('quotes.cancel', ventes, { quoteId: d });
    const t1 = await textOf(d);
    expect(t1).toContain('ANNULÉ');
    expect(t1).not.toContain('BROUILLON');
    expect(t1).not.toMatch(/DV-/);
    const { id: s } = await op<{ id: string }>('quotes.create', ventes, { customerId: A.p.customer, lines: [line(1, 1000)] });
    const { number } = await op<{ number: number }>('quotes.send', ventes, { quoteId: s });
    await op('quotes.cancel', ventes, { quoteId: s });
    const t2 = await textOf(s);
    expect(t2).toContain('ANNULÉ');
    expect(t2).not.toContain('BROUILLON');
    const year = (await dbYearMonth(t)).y;
    expect(t2).toContain(`Devis DV-${year}-${String(number).padStart(4, '0')}`);
  });

  it('posted invoice: printed number, seller mentions (ICE, IF, RC, Patente, CNSS), no watermark; made once', async () => {
    const ventes = tok(L, 'ventes');
    const { id } = await op<{ id: string }>('invoices.create', ventes, {
      clientEventId: randomUUID(), customerId: L.p.customer, lines: [line(1, 150000), { ...line(1, 10000), vatRateBp: 0 }],
    });
    const { lines } = await op<{ lines: { lineId: string }[] }>('invoices.get', ventes, { invoiceId: id });
    await op('invoices.update', ventes, { invoiceId: id, vatExemptions: [{ lineId: lines[1]!.lineId, outOfScope: true, reference: 'REF-PDF-TEST' }] });
    const { checkId } = await op<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: id });
    await op('checks.decide', tok(L, 'checker'), { checkId, approve: true });
    await op('invoices.post', ventes, { invoiceId: id });
    const inv = await op<{ displayNumber: string }>('invoices.get', ventes, { invoiceId: id });
    const r1 = await pdf(ventes, 'invoice', id);
    expect(r1.statusCode).toBe(200);
    const a = r1.json() as { fileId: string };
    const text = pdfText((await download(ventes, a.fileId)).rawPayload);
    expect(text).toContain(`Facture ${inv.displayNumber}`);
    for (const m of ['ICE : 000000000000001', 'IF : IF-TEST', 'RC : RC-TEST', 'Patente : TP-TEST', 'CNSS : CNSS-TEST', 'ICE : 000000000000002']) {
      expect(text, m).toContain(m);
    }
    expect(text).toContain('Hors champ de TVA — REF-PDF-TEST');
    expect(text).toContain('1 900,00 DH');
    expect(text).not.toContain('BROUILLON');
    const r2 = await pdf(ventes, 'invoice', id);
    expect((r2.json() as { fileId: string }).fileId).toBe(a.fileId);
    const files = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM files WHERE id = $1', [a.fileId]));
    expect(files[0]!.n).toBe(1);
  });

  it('FIN-05.2 (CGI art. 145): a credit note names and prints the invoice it corrects, with its date', async () => {
    const ventes = tok(L, 'ventes');
    const { id } = await op<{ id: string }>('invoices.create', ventes, { clientEventId: randomUUID(), customerId: L.p.customer, lines: [line(1, 150000)] });
    const { checkId } = await op<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: id });
    await op('checks.decide', tok(L, 'checker'), { checkId, approve: true });
    await op('invoices.post', ventes, { invoiceId: id });
    const inv = await op<{ displayNumber: string; invoiceDate: string; lines: { lineId: string }[] }>('invoices.get', ventes, { invoiceId: id });
    const cn = await op<{ id: string }>('credit_notes.create', ventes, { clientEventId: randomUUID(), invoiceId: id, lines: [{ invoiceLineId: inv.lines[0]!.lineId, qty: 1 }], date: null });
    await op('credit_notes.post', ventes, { clientEventId: randomUUID(), creditNoteId: cn.id });
    const got = await op<{ corrects: { invoiceId: string; displayNumber: string; invoiceDate: string } | null }>('invoices.get', ventes, { invoiceId: cn.id });
    expect(got.corrects).toEqual({ invoiceId: id, displayNumber: inv.displayNumber, invoiceDate: inv.invoiceDate, isDeposit: false });
    const text = pdfText((await download(ventes, ((await pdf(ventes, 'invoice', cn.id)).json() as { fileId: string }).fileId)).rawPayload);
    const [y, m, d] = inv.invoiceDate.split('-');
    expect(text).toContain('Facture corrigée');
    expect(text).toContain(`${inv.displayNumber} du ${d}/${m}/${y}`);
    // an invoice names none
    expect((await op<{ corrects: unknown }>('invoices.get', ventes, { invoiceId: id })).corrects).toBeNull();
  });

  it('invoice of a company not live: BROUILLON and no FA- number', async () => {
    const ventes = tok(A, 'ventes');
    const { id } = await op<{ id: string }>('invoices.create', ventes, { clientEventId: randomUUID(), customerId: A.p.customer, lines: [line(1, 1000)] });
    const r = await pdf(ventes, 'invoice', id);
    const text = pdfText((await download(ventes, (r.json() as { fileId: string }).fileId)).rawPayload);
    expect(text).toContain('BROUILLON — sans valeur');
    expect(text).not.toMatch(/FA-/);
  });

  it('delivery note: quantities, no price', async () => {
    const owner = tok(A, 'owner');
    await t.asUser(A.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 100, 100000, 'test', NULL)`, [A.cat.wood, A.cat.warehouse]));
    const { id } = await op<{ id: string }>('deliveries.create', owner, {
      customerId: A.p.customer,
      lines: [{ itemId: A.cat.wood, qty: 3 }],
      locationId: A.cat.warehouse,
    });
    await op('deliveries.post', owner, { deliveryNoteId: id });
    const r = await pdf(owner, 'delivery_note', id);
    const text = pdfText((await download(owner, (r.json() as { fileId: string }).fileId)).rawPayload);
    const dn = await op<{ displayNumber: string }>('deliveries.get', owner, { deliveryNoteId: id });
    expect(dn.displayNumber).toMatch(/^BL-\d{4}-\d{4,}$/);
    expect(text).toContain(`Bon de livraison ${dn.displayNumber}`);
    expect(text.split('\n')).toContain('3');
    expect(text).not.toContain('3.000');
    expect(text).not.toContain('Total TTC');
    expect(text).not.toContain('Prix unitaire');
    expect(text).not.toContain('BROUILLON');
  });

  it('M1 attack: a file placed at the posted invoice PDF id (even knowing it) is never served as the PDF; another person cannot reuse a file id', async () => {
    const ventes = tok(L, 'ventes');
    const { id } = await op<{ id: string }>('invoices.create', ventes, { clientEventId: randomUUID(), customerId: L.p.customer, lines: [line(1, 2000)] });
    const { checkId } = await op<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: id });
    await op('checks.decide', tok(L, 'checker'), { checkId, approve: true });
    await op('invoices.post', ventes, { invoiceId: id });
    // The id is not the old guessable sha256(invoice) one.
    const { createHash, createHmac } = await import('node:crypto');
    const h = createHash('sha256').update(`mosaid-pdf:invoice:${id}`).digest('hex');
    const guessable = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
    // An insider who somehow knows the server id (here: computed with the test secret) uploads first.
    const key = createHmac('sha256', testConfig().pinPepper).update('mosaid-pdf-file-id').digest();
    const serverId = postedInvoiceFileId(id, key);
    expect(serverId).not.toBe(guessable);
    const fake = Buffer.from('%PDF-1.7\n% fake invoice with other bank details\n');
    const up = await app.inject({ method: 'POST', url: `/v1/files?id=${serverId}&kind=document`, headers: { ...bearer(tok(L, 'finance')), 'content-type': 'application/pdf' }, payload: fake });
    expect(up.statusCode).toBe(200);
    const r = await pdf(ventes, 'invoice', id);
    expect(r.statusCode).toBe(409);
    // Normal case on another invoice: made once, served to a second person, never re-registered by them.
    const { id: id2 } = await op<{ id: string }>('invoices.create', ventes, { clientEventId: randomUUID(), customerId: L.p.customer, lines: [line(1, 3000)] });
    await op('invoices.post', ventes, { invoiceId: id2 });
    const a = (await pdf(ventes, 'invoice', id2)).json() as { fileId: string };
    const b = (await pdf(tok(L, 'owner'), 'invoice', id2)).json() as { fileId: string };
    expect(b.fileId).toBe(a.fileId);
    // 0048: another person uploading the same bytes at an existing id -> invalid_event.
    const bytes = (await download(ventes, a.fileId)).rawPayload;
    const again = await app.inject({ method: 'POST', url: `/v1/files?id=${a.fileId}&kind=document`, headers: { ...bearer(tok(L, 'owner')), 'content-type': 'application/pdf' }, payload: bytes });
    expect(again.statusCode).toBe(400);
    expect(again.json()).toEqual({ code: 'invalid_event' });
  });

  it('order (verdict V4 §5): Bon de commande + BC number, DH, line-unit quantity; never Facture / Pro forma; same content -> same file id, one file', async () => {
    const ventes = tok(A, 'ventes');
    const { id: q } = await op<{ id: string }>('quotes.create', ventes, { customerId: A.p.customer, lines: [line(2.5, 150000)] });
    const { orderId } = await op<{ orderId: string }>('quotes.confirm', ventes, { quoteId: q });
    const o = await op<{ displayNumber: string }>('orders.get', ventes, { orderId });
    expect(o.displayNumber).toMatch(/^BC-\d{4}-\d{4}$/);
    const r1 = await pdf(ventes, 'order', orderId);
    expect(r1.statusCode).toBe(200);
    const a = r1.json() as { fileId: string; bytes: number };
    const text = pdfText((await download(ventes, a.fileId)).rawPayload);
    expect(text).toContain(`Bon de commande ${o.displayNumber}`);
    expect(text).toContain('Table chêne');
    expect(text.split('\n')).toContain('2,5');
    expect(text).toContain('3 750,00 DH'); // HT 375000
    expect(text).toContain('4 500,00 DH'); // TTC
    expect(text).toContain('Total TTC');
    for (const no of ['Facture', 'FACTURE', 'Pro forma', 'PRO FORMA', 'BROUILLON', 'ANNULÉ', 'MAD']) expect(text, no).not.toContain(no);
    // Same order, same content, another person: same file id, one file row.
    const r2 = await pdf(tok(A, 'owner'), 'order', orderId);
    expect((r2.json() as { fileId: string }).fileId).toBe(a.fileId);
    const r3 = await pdf(ventes, 'order', orderId);
    expect((r3.json() as { fileId: string }).fileId).toBe(a.fileId);
    const files = await t.asAdmin((x) => x<{ n: number }>('SELECT count(*)::int AS n FROM files WHERE id = $1', [a.fileId]));
    expect(files[0]!.n).toBe(1);
  });

  it('cancelled order: ANNULÉ mark, number kept, a new file (content changed); other company -> 404; no sales.view -> 403', async () => {
    const ventes = tok(A, 'ventes');
    const { id: q } = await op<{ id: string }>('quotes.create', ventes, { customerId: A.p.customer, lines: [line(1, 1000)] });
    const { orderId } = await op<{ orderId: string }>('quotes.confirm', ventes, { quoteId: q });
    const open = (await pdf(ventes, 'order', orderId)).json() as { fileId: string };
    await op('orders.cancel', ventes, { orderId });
    const r = await pdf(ventes, 'order', orderId);
    expect(r.statusCode).toBe(200);
    const c = r.json() as { fileId: string };
    expect(c.fileId).not.toBe(open.fileId);
    const text = pdfText((await download(ventes, c.fileId)).rawPayload);
    const o = await op<{ displayNumber: string }>('orders.get', ventes, { orderId });
    expect(text).toContain('ANNULÉ');
    expect(text).toContain(`Bon de commande ${o.displayNumber}`);
    expect(text).not.toContain('BROUILLON');
    expect((await pdf(tok(L, 'owner'), 'order', orderId)).statusCode).toBe(404);
    for (const role of ['worker', 'achats'] as const) expect([role, (await pdf(tok(A, role), 'order', orderId)).statusCode]).toEqual([role, 403]);
    expect((await pdf(tok(A, 'owner'), 'sales_order', orderId)).statusCode).toBe(400);
  });

  it('permissions: no session -> 401; worker -> 403 and cannot read a document file; company L on A -> 404; bad kind -> 400', async () => {
    const { id } = await op<{ id: string }>('quotes.create', tok(A, 'owner'), { customerId: A.p.customer, lines: [line(1, 100)] });
    expect((await pdf(null, 'quote', id)).statusCode).toBe(401);
    expect((await pdf(tok(A, 'worker'), 'quote', id)).statusCode).toBe(403);
    expect((await pdf(tok(L, 'owner'), 'quote', id)).statusCode).toBe(404);
    expect((await pdf(tok(A, 'owner'), 'payslip', id)).statusCode).toBe(400);
    const made = (await pdf(tok(A, 'owner'), 'quote', id)).json() as { fileId: string };
    expect((await download(tok(A, 'worker'), made.fileId)).statusCode).toBe(404);
    expect((await download(tok(L, 'owner'), made.fileId)).statusCode).toBe(404);
  });
});

describe('PDFs: a read-only accountant prints but does not upload (#143)', () => {
  it('comptable_lecture prints a draft quote and a not-yet-printed posted invoice (200) but is refused POST /v1/files kind document', async () => {
    const ventes = tok(L, 'ventes');
    const acct = tok(L, 'comptable_lecture');
    const quote = await op<{ id: string }>('quotes.create', ventes, { customerId: L.p.customer, lines: [line(1, 1000)] });
    expect((await pdf(acct, 'quote', quote.id)).statusCode).toBe(200);

    const { id } = await op<{ id: string }>('invoices.create', ventes, { clientEventId: randomUUID(), customerId: L.p.customer, lines: [line(1, 150000)] });
    const { checkId } = await op<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: id });
    await op('checks.decide', tok(L, 'checker'), { checkId, approve: true });
    await op('invoices.post', ventes, { invoiceId: id });
    expect((await pdf(acct, 'invoice', id)).statusCode).toBe(200);

    const up = await app.inject({
      method: 'POST',
      url: `/v1/files?id=${randomUUID()}&kind=document`,
      headers: { ...bearer(acct), 'content-type': 'application/octet-stream' },
      payload: Buffer.from('%PDF-1.4\n%%EOF'),
    });
    expect(up.statusCode).toBe(403);
    expect((up.json() as { code: string }).code).toBe('forbidden_role');
  });
});

// #444: which language the regular quote prints in. Customer Arabic wins; else the session's `lang`; else French.
describe('quote PDF language (#444)', () => {
  const layer = async (token: string, id: string, body?: object) => {
    const r = await pdf(token, 'quote', id, body);
    expect(r.statusCode).toBe(200);
    return pdfTextLayer((await download(token, (r.json() as { fileId: string }).fileId)).rawPayload);
  };
  const setLanguage = (token: string, language: 'fr' | 'ar') => op('customers.set_mail', token, { customerId: A.p.customer, email: null, language, optedOut: false });
  // A multi-word Arabic label is drawn word by word: it is on the page when each of its words is.
  const hasLabel = (text: string, label: string) => label.split(/\s+/).every((w) => text.includes(w));
  const AR_WORDS = ['عرض أثمان', 'البيان', 'الكمية', 'ثمن الوحدة', 'المبلغ دون ضريبة (HT)', 'المجموع شامل الضريبة (TTC)'];
  const FR_WORDS = ['Devis', 'Désignation', 'Qté', 'Prix unitaire', 'Montant HT', 'Total TTC'];

  it('no body, French customer: French and left to right, as before', async () => {
    const owner = tok(A, 'owner');
    const { id } = await op<{ id: string }>('quotes.create', owner, { customerId: A.p.customer, lines: [line(2, 12345)] });
    const text = await layer(owner, id);
    for (const w of FR_WORDS) expect(text).toContain(w);
    expect(text).toContain('296,28 DH');
    expect(text).toContain('246,90 DH');
    expect(text).toContain('49,38 DH');
    expect(text).not.toContain('عرض أثمان');
  });

  it('Arabic session, French customer: Arabic labels, Western digits, money in the existing format', async () => {
    const owner = tok(A, 'owner');
    const { id } = await op<{ id: string }>('quotes.create', owner, { customerId: A.p.customer, lines: [line(2, 12345)] });
    const text = await layer(owner, id, { lang: 'ar' });
    for (const w of AR_WORDS) expect([w, hasLabel(text, w)]).toEqual([w, true]);
    for (const w of ['Désignation', 'Total HT', 'Total TTC', 'Prix unitaire']) expect(text).not.toContain(w);
    expect(text).toContain('246,90 DH');
    expect(text).toContain('49,38 DH');
    expect(text).toContain('296,28 DH');
    expect(text).not.toMatch(/[\u0660-\u0669\u06F0-\u06F9]/);
  });

  it('French session, Arabic customer: the customer wins, Arabic', async () => {
    const owner = tok(A, 'owner');
    await setLanguage(owner, 'ar');
    try {
      const { id } = await op<{ id: string }>('quotes.create', owner, { customerId: A.p.customer, lines: [line(2, 12345)] });
      for (const body of [undefined, { lang: 'fr' as const }]) {
        const text = await layer(owner, id, body);
        for (const w of AR_WORDS) expect([w, hasLabel(text, w)]).toEqual([w, true]);
        expect(text).not.toContain('Désignation');
      }
    } finally {
      await setLanguage(owner, 'fr');
    }
  });

  it('French session and French customer with lang fr: French; a bad lang is refused', async () => {
    const owner = tok(A, 'owner');
    const { id } = await op<{ id: string }>('quotes.create', owner, { customerId: A.p.customer, lines: [line(1, 1000)] });
    expect(await layer(owner, id, { lang: 'fr' })).toContain('Désignation');
    expect((await pdf(owner, 'quote', id, { lang: 'en' })).statusCode).toBe(400);
    expect((await pdf(owner, 'quote', id, { other: 1 })).statusCode).toBe(400);
  });

  it('only the quote follows the language: an order stays French in an Arabic session', async () => {
    const owner = tok(A, 'owner');
    const { id: q } = await op<{ id: string }>('quotes.create', owner, { customerId: A.p.customer, lines: [line(1, 1000)] });
    const { orderId } = await op<{ orderId: string }>('quotes.confirm', owner, { quoteId: q });
    const r = await pdf(owner, 'order', orderId, { lang: 'ar' });
    expect(r.statusCode).toBe(200);
    expect(pdfTextLayer((await download(owner, (r.json() as { fileId: string }).fileId)).rawPayload)).toContain('Désignation');
  });
});
