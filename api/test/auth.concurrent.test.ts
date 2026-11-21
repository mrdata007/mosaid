// Task 3, PG 16 ONLY (real pool, real parallel transactions; PGlite has one connection):
//  - 20 parallel wrong logins -> locked, and at most 5 PIN comparisons were made;
//  - the API's real database login shape: a NOINHERIT login role, member of app_user and app_auth,
//    holds no privilege by itself and still runs the whole login + an operation.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { openPg } from '../../db/src/db.js';
import { pgPool, type DbPool } from '../src/db.js';
import { authApp, codeFor, enrolAndLogin, ownerPhone, post, type AuthApp } from './auth-helpers.js';
import { lastMigrationName, onPg } from './helpers.js';

describe.skipIf(!onPg)('login under real concurrency (PG 16)', () => {
  let t: TestDb;
  let A: SeededCompany;
  let pool: DbPool;
  let h: AuthApp;

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Atelier A');
    pool = pgPool(t.url as string, 10);
    h = await authApp(pool);
  });
  afterAll(async () => {
    await h.app.close();
    await pool.end();
    await t.db.close();
  });

  it('20 parallel wrong logins -> locked, and at most 5 PIN comparisons were made', async () => {
    const owner = await ownerPhone(t, h.app, A.companyId, A.userIds.owner, '483920');
    const p = await enrolAndLogin(h.app, await codeFor(h.app, owner.token!, A.userIds.ventes), '590417');
    const before = h.pins.verifies;
    const answers = await Promise.all(
      Array.from({ length: 20 }, () => post(h.app, '/v1/auth/login', { deviceSecret: p.secret, pin: '590418' })),
    );
    expect(answers.every((a) => a.status === 401 && a.body.code === 'invalid_login')).toBe(true);
    expect(h.pins.verifies - before).toBeLessThanOrEqual(5);
    const c = await t.asAdmin((q) =>
      q<{ locked: boolean }>('SELECT locked_at IS NOT NULL AS locked FROM auth.credentials WHERE user_id = $1', [A.userIds.ventes]),
    );
    expect(c[0]!.locked).toBe(true);
    expect((await post(h.app, '/v1/auth/login', { deviceSecret: p.secret, pin: '590417' })).status).toBe(401);
  });

  it('a NOINHERIT login in app_user + app_auth: no direct access, full login works', async () => {
    const role = `erp_api_t_${randomBytes(4).toString('hex')}`;
    const pw = randomBytes(12).toString('hex'); // throw-away, local container only
    await t.asAdmin((q) => q(`CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD '${pw}' IN ROLE app_user, app_auth`));
    const u = new URL(t.url as string);
    u.username = role;
    u.password = pw;
    const apiPool = pgPool(u.toString(), 4);
    const api = await authApp(apiPool);
    try {
      const direct = await openPg(u.toString());
      try {
        for (const sql of ['SELECT * FROM public.companies', 'SELECT * FROM auth.credentials', `SELECT * FROM auth.session_context('x')`]) {
          await expect(direct.query(sql), sql).rejects.toThrow(/permission denied/);
        }
      } finally {
        await direct.close();
      }
      const health = await api.app.inject({ method: 'GET', url: '/healthz' });
      expect(health.json()).toEqual({ ok: true, migrations: lastMigrationName() });
      const owner = await ownerPhone(t, api.app, A.companyId, A.userIds.rh, '815204');
      const perms = await post(api.app, '/v1/op/me.permissions', {}, owner.token);
      // The role template, not a hard-coded list (it grows as permissions are added, e.g. inbox.submit).
      const template = await t.asAdmin((q) =>
        q<{ code: string }>(
          `SELECT rp.permission_code AS code FROM role_permissions rp
             JOIN memberships m ON m.company_id = rp.company_id AND m.role_id = rp.role_id
            WHERE m.company_id = $1 AND m.user_id = $2`,
          [A.companyId, A.userIds.rh],
        ),
      );
      const want = template.map((r) => r.code).sort();
      expect(want).toEqual(expect.arrayContaining(['employees.view', 'wages.edit']));
      expect(perms.status).toBe(200);
      expect([...(perms.body.data as string[])].sort()).toEqual(want);
    } finally {
      await api.app.close();
      await apiPool.end();
      await t.asAdmin((q) => q(`DROP OWNED BY ${role}`));
      await t.asAdmin((q) => q(`DROP ROLE ${role}`));
    }
  });
});
