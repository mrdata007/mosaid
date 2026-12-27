// Task 3: device-bound PIN login, shop sessions, lockout, step-up — through HTTP.
// Negative tests first-class: wrong PIN, lockout, other people's phones, replayed / expired /
// revoked sessions, other company's device, SQL text in inputs, and no secret in any log line.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSION_CODES } from '../../db/src/permissions.js';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { isWeakPin, makePinHasher } from '../src/auth/pin.js';
import { adminEnrolment, createCompany } from '../src/cli/create-company.js';
import { resetOwner } from '../src/cli/reset-owner.js';
import type { DbPool } from '../src/db.js';
import { authApp, codeFor, enrolAndLogin, newSecret, ownerPhone, PEPPER, post, type AuthApp, type Phone } from './auth-helpers.js';
import { poolFor } from './helpers.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
let h: AuthApp;
let ownerA: Phone;
let ownerB: Phone;
let shopUser = '';
// Every secret-ish string used in this file; none may appear in a log line.
const secrets: string[] = [];
const keep = <T extends string>(s: T): T => {
  secrets.push(s, sha(s));
  return s;
};

const OWNER_PIN = keep('483920');

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  await t.asAdmin(async (q) => {
    const u = await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('shop A', true) RETURNING id::text AS id`);
    shopUser = u[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, shopUser, A.roleIds.worker]);
    // Phone numbers (Task 4 will type them in; here the admin sets them).
    await q(`INSERT INTO auth.credentials (user_id, phone_e164) VALUES ($1, '+212612345678')`, [A.userIds.ventes]);
  });
  pool = poolFor(t, 4);
  h = await authApp(pool);
  ownerA = await ownerPhone(t, h.app, A.companyId, A.userIds.owner, OWNER_PIN);
  ownerB = await ownerPhone(t, h.app, B.companyId, B.userIds.owner, OWNER_PIN);
  keep(ownerA.secret);
  keep(ownerA.token!);
  keep(ownerB.secret);
  keep(ownerB.token!);
});

afterAll(async () => {
  await h.app.close();
  await pool.end();
  await t.db.close();
});

const permissions = (token: string) => post(h.app, '/v1/op/me.permissions', {}, token);

describe('PIN hashing (node:crypto scrypt + pepper)', () => {
  it('production parameters: scrypt N=32768 r=8 p=1, salt per hash, peppered, timing-safe compare', async () => {
    const pins = makePinHasher(PEPPER);
    const a = await pins.hash('482913');
    const b = await pins.hash('482913');
    expect(a.hash).toMatch(/^scrypt\$32768\$8\$1\$[0-9a-f]{64}$/);
    expect(a.salt).toMatch(/^[0-9a-f]{32}$/);
    expect(a.hash).not.toBe(b.hash);
    expect(await pins.verify('482913', a.hash, a.salt)).toBe(true);
    expect(await pins.verify('482914', a.hash, a.salt)).toBe(false);
    // Another pepper -> another hash: the pepper is part of the input.
    expect(await makePinHasher('other-pepper-' + 'x'.repeat(40)).verify('482913', a.hash, a.salt)).toBe(false);
    // A stored value that is not ours -> false, never a throw.
    expect(await pins.verify('482913', 'garbage', a.salt)).toBe(false);
  });

  it('weak PINs', () => {
    for (const p of ['111111', '000000', '123456', '654321', '012345', '987654', '345678']) expect(isWeakPin(p), p).toBe(true);
    expect(isWeakPin('345678', '+212600345678')).toBe(true);
    expect(isWeakPin('482913', '+212600345678')).toBe(false);
    expect(isWeakPin('12345')).toBe(true);
    expect(isWeakPin('12a456')).toBe(true);
  });
});

describe('enrolment', () => {
  it('valid code -> device row, needsPin true; same code again -> 401 invalid_code; expired -> 401', async () => {
    const code = keep(await codeFor(h.app, ownerA.token!, A.userIds.achats));
    const secret = keep(newSecret());
    const r = await post(h.app, '/v1/auth/enrol', { code, deviceSecret: secret });
    expect(r).toEqual({ status: 200, body: { deviceId: expect.any(String), needsPin: true } });
    const again = await post(h.app, '/v1/auth/enrol', { code, deviceSecret: keep(newSecret()) });
    expect(again).toEqual({ status: 401, body: { code: 'invalid_code' } });

    const old = keep(await codeFor(h.app, ownerA.token!, A.userIds.achats));
    expect(old).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await t.asAdmin((q) => q(`UPDATE auth.enrolments SET expires_at = now() - interval '1 second' WHERE code_hash = $1`, [sha(old)]));
    expect(await post(h.app, '/v1/auth/enrol', { code: old, deviceSecret: keep(newSecret()) })).toEqual({
      status: 401,
      body: { code: 'invalid_code' },
    });
  });

  it('weak PIN: 111111, 123456, the last 6 digits of the phone -> 400 weak_pin', async () => {
    const secret = keep(newSecret());
    await post(h.app, '/v1/auth/enrol', { code: keep(await codeFor(h.app, ownerA.token!, A.userIds.ventes)), deviceSecret: secret });
    for (const pin of ['111111', '123456', '345678']) {
      expect(await post(h.app, '/v1/auth/pin', { deviceSecret: secret, pin }), pin).toEqual({ status: 400, body: { code: 'weak_pin' } });
    }
    expect((await post(h.app, '/v1/auth/pin', { deviceSecret: secret, pin: keep('590417') })).status).toBe(200);
    // Once set, the PIN cannot be set again from that phone.
    expect(await post(h.app, '/v1/auth/pin', { deviceSecret: secret, pin: keep('590418') })).toEqual({
      status: 401,
      body: { code: 'pin_not_allowed' },
    });
  });

  // 0041: QR only for the pilot (DECISIONS 2026-11-17).
  it('typed 8-digit codes are refused: never made (digits flag -> 400), never redeemed (400 before the database)', async () => {
    expect(
      await post(h.app, '/v1/auth/enrolments', { forUserId: A.userIds.achats, isShop: false, label: 'p', digits: true }, ownerA.token),
    ).toEqual({ status: 400, body: { code: 'invalid_input' } });
    // Even a live 8-digit code in the table (made by an older build) cannot be redeemed.
    await t.asAdmin((q) =>
      q(
        `INSERT INTO auth.enrolments (company_id, code_hash, for_user_id, is_shop, device_label, created_by, expires_at)
         VALUES ($1, $2, $3, false, 'old', $4, now() + interval '10 minutes')`,
        [A.companyId, sha('48151623'), A.userIds.achats, A.userIds.owner],
      ),
    );
    expect(await post(h.app, '/v1/auth/enrol', { code: '48151623', deviceSecret: keep(newSecret()) })).toEqual({
      status: 400,
      body: { code: 'invalid_input' },
    });
    const left = await t.asAdmin((q) => q<{ used: boolean }>('SELECT used_at IS NOT NULL AS used FROM auth.enrolments WHERE code_hash = $1', [sha('48151623')]));
    expect(left).toEqual([{ used: false }]);
  });

  // 0039: a users.manage holder (admin template) may make codes within its limits (setup-ops.test.ts).
  it('a role without users.manage asking for a code -> 403 forbidden_role (from the database)', async () => {
    const rh = await enrolAndLogin(h.app, keep(await codeFor(h.app, ownerA.token!, A.userIds.rh)), keep('702418'));
    keep(rh.token!);
    keep(rh.secret);
    const r = await post(h.app, '/v1/auth/enrolments', { forUserId: A.userIds.worker, isShop: false, label: 'x' }, rh.token);
    expect(r).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  });
});

describe('login', () => {
  it('right secret + right PIN -> session; me.permissions works with it', async () => {
    const p = await enrolAndLogin(h.app, keep(await codeFor(h.app, ownerA.token!, A.userIds.rh)), keep('815204'));
    keep(p.token!);
    keep(p.secret);
    const r = await permissions(p.token!);
    expect(r.status).toBe(200);
    // 0972: A is on Marches, so payroll is on from the plan and the RH template's four payroll rights (0950: view,
    // prepare, declare, pay; never check or post) are listed too (were hidden by the default-off switch).
    expect(r.body.data).toEqual(['chatter.post', 'drive.upload', 'drive.view', 'employees.edit', 'employees.view', 'inbox.submit',
      'payroll.declare', 'payroll.pay', 'payroll.prepare', 'payroll.view', 'wages.edit', 'wages.view']); // team_chat.use is held but not listed: Messages is off (1628)
  });

  it("someone's right PIN on another person's phone -> 401", async () => {
    const fin = await enrolAndLogin(h.app, keep(await codeFor(h.app, ownerA.token!, A.userIds.finance)), keep('926150'));
    keep(fin.secret);
    // finance's PIN with the owner's phone
    expect(await post(h.app, '/v1/auth/login', { deviceSecret: ownerA.secret, pin: '926150' })).toEqual({
      status: 401,
      body: { code: 'invalid_login' },
    });
    // the owner's PIN on finance's phone
    expect(await post(h.app, '/v1/auth/login', { deviceSecret: fin.secret, pin: OWNER_PIN })).toEqual({
      status: 401,
      body: { code: 'invalid_login' },
    });
    // an unknown phone
    expect(await post(h.app, '/v1/auth/login', { deviceSecret: keep(newSecret()), pin: OWNER_PIN })).toEqual({
      status: 401,
      body: { code: 'invalid_login' },
    });
    // the owner's own phone still works (two failures above were counted, then reset)
    expect((await post(h.app, '/v1/auth/login', { deviceSecret: ownerA.secret, pin: OWNER_PIN })).status).toBe(200);
  });

  it('4 wrong then right -> ok, counter 0; 5 wrong -> locked; right while locked -> same 401 as wrong', async () => {
    const pin = keep('364071');
    const p = await enrolAndLogin(h.app, keep(await codeFor(h.app, ownerA.token!, A.userIds.production)), pin);
    keep(p.secret);
    keep(p.token!);
    const wrong = { deviceSecret: p.secret, pin: '364072' };
    for (let i = 0; i < 4; i++) expect((await post(h.app, '/v1/auth/login', wrong)).status).toBe(401);
    expect((await post(h.app, '/v1/auth/login', { deviceSecret: p.secret, pin })).status).toBe(200);
    const c = await t.asAdmin((q) => q<{ n: number }>('SELECT failed_count AS n FROM auth.credentials WHERE user_id = $1', [A.userIds.production]));
    expect(c[0]!.n).toBe(0);

    const wrongBodies = [];
    for (let i = 0; i < 5; i++) wrongBodies.push(await post(h.app, '/v1/auth/login', wrong));
    const before = h.pins.verifies;
    const locked = await post(h.app, '/v1/auth/login', { deviceSecret: p.secret, pin });
    expect(h.pins.verifies).toBe(before); // a locked account is not compared at all
    expect(locked).toEqual(wrongBodies[0]);
    expect(locked).toEqual({ status: 401, body: { code: 'invalid_login' } });
    // Locking also ends the sessions the person had.
    expect((await permissions(p.token!)).status).toBe(401);

    // The owner issues a new enrolment -> new PIN -> login ok.
    const again = await enrolAndLogin(h.app, keep(await codeFor(h.app, ownerA.token!, A.userIds.production)), keep('508217'));
    keep(again.secret);
    keep(again.token!);
    expect((await permissions(again.token!)).status).toBe(200);
  });
});

describe('sessions end when the phone or the person does', () => {
  it('devices.revoke -> that phone\'s next request is 401; B\'s owner revoking A\'s phone -> 404', async () => {
    const p = await enrolAndLogin(h.app, keep(await codeFor(h.app, ownerA.token!, A.userIds.driver)), keep('619302'));
    keep(p.secret);
    keep(p.token!);
    expect((await permissions(p.token!)).status).toBe(200);
    expect(await post(h.app, '/v1/op/devices.revoke', { deviceId: p.deviceId }, ownerB.token)).toEqual({
      status: 404,
      body: { code: 'not_found' },
    });
    expect((await permissions(p.token!)).status).toBe(200);
    expect(await post(h.app, '/v1/op/devices.revoke', { deviceId: p.deviceId }, ownerA.token)).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(await permissions(p.token!)).toEqual({ status: 401, body: { code: 'no_session' } });
    expect((await post(h.app, '/v1/auth/login', { deviceSecret: p.secret, pin: '619302' })).status).toBe(401);
    const list = await post(h.app, '/v1/op/devices.list', {}, ownerA.token);
    const row = (list.body.data as { id: string; revokedAt: string | null }[]).find((d) => d.id === p.deviceId);
    expect(row?.revokedAt).toEqual(expect.any(String));
  });

  it('user set inactive -> 401; expired session -> 401; after logout the token is dead (replay)', async () => {
    const p = await enrolAndLogin(h.app, keep(await codeFor(h.app, ownerA.token!, A.userIds.rep)), keep('730581'));
    keep(p.secret);
    keep(p.token!);
    await t.asAdmin((q) => q('UPDATE users SET active = false WHERE id = $1', [A.userIds.rep]));
    expect((await permissions(p.token!)).status).toBe(401);
    await t.asAdmin((q) => q('UPDATE users SET active = true WHERE id = $1', [A.userIds.rep]));
    expect((await permissions(p.token!)).status).toBe(200);

    await t.asAdmin((q) => q(`UPDATE auth.sessions SET expires_at = now() - interval '1 second' WHERE token_hash = $1`, [sha(p.token!)]));
    expect((await permissions(p.token!)).status).toBe(401);

    const l = await post(h.app, '/v1/auth/login', { deviceSecret: p.secret, pin: '730581' });
    const token = keep(String(l.body.token));
    expect((await post(h.app, '/v1/auth/logout', {}, token)).status).toBe(200);
    expect(await permissions(token)).toEqual({ status: 401, body: { code: 'no_session' } });
  });

  it('a made-up or malformed token -> 401 no_session', async () => {
    expect((await permissions(newSecret())).status).toBe(401);
    const res = await h.app.inject({ method: 'POST', url: '/v1/op/me.permissions', payload: {}, headers: { authorization: `Bearer ' OR 1=1 --` } });
    expect(res.statusCode).toBe(401);
  });
});

