import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedCompany } from '../src/seed.js';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

describe('1587: new company default units (S1) and sole checker (S2)', () => {
  it('S1: every new company starts with the standard units including pièce (idempotent)', async () => {
    const [row] = await t.asAdmin((q) =>
      q<{ id: string }>(`INSERT INTO public.companies (name) VALUES ('Atelier Unités') RETURNING id::text AS id`),
    );
    const companyId = row!.id;
    const before = await t.asAdmin((q) =>
      q<{ code: string }>(`SELECT code FROM public.units WHERE company_id = $1 ORDER BY code`, [companyId]),
    );
    const codes = before.map((r) => r.code);
    for (const expected of ['pièce', 'kg', 'm', 'm²', 'm³', 'ml', 'h', 'jour', 'lot', 'forfait']) {
      expect(codes).toContain(expected);
    }
    // Calling the seed helper again is a no-op (no duplicates).
    await t.asAdmin((q) => q(`SELECT app._seed_default_units($1)`, [companyId]));
    const after = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT count(*)::int AS n FROM public.units WHERE company_id = $1`, [companyId]),
    );
    expect(after[0]!.n).toBe(codes.length);
  });

  it('S2: app.is_sole_checker() is true for a solo owner and false when another active member holds text.check', async () => {
    // 1-seat company: only the owner exists.
    const [solo] = await t.asAdmin((q) =>
      q<{ company_id: string; owner_user_id: string }>(
        `SELECT company_id::text, owner_user_id::text FROM app.admin_create_company_one_seat('Solo SARL', 'Nadia', '+212600000101', NULL, 7)`,
      ),
    );
    const soloRes = await t.asUser({ companyId: solo!.company_id, userId: solo!.owner_user_id }, (q) =>
      q<{ ok: boolean }>(`SELECT app.is_sole_checker() AS ok`),
    );
    expect(soloRes[0]!.ok).toBe(true);

    // Seeded company with separate checkers: false for the owner and false for the checker.
    const team = await seedCompany(t, 'Equipe SARL');
    const ownerRes = await t.asUser({ companyId: team.companyId, userId: team.userIds.owner }, (q) =>
      q<{ ok: boolean }>(`SELECT app.is_sole_checker() AS ok`),
    );
    expect(ownerRes[0]!.ok).toBe(false);
    const checkerRes = await t.asUser({ companyId: team.companyId, userId: team.userIds.checker }, (q) =>
      q<{ ok: boolean }>(`SELECT app.is_sole_checker() AS ok`),
    );
    expect(checkerRes[0]!.ok).toBe(false);
  });

  it('S2: is live on membership toggle and ignores inactive user, inactive role, and shop account; always false for non-owner', async () => {
    const [co] = await t.asAdmin((q) =>
      q<{ company_id: string; owner_user_id: string }>(
        `SELECT company_id::text, owner_user_id::text FROM app.admin_create_company_one_seat('Live S2 SARL', 'Amine', '+212600000102', NULL, 7)`,
      ),
    );
    const companyId = co!.company_id;
    const ownerId = co!.owner_user_id;
    const isSole = (userId: string) =>
      t.asUser({ companyId, userId }, (q) => q<{ ok: boolean }>(`SELECT app.is_sole_checker() AS ok`)).then((r) => r[0]!.ok);

    // Starts true for the solo owner.
    expect(await isSole(ownerId)).toBe(true);

    // Add a single separate checker role + user holding text.check.
    const [added] = await t.asAdmin(async (q) => {
      const [role] = await q<{ id: string }>(
        `INSERT INTO public.company_roles (company_id, name) VALUES ($1, 'Vérificateur test') RETURNING id::text AS id`,
        [companyId],
      );
      await q(
        `INSERT INTO public.role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'partners.view'), ($1, $2, 'text.check')`,
        [companyId, role!.id],
      );
      const [user] = await q<{ id: string }>(
        `INSERT INTO public.users (display_name) VALUES ('Salma Vérif') RETURNING id::text AS id`,
      );
      await q(
        `INSERT INTO public.memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)`,
        [companyId, user!.id, role!.id],
      );
      return [{ roleId: role!.id, userId: user!.id }];
    });
    const { roleId, userId: checkerId } = added!;

    // SHOULD 4: live — adding an active checker immediately hides self-approval for the owner.
    expect(await isSole(ownerId)).toBe(false);
    // Non-owner holding text.check is always false.
    expect(await isSole(checkerId)).toBe(false);

    // Disabling the other checker's membership immediately turns it true for the owner.
    await t.asAdmin((q) => q(`UPDATE memberships SET active = false WHERE company_id = $1 AND user_id = $2`, [companyId, checkerId]));
    expect(await isSole(ownerId)).toBe(true);
    // Re-enabling turns it back to false.
    await t.asAdmin((q) => q(`UPDATE memberships SET active = true WHERE company_id = $1 AND user_id = $2`, [companyId, checkerId]));
    expect(await isSole(ownerId)).toBe(false);

    // Inactive user does not count as another checker.
    await t.asAdmin((q) => q(`UPDATE users SET active = false WHERE id = $1`, [checkerId]));
    expect(await isSole(ownerId)).toBe(true);

    // Re-activating the user with an inactive role still does not count.
    await t.asAdmin(async (q) => {
      await q(`UPDATE users SET active = true WHERE id = $1`, [checkerId]);
      await q(`UPDATE company_roles SET active = false WHERE company_id = $1 AND id = $2`, [companyId, roleId]);
    });
    expect(await isSole(ownerId)).toBe(true);

    // Re-activating the role restores the separate checker -> false for the owner.
    await t.asAdmin((q) => q(`UPDATE company_roles SET active = true WHERE company_id = $1 AND id = $2`, [companyId, roleId]));
    expect(await isSole(ownerId)).toBe(false);

    // A shop account cannot hold text.check at all (0014 draft_only_role trigger); NOT u.is_shop_account is defense-in-depth.
    await expect(
      t.asAdmin((q) => q(`UPDATE users SET is_shop_account = true WHERE id = $1`, [checkerId])),
    ).rejects.toThrow('draft_only_role');

    // A valid shop account (on a draft_only role) does not count as a checker either.
    await t.asAdmin(async (q) => {
      await q(`UPDATE memberships SET active = false WHERE company_id = $1 AND user_id = $2`, [companyId, checkerId]);
      const [shopRole] = await q<{ id: string }>(
        `INSERT INTO public.company_roles (company_id, name, draft_only) VALUES ($1, 'Atelier test', true) RETURNING id::text AS id`,
        [companyId],
      );
      const [shopUser] = await q<{ id: string }>(
        `INSERT INTO public.users (display_name, is_shop_account) VALUES ('Tablette atelier', true) RETURNING id::text AS id`,
      );
      await q(`INSERT INTO public.memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)`, [companyId, shopUser!.id, shopRole!.id]);
    });
    expect(await isSole(ownerId)).toBe(true);
  });
});
