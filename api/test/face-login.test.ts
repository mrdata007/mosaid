// 0155: face-tile login on a shared shop / site device (a browser enrolled with the shop account's code).
// Attacks first: an unenrolled / personal / revoked / other company's browser asks for the tiles or a
// photo; a face not on the tiles; a person not on the device; wrong PINs until lock-out (counted
// before compared, shared with the person's own phone); one person at a time; re-enrolment.
// Placeholder bytes only: no real photo anywhere in this file.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { makePinHasher } from '../src/auth/pin.js';
import { SESSION_PROOF_HEADER } from '../src/auth/session-proof.js';
import type { DbPool } from '../src/db.js';
import { parseMasterKey } from '../src/files/crypto.js';
import { buildServer } from '../src/server.js';
import { countingHasher, enrolAndLogin, ownerPhone, PEPPER, post, type Phone } from './auth-helpers.js';
import { bearer, poolFor, testConfig } from './helpers.js';

const ORIGIN = 'https://app.test.ma';
// A placeholder "photo": JPEG magic bytes and text. Never a real person's picture.
const PLACEHOLDER = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('placeholder face bytes')]);

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
let dir: string;
let app: FastifyInstance;
let ownerA: Phone;
let ownerB: Phone;
const pins = countingHasher(makePinHasher(PEPPER, { cost: 1024 }));

// ---- a tiny browser (cookie jar following Set-Cookie) ---------------------------------------------

interface Res {
  status: number;
  body: Record<string, unknown>;
  headers: Record<string, unknown>;
  raw: Buffer;
  setCookies: string[];
}

class Browser {
  jar = new Map<string, string>();
  async req(method: 'GET' | 'POST', url: string, payload?: object, o: { header?: boolean; proof?: string } = {}): Promise<Res> {
    const headers: Record<string, string> = { origin: ORIGIN };
    if (o.header !== false) headers['x-mosaid-web'] = '1';
    if (o.proof) headers[SESSION_PROOF_HEADER] = o.proof;
    if (this.jar.size > 0) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await app.inject({ method, url, headers, ...(payload !== undefined ? { payload } : {}) });
    const sc = res.headers['set-cookie'];
    const list = sc === undefined ? [] : Array.isArray(sc) ? sc : [String(sc)];
    for (const raw of list) {
      const first = raw.split(';')[0]!;
      const i = first.indexOf('=');
      const name = first.slice(0, i);
      if (/Max-Age=0\b/i.test(raw) || /Expires=Thu, 01 Jan 1970/i.test(raw)) this.jar.delete(name);
      else this.jar.set(name, first.slice(i + 1));
    }
    let body: Record<string, unknown> = {};
    try {
      body = res.json() as Record<string, unknown>;
    } catch {
      body = {};
    }
    return { status: res.statusCode, body, headers: res.headers, raw: res.rawPayload, setCookies: list };
  }
  get(url: string, o?: { header?: boolean }) {
    return this.req('GET', url, undefined, o);
  }
  post(url: string, payload: object = {}) {
    return this.req('POST', url, payload);
  }
  faces() {
    return this.get('/v1/web/shared/faces');
  }
  photo(id: string) {
    // an <img>: no X-Mosaid-Web header
    return this.get(`/v1/shared-faces/${id}`, { header: false });
  }
  login(userId: string, pin: string) {
    return this.post('/v1/web/shared/login', { userId, pin });
  }
}

// ---- fixtures ---------------------------------------------------------------------------------------

const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(text, params));

async function code(owner: Phone, userId: string, isShop: boolean, label = isShop ? 'tablette chantier' : 'phone'): Promise<string> {
  const r = await post(app, '/v1/auth/enrolments', { forUserId: userId, isShop, label }, owner.token);
  expect(r.status).toBe(200);
  return String(r.body.code);
}

async function upload(owner: Phone, kind: 'face' | 'catalog'): Promise<string> {
  const id = randomUUID();
  const res = await app.inject({
    method: 'POST',
    url: `/v1/files?id=${id}&kind=${kind}`,
    headers: { ...bearer(owner.token!), 'content-type': 'application/octet-stream' },
    payload: PLACEHOLDER,
  });
  expect(res.statusCode).toBe(200);
  return id;
}

