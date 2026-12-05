// 0193 through HTTP: access sheets (POST /v1/auth/credentials), password login (POST /v1/web/password/
// login), first-login set-up (POST /v1/web/setup), then the existing PIN steps. Plan §10 T1-T10, T12.
// Attacks first: brute force and races, counters never mixed with the PIN's, reuse, expiry, first-login
// bypass, other company, stale step-up, CSRF / login CSRF, session fixation, shared device, and no
// password anywhere in logs or stored rows. Invented people, phones and passwords only.
import { createHash, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defineOp, WebLoginAnswer, WebSessionAnswer, WebSessionAnswerWithWelcome, z } from '@erp/contract';
import { ROLES, seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { makePinHasher } from '../src/auth/pin.js';
import { makePasswordHasher, type PasswordHasher } from '../src/auth/password.js';
import { PASSWORD_LOGIN_MAX_PER_MIN } from '../src/auth/password-routes.js';
import { adminEnrolment } from '../src/cli/create-company.js';
import { pgPool, type DbPool } from '../src/db.js';
import { ApiError } from '../src/errors.js';
import { runOp } from '../src/executor.js';
import { dbSessions } from '../src/auth/session.js';
import { SESSION_PROOF_HEADER } from '../src/auth/session-proof.js';
import { INTERNAL_REGISTRY, registerOp, REGISTRY, type Registry } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import type { Config } from '../src/config.js';
import { countingHasher, ownerPhone, PEPPER, post, type Phone } from './auth-helpers.js';
import { fakeSessions, onPg, poolFor, testConfig } from './helpers.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const ORIGIN = 'https://app.test.ma';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
const logs: string[] = [];
/** Every password / temporary password used here: none may be in a log line or a stored row. */
const passwordsSeen: string[] = [];
const keepPw = (s: string) => {
  passwordsSeen.push(s);
  return s;
};
let clock = Date.now();
const pins = countingHasher(makePinHasher(PEPPER, { cost: 1024 }));

/** The real argon2id hasher, counting comparisons, dummies and hashes. */
function countingPasswords(inner: PasswordHasher) {
  const h = {
    verifies: 0,
    dummies: 0,
    hashes: 0,
    async hash(p: string) {
      h.hashes++;
      return inner.hash(p);
    },
    async verify(p: string, s: string) {
      h.verifies++;
      return inner.verify(p, s);
    },
    async dummy() {
      h.dummies++;
      return inner.dummy();
    },
  };
  return h;
}
const passwords = countingPasswords(makePasswordHasher(PEPPER));

function makeApp(over: Partial<Config> = {}, extra: Partial<Parameters<typeof buildServer>[0]> = {}): FastifyInstance {
  return buildServer({
    db: pool,
    config: testConfig({ logLevel: 'trace', pinPepper: PEPPER, passwordIpMax: 10_000, ...over }),
    pins,
    passwords,
    now: () => new Date(clock),
    logStream: new Writable({
      write(chunk, _enc, cb) {
        logs.push(String(chunk));
        cb();
      },
    }),
    ...extra,
  });
}

let app: FastifyInstance;
let admin: Phone;
let owner: Phone;

const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(text, params));

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  pool = poolFor(t, 6);
  app = makeApp();
  await app.ready();
  owner = await ownerPhone(t, app, A.companyId, A.userIds.owner, '483920');
  admin = await ownerPhone(t, app, A.companyId, A.userIds.admin, '583921');
}, 60_000);

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

// ---- a tiny browser: a cookie jar that follows Set-Cookie ------------------------------------------

interface Res {
  status: number;
  body: Record<string, unknown>;
  setCookies: { name: string; value: string; raw: string }[];
  sessionProof: string;
}

class Browser {
  jar = new Map<string, string>();
  constructor(readonly server: () => FastifyInstance = () => app) {}
  async req(
    method: 'GET' | 'POST',
    url: string,
    payload?: object,
    o: { header?: boolean; origin?: string | null; extra?: Record<string, string> } = {},
  ): Promise<Res> {
    const headers: Record<string, string> = { ...(o.extra ?? {}) };
    if (o.header !== false) headers['x-mosaid-web'] = '1';
    const origin = o.origin === undefined ? ORIGIN : o.origin;
    if (origin !== null) headers.origin = origin;
    if (this.jar.size > 0) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await this.server().inject({ method, url, headers, ...(payload !== undefined ? { payload } : {}) });
    const raw = res.headers['set-cookie'];
    const list = raw === undefined ? [] : Array.isArray(raw) ? raw : [String(raw)];
    const setCookies = list.map((r) => {
      const first = r.split(';')[0]!;
      const i = first.indexOf('=');
      return { name: first.slice(0, i), value: first.slice(i + 1), raw: r };
    });
    for (const c of setCookies) {
      if (/Max-Age=0\b/i.test(c.raw) || /Expires=Thu, 01 Jan 1970/i.test(c.raw)) this.jar.delete(c.name);
      else this.jar.set(c.name, c.value);
    }
    let body: Record<string, unknown> = {};
    try {
      body = res.json() as Record<string, unknown>;
    } catch {
      body = {};
    }
    return { status: res.statusCode, body, setCookies, sessionProof: String(res.headers[SESSION_PROOF_HEADER] ?? '') };
  }
  post(url: string, payload: object = {}, o?: Parameters<Browser['req']>[3]) {
    return this.req('POST', url, payload, o);
  }
  get(url: string, o?: Parameters<Browser['req']>[3]) {
    return this.req('GET', url, undefined, o);
  }
  get device() {
    return this.jar.get('__Host-mo_dev');
  }
  get session() {
    return this.jar.get('__Host-mo_sess');
  }
}

// ---- people, sheets, activation ------------------------------------------------------------------

interface Person {
  id: string;
  phone: string;
  name: string;
}
let phoneSeq = 60_000_000;
let nameSeq = 0;
const NAMES = ['Yasmine Alaoui', 'Omar Benjelloun', 'Salma Tazi', 'Hamza Idrissi', 'Imane Fassi', 'Reda Chraibi', 'Nora Kettani', 'Anas Berrada'];

async function person(co: SeededCompany = A, role: Role = 'worker'): Promise<Person> {
  const name = `${NAMES[nameSeq % NAMES.length]} ${++nameSeq}`;
  const u = await sql<{ id: string }>(`INSERT INTO users (display_name) VALUES ($1) RETURNING id::text AS id`, [name]);
  const id = u[0]!.id;
  if (role === 'owner') {
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [co.companyId, id, co.roleIds.office]);
    await sql(
      `UPDATE memberships
          SET role_id = CASE WHEN user_id = $2 THEN $3::uuid ELSE $4::uuid END
        WHERE company_id = $1 AND (user_id = $2 OR role_id = $3::uuid)`,
      [co.companyId, id, co.roleIds.owner, co.roleIds.office],
    );
    (co.userIds as Record<string, string>).owner = id;
  } else {
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [co.companyId, id, co.roleIds[role]]);
  }
  const phone = `+2126${String(phoneSeq++).padStart(8, '0')}`;
  await sql('INSERT INTO auth.credentials (user_id, phone_e164) VALUES ($1, $2)', [id, phone]);
  return { id, phone, name };
}

async function issue(userId: string, by: Phone = admin): Promise<{ login: string; temporaryPassword: string; expiresAt: string }> {
  const r = await post(app, '/v1/auth/credentials', { userId }, by.token);
  if (r.status !== 200) throw new Error(`credentials ${r.status} ${JSON.stringify(r.body)}`);
  keepPw(String(r.body.temporaryPassword));
  return r.body as { login: string; temporaryPassword: string; expiresAt: string };
}

let pwSeq = 0;
const ownPassword = () => keepPw(`Trois mots faciles ${++pwSeq} soleil-vert`);
let pinSeq = 274_810;
const newPin = () => String(pinSeq++ * 7 % 900_000 + 100_000);

interface Active {
  p: Person;
  b: Browser;
  password: string;
  pin: string;
}

