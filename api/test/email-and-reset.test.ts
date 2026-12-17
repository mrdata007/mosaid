// 0194 S4 through HTTP (plan §10 T14): the person's own e-mail (POST /v1/web/account/email, the code check
// opened to everyone, a confirmed claim beats an unconfirmed one), change password (POST /v1/web/account/
// password: step-up, counted on the password counters, old one dead after), the password reset by a
// confirmed e-mail (POST /v1/web/password/reset/*: same answer for any contact, code bound to the browser,
// 5 tries, limits shared with owner recovery, never a phone, PIN and devices untouched, 503 without a
// sender), the owner notice ops, and the STOP 2 constraint (a sleeping owner seat stays without e-mail).
// Invented people, phones, addresses and passwords only.
import { createHash } from 'node:crypto';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { makePinHasher } from '../src/auth/pin.js';
import { makePasswordHasher } from '../src/auth/password.js';
import type { RecoveryMessage } from '../src/auth/recovery.js';
import { createCompanyWithSeats, issueStaffSheet } from '../src/cli/onboarding.js';
import type { DbPool } from '../src/db.js';
import { buildServer } from '../src/server.js';
import { ownerPhone, PEPPER, post, type Phone } from './auth-helpers.js';
import { poolFor, testConfig } from './helpers.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const ORIGIN = 'https://app.test.ma';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
const logs: string[] = [];
const passwordsSeen: string[] = [];
const keepPw = (s: string) => {
  passwordsSeen.push(s);
  return s;
};
const sent: RecoveryMessage[] = [];
const sender = {
  send(m: RecoveryMessage) {
    sent.push(m);
    return Promise.resolve();
  },
};
const pins = makePinHasher(PEPPER, { cost: 1024 });
const passwords = makePasswordHasher(PEPPER);

function makeApp(withSender: boolean, over: Parameters<typeof testConfig>[0] = {}): FastifyInstance {
  return buildServer({
    db: pool,
    config: testConfig({ logLevel: 'trace', pinPepper: PEPPER, passwordIpMax: 10_000, enrolIpMax: 10_000, authIpMax: 10_000, ...over }),
    pins,
    passwords,
    recoverySender: withSender ? sender : null,
    logStream: new Writable({
      write(chunk, _enc, cb) {
        logs.push(String(chunk));
        cb();
      },
    }),
  });
}

let app: FastifyInstance;
let bare: FastifyInstance;
let admin: Phone;
const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(text, params));

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier Courriel');
  B = await seedCompany(t, 'Atelier Remise');
  pool = poolFor(t, 6);
  app = makeApp(true);
  bare = makeApp(false);
  await app.ready();
  await bare.ready();
  admin = await ownerPhone(t, app, A.companyId, A.userIds.admin, '583921');
}, 60_000);

afterAll(async () => {
  await app?.close();
  await bare?.close();
  await pool?.end();
  await t?.db.close();
});

// ---- a tiny browser: a cookie jar that follows Set-Cookie ------------------------------------------

interface Res {
  status: number;
  body: Record<string, unknown>;
  setCookies: { name: string; value: string; raw: string }[];
}