/** A new active member of the company (role worker), optionally with a face and a PIN. */
async function person(co: SeededCompany, owner: Phone, name: string, o: { face?: 'face' | 'catalog' | 'employee' | null; pin?: string | null; choosePinOnly?: boolean } = {}) {
  const u = await sql<{ id: string }>(`INSERT INTO users (display_name) VALUES ($1) RETURNING id::text AS id`, [name]);
  const id = u[0]!.id;
  await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [co.companyId, id, co.roleIds.worker]);
  let faceId: string | null = null;
  const face = o.face === undefined ? 'face' : o.face;
  if (face === 'face' || face === 'catalog') {
    faceId = await upload(owner, face);
    await sql('UPDATE users SET face_photo_path = $2 WHERE id = $1', [id, `file:${faceId}`]);
  } else if (face === 'employee') {
    faceId = await upload(owner, 'face');
    await sql(`INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, user_id, active) VALUES ($1, $2, $3, 0, $4, true)`, [
      co.companyId,
      name,
      `file:${faceId}`,
      id,
    ]);
  }
  const pin = o.pin === undefined ? '583920' : o.pin;
  let phone: Phone | null = null;
  if (pin !== null) {
    const enrolCode = await code(owner, id, false);
    if (o.choosePinOnly) {
      const secret = randomBytes(32).toString('base64url');
      const enrolled = await post(app, '/v1/auth/enrol', { code: enrolCode, deviceSecret: secret });
      expect(enrolled.status).toBe(200);
      expect((await post(app, '/v1/auth/pin', { deviceSecret: secret, pin })).status).toBe(200);
      phone = { secret, deviceId: String(enrolled.body.deviceId) };
    } else {
      phone = await enrolAndLogin(app, enrolCode, pin);
    }
  }
  return { id, faceId, pin, phone };
}

