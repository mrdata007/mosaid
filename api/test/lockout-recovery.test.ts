// 0156 through the API: owner and admins off the shared device's tiles; a worker's timed lock-out
// (refused while it runs, back afterwards, ended early by people.unlock_now); a notice to the owner
// (notices.mine / notices.read); the owner's own recovery by a code (/v1/web/recovery/*), the code
// captured by a fake sender (nothing is ever sent). Placeholder photo bytes and contacts only.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { makePinHasher } from '../src/auth/pin.js';
import { normaliseContact, type RecoveryMessage } from '../src/auth/recovery.js';
import type { DbPool } from '../src/db.js';
import { parseMasterKey } from '../src/files/crypto.js';
import { buildServer } from '../src/server.js';
import { enrolAndLogin, ownerPhone, PEPPER, post, type Phone } from './auth-helpers.js';
import { bearer, poolFor, testConfig } from './helpers.js';

const ORIGIN = 'https://app.test.ma';
const PLACEHOLDER = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('placeholder face bytes')]);

let t: TestDb;
let A: SeededCompany;
let pool: DbPool;
let dir: string;
let app: FastifyInstance;
let bare: FastifyInstance;
/** An e-mail only server (no SMS provider, Ali 2026-11-20). */
let emailOnly: FastifyInstance;
let ownerA: Phone;
const sent: RecoveryMessage[] = [];
const pins = makePinHasher(PEPPER, { cost: 1024 });

interface Res {
  status: number;
  body: Record<string, unknown>;
}

class Browser {
  jar = new Map<string, string>();
  constructor(private readonly server: () => FastifyInstance = () => app) {}
  async post(url: string, payload: object = {}, o: { header?: boolean } = {}): Promise<Res> {
    const headers: Record<string, string> = { origin: ORIGIN };
    if (o.header !== false) headers['x-mosaid-web'] = '1';
    if (this.jar.size > 0) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await this.server().inject({ method: 'POST', url, headers, payload });
    const sc = res.headers['set-cookie'];
    for (const raw of sc === undefined ? [] : Array.isArray(sc) ? sc : [String(sc)]) {
      const first = raw.split(';')[0]!;
      const i = first.indexOf('=');
      if (/Max-Age=0\b/i.test(raw) || /Expires=Thu, 01 Jan 1970/i.test(raw)) this.jar.delete(first.slice(0, i));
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
  async get(url: string): Promise<Res> {
    const headers: Record<string, string> = { origin: ORIGIN, 'x-mosaid-web': '1' };
    if (this.jar.size > 0) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await this.server().inject({ method: 'GET', url, headers });
    return { status: res.statusCode, body: res.json() as Record<string, unknown> };
  }
}

const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(text, params));
const op = (name: string, input: object, token: string) => post(app, `/v1/op/${name}`, input, token);

async function code(owner: Phone, userId: string, isShop: boolean): Promise<string> {
  const r = await post(app, '/v1/auth/enrolments', { forUserId: userId, isShop, label: isShop ? 'tablette' : 'phone' }, owner.token);
  expect(r.status).toBe(200);
  return String(r.body.code);
}

async function face(owner: Phone): Promise<string> {
  const id = randomUUID();
  const res = await app.inject({
    method: 'POST',
    url: `/v1/files?id=${id}&kind=face`,
    headers: { ...bearer(owner.token!), 'content-type': 'application/octet-stream' },
    payload: PLACEHOLDER,
  });
  expect(res.statusCode).toBe(200);
  return id;
}

async function person(role: 'worker' | 'admin' | 'owner', name: string, pin = '583920') {
  const u = await sql<{ id: string }>(`INSERT INTO users (display_name) VALUES ($1) RETURNING id::text AS id`, [name]);
  const id = u[0]!.id;
  if (role === 'owner') {
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, id, A.roleIds.office]);
    await sql(
      `UPDATE memberships
          SET role_id = CASE WHEN user_id = $2 THEN $3::uuid ELSE $4::uuid END
        WHERE company_id = $1 AND (user_id = $2 OR role_id = $3::uuid)`,
      [A.companyId, id, A.roleIds.owner, A.roleIds.office],
    );
    (A.userIds as Record<string, string>).owner = id;
  } else {
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, id, A.roleIds[role]]);
  }
  const f = await face(ownerA);
  await sql('UPDATE users SET face_photo_path = $2 WHERE id = $1', [id, `file:${f}`]);
  const phone = await enrolAndLogin(app, await code(ownerA, id, false), pin);
  return { id, pin, phone };
}

