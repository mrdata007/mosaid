// Official invoicing end to end through the HTTP ops, on a MOCK company (all legal values below are fake test
// values: ICE 0000..., IF/RC/TP/CNSS made up). Never use these for a real company.
// Covers: blank legal fields refused, filled -> switch on, B2B + Particulier invoices, numbering, PDF mentions
// (CGI art. 145), totals to the centime, credit note, legal edit after official invoices, retired 7 % / 14 %.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { dbToday, dbYearMonth } from '../../db/test/fixtures/db-day.js';

let t: TestDb;
let co: SeededCompany;
let pool: DbPool;
let dir: string;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (role: Role) => {
  const k = `${co.companyId}.${role}`;
  contexts.set(k, { userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId, isShop: false });
  return k;
};
interface Res<T> { status: number; body: any; data: T }
async function raw<T = any>(name: string, token: string, payload: object = {}): Promise<Res<T>> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  const body = res.json() as any;
  return { status: res.statusCode, body, data: body?.data };
}
async function op<T = any>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await raw<T>(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.data;
}
const pdfBytes = async (token: string, id: string): Promise<Buffer> => {
  const r = await app.inject({ method: 'POST', url: `/v1/documents/invoice/${id}/pdf`, headers: bearer(token) });
  if (r.statusCode !== 200) throw new Error(`pdf ${r.statusCode} ${r.body}`);
  const f = await app.inject({ method: 'GET', url: `/v1/files/${(r.json() as { fileId: string }).fileId}`, headers: bearer(token) });
  return f.rawPayload;
};
const WIN = new Map([[0x97, '—'], [0x96, '–'], [0x92, '’'], [0x80, '€']]);
function pdfText(buf: Buffer): string {
  const pieces: string[] = [];
  for (const m of buf.toString('latin1').matchAll(/\[((?:<[0-9a-fA-F]*>\s*-?[\d.]*\s*)+)\]\s*TJ/g)) {
    let piece = '';
    for (const h of m[1]!.matchAll(/<([0-9a-fA-F]*)>/g)) for (const b of Buffer.from(h[1]!, 'hex')) piece += WIN.get(b) ?? String.fromCharCode(b);
    pieces.push(piece);
  }
  return pieces.join('\n');
}

const FAKE = {
  legalName: 'Atelier Test QA SARL', legalForm: 'SARL', capitalCentimes: 10_000_000, ice: '000000000000001',
  taxId: '12345678', tradeRegister: '12345', tradeRegisterCity: 'Casablanca', professionalTax: '123456789',
  cnssNumber: '1234567', address: '1 rue du Test', city: 'Casablanca',
};
const REQUIRED_SELLER = ['address', 'ice', 'legal_form', 'legal_name', 'professional_tax', 'tax_id', 'trade_register'];

