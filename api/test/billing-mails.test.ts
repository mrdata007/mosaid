// 1455: the billing e-mails job (idempotent, dry run, test companies, TTC amounts, the retry rules), the template sender, the
// « demande reçue » e-mail of the demo form, and the owner's RISMA invoice PDF (owner only), through the server.
// Nothing leaves: every mailer here is a recorder or a fake fetch. Invented companies and addresses only.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PlanInvoicePdfAnswer } from '@erp/contract';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { ProviderConfig } from '../src/auth/recovery-http.js';
import { parseBillingArgs } from '../src/cli/send-billing-mails.js';
import { addDays, billingParams, madText, ribText, runBillingMails, type DueRow } from '../src/mail/billing-mails.js';
import { makeDemoReceivedSender } from '../src/mail/demo-received.js';
import { httpTemplateMailer, recordingTemplateMailer, templateBody } from '../src/mail/template-send.js';
import { DEMO_ROUTE } from '../src/public/demo-request.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';
import type { DbPool } from '../src/db.js';

let t: TestDb;
let pool: DbPool;
let app: FastifyInstance;
const received = vi.fn();
const SITE = 'https://mosaid.ma';

const sql = <T extends object>(text: string, params: unknown[] = []) => t.db.query<T>(text, params);
const today = async () => (await sql<{ d: string }>(`SELECT app._casablanca_day(now())::text AS d`))[0]!.d;

const lockFrom = (day: string) =>
  t.db.query(`CREATE OR REPLACE FUNCTION app._trial_lock_from() RETURNS date LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$ SELECT '${day}'::date $$`);

let seq = 0;
async function company(o: { state?: 'trial' | 'active'; trialEnd?: string; paidUntil?: string; tier?: string; lang?: 'ar'; test?: boolean; mail?: boolean; name?: string } = {}): Promise<SeededCompany> {
  seq += 1;
  const co = await seedCompany(t, o.name ?? `Billing job ${seq} SARL`);
  const id = co.companyId;
  const state = o.state ?? 'trial';
  await sql(`UPDATE public.companies SET plan_state = $2::app.plan_state, trial_ends_on = $3::date, created_at = now() - interval '20 days' WHERE id = $1`, [id, state, o.trialEnd ?? '2099-01-01']);
  if (o.paidUntil) await sql(`UPDATE public.companies SET paid_until = $2::date, grace_until = $2::date + 10 WHERE id = $1`, [id, o.paidUntil]);
  if (o.mail === false) await sql(`INSERT INTO public.mail_settings (company_id, master_on) VALUES ($1, false)`, [id]); // service mail: ignored
  await sql(`INSERT INTO auth.credentials (user_id, email, email_verified_at) VALUES ($1, $2, now())`, [co.userIds.owner, `owner${seq}@mosaid.test`]);
  if (o.lang) await sql(`UPDATE public.users SET preferred_language = $2 WHERE id = $1`, [co.userIds.owner, o.lang]);
  if (o.test) await sql(`INSERT INTO app.test_companies (company_id) VALUES ($1)`, [id]);
  if (state === 'active') {
    const ht = (await sql<{ v: string }>(`SELECT app._subscription_price_centimes($1, 'semiannual')::text AS v`, [o.tier ?? 'pro']))[0]!.v;
    await sql(
      `INSERT INTO app.company_subscriptions (company_id, plan_tier, period, amount_ht_centimes, list_ht_centimes, payment_ref, status)
       VALUES ($1, $2, 'semiannual', $3::bigint, $3::bigint, $4, 'active')`,
      [id, o.tier ?? 'pro', ht, `MOS-${id.replaceAll('-', '').slice(0, 4)}-2612`],
    );
  }
  return co;
}
const ownerOf = (co: SeededCompany) => `owner${seq}@mosaid.test`;
const logRows = (id: string) => sql<{ kind: string; state: string; attempts: number }>(`SELECT kind, state, attempts FROM app.billing_mail_log WHERE company_id = $1 ORDER BY kind`, [id]);

