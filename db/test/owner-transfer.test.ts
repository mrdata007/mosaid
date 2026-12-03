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

let phoneSeq = 0;
const seedPin = async (userIds: string[]) => {
  await t.asAdmin(async (q) => {
    for (const id of userIds) {
      phoneSeq += 1;
      const phone = `+212691${String(phoneSeq).padStart(6, '0')}`;
      await q(
        `INSERT INTO auth.credentials (user_id, phone_e164, pin_hash, pin_salt, pin_set_at, email, email_verified_at)
         VALUES ($1, $2, 'scrypt$h', 's', now(), 'n-' || md5(random()::text) || '@example.test', now())
         ON CONFLICT (user_id) DO UPDATE SET email = coalesce(auth.credentials.email, EXCLUDED.email), email_verified_at = now(), pin_hash = 'scrypt$h', pin_salt = 's', pin_set_at = now()`,
        [id, phone],
      );
    }
  });
};

describe('1085 membership single-owner trigger (impossible by any path)', () => {
  it('blocks direct INSERT / UPDATE as app_owner or owner creating a second owner', async () => {
    expect(await ownerCount(A.companyId)).toBe(1);

    // Owner direct SQL UPDATE on memberships: no column privilege since 1296 (the ops are the only path)
    await expect(
      as(ctx(A, 'owner'), 'UPDATE public.memberships SET role_id = $1 WHERE company_id = $2 AND user_id = $3', [
        A.roleIds.owner,
        A.companyId,
        A.userIds.admin,
      ]),
    ).rejects.toThrow(/permission denied/);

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

  it('UPDATE trigger skips non-role/active column updates while still enforcing role_id and active changes', async () => {
    const [trig] = await t.asAdmin((q) =>
      q<{ def: string }>(
        `SELECT pg_get_triggerdef(tg.oid) AS def
           FROM pg_trigger tg
           JOIN pg_class c ON c.oid = tg.tgrelid
          WHERE c.relname = 'memberships' AND tg.tgname = 'memberships_single_owner_upd'`,
      ),
    );
    expect(trig?.def).toContain('REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows');
    expect(trig?.def).toContain('app.tg_memberships_single_owner_upd()');

    // Updating voice_language via app.set_my_voice_language OR direct UPDATE on owner membership passes cleanly.
    await as(ctx(A, 'owner'), "SELECT app.set_my_voice_language('ary')");
    await t.asAdmin((q) =>
      q('UPDATE public.memberships SET voice_language = $1 WHERE company_id = $2 AND user_id = $3', [
        'fr',
        A.companyId,
        A.userIds.owner,
      ]),
    );
    expect(await ownerCount(A.companyId)).toBe(1);

    // Conversely, trying to deactivate owner membership or assign second owner via UPDATE still fails.
    await expect(
      t.asAdmin((q) =>
        q('UPDATE public.memberships SET active = false WHERE company_id = $1 AND user_id = $2', [
          A.companyId,
          A.userIds.owner,
        ]),
      ),
    ).rejects.toThrow('last_owner');
    await expect(
      t.asAdmin((q) =>
        q('UPDATE public.memberships SET role_id = $1 WHERE company_id = $2 AND user_id = $3', [
          A.roleIds.owner,
          A.companyId,
          A.userIds.office,
        ]),
      ),
    ).rejects.toThrow('owner_role_not_assignable');
  });
});

describe('1086 owner transfer (request, confirm, cancel, audit, reversible only by new owner)', () => {
  it('owner requests transfer -> nominee confirms -> atomic single owner swap, audited, reversible only by new owner', async () => {
    const C = await seedCompany(t, 'Atelier Transfer');
    await seedPin([C.userIds.owner, C.userIds.office, C.userIds.admin, C.userIds.ventes]);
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

    // Tamper alarm notice sent immediately to oldOwner AND confirmation notice to nominee
    const ownerNotices = await as<{ kind: string; subject_user_id: string }>(
      oldOwner,
      'SELECT kind, subject_user_id::text FROM app.my_notices()',
    );
    expect(ownerNotices).toEqual(
      expect.arrayContaining([{ kind: 'owner_transfer_initiated', subject_user_id: C.userIds.office }]),
    );
    const nomineeNotices = await as<{ kind: string; subject_user_id: string }>(
      office,
      'SELECT kind, subject_user_id::text FROM app.my_notices()',
    );
    expect(nomineeNotices).toEqual(
      expect.arrayContaining([{ kind: 'owner_transfer_requested', subject_user_id: C.userIds.owner }]),
    );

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
    await seedPin([D.userIds.office]);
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

  it('enforces nominee PIN present & not recently reset by someone else (at both request and confirm)', async () => {
    const E = await seedCompany(t, 'Atelier PinGuard');
    // No PIN yet -> nominee_no_pin on request
    await expect(
      as(ctx(E, 'owner'), 'SELECT app.request_owner_transfer($1, $2)', [E.userIds.office, E.roleIds.admin]),
    ).rejects.toThrow('nominee_no_pin');

    await seedPin([E.userIds.office, E.userIds.admin]);

    // Self PIN change ('pin_set') does NOT block transfer
    await t.asAdmin((q) =>
      q(`SELECT auth._event($1, $2, NULL, 'pin_set', NULL)`, [E.companyId, E.userIds.office]),
    );
    const [reqOk] = await as<{ id: string }>(
      ctx(E, 'owner'),
      'SELECT app.request_owner_transfer($1, $2)::text AS id',
      [E.userIds.office, E.roleIds.admin],
    );
    await as(ctx(E, 'owner'), 'SELECT app.cancel_owner_transfer($1)', [reqOk!.id]);

    // Reset > 7 days ago does NOT block
    await t.asAdmin((q) =>
      q(
        `INSERT INTO auth.events (company_id, user_id, kind, by_user_id, at)
         VALUES ($1, $2, 'pin_reset', $3, now() - interval '8 days')`,
        [E.companyId, E.userIds.office, E.userIds.owner],
      ),
    );
    const [reqAfter8d] = await as<{ id: string }>(
      ctx(E, 'owner'),
      'SELECT app.request_owner_transfer($1, $2)::text AS id',
      [E.userIds.office, E.roleIds.admin],
    );

    // If someone resets/reissues nominee credentials OR clears pin_hash while pending -> refused at confirm
    await t.asAdmin((q) =>
      q(
        `INSERT INTO auth.events (company_id, user_id, kind, by_user_id, at)
         VALUES ($1, $2, 'credentials_issued', $3, now())`,
        [E.companyId, E.userIds.office, E.userIds.owner],
      ),
    );
    await expect(
      as(ctx(E, 'office'), 'SELECT app.confirm_owner_transfer($1)', [reqAfter8d!.id]),
    ).rejects.toThrow('nominee_pin_reset');
    await as(ctx(E, 'owner'), 'SELECT app.cancel_owner_transfer($1)', [reqAfter8d!.id]);

    // Also refused at request when pin_reset happened within 7 days
    await expect(
      as(ctx(E, 'owner'), 'SELECT app.request_owner_transfer($1, $2)', [E.userIds.office, E.roleIds.admin]),
    ).rejects.toThrow('nominee_pin_reset');

    // Nominee loses PIN while pending -> nominee_no_pin at confirm
    const [reqAdmin] = await as<{ id: string }>(
      ctx(E, 'owner'),
      'SELECT app.request_owner_transfer($1, $2)::text AS id',
      [E.userIds.admin, E.roleIds.office],
    );
    await t.asAdmin((q) =>
      q('UPDATE auth.credentials SET pin_hash = NULL, pin_salt = NULL, pin_set_at = NULL WHERE user_id = $1', [E.userIds.admin]),
    );
    await expect(
      as(ctx(E, 'admin'), 'SELECT app.confirm_owner_transfer($1)', [reqAdmin!.id]),
    ).rejects.toThrow('nominee_no_pin');
  });

  it('expires pending transfer after 7 days and blocks cross-company confirm', async () => {
    const F = await seedCompany(t, 'Atelier Expiry');
    await seedPin([F.userIds.office, F.userIds.admin]);
    const [reqRow] = await as<{ id: string }>(
      ctx(F, 'owner'),
      'SELECT app.request_owner_transfer($1, $2)::text AS id',
      [F.userIds.office, F.roleIds.admin],
    );
    const tid = reqRow!.id;

    // Cross-company confirm fails with not_found
    await expect(
      as(ctx(A, 'office'), 'SELECT app.confirm_owner_transfer($1)', [tid]),
    ).rejects.toThrow('not_found');

    // Fast-forward expires_at into the past
    await t.asAdmin((q) =>
      q(`UPDATE public.owner_transfers SET expires_at = now() - interval '1 minute' WHERE id = $1`, [tid]),
    );

    expect(await as(ctx(F, 'owner'), 'SELECT * FROM app.get_owner_transfer()')).toEqual([]);
    await expect(as(ctx(F, 'office'), 'SELECT app.confirm_owner_transfer($1)', [tid])).rejects.toThrow('owner_transfer_expired');
    await expect(as(ctx(F, 'owner'), 'SELECT app.cancel_owner_transfer($1)', [tid])).rejects.toThrow('owner_transfer_expired');

    // A new request expires the stale row and creates a fresh pending row
    const [req2] = await as<{ id: string }>(
      ctx(F, 'owner'),
      'SELECT app.request_owner_transfer($1, $2)::text AS id',
      [F.userIds.admin, F.roleIds.office],
    );
    expect(req2!.id).not.toBe(tid);
    const [oldRow] = await t.asAdmin((q) => q<{ status: string }>('SELECT status FROM public.owner_transfers WHERE id = $1', [tid]));
    expect(oldRow?.status).toBe('expired');
  });

  it('refuses a nominee with no verified e-mail (the only recovery route) at request and at confirm', async () => {
    const G = await seedCompany(t, 'Atelier Route');
    await seedPin([G.userIds.office]);
    // A phone and an unverified e-mail are not a route (no SMS provider on live).
    const strip = () => t.asAdmin((q) =>
      q(`UPDATE auth.credentials SET phone_e164 = '+212691999001', email = 'nominee@example.test', email_verified_at = NULL WHERE user_id = $1`, [G.userIds.office]));
    await strip();
    await expect(
      as(ctx(G, 'owner'), 'SELECT app.request_owner_transfer($1, $2)', [G.userIds.office, G.roleIds.admin]),
    ).rejects.toThrow('nominee_no_recovery');
    await t.asAdmin((q) => q('UPDATE auth.credentials SET email = NULL, email_verified_at = NULL WHERE user_id = $1', [G.userIds.office]));
    await expect(
      as(ctx(G, 'owner'), 'SELECT app.request_owner_transfer($1, $2)', [G.userIds.office, G.roleIds.admin]),
    ).rejects.toThrow('nominee_no_recovery');
    // A verified e-mail is the route.
    await t.asAdmin((q) =>
      q(`UPDATE auth.credentials SET email = 'nominee@example.test', email_verified_at = now() WHERE user_id = $1`, [G.userIds.office]));
    const [req] = await as<{ id: string }>(
      ctx(G, 'owner'), 'SELECT app.request_owner_transfer($1, $2)::text AS id', [G.userIds.office, G.roleIds.admin]);
    // Lost before accepting -> refused at confirm, nothing changes.
    await strip();
    await expect(as(ctx(G, 'office'), 'SELECT app.confirm_owner_transfer($1)', [req!.id])).rejects.toThrow('nominee_no_recovery');
    expect(await as<{ o: boolean }>(ctx(G, 'owner'), 'SELECT app.is_owner() AS o')).toEqual([{ o: true }]);
    await t.asAdmin((q) => q('UPDATE auth.credentials SET email_verified_at = now() WHERE user_id = $1', [G.userIds.office]));
    await as(ctx(G, 'office'), 'SELECT app.confirm_owner_transfer($1)', [req!.id]);
    expect(await ownerCount(G.companyId)).toBe(1);
    expect(await as<{ o: boolean }>(ctx(G, 'office'), 'SELECT app.is_owner() AS o')).toEqual([{ o: true }]);
  });

  it("security e-mail target: the giving owner's verified e-mail, once per event, only for the right caller", async () => {
    const H = await seedCompany(t, 'Atelier Mail');
    await seedPin([H.userIds.owner, H.userIds.office]);
    await t.asAdmin((q) => q('UPDATE auth.credentials SET email = NULL, email_verified_at = NULL WHERE user_id = $1', [H.userIds.owner]));
    const mailTo = (c: UserCtx, id: string, ev: string) =>
      as<{ v: string | null }>(c, 'SELECT app.owner_transfer_mail_to($1, $2) AS v', [id, ev]).then((r) => r[0]!.v);
    const [req] = await as<{ id: string }>(
      ctx(H, 'owner'), 'SELECT app.request_owner_transfer($1, $2)::text AS id', [H.userIds.office, H.roleIds.admin]);
    // No verified e-mail -> nothing to send (and the event is spent).
    expect(await mailTo(ctx(H, 'owner'), req!.id, 'requested')).toBeNull();
    await as(ctx(H, 'owner'), 'SELECT app.cancel_owner_transfer($1)', [req!.id]);
    await t.asAdmin((q) =>
      q(`UPDATE auth.credentials SET email = 'owner@example.test', email_verified_at = now() WHERE user_id = $1`, [H.userIds.owner]));

    const [req2] = await as<{ id: string }>(
      ctx(H, 'owner'), 'SELECT app.request_owner_transfer($1, $2)::text AS id', [H.userIds.office, H.roleIds.admin]);
    // The nominee cannot read the owner's address on the request event.
    expect(await mailTo(ctx(H, 'office'), req2!.id, 'requested')).toBeNull();
    expect(await mailTo(ctx(H, 'owner'), req2!.id, 'requested')).toBe('owner@example.test');
    expect(await mailTo(ctx(H, 'owner'), req2!.id, 'requested')).toBeNull();
    // Not transferred yet.
    expect(await mailTo(ctx(H, 'office'), req2!.id, 'transferred')).toBeNull();
    await expect(mailTo(ctx(H, 'owner'), req2!.id, 'other')).rejects.toThrow('invalid_event');
    // Another company never sees it.
    expect(await mailTo(ctx(A, 'owner'), req2!.id, 'requested')).toBeNull();

    await as(ctx(H, 'office'), 'SELECT app.confirm_owner_transfer($1)', [req2!.id]);
    // Only the new owner who confirmed, once.
    expect(await mailTo(ctx(H, 'owner'), req2!.id, 'transferred')).toBeNull();
    expect(await mailTo(ctx(H, 'office'), req2!.id, 'transferred')).toBe('owner@example.test');
    expect(await mailTo(ctx(H, 'office'), req2!.id, 'transferred')).toBeNull();
  });
});
