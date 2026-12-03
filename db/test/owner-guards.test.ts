// Review fixes after Task 3: overhead_bp is cost data (owner-only), and a company can never lose
// its last active owner (demote, deactivate membership, deactivate user, delete).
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
});

afterAll(async () => {
  await t.db.close();
});

function ctx(company: SeededCompany, role: keyof SeededCompany['userIds']): UserCtx {
  return { userId: company.userIds[role], companyId: company.companyId };
}

describe('companies.overhead_bp is owner-only', () => {
  it('office, checker and worker cannot select overhead_bp (nor SELECT *)', async () => {
    for (const role of ['office', 'checker', 'worker'] as const) {
      await expect(t.asUser(ctx(A, role), (q) => q('SELECT overhead_bp FROM companies'))).rejects.toThrow(/permission denied/);
      await expect(t.asUser(ctx(A, role), (q) => q('SELECT * FROM companies'))).rejects.toThrow(/permission denied/);
      await expect(t.asUser(ctx(A, role), (q) => q('SELECT app.company_overhead_bp()'))).rejects.toThrow('forbidden_role');
    }
  });

  it('office and checker still read the company name', async () => {
    const rows = await t.asUser(ctx(A, 'checker'), (q) => q<{ name: string }>('SELECT name FROM companies'));
    expect(rows).toEqual([{ name: 'Atelier A' }]);
  });

  it('owner reads and writes overhead through app.* functions; office cannot write', async () => {
    await t.asUser(ctx(A, 'owner'), (q) => q('SELECT app.set_company_overhead_bp(1250)'));
    const rows = await t.asUser(ctx(A, 'owner'), (q) => q<{ bp: number }>('SELECT app.company_overhead_bp() AS bp'));
    expect(rows[0]?.bp).toBe(1250);

    await expect(t.asUser(ctx(A, 'office'), (q) => q('SELECT app.set_company_overhead_bp(1)'))).rejects.toThrow('forbidden_role');
    await expect(
      t.asUser(ctx(A, 'office'), (q) => q('UPDATE companies SET overhead_bp = 1 WHERE id = $1', [A.companyId])),
    ).rejects.toThrow(/permission denied/);

    // B's owner only touches B.
    await t.asUser(ctx(B, 'owner'), (q) => q('SELECT app.set_company_overhead_bp(99)'));
    const a = await t.asAdmin((q) => q<{ bp: number }>('SELECT overhead_bp AS bp FROM companies WHERE id = $1', [A.companyId]));
    expect(a[0]?.bp).toBe(1250);
  });

  it('negative overhead is rejected', async () => {
    await expect(t.asUser(ctx(A, 'owner'), (q) => q('SELECT app.set_company_overhead_bp(-1)'))).rejects.toThrow(/check constraint/);
  });
});

describe('1296: no direct membership insert or update from a session', () => {
  it('the owner cannot add a member, change a role or an active flag directly (only through the ops)', async () => {
    const direct = [
      ['UPDATE memberships SET role_id = $3 WHERE company_id = $1 AND user_id = $2', [A.companyId, A.userIds.owner, A.roleIds.office]],
      ['UPDATE memberships SET active = false WHERE company_id = $1 AND user_id = $2', [A.companyId, A.userIds.worker]],
      ['UPDATE memberships SET role_id = $3 WHERE company_id = $1 AND user_id = $2', [A.companyId, A.userIds.worker, A.roleIds.office]],
      // The one-statement owner swap 1085 accepts: refused before it reaches the trigger (no PIN, no consent).
      [
        `UPDATE memberships SET role_id = CASE WHEN user_id = $2 THEN $4::uuid ELSE $3::uuid END
          WHERE company_id = $1 AND user_id IN ($2, $5)`,
        [A.companyId, A.userIds.office, A.roleIds.office, A.roleIds.owner, A.userIds.owner],
      ],
    ] as const;
    for (const [sql, params] of direct) {
      await expect(t.asUser(ctx(A, 'owner'), (q) => q(sql, [...params]))).rejects.toThrow(/permission denied/);
    }
    // No direct INSERT either (an owner seat or any other), from the owner or an admin.
    const [stranger] = await t.asAdmin((q) => q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Direct') RETURNING id::text AS id`));
    for (const who of ['owner', 'admin'] as const) {
      for (const role of [A.roleIds.owner, A.roleIds.office]) {
        await expect(
          t.asUser(ctx(A, who), (q) =>
            q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, stranger!.id, role]),
          ),
        ).rejects.toThrow(/permission denied/);
      }
    }
    // Nothing moved; the definer op still works for the owner.
    const owners = await t.asAdmin((q) =>
      q<{ user_id: string }>(
        `SELECT m.user_id::text FROM memberships m JOIN company_roles r ON r.id = m.role_id
          WHERE m.company_id = $1 AND r.is_owner`,
        [A.companyId],
      ),
    );
    expect(owners).toEqual([{ user_id: A.userIds.owner }]);
    await t.asUser(ctx(A, 'owner'), (q) => q('SELECT app.set_member_active($1, false)', [A.userIds.worker]));
    const worker = await t.asAdmin((q) =>
      q<{ active: boolean }>('SELECT active FROM memberships WHERE company_id = $1 AND user_id = $2', [A.companyId, A.userIds.worker]),
    );
    expect(worker).toEqual([{ active: false }]);
    await t.asAdmin((q) => q('UPDATE memberships SET active = true WHERE company_id = $1 AND user_id = $2', [A.companyId, A.userIds.worker]));
  });
});

