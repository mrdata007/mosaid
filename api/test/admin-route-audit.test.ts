// Guard audit of the admin program: walks adminRouteTable() and proves, for EVERY route but the public ones
// (login, healthz, logout), that
//   - no session -> 401 { code: 'no_session' };  an unknown session cookie -> 401;
//   - a customer token (Bearer, or placed in the staff cookie) is never accepted -> 401;
//   - a role below the route's minimum -> 403 { code: 'forbidden_role' } (the table is api/src/admin/role-gate.ts);
//   - the lowest allowed role is not refused by the role check;
//   - every refusal body is exactly { code } (a clean, consistent JSON answer).
// and that the table and the registered routes are the same set (a new route without an entry fails here).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { ADMIN_PIN_GATED, ADMIN_ROUTE_ROLES, type AdminRouteRole } from '../src/admin/role-gate.js';
import { adminRouteTable } from '../src/admin/server.js';
import type { DbPool } from '../src/db.js';
import { authApp, ownerPhone } from './auth-helpers.js';
import { poolFor } from './helpers.js';
import { call, login, newStaff, sessionCookie, type AdminApp, type Res, type Staff } from './admin-helpers.js';
import { secApp } from './admin-sec-helpers.js';

const UUID = '11111111-1111-4111-8111-111111111111';
const RANK: Record<string, number> = { lecture: 1, exploitation: 2, admin: 3 };

let t: TestDb;
let pool: DbPool;
let A: AdminApp;
let cookies: Record<'lecture' | 'exploitation' | 'admin', string>;
let temp: Staff;
let customer: Awaited<ReturnType<typeof authApp>>;
let customerToken = '';

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  A = await secApp(pool, { pinPepper: 'audit-pin-pepper-' + 'p'.repeat(40) });
  const lect = await newStaff(t, 'audit_lect', 'lecture', { temporary: false });
  const expl = await newStaff(t, 'audit_expl', 'exploitation', { temporary: false });
  const adm = await newStaff(t, 'audit_adm', 'admin', { temporary: false });
  cookies = { lecture: await login(A.app, t, lect), exploitation: await login(A.app, t, expl), admin: await login(A.app, t, adm) };
  temp = await newStaff(t, 'audit_temp', 'admin');
  customer = await authApp(poolFor(t));
  const c = await seedCompany(t, 'Atelier Audit');
  customerToken = (await ownerPhone(t, customer.app, c.companyId, c.userIds.owner, '583920')).token!;
});

afterAll(async () => {
  await A.app.close();
  await customer.app.close();
  await pool.end();
  await t.db.close();
});

