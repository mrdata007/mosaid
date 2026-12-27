// 0037: the admin template no longer sees stock value or profit by default [Ali 2026-11-17].
// The CEO ticks those codes on the admin role if he wants them.
//   Removed from admin: costs.view, costs.edit, stock_value.view and every code whose `requires`
//   chain reaches costs.view or stock_value.view (audit.view, stock.correct).
//   Template rows (template_role_permissions) follow. Existing companies: an admin role that still
//   holds EXACTLY the 0036 admin set (untouched) loses those codes; an admin role the CEO edited is
//   left alone. Owner and finance unchanged.
import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPglite, type Db } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { PERMISSION_CODES, PERMISSIONS, TEMPLATE_ROLES } from '../src/permissions.js';
import { seedChair, seedCompany, seedPartners, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';
import { seedEstimateFixture } from './fixtures/estimate.js';

const sorted = (xs: readonly string[]): string[] => [...xs].sort();

/** Every code whose requires chain (transitively) reaches one of `roots`, roots included. */
function reaching(roots: readonly string[]): string[] {
  const byCode = new Map(PERMISSIONS.map((p) => [p.code, p.requires]));
  const reaches = (code: string, seen: Set<string> = new Set()): boolean => {
    if (roots.includes(code)) return true;
    if (seen.has(code)) return false;
    seen.add(code);
    return (byCode.get(code) ?? []).some((r) => reaches(r, seen));
  };
  return PERMISSION_CODES.filter((c) => reaches(c));
}

const REMOVED = ['audit.view', 'costs.edit', 'costs.view', 'stock.correct', 'stock_value.view'];
// 0230: the ledger codes require costs.view / stock_value.view, so admin does not get them either.
const LEDGER = ['ledger.post_manual', 'ledger.setup', 'ledger.view', 'periods.close'];
// Codes added by migrations after 0037: absent from a database migrated only up to 0037.
const ADDED_AFTER_0037 = ['users.manage', 'chatter.post', 'drive.view', 'drive.upload', 'drive.manage', 'sites.view', 'sites.view_all', 'sites.manage', 'site_requests.draft', 'tasks.manage', 'timesheets.log', 'timesheets.approve', 'attendance.draft', 'attendance.approve', 'tenders.view', 'tenders.manage', 'tenders.submit', 'pricelists.manage', 'connectors.link', 'inbox.submit', 'inbox.view', 'inbox.process', 'crm.view', 'crm.view_all', 'crm.manage', 'crm.configure', 'contracts.view', 'contracts.manage', 'contracts.post', 'credit.manage', 'sales.own', 'data.import', ...LEDGER];
// sage-task-3
ADDED_AFTER_0037.push('bank.view', 'bank.import', 'bank.reconcile');
const PAYROLL = ['payroll.view', 'payroll.prepare', 'payroll.check', 'payroll.post', 'payroll.pay', 'payroll.declare'];
ADDED_AFTER_0037.push(...PAYROLL);
ADDED_AFTER_0037.push('cheques.prepare', 'cheques.issue'); // 0991
ADDED_AFTER_0037.push('cash_forecast.manage'); // 1190
ADDED_AFTER_0037.push('inbox.manage'); // 1221 (W5-5c)
ADDED_AFTER_0037.push('portal.manage'); // 1250
ADDED_AFTER_0037.push('collection.view', 'collection.send'); // 1200
ADDED_AFTER_0037.push('payments.propose'); // 1300
const CALC = ['calc.use', 'calc.price', 'calc.templates'];
ADDED_AFTER_0037.push(...CALC); // 1400 (owner only by default)
ADDED_AFTER_0037.push('team_chat.use', 'team_chat.monitor'); // 1628
// Codes removed after 0037 (0041: devices.manage), still in a database migrated only up to 0037.
// Only used with the full catalogue and the admin template, which both held them.
const REMOVED_AFTER_0037 = ['devices.manage'];
const at0037 = (codes: readonly string[]): string[] =>
  sorted([...codes.filter((c) => !ADDED_AFTER_0037.includes(c)), ...REMOVED_AFTER_0037]);

describe('admin template (src/permissions.ts)', () => {
  it('excludes the cost, ledger, connector and payroll codes from the admin template', () => {
    // 1400 (Fable B3): calc.price requires stock_value.view, so it and calc.templates reach it
    expect(sorted(reaching(['costs.view', 'stock_value.view']))).toEqual(sorted([...REMOVED, ...LEDGER, 'calc.price', 'calc.templates']));
    // 0098: connectors.link is in no template (owner only by default).
    // 1400: the Calculateur codes are owner only by default (in no template).
    const excluded = [...REMOVED, ...LEDGER, 'connectors.link', ...PAYROLL, ...CALC, 'team_chat.monitor']; // 1628: owner only by default
    expect(sorted(TEMPLATE_ROLES.admin)).toEqual(sorted(PERMISSION_CODES.filter((c) => !excluded.includes(c))));
    expect(TEMPLATE_ROLES.admin.length).toBe(PERMISSION_CODES.length - excluded.length);
  });

  it('owner and finance unchanged: owner every code, finance keeps costs.view', () => {
    expect(sorted(TEMPLATE_ROLES.owner)).toEqual(sorted(PERMISSION_CODES));
    expect(TEMPLATE_ROLES.finance).toContain('costs.view');
    // 0230: finance gains stock_value.view with ledger.view (QA decision: the bilan shows it anyway).
    expect(TEMPLATE_ROLES.finance).toContain('stock_value.view');
  });
});

describe('admin of a seeded company cannot read costs, stock value or profit', () => {
  let t: TestDb;
  let co: SeededCompany;
  let quote: string;
  let project: string;
  const as = (role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });

  beforeAll(async () => {
    t = await createTestDb();
    co = await seedCompany(t, 'Atelier Admin');
    const fx = await seedEstimateFixture(t, co.companyId);
    await seedChair(t, co.companyId, fx.catalog, fx.product);
    const p = await seedPartners(t, co);
    quote = (
      await t.asUser(as('owner'), (q) =>
        q<{ v: string }>('SELECT app.create_quote_from_estimate($1, $2, 1, 2000, 2000)::text AS v', [p.customer, fx.product]),
      )
    )[0]!.v;
    project = (
      await t.asUser(as('owner'), (q) => q<{ v: string }>(`SELECT app.create_project('Cuisine', 'test/c.jpg')::text AS v`))
    )[0]!.v;
  });

  afterAll(async () => {
    await t.db.close();
  });

  const count = async (role: Role, sql: string): Promise<number> =>
    (await t.asUser(as(role), (q) => q(sql))).length;

  it('has_permission: admin false on the 5 removed codes; finance keeps costs.view; owner keeps all', async () => {
    for (const code of REMOVED) {
      const a = await t.asUser(as('admin'), (q) => q<{ v: boolean }>('SELECT app.has_permission($1) AS v', [code]));
      expect([code, a[0]!.v]).toEqual([code, false]);
      const o = await t.asUser(as('owner'), (q) => q<{ v: boolean }>('SELECT app.has_permission($1) AS v', [code]));
      expect([code, o[0]!.v]).toEqual([code, true]);
    }
    const f = await t.asUser(as('finance'), (q) => q<{ v: boolean }>(`SELECT app.has_permission('costs.view') AS v`));
    expect(f[0]!.v).toBe(true);
  });

  it('item_costs and item_cmup: owner sees rows, admin 0 rows', async () => {
    expect(await count('owner', 'SELECT 1 FROM item_costs')).toBeGreaterThan(0);
    expect(await count('owner', 'SELECT 1 FROM item_cmup')).toBeGreaterThan(0);
    expect(await count('admin', 'SELECT 1 FROM item_costs')).toBe(0);
    expect(await count('admin', 'SELECT 1 FROM item_cmup')).toBe(0);
  });

  it('stock_movement_values: admin sees receipt / opening values only (purchase prices), never issue values', async () => {
    const owner = await t.asUser(as('owner'), (q) =>
      q<{ id: string }>('SELECT v.id::text FROM stock_movement_values v'),
    );
    const buys = await t.asAdmin((q) =>
      q<{ id: string }>(
        `SELECT id::text FROM stock_movements WHERE company_id = $1 AND movement_type IN ('receipt', 'opening')`,
        [co.companyId],
      ),
    );
    const admin = await t.asUser(as('admin'), (q) => q<{ id: string }>('SELECT v.id::text FROM stock_movement_values v'));
    expect(owner.length).toBeGreaterThan(buys.length);
    expect(sorted(admin.map((r) => r.id))).toEqual(sorted(buys.map((r) => r.id)));
  });

  it('project_actuals and quote_margin: owner reads them, admin -> forbidden_role', async () => {
    await expect(t.asUser(as('owner'), (q) => q('SELECT * FROM app.project_actuals($1)', [project]))).resolves.toBeDefined();
    await expect(t.asUser(as('owner'), (q) => q('SELECT * FROM app.quote_margin($1)', [quote]))).resolves.toBeDefined();
    await expect(t.asUser(as('admin'), (q) => q('SELECT * FROM app.project_actuals($1)', [project]))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(as('admin'), (q) => q('SELECT * FROM app.quote_margin($1)', [quote]))).rejects.toThrow('forbidden_role');
  });

  it('audit_log: owner sees rows, admin 0 rows', async () => {
    expect(await count('owner', 'SELECT 1 FROM audit_log')).toBeGreaterThan(0);
    expect(await count('admin', 'SELECT 1 FROM audit_log')).toBe(0);
  });
});

