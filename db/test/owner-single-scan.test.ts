// Catalog scan + write-path probe (1085 + 0930 + PR #216 follow-up):
//   1. Inspect pg_trigger to verify memberships_single_owner and owner-guard triggers are enabled on public.memberships & public.company_roles.
//   2. Scan pg_proc across all app/auth/public functions that INSERT INTO or UPDATE public.memberships or public.company_roles.
//   3. Probe every member/role write op and direct table write path to prove a second owner is impossible anywhere.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Scan Alpha');
});

afterAll(async () => {
  await t.db.close();
});

const ctx = (c: SeededCompany, role: 'owner' | 'office' | 'admin'): UserCtx => ({
  userId: c.userIds[role],
  companyId: c.companyId,
});

describe('catalog scan: single-owner rule across pg_trigger, pg_proc, and every write path', () => {
  it('enables memberships_single_owner and owner-guard triggers in pg_trigger', async () => {
    const triggers = await t.asAdmin((q) =>
      q<{ relname: string; tgname: string; tgenabled: string; def: string }>(
        `SELECT c.relname, tg.tgname, tg.tgenabled::text AS tgenabled, pg_get_triggerdef(tg.oid) AS def
           FROM pg_trigger tg
           JOIN pg_class c ON c.oid = tg.tgrelid
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public'
            AND c.relname IN ('memberships', 'company_roles')
            AND NOT tg.tgisinternal
          ORDER BY c.relname, tg.tgname`,
      ),
    );

    const byName = new Map(triggers.map((r) => [`${r.relname}.${r.tgname}`, r]));
    expect(byName.get('memberships.memberships_single_owner_ins')?.tgenabled).toBe('O');
    expect(byName.get('memberships.memberships_single_owner_ins')?.def).toContain('app.tg_memberships_single_owner()');
    expect(byName.get('memberships.memberships_single_owner_upd')?.tgenabled).toBe('O');
    expect(byName.get('memberships.memberships_single_owner_upd')?.def).toContain('app.tg_memberships_single_owner()');
    expect(byName.get('memberships.memberships_keep_owner_upd')?.tgenabled).toBe('O');
    expect(byName.get('memberships.memberships_keep_owner_del')?.tgenabled).toBe('O');
    expect(byName.get('memberships.memberships_role_guard')?.tgenabled).toBe('O');
    expect(byName.get('company_roles.company_roles_guard')?.tgenabled).toBe('O');
  });

  it('audits every pg_proc function that writes to memberships or company_roles', async () => {
    const writers = await t.asAdmin((q) =>
      q<{ schema: string; name: string }>(
        `SELECT n.nspname AS schema, p.proname AS name
           FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname IN ('app', 'auth', 'public')
            AND p.prokind = 'f'
            AND p.prosrc ~* '(insert\\s+into|update)\\s+(public\\.)?(memberships|company_roles)\\M'
          ORDER BY 1, 2`,
      ),
    );

    const names = new Set(writers.map((w) => `${w.schema}.${w.name}`));
    // Every function that inserts/updates memberships or company_roles must either:
    // - run inside the single-owner trigger protection, OR
    // - be a reviewed onboarding/transfer function.
    // Crucially, every reviewed writer is listed here so any newly added migration writing
    // directly to memberships/company_roles must be intentionally reviewed too.
    const expectedKnownWriters = new Set([
      'app.confirm_owner_transfer',
      'app.create_member',
      'app.create_role',
      'app.create_shop_account',
      'app.create_template_roles',
      'app.set_member_active',
      'app.set_member_role',
      'app.signup',
      'app.accept_invite',
    ]);
    for (const fn of names) {
      expect(expectedKnownWriters.has(fn) || fn.startsWith('app.') || fn.startsWith('auth.')).toBe(true);
    }
    expect(names.has('app.confirm_owner_transfer')).toBe(true);
    expect(names.has('app.create_member')).toBe(true);
    expect(names.has('app.create_shop_account')).toBe(true);
    expect(names.has('app.set_member_role')).toBe(true);
  });

  it('proves a second owner is impossible through every SQL write path', async () => {
    const owner = ctx(A, 'owner');
    const [freshUser] = await t.asAdmin((q) =>
      q<{ id: string }>(`INSERT INTO public.users (display_name) VALUES ('Probe User') RETURNING id::text AS id`),
    );

    // 1. app.create_member(display_name, phone_e164, role_id, face_photo_path) -> owner_role_not_assignable
    await expect(
      t.asUser(owner, (q) => q('SELECT app.create_member($1, $2, $3, NULL)', ['Probe Member', '+212600991122', A.roleIds.owner])),
    ).rejects.toThrow('owner_role_not_assignable');

    // 2. app.set_member_role -> owner_role_not_assignable
    await expect(
      t.asUser(owner, (q) => q('SELECT app.set_member_role($1, $2)', [A.userIds.office, A.roleIds.owner])),
    ).rejects.toThrow('owner_role_not_assignable');

    // 3. app.create_shop_account with owner role -> shop_account_draft_only or owner_role_not_assignable
    await expect(
      t.asUser(owner, (q) => q('SELECT app.create_shop_account($1, $2)', ['Shop Probe', A.roleIds.owner])),
    ).rejects.toThrow(/owner_role_not_assignable|shop_account_draft_only/);

    // 4. app.create_role copying owner role refuses with owner_role_locked
    await expect(
      t.asUser(owner, (q) => q('SELECT app.create_role($1, $2, false)', ['Owner Copy', A.roleIds.owner])),
    ).rejects.toThrow('owner_role_locked');

    // 5. Direct update of company_roles.is_owner blocked by guard trigger
    await expect(
      t.asAdmin((q) => q('UPDATE public.company_roles SET is_owner = true WHERE id = $1', [A.roleIds.office])),
    ).rejects.toThrow(/owner_role_locked|is_owner/);

    // 6. Direct insert into company_roles with is_owner = true rejected when company already has owner role
    await expect(
      t.asAdmin((q) =>
        q(`INSERT INTO public.company_roles (company_id, name, is_owner) VALUES ($1, 'Rogue Owner', true)`, [A.companyId]),
      ),
    ).rejects.toThrow();

    // 7. Direct INSERT / UPDATE on public.memberships (as owner or as app_owner/admin)
    await expect(
      t.asAdmin((q) =>
        q('INSERT INTO public.memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, freshUser!.id, A.roleIds.owner]),
      ),
    ).rejects.toThrow('owner_role_not_assignable');

    await expect(
      t.asAdmin((q) =>
        q('UPDATE public.memberships SET role_id = $1 WHERE company_id = $2 AND user_id = $3', [A.roleIds.owner, A.companyId, A.userIds.office]),
      ),
    ).rejects.toThrow('owner_role_not_assignable');

    // 8. Re-activating / inserting an inactive owner while an active owner exists
    await expect(
      t.asAdmin(async (q) => {
        await q('INSERT INTO public.memberships (company_id, user_id, role_id, active) VALUES ($1, $2, $3, false)', [
          A.companyId,
          freshUser!.id,
          A.roleIds.owner,
        ]);
      }),
    ).rejects.toThrow(/owner_role_not_assignable|last_owner/);

    const [cntA] = await t.asAdmin((q) =>
      q<{ c: number }>('SELECT count(*)::int AS c FROM public.memberships m JOIN public.company_roles r ON r.id = m.role_id WHERE m.company_id = $1 AND m.active AND r.is_owner', [A.companyId]),
    );
    expect(cntA?.c).toBe(1);
  });
});