let payA = '';
let payB = '';
let A: SeededCompany;
let B: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  // 1632: the job is tested with the trials from before the release (trial_7d, read-only days); the new kinds have their own test
  await lockFrom('infinity');
  pool = poolFor(t, 2);
  A = await seedCompany(t, 'Factures API A SARL');
  B = await seedCompany(t, 'Factures API B SARL');
  const d = await today();
  const insert = async (companyId: string, n: number) => {
    const id = randomUUID();
    await sql(
      `INSERT INTO app.subscription_payments (id, company_id, recorded_by, received_on, reference, plan_tier, plan_label, period, period_start, period_end,
          list_ht_centimes, ht_centimes, vat_bp, vat_centimes, ttc_centimes, invoice_number, invoice_date, buyer, seller)
       VALUES ($1, $2, $3, $4::date, $5, 'pro', 'Pro', 'quarterly', $4::date, $4::date + 89, 239700, 239700, 2000, 47940, 287640, $6, $4::date, $7::jsonb, $8::jsonb)`,
      [id, companyId, randomUUID(), d, `MOS-REF-${n}`, `FAC-2026-${9100 + n}`, JSON.stringify({ company_name: 'Acheteur SARL', ice: '001234567000089' }),
       JSON.stringify({ legal_name: 'RISMA Technologies', legal_form: 'SASU', ice: '003456789000012', tax_id: '54321098', trade_register: '123456', city: 'Casablanca' })],
    );
    return id;
  };
  payA = await insert(A.companyId, 1);
  payB = await insert(B.companyId, 2);
  const ctx = (c: SeededCompany, role: 'owner' | 'admin' | 'worker') => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
  const fresh = new Date();
  app = buildServer({
    db: pool,
    config: testConfig({ publicSiteOrigins: [SITE], demoIpMaxPerHour: 10_000 }),
    sessions: fakeSessions({
      aOwner: { ...ctx(A, 'owner'), pinVerifiedAt: fresh },
      aAdmin: { ...ctx(A, 'admin'), pinVerifiedAt: fresh },
      aWorker: { ...ctx(A, 'worker'), pinVerifiedAt: fresh },
      bOwner: { ...ctx(B, 'owner'), pinVerifiedAt: fresh },
    }),
    demoReceivedMail: (m) => received(m),
  });
  await app.ready();
}, 240_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('the job', () => {
  it('sends the trial 7-day e-mail once: a second run, even on the catch-up day, sends nothing', async () => {
    const d = await today();
    const E = addDays(d, 7);
    const co = await company({ trialEnd: E });
    const m = recordingTemplateMailer();
    const first = await runBillingMails({ db: t.db, mailer: m }, { dryRun: false });
    expect(first.live).toBe(true);
    const mine = m.sent.filter((x) => x.to === ownerOf(co));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ template: 'trial-ends-7d', lang: 'fr' });
    expect(mine[0]!.params).toEqual({
      NOM: expect.any(String),
      ENTREPRISE: `Billing job ${seq} SARL`,
      LAST_FULL_DAY: addDays(E, -1).split('-').reverse().join('/'),
      READONLY_FROM: E.split('-').reverse().join('/'),
    });
    expect(await logRows(co.companyId)).toEqual([{ kind: 'trial_7d', state: 'sent', attempts: 1 }]);
    const again = await runBillingMails({ db: t.db, mailer: m }, { dryRun: false });
    expect(again.sent).toBe(0);
    expect(m.sent.filter((x) => x.to === ownerOf(co))).toHaveLength(1);
  });

  it('a renewal reminder carries the TTC amount first, HT and VAT beside it, the reference, the plan, the days left, the RIB', async () => {
    const d = await today();
    await sql(`UPDATE app.platform_payment_account SET rib = '011519000001205000534921', bank_name = 'Banque Test'`);
    const co = await company({ state: 'active', paidUntil: addDays(d, 10), tier: 'pro' });
    const m = recordingTemplateMailer();
    await runBillingMails({ db: t.db, mailer: m }, { dryRun: false });
    const mail = m.sent.find((x) => x.to === ownerOf(co))!;
    expect(mail.template).toBe('renewal-reminder');
    expect(mail.params).toMatchObject({
      PLAN: 'Pro',
      DAYS_LEFT: 10,
      MONTANT_TTC: '5 752,80 MAD',
      MONTANT_HT: '4 794,00 MAD',
      MONTANT_TVA: '958,80 MAD',
      PAYMENT_REF: `MOS-${co.companyId.replaceAll('-', '').slice(0, 4)}-2612`,
      PAID_UNTIL: addDays(d, 10).split('-').reverse().join('/'),
      BENEFICIAIRE: 'RISMA Technologies SASU',
      RIB: '011 519 0000012050005349 21',
      BANQUE: 'Banque Test',
    });
    expect(String(mail.params.MONTANT_TTC)).toMatch(/^[0-9 ,]+MAD$|^[0-9 ]+,[0-9]{2} MAD$/);
  });

  it('payment overdue and the last warning use the overdue template with the end of the grace; an Arabic owner gets the Arabic one', async () => {
    const d = await today();
    const overdue = await company({ state: 'active', paidUntil: addDays(d, -3), lang: 'ar' });
    const last = await company({ state: 'active', paidUntil: addDays(d, -9) });
    const m = recordingTemplateMailer();
    await runBillingMails({ db: t.db, mailer: m }, { dryRun: false });
    const a = m.sent.find((x) => x.to === `owner${seq - 1}@mosaid.test`)!;
    const b = m.sent.find((x) => x.to === `owner${seq}@mosaid.test`)!;
    expect([a.template, a.lang, a.params.GRACE_END]).toEqual(['payment-overdue', 'ar', addDays(d, 7).split('-').reverse().join('/')]);
    expect([b.template, b.lang, b.params.GRACE_END]).toEqual(['payment-overdue', 'fr', addDays(d, 1).split('-').reverse().join('/')]);
    expect((await logRows(overdue.companyId)).map((r) => r.kind)).toEqual(['overdue_3']);
    expect((await logRows(last.companyId)).map((r) => r.kind)).toEqual(['grace_end']);
  });

  it('review C of #646: every paid e-mail of a legacy monthly company asks for the semester or the year of its tier, never the monthly amount', async () => {
    const d = await today();
    // one company per paid event: renewal_10, renewal_3, overdue_3 (Arabic owner), grace_end
    const cases = [['renewal_10', 10, 'renewal-reminder', undefined], ['renewal_3', 3, 'renewal-reminder', undefined],
      ['overdue_3', -3, 'payment-overdue', 'ar'], ['grace_end', -9, 'payment-overdue', undefined]] as const;
    const made: { kind: string; template: string; email: string; lang: string }[] = [];
    for (const [kind, offset, template, lang] of cases) {
      const co = await company({ state: 'active', paidUntil: addDays(d, offset), tier: 'atelier', ...(lang ? { lang } : {}) });
      // the row and its last payment as a version before 1392 wrote them (the 1518 guards are newer: bypassed here only)
      await t.asAdmin(async (q) => {
        await q(`SET LOCAL session_replication_role = replica`);
        await q(`UPDATE app.company_subscriptions SET period = 'monthly', amount_ht_centimes = 29900, list_ht_centimes = 29900 WHERE company_id = $1`, [co.companyId]);
        await q(
          `INSERT INTO app.subscription_payments (company_id, recorded_by, received_on, reference, plan_tier, plan_label, period, period_start, period_end,
                                                  list_ht_centimes, ht_centimes, vat_bp, vat_centimes, ttc_centimes, invoice_number, invoice_date, buyer, seller)
           VALUES ($1, $2, $3::date - 29, 'VIR MENSUEL', 'atelier', 'Atelier', 'monthly', $3::date - 29, $3::date, 29900, 29900, 2000, 5980, 35880, $4, $3::date - 29, '{}', '{}')`,
          [co.companyId, randomUUID(), addDays(d, offset), `FAC-1996-${String(seq).padStart(4, '0')}`],
        );
      });
      made.push({ kind, template, email: ownerOf(co), lang: lang ?? 'fr' });
    }
    const m = recordingTemplateMailer();
    await runBillingMails({ db: t.db, mailer: m }, { dryRun: false });
    for (const c of made) {
      const mail = m.sent.find((x) => x.to === c.email)!;
      expect([c.kind, mail.template, mail.lang]).toEqual([c.kind, c.template, c.lang]);
      expect(mail.params, c.kind).toMatchObject({
        MONTANT_TTC: madText(215280), // Atelier semester, no setup fee (it already paid)
        MONTANT_HT: madText(179400),
        MONTANT_TVA: madText(35880),
        MONTANT_ANNUEL_TTC: madText(358800),
        MONTANT_ANNUEL_HT: madText(299000),
        MONTANT_ANNUEL_TVA: madText(59800),
      });
      const all = JSON.stringify(mail.params).replace(/\s/g, ' ');
      expect(all, c.kind).not.toMatch(/299,00|59,80/); // six months' VAT equals one month's TTC, so assert TTC separately
      expect(mail.params.MONTANT_TTC).not.toBe(madText(35880));
      expect(String(mail.params.FORMULE), c.kind).toContain(c.lang === 'ar' ? 'دفعتكم القادمة نصف سنوية' : 'Votre prochain règlement est semestriel');
      expect(String(mail.params.FORMULE).replace(/\s/g, ' '), c.kind).toContain('3 588,00 MAD');
      expect(String(mail.params.FORMULE), c.kind).not.toMatch(/[\u0660-\u0669]/); // Western digits only
      expect(mail.params.PAYMENT_REF, c.kind).not.toBe('VIR MENSUEL');
    }
  });

  it('test companies get nothing; a company whose own mail switch is off still gets the service e-mail', async () => {
    const d = await today();
    const E = addDays(d, 7);
    const test = await company({ trialEnd: E, test: true });
    const off = await company({ trialEnd: E, mail: false });
    const m = recordingTemplateMailer();
    await runBillingMails({ db: t.db, mailer: m }, { dryRun: false });
    expect(m.sent.some((x) => x.to === `owner${seq - 1}@mosaid.test`)).toBe(false); // the test company
    expect(m.sent.some((x) => x.to === `owner${seq}@mosaid.test`)).toBe(true); // mail switch off: still sent
    expect(await logRows(test.companyId)).toEqual([]);
    expect(await logRows(off.companyId)).toEqual([{ kind: 'trial_7d', state: 'sent', attempts: 1 }]);
  });

  it('1632: a trial that locks at its end: the job sends trial-off on the day it is locked, once; the Brevo id is built in', async () => {
    const d = await today();
    const co = await company({ trialEnd: d });
    await lockFrom('2000-01-01');
    try {
      const m = recordingTemplateMailer({ templates: ['trial-off'] });
      const mine = () => m.sent.filter((x) => x.to === ownerOf(co));
      await runBillingMails({ db: t.db, mailer: m }, { dryRun: false });
      await runBillingMails({ db: t.db, mailer: m }, { dryRun: false });
      expect(mine()).toHaveLength(1);
      expect(mine()[0]).toMatchObject({ template: 'trial-off', params: { LOCK_DATE: d.split('-').reverse().join('/') } });
      expect(await logRows(co.companyId)).toEqual([{ kind: 'trial_off', state: 'sent', attempts: 1 }]);
    } finally {
      await lockFrom('infinity');
    }
    const p: ProviderConfig = { url: 'https://mail.test/x', key: 'k', authHeader: 'api-key', authValue: '{key}', from: 'a@mosaid.test', format: 'json' } as ProviderConfig;
    const mail = { to: 'a@mosaid.test', name: 'A', params: {} };
    expect(templateBody(p, undefined, { ...mail, template: 'trial-off-1d', lang: 'ar' })).toMatchObject({ templateId: 67 });
    expect(templateBody(p, undefined, { ...mail, template: 'trial-off', lang: 'fr' })).toMatchObject({ templateId: 68 });
    expect(templateBody({ ...p, templates: { 'trial-off-fr': 99 } }, undefined, { ...mail, template: 'trial-off', lang: 'fr' })).toMatchObject({ templateId: 99 });
    expect(templateBody(p, undefined, { ...mail, template: 'trial-readonly', lang: 'fr' })).toBeNull();
  });

  it('dry run: counted, nothing claimed or sent (also for a coming day); a day without dry run is refused', async () => {
    const d = await today();
    const co = await company({ trialEnd: addDays(d, 20) });
    const m = recordingTemplateMailer();
    const today1 = await runBillingMails({ db: t.db, mailer: m }, { dryRun: true });
    expect(today1.live).toBe(false);
    const soon = await runBillingMails({ db: t.db, mailer: m, day: addDays(d, 13) }, { dryRun: true });
    expect(soon.byKind.trial_7d).toBeGreaterThanOrEqual(1);
    expect(soon.preview).toBe(soon.due);
    expect(m.sent).toEqual([]);
    expect(await logRows(co.companyId)).toEqual([]);
    await expect(runBillingMails({ db: t.db, mailer: m, day: addDays(d, 13) }, { dryRun: false })).rejects.toThrow('invalid_input');
    // no provider = preview too
    const off = await runBillingMails({ db: t.db, mailer: recordingTemplateMailer({ live: false }) }, { dryRun: false });
    expect(off.live).toBe(false);
  });

  it('no Brevo template id: not sent and not claimed; it goes out once the id exists', async () => {
    const d = await today();
    const co = await company({ trialEnd: addDays(d, 7) });
    const none = recordingTemplateMailer({ templates: [] });
    const r1 = await runBillingMails({ db: t.db, mailer: none }, { dryRun: false });
    expect(r1.noTemplate).toBeGreaterThanOrEqual(1);
    expect(await logRows(co.companyId)).toEqual([]);
    const ok = recordingTemplateMailer({ templates: ['trial-ends-7d'] });
    await runBillingMails({ db: t.db, mailer: ok }, { dryRun: false });
    expect(ok.sent.some((x) => x.to === ownerOf(co))).toBe(true);
  });

  it('a refused send is tried again on the next run (3 attempts in all); no answer is never tried again', async () => {
    const d = await today();
    const co = await company({ trialEnd: addDays(d, 7) });
    const bad = recordingTemplateMailer();
    bad.failWith = 'mail_send_status:503';
    const r1 = await runBillingMails({ db: t.db, mailer: bad }, { dryRun: false });
    expect(r1.failed).toBeGreaterThanOrEqual(1);
    expect(await logRows(co.companyId)).toEqual([{ kind: 'trial_7d', state: 'failed', attempts: 1 }]);
    const good = recordingTemplateMailer();
    await runBillingMails({ db: t.db, mailer: good }, { dryRun: false });
    expect(good.sent.filter((x) => x.to === ownerOf(co))).toHaveLength(1);
    expect(await logRows(co.companyId)).toEqual([{ kind: 'trial_7d', state: 'sent', attempts: 2 }]);

    const co2 = await company({ trialEnd: addDays(d, 7) });
    const lost = recordingTemplateMailer();
    lost.failWith = 'mail_send_unknown';
    const r2 = await runBillingMails({ db: t.db, mailer: lost }, { dryRun: false });
    expect(r2.unknown).toBeGreaterThanOrEqual(1);
    const after = recordingTemplateMailer();
    await runBillingMails({ db: t.db, mailer: after }, { dryRun: false });
    expect(after.sent.some((x) => x.to === ownerOf(co2))).toBe(false);
    expect(await logRows(co2.companyId)).toEqual([{ kind: 'trial_7d', state: 'unknown', attempts: 1 }]);
  });
});

