// Plan 4b W4: browser login with httpOnly cookies, through HTTP.
// Attacks first-class: CSRF without the header, wrong / missing / "null" Origin, a cookie of another
// company, a revoked browser, a stale PIN for step-up, replay after logout, a plain-name cookie on a
// production server, a shop code redeemed by a browser, and no cookie value in any log line.
// Bearer clients are covered by the unchanged auth / files / isolation suites.
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { makePinHasher } from '../src/auth/pin.js';
import { enrolLink } from '../src/cli/create-company.js';
import { loadConfig, type Config } from '../src/config.js';
import type { DbPool } from '../src/db.js';
import { buildServer } from '../src/server.js';
import { countingHasher, newSecret, ownerPhone, PEPPER, post, type Phone } from './auth-helpers.js';
import { bearer, onPg, poolFor, testConfig } from './helpers.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const ORIGIN = 'https://app.test.ma';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpeg body bytes')]);

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
let dir: string;
const logs: string[] = [];
// Every secret-ish string seen in this file; none may appear in a log line.
const secrets: string[] = [];
const keep = <T extends string>(s: T): T => {
  secrets.push(s, sha(s));
  return s;
};
let clock = Date.now();
const pins = countingHasher(makePinHasher(PEPPER, { cost: 1024 }));

function makeApp(over: Partial<Config> = {}): FastifyInstance {
  return buildServer({
    db: pool,
    config: testConfig({ logLevel: 'trace', pinPepper: PEPPER, filesDir: dir, ...over }),
    pins,
    now: () => new Date(clock),
    logStream: new Writable({
      write(chunk, _enc, cb) {
        logs.push(String(chunk));
        cb();
      },
    }),
  });
}

let app: FastifyInstance;
let ownerA: Phone;
let ownerB: Phone;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  pool = poolFor(t, 4);
  dir = mkdtempSync(join(tmpdir(), 'erp-web-'));
  app = makeApp();
  await app.ready();
  ownerA = await ownerPhone(t, app, A.companyId, A.userIds.owner, keep('483920'));
  ownerB = await ownerPhone(t, app, B.companyId, B.userIds.owner, '483920');
  keep(ownerA.secret);
  keep(ownerA.token!);
  keep(ownerB.secret);
  keep(ownerB.token!);
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

// ---- a tiny browser: a cookie jar that follows Set-Cookie ------------------------------------------

interface SetCookie {
  name: string;
  value: string;
  raw: string;
}

function setCookies(header: string | string[] | undefined): SetCookie[] {
  const list = header === undefined ? [] : Array.isArray(header) ? header : [header];
  return list.map((raw) => {
    const first = raw.split(';')[0]!;
    const i = first.indexOf('=');
    return { name: first.slice(0, i), value: first.slice(i + 1), raw };
  });
}

interface Res {
  status: number;
  body: Record<string, unknown>;
  headers: Record<string, unknown>;
  cookies: SetCookie[];
}

class Browser {
  jar = new Map<string, string>();
  constructor(
    readonly server: () => FastifyInstance,
    readonly origin: string | null = ORIGIN,
  ) {}
  async req(
    method: 'GET' | 'POST',
    url: string,
    payload?: object | Buffer,
    o: { header?: boolean; origin?: string | null; extra?: Record<string, string> } = {},
  ): Promise<Res> {
    const headers: Record<string, string> = { ...(o.extra ?? {}) };
    if (o.header !== false) headers['x-mosaid-web'] = '1';
    const origin = o.origin === undefined ? this.origin : o.origin;
    if (origin !== null) headers.origin = origin;
    if (this.jar.size > 0) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (Buffer.isBuffer(payload)) headers['content-type'] = 'application/octet-stream';
    const res = await this.server().inject({ method, url, headers, ...(payload !== undefined ? { payload } : {}) });
    const cookies = setCookies(res.headers['set-cookie'] as string | string[] | undefined);
    for (const c of cookies) {
      if (/Max-Age=0\b/i.test(c.raw) || /Expires=Thu, 01 Jan 1970/i.test(c.raw)) this.jar.delete(c.name);
      else this.jar.set(c.name, keep(c.value));
    }
    let body: Record<string, unknown> = {};
    try {
      body = res.json() as Record<string, unknown>;
    } catch {
      body = {};
    }
    return { status: res.statusCode, body, headers: res.headers, cookies };
  }
  post(url: string, payload: object = {}, o?: Parameters<Browser['req']>[3]) {
    return this.req('POST', url, payload, o);
  }
  get(url: string, o?: Parameters<Browser['req']>[3]) {
    return this.req('GET', url, undefined, o);
  }
}

const browser = (origin: string | null = ORIGIN) => new Browser(() => app, origin);

/**
 * A browser enrolled for `userId` by the owner (through the API), PIN chosen, signed in. choose=false:
 * the person already has a PIN (choosing again would end his other sessions), log in with it.
 */