class Browser {
  jar = new Map<string, string>();
  constructor(readonly server: () => FastifyInstance = () => app) {}
  async post(url: string, payload: object = {}, o: { header?: boolean } = {}): Promise<Res> {
    const headers: Record<string, string> = { origin: ORIGIN };
    if (o.header !== false) headers['x-mosaid-web'] = '1';
    if (this.jar.size > 0) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await this.server().inject({ method: 'POST', url, headers, payload });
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
    return { status: res.statusCode, body, setCookies };
  }
  op(name: string, payload: object = {}) {
    return this.post(`/v1/op/${name}`, payload);
  }
  async session() {
    const headers: Record<string, string> = { origin: ORIGIN, 'x-mosaid-web': '1', cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ') };
    return (await this.server().inject({ method: 'GET', url: '/v1/web/session', headers })).json() as { state: string };
  }
  get sessionToken() {
    return this.jar.get('__Host-mo_sess');
  }
}

// ---- people, sheets, activation ------------------------------------------------------------------

interface Person {
  id: string;
  phone: string;
  name: string;
}
let phoneSeq = 72_000_000;
let nameSeq = 0;
const NAMES = ['Kenza Amrani', 'Youssef Lahlou', 'Meryem Sqalli', 'Karim Bennani', 'Lina Ouazzani', 'Mehdi Filali'];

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

let pwSeq = 0;
const ownPassword = () => keepPw(`Trois mots faciles ${++pwSeq} figuier-bleu`);
let pinSeq = 381_207;
const newPin = () => String(((pinSeq++ * 7) % 900_000) + 100_000);
let mailSeq = 0;
const newMail = (p = 'u') => `${p}.${++mailSeq}@exemple.ma`;

interface Active {
  p: Person;
  b: Browser;
  password: string;
  pin: string;
  email: string;
}

/** Sheet (from A's admin; an owner's from Mosaid staff) -> password login -> set-up -> PIN -> signed in. */
async function activate(p?: Person, co: SeededCompany = A): Promise<Active> {
  const who = p ?? (await person(co));
  let temp: string;
  if (co === A && p === undefined) {
    const r = await post(app, '/v1/auth/credentials', { userId: who.id }, admin.token);
    if (r.status !== 200) throw new Error(`credentials ${r.status} ${JSON.stringify(r.body)}`);
    temp = keepPw(String(r.body.temporaryPassword));
  } else {
    temp = keepPw((await issueStaffSheet(t.db, passwords, { companyId: co.companyId, userId: who.id })).temporaryPassword);
  }
  const b = new Browser();
  expect(await b.post('/v1/web/password/login', { login: who.phone, password: temp })).toMatchObject({ status: 200, body: { next: 'setup' } });
  const password = ownPassword();
  const email = newMail();
  expect(await b.post('/v1/web/setup', { email, password })).toMatchObject({ status: 200, body: { needsPin: true } });
  const pin = newPin();
  expect((await b.post('/v1/web/pin', { pin })).status).toBe(200);
  expect((await b.post('/v1/web/login', { pin })).status).toBe(200);
  return { p: who, b, password, pin, email };
}

const cred = async (id: string) =>
  (
    await sql<{
      email: string | null;
      verified: boolean;
      pw_failed_count: number;
      pw_locked: boolean;
      failed_count: number;
      locked_at: string | null;
      pin_hash: string | null;
    }>(
      `SELECT email, email_verified_at IS NOT NULL AS verified, pw_failed_count, coalesce(pw_locked_until > now(), false) AS pw_locked,
              failed_count, locked_at, pin_hash FROM auth.credentials WHERE user_id = $1`,
      [id],
    )
  )[0]!;

/** The PIN typed again more than 60 minutes ago (the step-up is stale). */
const staleStepUp = (b: Browser) =>
  sql(`UPDATE auth.sessions SET pin_verified_at = now() - interval '61 minutes' WHERE token_hash = $1`, [sha(b.sessionToken!)]);

/** Confirms a's current e-mail with the code the sender got. */
async function confirmMail(a: Active): Promise<void> {
  sent.length = 0;
  expect(await a.b.post('/v1/web/recovery/email/start')).toEqual(expect.objectContaining({ status: 200 }));
  const code = sent[0]!.code;
  expect((await a.b.post('/v1/web/recovery/email/finish', { code })).status).toBe(200);
}

const flush = () => new Promise((r) => setTimeout(r, 0));

// ---------------------------------------------------------------------------------------------------

describe('account language', () => {
  it('saves only the caller’s supported language without requiring a fresh PIN', async () => {
    const path = '/v1/web/account/language';
    expect(await new Browser().post(path, { language: 'ar' })).toMatchObject({ status: 401, body: { code: 'no_session' } });
    const { b, p } = await activate();
    const other = await person(B);
    const language = async (id: string) =>
      (await sql<{ preferred_language: string | null }>('SELECT preferred_language FROM users WHERE id = $1', [id]))[0]!.preferred_language;

    await staleStepUp(b);
    expect(await b.post(path, { language: 'ar', userId: other.id })).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    expect(await b.post(path, { language: 'en' })).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    expect(await language(p.id)).toBeNull();
    expect(await b.post(path, { language: 'ar' })).toMatchObject({ status: 200, body: { ok: true } });
    expect(await language(p.id)).toBe('ar');
    expect(await language(other.id)).toBeNull();
    expect(await b.post(path, { language: 'fr' })).toMatchObject({ status: 200, body: { ok: true } });
    expect(await language(p.id)).toBe('fr');
  });
});

describe('own e-mail (POST /v1/web/account/email)', () => {
  it('any person: PIN again, own row only; account.get shows it unconfirmed; CSRF guard; no session', async () => {
    const a = await activate();
    const mail = newMail('neuf');
    expect(await a.b.post('/v1/web/account/email', { email: mail.toUpperCase() })).toEqual(expect.objectContaining({ status: 200, body: { status: 'recorded' } }));
    expect((await a.b.op('account.get')).body).toEqual({ data: { email: mail, emailVerified: false, emailClaim: null, hasPassword: true } });
    expect((await a.b.post('/v1/web/account/email', { email: mail })).body).toEqual({ status: 'same' });
    expect((await a.b.post('/v1/web/account/email', { email: 'bob<v@y.co>' })).body).toEqual({ code: 'invalid_input' });
    await staleStepUp(a.b);
    expect(await a.b.post('/v1/web/account/email', { email: newMail() })).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    expect((await a.b.post('/v1/auth/step-up', { pin: a.pin })).status).toBe(200);
    expect((await a.b.post('/v1/web/account/email', { email: newMail() })).status).toBe(200);
    expect(await a.b.post('/v1/web/account/email', { email: newMail() }, { header: false })).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
    expect(await new Browser().post('/v1/web/account/email', { email: newMail() })).toMatchObject({ status: 401, body: { code: 'no_session' } });
  });

  it('a worker confirms his e-mail by code (the check is open to everyone); a confirmed address is taken for others', async () => {
    const a = await activate();
    await confirmMail(a);
    expect((await a.b.op('account.get')).body).toMatchObject({ data: { email: a.email, emailVerified: true } });
    const other = await activate();
    expect(await other.b.post('/v1/web/account/email', { email: a.email })).toMatchObject({ status: 409, body: { code: 'email_taken' } });
  });

  it('confirmed beats unconfirmed: the real holder claims, confirms; the other copy is only cleared and its holder told', async () => {
    const squatter = await activate();
    const real = await activate();
    const disputed = squatter.email; // typed by the squatter at his set-up, never confirmed
    expect((await real.b.post('/v1/web/account/email', { email: disputed })).body).toEqual({ status: 'claim' });
    expect((await real.b.op('account.get')).body).toMatchObject({ data: { email: real.email, emailClaim: disputed } });
    sent.length = 0;
    expect((await real.b.post('/v1/web/recovery/email/start')).status).toBe(200);
    expect(sent).toEqual([expect.objectContaining({ channel: 'email', to: disputed })]);
    expect((await real.b.post('/v1/web/recovery/email/finish', { code: sent[0]!.code })).status).toBe(200);
    expect((await real.b.op('account.get')).body).toMatchObject({ data: { email: disputed, emailVerified: true, emailClaim: null } });
    expect((await squatter.b.op('account.get')).body).toMatchObject({ data: { email: null, emailVerified: false, emailClaim: null } });
    const told = (await squatter.b.op('notices.mine')).body.data as { kind: string; subjectUserId: string }[];
    expect(told).toContainEqual(expect.objectContaining({ kind: 'email_cleared', subjectUserId: squatter.p.id }));
    // His own notices only (since 0194 a person sees the notices about himself).
    expect(told.every((n) => n.subjectUserId === squatter.p.id)).toBe(true);
  });
});

describe('change password (POST /v1/web/account/password)', () => {
  it('right current + PIN fresh: the old password is dead, the new one works; this device and others keep working; notice', async () => {
    const a = await activate();
    const next = ownPassword();
    expect(await a.b.post('/v1/web/account/password', { current: a.password, next })).toMatchObject({ status: 200, body: { ok: true } });
    expect((await a.b.session()).state).toBe('signed_in');
    const old = new Browser();
    expect(await old.post('/v1/web/password/login', { login: a.p.phone, password: a.password })).toMatchObject({ status: 401, body: { code: 'invalid_login' } });
    const fresh = new Browser();
    expect(await fresh.post('/v1/web/password/login', { login: a.p.phone, password: next })).toMatchObject({ status: 200, body: { next: 'pin' } });
    const n = (await a.b.op('notices.mine')).body.data as { kind: string }[];
    expect(n.map((x) => x.kind)).toContain('password_changed');
    // The unconfirmed browser the OLD... the new password made just now is still waiting; a second change ends it.
    const again = ownPassword();
    expect((await a.b.post('/v1/web/account/password', { current: next, next: again })).status).toBe(200);
    expect((await fresh.post('/v1/web/login', { pin: a.pin })).status).toBe(401);
    expect((await a.b.session()).state).toBe('signed_in');
  });

  it('step-up needed: a stale PIN -> 401 pin_required, nothing counted', async () => {
    const a = await activate();
    await staleStepUp(a.b);
    expect(await a.b.post('/v1/web/account/password', { current: 'nimporte quoi du tout', next: ownPassword() })).toMatchObject({
      status: 401,
      body: { code: 'pin_required' },
    });
    expect((await cred(a.p.id)).pw_failed_count).toBe(0);
  });

  it('a weak new password -> 400 weak_password + reason, nothing counted', async () => {
    const a = await activate();
    expect(await a.b.post('/v1/web/account/password', { current: a.password, next: 'court' })).toMatchObject({ status: 400, body: { code: 'weak_password', reason: 'too_short' } });
    expect(await a.b.post('/v1/web/account/password', { current: a.password, next: `${a.p.name} ${a.p.phone}` })).toMatchObject({
      status: 400,
      body: { reason: 'personal' },
    });
    expect((await cred(a.p.id)).pw_failed_count).toBe(0);
  });

  it('wrong current is counted (password counters, never the PIN): 5 wrong -> the right one refused too', async () => {
    const a = await activate();
    for (let i = 1; i <= 5; i++) {
      expect(await a.b.post('/v1/web/account/password', { current: `pas le bon ${i} du tout`, next: ownPassword() })).toMatchObject({
        status: 403,
        body: { code: 'wrong_password' },
      });
    }
    const c = await cred(a.p.id);
    expect([c.pw_failed_count, c.pw_locked, c.failed_count, c.locked_at]).toEqual([5, true, 0, null]);
    expect(await a.b.post('/v1/web/account/password', { current: a.password, next: ownPassword() })).toMatchObject({ status: 403 });
    // The session itself keeps working.
    expect((await a.b.session()).state).toBe('signed_in');
  });
});

describe('password reset by e-mail (POST /v1/web/password/reset/*)', () => {
  it('the server says whether sending is available', async () => {
    expect((await new Browser().post('/v1/web/password/reset/available')).body).toEqual({ available: true });
    expect((await new Browser(() => bare).post('/v1/web/password/reset/available')).body).toEqual({ available: false });
  });

  it('no sender: 503 recovery_unavailable before anything else', async () => {
    const b = new Browser(() => bare);
    expect(await b.post('/v1/web/password/reset/start', { contact: 'x@exemple.ma' })).toMatchObject({ status: 503, body: { code: 'recovery_unavailable' } });
    expect(await b.post('/v1/web/password/reset/finish', { code: '123456', password: ownPassword() })).toMatchObject({
      status: 503,
      body: { code: 'recovery_unavailable' },
    });
  });

  it('a few reset requests per IP and hour (RESET_IP_MAX_PER_HOUR), whatever the contact', async () => {
    const tight = makeApp(true, { resetIpMaxPerHour: 2 });
    await tight.ready();
    try {
      const b = () => new Browser(() => tight);
      expect((await b().post('/v1/web/password/reset/start', { contact: 'un@exemple.ma' })).status).toBe(200);
      expect((await b().post('/v1/web/password/reset/start', { contact: 'deux@exemple.ma' })).status).toBe(200);
      expect(await b().post('/v1/web/password/reset/start', { contact: 'trois@exemple.ma' })).toMatchObject({ status: 429, body: { code: 'rate_limited' } });
    } finally {
      await tight.close();
    }
  });

  it('the same answer for any contact; only a CONFIRMED e-mail gets a code, never a phone', async () => {
    const unconf = await activate();
    const conf = await activate();
    await confirmMail(conf);
    sent.length = 0;
    const answers = [];
    for (const contact of ['personne@exemple.ma', unconf.email, unconf.p.phone, conf.p.phone, ` ${conf.email.toUpperCase()} `]) {
      const r = await new Browser().post('/v1/web/password/reset/start', { contact });
      answers.push([r.status, r.body, r.setCookies.map((c) => c.name)]);
    }
    await flush();
    expect(new Set(answers.map((x) => JSON.stringify(x))).size).toBe(1);
    expect(answers[0]).toEqual([200, { ok: true }, ['__Host-mo_pwr']]);
    expect(sent).toEqual([expect.objectContaining({ channel: 'email', to: conf.email })]);
  });

  it('code bound to the browser, 5 tries; right -> new password; PIN and devices untouched; old password dead', async () => {
    const a = await activate();
    await confirmMail(a);
    const before = await cred(a.p.id);
    sent.length = 0;
    const b = new Browser();
    expect((await b.post('/v1/web/password/reset/start', { contact: a.email })).status).toBe(200);
    await flush();
    const code = sent[0]!.code;
    const next = ownPassword();
    // Another browser with the right code: nothing (no request cookie / another request).
    expect(await new Browser().post('/v1/web/password/reset/finish', { code, password: next })).toMatchObject({ status: 401, body: { code: 'invalid_code' } });
    const thief = new Browser();
    await thief.post('/v1/web/password/reset/start', { contact: 'quelquun@exemple.ma' });
    expect(await thief.post('/v1/web/password/reset/finish', { code, password: next })).toMatchObject({ status: 401 });
    // A weak password is refused before the code is even counted.
    expect(await b.post('/v1/web/password/reset/finish', { code, password: 'court' })).toMatchObject({ status: 400, body: { reason: 'too_short' } });
    expect(await sql(`SELECT attempts FROM auth.recoveries WHERE user_id = $1 AND purpose = 'password'`, [a.p.id])).toEqual([{ attempts: 0 }]);
    const wrong = code === '000000' ? '111111' : '000000';
    expect(await b.post('/v1/web/password/reset/finish', { code: wrong, password: next })).toMatchObject({ status: 401, body: { code: 'invalid_code' } });
    expect(await b.post('/v1/web/password/reset/finish', { code, password: next })).toMatchObject({ status: 200, body: { ok: true } });
    // No device, no session for the reset browser.
    expect((await b.session()).state).toBe('no_device');
    // PIN and the signed-in device untouched.
    const after = await cred(a.p.id);
    expect([after.pin_hash, after.failed_count, after.locked_at]).toEqual([before.pin_hash, before.failed_count, before.locked_at]);
    expect((await a.b.session()).state).toBe('signed_in');
    // Old password dead, new one works (then the PIN as usual).
    expect((await new Browser().post('/v1/web/password/login', { login: a.p.phone, password: a.password })).status).toBe(401);
    const nb = new Browser();
    expect(await nb.post('/v1/web/password/login', { login: a.email, password: next })).toMatchObject({ status: 200, body: { next: 'pin' } });
    expect((await nb.post('/v1/web/login', { pin: a.pin })).status).toBe(200);
    // Used once.
    expect((await b.post('/v1/web/password/reset/finish', { code, password: ownPassword() })).status).toBe(401);
  });

  it('5 tries per code: after 5 wrong, the right code fails', async () => {
    const a = await activate();
    await confirmMail(a);
    sent.length = 0;
    const b = new Browser();
    await b.post('/v1/web/password/reset/start', { contact: a.email });
    await flush();
    const code = sent[0]!.code;
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect((await b.post('/v1/web/password/reset/finish', { code: wrong, password: ownPassword() })).status).toBe(401);
    expect((await b.post('/v1/web/password/reset/finish', { code, password: ownPassword() })).status).toBe(401);
  });

  it('limits shared with owner recovery: 3 owner-recovery codes this hour -> no reset code', async () => {
    const o = await activate(await person(B, 'owner'), B);
    await confirmMail(o);
    // 0221: the confirmed e-mail became his route; this owner chose SMS (the test server has SMS).
    await sql(`UPDATE auth.credentials SET recovery_channel = 'sms' WHERE user_id = $1`, [o.p.id]);
    sent.length = 0;
    for (let i = 0; i < 3; i++) await new Browser().post('/v1/web/recovery/start', { contact: o.p.phone });
    await flush();
    expect(sent).toHaveLength(3);
    sent.length = 0;
    expect((await new Browser().post('/v1/web/password/reset/start', { contact: o.email })).body).toEqual({ ok: true });
    await flush();
    expect(sent).toEqual([]);
  });
});

describe('owner notice ops (notices.owner_admins, notices.owner_not_activated)', () => {
  it('owner_admins: the owner within 30 days of activation sees the other admins of HIS company; others get nothing', async () => {
    const o = await activate(await person(A, 'owner'), A);
    const list = (await o.b.op('notices.owner_admins')).body.data as { userId: string; roleName: string; isOwner: boolean }[];
    expect(list.map((x) => x.userId)).toContain(A.userIds.admin);
    expect(list.every((x) => x.userId !== o.p.id)).toBe(true);
    // No one of company B.
    const bIds = new Set(Object.values(B.userIds));
    expect(list.some((x) => bIds.has(x.userId))).toBe(false);
    // An admin, a worker: nothing.
    expect((await post(app, '/v1/op/notices.owner_admins', {}, admin.token)).body).toEqual({ data: [] });
    const w = await activate();
    expect((await w.b.op('notices.owner_admins')).body).toEqual({ data: [] });
    // Past 30 days: gone.
    // (auth.events refuses updates: triggers off for this one transaction, as company-seats.test.ts.)
    await t.asAdmin(async (q) => {
      await q(`SET LOCAL session_replication_role = replica`);
      await q(`UPDATE auth.events SET at = now() - interval '31 days' WHERE user_id = $1 AND kind = 'account_activated'`, [o.p.id]);
    });
    expect((await o.b.op('notices.owner_admins')).body).toEqual({ data: [] });
  });

  it('owner_not_activated + STOP 2: the set-up admin sees his sleeping owner (30 days); every S4 path leaves the seat without e-mail', async () => {
    const seq = String(phoneSeq++).padStart(8, '0');
    const made = await createCompanyWithSeats(t.db, passwords, {
      company: 'Societe Endormie',
      owner: { name: 'Patron Endormi', phone: `+2125${seq}` },
      admin: { name: 'Admin Reveille', phone: `+2127${seq}` },
    });
    keepPw(made.sheet.temporaryPassword);
    const b = new Browser();
    expect(await b.post('/v1/web/password/login', { login: made.sheet.login, password: made.sheet.temporaryPassword })).toMatchObject({ status: 200 });
    const adminPw = ownPassword();
    const adminMail = newMail('admin');
    expect((await b.post('/v1/web/setup', { email: adminMail, password: adminPw })).status).toBe(200);
    expect((await b.post('/v1/web/pin', { pin: '492817' })).status).toBe(200);
    expect((await b.post('/v1/web/login', { pin: '492817' })).status).toBe(200);
    expect((await b.op('notices.owner_not_activated')).body).toEqual({ data: [] });
    await sql(`UPDATE memberships SET created_at = now() - interval '31 days' WHERE user_id = $1`, [made.ownerUserId]);
    expect((await b.op('notices.owner_not_activated')).body).toEqual({ data: [expect.objectContaining({ ownerUserId: made.ownerUserId, ownerName: 'Patron Endormi' })] });
    // Another company's admin never sees it.
    expect((await post(app, '/v1/op/notices.owner_not_activated', {}, admin.token)).body).toEqual({ data: [] });
    // Every S4 path the set-up admin can call: own e-mail (own row only), its check, password change, reset.
    expect((await b.post('/v1/web/account/email', { email: newMail('patron') })).body).toEqual({ status: 'recorded' });
    sent.length = 0;
    await b.post('/v1/web/recovery/email/start');
    await b.post('/v1/web/recovery/email/finish', { code: sent[0]?.code ?? '000000' });
    expect((await b.post('/v1/web/account/password', { current: adminPw, next: ownPassword() })).status).toBe(200);
    await new Browser().post('/v1/web/password/reset/start', { contact: `+2125${seq}` });
    await new Browser().post('/v1/web/recovery/start', { contact: `+2125${seq}` });
    await b.op('account.get');
    await b.op('notices.owner_admins');
    await flush();
    const owner = await sql<{ email: string | null; email_claim: string | null; pw_hash: string | null; asleep: boolean }>(
      `SELECT c.email, c.email_claim, c.pw_hash, NOT app._seat_activated($2, $1) AS asleep FROM auth.credentials c WHERE c.user_id = $1`,
      [made.ownerUserId, made.companyId],
    );
    expect(owner).toEqual([{ email: null, email_claim: null, pw_hash: null, asleep: true }]);
    expect(sent.filter((m) => m.to === `+2125${seq}`)).toEqual([]);
    expect((await b.op('notices.owner_not_activated')).body).toMatchObject({ data: [expect.objectContaining({ ownerUserId: made.ownerUserId })] });
  });
});

describe('REVIEW STOP 3 fixes', () => {
  it('fix 2: the e-mail check start needs a fresh PIN (stale -> 401 pin_required, nothing sent); after the step-up it sends', async () => {
    const a = await activate();
    await staleStepUp(a.b);
    sent.length = 0;
    expect(await a.b.post('/v1/web/recovery/email/start')).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    expect(sent).toEqual([]);
    expect((await a.b.post('/v1/auth/step-up', { pin: a.pin })).status).toBe(200);
    expect((await a.b.post('/v1/web/recovery/email/start')).status).toBe(200);
    expect(sent).toEqual([expect.objectContaining({ channel: 'email', to: a.email })]);
    expect(await new Browser().post('/v1/web/recovery/email/start')).toMatchObject({ status: 401, body: { code: 'no_session' } });
  });

  it('fix 1: over the company cap (30 codes a day) reset / e-mail check send nothing; the owner recovery still sends', async () => {
    const C = await seedCompany(t, 'Atelier Plafond');
    const p = await person(C);
    const a = await activate(p, C);
    await confirmMail(a);
    for (let i = 0; i < 29; i++) {
      await sql(`INSERT INTO auth.events (company_id, user_id, kind) VALUES ($1, $2, 'recovery_email_code')`, [C.companyId, C.userIds.worker]);
    }
    sent.length = 0;
    const r = await new Browser().post('/v1/web/password/reset/start', { contact: a.email });
    expect([r.status, r.body]).toEqual([200, { ok: true }]);
    expect((await a.b.post('/v1/web/recovery/email/start')).status).toBe(409); // e-mail check refused too
    await flush();
    expect(sent).toEqual([]);
    // The owner's recovery is never blocked by the company cap.
    const o = await activate(await person(C, 'owner'), C);
    const before = sent.length;
    expect((await new Browser().post('/v1/web/recovery/start', { contact: o.p.phone })).body).toEqual({ ok: true });
    await flush();
    expect(sent.slice(before)).toEqual([expect.objectContaining({ channel: 'sms', to: o.p.phone })]);
  });
});

describe('secrets', () => {
  it('no password, temporary password or reset code in any log line or stored auth / client row', async () => {
    const all = logs.join('\n');
    expect(passwordsSeen.length).toBeGreaterThan(10);
    for (const p of passwordsSeen) expect(all.includes(p), `leaked ${p.slice(0, 4)}...`).toBe(false);
    const rows = JSON.stringify(
      await sql(`SELECT (SELECT json_agg(e) FROM auth.events e) AS e, (SELECT json_agg(c) FROM auth.credentials c) AS c,
                        (SELECT json_agg(r) FROM auth.recoveries r) AS r, (SELECT json_agg(x) FROM client_events x) AS x`),
    );
    for (const p of passwordsSeen) expect(rows.includes(p), `stored ${p.slice(0, 4)}...`).toBe(false);
    expect(all).not.toMatch(/__Host-mo_pwr=/);
  });
});
