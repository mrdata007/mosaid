// The wall between the customer app and the admin program (plan T7–T9, T14, D2 headers, config).
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ALL_OPS } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { loadAdminConfig, parseAllowList } from '../src/admin/config.js';
import { ADMIN_SECURITY_HEADERS } from '../src/admin/server.js';
import type { DbPool } from '../src/db.js';
import { REGISTRY } from '../src/registry/index.js';
import { authApp, ownerPhone } from './auth-helpers.js';
import { poolFor } from './helpers.js';
import { ADMIN_DOMAIN, ADMIN_ORIGIN, adminApp, call, H, login, newStaff, type AdminApp, type Staff } from './admin-helpers.js';

let t: TestDb;
let pool: DbPool;
let A: AdminApp;
let staff: Staff;
let customerToken = '';
let customer: Awaited<ReturnType<typeof authApp>>;

/** A pool that fails the test if anything reaches the database. */
let dbCalls = 0;
const countingPool = (inner: DbPool): DbPool => ({
  async connect() {
    dbCalls++;
    return inner.connect();
  },
  end: () => inner.end(),
});

beforeAll(async () => {
  t = await createTestDb();
  pool = countingPool(poolFor(t));
  A = await adminApp(pool);
  staff = await newStaff(t, 'mur', 'admin', { temporary: false });
  customer = await authApp(poolFor(t));
  const c = await seedCompany(t, 'Atelier Mur');
  customerToken = (await ownerPhone(t, customer.app, c.companyId, c.userIds.owner, '583920')).token!;
});

afterAll(async () => {
  await A.app.close();
  await customer.app.close();
  await pool.end();
  await t.db.close();
});

describe('T7: the customer server has no admin door', () => {
  it('every /admin path answers 404, with or without cookies or Bearer', async () => {
    for (const [method, url] of [
      ['POST', '/admin/v1/login'],
      ['GET', '/admin/v1/session'],
      ['GET', '/admin/v1/healthz'],
      ['GET', '/admin/v1/staff'],
      ['GET', '/admin/v1/audit'],
      ['POST', '/admin/v1/step-up'],
      ['GET', '/admin'],
      ['GET', '/admin/'],
    ] as const) {
      for (const headers of [{}, { authorization: `Bearer ${customerToken}` }]) {
        const r = await customer.app.inject({ method, url, headers, ...(method === 'POST' ? { payload: {} } : {}) });
        expect([url, r.statusCode]).toEqual([url, 404]);
      }
    }
  });

  it('no operation is named staff.* or admin.* (registry and contract)', () => {
    expect([...REGISTRY.keys()].filter((k) => /^(staff|admin)\./.test(k))).toEqual([]);
    expect(ALL_OPS.map((o) => o.name).filter((k) => /^(staff|admin)\./.test(k))).toEqual([]);
  });

  it("the customer server's source imports nothing from api/src/admin", () => {
    const src = readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8') + readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/admin\//);
    // the erp_api-like login cannot SET ROLE app_staff: db/test/staff-core.test.ts (catalog + real role switch)
  });
});

describe('T8: customer credentials open nothing on the admin program', () => {
  it('a valid customer session as Bearer -> 401 no_session; as the customer cookie -> 401 no_session', async () => {
    expect(await call(A.app, 'GET', '/admin/v1/session', { headers: H({ authorization: `Bearer ${customerToken}` }) })).toMatchObject({ status: 401, body: { code: 'no_session' } });
    expect(await call(A.app, 'GET', '/admin/v1/session', { cookie: `__Host-mo_sess=${customerToken}` })).toMatchObject({ status: 401, body: { code: 'no_session' } });
    // even put in the admin cookie's place, a customer token is no staff session
    expect(await call(A.app, 'GET', '/admin/v1/staff', { cookie: `__Host-mo_adm=${customerToken}` })).toMatchObject({ status: 401, body: { code: 'no_session' } });
  });

  it('a customer device cookie is ignored: the staff login works the same with or without it', async () => {
    const c = await login(A.app, t, staff);
    expect(c).toMatch(/^__Host-mo_adm=/);
    const r = await call(A.app, 'GET', '/admin/v1/session', { cookie: `__Host-mo_dev=${randomBytes(32).toString('base64url')}; ${c}` });
    expect(r.status).toBe(200);
  });

  it('customer routes do not exist here: /v1/op/*, /v1/web/*, /v1/files/*, /v1/auth/*, /mcp, /oauth/* -> 404', async () => {
    for (const [method, url] of [
      ['POST', '/v1/op/quotes.list'],
      ['GET', '/v1/web/session'],
      ['POST', '/v1/web/login'],
      ['GET', `/v1/files/${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}`],
      ['POST', '/v1/auth/login'],
      ['POST', '/mcp'],
      ['POST', '/oauth/token'],
      ['GET', '/healthz'],
    ] as const) {
      const r = await call(A.app, method, url, method === 'POST' ? { body: {} } : {});
      expect([url, r.status, r.body]).toEqual([url, 404, { code: 'not_found' }]);
    }
  });
});

