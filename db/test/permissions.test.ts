// Plan 2b Task 1: permission catalogue, per-company roles, app.has_permission (additive — the old
// role checks still run on memberships.role until Task 2).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DRAFT_ONLY_TEMPLATES, PERMISSIONS, PERMISSION_CODES, TEMPLATE_NAMES, TEMPLATE_ROLES } from '../src/permissions.js';
import { ROLES, seedCompany, type Role, type SeededCompany } from '../src/seed.js';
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

function ctx(company: SeededCompany, role: Role, companyId = company.companyId): UserCtx {
  return { userId: company.userIds[role], companyId };
}

async function has(c: UserCtx, code: string): Promise<boolean> {
  const rows = await t.asUser(c, (q) => q<{ ok: boolean }>('SELECT app.has_permission($1) AS ok', [code]));
  return rows[0]!.ok;
}

async function requirePermission(c: UserCtx, code: string): Promise<unknown> {
  return t.asUser(c, (q) => q('SELECT app.require_permission($1)', [code]));
}

const sorted = (xs: readonly string[]): string[] => [...xs].sort();

describe('permission catalogue', () => {
  it('has every code of PERMISSIONS, with the same requires, shop_safe and connector_safe (0098)', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ code: string; requires: string[]; shop_safe: boolean; connector_safe: boolean }>(
        'SELECT code, requires, shop_safe, connector_safe FROM permissions ORDER BY code',
      ),
    );
    expect(rows.length).toBe(PERMISSIONS.length);
    expect(PERMISSIONS.length).toBeGreaterThanOrEqual(22); // the 22 codes of Plan 2b, plus those of later plans
    const fromDb = rows.map((r) => ({ code: r.code, requires: sorted(r.requires), shopSafe: r.shop_safe, connectorSafe: r.connector_safe }));
    const fromTs = PERMISSIONS.map((p) => ({ code: p.code, requires: sorted(p.requires), shopSafe: p.shopSafe, connectorSafe: p.connectorSafe }));
    expect(sorted(fromDb.map((r) => JSON.stringify(r)))).toEqual(sorted(fromTs.map((r) => JSON.stringify(r))));
  });

  it('every requires code is in the catalogue; every template is closed under requires and shop-safe when draft_only', () => {
    const codes = new Set(PERMISSION_CODES);
    for (const p of PERMISSIONS) for (const r of p.requires) expect([p.code, codes.has(r)]).toEqual([p.code, true]);
    for (const role of ROLES) {
      const held = new Set(TEMPLATE_ROLES[role]);
      for (const code of held) {
        expect(codes.has(code)).toBe(true);
        for (const r of PERMISSIONS.find((p) => p.code === code)!.requires) expect([role, code, held.has(r)]).toEqual([role, code, true]);
      }
    }
    for (const role of DRAFT_ONLY_TEMPLATES) {
      for (const code of TEMPLATE_ROLES[role]) expect([role, code, PERMISSIONS.find((p) => p.code === code)!.shopSafe]).toEqual([role, code, true]);
    }
  });

  it('app_user reads the catalogue but cannot write it', async () => {
    const rows = await t.asUser(ctx(A, 'worker'), (q) => q('SELECT code FROM permissions'));
    expect(rows.length).toBe(PERMISSIONS.length);
    await expect(
      t.asUser(ctx(A, 'owner'), (q) => q(`INSERT INTO permissions (code) VALUES ('x.y')`)),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('template roles', () => {
  // seedCompany = a company upgraded from before 0036: 14 templates (0771 + comptable_lecture) + legacy office.
  it('A has 15 roles (14 templates + legacy office; 0771 comptable_lecture), exactly one is_owner; worker and magasin are draft_only', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ template_key: string; name: string; is_owner: boolean; draft_only: boolean; active: boolean }>(
        'SELECT template_key, name, is_owner, draft_only, active FROM company_roles WHERE company_id = $1',
        [A.companyId],
      ),
    );
    expect(rows.length).toBe(15);
    expect(sorted(rows.map((r) => r.template_key))).toEqual(sorted(ROLES));
    expect(rows.filter((r) => r.is_owner).map((r) => r.template_key)).toEqual(['owner']);
    expect(sorted(rows.filter((r) => r.draft_only).map((r) => r.template_key))).toEqual(sorted(DRAFT_ONLY_TEMPLATES));
    for (const r of rows) expect([r.template_key, r.active, r.name]).toEqual([r.template_key, true, TEMPLATE_NAMES[r.template_key as Role]]);
  });

  it('role_permissions equal TEMPLATE_ROLES for every non-owner role; the owner role has 0 rows', async () => {
    for (const role of ROLES) {
      const rows = await t.asAdmin((q) =>
        q<{ permission_code: string }>('SELECT permission_code FROM role_permissions WHERE company_id = $1 AND role_id = $2', [
          A.companyId,
          A.roleIds[role],
        ]),
      );
      const codes = rows.map((r) => r.permission_code);
      if (role === 'owner') expect(codes).toEqual([]);
      else expect([role, sorted(codes)]).toEqual([role, sorted(TEMPLATE_ROLES[role])]);
    }
  });

  it('memberships carry role_id of the matching template role', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ user_id: string; role_id: string }>('SELECT user_id::text, role_id::text FROM memberships WHERE company_id = $1', [A.companyId]),
    );
    expect(rows.length).toBe(15);
    for (const role of ROLES) expect(rows.find((r) => r.user_id === A.userIds[role])?.role_id).toBe(A.roleIds[role]);
  });

  it('create_template_roles a second time changes nothing', async () => {
    await t.asAdmin((q) => q('SELECT app.create_template_roles($1)', [A.companyId]));
    const n = await t.asAdmin((q) =>
      q<{ roles: number; perms: number }>(
        `SELECT (SELECT count(*)::int FROM company_roles WHERE company_id = $1) AS roles,
                (SELECT count(*)::int FROM role_permissions WHERE company_id = $1) AS perms`,
        [A.companyId],
      ),
    );
    const expectedPerms = ROLES.filter((r) => r !== 'owner').reduce((s, r) => s + TEMPLATE_ROLES[r].length, 0);
    expect(n[0]).toEqual({ roles: 15, perms: expectedPerms });
  });
});

