// PWA core API tests (0790–0792):
//   - PWA_MODE config parsing
//   - install_app.status & company.set_install_app ops
//   - POST /v1/auth/enrolments withShortCode gating & zero secret logging
//   - POST /v1/web/enrol/short: CSRF, redemption, old device/session revocation, one-time,
//     per-IP limit (5 / 10 min), server-wide breaker (60 wrong / 10 min -> 10 min pause + alarm,
//     never logging codes, QR & password unaffected)
//   - x-mosaid-display: standalone stamping on enrol, enrol/short, login, shared/login, password/login
//   - GET /v1/web/session with and without app=1 across PWA_MODE off / on / kill
import { createHash, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STANDALONE_HEADER, WEB_HEADER } from '@erp/contract';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { makePasswordHasher } from '../src/auth/password.js';
import { makePinHasher } from '../src/auth/pin.js';
import { loadConfig, type Config } from '../src/config.js';
import type { DbPool } from '../src/db.js';
import { buildServer } from '../src/server.js';
import { countingHasher, ownerPhone, PEPPER, post, type Phone } from './auth-helpers.js';
import { bearer, poolFor, testConfig } from './helpers.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const ORIGIN = 'https://app.test.ma';

let t: TestDb;
let A: SeededCompany;
let pool: DbPool;
let clock = Date.now();
const pins = countingHasher(makePinHasher(PEPPER, { cost: 1024 }));
const passwords = makePasswordHasher(PEPPER);
const logs: string[] = [];
const secrets: string[] = [];
const keep = <T extends string>(s: T): T => {
  secrets.push(s, sha(s));
  return s;
};

function makeApp(over: Partial<Config> = {}, db = pool): FastifyInstance {
  return buildServer({
    db,
    config: testConfig({ logLevel: 'warn', pinPepper: PEPPER, ...over }),
    pins,
    passwords,
    now: () => new Date(clock),
    logStream: new Writable({
      write(chunk, _enc, cb) {
        logs.push(String(chunk));
        cb();
      },
    }),
  });
}

interface SetCookie {
  name: string;
  value: string;
  raw: string;
}

function parseSetCookies(header: string | string[] | undefined): SetCookie[] {
  const list = header === undefined ? [] : Array.isArray(header) ? header : [header];
  return list.map((raw) => {
    const first = raw.split(';')[0]!;
    const i = first.indexOf('=');
    return { name: first.slice(0, i), value: first.slice(i + 1), raw };
  });
}

class Browser {
  jar = new Map<string, string>();
  constructor(
    readonly server: () => FastifyInstance,
    readonly remoteAddress = '198.51.100.1',
  ) {}

  async req(
    method: 'GET' | 'POST',
    url: string,
    payload?: object,
    extra: Record<string, string> = {},
    opts: { includeWebHeader?: boolean; origin?: string | null } = {},
  ) {
    const headers: Record<string, string> = { ...extra };
    if (opts.includeWebHeader !== false) headers[WEB_HEADER] = '1';
    const origin = opts.origin === undefined ? ORIGIN : opts.origin;
    if (origin !== null && method === 'POST') headers.origin = origin;
    if (this.jar.size > 0) {
      headers.cookie = [...this.jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    }
    const r = await this.server().inject({
      method,
      url,
      headers,
      remoteAddress: this.remoteAddress,
      ...(payload !== undefined ? { payload } : {}),
    });
    const sc = parseSetCookies(r.headers['set-cookie']);
    for (const c of sc) {
      if (c.value === '' || /Max-Age=0/i.test(c.raw)) this.jar.delete(c.name);
      else this.jar.set(c.name, c.value);
    }
    return { status: r.statusCode, body: r.json() as Record<string, unknown>, cookies: sc };
  }

  get(url: string, extra: Record<string, string> = {}) {
    return this.req('GET', url, undefined, extra);
  }
  post(url: string, payload: object, extra: Record<string, string> = {}, opts?: { includeWebHeader?: boolean; origin?: string | null }) {
    return this.req('POST', url, payload, extra, opts);
  }
}

let appOn: FastifyInstance;
let appOff: FastifyInstance;
let appKill: FastifyInstance;
let ownerA: Phone;
let workerA: Phone;
let shopToken: string;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier API PWA');
  pool = poolFor(t, 4);
  appOn = makeApp({ pwaMode: 'on' });
  appOff = makeApp({ pwaMode: 'off' });
  appKill = makeApp({ pwaMode: 'kill' });
  await Promise.all([appOn.ready(), appOff.ready(), appKill.ready()]);