describe('last active owner guard', () => {
  it('the only owner cannot be demoted or deactivated (membership)', async () => {
    await expect(
      t.asAdmin((q) =>
        q('UPDATE memberships SET role_id = $3 WHERE company_id = $1 AND user_id = $2', [A.companyId, A.userIds.owner, A.roleIds.office]),
      ),
    ).rejects.toThrow('last_owner');
    await expect(
      t.asAdmin((q) =>
        q('UPDATE memberships SET active = false WHERE company_id = $1 AND user_id = $2', [A.companyId, A.userIds.owner]),
      ),
    ).rejects.toThrow('last_owner');
    await expect(
      t.asUser(ctx(A, 'owner'), (q) => q('SELECT app.set_member_role($1, $2)', [A.userIds.owner, A.roleIds.office])),
    ).rejects.toThrow('last_owner');
  });

  it('the only owner cannot be removed or have the user deactivated (admin path)', async () => {
    await expect(
      t.asAdmin((q) => q('DELETE FROM memberships WHERE company_id = $1 AND user_id = $2', [A.companyId, A.userIds.owner])),
    ).rejects.toThrow('last_owner');
    await expect(t.asAdmin((q) => q('UPDATE users SET active = false WHERE id = $1', [A.userIds.owner]))).rejects.toThrow(
      'last_owner',
    );
  });

  it('second owner is blocked by trigger; atomic swap transfers last_owner protection', async () => {
    await expect(
      t.asAdmin((q) =>
        q('UPDATE memberships SET role_id = $3 WHERE company_id = $1 AND user_id = $2', [B.companyId, B.userIds.office, B.roleIds.owner]),
      ),
    ).rejects.toThrow('owner_role_not_assignable');
    await t.asAdmin((q) =>
      q(
        `UPDATE memberships
            SET role_id = CASE WHEN user_id = $2 THEN $4::uuid ELSE $3::uuid END
          WHERE company_id = $1 AND user_id IN ($2, $5)`,
        [B.companyId, B.userIds.office, B.roleIds.office, B.roleIds.owner, B.userIds.owner],
      ),
    );
    await expect(
      t.asAdmin((q) =>
        q('UPDATE memberships SET active = false WHERE company_id = $1 AND user_id = $2', [B.companyId, B.userIds.office]),
      ),
    ).rejects.toThrow('last_owner');
  });

  it('an owner whose user is inactive cannot hold or add an owner seat', async () => {
    const u = await t.asAdmin((q) =>
      q<{ id: string }>(`INSERT INTO users (display_name, active) VALUES ('Dormant', false) RETURNING id::text`),
    );
    await expect(
      t.asAdmin((q) => q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, u[0]!.id, A.roleIds.owner])),
    ).rejects.toThrow('owner_role_not_assignable');
    await expect(
      t.asAdmin((q) =>
        q('UPDATE memberships SET role_id = $3 WHERE company_id = $1 AND user_id = $2', [A.companyId, A.userIds.owner, A.roleIds.office]),
      ),
    ).rejects.toThrow('last_owner');
  });

  it('demoting every owner in one statement is refused', async () => {
    await expect(
      t.asAdmin((q) => q('UPDATE memberships SET role_id = $2 WHERE company_id = $1 AND role_id = $3', [A.companyId, A.roleIds.office, A.roleIds.owner])),
    ).rejects.toThrow('last_owner');
  });
});