describe('stuck claims', () => {
  it('the summary counts claimed rows older than a day', async () => {
    const d = await today();
    const co = await company({ trialEnd: addDays(d, 20) });
    await sql(`INSERT INTO app.billing_mail_log (company_id, kind, anchor, state, updated_at) VALUES ($1, 'trial_7d', $2::date, 'claimed', now() - interval '2 days')`, [co.companyId, addDays(d, 20)]);
    const before = (await runBillingMails({ db: t.db, mailer: recordingTemplateMailer() }, { dryRun: true })).stuck;
    expect(before).toBeGreaterThanOrEqual(1);
    await sql(`UPDATE app.billing_mail_log SET updated_at = now() WHERE company_id = $1`, [co.companyId]);
    expect((await runBillingMails({ db: t.db, mailer: recordingTemplateMailer() }, { dryRun: true })).stuck).toBe(before - 1);
  });
});

describe('pure pieces', () => {
  it('amounts and dates: Western digits, TTC text with non-breaking spaces, RIB in groups', () => {
    expect(madText(179640)).toBe('1 796,40 MAD');
    expect(madText(5)).toBe('0,05 MAD');
    expect(madText(107880000)).toBe('1 078 800,00 MAD');
    expect(ribText('011519000001205000534921')).toBe('011 519 0000012050005349 21');
    expect(ribText('abc')).toBe('abc');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
  });

  const row = (kind: DueRow['kind'], over: Partial<DueRow> = {}): DueRow => ({
    company_id: 'c', kind, anchor: '2027-03-31', company_name: 'A & B <x> SARL', owner_name: 'Salma', owner_email: 's@mosaid.test', lang: 'fr',
    plan_label: 'Pro', trial_ends_on: '2027-03-31', paid_until: '2027-03-31', grace_until: '2027-04-10',
    ht_centimes: '239700', vat_centimes: '47940', ttc_centimes: '287640', payment_ref: 'MOS-abcd-2703', rib: null, holder: null, bank: null, ...over,
  });

  it('every kind builds the params its template reads (the RIB and the bank only when set; the days left are real days)', () => {
    expect(billingParams(row('trial_1d'), '2027-03-30')).toEqual({ NOM: 'Salma', ENTREPRISE: 'A & B <x> SARL', READONLY_FROM: '31/03/2027' });
    expect(billingParams(row('trial_readonly'), '2027-03-31')).toMatchObject({ READONLY_LAST_DAY: '29/04/2027', LOCK_DATE: '30/04/2027' });
    for (const k of ['trial_off_1d', 'trial_off'] as const) expect(billingParams(row(k), '2027-03-31')).toEqual({ NOM: 'Salma', ENTREPRISE: 'A & B <x> SARL', LOCK_DATE: '31/03/2027' });
    const r = billingParams(row('renewal_3'), '2027-03-29');
    expect(r).toMatchObject({ DAYS_LEFT: 2, MONTANT_TTC: '2 876,40 MAD', PAID_UNTIL: '31/03/2027', BENEFICIAIRE: 'RISMA Technologies SASU' });
    expect(r).not.toHaveProperty('RIB');
    expect(r).not.toHaveProperty('BANQUE');
    expect(billingParams(row('overdue_3'), '2027-04-03')).toMatchObject({ GRACE_END: '10/04/2027' });
    expect(billingParams(row('grace_end', { rib: '011519000001205000534921', bank: 'Banque Test' }), '2027-04-09')).toMatchObject({ RIB: '011 519 0000012050005349 21', BANQUE: 'Banque Test' });
  });

  it('review C of #646: a legacy monthly row adds the year and the « monthly has ended » sentence, French and Arabic; an ordinary row does not', () => {
    const closed = { monthly_closed: true, period: 'semiannual', ht_centimes: '179400', vat_centimes: '35880', ttc_centimes: '215280',
      yearly_ht_centimes: '299000', yearly_vat_centimes: '59800', yearly_ttc_centimes: '358800' };
    for (const kind of ['renewal_10', 'renewal_3', 'overdue_3', 'grace_end'] as const) {
      const fr = billingParams(row(kind, closed), '2027-03-29');
      expect(fr, kind).toMatchObject({ MONTANT_TTC: madText(215280), MONTANT_ANNUEL_TTC: madText(358800), PERIODE: 'Semestrielle (6 mois)' });
      expect(String(fr.FORMULE).replace(/\s/g, ' '), kind).toBe(
        'Votre prochain règlement est semestriel (2 152,80 MAD TTC) ou annuel (3 588,00 MAD TTC), par virement bancaire.');
      const ar = billingParams(row(kind, { ...closed, lang: 'ar' }), '2027-03-29');
      expect(String(ar.FORMULE).replace(/\s/g, ' '), kind).toBe(
        'دفعتكم القادمة نصف سنوية (2 152,80 MAD شاملة للضريبة) أو سنوية (3 588,00 MAD شاملة للضريبة)، عن طريق تحويل بنكي.');
      expect(ar.PERIODE, kind).toBe('نصف سنوية (6 أشهر)');
      const plain = billingParams(row(kind), '2027-03-29');
      for (const k of ['FORMULE', 'PERIODE', 'MONTANT_ANNUEL_TTC']) expect(plain, `${kind} ${k}`).not.toHaveProperty(k);
    }
  });

  it('the command line: --dry-run, --day only with --dry-run, nothing else', () => {
    expect(parseBillingArgs([])).toEqual({ dryRun: false });
    expect(parseBillingArgs(['--dry-run'])).toEqual({ dryRun: true });
    expect(parseBillingArgs(['--dry-run', '--day', '2027-01-05'])).toEqual({ dryRun: true, day: '2027-01-05' });
    for (const bad of [['--day', '2027-01-05'], ['--dry-run', '--day'], ['--dry-run', '--day', 'demain'], ['--now'], ['--dry-run', '--day', '2027-13-45']]) {
      expect(() => parseBillingArgs(bad), bad.join(' ')).toThrow('invalid_input');
    }
  });
});

