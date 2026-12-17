// Tenants and billing operations (1492) through HTTP: directory search / filters / sort / paging, the command-palette
// search, renewals, one company overview, executive KPIs and the one-click transfer activation (roles, replay, journal,
// atomicity). The routes are added to the admin server before it is ready (server.ts registers them once merged).
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { loadRismaIdentity } from '../src/admin/risma.js';
import { buildAdminServer } from '../src/admin/server.js';
import type { DbPool } from '../src/db.js';
import { adminTestConfig, call, fastHasher, login, newStaff, type Staff } from './admin-helpers.js';
import { poolFor } from './helpers.js';

const NOTE = 'virement reçu sur le compte de RISMA';
const RISMA = loadRismaIdentity({ RISMA_RC: '123456', RISMA_ICE: '003456789000012', RISMA_IF: '54321098', RISMA_PATENTE: '12345678', RISMA_CNSS: '7654321' });

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildAdminServer>;
let noRisma: ReturnType<typeof buildAdminServer>;
let adm: Staff;
let expl: Staff;
let lect: Staff;
let admCookie = '';
let explCookie = '';
let lectCookie = '';
let admCookieNoRisma = '';

const sql = <R extends object = Record<string, unknown>>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<R>(text, params));
const today = async () => (await sql<{ d: string }>(`SELECT app._casablanca_day(now())::text AS d`))[0]!.d;
const plusDays = async (n: number) => (await sql<{ d: string }>(`SELECT (app._casablanca_day(now()) + $1::int)::text AS d`, [n]))[0]!.d;
const cid = () => randomUUID();
const get = (cookie: string | undefined, url: string) => call(app, 'GET', url, cookie ? { cookie } : {});
const post = (cookie: string, url: string, body: object, a = app) => call(a, 'POST', url, { cookie, body });

function server(withRisma: boolean) {
  const s = buildAdminServer({
    db: pool,
    config: adminTestConfig(withRisma ? { risma: RISMA } : {}),
    hasher: fastHasher(),
    logStream: new Writable({ write: (_c, _e, cb) => cb() }),
  });
  return s;
}

async function company(name: string, o: { city?: string; ice?: string; sector?: string; email?: string } = {}) {
  const co = await seedCompany(t, name);
  if (o.city || o.ice) {
    await sql(`INSERT INTO company_legal_details (company_id, legal_name, ice, city) VALUES ($1, $2, $3, $4)`, [co.companyId, name, o.ice ?? null, o.city ?? null]);
  }
  if (o.sector) await sql(`INSERT INTO company_sectors (company_id, sector) VALUES ($1, $2)`, [co.companyId, o.sector]);
  if (o.email) {
    await sql(`INSERT INTO auth.credentials (user_id, email) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET email = excluded.email`, [co.userIds.owner, o.email]);
  }
  return co;
}

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  app = server(true);
  noRisma = server(false);
  await app.ready();
  await noRisma.ready();
  adm = await newStaff(t, 'ten_adm', 'admin', { temporary: false });
  expl = await newStaff(t, 'ten_expl', 'exploitation', { temporary: false });
  lect = await newStaff(t, 'ten_lect', 'lecture', { temporary: false });
  admCookie = await login(app, t, adm);
  explCookie = await login(app, t, expl);
  lectCookie = await login(app, t, lect);
  admCookieNoRisma = await login(noRisma, t, await newStaff(t, 'ten_adm2', 'admin', { temporary: false }));
});

afterAll(async () => {
  await app.close();
  await noRisma.close();
  await pool.end();
  await t.db.close();
});

