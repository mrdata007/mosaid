// Task 2: companies, users, memberships, enrolled devices — and that company A can never see or
// change company B's rows. Every check runs as app_user through asUser (the server's runtime role).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEMPLATE_ROLES } from '../src/permissions.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
});

afterAll(async () => {
  await t.db.close();
});

function ctx(company: SeededCompany, role: keyof SeededCompany['userIds'], companyId = company.companyId): UserCtx {
  return { userId: company.userIds[role], companyId };
}

async function count(c: UserCtx, table: string): Promise<number> {
  const rows = await t.asUser(c, (q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`));
  return Number(rows[0]?.n);
}

describe('tenancy isolation', () => {
  it("A's owner sees only A: 1 company, 15 memberships (one per seeded role, 0771 comptable_lecture), 1 device", async () => {
    const owner = ctx(A, 'owner');
    expect(await count(owner, 'companies')).toBe(1);
    expect(await count(owner, 'memberships')).toBe(15);
    expect(await count(owner, 'enrolled_devices')).toBe(1);
    const rows = await t.asUser(owner, (q) => q<{ id: string; c: string | null }>('SELECT id::text, app.current_company_id()::text AS c FROM companies'));
    expect(rows).toEqual([{ id: A.companyId, c: A.companyId }]);
  });

  it("A's owner pointing app.company_id at B (no membership) gets NULL company and 0 rows", async () => {
    const wrong = ctx(A, 'owner', B.companyId);
    const rows = await t.asUser(wrong, (q) => q<{ c: string | null }>('SELECT app.current_company_id()::text AS c'));
    expect(rows[0]?.c).toBeNull();
    expect(await count(wrong, 'companies')).toBe(0);
    expect(await count(wrong, 'memberships')).toBe(0);
    expect(await count(wrong, 'enrolled_devices')).toBe(0);
    expect(await count(wrong, 'users')).toBe(0);
  });

  it("A's owner cannot update B's company or insert a membership into B", async () => {
    const owner = ctx(A, 'owner');
    const changed = await t.asUser(owner, (q) =>
      q<{ id: string }>(`UPDATE companies SET name = 'x' WHERE id = $1 RETURNING id`, [B.companyId]),
    );
    expect(changed).toHaveLength(0);
    const name = await t.asAdmin((q) => q<{ name: string }>('SELECT name FROM companies WHERE id = $1', [B.companyId]));
    expect(name[0]?.name).toBe('Atelier B');

    await expect(
      t.asUser(owner, (q) =>
        q(`INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)`, [B.companyId, A.userIds.worker, B.roleIds.worker]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("1296: nobody adds a membership with a direct INSERT; the owner adds people through app.create_member", async () => {
    const newUser = await t.asAdmin((q) =>
      q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Nouveau') RETURNING id::text`),
    );
    const userId = newUser[0]!.id;

    for (const role of ['office', 'admin', 'owner'] as const) {
      await expect(
        t.asUser(ctx(A, role), (q) =>
          q(`INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)`, [A.companyId, userId, A.roleIds.office]),
        ),
      ).rejects.toThrow(/permission denied/);
    }
    const none = await t.asAdmin((q) =>
      q<{ n: number }>('SELECT count(*)::int AS n FROM memberships WHERE company_id = $1 AND user_id = $2', [A.companyId, userId]),
    );
    expect(none[0]?.n).toBe(0);

    const made = await t.asUser(ctx(A, 'owner'), (q) =>
      q<{ id: string }>(`SELECT app.create_member('Nouvelle personne', '+212690001296', $1)::text AS id`, [A.roleIds.office]),
    );
    const rows = await t.asAdmin((q) =>
      q<{ n: number }>('SELECT count(*)::int AS n FROM memberships WHERE company_id = $1 AND user_id = $2', [A.companyId, made[0]!.id]),
    );
    expect(rows[0]?.n).toBe(1);
  });

  it("an inactive membership gives that user a NULL company", async () => {
    const user = await t.asAdmin((q) => q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Temp') RETURNING id::text`));
    const userId = user[0]!.id;
    await t.asAdmin((q) => q(`INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)`, [A.companyId, userId, A.roleIds.rep]));
    const c = { userId, companyId: A.companyId };

    const before = await t.asUser(c, (q) => q<{ c: string | null }>('SELECT app.current_company_id()::text AS c'));
    expect(before[0]?.c).toBe(A.companyId);

    // 1296: sessions no longer UPDATE memberships directly; the owner uses the op.
    await t.asUser(ctx(A, 'owner'), (q) => q('SELECT app.set_member_active($1, false)', [userId]));

    const after = await t.asUser(c, (q) => q<{ c: string | null }>('SELECT app.current_company_id()::text AS c'));
    expect(after[0]?.c).toBeNull();
    expect(await count(c, 'memberships')).toBe(0);
  });

  it('an inactive user gets a NULL company even with an active membership', async () => {
    const user = await t.asAdmin((q) => q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Parti') RETURNING id::text`));
    const userId = user[0]!.id;
    await t.asAdmin((q) => q(`INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)`, [A.companyId, userId, A.roleIds.driver]));
    await t.asAdmin((q) => q('UPDATE users SET active = false WHERE id = $1', [userId]));
    const rows = await t.asUser({ userId, companyId: A.companyId }, (q) => q<{ c: string | null }>('SELECT app.current_company_id()::text AS c'));
    expect(rows[0]?.c).toBeNull();
  });

  it('a user in both A and B sees only the company named in app.company_id', async () => {
    const user = await t.asAdmin((q) => q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Double') RETURNING id::text`));
    const userId = user[0]!.id;
    await t.asAdmin((q) =>
      q(`INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $3, $4), ($2, $3, $5)`, [
        A.companyId,
        B.companyId,
        userId,
        A.roleIds.office,
        B.roleIds.checker,
      ]),
    );

    for (const [company, role] of [
      [A, 'office'],
      [B, 'checker'],
    ] as const) {
      const c = { userId, companyId: company.companyId };
      const ids = await t.asUser(c, (q) => q<{ id: string }>('SELECT DISTINCT company_id::text AS id FROM memberships'));
      expect(ids).toEqual([{ id: company.companyId }]);
      const comp = await t.asUser(c, (q) => q<{ id: string }>('SELECT id::text FROM companies'));
      expect(comp).toEqual([{ id: company.companyId }]);
      const devs = await t.asUser(c, (q) => q<{ id: string }>('SELECT DISTINCT company_id::text AS id FROM enrolled_devices'));
      expect(devs).toEqual([{ id: company.companyId }]);
      const r = await t.asUser(c, (q) => q<{ p: string[] }>('SELECT app.my_permissions() AS p'));
      expect(r[0]?.p).toEqual([...TEMPLATE_ROLES[role]].sort());
    }
  });

  it('users: a member sees only users who share the current company', async () => {
    const visible = await t.asUser(ctx(A, 'worker'), (q) => q<{ id: string }>('SELECT id::text FROM users'));
    const ids = visible.map((r) => r.id);
    for (const id of Object.values(A.userIds)) expect(ids).toContain(id);
    for (const id of Object.values(B.userIds)) expect(ids).not.toContain(id);
  });

  it('app.require_permission: forbidden_role for a worker, not_member with no context, passes for owner', async () => {
    await expect(t.asUser(ctx(A, 'worker'), (q) => q(`SELECT app.require_permission('stock.post')`))).rejects.toThrow(
      'forbidden_role',
    );
    await expect(
      t.asUser({ userId: '', companyId: '' }, (q) => q(`SELECT app.require_permission('stock.post')`)),
    ).rejects.toThrow('not_member');
    await expect(
      t.asUser(ctx(A, 'owner', B.companyId), (q) => q(`SELECT app.require_permission('stock.post')`)),
    ).rejects.toThrow('not_member');
    await t.asUser(ctx(A, 'owner'), (q) => q(`SELECT app.require_permission('stock.post')`));
  });

  it("delete is not granted: A's owner cannot delete memberships", async () => {
    await expect(t.asUser(ctx(A, 'owner'), (q) => q('DELETE FROM memberships'))).rejects.toThrow(/permission denied/);
  });

  // 0041: no direct writes at all (devices.manage removed); phones come only from an enrolment
  // (auth.redeem_enrolment) and are revoked only by app.revoke_device.
  it('enrolled devices: nobody writes the table directly, not even the owner', async () => {
    for (const role of ['office', 'owner', 'admin'] as const) {
      await expect(
        t.asUser(ctx(A, role), (q) => q(`INSERT INTO enrolled_devices (company_id, label) VALUES ($1, 'Tel 2')`, [A.companyId])),
        role,
      ).rejects.toThrow(/permission denied/);
      await expect(
        t.asUser(ctx(A, role), (q) => q(`UPDATE enrolled_devices SET revoked_at = now()`)),
        role,
      ).rejects.toThrow(/permission denied/);
    }
    // The device user must still be a member of the same company (foreign key, any writer).
    await expect(
      t.asAdmin((q) =>
        q(`INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by) VALUES ($1, 'Tel 3', $2, $3)`, [A.companyId, B.userIds.worker, A.userIds.owner]),
      ),
    ).rejects.toThrow(/foreign key/);
  });
});