describe('the template sender (fake fetch, no network)', () => {
  const provider = (templates?: Record<string, number>): ProviderConfig => ({
    url: 'https://mail.invalid/v3/smtp/email', key: 'k', authHeader: 'api-key', authValue: '{{key}}', body: '', from: 'contact@mosaid.test', format: 'json', ...(templates ? { templates } : {}),
  });
  const mail = { to: 'x@mosaid.test', name: 'A & B', template: 'trial-ends-7d', lang: 'ar' as const, params: { NOM: 'A & B <x>', ENTREPRISE: '{{ evil }}', DAYS_LEFT: 7 } };

  it('the template of the language (else French), params escaped and stripped of template tags, numbers as they are', () => {
    const b = templateBody(provider({ 'trial-ends-7d-fr': 11, 'trial-ends-7d-ar': 12 }), 'reply@mosaid.test', mail)!;
    expect(b.templateId).toBe(12);
    expect(b.params).toEqual({ NOM: 'A &amp; B &lt;x&gt;', ENTREPRISE: ' evil ', DAYS_LEFT: 7 });
    expect(b.replyTo).toEqual({ email: 'reply@mosaid.test' });
    expect(templateBody(provider({ 'trial-ends-7d-fr': 11 }), undefined, mail)!.templateId).toBe(11);
    expect(templateBody(provider({ 'other-fr': 5 }), undefined, mail)).toBeNull();
    expect(templateBody(provider(), undefined, mail)).toBeNull();
  });

  it('sent / no_template / refusal / no answer', async () => {
    const calls: string[] = [];
    const ok = httpTemplateMailer(provider({ 'trial-ends-7d': 3 }), undefined, async (_u, i) => {
      calls.push(i.body);
      return { ok: true, status: 201 };
    });
    expect(await ok.send(mail)).toBe('sent');
    expect(JSON.parse(calls[0]!).templateId).toBe(3);
    expect(await httpTemplateMailer(provider(), undefined, async () => ({ ok: true, status: 201 })).send(mail)).toBe('no_template');
    await expect(httpTemplateMailer(provider({ 'trial-ends-7d': 3 }), undefined, async () => ({ ok: false, status: 502 })).send(mail)).rejects.toThrow('mail_send_status:502');
    await expect(httpTemplateMailer(provider({ 'trial-ends-7d': 3 }), undefined, async () => { throw new Error('boom'); }).send(mail)).rejects.toThrow('mail_send_unknown');
    await expect(httpTemplateMailer(null).send(mail)).rejects.toThrow('mail_off');
    expect(httpTemplateMailer(null).live).toBe(false);
  });
});