describe('shop phones', () => {
  it('shop enrolment -> session without PIN; a non-shop op (step-up or not) -> 403; /login with a shop secret -> 401', async () => {
    const code = keep(await codeFor(h.app, ownerA.token!, shopUser, true));
    const secret = keep(newSecret());
    expect(await post(h.app, '/v1/auth/enrol', { code, deviceSecret: secret })).toEqual({
      status: 200,
      body: { deviceId: expect.any(String), needsPin: false },
    });
    const s = await post(h.app, '/v1/auth/shop', { deviceSecret: secret });
    expect(s.status).toBe(200);
    const token = keep(String(s.body.token));
    expect(await permissions(token)).toEqual({ status: 200, body: { data: ['production.draft'] } });
    // 0041: an op not flagged shop is refused by the API itself, before the step-up check.
    expect(await post(h.app, '/v1/op/devices.revoke', { deviceId: ownerA.deviceId }, token)).toEqual({
      status: 403,
      body: { code: 'forbidden_role' },
    });
    expect(await post(h.app, '/v1/op/devices.list', {}, token)).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await post(h.app, '/v1/auth/enrolments', { forUserId: shopUser, isShop: true, label: 'x' }, token)).toEqual({
      status: 403,
      body: { code: 'forbidden_role' },
    });
    expect(await post(h.app, '/v1/auth/login', { deviceSecret: secret, pin: '482913' })).toEqual({ status: 401, body: { code: 'invalid_login' } });
    expect(await post(h.app, '/v1/auth/step-up', { pin: '482913' }, token)).toEqual({ status: 401, body: { code: 'invalid_login' } });
    // A personal phone cannot get a shop session.
    expect(await post(h.app, '/v1/auth/shop', { deviceSecret: ownerA.secret })).toEqual({ status: 401, body: { code: 'invalid_login' } });
  });
});

