// Staff PIN step-up and per-company module switches through HTTP (migration 1494).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { call, login, newStaff, type AdminApp, type Staff } from './admin-helpers.js';
import { grantPin, markPinTyped, PIN, secApp } from './admin-sec-helpers.js';
import { poolFor } from './helpers.js';

const REASON = 'demande du client par téléphone';
const PASSWORD_OF = (s: Staff) => s.password;

let t: TestDb;
let pool: DbPool;
let A: AdminApp;
let adm: Staff;
let expl: Staff;
let lect: Staff;
let admCookie = '';
let explCookie = '';
let lectCookie = '';
let co: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  A = await secApp(pool);
  adm = await newStaff(t, 'pf_adm', 'admin', { temporary: false });
  expl = await newStaff(t, 'pf_expl', 'exploitation', { temporary: false });
  lect = await newStaff(t, 'pf_lect', 'lecture', { temporary: false });
  admCookie = await login(A.app, t, adm);
  explCookie = await login(A.app, t, expl);
  lectCookie = await login(A.app, t, lect);
  co = await seedCompany(t, 'Atelier Modules');
});

afterAll(async () => {
  await A.app.close();
  await pool.end();
  await t.db.close();
});

const post = (url: string, cookie: string, body: object) => call(A.app, 'POST', url, { body, cookie });
const get = (url: string, cookie: string) => call(A.app, 'GET', url, { cookie });
const sql = <T = Record<string, unknown>>(q: string, p: unknown[] = []) => t.db.query<T>(q, p);

