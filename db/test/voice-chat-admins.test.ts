// Independent review of 0502 (_voice_chat_allowed). Edge cases the author's tests do not cover.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
const MODEL = 'gemini-3.8-live';
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const as = <T extends Record<string, unknown>>(who: UserCtx, sql: string, params: unknown[] = []) => t.asUser(who, (q) => q<T>(sql, params));
const fails = (p: Promise<unknown>, code: string) => expect(p).rejects.toThrow(new RegExp(`^${code}$`));
const ctx = (c: SeededCompany, r: 'owner' | 'admin' | 'finance' | 'rh'): UserCtx => ({ userId: c.userIds[r], companyId: c.companyId });
const allowed = async (who: UserCtx): Promise<boolean> => {
  try {
    return (await as<{ a: boolean }>(who, `SELECT is_owner AS a FROM app.voice_chat_status($1, 20, 60)`, [MODEL]))[0]!.a;
  } catch (e) {
    if (String((e as Error).message) === 'not_member') return false; // no active membership: the helper is not even reached
    throw e;
  }
};
const begin = (who: UserCtx) => as(who, `SELECT * FROM app.voice_chat_begin($1, 300, 20, 60)`, [MODEL]);
const reset = async (c: SeededCompany) => {
  await admin(`DELETE FROM voice_chat_sessions WHERE company_id = $1`, [c.companyId]);
  await admin(`DELETE FROM ai_usage WHERE company_id = $1`, [c.companyId]);
};

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Rev A');
  B = await seedCompany(t, 'Rev B');
  await admin(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + 30 WHERE id = ANY($1::uuid[])`, [[A.companyId, B.companyId]]);
  await as(ctx(A, 'owner'), `SELECT app.set_company_voice_chat(true, '2026-11-21')`);
  await as(ctx(B, 'owner'), `SELECT app.set_company_voice_chat(true, '2026-11-21')`);
});
afterAll(async () => {
  await t.db.close();
});

describe("0502 / 0503 voice chat admins", () => {
  it('which templates hold users.manage, and do any also hold costs.view', async () => {
    const rows = await admin<{ k: string; um: boolean; cv: boolean }>(
      `SELECT r.template_key AS k,
              coalesce(bool_or(rp.permission_code = 'users.manage'), false) AS um, coalesce(bool_or(rp.permission_code = 'costs.view'), false) AS cv
         FROM company_roles r LEFT JOIN role_permissions rp ON rp.role_id = r.id
        WHERE r.company_id = $1 AND r.template_key IS NOT NULL GROUP BY 1 ORDER BY 1`,
      [A.companyId],
    );
    expect(rows.filter((r) => r.um).map((r) => r.k)).toContain('admin');
  });

  it('helper: owner/admin true, finance/rh false', async () => {
    expect(await allowed(ctx(A, 'owner'))).toBe(true);
    expect(await allowed(ctx(A, 'admin'))).toBe(true);
    expect(await allowed(ctx(A, 'finance'))).toBe(false);
    expect(await allowed(ctx(A, 'rh'))).toBe(false);
  });

  it('cross-company: A admin with B company context is refused; helper false; B switch untouched', async () => {
    const forged: UserCtx = { userId: A.userIds.admin, companyId: B.companyId };
    expect(await allowed(forged)).toBe(false);
    await expect(begin(forged)).rejects.toThrow();
    await expect(as(forged, `SELECT app.set_company_voice_chat(false, NULL)`)).rejects.toThrow();
    const on = (await admin<{ v: boolean }>(`SELECT voice_chat AS v FROM companies WHERE id = $1`, [B.companyId]))[0]!.v;
    expect(on).toBe(true);
  });

  it('custom role: users.manage only is allowed; inactive role / role without users.manage is not', async () => {
    await reset(A);
    const roleId = (await as<{ id: string }>(ctx(A, 'owner'), `SELECT app.create_role('Seul gestion', NULL, false)::text AS id`))[0]!.id;
    await as(ctx(A, 'owner'), `SELECT app.set_role_permissions($1, ARRAY['users.manage']::text[])`, [roleId]);
    await admin(`UPDATE memberships SET role_id = $3 WHERE company_id = $1 AND user_id = $2`, [A.companyId, A.userIds.rh, roleId]);
    const who = ctx(A, 'rh');
    expect(await allowed(who)).toBe(true);
    expect((await begin(who)).length).toBe(1);
    await reset(A);
    await admin(`UPDATE company_roles SET active = false WHERE id = $1`, [roleId]);
    expect(await allowed(who)).toBe(false);
    await admin(`UPDATE company_roles SET active = true WHERE id = $1`, [roleId]);
    await admin(`DELETE FROM role_permissions WHERE role_id = $1 AND permission_code = 'users.manage'`, [roleId]);
    expect(await allowed(who)).toBe(false);
    await fails(begin(who), 'forbidden_role');
  });

  it('deactivated user / membership: refused', async () => {
    await reset(A);
    await admin(`UPDATE users SET active = false WHERE id = $1`, [A.userIds.admin]);
    try {
      expect(await allowed(ctx(A, 'admin'))).toBe(false);
      await expect(begin(ctx(A, 'admin'))).rejects.toThrow();
    } finally {
      await admin(`UPDATE users SET active = true WHERE id = $1`, [A.userIds.admin]);
    }
    await admin(`UPDATE memberships SET active = false WHERE user_id = $1 AND company_id = $2`, [A.userIds.admin, A.companyId]);
    try {
      expect(await allowed(ctx(A, 'admin'))).toBe(false);
      await expect(begin(ctx(A, 'admin'))).rejects.toThrow();
    } finally {
      await admin(`UPDATE memberships SET active = true WHERE user_id = $1 AND company_id = $2`, [A.userIds.admin, A.companyId]);
    }
  });

  it('shop / connector device: refused even for owner and admin', async () => {
    await reset(A);
    for (const kind of ['shop', 'connector']) {
      const dev = (
        await admin<{ id: string }>(`INSERT INTO enrolled_devices (company_id, label, enrolled_by, kind) VALUES ($1, 'X', $2, $3) RETURNING id::text AS id`, [A.companyId, A.userIds.owner, kind])
      )[0]!.id;
      for (const r of ['owner', 'admin'] as const) {
        const who: UserCtx = { userId: A.userIds[r], companyId: A.companyId, deviceId: dev };
        await expect(begin(who)).rejects.toThrow(/forbidden_role/);
      }
    }
  });

  it('spend: owner + admin share one company slot (second begin is busy)', async () => {
    await reset(A);
    await begin(ctx(A, 'admin'));
    await fails(begin(ctx(A, 'owner')), 'voice_chat_busy');
    await fails(begin(ctx(A, 'admin')), 'voice_chat_busy');
  });

  it('grants of the new helper', async () => {
    const g = await admin<{ app_user: boolean; pub: boolean }>(
      `SELECT has_function_privilege('app_user', p.oid, 'EXECUTE') AS app_user,
              EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS pub
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'app' AND p.proname = '_voice_chat_allowed'`,
    );
    expect(g[0]!.pub).toBe(false);
    expect(g[0]!.app_user).toBe(false);
  });

  it('0501: every company badr, constraint, set_company_voice', async () => {
    const bad = await admin<{ n: number }>(`SELECT count(*)::int AS n FROM companies WHERE voice <> 'badr'`);
    expect(bad[0]!.n).toBe(0);
    await expect(admin(`UPDATE companies SET voice = 'ghalia' WHERE id = $1`, [A.companyId])).rejects.toThrow();
    await fails(as(ctx(A, 'owner'), `SELECT app.set_company_voice('ghalia')`), 'invalid_input');
    await as(ctx(A, 'owner'), `SELECT app.set_company_voice('badr')`);
    const c = await admin<{ convalidated: boolean }>(`SELECT convalidated FROM pg_constraint WHERE conname = 'voice_name_clips_voice_check'`);
    expect(c[0]!.convalidated).toBe(false);
  });
});
