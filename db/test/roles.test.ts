// Plan 2b Task 3: owner-managed roles (create / copy / rename / tick permissions / activate /
// assign), with guardrails (owner role locked, last owner, shop phone draft-only) and audit.
// Managing roles and people is hard-wired to owners (D5), not a grantable permission.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEMPLATE_ROLES } from '../src/permissions.js';
import { seedCatalog, seedCompany, seedProduction, type Role, type SeededCatalog, type SeededCompany, type SeededProduction } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let cat: SeededCatalog;
let prod: SeededProduction;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  cat = await seedCatalog(t, A.companyId);
  prod = await seedProduction(t, A.companyId);
  await t.asUser(ctx(A, 'owner'), (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 120000, 'test', NULL)`, [cat.wood, cat.warehouse]),
  );
});

afterAll(async () => {
  await t.db.close();
});

function ctx(company: SeededCompany, role: Role): UserCtx {
  return { userId: company.userIds[role], companyId: company.companyId };
}

const sorted = (xs: readonly string[]): string[] => [...xs].sort();

async function createRole(c: UserCtx, name: string, copyFrom: string | null = null, draftOnly = false): Promise<string> {
  const rows = await t.asUser(c, (q) => q<{ id: string }>('SELECT app.create_role($1, $2, $3)::text AS id', [name, copyFrom, draftOnly]));
  return rows[0]!.id;
}

async function setPerms(c: UserCtx, roleId: string, codes: readonly string[]): Promise<string[]> {
  const rows = await t.asUser(c, (q) => q<{ p: string[] }>('SELECT app.set_role_permissions($1, $2::text[]) AS p', [roleId, codes]));
  return rows[0]!.p;
}

async function setMemberRole(c: UserCtx, userId: string, roleId: string): Promise<unknown> {
  return t.asUser(c, (q) => q('SELECT app.set_member_role($1, $2)', [userId, roleId]));
}

async function rolePerms(roleId: string): Promise<string[]> {
  const rows = await t.asAdmin((q) =>
    q<{ c: string }>('SELECT permission_code AS c FROM role_permissions WHERE role_id = $1', [roleId]),
  );
  return sorted(rows.map((r) => r.c));
}

async function roleRow(roleId: string): Promise<{ name: string; draft_only: boolean; active: boolean; is_owner: boolean }> {
  const rows = await t.asAdmin((q) =>
    q<{ name: string; draft_only: boolean; active: boolean; is_owner: boolean }>(
      'SELECT name, draft_only, active, is_owner FROM company_roles WHERE id = $1',
      [roleId],
    ),
  );
  return rows[0]!;
}

/** A fresh user with a membership in the company (as admin). */
async function newMember(company: SeededCompany, name: string, roleId: string, shop = false): Promise<string> {
  return t.asAdmin(async (q) => {
    const u = await q<{ id: string }>('INSERT INTO users (display_name, is_shop_account) VALUES ($1, $2) RETURNING id::text AS id', [
      name,
      shop,
    ]);
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [company.companyId, u[0]!.id, roleId]);
    return u[0]!.id;
  });
}

describe("Ali's example: a custom role sees wages and purchase prices, nothing more", () => {
  let chef: string;
  let x: UserCtx;

  it('create, tick wages.view + purchase_prices.view (requires added), assign; X reads exactly that', async () => {
    const owner = ctx(A, 'owner');
    chef = await createRole(owner, 'Chef atelier');
    expect(await setPerms(owner, chef, ['wages.view', 'purchase_prices.view'])).toEqual([
      'employees.view',
      'purchase_prices.view',
      'wages.view',
    ]);
    expect(await rolePerms(chef)).toEqual(['employees.view', 'purchase_prices.view', 'wages.view']);
    await setMemberRole(owner, A.userIds.rep, chef);
    x = ctx(A, 'rep');

    const costs = await t.asUser(x, (q) => q<{ c: string }>('SELECT hourly_cost_centimes::text AS c FROM employee_costs'));
    expect(costs.length).toBe(2);
    const price = await t.asUser(x, (q) => q<{ p: string }>('SELECT app.item_last_purchase_price($1)::text AS p', [cat.wood]));
    expect(Number(price[0]!.p)).toBeGreaterThan(0);
    await expect(t.asUser(x, (q) => q('SELECT * FROM app.estimate_product_cost($1, 1)', [prod.product]))).rejects.toThrow('forbidden_role');
    expect((await t.asUser(x, (q) => q('SELECT * FROM item_costs'))).length).toBe(0);
  });

  it('"Opérateur" with production.draft only sees no wages and no purchase price', async () => {
    const owner = ctx(A, 'owner');
    const op = await createRole(owner, 'Opérateur');
    expect(await setPerms(owner, op, ['production.draft'])).toEqual(['production.draft']);
    await setMemberRole(owner, A.userIds.driver, op);
    const y = ctx(A, 'driver');
    expect((await t.asUser(y, (q) => q('SELECT * FROM employee_costs'))).length).toBe(0);
    await expect(t.asUser(y, (q) => q('SELECT app.item_last_purchase_price($1)', [cat.wood]))).rejects.toThrow('forbidden_role');
  });

  it('untick everything -> X reads 0 wage rows on the next request', async () => {
    expect(await setPerms(ctx(A, 'owner'), chef, [])).toEqual([]);
    expect((await t.asUser(x, (q) => q('SELECT * FROM employee_costs'))).length).toBe(0);
  });
});

describe('set_role_permissions', () => {
  let r: string;

  beforeAll(async () => {
    r = await createRole(ctx(A, 'owner'), 'Comptable');
  });

  it('costs.view pulls in wages.view, purchase_prices.view, sale_prices.view, employees.view', async () => {
    const got = await setPerms(ctx(A, 'owner'), r, ['costs.view']);
    expect(got).toEqual(['costs.view', 'employees.view', 'purchase_prices.view', 'sale_prices.view', 'wages.view']);
  });

  it('an unknown code -> unknown_permission, role unchanged', async () => {
    const before = await rolePerms(r);
    await expect(setPerms(ctx(A, 'owner'), r, ['nope.nope'])).rejects.toThrow('unknown_permission');
    await expect(setPerms(ctx(A, 'owner'), r, ['costs.view', 'nope.nope'])).rejects.toThrow('unknown_permission');
    expect(await rolePerms(r)).toEqual(before);
  });

  it('audit: add one code and remove one -> one insert and one delete row, user = owner', async () => {
    const owner = ctx(A, 'owner');
    await setPerms(owner, r, ['numbering.view']);
    const mark = (await t.asAdmin((q) => q<{ m: string }>('SELECT coalesce(max(id), 0)::text AS m FROM audit_log')))[0]!.m;
    await setPerms(owner, r, ['catalog.edit']);
    const rows = await t.asUser(owner, (q) =>
      q<{ action: string; row_id: string; user_id: string }>(
        `SELECT action, row_id, user_id::text FROM audit_log
          WHERE table_name = 'role_permissions' AND id > $1::bigint ORDER BY id`,
        [mark],
      ),
    );
    expect(sorted(rows.map((x) => `${x.action} ${x.row_id}`))).toEqual([`delete ${r}:numbering.view`, `insert ${r}:catalog.edit`]);
    expect(rows.every((x) => x.user_id === A.userIds.owner)).toBe(true);
  });
});

describe('create_role / rename_role', () => {
  it("copying office gives office's set; copying the owner role -> owner_role_locked; a taken name -> role_name_taken", async () => {
    const owner = ctx(A, 'owner');
    const b2 = await createRole(owner, 'Bureau 2', A.roleIds.office);
    expect(await rolePerms(b2)).toEqual(sorted(TEMPLATE_ROLES.office));
    expect(await roleRow(b2)).toMatchObject({ name: 'Bureau 2', draft_only: false, active: true, is_owner: false });
    await expect(createRole(owner, 'x', A.roleIds.owner)).rejects.toThrow('owner_role_locked');
    await expect(createRole(owner, 'OFFICE')).rejects.toThrow('role_name_taken');
    await expect(createRole(owner, '  Bureau 2 ')).rejects.toThrow('role_name_taken');
  });

  it('rename: ok for the owner role; a name taken by another role -> role_name_taken', async () => {
    const owner = ctx(A, 'owner');
    await t.asUser(owner, (q) => q(`SELECT app.rename_role($1, 'Patron')`, [A.roleIds.owner]));
    expect(await roleRow(A.roleIds.owner)).toMatchObject({ name: 'Patron', is_owner: true });
    await expect(t.asUser(owner, (q) => q(`SELECT app.rename_role($1, 'patron')`, [A.roleIds.checker]))).rejects.toThrow(
      'role_name_taken',
    );
    // Renaming a role to its own name in another case is fine.
    await t.asUser(owner, (q) => q(`SELECT app.rename_role($1, 'Checker')`, [A.roleIds.checker]));
    expect((await roleRow(A.roleIds.checker)).name).toBe('Checker');
  });
});

describe('owner role is locked', () => {
  it('no permission rows, no deactivation, no direct is_owner = false (even as app_owner)', async () => {
    const owner = ctx(A, 'owner');
    await expect(setPerms(owner, A.roleIds.owner, [])).rejects.toThrow('owner_role_locked');
    await expect(t.asUser(owner, (q) => q('SELECT app.set_role_active($1, false)', [A.roleIds.owner]))).rejects.toThrow(
      'owner_role_locked',
    );
    const asAppOwner = (sql: string, params: unknown[]): Promise<unknown> =>
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_owner');
        return q(sql, params);
      });
    await expect(asAppOwner('UPDATE company_roles SET is_owner = false WHERE id = $1', [A.roleIds.owner])).rejects.toThrow(
      'owner_role_locked',
    );
    await expect(asAppOwner('UPDATE company_roles SET active = false WHERE id = $1', [A.roleIds.owner])).rejects.toThrow(
      'owner_role_locked',
    );
    await expect(
      asAppOwner('INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, $3)', [
        A.companyId,
        A.roleIds.owner,
        'audit.view',
      ]),
    ).rejects.toThrow('owner_role_locked');
    await expect(asAppOwner('UPDATE company_roles SET is_owner = true WHERE id = $1', [A.roleIds.office])).rejects.toThrow(
      'owner_role_locked',
    );
    expect(await roleRow(A.roleIds.owner)).toMatchObject({ is_owner: true, active: true });
  });
});

describe('last owner', () => {
  it('the only owner cannot be moved; even superuser cannot create a second owner; after transfer, the new owner is protected', async () => {
    const C = await seedCompany(t, 'Atelier C');
    await expect(setMemberRole(ctx(C, 'owner'), C.userIds.owner, C.roleIds.office)).rejects.toThrow('last_owner');
    // 1085: even superuser cannot assign a second owner.
    await expect(
      t.asAdmin((q) => q('UPDATE memberships SET role_id = $1 WHERE company_id = $2 AND user_id = $3', [C.roleIds.owner, C.companyId, C.userIds.admin])),
    ).rejects.toThrow('owner_role_not_assignable');
    // Transfer ownership cleanly via request + confirm (nominee must hold a PIN).
    await t.asAdmin((q) =>
      q(
        `INSERT INTO auth.credentials (user_id, phone_e164, pin_hash, pin_salt, pin_set_at, email, email_verified_at)
         VALUES ($1, '+212600112299', 'scrypt$h', 's', now(), 'n-' || md5(random()::text) || '@example.test', now())
         ON CONFLICT (user_id) DO UPDATE SET email = coalesce(auth.credentials.email, EXCLUDED.email), email_verified_at = now(), pin_hash = 'scrypt$h', pin_salt = 's', pin_set_at = now()`,
        [C.userIds.admin],
      ),
    );
    const [req] = await t.asUser(ctx(C, 'owner'), (q) =>
      q<{ id: string }>('SELECT app.request_owner_transfer($1, $2)::text AS id', [C.userIds.admin, C.roleIds.office]),
    );
    await t.asUser(ctx(C, 'admin'), (q) =>
      q('SELECT app.confirm_owner_transfer($1)', [req!.id]),
    );
    await expect(setMemberRole(ctx(C, 'admin'), C.userIds.admin, C.roleIds.office)).rejects.toThrow('last_owner');
    // The demoted first owner is no longer allowed to manage people.
    await expect(setMemberRole(ctx(C, 'owner'), C.userIds.worker, C.roleIds.rep)).rejects.toThrow('forbidden_role');
  });

  it('deleting a non-owner membership (admin path) removes the row; deleting the last owner -> last_owner', async () => {
    const D = await seedCompany(t, 'Atelier D');
    await t.asAdmin((q) => q('DELETE FROM memberships WHERE company_id = $1 AND user_id = $2', [D.companyId, D.userIds.driver]));
    const left = await t.asAdmin((q) =>
      q('SELECT 1 FROM memberships WHERE company_id = $1 AND user_id = $2', [D.companyId, D.userIds.driver]),
    );
    expect(left.length).toBe(0);
    await expect(
      t.asAdmin((q) => q('DELETE FROM memberships WHERE company_id = $1 AND user_id = $2', [D.companyId, D.userIds.owner])),
    ).rejects.toThrow('last_owner');
  });
});

describe('only owners manage roles and people', () => {
  it("A's office and A's admin get forbidden_role from every write function and list_roles", async () => {
    for (const role of ['office', 'admin'] as const) {
      const c = ctx(A, role);
      const calls: [string, unknown[]][] = [
        [`SELECT app.create_role('Hack')`, []],
        [`SELECT app.rename_role($1, 'Hack')`, [A.roleIds.worker]],
        [`SELECT app.set_role_permissions($1, '{audit.view}'::text[])`, [A.roleIds[role]]],
        [`SELECT app.set_role_active($1, false)`, [A.roleIds.driver]],
        [`SELECT app.set_member_role($1, $2)`, [A.userIds[role], A.roleIds.owner]],
        [`SELECT * FROM app.list_roles()`, []],
      ];
      for (const [sql, params] of calls) {
        await expect(t.asUser(c, (q) => q(sql, params)), `${role}: ${sql}`).rejects.toThrow('forbidden_role');
      }
    }
  });

  it("A's admin cannot update his own membership to the owner role (1296: no direct UPDATE)", async () => {
    await expect(
      t.asUser(ctx(A, 'admin'), (q) =>
        q('UPDATE memberships SET role_id = $1 WHERE user_id = $2 RETURNING user_id', [A.roleIds.owner, A.userIds.admin]),
      ),
    ).rejects.toThrow(/permission denied/);
    const m = await t.asAdmin((q) =>
      q<{ role_id: string }>('SELECT role_id::text FROM memberships WHERE company_id = $1 AND user_id = $2', [A.companyId, A.userIds.admin]),
    );
    expect(m[0]!.role_id).toBe(A.roleIds.admin);
  });
});

describe('company isolation', () => {
  it("B's owner cannot touch A's roles or members -> not_found", async () => {
    const bOwner = ctx(B, 'owner');
    await expect(setPerms(bOwner, A.roleIds.checker, ['audit.view'])).rejects.toThrow('not_found');
    await expect(t.asUser(bOwner, (q) => q(`SELECT app.rename_role($1, 'x')`, [A.roleIds.checker]))).rejects.toThrow('not_found');
    await expect(t.asUser(bOwner, (q) => q('SELECT app.set_role_active($1, false)', [A.roleIds.driver]))).rejects.toThrow('not_found');
    await expect(createRole(bOwner, 'Copie', A.roleIds.office)).rejects.toThrow('not_found');
    await expect(setMemberRole(bOwner, A.userIds.worker, B.roleIds.office)).rejects.toThrow('not_found');
    await expect(setMemberRole(bOwner, B.userIds.worker, A.roleIds.office)).rejects.toThrow('not_found');
    expect(await rolePerms(A.roleIds.checker)).toEqual(sorted(TEMPLATE_ROLES.checker));
  });
});

describe('set_role_active', () => {
  it('a role with an active member -> role_in_use; once empty -> ok; assigning an inactive role is rejected', async () => {
    const E = await seedCompany(t, 'Atelier E');
    const owner = ctx(E, 'owner');
    await expect(t.asUser(owner, (q) => q('SELECT app.set_role_active($1, false)', [E.roleIds.worker]))).rejects.toThrow('role_in_use');
    await setMemberRole(owner, E.userIds.worker, E.roleIds.magasin);
    await t.asUser(owner, (q) => q('SELECT app.set_role_active($1, false)', [E.roleIds.worker]));
    expect((await roleRow(E.roleIds.worker)).active).toBe(false);
    await expect(setMemberRole(owner, E.userIds.rep, E.roleIds.worker)).rejects.toThrow('role_inactive');
    await t.asUser(owner, (q) => q('SELECT app.set_role_active($1, true)', [E.roleIds.worker]));
    await setMemberRole(owner, E.userIds.rep, E.roleIds.worker);
  });
});

describe('shared shop phone stays draft-only', () => {
  it('draft_only roles refuse non-shop-safe codes; a shop account refuses a non-draft role; copies keep draft_only', async () => {
    const F = await seedCompany(t, 'Atelier F');
    const owner = ctx(F, 'owner');
    await expect(setPerms(owner, F.roleIds.worker, ['production.draft', 'wages.view'])).rejects.toThrow('draft_only_role');
    expect(await rolePerms(F.roleIds.worker)).toEqual(['production.draft']);
    expect(await setPerms(owner, F.roleIds.worker, ['production.draft', 'stock.view_movements'])).toEqual([
      'production.draft',
      'stock.view_movements',
    ]);

    const shop = await newMember(F, 'Téléphone atelier', F.roleIds.worker, true);
    await expect(setMemberRole(owner, shop, F.roleIds.office)).rejects.toThrow('draft_only_role');
    await expect(
      t.asAdmin((q) => q('INSERT INTO users (display_name, is_shop_account) VALUES ($1, true) RETURNING id', ['Shop 2'])).then((u) =>
        t.asAdmin((q) =>
          q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [
            F.companyId,
            (u[0] as { id: string }).id,
            F.roleIds.rep,
          ]),
        ),
      ),
    ).rejects.toThrow('draft_only_role');
    // A draft-only role used by a shop phone cannot be switched to a normal role.
    await expect(
      t.asAdmin((q) => q('UPDATE company_roles SET draft_only = false WHERE id = $1', [F.roleIds.worker])),
    ).rejects.toThrow('draft_only_role');
    // A role holding non-shop-safe codes cannot be made draft_only.
    await expect(
      t.asAdmin((q) => q('UPDATE company_roles SET draft_only = true WHERE id = $1', [F.roleIds.office])),
    ).rejects.toThrow('draft_only_role');

    const d2 = await createRole(owner, 'Dépôt 2', F.roleIds.magasin);
    expect(await roleRow(d2)).toMatchObject({ draft_only: true });
    expect(await rolePerms(d2)).toEqual(sorted(TEMPLATE_ROLES.magasin));
    const fresh = await createRole(owner, 'Tablette', null, true);
    expect(await roleRow(fresh)).toMatchObject({ draft_only: true });
    await expect(setPerms(owner, fresh, ['catalog.edit'])).rejects.toThrow('draft_only_role');
  });
});

describe('list_roles', () => {
  it('owner sees the 15 seeded roles (14 templates + legacy office) plus created roles, with permissions and member counts', async () => {
    const G = await seedCompany(t, 'Atelier G');
    const owner = ctx(G, 'owner');
    const extra = await createRole(owner, 'Extra', G.roleIds.checker);
    await setMemberRole(owner, G.userIds.driver, extra);
    const rows = await t.asUser(owner, (q) =>
      q<{ id: string; name: string; template_key: string | null; is_owner: boolean; permissions: string[]; members: number }>(
        'SELECT id::text, name, template_key, is_owner, permissions, members FROM app.list_roles()',
      ),
    );
    expect(rows.length).toBe(16);
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by[extra]).toMatchObject({ name: 'Extra', template_key: null, members: 1, permissions: sorted(TEMPLATE_ROLES.checker) });
    expect(by[G.roleIds.driver]).toMatchObject({ members: 0 });
    expect(by[G.roleIds.office]).toMatchObject({ members: 1, permissions: sorted(TEMPLATE_ROLES.office) });
    expect(by[G.roleIds.owner]).toMatchObject({ is_owner: true, members: 1, permissions: sorted(TEMPLATE_ROLES.owner) });
    // B's owner does not see G's roles.
    const fromB = await t.asUser(ctx(B, 'owner'), (q) => q<{ id: string }>('SELECT id::text FROM app.list_roles()'));
    expect(fromB.some((r) => r.id === extra)).toBe(false);
  });
});

describe('audit on roles and memberships', () => {
  it('set_member_role -> a memberships update row with old and new role_id', async () => {
    const H = await seedCompany(t, 'Atelier H');
    const owner = ctx(H, 'owner');
    await setMemberRole(owner, H.userIds.rep, H.roleIds.driver);
    const rows = await t.asUser(owner, (q) =>
      q<{ old_row: { role_id: string }; new_row: { role_id: string }; user_id: string }>(
        `SELECT old_row, new_row, user_id::text FROM audit_log
          WHERE table_name = 'memberships' AND action = 'update' AND row_id = $1 ORDER BY id`,
        [H.userIds.rep],
      ),
    );
    expect(rows.length).toBe(1);
    expect(rows[0]!.old_row.role_id).toBe(H.roleIds.rep);
    expect(rows[0]!.new_row.role_id).toBe(H.roleIds.driver);
    expect(rows[0]!.user_id).toBe(H.userIds.owner);

    const created = await createRole(owner, 'Nouveau');
    const roleAudit = await t.asUser(owner, (q) =>
      q<{ action: string }>(`SELECT action FROM audit_log WHERE table_name = 'company_roles' AND row_id = $1`, [created]),
    );
    expect(roleAudit.map((r) => r.action)).toEqual(['insert']);
  });

  it('company_roles and role_permissions carry the audit_row trigger', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ table_name: string }>(
        `SELECT c.relname AS table_name
           FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid
          WHERE NOT tg.tgisinternal AND tg.tgfoid = 'app.audit_row'::regproc
            AND c.relname IN ('company_roles', 'role_permissions')`,
      ),
    );
    expect(sorted(rows.map((r) => r.table_name))).toEqual(['company_roles', 'role_permissions']);
  });
});