async function signedIn(owner: Phone, userId: string, pin: string, choose = true): Promise<Browser> {
  const r = await post(app, '/v1/auth/enrolments', { forUserId: userId, isShop: false, label: 'office PC' }, owner.token);
  expect(r.status).toBe(200);
  const b = browser();
  expect((await b.post('/v1/web/enrol', { code: keep(String(r.body.code)) })).status).toBe(200);
  if (choose) expect((await b.post('/v1/web/pin', { pin: keep(pin) })).status).toBe(200);
  expect((await b.post('/v1/web/login', { pin })).status).toBe(200);
  return b;
}

const codeFor = async (owner: Phone, userId: string, isShop = false) => {
  const r = await post(app, '/v1/auth/enrolments', { forUserId: userId, isShop, label: 'pc' }, owner.token);
  expect(r.status).toBe(200);
  return keep(String(r.body.code));
};

// ---- enrolment ------------------------------------------------------------------------------------

describe('enrol by link', () => {
  it('-> __Host-mo_dev with HttpOnly, Secure, SameSite=Strict, Path=/, no Domain, 400 days; no secret in the body; second use -> 401 invalid_code', async () => {
    const code = await codeFor(ownerA, A.userIds.ventes);
    const b = browser();
    const r = await b.post('/v1/web/enrol', { code });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ needsPin: true });
    expect(r.headers['cache-control']).toBe('no-store');
    const dev = r.cookies.find((c) => c.name === '__Host-mo_dev')!;
    expect(dev.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(dev.raw).toMatch(/; HttpOnly/);
    expect(dev.raw).toMatch(/; Secure/);
    expect(dev.raw).toMatch(/; SameSite=Strict/);
    expect(dev.raw).toMatch(/; Path=\//);
    expect(dev.raw).not.toMatch(/Domain=/i);
    expect(dev.raw).toMatch(/Max-Age=34560000/);
    expect(JSON.stringify(r.body)).not.toContain(dev.value);
    // The database keeps only the hash.
    const ds = await t.asAdmin((q) => q('SELECT 1 FROM auth.device_secrets WHERE secret_hash = $1', [sha(dev.value)]));
    expect(ds).toHaveLength(1);

    const again = await browser().post('/v1/web/enrol', { code });
    expect(again).toMatchObject({ status: 401, body: { code: 'invalid_code' } });
    expect(again.cookies).toEqual([]);
  });

  // 0155: a browser may now become the company's shared device with the shop account's code
  // (face tiles + each person's own PIN, face-login.test.ts). Single use like every code.
  it("a shop account's code -> this browser is the shared device (no PIN to choose); the code is then used", async () => {
    let shopUser = '';
    await t.asAdmin(async (q) => {
      const u = await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('shop A', true) RETURNING id::text AS id`);
      shopUser = u[0]!.id;
      await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, shopUser, A.roleIds.worker]);
    });
    const code = await codeFor(ownerA, shopUser, true);
    const b = browser();
    expect(await b.post('/v1/web/enrol', { code })).toMatchObject({ status: 200, body: { needsPin: false } });
    expect((await b.get('/v1/web/session')).body).toEqual({ state: 'shared', displayName: 'shop A' });
    expect((await post(app, '/v1/auth/enrol', { code, deviceSecret: newSecret() })).status).toBe(401);
  });

  it('a device secret in the body, or an 8-digit code -> 400 invalid_input', async () => {
    const code = await codeFor(ownerA, A.userIds.ventes);
    expect((await browser().post('/v1/web/enrol', { code, deviceSecret: newSecret() })).status).toBe(400);
    expect((await browser().post('/v1/web/enrol', { code: '12345678' })).status).toBe(400);
  });

  it('CSRF: no X-Mosaid-Web header, a foreign / missing / "null" Origin -> 403 bad_origin and the code stays usable', async () => {
    const code = await codeFor(ownerA, A.userIds.ventes);
    const cases: Parameters<Browser['req']>[3][] = [
      { header: false },
      { origin: 'https://evil.test.ma' },
      { origin: 'https://app.test.ma.evil.com' },
      { origin: 'http://app.test.ma' },
      { origin: null },
      { origin: 'null' },
    ];
    for (const o of cases) {
      const r = await browser().post('/v1/web/enrol', { code }, o);
      expect(r, JSON.stringify(o)).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
      expect(r.cookies).toEqual([]);
    }
    expect((await browser().post('/v1/web/enrol', { code })).status).toBe(200);
  });
});

// ---- PIN, login, session state ---------------------------------------------------------------------

describe('choose PIN, log in, session state', () => {
  it('no_device -> needs_pin -> (weak PIN refused) -> signed_out -> signed_in; session cookie flags; no token in the body', async () => {
    const b = browser();
    expect((await b.get('/v1/web/session')).body).toEqual({ state: 'no_device' });
    await b.post('/v1/web/enrol', { code: await codeFor(ownerA, A.userIds.achats) });
    const s1 = await b.get('/v1/web/session');
    expect(s1.body).toEqual({ state: 'needs_pin', displayName: expect.any(String) });
    expect(s1.headers['cache-control']).toBe('no-store');
    expect(await b.post('/v1/web/pin', { pin: '123456' })).toMatchObject({ status: 400, body: { code: 'weak_pin' } });
    expect(await b.post('/v1/web/pin', { pin: keep('580214') })).toMatchObject({ status: 200, body: { ok: true } });
    expect((await b.get('/v1/web/session')).body.state).toBe('signed_out');
    // A second PIN choice is refused (the right closed).
    expect(await b.post('/v1/web/pin', { pin: '580215' })).toMatchObject({ status: 401, body: { code: 'pin_not_allowed' } });

    const l = await b.post('/v1/web/login', { pin: '580214' });
    expect(l.status).toBe(200);
    expect(l.body).toEqual({ expiresInSeconds: 43200 });
    const sess = l.cookies.find((c) => c.name === '__Host-mo_sess')!;
    expect(sess.raw).toMatch(/; HttpOnly/);
    expect(sess.raw).toMatch(/; Secure/);
    expect(sess.raw).toMatch(/; SameSite=Strict/);
    expect(sess.raw).toMatch(/; Path=\//);
    expect(sess.raw).toMatch(/Max-Age=43200/);
    expect(sess.raw).not.toMatch(/Domain=/i);
    expect(JSON.stringify(l.body)).not.toContain(sess.value);
    // The device cookie is renewed at login.
    expect(l.cookies.find((c) => c.name === '__Host-mo_dev')?.raw).toMatch(/Max-Age=34560000/);
    expect((await b.get('/v1/web/session')).body.state).toBe('signed_in');
  });

  it('GET /v1/web/session: without the header -> 403; a foreign Origin -> 403; no Origin (same-origin GET) -> 200', async () => {
    const b = browser();
    expect(await b.get('/v1/web/session', { header: false })).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
    expect(await b.get('/v1/web/session', { origin: 'https://evil.test.ma' })).toMatchObject({ status: 403 });
    expect((await b.get('/v1/web/session', { origin: null })).status).toBe(200);
  });

  it('login without a device cookie, or with a made-up one -> 401 invalid_login; pin without one -> 401 pin_not_allowed', async () => {
    expect(await browser().post('/v1/web/login', { pin: '580214' })).toMatchObject({ status: 401, body: { code: 'invalid_login' } });
    expect(await browser().post('/v1/web/pin', { pin: '580214' })).toMatchObject({ status: 401, body: { code: 'pin_not_allowed' } });
    const b = browser();
    b.jar.set('__Host-mo_dev', newSecret());
    expect(await b.post('/v1/web/login', { pin: '580214' })).toMatchObject({ status: 401, body: { code: 'invalid_login' } });
    expect((await b.get('/v1/web/session')).body).toEqual({ state: 'no_device' });
  });

  it('5 wrong PINs lock exactly as the phone path: 4 wrong then right ok; 5 wrong -> locked, not compared, same 401; sessions end', async () => {
    const pin = keep('364071');
    const b = await signedIn(ownerA, A.userIds.production, pin);
    for (let i = 0; i < 4; i++) expect((await b.post('/v1/web/login', { pin: '364072' })).status).toBe(401);
    expect((await b.post('/v1/web/login', { pin })).status).toBe(200);
    const c = await t.asAdmin((q) => q<{ n: number }>('SELECT failed_count AS n FROM auth.credentials WHERE user_id = $1', [A.userIds.production]));
    expect(c[0]!.n).toBe(0);
    const wrong = [];
    for (let i = 0; i < 5; i++) wrong.push(await b.post('/v1/web/login', { pin: '364072' }));
    const before = pins.verifies;
    const locked = await b.post('/v1/web/login', { pin });
    expect(pins.verifies).toBe(before);
    expect({ status: locked.status, body: locked.body }).toEqual({ status: wrong[0]!.status, body: wrong[0]!.body });
    expect(locked.body).toEqual({ code: 'invalid_login' });
    expect(await b.post('/v1/op/me.permissions')).toMatchObject({ status: 401, body: { code: 'no_session' } });
    // Locked is not told apart from signed out.
    expect((await b.get('/v1/web/session')).body.state).toBe('signed_out');
  });

  it('per-browser rate limit on login (device cookie) -> 429 rate_limited', async () => {
    const limited = makeApp({ authDeviceMax: 2 });
    await limited.ready();
    try {
      const b = await signedIn(ownerA, A.userIds.magasin, keep('702519'));
      const lb = new Browser(() => limited);
      lb.jar = new Map(b.jar);
      const answers = [];
      for (let i = 0; i < 3; i++) answers.push((await lb.post('/v1/web/login', { pin: '702519' })).status);
      expect(answers).toEqual([200, 200, 429]);
    } finally {
      await limited.close();
    }
  });
});

// ---- cookie-authenticated operations ---------------------------------------------------------------

describe('operations with the session cookie', () => {
  let b: Browser;
  beforeAll(async () => {
    b = await signedIn(ownerA, A.userIds.finance, keep('815204'));
  });

  it('header + listed Origin -> 200', async () => {
    const r = await b.post('/v1/op/me.company');
    expect(r.status).toBe(200);
    expect((r.body.data as { id?: string }).id ?? r.body.data).toBeTruthy();
  });

  it('CSRF: without the header, a foreign / missing Origin -> 403 bad_origin, and the op never runs', async () => {
    for (const o of [{ header: false }, { origin: 'https://evil.test.ma' }, { origin: null }] as const) {
      expect(await b.post('/v1/op/me.permissions', {}, o), JSON.stringify(o)).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
    }
  });

  it('Bearer clients unchanged: with a Bearer header the cookie is ignored and no web header is needed', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/op/me.permissions',
      headers: { ...bearer(ownerB.token!), cookie: `__Host-mo_sess=${b.jar.get('__Host-mo_sess')}`, 'content-type': 'application/json' },
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    // ownerB's permissions (owner: every code), not the finance person's.
    expect((res.json() as { data: string[] }).data.length).toBeGreaterThan(30);
  });

  it('a plain-name cookie (mo_sess) is not read by a production server', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/op/me.permissions',
      headers: { cookie: `mo_sess=${b.jar.get('__Host-mo_sess')}`, 'x-mosaid-web': '1', origin: ORIGIN, 'content-type': 'application/json' },
      payload: {},
    });
    expect(res.json()).toEqual({ code: 'no_session' });
  });

  it('step-up via cookie: stale PIN -> 401 pin_required; step-up without the header -> 403; with it -> ok, op runs', async () => {
    const owner = await signedIn(ownerA, A.userIds.owner, '483920', false); // his PIN, new browser
    const target = randomUUID();
    clock += 120 * 60 * 1000; // fixed clock: well past the 60-minute window
    try {
      expect(await owner.post('/v1/op/devices.revoke', { deviceId: target })).toMatchObject({ status: 401, body: { code: 'pin_required' } });
      expect(await owner.post('/v1/auth/step-up', { pin: '483920' }, { header: false })).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
      const s = await owner.post('/v1/auth/step-up', { pin: '483920' });
      expect(s).toMatchObject({ status: 200, body: { ok: true } });
      expect(s.headers['cache-control']).toBe('no-store');
    } finally {
      clock -= 120 * 60 * 1000; // fixed clock: well past the 60-minute window
    }
    // Fresh again in real time: the op itself runs (unknown device -> 404 from the database).
    expect(await owner.post('/v1/op/devices.revoke', { deviceId: target })).toMatchObject({ status: 404, body: { code: 'not_found' } });
    // Wrong PIN in step-up counts like the phone path.
    expect(await owner.post('/v1/auth/step-up', { pin: '000001' })).toMatchObject({ status: 401, body: { code: 'invalid_login' } });
    expect((await owner.post('/v1/auth/step-up', { pin: '483920' })).status).toBe(200);
  });

  it('logout -> session cookie cleared (Secure, Path=/), device cookie kept; the old cookie replayed -> 401', async () => {
    const x = await signedIn(ownerA, A.userIds.rh, keep('927350'));
    const old = x.jar.get('__Host-mo_sess')!;
    expect(await x.post('/v1/web/logout', {}, { header: false })).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
    const r = await x.post('/v1/web/logout');
    expect(r).toMatchObject({ status: 200, body: { ok: true } });
    const cleared = r.cookies.find((c) => c.name === '__Host-mo_sess')!;
    expect(cleared.value).toBe('');
    expect(cleared.raw).toMatch(/Max-Age=0/);
    expect(cleared.raw).toMatch(/; Secure/);
    expect(cleared.raw).toMatch(/; Path=\//);
    expect(r.cookies.find((c) => c.name === '__Host-mo_dev')).toBeUndefined();
    expect(x.jar.has('__Host-mo_dev')).toBe(true);
    expect(await x.post('/v1/op/me.permissions')).toMatchObject({ status: 401, body: { code: 'no_session' } });
    expect((await x.get('/v1/web/session')).body.state).toBe('signed_out');
    // Replay of the old value.
    x.jar.set('__Host-mo_sess', old);
    expect(await x.post('/v1/op/me.permissions')).toMatchObject({ status: 401, body: { code: 'no_session' } });
    // Log in again on the same browser.
    expect((await x.post('/v1/web/login', { pin: '927350' })).status).toBe(200);
    expect((await x.post('/v1/op/me.permissions')).status).toBe(200);
  });

  it('revoked browser -> GET /v1/web/session = no_device, ops 401, login 401', async () => {
    const x = await signedIn(ownerA, A.userIds.checker, keep('640281'));
    const list = await post(app, '/v1/op/devices.list', {}, ownerA.token);
    const dev = (list.body.data as { id: string; userId: string | null; revokedAt: string | null }[]).find(
      (d) => d.userId === A.userIds.checker && d.revokedAt === null,
    )!;
    // ownerA's phone PIN check is fresh (login in beforeAll is older than 5 minutes only if slow).
    await post(app, '/v1/auth/step-up', { pin: '483920' }, ownerA.token);
    expect((await post(app, '/v1/op/devices.revoke', { deviceId: dev.id }, ownerA.token)).status).toBe(200);
    expect((await x.get('/v1/web/session')).body).toEqual({ state: 'no_device' });
    expect((await x.post('/v1/op/me.permissions')).status).toBe(401);
    expect((await x.post('/v1/web/login', { pin: '640281' })).status).toBe(401);
  });

  it("a session cookie of company B never reads company A's data (ops run in B, files of A are 404)", async () => {
    const bb = await signedIn(ownerB, B.userIds.office, keep('319574'));
    const company = await bb.post('/v1/op/me.company');
    expect(company.status).toBe(200);
    expect(JSON.stringify(company.body)).not.toContain(A.companyId);
    // A's file, uploaded by A's owner (Bearer).
    const id = randomUUID();
    const up = await app.inject({
      method: 'POST',
      url: `/v1/files?id=${id}&kind=catalog`,
      headers: { ...bearer(ownerA.token!), 'content-type': 'application/octet-stream' },
      payload: JPEG,
    });
    expect(up.statusCode).toBe(200);
    expect((await bb.get(`/v1/files/${id}`, { header: false, origin: null })).status).toBe(404);
  });

  it('<img>-style GET /v1/files/:id: cookie alone (no header, no Origin) -> 200 with CORP same-origin; a foreign Origin -> 403', async () => {
    const id = randomUUID();
    const up = await b.post(`/v1/files?id=${id}&kind=catalog`, JPEG);
    expect(up.status).toBe(200);
    const img = await b.get(`/v1/files/${id}`, { header: false, origin: null });
    expect(img.status).toBe(200);
    expect(img.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(img.headers['content-type']).toBe('image/jpeg');
    expect(await b.get(`/v1/files/${id}`, { header: false, origin: 'https://evil.test.ma' })).toMatchObject({ status: 403 });
    // Upload with the cookie but without the header -> 403 before the body is read.
    expect(await b.req('POST', `/v1/files?id=${randomUUID()}&kind=catalog`, JPEG, { header: false })).toMatchObject({
      status: 403,
      body: { code: 'bad_origin' },
    });
  });

  it('enrolments via cookie (admin in a browser makes a link code) needs the header too', async () => {
    const owner = await signedIn(ownerA, A.userIds.owner, '483920', false);
    const body = { forUserId: A.userIds.driver, isShop: false, label: 'PC' };
    expect(await owner.post('/v1/auth/enrolments', body, { header: false })).toMatchObject({ status: 403 });
    const r = await owner.post('/v1/auth/enrolments', body);
    expect(r.status).toBe(200);
    keep(String(r.body.code));
    expect(r.headers['cache-control']).toBe('no-store');
  });
});

// ---- dev mode, headers, config, logs ---------------------------------------------------------------

describe('dev mode (COOKIE_SECURE=false, loopback only)', () => {
  it('plain names, no Secure, still HttpOnly + SameSite=Strict + Path=/; a __Host- cookie is not read there', async () => {
    const dev = makeApp({ cookieSecure: false, webOrigins: ['http://localhost:5173'] });
    await dev.ready();
    try {
      const b = new Browser(() => dev, 'http://localhost:5173');
      const r = await b.post('/v1/web/enrol', { code: await codeFor(ownerA, A.userIds.worker) });
      expect(r.status).toBe(200);
      const c = r.cookies.find((x) => x.name === 'mo_dev')!;
      expect(c.raw).toMatch(/; HttpOnly/);
      expect(c.raw).toMatch(/; SameSite=Strict/);
      expect(c.raw).toMatch(/; Path=\//);
      expect(c.raw).not.toMatch(/Secure/);
      expect((await b.get('/v1/web/session')).body.state).toBe('needs_pin');
      const prodNames = new Browser(() => dev, 'http://localhost:5173');
      prodNames.jar.set('__Host-mo_dev', b.jar.get('mo_dev')!);
      expect((await prodNames.get('/v1/web/session')).body).toEqual({ state: 'no_device' });
    } finally {
      await dev.close();
    }
  });

  it('config: COOKIE_SECURE=false off loopback, an origin with a path, or plain http off loopback -> config_invalid naming the variable', () => {
    const base = { DATABASE_URL: 'postgres://x/y', PIN_PEPPER: 'p'.repeat(40), FILES_MASTER_KEY: Buffer.alloc(32, 7).toString('base64') }; // test key, not a secret
    expect(() => loadConfig({ ...base, COOKIE_SECURE: 'false' })).toThrow(/COOKIE_SECURE/);
    expect(() => loadConfig({ ...base, COOKIE_SECURE: 'false', HOST: '127.0.0.1' })).not.toThrow();
    expect(() => loadConfig({ ...base, WEB_ORIGINS: 'https://app.mosaid.ma/' })).toThrow(/WEB_ORIGINS/);
    expect(() => loadConfig({ ...base, WEB_ORIGINS: 'http://app.mosaid.ma' })).toThrow(/WEB_ORIGINS/);
    expect(() => loadConfig({ ...base, WEB_ORIGINS: '*' })).toThrow(/WEB_ORIGINS/);
    const c = loadConfig({ ...base, WEB_ORIGINS: 'https://app.mosaid.ma, http://localhost:5173' });
    expect(c.webOrigins).toEqual(['https://app.mosaid.ma', 'http://localhost:5173']);
    expect(c.cookieSecure).toBe(true);
    expect(loadConfig(base).webOrigins).toEqual([]);
  });

  it('no WEB_ORIGINS configured -> every browser request is refused', async () => {
    const none = makeApp({ webOrigins: [] });
    await none.ready();
    try {
      const r = await new Browser(() => none).post('/v1/web/enrol', { code: newSecret() });
      expect(r).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
    } finally {
      await none.close();
    }
  });
});

describe('review fixes (W4 review)', () => {
  it('file GET: cookie -> Cache-Control private, no-cache + Vary: Cookie; Bearer (phones) keeps the year-long cache', async () => {
    const b = await signedIn(ownerA, A.userIds.ventes, keep('274915'));
    const id = randomUUID();
    expect((await b.post(`/v1/files?id=${id}&kind=catalog`, JPEG)).status).toBe(200);
    const viaCookie = await b.get(`/v1/files/${id}`, { header: false, origin: null });
    expect(viaCookie.status).toBe(200);
    expect(viaCookie.headers['cache-control']).toBe('private, no-cache');
    expect(viaCookie.headers.vary).toBe('Cookie');
    const viaBearer = await app.inject({ method: 'GET', url: `/v1/files/${id}`, headers: bearer(ownerA.token!) });
    expect(viaBearer.statusCode).toBe(200);
    expect(viaBearer.headers['cache-control']).toBe('private, max-age=31536000, immutable');
  });

  it('Sec-Fetch-Site: cross-site with a cookie -> 403 bad_origin (GET <img> and POST); same-origin passes; Bearer unaffected', async () => {
    const b = await signedIn(ownerA, A.userIds.magasin, keep('385026'));
    const cross = { extra: { 'sec-fetch-site': 'cross-site' } };
    expect(await b.post('/v1/op/me.permissions', {}, cross)).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
    expect(await b.get('/v1/web/session', cross)).toMatchObject({ status: 403 });
    expect(await b.get(`/v1/files/${randomUUID()}`, { header: false, origin: null, ...cross })).toMatchObject({ status: 403 });
    expect((await b.post('/v1/op/me.permissions', {}, { extra: { 'sec-fetch-site': 'same-origin' } })).status).toBe(200);
    const phone = await app.inject({
      method: 'POST',
      url: '/v1/op/me.permissions',
      headers: { ...bearer(ownerA.token!), 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
      payload: {},
    });
    expect(phone.statusCode).toBe(200);
  });

  it('re-enrolling a browser that holds a device cookie revokes the old device (and its session); a junk code revokes nothing', async () => {
    const b = await signedIn(ownerA, A.userIds.office, keep('617340'));
    const oldDev = b.jar.get('__Host-mo_dev')!;
    const oldDevice = await t.asAdmin((q) =>
      q<{ id: string }>('SELECT device_id::text AS id FROM auth.device_secrets WHERE secret_hash = $1', [sha(oldDev)]),
    );
    // A junk code: 401, the old device stays.
    expect((await b.post('/v1/web/enrol', { code: newSecret() })).status).toBe(401);
    expect((await b.get('/v1/web/session')).body.state).toBe('signed_in');
    const r = await b.post('/v1/web/enrol', { code: await codeFor(ownerA, A.userIds.office) });
    expect(r.status).toBe(200);
    expect(b.jar.get('__Host-mo_dev')).not.toBe(oldDev);
    const row = await t.asAdmin((q) =>
      q<{ revoked: boolean }>('SELECT revoked_at IS NOT NULL AS revoked FROM enrolled_devices WHERE id = $1', [oldDevice[0]!.id]),
    );
    expect(row[0]!.revoked).toBe(true);
    const stale = new Browser(() => app);
    stale.jar.set('__Host-mo_dev', oldDev);
    expect((await stale.get('/v1/web/session')).body).toEqual({ state: 'no_device' });
  });

  it('config: COOKIE_SECURE=false refused with NODE_ENV=production, TRUST_PROXY=true, or a WEB_ORIGINS entry that is not http loopback', () => {
    const dev = { DATABASE_URL: 'postgres://x/y', PIN_PEPPER: 'p'.repeat(40), HOST: '127.0.0.1', COOKIE_SECURE: 'false' };
    expect(() => loadConfig({ ...dev, WEB_ORIGINS: 'http://localhost:5173' })).not.toThrow();
    expect(() => loadConfig({ ...dev, NODE_ENV: 'production' })).toThrow(/COOKIE_SECURE/);
    expect(() => loadConfig({ ...dev, TRUST_PROXY: 'true' })).toThrow(/COOKIE_SECURE/);
    expect(() => loadConfig({ ...dev, WEB_ORIGINS: 'https://app.mosaid.ma' })).toThrow(/COOKIE_SECURE/);
    expect(() => loadConfig({ ...dev, WEB_ORIGINS: 'http://localhost:5173,https://app.mosaid.ma' })).toThrow(/COOKIE_SECURE/);
    // Production mode itself is unaffected.
    expect(() => loadConfig({ ...dev, COOKIE_SECURE: 'true', HOST: '0.0.0.0', NODE_ENV: 'production', TRUST_PROXY: 'true', WEB_ORIGINS: 'https://app.mosaid.ma', FILES_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'), PORTAL_DATABASE_URL: 'postgres://erp_portal:x@db:5432/erp' })).not.toThrow(); // test key (0064 F3) + portal pool (W5-7)
  });

  it('dev mode logs a startup warning', async () => {
    const before = logs.length;
    const dev = makeApp({ cookieSecure: false, webOrigins: ['http://localhost:5173'] });
    await dev.ready();
    await dev.close();
    expect(logs.slice(before).join('\n')).toMatch(/cookie_secure_off/);
  });

  // 0101 adds /v1/check-photos/:checkId/:which (REVIEW STOP): same scope and headers as /v1/files/:id
  // (session first, CSP sandbox, nosniff, CORP same-origin, no-store); text.check + a waiting check.
  // 0155 adds /v1/web/shared/faces and /v1/shared-faces/:id (REVIEW STOP): the shared device's tiles and
  // a tile's photo, device cookie only, read-only, nothing for a browser that is not the shop device
  // (face-login.test.ts); the photo with CSP sandbox, nosniff, CORP same-origin, no-store.
  // 0195 adds /v1/imports/:id/report and /v1/imports/templates/:target (REVIEW STOP 2): read-only
  // downloads (no write, ROLLBACK), session cookie or Bearer, the CSRF guard as every route, then
  // data.import / author / pack in the database; attachment, CSP sandbox, nosniff, no-store.
  it('import downloads with a cookie: cross-site -> 403 bad_origin; same-origin -> the import rules (no data.import -> 403), with the download headers', async () => {
    const b = await signedIn(ownerA, A.userIds.magasin, keep('583061'));
    const url = `/v1/imports/${randomUUID()}/report`;
    expect(await b.get(url, { extra: { 'sec-fetch-site': 'cross-site' } })).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
    expect(await b.get(url, { origin: 'https://evil.example' })).toMatchObject({ status: 403 });
    const r = await b.get(url, { extra: { 'sec-fetch-site': 'same-origin' } });
    expect(r).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(r.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['cache-control']).toBe('no-store');
    expect((await browser().get(url)).status).toBe(401);
  });

  it('GET routes are exactly the reviewed list (a new GET must be reviewed: cookies make GETs authenticated)', async () => {
    const gets: string[] = [];
    const probe = makeApp();
    probe.addHook('onRoute', (r) => {
      const methods = Array.isArray(r.method) ? r.method : [r.method];
      if (methods.includes('GET')) gets.push(r.url);
    });
    await probe.ready();
    await probe.close();
    expect([...new Set(gets)].sort()).toEqual([
      '/api/v1/pmmp/priors', // authenticated, company-scoped, read-only
      '/healthz',
      '/v1/check-photos/:checkId/:which',
      '/v1/files/:id',
      '/v1/imports/:id/report',
      '/v1/imports/templates/:target',
      '/v1/invoices/:id/ubl', // immutable issued snapshot, local XML attachment, no submission
      // W5-7 Customer portal (1250-1255): isolated cookie (__Host-mo_portal) + X-Mosaid-Portal/portalOrigins CSRF guard, read/download only.
      '/v1/portal/documents',
      '/v1/portal/documents/:id/download',
      '/v1/portal/invoices',
      '/v1/portal/invoices/:id',
      '/v1/portal/invoices/:id/pdf',
      '/v1/portal/logo',
      '/v1/portal/me',
      '/v1/portal/payments',
      '/v1/portal/public/:portalCode',
      '/v1/portal/statement',
      // 1610 free guide 2027 form: public, no session, no cookie read, no tenant data; exact Origin check, per-IP limit; answers only a short-lived signed form token (30 min, used once), or 404 while the feature is off.
      '/v1/public/guide-leads/token',
      // W5-5c (1221): public per-company upload link metadata, no session, no cookie read; returns company display name + label + maxFileBytes only (no-store, no-referrer, noindex).
      '/v1/public/inbox-upload/:token',
      // Automatic e-mails (2026-11-20): public, no session, no cookie read; GET only shows a form and changes nothing.
      '/v1/public/mail-unsubscribe',
      // 1481 Ops status: read-only operational aggregates & heartbeats for n8n workflow 16; no cookies/sessions, no tenant data, no CORS, Cache-Control: no-store, X-Mosaid-Key (N8N_OPS_STATUS_KEY) timing-safe protected, 404 when key unset.
      '/v1/public/ops-status',
      // 1480 self sign-up: public, no session, no cookie read; answers only { enabled: true, aiData } (1522: the published 'ai_data' text, no tenant data) or 404 when the switch is OFF (no-store).
      '/v1/public/signup/status',
      // 1459 « Actualités »: public, no session, no cookie read; only the published marketing posts (slug, title, text, feature, sources, date; no id, no status, no tenant data); Cache-Control public 5 min; CORS for the site origins only.
      '/v1/public/site-posts',
      '/v1/shared-faces/:id',
      '/v1/web/session',
      '/v1/web/shared/faces',
      // 1581/1584 WhatsApp Business Cloud API webhook verification: public, no session, no cookie read, no tenant data; 404 when WHATSAPP_WEBHOOK=off, timing-safe hub.verify_token check + per-IP rate limit + no-store when on.
      '/webhooks/whatsapp',
    ]);
  });
});

describe('answers and logs', () => {
  it('Cache-Control: no-store on /v1/auth/* (phones too) and /v1/web/* answers, errors included', async () => {
    const r1 = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { deviceSecret: newSecret(), pin: '000000' } });
    expect(r1.statusCode).toBe(401);
    expect(r1.headers['cache-control']).toBe('no-store');
    const r2 = await browser().post('/v1/web/login', { pin: '1' });
    expect(r2.status).toBe(400);
    expect(r2.headers['cache-control']).toBe('no-store');
  });

  it('no cookie value, secret, token, code or PIN (or their hashes) in any log line of this file', () => {
    expect(logs.length).toBeGreaterThan(20);
    const all = logs.join('\n');
    // Short all-digit secrets (PINs) are matched as whole numbers only: a 6-digit PIN can turn up
    // by chance inside a timestamp or a request id, which is not a leak.
    const leaked = (s: string) => (/^\d{1,8}$/.test(s) ? new RegExp(`(?<!\\d)${s}(?!\\d)`).test(all) : all.includes(s));
    for (const s of secrets) expect(leaked(s), `leaked ${s.slice(0, 6)}...`).toBe(false);
    expect(all).not.toMatch(/__Host-mo_(dev|sess)=/);
  });
});

describe('server commands print a link for a computer', () => {
  it('enrolLink puts the code in the fragment', () => {
    const code = 'A'.repeat(43);
    expect(enrolLink(code, 'https://app.mosaid.ma')).toBe(`https://app.mosaid.ma/enrol#c=${code}`);
    expect(enrolLink(code, 'http://localhost:5173/')).toBe(`http://localhost:5173/enrol#c=${code}`);
  });
});

describe.skipIf(!onPg)('browser login under real concurrency (PG 16)', () => {
  it('20 parallel wrong web logins -> locked, and at most 5 PIN comparisons were made', async () => {
    const b = await signedIn(ownerA, A.userIds.rep, keep('590417'));
    const before = pins.verifies;
    const answers = await Promise.all(Array.from({ length: 20 }, () => b.post('/v1/web/login', { pin: '590418' })));
    expect(answers.every((a) => a.status === 401 && a.body.code === 'invalid_login')).toBe(true);
    expect(pins.verifies - before).toBeLessThanOrEqual(5);
    const c = await t.asAdmin((q) =>
      q<{ locked: boolean }>('SELECT locked_at IS NOT NULL AS locked FROM auth.credentials WHERE user_id = $1', [A.userIds.rep]),
    );
    expect(c[0]!.locked).toBe(true);
    expect((await b.post('/v1/web/login', { pin: '590417' })).status).toBe(401);
  });
});