  ownerA = await ownerPhone(t, appOn, A.companyId, A.userIds.owner, '483920');
  clock = Date.now();

  // Create a worker phone
  const wCodeRes = await post(appOn, '/v1/auth/enrolments', { forUserId: A.userIds.worker, isShop: false, label: 'Worker Phone' }, ownerA.token!);
  expect(wCodeRes.status).toBe(200);
  const wSecret = 'W'.repeat(43);
  await post(appOn, '/v1/auth/enrol', { code: wCodeRes.body.code, deviceSecret: wSecret });
  await post(appOn, '/v1/auth/pin', { deviceSecret: wSecret, pin: '483920' });
  const wLogin = await post(appOn, '/v1/auth/login', { deviceSecret: wSecret, pin: '483920' });
  workerA = { secret: wSecret, deviceId: '', token: String(wLogin.body.token) };

  // Create a shop phone session
  const shopUser = (await t.asUser(
    { userId: A.userIds.owner, companyId: A.companyId, deviceId: ownerA.deviceId },
    (q) => q<{ id: string }>(`SELECT app.create_shop_account('Atelier Shop', $1)::text AS id`, [A.roleIds.worker]),
  ))[0]!.id;
  const sCodeRes = await post(appOn, '/v1/auth/enrolments', { forUserId: shopUser, isShop: true, label: 'Shop Phone' }, ownerA.token!);
  const sSecret = 'S'.repeat(43);
  await post(appOn, '/v1/auth/enrol', { code: sCodeRes.body.code, deviceSecret: sSecret });
  const sLogin = await post(appOn, '/v1/auth/shop', { deviceSecret: sSecret });
  shopToken = String(sLogin.body.token);
}, 240_000);

afterAll(async () => {
  await Promise.all([appOn.close(), appOff.close(), appKill.close()]);
  await pool.end();
  await t.db.close();
});

async function op(server: FastifyInstance, name: string, token: string, payload: object = {}) {
  const r = await server.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: r.statusCode, body: r.json() as { data?: unknown; code?: string } };
}

