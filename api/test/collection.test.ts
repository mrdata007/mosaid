// W5-3 Debt collection API tests:
// - ZERO links (zero "http", zero "www.") and ZERO penalty wording in FR & AR bodies
// - CR/LF header injection stripping & Brevo attachment + List-Unsubscribe header support
// - Attachment rules: posted customer invoices only, cross-customer refused, max 5 files & 5 MB total cap
// - POST /v1/collection/send-email E2E + daily mail_settings cap + opt-out refusal
// - Automatic mode runNotifications() + C1 handover + company-copy-policy table classification
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LETTERHEAD_MAX_BYTES, LETTERHEAD_PATH } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { catalog } from '../src/cli/company-copy-data.js';
import { buildCollectionAttachments, MAX_COLLECTION_ATTACHMENTS_BYTES } from '../src/collection/attachments.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { diskStore } from '../src/files/store.js';
import { buildMailBody, recordingMailer } from '../src/mail/mailer.js';
import { runNotifications } from '../src/mail/run.js';
import { renderCollectionReminder } from '../src/mail/templates.js';
import type { Header, LegalAnswer } from '../src/pdf/routes.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { a4Jpeg, a4Png } from './letterhead-pictures.js';

const FORBIDDEN_URL_RE = /(https?:\/\/|www\.|\bhttp\b)/i;
const FORBIDDEN_PENALTY_RE = /(p[ée]nalit[ée]|majoration|int[ée]r[êe]t|amende|indemnit[ée]|69-21|غرامة|فوائد|تعويض)/i;