describe('step-up', () => {
  it('payroll.advance_give (PIN reduction 2026-12-04: the PIN only above 2 000 DH, in the database): 1 DH with a 61-minute-old PIN reaches the op', async () => {
    const l = await post(h.app, '/v1/auth/login', { deviceSecret: ownerA.secret, pin: OWNER_PIN });
    expect(l.status).toBe(200);
    const token = keep(String(l.body.token));
    await t.asAdmin((q) => q(`UPDATE auth.sessions SET pin_verified_at = now() - interval '61 minutes', step_up_renewed_at = NULL WHERE token_hash = $1`, [sha(token)]));
    const body = { employeeId: randomUUID(), givenOn: '2026-11-26', clientEventId: randomUUID(), amountCentimes: 100, method: 'virement', bankAccountId: randomUUID(), cashRegisterId: null };
    // an unknown employee: the op ran (no executor PIN), nothing recorded
    expect(await post(h.app, '/v1/op/payroll.advance_give', body, token)).toEqual({ status: 404, body: { code: 'not_found' } });
  });

  it.each([
    ['payroll.run_pay', () => ({ runId: randomUUID(), kind: 'wages', paidOn: '2026-11-26' })],
  ] as const)('%s requires a PIN within the business window', async (name, details) => {
    const l = await post(h.app, '/v1/auth/login', { deviceSecret: ownerA.secret, pin: OWNER_PIN });
    expect(l.status).toBe(200);
    const token = keep(String(l.body.token));
    const setWindow = (pinMinutes: number, renewedMinutes: number | null = null) => t.asAdmin((q) =>
      q(`UPDATE auth.sessions
            SET pin_verified_at = now() - make_interval(mins => $2),
                step_up_renewed_at = now() - make_interval(mins => $3)
          WHERE token_hash = $1`, [sha(token), pinMinutes, renewedMinutes]),
    );
    // Missing run/employee IDs let the request reach the operation without recording any payment.
    const body = {
      ...details(), clientEventId: randomUUID(), amountCentimes: 100,
      method: 'virement', bankAccountId: randomUUID(), cashRegisterId: null,
    };
    const pay = () => post(h.app, `/v1/op/${name}`, body, token);

    await setWindow(61);
    expect(await pay()).toEqual({ status: 401, body: { code: 'pin_required' } });
    expect(await post(h.app, '/v1/auth/step-up', { pin: OWNER_PIN }, token)).toEqual({ status: 200, body: { ok: true } });
    expect(await pay()).toEqual({ status: 404, body: { code: 'not_found' } });
    await setWindow(118, 59);
    expect(await pay()).toEqual({ status: 404, body: { code: 'not_found' } });
    await setWindow(120, 61);
    expect(await pay()).toEqual({ status: 401, body: { code: 'pin_required' } });
  });

  it('right after login -> ok; PIN check 61 minutes old -> 401 pin_required; after /v1/auth/step-up -> ok', async () => {
    const l = await post(h.app, '/v1/auth/login', { deviceSecret: ownerA.secret, pin: OWNER_PIN });
    const token = keep(String(l.body.token));
    const make = () => post(h.app, '/v1/auth/enrolments', { forUserId: A.userIds.checker, isShop: false, label: 'p' }, token);
    expect((await make()).status).toBe(200);

    await t.asAdmin((q) =>
      q(`UPDATE auth.sessions SET pin_verified_at = now() - interval '61 minutes' WHERE token_hash = $1`, [sha(token)]),
    );
    expect(await make()).toEqual({ status: 401, body: { code: 'pin_required' } });
    expect(await post(h.app, '/v1/auth/step-up', { pin: '000001' }, token)).toEqual({ status: 401, body: { code: 'invalid_login' } });
    expect(await make()).toEqual({ status: 401, body: { code: 'pin_required' } });
    expect(await post(h.app, '/v1/auth/step-up', { pin: OWNER_PIN }, token)).toEqual({ status: 200, body: { ok: true } });
    expect((await make()).status).toBe(200);
  });

  it('sliding window (0410, 60 min, business ops): a protected op at 59 min passes and renews; 61 min after the last one asks again; logout clears it', async () => {
    const l = await post(h.app, '/v1/auth/login', { deviceSecret: ownerA.secret, pin: OWNER_PIN });
    const token = keep(String(l.body.token));
    // A business step-up op (not account security): the discount ceiling of a role.
    const biz = (roleId: string = A.roleIds.rep) => post(h.app, '/v1/op/discount_limits.set', { roleId, userId: null, maxDiscountBp: 500 }, token);
    // Minutes since the last PIN or renewal (what the business window measures).
    const ageMinutes = async () =>
      Number(
        (
          await t.asAdmin((q) =>
            q<{ m: string }>(
              'SELECT extract(epoch FROM now() - greatest(pin_verified_at, coalesce(step_up_renewed_at, pin_verified_at))) / 60 AS m FROM auth.sessions WHERE token_hash = $1',
              [sha(token)],
            ),
          )
        )[0]!.m,
      );
    const setAge = (min: number) =>
      t.asAdmin((q) =>
        q(`UPDATE auth.sessions SET pin_verified_at = now() - make_interval(mins => $2), step_up_renewed_at = NULL WHERE token_hash = $1`, [sha(token), min]),
      );

    // 59 minutes after the PIN: the op passes and the window restarts (step_up_renewed_at = now).
    await setAge(59);
    expect((await biz()).status).toBe(200);
    expect(await ageMinutes()).toBeLessThan(1);
    // The real PIN time is untouched by the renewal.
    const pinAge = (await t.asAdmin((q) => q<{ m: string }>('SELECT extract(epoch FROM now() - pin_verified_at) / 60 AS m FROM auth.sessions WHERE token_hash = $1', [sha(token)])))[0]!.m;
    expect(Number(pinAge)).toBeGreaterThan(58);
    // Working steadily: 59 minutes after that protected op, again fine, again renewed.
    await t.asAdmin((q) => q(`UPDATE auth.sessions SET step_up_renewed_at = now() - interval '59 minutes', pin_verified_at = now() - interval '118 minutes' WHERE token_hash = $1`, [sha(token)]));
    expect((await biz()).status).toBe(200);
    expect(await ageMinutes()).toBeLessThan(1);

    // A read op is not a protected action: it never renews the window.
    await setAge(30);
    expect((await post(h.app, '/v1/op/people.list', {}, token)).status).toBe(200);
    expect(await ageMinutes()).toBeGreaterThan(29);

    // 61 minutes after the last protected op: the PIN is asked again, and nothing is renewed.
    await setAge(61);
    expect(await biz()).toEqual({ status: 401, body: { code: 'pin_required' } });
    expect(await ageMinutes()).toBeGreaterThan(60);
    // A refused op (here: an unknown role) inside the window does not renew it either (rolled back).
    await setAge(40);
    expect((await biz('00000000-0000-4000-8000-000000000000')).status).not.toBe(200);
    expect(await ageMinutes()).toBeGreaterThan(39);

    // Logout: the session is gone, a new login asks the PIN (pin_verified_at = the login itself).
    await setAge(5);
    expect((await post(h.app, '/v1/auth/logout', {}, token)).status).toBe(200);
    expect(await biz()).toEqual({ status: 401, body: { code: 'no_session' } });
    // The database refuses to renew a revoked session even if called directly.
    await t.asAdmin((q) => q('SELECT auth.renew_step_up($1)', [sha(token)]));
    expect(await ageMinutes()).toBeGreaterThan(4);
  });

  it('auth.renew_step_up never revives a PIN older than 60 minutes', async () => {
    const l = await post(h.app, '/v1/auth/login', { deviceSecret: ownerA.secret, pin: OWNER_PIN });
    const token = keep(String(l.body.token));
    await t.asAdmin((q) => q(`UPDATE auth.sessions SET pin_verified_at = now() - interval '61 minutes' WHERE token_hash = $1`, [sha(token)]));
    await t.asAdmin((q) => q('SELECT auth.renew_step_up($1)', [sha(token)]));
    const r = await t.asAdmin((q) => q<{ renewed: string | null }>('SELECT step_up_renewed_at::text AS renewed FROM auth.sessions WHERE token_hash = $1', [sha(token)]));
    expect(r[0]!.renewed).toBeNull();
  });

  it('account security keeps a FRESH PIN (5 min): a 6-minute-old PIN is refused there, accepted for a business op; a business renewal never counts', async () => {
    const l = await post(h.app, '/v1/auth/login', { deviceSecret: ownerA.secret, pin: OWNER_PIN });
    const token = keep(String(l.body.token));
    const setPinAge = (min: number) =>
      t.asAdmin((q) =>
        q(`UPDATE auth.sessions SET pin_verified_at = now() - make_interval(mins => $2), step_up_renewed_at = NULL WHERE token_hash = $1`, [sha(token), min]),
      );
    const credentials = () => post(h.app, '/v1/auth/credentials', { userId: A.userIds.checker }, token);
    const enrol = () => post(h.app, '/v1/auth/enrolments', { forUserId: A.userIds.checker, isShop: false, label: 'p' }, token);
    const resetPin = () => post(h.app, '/v1/op/people.reset_pin', { userId: A.userIds.checker, deviceId: A.deviceId }, token);
    const biz = () => post(h.app, '/v1/op/discount_limits.set', { roleId: A.roleIds.rep, userId: null, maxDiscountBp: 700 }, token);

    // 4 minutes: fresh for both.
    await setPinAge(4);
    expect((await enrol()).status).toBe(200);
    // 6 minutes: account routes and account ops refused, the business op accepted (60-minute window).
    await setPinAge(6);
    expect(await credentials()).toEqual({ status: 401, body: { code: 'pin_required' } });
    expect(await enrol()).toEqual({ status: 401, body: { code: 'pin_required' } });
    expect(await resetPin()).toEqual({ status: 401, body: { code: 'pin_required' } });
    expect((await biz()).status).toBe(200);
    // The business op renewed the sliding window; account security still asks for the PIN.
    expect(await credentials()).toEqual({ status: 401, body: { code: 'pin_required' } });
    expect(await enrol()).toEqual({ status: 401, body: { code: 'pin_required' } });
    // ... and so do the rights ops (PIN review ruling): role of a person, permissions of a role.
    expect(await post(h.app, '/v1/op/people.set_role', { userId: A.userIds.checker, roleId: A.roleIds.rep }, token)).toEqual({ status: 401, body: { code: 'pin_required' } });
    expect(await post(h.app, '/v1/op/roles.set_permissions', { roleId: A.roleIds.rep, codes: ['sales.own'] }, token)).toEqual({ status: 401, body: { code: 'pin_required' } });
    // PIN typed again: account security passes.
    expect(await post(h.app, '/v1/auth/step-up', { pin: OWNER_PIN }, token)).toEqual({ status: 200, body: { ok: true } });
    expect((await enrol()).status).toBe(200);
  });

  it('step-up attempts count toward the lock', async () => {
    const p = await enrolAndLogin(h.app, keep(await codeFor(h.app, ownerB.token!, B.userIds.ventes)), keep('417306'));
    keep(p.secret);
    keep(p.token!);
    for (let i = 0; i < 5; i++) await post(h.app, '/v1/auth/step-up', { pin: '417307' }, p.token);
    expect((await permissions(p.token!)).status).toBe(401);
    expect((await post(h.app, '/v1/auth/login', { deviceSecret: p.secret, pin: '417306' })).status).toBe(401);
  });
});

