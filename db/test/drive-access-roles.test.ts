// Issue #115 (1156): app.drive_access_roles() lets any drive.manage holder (even without
// users.manage) read the active non-owner role id+name list for Drive folder ACLs, while
// keeping app.list_assignable_roles() (users.manage + _covers_role) and public.company_roles
// RLS (owner-only) strictly unchanged.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let driveMgrRoleId = '';
let driveMgrCtx: UserCtx;
let userAdminNoDriveCtx: UserCtx;
let inactiveRoleId = '';
let extraRoleId = '';

const as = (role: Role, co: SeededCompany = A): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });

async function createCustomRoleUser(co: SeededCompany, name: string, perms: string[]): Promise<{ roleId: string; ctx: UserCtx }> {
  return t.asAdmin(async (q) => {
    const roleId = (
      await q<{ id: string }>(`INSERT INTO company_roles (company_id, name) VALUES ($1, $2) RETURNING id::text AS id`, [co.companyId, name])
    )[0]!.id;
    if (perms.length > 0) {
      await q(
        `INSERT INTO role_permissions (company_id, role_id, permission_code)
         SELECT $1, $2, p FROM unnest($3::text[]) AS p`,
        [co.companyId, roleId, perms],
      );
    }
    const userId = (await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ($1) RETURNING id::text AS id`, [`User ${name}`]))[0]!.id;
    await q(`INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)`, [co.companyId, userId, roleId]);
    return { roleId, ctx: { userId, companyId: co.companyId } };
  });
}

const accessRoles = (ctx: UserCtx) =>
  t.asUser(ctx, (q) => q<{ id: string; name: string }>('SELECT id::text AS id, name FROM app.drive_access_roles()'));

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'DriveRoles A');
  B = await seedCompany(t, 'DriveRoles B');

  const mgr = await createCustomRoleUser(A, 'DriveMgrOnly', ['drive.view', 'drive.manage']);
  driveMgrRoleId = mgr.roleId;
  driveMgrCtx = mgr.ctx;

  const ua = await createCustomRoleUser(A, 'UserAdminNoDrive', ['users.manage']);
  userAdminNoDriveCtx = ua.ctx;

  // A custom role with permissions driveMgr lacks (e.g. vat.view, costs.view) + an inactive role.
  const extra = await createCustomRoleUser(A, 'Compta Speciale', ['vat.view', 'costs.view']);
  extraRoleId = extra.roleId;

  await t.asAdmin(async (q) => {
    inactiveRoleId = (
      await q<{ id: string }>(
        `INSERT INTO company_roles (company_id, name, active) VALUES ($1, 'Ancien Role', false) RETURNING id::text AS id`,
        [A.companyId],
      )
    )[0]!.id;
  });
});

afterAll(async () => {
  await t.db.close();
});

describe('1156 app.drive_access_roles (Issue #115)', () => {
  it('allows drive.manage without users.manage to list active non-owner roles of its own company only', async () => {
    // Regression proof: list_assignable_roles still refuses drive.manage-only, and direct company_roles stays owner-only.
    await expect(t.asUser(driveMgrCtx, (q) => q('SELECT id FROM app.list_assignable_roles()'))).rejects.toThrow('forbidden_role');
    expect(await t.asUser(driveMgrCtx, (q) => q('SELECT id FROM public.company_roles'))).toEqual([]);

    const rows = await accessRoles(driveMgrCtx);
    const ids = rows.map((r) => r.id);

    // Includes active non-owner roles even when they hold permissions the caller lacks.
    expect(ids).toContain(A.roleIds.admin);
    expect(ids).toContain(A.roleIds.ventes);
    expect(ids).toContain(A.roleIds.rh);
    expect(ids).toContain(A.roleIds.finance);
    expect(ids).toContain(driveMgrRoleId);
    expect(ids).toContain(extraRoleId);

    // Excludes owner role, inactive roles, and other company's roles.
    expect(ids).not.toContain(A.roleIds.owner);
    expect(ids).not.toContain(inactiveRoleId);
    expect(ids).not.toContain(B.roleIds.ventes);
    expect(ids).not.toContain(B.roleIds.admin);

    // Every row carries a non-empty name.
    expect(rows.every((r) => typeof r.name === 'string' && r.name.length > 0)).toBe(true);

    // Owner and admin get the exact same list.
    expect(await accessRoles(as('owner'))).toEqual(rows);
    expect(await accessRoles(as('admin'))).toEqual(rows);

    // Round-trip: drive.manage-only can use a returned role id in drive_set_folder_access on its own open folder.
    const folderId = (
      await t.asUser(driveMgrCtx, (q) =>
        q<{ id: string }>(`SELECT app.drive_save_folder_once($1, NULL, NULL, $2, '', 0)::text AS id`, [
          randomUUID(),
          `Workspace-${randomUUID().slice(0, 6)}`,
        ]),
      )
    )[0]!.id;
    await t.asUser(driveMgrCtx, (q) =>
      q('SELECT app.drive_set_folder_access($1, $2::jsonb)', [
        folderId,
        JSON.stringify([
          { role_id: driveMgrRoleId, level: 'write' },
          { role_id: extraRoleId, level: 'read' },
        ]),
      ]),
    );
    await t.asUser(driveMgrCtx, (q) => q('SELECT app.drive_set_folder_access($1, $2::jsonb)', [folderId, '[]']));
  });

  it('refuses callers without drive.manage (drive.view/upload only, users.manage only, or no context)', async () => {
    for (const ctx of [as('ventes'), as('rh'), as('comptable_lecture'), userAdminNoDriveCtx]) {
      await expect(accessRoles(ctx)).rejects.toThrow('forbidden_role');
    }
    await expect(
      t.asUser({ userId: A.userIds.owner, companyId: '' }, (q) => q('SELECT id FROM app.drive_access_roles()')),
    ).rejects.toThrow();
  });
});