describe('has_permission / require_permission / is_owner / my_permissions', () => {
  it("A's owner holds every catalogue code; unknown code -> false / unknown_permission", async () => {
    const owner = ctx(A, 'owner');
    expect(await has(owner, 'audit.view')).toBe(true);
    for (const code of PERMISSION_CODES) expect([code, await has(owner, code)]).toEqual([code, true]);
    expect(await has(owner, 'nope.nope')).toBe(false);
    await expect(requirePermission(owner, 'nope.nope')).rejects.toThrow('unknown_permission');
    await expect(requirePermission(owner, 'audit.view')).resolves.toBeDefined();
    const mine = await t.asUser(owner, (q) => q<{ p: string[]; o: boolean }>('SELECT app.my_permissions() AS p, app.is_owner() AS o'));
    expect(mine[0]).toEqual({ p: sorted(PERMISSION_CODES), o: true });
  });

  // 0036: purchase prices without stock value or profit is the achats template. 0037: admin holds
  // every code except stock value and profit (costs.view / costs.edit / stock_value.view /
  // audit.view / stock.correct) and is not the owner.
  it('office / admin / achats / worker get exactly their template', async () => {
    expect(await has(ctx(A, 'office'), 'wages.view')).toBe(true);
    expect(await has(ctx(A, 'office'), 'costs.view')).toBe(false);
    for (const code of ['costs.view', 'stock_value.view', 'audit.view', 'costs.edit', 'stock.correct']) expect([code, await has(ctx(A, 'admin'), code)]).toEqual([code, false]);
    for (const code of ['purchase_prices.view', 'wages.view', 'sale_prices.view', 'vat.view', 'cash.manage']) expect([code, await has(ctx(A, 'admin'), code)]).toEqual([code, true]);
    const a = await t.asUser(ctx(A, 'admin'), (q) => q<{ o: boolean }>('SELECT app.is_owner() AS o'));
    expect(a[0]!.o).toBe(false);
    expect(await has(ctx(A, 'achats'), 'purchase_prices.view')).toBe(true);
    expect(await has(ctx(A, 'achats'), 'costs.view')).toBe(false);
    expect(await has(ctx(A, 'achats'), 'stock_value.view')).toBe(false);
    expect(await has(ctx(A, 'worker'), 'production.draft')).toBe(true);
    expect(await has(ctx(A, 'worker'), 'stock.post')).toBe(false);
    await expect(requirePermission(ctx(A, 'worker'), 'stock.post')).rejects.toThrow('forbidden_role');
    await expect(requirePermission(ctx(A, 'office'), 'wages.view')).resolves.toBeDefined();
    const o = await t.asUser(ctx(A, 'office'), (q) => q<{ o: boolean }>('SELECT app.is_owner() AS o'));
    expect(o[0]!.o).toBe(false);
  });

  // 4 codes in Plan 2b; Plan 3 adds partners.view and text.check (0024).
  it('my_permissions as checker = the 4 (+4) checker codes, sorted', async () => {
    const rows = await t.asUser(ctx(A, 'checker'), (q) => q<{ p: string[] }>('SELECT app.my_permissions() AS p'));
    expect(rows[0]!.p).toEqual(sorted(TEMPLATE_ROLES.checker));
    expect(rows[0]!.p.length).toBe(4 + 10); // + drive.view (0064), tenders.view (0068), inbox.submit, inbox.view (0115), contracts.view (0130), team_chat.use (1628)
  });

  it("A's office pointed at B, or no context -> false / not_member", async () => {
    const atB = ctx(A, 'office', B.companyId);
    expect(await has(atB, 'wages.view')).toBe(false);
    await expect(requirePermission(atB, 'wages.view')).rejects.toThrow('not_member');
    await expect(t.asUser(atB, (q) => q('SELECT app.require_member()'))).rejects.toThrow('not_member');
    const atBMine = await t.asUser(atB, (q) => q<{ p: string[]; o: boolean }>('SELECT app.my_permissions() AS p, app.is_owner() AS o'));
    expect(atBMine[0]).toEqual({ p: [], o: false });
    const none: UserCtx = { userId: '', companyId: '' };
    expect(await has(none, 'production.draft')).toBe(false);
    await expect(requirePermission(none, 'production.draft')).rejects.toThrow('not_member');
    await expect(requirePermission(none, 'nope.nope')).rejects.toThrow('not_member');
    await expect(t.asUser(ctx(A, 'worker'), (q) => q('SELECT app.require_member()'))).resolves.toBeDefined();
  });

  it('an inactive role grants nothing', async () => {
    await t.asAdmin((q) => q('UPDATE company_roles SET active = false WHERE id = $1', [A.roleIds.office]));
    try {
      expect(await has(ctx(A, 'office'), 'wages.view')).toBe(false);
      await expect(requirePermission(ctx(A, 'office'), 'wages.view')).rejects.toThrow('forbidden_role');
    } finally {
      await t.asAdmin((q) => q('UPDATE company_roles SET active = true WHERE id = $1', [A.roleIds.office]));
    }
    expect(await has(ctx(A, 'office'), 'wages.view')).toBe(true);
  });
});