describe('T9: cross-host and cross-site requests are refused before any database call', () => {
  const body = { login: 'mur', password: 'x', code: '123456' };
  const refused = async (headers: Record<string, string>, method: 'GET' | 'POST' = 'POST', url = '/admin/v1/login') => {
    const before = dbCalls;
    const r = await call(A.app, method, url, { headers, ...(method === 'POST' ? { body } : {}) });
    expect(dbCalls).toBe(before);
    return r;
  };

  it('Host other than ADMIN_DOMAIN -> 403', async () => {
    for (const host of ['app.test.ma', 'admin.test.ma.evil.ma', 'ADMIN.TEST.MA:444', 'localhost']) {
      expect(await refused(H({ host }))).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
    }
  });

  it('Origin of the customer app (a sibling) or missing on POST -> 403 bad_origin', async () => {
    expect(await refused(H({ origin: 'https://app.mosaid.ma' }))).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
    expect(await refused(H({ origin: 'https://admin.test.ma.evil.ma' }))).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
    const { origin: _o, ...noOrigin } = H();
    expect(await refused(noOrigin)).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
    expect(await refused(H({ origin: 'https://app.mosaid.ma' }), 'GET', '/admin/v1/session')).toMatchObject({ status: 403 });
  });

  it('Sec-Fetch-Site same-site or cross-site -> 403 (GET too)', async () => {
    for (const sfs of ['same-site', 'cross-site', 'none']) {
      expect(await refused(H({ 'sec-fetch-site': sfs }))).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
      expect(await refused(H({ 'sec-fetch-site': sfs }), 'GET', '/admin/v1/session')).toMatchObject({ status: 403 });
    }
  });

  it('missing or wrong X-Mosaid-Admin -> 403 (GET too); a Bearer header -> 401', async () => {
    const { 'x-mosaid-admin': _x, ...noHeader } = H();
    expect(await refused(noHeader)).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
    expect(await refused(noHeader, 'GET', '/admin/v1/session')).toMatchObject({ status: 403 });
    expect(await refused(H({ 'x-mosaid-admin': 'true' }))).toMatchObject({ status: 403 });
    expect(await refused(H({ authorization: 'Bearer abc' }))).toMatchObject({ status: 401, body: { code: 'no_session' } });
  });

  it('no CORS: a preflight gets no Access-Control-* header', async () => {
    const r = await A.app.inject({ method: 'OPTIONS', url: '/admin/v1/login', headers: { ...H(), 'access-control-request-method': 'POST' } });
    expect(Object.keys(r.headers).filter((h) => h.startsWith('access-control-'))).toEqual([]);
    const ok = await call(A.app, 'GET', '/admin/v1/session');
    expect(Object.keys(ok.headers).filter((h) => h.startsWith('access-control-'))).toEqual([]);
  });

  it('the health check answers without the guard headers (container check) and reads nothing', async () => {
    const r = await A.app.inject({ method: 'GET', url: '/admin/v1/healthz', headers: { host: '127.0.0.1:8081' } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true });
    const post = await A.app.inject({ method: 'POST', url: '/admin/v1/healthz', headers: { host: '127.0.0.1:8081' } });
    expect(post.statusCode).toBe(403);
  });
});

describe('QA STOP 1 F1: the X-Mosaid-Admin header cannot be skipped by spelling the path differently', () => {
  const { 'x-mosaid-admin': _x, ...noHeader } = H();
  it.each([
    '/%61dmin/v1/session',
    '/admin/v1/%73ession',
    '//admin/v1/session',
    '/admin//v1/session',
    '/admin/v1/session.',
    '/admin/v1/healthz.',
    '/admin/v1/healthz/',
    '/admin/v1/%68ealthz',
    '/admin/v1/healthz?x=1',
    '/ADMIN/v1/session',
    '/v1/op/quotes.list',
  ])('%s without the header -> 403 bad_origin, no database call', async (url) => {
    const before = dbCalls;
    const r = await call(A.app, 'GET', url, { headers: noHeader });
    expect([r.status, r.body]).toEqual([403, { code: 'bad_origin' }]);
    expect(dbCalls).toBe(before);
  });

  it('with the header, an encoded path reaches the same route as the plain one (no bypass, no new door)', async () => {
    expect((await call(A.app, 'GET', '/%61dmin/v1/session')).body).toEqual({ code: 'no_session' });
  });
});

