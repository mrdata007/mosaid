// Plan 2b Task 2: every check reads permissions, never a fixed role. Meta-tests over the live
// catalogue (pg_proc, pg_policy, views, column grants) so a check forgotten now, or written with a
// role name by a later plan, fails here.
//
// SENSITIVE_COLUMNS: LATER PLANS MUST ADD EVERY NEW COST, WAGE OR PRICE COLUMN that app_user must
// not read directly (it is read only through a security_barrier view or a SECURITY DEFINER function
// that checks a permission).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSION_CODES } from '../src/permissions.js';
import { seedCatalog, seedCompany, type Role, type SeededCatalog, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

export const SENSITIVE_COLUMNS: readonly (readonly [table: string, column: string])[] = [
  ['employees', 'hourly_cost_centimes'],
  ['step_events', 'hourly_cost_centimes'],
  ['stock_movements', 'value_centimes'],
  ['projects', 'sale_price_centimes'],
  ['companies', 'overhead_bp'],
  // 0016 VAT
  ['stock_movements', 'vat_centimes'],
  ['projects', 'sale_vat_centimes'],
  ['companies', 'cost_basis'],
  // Plan 3 (0028): a quote made from the estimate keeps the cost and the margin asked; read through
  // app.quote_margin (costs.view).
  ['quotes', 'estimate_cost_centimes'],
  ['quotes', 'margin_bp'],
  // 0080: day rate of a worker; read through employee_day_rates / the month list (wages.view).
  ['employees', 'day_rate_centimes'],
  // Projets (0066): the hourly cost copied on a timesheet line; read through app.timesheet_line_cost
  // and app.project_actuals (costs.view).
  ['timesheet_lines', 'hourly_cost_centimes'],
  // Marchés publics (0068): the owner's cost of a bid line; read through app.tender_line_costs and
  // app.tender_totals (costs.view).
  ['tender_price_lines', 'estimated_cost_centimes'],
  // 1627: read through app.marche_folder_products (costs.view).
  ['marche_products', 'unit_cost_centimes'],
  // sage-task-1
  ['worker_proposal_ids', 'id_number'],
  ['bank_accounts', 'rib_enc'],
  // sage-task-3
  ['bank_statement_lines', 'label'],
  // Payroll C2 (0952-0954): pay amounts, family facts and the sealed RIB (payroll definer functions only).
  ['payroll_settings', 'cimr_employee_bp'],
  ['employee_pay_terms', 'base_monthly_centimes'],
  ['employee_pay_terms', 'day_rate_centimes'],
  ['employee_pay_terms', 'hourly_rate_centimes'],
  ['employee_pay_facts', 'dependents'],
  ['employee_pay_facts', 'address'],
  ['employee_pay_facts', 'rib_enc'],
  ['employee_pay_facts', 'rib_last4'],
  // Payroll C4 (0956): a run's typed input, engine inputs and preview (payroll definer functions only).
  ['pay_runs', 'params_snapshot'],
  ['pay_run_employees', 'typed'],
  ['pay_run_employees', 'inputs'],
  ['pay_run_employees', 'result'],
  // 1401 Calculateur de devis (D9): costs, rates, margins and prices; no app_user privilege on any calc table, read only
  // through the app.calc_* definer functions that check calc.price and refuse every AI channel.
  ['calc_estimates', 'rate_bp'],
  ['calc_estimates', 'target_ht_centimes'],
  ['calc_estimates', 'cost_centimes'],
  ['calc_estimates', 'price_centimes'],
  ['calc_sections', 'rate_bp'],
  ['calc_sections', 'unit_cost_centimes'],
  ['calc_sections', 'cost_centimes'],
  ['calc_sections', 'unit_price_centimes'],
  ['calc_sections', 'price_centimes'],
  ['calc_lines', 'unit_cost_centimes'],
  ['calc_lines', 'percent_bp'],
  ['calc_lines', 'rate_bp'],
  ['calc_lines', 'cost_centimes'],
  ['calc_lines', 'price_centimes'],
  ['calc_library_rows', 'unit_cost_centimes'],
  // 1419 supplier price lists: the unit price of a row (definer functions with calc.price only)
  ['calc_price_list_rows', 'unit_cost_centimes'],
  ['calc_rates', 'amount_centimes'],
  ['calc_quote_line_map', 'cost_centimes'],
];

// Global tables: no company term in their policies (permissions = read-only catalogue; users is
// filtered through memberships of the current company).
// tender_notices / notice_import_runs (0135): the public tender notices shared by every company (no company
// column by design); read policy tenders.view of the caller's company. tender_notice_lots (0213): their
// lots, same rule.
// demo_requests (0190): public-site requests, no company, one policy TO app_owner for its definer
// functions, no app_user / app_auth privilege.
// site_posts (1459): public blog posts, no company, no personal data; one policy TO app_owner for its definer
// functions, no app_user / app_auth privilege (same shape as demo_requests).
// 0260 / 0951: national legal parameters and their dated sign-offs have no company key.
// Only app_owner has a policy on the sign-offs. The definer functions control access.
const GLOBAL_POLICY_TABLES = new Set([
  'permissions', 'users', 'tender_notices', 'tender_notice_lots', 'notice_import_runs', 'demo_requests', 'site_posts',
  'legal_parameters', 'legal_parameter_signoffs',
]);

let t: TestDb;
let A: SeededCompany;
let cA: SeededCatalog;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  await seedCompany(t, 'Atelier B');
  cA = await seedCatalog(t, A.companyId);
  // One opening, one receipt, one issue: the admin may see the first two values only.
  const owner = ctx('owner');
  const post = (type: string, qty: string, value: number | null) =>
    t.asUser(owner, (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, $3::app.movement_type, $4::numeric, $5::bigint, 'test', NULL)`, [
        cA.wood,
        cA.warehouse,
        type,
        qty,
        value,
      ]),
    );
  await post('opening', '10', 100000);
  await post('receipt', '10', 120000);
  await post('issue_production', '4', null);
});

afterAll(async () => {
  await t.db.close();
});

function ctx(role: Role): UserCtx {
  return { userId: A.userIds[role], companyId: A.companyId };
}

const LITERAL = /(?:has|require)_permission\('([^']+)'(?:::text)?\)/g;

function literals(texts: readonly string[]): string[] {
  const out = new Set<string>();
  for (const s of texts) for (const m of s.matchAll(LITERAL)) out.add(m[1]!);
  return [...out].sort();
}

interface PolicyRow {
  tbl: string;
  pol: string;
  cmd: string;
  using: string | null;
  check: string | null;
}

async function policies(): Promise<PolicyRow[]> {
  return t.asAdmin((q) =>
    q<PolicyRow>(`
      SELECT c.relname AS tbl, p.polname AS pol, p.polcmd::text AS cmd,
             pg_get_expr(p.polqual, p.polrelid) AS using,
             pg_get_expr(p.polwithcheck, p.polrelid) AS check
        FROM pg_policy p
        JOIN pg_class c ON c.oid = p.polrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
       ORDER BY 1, 2`),
  );
}

describe('the fixed role enum is gone', () => {
  it('no app function body calls require_role or current_role(', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ sig: string }>(`
        SELECT p.oid::regprocedure::text AS sig
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'app'
           AND (position('require_role' IN p.prosrc) > 0 OR position('current_role(' IN p.prosrc) > 0)`),
    );
    expect(rows).toEqual([]);
  });

  it('app.current_role(), app.require_role, type app.member_role and memberships.role do not exist', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ cr: string | null; ty: string | null; col: number; rr: number }>(`
        SELECT to_regprocedure('app.current_role()')::text AS cr,
               to_regtype('app.member_role')::text AS ty,
               (SELECT count(*)::int FROM pg_attribute
                 WHERE attrelid = 'public.memberships'::regclass AND attname = 'role' AND NOT attisdropped) AS col,
               (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname = 'app' AND p.proname = 'require_role') AS rr`),
    );
    expect(rows[0]).toEqual({ cr: null, ty: null, col: 0, rr: 0 });
  });

  it('memberships.role_id is NOT NULL', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ notnull: boolean }>(
        `SELECT attnotnull AS notnull FROM pg_attribute WHERE attrelid = 'public.memberships'::regclass AND attname = 'role_id'`,
      ),
    );
    expect(rows[0]?.notnull).toBe(true);
  });
});

describe('permission literals', () => {
  it('every literal in function bodies, policies and views is a catalogue code', async () => {
    const bodies = await t.asAdmin((q) =>
      q<{ src: string }>(
        `SELECT p.prosrc AS src FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'app'`,
      ),
    );
    const views = await t.asAdmin((q) =>
      q<{ def: string }>(`
        SELECT pg_get_viewdef(c.oid) AS def
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind = 'v'`),
    );
    const pols = await policies();
    const texts = [
      ...bodies.map((r) => r.src),
      ...views.map((r) => r.def),
      ...pols.flatMap((p) => [p.using ?? '', p.check ?? '']),
    ];
    const found = literals(texts);
    // Sanity: the scan finds the switch (the business functions, policies and views use permissions).
    expect(found.length).toBeGreaterThanOrEqual(15);
    const catalogue = new Set(PERMISSION_CODES);
    expect(found.filter((c) => !catalogue.has(c))).toEqual([]);
  });

  it('the literal regex finds codes in the form the catalogue prints them', () => {
    expect(literals([`(SELECT app.has_permission('costs.view'::text) AS has_permission)`, `app.require_permission('x.y')`])).toEqual([
      'costs.view',
      'x.y',
    ]);
  });
});

describe('policies', () => {
  it('every policy on a company table keeps the company term', async () => {
    const bad = (await policies())
      .filter((p) => !GLOBAL_POLICY_TABLES.has(p.tbl))
      .filter((p) => !`${p.using ?? ''} ${p.check ?? ''}`.includes('app.current_company_id()'))
      .map((p) => p.pol);
    expect(bad).toEqual([]);
  });

  it('a permission or owner check in a policy is wrapped in (SELECT ...) so it runs once per query', async () => {
    const bad: string[] = [];
    for (const p of await policies()) {
      for (const expr of [p.using, p.check]) {
        if (!expr) continue;
        const calls = expr.match(/app\.(?:has_permission|is_owner)\(/g) ?? [];
        const wrapped = expr.match(/\(\s*SELECT app\.(?:has_permission|is_owner)\(/g) ?? [];
        if (calls.length !== wrapped.length) bad.push(p.pol);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe('sensitive columns', () => {
  it('app_user has no SELECT on any column in SENSITIVE_COLUMNS', async () => {
    for (const [table, column] of SENSITIVE_COLUMNS) {
      const rows = await t.asAdmin((q) =>
        q<{ ok: boolean }>(`SELECT has_column_privilege('app_user', $1, $2, 'SELECT') AS ok`, [`public.${table}`, column]),
      );
      expect([table, column, rows[0]?.ok]).toEqual([table, column, false]);
    }
  });

  async function auditedTablesWithoutRules(q: TestDb['db']['query']): Promise<string[]> {
    const rows = await q<{ table_name: string }>(`
      SELECT DISTINCT c.relname::text AS table_name
        FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_proc p ON p.oid = t.tgfoid
       WHERE n.nspname = 'public' AND NOT t.tgisinternal
         AND c.relname::text = ANY($1::text[])
         AND (t.tgname IN ('audit_row', 'audit_masked')
              OR p.oid IN ('app.audit_row()'::regprocedure, 'app.audit_row_masked()'::regprocedure))
         AND NOT EXISTS (SELECT 1 FROM public.audit_read_rules r WHERE r.table_name = c.relname::text)
       ORDER BY 1`, [[...new Set(SENSITIVE_COLUMNS.map(([table]) => table))]]);
    return rows.map((row) => row.table_name);
  }

  it('every audited table in SENSITIVE_COLUMNS has an audit read rule', async () => {
    const missing = await t.asAdmin(auditedTablesWithoutRules);
    expect(missing).toEqual([]);
  });

  it('detects a missing audit read rule for the existing masked CIN trigger', async () => {
    const rollback = new Error('rollback test-only rule removal');
    await expect(t.asAdmin(async (q) => {
      await q(`DELETE FROM public.audit_read_rules WHERE table_name = 'worker_proposal_ids'`);
      expect(await auditedTablesWithoutRules(q)).toEqual(['worker_proposal_ids']);
      throw rollback;
    })).rejects.toBe(rollback);
  });

  it('every other *_centimes column app_user can select sits on a table whose SELECT policy checks a permission', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ tbl: string; col: string; guarded: boolean }>(`
        SELECT c.relname AS tbl, a.attname AS col,
               EXISTS (SELECT 1 FROM pg_policy p
                        WHERE p.polrelid = c.oid AND p.polcmd IN ('r', '*')
                          AND pg_get_expr(p.polqual, p.polrelid) LIKE '%has_permission(%') AS guarded
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
         WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
           AND a.attname LIKE '%\\_centimes'
           AND has_column_privilege('app_user', c.oid, a.attnum, 'SELECT')
         ORDER BY 1, 2`),
    );
    expect(rows.filter((r) => !r.guarded)).toEqual([]);
    // run_step_totals (0021): frozen labour per run, SELECT policy costs.view.
    // Plan 3: purchase_order_lines, receipt_lines (0025), supplier_invoice_lines, supplier_invoices
    // (0026) — SELECT policy purchases.view. quotes, quote_lines, sales_orders, sales_order_lines
    // (0028), invoices, invoice_lines (0029) — SELECT policy sales.view. cash_movements,
    // bank_balance_entries (0032) — SELECT policy cash.view. payments, payment_allocations (0033) —
    // payments.view ('in' rows) / supplier_payments.view ('out' rows). expenses (0034) —
    // expenses.view. item_sale_prices (0061) — sale_prices.view. tenders, tender_lots,
    // tender_price_lines, guarantees (0068) — tenders.view. price_list_rules,
    // customer_item_prices (0089) — sale_prices.view. tender_notices (0135) — tenders.view.
    // tender_reco_profiles (0180: size range, caution ceiling), tender_reco_alerts (0182: size range), tender_history_entries (0181: amounts) — tenders.view.
    // ledger_entries, ledger_lines, ledger_settings (0230), ledger_vat_withholdings (0235) — ledger.view.
    // ledger_opening_vat, ledger_vat_settings_history, vat_returns (0241) — ledger.view.
    // opportunities (0145, expected revenue) — crm.view (+ own cards unless crm.view_all).
    // customers.credit_limit_centimes (0165) — partners.view (a setting on the customer card; the exposure
    // figures are payments.view, read through app.customer_exposure). bank_deposits, bank_deposit_lines (0167) — payments.view.
    // stock_count_line_costs (0740: the unit cost a first-count line opens at) — costs.view.
    // collection_reminders, collection_reminder_invoices (1201: debt collection reminder log) — collection.view.
    // customer_payment_proposals (1300: payments proposed by Mosaid IA, nothing in the books) — payments.view.
    // customer_refunds, customer_refund_lines (1601: money given back to a customer) — payments.view.
    expect([...new Set(rows.map((r) => r.tbl))].sort()).toEqual([
      'bank_balance_entries',
      'bank_deposit_lines',
      'bank_deposits',
      'cash_movements',
      'collection_reminder_invoices',
      'collection_reminders',
      'contract_amendments',
      'contract_price_lines',
      'contracts',
      'cost_basis_switch_lines',
      'cost_basis_switch_project_adjustments',
      'cost_basis_switches',
      'customer_item_prices',
      'customer_payment_proposals',
      'customer_refund_lines',
      'customer_refunds',
      'customers',
      'decompte_adjustments',
      'decomptes',
      'expenses',
      'guarantees',
      'import_job_rows',
      'invoice_holdbacks',
      'invoice_lines',
      'invoices',
      'item_catalog_costs',
      'item_costs',
      'item_sale_prices',
      'ledger_entries',
      'ledger_lines',
      'ledger_od_drafts', // ledger.view and ledger.post_manual
      'ledger_opening_vat',
      'ledger_settings',
      'ledger_source_line_postings',
      'ledger_vat_settings_history',
      'ledger_vat_withholdings',
      'opportunities',
      'payment_allocations',
      'payments',
      'price_list_rules',
      'project_budget_lines',
      'project_budgets',
      'purchase_order_lines',
      'quote_lines',
      'quotes',
      'receipt_lines',
      'run_step_totals',
      'sales_order_lines',
      'sales_orders',
      'stock_count_line_costs',
      'supplier_invoice_lines',
      'supplier_invoices',
      'tender_history_entries',
      'tender_lots',
      'tender_notice_lots',
      'tender_notices',
      'tender_price_lines',
      'tender_reco_alerts',
      'tender_reco_profiles',
      'tenders',
      'vat_returns',
    ]);
  });
});

// 0036: the purchase-prices-without-stock-value template is achats. 0037: admin is too (no stock value).
describe('purchase prices without stock value (achats template)', () => {
  const values = async (role: Role): Promise<number[]> =>
    (
      await t.asUser(ctx(role), (q) =>
        q<{ v: string }>('SELECT value_centimes::text AS v FROM stock_movement_values ORDER BY value_centimes'),
      )
    ).map((r) => Number(r.v));

  it("A's achats and admin see receipt and opening values only; owner sees all; office none", async () => {
    expect(await values('achats')).toEqual([100000, 120000]);
    expect(await values('admin')).toEqual([100000, 120000]);
    expect(await values('owner')).toEqual([-44000, 100000, 120000]);
    expect(await values('office')).toEqual([]);
  });

  it("item_last_purchase_price(WOOD): achats and admin -> the price; office -> forbidden_role", async () => {
    const lpp = (role: Role) =>
      t.asUser(ctx(role), (q) => q<{ p: string }>('SELECT app.item_last_purchase_price($1)::text AS p', [cA.wood]));
    expect(Number((await lpp('achats'))[0]!.p)).toBe(12000);
    expect(Number((await lpp('admin'))[0]!.p)).toBe(12000);
    await expect(lpp('office')).rejects.toThrow('forbidden_role');
  });
});