/** Sheet -> password login -> set-up -> PIN -> signed in, in a fresh browser. */
async function activate(p?: Person): Promise<Active> {
  const who = p ?? (await person());
  const sheet = await issue(who.id);
  const b = new Browser();
  const l = await b.post('/v1/web/password/login', { login: who.phone, password: sheet.temporaryPassword });
  expect(l).toMatchObject({ status: 200, body: { next: 'setup' } });
  const password = ownPassword();
  const s = await b.post('/v1/web/setup', { email: `u${who.phone.slice(-8)}@exemple.ma`, password });
  expect(s).toMatchObject({ status: 200, body: { needsPin: true } });
  const pin = newPin();
  expect((await b.post('/v1/web/pin', { pin })).status).toBe(200);
  expect((await b.post('/v1/web/login', { pin })).status).toBe(200);
  return { p: who, b, password, pin };
}

const cred = async (id: string) =>
  (
    await sql<{ pw_failed_count: number; pw_locked: boolean; failed_count: number; locked_at: string | null }>(
      `SELECT pw_failed_count, coalesce(pw_locked_until > now(), false) AS pw_locked, failed_count, locked_at FROM auth.credentials WHERE user_id = $1`,
      [id],
    )
  )[0]!;

// ---------------------------------------------------------------------------------------------------