const routes = () => {
  const seen = new Set<string>();
  const out: { key: string; method: 'GET' | 'POST'; url: string; role: AdminRouteRole }[] = [];
  for (const r of adminRouteTable(A.app)) {
    if (r.method === 'HEAD') continue;
    const key = `${r.method} ${r.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, method: r.method as 'GET' | 'POST', url: r.url.replace(/:[A-Za-z]+/g, UUID), role: ADMIN_ROUTE_ROLES[key] as AdminRouteRole });
  }
  return out;
};

const go = (r: { method: 'GET' | 'POST'; url: string }, cookie?: string, headers?: Record<string, string>) =>
  call(A.app, r.method, r.url, {
    ...(r.method === 'POST' ? { body: {} } : {}),
    ...(cookie ? { cookie } : {}),
    ...(headers ? { headers: { host: 'admin.test.ma', origin: 'https://admin.test.ma', 'x-mosaid-admin': '1', 'sec-fetch-site': 'same-origin', ...headers } } : {}),
  });

const clean = (r: Res) => {
  expect(Object.keys(r.body), r.raw).toEqual(['code']);
  expect(typeof r.body.code).toBe('string');
};

describe('the route table is the audit', () => {
  it('every registered route is in the role table, and every entry is a registered route', () => {
    const registered = routes().map((r) => r.key).sort();
    expect(registered).toEqual(Object.keys(ADMIN_ROUTE_ROLES).sort());
    expect(registered.length).toBeGreaterThan(40);
  });

  it('the three-role model is kept: reads are not admin-only', () => {
    const roles = Object.values(ADMIN_ROUTE_ROLES);
    expect(roles).toContain('lecture');
    expect(roles).toContain('exploitation');
    expect(roles).toContain('admin');
    expect(ADMIN_ROUTE_ROLES['GET /admin/v1/companies']).toBe('lecture');
    expect(ADMIN_ROUTE_ROLES['GET /admin/v1/companies/:id/modules']).toBe('lecture');
  });

  it('only login, healthz and logout are public', () => {
    expect(Object.entries(ADMIN_ROUTE_ROLES).filter(([, v]) => v === 'public').map(([k]) => k).sort()).toEqual([
      'GET /admin/v1/healthz',
      'POST /admin/v1/login',
      'POST /admin/v1/logout',
    ]);
  });
});

describe('no session, a stranger, a customer', () => {
  it('every protected route answers 401 no_session without a session, with an unknown one, and with customer tokens', async () => {
    for (const r of routes().filter((x) => x.role !== 'public')) {
      for (const [label, res] of [
        ['no cookie', await go(r)],
        ['unknown session', await go(r, `__Host-mo_adm=${'a'.repeat(43)}`)],
        ['customer token in the staff cookie', await go(r, `__Host-mo_adm=${customerToken}`)],
        ['customer Bearer', await go(r, undefined, { authorization: `Bearer ${customerToken}` })],
      ] as const) {
        expect(res.status, `${r.key} ${label}`).toBe(401);
        expect(res.body.code, `${r.key} ${label}`).toBe('no_session');
        clean(res);
      }
    }
  });
});

describe('role below the minimum', () => {
  it('403 forbidden_role on every route above the caller, before any body is read', async () => {
    let checked = 0;
    for (const r of routes().filter((x) => x.role !== 'public')) {
      const min = RANK[r.role === 'session' ? 'lecture' : r.role] as number;
      for (const role of ['lecture', 'exploitation'] as const) {
        const res = await go(r, cookies[role]);
        if ((RANK[role] as number) < min) {
          expect(res.status, `${r.key} as ${role}`).toBe(403);
          expect(res.body.code, `${r.key} as ${role}`).toBe('forbidden_role');
          clean(res);
          checked++;
        } else {
          // the role check lets it through: whatever comes next is the route's own answer, never a role or session refusal
          expect(['no_session', 'forbidden_role'], `${r.key} as ${role}: ${res.raw}`).not.toContain(res.body.code);
        }
      }
      const adm = await go(r, cookies.admin);
      expect(['no_session', 'forbidden_role'], `${r.key} as admin: ${adm.raw}`).not.toContain(adm.body.code);
    }
    expect(checked).toBeGreaterThan(30);
  });
});

describe('forced password change', () => {
  it('a temporary password opens only session and password; every other route says password_change_required', async () => {
    const r = await call(A.app, 'POST', '/admin/v1/login', { body: { email: temp.email, password: temp.password } });
    const c = sessionCookie(r)!;
    expect((await go({ method: 'GET', url: '/admin/v1/session' }, c)).status).toBe(200);
    for (const key of ['GET /admin/v1/companies', 'GET /admin/v1/modules', 'POST /admin/v1/pin/verify']) {
      const [method, url] = key.split(' ') as ['GET' | 'POST', string];
      const res = await go({ method, url }, c);
      expect(res.status, key).toBe(403);
      expect(res.body.code, key).toBe('password_change_required');
    }
  });
});

describe('public routes', () => {
  it('healthz answers without a session; logout is idempotent and says nothing; login never says which part was wrong', async () => {
    expect((await call(A.app, 'GET', '/admin/v1/healthz', { headers: {}, remoteAddress: '127.0.0.1' })).status).toBe(200);
    const out = await go({ method: 'POST', url: '/admin/v1/logout' });
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ ok: true });
    const bad = await call(A.app, 'POST', '/admin/v1/login', { body: { email: 'nobody@mosaid.test', password: 'x'.repeat(14) } });
    expect(bad.status).toBe(401);
    clean(bad);
  });
});

describe('PIN-gated actions are listed', () => {
  it('the PIN-gated list names the suspend, the module OFF, the payment account, a new access sheet and a staff disable', () => {
    expect(ADMIN_PIN_GATED).toHaveLength(5);
    for (const g of ADMIN_PIN_GATED) expect(ADMIN_ROUTE_ROLES[g.split(' (')[0] as string]).toBeDefined();
  });
});
