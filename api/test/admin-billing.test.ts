// 1390 / 1391 (paid subscriptions) through HTTP: the admin routes (plan choice, « Paiement reçu », grace, the RISMA invoice PDF)
// with their roles, and what the customer API does with a paying company (access timeline, plan.status for the owner).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { readFileSync } from 'node:fs'; // LOCAL_CREDITS_FIXTURE
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { buildServer } from '../src/server.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { loadRismaIdentity } from '../src/admin/risma.js';
import { adminApp, call as adminCall, login, newStaff, type AdminApp, type Staff } from './admin-helpers.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';
import { pdfTextLayer } from './pdf-text.js';

const REASON = 'virement reçu sur le compte de RISMA';

let t: TestDb;
let pool: DbPool;
let A: AdminApp;
let B: AdminApp; // another admin program, with another RISMA identity (the invoices must not follow it)
let C: AdminApp; // an admin program where RC / ICE / IF are not set
let adm: Staff;
let admB: Staff;
let admC: Staff;
let expl: Staff;
let lect: Staff;
let admCookie = '';
let explCookie = '';
let lectCookie = '';
let admCookieB = '';
let admCookieC = '';
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: SeededCompany, role: Role) => {
  const k = `${c.companyId}.${role}`;
  contexts.set(k, { userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, isShop: false });
  return k;
};
async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: Record<string, unknown>; code?: string } };
}

const sql = <R extends object = Record<string, unknown>>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<R>(text, params));
const today = async () => (await sql<{ d: string }>(`SELECT app._casablanca_day(now())::text AS d`))[0]!.d;
const cid = () => randomUUID();

beforeAll(async () => {
  t = await createTestDb();
  await t.db.exec(readFileSync(new URL('../../db/test/fixtures/credit-metering.sql', import.meta.url), 'utf8')); // LOCAL_CREDITS_FIXTURE
  pool = poolFor(t);
  A = await adminApp(pool, { risma: loadRismaIdentity({ RISMA_RC: '123456', RISMA_ICE: '003456789000012', RISMA_IF: '54321098', RISMA_PATENTE: '12345678', RISMA_CNSS: '7654321' }) });
  B = await adminApp(pool, { risma: loadRismaIdentity({ RISMA_RC: '999999', RISMA_ICE: '009999999000099', RISMA_IF: '99999999', RISMA_CAPITAL: '1 DH' }) });
  C = await adminApp(pool);
  adm = await newStaff(t, 'bill_adm', 'admin', { temporary: false });
  admB = await newStaff(t, 'bill_adm_b', 'admin', { temporary: false });
  admC = await newStaff(t, 'bill_adm_c', 'admin', { temporary: false });
  expl = await newStaff(t, 'bill_expl', 'exploitation', { temporary: false });
  lect = await newStaff(t, 'bill_lect', 'lecture', { temporary: false });
  admCookie = await login(A.app, t, adm);
  explCookie = await login(A.app, t, expl);
  lectCookie = await login(A.app, t, lect);
  admCookieB = await login(B.app, t, admB);
  admCookieC = await login(C.app, t, admC);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await A.app.close();
  await B.app.close();
  await C.app.close();
  await pool.end();
  await t.db.close();
});

const post = (a: AdminApp, cookie: string, path: string, body: object) => adminCall(a.app, 'POST', path, { cookie, body });