describe('first connection end to end (T5)', () => {
  it('lets a person close setup, start in a fresh browser and spend the sheet once at password save', async () => {
    const p = await person();
    const sheet = await issue(p.id);
    const input = { login: sheet.login, password: sheet.temporaryPassword };
    const prepare = { extra: { 'x-mosaid-setup': 'prepare' } };
    const complete = { extra: { 'x-mosaid-setup': 'complete' } };
    const path = '/v1/web/password/login';
    const abandoned = new Browser();
    expect(await abandoned.post(path, input, prepare)).toMatchObject({ status: 200, body: { next: 'prepare' }, setCookies: [] });
    const returning = new Browser();
    expect(await returning.post(path, input, prepare)).toMatchObject({ status: 200, body: { next: 'prepare' }, setCookies: [] });
    const email = `resume${p.phone.slice(-8)}@exemple.ma`;
    expect(await returning.post(path, { ...input, setup: { email, password: 'court' } }, complete)).toMatchObject({ status: 400, body: { code: 'weak_password' } });
    expect(await sql('SELECT id FROM public.enrolled_devices WHERE user_id=$1', [p.id])).toEqual([]);
    const saved = await returning.post(path, { ...input, setup: { email, password: ownPassword() } }, complete);
    expect(saved).toMatchObject({ status: 200, body: { needsPin: true } });
    expect((await returning.get('/v1/web/session')).body.state).toBe('needs_pin');
    expect((await abandoned.post(path, input, prepare)).status).toBe(401);
    expect(await sql('SELECT id FROM auth.sessions WHERE user_id=$1', [p.id])).toEqual([]);
  });
  it('sheet -> needs_setup -> e-mail + password -> PIN -> signed in; ops then work with the cookie', async () => {
    const p = await person();
    const sheet = await issue(p.id);
    expect(sheet.login).toBe(p.phone);
    expect(sheet.temporaryPassword).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(new Date(sheet.expiresAt).getTime() - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
    const b = new Browser();
    // Typed the Moroccan way, lower case, with spaces instead of dashes: still the sheet.
    const typed = sheet.temporaryPassword.toLowerCase().replace(/-/g, ' ');
    const l = await b.post('/v1/web/password/login', { login: `0${p.phone.slice(4)}`, password: typed });
    expect(l).toMatchObject({ status: 200, body: { next: 'setup' } });
    const dev = l.setCookies.find((c) => c.name === '__Host-mo_dev')!;
    expect(dev.raw).toMatch(/HttpOnly/);
    expect(dev.raw).toMatch(/Secure/);
    expect(dev.raw).toMatch(/SameSite=Strict/);
    expect(JSON.stringify(l.body)).not.toContain(dev.value);
    expect((await b.get('/v1/web/session?welcome=1')).body).toMatchObject({ state: 'needs_setup' });
    // Nothing opens before the set-up: no PIN, no login, no session, every op 401.
    expect(await b.post('/v1/web/pin', { pin: '274819' })).toMatchObject({ status: 401, body: { code: 'pin_not_allowed' } });
    expect(await b.post('/v1/web/login', { pin: '274819' })).toMatchObject({ status: 401 });
    expect(await b.post('/v1/op/notices.mine', {})).toMatchObject({ status: 401, body: { code: 'no_session' } });
    expect(await sql('SELECT 1 FROM auth.sessions WHERE user_id = $1', [p.id])).toEqual([]);
    expect(await sql('SELECT 1 FROM auth.welcome_reservations WHERE user_id = $1', [p.id])).toEqual([]);
    const password = ownPassword();
    expect(await b.post('/v1/web/setup', { email: 'Yasmine.Essai@Exemple.ma', password })).toMatchObject({ status: 200, body: { needsPin: true } });
    expect((await b.get('/v1/web/session')).body).toMatchObject({ state: 'needs_pin' });
    expect((await b.post('/v1/web/pin', { pin: '274819' })).status).toBe(200);
    const loggedIn = await b.post('/v1/web/login', { pin: '274819' });
    expect(loggedIn.status).toBe(200);
    expect(WebLoginAnswer.safeParse(loggedIn.body).success).toBe(true);
    const bootstrap = await b.get('/v1/web/session');
    expect(WebSessionAnswer.parse(bootstrap.body).state).toBe('signed_in');
    const capable = await b.get('/v1/web/session?welcome=1');
    expect(WebSessionAnswerWithWelcome.parse(capable.body)).toMatchObject({ state: 'signed_in', welcomePending: true });
    expect(bootstrap.sessionProof).toBe('');
    expect(capable.sessionProof).toBeTruthy();
    expect(await b.post('/v1/op/onboarding.welcome_once', {}, { extra: { [SESSION_PROOF_HEADER]: capable.sessionProof } }))
      .toMatchObject({ status: 200, body: { data: { show: true } } });
    expect((await b.get('/v1/web/session?welcome=1')).body).toEqual(bootstrap.body);
    expect((await b.post('/v1/op/notices.mine', {})).status).toBe(200);
    // The e-mail is recorded, lower case, not verified.
    const c = await sql<{ email: string; v: string | null }>('SELECT email, email_verified_at AS v FROM auth.credentials WHERE user_id = $1', [p.id]);
    expect(c[0]).toEqual({ email: 'yasmine.essai@exemple.ma', v: null });
    // Admins see "Actif" (has a password) in the people list.
    const list = await post(app, '/v1/op/people.list', {}, admin.token);
    const row = (list.body.data as { userId: string; hasPassword: boolean; invitedUntil: string | null }[]).find((x) => x.userId === p.id)!;
    expect([row.hasPassword, row.invitedUntil]).toEqual([true, null]);
  });

  it('weak passwords: each rule refused with its reason; the sheet stays usable for set-up', async () => {
    const p = await person();
    const sheet = await issue(p.id);
    const b = new Browser();
    await b.post('/v1/web/password/login', { login: p.phone, password: sheet.temporaryPassword });
    const first = p.name.split(' ')[0]!;
    const cases: [string, string][] = [
      ['Court1!', 'too_short'],
      ['Trois mots faciles '.repeat(8), 'too_long'],
      ['motdepasse2024!', 'common'],
      ['azerty123456', 'common'],
      ['qwertyuiop12', 'sequence'],
      [`${first} ${p.phone.slice(-9)}`, 'personal'],
      ['Mosaid 2026 !!', 'common'],
      ['Mosaid Atelier A!!', 'personal'],
      ['abcabcabcabc', 'repeated'],
      ['123456789012', 'sequence'],
      [sheet.temporaryPassword, 'temporary'],
      [sheet.temporaryPassword.toLowerCase().replace(/-/g, ''), 'temporary'],
      [` ${sheet.temporaryPassword.toLowerCase()} `, 'temporary'],
    ];
    for (const [pw, reason] of cases) {
      const r = await b.post('/v1/web/setup', { email: `w${p.phone.slice(-8)}@exemple.ma`, password: keepPw(pw) });
      expect([pw, r.status, r.body]).toEqual([pw, 400, { code: 'weak_password', reason }]);
    }
    expect((await b.post('/v1/web/setup', { email: `w${p.phone.slice(-8)}@exemple.ma`, password: ownPassword() })).status).toBe(200);
  });
});

describe('brute force (T1)', () => {
  it('5 wrong -> the 6th is refused even when right (15 min); then 30 min; the counters are the password ones', async () => {
    const a = await activate();
    const other = new Browser();
    const before = passwords.verifies;
    for (let i = 0; i < 5; i++) {
      expect(await other.post('/v1/web/password/login', { login: a.p.phone, password: 'Mauvais mot de passe 1' })).toMatchObject({ status: 401, body: { code: 'invalid_login' } });
    }
    expect(passwords.verifies - before).toBe(5);
    const dummies = passwords.dummies;
    const right = await other.post('/v1/web/password/login', { login: a.p.phone, password: a.password });
    expect(right).toMatchObject({ status: 401, body: { code: 'invalid_login' } });
    expect(passwords.verifies - before).toBe(5); // locked: nothing compared, the dummy ran instead
    expect(passwords.dummies).toBe(dummies + 1);
    expect(right.setCookies).toEqual([]);
    let c = await cred(a.p.id);
    expect([c.pw_locked, c.failed_count, c.locked_at]).toEqual([true, 0, null]);
    const until = await sql<{ m: number }>(`SELECT round(extract(epoch FROM (pw_locked_until - now())) / 60)::int AS m FROM auth.credentials WHERE user_id = $1`, [a.p.id]);
    expect(until[0]!.m).toBe(15);
    // T2: still signs in with his code on his own browser.
    expect((await a.b.post('/v1/web/login', { pin: a.pin })).status).toBe(200);
    // Time over -> 5 more wrong -> 30 minutes.
    // (A fresh server: the per-identifier limit of 10 a minute would stop the 11th try here.)
    await sql(`UPDATE auth.credentials SET pw_locked_until = now() - interval '1 second' WHERE user_id = $1`, [a.p.id]);
    const app2 = makeApp();
    await app2.ready();
    try {
      for (let i = 0; i < 5; i++) {
        expect((await new Browser(() => app2).post('/v1/web/password/login', { login: a.p.phone, password: 'Mauvais mot de passe 2' })).status).toBe(401);
      }
    } finally {
      await app2.close();
    }
    const m2 = await sql<{ m: number }>(`SELECT round(extract(epoch FROM (pw_locked_until - now())) / 60)::int AS m FROM auth.credentials WHERE user_id = $1`, [a.p.id]);
    expect(m2[0]!.m).toBe(30);
    c = await cred(a.p.id);
    expect([c.failed_count, c.locked_at]).toEqual([0, null]);
  });

  it('unknown identifier and locked account: same status and body, both ran the hasher once', async () => {
    const a = await activate();
    await sql(`UPDATE auth.credentials SET pw_locked_until = now() + interval '15 minutes', pw_failed_count = 6 WHERE user_id = $1`, [a.p.id]);
    const b = new Browser();
    const d0 = passwords.dummies;
    const v0 = passwords.verifies;
    const unknown = await b.post('/v1/web/password/login', { login: '+212699999990', password: a.password });
    const d1 = passwords.dummies;
    const locked = await b.post('/v1/web/password/login', { login: a.p.phone, password: a.password });
    const notAPhone = await b.post('/v1/web/password/login', { login: 'pas un identifiant', password: a.password });
    expect(unknown).toEqual(locked);
    expect(notAPhone).toEqual(locked);
    expect(locked).toMatchObject({ status: 401, body: { code: 'invalid_login' } });
    expect([d1 - d0, passwords.dummies - d1, passwords.verifies - v0]).toEqual([1, 2, 0]);
  });

  it('20 parallel tries make at most 5 comparisons (10 are already stopped by the per-identifier limit)', async () => {
    const a = await activate();
    const fresh = makeApp();
    await fresh.ready();
    try {
      const v0 = passwords.verifies;
      const res = await Promise.all(
        Array.from({ length: 20 }, () => new Browser(() => fresh).post('/v1/web/password/login', { login: a.p.phone, password: 'Mauvais mot de passe 3' })),
      );
      expect(res.filter((r) => r.status === 401).length).toBe(10);
      expect(res.filter((r) => r.status === 429).length).toBe(10);
      expect(passwords.verifies - v0).toBe(5);
      expect((await cred(a.p.id)).pw_locked).toBe(true);
      expect((await cred(a.p.id)).pw_failed_count).toBe(10);
    } finally {
      await fresh.close();
    }
  }, 60_000);

  it('per IP: 429 after PASSWORD_IP_MAX_PER_MIN; per identifier: 429 after 10 a minute', async () => {
    const small = makeApp({ passwordIpMax: 3 });
    await small.ready();
    try {
      const b = new Browser(() => small);
      const got: number[] = [];
      for (let i = 0; i < 4; i++) got.push((await b.post('/v1/web/password/login', { login: '+212699999991', password: 'x' })).status);
      expect(got).toEqual([401, 401, 401, 429]);
    } finally {
      await small.close();
    }
    const big = makeApp();
    await big.ready();
    try {
      const got: number[] = [];
      // Same identifier written three ways: one key.
      const forms = ['+212699999992', '0699999992', '+212 6 99 99 99 92'];
      for (let i = 0; i < 11; i++) got.push((await new Browser(() => big).post('/v1/web/password/login', { login: forms[i % 3]!, password: 'x' })).status);
      expect(got.slice(0, 10).every((s) => s === 401)).toBe(true);
      expect(got[10]).toBe(429);
      // Another identifier is not held back.
      expect((await new Browser(() => big).post('/v1/web/password/login', { login: '+212699999993', password: 'x' })).status).toBe(401);
    } finally {
      await big.close();
    }
  });

  // #361: the digit script a phone is typed in never changes the per-identifier key (identifierKey -> normaliseContact):
  // wrong tries typed in Western, Arabic-Indic and Persian digits all count against the same identifier.
  it('the same phone in alternating digit scripts (Arabic-Indic, Persian, Western) hits ONE per-identifier limit', async () => {
    const script = (s: string, base: number) => s.replace(/[0-9]/g, (d) => String.fromCharCode(base + Number(d)));
    const phone = '+212699999994';
    const local = '0699999994';
    const forms = [
      phone,
      script(phone, 0x0660),
      script(local, 0x06f0),
      script(local, 0x0660),
      script(phone, 0x06f0),
      local,
    ];
    // The per-IP limit is lifted so that only the per-identifier limit can answer 429 here.
    const wide = makeApp({ passwordIpMax: 1000 });
    await wide.ready();
    try {
      const got: number[] = [];
      for (let i = 0; i < PASSWORD_LOGIN_MAX_PER_MIN; i++) {
        got.push((await new Browser(() => wide).post('/v1/web/password/login', { login: forms[i % forms.length]!, password: 'x' })).status);
      }
      expect(got).toEqual(Array(PASSWORD_LOGIN_MAX_PER_MIN).fill(401));
      // Locked out whatever script the next try is typed in.
      for (const f of forms) {
        expect((await new Browser(() => wide).post('/v1/web/password/login', { login: f, password: 'x' })).status).toBe(429);
      }
      // Another phone typed in the same scripts is not held back.
      expect((await new Browser(() => wide).post('/v1/web/password/login', { login: script('+212699999995', 0x0660), password: 'x' })).status).toBe(401);
    } finally {
      await wide.close();
    }
  });
});

describe('counters never mix (T2)', () => {
  it('wrong passwords never touch the PIN counters; wrong codes after a right password lock as today', async () => {
    const a = await activate();
    const n = new Browser();
    for (let i = 0; i < 3; i++) await n.post('/v1/web/password/login', { login: a.p.phone, password: 'Mauvais mot de passe 4' });
    expect(await cred(a.p.id)).toMatchObject({ pw_failed_count: 3, failed_count: 0, locked_at: null });
    // A right password on a new browser: a device that needs the code; 5 wrong codes lock the PIN.
    expect(await n.post('/v1/web/password/login', { login: a.p.phone, password: a.password })).toMatchObject({ status: 200, body: { next: 'pin' } });
    expect((await n.get('/v1/web/session')).body).toMatchObject({ state: 'signed_out' });
    for (let i = 0; i < 5; i++) expect((await n.post('/v1/web/login', { pin: a.pin === '111111' ? '222222' : '111111' })).status).toBe(401);
    const c = await cred(a.p.id);
    expect(c.locked_at).not.toBeNull();
    expect(c.pw_failed_count).toBe(0); // the right password reset its own counter only
    expect((await n.post('/v1/web/login', { pin: a.pin })).status).toBe(401);
  });

  it('the password is never accepted as the code, nor the code as the password', async () => {
    const a = await activate();
    expect((await a.b.post('/v1/auth/step-up', { pin: a.password })).status).toBe(400);
    expect((await a.b.post('/v1/auth/step-up', { password: a.password })).status).toBe(400);
    expect((await new Browser().post('/v1/web/password/login', { login: a.p.phone, password: a.pin })).status).toBe(401);
  });
});

describe('credential reuse and expiry (T3, T4)', () => {
  it('a sheet works once; a new sheet kills the old one; old password fails after a new sheet; set-up twice refused', async () => {
    const p = await person();
    const s1 = await issue(p.id);
    const b1 = new Browser();
    expect((await b1.post('/v1/web/password/login', { login: p.phone, password: s1.temporaryPassword })).body).toEqual({ next: 'setup' });
    expect(await new Browser().post('/v1/web/password/login', { login: p.phone, password: s1.temporaryPassword })).toMatchObject({ status: 401, body: { code: 'invalid_login' } });
    // A new sheet: the old one is dead, its set-up browser too.
    const s2 = await issue(p.id);
    expect(await b1.post('/v1/web/setup', { email: `r${p.phone.slice(-8)}@exemple.ma`, password: ownPassword() })).toMatchObject({ status: 401, body: { code: 'setup_not_allowed' } });
    expect((await b1.get('/v1/web/session')).body).toEqual({ state: 'no_device' });
    const s3 = await issue(p.id);
    expect(await new Browser().post('/v1/web/password/login', { login: p.phone, password: s2.temporaryPassword })).toMatchObject({ status: 401 });
    const b = new Browser();
    expect((await b.post('/v1/web/password/login', { login: p.phone, password: s3.temporaryPassword })).body).toEqual({ next: 'setup' });
    const pw = ownPassword();
    const email = `r${p.phone.slice(-8)}@exemple.ma`;
    expect((await b.post('/v1/web/setup', { email, password: pw })).status).toBe(200);
    expect(await b.post('/v1/web/setup', { email, password: ownPassword() })).toMatchObject({ status: 401, body: { code: 'setup_not_allowed' } });
    const pin = newPin();
    await b.post('/v1/web/pin', { pin });
    expect((await b.post('/v1/web/login', { pin })).status).toBe(200);
    // The own password works (also with the e-mail as login) ... until the admin gives a new sheet.
    expect((await new Browser().post('/v1/web/password/login', { login: email, password: pw })).body).toEqual({ next: 'pin' });
    await issue(p.id);
    expect(await new Browser().post('/v1/web/password/login', { login: email, password: pw })).toMatchObject({ status: 401, body: { code: 'invalid_login' } });
  });

  it('BUG-001: a re-issued sheet for a person who already has a PIN asks for a NEW PIN at first sign-in (PIN and its counters reset together)', async () => {
    const a = await activate();
    await sql(`UPDATE auth.credentials SET failed_count = 2, lock_count = 1, locked_at = now(), locked_until = now() + interval '1 hour' WHERE user_id = $1`, [a.p.id]);
    const before = await sql<{ pin_hash: string | null; pin_salt: string | null }>(`SELECT pin_hash, pin_salt FROM auth.credentials WHERE user_id = $1`, [a.p.id]);
    expect(before[0]!.pin_hash).not.toBeNull();
    const sheet = await issue(a.p.id);
    const row = (await sql<{ pin_hash: string | null; pin_salt: string | null; pin_set_at: string | null; failed_count: number; lock_count: number; locked_at: string | null; locked_until: string | null }>(
      `SELECT pin_hash, pin_salt, pin_set_at, failed_count, lock_count, locked_at, locked_until FROM auth.credentials WHERE user_id = $1`, [a.p.id]))[0]!;
    expect(row).toMatchObject({ pin_hash: null, pin_salt: null, pin_set_at: null, failed_count: 0, lock_count: 0, locked_at: null, locked_until: null });
    const b = new Browser();
    expect((await b.post('/v1/web/password/login', { login: a.p.phone, password: sheet.temporaryPassword })).body).toEqual({ next: 'setup' });
    const s = await b.post('/v1/web/setup', { email: `n${a.p.phone.slice(-8)}@exemple.ma`, password: ownPassword() });
    expect(s).toMatchObject({ status: 200, body: { needsPin: true } });
    const pin = newPin();
    expect((await b.post('/v1/web/pin', { pin })).status).toBe(200);
    expect((await b.post('/v1/web/login', { pin })).status).toBe(200);
  });

  it('day 8: invalid_login (counted); a new sheet works', async () => {
    const p = await person();
    const s = await issue(p.id);
    await sql(`UPDATE auth.credentials SET pw_expires_at = now() - interval '1 minute' WHERE user_id = $1`, [p.id]);
    const v0 = passwords.verifies;
    expect(await new Browser().post('/v1/web/password/login', { login: p.phone, password: s.temporaryPassword })).toMatchObject({ status: 401, body: { code: 'invalid_login' } });
    expect(passwords.verifies).toBe(v0);
    expect((await cred(p.id)).pw_failed_count).toBe(1);
    const s2 = await issue(p.id);
    expect((await new Browser().post('/v1/web/password/login', { login: p.phone, password: s2.temporaryPassword })).body).toEqual({ next: 'setup' });
  });

  it('set-up right unused 24 h = dead; unconfirmed password browser after 15 min = no_device', async () => {
    const p = await person();
    const s = await issue(p.id);
    const b = new Browser();
    await b.post('/v1/web/password/login', { login: p.phone, password: s.temporaryPassword });
    await sql(`UPDATE auth.device_secrets SET confirm_until = now() - interval '1 second' WHERE secret_hash = $1`, [sha(b.device!)]);
    expect((await b.get('/v1/web/session')).body).toEqual({ state: 'no_device' });
    expect(await b.post('/v1/web/setup', { email: `d${p.phone.slice(-8)}@exemple.ma`, password: ownPassword() })).toMatchObject({ status: 401, body: { code: 'setup_not_allowed' } });
    const a = await activate();
    const n = new Browser();
    expect((await n.post('/v1/web/password/login', { login: a.p.phone, password: a.password })).body).toEqual({ next: 'pin' });
    await sql(`UPDATE auth.device_secrets SET confirm_until = now() - interval '1 second' WHERE secret_hash = $1`, [sha(n.device!)]);
    expect((await n.get('/v1/web/session')).body).toEqual({ state: 'no_device' });
    expect((await n.post('/v1/web/login', { pin: a.pin })).status).toBe(401);
  });

  it('a 4th unconfirmed browser -> 409 too_many, no cookie', async () => {
    const a = await activate();
    for (let i = 0; i < 3; i++) expect((await new Browser().post('/v1/web/password/login', { login: a.p.phone, password: a.password })).status).toBe(200);
    const r = await new Browser().post('/v1/web/password/login', { login: a.p.phone, password: a.password });
    expect(r).toMatchObject({ status: 409, body: { code: 'too_many' } });
    expect(r.setCookies).toEqual([]);
  });

  it('a confirmed new browser leaves new_browser notices (the person and the admins)', async () => {
    const a = await activate();
    const n = new Browser();
    await n.post('/v1/web/password/login', { login: a.p.phone, password: a.password });
    expect((await n.post('/v1/web/login', { pin: a.pin })).status).toBe(200);
    const notices = await sql<{ user_id: string }>(`SELECT user_id::text AS user_id FROM auth.account_notices WHERE subject_user_id = $1 AND kind = 'new_browser'`, [a.p.id]);
    // One for the set-up browser, one for this one, each to the person + the owner + the admin.
    expect(notices.filter((x) => x.user_id === a.p.id).length).toBe(2);
    expect(notices.some((x) => x.user_id === A.userIds.owner)).toBe(true);
    // The owner's notice list answers (the new kinds are in the contract).
    const mine = await post(app, '/v1/op/notices.mine', {}, owner.token);
    expect(mine.status).toBe(200);
    expect((mine.body.data as { kind: string }[]).some((k) => k.kind === 'new_browser')).toBe(true);
    expect((mine.body.data as { kind: string }[]).some((k) => k.kind === 'account_activated')).toBe(true);
  });
});

describe('people.issue_credentials: other company, owner seat, roles, plan (T6)', () => {
  it('B user -> 404; A owner -> 403; a stronger role -> 403; shop account -> 400; two companies -> 403 other_company', async () => {
    const pb = await person(B);
    const cr = (userId: string, by: Phone = admin) => post(app, '/v1/auth/credentials', { userId }, by.token);
    expect(await cr(pb.id)).toMatchObject({ status: 404, body: { code: 'not_found' } });
    expect(await cr(A.userIds.owner)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await cr(A.userIds.owner, owner)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    const lack = await sql<{ code: string }>(
      `SELECT p.code FROM permissions p WHERE p.code NOT IN (SELECT rp.permission_code FROM role_permissions rp WHERE rp.company_id = $1 AND rp.role_id = $2) ORDER BY p.code LIMIT 1`,
      [A.companyId, A.roleIds.admin],
    );
    const role = await sql<{ id: string }>(`INSERT INTO company_roles (company_id, name) VALUES ($1, 'Direction') RETURNING id::text AS id`, [A.companyId]);
    await sql('INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, $3)', [A.companyId, role[0]!.id, lack[0]!.code]);
    const strong = await person(A);
    await sql('UPDATE memberships SET role_id = $3 WHERE company_id = $1 AND user_id = $2', [A.companyId, strong.id, role[0]!.id]);
    expect(await cr(strong.id)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    const shop = await sql<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Tablette', true) RETURNING id::text AS id`);
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, shop[0]!.id, A.roleIds.worker]);
    expect(await cr(shop[0]!.id)).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    const both = await person(A);
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [B.companyId, both.id, B.roleIds.worker]);
    expect(await cr(both.id)).toMatchObject({ status: 403, body: { code: 'other_company' } });
    // Nothing was stored for any refused call.
    const pw = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM auth.credentials WHERE user_id = ANY($1::uuid[]) AND pw_hash IS NOT NULL`, [
      [pb.id, A.userIds.owner, strong.id, both.id],
    ]);
    expect(pw[0]!.n).toBe(0);
  });

  it('every template role: allowed exactly for the owner and users.manage holders (step-up fresh)', async () => {
    const sessionsMap: Record<string, { userId: string; companyId: string; deviceId: string; pinVerifiedAt: Date }> = {};
    for (const r of ROLES) sessionsMap[r] = { userId: A.userIds[r], companyId: A.companyId, deviceId: A.deviceId, pinVerifiedAt: new Date(clock) };
    const m = makeApp({}, { sessions: fakeSessions(sessionsMap) });
    await m.ready();
    try {
      const target = await person();
      for (const r of ROLES) {
        const may = await sql<{ ok: boolean }>(
          `SELECT r.is_owner OR EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.company_id = r.company_id AND rp.role_id = r.id AND rp.permission_code = 'users.manage') AS ok
             FROM company_roles r WHERE r.id = $1`,
          [A.roleIds[r]],
        );
        const res = await m.inject({ method: 'POST', url: '/v1/auth/credentials', headers: { authorization: `Bearer ${r}` }, payload: { userId: target.id } });
        if (res.statusCode === 200) keepPw(String((res.json() as { temporaryPassword: string }).temporaryPassword));
        expect([r, res.statusCode]).toEqual([r, may[0]!.ok ? 200 : 403]);
      }
    } finally {
      await m.close();
    }
  });

  it('step-up: a PIN older than 60 minutes -> 401 pin_required (nothing hashed into the database)', async () => {
    const p = await person();
    clock += 120 * 60_000; // the clock is fixed at file start: 60 min past the window leaves room for slow runs
    try {
      expect(await post(app, '/v1/auth/credentials', { userId: p.id }, admin.token)).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    } finally {
      clock -= 120 * 60_000; // the clock is fixed at file start: 60 min past the window leaves room for slow runs
    }
    expect((await sql('SELECT 1 FROM auth.credentials WHERE user_id = $1 AND pw_hash IS NOT NULL', [p.id])).length).toBe(0);
  });

  it('read-only plan: refused (403 account_read_only)', async () => {
    const p = await person();
    const before = await sql<{ plan_state: string; trial_ends_on: string | null }>('SELECT plan_state, trial_ends_on::text FROM companies WHERE id = $1', [A.companyId]);
    await sql(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) - 5 WHERE id = $1`, [A.companyId]);
    try {
      expect(await post(app, '/v1/auth/credentials', { userId: p.id }, admin.token)).toMatchObject({ status: 403, body: { code: 'account_read_only' } });
    } finally {
      await sql('UPDATE companies SET plan_state = $2, trial_ends_on = $3::date WHERE id = $1', [A.companyId, before[0]!.plan_state, before[0]!.trial_ends_on]);
    }
  });

  it('a password-made session reads nothing of B (people.list holds A only)', async () => {
    const a = await activate();
    await sql('UPDATE memberships SET role_id = $3 WHERE company_id = $1 AND user_id = $2', [A.companyId, a.p.id, A.roleIds.admin]);
    const r = await a.b.post('/v1/op/people.list', {});
    expect(r.status).toBe(200);
    const ids = (r.body.data as { userId: string }[]).map((x) => x.userId);
    expect(ids).toContain(A.userIds.owner);
    expect(ids).not.toContain(B.userIds.owner);
  });
});