describe('upgrade of a database at 0036', () => {
  let db: Db;
  let dir: string;
  const role: Record<string, string> = {};
  const before: Record<string, string[]> = {};
  let fullAdminSet: string[];

  const codesOf = async (roleId: string): Promise<string[]> =>
    sorted((await db.query<{ c: string }>('SELECT permission_code AS c FROM role_permissions WHERE role_id = $1', [roleId])).map((r) => r.c));
  const one = async (sql: string, params: unknown[] = []): Promise<string> => (await db.query<{ id: string }>(sql, params))[0]!.id;
  const roleOf = (company: string, key: string): Promise<string> =>
    one('SELECT id::text AS id FROM company_roles WHERE company_id = $1 AND template_key = $2', [company, key]);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'db-0037-'));
    for (const f of readdirSync(MIGRATIONS_DIR)) if (/^\d{4}_.*\.sql$/.test(f) && f < '0037') copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
    db = await openPglite();
    await migrate(db, dir);
    fullAdminSet = sorted(
      (await db.query<{ c: string }>(`SELECT permission_code AS c FROM template_role_permissions WHERE template_key = 'admin'`)).map((r) => r.c),
    );
    // untouched: admin = the 0036 template. edited: the CEO took wages.edit off (costs codes kept).
    // narrowed: the CEO took costs.edit off only (costs.view, stock_value.view, audit.view kept).
    for (const k of ['untouched', 'edited', 'narrowed']) {
      const c = await one(`INSERT INTO companies (name) VALUES ($1) RETURNING id::text AS id`, [k]);
      await db.query('SELECT app.create_template_roles($1)', [c]);
      role[k] = await roleOf(c, 'admin');
      role[`${k}.finance`] = await roleOf(c, 'finance');
      role[`${k}.owner`] = await roleOf(c, 'owner');
    }
    await db.query(`DELETE FROM role_permissions WHERE role_id = $1 AND permission_code = 'wages.edit'`, [role.edited]);
    await db.query(`DELETE FROM role_permissions WHERE role_id = $1 AND permission_code = 'costs.edit'`, [role.narrowed]);
    for (const k of Object.keys(role)) before[k] = await codesOf(role[k]!);
    copyFileSync(join(MIGRATIONS_DIR, '0037_admin_without_costs.sql'), join(dir, '0037_admin_without_costs.sql'));
    expect(await migrate(db, dir)).toEqual(['0037']);
  });

  afterAll(async () => {
    await db.close();
  });

  it('before 0037 the admin template was every code (the set the upgrade compares against)', async () => {
    expect(fullAdminSet).toEqual(at0037(PERMISSION_CODES));
    expect(before.untouched).toEqual(fullAdminSet);
  });

  it('template rows: admin = TEMPLATE_ROLES.admin; finance unchanged', async () => {
    const rows = async (k: string): Promise<string[]> =>
      sorted((await db.query<{ c: string }>('SELECT permission_code AS c FROM template_role_permissions WHERE template_key = $1', [k])).map((r) => r.c));
    expect(await rows('admin')).toEqual(at0037(TEMPLATE_ROLES.admin));
    expect(await rows('finance')).toEqual(sorted(TEMPLATE_ROLES.finance.filter((c) => !ADDED_AFTER_0037.includes(c) && c !== 'stock_value.view')));
  });

  it('an untouched admin role loses the 5 codes and equals the new template', async () => {
    expect(await codesOf(role.untouched!)).toEqual(at0037(TEMPLATE_ROLES.admin));
    expect(before.untouched!.filter((c) => !at0037(TEMPLATE_ROLES.admin).includes(c))).toEqual(REMOVED);
  });

  it('a CEO-edited admin role keeps its edits (costs codes included)', async () => {
    expect(await codesOf(role.edited!)).toEqual(before.edited);
    expect(before.edited).toContain('costs.view');
    expect(before.edited).not.toContain('wages.edit');
    expect(await codesOf(role.narrowed!)).toEqual(before.narrowed);
    expect(before.narrowed).toContain('stock_value.view');
  });

  it('finance and owner roles unchanged (owner has no rows)', async () => {
    for (const k of ['untouched', 'edited', 'narrowed']) {
      expect([k, await codesOf(role[`${k}.finance`]!)]).toEqual([k, before[`${k}.finance`]]);
      expect([k, await codesOf(role[`${k}.owner`]!)]).toEqual([k, []]);
    }
  });

  it('a company created after 0037 gets the new admin template', async () => {
    const c = await one(`INSERT INTO companies (name) VALUES ('Après 0037') RETURNING id::text AS id`);
    await db.query('SELECT app.create_template_roles($1)', [c]);
    expect(await codesOf(await roleOf(c, 'admin'))).toEqual(at0037(TEMPLATE_ROLES.admin));
  });
});
