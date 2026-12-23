// 1452 — send a quote or a confirmed invoice by e-mail from Ventes (POST /v1/sales/send-document[/prepare]).
// - From "<company> via Mosaid", Reply-To the company's own e-mail, To the customer's, the PDF attached
// - a draft quote is marked sent by the send (numbered); nothing changes when the send is refused
// - refused without a company e-mail, before anything is marked or written; a customer card without e-mail: the typed address is used (and kept on the card when asked)
// - a double tap sends one e-mail (two requests at once: one answer 200, one 409 send_in_progress)
// - sales.manage only; a draft invoice is refused; the daily cap; the provider's refusal leaves a failed row
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as renderer from '../src/pdf/render.js';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { recordingMailer } from '../src/mail/mailer.js';
import { salesMailSubject, salesPdfName } from '../src/sales-send/routes.js';
import { pdfTextLayer } from './pdf-text.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

describe('subject and file name', () => {
  it('builds the subject in the chosen language and never lets a line break through', () => {
    expect(salesMailSubject('quote', 'fr', 'DV-2026-0001', 'Atlas BTP')).toBe('Devis DV-2026-0001 — Atlas BTP');
    expect(salesMailSubject('invoice', 'ar', 'FA-2026-0002', 'أطلس')).toBe('فاتورة FA-2026-0002 — أطلس');
    expect(salesMailSubject('quote', 'fr', null, 'Atlas')).toBe('Devis — Atlas');
    expect(salesMailSubject('invoice', 'fr', 'FA-1', 'Atlas\r\nBcc: evil@x.test')).not.toMatch(/[\r\n]/);
  });
  it('names the PDF from the printed number, safe characters only', () => {
    expect(salesPdfName('quote', 'DV-2026-0001')).toBe('DV-2026-0001.pdf');
    expect(salesPdfName('invoice', 'FA/2026\\0001')).toBe('FA_2026_0001.pdf');
    expect(salesPdfName('quote', null)).toBe('Devis.pdf');
  });
});

