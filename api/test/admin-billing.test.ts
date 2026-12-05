// 1390 / 1391 (paid subscriptions) through HTTP: the admin routes (plan choice, « Paiement reçu », grace, the RISMA invoice PDF)
// with their roles, and what the customer API does with a paying company (access timeline, plan.status for the owner).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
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
let B: AdminApp; // an admin program with RISMA's identifiers configured
let adm: Staff;
let admB: Staff;
let expl: Staff;
let lect: Staff;
let admCookie = '';
let explCookie = '';
let lectCookie = '';
let admCookieB = '';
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
  pool = poolFor(t);
  A = await adminApp(pool);
  B = await adminApp(pool, { risma: loadRismaIdentity({ RISMA_RC: '123456', RISMA_ICE: '003456789000012', RISMA_IF: '54321098' }) });
  adm = await newStaff(t, 'bill_adm', 'admin', { temporary: false });
  admB = await newStaff(t, 'bill_adm_b', 'admin', { temporary: false });
  expl = await newStaff(t, 'bill_expl', 'exploitation', { temporary: false });
  lect = await newStaff(t, 'bill_lect', 'lecture', { temporary: false });
  admCookie = await login(A.app, t, adm);
  explCookie = await login(A.app, t, expl);
  lectCookie = await login(A.app, t, lect);
  admCookieB = await login(B.app, t, admB);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await A.app.close();
  await B.app.close();
  await pool.end();
  await t.db.close();
});

const post = (a: AdminApp, cookie: string, path: string, body: object) => adminCall(a.app, 'POST', path, { cookie, body });

describe('admin routes: roles, flow, errors', () => {
  it('lecture and exploitation cannot record a choice, a payment or a grace, nor print an invoice; they may read', async () => {
    const co = await seedCompany(t, 'Droits HTTP');
    for (const cookie of [lectCookie, explCookie]) {
      for (const [path, body] of [
        ['plan-choice', { tier: 'atelier', period: 'monthly' }],
        ['payment', { receivedOn: await today(), amountTtcCentimes: 29880, reference: null }],
        ['grace', { days: 5 }],
      ] as const) {
        const r = await post(A, cookie, `/admin/v1/companies/${co.companyId}/${path}`, { ...body, clientEventId: cid(), reason: REASON });
        expect([r.status, r.body.code], path).toEqual([403, 'forbidden_role']);
      }
      const inv = await post(A, cookie, `/admin/v1/companies/${co.companyId}/payments/${cid()}/invoice`, {});
      expect([inv.status, inv.body.code]).toEqual([403, 'forbidden_role']);
      const g = await adminCall(A.app, 'GET', `/admin/v1/companies/${co.companyId}/subscription`, { cookie });
      expect(g.status).toBe(200);
      expect(g.body).toMatchObject({ phase: 'none', subscription: null, payments: [], invoiceIdentityComplete: false });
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
    expect(choice.body.data).toMatchObject({ amountHtCentimes: 499000, vatCentimes: 99800, amountTtcCentimes: 598800 });
    const ref = String((choice.body.data as { paymentRef: string }).paymentRef);
    expect(ref).toMatch(/^MOS-[0-9a-f]{4}-\d{4}$/);

    const wrong = await post(A, admCookie, `${base}/payment`, { clientEventId: cid(), reason: REASON, receivedOn: day, amountTtcCentimes: 499000, reference: null });
    expect([wrong.status, wrong.body.code]).toEqual([409, 'amount_mismatch']);
    const badRef = await post(A, admCookie, `${base}/payment`, { clientEventId: cid(), reason: REASON, receivedOn: day, amountTtcCentimes: 598800, reference: '!!' });
    expect([badRef.status, badRef.body.code]).toEqual([400, 'invalid_input']);
    const shortReason = await post(A, admCookie, `${base}/payment`, { clientEventId: cid(), reason: 'ok', receivedOn: day, amountTtcCentimes: 598800, reference: null });
    expect(shortReason.status).toBe(400);

    const ev = cid();
    const body = { clientEventId: ev, reason: REASON, receivedOn: day, amountTtcCentimes: 598800, reference: null };
    const paid = await post(A, admCookie, `${base}/payment`, body);
    expect(paid.status).toBe(200);
    expect(paid.body.data).toMatchObject({ planTier: 'pro', period: 'yearly', htCentimes: 499000, vatCentimes: 99800, ttcCentimes: 598800, reference: ref });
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
    const nothing = await post(A, admCookie, `${base}/payment`, { clientEventId: cid(), reason: REASON, receivedOn: day, amountTtcCentimes: 29880, reference: null });
    expect([nothing.status, nothing.body.code]).toEqual([409, 'no_plan_choice']);
    const unknown = await post(A, admCookie, `/admin/v1/companies/${cid()}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'atelier', period: 'monthly' });
    expect([unknown.status, unknown.body.code]).toEqual([404, 'not_found']);
    const notUuid = await post(A, admCookie, `/admin/v1/companies/zzz/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'atelier', period: 'monthly' });
    expect(notUuid.status).toBe(404);
    await sql(`UPDATE companies SET plan_state = 'locked' WHERE id = $1`, [co.companyId]);
    const locked = await post(A, admCookie, `${base}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'atelier', period: 'monthly' });
    expect([locked.status, locked.body.code]).toEqual([409, 'company_locked']);
    const badBody = await post(A, admCookie, `${base}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'gold', period: 'monthly' });
    expect(badBody.status).toBe(400);
  });
});