describe('admin routes: roles, flow, errors', () => {
  it('lecture and exploitation cannot record a choice, a payment or a grace, nor print an invoice; they may read', async () => {
    const co = await seedCompany(t, 'Droits HTTP');
    for (const cookie of [lectCookie, explCookie]) {
      for (const [path, body] of [
        ['plan-choice', { tier: 'atelier', period: 'semiannual' }],
        ['payment', { receivedOn: await today(), amountTtcCentimes: 215280, reference: null }],
        ['grace', { days: 5 }],
      ] as const) {
        const r = await post(A, cookie, `/admin/v1/companies/${co.companyId}/${path}`, { ...body, clientEventId: cid(), reason: REASON });
        expect([r.status, r.body.code], path).toEqual([403, 'forbidden_role']);
      }
      const inv = await post(A, cookie, `/admin/v1/companies/${co.companyId}/payments/${cid()}/invoice`, {});
      expect([inv.status, inv.body.code]).toEqual([403, 'forbidden_role']);
      const g = await adminCall(A.app, 'GET', `/admin/v1/companies/${co.companyId}/subscription`, { cookie });
      expect(g.status).toBe(200);
      expect(g.body).toMatchObject({ phase: 'none', subscription: null, payments: [], invoiceIdentityComplete: true, buyerHasIce: false, testCompany: false });
    }
    const none = await adminCall(A.app, 'GET', `/admin/v1/companies/${co.companyId}/subscription`);
    expect(none.status).toBe(401);
  });

  it('the whole flow: choose, wrong amount refused, pay, read back, grace, replay of the same write', async () => {
    const co = await seedCompany(t, 'Flux HTTP');
    const base = `/admin/v1/companies/${co.companyId}`;
    const day = await today();
    const choice = await post(A, admCookie, `${base}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'pro', period: 'yearly' });
    expect(choice.status).toBe(200);
    expect(choice.body.data).toMatchObject({ amountHtCentimes: 799000, vatCentimes: 159800, amountTtcCentimes: 958800 });
    const ref = String((choice.body.data as { paymentRef: string }).paymentRef);
    expect(ref).toMatch(/^MOS-[0-9a-f]{4}-\d{4}$/);

    const wrong = await post(A, admCookie, `${base}/payment`, { clientEventId: cid(), reason: REASON, receivedOn: day, amountTtcCentimes: 799000, reference: null });
    expect([wrong.status, wrong.body.code]).toEqual([409, 'amount_mismatch']);
    const badRef = await post(A, admCookie, `${base}/payment`, { clientEventId: cid(), reason: REASON, receivedOn: day, amountTtcCentimes: 958800, reference: '!!' });
    expect([badRef.status, badRef.body.code]).toEqual([400, 'invalid_input']);
    const shortReason = await post(A, admCookie, `${base}/payment`, { clientEventId: cid(), reason: 'ok', receivedOn: day, amountTtcCentimes: 958800, reference: null });
    expect(shortReason.status).toBe(400);

    const ev = cid();
    const body = { clientEventId: ev, reason: REASON, receivedOn: day, amountTtcCentimes: 958800, reference: null };
    const paid = await post(A, admCookie, `${base}/payment`, body);
    expect(paid.status).toBe(200);
    expect(paid.body.data).toMatchObject({ planTier: 'pro', period: 'yearly', htCentimes: 799000, vatCentimes: 159800, ttcCentimes: 958800, reference: ref });
    const again = await post(A, admCookie, `${base}/payment`, body);
    expect(again.body).toEqual(paid.body);
    const twice = await post(A, admCookie, `${base}/payment`, { ...body, clientEventId: cid(), reference: ref });
    expect([twice.status, twice.body.code]).toEqual([409, 'duplicate_payment']);

    const g = await adminCall(A.app, 'GET', `${base}/subscription`, { cookie: lectCookie });
    expect(g.body).toMatchObject({ phase: 'paid', planState: 'active', access: 'full', billing: null });
    expect((g.body.payments as unknown[]).length).toBe(1);
    expect(g.body.paidUntil).toBe((paid.body.data as { paidUntil: string }).paidUntil);

    const gr = await post(A, admCookie, `${base}/grace`, { clientEventId: cid(), reason: REASON, days: 4 });
    expect(gr.body.data).toMatchObject({ graceUntil: expect.any(String) });
    const noGrace = await post(A, admCookie, `${base}/grace`, { clientEventId: cid(), reason: REASON, days: 0 });
    expect(noGrace.status).toBe(400);

    // the companies list carries the dates and the filter works
    const list = await adminCall(A.app, 'GET', '/admin/v1/companies?search=Flux%20HTTP', { cookie: lectCookie });
    expect(list.body.rows).toMatchObject([{ id: co.companyId, paidUntil: (paid.body.data as { paidUntil: string }).paidUntil, billing: null }]);
    await sql(`UPDATE companies SET paid_until = app._casablanca_day(now()) - 2, grace_until = app._casablanca_day(now()) + 8 WHERE id = $1`, [co.companyId]);
    const late = await adminCall(A.app, 'GET', '/admin/v1/companies?search=Flux%20HTTP&status=overdue', { cookie: lectCookie });
    expect((late.body.rows as { id: string; billing: string }[]).map((r) => [r.id, r.billing])).toEqual([[co.companyId, 'overdue']]);
    const ok = await adminCall(A.app, 'GET', '/admin/v1/companies?search=Flux%20HTTP&status=due_soon', { cookie: lectCookie });
    expect(ok.body.rows).toEqual([]);
    const bad = await adminCall(A.app, 'GET', '/admin/v1/companies?status=nonsense', { cookie: lectCookie });
    expect(bad.status).toBe(400);
  });

  it('errors: unknown company, locked company, nothing chosen', async () => {
    const co = await seedCompany(t, 'Erreurs HTTP');
    const day = await today();
    const base = `/admin/v1/companies/${co.companyId}`;
    const nothing = await post(A, admCookie, `${base}/payment`, { clientEventId: cid(), reason: REASON, receivedOn: day, amountTtcCentimes: 215280, reference: null });
    expect([nothing.status, nothing.body.code]).toEqual([409, 'no_plan_choice']);
    const unknown = await post(A, admCookie, `/admin/v1/companies/${cid()}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'atelier', period: 'semiannual' });
    expect([unknown.status, unknown.body.code]).toEqual([404, 'not_found']);
    const notUuid = await post(A, admCookie, `/admin/v1/companies/zzz/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'atelier', period: 'semiannual' });
    expect(notUuid.status).toBe(404);
    await sql(`UPDATE companies SET plan_state = 'locked' WHERE id = $1`, [co.companyId]);
    const locked = await post(A, admCookie, `${base}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'atelier', period: 'semiannual' });
    expect([locked.status, locked.body.code]).toEqual([409, 'company_locked']);
    const badBody = await post(A, admCookie, `${base}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'gold', period: 'semiannual' });
    expect(badBody.status).toBe(400);
    for (const period of ['monthly', 'quarterly']) {
      const legacy = await post(A, admCookie, base + '/plan-choice', { clientEventId: cid(), reason: REASON, tier: 'atelier', period });
      expect(legacy.status).toBe(400);
    }
  });

  it('1518 review B: an old monthly choice takes no new payment (409 monthly_closed, nothing written); a semiannual choice reopens it, no setup fee', async () => {
    const co = await seedCompany(t, 'Mensuel HTTP');
    const day = await today();
    const base = `/admin/v1/companies/${co.companyId}`;
    await post(A, admCookie, `${base}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'atelier', period: 'semiannual' });
    // the row as a version before 1392 wrote it, on a company that already paid by hand (the 1518 guard is newer than it)
    await t.asAdmin(async (q) => {
      await q(`SET LOCAL session_replication_role = replica`);
      await q(`UPDATE app.company_subscriptions SET period = 'monthly', amount_ht_centimes = 29900, list_ht_centimes = 29900, setup_ht_centimes = 0 WHERE company_id = $1`, [co.companyId]);
      await q(`UPDATE companies SET plan_state = 'active', paid_until = $2::date + 20, grace_until = $2::date + 30 WHERE id = $1`, [co.companyId, day]);
    });
    const refused = await post(A, admCookie, `${base}/payment`, { clientEventId: cid(), reason: REASON, receivedOn: day, amountTtcCentimes: 35880, reference: 'VIR MENSUEL' });
    expect([refused.status, refused.body.code]).toEqual([409, 'monthly_closed']);
    expect(await sql(`SELECT 1 FROM app.subscription_payments WHERE company_id = $1`, [co.companyId])).toHaveLength(0);
    await post(A, admCookie, `${base}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'atelier', period: 'semiannual' });
    const paid = await post(A, admCookie, `${base}/payment`, { clientEventId: cid(), reason: REASON, receivedOn: day, amountTtcCentimes: 215280, reference: 'VIR SEM' });
    expect(paid.status).toBe(200);
    expect(paid.body.data).toMatchObject({ period: 'semiannual', setupHtCentimes: 0, ttcCentimes: 215280 });
  });

  it('review C of #646, end to end: the owner of a legacy monthly company is shown amounts staff can record without a 409', async () => {
    for (const [name, paidBefore, pick, expected] of [
      ['Mensuel bout HTTP payé', true, 0, { period: 'semiannual', amountHtCentimes: 179400, setupHtCentimes: 0, vatCentimes: 35880, amountTtcCentimes: 215280 }],
      ['Mensuel bout HTTP annuel', true, 1, { period: 'yearly', amountHtCentimes: 299000, setupHtCentimes: 0, vatCentimes: 59800, amountTtcCentimes: 358800 }],
      ['Mensuel bout HTTP essai', false, 0, { period: 'semiannual', amountHtCentimes: 179400, setupHtCentimes: 0, vatCentimes: 35880, amountTtcCentimes: 215280 }],
    ] as const) {
      const co = await seedCompany(t, name);
      const day = await today();
      const base = `/admin/v1/companies/${co.companyId}`;
      await post(A, admCookie, `${base}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'atelier', period: 'semiannual' });
      await t.asAdmin(async (q) => {
        await q(`SET LOCAL session_replication_role = replica`);
        await q(`UPDATE app.company_subscriptions SET period = 'monthly', amount_ht_centimes = 29900, list_ht_centimes = 29900, setup_ht_centimes = 0 WHERE company_id = $1`, [co.companyId]);
        if (paidBefore) {
          await q(`UPDATE companies SET plan_state = 'active', paid_until = $2::date + 20, grace_until = $2::date + 30 WHERE id = $1`, [co.companyId, day]);
          await q(`INSERT INTO app.subscription_payments (company_id, recorded_by, received_on, reference, plan_tier, plan_label, period, period_start, period_end,
                     list_ht_centimes, ht_centimes, vat_bp, vat_centimes, ttc_centimes, invoice_number, invoice_date, buyer, seller)
                   VALUES ($1, gen_random_uuid(), $2::date - 10, 'VIR MENSUEL', 'atelier', 'Atelier', 'monthly', $2::date - 10, $2::date + 20,
                     29900, 29900, 2000, 5980, 35880, $3, $2::date - 10, '{}'::jsonb, '{}'::jsonb)`, [co.companyId, day, `FAC-1995-${String(name.length * 10 + pick).padStart(4, '0')}`]);
        }
      });
      // what the owner's /abonnement reads (plan.status): no monthly amount, the next payment semiannual or yearly
      const status = await op('plan.status', tok(co, 'owner'));
      const sub = status.body.data!.subscription as Record<string, unknown>;
      expect(sub).toMatchObject({ period: 'monthly', monthlyClosed: true, amountHtCentimes: null, amountTtcCentimes: null });
      const option = (sub.nextOptions as Record<string, unknown>[])[pick]!;
      expect(option).toEqual(expected);
      // staff record exactly that: the plan choice, then « Paiement reçu » with the owner's figure
      const chosen = await post(A, admCookie, `${base}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'atelier', period: option.period });
      expect(chosen.body.data).toMatchObject({ amountTtcCentimes: option.amountTtcCentimes, paymentRef: sub.paymentRef });
      const paid = await post(A, admCookie, `${base}/payment`, { clientEventId: cid(), reason: REASON, receivedOn: day, amountTtcCentimes: option.amountTtcCentimes, reference: `VIR ${name.length}${pick}` });
      expect([name, paid.status]).toEqual([name, 200]);
      expect(paid.body.data).toMatchObject({ period: option.period, ttcCentimes: option.amountTtcCentimes, setupHtCentimes: option.setupHtCentimes });
    }
  });
});

describe('the RISMA invoice PDF', () => {
  async function paidCompany(name: string, a: AdminApp, cookie: string) {
    const co = await seedCompany(t, name);
    await sql(`INSERT INTO company_legal_details (company_id, legal_name, legal_form, ice, address, city) VALUES ($1, $2, 'SARL', '001122334000055', '5 rue Atlas', 'Rabat')`, [co.companyId, `${name} SARL`]);
    const base = `/admin/v1/companies/${co.companyId}`;
    await post(a, cookie, `${base}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'atelier', period: 'semiannual' });
    // Six months, no setup fee, plus 20% VAT.
    const paid = await post(a, cookie, `${base}/payment`, { clientEventId: cid(), reason: REASON, receivedOn: await today(), amountTtcCentimes: 215280, reference: null });
    return { co, base, paid: paid.body.data as { paymentId: string; invoiceNumber: string } };
  }

  const dl = (a: AdminApp, cookie: string, base: string, paymentId: string) =>
    a.app.inject({
      method: 'POST',
      url: `${base}/payments/${paymentId}/invoice`,
      headers: { host: 'admin.test.ma', origin: 'https://admin.test.ma', 'x-mosaid-admin': '1', 'sec-fetch-site': 'same-origin', cookie, 'content-type': 'application/json' },
      payload: {},
    });

  it('is a PDF with the totals to the centime, the seller block with every identifier, and the client identity', async () => {
    const { base, paid } = await paidCompany('Facture Un', A, admCookie);
    const res = await dl(A, admCookie, base, paid.paymentId);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(String(res.headers['content-disposition'])).toContain(`${paid.invoiceNumber}.pdf`);
    expect(res.rawPayload.subarray(0, 4).toString('latin1')).toBe('%PDF');
    const text = pdfTextLayer(res.rawPayload);
    for (const needle of [
      `Facture ${paid.invoiceNumber}`,
      'RISMA Technologies',
      'ICE : 003456789000012',
      'IF : 54321098',
      'RC : 123456 Casablanca',
      'Patente : 12345678',
      'CNSS : 7654321',
      'Facture Un SARL',
      '001122334000055',
      'Abonnement Mosaid Atelier, semestriel',
      '1 794,00', // the subscription line HT
      '1 794,00 DH', // HT
      '358,80 DH', // TVA 20 %
      '2 152,80 DH', // TTC
      'Total TTC',
    ]) {
      expect(text.includes(needle), needle).toBe(true);
    }
    expect(text).not.toContain('Frais de mise en service');
    expect(text.includes("en cours d'immatriculation")).toBe(false);
    // another company's invoice id, or a malformed one, is a clean refusal
    const other = await seedCompany(t, 'Facture Deux');
    const wrong = await post(A, admCookie, `/admin/v1/companies/${other.companyId}/payments/${paid.paymentId}/invoice`, {});
    expect([wrong.status, wrong.body.code]).toEqual([404, 'not_found']);
    expect((await post(A, admCookie, `${base}/payments/not-a-uuid/invoice`, {})).status).toBe(404);
  });

  it('F3: the seller is frozen on the payment: another program with other settings prints the SAME invoice, byte for byte', async () => {
    const { base, paid } = await paidCompany('Facture Trois', A, admCookie);
    const a1 = (await dl(A, admCookie, base, paid.paymentId)).rawPayload;
    const a2 = (await dl(A, admCookie, base, paid.paymentId)).rawPayload;
    const b = (await dl(B, admCookieB, base, paid.paymentId)).rawPayload;
    expect(a1.equals(a2)).toBe(true);
    expect(b.equals(a1)).toBe(true);
    const text = pdfTextLayer(b);
    expect(text.includes('ICE : 003456789000012')).toBe(true);
    expect(text.includes('009999999000099')).toBe(false);
  });

  it('F3: no payment while RC / ICE / IF are not set: 409 seller_identity_incomplete, nothing written; the subscription says so', async () => {
    const co = await seedCompany(t, 'Facture Cinq');
    const base = `/admin/v1/companies/${co.companyId}`;
    await post(C, admCookieC, `${base}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'atelier', period: 'semiannual' });
    const r = await post(C, admCookieC, `${base}/payment`, { clientEventId: cid(), reason: REASON, receivedOn: await today(), amountTtcCentimes: 215280, reference: null });
    expect([r.status, r.body.code]).toEqual([409, 'seller_identity_incomplete']);
    expect(await sql(`SELECT 1 FROM app.subscription_payments WHERE company_id = $1`, [co.companyId])).toHaveLength(0);
    const g = await adminCall(C.app, 'GET', `${base}/subscription`, { cookie: admCookieC });
    expect(g.body.invoiceIdentityComplete).toBe(false);
    // the same payment through a program that has the identity goes through
    const ok = await post(A, admCookie, `${base}/payment`, { clientEventId: cid(), reason: REASON, receivedOn: await today(), amountTtcCentimes: 215280, reference: null });
    expect(ok.status).toBe(200);
  });

  it('a discount: the invoice shows the list price line, a « Remise » line with its reason, and the totals of the price charged', async () => {
    const co = await seedCompany(t, 'Facture Six');
    const base = `/admin/v1/companies/${co.companyId}`;
    const c = await post(A, admCookie, `${base}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'pro', period: 'semiannual', amountHtCentimes: 120000, discountReason: 'Remise de lancement' });
    // Discounted six-month subscription, no setup fee.
    expect(c.body.data).toMatchObject({ amountHtCentimes: 120000, listHtCentimes: 479400, setupHtCentimes: 0, amountTtcCentimes: 144000 });
    const noReason = await post(A, admCookie, `${base}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'pro', period: 'semiannual', amountHtCentimes: 120000 });
    expect([noReason.status, noReason.body.code]).toEqual([400, 'invalid_input']);
    const paid = await post(A, admCookie, `${base}/payment`, { clientEventId: cid(), reason: REASON, receivedOn: await today(), amountTtcCentimes: 144000, reference: null });
    expect(paid.status).toBe(200);
    const res = await dl(A, admCookie, base, (paid.body.data as { paymentId: string }).paymentId);
    const text = pdfTextLayer(res.rawPayload);
    for (const needle of ['Abonnement Mosaid Pro, semestriel', '4 794,00', 'Remise : Remise de lancement', '-3 594,00', '1 200,00 DH', '240,00 DH', '1 440,00 DH']) {
      expect(text.includes(needle), needle).toBe(true);
    }
    const g = await adminCall(A.app, 'GET', `${base}/subscription`, { cookie: admCookie });
    expect(g.body.subscription).toMatchObject({ listHtCentimes: 479400, discountReason: 'Remise de lancement' });
    expect((g.body.payments as { discountReason: string }[])[0]!.discountReason).toBe('Remise de lancement');
  });

  it("« Corriger la date payé jusqu'au » over HTTP: admin only; a test company takes no payment", async () => {
    const co = await seedCompany(t, 'Correction HTTP');
    const base = `/admin/v1/companies/${co.companyId}`;
    await sql(`UPDATE companies SET plan_state = 'active' WHERE id = $1`, [co.companyId]);
    const target = (await sql<{ d: string }>(`SELECT (app._casablanca_day(now()) + 20)::text AS d`))[0]!.d;
    // 1393: no payment yet (an account active by hand): refused, nothing written
    const none = await post(A, admCookie, `${base}/paid-until`, { clientEventId: cid(), reason: REASON, paidUntil: target });
    expect([none.status, none.body.code]).toEqual([409, 'no_payment_yet']);
    await sql(`UPDATE companies SET paid_until = app._casablanca_day(now()) + 5, grace_until = app._casablanca_day(now()) + 15 WHERE id = $1`, [co.companyId]);
    for (const cookie of [lectCookie, explCookie]) {
      expect((await post(A, cookie, `${base}/paid-until`, { clientEventId: cid(), reason: REASON, paidUntil: target })).status).toBe(403);
    }
    const r = await post(A, admCookie, `${base}/paid-until`, { clientEventId: cid(), reason: REASON, paidUntil: target });
    expect(r.body.data).toMatchObject({ paidUntil: target });
    expect((await post(A, admCookie, `${base}/paid-until`, { clientEventId: cid(), reason: REASON, paidUntil: 'nope' })).status).toBe(400);
    // a test company
    const t2 = await seedCompany(t, 'Copie HTTP');
    await post(A, admCookie, `/admin/v1/companies/${t2.companyId}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'atelier', period: 'semiannual' });
    await sql(`INSERT INTO app.test_companies (company_id) VALUES ($1)`, [t2.companyId]);
    const p = await post(A, admCookie, `/admin/v1/companies/${t2.companyId}/payment`, { clientEventId: cid(), reason: REASON, receivedOn: await today(), amountTtcCentimes: 215280, reference: null });
    expect([p.status, p.body.code]).toEqual([409, 'test_company']);
  });
});