async function sharedDevice(): Promise<Browser> {
  const u = await sql<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Tablette', true) RETURNING id::text AS id`);
  await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, u[0]!.id, A.roleIds.worker]);
  const b = new Browser();
  expect((await b.post('/v1/web/enrol', { code: await code(ownerA, u[0]!.id, true) })).status).toBe(200);
  return b;
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  pool = poolFor(t, 4);
  dir = mkdtempSync(join(tmpdir(), 'erp-lock-'));
  const config = testConfig({ pinPepper: PEPPER, filesDir: dir, filesMasterKey: parseMasterKey(randomBytes(32).toString('base64'), 't1')! });
  app = buildServer({ db: pool, config, pins, recoverySender: { send: (m) => (sent.push(m), Promise.resolve()) } });
  bare = buildServer({ db: pool, config, pins });
  emailOnly = buildServer({ db: pool, config, pins, recoverySender: { channels: new Set(['email'] as const), send: (m) => (sent.push(m), Promise.resolve()) } });
  await app.ready();
  await bare.ready();
  await emailOnly.ready();
  ownerA = await ownerPhone(t, app, A.companyId, A.userIds.owner, '483920');
  // The owner's phone number, as create-company sets it (placeholder).
  await sql(`UPDATE auth.credentials SET phone_e164 = '+212600112233' WHERE user_id = $1`, [A.userIds.owner]);
  // The owner's photo: he has a face too, and still never gets a tile.
  const f = await face(ownerA);
  await sql('UPDATE users SET face_photo_path = $2 WHERE id = $1', [A.userIds.owner, `file:${f}`]);
});

