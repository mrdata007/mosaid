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
  // office is legacy (kept by companies from before 0036; 23 codes + 2 W5-3 collection codes in 1200,
  // + portal.manage in 1250, + cash_forecast.manage in 1190 -> 27 codes).
  it('seeds 15 roles with legacy office, no owner rows and every admin code except the 5 cost, 4 ledger, connector-link and 6 payroll codes', async () => {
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
    // 1300: + payments.propose (every template holding payments.record).
    expect(office.length).toBe(13 + 12 + 1 + 1 + 1 + 1); // 1628: + team_chat.use
    const payrollCodes = PERMISSION_CODES.filter((code) => code.startsWith('payroll.'));
    expect(payrollCodes).toHaveLength(6);
    const excluded = new Set([
      'audit.view', 'costs.edit', 'costs.view', 'stock.correct', 'stock_value.view',
      'ledger.view', 'ledger.post_manual', 'ledger.setup', 'periods.close', 'connectors.link',
      ...payrollCodes,
      // 1400: the Calculateur codes, owner only by default
      'calc.use', 'calc.price', 'calc.templates',
      // 1628: reading other people's messages, owner only by default
      'team_chat.monitor',
    ]);
    const admin = sorted(await codes('admin'));
    expect(admin).toEqual(sorted(PERMISSION_CODES.filter((code) => !excluded.has(code))));
    // 45 from 0039 (users.manage, in the admin template); 44 from 0041 (devices.manage removed);
    // 45 from 0045 (chatter.post); 48 from 0064 (drive.view, drive.upload, drive.manage); 51 from 0066
    // (tasks.manage, timesheets.log, timesheets.approve); 55 from 0079 (sites.view, sites.view_all,
    // sites.manage, site_requests.draft); 57 from 0080 (attendance.draft, attendance.approve);
    // 60 from 0068 (tenders.view, tenders.manage, tenders.submit); 61 from 0089 (pricelists.manage); 62 from 0098 (connectors.link, no template);
    // 65 from 0115 (inbox.submit, inbox.view, inbox.process); 68 from 0130 (contracts.view, contracts.manage, contracts.post); 72 from 0145 (crm.view, crm.view_all, crm.manage, crm.configure);
    // 73 from 0165 (credit.manage); 74 from 0166 (sales.own); 75 from 0195 (data.import, admin template); 79 from 0230 (ledger.view, ledger.post_manual, ledger.setup, periods.close; none in admin).
    // sage-task-3 brought the catalogue to 82. The six 0950 payroll rights are opt-in
    // for admin. Migration 0991 adds two rights to the supplier-payment templates.
    // Migration 1250 (W5-7) adds portal.manage to admin & office templates (+1).
    // Migration 1200 adds two debt-collection reminder rights (collection.view, collection.send).
    // Migration 1190 adds cash_forecast.manage (1 right).
    // Migration 1221 (W5-5c) adds inbox.manage (template: admin; owner has all) (+1).
    // Migration 1300 adds payments.propose (connector-safe draft code; templates holding payments.record) (+1).
    // Migration 1400 adds the three Calculateur de devis codes (calc.use, calc.price, calc.templates; no template) (+3).
    // Migration 1628 adds the two Messages codes (team_chat.use in the office templates, team_chat.monitor in none) (+2).
    expect(PERMISSION_CODES).toHaveLength(82 + payrollCodes.length + 2 + 2 + 1 + 1 + 1 + 1 + 3 + 2);
    expect(admin).toHaveLength(PERMISSION_CODES.length - excluded.size);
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
