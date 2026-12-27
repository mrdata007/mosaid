// Task 2: the executor — fixed operations only, session context per transaction, nothing leaks.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSION_CODES } from '../../db/src/permissions.js';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { defineOp, z } from '@erp/contract';
import type { DbPool } from '../src/db.js';
import { registerOp, REGISTRY, type Registry } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

// Test-only operations, added to a copy of the real registry.
const needsCosts = defineOp({ name: 'test.needs_costs', input: z.strictObject({}), output: z.unknown() });
const ctxProbe = defineOp({ name: 'test.ctx', input: z.strictObject({}), output: z.unknown() });

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  pool = poolFor(t, 1);
  const registry: Registry = new Map(REGISTRY);
  registry.set(needsCosts.name, registerOp(needsCosts, { sql: `SELECT app.require_permission('costs.view')`, params: () => [], guard: { permission: 'costs.view' } }));
  registry.set(ctxProbe.name, registerOp(ctxProbe, { sql: `SELECT current_user::text AS u`, params: () => [], guard: 'member', map: (r) => r }));
  app = buildServer({
    db: pool,
    config: testConfig(),
    registry,
    sessions: fakeSessions({
      'tok-worker-a': { userId: A.userIds.worker, companyId: A.companyId, deviceId: A.deviceId },
      'tok-owner-a': { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId },
      'tok-owner-b': { userId: B.userIds.owner, companyId: B.companyId, deviceId: B.deviceId },
    }),
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

const op = (name: string, token: string | null, payload: unknown = {}) =>
  app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: token ? bearer(token) : {}, payload: payload as object });

describe('executor', () => {
  it('me.permissions as a seeded worker -> [production.draft]', async () => {
    const res = await op('me.permissions', 'tok-worker-a');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ data: ['production.draft'] });
  });

  // 0972: the seeded companies are on Marches, so payroll is on from the plan; the owner switches it off first (was:
  // off until the owner opted in). The switch still acts on the caller's company only.
  it('returns the full owner catalogue after switching on payroll for this company', async () => {
    expect((await op('company.set_payroll_enabled', 'tok-owner-a', { on: false })).json()).toEqual({ data: { on: false } });
    const before = (await op('me.permissions', 'tok-owner-a')).json().data as string[];
    expect(before.sort()).toEqual(PERMISSION_CODES.filter((c) => !c.startsWith('payroll.') && !c.startsWith('team_chat.')).sort());
    expect((await op('me.company', 'tok-owner-a')).json().data.payrollEnabled).toBe(false);
    expect((await op('me.company', 'tok-owner-b')).json().data.payrollEnabled).toBe(true);
    expect((await op('company.set_payroll_enabled', 'tok-worker-a', { on: true })).statusCode).toBe(403);
    expect((await op('company.set_payroll_enabled', 'tok-owner-a', { on: true })).json()).toEqual({ data: { on: true } });
    expect((await op('me.company', 'tok-owner-a')).json().data.payrollEnabled).toBe(true);
    const res = await op('me.permissions', 'tok-owner-a');
    const data = (res.json() as { data: string[] }).data;
    expect([...data].sort()).toEqual(PERMISSION_CODES.filter((c) => !c.startsWith('team_chat.')).sort()); // 1628: Messages starts off
    expect((await op('company.set_payroll_enabled', 'tok-owner-a', { on: false })).json()).toEqual({ data: { on: false } });
    expect((await op('me.company', 'tok-owner-b')).json().data.payrollEnabled).toBe(true);
  });

  it('me.company answers the session company only', async () => {
    const resA = await op('me.company', 'tok-owner-a');
    expect(resA.body).toContain('"data"');
    const a = resA.json() as { data: { id: string; invoicingLive: boolean } };
    const b = (await op('me.company', 'tok-owner-b')).json() as { data: { id: string } };
    expect(a.data.id).toBe(A.companyId);
    expect(a.data.invoicingLive).toBe(false);
    expect(b.data.id).toBe(B.companyId);
  });

  it('no session -> 401 no_session; unknown token -> 401 no_session', async () => {
    expect((await op('me.permissions', null)).statusCode).toBe(401);
    const res = await op('me.permissions', 'tok-unknown');
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ code: 'no_session' });
  });

  it('body with an extra key -> 400 invalid_input', async () => {
    const res = await op('me.permissions', 'tok-owner-a', { sql: 'select 1' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ code: 'invalid_input' });
  });

  it('op name with SQL in it -> 404 unknown_op (the name is only a key)', async () => {
    const res = await op(encodeURIComponent('me.permissions; drop table x'), 'tok-owner-a');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ code: 'unknown_op' });
    for (const name of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      expect((await op(name, 'tok-owner-a')).json()).toEqual({ code: 'unknown_op' });
    }
  });

  it('after a request, the connection is back to the login role with no context', async () => {
    await op('me.permissions', 'tok-owner-a');
    const conn = await pool.connect();
    try {
      const rows = await conn.query<{ u: string; s: string; uid: string | null; cid: string | null; did: string | null }>(
        `SELECT current_user::text AS u, session_user::text AS s, current_setting('app.user_id', true) AS uid,
                current_setting('app.company_id', true) AS cid, current_setting('app.device_id', true) AS did`,
      );
      expect(rows[0]?.u).toBe(rows[0]?.s);
      expect(rows[0]?.uid ?? '').toBe('');
      expect(rows[0]?.cid ?? '').toBe('');
      expect(rows[0]?.did ?? '').toBe('');
    } finally {
      conn.release();
    }
  });

  it('the op runs as app_user', async () => {
    const res = await op('test.ctx', 'tok-owner-a');
    expect(res.json()).toEqual({ data: [{ u: 'app_user' }] });
  });

  it('forbidden_role from the database -> 403, and the next request on that connection works', async () => {
    const res = await op('test.needs_costs', 'tok-worker-a');
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ code: 'forbidden_role' });
    const next = await op('me.permissions', 'tok-worker-a');
    expect(next.statusCode).toBe(200);
    const conn = await pool.connect();
    try {
      const rows = await conn.query<{ u: string; s: string }>('SELECT current_user::text AS u, session_user::text AS s');
      expect(rows[0]?.u).toBe(rows[0]?.s);
    } finally {
      conn.release();
    }
  });

  it('GET on an op -> 404; broken JSON -> 400 invalid_input', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/op/me.permissions', headers: bearer('tok-owner-a') });
    expect(res.statusCode).toBe(404);
    const bad = await app.inject({
      method: 'POST',
      url: '/v1/op/me.permissions',
      headers: { ...bearer('tok-owner-a'), 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ code: 'invalid_input' });
  });
});