describe('inputs are data, never SQL', () => {
  it('SQL text in any login field -> 400 invalid_input, nothing changes', async () => {
    const evil = `x'); DELETE FROM auth.credentials; --`;
    for (const [url, body] of [
      ['/v1/auth/enrol', { code: evil, deviceSecret: evil }],
      ['/v1/auth/pin', { deviceSecret: evil, pin: evil }],
      ['/v1/auth/login', { deviceSecret: evil, pin: '123456' }],
      ['/v1/auth/login', { deviceSecret: ownerA.secret, pin: evil }],
      ['/v1/auth/shop', { deviceSecret: evil }],
    ] as const) {
      expect(await post(h.app, url, body), url).toEqual({ status: 400, body: { code: 'invalid_input' } });
    }
    expect(await post(h.app, '/v1/op/devices.revoke', { deviceId: evil }, ownerA.token)).toEqual({ status: 400, body: { code: 'invalid_input' } });
    const n = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM auth.credentials'));
    expect(n[0]!.n).toBeGreaterThan(3);
  });
});

describe('rate limits', () => {
  it('per IP and per device on the login routes -> 429 rate_limited', async () => {
    const limited = await authApp(pool, { authIpMax: 3, authDeviceMax: 1000 });
    try {
      const body = { deviceSecret: newSecret(), pin: '482913' };
      const codes = [];
      for (let i = 0; i < 5; i++) codes.push((await post(limited.app, '/v1/auth/login', body)).status);
      expect(codes).toEqual([401, 401, 401, 429, 429]);
      expect((await post(limited.app, '/v1/auth/login', body)).body).toEqual({ code: 'rate_limited' });
      // #146: asking for an enrolment code counts too.
      const asked = [];
      for (let i = 0; i < 4; i++) asked.push((await post(limited.app, '/v1/auth/enrolments', {})).status);
      expect(asked).toEqual([401, 401, 401, 429]);
    } finally {
      await limited.app.close();
    }
    const perDevice = await authApp(pool, { authIpMax: 1000, authDeviceMax: 2 });
    try {
      const one = { deviceSecret: newSecret(), pin: '482913' };
      const other = { deviceSecret: newSecret(), pin: '482913' };
      const codes = [];
      for (let i = 0; i < 3; i++) codes.push((await post(perDevice.app, '/v1/auth/login', one)).status);
      codes.push((await post(perDevice.app, '/v1/auth/login', other)).status);
      expect(codes).toEqual([401, 401, 429, 401]);
    } finally {
      await perDevice.app.close();
    }
  });

  // 0041: /enrol takes a NEW secret, so a per-secret key would be the caller's free choice.
  it('/enrol is not limited per secret: the same secret 3 times with a per-device limit of 1 -> 401 each time (only the IP limits it)', async () => {
    const perDevice = await authApp(pool, { authIpMax: 1000, authDeviceMax: 1 });
    try {
      const body = { code: newSecret(), deviceSecret: newSecret() };
      const codes = [];
      for (let i = 0; i < 3; i++) codes.push((await post(perDevice.app, '/v1/auth/enrol', body)).status);
      expect(codes).toEqual([401, 401, 401]);
    } finally {
      await perDevice.app.close();
    }
    // Its own per-IP limit (ENROL_IP_MAX_PER_MIN), lower than the other login routes'.
    const perIp = await authApp(pool, { authIpMax: 1000, authDeviceMax: 1000, enrolIpMax: 2 });
    try {
      const codes = [];
      for (let i = 0; i < 3; i++) codes.push((await post(perIp.app, '/v1/auth/enrol', { code: newSecret(), deviceSecret: newSecret() })).status);
      expect(codes).toEqual([401, 401, 429]);
      // Another address is not affected.
      const other = await perIp.app.inject({ method: 'POST', url: '/v1/auth/enrol', payload: { code: newSecret(), deviceSecret: newSecret() }, remoteAddress: '10.9.9.9' });
      expect(other.statusCode).toBe(401);
    } finally {
      await perIp.app.close();
    }
  });

  it('junk codes from many callers never block a valid code (no global failure counter)', async () => {
    const limited = await authApp(pool, { enrolIpMax: 5 });
    try {
      for (let ip = 1; ip <= 10; ip++) {
        for (let i = 0; i < 5; i++) {
          const res = await limited.app.inject({
            method: 'POST',
            url: '/v1/auth/enrol',
            payload: { code: newSecret(), deviceSecret: newSecret() },
            remoteAddress: '10.0.0.' + String(ip),
          });
          expect(res.statusCode).toBe(401);
        }
      }
      const good = keep(await codeFor(h.app, ownerA.token!, A.userIds.production));
      const r = await limited.app.inject({ method: 'POST', url: '/v1/auth/enrol', payload: { code: good, deviceSecret: keep(newSecret()) }, remoteAddress: '10.1.1.1' });
      expect([r.statusCode, r.json().needsPin]).toEqual([200, true]);
    } finally {
      await limited.app.close();
    }
  });
});

