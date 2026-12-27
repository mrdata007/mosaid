// Meta-test: guards isolation for every table that exists now AND every table added later.
// A new table in `public` without company_id, RLS, a policy, or app_owner as owner fails here.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';

// Tables allowed to have no company_id. `users` is global (one person, several companies) but
// still has RLS; `schema_migrations` is bookkeeping and app_user has no grant on it.
// `permissions` is the global, read-only permission catalogue (Plan 2b): no tenant data, RLS on,
// SELECT only for app_user, no write grant.
// `template_role_permissions` (Plan 3) is global setup data: what each template role holds when a
// company is created; RLS on, no policy, no grant to app_user.
// `invoice_mention_rules` (Plan 3, 0029) is the global, provisional list of required invoice
// mentions [Verify]; RLS on, no policy, no grant (read through app.invoice_missing_mentions).
// chatter_tracked_fields (0045): global read-only reference, no company, no app_user privilege.
// tender_notices / notice_import_runs (0135): the public tender notices, one shared list for every
// company (no company column by design, plan §6.10): RLS on, read policy tenders.view, written only by
// the importer's role through definer functions; no app_user grant on the runs. tender_notice_lots (0213):
// the lots of those notices, same rule (read policy tenders.view, written only by the importer's function).
// demo_requests (0190): requests from the public site, people with no company yet; RLS forced,
// owner policy only, no app_user / app_auth privilege (written and read by definer functions).
// site_posts (1459): the public blog posts, no company and no personal data; same shape (owner policy only, definer functions only).
const ALLOWLIST = new Set(['users', 'schema_migrations', 'permissions', 'template_role_permissions', 'invoice_mention_rules', 'chatter_tracked_fields',
  'tender_notices', 'tender_notice_lots', 'notice_import_runs', 'moratory_rates', 'demo_requests', 'site_posts',
  'cgnc_accounts', 'ledger_extra_accounts', 'ledger_rule_defaults', 'cgnc_report_lines']);
// cgnc_report_lines (0240): bilan / CPC layout, same rule as cgnc_accounts.
// ledger_rule_defaults (0232): default account of each rule key, same rule.
// cgnc_accounts / ledger_extra_accounts (0231): the official chart and the 4 technical accounts, global reference data
// copied into each company's ledger_accounts; RLS on, no policy, no grant to app_user.
// moratory_rates (0134): the national quarterly late-payment rate; RLS on, read by any signed-in
// member, no app_user write (admin CLI only).
// Schema staff (0205, Mosaid staff accounts / sessions / journal): not in `public`, so not listed
// here; db/test/staff-core.test.ts checks every staff table (owner app_owner, RLS enabled + forced,
// one policy TO app_owner, no privilege for PUBLIC / app_user / app_auth / app_staff).
// sage-task-1: global legal figures, RLS on, read through definer functions.
ALLOWLIST.add('legal_parameters');
// C1: immutable evidence against one dated global parameter, written only through the admin command.
ALLOWLIST.add('legal_parameter_signoffs');
// sage-task-1: global audit rules, RLS on, read through the policy's definer function.
ALLOWLIST.add('audit_read_rules');
// plans: global pricing tiers catalog, RLS on, read-only for app_user.
ALLOWLIST.add('plan_tiers');
// Ledger L2 ACH-03/04: global account routing reference, no app_user privileges.
ALLOWLIST.add('ledger_supplier_discount_accounts');
// Tender agent V1 (0696): the shared notice reader's tables (no company column by design, like tender_notices; RLS
// on, NO policy: no app role reads them, only the definer functions of notice_reader.* and the 0697 ops).
for (const name of ['tender_notice_ai', 'ai_platform_switch', 'ai_platform_budget', 'ai_platform_usage']) ALLOWLIST.add(name);
// Finance agent V1 (0706): global rule/section permission matrix (no company column; RLS on, no policy, no app_user grant).
ALLOWLIST.add('finance_rule_permissions');
// Payroll C11 (1110): the DGI commune list of the salary declaration (Annexe 2, DTS v5.1), global reference data; RLS on,
// no policy, no grant (read through app.payroll_dts_communes, payroll guard).
ALLOWLIST.add('dts_communes');
// W5-5b (1222): global FR + AR keyword list for the RH inbox gatekeeper (no company column; RLS on, no app_user write grant).
ALLOWLIST.add('inbox_hr_terms');
// W4-7b (1185-1186): global read-only reference catalogs for BAM 5/G/97 + LCN rejection reasons and CGNC non-supplier
// cheque categories; RLS on, no policy, no app_user grant (read through app.* definer functions).
ALLOWLIST.add('instrument_rejection_reasons');
ALLOWLIST.add('cheque_non_supplier_categories');
// 1130: the published CGU / privacy / AI data / guidelines texts, global and immutable; RLS on, no policy, no grant
// (read through app.terms_pending / terms_text / terms_overview, written only by app.admin_publish_terms).
ALLOWLIST.add('terms_documents');
// W5-4a (1210): global Moroccan public procurement legal safe bands (Décret 2-22-431 art. 43-44), immutable platform
// reference data; RLS on, no policy, no app_user grant (read through app.bid_price_band / app.bid_price_help).
ALLOWLIST.add('tender_legal_bands');
// 1407 Calculateur de devis « Repère Mosaid »: anonymised aggregates only (no company by design: key, unit, period,
// median / p25 / p75, n_companies >= 5); RLS on, no policy, no app_user privilege (read through app.calc_market_refs).
ALLOWLIST.add('calc_market_refs');
// 1408 « Base de prix Mosaid »: shipped seed rows and the provider switches (no company by design); RLS on, no policy, no
// app_user privilege (read through app.calc_price_base, calc.price).
ALLOWLIST.add('calc_price_base_rows');
ALLOWLIST.add('calc_price_base_switches');

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