describe('tenants: auth walls', () => {
  it('no cookie -> 401; a bad query -> 400; an unknown id -> 404', async () => {
    for (const u of ['/admin/v1/tenants', '/admin/v1/tenants/filters', '/admin/v1/tenants/search?q=a', '/admin/v1/renewals', '/admin/v1/executive']) {
      const r = await get(undefined, u);
      expect([r.status, r.body.code], u).toEqual([401, 'no_session']);
    }
    expect((await get(lectCookie, '/admin/v1/tenants?status=nope')).status).toBe(400);
    expect((await get(lectCookie, '/admin/v1/tenants?sort=password')).status).toBe(400);
    expect((await get(lectCookie, '/admin/v1/tenants?plan=gold')).status).toBe(400);
    expect((await get(lectCookie, '/admin/v1/renewals?days=0')).status).toBe(400);
    expect((await get(lectCookie, `/admin/v1/tenants/${cid()}/overview`)).status).toBe(404);
    expect((await get(lectCookie, '/admin/v1/tenants/zzz/overview')).status).toBe(404);
  });

  it('lecture and exploitation read, but cannot activate; admin only', async () => {
    const co = await company('Droits tenants');
    const body = { clientEventId: cid(), tier: 'atelier', period: 'semiannual', receivedOn: await today() };
    for (const cookie of [lectCookie, explCookie]) {
      const r = await post(cookie, `/admin/v1/tenants/${co.companyId}/activate-virement`, body);
      expect([r.status, r.body.code]).toEqual([403, 'forbidden_role']);
      expect((await get(cookie, '/admin/v1/tenants')).status).toBe(200);
      expect((await get(cookie, '/admin/v1/executive')).status).toBe(200);
    }
    const none = await call(app, 'POST', `/admin/v1/tenants/${co.companyId}/activate-virement`, { body });
    expect(none.status).toBe(401);
  });
});

describe('tenants: directory', () => {
  it('searches name, ICE, owner e-mail and city; never returns the full e-mail or the ICE', async () => {
    const a = await company('Zellige Dir', { city: 'Fès', ice: '001234567000089', email: 'karim.zellige@example.ma' });
    const hit = async (q: string) => ((await get(lectCookie, `/admin/v1/tenants?search=${encodeURIComponent(q)}`)).body.rows as { id: string }[]).map((r) => r.id);
    expect(await hit('zellige dir')).toEqual([a.companyId]);
    expect(await hit('001 234 567 000 089')).toEqual([a.companyId]);
    expect(await hit('KARIM.Zellige@example.ma')).toEqual([a.companyId]);
    // an ICE or an e-mail is found by its full value only, never by a fragment
    expect(await hit('0012345')).toEqual([]);
    expect(await hit('karim.zellige@')).toEqual([]);
    expect(await hit('karim.zellige')).toEqual([]);
    expect(await hit('fès')).toContain(a.companyId);
    expect(await hit('introuvable-xyz')).toEqual([]);
    const r = await get(lectCookie, '/admin/v1/tenants?search=zellige');
    expect(r.raw).not.toContain('karim.zellige@example.ma');
    expect(r.raw).not.toContain('001234567000089');
    expect(r.body.rows).toMatchObject([{ id: a.companyId, hasIce: true, city: 'Fès', ownerEmailMasked: 'k***@example.ma', status: 'trial' }]);
    // wildcard characters are plain text
    expect(await hit('%')).toEqual([]);
  });

  it('filters by plan, status, sector, city; sorts; pages', async () => {
    const x = await company('Filtre Alpha', { city: 'Tanger', sector: 'btp' });
    const y = await company('Filtre Beta', { city: 'Tanger', sector: 'negoce' });
    await sql(`UPDATE companies SET plan_tier = 'atelier' WHERE id = $1`, [y.companyId]);
    await sql(`UPDATE companies SET plan_state = 'locked' WHERE id = $1`, [x.companyId]);
    const ids = async (qs: string) => ((await get(lectCookie, `/admin/v1/tenants?${qs}`)).body.rows as { id: string }[]).map((r) => r.id);
    expect(await ids('search=Filtre&city=tanger&sort=name&dir=asc')).toEqual([x.companyId, y.companyId]);
    expect(await ids('search=Filtre&sort=name&dir=desc')).toEqual([y.companyId, x.companyId]);
    expect(await ids('search=Filtre&plan=atelier')).toEqual([y.companyId]);
    expect(await ids('search=Filtre&status=suspended')).toEqual([x.companyId]);
    expect(await ids('search=Filtre&status=trial')).toEqual([y.companyId]);
    expect(await ids('search=Filtre&sector=btp')).toEqual([x.companyId]);
    expect(await ids('search=Filtre&city=Casablanca')).toEqual([]);
    const page2 = await get(lectCookie, '/admin/v1/tenants?search=Filtre&page=2');
    expect(page2.body).toMatchObject({ rows: [] });
    const f = await get(lectCookie, '/admin/v1/tenants/filters');
    expect((f.body.cities as string[]).filter((c) => c === 'Tanger')).toEqual(['Tanger']);
  });

  it('dormant = no login for 30 days; expired = trial over', async () => {
    const old = await company('Dormant Vieux');
    await sql(`UPDATE companies SET created_at = now() - interval '90 days', trial_ends_on = app._casablanca_day(now()) - 60 WHERE id = $1`, [old.companyId]);
    const fresh = await company('Dormant Neuf');
    const ids = async (qs: string) => ((await get(lectCookie, `/admin/v1/tenants?${qs}`)).body.rows as { id: string; dormant: boolean }[]).map((r) => r.id);
    expect(await ids('search=Dormant&status=dormant')).toEqual([old.companyId]);
    expect(await ids('search=Dormant&status=expired')).toEqual([old.companyId]);
    expect(await ids('search=Dormant&status=trial')).toEqual([fresh.companyId]);
  });
});

