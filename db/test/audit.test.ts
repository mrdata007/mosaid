// Task 9: audit trail. One audit_log row per insert / update / delete on the audited tables,
// written only by the trigger app.audit_row(); append-only for everyone; owner-only reading
// [Ali 2026-11-17: audit log owner only — overrides the plan's owner/office/checker].
//
// AUDITED_TABLES: EVERY LATER PLAN THAT ADDS A FINANCIAL, PAYROLL OR TENDER TABLE (spec 7) MUST ADD
// IT HERE and attach the trigger. A table with a *_centimes column that is in neither list fails.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedProduction, type SeededCatalog, type SeededCompany, type SeededProduction } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

export const AUDITED_TABLES = [
  // Payroll C2 (0952-0954): pay amounts, family facts and the RIB are masked (app.audit_row_masked); rubrics plain.
  'payroll_settings',
  'pay_rubrics',
  'employee_pay_terms',
  'employee_pay_facts',
  // Payroll C4 (0956): runs and their rows; every pay figure, typed input and snapshot masked.
  'pay_runs',
  'pay_run_employees',
  // Payroll C6 (0959): payslips and their lines, every pay figure masked.
  'payslips',
  'payslip_lines',
  // Payroll C7 (0976): the mentions frozen at the first print (CIN, CNSS number, payment date masked).
  'payslip_mentions',
  // W4-4 (1030): occasional payees (CIN, address, RIB masked) and payments (every amount and the service masked).
  'occasional_payees',
  'occasional_payments',
  // Payroll C8 (1000-1003): advances, recoveries, run payments and transfer batches (masked).
  'salary_advances',
  'salary_advance_recoveries',
  'pay_run_payments',
  'payroll_transfer_batches',
  // 1171 (P1-12): the owner's voids of exported transfer files (reason masked).
  'payroll_transfer_batch_voids',
  // 1120: CNSS préétablis (A03 masked), their lines (number and line masked), the declarations handed out (sha256 masked).
  'cnss_preetablis',
  'cnss_preetabli_lines',
  'pay_declarations',
  // Payroll C11 (1110): the declarant (owner id masked), the declaration identity (names, IF, PPR masked) and the IR
  // payments (amounts masked).
  'payroll_dts_declarants',
  'employee_pay_identities',
  'payroll_ir_remittances',
  // 1177: the opening year to date of a mid-year start (amounts and note masked)
  'payroll_opening_ytd',
  // 1483 (bank letters): supplier RIBs (rib masked), the letters (content and debit-RIB fingerprint masked; number, kind,
  // who and when kept), each print and the payment-to-letter link.
  'supplier_bank_details',
  'bank_letters',
  'bank_letter_prints',
  'bank_letter_payments',
  // Ledger (0230): the chart, journals, years, months and company switches (entries / lines are NOT_AUDITED).
  'ledger_accounts',
  'ledger_journals',
  'fiscal_years',
  'fiscal_periods',
  'ledger_settings',
  'ledger_account_rules',
  'ledger_item_natures',
  'ledger_document_options',
  'ledger_line_accounts',
  'ledger_vat_withholdings',
  'ledger_opening_vat',
  'ledger_vat_settings_history',
  'vat_returns',
  'ledger_activations',
  // CRM (0145): cards carry an expected revenue.
  'opportunities',
  'contact_directory',
  'contact_classifications',
  'crm_teams',
  'companies',
  'memberships',
  'owner_transfers',
  'enrolled_devices',
  'document_counters',
  'employees',
  'stock_movements',
  'stock_transfers',
  'stock_transfer_lines',
  'stock_counts',
  'stock_count_lines',
  'stock_count_line_costs',
  'supplier_returns',
  'supplier_return_lines',
  'material_usages',
  'production_runs',
  'projects',
  'project_budgets',
  'project_budget_lines',
  'company_roles',
  'role_permissions',
  // Plan 3 (0024)
  'company_legal_details',
  'vat_rates',
  'customers',
  'suppliers',
  'text_checks',
  // Plan 3 (0025)
  'purchase_orders',
  'purchase_order_lines',
  'receipts',
  'receipt_lines',
  // Plan 3 (0026)
  'supplier_invoices',
  'supplier_invoice_lines',
  // Plan 3 (0028)
  'quotes',
  'quote_lines',
  'sales_orders',
  'sales_order_lines',
  'delivery_notes',
  'delivery_note_lines',
  // Plan 3 (0029)
  'invoices',
  'invoice_lines',
  'document_date_guards',
  // Plan 3 (0032)
  'cash_registers',
  'cash_movements',
  'bank_balance_entries',
  // W5-2 (1190): recurring fixed cash forecast items
  'cash_recurring_items',
  // Plan 3 (0033)
  'payments',
  'payment_allocations',
  // Plan 3 (0034)
  'expense_categories',
  'expenses',
  // V6 (0061)
  'item_sale_prices',
  'item_catalog_costs',
  'item_default_sale_vat',
  // 0077: items, on a change of invoice_policy only (no insert, no other item edit is logged)
  'items',
  // 0079: the site (who, where), its lots (planned amounts) and its members (who may see the site)
  'chantiers',
  'project_lots',
  'chantier_members',
  // 0080
  'attendance_sheets',
  'attendance_days',
  'worker_proposals',
  // Projets (0066): tasks (chatter tracking) and timesheet lines (labour cost of a job)
  'project_tasks',
  'timesheet_lines',
  // 1562
  'project_collaborators',
  'drive_workspace_actions',
  // Marchés publics (0068): the bid (header, lots, papers list, price lines with the owner's cost),
  // cautions and qualification rows
  'tenders',
  'tender_lots',
  'tender_requirements',
  'tender_price_lines',
  'guarantees',
  'company_qualifications',
  // Wholesale (0088 / 0089): packagings (factor, label) and barcodes; price lists, their rules,
  // customer prices, discount limits (money: what a line may be sold at)
  'item_unit_conversions',
  'item_barcodes',
  'price_lists',
  'price_list_rules',
  'customer_item_prices',
  'discount_limits',
  // 0167: bank deposit slips and their lines (money: which cheques / LCN went to the bank, the total)
  'bank_deposits',
  'bank_deposit_lines',
  // Wholesale G4 (0166): delivery zones, the reps' customer scope
  'delivery_zones',
  'rep_scopes',
  // 0101: the keeping periods of personal photos and the bin (who changed them, when)
  'company_drive_retention',
  // 0110: voice consents (legal evidence: every agree / withdraw)
  'voice_consents',
  // 1130: acceptances of the CGU / privacy / AI data / guidelines texts (legal evidence; IP hash and device masked)
  'terms_acceptances',
  // 0115 inbox_items: audited by its own masked trigger since 0116 (app.tg_inbox_audit: note and
  // read fields never in clear), so not in this app.audit_row list (db/test/inbox-bin.test.ts).
  // 0097: sectors and AI switches (every change), AI corrections (deletes only)
  'company_sectors',
  // 1370: the owner's chosen industry (every change)
  'company_industries',
  'ai_doc_switches',
  // 0140: the company's monthly AI budget (set by us).
  'ai_budgets',
  // 0180 (Marchés recommendations): the search profile (caution ceiling, size), its words, the marks on notices
  'tender_reco_profiles',
  'tender_reco_terms',
  'tender_notice_marks',
  // 0697 (tender agent V1): the company's reports on an AI tag (reason codes only)
  'tender_notice_ai_reports',
  // 0181: old results typed or pasted (amounts, result)
  'tender_history_entries',
  // 0182: saved searches (per person; tender_reco_visits is not audited: a visit cursor, no money)
  'tender_reco_alerts',
  // Automatic e-mails (0202): the company's switches and each person's own digests.
  'mail_settings',
  'mail_member_prefs',
  'ai_corrections',
  // 0168: bon de retour (every write: draft, lines, post, cancel)
  'delivery_returns',
  'delivery_return_lines',
  // Marchés contracts and décomptes (0130-0134): every table (money, deadlines, the buyer's figures)
  'contract_term_sets',
  'contracts',
  'contract_price_lines',
  'service_orders',
  'contract_amendments',
  'contract_receptions',
  'attachements',
  'attachement_lines',
  'decomptes',
  'decompte_lines',
  'decompte_adjustments',
  'invoice_holdbacks',
  'payment_clocks',
  'payment_clock_suspensions',
  // sage-task-1
  'bank_accounts',
  'instrument_books',
  'instrument_leaves',
  'instrument_layouts',
  'printer_profiles',
  'print_jobs',
  'issued_instruments',
  'issued_instrument_allocations',
  'issued_instrument_bank_links',
  // 1485: endorsement link, protest (cost) and bounced-then-settled link of received cheques / LCN (immutable rows)
  'received_instrument_endorsements',
  'received_instrument_protests',
  'bounced_settlements',
  'received_instrument_endorsement_returns',
  // plans
  'company_ai_doc_packs',
  'company_plan_tier_events',
  // sage-task-3
  'bank_statements', 'bank_statement_lines',
  'bank_matches',
  // 0728 (W3-A5, GA-01 phase 2): TTC -> HT switch record (lines and open-project adjustments are immutable child rows)
  'cost_basis_switches',
  // 1221 (W5-5c): per-company public upload links (create, rotate, revoke)
  'inbox_upload_links',
  // 1310: Mosaid IA proposals (transfer / partner / filing) and who decided them
  'ai_drafts',
  'ledger_od_drafts',
  // 1535: the agent's pending actions (each human decision; input and preview masked)
  'agent_pending_actions',
  // 1300: proposed customer payments (Mosaid IA draft; confirm / reject)
  'customer_payment_proposals',
  // 1601: money given back to a customer (record, cancel) and the payments it was taken from
  // 1627
  'marche_folders',
  'marche_products',
  'marche_invoice_links',
  'customer_refunds',
  'customer_refund_lines',
  // 1251, 1254 (W5-7 customer portal): invited contacts and shared Drive documents
  'portal_contacts',
  'portal_shared_documents',
  // W5-3 (1200-1201): debt collection settings, pauses, reminders and per-invoice snapshots
  'collection_settings',
  'collection_pauses',
  'collection_reminders',
  'collection_reminder_invoices',
  // 1401 Calculateur de devis: the pricing fields and state of a calculation, the rate card, company library rows and
  // templates (shipped rows are repository data), settings, quote links.
  'calc_estimates',
  'calc_rates',
  'calc_library_rows',
  'calc_templates',
  'calc_settings',
  'calc_quote_links',
] as const;