describe('the RISMA invoice PDF', () => {
  async function paidCompany(name: string, a: AdminApp, cookie: string) {
    const co = await seedCompany(t, name);
    await sql(`INSERT INTO company_legal_details (company_id, legal_name, legal_form, ice, address, city) VALUES ($1, $2, 'SARL', '001122334000055', '5 rue Atlas', 'Rabat')`, [co.companyId, `${name} SARL`]);
    const base = `/admin/v1/companies/${co.companyId}`;
    await post(a, cookie, `${base}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'atelier', period: 'quarterly' });
    const paid = await post(a, cookie, `${base}/payment`, { clientEventId: cid(), reason: REASON, receivedOn: await today(), amountTtcCentimes: 89640, reference: null });
    return { co, base, paid: paid.body.data as { paymentId: string; invoiceNumber: string } };
  }

  it('is a PDF with the totals to the centime, the client identity, and « en cours d’immatriculation » for the missing RISMA numbers', async () => {
    const { base, paid } = await paidCompany('Facture Un', A, admCookie);
    const res = await A.app.inject({ method: 'POST', url: `${base}/payments/${paid.paymentId}/invoice`, headers: { host: 'admin.test.ma', origin: 'https://admin.test.ma', 'x-mosaid-admin': '1', 'sec-fetch-site': 'same-origin', cookie: admCookie, 'content-type': 'application/json' }, payload: {} });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(String(res.headers['content-disposition'])).toContain(`${paid.invoiceNumber}.pdf`);
    expect(res.rawPayload.subarray(0, 4).toString('latin1')).toBe('%PDF');
    const text = pdfTextLayer(res.rawPayload);
    for (const needle of [
      `Facture ${paid.invoiceNumber}`,
      'RISMA Technologies',
      "ICE : en cours d'immatriculation",
      "IF : en cours d'immatriculation",
      "RC : en cours d'immatriculation",
      'Facture Un SARL',
      '001122334000055',
      'Abonnement Mosaid Atelier, trimestriel',
      '747,00 DH', // HT
      '149,40 DH', // TVA 20 %
      '896,40 DH', // TTC
      'Total TTC',
    ]) {
      expect(text.includes(needle), needle).toBe(true);
    }
    // no number was made up
    expect(text.includes('003456789000012')).toBe(false);
    // another company's invoice id, or a malformed one, is a clean refusal
    const other = await seedCompany(t, 'Facture Deux');
    const wrong = await post(A, admCookie, `/admin/v1/companies/${other.companyId}/payments/${paid.paymentId}/invoice`, {});
    expect([wrong.status, wrong.body.code]).toEqual([404, 'not_found']);
    expect((await post(A, admCookie, `${base}/payments/not-a-uuid/invoice`, {})).status).toBe(404);
  });

  it('prints the real identifiers once they are configured, and says the identity is complete', async () => {
    const { co, base, paid } = await paidCompany('Facture Trois', B, admCookieB);
    const res = await B.app.inject({ method: 'POST', url: `${base}/payments/${paid.paymentId}/invoice`, headers: { host: 'admin.test.ma', origin: 'https://admin.test.ma', 'x-mosaid-admin': '1', 'sec-fetch-site': 'same-origin', cookie: admCookieB, 'content-type': 'application/json' }, payload: {} });
    const text = pdfTextLayer(res.rawPayload);
    expect(text.includes('ICE : 003456789000012')).toBe(true);
    expect(text.includes('IF : 54321098')).toBe(true);
    expect(text.includes('RC : 123456 Casablanca')).toBe(true);
    expect(text.includes("en cours d'immatriculation")).toBe(false);
    const g = await adminCall(B.app, 'GET', `/admin/v1/companies/${co.companyId}/subscription`, { cookie: admCookieB });
    expect(g.body.invoiceIdentityComplete).toBe(true);
  });

  it('the same payment gives the same bytes every time', async () => {
    const { base, paid } = await paidCompany('Facture Quatre', A, admCookie);
    const get = async () =>
      (await A.app.inject({ method: 'POST', url: `${base}/payments/${paid.paymentId}/invoice`, headers: { host: 'admin.test.ma', origin: 'https://admin.test.ma', 'x-mosaid-admin': '1', 'sec-fetch-site': 'same-origin', cookie: admCookie, 'content-type': 'application/json' }, payload: {} })).rawPayload;
    expect((await get()).equals(await get())).toBe(true);
  });
});

describe('the customer API: a paying company follows the same read-only / blocked rules as a trial', () => {
  it('paid, grace, read-only, blocked: the write gate and plan.status; the owner sees the subscription, others do not', async () => {
    const co = await seedCompany(t, 'Clients Payants');
    const base = `/admin/v1/companies/${co.companyId}`;
    const day = await today();
    await post(A, admCookie, `${base}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'atelier', period: 'quarterly' });
    // before any payment: still on the trial, the owner already sees what to pay
    const pending = await op('plan.status', tok(co, 'owner'));
    expect(pending.body.data).toMatchObject({ state: 'trial', access: 'full', subscription: { phase: 'pending', planTier: 'atelier', period: 'quarterly', amountHtCentimes: 74700, amountTtcCentimes: 89640, paidUntil: null } });
    const paid = await post(A, admCookie, `${base}/payment`, { clientEventId: cid(), reason: REASON, receivedOn: day, amountTtcCentimes: 89640, reference: null });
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
    await post(A, admCookie, `${base}/plan-choice`, { clientEventId: cid(), reason: REASON, tier: 'atelier', period: 'quarterly' });
    await post(A, admCookie, `${base}/payment`, { clientEventId: cid(), reason: REASON, receivedOn: day, amountTtcCentimes: 89640, reference: 'VIR RETARD 1' });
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