describe('logs', () => {
  it('no PIN, hash, secret or token in any log line of this file', () => {
    const text = h.logs.join('\n');
    expect(h.logs.length).toBeGreaterThan(20); // sanity: requests were logged
    // Short all-digit secrets (PINs) are matched as whole numbers only: a 6-digit PIN can turn up
    // by chance inside a timestamp or a request id, which is not a leak.
    const leaked = (s: string) => (/^\d{1,8}$/.test(s) ? new RegExp(`(?<!\\d)${s}(?!\\d)`).test(text) : text.includes(s));
    for (const s of secrets) expect(leaked(s), 'leaked a secret into the logs').toBe(false);
    expect(text).not.toMatch(/scrypt\$/);
    expect(text).not.toContain(PEPPER);
  });
});

describe('create-company and reset-owner (server commands)', () => {
  it('grants the owner the full permission catalogue at login and after owner reset', async () => {
    const c = await createCompany(t.db, { name: 'Atelier C', ownerName: 'Patron C', ownerPhone: '+212698765432' });
    keep(c.code);
    // Enable every module for this full-catalogue test; payroll and Messages start off for new companies.
    await t.asAdmin((q) => q(`UPDATE companies SET plan_tier = 'marches', payroll_enabled = true, team_chat = true WHERE id = $1`, [c.companyId]));
    const roles = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM company_roles WHERE company_id = $1', [c.companyId]));
    expect(roles[0]!.n).toBe(14); // 0771: + comptable_lecture
    // The last 6 digits of his phone are refused as a PIN.
    const secret = keep(newSecret());
    expect((await post(h.app, '/v1/auth/enrol', { code: c.code, deviceSecret: secret })).status).toBe(200);
    expect(await post(h.app, '/v1/auth/pin', { deviceSecret: secret, pin: '765432' })).toEqual({ status: 400, body: { code: 'weak_pin' } });
    expect((await post(h.app, '/v1/auth/pin', { deviceSecret: secret, pin: keep('274910') })).status).toBe(200);
    const l = await post(h.app, '/v1/auth/login', { deviceSecret: secret, pin: '274910' });
    const token = keep(String(l.body.token));
    const catalogue = [...PERMISSION_CODES].sort();
    expect([...(await permissions(token)).body.data as string[]].sort()).toEqual(catalogue);

    for (let i = 0; i < 5; i++) await post(h.app, '/v1/auth/login', { deviceSecret: secret, pin: '274911' });
    expect((await permissions(token)).status).toBe(401);
    await expect(resetOwner(t.db, { companyId: c.companyId, userId: A.userIds.ventes, revokeDevices: false })).rejects.toThrow(/not_an_owner/);
    const code = keep(await resetOwner(t.db, { companyId: c.companyId, userId: c.ownerId, revokeDevices: true }));
    const old = await t.asAdmin((q) =>
      q<{ n: number }>('SELECT count(*)::int AS n FROM enrolled_devices WHERE user_id = $1 AND revoked_at IS NULL', [c.ownerId]),
    );
    expect(old[0]!.n).toBe(0);
    const fresh = await enrolAndLogin(h.app, code, keep('630418'));
    keep(fresh.secret);
    keep(fresh.token!);
    expect([...(await permissions(fresh.token!)).body.data as string[]].sort()).toEqual(catalogue);
  });

  it('adminEnrolment refuses a user outside the company', async () => {
    await expect(adminEnrolment(t.db, { companyId: A.companyId, userId: B.userIds.owner, isShop: false, label: 'x' })).rejects.toThrow(
      /not_found/,
    );
  });
});