describe('tenants: command palette search, overview, renewals', () => {
  it('returns at most 8, name first, with what matched', async () => {
    for (let i = 0; i < 10; i++) await company(`Palette ${i}`);
    const r = await get(lectCookie, '/admin/v1/tenants/search?q=palette');
    expect((r.body.rows as unknown[]).length).toBe(8);
    expect((r.body.rows as { matched: string }[]).every((x) => x.matched === 'name')).toBe(true);
    expect((await get(lectCookie, '/admin/v1/tenants/search?q=')).body.rows).toEqual([]);
    const byEmail = await company('Palette Mail', { email: 'unique.palette.mail@example.ma' });
    const m = await get(lectCookie, '/admin/v1/tenants/search?q=unique.palette.mail%40example.ma');
    expect(m.body.rows).toMatchObject([{ id: byEmail.companyId, matched: 'email' }]);
  });

  it('overview: profile, seats, modules, price grid', async () => {
    const co = await company('Overview Co', { city: 'Rabat', ice: '001', sector: 'btp' });
    const r = await get(lectCookie, `/admin/v1/tenants/${co.companyId}/overview`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      id: co.companyId,
      status: 'trial',
      city: 'Rabat',
      hasIce: true,
      seats: { maxLogins: null, activeUsers: expect.any(Number) },
      modules: { sectors: ['btp'] },
      subscription: null,
      payments: [],
    });
    expect((r.body.priceGrid as unknown[]).length).toBe(3);
    expect((r.body.seats as { byRole: unknown[] }).byRole.length).toBeGreaterThan(0);
  });

  it('renewals: overdue and next 14 days, oldest first; later ones and suspended ones left out', async () => {
    const late = await company('Renouv Retard');
    const soon = await company('Renouv Bientot');
    const far = await company('Renouv Loin');
    const locked = await company('Renouv Suspendu');
    const set = (id: string, d: number, state = 'active') =>
      sql(`UPDATE companies SET plan_state = $3, paid_until = app._casablanca_day(now()) + $2::int, grace_until = app._casablanca_day(now()) + $2::int + 10 WHERE id = $1`, [id, d, state]);
    await set(late.companyId, -5);
    await set(soon.companyId, 7);
    await set(far.companyId, 40);
    await set(locked.companyId, 3, 'locked');
    const r = await get(lectCookie, '/admin/v1/renewals?days=14');
    const mine = (r.body.rows as { companyId: string; name: string; daysLeft: number }[]).filter((x) => x.name.startsWith('Renouv'));
    expect(mine.map((x) => [x.name, x.daysLeft])).toEqual([
      ['Renouv Retard', -5],
      ['Renouv Bientot', 7],
    ]);
  });

  it('review C of #646: a legacy monthly row in the renewals list and the drawer states the quarter and the year of its tier, never the monthly amount', async () => {
    const co = await company('Renouv Mensuel');
    await t.asAdmin(async (q) => {
      await q(`SET LOCAL session_replication_role = replica`);
      await q(`UPDATE companies SET plan_state = 'active', paid_until = app._casablanca_day(now()) + 5, grace_until = app._casablanca_day(now()) + 15 WHERE id = $1`, [co.companyId]);
      await q(`INSERT INTO app.company_subscriptions (company_id, plan_tier, period, amount_ht_centimes, list_ht_centimes, payment_ref, status)
               VALUES ($1::uuid, 'atelier', 'monthly', 29900, 29900, $2, 'active')`, [co.companyId, `MOS-${co.companyId.replaceAll('-', '').slice(0, 4)}-2612`]);
      await q(`INSERT INTO app.subscription_payments (company_id, recorded_by, received_on, reference, plan_tier, plan_label, period, period_start, period_end,
                 list_ht_centimes, ht_centimes, vat_bp, vat_centimes, ttc_centimes, invoice_number, invoice_date, buyer, seller)
               VALUES ($1, gen_random_uuid(), app._casablanca_day(now()) - 25, 'VIR MENSUEL', 'atelier', 'Atelier', 'monthly', app._casablanca_day(now()) - 25,
                 app._casablanca_day(now()) + 5, 29900, 29900, 2000, 5980, 35880, 'FAC-1994-0001', app._casablanca_day(now()) - 25, '{}'::jsonb, '{}'::jsonb)`, [co.companyId]);
    });
    const r = await get(lectCookie, '/admin/v1/renewals?days=14');
    const row = (r.body.rows as Record<string, unknown>[]).find((x) => x.companyId === co.companyId);
    expect(row).toMatchObject({ period: 'monthly', monthlyClosed: true, amountTtcCentimes: 215280, yearlyTtcCentimes: 358800 });
    const o = await get(lectCookie, `/admin/v1/tenants/${co.companyId}/overview`);
    expect(o.status).toBe(200);
    expect((o.body as { subscription: Record<string, unknown> }).subscription).toMatchObject({
      period: 'monthly',
      monthlyClosed: true,
      nextOptions: [
        { period: 'semiannual', amountHtCentimes: 179400, setupHtCentimes: 0, vatCentimes: 35880, amountTtcCentimes: 215280 },
        { period: 'yearly', amountHtCentimes: 299000, setupHtCentimes: 0, vatCentimes: 59800, amountTtcCentimes: 358800 },
      ],
    });
  });

  it('1519: the overview of a subscribed tenant keeps the shape older API versions parse; the activation form reads its references apart', async () => {
    const ref = (co: string, back: number) =>
      sql<{ r: string }>(`SELECT app._subscription_ref($1, to_char(app._casablanca_day(now()) - make_interval(months => $2::int), 'YYMM')) AS r`, [co, back]).then((x) => x[0]!.r);
    // a legacy monthly trial chosen last month, and a full-price semiannual choice
    const legacy = await company('Activation Ref Mensuel');
    const semiannual = await company('Activation Ref Semestre');
    const bare = await company('Activation Ref Sans Choix');
    const legacyOld = await ref(legacy.companyId, 1);
    const semiannualOld = await ref(semiannual.companyId, 1);
    await t.asAdmin(async (q) => {
      await q(`SET LOCAL session_replication_role = replica`);
      await q(`INSERT INTO app.company_subscriptions (company_id, plan_tier, period, amount_ht_centimes, list_ht_centimes, payment_ref, status)
               VALUES ($1::uuid, 'atelier', 'monthly', 29900, 29900, $2, 'pending')`, [legacy.companyId, legacyOld]);
      await q(`INSERT INTO app.company_subscriptions (company_id, plan_tier, period, amount_ht_centimes, list_ht_centimes, discount_reason, payment_ref, status)
               VALUES ($1::uuid, 'pro', 'semiannual', 120000, 479400, 'Remise de lancement', $2, 'pending')`, [semiannual.companyId, semiannualOld]);
    });
    // the overview: 200 for a subscribed tenant (no key beyond 1518's), the legacy row with the next reference
    const o = await get(lectCookie, `/admin/v1/tenants/${legacy.companyId}/overview`);
    expect(o.status).toBe(200);
    const sub = (o.body as { subscription: Record<string, unknown> }).subscription;
    expect(sub.paymentRef).toBe(await ref(legacy.companyId, 0));
    expect(Object.keys(sub)).not.toContain('nextPaymentRef');
    expect((await get(lectCookie, `/admin/v1/tenants/${semiannual.companyId}/overview`)).status).toBe(200);
    // the new read
    const a = await get(lectCookie, `/admin/v1/tenants/${legacy.companyId}/activation-ref`);
    expect(a.status).toBe(200);
    expect(a.body).toEqual({
      companyId: legacy.companyId, planTier: 'atelier', period: 'monthly', paymentRef: await ref(legacy.companyId, 0), nextPaymentRef: await ref(legacy.companyId, 0),
      amountHtCentimes: 29900, listHtCentimes: 29900, discountReason: null,
    });
    expect((await get(lectCookie, `/admin/v1/tenants/${semiannual.companyId}/activation-ref`)).body).toEqual({
      companyId: semiannual.companyId, planTier: 'pro', period: 'semiannual', paymentRef: await ref(semiannual.companyId, 1), nextPaymentRef: await ref(semiannual.companyId, 0),
      amountHtCentimes: 120000, listHtCentimes: 479400, discountReason: 'Remise de lancement',
    });
    expect((await get(lectCookie, `/admin/v1/tenants/${bare.companyId}/activation-ref`)).body).toEqual({
      companyId: bare.companyId, planTier: null, period: null, paymentRef: null, nextPaymentRef: await ref(bare.companyId, 0),
      amountHtCentimes: null, listHtCentimes: null, discountReason: null,
    });
    expect((await get(undefined, `/admin/v1/tenants/${legacy.companyId}/activation-ref`)).status).toBe(401);
    expect((await get(lectCookie, `/admin/v1/tenants/${cid()}/activation-ref`)).status).toBe(404);
    expect((await get(lectCookie, '/admin/v1/tenants/zzz/activation-ref')).status).toBe(404);
  });
});