describe('step-up still required (T7)', () => {
  it('after password + code, a step-up op older than 60 min -> pin_required; connector approve too', async () => {
    const a = await activate();
    clock += 120 * 60_000; // the clock is fixed at file start: 60 min past the window leaves room for slow runs
    try {
      expect(await a.b.post('/v1/op/devices.revoke', { deviceId: randomUUID() })).toMatchObject({ status: 401, body: { code: 'pin_required' } });
      const approve = INTERNAL_REGISTRY.get('connectors.approve')!;
      expect(approve.op.stepUp).toBe(true);
      const err = await runOp({ pool, sessions: dbSessions, now: () => new Date(clock) }, approve, a.b.session!, {}).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).code).toBe('pin_required');
      // The code again (step-up) -> the op passes the step-up gate (then the database answers).
      expect((await a.b.post('/v1/auth/step-up', { pin: a.pin })).status).toBe(200);
    } finally {
      clock -= 120 * 60_000; // the clock is fixed at file start: 60 min past the window leaves room for slow runs
    }
  });
});

describe('CSRF (T8)', () => {
  it('each new route: no header, foreign Origin, cross-site -> 403 bad_origin, nothing counted', async () => {
    const a = await activate();
    const b = new Browser();
    const before = await cred(a.p.id);
    const v0 = passwords.verifies + passwords.dummies;
    const variants: Parameters<Browser['req']>[3][] = [
      { header: false },
      { origin: 'https://evil.example' },
      { extra: { 'sec-fetch-site': 'cross-site' } },
      { origin: null },
    ];
    for (const o of variants) {
      expect(await b.post('/v1/web/password/login', { login: a.p.phone, password: 'Mauvais mot de passe 5' }, o)).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
      expect(await b.post('/v1/web/setup', { email: 'x@exemple.ma', password: ownPassword() }, o)).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
      expect(await a.b.post('/v1/auth/credentials', { userId: a.p.id }, o)).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
    }
    expect((await cred(a.p.id)).pw_failed_count).toBe(before.pw_failed_count);
    expect(passwords.verifies + passwords.dummies).toBe(v0);
  });

  it('login CSRF: a cross-site form cannot sign the victim browser into another account', async () => {
    const attacker = await activate();
    const victim = await activate();
    const devBefore = victim.b.device;
    const r = await victim.b.post('/v1/web/password/login', { login: attacker.p.phone, password: attacker.password }, { header: false, origin: 'https://evil.example' });
    expect(r.status).toBe(403);
    expect(r.setCookies).toEqual([]);
    expect(victim.b.device).toBe(devBefore);
    expect((await victim.b.get('/v1/web/session')).body).toMatchObject({ state: 'signed_in', displayName: victim.p.name });
  });
});

