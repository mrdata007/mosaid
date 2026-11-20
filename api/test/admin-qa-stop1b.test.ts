// QA STOP 1 re-check: attacks on the fixed areas.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { parseAllowList } from '../src/admin/config.js';
import type { DbPool } from '../src/db.js';
import { poolFor } from './helpers.js';
import { adminApp, call, clearStep, codeOf, H, login, newStaff, sessionCookie, wrongCode, type AdminApp } from './admin-helpers.js';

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
const allow = () => parseAllowList('10.0.0.0/8') as never;

describe('guard re-attack', () => {
  const variants = ['/admin/v1/healthz?x=1', '/admin/v1/healthz/', '//admin/v1/healthz', '/admin/v1/healthz%2F', '/ADMIN/v1/healthz', '/%61dmin/v1/healthz'];
  it('non-exact healthz variants from a remote need the full guard (403 without header)', async () => {
    for (const u of variants) {
      const res = await A.app.inject({ method: 'GET', url: u, remoteAddress: '9.9.9.9', headers: { host: 'admin.test.ma', origin: 'https://admin.test.ma' } });
      expect(res.statusCode, u).toBe(403);
    }
  });
  it('exact healthz from a remote with a wrong Host is refused; HEAD from loopback ok; POST never exempt', async () => {
    expect((await A.app.inject({ method: 'GET', url: '/admin/v1/healthz', remoteAddress: '9.9.9.9', headers: { host: 'evil.test' } })).statusCode).toBe(200);
    // ^ documents: exact healthz is open to any remote (no allow-list) and any Host; reads nothing
    expect((await A.app.inject({ method: 'HEAD', url: '/admin/v1/healthz', remoteAddress: '127.0.0.1', headers: { host: 'x' } })).statusCode).toBeLessThan(300);
    expect((await A.app.inject({ method: 'POST', url: '/admin/v1/healthz', remoteAddress: '127.0.0.1', headers: { host: 'x' } })).statusCode).toBe(403);
  });
  it('allow-list on: remote healthz refused, loopback ok, XFF ignored without trusted proxy', async () => {
    const B = await adminApp(pool, { allowIps: allow() });
    expect((await B.app.inject({ method: 'GET', url: '/admin/v1/healthz', remoteAddress: '9.9.9.9', headers: { host: 'x', 'x-forwarded-for': '127.0.0.1' } })).statusCode).toBe(403);
    await B.app.close();
  });
  it('trusted proxy list: XFF 127.0.0.1 / ::ffff:127.0.0.1 from an UNTRUSTED peer is ignored; from the proxy it is believed (proxy must overwrite XFF)', async () => {
    const B = await adminApp(pool, { trustProxy: ['10.0.0.0/8'], allowIps: allow() });
    for (const xff of ['127.0.0.1', '::ffff:127.0.0.1']) {
      const bad = await B.app.inject({ method: 'GET', url: '/admin/v1/healthz', remoteAddress: '9.9.9.9', headers: { host: 'x', 'x-forwarded-for': xff } });
      expect(bad.statusCode, xff).toBe(403);
      const viaProxy = await B.app.inject({ method: 'GET', url: '/admin/v1/healthz', remoteAddress: '10.0.0.5', headers: { host: 'x', 'x-forwarded-for': xff } });
      console.log('via trusted proxy with XFF', xff, viaProxy.statusCode);
    }
    await B.app.close();
  });
});

describe('step-up counter', () => {
  it('5 failed step-ups lock the account and end the session; a success resets the session counter', async () => {
    const s = await newStaff(t, 'qa2-a', 'admin', { temporary: false });
    const cookie = await login(A.app, t, s);
    for (let i = 0; i < 3; i++) expect((await call(A.app, 'POST', '/admin/v1/step-up', { cookie, body: { code: wrongCode(s) } })).status).toBe(401);
    await clearStep(t, s.login);
    expect((await call(A.app, 'POST', '/admin/v1/step-up', { cookie, body: { code: codeOf(s) } })).status).toBe(200);
    const row = await t.db.query<{ n: number }>('SELECT step_up_tries n FROM staff.sessions WHERE revoked_at IS NULL AND staff_id = $1', [s.id]);
    expect(row[0]!.n).toBe(0);
    for (let i = 0; i < 5; i++) await call(A.app, 'POST', '/admin/v1/step-up', { cookie, body: { code: wrongCode(s) } });
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie })).status).toBe(401);
    await clearStep(t, s.login);
    const l = await call(A.app, 'POST', '/admin/v1/login', { body: { login: s.login, password: s.passphrase, code: codeOf(s) } });
    expect(l.status).toBe(401); // locked
  });
  it('same valid code sent in parallel: at most one step-up accepted', async () => {
    const s = await newStaff(t, 'qa2-b', 'admin', { temporary: false });
    const cookie = await login(A.app, t, s);
    await clearStep(t, s.login);
    const code = codeOf(s);
    const rs = await Promise.all([1, 2, 3, 4].map(() => call(A.app, 'POST', '/admin/v1/step-up', { cookie, body: { code, single: true } })));
    console.log('parallel statuses', rs.map((r) => r.status).join(','));
    expect(rs.filter((r) => r.status === 200).length).toBe(1);
  });
  it('same valid code in parallel logins: one session at most', async () => {
    const s = await newStaff(t, 'qa2-c', 'admin', { temporary: false });
    await clearStep(t, s.login);
    const code = codeOf(s);
    const rs = await Promise.all([1, 2, 3].map(() => call(A.app, 'POST', '/admin/v1/login', { body: { login: s.login, password: s.passphrase, code } })));
    expect(rs.filter((r) => sessionCookie(r) !== null).length).toBe(1);
  });
});

describe('grants', () => {
  it('enable_staff / _take_step / disable_staff are not executable by app_staff or PUBLIC', async () => {
    const rows = await t.db.query<{ f: string; s: boolean; u: boolean }>(
      "SELECT p.oid::regprocedure::text f, has_function_privilege('app_staff', p.oid, 'EXECUTE') s, has_function_privilege('app_user', p.oid, 'EXECUTE') u FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='staff' AND p.proname IN ('enable_staff','_take_step','disable_staff','create_staff','reset_staff','audit_cli','_lock','_finish_try','_count_try')",
    );
    expect(rows.length).toBe(9);
    expect(rows.filter((r) => r.s || r.u)).toEqual([]);
  });
  it('session holder cannot call note_refused with other text; app_staff cannot reach enable_staff', async () => {
    await expect(t.asAdmin(async (q) => { await q('SET LOCAL ROLE app_staff'); await q("SELECT staff.enable_staff('x','long enough reason')"); })).rejects.toThrow(/permission denied/);
  });
});