describe('tenants: executive KPIs', () => {
  it('counts MRR, payers, trials and the previous period', async () => {
    const a = await company('Kpi Payeur');
    const before0 = (await get(lectCookie, '/admin/v1/executive')).body as { paying: { value: number }; trials: { value: number } };
    // a trial that has not ended: the payment is recorded but its period starts at the end of the trial, so it is not paying yet
    const early = await company('Kpi Essai Paye');
    expect((await post(admCookie, `/admin/v1/tenants/${early.companyId}/activate-virement`, { clientEventId: cid(), tier: 'atelier', period: 'semiannual', receivedOn: await today() })).status).toBe(200);
    expect(((await get(lectCookie, '/admin/v1/executive')).body as { paying: { value: number } }).paying.value).toBe(before0.paying.value);
    await sql(`UPDATE companies SET trial_ends_on = app._casablanca_day(now()) - 1 WHERE id = $1`, [a.companyId]);
    const choice = await post(admCookie, `/admin/v1/tenants/${a.companyId}/activate-virement`, { clientEventId: cid(), tier: 'atelier', period: 'semiannual', receivedOn: await today() });
    expect(choice.status).toBe(200);
    const before = await get(lectCookie, '/admin/v1/executive');
    expect(before.status).toBe(200);
    const k = before.body as { mrr: { value: number; previous: number }; paying: { value: number; previous: number }; trials: { value: number }; asOf: string };
    // 89 700 centimes HT a quarter = 29 900 a month
    expect(k.mrr.value).toBeGreaterThanOrEqual(29900);
    expect(k.paying.value).toBeGreaterThanOrEqual(1);
    expect(k.paying.value).toBe(before0.paying.value + 1);
    expect(k.paying.previous).toBeLessThan(k.paying.value);
    expect(k.trials.value).toBeGreaterThan(0);
    // the grace counts as paying: paid-until 5 days ago is inside the 10 days of grace, 15 days ago is not
    await sql(`UPDATE companies SET paid_until = app._casablanca_day(now()) - 5, grace_until = app._casablanca_day(now()) + 5 WHERE id = $1`, [a.companyId]);
    expect(((await get(lectCookie, '/admin/v1/executive')).body as { paying: { value: number } }).paying.value).toBe(k.paying.value);
    await sql(`UPDATE companies SET paid_until = app._casablanca_day(now()) - 15, grace_until = app._casablanca_day(now()) - 5 WHERE id = $1`, [a.companyId]);
    expect(((await get(lectCookie, '/admin/v1/executive')).body as { paying: { value: number } }).paying.value).toBe(k.paying.value - 1);
    expect(k.asOf).toBe(await today());
  });
});