describe('QA STOP 1 F2: X-Forwarded-For is believed only from the configured proxy', () => {
  const allow = () => parseAllowList('10.0.0.0/8') as Exclude<ReturnType<typeof parseAllowList>, 'bad' | null>;
  const at = async (over: Parameters<typeof adminApp>[1], remoteAddress: string, xff: string) => {
    const B = await adminApp(pool, over);
    try {
      return (await B.app.inject({ method: 'GET', url: '/admin/v1/session', remoteAddress, headers: H({ 'x-forwarded-for': xff }) })).statusCode;
    } finally {
      await B.app.close();
    }
  };

  it('no proxy configured (default): a spoofed X-Forwarded-For does not pass the allow-list', async () => {
    expect(await at({ allowIps: allow() }, '9.9.9.9', '10.1.1.1')).toBe(403);
  });

  it('proxy configured: its X-Forwarded-For is used; the same header from anyone else is not', async () => {
    const over = { allowIps: allow(), trustProxy: ['172.18.0.0/16'] };
    expect(await at(over, '172.18.0.5', '10.1.1.1')).toBe(401); // past the guard
    expect(await at(over, '172.18.0.5', '9.9.9.9')).toBe(403);
    expect(await at(over, '9.9.9.9', '10.1.1.1')).toBe(403);
  });
});

describe('T14: IP allow-list', () => {
  it('set -> other IPs 403 forbidden_ip; listed ones (IPv4, IPv4-mapped, IPv6) pass the guard', async () => {
    const allow = parseAllowList('10.1.0.0/16, 2001:db8::/32, 192.0.2.7');
    expect(allow).not.toBe('bad');
    const B = await adminApp(pool, { allowIps: allow as Exclude<typeof allow, 'bad'> });
    try {
      const at = (remoteAddress: string, url = '/admin/v1/session') => B.app.inject({ method: 'GET', url, headers: H(), remoteAddress });
      for (const ip of ['10.2.0.1', '192.0.2.8', '2001:db9::1', '127.0.0.1']) {
        const r = await at(ip);
        expect([ip, r.statusCode, r.json()]).toEqual([ip, 403, { code: 'forbidden_ip' }]);
      }
      expect((await at('10.2.0.1', '/admin/v1/healthz')).statusCode).toBe(403);
      // F4: the container health check from loopback still answers (that exact path only)
      const hz = await B.app.inject({ method: 'GET', url: '/admin/v1/healthz', remoteAddress: '127.0.0.1', headers: { host: 'localhost:8081' } });
      expect(hz.statusCode).toBe(200);
      expect((await B.app.inject({ method: 'GET', url: '/admin/v1/healthz', remoteAddress: '::1', headers: { host: 'localhost:8081' } })).statusCode).toBe(200);
      expect((await at('127.0.0.1', '/admin/v1/healthz?x=1')).statusCode).toBe(403);
      for (const ip of ['10.1.2.3', '::ffff:10.1.9.9', '2001:db8::5', '192.0.2.7']) {
        const r = await at(ip);
        expect([ip, r.statusCode]).toEqual([ip, 401]); // past the guard: no session
      }
    } finally {
      await B.app.close();
    }
  });

  it('a bad entry is refused', () => {
    for (const bad of ['10.1.0.0/33', 'nope', '10.1.0.0/16/2', '::1/129']) expect(parseAllowList(bad)).toBe('bad');
    expect(parseAllowList('')).toBeNull();
  });
});

describe('headers and limits', () => {
  it('no-store, noindex and the security headers on every answer (200, 401, 403, 404)', async () => {
    const answers = [
      await call(A.app, 'GET', '/admin/v1/healthz'),
      await call(A.app, 'GET', '/admin/v1/session'),
      await call(A.app, 'GET', '/admin/v1/session', { headers: H({ host: 'x.test.ma' }) }),
      await call(A.app, 'GET', '/nothing-here'),
    ];
    expect(answers.map((a) => a.status)).toEqual([200, 401, 403, 404]);
    for (const a of answers) {
      for (const [k, v] of Object.entries(ADMIN_SECURITY_HEADERS)) expect([k, a.headers[k]]).toEqual([k, v]);
      expect(a.headers['cache-control']).toBe('no-store');
      expect(a.headers['x-robots-tag']).toMatch(/noindex/);
    }
  });

  it('body over 16 KB -> 413 too_large', async () => {
    const r = await call(A.app, 'POST', '/admin/v1/login', { body: { login: 'mur', password: 'x'.repeat(17 * 1024), code: '123456' } });
    expect(r).toMatchObject({ status: 413, body: { code: 'too_large' } });
  });
});