describe('PIN: set, verify, lock', () => {
  let pc: string;
  let ps: Staff;
  beforeAll(async () => {
    ps = await newStaff(t, 'pin_user', 'admin', { temporary: false });
    pc = await login(A.app, t, ps);
  });

  it('a new account has no PIN; verify says pin_not_set', async () => {
    expect((await get('/admin/v1/pin/status', pc)).body).toEqual({ hasPin: false, verifiedUntil: null, lockedUntil: null, attemptsLeft: 5 });
    expect(await post('/admin/v1/pin/verify', pc, { pin: PIN })).toMatchObject({ status: 403, body: { code: 'pin_not_set' } });
  });

  it('only six Western digits; weak PINs refused', async () => {
    for (const pin of ['12345', '1234567', '12 345', '٥٨٣٩٢٠', 'abcdef', '']) {
      expect(await post('/admin/v1/pin/set', pc, { pin, password: PASSWORD_OF(ps) }), pin).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    }
    for (const pin of ['000000', '123456', '654321', '777777']) {
      expect(await post('/admin/v1/pin/set', pc, { pin, password: PASSWORD_OF(ps) }), pin).toMatchObject({ status: 400, body: { code: 'weak_pin' } });
    }
  });

  it('setting the PIN needs the current password (counted), then the sitting starts; the PIN is never stored in clear', async () => {
    const wrong = await post('/admin/v1/pin/set', pc, { pin: PIN, password: 'pas-le-bon-mot-de-passe' });
    expect(wrong).toMatchObject({ status: 401, body: { code: 'bad_credentials', attemptsLeft: 4 } });
    const ok = await post('/admin/v1/pin/set', pc, { pin: PIN, password: PASSWORD_OF(ps) });
    expect(ok).toMatchObject({ status: 200, body: { ok: true } });
    const st = (await get('/admin/v1/pin/status', pc)).body;
    expect(st).toMatchObject({ hasPin: true, lockedUntil: null, attemptsLeft: 5 });
    expect(typeof st.verifiedUntil).toBe('string');
    const row = (await sql<{ pin_hash: string; pin_salt: string }>('SELECT pin_hash, pin_salt FROM staff.pin_state WHERE staff_id = $1', [ps.id]))[0]!;
    expect(row.pin_hash).not.toContain(PIN);
    expect(row.pin_hash.startsWith('scrypt$')).toBe(true);
    const events = await sql<{ kind: string }>('SELECT kind FROM staff.pin_events WHERE staff_id = $1 ORDER BY id', [ps.id]);
    expect(events.map((e) => e.kind)).toEqual(['setup_failed', 'pin_set']);
    expect((await sql('SELECT 1 FROM staff.audit_log WHERE staff_id = $1 AND action = $2', [ps.id, 'staff.pin_set'])).length).toBe(1);
  });

  it('five wrong PINs lock for 15 minutes (journaled, sitting ended), the right one is refused while locked, then works', async () => {
    const left: number[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await post('/admin/v1/pin/verify', pc, { pin: '111222' });
      expect(r.status).toBe(403);
      expect(r.body.code).toBe('bad_pin');
      left.push(r.body.attemptsLeft as number);
    }
    expect(left).toEqual([4, 3, 2, 1]);
    const fifth = await post('/admin/v1/pin/verify', pc, { pin: '111222' });
    expect(fifth.status).toBe(429);
    expect(fifth.body.code).toBe('pin_locked');
    const until = new Date(String(fifth.body.lockedUntil)).getTime();
    expect(until - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(until - Date.now()).toBeLessThanOrEqual(15 * 60_000 + 5000);
    const right = await post('/admin/v1/pin/verify', pc, { pin: PIN });
    expect(right).toMatchObject({ status: 429, body: { code: 'pin_locked' } });
    expect((await get('/admin/v1/pin/status', pc)).body).toMatchObject({ lockedUntil: expect.any(String), verifiedUntil: null, attemptsLeft: 0 });
    expect((await sql('SELECT 1 FROM staff.audit_log WHERE staff_id = $1 AND action = $2', [ps.id, 'staff.pin_locked'])).length).toBe(1);
    const kinds = (await sql<{ kind: string }>('SELECT kind FROM staff.pin_events WHERE staff_id = $1 ORDER BY id', [ps.id])).map((e) => e.kind);
    expect(kinds.filter((k) => k === 'verify_failed')).toHaveLength(5);
    expect(kinds).toContain('locked');
    await sql('UPDATE staff.pin_state SET locked_until = now() - interval \'1 minute\' WHERE staff_id = $1', [ps.id]);
    expect(await post('/admin/v1/pin/verify', pc, { pin: PIN })).toMatchObject({ status: 200, body: { ok: true } });
    expect((await get('/admin/v1/pin/status', pc)).body).toMatchObject({ hasPin: true, lockedUntil: null, attemptsLeft: 5 });
  });

  it('a new login (a new session) starts without a sitting; changing the PIN works with the password and the old PIN stops', async () => {
    const again = await login(A.app, t, ps);
    expect(((await get('/admin/v1/pin/status', again)).body as { verifiedUntil: string | null }).verifiedUntil).toBeNull();
    expect(await post('/admin/v1/pin/verify', again, { pin: PIN })).toMatchObject({ status: 200 });
    expect(await post('/admin/v1/pin/set', again, { pin: '482915', password: PASSWORD_OF(ps) })).toMatchObject({ status: 200 });
    expect(await post('/admin/v1/pin/verify', again, { pin: PIN })).toMatchObject({ status: 403, body: { code: 'bad_pin' } });
    expect(await post('/admin/v1/pin/verify', again, { pin: '482915' })).toMatchObject({ status: 200 });
  });
});

describe('the PIN gate on high-stakes actions', () => {
  const planBody = (state: string, trialDays: number | null = null) => ({ state, trialDays, clientEventId: randomUUID(), reason: REASON });

  it('suspending a company: admin role first, then the PIN (60 minutes, sliding)', async () => {
    const C = await seedCompany(t, 'Suspension PIN');
    const url = `/admin/v1/companies/${C.companyId}/plan`;
    // exploitation: role refusal, never a PIN question
    expect(await post(url, explCookie, planBody('locked'))).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    // admin without any PIN yet
    expect(await post(url, admCookie, planBody('locked'))).toMatchObject({ status: 403, body: { code: 'pin_not_set' } });
    await grantPin(t, adm, admCookie);
    await markPinTyped(t, adm, admCookie, 61);
    const stale = planBody('locked');
    expect(await post(url, admCookie, stale)).toMatchObject({ status: 403, body: { code: 'pin_required' } });
    expect((await sql('SELECT 1 FROM staff.audit_log WHERE client_event_id = $1', [stale.clientEventId])).length).toBe(0);
    expect((await sql<{ s: string }>('SELECT plan_state::text AS s FROM public.companies WHERE id = $1', [C.companyId]))[0]!.s).toBe('trial');
    // other plan moves never ask the PIN
    expect((await post(url, admCookie, planBody('trial', 20))).status).toBe(200);
    // 59 minutes ago: still good, and it slides
    await markPinTyped(t, adm, admCookie, 59);
    expect((await post(url, admCookie, planBody('locked'))).status).toBe(200);
    const slid = (await sql<{ m: string }>(`SELECT extract(epoch FROM (now() - verified_at))::int::text AS m FROM staff.pin_sessions WHERE staff_id = $1`, [adm.id]))[0]!.m;
    expect(Number(slid)).toBeLessThan(120);
    expect((await sql<{ s: string }>('SELECT plan_state::text AS s FROM public.companies WHERE id = $1', [C.companyId]))[0]!.s).toBe('locked');
    // lifting the suspension is not PIN-gated (it restores access)
    expect((await post(url, admCookie, planBody('active'))).status).toBe(200);
  });

  it("another person's sitting does not count", async () => {
    const C = await seedCompany(t, 'PIN autre personne');
    const other = await newStaff(t, 'pf_adm3', 'admin', { temporary: false });
    const oc = await login(A.app, t, other);
    expect(await post(`/admin/v1/companies/${C.companyId}/plan`, oc, planBody('locked'))).toMatchObject({ status: 403, body: { code: 'pin_not_set' } });
    await grantPin(t, other, oc);
    await markPinTyped(t, other, oc, 70);
    await markPinTyped(t, adm, admCookie, 1); // the first admin's sitting is fresh; it is not this one's
    expect(await post(`/admin/v1/companies/${C.companyId}/plan`, oc, planBody('locked'))).toMatchObject({ status: 403, body: { code: 'pin_required' } });
  });

  it('the payment account asks admin and the PIN', async () => {
    const input = { clientEventId: randomUUID(), reason: 'Compte bancaire de Mosaid', rib: '011519000001205000534921', holder: 'RISMA Technologies SASU', bank: 'Banque test' };
    expect(await post('/admin/v1/payment-account', explCookie, input)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    const fresh = await newStaff(t, 'pf_adm2', 'admin', { temporary: false });
    const fc = await login(A.app, t, fresh);
    expect(await post('/admin/v1/payment-account', fc, input)).toMatchObject({ status: 403, body: { code: 'pin_not_set' } });
    await grantPin(t, fresh, fc);
    expect((await post('/admin/v1/payment-account', fc, input)).status).toBe(200);
    await markPinTyped(t, fresh, fc, 90);
    expect(await post('/admin/v1/payment-account', fc, { ...input, clientEventId: randomUUID() })).toMatchObject({ status: 403, body: { code: 'pin_required' } });
  });
});

describe('module switches', () => {
  const url = (id: string) => `/admin/v1/companies/${id}/modules`;
  const body = (module: string, enabled: boolean, over: object = {}) => ({ module, enabled, clientEventId: randomUUID(), reason: REASON, ...over });
  const allOn = { btp: true, marches: true, ubl: true, paie: true, depots: true };

  it('default: everything ON for any company, readable by every role', async () => {
    for (const c of [lectCookie, explCookie, admCookie]) {
      expect((await get(url(co.companyId), c)).body).toEqual({ companyId: co.companyId, modules: allOn });
    }
    expect(await get(url(randomUUID()), lectCookie)).toMatchObject({ status: 404, body: { code: 'not_found' } });
    expect(await get('/admin/v1/companies/pas-un-uuid/modules', lectCookie)).toMatchObject({ status: 404 });
  });

  it('roles: lecture refused (recorded); exploitation may switch, but OFF needs the PIN', async () => {
    expect(await post(url(co.companyId), lectCookie, body('paie', true))).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    // ON (already ON): no PIN
    expect(await post(url(co.companyId), explCookie, body('paie', true))).toMatchObject({ status: 200, body: { data: { module: 'paie', enabled: true } } });
    // OFF: PIN needed
    const off = body('paie', false);
    expect(await post(url(co.companyId), explCookie, off)).toMatchObject({ status: 403, body: { code: 'pin_not_set' } });
    await grantPin(t, expl, explCookie);
    await markPinTyped(t, expl, explCookie, 75);
    expect(await post(url(co.companyId), explCookie, off)).toMatchObject({ status: 403, body: { code: 'pin_required' } });
    expect((await sql('SELECT 1 FROM staff.audit_log WHERE client_event_id = $1', [off.clientEventId])).length).toBe(0);
    expect((await get(url(co.companyId), lectCookie)).body).toMatchObject({ modules: allOn });
  });

  it('OFF with the PIN: stored, journaled with actor, company, module and before -> after; replay-safe', async () => {
    await markPinTyped(t, expl, explCookie, 5);
    const b = body('btp', false);
    const r = await post(url(co.companyId), explCookie, b);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ data: { companyId: co.companyId, module: 'btp', enabled: false, modules: { ...allOn, btp: false } } });
    const rows = await sql<{ actor: string; staff_id: string; action: string; company_id: string; target: string; before: unknown; after: unknown; reason: string }>(
      'SELECT actor, staff_id::text AS staff_id, action, company_id::text AS company_id, target, before, after, reason FROM staff.audit_log WHERE client_event_id = $1',
      [b.clientEventId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: 'staff',
      staff_id: expl.id,
      action: 'company.set_module',
      company_id: co.companyId,
      target: 'btp',
      before: { module: 'btp', enabled: true },
      after: { module: 'btp', enabled: false },
      reason: REASON,
    });
    // same event, same body: the first answer, no second row (and no PIN needed to be told so)
    await markPinTyped(t, expl, explCookie, 120);
    expect(await post(url(co.companyId), explCookie, b)).toMatchObject({ status: 200, body: { data: { enabled: false } } });
    expect((await sql('SELECT 1 FROM staff.audit_log WHERE client_event_id = $1', [b.clientEventId])).length).toBe(1);
    // same event, other content
    expect(await post(url(co.companyId), explCookie, { ...b, enabled: true })).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    // turning it back ON needs no PIN
    expect((await post(url(co.companyId), explCookie, body('btp', true))).status).toBe(200);
    expect((await get(url(co.companyId), lectCookie)).body).toMatchObject({ modules: allOn });
  });

  it('input: unknown module, missing reason, missing event id -> 400', async () => {
    await markPinTyped(t, expl, explCookie, 1);
    for (const b of [body('crm', true), body('btp', true, { reason: 'court' }), { module: 'btp', enabled: true, reason: REASON }, body('btp', 'oui' as never)]) {
      expect(await post(url(co.companyId), explCookie, b)).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    }
    expect(await post(url(randomUUID()), explCookie, body('btp', true))).toMatchObject({ status: 404, body: { code: 'not_found' } });
  });

  it('the customer app reads it: codes of the modules that are OFF, this company only', async () => {
    const other = await seedCompany(t, 'Autre atelier');
    await markPinTyped(t, expl, explCookie, 1);
    expect((await post(url(co.companyId), explCookie, body('marches', false))).status).toBe(200);
    expect((await post(url(co.companyId), explCookie, body('paie', false))).status).toBe(200);
    const mine = await t.asUser({ companyId: co.companyId, userId: co.userIds.owner }, (q) =>
      q<{ codes: string[]; mods: Record<string, boolean>; paie: boolean; ubl: boolean }>(
        `SELECT app.company_disabled_codes() AS codes, app.company_modules() AS mods, app.company_module_enabled('paie') AS paie, app.company_module_enabled('ubl') AS ubl`,
      ),
    );
    expect(mine[0]!.codes).toEqual(['contracts.manage', 'contracts.post', 'contracts.view', 'payroll.%', 'tenders.manage', 'tenders.submit', 'tenders.view']);
    expect(mine[0]!.mods).toEqual({ ...allOn, marches: false, paie: false });
    expect(mine[0]!.paie).toBe(false);
    expect(mine[0]!.ubl).toBe(true);
    const theirs = await t.asUser({ companyId: other.companyId, userId: other.userIds.owner }, (q) => q<{ codes: string[]; mods: Record<string, boolean> }>('SELECT app.company_disabled_codes() AS codes, app.company_modules() AS mods'));
    expect(theirs[0]!.codes).toEqual([]);
    expect(theirs[0]!.mods).toEqual(allOn);
  });

  it("a customer session reads its own company's switches only, writes nothing, and cannot call the staff functions", async () => {
    const own = await t.asUser({ companyId: co.companyId, userId: co.userIds.owner }, (q) => q<{ company_id: string; module: string }>('SELECT company_id, module FROM public.company_modules ORDER BY module'));
    expect(own.length).toBeGreaterThan(0);
    expect(new Set(own.map((r) => r.company_id))).toEqual(new Set([co.companyId]));
    await expect(t.asUser({ companyId: co.companyId, userId: co.userIds.owner }, (q) => q(`UPDATE public.company_modules SET enabled = true`))).rejects.toThrow();
    await expect(t.asUser({ companyId: co.companyId, userId: co.userIds.owner }, (q) => q('SELECT staff.company_modules_get($1, $2)', ['0'.repeat(64), co.companyId]))).rejects.toThrow();
  });

  it('the matrix lists companies x modules, searchable, for every role', async () => {
    const r = await get(`/admin/v1/modules?search=${encodeURIComponent('atelier modules')}`, lectCookie);
    expect(r.status).toBe(200);
    const rows = r.body.rows as { id: string; name: string; modules: Record<string, boolean> }[];
    expect(rows.map((x) => x.id)).toEqual([co.companyId]);
    expect(rows[0]!.modules).toEqual({ ...allOn, marches: false, paie: false });
    expect(r.body.total).toBe(1);
    const all = await get('/admin/v1/modules', lectCookie);
    expect((all.body.rows as unknown[]).length).toBeGreaterThan(1);
    expect(await get('/admin/v1/modules?page=0', lectCookie)).toMatchObject({ status: 400 });
    expect(await get('/admin/v1/modules?search=%25', lectCookie)).toMatchObject({ status: 200, body: { total: 0 } });
  });
});