describe('session fixation (T9)', () => {
  it('planted device and session cookies are never adopted; the browser previous device and session are revoked', async () => {
    const before = await activate(); // someone used this browser earlier
    const target = await activate();
    const b = before.b;
    const oldDev = b.device!;
    const oldSess = b.session!;
    const r = await b.post('/v1/web/password/login', { login: target.p.phone, password: target.password });
    expect(r).toMatchObject({ status: 200, body: { next: 'pin' } });
    expect(b.device).toBeDefined();
    expect(b.device).not.toBe(oldDev);
    expect(b.session).toBeUndefined(); // session cookie cleared
    // The planted (old) values open nothing.
    const replay = new Browser();
    replay.jar.set('__Host-mo_dev', oldDev);
    replay.jar.set('__Host-mo_sess', oldSess);
    expect((await replay.get('/v1/web/session')).body).toEqual({ state: 'no_device' });
    expect((await replay.post('/v1/op/notices.mine', {})).status).toBe(401);
    const rev = await sql<{ revoked: boolean }>(
      `SELECT d.revoked_at IS NOT NULL AS revoked FROM enrolled_devices d JOIN auth.device_secrets ds ON ds.device_id = d.id WHERE ds.secret_hash = $1`,
      [sha(oldDev)],
    );
    expect(rev).toEqual([{ revoked: true }]);
    // A made-up planted value is not adopted either.
    const forged = new Browser();
    forged.jar.set('__Host-mo_dev', 'A'.repeat(43));
    forged.jar.set('__Host-mo_sess', 'B'.repeat(43));
    expect((await forged.post('/v1/web/password/login', { login: target.p.phone, password: target.password })).status).toBe(200);
    expect(forged.device).not.toBe('A'.repeat(43));
    expect(forged.session).toBeUndefined();
  });

  it('a wrong password revokes nothing of the browser', async () => {
    const a = await activate();
    const r = await a.b.post('/v1/web/password/login', { login: a.p.phone, password: 'Mauvais mot de passe 6' });
    expect(r.status).toBe(401);
    expect(r.setCookies).toEqual([]);
    expect((await a.b.get('/v1/web/session')).body).toMatchObject({ state: 'signed_in' });
  });
});

