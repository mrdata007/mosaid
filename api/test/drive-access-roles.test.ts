// Issue #115 (1156): drive_folders.roles through the HTTP API.
//   - drive.manage holder without users.manage gets 200 with active non-owner roles (id + name only),
//     while roles.assignable still answers 403 forbidden_role;
//   - owner and admin get the same list (owner role, inactive roles, other company roles excluded);
//   - drive.view/upload only, users.manage only, and shop sessions get 403 forbidden_role;
//   - read-only company (trial ended) still reads drive_folders.roles with 200;
//   - round-trip: drive.manage-only picks a returned role id and saves drive_folders.set_access.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let A: SeededCompany;
let B: SeededCompany;
let driveMgrRoleId = '';
let driveMgrUserId = '';
let userAdminNoDriveUserId = '';
let extraRoleId = '';
let inactiveRoleId = '';
let shopUserId = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const s = contexts.get(token);
  return s ? { ...s, pinVerifiedAt: s.isShop ? null : new Date() } : null;
};
const tok = (role: Role, co: SeededCompany = A) => {
  const k = `${co.companyId}.${role}`;
  contexts.set(k, { userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId, isShop: false });
  return k;
};
const tokUser = (userId: string, co: SeededCompany = A, isShop = false) => {
  const k = `${co.companyId}.${userId}.${isShop}`;
  contexts.set(k, { userId, companyId: co.companyId, deviceId: co.deviceId, isShop });
  return k;
};
const op = async <T = unknown>(name: string, token: string, payload: object = {}) => {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  const body = res.json() as { data?: T; code?: string };
  return { status: res.statusCode, data: body.data as T, code: body.code };
};

async function createCustomRoleUser(co: SeededCompany, name: string, perms: string[], isShop = false): Promise<{ roleId: string; userId: string }> {
  return t.asAdmin(async (q) => {
    const roleId = (
      await q<{ id: string }>(
        `INSERT INTO company_roles (company_id, name, draft_only) VALUES ($1, $2, $3) RETURNING id::text AS id`,
        [co.companyId, name, isShop],
      )
    )[0]!.id;
    if (perms.length > 0) {
      await q(
        `INSERT INTO role_permissions (company_id, role_id, permission_code)
         SELECT $1, $2, p FROM unnest($3::text[]) AS p`,
        [co.companyId, roleId, perms],
      );
    }
    const userId = (
      await q<{ id: string }>(
        `INSERT INTO users (display_name, is_shop_account) VALUES ($1, $2) RETURNING id::text AS id`,
        [`User ${name}`, isShop],
      )
    )[0]!.id;
    await q(`INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)`, [co.companyId, userId, roleId]);
    return { roleId, userId };
  });
}

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  app = buildServer({ db: pool, sessions: mirrorSessions(sessions), config: testConfig() });
  A = await seedCompany(t, 'DriveRoles API A');
  B = await seedCompany(t, 'DriveRoles API B');

  const mgr = await createCustomRoleUser(A, 'DriveMgrOnly', ['drive.view', 'drive.manage']);
  driveMgrRoleId = mgr.roleId;
  driveMgrUserId = mgr.userId;

  const ua = await createCustomRoleUser(A, 'UserAdminOnly', ['users.manage']);
  userAdminNoDriveUserId = ua.userId;

  const extra = await createCustomRoleUser(A, 'Compta Speciale', ['vat.view', 'costs.view']);
  extraRoleId = extra.roleId;

  const shop = await createCustomRoleUser(A, 'Atelier Shop', [], true);
  shopUserId = shop.userId;

  await t.asAdmin(async (q) => {
    inactiveRoleId = (
      await q<{ id: string }>(
        `INSERT INTO company_roles (company_id, name, active) VALUES ($1, 'Role Desactive', false) RETURNING id::text AS id`,
        [A.companyId],
      )
    )[0]!.id;
  });
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('1156 drive_folders.roles HTTP op (Issue #115)', () => {
  it('drive.manage without users.manage reads active non-owner roles (id+name only) and sets folder access; roles.assignable stays 403', async () => {
    const mgrTok = tokUser(driveMgrUserId);

    // roles.assignable still refuses drive.manage without users.manage
    expect(await op('roles.assignable', mgrTok)).toMatchObject({ status: 403, code: 'forbidden_role' });

    // drive_folders.roles succeeds with active non-owner roles of company A only
    const res = await op<{ id: string; name: string }[]>('drive_folders.roles', mgrTok);
    expect(res.status).toBe(200);
    const ids = res.data.map((r) => r.id);
    expect(ids).toContain(A.roleIds.admin);
    expect(ids).toContain(A.roleIds.ventes);
    expect(ids).toContain(A.roleIds.rh);
    expect(ids).toContain(driveMgrRoleId);
    expect(ids).toContain(extraRoleId);
    expect(ids).not.toContain(A.roleIds.owner);
    expect(ids).not.toContain(inactiveRoleId);
    expect(ids).not.toContain(B.roleIds.ventes);

    // Strict shape: only { id, name }, no permission codes leaked
    for (const r of res.data) {
      expect(Object.keys(r).sort()).toEqual(['id', 'name']);
    }

    // Owner and admin get the exact same list
    expect(await op('drive_folders.roles', tok('owner'))).toMatchObject({ status: 200, data: res.data });
    expect(await op('drive_folders.roles', tok('admin'))).toMatchObject({ status: 200, data: res.data });

    // Round-trip: create an open folder and assign one of the returned roles via drive_folders.set_access
    const created = await op<{ id: string }>('drive_folders.save', mgrTok, {
      clientEventId: randomUUID(),
      name: `Espace-${randomUUID().slice(0, 6)}`,
    });
    expect(created.status).toBe(200);
    expect(
      await op('drive_folders.set_access', mgrTok, {
        folderId: created.data.id,
        rules: [
          { roleId: driveMgrRoleId, level: 'write' },
          { roleId: extraRoleId, level: 'read' },
        ],
      }),
    ).toMatchObject({ status: 200 });
    expect(await op('drive_folders.set_access', mgrTok, { folderId: created.data.id, rules: [] })).toMatchObject({ status: 200 });
  });

  it('refuses callers without drive.manage and shop sessions with 403 forbidden_role', async () => {
    for (const token of [
      tok('ventes'),
      tok('rh'),
      tok('comptable_lecture'),
      tokUser(userAdminNoDriveUserId),
      tokUser(shopUserId, A, true),
    ]) {
      expect(await op('drive_folders.roles', token)).toMatchObject({ status: 403, code: 'forbidden_role' });
    }
  });

  it('remains readable (200) on a read-only company (expired trial)', async () => {
    await t.asAdmin((q) =>
      q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) - 5 WHERE id = $1`, [A.companyId]),
    );
    try {
      expect(await op('drive_folders.roles', tokUser(driveMgrUserId))).toMatchObject({ status: 200 });
    } finally {
      await t.asAdmin((q) =>
        q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + 30 WHERE id = $1`, [A.companyId]),
      );
    }
  });
});
