// QA STOP 1 (independent): attacks on the admin guard and the staff functions.
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { parseAllowList } from '../src/admin/config.js';
import type { DbPool } from '../src/db.js';
import { poolFor } from './helpers.js';
import { adminApp, call, H, login, newStaff, wrongCode, type AdminApp } from './admin-helpers.js';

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

const noHeader = () => {
  const h = H();
  delete h['x-mosaid-admin'];
  return h;
};
const allow = () => parseAllowList('10.0.0.0/8') as never;

describe('guard', () => {
  it('baseline: no X-Mosaid-Admin -> 403', async () => {
    expect((await call(A.app, 'GET', '/admin/v1/session', { headers: noHeader() })).status).toBe(403);
  });
  it('percent-encoded path must not skip the X-Mosaid-Admin check', async () => {
    const r = await call(A.app, 'GET', '/%61dmin/v1/session', { headers: noHeader() });
    console.log('encoded path status', r.status, JSON.stringify(r.body));
    expect(r.status).toBe(403);
  });
  it('encoded path on a POST still needs the exact Origin', async () => {
    const h = noHeader();
    h.origin = 'https://evil.example';
    const r = await call(A.app, 'POST', '/%61dmin/v1/login', { headers: h, body: { login: 'x1', password: 'y', code: '000000' } });
    expect(r.status).toBe(403);
  });
  it('trustProxy=false: X-Forwarded-For cannot pass the allow-list', async () => {
    const B = await adminApp(pool, { allowIps: allow() });
    const res = await B.app.inject({ method: 'GET', url: '/admin/v1/session', remoteAddress: '9.9.9.9', headers: H({ 'x-forwarded-for': '10.1.1.1' }) });
    expect(res.statusCode).toBe(403);
    await B.app.close();
  });
  it('trustProxy=true: X-Forwarded-For decides (documents the exposure)', async () => {
    const B = await adminApp(pool, { trustProxy: true, allowIps: allow() });
    const res = await B.app.inject({ method: 'GET', url: '/admin/v1/session', remoteAddress: '9.9.9.9', headers: H({ 'x-forwarded-for': '10.1.1.1' }) });
    console.log('trustProxy=true spoofed XFF status', res.statusCode);
    expect(res.statusCode).toBe(401);
    await B.app.close();
  });
  // flipped by the F4 fix (builder): the loopback health check is exempt from the allow-list
  it('allow-list on: healthz from loopback answers (F4)', async () => {
    const B = await adminApp(pool, { allowIps: allow() });
    const res = await B.app.inject({ method: 'GET', url: '/admin/v1/healthz', remoteAddress: '127.0.0.1', headers: { host: 'localhost:8081' } });
    console.log('healthz with allow-list from loopback', res.statusCode);
    expect(res.statusCode).toBe(200);
    await B.app.close();
  });
  it('Bearer or customer cookie never opens a staff session', async () => {
    expect((await call(A.app, 'GET', '/admin/v1/session', { headers: H({ authorization: 'Bearer abc' }) })).status).toBe(401);
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: 'mo_session=' + 'a'.repeat(43) })).status).toBe(401);
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: '__Host-mo_adm=' + 'a'.repeat(43) })).status).toBe(401);
  });
});

describe('database', () => {
  const hashOf = (cookie: string) => createHash('sha256').update(cookie.split('=')[1]!).digest('hex');
  const asStaff = <T>(fn: (q: (s: string, p?: unknown[]) => Promise<any[]>) => Promise<T>) =>
    t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_staff');
      return fn(q as never);
    });

  // flipped by the F3 fix (builder): the login lock no longer ends an open session
  it('anonymous lock-out: 6 bad logins on a known login lock it but keep a live session (F3)', async () => {
    const s = await newStaff(t, 'qa-victim', 'lecture', { temporary: false });
    const cookie = await login(A.app, t, s);
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie })).status).toBe(200);
    for (let i = 0; i < 6; i++) await call(A.app, 'POST', '/admin/v1/login', { body: { login: s.login, password: 'wrong-pass', code: wrongCode(s) } });
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie })).status).toBe(200);
  });

  // flipped by the F5 fix (builder): note_refused takes only forbidden_role / step_up_required
  it('a lecture session cannot write arbitrary refused events (note_refused, F5)', async () => {
    const s = await newStaff(t, 'qa-lec', 'lecture', { temporary: false });
    const cookie = await login(A.app, t, s);
    await expect(asStaff((q) => q('SELECT staff.note_refused($1, $2)', [hashOf(cookie), 'forged_admin_event']))).rejects.toThrow('invalid_input');
    const n = await t.db.query<{ c: string }>("SELECT count(*)::text c FROM staff.auth_events WHERE detail = 'forged_admin_event' AND staff_id = $1", [s.id]);
    expect(n[0]!.c).toBe('0');
  });

  it('forged finish_step_up(ok=true) with no counted try is refused', async () => {
    const s = await newStaff(t, 'qa-forge', 'admin', { temporary: false });
    const cookie = await login(A.app, t, s);
    const r = await asStaff((q) => q('SELECT staff.finish_step_up($1, true, $2, true) AS ok', [hashOf(cookie), Math.floor(Date.now() / 30_000) + 5]));
    expect(r[0].ok).toBe(false);
  });

  // flipped by the F7 fix (builder): reset keeps the account disabled
  it('reset_staff keeps a disabled account disabled (CLI, F7)', async () => {
    const s = await newStaff(t, 'qa-fired', 'lecture', { temporary: false });
    await t.db.query('SELECT staff.disable_staff($1, $2)', [s.login, 'departed from the company']);
    const enc = `v1.${'A'.repeat(16)}.${'B'.repeat(27)}.${'C'.repeat(22)}`;
    await t.db.query('SELECT staff.reset_staff($1, $2, $3, $4)', [s.login, 'scrypt$1024$8$1$' + 'a'.repeat(64), 'a'.repeat(32), enc]);
    const a = await t.db.query<{ active: boolean }>('SELECT active FROM staff.staff_users WHERE login = $1', [s.login]);
    console.log('active after reset', a[0]!.active);
    expect(a[0]!.active).toBe(false);
  });

  it('no staff function is executable by PUBLIC', async () => {
    const rows = await t.db.query<{ f: string; acl: string | null }>(
      "SELECT p.oid::regprocedure::text f, p.proacl::text acl FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='staff'",
    );
    const bad = rows.filter((r) => r.acl === null || /(^\{|,)=X\//.test(r.acl));
    expect(bad).toEqual([]);
  });

  it('every staff SECURITY DEFINER function pins search_path', async () => {
    const rows = await t.db.query<{ f: string; cfg: string | null }>(
      "SELECT p.oid::regprocedure::text f, p.proconfig::text cfg FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='staff' AND p.prosecdef",
    );
    const bad = rows.filter((r) => !r.cfg || !r.cfg.includes('search_path=staff, pg_temp'));
    expect(bad).toEqual([]);
    void randomBytes;
  });
});
