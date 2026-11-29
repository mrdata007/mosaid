// Plan 3 Task 1: groundwork — new movement types (0018, values only), the template role table that
// app.create_template_roles now reads (0019), and app.today() (business date in Casablanca).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSION_CODES, TEMPLATE_ROLES } from '../src/permissions.js';
import { ROLES, seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
});

afterAll(async () => {
  await t.db.close();
});

function ctx(role: Role): UserCtx {
  return { userId: A.userIds[role], companyId: A.companyId };
}

const sorted = (xs: readonly string[]): string[] => [...xs].sort();

describe('movement types (0018)', () => {
  it('app.movement_type has 14 labels, the 6 new ones included', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ label: string }>(
        `SELECT e.enumlabel AS label FROM pg_enum e WHERE e.enumtypid = 'app.movement_type'::regtype ORDER BY e.enumsortorder`,
      ),
    );
    expect(rows.length).toBe(14);
    expect(rows.map((r) => r.label)).toEqual(
      expect.arrayContaining(['revaluation', 'reversal', 'production_output', 'delivery', 'customer_return', 'supplier_return']),
    );
  });
});

describe('template roles from template_role_permissions (0019)', () => {
  // Counts: 13 / 14 at Task 1; each later task adds its own template rows (0024: partners.view and
  // partners.edit on office and admin; 0025: purchases.draft on office, the four purchases codes
  // on admin; 0028: the three sales codes on office and admin). 0036: admin = every catalogue code;
  // office is legacy (kept by companies from before 0036, frozen at 23 codes).
  it('a seeded company: 15 roles (0771 comptable_lecture); office = TEMPLATE_ROLES.office (13 + 10), admin = every code but the 5 cost codes (0037), owner 0 rows', async () => {
    const roles = await t.asAdmin((q) =>
      q<{ n: number }>('SELECT count(*)::int AS n FROM company_roles WHERE company_id = $1', [A.companyId]),
    );
    expect(roles[0]!.n).toBe(15);
    const codes = async (role: Role): Promise<string[]> =>
      (
        await t.asAdmin((q) =>
          q<{ c: string }>('SELECT permission_code AS c FROM role_permissions WHERE company_id = $1 AND role_id = $2', [
            A.companyId,
            A.roleIds[role],
          ]),
        )
      ).map((r) => r.c);
    const office = await codes('office');
    expect(sorted(office)).toEqual(sorted(TEMPLATE_ROLES.office));
    expect(office.length).toBe(13 + 10);
    const costCodes = ['audit.view', 'costs.edit', 'costs.view', 'stock.correct', 'stock_value.view', 'ledger.view', 'ledger.post_manual', 'ledger.setup', 'periods.close'];
    // 0098: connectors.link is in no template (owner only by default).
    expect(sorted(await codes('admin'))).toEqual(sorted(PERMISSION_CODES.filter((c) => !costCodes.includes(c) && c !== 'connectors.link')));
    // 45 from 0039 (users.manage, in the admin template); 44 from 0041 (devices.manage removed);
    // 45 from 0045 (chatter.post); 48 from 0064 (drive.view, drive.upload, drive.manage); 51 from 0066
    // (tasks.manage, timesheets.log, timesheets.approve); 55 from 0079 (sites.view, sites.view_all,
    // sites.manage, site_requests.draft); 57 from 0080 (attendance.draft, attendance.approve);
    // 60 from 0068 (tenders.view, tenders.manage, tenders.submit); 61 from 0089 (pricelists.manage); 62 from 0098 (connectors.link, no template);
    // 65 from 0115 (inbox.submit, inbox.view, inbox.process); 68 from 0130 (contracts.view, contracts.manage, contracts.post); 72 from 0145 (crm.view, crm.view_all, crm.manage, crm.configure);
    // 73 from 0165 (credit.manage); 74 from 0166 (sales.own); 75 from 0195 (data.import, admin template); 79 from 0230 (ledger.view, ledger.post_manual, ledger.setup, periods.close; none in admin).
    // sage-task-3 adds three bank permissions to the admin template: 82.
    expect(PERMISSION_CODES.length).toBe(82);
    expect((await codes('admin')).length).toBe(82 - 9 - 1);
    expect(await codes('owner')).toEqual([]);
    for (const role of ROLES.filter((r) => r !== 'owner')) {
      expect([role, sorted(await codes(role))]).toEqual([role, sorted(TEMPLATE_ROLES[role])]);
    }
  });

  it('the table holds, per template key, exactly TEMPLATE_ROLES (owner excluded)', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ template_key: string; permission_code: string }>('SELECT template_key, permission_code FROM template_role_permissions'),
    );
    const keys = sorted([...new Set(rows.map((r) => r.template_key))]);
    expect(keys).toEqual(sorted(ROLES.filter((r) => r !== 'owner')));
    for (const role of ROLES.filter((r) => r !== 'owner')) {
      const held = rows.filter((r) => r.template_key === role).map((r) => r.permission_code);
      expect([role, sorted(held)]).toEqual([role, sorted(TEMPLATE_ROLES[role])]);
    }
  });

  it("A's owner cannot read it (no grant to app_user)", async () => {
    await expect(t.asUser(ctx('owner'), (q) => q('SELECT * FROM template_role_permissions'))).rejects.toThrow(/permission denied/);
  });
});

describe('app.today()', () => {
  it('equals today in Africa/Casablanca; a worker can call it', async () => {
    const rows = await t.asUser(ctx('worker'), (q) =>
      q<{ ok: boolean; d: string }>(
        `SELECT app.today() = (now() AT TIME ZONE 'Africa/Casablanca')::date AS ok, app.today()::text AS d`,
      ),
    );
    expect(rows[0]!.ok).toBe(true);
    expect(rows[0]!.d).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('is STABLE', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ v: string }>(`SELECT p.provolatile::text AS v FROM pg_proc p WHERE p.oid = 'app.today()'::regprocedure`),
    );
    expect(rows[0]!.v).toBe('s');
  });
});
