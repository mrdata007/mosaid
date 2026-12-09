// Admin onboarding through HTTP (slice A8, 0209): T32 create a company with its two seats, the sheet shown
// once and logging into the CUSTOMER API (/v1/web/password/login) because both programs use the same
// PIN_PEPPER; T33 no password or hash in staff.audit_log, staff.admin_events or the log stream; T34 a
// replay answers sheet: null; T35 convert a demo request (converted + company_id, same transaction);
// owner-seat sheet; roles, session, reason, codes; no PIN_PEPPER = routes 404 + session onboarding false.
// Invented people and numbers only.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { loadAdminConfig } from '../src/admin/config.js';
import { makePinHasher } from '../src/auth/pin.js';
import { makePasswordHasher } from '../src/auth/password.js';
import type { DbPool } from '../src/db.js';
import { buildServer } from '../src/server.js';
import { adminApp, call, login, newStaff, type AdminApp, type Staff } from './admin-helpers.js';
import { grantPin, markPinTyped } from './admin-sec-helpers.js';
import { PEPPER } from './auth-helpers.js';
import { poolFor, testConfig } from './helpers.js';

const REASON = 'bon de commande signé, numéro du propriétaire vérifié';
const OWNER_REASON = 'propriétaire rappelé sur son numéro connu, il demande sa fiche';

let t: TestDb;
let pool: DbPool;
let A: AdminApp; // PIN_PEPPER = the customer API's
let off: AdminApp; // no PIN_PEPPER
let wrong: AdminApp; // another pepper
let customer: FastifyInstance;
let adm: Staff;
let expl: Staff;
let lect: Staff;
let admC = '';
let explC = '';
let lectC = '';
let offC = '';
let wrongC = '';

let phoneSeq = 64_000_000;
const phone = () => `+2126${String(phoneSeq++).padStart(8, '0')}`;

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t, 4);
  A = await adminApp(pool, { pinPepper: PEPPER }, 'trace');
  off = await adminApp(pool);
  wrong = await adminApp(pool, { pinPepper: 'another-pepper-' + 'w'.repeat(40) });
  customer = buildServer({
    db: pool,
    config: testConfig({ pinPepper: PEPPER, passwordIpMax: 10_000 }),
    pins: makePinHasher(PEPPER, { cost: 1024 }),
    passwords: makePasswordHasher(PEPPER),
  });
  await customer.ready();
  adm = await newStaff(t, 'onb_adm', 'admin', { temporary: false });
  expl = await newStaff(t, 'onb_expl', 'exploitation', { temporary: false });
  lect = await newStaff(t, 'onb_lect', 'lecture', { temporary: false });
  admC = await login(A.app, t, adm);
  await grantPin(t, adm, admC);
  explC = await login(A.app, t, expl);
  lectC = await login(A.app, t, lect);
  // one live session per staff member: the other two programs get their own admins
  offC = await login(off.app, t, await newStaff(t, 'onb_adm_off', 'admin', { temporary: false }));
  wrongC = await login(wrong.app, t, await newStaff(t, 'onb_adm_wrong', 'admin', { temporary: false }));
}, 120_000);

afterAll(async () => {
  await A.app.close();
  await off.app.close();
  await wrong.app.close();
  await customer.close();
  await pool.end();
  await t.db.close();
});

const body = (over: Record<string, unknown> = {}) => ({
  clientEventId: randomUUID(),
  reason: REASON,
  companyName: 'Atelier Fiche',
  owner: { name: 'Mehdi Propriétaire', phone: phone() },
  admin: { name: 'Salma Installatrice', phone: phone() },
  ...over,
});
const createCo = (cookie: string, b: object, app: FastifyInstance = A.app) => call(app, 'POST', '/admin/v1/companies', { cookie, body: b });
const passwordLogin = async (loginId: string, password: string) => {
  const r = await customer.inject({ method: 'POST', url: '/v1/web/password/login', headers: { 'x-mosaid-web': '1', origin: 'https://app.test.ma' }, payload: { login: loginId, password } });
  return { status: r.statusCode, body: r.json() as Record<string, unknown> };
};
type Sheet = { appUrl: string; login: string; temporaryPassword: string; expiresAt: string };
const dataOf = (r: { body: Record<string, unknown> }) => r.body.data as Record<string, unknown> & { sheet: Sheet | null };
const dbText = async (sql: string, params: unknown[]) => (await t.db.query<{ x: string }>(sql, params)).map((r) => r.x).join('\n');