describe('shared device (T10)', () => {
  it('password login on the shared-device browser -> 403 shared_device, nothing counted; the faces still show', async () => {
    const a = await activate();
    const shop = await sql<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Tablette atelier', true) RETURNING id::text AS id`);
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, shop[0]!.id, A.roleIds.worker]);
    const code = await adminEnrolment(t.db, { companyId: A.companyId, userId: shop[0]!.id, isShop: true, label: 'tablette' });
    const tab = new Browser();
    expect((await tab.post('/v1/web/enrol', { code })).status).toBe(200);
    expect((await tab.get('/v1/web/session')).body).toMatchObject({ state: 'shared' });
    const v0 = passwords.verifies + passwords.dummies;
    const r = await tab.post('/v1/web/password/login', { login: a.p.phone, password: a.password });
    expect(r).toMatchObject({ status: 403, body: { code: 'shared_device' } });
    expect(r.setCookies).toEqual([]);
    expect(passwords.verifies + passwords.dummies).toBe(v0);
    expect((await cred(a.p.id)).pw_failed_count).toBe(0);
    expect((await tab.get('/v1/web/shared/faces')).status).toBe(200);
    expect((await tab.get('/v1/web/session')).body).toMatchObject({ state: 'shared' });
  });
});

// T6 (PG 16 only, real pool): password-made sessions of A and B, 200 interleaved requests, each answer
// holds only its own company (the isolation suite's probe, with real cookie sessions).
describe.skipIf(!onPg)('isolation with password-made sessions (PG 16)', () => {
  it('200 interleaved requests: each answer holds only its own company', async () => {
    const a = await activate();
    // A person of B, activated by B's admin.
    const adminB = await ownerPhone(t, app, B.companyId, B.userIds.admin, '583922');
    const pb = await person(B);
    const sheet = await post(app, '/v1/auth/credentials', { userId: pb.id }, adminB.token);
    keepPw(String(sheet.body.temporaryPassword));
    const bb = new Browser();
    await bb.post('/v1/web/password/login', { login: pb.phone, password: String(sheet.body.temporaryPassword) });
    await bb.post('/v1/web/setup', { email: `b${pb.phone.slice(-8)}@exemple.ma`, password: ownPassword() });
    await bb.post('/v1/web/pin', { pin: '384756' });
    expect((await bb.post('/v1/web/login', { pin: '384756' })).status).toBe(200);

    const probe = defineOp({ name: 'test.companies', input: z.strictObject({}), output: z.unknown() });
    const registry: Registry = new Map(REGISTRY);
    registry.set(
      probe.name,
      registerOp(probe, {
        sql: `SELECT c.id::text AS id, current_setting('app.company_id', true) AS ctx FROM public.companies c`,
        params: () => [],
        guard: 'member',
        map: (r) => r,
      }),
    );
    const pgp = pgPool(t.url as string, 4);
    const iso = buildServer({ db: pgp, config: testConfig({ pinPepper: PEPPER }), registry, pins, passwords });
    await iso.ready();
    try {
      const who = Array.from({ length: 200 }, (_, i) => (i % 2 === 0 ? a.b : bb));
      const answers = await Promise.all(
        who.map(async (b) => {
          const res = await iso.inject({
            method: 'POST',
            url: '/v1/op/test.companies',
            headers: { 'x-mosaid-web': '1', origin: ORIGIN, cookie: `__Host-mo_dev=${b.device}; __Host-mo_sess=${b.session}` },
            payload: {},
          });
          return { mine: b === a.b ? A.companyId : B.companyId, status: res.statusCode, rows: (res.json() as { data: { id: string; ctx: string }[] }).data };
        }),
      );
      for (const x of answers) {
        expect(x.status).toBe(200);
        expect(x.rows).toEqual([{ id: x.mine, ctx: x.mine }]);
      }
    } finally {
      await iso.close();
      await pgp.end();
    }
  }, 60_000);
});