/** The company's shop account and a browser enrolled with its code: the shared device. */
async function sharedDevice(co: SeededCompany, owner: Phone, name = 'Tablette'): Promise<{ shopUserId: string; b: Browser }> {
  const u = await sql<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ($1, true) RETURNING id::text AS id`, [name]);
  const shopUserId = u[0]!.id;
  await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [co.companyId, shopUserId, co.roleIds.worker]);
  const b = new Browser();
  const r = await b.post('/v1/web/enrol', { code: await code(owner, shopUserId, true, name) });
  expect(r).toMatchObject({ status: 200, body: { needsPin: false } });
  return { shopUserId, b };
}

const tileIds = (r: Res) => (r.body.faces as { userId: string }[]).map((f) => f.userId);

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Chantier A');
  B = await seedCompany(t, 'Chantier B');
  pool = poolFor(t, 4);
  dir = mkdtempSync(join(tmpdir(), 'erp-face-'));
  app = buildServer({ db: pool, config: testConfig({ pinPepper: PEPPER, filesDir: dir, filesMasterKey: parseMasterKey(randomBytes(32).toString('base64'), 't1')! }), pins });
  await app.ready();
  ownerA = await ownerPhone(t, app, A.companyId, A.userIds.owner, '483920');
  ownerB = await ownerPhone(t, app, B.companyId, B.userIds.owner, '483920');
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

// ---- who sees the tiles ---------------------------------------------------------------------------

describe('the tiles leak to no other browser', () => {
  it('no cookie, a personal browser, a revoked shared device -> 401 no_device, no photo', async () => {
    const p = await person(A, ownerA, 'Karim Placeholder');
    const stranger = new Browser();
    expect(await stranger.faces()).toMatchObject({ status: 401, body: { code: 'no_device' } });
    expect((await stranger.photo(p.faceId!)).status).toBe(401);

    // A browser enrolled for a person (personal device) is not a shared device.
    const personal = new Browser();
    expect((await personal.post('/v1/web/enrol', { code: await code(ownerA, p.id, false) })).status).toBe(200);
    expect(await personal.faces()).toMatchObject({ status: 401, body: { code: 'no_device' } });
    expect((await personal.photo(p.faceId!)).status).toBe(404);
    // the personal browser's /v1/web/enrol took over the person's PIN right: log the phone in again later

    const { b } = await sharedDevice(A, ownerA, 'Tablette révoquée');
    expect((await b.faces()).status).toBe(200);
    const dev = await sql<{ id: string; kind: string }>(`SELECT d.id::text AS id, d.kind FROM enrolled_devices d WHERE d.label = 'Tablette révoquée'`);
    expect(dev).toEqual([{ id: expect.any(String), kind: 'shop' }]);
    await sql('UPDATE enrolled_devices SET revoked_at = now() WHERE id = $1', [dev[0]!.id]);
    expect(await b.faces()).toMatchObject({ status: 401, body: { code: 'no_device' } });
    expect((await b.photo(p.faceId!)).status).toBe(404);
    expect((await b.get('/v1/web/session')).body).toEqual({ state: 'no_device' });
  });

  it("a guarded route: no X-Mosaid-Web header on the tiles -> 403; another company's shared device sees none of A's faces", async () => {
    const p = await person(A, ownerA, 'Samira Placeholder');
    const { b: devA } = await sharedDevice(A, ownerA);
    expect((await devA.get('/v1/web/shared/faces', { header: false })).status).toBe(403);
    const { b: devB } = await sharedDevice(B, ownerB);
    const fb = await devB.faces();
    expect(fb.status).toBe(200);
    expect(tileIds(fb)).not.toContain(p.id);
    expect((await devB.photo(p.faceId!)).status).toBe(404);
    expect((await devB.login(p.id, p.pin!)).status).toBe(401);
  });
});

describe('who is on the tiles', () => {
  it('only active people of the company with a face of kind face (own or employee record) and a PIN', async () => {
    const { b, shopUserId } = await sharedDevice(A, ownerA, 'Tablette atelier');
    const withFace = await person(A, ownerA, 'Aaa Avec Visage');
    const viaEmployee = await person(A, ownerA, 'Bbb Fiche Employe', { face: 'employee' });
    const noPin = await person(A, ownerA, 'Ccc Sans Pin', { pin: null });
    const noFace = await person(A, ownerA, 'Ddd Sans Visage', { face: null });
    const catalogFace = await person(A, ownerA, 'Eee Photo Catalogue', { face: 'catalog' });
    const inactive = await person(A, ownerA, 'Fff Inactif');
    await sql('UPDATE memberships SET active = false WHERE company_id = $1 AND user_id = $2', [A.companyId, inactive.id]);
    const other = await person(B, ownerB, 'Ggg Autre Societe');

    const r = await b.faces();
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    const ids = tileIds(r);
    expect(ids).toContain(withFace.id);
    expect(ids).toContain(viaEmployee.id);
    for (const x of [noPin.id, noFace.id, catalogFace.id, inactive.id, other.id, shopUserId, A.userIds.owner]) expect(ids).not.toContain(x);
    const tile = (r.body.faces as { userId: string; displayName: string; faceFileId: string }[]).find((f) => f.userId === withFace.id)!;
    expect(tile).toEqual({ userId: withFace.id, displayName: 'Aaa Avec Visage', faceFileId: withFace.faceId });
    // the tiles carry no phone number, role or anything else
    expect(Object.keys(tile).sort()).toEqual(['displayName', 'faceFileId', 'userId']);

    // The photo of a tile: bytes, never cached. A face of the company that is no tile: 404.
    const ph = await b.photo(withFace.faceId!);
    expect(ph.status).toBe(200);
    expect(ph.headers['cache-control']).toBe('private, no-store');
    expect(ph.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
    expect(ph.headers['x-content-type-options']).toBe('nosniff');
    expect(ph.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(ph.raw.equals(PLACEHOLDER)).toBe(true);
    expect((await b.photo(noPin.faceId!)).status).toBe(404);
    expect((await b.photo(catalogFace.faceId!)).status).toBe(404);
    expect((await b.photo(randomUUID())).status).toBe(404);
    expect((await b.photo('not-a-uuid')).status).toBe(400);

    // The shop account inactive -> the device is no shared device any more.
    await sql('UPDATE users SET active = false WHERE id = $1', [shopUserId]);
    expect((await b.faces()).status).toBe(401);
    await sql('UPDATE users SET active = true WHERE id = $1', [shopUserId]);
  });
});

// ---- the login ----------------------------------------------------------------------------------

describe('tap your face, type your PIN', () => {
  it('right PIN -> 30-minute session as the person, his own rights; logout -> back to the faces', async () => {
    const { b } = await sharedDevice(A, ownerA, 'Tablette caisse');
    const p = await person(A, ownerA, 'Hhh Connexion');
    expect((await b.get('/v1/web/session')).body).toEqual({ state: 'shared', displayName: 'Tablette caisse' });

    const l = await b.login(p.id, p.pin!);
    expect(l).toMatchObject({ status: 200, body: { expiresInSeconds: 1800 } });
    const sess = l.setCookies.find((c) => c.startsWith('__Host-mo_sess='))!;
    expect(sess).toMatch(/Max-Age=1800/);
    expect(sess).toMatch(/; HttpOnly/);
    expect((await b.get('/v1/web/session')).body).toEqual({ state: 'signed_in', displayName: 'Hhh Connexion', shared: true });
    const s = await sql<{ shared: boolean; ttl: number }>(
      `SELECT shared, extract(epoch FROM expires_at - created_at)::int AS ttl FROM auth.sessions WHERE user_id = $1 AND revoked_at IS NULL AND shared`,
      [p.id],
    );
    expect(s).toEqual([{ shared: true, ttl: 1800 }]);

    // The person's own permissions, not the shop account's (me.permissions answers for the caller).
    const me = await b.post('/v1/op/me.permissions');
    expect(me.status).toBe(200);
    // Step-up with the person's own PIN works on a shared session.
    expect((await b.post('/v1/auth/step-up', { pin: p.pin! })).status).toBe(200);

    expect((await b.post('/v1/web/logout')).status).toBe(200);
    expect((await b.get('/v1/web/session')).body).toEqual({ state: 'shared', displayName: 'Tablette caisse' });
    expect((await b.post('/v1/op/me.permissions')).status).toBe(401);
  });

  it('reserves a named shared session after the right PIN and never moves it to a phone', async () => {
    const { b, shopUserId } = await sharedDevice(A, ownerA, 'Tablette bienvenue');
    const worker = await person(A, ownerA, 'Hhh Bienvenue', { choosePinOnly: true });
    expect(tileIds(await b.faces())).toContain(worker.id);
    expect((await b.login(worker.id, '583921')).status).toBe(401);
    expect(await sql('SELECT 1 FROM auth.welcome_reservations WHERE user_id IN ($1, $2)', [worker.id, shopUserId])).toEqual([]);

    const loggedIn = await b.login(worker.id, worker.pin!);
    expect(loggedIn).toMatchObject({ status: 200, body: { expiresInSeconds: 1800 } });
    const bootstrap = await b.get('/v1/web/session?welcome=1');
    expect(bootstrap.body).toEqual({
      state: 'signed_in', displayName: 'Hhh Bienvenue', shared: true, welcomePending: true, welcomeRole: 'workshop',
    });
    const phoneLogin = await post(app, '/v1/auth/login?welcome=1', { deviceSecret: worker.phone!.secret, pin: worker.pin! });
    expect(phoneLogin.status).toBe(200);
    expect(phoneLogin.body).not.toHaveProperty('welcomePending');
    expect(await post(app, '/v1/op/onboarding.welcome_once', {}, String(phoneLogin.body.token)))
      .toEqual({ status: 200, body: { data: { show: false } } });
    expect((await b.req('POST', '/v1/op/onboarding.welcome_once', {}, { proof: String(bootstrap.headers[SESSION_PROOF_HEADER]) })).body)
      .toEqual({ data: { show: true } });
  });

  it('one person at a time: the next face login ends the previous one', async () => {
    const { b } = await sharedDevice(A, ownerA, 'Tablette partagée');
    const p1 = await person(A, ownerA, 'Iii Premier');
    const p2 = await person(A, ownerA, 'Jjj Second');
    expect((await b.login(p1.id, p1.pin!)).status).toBe(200);
    const first = b.jar.get('__Host-mo_sess')!;
    expect((await b.login(p2.id, p2.pin!)).status).toBe(200);
    const stale = new Browser();
    stale.jar.set('__Host-mo_sess', first);
    expect((await stale.post('/v1/op/me.permissions')).status).toBe(401);
    expect((await b.get('/v1/web/session')).body).toMatchObject({ state: 'signed_in', displayName: 'Jjj Second' });
    const live = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM auth.sessions WHERE shared AND revoked_at IS NULL AND user_id = ANY($1::uuid[])`, [[p1.id, p2.id]]);
    expect(live[0]!.n).toBe(1);
  });

  it('a person not on the device (no face, other company, shop account, unknown) -> 401 invalid_login, no attempt counted', async () => {
    const { b, shopUserId } = await sharedDevice(A, ownerA, 'Tablette porte');
    const noFace = await person(A, ownerA, 'Kkk Sans Visage', { face: null });
    const other = await person(B, ownerB, 'Lll Ailleurs');
    for (const [id, pin] of [
      [noFace.id, noFace.pin!],
      [other.id, other.pin!],
      [shopUserId, '583920'],
      [randomUUID(), '583920'],
    ] as const) {
      expect(await b.login(id, pin)).toMatchObject({ status: 401, body: { code: 'invalid_login' } });
    }
    const c = await sql<{ n: number }>('SELECT failed_count AS n FROM auth.credentials WHERE user_id = ANY($1::uuid[]) ORDER BY 1', [[noFace.id, other.id]]);
    expect(c.map((x) => x.n)).toEqual([0, 0]);
    expect(await new Browser().login(noFace.id, noFace.pin!)).toMatchObject({ status: 401, body: { code: 'invalid_login' } });
    expect((await b.post('/v1/web/shared/login', { userId: noFace.id, pin: '12' })).status).toBe(400);
  });

  it('lock-out kept: 5 wrong PINs lock the person (here and on his phone); at most 5 comparisons; the right PIN then fails', async () => {
    const { b } = await sharedDevice(A, ownerA, 'Tablette verrou');
    const p = await person(A, ownerA, 'Mmm Verrou');
    const before = pins.verifies;
    for (let i = 0; i < 5; i++) expect(await b.login(p.id, '902113')).toMatchObject({ status: 401, body: { code: 'invalid_login' } });
    const c = await sql<{ locked: boolean }>('SELECT locked_at IS NOT NULL AS locked FROM auth.credentials WHERE user_id = $1', [p.id]);
    expect(c[0]!.locked).toBe(true);
    expect(await b.login(p.id, p.pin!)).toMatchObject({ status: 401, body: { code: 'invalid_login' } });
    expect(pins.verifies - before).toBe(5);
    // The same lock on his own phone: the phone's live session stops, its login is refused.
    expect((await post(app, '/v1/op/me.permissions', {}, p.phone!.token)).status).toBe(401);
    expect((await post(app, '/v1/auth/login', { deviceSecret: p.phone!.secret, pin: p.pin! })).status).toBe(401);
    // A lock made on the phone holds on the shared device too (same credential).
    expect(await sql<{ e: string }>(`SELECT kind AS e FROM auth.events WHERE user_id = $1 AND kind = 'locked'`, [p.id])).toHaveLength(1);
  });

  it('a lock from the phone holds on the shared device; a live shared session stops when the person is locked', async () => {
    const { b } = await sharedDevice(A, ownerA, 'Tablette verrou 2');
    const p = await person(A, ownerA, 'Nnn Telephone');
    expect((await b.login(p.id, p.pin!)).status).toBe(200);
    for (let i = 0; i < 5; i++) await post(app, '/v1/auth/login', { deviceSecret: p.phone!.secret, pin: '902113' });
    expect((await b.post('/v1/op/me.permissions')).status).toBe(401);
    expect((await b.login(p.id, p.pin!)).status).toBe(401);
  });

  it('20 wrong PINs in parallel make at most 5 comparisons', async () => {
    const { b } = await sharedDevice(A, ownerA, 'Tablette rafale');
    const p = await person(A, ownerA, 'Ooo Rafale');
    const before = pins.verifies;
    const res = await Promise.all(Array.from({ length: 20 }, () => b.login(p.id, '902113')));
    expect(res.every((r) => r.status === 401)).toBe(true);
    expect(pins.verifies - before).toBeLessThanOrEqual(5);
  });
});

describe('enrolment', () => {
  it('a shared device re-enrolled with a personal code revokes the shared device and its session', async () => {
    const { b } = await sharedDevice(A, ownerA, 'Tablette recyclée');
    const p = await person(A, ownerA, 'Ppp Recycle');
    expect((await b.login(p.id, p.pin!)).status).toBe(200);
    const oldSession = b.jar.get('__Host-mo_sess')!;
    const q = await person(A, ownerA, 'Qqq Nouveau', { pin: null });
    expect((await b.post('/v1/web/enrol', { code: await code(ownerA, q.id, false) })).body).toEqual({ needsPin: true });
    expect(await b.faces()).toMatchObject({ status: 401, body: { code: 'no_device' } });
    const stale = new Browser();
    stale.jar.set('__Host-mo_sess', oldSession);
    expect((await stale.post('/v1/op/me.permissions')).status).toBe(401);
    const dev = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM enrolled_devices WHERE label = 'Tablette recyclée' AND revoked_at IS NULL`);
    expect(dev[0]!.n).toBe(0);
  });
});