// Tables with money columns that are deliberately NOT audited, and why.
const NOT_AUDITED: Record<string, string> = {
  finance_own_rules: 'audited by its own trigger, like the other finance agent tables (0706, 1639: app.tg_finance_audit); proved in finance-own-rules.test.ts',
  calc_sections: 'the working document of a calculation (1401): every write bumps the audited calc_estimates revision; amounts are recomputed from the lines',
  calc_lines: 'the working document of a calculation (1401): every write bumps the audited calc_estimates revision; the frozen version is the reference',
  calc_price_list_rows: 'a supplier price list is a dated snapshot imported by file (1419): each import is an audited-by-job import_jobs record and each row claims an import_refs key; a re-import changes a row in place (version + 1), never deletes it',
  calc_price_base_rows: 'shipped seed rows of the Base de prix Mosaid (1408/1409), no company, versioned in the repository; never written at run time',
  calc_quote_line_map: 'derived (1403): rewritten from the calculation each time its quote is written; the quote and the calculation are audited',
  pin_free_totals: 'a running counter per person, family and day written only by the PIN gates (1320); the money ops it counts are audited',
  cost_basis_switch_lines: 'append-only immutable justification rows written once by the audited cost_basis_switches row (0728)',
  cost_basis_switch_project_adjustments: 'append-only immutable open-project adjustments written once by the audited cost_basis_switches row (0728)',
  import_job_rows: 'temporary staging, expires with the source cells; posted customer invoices and supplier bills have their own audit records',
  ledger_entries: 'append-only; the source document is audited',
  ledger_lines: 'append-only; the source document is audited',
  ledger_source_events: 'append-only; the source document is audited',
  ledger_pay_run_events: 'append-only (0959): the aggregated ledger lines of a pay run; the run (pay_runs) and its payslips are audited',
  ledger_occasional_payment_events: 'append-only (1031): the ledger lines of an occasional payment by rule key; the payment (occasional_payments) is audited',
  ledger_payroll_settlement_events: 'append-only (1000): the ledger lines of pay run payments and salary advances; pay_run_payments and salary_advances are audited',
  ledger_source_line_postings: 'append-only (0315); each source line\'s posting, the source document is audited',
  item_costs: 'derived running totals; every change is a stock_movements row, which is audited',
  step_events: 'already an append-only log (no update, no delete)',
  run_step_totals: 'written once at close; the close is an audited production_runs row',
  tender_notices:
    'public notices (no company data), written by the importer role only: once, then at most one refresh that fills what was empty (0218); each night is a notice_import_runs row',
  tender_notice_lots: 'the lots of those public notices (no company data), written once by the importer role and never updated (0213, 0218)',
};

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
});

