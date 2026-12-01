// W4-9: Single-owner DB trigger (defence in depth beyond 0930) + owner transfer (PIN + new-owner confirmation,
// reversible only by new owner, audited, protected while pending).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
}, 240_000);

afterAll(async () => {
  await t?.db.close();
});

type RoleName = keyof SeededCompany['userIds'];
const ctx = (co: SeededCompany, role: RoleName): UserCtx => ({
  userId: co.userIds[role],
  companyId: co.companyId,
  deviceId: co.deviceId,
});

const as = <T = Record<string, unknown>>(c: UserCtx, sql: string, params: unknown[] = []) =>
  t.asUser(c, (q) => q<T>(sql, params));

const ownerCount = async (companyId: string): Promise<number> => {
  const rows = await t.asAdmin((q) =>
    q<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM public.memberships m
         JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        WHERE m.company_id = $1 AND r.is_owner`,
      [companyId],
    ),
  );
  return rows[0]!.n;
};

describe('1085 membership single-owner trigger (impossible by any path)', () => {
  it('blocks direct INSERT / UPDATE as app_owner or owner creating a second owner', async () => {
    expect(await ownerCount(A.companyId)).toBe(1);

    // Owner direct SQL UPDATE on memberships
    await expect(
      as(ctx(A, 'owner'), 'UPDATE public.memberships SET role_id = $1 WHERE company_id = $2 AND user_id = $3', [
        A.roleIds.owner,
        A.companyId,
        A.userIds.admin,
      ]),
    ).rejects.toThrow('owner_role_not_assignable');

    // app_owner / superuser direct UPDATE on memberships
    await expect(
      t.asAdmin((q) =>
        q('UPDATE public.memberships SET role_id = $1 WHERE company_id = $2 AND user_id = $3', [
          A.roleIds.owner,
          A.companyId,
          A.userIds.office,
        ]),
      ),
    ).rejects.toThrow('owner_role_not_assignable');

    // app_owner direct INSERT of a new active or inactive owner membership
    const [u] = await t.asAdmin((q) =>
      q<{ id: string }>(`INSERT INTO public.users (display_name) VALUES ('Sneaky Owner') RETURNING id::text AS id`),
    );
    await expect(
      t.asAdmin((q) =>
        q('INSERT INTO public.memberships (company_id, user_id, role_id, active) VALUES ($1, $2, $3, true)', [
          A.companyId,
          u!.id,
          A.roleIds.owner,
        ]),
      ),
    ).rejects.toThrow('owner_role_not_assignable');
    await expect(
      t.asAdmin((q) =>
        q('INSERT INTO public.memberships (company_id, user_id, role_id, active) VALUES ($1, $2, $3, false)', [
          A.companyId,
          u!.id,
          A.roleIds.owner,
        ]),
      ),
    ).rejects.toThrow(/owner_role_not_assignable|last_owner/);

    // Multi-row UPDATE attempting to promote two members to owner simultaneously is blocked
    await expect(
      t.asAdmin((q) =>
        q('UPDATE public.memberships SET role_id = $1 WHERE company_id = $2 AND user_id IN ($3, $4)', [
          A.roleIds.owner,
          A.companyId,
          A.userIds.office,
          A.userIds.admin,
        ]),
      ),
    ).rejects.toThrow('owner_role_not_assignable');

    // Re-activating a deactivated membership as owner when another owner exists
    await expect(
      t.asAdmin((q) =>
        q('UPDATE public.memberships SET role_id = $1, active = true WHERE company_id = $2 AND user_id = $3', [
          B.roleIds.owner,
          B.companyId,
          B.userIds.office,
        ]),
      ),
    ).rejects.toThrow('owner_role_not_assignable');

    expect(await ownerCount(A.companyId)).toBe(1);
    expect(await ownerCount(B.companyId)).toBe(1);
  });

  it('blocks multi-row INSERT of two owners even on a brand-new company with zero owners', async () => {
    const { cid, ownerRole, u1, u2 } = await t.asAdmin(async (q) => {
      const [c] = await q<{ id: string }>(`INSERT INTO public.companies (name) VALUES ('Fresh Co') RETURNING id::text AS id`);
      await q('SELECT app.create_template_roles($1)', [c!.id]);
      const [r] = await q<{ id: string }>('SELECT id::text AS id FROM public.company_roles WHERE company_id = $1 AND is_owner', [c!.id]);
      const [a] = await q<{ id: string }>(`INSERT INTO public.users (display_name) VALUES ('U1') RETURNING id::text AS id`);
      const [b] = await q<{ id: string }>(`INSERT INTO public.users (display_name) VALUES ('U2') RETURNING id::text AS id`);
      return { cid: c!.id, ownerRole: r!.id, u1: a!.id, u2: b!.id };
    });

    await expect(
      t.asAdmin((q) =>
        q(
          `INSERT INTO public.memberships (company_id, user_id, role_id)
           VALUES ($1, $2, $4), ($1, $3, $4)`,
          [cid, u1, u2, ownerRole],
        ),
      ),
    ).rejects.toThrow('owner_role_not_assignable');
    expect(await ownerCount(cid)).toBe(0);
  });
});

describe('1086 owner transfer (request, confirm, cancel, audit, reversible only by new owner)', () => {
  it('owner requests transfer -> nominee confirms -> atomic single owner swap, audited, reversible only by new owner', async () => {
    const C = await seedCompany(t, 'Atelier Transfer');
    const oldOwner = ctx(C, 'owner');
    const office = ctx(C, 'office');
    const admin = ctx(C, 'admin');

    // Non-owner cannot request
    await expect(
      as(admin, 'SELECT app.request_owner_transfer($1, $2)', [C.userIds.office, C.roleIds.admin]),
    ).rejects.toThrow('forbidden_role');

    // Owner cannot transfer to self, inactive user, or shop account
    await expect(
      as(oldOwner, 'SELECT app.request_owner_transfer($1, $2)', [C.userIds.owner, C.roleIds.admin]),
    ).rejects.toThrow('invalid_event');
    await expect(
      as(oldOwner, 'SELECT app.request_owner_transfer($1, $2)', [C.userIds.office, C.roleIds.owner]),
    ).rejects.toThrow('owner_role_not_assignable');

    const [shopId] = await t.asAdmin(async (q) => {
      const [u] = await q<{ id: string }>(
        `INSERT INTO public.users (display_name, is_shop_account) VALUES ('Shop', true) RETURNING id::text AS id`,
      );
      await q('INSERT INTO public.memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [
        C.companyId,
        u!.id,
        C.roleIds.worker,
      ]);
      return [u!.id];
    });
    await expect(
      as(oldOwner, 'SELECT app.request_owner_transfer($1, $2)', [shopId, C.roleIds.admin]),
    ).rejects.toThrow('invalid_event');

    // Request transfer: oldOwner -> office (oldOwner becomes admin)
    const [reqRow] = await as<{ id: string }>(
      oldOwner,
      'SELECT app.request_owner_transfer($1, $2)::text AS id',
      [C.userIds.office, C.roleIds.admin],
    );
    const transferId = reqRow!.id;
    expect(transferId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await ownerCount(C.companyId)).toBe(1);

    // Second concurrent/duplicate request while pending is refused
    await expect(
      as(oldOwner, 'SELECT app.request_owner_transfer($1, $2)', [C.userIds.ventes, C.roleIds.admin]),
    ).rejects.toThrow('owner_transfer_pending');

    // While pending, another admin cannot hijack/modify the nominee; owner gets owner_transfer_pending
    await expect(
      as(admin, 'SELECT app.set_member_active($1, false)', [C.userIds.office]),
    ).rejects.toThrow('forbidden_role');
    await expect(
      as(oldOwner, 'SELECT app.set_member_active($1, false)', [C.userIds.office]),
    ).rejects.toThrow('owner_transfer_pending');

    // Someone else cannot confirm
    await expect(as(admin, 'SELECT app.confirm_owner_transfer($1)', [transferId])).rejects.toThrow('forbidden_role');
    // Old owner cannot confirm their own transfer
    await expect(as(oldOwner, 'SELECT app.confirm_owner_transfer($1)', [transferId])).rejects.toThrow('forbidden_role');

    // Uninvolved member sees null from get_owner_transfer(); owner and nominee see it
    expect(await as(admin, 'SELECT * FROM app.get_owner_transfer()')).toEqual([]);
    expect(await as(oldOwner, 'SELECT id::text, can_confirm, can_cancel FROM app.get_owner_transfer()')).toEqual([
      { id: transferId, can_confirm: false, can_cancel: true },
    ]);
    expect(await as(office, 'SELECT id::text, can_confirm, can_cancel FROM app.get_owner_transfer()')).toEqual([
      { id: transferId, can_confirm: true, can_cancel: false },
    ]);

    // Nominee confirms!
    await as(office, 'SELECT app.confirm_owner_transfer($1)', [transferId]);
    expect(await ownerCount(C.companyId)).toBe(1);

    // Verify new owner vs demoted old owner
    expect(await as<{ o: boolean }>(office, 'SELECT app.is_owner() AS o')).toEqual([{ o: true }]);
    expect(await as<{ o: boolean }>(oldOwner, 'SELECT app.is_owner() AS o')).toEqual([{ o: false }]);

    // Confirming again -> already_decided
    await expect(as(office, 'SELECT app.confirm_owner_transfer($1)', [transferId])).rejects.toThrow('already_decided');

    // Old owner CANNOT reverse it
    await expect(
      as(oldOwner, 'SELECT app.request_owner_transfer($1, $2)', [C.userIds.owner, C.roleIds.admin]),
    ).rejects.toThrow('forbidden_role');

    // Only the new owner can reverse it (back to oldOwner)
    const [revRow] = await as<{ id: string }>(
      office,
      'SELECT app.request_owner_transfer($1, $2)::text AS id',
      [C.userIds.owner, C.roleIds.office],
    );
    const revId = revRow!.id;
    await as(oldOwner, 'SELECT app.confirm_owner_transfer($1)', [revId]);
    expect(await as<{ o: boolean }>(oldOwner, 'SELECT app.is_owner() AS o')).toEqual([{ o: true }]);
    expect(await as<{ o: boolean }>(office, 'SELECT app.is_owner() AS o')).toEqual([{ o: false }]);

    // Audit rows written on both owner_transfers and memberships!
    const transferAudit = await as<{ action: string; row_id: string }>(
      oldOwner,
      `SELECT action, row_id FROM public.audit_log WHERE table_name = 'owner_transfers' AND row_id IN ($1, $2) ORDER BY id`,
      [transferId, revId],
    );
    expect(transferAudit).toEqual([
      { action: 'insert', row_id: transferId },
      { action: 'update', row_id: transferId },
      { action: 'insert', row_id: revId },
      { action: 'update', row_id: revId },
    ]);

    const memberAudit = await as<{ row_id: string; action: string; old_role: string; new_role: string }>(
      oldOwner,
      `SELECT row_id, action, old_row->>'role_id' AS old_role, new_row->>'role_id' AS new_role
         FROM public.audit_log
        WHERE table_name = 'memberships' AND action = 'update' AND row_id IN ($1, $2)
        ORDER BY id`,
      [C.userIds.owner, C.userIds.office],
    );
    expect(memberAudit).toHaveLength(4);
    expect(memberAudit.slice(0, 2)).toEqual(
      expect.arrayContaining([
        { row_id: C.userIds.owner, action: 'update', old_role: C.roleIds.owner, new_role: C.roleIds.admin },
        { row_id: C.userIds.office, action: 'update', old_role: C.roleIds.office, new_role: C.roleIds.owner },
      ]),
    );
  });

  it('owner can cancel a pending transfer; nominee then gets already_decided', async () => {
    const D = await seedCompany(t, 'Atelier Cancel');
    const [reqRow] = await as<{ id: string }>(
      ctx(D, 'owner'),
      'SELECT app.request_owner_transfer($1, $2)::text AS id',
      [D.userIds.office, D.roleIds.admin],
    );
    const transferId = reqRow!.id;
    await expect(as(ctx(D, 'office'), 'SELECT app.cancel_owner_transfer($1)', [transferId])).rejects.toThrow('forbidden_role');
    await as(ctx(D, 'owner'), 'SELECT app.cancel_owner_transfer($1)', [transferId]);
    await expect(as(ctx(D, 'office'), 'SELECT app.confirm_owner_transfer($1)', [transferId])).rejects.toThrow('already_decided');
    expect(await as<{ o: boolean }>(ctx(D, 'owner'), 'SELECT app.is_owner() AS o')).toEqual([{ o: true }]);
  });
});