describe('PWA config and switch ops', () => {
  it('PWA_MODE defaults to off and accepts on / kill; rejects invalid values', () => {
    const baseEnv = {
      DATABASE_URL: 'postgres://localhost/test',
      PIN_PEPPER: 'p'.repeat(32),
      FILES_MASTER_KEY: Buffer.alloc(32, 1).toString('base64'),
    };
    expect(loadConfig(baseEnv).pwaMode).toBe('off');
    expect(loadConfig({ ...baseEnv, PWA_MODE: 'on' }).pwaMode).toBe('on');
    expect(loadConfig({ ...baseEnv, PWA_MODE: 'kill' }).pwaMode).toBe('kill');
    expect(() => loadConfig({ ...baseEnv, PWA_MODE: 'weird' })).toThrow(/PWA_MODE/);
  });

  it('install_app.status reflects PWA_MODE + company switch; company.set_install_app is owner-only without step-up', async () => {
    expect(await op(appOff, 'install_app.status', ownerA.token!)).toEqual({
      status: 200,
      body: { data: { available: false, on: false, isOwner: true } },
    });
    expect(await op(appKill, 'install_app.status', ownerA.token!)).toEqual({
      status: 200,
      body: { data: { available: false, on: false, isOwner: true } },
    });
    expect(await op(appOn, 'install_app.status', ownerA.token!)).toEqual({
      status: 200,
      body: { data: { available: true, on: false, isOwner: true } },
    });
    expect(await op(appOn, 'install_app.status', workerA.token!)).toEqual({
      status: 200,
      body: { data: { available: true, on: false, isOwner: false } },
    });
    expect(await op(appOn, 'install_app.status', shopToken)).toEqual({
      status: 200,
      body: { data: { available: true, on: false, isOwner: false } },
    });

    // Non-owner and shop cannot toggle
    expect(await op(appOn, 'company.set_install_app', workerA.token!, { on: true })).toEqual({
      status: 403,
      body: { code: 'forbidden_role' },
    });
    expect(await op(appOn, 'company.set_install_app', shopToken, { on: true })).toEqual({
      status: 403,
      body: { code: 'forbidden_role' },
    });

    // Owner can toggle even with a stale PIN (no step-up)
    clock += 2 * 60 * 60_000;
    expect(await op(appOn, 'company.set_install_app', ownerA.token!, { on: true })).toEqual({
      status: 200,
      body: { data: { ok: true } },
    });
    expect(await op(appOn, 'install_app.status', workerA.token!)).toEqual({
      status: 200,
      body: { data: { available: true, on: true, isOwner: false } },
    });
    // Refresh owner step-up for subsequent enrolment creation
    clock = Date.now();
    await post(appOn, '/v1/auth/step-up', { pin: '483920' }, ownerA.token!);
  });
});

async function expectLoginWithFailedStamp(browser: Browser, url: string, payload: object) {
  let stampAttempts = 0;
  const db: DbPool = {
    async connect() {
      const conn = await pool.connect();
      return {
        ...conn,
        async query<T>(sql: string, params?: unknown[]) {
          if (sql === 'SELECT auth.mark_installed_app($1)') {
            stampAttempts++;
            throw new Error('test display stamp failure');
          }
          return conn.query<T>(sql, params);
        },
      };
    },
    async end() {},
  };
  const app = makeApp({ pwaMode: 'on' }, db);
  const standalone = new Browser(() => app);
  standalone.jar = browser.jar;
  try {
    const response = await standalone.post(url, payload, { [STANDALONE_HEADER]: 'standalone' });
    expect.soft(response.status, url).toBe(200);
    expect.soft(response.cookies, url).toContainEqual(expect.objectContaining({ name: '__Host-mo_sess', value: expect.any(String) }));
    expect(stampAttempts).toBe(1);
    expect.soft((await standalone.get('/v1/web/session?app=1')).body, url).toMatchObject({ state: 'signed_in' });
  } finally {
    await app.close();
  }
}