afterAll(async () => {
  await app.close();
  await bare.close();
  await emailOnly.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('face tiles: workers only', () => {
  it('the owner and an admin (face + PIN) get no tile and no face login; a worker does', async () => {
    const adm = await person('admin', 'Admin Placeholder');
    const wk = await person('worker', 'Ouvrier Placeholder');
    const dev = await sharedDevice();
    const tiles = (await dev.get('/v1/web/shared/faces')).body.faces as { userId: string }[];
    const ids = tiles.map((x) => x.userId);
    expect(ids).toContain(wk.id);
    expect(ids).not.toContain(adm.id);
    expect(ids).not.toContain(A.userIds.owner);
    expect((await dev.post('/v1/web/shared/login', { userId: adm.id, pin: adm.pin })).status).toBe(401);
    expect((await dev.post('/v1/web/shared/login', { userId: A.userIds.owner, pin: '483920' })).status).toBe(401);
    expect((await dev.post('/v1/web/shared/login', { userId: wk.id, pin: wk.pin })).status).toBe(200);
  });
});

describe('timed lock-out of a worker', () => {
  it('5 wrong -> refused even with the right PIN; the owner is told; unlock_now ends it, PIN kept', async () => {
    const wk = await person('worker', 'Bloqué Placeholder');
    const dev = await sharedDevice();
    for (let i = 0; i < 5; i++) expect((await dev.post('/v1/web/shared/login', { userId: wk.id, pin: '000000' })).status).toBe(401);
    expect((await dev.post('/v1/web/shared/login', { userId: wk.id, pin: wk.pin })).status).toBe(401);
    // His own phone too: one lock per person.
    expect((await post(app, '/v1/auth/login', { deviceSecret: wk.phone.secret, pin: wk.pin })).status).toBe(401);

    const list = await op('people.list', {}, ownerA.token!);
    expect((list.body.data as { userId: string; locked: boolean; lockMinutesLeft: number | null }[]).find((p) => p.userId === wk.id)).toMatchObject({
      locked: true,
      lockMinutesLeft: 15,
    });

    const notices = await op('notices.mine', {}, ownerA.token!);
    const mine = (notices.body.data as { kind: string; subjectUserId: string; lockMinutes: number | null; read: boolean; subjectName: string }[]).filter(
      (n) => n.subjectUserId === wk.id,
    );
    expect(mine).toEqual([expect.objectContaining({ kind: 'member_locked', lockMinutes: 15, read: false, subjectName: 'Bloqué Placeholder' })]);
    // His session is stopped while the lock runs.
    expect((await op('notices.mine', {}, wk.phone.token!)).status).toBe(401);

    const unlocked = await op('people.unlock_now', { userId: wk.id }, ownerA.token!);
    expect(unlocked).toMatchObject({ status: 200, body: { data: { wasLocked: true } } });
    expect((await dev.post('/v1/web/shared/login', { userId: wk.id, pin: wk.pin })).status).toBe(200);
    // A worker asking for notices gets none.
    const w = await post(app, '/v1/auth/login', { deviceSecret: wk.phone.secret, pin: wk.pin });
    expect((await op('notices.mine', {}, String(w.body.token))).body.data).toEqual([]);

    expect((await op('notices.read', {}, ownerA.token!)).body.data).toMatchObject({ count: expect.any(Number) });
    const after = (await op('notices.mine', {}, ownerA.token!)).body.data as { read: boolean }[];
    expect(after.every((n) => n.read)).toBe(true);
  });

  it('after the time is over the right PIN works again (no admin needed)', async () => {
    const wk = await person('worker', 'Patient Placeholder');
    const dev = await sharedDevice();
    for (let i = 0; i < 5; i++) await dev.post('/v1/web/shared/login', { userId: wk.id, pin: '000000' });
    expect((await dev.post('/v1/web/shared/login', { userId: wk.id, pin: wk.pin })).status).toBe(401);
    await sql(`UPDATE auth.credentials SET locked_at = now() - interval '1 hour', locked_until = now() - interval '1 second' WHERE user_id = $1`, [wk.id]);
    expect((await dev.post('/v1/web/shared/login', { userId: wk.id, pin: wk.pin })).status).toBe(200);
  });
});

describe('owner recovery by a code', () => {
  const phoneOf = async (user: string) => (await sql<{ p: string }>('SELECT phone_e164 AS p FROM auth.credentials WHERE user_id = $1', [user]))[0]!.p;

  it('locked owner: phone -> code -> this browser chooses a new PIN -> logs in; other admins are told', async () => {
    const adm = await person('admin', 'Admin Témoin');
    // The owner locks himself out on his phone.
    for (let i = 0; i < 5; i++) await post(app, '/v1/auth/login', { deviceSecret: ownerA.secret, pin: '000000' });
    expect((await post(app, '/v1/auth/login', { deviceSecret: ownerA.secret, pin: '483920' })).status).toBe(401);
    const phone = await phoneOf(A.userIds.owner);
    expect(phone).toMatch(/^\+/);

    const b = new Browser();
    sent.length = 0;
    expect(await b.post('/v1/web/recovery/start', { contact: phone })).toEqual({ status: 200, body: { ok: true } });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ channel: 'sms', to: phone, code: expect.stringMatching(/^[0-9]{6}$/) });
    const wrong = sent[0]!.code === '000000' ? '111111' : '000000';
    expect((await b.post('/v1/web/recovery/finish', { code: wrong })).body).toEqual({ code: 'invalid_code' });
    // Another browser holding no request cannot use the code.
    expect((await new Browser().post('/v1/web/recovery/finish', { code: sent[0]!.code })).status).toBe(401);
    expect(await b.post('/v1/web/recovery/finish', { code: sent[0]!.code })).toEqual({ status: 200, body: { needsPin: true } });
    expect((await b.get('/v1/web/session')).body).toMatchObject({ state: 'needs_pin' });
    expect((await b.post('/v1/web/pin', { pin: '729461' })).status).toBe(200);
    expect((await b.post('/v1/web/login', { pin: '729461' })).status).toBe(200);
    expect((await b.get('/v1/web/session')).body).toMatchObject({ state: 'signed_in' });
    // The code is spent.
    expect((await b.post('/v1/web/recovery/finish', { code: sent[0]!.code })).status).toBe(401);

    const told = (await op('notices.mine', {}, adm.phone.token!)).body.data as { kind: string; subjectUserId: string }[];
    expect(told).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'owner_recovered', subjectUserId: A.userIds.owner })]));
    // Owner's phone: the new PIN works there too (one PIN per person).
    const again = await post(app, '/v1/auth/login', { deviceSecret: ownerA.secret, pin: '729461' });
    expect(again.status).toBe(200);
    ownerA = { ...ownerA, token: String(again.body.token) };
  });

  it('#144: a shared shop device gets no code and cannot finish a recovery; the tablet keeps working, the code is not spent', async () => {
    const dev = await sharedDevice();
    expect((await dev.get('/v1/web/shared/faces')).status).toBe(200);
    sent.length = 0;
    // No code is sent from the tablet.
    expect(await dev.post('/v1/web/recovery/start', { contact: await phoneOf(A.userIds.owner) })).toEqual({ status: 403, body: { code: 'shared_device' } });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([]);
    // A request made in a personal browser; its cookie then reaches the tablet's browser.
    const own = new Browser();
    expect((await own.post('/v1/web/recovery/start', { contact: await phoneOf(A.userIds.owner) })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 0));
    const right = sent[0]!.code;
    const wrong = right === '000000' ? '111111' : '000000';
    const device = [...dev.jar].find(([k]) => !own.jar.has(k))!;
    for (const [k, v] of own.jar) dev.jar.set(k, v);
    // Wrong and right code alike: the same refusal, no hint about the code.
    expect(await dev.post('/v1/web/recovery/finish', { code: wrong })).toEqual({ status: 403, body: { code: 'shared_device' } });
    expect(await dev.post('/v1/web/recovery/finish', { code: right })).toEqual({ status: 403, body: { code: 'shared_device' } });
    expect((await dev.get('/v1/web/shared/faces')).status).toBe(200);
    // Without the tablet's cookie the same right code still works (not spent, no try counted).
    dev.jar.delete(device[0]);
    expect(await dev.post('/v1/web/recovery/finish', { code: right })).toEqual({ status: 200, body: { needsPin: true } });
  });

  it("unknown contact, an admin's phone: same answer, nothing sent; junk -> 400; no header -> 403", async () => {
    const adm = await person('admin', 'Admin Contact');
    await sql(`UPDATE auth.credentials SET phone_e164 = '+212600445566' WHERE user_id = $1`, [adm.id]);
    const b = new Browser();
    sent.length = 0;
    expect(await b.post('/v1/web/recovery/start', { contact: '+212699999999' })).toEqual({ status: 200, body: { ok: true } });
    expect(await b.post('/v1/web/recovery/start', { contact: await phoneOf(adm.id) })).toEqual({ status: 200, body: { ok: true } });
    expect(await b.post('/v1/web/recovery/start', { contact: 'nobody@example.test' })).toEqual({ status: 200, body: { ok: true } });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([]);
    expect((await b.post('/v1/web/recovery/start', { contact: 'x' })).status).toBe(400);
    expect((await b.post('/v1/web/recovery/finish', { code: '12' })).status).toBe(400);
    expect((await b.post('/v1/web/recovery/start', { contact: '+212699999999' }, { header: false })).status).toBe(403);
  });

  it('the owner sets a recovery e-mail (PIN again), the code goes there; an admin may not set one', async () => {
    const adm = await person('admin', 'Admin Mail');
    const set = await op('recovery.set_email', { email: 'Patron@Example.TEST' }, ownerA.token!);
    expect(set.status).toBe(200);
    expect((await op('recovery.get', {}, ownerA.token!)).body.data).toMatchObject({ email: 'patron@example.test', phoneTail: expect.any(String) });
    expect((await op('recovery.set_email', { email: 'a@example.test' }, adm.phone.token!)).status).toBe(403);
    expect((await op('recovery.get', {}, ownerA.token!)).body.data).toMatchObject({ emailVerified: false });
    // Not verified yet: never used.
    const b = new Browser();
    sent.length = 0;
    await b.post('/v1/web/recovery/start', { contact: 'patron@example.test' });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([]);
    // The owner, signed in in a browser, verifies it: a code to the e-mail, typed back.
    const web = new Browser();
    expect((await web.post('/v1/web/enrol', { code: await code(ownerA, A.userIds.owner, false) })).body).toEqual({ needsPin: true });
    expect((await web.post('/v1/web/pin', { pin: '729461' })).status).toBe(200);
    expect((await web.post('/v1/web/login', { pin: '729461' })).status).toBe(200);
    expect(await web.post('/v1/web/recovery/email/start')).toEqual({ status: 200, body: { ok: true } });
    expect(sent).toEqual([expect.objectContaining({ channel: 'email', to: 'patron@example.test' })]);
    const check = sent[0]!.code;
    expect((await web.post('/v1/web/recovery/email/finish', { code: check === '000000' ? '111111' : '000000' })).status).toBe(401);
    expect((await web.post('/v1/web/recovery/email/finish', { code: check })).status).toBe(200);
    // set_pin of the browser above ended the phone's session: log the phone in again.
    const again = await post(app, '/v1/auth/login', { deviceSecret: ownerA.secret, pin: '729461' });
    ownerA = { ...ownerA, token: String(again.body.token) };
    // 0221: a newly verified e-mail is the route.
    expect((await op('recovery.get', {}, ownerA.token!)).body.data).toMatchObject({ emailVerified: true, channel: 'email' });
    // 0157: SMS chosen explicitly (a server with SMS) -> the e-mail gets nothing; the owner picks e-mail again.
    expect((await op('recovery.set_channel', { channel: 'sms' }, ownerA.token!)).status).toBe(200);
    sent.length = 0;
    await b.post('/v1/web/recovery/start', { contact: 'patron@example.test' });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([]);
    expect((await op('recovery.set_channel', { channel: 'email' }, ownerA.token!)).status).toBe(200);
    expect((await op('recovery.get', {}, ownerA.token!)).body.data).toMatchObject({ channel: 'email' });
    sent.length = 0;
    await b.post('/v1/web/recovery/start', { contact: ' PATRON@example.test ' });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([expect.objectContaining({ channel: 'email', to: 'patron@example.test' })]);
    // No session -> 401.
    expect((await new Browser().post('/v1/web/recovery/email/start')).status).toBe(401);
  });

  it('a server with no code sender: 503 recovery_unavailable, before anything else', async () => {
    const b = new Browser(() => bare);
    expect(await b.post('/v1/web/recovery/start', { contact: '+212600000000' })).toEqual({ status: 503, body: { code: 'recovery_unavailable' } });
    expect(await b.post('/v1/web/recovery/finish', { code: '123456' })).toEqual({ status: 503, body: { code: 'recovery_unavailable' } });
  });

  it('the channels route says what the server can send on (no cookie needed)', async () => {
    expect((await new Browser().post('/v1/web/recovery/channels')).body).toEqual({ sms: true, email: true });
    expect((await new Browser(() => emailOnly).post('/v1/web/recovery/channels')).body).toEqual({ sms: false, email: true });
    expect((await new Browser(() => bare).post('/v1/web/recovery/channels')).body).toEqual({ sms: false, email: false });
  });

  it('e-mail only server: any phone -> 409 recovery_email_only (owner or not, before any lookup); 0221: a verified e-mail works even with SMS chosen', async () => {
    const owner = A.userIds.owner;
    // As the e-mail test above leaves it: verified, e-mail chosen. Fresh counters (3 codes an hour).
    await sql(`UPDATE auth.credentials SET email = 'patron@example.test', email_verified_at = now() WHERE user_id = $1`, [owner]);
    await sql(`UPDATE auth.credentials SET recovery_channel = 'sms' WHERE user_id = $1`, [owner]);
    await sql('DELETE FROM auth.recoveries WHERE user_id = $1', [owner]);
    const b = new Browser(() => emailOnly);
    sent.length = 0;
    const refused = { status: 409, body: { code: 'recovery_email_only' } };
    // The owner's own phone and an unknown number: the very same answer, no row, no code.
    expect(await b.post('/v1/web/recovery/start', { contact: await phoneOf(owner) })).toEqual(refused);
    expect(await b.post('/v1/web/recovery/start', { contact: '+212699999999' })).toEqual(refused);
    expect(await b.post('/v1/web/recovery/start', { contact: '0612345678' })).toEqual(refused);
    // An unknown e-mail: the plain answer, nothing sent, no row.
    expect(await b.post('/v1/web/recovery/start', { contact: 'nobody@example.test' })).toEqual({ status: 200, body: { ok: true } });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([]);
    expect((await sql<{ n: number }>('SELECT count(*)::int AS n FROM auth.recoveries WHERE user_id = $1', [owner]))[0]!.n).toBe(0);
    // Junk is still 400 before anything else.
    expect((await b.post('/v1/web/recovery/start', { contact: 'x' })).status).toBe(400);
    // 0221: SMS once chosen, but this server has none: the verified e-mail gets the code (same answer).
    expect(await b.post('/v1/web/recovery/start', { contact: 'patron@example.test' })).toEqual({ status: 200, body: { ok: true } });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([expect.objectContaining({ channel: 'email', to: 'patron@example.test' })]);
    const wrong = sent[0]!.code === '000000' ? '111111' : '000000';
    expect((await b.post('/v1/web/recovery/finish', { code: wrong })).status).toBe(401);
    expect(await b.post('/v1/web/recovery/finish', { code: sent[0]!.code })).toEqual({ status: 200, body: { needsPin: true } });
  });

  it('0221: recovery.set_channel sms is refused by an e-mail only server (409 recovery_email_only, nothing stored); e-mail passes', async () => {
    const owner = A.userIds.owner;
    await sql(`UPDATE auth.credentials SET email = 'patron@example.test', email_verified_at = now(), recovery_channel = 'email' WHERE user_id = $1`, [owner]);
    const again = await post(app, '/v1/auth/login', { deviceSecret: ownerA.secret, pin: '729461' });
    ownerA = { ...ownerA, token: String(again.body.token) };
    expect(await post(emailOnly, '/v1/op/recovery.set_channel', { channel: 'sms' }, ownerA.token)).toMatchObject({ status: 409, body: { code: 'recovery_email_only' } });
    expect((await op('recovery.get', {}, ownerA.token!)).body.data).toMatchObject({ channel: 'email' });
    expect((await post(emailOnly, '/v1/op/recovery.set_channel', { channel: 'email' }, ownerA.token)).status).toBe(200);
    // A server with SMS still lets the owner choose it (PIN fresh from the login above).
    expect((await op('recovery.set_channel', { channel: 'sms' }, ownerA.token!)).status).toBe(200);
  });

  it('contacts are normalised: +E.164, 00..., a Moroccan 06 number, e-mail lower-case; anything else -> null', () => {
    expect(normaliseContact('+212 6 12 34 56 78')).toBe('+212612345678');
    expect(normaliseContact('00212612345678')).toBe('+212612345678');
    expect(normaliseContact('06.12.34.56.78')).toBe('+212612345678');
    expect(normaliseContact(' Ali@Example.TEST ')).toBe('ali@example.test');
    expect(normaliseContact('12345')).toBeNull();
    expect(normaliseContact('a@b')).toBeNull();
    // #361: an e-mail keeps any Arabic-Indic digits as typed (only the case is folded); a phone is read as Western digits.
    expect(normaliseContact(' Sara٣@Exemple.MA ')).toBe('sara٣@exemple.ma');
    expect(normaliseContact('+٢١٢٦١٢٣٤٥٦٧٨')).toBe('+212612345678');
  });
});