describe('admin config', () => {
  const good = {
    DATABASE_ADMIN_API_URL: 'postgres://erp_admin:pw@db:5432/erp',
    STAFF_PEPPER: 'p'.repeat(40),
    STAFF_TOTP_KEY: randomBytes(32).toString('base64'),
    ADMIN_ORIGIN: 'https://admin.mosaid.ma',
  };

  it('a complete environment loads; Host = the origin host', () => {
    const c = loadAdminConfig(good);
    expect(c).toMatchObject({ adminOrigin: 'https://admin.mosaid.ma', adminDomain: 'admin.mosaid.ma', port: 8081, allowIps: null, host: '127.0.0.1', trustProxy: false });
    // F2: TRUST_PROXY is not read; only ADMIN_TRUSTED_PROXY addresses are believed
    expect(loadAdminConfig({ ...good, TRUST_PROXY: 'true' }).trustProxy).toBe(false);
    expect(loadAdminConfig({ ...good, ADMIN_TRUSTED_PROXY: '172.18.0.0/16, 10.0.0.2' }).trustProxy).toEqual(['172.18.0.0/16', '10.0.0.2']);
    expect(loadAdminConfig({ ...good, ADMIN_ORIGIN: 'http://localhost:5174' }).adminDomain).toBe('localhost:5174');
  });

  it.each([
    ['no database URL', { DATABASE_ADMIN_API_URL: undefined }, 'DATABASE_ADMIN_API_URL'],
    ['no pepper', { STAFF_PEPPER: undefined }, 'STAFF_PEPPER'],
    ['short pepper', { STAFF_PEPPER: 'short' }, 'STAFF_PEPPER'],
    ['no TOTP key', { STAFF_TOTP_KEY: undefined }, 'STAFF_TOTP_KEY'],
    ['16-byte TOTP key', { STAFF_TOTP_KEY: randomBytes(16).toString('base64') }, 'STAFF_TOTP_KEY'],
    ['no origin', { ADMIN_ORIGIN: undefined }, 'ADMIN_ORIGIN'],
    ['http origin off loopback', { ADMIN_ORIGIN: 'http://admin.mosaid.ma' }, 'ADMIN_ORIGIN'],
    ['origin with a path', { ADMIN_ORIGIN: 'https://admin.mosaid.ma/x' }, 'ADMIN_ORIGIN'],
    ['http loopback in production', { ADMIN_ORIGIN: 'http://localhost:5174', NODE_ENV: 'production' }, 'ADMIN_ORIGIN'],
    ['the migration login', { DATABASE_ADMIN_API_URL: 'postgres://erp_migrator:pw@db:5432/erp' }, 'DATABASE_ADMIN_API_URL'],
    ["the customer API's login", { DATABASE_ADMIN_API_URL: 'postgres://erp_api:pw@db:5432/erp' }, 'DATABASE_ADMIN_API_URL'],
    ['the superuser', { DATABASE_ADMIN_API_URL: 'postgres://postgres:pw@db:5432/erp' }, 'DATABASE_ADMIN_API_URL'],
    ['the same URL as DATABASE_ADMIN_URL', { DATABASE_ADMIN_URL: 'postgres://erp_admin:pw@db:5432/erp' }, 'DATABASE_ADMIN_API_URL'],
    ['a bad allow-list', { ADMIN_ALLOW_IPS: '10.0.0.0/40' }, 'ADMIN_ALLOW_IPS'],
    ['a bad trusted proxy', { ADMIN_TRUSTED_PROXY: 'caddy' }, 'ADMIN_TRUSTED_PROXY'],
  ])('refuses %s, naming the variable only', (_n, over, name) => {
    const env = { ...good, ...over } as Record<string, string | undefined>;
    let msg = '';
    try {
      loadAdminConfig(env);
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/^config_invalid: /);
    expect(msg).toContain(name);
    for (const v of Object.values(env)) if (v && v.length > 12) expect(msg).not.toContain(v);
  });

  it('origin and domain used by the test server match', () => {
    expect(new URL(ADMIN_ORIGIN).host).toBe(ADMIN_DOMAIN);
  });
});