describe('the customer API: a paying company follows the same read-only / blocked rules as a trial', () => {
  it('paid, grace, read-only, blocked: the write gate and plan.status; the owner sees the subscription, others do not', async () => {
    const co = await seedCompany(t, 'Clients Payants');
    const base = `/admin/v1/companies/${co.companyId}`;
    const day = await today();
    await post(A, admCookie, `${base}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'atelier', period: 'semiannual' });
    // before any payment: still on the trial, the owner already sees what to pay
    const pending = await op('plan.status', tok(co, 'owner'));
    expect(pending.body.data).toMatchObject({ state: 'trial', access: 'full', subscription: { phase: 'pending', planTier: 'atelier', period: 'semiannual', amountHtCentimes: 179400, setupHtCentimes: 0, amountTtcCentimes: 215280, paidUntil: null } });
    const paid = await post(A, admCookie, `${base}/payment`, { clientEventId: cid(), reason: REASON, receivedOn: day, amountTtcCentimes: 215280, reference: null });
    expect(paid.status).toBe(200);
    const k = tok(co, 'owner');
    const s = await op('plan.status', k);
    expect(s.body.data).toMatchObject({ state: 'active', access: 'full', tier: 'atelier', subscription: { phase: 'paid', paidUntil: (paid.body.data as { paidUntil: string }).paidUntil } });
    // an employee sees the access and nothing about money
    const other = await op('plan.status', tok(co, 'worker'));
    expect(other.body.data).toMatchObject({ state: 'active', access: 'full' });
    expect((other.body.data as { subscription?: unknown }).subscription).toBeUndefined();

    const days: [string, number, number, number, string | null][] = [
      // label, paid_until offset, grace_until offset (from today), expected write status, refusal code
      ['last paid day', 0, 10, 200, null],
      ['grace day 10', -10, 0, 200, null],
      ['grace over: read-only', -11, -1, 403, 'account_read_only'],
      ['read-only last day', -40, -30, 403, 'account_read_only'],
      ['blocked', -41, -31, 403, 'account_blocked'],
    ];
    for (const [label, pu, gr, status, code] of days) {
      await sql(`UPDATE companies SET paid_until = app._casablanca_day(now()) + $2::int, grace_until = app._casablanca_day(now()) + $3::int WHERE id = $1`, [co.companyId, pu, gr]);
      const w = await op('company.set_lock_confirmed_orders', k, { on: false });
      expect(w.status, label).toBe(status);
      if (code) expect(w.body.code, label).toBe(code);
      // the plan status reads in all cases
      const st = await op('plan.status', k);
      if (code === 'account_blocked') expect(st.status).toBe(200);
      expect((st.body.data as { access: string }).access, label).toBe(status === 200 ? 'full' : code === 'account_blocked' ? 'blocked' : 'read_only');
    }
    // an upload by a read-only company is refused, as for a trial
    await sql(`UPDATE companies SET paid_until = app._casablanca_day(now()) - 15, grace_until = app._casablanca_day(now()) - 5 WHERE id = $1`, [co.companyId]);
    expect(await op('company.set_lock_confirmed_orders', k, { on: true })).toMatchObject({ status: 403, body: { code: 'account_read_only' } });
    // paying again brings the full access back
    await post(A, admCookie, `${base}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'atelier', period: 'semiannual' });
    await post(A, admCookie, `${base}/payment`, { clientEventId: cid(), reason: REASON, receivedOn: day, amountTtcCentimes: 215280, reference: 'VIR RETARD 1' });
    expect((await op('company.set_lock_confirmed_orders', k, { on: false })).status).toBe(200);
  });

  it('a company with no subscription dates (active by hand) stays full for ever: the pilots are not cut', async () => {
    const co = await seedCompany(t, 'Pilote libre');
    await sql(`UPDATE companies SET plan_state = 'active', trial_ends_on = app._casablanca_day(now()) - 400 WHERE id = $1`, [co.companyId]);
    const s = await op('plan.status', tok(co, 'owner'));
    expect(s.body.data).toMatchObject({ state: 'active', access: 'full' });
    expect((s.body.data as { subscription?: unknown }).subscription).toBeUndefined();
    expect((await op('company.set_lock_confirmed_orders', tok(co, 'owner'), { on: false })).status).toBe(200);
  });
});