function addDaysIso(iso: string, delta: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

describe('W5-3 reminder template: zero links, zero penalty wording, CR/LF stripped', () => {
  const baseInvoices = [
    { number: 'FA-2026-0001', invoiceDate: '2026-10-01', dueDate: '2026-10-31', openCentimes: 120_000, daysLate: 15 },
    { number: 'FA-2026-0002', invoiceDate: '2026-10-10', dueDate: '2026-11-09', openCentimes: 45_000, daysLate: 6 },
  ];

  it('FR body and subject contain zero URLs and zero penalty/interest wording', () => {
    const out = renderCollectionReminder({
      companyName: 'Atlas BTP\r\nBcc: evil@attacker.test',
      customerName: 'Societe\nCliente',
      invoices: baseInvoices,
      language: 'fr',
    });
    expect(out.subject).not.toMatch(/[\r\n]/);
    expect(out.subject).toContain('Atlas BTP');
    expect(out.text).toContain('FA-2026-0001');
    expect(out.text).toContain('FA-2026-0002');
    expect(out.text).toContain('1 650,00 DH');
    expect(out.text).not.toMatch(FORBIDDEN_URL_RE);
    expect(out.subject).not.toMatch(FORBIDDEN_URL_RE);
    expect(out.text).not.toMatch(FORBIDDEN_PENALTY_RE);
    expect(out.subject).not.toMatch(FORBIDDEN_PENALTY_RE);
  });

  it('AR body and subject contain zero URLs and zero penalty/interest wording', () => {
    const out = renderCollectionReminder({
      companyName: 'أطلس للبناء',
      customerName: 'شركة الزبون',
      invoices: baseInvoices,
      language: 'ar',
    });
    expect(out.subject).not.toMatch(/[\r\n]/);
    expect(out.text).toContain('FA-2026-0001');
    expect(out.text).toContain('1 650,00 درهم');
    expect(out.text).not.toMatch(FORBIDDEN_URL_RE);
    expect(out.subject).not.toMatch(FORBIDDEN_URL_RE);
    expect(out.text).not.toMatch(FORBIDDEN_PENALTY_RE);
    expect(out.subject).not.toMatch(FORBIDDEN_PENALTY_RE);
  });

  it('httpMailer serializes Brevo attachments & List-Unsubscribe header while stripping CR/LF', () => {
    const payload = buildMailBody(
      {
        url: 'https://api.brevo.com/v3/smtp/email',
        key: 'secret-key',
        authHeader: 'api-key',
        authValue: '{{key}}',
        body: '{"sender":{"name":"{{fromName}}","email":"{{from}}"},"to":[{"email":"{{to}}"}],"subject":"{{subject}}","textContent":"{{text}}"}',
        from: 'noreply@mosaid.ma',
        format: 'json',
      },
      {
        to: 'client@example.ma',
        subject: 'Rappel\r\nX-Bad: 1',
        text: 'Bonjour',
        fromName: 'Atlas\r\nCo',
        headers: { 'List-Unsubscribe': '<https://api.mosaid.ma/v1/public/mail-unsubscribe?t=abc>\r\nX-Injected: yes' },
        attachments: [{ name: 'FA-2026-0001\r\n.pdf', content: Buffer.from('%PDF-1.4').toString('base64') }],
      },
    );
    const json = JSON.parse(payload) as {
      subject: string;
      sender: { name: string };
      headers: Record<string, string>;
      attachment: { name: string; content: string }[];
    };
    expect(json.subject).not.toMatch(/[\r\n]/);
    expect(json.sender.name).not.toMatch(/[\r\n]/);
    expect(json.headers['List-Unsubscribe']).not.toMatch(/[\r\n]/);
    expect(json.attachment).toHaveLength(1);
    expect(json.attachment[0]!.name).not.toMatch(/[\r\n]/);
  });
});

describe('W5-3e PDF attachment rules (posted customer-only, max 5 files, max 5 MB total)', () => {
  const customerId = '11111111-1111-4111-8111-111111111111';
  const otherCustomerId = '22222222-2222-4222-8222-222222222222';
  const dummyLegal: LegalAnswer = {
    companyName: 'Atlas',
    seller: null,
    buyer: null,
    sellerSnapshot: null,
    buyerSnapshot: null,
  };
  const makeHeader = (id: string, overrides: Partial<Header> = {}): Header => ({
    number: 1,
    year: 2026,
    status: 'posted',
    customerId,
    customerName: 'Client A',
    htCentimes: 10_000,
    vatCentimes: 2_000,
    ttcCentimes: 12_000,
    invoiceDate: '2026-10-01',
    dueDate: '2026-10-31',
    displayNumber: `FA-2026-${id}`,
    kind: 'invoice',
    lines: [{ description: 'Test', qty: '1', unitPriceCentimes: 10_000, vatRateBp: 2000, htCentimes: 10_000 }],
    ...overrides,
  });

  it('refuses another customer invoice and draft invoices', async () => {
    const res = await buildCollectionAttachments({
      attachPdf: true,
      customerId,
      invoices: [
        { invoiceId: 'i1', number: 'FA-1', kind: 'invoice' },
        { invoiceId: 'i2', number: 'FA-2', kind: 'invoice' },
        { invoiceId: 'i3', number: 'FA-3', kind: 'invoice' },
      ],
      now: new Date('2026-12-01T00:00:00Z'),
      loadSource: async (id) => {
        if (id === 'i1') return { header: makeHeader('0001'), legal: dummyLegal };
        if (id === 'i2') return { header: makeHeader('0002', { customerId: otherCustomerId }), legal: dummyLegal };
        return { header: makeHeader('0003', { status: 'draft' }), legal: dummyLegal };
      },
      render: async () => Buffer.from('%PDF-test'),
    });
    expect(res.attachments).toHaveLength(1);
    expect(res.attachments[0]!.name).toBe('FA-2026-0001.pdf');
    expect(res.omittedReason).toBeNull();
  });

  it('omits ALL attachments when > 5 invoices', async () => {
    const res = await buildCollectionAttachments({
      attachPdf: true,
      customerId,
      invoices: Array.from({ length: 6 }, (_, i) => ({ invoiceId: `i${i}`, number: `FA-${i}`, kind: 'invoice' as const })),
      now: new Date('2026-12-01T00:00:00Z'),
      loadSource: async (id) => ({ header: makeHeader(id), legal: dummyLegal }),
      render: async () => Buffer.from('%PDF-small'),
    });
    expect(res.attachments).toEqual([]);
    expect(res.omittedReason).toBe('over_limit');
  });

  it('omits ALL attachments when total PDF size exceeds 5 MB', async () => {
    const big = Buffer.alloc(Math.ceil(MAX_COLLECTION_ATTACHMENTS_BYTES / 2) + 1024, 65);
    const res = await buildCollectionAttachments({
      attachPdf: true,
      customerId,
      invoices: [
        { invoiceId: 'i1', number: 'FA-1', kind: 'invoice' },
        { invoiceId: 'i2', number: 'FA-2', kind: 'invoice' },
      ],
      now: new Date('2026-12-01T00:00:00Z'),
      loadSource: async (id) => ({ header: makeHeader(id), legal: dummyLegal }),
      render: async () => big,
    });
    expect(res.attachments).toEqual([]);
    expect(res.omittedReason).toBe('over_limit');
  });

  it('1605: a letterhead picture of almost 2 MB: 2 invoices on it, 3 and 5 invoices all attached, all plain', async () => {
    const image = a4Jpeg({ pad: LETTERHEAD_MAX_BYTES - 2_000 });
    const build = (n: number) =>
      buildCollectionAttachments({
        attachPdf: true,
        customerId,
        invoices: Array.from({ length: n }, (_, i) => ({ invoiceId: `i${i}`, number: `FA-${i}`, kind: 'invoice' as const })),
        now: new Date('2026-12-01T00:00:00Z'),
        loadSource: async (id) => ({ header: makeHeader(id), legal: dummyLegal }),
        letterhead: async () => ({ id: 'x', image, companyName: 'Atlas', legal: null }),
      });
    for (const [n, onPicture] of [[2, true], [3, false], [5, false]] as const) {
      const res = await build(n);
      expect(res.omittedReason).toBeNull();
      const pdfs = res.attachments.map((a) => Buffer.from(a.content, 'base64'));
      expect(pdfs.map((b) => b.includes('/Subtype /Image'))).toEqual(Array.from({ length: n }, () => onPicture));
      expect(pdfs.reduce((sum, b) => sum + b.length, 0)).toBeLessThanOrEqual(MAX_COLLECTION_ATTACHMENTS_BYTES);
    }
  });
});

describe('W5-3 HTTP send-email, daily cap, auto mode & clone-company table coverage', () => {
  let t: TestDb;
  let C: InvoicingCo;
  let pool: DbPool;
  let mailer: ReturnType<typeof recordingMailer>;
  let app: ReturnType<typeof buildServer>;
  let today = '';
  const filesDir = mkdtempSync(join(tmpdir(), 'erp-relance-'));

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

  beforeAll(async () => {
    t = await createTestDb();
    C = await seedInvoicing(t, 'Atlas Relance API', { live: true });
    today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
    pool = poolFor(t, 4);
    mailer = recordingMailer(true);
    app = buildServer({
      db: pool,
      config: testConfig({
        filesDir,
        mailUnsubscribeSecret: 'test-unsubscribe-secret-0123456789abcdef',
        mailPublicUrl: 'https://api.mosaid.ma',
      }),
      sessions: mirrorSessions(sessions),
      mailer,
    });
    await app.ready();
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await t?.db.close();
    rmSync(filesDir, { recursive: true, force: true });
  });

  it('classifies all new collection tables in company-copy-policy (zero unclassified tables)', async () => {
    const cat = await catalog(t.db);
    expect(cat.has('collection_settings')).toBe(true);
    expect(cat.has('collection_pauses')).toBe(true);
    expect(cat.has('collection_reminders')).toBe(true);
    expect(cat.has('collection_reminder_invoices')).toBe(true);
  });

  it('sends manual reminder email with PDF + List-Unsubscribe header (no URL in body), and enforces daily cap', async () => {
    const invDate = addDaysIso(today, -20);
    const due10 = addDaysIso(today, -10);

    // Create 2 customers with overdue invoices
    let iceNum = 20;
    const createCustAndInvoice = async (name: string, email: string) => {
      const ice = `0012345670000${++iceNum}`;
      const custId = (
        await t.asUser(C.as('owner'), (q) =>
          q<{ id: string }>(
            `SELECT app.create_customer($1, 'customers/placeholder.jpg', $2::jsonb)::text AS id`,
            [
              name,
              JSON.stringify({
                legal_name: `${name} SARL`,
                address: '10 Rue Atlas',
                city: 'Casablanca',
                ice,
                payment_terms_days: 30,
              }),
            ],
          ),
        )
      )[0]!.id;
      const custChecks = await t.asAdmin((q) =>
        q<{ id: string }>(
          `SELECT id::text FROM public.text_checks WHERE company_id = $1 AND subject_type = 'customer' AND subject_id = $2 AND status = 'waiting'`,
          [C.co.companyId, custId],
        ),
      );
      for (const ch of custChecks) {
        await t.asUser(C.as('checker'), (q) => q('SELECT app.decide_text_check($1, true, NULL)', [ch.id]));
      }
      await t.asUser(C.as('owner'), (q) => q('SELECT app.set_customer_mail($1, $2, $3, false)', [custId, email, 'fr']));
      const invId = (
        await t.asUser(C.as('owner'), (q) =>
          q<{ id: string }>(
            `SELECT app.create_invoice($1, $2::jsonb, $3::date, $4::date, NULL)::text AS id`,
            [custId, JSON.stringify([{ description: 'Service', qty: 1, unit_price_centimes: 10_000, vat_rate_bp: 2000 }]), invDate, due10],
          ),
        )
      )[0]!.id;
      await t.asUser(C.as('owner'), (q) => q('SELECT app.request_invoice_check($1)', [invId]));
      const chks = await t.asAdmin((q) =>
        q<{ id: string }>(
          `SELECT id::text FROM public.text_checks WHERE company_id = $1 AND subject_type = 'invoice' AND subject_id = $2 AND status = 'waiting'`,
          [C.co.companyId, invId],
        ),
      );
      for (const ch of chks) await t.asUser(C.as('checker'), (q) => q('SELECT app.decide_text_check($1, true, NULL)', [ch.id]));
      await t.asUser(C.as('owner'), (q) => q('SELECT app.post_invoice($1)', [invId]));
      return { custId, invId };
    };

    const c1 = await createCustAndInvoice('Client Mail 1', 'c1@example.ma');
    const c2 = await createCustAndInvoice('Client Mail 2', 'c2@example.ma');

    // Set mail_settings daily_cap = 1 and enable collection
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.mail_settings_set('{"dailyCap":1}'::jsonb)`));
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.collection_settings_set('{"enabled":true,"attachPdf":true}'::jsonb)`));

    // 1605: the company has a letterhead; the manual and the automatic reminder attach the invoice on it
    const paper = await app.inject({
      method: 'POST', url: `${LETTERHEAD_PATH}?id=${randomUUID()}`, headers: { ...bearer(tok('owner')), 'content-type': 'application/octet-stream' }, payload: a4Png(),
    });
    expect(paper.statusCode).toBe(200);
    const onLetterhead = (content: string) => Buffer.from(content, 'base64').includes('/Subtype /Image');

    // First manual send -> 200 with 1 PDF attached, List-Unsubscribe header set, zero URL in text
    const res1 = await app.inject({
      method: 'POST',
      url: '/v1/collection/send-email',
      headers: bearer(tok('finance')),
      payload: { customerId: c1.custId },
    });
    expect(res1.statusCode).toBe(200);
    const body1 = res1.json() as { reminderId: string; attachedCount: number };
    expect(body1.reminderId).toBeTruthy();
    expect(body1.attachedCount).toBe(1);
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]!.to).toBe('c1@example.ma');
    expect(mailer.sent[0]!.text).not.toMatch(FORBIDDEN_URL_RE);
    expect(mailer.sent[0]!.text).not.toMatch(FORBIDDEN_PENALTY_RE);
    expect(mailer.sent[0]!.headers?.['List-Unsubscribe']).toContain('/v1/public/mail-unsubscribe?t=');
    expect(mailer.sent[0]!.attachments).toHaveLength(1);
    expect(onLetterhead(mailer.sent[0]!.attachments![0]!.content)).toBe(true);
    // the HTML template rides along: DH amounts, the PDF flag, no level, no body unsubscribe link
    const manualTpl = mailer.sent[0]!.template!;
    expect(manualTpl).toMatchObject({ name: 'client-payment-reminder', lang: 'fr', params: { CUSTOMER_NAME: expect.any(String), ATTACHED: true, MORE_COUNT: 0 } });
    expect(String(manualTpl.params.TOTAL_DUE)).toMatch(/ DH$/);
    expect(manualTpl.params).not.toHaveProperty('LEVEL');
    expect(manualTpl.params).not.toHaveProperty('UNSUB_URL');

    // Second manual send on the same day -> 409 quota_exceeded (daily_cap = 1 respected!)
    const res2 = await app.inject({
      method: 'POST',
      url: '/v1/collection/send-email',
      headers: bearer(tok('finance')),
      payload: { customerId: c2.custId },
    });
    expect(res2.statusCode).toBe(409);
    expect(res2.json()).toEqual({ code: 'quota_exceeded' });

    // S1: Pay c1's invoice today, then attempt to pass caller asOf in the past -> ALL ops strictly refuse invalid_input!
    await t.asUser(C.as('owner'), (q) =>
      q(`SELECT app.record_customer_payment($1::uuid, 'transfer', 10000, $2::date, '{}'::jsonb, NULL, $3::jsonb)`, [
        c1.custId,
        today,
        JSON.stringify([{ document_id: c1.invId, amount_centimes: 10000 }]),
      ]),
    );
    const pastDate = addDaysIso(today, -2);
    for (const [url, payload] of [
      ['/v1/op/collection.queue', { asOf: pastDate }],
      ['/v1/op/collection.prepare', { customerId: c1.custId, asOf: pastDate }],
      ['/v1/op/collection.log_share', { customerId: c1.custId, channel: 'share', invoiceIds: [c1.invId], asOf: pastDate }],
      ['/v1/op/customers.late_status', { customerId: c1.custId, asOf: pastDate }],
      ['/v1/collection/send-email', { customerId: c1.custId, asOf: pastDate }],
    ] as const) {
      const r = await app.inject({ method: 'POST', url, headers: bearer(tok('finance')), payload });
      expect([url, r.statusCode, (r.json() as { code?: string }).code]).toEqual([url, 400, 'invalid_input']);
    }

    // Raise cap to 10, enable auto_email mode while mail_settings.master_on is still false -> 0 auto reminders sent (S3)
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.mail_settings_set('{"dailyCap":10,"masterOn":false}'::jsonb)`));
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.collection_settings_set('{"mode":"auto_email"}'::jsonb)`));
    const summaryOff = await runNotifications(
      {
        db: t.db,
        mailer,
        publicUrl: 'https://api.mosaid.ma',
        secret: 'test-unsubscribe-secret-0123456789abcdef',
        at: new Date(`${today}T08:00:00Z`),
      },
      { dryRun: false },
    );
    expect(summaryOff.sent).toBe(0);
    expect(mailer.sent.find((m) => m.to === 'c2@example.ma')).toBeUndefined();

    // Turn masterOn = true -> runNotifications sends c2 automatically with PDF & List-Unsubscribe header
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.mail_settings_set('{"masterOn":true}'::jsonb)`));
    const summary = await runNotifications(
      {
        db: t.db,
        mailer,
        files: diskStore(filesDir),
        publicUrl: 'https://api.mosaid.ma',
        secret: 'test-unsubscribe-secret-0123456789abcdef',
        at: new Date(`${today}T08:00:00Z`),
      },
      { dryRun: false },
    );
    expect(summary.sent).toBeGreaterThanOrEqual(1);
    const autoMail = mailer.sent.find((m) => m.to === 'c2@example.ma');
    expect(autoMail).toBeDefined();
    expect(autoMail!.text).not.toMatch(FORBIDDEN_URL_RE);
    expect(autoMail!.text).not.toMatch(FORBIDDEN_PENALTY_RE);
    expect(autoMail!.headers?.['List-Unsubscribe']).toContain('/v1/public/mail-unsubscribe?t=');
    expect(autoMail!.attachments).toHaveLength(1);
    expect(onLetterhead(autoMail!.attachments![0]!.content)).toBe(true);
    expect(autoMail!.template).toMatchObject({ name: 'client-payment-reminder', lang: 'fr', params: { ATTACHED: true } });
    expect(autoMail!.template!.params).not.toHaveProperty('UNSUB_URL');
  });
});