describe('PWA API compatibility and server mode', () => {
  it('omits appSeenAt for legacy devices.list callers and explicit false', async () => {
    for (const input of [{}, { withApp: false }]) {
      const result = await op(appOn, 'devices.list', ownerA.token!, input);
      expect(result.status).toBe(200);
      const devices = result.body.data as Array<Record<string, unknown>>;
      expect(devices.length).toBeGreaterThan(0);
      for (const device of devices) expect(device).not.toHaveProperty('appSeenAt');
    }
  });

  it.each(['off', 'kill'] as const)('keeps enrolments QR-only while PWA_MODE=%s', async (mode) => {
    await op(appOn, 'company.set_install_app', ownerA.token!, { on: true });
    const result = await post(
      mode === 'off' ? appOff : appKill,
      '/v1/auth/enrolments',
      { forUserId: A.userIds.worker, isShop: false, label: 'QR Only', withShortCode: true },
      ownerA.token!,
    );
    expect(result.status).toBe(200);
    expect(result.body).not.toHaveProperty('shortCode');
    const rows = await t.asAdmin((q) =>
      q<{ stored: boolean }>('SELECT short_code_hash IS NOT NULL AS stored FROM auth.enrolments WHERE id = $1', [
        result.body.enrolmentId,
      ]),
    );
    expect(rows).toEqual([{ stored: false }]);
  });

  it.each(['off', 'kill'] as const)('refuses typed enrolment before DB access while PWA_MODE=%s', async (mode) => {
    let connects = 0;
    const db: DbPool = {
      async connect() {
        connects++;
        return {
          async query<T>(sql: string) {
            // A synthetic valid-code response for the database operation.
            return (sql.includes('auth.redeem_web_enrolment_short') ? [{ needs_pin: true }] : []) as T[];
          },
          release() {},
        };
      },
      async end() {},
    };
    const app = makeApp({ pwaMode: mode }, db);
    try {
      const browser = new Browser(() => app);
      expect(await browser.post('/v1/web/enrol/short', { code: '123456789012' })).toMatchObject({
        status: 401,
        body: { code: 'invalid_code' },
        cookies: [],
      });
      expect(connects).toBe(0);
    } finally {
      await app.close();
    }
  });

  it.each(['off', 'on', 'kill'] as const)('returns server mode %s only when an unpaired browser requests it', async (mode) => {
    const app = { off: appOff, on: appOn, kill: appKill }[mode];
    const browser = new Browser(() => app);
    expect((await browser.get('/v1/web/session?app=1')).body).toEqual({ state: 'no_device', pwa: mode });
    expect((await browser.get('/v1/web/session')).body).toEqual({ state: 'no_device' });

    browser.jar.set('__Host-mo_dev', 'U'.repeat(43));
    expect((await browser.get('/v1/web/session?app=1')).body).toEqual({ state: 'no_device', pwa: mode });
    expect((await browser.get('/v1/web/session')).body).toEqual({ state: 'no_device' });
  });
});