interface TableInfo {
  name: string;
  owner: string;
  rls: boolean;
  has_company_id: boolean;
  policies: number;
  non_app_user_policies: number;
}

async function publicTables(): Promise<TableInfo[]> {
  return t.asAdmin((q) =>
    q<TableInfo>(`
      SELECT c.relname AS name,
             pg_get_userbyid(c.relowner) AS owner,
             c.relrowsecurity AS rls,
             EXISTS (SELECT 1 FROM pg_attribute a
                     WHERE a.attrelid = c.oid AND a.attname = 'company_id' AND NOT a.attisdropped) AS has_company_id,
             (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
             (SELECT count(*)::int FROM pg_policy p
               WHERE p.polrelid = c.oid
                 AND p.polroles IS DISTINCT FROM ARRAY[(SELECT oid FROM pg_roles WHERE rolname = 'app_user')]::oid[]
             ) AS non_app_user_policies
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      ORDER BY c.relname`),
  );
}

describe('RLS meta', () => {
  it('the tenancy tables exist (sanity: the meta-test is looking at something)', async () => {
    const names = (await publicTables()).map((r) => r.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'companies',
        'users',
        'memberships',
        'enrolled_devices',
        'units',
        'items',
        'item_unit_conversions',
        'locations',
        'batches',
        'stock_movements',
        'stock_transfers',
        'stock_transfer_lines',
        'stock_levels',
        'item_costs',
        'employees',
        'products',
        'product_steps',
        'production_runs',
        'step_events',
        'ai_proposals',
        'material_usages',
        'projects',
        'project_budgets',
        'project_budget_lines',
        'audit_log',
        'permissions',
        'company_roles',
        'role_permissions',
      ]),
    );
  });

  it('every non-allowlisted table has company_id (or is companies), RLS on, a policy, owner app_owner', async () => {
    const problems: string[] = [];
    for (const tb of await publicTables()) {
      if (ALLOWLIST.has(tb.name)) continue;
      if (!tb.has_company_id && tb.name !== 'companies') problems.push(`${tb.name}: no company_id`);
      if (!tb.rls) problems.push(`${tb.name}: RLS not enabled`);
      if (tb.policies < 1) problems.push(`${tb.name}: no policy`);
      if (tb.owner !== 'app_owner') problems.push(`${tb.name}: owner is ${tb.owner}`);
    }
    expect(problems).toEqual([]);
  });

  it('users (allowlisted, global) still has RLS, a policy and owner app_owner', async () => {
    const users = (await publicTables()).find((r) => r.name === 'users');
    expect(users).toMatchObject({ rls: true, owner: 'app_owner' });
    expect(users?.policies).toBeGreaterThan(0);
  });

  // 0045 chatter tables: RLS FORCED, app_user has no privilege, the policy is for the owner (the
  // definer functions); web-login / chatter tests probe that app_user cannot touch them.
  // company_file_keys (0064): the wrapped Drive keys, same rule (definer functions only).
  // worker_proposal_ids (0105): the CIN typed on the site, same rule.
  const OWNER_POLICY = new Set(['record_notes', 'activity_types', 'record_activities', 'record_followers', 'client_events', 'company_file_keys', 'worker_proposal_ids', 'demo_requests', 'site_posts']);
  // sage-task-1: bank accounts use forced RLS and definer-only access.
  OWNER_POLICY.add('bank_accounts');
  OWNER_POLICY.add('legal_parameter_signoffs');
  for (const name of ['contact_directory', 'contact_classifications', 'crm_teams']) OWNER_POLICY.add(name);
  // Payroll C2 (0952-0954): pay data, forced RLS, definer functions behind app._payroll_guard only.
  for (const name of ['payroll_settings', 'pay_rubrics', 'employee_pay_terms', 'employee_pay_facts']) OWNER_POLICY.add(name);
  // Payroll C4 (0956): pay runs, same rules.
  for (const name of ['pay_runs', 'pay_run_employees']) OWNER_POLICY.add(name);
  // 0991: cheque books and drafts also use forced RLS with definer-only reads and writes.
  for (const name of ['instrument_books', 'instrument_leaves', 'issued_instruments', 'issued_instrument_allocations',
    'issued_instrument_bank_links', 'instrument_layouts', 'printer_profiles', 'print_jobs']) {
    OWNER_POLICY.add(name);
  }
  // 1485: follow-up states of received cheques / LCN (endorsement link, protest, bounced-then-settled link), same rules: forced
  // RLS, owner policy only, written by the definer functions only, rows immutable.
  for (const name of ['received_instrument_endorsements', 'received_instrument_protests', 'bounced_settlements', 'received_instrument_endorsement_returns']) OWNER_POLICY.add(name);
  // Payroll C6 (0959): payslips and their lines, same rules.
  for (const name of ['payslips', 'payslip_lines']) OWNER_POLICY.add(name);
  // Payroll C7 (0976): the payslip mentions frozen at the first print, same rules.
  OWNER_POLICY.add('payslip_mentions');
  // Payroll C8 (1000-1003): advances, recoveries, pay run payments, transfer batches, same rules.
  for (const name of ['salary_advances', 'salary_advance_recoveries', 'pay_run_payments', 'payroll_transfer_batches']) {
    OWNER_POLICY.add(name);
  }
  // 1171 (P1-12): the voids of exported transfer files, same rules.
  OWNER_POLICY.add('payroll_transfer_batch_voids');
  // W4-4 (1030): occasional payees and payments, same rules.
  for (const name of ['occasional_payees', 'occasional_payments']) OWNER_POLICY.add(name);
  // 1120: CNSS préétablis, their lines and the declarations handed out, same rules.
  for (const name of ['cnss_preetablis', 'cnss_preetabli_lines', 'pay_declarations']) OWNER_POLICY.add(name);
  // Payroll C11 (1110): the declarant, the employees' declaration identity, the IR payments and the export trace, same rules.
  for (const name of ['payroll_dts_declarants', 'employee_pay_identities', 'payroll_ir_remittances', 'payroll_dts_exports']) OWNER_POLICY.add(name);
  // 1177: the opening year to date of a mid-year start, same rules.
  OWNER_POLICY.add('payroll_opening_ytd');
  // sage-task-3
  OWNER_POLICY.add('bank_statements');
  OWNER_POLICY.add('bank_statement_lines');
  OWNER_POLICY.add('bank_matches');
  // Onboarding phase B: company metadata is scoped to its definer functions under forced RLS.
  OWNER_POLICY.add('company_onboarding_metadata');
  // 1605: the company's letterhead picture, forced RLS, definer functions only.
  OWNER_POLICY.add('company_letterheads');
  // 0329: the Art. 193 flag saved per money write, definer functions only.
  OWNER_POLICY.add('cgi_write_warnings');
  // W5-2 (1190): recurring cash forecast items, forced RLS, definer functions behind AI wall.
  OWNER_POLICY.add('cash_recurring_items');
  // 1086: owner transfer requests, forced RLS and definer functions only.
  OWNER_POLICY.add('owner_transfers');
  // 1320 (PIN reduction): the PIN-free day totals and the ONCE grants, forced RLS, written only by the gates (definer).
  OWNER_POLICY.add('pin_free_totals');
  OWNER_POLICY.add('pin_grants');
  // 1483 (bank letters): the suppliers' RIBs and the ordre de virement / demande de chéquier letters (their lines carry
  // beneficiary RIBs and amounts), their prints and the payment-to-letter links: forced RLS, one policy TO app_owner,
  // no app_user privilege, definer functions only (the permission is checked there and again in the policy).
  for (const name of ['supplier_bank_details', 'bank_letters', 'bank_letter_prints', 'bank_letter_payments']) OWNER_POLICY.add(name);
  // 1628 (Messages): private chats and the log of who monitored them; definer functions only.
  for (const name of ['team_chats', 'team_chat_members', 'team_chat_messages', 'team_chat_files', 'team_chat_monitor_log', 'team_chat_push', 'record_note_tells']) OWNER_POLICY.add(name);
  // 1562. Only the scoped project and Drive functions may access these rows.
  const workspaceTables = ['drive_workspace_actions', 'project_collaborators'];
  for (const name of workspaceTables) OWNER_POLICY.add(name);

  it('forces company isolation on 1562 tables for the definer and grants no direct application access', async () => {
    const tables = await t.asAdmin(q => q(`
      SELECT c.relname AS name, c.relowner::regrole::text AS owner, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
             p.polroles = ARRAY['app_owner'::regrole::oid] AS owner_policy, p.polcmd AS command,
             pg_get_expr(p.polqual, c.oid) LIKE '%current_company_id()%' AS scoped_read,
             pg_get_expr(p.polwithcheck, c.oid) LIKE '%current_company_id()%' AS scoped_write,
             has_any_column_privilege('app_user', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES') AS app_columns,
             has_any_column_privilege('app_auth', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES') AS auth_columns
        FROM pg_class c JOIN pg_policy p ON p.polrelid = c.oid
       WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])
       ORDER BY c.relname`, [workspaceTables]));
    expect(tables).toEqual(workspaceTables.map(name => ({
      name, owner: 'app_owner', rls: true, forced: true, owner_policy: true, command: '*',
      scoped_read: true, scoped_write: true, app_columns: false, auth_columns: false,
    })));
  });

  it('every policy is written TO app_user only (chatter tables: TO app_owner, no app_user privilege)', async () => {
    const bad = (await publicTables()).filter((r) => r.non_app_user_policies > 0 && !OWNER_POLICY.has(r.name)).map((r) => r.name);
    expect(bad).toEqual([]);
  });

  it('capture_results (1579): RLS enabled, company policy, owner app_owner, NO app_user / app_auth grant', async () => {
    const rows = await t.asAdmin((q) => q(`
      SELECT c.relname AS name, c.relowner::regrole::text AS owner, c.relrowsecurity AS rls,
             (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
             has_any_column_privilege('app_user', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES') AS app_columns,
             has_any_column_privilege('app_auth', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES') AS auth_columns
        FROM pg_class c
       WHERE c.oid = 'public.capture_results'::regclass`));
    expect(rows).toEqual([{ name: 'capture_results', owner: 'app_owner', rls: true, policies: 1, app_columns: false, auth_columns: false }]);
  });

  it('keeps the dated attendance rates private and forces the company policy on their owner', async () => {
    const table = await t.asAdmin((q) => q(`
      SELECT c.relname AS name, c.relowner::regrole::text AS owner, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
             p.polroles = ARRAY['app_owner'::regrole::oid] AS owner_policy,
             has_any_column_privilege('app_user', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES') AS app_columns,
             has_any_column_privilege('app_auth', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES') AS auth_columns,
             has_column_privilege('app_user', 'public.run_step_totals', 'daily_labour', 'SELECT') AS dated_snapshot
        FROM pg_class c JOIN pg_policy p ON p.polrelid = c.oid
       WHERE c.oid IN ('app.project_attendance_pay_rates'::regclass, 'app.project_attendance_card_rates'::regclass)
       ORDER BY c.relname`));
    expect(table).toEqual(['project_attendance_card_rates', 'project_attendance_pay_rates'].map((name) => ({
      name, owner: 'app_owner', rls: true, forced: true, owner_policy: true,
      app_columns: false, auth_columns: false, dated_snapshot: false,
    })));
  });

  it('keeps recovery evidence private with tenant-scoped internal reads', async () => {
    const rows = await t.asAdmin(q => q(`
      SELECT c.relname AS name, c.relrowsecurity AS rls,
             has_any_column_privilege('app_user',c.oid,'SELECT,INSERT,UPDATE,REFERENCES') AS app_access,
             has_any_column_privilege('app_auth',c.oid,'SELECT,INSERT,UPDATE,REFERENCES') AS auth_access,
             has_table_privilege('app_owner',c.oid,'SELECT') AS runtime_read,
             p.polroles = ARRAY['app_owner'::regrole::oid] AS runtime_policy
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        LEFT JOIN pg_policy p ON p.polrelid=c.oid
       WHERE n.nspname='numbering_register' AND c.relkind='r' ORDER BY c.relname`));
    expect(rows).toEqual(['contract_floors','document_floors','last_export','ledger_numbers','physical_numbers','recovery_audit','retired_test_companies','writer']
      .map(name => {
        const evidence = !['last_export','recovery_audit','retired_test_companies','writer'].includes(name);
        return { name, rls: true, app_access: false, auth_access: false, runtime_read: evidence,
          runtime_policy: evidence ? true : null };
      }));
  });

  it('keeps the attendance card history writers private with fixed search paths', async () => {
    const names = [
      '_record_attendance_card_rate',
      'tg_project_attendance_card_rate',
      'tg_project_attendance_card_rate_direct',
    ];
    const functions = await t.asAdmin((q) => q(`
      SELECT p.proname AS name, p.proowner::regrole::text AS owner,
             p.proconfig AS settings, has_function_privilege('app_user', p.oid, 'EXECUTE') AS app_exec,
             EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                      WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_exec
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'app' AND p.proname = ANY($1::text[])
       ORDER BY p.proname`, [names]));
    expect(functions).toEqual(names.map((name) => ({
      name, owner: 'app_owner', settings: ['search_path=app, public, pg_temp'], app_exec: false, public_exec: false,
    })));
  });

  // A view runs as its owner (app_owner, which bypasses RLS) unless security_invoker = true.
  // Such a view must filter the company itself, so its text must call app.current_company_id().
  it('every view in app / public is security_invoker = true or references app.current_company_id()', async () => {
    const views = await t.asAdmin(async (q) => {
      // Empty search_path: pg_get_viewdef then writes every function with its schema.
      await q(`SET LOCAL search_path = ''`);
      return q<{ name: string; invoker: boolean; def: string }>(`
        SELECT n.nspname || '.' || c.relname AS name,
               coalesce(c.reloptions @> ARRAY['security_invoker=true'], false) AS invoker,
               pg_get_viewdef(c.oid) AS def
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname IN ('app', 'public') AND c.relkind IN ('v', 'm')
         ORDER BY 1`);
    });
    expect(views.map((v) => v.name)).toEqual(
      expect.arrayContaining(['public.employee_costs', 'public.item_cmup', 'public.project_sale_prices', 'public.stock_movement_values']),
    );
    const bad = views.filter((v) => !v.invoker && !/\bapp\.current_company_id\(\)/.test(v.def)).map((v) => v.name);
    expect(bad).toEqual([]);
  });

  it('the view guard catches a view that neither runs as invoker nor filters the company', async () => {
    const def = await t.asAdmin(async (q) => {
      await q(`CREATE VIEW public.zz_leaky AS SELECT id FROM public.companies`);
      await q(`SET LOCAL search_path = ''`);
      const rows = await q<{ invoker: boolean; def: string }>(
        `SELECT coalesce(c.reloptions @> ARRAY['security_invoker=true'], false) AS invoker, pg_get_viewdef(c.oid) AS def
           FROM pg_class c WHERE c.oid = 'public.zz_leaky'::regclass`,
      );
      await q('DROP VIEW public.zz_leaky');
      return rows[0]!;
    });
    expect(def.invoker).toBe(false);
    expect(/\bapp\.current_company_id\(\)/.test(def.def)).toBe(false);
  });

  it('app_user: no BYPASSRLS, owns no table, no DELETE or TRUNCATE on any table, nothing on schema_migrations', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ bypass: boolean; owned: number; deletable: string[] | null; migrations: boolean }>(`
        SELECT (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'app_user') AS bypass,
               (SELECT count(*)::int FROM pg_class WHERE relowner = (SELECT oid FROM pg_roles WHERE rolname = 'app_user')) AS owned,
               (SELECT array_agg(n.nspname || '.' || c.relname)
                  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
                   AND n.nspname NOT IN ('pg_catalog', 'information_schema')
                   AND (has_table_privilege('app_user', c.oid, 'DELETE') OR has_table_privilege('app_user', c.oid, 'TRUNCATE'))
               ) AS deletable,
               has_table_privilege('app_user', 'public.schema_migrations', 'SELECT,INSERT,UPDATE') AS migrations`),
    );
    expect(rows[0]).toEqual({ bypass: false, owned: 0, deletable: null, migrations: false });
  });
});