describe('POST /v1/sales/send-document', () => {
  let t: TestDb;
  let C: InvoicingCo;
  let pool: DbPool;
  let app: ReturnType<typeof buildServer>;
  const mailer = recordingMailer(true);
  let failNext = false;
  const real = mailer.send.bind(mailer);
  mailer.send = async (m) => {
    if (failNext) {
      failNext = false;
      throw new Error('mail_send_status:503');
    }
    return real(m);
  };

  const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
  const sessions: SessionResolver = async (_c, token) => {
    const ctx = contexts.get(token);
    return ctx ? { ...ctx, pinVerifiedAt: new Date() } : null;
  };
  function tok(role: Role): string {
    const k = `${C.co.companyId}.${role}`;
    contexts.set(k, { userId: C.co.userIds[role], companyId: C.co.companyId, deviceId: C.co.deviceId, isShop: false });
    return k;
  }
  const admin = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
  const setCustomerMail = (email: string | null) => t.asUser(C.as('owner'), (q) => q('SELECT app.set_customer_mail($1, $2, $3, false)', [C.p.customer, email, 'fr']));
  const setCompanyMail = (email: string | null) => admin('UPDATE company_legal_details SET email = $2 WHERE company_id = $1', [C.co.companyId, email]);
  /** a send older than the double-tap window (20 s), so the next test is not taken for a second tap */
  const age = () => admin(`UPDATE mail_outbox SET updated_at = now() - interval '5 minutes' WHERE company_id = $1`, [C.co.companyId]);
  const newQuote = async () =>
    (await t.asUser(C.as('office'), (q) => q<{ v: string }>('SELECT app.create_quote($1, $2::jsonb)::text AS v', [C.p.customer, JSON.stringify([serviceLine(10_000, 'Pose carrelage')])])))[0]!.v;
  const quoteStatus = async (id: string) => (await admin<{ s: string }>('SELECT status::text AS s FROM quotes WHERE id = $1', [id]))[0]!.s;
  const send = (role: Role, payload: object) =>
    app.inject({ method: 'POST', url: '/v1/sales/send-document', headers: bearer(tok(role)), payload });
  const body = (kind: 'quote' | 'invoice' | 'order' | 'quote_proforma' | 'order_proforma', id: string, extra: object = {}) => ({ kind, id, to: 'client@example.ma', language: 'fr', message: 'Bonjour, voici votre document.', ...extra });

  beforeAll(async () => {
    t = await createTestDb();
    C = await seedInvoicing(t, 'Atelier Envoi API', { live: true });
    await setCompanyMail('contact@atelier-envoi.ma');
    await setCustomerMail('client@example.ma');
    pool = poolFor(t, 4);
    app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions), mailer });
    await app.ready();
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await t?.db.close();
  });

  it('prepare shows the preview facts and sends nothing', async () => {
    const id = await newQuote();
    const res = await app.inject({ method: 'POST', url: '/v1/sales/send-document/prepare', headers: bearer(tok('office')), payload: { kind: 'quote', id } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ kind: 'quote', id, status: 'draft', displayNumber: null, companyEmail: 'contact@atelier-envoi.ma', customerEmail: 'client@example.ma', language: 'fr', lastSentAt: null });
    expect(mailer.sent).toHaveLength(0);
    expect(await quoteStatus(id)).toBe('draft');
  });

  it('sends a draft quote: marked sent and numbered, From / Reply-To / To, the PDF attached, one line in the history', async () => {
    const id = await newQuote();
    const res = await send('office', body('quote', id));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ markedSent: true });
    expect(mailer.sent).toHaveLength(1);
    const m = mailer.sent[0]!;
    expect(m.to).toBe('client@example.ma');
    expect(m.fromName).toMatch(/ via Mosaid$/);
    expect(m.replyTo).toBe('contact@atelier-envoi.ma');
    expect(m.subject).toMatch(/^Devis DV-\d{4}-\d{4} — /);
    expect(m.text).toContain('Bonjour, voici votre document.');
    expect(m.attachments).toHaveLength(1);
    expect(m.attachments![0]!.name).toMatch(/^DV-\d{4}-\d{4}\.pdf$/);
    expect(Buffer.from(m.attachments![0]!.content, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    expect(await quoteStatus(id)).toBe('sent');
    const notes = await admin<{ body: string }>(`SELECT body FROM record_notes WHERE record_type = 'quote' AND record_id = $1`, [id]);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.body).toContain('client@example.ma');
    const row = await admin<{ status: string; kind: string }>(`SELECT status, kind FROM mail_outbox WHERE company_id = $1 ORDER BY created_at DESC LIMIT 1`, [C.co.companyId]);
    expect(row[0]).toEqual({ status: 'sent', kind: 'document_send' });
  });

  it('a double tap sends one e-mail (two requests at once, then a third right after)', async () => {
    await age();
    const id = await newQuote();
    const before = mailer.sent.length;
    const [a, b] = await Promise.all([send('office', body('quote', id)), send('office', body('quote', id))]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    const refused = a.statusCode === 409 ? a : b;
    expect(refused.json()).toEqual({ code: 'send_in_progress' });
    const third = await send('office', body('quote', id));
    expect(third.statusCode).toBe(409);
    expect(third.json()).toEqual({ code: 'send_in_progress' });
    expect(mailer.sent.length - before).toBe(1);
  });

  const customerEmail = async () => (await admin<{ e: string | null }>('SELECT email AS e FROM customers WHERE id = $1', [C.p.customer]))[0]!.e;

  it('a customer card without e-mail: the typed address is used, and kept on the card when asked', async () => {
    await age();
    await setCustomerMail(null);
    const id = await newQuote();
    const before = mailer.sent.length;
    const res = await send('office', body('quote', id, { to: 'Tape@Exemple.ma', saveToCustomer: true }));
    expect(res.statusCode).toBe(200);
    expect(mailer.sent.length - before).toBe(1);
    expect(mailer.sent[mailer.sent.length - 1]!.to).toBe('Tape@Exemple.ma');
    expect(await quoteStatus(id)).toBe('sent');
    expect(await customerEmail()).toBe('tape@exemple.ma');
  });

  it('uses a one-off address but cannot update a contact without partners.edit even when requested', async () => {
    const id = await newQuote();
    const r = C.co.roleIds.ventes;
    const params = [C.co.companyId, r];
    await setCustomerMail(null);
    await admin("DELETE FROM role_permissions WHERE company_id=$1 AND role_id=$2 AND permission_code='partners.edit'", params);
    try {
      const rights = await t.asUser(C.as('ventes'), q => q(
        "SELECT app.has_permission('sales.manage') AS send, app.has_permission('partners.edit') AS edit",
      ));
      expect(rights).toEqual([{ send: true, edit: false }]);
      const before = mailer.sent.length;
      const res = await send('ventes', body('quote_proforma', id, { to: 'new@example.test', saveToCustomer: true }));
      expect(res.statusCode).toBe(200);
      expect(mailer.sent).toHaveLength(before + 1);
      expect(await customerEmail()).toBeNull();
      expect(await quoteStatus(id)).toBe('draft');
    } finally {
      await admin("INSERT INTO role_permissions(company_id,role_id,permission_code) VALUES ($1,$2,'partners.edit')", params);
      await setCustomerMail('client@example.ma');
    }
  });

  it('not kept when not asked, and never overwrites an address already on the card; no address = refused', async () => {
    await age();
    await setCustomerMail(null);
    const id = await newQuote();
    expect((await send('office', body('quote', id, { to: 'jetable@exemple.ma' }))).statusCode).toBe(200);
    expect(await customerEmail()).toBeNull();
    await age();
    await setCustomerMail('carte@exemple.ma');
    const id2 = await newQuote();
    expect((await send('office', body('quote', id2, { to: 'autre@exemple.ma', saveToCustomer: true }))).statusCode).toBe(200);
    expect(await customerEmail()).toBe('carte@exemple.ma');
    await age();
    const id3 = await newQuote();
    const before = mailer.sent.length;
    expect((await send('office', body('quote', id3, { to: '' }))).statusCode).toBe(400);
    expect(mailer.sent.length).toBe(before);
    expect(await quoteStatus(id3)).toBe('draft');
    await setCustomerMail('client@example.ma');
  });

  it('refuses without the company e-mail: nothing sent, the draft quote stays a draft', async () => {
    const id = await newQuote();
    await setCompanyMail(null);
    const before = mailer.sent.length;
    const res = await send('office', body('quote', id));
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ code: 'company_email_missing' });
    expect(mailer.sent.length).toBe(before);
    expect(await quoteStatus(id)).toBe('draft');
    await setCompanyMail('contact@atelier-envoi.ma');
  });

  it('refuses a bad address and a role without sales.manage', async () => {
    const id = await newQuote();
    const before = mailer.sent.length;
    expect((await send('office', body('quote', id, { to: 'not-an-address' }))).statusCode).toBe(400);
    expect((await send('office', body('quote', id, { to: 'a b@example.ma' }))).statusCode).toBe(400);
    expect((await send('worker', body('quote', id))).statusCode).toBe(403);
    expect(mailer.sent.length).toBe(before);
    expect(await quoteStatus(id)).toBe('draft');
  });

  it('sends a posted credit note with its own subject, PDF and history once', async () => {
    await age();
    const inv = await createInvoice(t, C.as('office'), C.p.customer, [serviceLine(15_000)]);
    await approveInvoiceText(t, C, inv);
    await postInvoice(t, C.as('office'), inv);
    const [line] = await admin<{ id: string }>('SELECT id FROM invoice_lines WHERE invoice_id = $1 AND company_id = $2', [inv, C.co.companyId]);
    const [credit] = await t.asUser(C.as('office'), (q) => q<{ id: string }>(
      'SELECT app.create_credit_note($1, $2::jsonb) AS id', [inv, JSON.stringify([{ invoice_line_id: line!.id, qty: 1 }])],
    ));
    const id = credit!.id;
    const before = mailer.sent.length;
    expect((await send('office', body('invoice', id))).statusCode).toBe(409);
    expect(mailer.sent).toHaveLength(before);
    await t.asUser(C.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [id]));
    expect((await send('office', body('invoice', id))).statusCode).toBe(200);
    expect((await send('office', body('invoice', id))).statusCode).toBe(409);
    expect(mailer.sent).toHaveLength(before + 1);
    const mail = mailer.sent.at(-1)!;
    expect(mail.subject).toMatch(/^Avoir AV-\d{4}-\d{4} — /);
    expect(mail.attachments![0]!.name).toMatch(/^AV-\d{4}-\d{4}\.pdf$/);
    expect(salesMailSubject('credit_note', 'ar', 'AV-1', 'TEST')).toBe('إشعار دائن AV-1 — TEST');
    expect(await admin("SELECT 1 FROM record_notes WHERE record_type = 'invoice' AND record_id = $1 AND company_id = $2", [id, C.co.companyId])).toHaveLength(1);
  });

  it('a draft changed since the person opened it is neither marked as sent nor mailed (1608)', async () => {
    await age();
    const id = await newQuote();
    const revision = async () => (await t.asUser(C.as('office'), (q) => q<{ v: string }>(`SELECT app.draft_revision('quote', $1) AS v`, [id])))[0]!.v;
    const old = await revision();
    await t.asUser(C.as('owner'), (q) => q('SELECT app.update_quote($1, $2::jsonb, NULL)', [id, JSON.stringify([serviceLine(20_000, 'Pose carrelage')])]));
    const before = mailer.sent.length;
    const res = await send('office', body('quote', id, { expectedRevision: old }));
    expect({ status: res.statusCode, body: res.json() }).toEqual({ status: 409, body: { code: 'draft_changed' } });
    expect(await quoteStatus(id)).toBe('draft');
    expect(mailer.sent).toHaveLength(before);
    const ok = await send('office', body('quote', id, { expectedRevision: await revision() }));
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ markedSent: true });
  });

  it('a draft invoice is refused; a confirmed invoice is sent with its PDF and is not "marked" (no such state)', async () => {
    await age();
    const inv = await createInvoice(t, C.as('office'), C.p.customer, [serviceLine(25_000)]);
    const before = mailer.sent.length;
    const draft = await send('office', body('invoice', inv));
    expect(draft.statusCode).toBe(409);
    expect(draft.json()).toEqual({ code: 'invalid_transition' });
    expect(mailer.sent.length).toBe(before);
    await approveInvoiceText(t, C, inv);
    await postInvoice(t, C.as('office'), inv);
    const res = await send('office', body('invoice', inv, { language: 'ar', message: 'مرحبا، هذه فاتورتكم.' }));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ markedSent: false });
    const m = mailer.sent[mailer.sent.length - 1]!;
    expect(m.subject).toMatch(/^فاتورة FA-\d{4}-\d{4} — /);
    expect(m.attachments![0]!.name).toMatch(/^FA-\d{4}-\d{4}\.pdf$/);
    expect(await admin(`SELECT 1 FROM record_notes WHERE record_type = 'invoice' AND record_id = $1`, [inv])).toHaveLength(1);
  });

  it('a refusal by the provider answers 502, leaves a failed row and lets the person try again', async () => {
    await age();
    const id = await newQuote();
    failNext = true;
    const before = mailer.sent.length;
    const res = await send('office', body('quote', id));
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ code: 'mail_send_failed', markedSent: true, deliveryUnknown: false });
    expect(mailer.sent.length).toBe(before);
    const row = await admin<{ status: string; error_code: string }>(`SELECT status, error_code FROM mail_outbox WHERE company_id = $1 ORDER BY created_at DESC LIMIT 1`, [C.co.companyId]);
    expect(row[0]).toEqual({ status: 'failed', error_code: 'mail_send_status:503' });
    // the quote was marked sent before the attempt (the PDF is the sent one): the retry sends the sent quote
    expect(await quoteStatus(id)).toBe('sent');
    const again = await send('office', body('quote', id));
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ markedSent: false });
    expect(mailer.sent.length - before).toBe(1);
  });

  it('reports committed numbering after PDF failure and retries the same numbered quote', async () => {
    const id = await newQuote();
    const original = mailer.sent.length;
    const spy = vi.spyOn(renderer, 'renderPdf').mockRejectedValueOnce(new Error('TEST rendering failure'));
    try {
      const result = await send('office', body('quote', id));
      expect(result.statusCode).toBe(502);
      expect(result.json()).toEqual({ code: 'mail_send_failed', markedSent: true });
    } finally {
      spy.mockRestore();
    }
    expect(mailer.sent).toHaveLength(original);
    const record = async () => (await admin('SELECT status::text, number, year FROM quotes WHERE id=$1', [id]))[0]!;
    const numbered = await record();
    expect(numbered).toMatchObject({ status: 'sent', number: expect.any(Number), year: expect.any(Number) });
    const retry = await send('office', body('quote', id));
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toMatchObject({ markedSent: false });
    expect(await record()).toEqual(numbered);
    expect(mailer.sent).toHaveLength(original + 1);
  });

  it('distinguishes a lost provider response from rejection without pretending to know the delivery outcome', async () => {
    const id = await newQuote();
    const lost = vi.spyOn(mailer, 'send').mockRejectedValueOnce(new Error('TEST socket closed'));
    try {
      const result = await send('office', body('quote', id));
      expect(result.statusCode).toBe(502);
      expect(result.json()).toEqual({ code: 'mail_send_failed', markedSent: true, deliveryUnknown: true });
      expect(await quoteStatus(id)).toBe('sent');
      expect((await admin("SELECT status FROM mail_outbox WHERE company_id=$1 AND period_key LIKE $2", [C.co.companyId, 'doc:quote:' + id + ':%']))[0]).toEqual({ status: 'unknown' });
    } finally {
      lost.mockRestore();
    }
  });

  it('does not deliver a pro forma twice when acceptance is followed by a lost response', async () => {
    const id = await newQuote();
    const request = body('quote_proforma', id);
    const before = mailer.sent.length;
    const lost = vi.spyOn(mailer, 'send').mockImplementationOnce(async (m) => {
      await real(m);
      throw new Error('TEST response lost after delivery');
    });
    try {
      const first = await send('office', request);
      expect(first.statusCode).toBe(502);
      expect(first.json()).toMatchObject({ deliveryUnknown: true, markedSent: false });
      const retry = await send('office', request);
      expect(retry.statusCode).toBe(409);
      expect(retry.json()).toMatchObject({ code: 'send_in_progress' });
      expect(lost).toHaveBeenCalledTimes(1);
      expect(mailer.sent).toHaveLength(before + 1);
      expect(await quoteStatus(id)).toBe('draft');
    } finally {
      lost.mockRestore();
    }
  });

  it('answers 503 when no provider is configured, before anything is marked', async () => {
    await age();
    const off = recordingMailer(false);
    const app2 = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions), mailer: off });
    await app2.ready();
    const id = await newQuote();
    const res = await app2.inject({ method: 'POST', url: '/v1/sales/send-document', headers: bearer(tok('office')), payload: body('quote', id) });
    expect(res.statusCode).toBe(503);
    expect(off.sent).toHaveLength(0);
    expect(await quoteStatus(id)).toBe('draft');
    await app2.close();
  });

  it("another company's quote or invoice is not found (404), a missing session is 401", async () => {
    await age();
    const D = await seedInvoicing(t, 'Autre Atelier', { live: true });
    const foreign = (await t.asUser(D.as('office'), (q) => q<{ v: string }>('SELECT app.create_quote($1, $2::jsonb)::text AS v', [D.p.customer, JSON.stringify([serviceLine(5_000)])])))[0]!.v;
    const before = mailer.sent.length;
    const res = await send('office', body('quote', foreign));
    expect(res.statusCode).toBe(404);
    expect((await send('office', body('invoice', foreign))).statusCode).toBe(404);
    const prep = await app.inject({ method: 'POST', url: '/v1/sales/send-document/prepare', headers: bearer(tok('office')), payload: { kind: 'quote', id: foreign } });
    expect(prep.statusCode).toBe(404);
    expect(mailer.sent.length).toBe(before);
    expect((await app.inject({ method: 'POST', url: '/v1/sales/send-document', payload: body('quote', foreign) })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/v1/sales/send-document/prepare', payload: { kind: 'quote', id: foreign } })).statusCode).toBe(401);
  });

  it('a typed address with a line break or a comma is refused (400): nothing sent, the draft quote stays a draft', async () => {
    await age();
    const id = await newQuote();
    const before = mailer.sent.length;
    for (const to of ['a@b.ma\r\nBcc: x@y.ma', 'a@b.ma,c@d.ma', 'a@b.ma;c@d.ma', '<a@b.ma>']) {
      expect([to, (await send('office', body('quote', id, { to }))).statusCode]).toEqual([to, 400]);
    }
    expect(mailer.sent.length).toBe(before);
    expect(await quoteStatus(id)).toBe('draft');
  });

  it('finish does not raise when the quote moved on meanwhile: the row is closed, the history line written, the address kept', async () => {
    await age();
    await setCustomerMail(null);
    const id = await newQuote();
    const claimed = (await t.asUser(C.as('office'), (q) => q<{ v: { outboxId: string } }>(`SELECT app.sales_send_claim('quote', $1, 'late@exemple.ma') AS v`, [id])))[0]!.v;
    expect(claimed.outboxId).toBeTruthy();
    // the quote is confirmed (-> order) by someone else between the claim and the end of the send
    await t.asUser(C.as('office'), (q) => q('SELECT app.confirm_quote($1)', [id]));
    expect(await quoteStatus(id)).toBe('accepted');
    await t.asUser(C.as('office'), (q) => q(`SELECT app.sales_send_finish($1, 'quote', $2, 'late@exemple.ma', 'sent', NULL, true)`, [claimed.outboxId, id]));
    const row = await admin<{ status: string }>('SELECT status FROM mail_outbox WHERE id = $1', [claimed.outboxId]);
    expect(row[0]!.status).toBe('sent');
    expect(await admin(`SELECT 1 FROM record_notes WHERE record_type = 'quote' AND record_id = $1`, [id])).toHaveLength(1);
    expect((await admin<{ e: string | null }>('SELECT email AS e FROM customers WHERE id = $1', [C.p.customer]))[0]!.e).toBe('late@exemple.ma');
    await setCustomerMail('client@example.ma');
  });

  it('previews a draft pro forma without numbering, sends once and keeps the draft editable', async () => {
    const id = await newQuote();
    const initial = mailer.sent.length;
    const preview = await app.inject({ method: 'POST', url: '/v1/sales/send-document/prepare', headers: bearer(tok('office')), payload: { kind: 'quote_proforma', id } });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({ kind: 'quote_proforma', status: 'draft', displayNumber: null });
    expect(mailer.sent).toHaveLength(initial);
    expect((await send('worker', body('quote_proforma', id))).statusCode).toBe(403);
    const result = await send('office', body('quote_proforma', id));
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ markedSent: false });
    expect((await send('office', body('quote_proforma', id))).statusCode).toBe(409);
    expect(mailer.sent).toHaveLength(initial + 1);
    const mail = mailer.sent[initial]!;
    expect(mail.subject).toMatch(/^Facture pro forma — /);
    const pdf = mail.attachments![0]!;
    expect(pdf.name).toBe('Pro-forma.pdf');
    const words = pdfTextLayer(Buffer.from(pdf.content, 'base64'));
    expect(words).toContain('FACTURE PRO FORMA');
    expect(words).not.toMatch(/BROUILLON|FA-\d{4}-/);
    expect(await quoteStatus(id)).toBe('draft');
  });

  it('uses the order source for both emails, including an Arabic pro forma and an edited recipient', async () => {
    const quote = await newQuote();
    const [row] = await t.asUser(C.as('office'), (q) => q<{ id: string }>('SELECT app.confirm_quote($1) AS id', [quote]));
    const id = row!.id;
    for (const kind of ['order_proforma', 'order'] as const) {
      const first = mailer.sent.length;
      const preview = await app.inject({ method: 'POST', url: '/v1/sales/send-document/prepare', headers: bearer(tok('office')), payload: { kind, id } });
      expect(preview.statusCode).toBe(200);
      expect(preview.json()).toMatchObject({ kind, id, status: 'open', displayNumber: expect.stringMatching(/^BC-/) });
      expect(mailer.sent).toHaveLength(first);
      expect((await send('worker', body(kind, id))).statusCode).toBe(403);
      const ar = kind === 'order_proforma';
      const payload = body(kind, id, { language: ar ? 'ar' : 'fr', to: 'recipient@example.test' });
      const responses = await Promise.all([send('office', payload), send('office', payload)]);
      expect(responses.map(r => r.statusCode).sort()).toEqual([200, 409]);
      expect(mailer.sent).toHaveLength(first + 1);
      const mail = mailer.sent[first]!;
      expect(mail.to).toBe('recipient@example.test');
      expect(mail.subject).toContain(ar ? 'فاتورة أولية BC-' : 'Bon de commande BC-');
      const pdf = mail.attachments![0]!;
      expect(pdf.name).toBe(`${ar ? 'Pro-forma-' : ''}${preview.json().displayNumber}.pdf`);
      const words = pdfTextLayer(Buffer.from(pdf.content, 'base64'));
      expect(words).toContain(preview.json().displayNumber);
      if (!ar) expect(words).toContain('Bon de commande');
    }
    expect(await admin("SELECT 1 FROM record_notes WHERE record_type = 'sales_order' AND record_id = $1", [id])).toHaveLength(2);
  });

  it("respects the company's daily e-mail cap", async () => {
    await age();
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.mail_settings_set('{"dailyCap":1}'::jsonb)`));
    const id = await newQuote();
    const before = mailer.sent.length;
    const res = await send('office', body('quote', id));
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ code: 'quota_exceeded' });
    expect(mailer.sent.length).toBe(before);
    expect(await quoteStatus(id)).toBe('draft');
  });
});