describe('1616: the person key of the offline work', () => {
  const HEADER = 'x-mosaid-person-key';
  const session = async (app: FastifyInstance, b: Browser, url: string) => {
    const r = await app.inject({ method: 'GET', url, headers: { [WEB_HEADER]: '1', cookie: [...b.jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ') } });
    return { state: (r.json() as { state: string }).state, key: r.headers[HEADER] as string | undefined, body: r.body };
  };
  async function signedIn(userId: string, ip: string): Promise<Browser> {
    const e = await post(appOn, '/v1/auth/enrolments', { forUserId: userId, isShop: false, label: 'Hors ligne' }, ownerA.token!);
    const b = new Browser(() => appOn, ip);
    expect((await b.post('/v1/web/enrol', { code: keep(String(e.body.code)) })).status).toBe(200);
    expect((await b.post('/v1/web/pin', { pin: '602417' })).status).toBe(200);
    expect((await b.post('/v1/web/login', { pin: '602417' })).status).toBe(200);
    return b;
  }
  it('is the same for the same person on two browsers, another for somebody else, and says nothing about them', async () => {
    await op(appOn, 'company.set_install_app', ownerA.token!, { on: true });
    const one = await session(appOn, await signedIn(A.userIds.magasin, '198.51.100.31'), '/v1/web/session?welcome=1&app=1');
    expect(one).toMatchObject({ state: 'signed_in' });
    expect(one.key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(one.body).not.toContain(one.key!);
    expect(one.key).not.toContain(A.userIds.magasin);
    const other = await session(appOn, await signedIn(A.userIds.rh, '198.51.100.32'), '/v1/web/session?welcome=1&app=1');
    expect(other.key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(other.key).not.toBe(one.key);
  });
  it('is not sent to an older page, nor to a browser that is not signed in', async () => {
    const b = await signedIn(A.userIds.production, '198.51.100.33');
    expect((await session(appOn, b, '/v1/web/session?welcome=1')).key).toBeUndefined();
    expect((await session(appOn, b, '/v1/web/session?welcome=1&app=1')).key).toBeDefined();
    b.jar.delete('__Host-mo_sess');
    expect((await session(appOn, b, '/v1/web/session?welcome=1&app=1')).key).toBeUndefined();
    expect((await session(appOn, new Browser(() => appOn), '/v1/web/session?welcome=1&app=1')).key).toBeUndefined();
  });
});

describe('short enrolment codes, standalone stamping, and session pwa flag', () => {
  it('enrolments route returns shortCode only when withShortCode=true and company switch is on', async () => {
    await op(appOn, 'company.set_install_app', ownerA.token!, { on: false });
    const offRes = await post(
      appOn,
      '/v1/auth/enrolments',
      { forUserId: A.userIds.worker, isShop: false, label: 'No Short', withShortCode: true },
      ownerA.token!,
    );
    expect(offRes.status).toBe(200);
    expect(offRes.body.shortCode).toBeUndefined();

    await op(appOn, 'company.set_install_app', ownerA.token!, { on: true });
    const noFlagRes = await post(
      appOn,
      '/v1/auth/enrolments',
      { forUserId: A.userIds.worker, isShop: false, label: 'Flag Omitted' },
      ownerA.token!,
    );
    expect(noFlagRes.status).toBe(200);
    expect(noFlagRes.body.shortCode).toBeUndefined();

    const onRes = await post(
      appOn,
      '/v1/auth/enrolments',
      { forUserId: A.userIds.worker, isShop: false, label: 'With Short', withShortCode: true },
      ownerA.token!,
    );
    expect(onRes.status).toBe(200);
    expect(onRes.body.shortCode).toMatch(/^[0-9]{12}$/);
    keep(String(onRes.body.code));
    keep(String(onRes.body.shortCode));
  });

  it('redeems short code, revokes old device & session, enforces CSRF, stamps standalone header across all web login paths', async () => {
    await op(appOn, 'company.set_install_app', ownerA.token!, { on: true });

    // Create a fresh member for clean browser flows
    const newMember = (await t.asUser(
      { userId: A.userIds.owner, companyId: A.companyId, deviceId: ownerA.deviceId },
      (q) =>
        q<{ id: string }>(`SELECT app.create_member('Salma PWA', '+212677112233', $1, $2)::text AS id`, [
          A.roleIds.worker,
          `file:${randomUUID()}`,
        ]),
    ))[0]!.id;

    // 1. CSRF check on /v1/web/enrol/short
    const bCsrf = new Browser(() => appOn, '198.51.100.2');
    const noHeader = await bCsrf.post('/v1/web/enrol/short', { code: '123456789012' }, {}, { includeWebHeader: false });
    expect(noHeader).toMatchObject({ status: 403, body: { code: 'bad_origin' } });
    const badOrigin = await bCsrf.post('/v1/web/enrol/short', { code: '123456789012' }, {}, { origin: 'https://evil.test' });
    expect(badOrigin).toMatchObject({ status: 403, body: { code: 'bad_origin' } });

    // 2. Enrol first device via QR without standalone header -> appSeenAt is null
    const e1 = await post(
      appOn,
      '/v1/auth/enrolments',
      { forUserId: newMember, isShop: false, label: 'Browser First', withShortCode: true },
      ownerA.token!,
    );
    keep(String(e1.body.code));
    keep(String(e1.body.shortCode));
    const b = new Browser(() => appOn, '198.51.100.3');
    expect(await b.post('/v1/web/enrol', { code: e1.body.code })).toMatchObject({ status: 200, body: { needsPin: true } });
    expect(await b.post('/v1/web/pin', { pin: '519283' })).toMatchObject({ status: 200 });
    expect(await b.post('/v1/web/login', { pin: '519283' })).toMatchObject({ status: 200 });

    const list1 = (await op(appOn, 'devices.list', ownerA.token!, { withApp: true })).body.data as Array<{ label: string; revokedAt: string | null; appSeenAt: string | null }>;
    const firstDev = list1.find((d) => d.label === 'Browser First');
    expect(firstDev?.appSeenAt).toBeNull();
    expect(firstDev?.revokedAt).toBeNull();

    // A display stamp failure leaves the successful PIN login usable.
    await expectLoginWithFailedStamp(b, '/v1/web/login', { pin: '519283' });

    // Login again WITH standalone header -> stamps appSeenAt on existing device
    expect(await b.post('/v1/web/login', { pin: '519283' }, { [STANDALONE_HEADER]: 'standalone' })).toMatchObject({ status: 200 });
    const list1b = (await op(appOn, 'devices.list', ownerA.token!, { withApp: true })).body.data as Array<{ label: string; appSeenAt: string | null }>;
    expect(list1b.find((d) => d.label === 'Browser First')?.appSeenAt).not.toBeNull();

    // 3. Re-enrol SAME browser via /v1/web/enrol/short WITH standalone header -> revokes old device & session, stamps new device
    const e2 = await post(
      appOn,
      '/v1/auth/enrolments',
      { forUserId: newMember, isShop: false, label: 'PWA Short', withShortCode: true },
      ownerA.token!,
    );
    const shortCode2 = keep(String(e2.body.shortCode));
    const oldSessionCookie = b.jar.get('__Host-mo_sess');
    expect(oldSessionCookie).toBeTruthy();

    const rShort = await b.post('/v1/web/enrol/short', { code: shortCode2 }, { [STANDALONE_HEADER]: 'standalone' });
    expect(rShort).toMatchObject({ status: 200, body: { needsPin: true } });
    expect(b.jar.has('__Host-mo_sess')).toBe(false);
    // Old session token is revoked server-side too
    const oldSessRes = await op(appOn, 'me.company', oldSessionCookie!);
    expect(oldSessRes).toMatchObject({ status: 401, body: { code: 'no_session' } });

    // Replay of same short code OR its QR fails
    expect(await b.post('/v1/web/enrol/short', { code: shortCode2 })).toMatchObject({ status: 401, body: { code: 'invalid_code' } });
    expect(await b.post('/v1/web/enrol', { code: e2.body.code })).toMatchObject({ status: 401, body: { code: 'invalid_code' } });

    const list2 = (await op(appOn, 'devices.list', ownerA.token!, { withApp: true })).body.data as Array<{ label: string; revokedAt: string | null; appSeenAt: string | null }>;
    expect(list2.find((d) => d.label === 'Browser First')?.revokedAt).not.toBeNull();
    expect(list2.find((d) => d.label === 'PWA Short')?.appSeenAt).not.toBeNull();

    // 4. Shared device /v1/web/shared/login stamps standalone header
    const faceId = randomUUID();
    await t.asAdmin(async (q) => {
      await q(
        `INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by, enc)
         VALUES ($1, $2, 'face', 'image/png', 10, $3, $4, 'none')`,
        [faceId, A.companyId, sha('face-bytes'), A.userIds.owner],
      );
      await q(`UPDATE public.users SET face_photo_path = $1 WHERE id = $2`, [`file:${faceId}`, newMember]);
    });
    // Set PIN on Salma's new device so she can use face login
    await b.post('/v1/web/pin', { pin: '519283' });

    const shopUser2 = (await t.asUser(
      { userId: A.userIds.owner, companyId: A.companyId, deviceId: ownerA.deviceId },
      (q) => q<{ id: string }>(`SELECT app.create_shop_account('Tablette PWA', $1)::text AS id`, [A.roleIds.worker]),
    ))[0]!.id;
    const eShop = await post(
      appOn,
      '/v1/auth/enrolments',
      { forUserId: shopUser2, isShop: true, label: 'Tablette PWA' },
      ownerA.token!,
    );
    const bShop = new Browser(() => appOn, '198.51.100.4');
    expect(await bShop.post('/v1/web/enrol', { code: eShop.body.code })).toMatchObject({ status: 200, body: { needsPin: false } });
    await expectLoginWithFailedStamp(bShop, '/v1/web/shared/login', { userId: newMember, pin: '519283' });
    const listShopBefore = (await op(appOn, 'devices.list', ownerA.token!, { withApp: true })).body.data as Array<{ label: string; appSeenAt: string | null }>;
    expect(listShopBefore.find((d) => d.label === 'Tablette PWA')?.appSeenAt).toBeNull();
    expect(
      await bShop.post('/v1/web/shared/login', { userId: newMember, pin: '519283' }, { [STANDALONE_HEADER]: 'standalone' }),
    ).toMatchObject({ status: 200 });
    const listShopAfter = (await op(appOn, 'devices.list', ownerA.token!, { withApp: true })).body.data as Array<{ label: string; appSeenAt: string | null }>;
    expect(listShopAfter.find((d) => d.label === 'Tablette PWA')?.appSeenAt).not.toBeNull();

    // 5. Password login (/v1/web/password/login) stamps standalone header
    const credRes = await post(appOn, '/v1/auth/credentials', { userId: newMember }, ownerA.token!);
    expect(credRes.status).toBe(200);
    const bPw = new Browser(() => appOn, '198.51.100.5');
    const pwLogin = await bPw.post(
      '/v1/web/password/login',
      { login: credRes.body.login, password: credRes.body.temporaryPassword },
      { [STANDALONE_HEADER]: 'standalone' },
    );
    expect(pwLogin).toMatchObject({ status: 200, body: { next: 'setup' } });
    const listPw = (await op(appOn, 'devices.list', ownerA.token!, { withApp: true })).body.data as Array<{ userId: string | null; appSeenAt: string | null }>;
    const salmaStamped = listPw.filter((d) => d.userId === newMember && d.appSeenAt !== null);
    expect(salmaStamped.length).toBeGreaterThanOrEqual(3);

    // 6. GET /v1/web/session with and without app=1 across PWA_MODE off / on / kill
    // Without app=1: pwa omitted everywhere
    expect((await b.get('/v1/web/session')).body).not.toHaveProperty('pwa');
    expect((await b.get('/v1/web/session?welcome=1')).body).not.toHaveProperty('pwa');
    const bFreshOn = new Browser(() => appOn, '198.51.100.6');
    expect((await bFreshOn.get('/v1/web/session')).body).toEqual({ state: 'no_device' });
    expect((await bFreshOn.get('/v1/web/session?app=1')).body).toEqual({ state: 'no_device', pwa: 'on' });

    // Valid device with switch on & PWA_MODE=on -> pwa: 'on'
    expect((await b.get('/v1/web/session?welcome=1&app=1')).body).toMatchObject({ state: 'signed_out', pwa: 'on' });
    // Shared device (in 'shared' state after Salma's password login cleared her sessions) with switch on & PWA_MODE=on -> pwa: 'on'
    expect((await bShop.get('/v1/web/session?welcome=1&app=1')).body).toMatchObject({ state: 'shared', pwa: 'on' });

    // Switch off & PWA_MODE=on -> pwa: 'off'
    await op(appOn, 'company.set_install_app', ownerA.token!, { on: false });
    expect((await b.get('/v1/web/session?app=1')).body).toMatchObject({ state: 'signed_out', pwa: 'off' });
    await op(appOn, 'company.set_install_app', ownerA.token!, { on: true });

    // PWA_MODE=off -> pwa: 'off' even with switch on
    const bOnOff = new Browser(() => appOff, '198.51.100.7');
    bOnOff.jar = new Map(b.jar);
    expect((await bOnOff.get('/v1/web/session?app=1')).body).toMatchObject({ state: 'signed_out', pwa: 'off' });

    // PWA_MODE=kill -> pwa: 'kill' for BOTH valid device and no_device (only when app=1)
    const bKillWithDev = new Browser(() => appKill, '198.51.100.8');
    bKillWithDev.jar = new Map(b.jar);
    expect((await bKillWithDev.get('/v1/web/session?app=1')).body).toMatchObject({ state: 'signed_out', pwa: 'kill' });
    expect((await bKillWithDev.get('/v1/web/session')).body).not.toHaveProperty('pwa');

    const bKillNoDev = new Browser(() => appKill, '198.51.100.9');
    expect((await bKillNoDev.get('/v1/web/session?app=1')).body).toEqual({ state: 'no_device', pwa: 'kill' });
    expect((await bKillNoDev.get('/v1/web/session')).body).toEqual({ state: 'no_device' });
  });

  it('enforces 5/10min per-IP limit and 60-wrong-code server-wide 10-min breaker without affecting QR or logging codes', async () => {
    await op(appOn, 'company.set_install_app', ownerA.token!, { on: true });
    // Use an isolated server instance so counters start cleanly at 0
    const breakerApp = makeApp({ pwaMode: 'on' });
    await breakerApp.ready();
    try {
      // 1. Per-IP limit: 5 tries allowed, 6th -> 429 rate_limited
      const sameIp = new Browser(() => breakerApp, '203.0.113.1');
      for (let i = 0; i < 5; i++) {
        const res = await sameIp.post('/v1/web/enrol/short', { code: `99990000000${i}` });
        expect(res).toMatchObject({ status: 401, body: { code: 'invalid_code' } });
      }
      const sixth = await sameIp.post('/v1/web/enrol/short', { code: '999900000005' });
      expect(sixth).toMatchObject({ status: 429, body: { code: 'rate_limited' } });

      // 2. Remaining 55 wrong codes from 11 distinct IPs -> total 60 wrong codes within 10 min -> trips breaker
      const logsBefore = logs.length;
      for (let ip = 2; ip <= 12; ip++) {
        const br = new Browser(() => breakerApp, `203.0.113.${ip}`);
        for (let k = 0; k < 5; k++) {
          const guess = `88880000${String(ip).padStart(2, '0')}0${k}`;
          keep(guess);
          const res = await br.post('/v1/web/enrol/short', { code: guess });
          expect(res).toMatchObject({ status: 401, body: { code: 'invalid_code' } });
        }
      }

      // Alarm logged on trip
      const newLogs = logs.slice(logsBefore).join('\n');
      expect(newLogs).toContain('short_code_enrolment_paused');

      // 61st request from a fresh IP — even with a VALID short code — gets 429 short_code_paused
      const validEnrol = await post(
        appOn,
        '/v1/auth/enrolments',
        { forUserId: A.userIds.worker, isShop: false, label: 'During Pause', withShortCode: true },
        ownerA.token!,
      );
      const validShort = keep(String(validEnrol.body.shortCode));
      const freshIp = new Browser(() => breakerApp, '203.0.113.99');
      expect(await freshIp.post('/v1/web/enrol/short', { code: validShort })).toMatchObject({
        status: 429,
        body: { code: 'short_code_paused' },
      });

      // QR enrolment (/v1/web/enrol) is completely unaffected during the pause
      const qrEnrol = await post(
        appOn,
        '/v1/auth/enrolments',
        { forUserId: A.userIds.worker, isShop: false, label: 'QR During Pause' },
        ownerA.token!,
      );
      const qrBrowser = new Browser(() => breakerApp, '203.0.113.100');
      expect(await qrBrowser.post('/v1/web/enrol', { code: qrEnrol.body.code })).toMatchObject({
        status: 200,
        body: { needsPin: true },
      });

      // Advance clock past the 10-minute pause -> valid short code works again
      clock += 10 * 60_000 + 1000;
      const afterPauseIp = new Browser(() => breakerApp, '203.0.113.101');
      expect(await afterPauseIp.post('/v1/web/enrol/short', { code: validShort })).toMatchObject({
        status: 200,
        body: { needsPin: true },
      });

      // Verify no secret/code ever appeared in any log line
      const allLogs = logs.join('\n');
      for (const s of secrets) {
        expect(allLogs).not.toContain(s);
      }
    } finally {
      await breakerApp.close();
    }
  });
});