describe('tenants: activate by transfer', () => {
  it('one dialog: plan + payment + renewal date, one journal entry per step, replay answers the first time', async () => {
    const co = await company('Activ Un');
    const day = await today();
    const url = `/admin/v1/tenants/${co.companyId}/activate-virement`;
    const ev = cid();
    const body = { clientEventId: ev, tier: 'pro', period: 'yearly', receivedOn: day, reference: 'VIR 2026/12', note: NOTE };
    const r = await post(admCookie, url, body);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ planTier: 'pro', period: 'yearly', ttcCentimes: 958800, reference: 'VIR 2026/12' });
    const again = await post(admCookie, url, body);
    expect(again.body).toEqual(r.body);
    const o = await get(lectCookie, `/admin/v1/tenants/${co.companyId}/overview`);
    expect(o.body).toMatchObject({ status: 'active', planTier: 'pro', paidUntil: (r.body.data as { paidUntil: string }).paidUntil });
    expect((o.body.payments as unknown[]).length).toBe(1);
    const journal = await sql<{ action: string; reason: string }>(`SELECT action, reason FROM staff.audit_log WHERE company_id = $1 ORDER BY id`, [co.companyId]);
    expect(journal.map((j) => j.action)).toEqual(expect.arrayContaining(['company.record_plan_choice', 'company.record_payment']));
    expect(journal.every((j) => j.reason.includes(NOTE))).toBe(true);
    // a second activation with the same plan keeps its price and extends right after the first period
    const second = await post(admCookie, url, { clientEventId: cid(), tier: 'pro', period: 'yearly', receivedOn: day, reference: 'VIR 2026/12 B' });
    expect(second.status).toBe(200);
    expect((second.body.data as { periodStart: string }).periodStart).toBe(await plusDaysOf((r.body.data as { paidUntil: string }).paidUntil, 1));
  });

  it('no date can be typed: a renewal date is refused, paid-until is the computed end', async () => {
    const co = await company('Activ Date');
    const url = `/admin/v1/tenants/${co.companyId}/activate-virement`;
    const refused = await post(admCookie, url, { clientEventId: cid(), tier: 'atelier', period: 'semiannual', receivedOn: await today(), paidUntil: await plusDays(400) });
    expect(refused.status).toBe(400);
    const r = await post(admCookie, url, { clientEventId: cid(), tier: 'atelier', period: 'semiannual', receivedOn: await today() });
    expect(r.status).toBe(200);
    const rows = await sql<{ paid_until: string; end: string }>(`SELECT c.paid_until::text, p.period_end::text AS end FROM companies c JOIN app.subscription_payments p ON p.company_id = c.id WHERE c.id = $1`, [co.companyId]);
    expect(rows[0]!.paid_until).toBe(rows[0]!.end);
  });

  it('is all or nothing: a wrong amount records no plan and no payment', async () => {
    const co = await company('Activ Atomique');
    const r = await post(admCookie, `/admin/v1/tenants/${co.companyId}/activate-virement`, {
      clientEventId: cid(),
      tier: 'atelier',
      period: 'semiannual',
      receivedOn: await today(),
      amountTtcCentimes: 100,
    });
    expect([r.status, r.body.code]).toEqual([409, 'amount_mismatch']);
    expect((await sql(`SELECT 1 FROM app.company_subscriptions WHERE company_id = $1`, [co.companyId])).length).toBe(0);
    expect((await sql(`SELECT 1 FROM app.subscription_payments WHERE company_id = $1`, [co.companyId])).length).toBe(0);
    expect((await sql(`SELECT 1 FROM staff.audit_log WHERE company_id = $1`, [co.companyId])).length).toBe(0);
  });

  it('errors: bad input, locked company, unknown company, no RISMA identity, same transfer twice', async () => {
    const co = await company('Activ Erreurs');
    const day = await today();
    const url = `/admin/v1/tenants/${co.companyId}/activate-virement`;
    const base = { tier: 'atelier', period: 'semiannual', receivedOn: day };
    expect((await post(admCookie, url, { ...base, clientEventId: cid(), period: 'monthly' })).status).toBe(400);
    expect((await post(admCookie, url, { ...base, clientEventId: cid(), period: 'quarterly' })).status).toBe(400);
    expect((await post(admCookie, url, { ...base, clientEventId: cid(), reference: '!!' })).status).toBe(400);
    expect((await post(admCookie, url, { ...base, clientEventId: cid(), extra: 1 })).status).toBe(400);
    expect((await post(admCookie, url, { ...base, clientEventId: cid(), paidUntil: '2000-01-01' })).status).toBe(400);
    const unknown = await post(admCookie, `/admin/v1/tenants/${cid()}/activate-virement`, { ...base, clientEventId: cid() });
    expect([unknown.status, unknown.body.code]).toEqual([404, 'not_found']);
    const noIdentity = await post(admCookieNoRisma, url, { ...base, clientEventId: cid() }, noRisma);
    expect([noIdentity.status, noIdentity.body.code]).toEqual([409, 'seller_identity_incomplete']);
    const ok = await post(admCookie, url, { ...base, clientEventId: cid(), reference: 'VIR 777' });
    expect(ok.status).toBe(200);
    const twice = await post(admCookie, url, { ...base, clientEventId: cid(), reference: 'VIR 777' });
    expect([twice.status, twice.body.code]).toEqual([409, 'duplicate_payment']);
    await sql(`UPDATE companies SET plan_state = 'locked' WHERE id = $1`, [co.companyId]);
    const locked = await post(admCookie, url, { ...base, clientEventId: cid(), reference: 'VIR 778' });
    expect([locked.status, locked.body.code]).toEqual([409, 'company_locked']);
  });
});

async function plusDaysOf(day: string, n: number): Promise<string> {
  return (await sql<{ d: string }>(`SELECT ($1::date + $2::int)::text AS d`, [day, n]))[0]!.d;
}
