// QA STOP 1, D1-bis re-check: e-mail + password only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { poolFor } from './helpers.js';
import { adminApp, call, login, loginCall, newStaff, sessionCookie, type AdminApp } from './admin-helpers.js';

let t: TestDb;
let pool: DbPool;
let A: AdminApp;
beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  A = await adminApp(pool);
});
afterAll(async () => {
  await A.app.close();
  await pool.end();
  await t.db.close();
});

describe('per-e-mail rate limit cannot be dodged by spelling', () => {
  it('case, spaces, tabs, Kelvin sign, plus-less variants all share one key (max 2 here)', async () => {
    const B = await adminApp(pool, { loginEmailMax: 2, loginIpMax: 10_000 });
    const s = await newStaff(t, 'qa3-key', 'lecture', { temporary: false });
    const variants = [s.email, s.email.toUpperCase(), ` ${s.email} `, `\t${s.email}\n`, s.email.replace('k', 'K'), s.email.replace('qa', 'QA')];
    const codes: number[] = [];
    for (const v of variants) codes.push((await loginCall(B.app, v, 'wrong-password-x')).status);
    console.log('statuses', codes.join(','));
    expect(codes.filter((c) => c === 429).length).toBe(variants.length - 2);
    await B.app.close();
  });
  it('full-width / unicode look-alikes are refused 400 (never reach an account)', async () => {
    const r = await loginCall(A.app, 'ｑａ3-key@mosaid.test', 'x');
    expect(r.status).toBe(400);
  });
  it('rate-limited tries are not counted toward the account lock', async () => {
    const B = await adminApp(pool, { loginEmailMax: 2, loginIpMax: 10_000 });
    const s = await newStaff(t, 'qa3-cnt', 'lecture', { temporary: false });
    for (let i = 0; i < 10; i++) await loginCall(B.app, s.email, 'wrong-password-x');
    const n = await t.db.query<{ f: number }>('SELECT failed_count f FROM staff.staff_users WHERE id = $1', [s.id]);
    expect(n[0]!.f).toBe(2);
    await B.app.close();
  });
});

describe('temporary password session', () => {
  it('every route but session / logout / password answers password_change_required', async () => {
    const s = await newStaff(t, 'qa3-temp', 'admin');
    const cookie = await login(A.app, t, s);
    const uid = '00000000-0000-4000-8000-000000000001';
    const reqs: Array<['GET' | 'POST', string, object?]> = [
      ['GET', '/admin/v1/audit'],
      ['GET', '/admin/v1/staff'],
      ['GET', '/admin/v1/companies'],
      ['GET', `/admin/v1/companies/${uid}`],
      ['GET', '/admin/v1/health'],
      ['POST', `/admin/v1/staff/${uid}/disable`, { clientEventId: uid, reason: 'une raison valable' }],
      ['POST', `/admin/v1/companies/${uid}/reveal-phone`, { clientEventId: uid, userId: uid, reason: 'une raison valable' }],
    ];
    for (const [m, u, b] of reqs) {
      const r = await call(A.app, m, u, { cookie, ...(b ? { body: b } : {}) });
      expect(r.status, `${m} ${u} ${JSON.stringify(r.body)}`).toBe(403);
      expect(r.body.code, u).toBe('password_change_required');
    }
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie })).status).toBe(200);
  });
});

describe('session limits', () => {
  it('a second login ends the first session; sessions never share a token', async () => {
    const s = await newStaff(t, 'qa3-one', 'lecture', { temporary: false });
    const c1 = await login(A.app, t, s);
    const c2 = await login(A.app, t, s);
    expect(c1).not.toBe(c2);
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: c1 })).status).toBe(401);
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: c2 })).status).toBe(200);
  });
  it('malformed e-mail 400 does not depend on whether the account exists; unknown vs known wrong password identical', async () => {
    const s = await newStaff(t, 'qa3-same', 'lecture', { temporary: false });
    const a = await loginCall(A.app, s.email, 'wrong-password-x');
    const b = await loginCall(A.app, 'nobody-here@mosaid.test', 'wrong-password-x');
    expect(a.status).toBe(b.status);
    expect(a.raw).toBe(b.raw);
    expect(sessionCookie(a)).toBeNull();
  });
});