describe('STOP 1 fixes through HTTP', () => {
  it('/v1/auth/credentials checks session, step-up and right BEFORE any hash: junk / stale / worker -> zero hashes', async () => {
    const p = await person();
    const h0 = passwords.hashes;
    // A junk Bearer (no such session).
    const junk = await app.inject({ method: 'POST', url: '/v1/auth/credentials', headers: { authorization: `Bearer ${'x'.repeat(43)}` }, payload: { userId: p.id } });
    expect([junk.statusCode, (junk.json() as { code: string }).code]).toEqual([401, 'no_session']);
    // A stale PIN.
    clock += 120 * 60_000; // the clock is fixed at file start: 60 min past the window leaves room for slow runs
    try {
      expect(await post(app, '/v1/auth/credentials', { userId: p.id }, admin.token)).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    } finally {
      clock -= 120 * 60_000; // the clock is fixed at file start: 60 min past the window leaves room for slow runs
    }
    expect(passwords.hashes).toBe(h0);
    // A worker with a fresh PIN (no users.manage).
    const worker = await activate();
    const h1 = passwords.hashes;
    expect(await worker.b.post('/v1/auth/credentials', { userId: p.id })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(passwords.hashes).toBe(h1);
    // The admin with a fresh PIN: one hash, the sheet.
    const ok = await post(app, '/v1/auth/credentials', { userId: p.id }, admin.token);
    expect(ok.status).toBe(200);
    keepPw(String(ok.body.temporaryPassword));
    expect(passwords.hashes).toBe(h1 + 1);
  });

  it('every refusal takes the same database round-trips as a counted wrong try (begin + finish)', async () => {
    const a = await activate();
    let connects = 0;
    const counting: DbPool = {
      connect: async () => {
        connects++;
        return pool.connect();
      },
      end: async () => undefined,
    };
    const m = makeApp({}, { db: counting });
    await m.ready();
    try {
      const steps = async (login: string, password: string) => {
        const before = connects;
        const d0 = passwords.dummies + passwords.verifies;
        const r = await new Browser(() => m).post('/v1/web/password/login', { login, password });
        return { status: r.status, body: r.body, tx: connects - before, argon: passwords.dummies + passwords.verifies - d0 };
      };
      const wrong = await steps(a.p.phone, 'Mauvais mot de passe 7');
      const unknown = await steps('+212699999994', 'Mauvais mot de passe 7');
      const notAnId = await steps('pas un identifiant', 'Mauvais mot de passe 7');
      await sql(`UPDATE auth.credentials SET pw_locked_until = now() + interval '15 minutes' WHERE user_id = $1`, [a.p.id]);
      const locked = await steps(a.p.phone, a.password);
      const used = await (async () => {
        const q = await person();
        const s = await issue(q.id);
        await new Browser(() => m).post('/v1/web/password/login', { login: q.phone, password: s.temporaryPassword });
        return steps(q.phone, s.temporaryPassword);
      })();
      for (const x of [wrong, unknown, notAnId, locked, used]) expect(x).toEqual({ status: 401, body: { code: 'invalid_login' }, tx: 2, argon: 1 });
    } finally {
      await m.close();
    }
  });

  it('a browser whose unconfirmed device ran out revokes it when it signs in again', async () => {
    const a = await activate();
    const b = new Browser();
    expect((await b.post('/v1/web/password/login', { login: a.p.phone, password: a.password })).body).toEqual({ next: 'pin' });
    const stale = b.device!;
    await sql(`UPDATE auth.device_secrets SET confirm_until = now() - interval '1 second' WHERE secret_hash = $1`, [sha(stale)]);
    expect((await b.post('/v1/web/password/login', { login: a.p.phone, password: a.password })).body).toEqual({ next: 'pin' });
    expect(b.device).not.toBe(stale);
    const rev = await sql<{ revoked: boolean }>(
      `SELECT d.revoked_at IS NOT NULL AS revoked FROM enrolled_devices d JOIN auth.device_secrets ds ON ds.device_id = d.id WHERE ds.secret_hash = $1`,
      [sha(stale)],
    );
    expect(rev).toEqual([{ revoked: true }]);
  });
});

// 0691 GA-02: the browser is lost after the password (step 2) and before the PIN (step 3). The saved password
// in a fresh browser resumes step 3 after the same checks as any password login; that browser can only choose
// the PIN. An admin-removed PIN still answers pin_not_allowed.
describe('first sign-in resumes the PIN step (GA-02)', () => {
  /** Sheet -> password login -> own password saved; the browser is then dropped (no PIN yet). */
  async function savedPasswordNoPin(): Promise<{ p: Person; password: string; lost: Browser }> {
    const p = await person();
    const sheet = await issue(p.id);
    const lost = new Browser();
    expect((await lost.post('/v1/web/password/login', { login: p.phone, password: sheet.temporaryPassword })).body).toEqual({ next: 'setup' });
    const password = ownPassword();
    expect(await lost.post('/v1/web/setup', { email: `g${p.phone.slice(-8)}@exemple.ma`, password })).toMatchObject({ status: 200, body: { needsPin: true } });
    return { p, password, lost };
  }
  const prepare = { extra: { 'x-mosaid-setup': 'prepare' } };

  it('resume: the saved password in a fresh browser -> setup_pin; nothing opens before the PIN; then signed in', async () => {
    const { p, password } = await savedPasswordNoPin();
    const b = new Browser();
    const l = await b.post('/v1/web/password/login', { login: p.phone, password }, prepare);
    expect(l).toMatchObject({ status: 200, body: { next: 'setup_pin' } });
    expect(l.setCookies.find((c) => c.name === '__Host-mo_dev')?.raw).toMatch(/HttpOnly/);
    expect(b.session).toBeUndefined();
    expect((await b.get('/v1/web/session')).body).toMatchObject({ state: 'needs_pin' });
    // Only the PIN may be chosen: no session, no op, the PIN login says a PIN must be chosen first.
    expect(await b.post('/v1/web/login', { pin: '274819' })).toMatchObject({ status: 401, body: { code: 'new_pin_required' } });
    expect(await b.post('/v1/op/notices.mine', {})).toMatchObject({ status: 401, body: { code: 'no_session' } });
    expect(await sql('SELECT 1 FROM auth.sessions WHERE user_id = $1', [p.id])).toEqual([]);
    const pin = newPin();
    expect((await b.post('/v1/web/pin', { pin })).status).toBe(200);
    expect((await b.post('/v1/web/login', { pin })).status).toBe(200);
    expect((await b.get('/v1/web/session')).body).toMatchObject({ state: 'signed_in' });
    expect((await b.post('/v1/op/notices.mine', {})).status).toBe(200);
  });

  it('the setup_pin cookie opens no op: reads and writes 401 no_session, nothing written', async () => {
    const { p, password } = await savedPasswordNoPin();
    const b = new Browser();
    expect((await b.post('/v1/web/password/login', { login: p.phone, password })).body).toEqual({ next: 'setup_pin' });
    for (const op of ['notices.mine', 'people.list', 'me.permissions', 'notices.read']) {
      expect([op, await b.post(`/v1/op/${op}`, {})]).toMatchObject([op, { status: 401, body: { code: 'no_session' } }]);
    }
    expect(await b.post('/v1/auth/credentials', { userId: p.id })).toMatchObject({ status: 401 });
    expect(await sql('SELECT 1 FROM auth.sessions WHERE user_id = $1', [p.id])).toEqual([]);
  });

  it('never silent: the owner sees a pin_setup_resumed notice about the person (notices.mine)', async () => {
    const { p, password } = await savedPasswordNoPin();
    expect((await new Browser().post('/v1/web/password/login', { login: p.phone, password })).body).toEqual({ next: 'setup_pin' });
    const mine = await post(app, '/v1/op/notices.mine', {}, owner.token);
    expect(mine.status).toBe(200);
    const rows = (mine.body.data as { kind: string; subjectUserId: string }[]).filter((n) => n.subjectUserId === p.id);
    expect(rows.map((n) => n.kind)).toContain('pin_setup_resumed');
  });

  it('an inactive person or membership: 401 invalid_login; a suspended company: 401 pin_not_allowed; no cookie', async () => {
    const off = await savedPasswordNoPin();
    await sql('UPDATE users SET active = false WHERE id = $1', [off.p.id]);
    expect(await new Browser().post('/v1/web/password/login', { login: off.p.phone, password: off.password }))
      .toMatchObject({ status: 401, body: { code: 'invalid_login' }, setCookies: [] });
    const gone = await savedPasswordNoPin();
    await sql('UPDATE memberships SET active = false WHERE user_id = $1', [gone.p.id]);
    expect(await new Browser().post('/v1/web/password/login', { login: gone.p.phone, password: gone.password }))
      .toMatchObject({ status: 401, body: { code: 'invalid_login' }, setCookies: [] });
    const held = await savedPasswordNoPin();
    await sql(`UPDATE companies SET plan_state = 'locked' WHERE id = $1`, [A.companyId]);
    try {
      expect(await new Browser().post('/v1/web/password/login', { login: held.p.phone, password: held.password }))
        .toMatchObject({ status: 401, body: { code: 'pin_not_allowed' }, setCookies: [] });
    } finally {
      await sql(`UPDATE companies SET plan_state = 'active' WHERE id = $1`, [A.companyId]);
    }
  });

  it('an owner refused: 401 pin_not_allowed_owner (Mosaid support, not "your administrator")', async () => {
    const password = ownPassword();
    const phone = `+2126${String(phoneSeq++).padStart(8, '0')}`;
    await sql(
      `INSERT INTO auth.credentials (user_id, phone_e164, pw_hash) VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET phone_e164 = EXCLUDED.phone_e164, pw_hash = EXCLUDED.pw_hash, pin_hash = NULL, pin_salt = NULL`,
      [B.userIds.owner, phone, await passwords.hash(password)],
    );
    expect(await new Browser().post('/v1/web/password/login', { login: phone, password }, prepare))
      .toMatchObject({ status: 401, body: { code: 'pin_not_allowed_owner' }, setCookies: [] });
  });

  it('wrong password: 401 invalid_login, counted, no cookie; 5 wrong lock the right one out too', async () => {
    const { p, password } = await savedPasswordNoPin();
    const w = await new Browser().post('/v1/web/password/login', { login: p.phone, password: keepPw('pas le bon mot de passe') });
    expect(w).toMatchObject({ status: 401, body: { code: 'invalid_login' }, setCookies: [] });
    expect((await cred(p.id)).pw_failed_count).toBe(1);
    for (let i = 0; i < 4; i++) await new Browser().post('/v1/web/password/login', { login: p.phone, password: keepPw(`faux ${i} mot de passe`) });
    const right = await new Browser().post('/v1/web/password/login', { login: p.phone, password });
    expect(right).toMatchObject({ status: 401, body: { code: 'invalid_login' }, setCookies: [] });
    expect((await cred(p.id)).pw_locked).toBe(true);
  });

  it('a PIN removed by an admin keeps 401 pin_not_allowed (ask the admin), no cookie', async () => {
    const a = await activate();
    const dev = await sql<{ id: string }>('SELECT id::text AS id FROM public.enrolled_devices WHERE user_id = $1 AND revoked_at IS NULL', [a.p.id]);
    expect(dev).toHaveLength(1);
    expect((await post(app, '/v1/op/people.reset_pin', { userId: a.p.id, deviceId: dev[0]!.id }, admin.token)).status).toBe(200);
    const r = await new Browser().post('/v1/web/password/login', { login: a.p.phone, password: a.password }, prepare);
    expect(r).toMatchObject({ status: 401, body: { code: 'pin_not_allowed' }, setCookies: [] });
  });

  it('replay: after the PIN, the same password asks for it (pin); a second resumed browser can no longer choose one', async () => {
    const { p, password } = await savedPasswordNoPin();
    const one = new Browser();
    const two = new Browser();
    expect((await one.post('/v1/web/password/login', { login: p.phone, password })).body).toEqual({ next: 'setup_pin' });
    expect((await two.post('/v1/web/password/login', { login: p.phone, password })).body).toEqual({ next: 'setup_pin' });
    const pin = newPin();
    expect((await one.post('/v1/web/pin', { pin })).status).toBe(200);
    expect((await one.post('/v1/web/login', { pin })).status).toBe(200);
    expect(await two.post('/v1/web/pin', { pin: newPin() })).toMatchObject({ status: 401, body: { code: 'pin_not_allowed' } });
    expect((await two.get('/v1/web/session')).body).toMatchObject({ state: 'signed_out' });
    const three = new Browser();
    expect((await three.post('/v1/web/password/login', { login: p.phone, password })).body).toEqual({ next: 'pin' });
    expect(await three.post('/v1/web/pin', { pin: newPin() })).toMatchObject({ status: 401, body: { code: 'pin_not_allowed' } });
    expect((await three.post('/v1/web/login', { pin })).status).toBe(200);
  });
});

// Last: T12. No password or temporary password in any log line or in any stored text; the stored
// hashes only in auth.credentials.pw_hash.
describe('secrets (T12)', () => {
  it('no password in any log line of this file', () => {
    expect(logs.length).toBeGreaterThan(50);
    expect(passwordsSeen.length).toBeGreaterThan(20);
    const all = logs.join('\n');
    for (const s of passwordsSeen) {
      expect(all.includes(s), 'a password in the logs').toBe(false);
      const canonical = s.replace(/-/g, '');
      if (/^[0-9A-Z]{12}$/.test(canonical)) expect(all.includes(canonical)).toBe(false);
    }
    expect(all).not.toMatch(/argon2id\$/);
  });

  it('no password in any stored row (every text / json column of the database); hashes only in pw_hash', async () => {
    const cols = await sql<{ s: string; t: string; c: string }>(
      `SELECT n.nspname AS s, cl.relname AS t, a.attname AS c
         FROM pg_attribute a
         JOIN pg_class cl ON cl.oid = a.attrelid AND cl.relkind = 'r'
         JOIN pg_namespace n ON n.oid = cl.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_%'
          AND a.attnum > 0 AND NOT a.attisdropped
          AND a.atttypid IN ('text'::regtype, 'varchar'::regtype, 'jsonb'::regtype, 'json'::regtype, 'bpchar'::regtype)`,
    );
    expect(cols.length).toBeGreaterThan(100);
    const pats = passwordsSeen.flatMap((s) => {
      const out = [`%${s}%`];
      const canonical = s.replace(/-/g, '');
      if (/^[0-9A-Z]{12}$/.test(canonical)) out.push(`%${canonical}%`);
      return out.map((x) => x.replace(/\\/g, '\\\\').replace(/_/g, '\\_'));
    });
    const hashes = (await sql<{ h: string }>(`SELECT pw_hash AS h FROM auth.credentials WHERE pw_hash IS NOT NULL`)).map((r) => r.h);
    expect(hashes.length).toBeGreaterThan(10);
    const found: string[] = [];
    for (const { s, t: tb, c } of cols) {
      const q = `"${s}"."${tb}"`;
      const col = `"${c}"::text`;
      const hit = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM ${q} WHERE ${col} LIKE ANY($1::text[])`, [pats]);
      if (hit[0]!.n > 0) found.push(`${s}.${tb}.${c}: password`);
      if (!(s === 'auth' && tb === 'credentials' && c === 'pw_hash')) {
        const h = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM ${q} WHERE ${col} LIKE ANY($1::text[])`, [
          ['%argon2id$%', ...hashes.map((x) => `%${x.slice(-64)}%`)],
        ]);
        if (h[0]!.n > 0) found.push(`${s}.${tb}.${c}: hash`);
      }
    }
    expect(found).toEqual([]);
  }, 300_000);
});