describe('isolation and write protection', () => {
  it("a membership in A cannot point at a B role (composite FK)", async () => {
    await expect(
      t.asAdmin((q) => q('UPDATE memberships SET role_id = $1 WHERE company_id = $2 AND user_id = $3', [B.roleIds.office, A.companyId, A.userIds.worker])),
    ).rejects.toThrow(/foreign key/);
  });

  it('a second is_owner role in A is rejected', async () => {
    await expect(
      t.asAdmin((q) => q(`INSERT INTO company_roles (company_id, name, is_owner) VALUES ($1, 'Patron 2', true)`, [A.companyId])),
    ).rejects.toThrow(/duplicate key|unique/);
  });

  it('role names are unique per company, case-insensitive; owner role cannot be draft_only', async () => {
    await expect(
      t.asAdmin((q) => q(`INSERT INTO company_roles (company_id, name) VALUES ($1, 'OFFICE')`, [A.companyId])),
    ).rejects.toThrow(/duplicate key|unique/);
    await expect(
      t.asAdmin((q) => q(`INSERT INTO company_roles (company_id, name) VALUES ($1, '  ')`, [A.companyId])),
    ).rejects.toThrow(/check constraint/);
    await expect(
      t.asAdmin((q) => q(`INSERT INTO company_roles (company_id, name, is_owner, draft_only) VALUES ($1, 'z', true, true)`, [A.companyId])),
    ).rejects.toThrow(/check constraint/);
  });

  it('company_roles / role_permissions: only owners of the current company read them', async () => {
    const count = async (c: UserCtx, table: string): Promise<number> =>
      (await t.asUser(c, (q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)))[0]!.n;
    expect(await count(ctx(A, 'office'), 'company_roles')).toBe(0);
    expect(await count(ctx(A, 'admin'), 'role_permissions')).toBe(0);
    expect(await count(ctx(A, 'owner'), 'company_roles')).toBe(15);
    expect(await count(ctx(A, 'owner'), 'role_permissions')).toBeGreaterThan(0);
    const fromB = await t.asUser(ctx(B, 'owner'), (q) =>
      q<{ n: number }>(
        `SELECT ((SELECT count(*) FROM company_roles WHERE company_id = $1) + (SELECT count(*) FROM role_permissions WHERE company_id = $1))::int AS n`,
        [A.companyId],
      ),
    );
    expect(fromB[0]!.n).toBe(0);
    expect(await count(ctx(B, 'owner'), 'company_roles')).toBe(15);
  });

  it("A's owner cannot write roles directly nor call create_template_roles", async () => {
    const owner = ctx(A, 'owner');
    await expect(
      t.asUser(owner, (q) =>
        q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'costs.view')`, [A.companyId, A.roleIds.office]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      t.asUser(owner, (q) => q(`UPDATE company_roles SET name = 'x' WHERE id = $1`, [A.roleIds.office])),
    ).rejects.toThrow(/permission denied/);
    await expect(t.asUser(owner, (q) => q('SELECT app.create_template_roles($1)', [A.companyId]))).rejects.toThrow(/permission denied/);
  });
});