afterAll(async () => {
  await t.db.close();
});

type RoleName = keyof SeededCompany['userIds'];
function ctx(company: SeededCompany, role: RoleName, withDevice = false): UserCtx {
  return {
    userId: company.userIds[role],
    companyId: company.companyId,
    ...(withDevice ? { deviceId: company.deviceId } : {}),
  };
}

interface AuditRow {
  id: string;
  company_id: string;
  table_name: string;
  row_id: string;
  action: string;
  old_row: Record<string, unknown> | null;
  new_row: Record<string, unknown> | null;
  user_id: string | null;
  device_id: string | null;
}

/** Audit rows as A's owner sees them (owner-only reading), newest last. */
async function auditRows(tableName: string, rowId?: string): Promise<AuditRow[]> {
  return t.asUser(ctx(A, 'owner'), (q) =>
    q<AuditRow>(
      `SELECT id::text, company_id::text, table_name, row_id, action, old_row, new_row, user_id::text, device_id::text
         FROM audit_log WHERE table_name = $1 AND ($2::text IS NULL OR row_id = $2) ORDER BY id`,
      [tableName, rowId ?? null],
    ),
  );
}

describe('audit trail', () => {
  it("A's office accepts a project -> projects / update, status draft -> accepted, user = office, company = A", async () => {
    const office = ctx(A, 'office');
    const prj = (await t.asUser(office, (q) => q<{ id: string }>(`SELECT app.create_project('Cuisine', 'test/c.jpg')::text AS id`)))[0]!
      .id;
    await t.asUser(office, (q) => q('SELECT app.accept_project($1, 500000)', [prj]));

    const rows = await auditRows('projects', prj);
    expect(rows.map((r) => r.action)).toEqual(['insert', 'update']);
    const upd = rows[1]!;
    expect(upd.old_row?.status).toBe('draft');
    expect(upd.new_row?.status).toBe('accepted');
    expect(upd).toMatchObject({ user_id: A.userIds.office, company_id: A.companyId, device_id: null });
    // The budget created and frozen by acceptance is audited too.
    expect((await auditRows('project_budgets', prj)).map((r) => r.action)).toEqual(['insert']);
  });

  it('records a wage-only update with private employee fields masked in both snapshots', async () => {
    const before = (await auditRows('employees', prod.e1)).length;
    await t.asUser(ctx(A, 'owner'), (q) => q('SELECT app.set_employee_hourly_cost($1, 9000)', [prod.e1]));
    const rows = await auditRows('employees', prod.e1);
    expect(rows.length).toBe(before + 1);
    const last = rows[rows.length - 1]!;
    expect(last).toMatchObject({ action: 'update', user_id: A.userIds.owner });
    const masked = { id_number: '[masqué]', hourly_cost_centimes: '[masqué]', day_rate_centimes: '[masqué]' };
    expect(last.old_row).toMatchObject(masked);
    expect(last.new_row).toMatchObject(masked);
  });

  it('a confirmed material usage -> material_usages (update) and stock_movements (insert), device_id filled', async () => {
    const office = ctx(A, 'office', true);
    const worker = ctx(A, 'worker', true);
    await t.asUser(office, (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 100000, 'test', NULL)`, [cat.wood, cat.warehouse]),
    );
    const run = (await t.asUser(office, (q) => q<{ id: string }>('SELECT app.create_production_run($1, 1)::text AS id', [prod.product])))[0]!
      .id;
    const usage = (
      await t.asUser(worker, (q) =>
        q<{ id: string }>(`SELECT app.propose_material_usage($1, $2, $3, $4, 3, 'used', 'tap_count', $5)::text AS id`, [
          crypto.randomUUID(),
          run,
          cat.wood,
          cat.piece,
          prod.e1,
        ]),
      )
    )[0]!.id;
    await t.asUser(office, (q) => q('SELECT app.confirm_material_usage($1)', [usage]));

    const usageRows = await auditRows('material_usages', usage);
    expect(usageRows.map((r) => r.action)).toEqual(['insert', 'update']);
    expect(usageRows[0]).toMatchObject({ user_id: A.userIds.worker, device_id: A.deviceId });
    expect(usageRows[1]).toMatchObject({ user_id: A.userIds.office, device_id: A.deviceId });
    expect(usageRows[1]!.old_row?.status).toBe('proposed');
    expect(usageRows[1]!.new_row?.status).toBe('confirmed');

    const moveId = usageRows[1]!.new_row?.stock_movement_id as string;
    const moveRows = await auditRows('stock_movements', moveId);
    expect(moveRows.length).toBe(1);
    expect(moveRows[0]).toMatchObject({ action: 'insert', user_id: A.userIds.office, device_id: A.deviceId, company_id: A.companyId });
    expect(moveRows[0]!.new_row?.value_centimes).toBe(-30000);
  });

  it('an update that sets the same values -> no new row', async () => {
    const before = (await auditRows('employees', prod.e1)).length;
    await t.asUser(ctx(A, 'owner'), (q) => q('SELECT app.set_employee_hourly_cost($1, 9000)', [prod.e1]));
    await t.asUser(ctx(A, 'owner'), (q) => q('UPDATE companies SET name = name'));
    expect((await auditRows('employees', prod.e1)).length).toBe(before);
    expect((await auditRows('companies')).filter((r) => r.action === 'update')).toEqual([]);
  });

  it('keeps recovered counter corrections in the existing company audit trail', async () => {
    const evidence = { documents: [{ company_id: A.companyId, doc_type: 'sales_credit_note', year: 2028, number: 29 }],
      contracts: [], ledger: [], physical: [] };
    await t.asAdmin(async q => {
      await q('CREATE SCHEMA numbering_recovery_hold');
      await q(`CREATE TABLE numbering_recovery_hold.context (
        singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
        dump_at timestamptz NOT NULL, project text NOT NULL, purpose text NOT NULL
      )`);
      await q(`INSERT INTO numbering_recovery_hold.context(dump_at,project,purpose)
        VALUES ('2025-01-01T00:00:00Z','audit-reprise','recovery')`);
      const [challenge] = await q<{ target: { lineage: string; generation: string } }>(
        'SELECT app.numbering_register_target() AS target');
      await q('SELECT app.numbering_register_apply($1::jsonb)', [JSON.stringify({
        version: 2, lineage: challenge!.target.lineage, generation: challenge!.target.generation, ancestors: [],
        observedAt: '2025-02-01T00:00:00.000Z', terminal: true, target: challenge!.target, revision: '1', series: evidence,
      })]);
    });
    expect(await auditRows('document_counters','sales_credit_note:2028')).toEqual([
      expect.objectContaining({ action: 'insert', company_id: A.companyId, user_id: null,
        new_row: expect.objectContaining({ last_number: 29 }) }),
    ]);
    expect(await t.asAdmin(q => q(`
      SELECT new_row FROM audit_log WHERE company_id=$1 AND table_name='numbering_recovery'
        AND new_row->'scope'->>'doc_type'='sales_credit_note'`, [A.companyId]))).toEqual([
      { new_row: expect.objectContaining({ reason: 'reprise après restauration', dump_floor: 0, restart_floor: 29, gap: 29 }) },
    ]);
    for (const table of ['writer','last_export','document_floors','contract_floors','ledger_numbers','physical_numbers','recovery_audit','retired_test_companies']) {
      expect(await auditRows(table), table).toEqual([]);
    }
  });

  it('composite keys get a readable row_id (memberships, document_counters)', async () => {
    const m = await auditRows('memberships', A.userIds.office);
    expect(m.map((r) => r.action)).toEqual(['insert']);
    const year = (await t.asAdmin((q) => q<{ y: number }>(`SELECT extract(year FROM (now() AT TIME ZONE 'Africa/Casablanca'))::int AS y`)))[0]!.y;
    const c = await auditRows('document_counters', `project:${year}`);
    expect(c.map((r) => r.action)).toEqual(['insert']);
  });

  it("A's owner: update / delete / insert audit_log -> permission denied; as app_owner update / delete -> immutable_row", async () => {
    const owner = ctx(A, 'owner');
    await expect(t.asUser(owner, (q) => q(`UPDATE audit_log SET action = 'delete'`))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(owner, (q) => q('DELETE FROM audit_log'))).rejects.toThrow(/permission denied/);
    await expect(
      t.asUser(owner, (q) =>
        q(`INSERT INTO audit_log (company_id, table_name, row_id, action) VALUES ($1, 'x', 'y', 'insert')`, [A.companyId]),
      ),
    ).rejects.toThrow(/permission denied/);

    const asAppOwner = (sql: string): Promise<unknown> =>
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_owner');
        return q(sql);
      });
    await expect(asAppOwner(`UPDATE audit_log SET action = 'delete'`)).rejects.toThrow('immutable_row');
    await expect(asAppOwner('DELETE FROM audit_log')).rejects.toThrow('immutable_row');
    await expect(asAppOwner('TRUNCATE audit_log')).rejects.toThrow('immutable_row');
  });

  it("A's worker / office / checker see 0 rows; B's owner sees none of A's rows", async () => {
    for (const role of ['worker', 'office', 'checker'] as const) {
      const rows = await t.asUser(ctx(A, role), (q) => q('SELECT id FROM audit_log'));
      expect([role, rows.length]).toEqual([role, 0]);
    }
    const fromB = await t.asUser(ctx(B, 'owner'), (q) =>
      q<{ n: number; others: number }>(
        `SELECT count(*)::int AS n, count(*) FILTER (WHERE company_id <> $1)::int AS others FROM audit_log`,
        [B.companyId],
      ),
    );
    expect(fromB[0]!.others).toBe(0);
    expect(fromB[0]!.n).toBeGreaterThan(0); // B's own seed rows (company, memberships, device)
    expect((await auditRows('projects')).length).toBeGreaterThan(0); // A's owner does see A's rows
  });
});

describe('audit meta', () => {
  it('audits the pay term with its rate masked when project costs receive a dated rate', async () => {
    const [term] = await t.asUser(ctx(A, 'owner'), async (q) => {
      await q('SELECT app.set_payroll_enabled(true)');
      return q<{ id: string }>(
        "SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01', 'jour', 24681, 'attendance', NULL, false, 'chantier') AS id",
        [crypto.randomUUID(), prod.e1]);
    });
    const projection = await t.asAdmin((q) => q<{ rate: number }>(
      "SELECT day_rate_centimes::int AS rate FROM app.project_attendance_pay_rates WHERE company_id = $1 AND employee_id = $2 AND valid_from = '2026-01-01'",
      [A.companyId, prod.e1]));
    expect(projection).toEqual([{ rate: 24681 }]);
    const source = await auditRows('employee_pay_terms', term!.id);
    expect(source).toHaveLength(1);
    expect(source[0]).toMatchObject({ action: 'insert', new_row: { day_rate_centimes: '[masqué]' } });
    expect(await auditRows('project_attendance_pay_rates')).toEqual([]);

    const before = await auditRows('employees', prod.e1);
    await t.asUser(ctx(A, 'owner'), (q) => q('SELECT app.save_employee($1::jsonb)',
      [JSON.stringify({ id: prod.e1, day_rate_centimes: 32_109 })]));
    const card = await t.asAdmin((q) => q<{ rate: number }>(`
      SELECT day_rate_centimes::int AS rate FROM app.project_attendance_card_rates
       WHERE company_id = $1 AND employee_id = $2
         AND valid_from = date_trunc('month', now() AT TIME ZONE 'Africa/Casablanca')::date`,
      [A.companyId, prod.e1]));
    expect(card).toEqual([{ rate: 32_109 }]);
    const changes = (await auditRows('employees', prod.e1)).slice(before.length);
    expect(changes).toEqual([expect.objectContaining({ action: 'update',
      new_row: expect.objectContaining({ day_rate_centimes: '[masqué]' }) })]);
    expect(await auditRows('project_attendance_card_rates')).toEqual([]);
  });

  it('every table in AUDITED_TABLES has the audit_row trigger', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ table_name: string }>(
        `SELECT c.relname AS table_name
           FROM pg_trigger tg
           JOIN pg_class c ON c.oid = tg.tgrelid
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND NOT tg.tgisinternal
            AND (tg.tgfoid = 'app.audit_row'::regproc
                 OR tg.tgfoid = 'app.audit_row_masked'::regproc
                 OR tg.tgfoid = 'app.audit_bank_account'::regproc)`,
      ),
    );
    const withTrigger = new Set(rows.map((r) => r.table_name));
    expect(AUDITED_TABLES.filter((tb) => !withTrigger.has(tb))).toEqual([]);
    // And nothing carries the trigger without being listed (the list stays the source of truth).
    expect([...withTrigger].filter((tb) => !(AUDITED_TABLES as readonly string[]).includes(tb))).toEqual([]);
  });

  it('every table with a *_centimes column is audited or listed in NOT_AUDITED with a reason', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ table_name: string }>(
        `SELECT DISTINCT c.relname AS table_name
           FROM pg_attribute a
           JOIN pg_class c ON c.oid = a.attrelid
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND a.attname LIKE '%\\_centimes' AND NOT a.attisdropped
          ORDER BY 1`,
      ),
    );
    const missing = rows
      .map((r) => r.table_name)
      .filter((tb) => !(AUDITED_TABLES as readonly string[]).includes(tb) && !(tb in NOT_AUDITED));
    expect(missing).toEqual([]);
  });
});