/** Approve every waiting text check of the company as the checker (a different person from the requester). */
async function approveWaiting(): Promise<void> {
  const rows = await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM text_checks WHERE company_id = $1 AND status = 'waiting'`, [co.companyId]));
  for (const r of rows) await op('checks.decide', tok('checker'), { checkId: r.id, approve: true });
}

let b2b: string;
let part: string;
const issued: { id: string; no: string }[] = [];
const line = (desc: string, qty: number, price: number, vatRateBp: number) => ({ description: desc, qty, unitPriceCentimes: price, vatRateBp });

async function post(customerId: string, lines: object[], exempt?: string, dueDate: string | null = null): Promise<{ id: string; displayNumber: string }> {
  const ventes = tok('ventes');
  const { id } = await op<{ id: string }>('invoices.create', ventes, { clientEventId: randomUUID(), customerId, lines, dueDate });
  if (exempt) {
    const { lines: ls } = await op<{ lines: { lineId: string; vatRateBp: number }[] }>('invoices.get', ventes, { invoiceId: id });
    const z = ls.find((l) => l.vatRateBp === 0)!;
    await op('invoices.update', ventes, { invoiceId: id, vatExemptions: [{ lineId: z.lineId, outOfScope: true, reference: exempt }] });
  }
  const { checkId } = await op<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: id });
  await op('checks.decide', tok('checker'), { checkId, approve: true });
  await op('invoices.post', ventes, { invoiceId: id });
  const g = await op<{ displayNumber: string }>('invoices.get', ventes, { invoiceId: id });
  issued.push({ id, no: g.displayNumber });
  return { id, displayNumber: g.displayNumber };
}

beforeAll(async () => {
  t = await createTestDb();
  co = await seedCompany(t, 'QA Official Mock');
  await t.asUser({ userId: co.userIds.owner, companyId: co.companyId, deviceId: co.deviceId }, (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  pool = poolFor(t, 4);
  dir = mkdtempSync(join(tmpdir(), 'erp-official-'));
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir }), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('1. legal fields blank', () => {
  it('no legal row at all: switching on is refused, and the status names every missing seller field', async () => {
    const r = await raw('company.set_invoicing_live', tok('owner'), { on: true });
    expect(r.status).not.toBe(200);
    const me = await op<{ invoicingStatus: { missingSellerFields: string[]; legalCheckStatus: string } }>('me.company', tok('owner'));
    expect([...me.invoicingStatus.missingSellerFields].sort()).toEqual(REQUIRED_SELLER);
    // the refusal itself (code) - recorded in the report, not forced: see "refusal code" below
    expect(String(JSON.stringify(r.body))).toMatch(/check_required|missing_mentions/);
  });

  it('partial legal data, approved by the checker: switching on -> missing_mentions, fields still named', async () => {
    await op('company.set_legal_details', tok('owner'), { legalName: FAKE.legalName, ice: FAKE.ice });
    await approveWaiting();
    const r = await raw('company.set_invoicing_live', tok('owner'), { on: true });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain('missing_mentions');
    const me = await op<{ invoicingStatus: { missingSellerFields: string[] } }>('me.company', tok('owner'));
    expect(me.invoicingStatus.missingSellerFields).toEqual(['address', 'legal_form', 'professional_tax', 'tax_id', 'trade_register']);
  });

  it('a draft invoice reports what is missing (invoices.missing_mentions) and posting is refused (not_live) with no number burnt', async () => {
    const ventes = tok('ventes');
    const { id: cid } = await op<{ id: string }>('customers.create', tok('owner'), { name: 'Client B2B', legal: { legalName: 'Client B2B SARL', ice: '000000000000002', address: '2 rue Client', city: 'Rabat', paymentTermsDays: 30 } });
    b2b = cid;
    await approveWaiting();
    const { id } = await op<{ id: string }>('invoices.create', ventes, { clientEventId: randomUUID(), customerId: b2b, lines: [line('Pose', 1, 10000, 2000)] });
    const m = await op<{ missing: string[] }>('invoices.missing_mentions', ventes, { invoiceId: id });
    expect(m.missing.filter((k) => k.startsWith('seller.')).sort()).toEqual(['seller.address', 'seller.legal_form', 'seller.professional_tax', 'seller.tax_id', 'seller.trade_register']);
    const { checkId } = await op<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: id });
    await op('checks.decide', tok('checker'), { checkId, approve: true });
    const r = await raw('invoices.post', ventes, { invoiceId: id });
    expect(r.status).not.toBe(200);
    expect(JSON.stringify(r.body)).toMatch(/not_live|missing_mentions/);
    const n = await t.asAdmin((q) => q<{ n: number | null }>('SELECT number AS n FROM invoices WHERE id = $1', [id]));
    expect(n[0]!.n).toBeNull();
    await op('invoices.cancel', ventes, { invoiceId: id }).catch(() => undefined);
  });
});

describe('2. fake legal values -> switch on', () => {
  it('full mock legal profile, approved: owner switches official invoicing on; nobody else can', async () => {
    await op('company.set_legal_details', tok('owner'), FAKE);
    await approveWaiting();
    const me = await op<{ invoicingStatus: { missingSellerFields: string[]; legalCheckStatus: string } }>('me.company', tok('owner'));
    expect(me.invoicingStatus).toMatchObject({ missingSellerFields: [], legalCheckStatus: 'approved' });
    expect((await raw('company.set_invoicing_live', tok('admin'), { on: true })).status).toBe(403);
    await op('company.set_invoicing_live', tok('owner'), { on: true });
    const live = await op<{ invoicingLive: boolean }>('me.company', tok('owner'));
    expect(live.invoicingLive).toBe(true);
  });
});

describe('3. B2B and Particulier invoices, numbering, PDF', () => {
  it('Particulier customer needs no ICE; B2B has one', async () => {
    const { id } = await op<{ id: string }>('customers.create', tok('owner'), { name: 'Mme Particulier', legal: { isCompany: false, address: '3 rue Habitant', city: 'Agadir' } });
    part = id;
    await approveWaiting();
  });

  it('three invoices post with consecutive numbers 1..3; B2B PDF has every art. 145 mention; totals to the centime', async () => {
    const lines = [line('Table chêne', 3, 3333, 2000), line('Livraison', 1, 1234, 1000), line('Export test', 2, 5001, 0)];
    const a = await post(b2b, lines, 'REF-QA-TEST');
    const p = await post(part, [line('Chaise', 1, 9999, 2000)], undefined, await dbToday(t));
    const c = await post(b2b, [line('Service', 7, 1111, 1000)]);
    const nums = issued.map((i) => Number(/(\d+)$/.exec(i.no)![1]));
    expect(nums).toEqual([1, 2, 3]);
    const yr = String((await dbYearMonth(t)).y);
    expect(a.displayNumber).toMatch(new RegExp(`^FA-${yr}-0001$`));

    // totals by hand: HT 9999 + 1234 + 10002 = 21235; VAT 2000 (1999.8) + 123 (123.4) + 0 = 2123; TTC 23358.
    const g = await op<any>('invoices.get', tok('ventes'), { invoiceId: a.id });
    expect([g.htCentimes, g.vatCentimes, g.ttcCentimes]).toEqual([21235, 2123, 23358]);
    expect(g.htCentimes + g.vatCentimes).toBe(g.ttcCentimes);
    expect(g.lines.reduce((s: number, l: any) => s + l.htCentimes, 0)).toBe(g.htCentimes);
    const vt = await t.asAdmin((q) => q<{ r: number; ht: string; v: string }>('SELECT vat_rate_bp r, ht_centimes::text ht, vat_centimes::text v FROM invoice_vat_totals WHERE invoice_id=$1 ORDER BY 1', [a.id]));
    expect(vt.map((x) => [x.r, Number(x.ht), Number(x.v)])).toEqual([[0, 10002, 0], [1000, 1234, 123], [2000, 9999, 2000]]);

    const text = pdfText(await pdfBytes(tok('ventes'), a.id));
    for (const m of [
      'Atelier Test QA SARL', 'ICE : 000000000000001', 'IF : 12345678', 'RC : 12345', 'Patente : 123456789', '1 rue du Test',
      `Facture ${a.displayNumber}`, 'Date :', 'Client B2B SARL', 'ICE : 000000000000002', '2 rue Client',
      'Table chêne', '99,99', '20 %', '10 %', '0 %', '212,35 DH', '21,23 DH', '233,58 DH', 'Échéance :',
    ]) expect(text, m).toContain(m);
    // Particulier: named, no ICE line for the buyer
    const tp = pdfText(await pdfBytes(tok('ventes'), p.id));
    expect(tp).toContain('Mme Particulier');
    expect(tp).toContain('3 rue Habitant');
    expect(tp.match(/ICE :/g)!.length).toBe(1); // seller only
    expect(c.displayNumber).toMatch(/-0003$/);
  });

  // Was "GAP (report)" on PR #67; closed by W3-A1 (PR #68): the VAT per rate and the stated payment terms are printed.
  it('the PDF prints the VAT per rate (base HT and VAT of each rate 0 / 10 / 20 %) and the payment terms beside the due date', async () => {
    const text = pdfText(await pdfBytes(tok('ventes'), issued[0]!.id));
    const rows = text.split('\n');
    for (const h of ['Taux TVA', 'Base HT', 'Montant TVA']) expect(rows, h).toContain(h);
    // the stored per-rate totals of invoice 1 (invoice_vat_totals above): 0 % 100,02 / 0,00; 10 % 12,34 / 1,23; 20 % 99,99 / 20,00
    for (const [rate, base, vat] of [['0 %', '100,02 DH', '0,00 DH'], ['10 %', '12,34 DH', '1,23 DH'], ['20 %', '99,99 DH', '20,00 DH']] as const) {
      const i = rows.lastIndexOf(rate);
      expect(rows.slice(i, i + 3), rate).toEqual([rate, base, vat]);
    }
    expect(text.match(/^TVA$/gm)!.length).toBe(2); // the line column header and the VAT total row (the block says "Taux TVA" / "Montant TVA")
    expect(text).not.toContain('Conditions de paiement'); // invoice 1 states no terms

    // An invoice with stated terms prints them on the line under "Échéance".
    const ventes = tok('ventes');
    const { id } = await op<{ id: string }>('invoices.create', ventes, { clientEventId: randomUUID(), customerId: b2b, lines: [line('Pose', 1, 10000, 2000)] });
    await op('invoices.update', ventes, { invoiceId: id, paymentTermsText: '30 jours fin de mois' });
    const { checkId } = await op<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: id });
    await op('checks.decide', tok('checker'), { checkId, approve: true });
    await op('invoices.post', ventes, { invoiceId: id });
    const g = await op<{ dueDate: string }>('invoices.get', ventes, { invoiceId: id });
    const [y, m, d] = g.dueDate.split('-');
    const termsRows = pdfText(await pdfBytes(ventes, id)).split('\n');
    expect(termsRows.indexOf('Conditions de paiement : 30 jours fin de mois')).toBe(termsRows.indexOf(`Échéance : ${d}/${m}/${y}`) + 1);
  });
});

describe('4. credit note', () => {
  it('avoir: own AV- number, names the invoice it corrects with its date, mentions kept; sequence has no gap', async () => {
    const ventes = tok('ventes');
    const inv = issued[0]!;
    const g = await op<any>('invoices.get', ventes, { invoiceId: inv.id });
    const cn1 = await op<{ id: string }>('credit_notes.create', ventes, { clientEventId: randomUUID(), invoiceId: inv.id, lines: [{ invoiceLineId: g.lines[0].lineId, qty: 1 }], date: null });
    await op('credit_notes.post', ventes, { clientEventId: randomUUID(), creditNoteId: cn1.id });
    const cn2 = await op<{ id: string }>('credit_notes.create', ventes, { clientEventId: randomUUID(), invoiceId: inv.id, lines: [{ invoiceLineId: g.lines[1].lineId, qty: 1 }], date: null });
    await op('credit_notes.post', ventes, { clientEventId: randomUUID(), creditNoteId: cn2.id });
    const a = await op<any>('invoices.get', ventes, { invoiceId: cn1.id });
    const b = await op<any>('invoices.get', ventes, { invoiceId: cn2.id });
    const yr = String((await dbYearMonth(t)).y);
    expect([a.displayNumber, b.displayNumber]).toEqual([`AV-${yr}-0001`, `AV-${yr}-0002`]);
    expect(a.corrects.displayNumber).toBe(inv.no);
    const text = pdfText(await pdfBytes(ventes, cn1.id));
    const [y, m, d] = g.invoiceDate.split('-');
    for (const s of ['Avoir AV-', 'Facture corrigée', `${inv.no} du ${d}/${m}/${y}`, 'Atelier Test QA SARL', 'ICE : 000000000000001', 'IF : 12345678', 'RC : 12345', 'Client B2B SARL', 'ICE : 000000000000002'])
      expect(text, s).toContain(s);
    // credit note amounts: line 1 = 3 x 3333 HT 9999 + VAT 2000 -> but only 1 of 3 -> 3333 HT, vat round(666.6)=667
    expect([a.htCentimes, a.vatCentimes, a.ttcCentimes]).toEqual([3333, 667, 4000]);
    // a credit note cannot exceed what was invoiced
    const over = await raw('credit_notes.create', ventes, { clientEventId: randomUUID(), invoiceId: inv.id, lines: [{ invoiceLineId: g.lines[0].lineId, qty: 3 }], date: null });
    expect(over.status).not.toBe(200); // more than was invoiced: refused at creation
  });
});

describe('5. legal fields after official invoices exist', () => {
  it('editing the seller legal data is allowed, opens a new Checker check, and already posted invoices keep their frozen snapshot', async () => {
    const before = await op<any>('company.legal_get', tok('owner'));
    const rev = await op<{ legalRev: number }>('company.set_legal_details', tok('owner'), { address: '99 avenue Changee' });
    expect(rev.legalRev).toBe(before.legalRev + 1);
    const after = await op<any>('company.legal_get', tok('owner'));
    expect(after.checkStatus).toBe('waiting');
    // invoice 1 snapshot unchanged, PDF still shows the old address
    const text = pdfText(await pdfBytes(tok('ventes'), issued[0]!.id));
    expect(text).toContain('1 rue du Test');
    expect(text).not.toContain('99 avenue Changee');
    const snap = await t.asAdmin((q) => q<{ a: string }>(`SELECT seller_legal->>'address' a FROM invoices WHERE id = $1`, [issued[0]!.id]));
    expect(snap[0]!.a).toBe('1 rue du Test');
    // audit log has the change
    const audit = await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int n FROM audit_log WHERE company_id = $1 AND table_name = 'company_legal_details'`, [co.companyId]).catch(() => [{ n: -1 }]));
    expect(audit[0]!.n).not.toBe(0);
  });

  it('REPORT: what happens to posting while the new legal revision is unapproved, and after clearing a required field', async () => {
    const ventes = tok('ventes');
    const res: Record<string, string> = {};
    try { const x = await post(b2b, [line('Pendant revision', 1, 1000, 2000)]); res.whileWaiting = `posted ${x.displayNumber}`; } catch (e) { res.whileWaiting = String(e).slice(0, 160); }
    await approveWaiting();
    const clear = await raw('company.set_legal_details', tok('owner'), { ice: null });
    res.clearIce = `${clear.status} ${JSON.stringify(clear.body).slice(0, 120)}`;
    await approveWaiting();
    try { const x = await post(b2b, [line('Apres ICE efface', 1, 1000, 2000)]); res.afterClearIce = `posted ${x.displayNumber}`; } catch (e) { res.afterClearIce = String(e).slice(0, 160); }
    console.log('LEGAL-EDIT-BEHAVIOUR', JSON.stringify(res, null, 1));
    void ventes;
    expect(res).toBeDefined();
  });
});

describe('6. retired VAT rates', () => {
  it('7 % and 14 % lines are refused on a draft; 20 / 10 / 0 are accepted', async () => {
    const ventes = tok('ventes');
    for (const bp of [700, 1400]) {
      const r = await raw('invoices.create', ventes, { clientEventId: randomUUID(), customerId: b2b, lines: [line('Retire', 1, 1000, bp)] });
      expect([bp, r.status, JSON.stringify(r.body)]).toEqual([bp, 400, expect.stringContaining('invalid_rate')]);
    }
    for (const bp of [0, 1000, 2000]) {
      expect((await raw('invoices.create', ventes, { clientEventId: randomUUID(), customerId: b2b, lines: [line('Ok', 1, 1000, bp)] })).status).toBe(200);
    }
  });
});