describe('T32 create a company: two seats, the sheet once, and it logs into the customer API', () => {
  it('admin: 200 with the set-up person sheet (local number accepted); owner asleep; the sheet logs in -> setup', async () => {
    const owner = { name: 'Mehdi Propriétaire', phone: phone() };
    // the set-up person's number typed in its Moroccan local form: normalised to +212
    const b = body({ companyName: 'Atelier T32', owner, admin: { name: 'Salma Installatrice', phone: '06 61 23 45 00' } });
    const r = await createCo(admC, b);
    expect(r.status, r.raw).toBe(200);
    const d = dataOf(r);
    expect(d.sheet).toMatchObject({ appUrl: 'https://app.test.ma', login: '+212661234500' });
    expect(d.sheet!.temporaryPassword).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(new Date(d.sheet!.expiresAt).getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
    // the seats as the credential plan defines them
    const seats = await t.db.query<{ is_owner: boolean; template_key: string | null; pw: boolean; phone: string }>(
      `SELECT r.is_owner, r.template_key, c.pw_hash IS NOT NULL AS pw, c.phone_e164 AS phone FROM public.memberships m
         JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id JOIN auth.credentials c ON c.user_id = m.user_id
        WHERE m.company_id = $1 ORDER BY r.is_owner DESC`,
      [d.companyId],
    );
    expect(seats.map((s) => ({ owner: s.is_owner, pw: s.pw, phone: s.phone }))).toEqual([
      { owner: true, pw: false, phone: owner.phone },
      { owner: false, pw: true, phone: '+212661234500' },
    ]);
    expect(seats[1]!.template_key).toBe('admin');
    // the sheet works on the customer side (same PIN_PEPPER), typed in any case / without dashes
    expect(await passwordLogin(d.sheet!.login, d.sheet!.temporaryPassword.toLowerCase().replace(/-/g, ''))).toMatchObject({ status: 200, body: { next: 'setup' } });
    // the owner seat has no password yet: nothing logs him in
    expect((await passwordLogin(owner.phone, d.sheet!.temporaryPassword)).status).toBe(401);
  });

  it('0759 "Hors TVA ?": outsideVat true -> cost basis ttc; false / absent -> ht; a non-boolean is 400', async () => {
    const basis = async (id: unknown) => (await t.db.query<{ b: string }>('SELECT cost_basis::text AS b FROM public.companies WHERE id = $1', [id]))[0]!.b;
    const yes = await createCo(admC, body({ companyName: 'Atelier Hors TVA', outsideVat: true }));
    expect(yes.status, yes.raw).toBe(200);
    expect(await basis(dataOf(yes).companyId)).toBe('ttc');
    const no = await createCo(admC, body({ companyName: 'Atelier Avec TVA', outsideVat: false }));
    expect(await basis(dataOf(no).companyId)).toBe('ht');
    const absent = await createCo(admC, body({ companyName: 'Atelier Sans Reponse' }));
    expect(await basis(dataOf(absent).companyId)).toBe('ht');
    expect(await createCo(admC, body({ companyName: 'Atelier Refus Hors TVA', outsideVat: 'oui' }))).toMatchObject({ status: 400 });
  });

  it('a sheet made with ANOTHER pepper does not log in (the pepper must be the customer API one)', async () => {
    const r = await createCo(wrongC, body({ companyName: 'Atelier Mauvais Poivre' }), wrong.app);
    expect(r.status, r.raw).toBe(200);
    const s = dataOf(r).sheet!;
    expect((await passwordLogin(s.login, s.temporaryPassword)).status).toBe(401);
  });
});

describe('T33 no password or hash in the journal, the replay rows or the logs', () => {
  it('audit_log / admin_events / the captured log stream hold neither the password, nor the hash, nor a phone', async () => {
    const b = body({ companyName: 'Atelier Secret' });
    const r = await createCo(admC, b);
    expect(r.status).toBe(200);
    const d = dataOf(r);
    const pw = d.sheet!.temporaryPassword;
    const hash = (await t.db.query<{ h: string }>('SELECT pw_hash AS h FROM auth.credentials WHERE user_id = $1', [d.adminUserId]))[0]!.h;
    expect(hash).toMatch(/^argon2id\$/);
    const journal = await dbText('SELECT to_jsonb(a)::text AS x FROM staff.audit_log a WHERE client_event_id = $1', [b.clientEventId]);
    const events = await dbText('SELECT to_jsonb(e)::text AS x FROM staff.admin_events e WHERE client_event_id = $1', [b.clientEventId]);
    expect(journal).toContain('company.create');
    expect(events).toContain(d.companyId);
    const logs = A.logs.join('\n');
    expect(logs.length).toBeGreaterThan(0); // trace level: request lines are there
    for (const where of [journal, events, logs]) {
      for (const secret of [pw, pw.replace(/-/g, ''), hash, hash.split('$')[5]!, 'argon2id', (b.owner as { phone: string }).phone, (b.admin as { phone: string }).phone]) {
        expect(where.includes(secret), secret).toBe(false);
      }
    }
  });
});

describe('T34 replay', () => {
  it('same clientEventId + same body -> same ids, sheet: null, no new company, the first sheet still works', async () => {
    const b = body({ companyName: 'Atelier Rejeu' });
    const first = await createCo(admC, b);
    const again = await createCo(admC, b);
    expect(again.status).toBe(200);
    const d1 = dataOf(first);
    const d2 = dataOf(again);
    expect(d2).toEqual({ ...d1, sheet: null });
    expect(again.raw).not.toContain(d1.sheet!.temporaryPassword);
    expect((await t.db.query('SELECT 1 FROM public.companies WHERE name = $1', ['Atelier Rejeu'])).length).toBe(1);
    expect(await passwordLogin(d1.sheet!.login, d1.sheet!.temporaryPassword)).toMatchObject({ status: 200 });
    // other body with the same id -> invalid_event
    expect(await createCo(admC, { ...b, companyName: 'Atelier Rejeu Bis' })).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
  });
});

describe('T35 convert a demo request', () => {
  const prospect = async (first: string) =>
    (
      await t.db.query<{ id: string }>(
        `INSERT INTO public.demo_requests (first_name, last_name, email, company_size, company_name, ice)
         VALUES ($1, 'Testeur', $2, '1-10', $3, $4) RETURNING id::text AS id`,
        [first, `${first.toLowerCase()}@exemple.test`, `Société ${first}`, String(400_000_000_000_000 + phoneSeq)],
      )
    )[0]!.id;

  it('converted + company_id with the sheet; again -> 409 already_converted; refused creation leaves it new', async () => {
    const id = await prospect('Anas');
    const r = await call(A.app, 'POST', `/admin/v1/demo-requests/${id}/convert`, { cookie: admC, body: body({ companyName: 'Société Anas' }) });
    expect(r.status, r.raw).toBe(200);
    const d = dataOf(r);
    expect(d.demoRequestId).toBe(id);
    expect(d.sheet).not.toBeNull();
    const row = (await t.db.query<{ status: string; company_id: string }>('SELECT status, company_id::text AS company_id FROM public.demo_requests WHERE id = $1', [id]))[0]!;
    expect(row).toEqual({ status: 'converted', company_id: d.companyId });
    expect(await call(A.app, 'POST', `/admin/v1/demo-requests/${id}/convert`, { cookie: admC, body: body({ companyName: 'Société Anas 2' }) })).toMatchObject({
      status: 409,
      body: { code: 'already_converted' },
    });
    // a creation refused by the database (same phone twice) leaves the request untouched
    const id2 = await prospect('Basma');
    const p = phone();
    const bad = await call(A.app, 'POST', `/admin/v1/demo-requests/${id2}/convert`, {
      cookie: admC,
      body: body({ companyName: 'Société Basma', owner: { name: 'A', phone: p }, admin: { name: 'B', phone: p } }),
    });
    expect(bad).toMatchObject({ status: 400, body: { code: 'same_phone' } });
    expect((await t.db.query<{ status: string; company_id: string | null }>('SELECT status, company_id FROM public.demo_requests WHERE id = $1', [id2]))[0]).toEqual({
      status: 'new',
      company_id: null,
    });
    expect((await t.db.query('SELECT 1 FROM public.companies WHERE name = $1', ['Société Basma'])).length).toBe(0);
    expect(await call(A.app, 'POST', `/admin/v1/demo-requests/${randomUUID()}/convert`, { cookie: admC, body: body() })).toMatchObject({ status: 404 });
  });
});

describe('a new sheet (owner seat after a call-back)', () => {
  it('the owner gets his sheet; it logs in; replay -> sheet null; the previous admin sheet unaffected', async () => {
    const owner = { name: 'Hicham Rappel', phone: phone() };
    const c = dataOf(await createCo(admC, body({ companyName: 'Atelier Propriétaire', owner })));
    const sb = { clientEventId: randomUUID(), reason: OWNER_REASON, userId: c.ownerUserId };
    const r = await call(A.app, 'POST', `/admin/v1/companies/${c.companyId}/sheet`, { cookie: admC, body: sb });
    expect(r.status, r.raw).toBe(200);
    const s = dataOf(r).sheet!;
    expect(s.login).toBe(owner.phone);
    expect(await passwordLogin(s.login, s.temporaryPassword)).toMatchObject({ status: 200, body: { next: 'setup' } });
    const again = await call(A.app, 'POST', `/admin/v1/companies/${c.companyId}/sheet`, { cookie: admC, body: sb });
    expect(again).toMatchObject({ status: 200, body: { data: { companyId: c.companyId, userId: c.ownerUserId, sheet: null } } });
    const a = await t.db.query<{ after: { seat: string } }>('SELECT after FROM staff.audit_log WHERE client_event_id = $1', [sb.clientEventId]);
    expect(a.map((x) => x.after.seat)).toEqual(['owner']);
    // a person of another company: 404
    const other = await seedCompany(t, 'Autre Fiche');
    expect(await call(A.app, 'POST', `/admin/v1/companies/${c.companyId}/sheet`, { cookie: admC, body: { ...sb, clientEventId: randomUUID(), userId: other.userIds.owner } })).toMatchObject({
      status: 404,
    });
  });
});

describe('a new sheet asks the staff PIN (account reset)', () => {
  it('no fresh PIN -> 403 pin_required, no sheet issued; a typed PIN lets the same call through', async () => {
    const owner = { name: 'Samir Sans Pin', phone: phone() };
    const c = dataOf(await createCo(admC, body({ companyName: 'Atelier Sans Pin', owner })));
    const sb = { clientEventId: randomUUID(), reason: OWNER_REASON, userId: c.ownerUserId };
    await markPinTyped(t, adm, admC, 120); // typed two hours ago: expired
    const refused = await call(A.app, 'POST', `/admin/v1/companies/${c.companyId}/sheet`, { cookie: admC, body: sb });
    expect(refused).toMatchObject({ status: 403, body: { code: 'pin_required' } });
    expect((await t.db.query('SELECT 1 FROM staff.audit_log WHERE client_event_id = $1', [sb.clientEventId])).length).toBe(0);
    await markPinTyped(t, adm, admC); // the PIN typed again
    expect((await call(A.app, 'POST', `/admin/v1/companies/${c.companyId}/sheet`, { cookie: admC, body: sb })).status).toBe(200);
  });
});

describe('roles, session, reason, input', () => {
  it('exploitation / lecture: 403 forbidden_role (recorded), nothing made; no session: 401', async () => {
    for (const c of [explC, lectC]) {
      const b = body({ companyName: 'Refus Rôle' });
      expect(await createCo(c, b)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
      expect(await call(A.app, 'POST', `/admin/v1/companies/${randomUUID()}/sheet`, { cookie: c, body: { clientEventId: randomUUID(), reason: OWNER_REASON, userId: randomUUID() } })).toMatchObject({
        status: 403,
      });
    }
    expect((await t.db.query('SELECT 1 FROM public.companies WHERE name = $1', ['Refus Rôle'])).length).toBe(0);
    const refused = await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM staff.auth_events WHERE staff_id = $1 AND kind = 'refused'`, [expl.id]);
    expect(refused[0]!.n).toBeGreaterThanOrEqual(2);
    expect(await createCo('', body())).toMatchObject({ status: 401, body: { code: 'no_session' } });
  });

  it('reason missing / short / zero-width; bad phone, empty name, control character, unknown key: 400 before anything', async () => {
    for (const over of [
      { reason: 'court' },
      { reason: '​'.repeat(12) },
      { reason: undefined },
      { companyName: '' },
      { companyName: 'Nom\u0000nul' },
      { companyName: 'Ligne\nretour' },
      { owner: { name: 'X', phone: '12345' } },
      { owner: { name: '', phone: phone() } },
      { admin: { name: 'X', phone: phone(), extra: 1 } },
      { password: 'x' },
    ]) {
      const b = { ...body({ companyName: 'Refus Saisie' }), ...over };
      expect(await createCo(admC, b), JSON.stringify(over)).toMatchObject({ status: 400 });
    }
    expect((await t.db.query('SELECT 1 FROM public.companies WHERE name = $1', ['Refus Saisie'])).length).toBe(0);
  });

  it('database codes: same_phone 400, phone_taken 409', async () => {
    const p = phone();
    expect(await createCo(admC, body({ owner: { name: 'A', phone: p }, admin: { name: 'B', phone: p } }))).toMatchObject({ status: 400, body: { code: 'same_phone' } });
    await createCo(admC, body({ owner: { name: 'A', phone: p } }));
    expect(await createCo(admC, body({ admin: { name: 'B', phone: p } }))).toMatchObject({ status: 409, body: { code: 'phone_taken' } });
  });
});

describe('without PIN_PEPPER', () => {
  it('the three writes answer 404 and the session says onboarding: false; with it: true', async () => {
    expect(await createCo(offC, body(), off.app)).toMatchObject({ status: 404, body: { code: 'not_found' } });
    expect(await call(off.app, 'POST', `/admin/v1/companies/${randomUUID()}/sheet`, { cookie: offC, body: {} })).toMatchObject({ status: 404 });
    expect(await call(off.app, 'POST', `/admin/v1/demo-requests/${randomUUID()}/convert`, { cookie: offC, body: {} })).toMatchObject({ status: 404 });
    expect((await call(off.app, 'GET', '/admin/v1/session', { cookie: offC })).body).toMatchObject({ onboarding: false });
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: admC })).body).toMatchObject({ onboarding: true });
  });

  it('config: PIN_PEPPER optional; set = 32+ characters and not the staff pepper; WEB_APP_URL a URL', () => {
    const good = { DATABASE_ADMIN_API_URL: 'postgres://erp_admin:pw@db:5432/erp', STAFF_PEPPER: 'p'.repeat(40), ADMIN_ORIGIN: 'https://admin.mosaid.ma' };
    expect(loadAdminConfig(good)).toMatchObject({ pinPepper: null, appUrl: 'https://app.mosaid.ma' });
    expect(loadAdminConfig({ ...good, PIN_PEPPER: 'q'.repeat(40), WEB_APP_URL: 'https://app.exemple.ma/' })).toMatchObject({ pinPepper: 'q'.repeat(40), appUrl: 'https://app.exemple.ma' });
    for (const over of [{ PIN_PEPPER: 'court' }, { PIN_PEPPER: 'p'.repeat(40) }, { WEB_APP_URL: 'pas une adresse' }]) {
      let msg = '';
      try {
        loadAdminConfig({ ...good, ...over });
      } catch (e) {
        msg = (e as Error).message;
      }
      expect(msg).toMatch(/^config_invalid: (PIN_PEPPER|WEB_APP_URL)$/);
      for (const v of Object.values(over)) expect(msg).not.toContain(v);
    }
  });

  it('the sleeping owners list (lecture): masked phones only', async () => {
    const r = await call(A.app, 'GET', '/admin/v1/owners-not-activated?days=0', { cookie: lectC });
    expect(r.status).toBe(200);
    const rows = r.body.rows as { ownerPhoneMasked: string | null }[];
    expect(rows.length).toBeGreaterThan(0);
    for (const x of rows) expect(x.ownerPhoneMasked ?? '•').toContain('•');
    expect(r.raw).not.toMatch(/\+2126\d{8}/);
    expect(await call(A.app, 'GET', '/admin/v1/owners-not-activated?days=400', { cookie: lectC })).toMatchObject({ status: 400 });
  });
});

describe('1360 one-click demo conversion over HTTP', () => {
  const fileProspect = async (first: string, extra: Record<string, unknown> = {}) => {
    const id = (
      await t.db.query<{ id: string }>(
        `INSERT INTO public.demo_requests (first_name, last_name, email, company_size, company_name, ice)
         VALUES ($1, 'Dossier', $2, '1-10', $3, $4) RETURNING id::text AS id`,
        [first, `${first.toLowerCase()}${phoneSeq}@exemple.test`, `Société ${first}`, String(500_000_000_000_000 + phoneSeq++)],
      )
    )[0]!.id;
    const keys = Object.keys(extra);
    if (keys.length) await t.db.query(`UPDATE public.demo_requests SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...Object.values(extra)]);
    return id;
  };

  it('admin: null -> ONE seat (owner role) with the sheet at once; it logs in; the request is converted; the list says complete', async () => {
    const tel = phone();
    const id = await fileProspect('Yassine', { phone: tel, setup_self: true, requester_is_owner: true });
    const list = await call(A.app, 'GET', '/admin/v1/demo-requests?status=new', { cookie: admC });
    const row = (list.body.rows as Record<string, unknown>[]).find((x) => x.id === id)!;
    expect(row).toMatchObject({ phone: tel, setupSelf: true, requesterIsOwner: true, complete: true });
    const local = `0${tel.slice(4)}`; // typed in its Moroccan local form
    const r = await call(A.app, 'POST', `/admin/v1/demo-requests/${id}/convert`, {
      cookie: admC,
      body: body({ companyName: 'Société Yassine', owner: { name: 'Yassine Dossier', phone: local }, admin: null }),
    });
    expect(r.status, r.raw).toBe(200);
    const d = dataOf(r);
    expect(d.adminUserId).toBe(d.ownerUserId);
    expect(d.sheet).toMatchObject({ login: tel });
    const seats = await t.db.query<{ is_owner: boolean }>(
      'SELECT r.is_owner FROM public.memberships m JOIN public.company_roles r ON r.id = m.role_id WHERE m.company_id = $1',
      [d.companyId],
    );
    expect(seats).toEqual([{ is_owner: true }]);
    expect(await passwordLogin(d.sheet!.login, d.sheet!.temporaryPassword)).toMatchObject({ status: 200, body: { next: 'setup' } });
    expect((await t.db.query<{ status: string }>('SELECT status FROM public.demo_requests WHERE id = $1', [id]))[0]!.status).toBe('converted');
    // the journal row is there, without the phone or the password
    const j = await dbText(`SELECT to_jsonb(a)::text AS x FROM staff.audit_log a WHERE action = 'company.create' AND target = $1`, [id]);
    expect(j).toContain('"onePerson": true');
    for (const secret of [tel, d.sheet!.temporaryPassword]) expect(j).not.toContain(secret);
  });

  it('old requests: no phone -> incomplete; requester not the owner -> incomplete', async () => {
    const old = await fileProspect('Ancien');
    const notOwner = await fileProspect('Employe', { phone: phone(), requester_is_owner: false });
    const list = await call(A.app, 'GET', '/admin/v1/demo-requests', { cookie: lectC });
    const rows = list.body.rows as Record<string, unknown>[];
    expect(rows.find((x) => x.id === old)).toMatchObject({ phone: null, complete: false, city: null, trade: null });
    expect(rows.find((x) => x.id === notOwner)).toMatchObject({ complete: false });
  });

  it('review (admin): phone already a login is shown (masked) and the convert answers 409 phone_taken; lecture 403', async () => {
    const tel = phone();
    const first = await createCo(admC, body({ companyName: 'Déjà Inscrit', owner: { name: 'Déjà', phone: tel } }));
    expect(first.status).toBe(200);
    const id = await fileProspect('Doublon', { phone: tel });
    const rv = await call(A.app, 'GET', `/admin/v1/demo-requests/${id}/review`, { cookie: admC });
    expect(rv.status, rv.raw).toBe(200);
    expect(rv.body).toMatchObject({ phoneTaken: { companyName: 'Déjà Inscrit' }, iceConverted: [], emailOnAccount: false, siblings: [] });
    expect(rv.raw).not.toContain(tel);
    expect((await call(A.app, 'GET', `/admin/v1/demo-requests/${id}/review`, { cookie: lectC })).status).toBe(403);
    expect((await call(A.app, 'GET', `/admin/v1/demo-requests/not-a-uuid/review`, { cookie: admC })).status).toBe(404);
    const conv = await call(A.app, 'POST', `/admin/v1/demo-requests/${id}/convert`, { cookie: admC, body: body({ owner: { name: 'Doublon', phone: tel }, admin: null }) });
    expect(conv).toMatchObject({ status: 409, body: { code: 'phone_taken' } });
  });

  it('an ICE already converted: 400 reason_must_mention unless the reason says ICE', async () => {
    const a = await fileProspect('Glace');
    expect((await call(A.app, 'POST', `/admin/v1/demo-requests/${a}/convert`, { cookie: admC, body: body({ companyName: 'Glace Un', admin: null }) })).status).toBe(200);
    const ice = (await t.db.query<{ ice: string }>('SELECT ice FROM public.demo_requests WHERE id = $1', [a]))[0]!.ice;
    const b = await fileProspect('Glace', { ice });
    const rv = await call(A.app, 'GET', `/admin/v1/demo-requests/${b}/review`, { cookie: admC });
    expect(rv.body.iceConverted).toEqual([expect.objectContaining({ companyName: 'Glace Un' })]);
    expect(rv.body.siblings).toEqual([expect.objectContaining({ id: a, status: 'converted', sameIce: true })]);
    expect(await call(A.app, 'POST', `/admin/v1/demo-requests/${b}/convert`, { cookie: admC, body: body({ companyName: 'Glace Deux', admin: null }) })).toMatchObject({
      status: 400,
      body: { code: 'reason_must_mention' },
    });
    const ok = await call(A.app, 'POST', `/admin/v1/demo-requests/${b}/convert`, {
      cookie: admC,
      body: body({ companyName: 'Glace Deux', admin: null, reason: 'même ICE que Glace Un, second site vérifié' }),
    });
    expect(ok.status, ok.raw).toBe(200);
  });
});

describe('1360 one-person owner over HTTP (Fable F6)', () => {
  /** A tiny browser on the CUSTOMER API (cookie jar). */
  class Browser {
    jar = new Map<string, string>();
    async post(url: string, payload: object = {}) {
      const headers: Record<string, string> = { 'x-mosaid-web': '1', origin: 'https://app.test.ma' };
      if (this.jar.size > 0) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
      const res = await customer.inject({ method: 'POST', url, headers, payload });
      const raw = res.headers['set-cookie'];
      for (const r of raw === undefined ? [] : Array.isArray(raw) ? raw : [String(raw)]) {
        const first = r.split(';')[0]!;
        const i = first.indexOf('=');
        if (/Max-Age=0\b/i.test(r)) this.jar.delete(first.slice(0, i));
        else this.jar.set(first.slice(0, i), first.slice(i + 1));
      }
      let body: Record<string, unknown> = {};
      try {
        body = res.json() as Record<string, unknown>;
      } catch {
        body = {};
      }
      return { status: res.statusCode, body };
    }
  }

  it('replay -> sheet null and nothing more; the owner is on the not-activated list; his sheet goes through set-up to the PIN; then he is off the list', async () => {
    const tel = phone();
    const b = body({ companyName: 'Seul Jusqu au PIN', owner: { name: 'Hassan Seul', phone: tel }, admin: null });
    const r = await createCo(admC, b);
    expect(r.status, r.raw).toBe(200);
    const d = dataOf(r);
    expect(d.adminUserId).toBe(d.ownerUserId);
    // replay of the same click: same ids, no sheet, no second company
    const again = await createCo(admC, b);
    expect(again.status).toBe(200);
    expect(dataOf(again)).toMatchObject({ companyId: d.companyId, ownerUserId: d.ownerUserId, sheet: null });
    expect((await t.db.query('SELECT 1 FROM public.companies WHERE name = $1', ['Seul Jusqu au PIN'])).length).toBe(1);

    const sleeping = async () =>
      ((await call(A.app, 'GET', '/admin/v1/owners-not-activated?days=0', { cookie: lectC })).body.rows as { ownerUserId: string }[]).map((x) => x.ownerUserId);
    expect(await sleeping()).toContain(d.ownerUserId);

    // the sheet -> set-up (e-mail + own password) -> PIN -> signed in
    const br = new Browser();
    expect(await br.post('/v1/web/password/login', { login: d.sheet!.login, password: d.sheet!.temporaryPassword })).toMatchObject({ status: 200, body: { next: 'setup' } });
    expect(await br.post('/v1/web/setup', { email: 'hassan.seul@exemple.ma', password: 'Trois mots faciles hassan soleil-vert' })).toMatchObject({
      status: 200,
      body: { needsPin: true },
    });
    expect((await br.post('/v1/web/pin', { pin: '274813' })).status).toBe(200);
    expect((await br.post('/v1/web/login', { pin: '274813' })).status).toBe(200);
    expect(await sleeping()).not.toContain(d.ownerUserId);
    // the temporary password is spent
    expect((await passwordLogin(d.sheet!.login, d.sheet!.temporaryPassword)).status).toBe(401);
  });
});