describe('« demande reçue »', () => {
  let n = 0;
  const form = (over: Record<string, string> = {}) => {
    n += 1;
    return new URLSearchParams({ prenom: 'Salma', nom: 'Bennani', email: `salma.billing.${n}@exemple.ma`, taille: '11-50', entreprise: 'Exemple Travaux SARL', ice: '001234567000089', site_web: '', js: '1', ...over }).toString();
  };
  const post = (payload: string) =>
    app.inject({ method: 'POST', url: DEMO_ROUTE, headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', origin: SITE }, payload });

  it('a new request sends one e-mail (first name and company only); a duplicate, a bot or a refusal sends none', async () => {
    received.mockClear();
    const f = form({ langue: 'ar' });
    const res = await post(f);
    expect(res.json()).toEqual({ ok: true, status: 'received' });
    expect(received).toHaveBeenCalledTimes(1);
    expect(received.mock.calls[0]![0]).toEqual({ to: expect.stringMatching(/^salma\.billing\.\d+@exemple\.ma$/), firstName: 'Salma', company: 'Exemple Travaux SARL', lang: 'ar' });
    expect((await post(f)).json()).toEqual({ ok: true, status: 'already_received' });
    expect((await post(form({ site_web: 'http://spam' }))).statusCode).toBe(200);
    expect((await post(form({ email: 'pas-un-email' }))).statusCode).toBe(400);
    expect(received).toHaveBeenCalledTimes(1);
  });

  it('the sender: the prospect\'s language (French by default), only NOM and ENTREPRISE leave, a failing provider never throws', async () => {
    const m = recordingTemplateMailer();
    const warn = vi.fn();
    const send = makeDemoReceivedSender(m, { warn });
    send({ to: 'p@exemple.ma', firstName: 'Salma', company: 'Exemple SARL', lang: null });
    send({ to: 'q@exemple.ma', firstName: 'Omar', company: 'Autre SARL', lang: 'ar' });
    await vi.waitFor(() => expect(m.sent).toHaveLength(2));
    expect(m.sent.map((x) => [x.template, x.lang, Object.keys(x.params).sort().join(',')])).toEqual([
      ['demo-received', 'fr', 'ENTREPRISE,NOM'],
      ['demo-received', 'ar', 'ENTREPRISE,NOM'],
    ]);
    m.failWith = 'mail_send_status:500';
    send({ to: 'r@exemple.ma', firstName: 'X', company: 'Y SARL', lang: null });
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith({ code: 'mail_send_status:500' }, 'demo_received_mail_failed'));
    makeDemoReceivedSender(null, { warn })({ to: 'p@exemple.ma', firstName: 'a', company: 'b', lang: null });
    expect(m.sent).toHaveLength(2);
  });
});

describe('the owner\'s invoice PDF and the plan page data', () => {
  const pdf = (token: string | null, id: string) => app.inject({ method: 'POST', url: `/v1/plan/invoices/${id}/pdf`, headers: token ? bearer(token) : {}, payload: {} });
  const status = async (token: string) => (await app.inject({ method: 'POST', url: '/v1/op/plan.status', headers: bearer(token), payload: {} })).json();

  it('the owner downloads the PDF of his invoice (a real PDF, named after the number, never stored)', async () => {
    const res = await pdf('aOwner', payA);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = PlanInvoicePdfAnswer.parse(res.json());
    expect(body.fileName).toBe('FAC-2026-9101.pdf');
    const bytes = Buffer.from(body.pdfBase64, 'base64');
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(bytes.length).toBe(body.bytes);
  });

  it('only the owner: an admin and a worker of the same company are refused; another company\'s owner gets 404; no session 401; a bad id 400', async () => {
    for (const who of ['aAdmin', 'aWorker']) {
      const r = await pdf(who, payA);
      expect(r.statusCode, who).toBe(403);
      expect(r.body, who).not.toContain('PDF');
    }
    expect((await pdf('bOwner', payA)).statusCode).toBe(404);
    expect((await pdf('aOwner', payB)).statusCode).toBe(404);
    expect((await pdf('aOwner', randomUUID())).statusCode).toBe(404);
    expect((await pdf(null, payA)).statusCode).toBe(401);
    expect((await pdf('aOwner', 'pas-un-uuid')).statusCode).toBe(400);
  });

  it('a company past its trial (blocked) still downloads its invoice', async () => {
    await sql(`UPDATE public.companies SET plan_state = 'trial', trial_ends_on = (app._casablanca_day(now()) - 40) WHERE id = $1`, [A.companyId]);
    try {
      expect((await pdf('aOwner', payA)).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/v1/op/quotes.list', headers: bearer('aOwner'), payload: {} })).statusCode).toBe(403);
    } finally {
      await sql(`UPDATE public.companies SET plan_state = 'trial', trial_ends_on = (app._casablanca_day(now()) + 30) WHERE id = $1`, [A.companyId]);
    }
  });

  it('plan.status carries the price grid (TTC) for everyone and the invoices for the owner only', async () => {
    const owner = (await status('aOwner')).data;
    expect(owner.offers.tiers.map((x: { label: string; quarterlyTtcCentimes: number }) => [x.label, x.quarterlyTtcCentimes])).toEqual([['Atelier', 107640], ['Pro', 287640], ['Marchés', 576000]]);
    expect(owner.invoices).toEqual([expect.objectContaining({ id: payA, invoiceNumber: 'FAC-2026-9101', ttcCentimes: 287640 })]);
    const worker = (await status('aWorker')).data;
    expect(worker.offers.tiers).toHaveLength(3);
    expect(worker).not.toHaveProperty('invoices');
  });
});