// #361: the first sign-in with the phone typed on an Arabic keyboard (Arabic-Indic or Persian digits) = the same
// as with Western digits. Only the phone string is read as Western digits; the password is compared as typed.
describe('phone typed with Arabic-Indic digits (#361)', () => {
  const toArabic = (s: string, base = 0x0660) => s.replace(/[0-9]/g, (d) => String.fromCharCode(base + Number(d)));

  it('+212 phone with Arabic-Indic digits and the temporary password -> setup, like Western digits', async () => {
    const p = await person();
    const sheet = await issue(p.id);
    const b = new Browser();
    const l = await b.post('/v1/web/password/login', { login: toArabic(sheet.login), password: sheet.temporaryPassword });
    expect(l).toMatchObject({ status: 200, body: { next: 'setup' } });
  });

  it('a Moroccan local number with Persian digits is the same person (another sheet)', async () => {
    const p = await person();
    const sheet = await issue(p.id);
    const local = `0${p.phone.slice(4)}`;
    expect(await new Browser().post('/v1/web/password/login', { login: toArabic(local, 0x06f0), password: sheet.temporaryPassword })).toMatchObject({ status: 200, body: { next: 'setup' } });
  });

  it('a wrong password with an Arabic-digit phone is still refused (the same 401)', async () => {
    const p = await person();
    const sheet = await issue(p.id);
    const r = await new Browser().post('/v1/web/password/login', { login: toArabic(sheet.login), password: 'AAAA-BBBB-CCCC' });
    expect(r).toMatchObject({ status: 401, body: { code: 'invalid_login' } });
  });
});
