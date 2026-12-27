// Plan 2b Task 4: the wage rate has its own door (wages.edit, app.set_employee_hourly_cost), and a
// role-by-permission matrix: one probe per catalogue code, run for every template role and for a
// custom role holding one permission at a time.
//
// MATRIX: LATER PLANS THAT ADD A PERMISSION MUST ADD ITS PROBE HERE (a code without a probe fails).
// Every probe runs in its own transaction that is always rolled back, so probes may write.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { PERMISSION_CODES, TEMPLATE_ROLES } from '../src/permissions.js';
import { ROLES, seedCatalog, seedCompany, seedPartners, seedProduction, type Role, type SeededCatalog, type SeededCompany, type SeededProduction } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { instrumentAccount } from './fixtures/issued-instruments.js';

type Q = Db['query'];
type Deny = 'forbidden_role' | 'zero_rows' | 'permission_denied';
type Outcome = 'allow' | Deny;

interface Fixture {
  cat: SeededCatalog;
  prod: SeededProduction;
  run: string;
  usage: string;
  project: string;
  supplier: string;
  chequeBook: string;
  receipt: string;
  customer: string;
  deliveryNote: string;
  register: string;
  expense: string;
  /** 0079: a chantier every user of A is a member of, and one with no member. */
  site: string;
  siteHidden: string;
  /** 0145: a CRM card of the owner (salesperson and author): only crm.view_all (or the owner) reads it. */
  opp: string;
}

interface Probe {
  code: string;
  /** A separate permission checked at execution, independent of the code’s grant closure. */
  alsoNeeds?: string;
  /** What a role without the code gets. */
  deny: Deny;
  /** 'rows': allowed means at least one row comes back; 'call': allowed means no error. */
  kind: 'rows' | 'call';
  run: (q: Q, f: Fixture) => Promise<unknown[]>;
}

export const MATRIX: readonly Probe[] = [
  { code: 'company.edit', deny: 'zero_rows', kind: 'rows', run: (q) => q('UPDATE companies SET name = name RETURNING id') },
  {
    code: 'catalog.edit',
    deny: 'zero_rows',
    kind: 'rows',
    run: (q, f) => q('UPDATE items SET name = name WHERE id = $1 RETURNING id', [f.cat.wood]),
  },
  { code: 'numbering.view', deny: 'zero_rows', kind: 'rows', run: (q) => q('SELECT doc_type FROM document_counters') },
  { code: 'stock.view_movements', deny: 'zero_rows', kind: 'rows', run: (q) => q('SELECT id FROM stock_movements') },
  {
    code: 'stock.post',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q, f) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 1, 100, 'probe', NULL)`, [f.cat.wood, f.cat.warehouse]),
  },
  { code: 'stock_value.view', deny: 'zero_rows', kind: 'rows', run: (q) => q('SELECT item_id FROM item_costs') },
  {
    code: 'purchase_prices.view',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q, f) => q('SELECT app.item_last_purchase_price($1)', [f.cat.wood]),
  },
  { code: 'employees.view', deny: 'zero_rows', kind: 'rows', run: (q) => q('SELECT id FROM employees') },
  {
    code: 'employees.edit',
    deny: 'zero_rows',
    kind: 'rows',
    run: (q) => q('UPDATE employees SET display_name = display_name RETURNING id'),
  },
  { code: 'wages.view', deny: 'zero_rows', kind: 'rows', run: (q) => q('SELECT id FROM employee_costs') },
  {
    code: 'wages.edit',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q, f) => q('SELECT app.set_employee_hourly_cost($1, 7000)', [f.prod.e1]),
  },
  {
    code: 'production.draft',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q) => q(`SELECT app.log_ai_proposal('usage', NULL, 'probe-model', 1, 1, 0, '{}'::jsonb)`),
  },
  {
    code: 'production.manage',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q, f) => q('SELECT app.create_production_run($1, 1)', [f.prod.product]),
  },
  {
    code: 'production.confirm',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q, f) => q('SELECT app.reject_material_usage($1)', [f.usage]),
  },
  { code: 'sale_prices.view', deny: 'zero_rows', kind: 'rows', run: (q) => q('SELECT id FROM project_sale_prices') },
  {
    code: 'projects.manage',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q) => q(`SELECT app.create_project('Probe', 'test/probe.jpg')`),
  },
  {
    code: 'projects.assign_run',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q, f) => q('SELECT app.assign_run_to_project($1, $2)', [f.run, f.project]),
  },
  { code: 'costs.view', deny: 'forbidden_role', kind: 'call', run: (q) => q('SELECT app.company_overhead_bp()') },
  { code: 'costs.edit', deny: 'forbidden_role', kind: 'call', run: (q) => q('SELECT app.set_company_overhead_bp(0)') },
  { code: 'ai_log.view', deny: 'zero_rows', kind: 'rows', run: (q) => q('SELECT id FROM ai_proposals') },
  { code: 'audit.view', deny: 'zero_rows', kind: 'rows', run: (q) => q('SELECT id FROM audit_log') },
  // Plan 3
  {
    code: 'stock.correct',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q, f) => q(`SELECT app.revalue_item($1, 130000, 'probe')`, [f.cat.wood]),
  },
  {
    code: 'projects.close',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q, f) => q(`SELECT app.cancel_project($1, 'probe')`, [f.project]),
  },
  { code: 'partners.view', deny: 'zero_rows', kind: 'rows', run: (q) => q('SELECT id FROM customers') },
  {
    code: 'partners.edit',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q) => q(`SELECT app.create_customer('Probe', 'test/probe.jpg')`),
  },
  { code: 'text.check', deny: 'forbidden_role', kind: 'call', run: (q) => q('SELECT * FROM app.waiting_checks()') },
  {
    code: 'purchases.draft',
    deny: 'forbidden_role',
    kind: 'call',
    // Manual bills require purchases.draft even when the member can manage receipts.
    run: (q, f) => q(`SELECT app.propose_supplier_bill_once($1, NULL, 'invoice', jsonb_build_object('supplier_id', $2::uuid), '[]'::jsonb)`, [crypto.randomUUID(), f.supplier]),
  },
  { code: 'purchases.view', deny: 'zero_rows', kind: 'rows', run: (q) => q('SELECT id FROM purchase_orders') },
  {
    code: 'purchases.manage',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q, f) => q(`SELECT app.create_purchase_order($1, '[]'::jsonb)`, [f.supplier]),
  },
  { code: 'purchases.post', deny: 'forbidden_role', kind: 'call', run: (q, f) => q('SELECT app.post_receipt($1)', [f.receipt]) },
  { code: 'sales.view', deny: 'zero_rows', kind: 'rows', run: (q) => q('SELECT id FROM invoices') },
  {
    code: 'sales.manage',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q, f) => q(`SELECT app.create_quote($1, '[]'::jsonb)`, [f.customer]),
  },
  {
    code: 'sales.post',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q, f) => q('SELECT app.post_delivery_note($1)', [f.deliveryNote]),
  },
  { code: 'cash.view', deny: 'zero_rows', kind: 'rows', run: (q) => q('SELECT id FROM cash_registers') },
  {
    code: 'cash.manage',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q, f) => q(`SELECT app.post_cash_movement($1, 'from_bank', 100, '2026-01-02')`, [f.register]),
  },
  { code: 'payments.view', deny: 'zero_rows', kind: 'rows', run: (q) => q(`SELECT id FROM payments WHERE direction = 'in'`) },
  {
    code: 'payments.record',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q, f) => q(`SELECT app.record_customer_payment($1, 'transfer', 100, '2026-01-02')`, [f.customer]),
  },
  // 1300: unknown customer -> not_found past the permission check.
  {
    code: 'payments.propose',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q) =>
      q(`DO $$ BEGIN PERFORM app.propose_customer_payment_once(gen_random_uuid(), gen_random_uuid(), 'transfer', 100, '2026-01-02', '{}'::jsonb, '[]'::jsonb, NULL);
           EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'not_found' THEN RAISE; END IF; END $$`),
  },
  {
    code: 'supplier_payments.view',
    deny: 'zero_rows',
    kind: 'rows',
    run: (q) => q(`SELECT id FROM payments WHERE direction = 'out'`),
  },
  {
    code: 'supplier_payments.record',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q, f) => q(`SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'transfer', 100, '2026-01-02', '{}'::jsonb, NULL, '[]'::jsonb)`, [f.supplier]),
  },
  {
    code: 'cheques.prepare', deny: 'forbidden_role', kind: 'call',
    run: (q, f) => q('SELECT app.issued_save($1::jsonb)', [JSON.stringify({
      client_event_id: crypto.randomUUID(), book_id: f.chequeBook, payee_name: 'Essai', amount_centimes: 100,
      issue_date: '2026-01-02', place: 'Rabat',
    })]),
  },
  // 1491: app.instrument_book_accounts() also opens to supplier_payments.view, so the probe calls
  // issued_cancel on an unknown id (cheques.issue first, then not_found swallowed).
  {
    code: 'cheques.issue',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q) =>
      q(`DO $$ BEGIN PERFORM app.issued_cancel(gen_random_uuid(), 'probe');
           EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'not_found' THEN RAISE; END IF; END $$`),
  },
  { code: 'cash_forecast.manage', deny: 'forbidden_role', kind: 'call', run: (q) => q('SELECT app.cash_recurring_list(false)') },
  {
    code: 'expenses.draft',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q) => q(`SELECT app.propose_expense($1, 'test/ticket.jpg', NULL, '{}'::jsonb)`, [crypto.randomUUID()]),
  },
  { code: 'expenses.view', deny: 'zero_rows', kind: 'rows', run: (q) => q('SELECT id FROM expenses') },
  { code: 'expenses.confirm', deny: 'forbidden_role', kind: 'call', run: (q, f) => q('SELECT app.reject_expense($1)', [f.expense]) },
  { code: 'vat.view', deny: 'forbidden_role', kind: 'call', run: (q) => q('SELECT * FROM app.vat_summary(2026, 1)') },
  // Plan 4 (0039)
  { code: 'users.manage', deny: 'forbidden_role', kind: 'call', run: (q) => q('SELECT * FROM app.list_members()') },
  // Plan 4b (0045): an item is visible to every member, so only chatter.post decides.
  { code: 'chatter.post', deny: 'forbidden_role', kind: 'call', run: (q, f) => q(`SELECT app.post_note('item', $1, 'probe', gen_random_uuid())`, [f.cat.wood]) },
  // Drive (0064)
  { code: 'drive.view', deny: 'forbidden_role', kind: 'call', run: (q) => q('SELECT * FROM app.drive_usage()') },
  // 0080: app.drive_upload_key also opens to attendance.draft (ID card photos), so the probe is a
  // document create: drive.upload first, then an unknown folder (not_found, swallowed).
  {
    code: 'drive.upload',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q) =>
      q(`DO $$ BEGIN PERFORM app.drive_create_document_once(gen_random_uuid(), gen_random_uuid(), 'x', gen_random_uuid(), NULL, NULL, NULL, NULL, NULL);
           EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'not_found' THEN RAISE; END IF; END $$`),
  },
  {
    code: 'drive.manage',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q) => q(`SELECT app.drive_save_folder_once(gen_random_uuid(), NULL, NULL, 'Probe ' || gen_random_uuid(), '', 0)`),
  },
  // Chantiers (0079). site: every user of A is a member (the row rule passes for all), so only the
  // code decides; siteHidden has no member: only sites.view_all (or the owner) reads it.
  { code: 'sites.view', deny: 'forbidden_role', kind: 'call', run: (q, f) => q('SELECT * FROM app.chantier_progress($1)', [f.site]) },
  { code: 'sites.view_all', deny: 'zero_rows', kind: 'rows', run: (q, f) => q('SELECT project_id FROM chantiers WHERE project_id = $1', [f.siteHidden]) },
  { code: 'sites.manage', deny: 'forbidden_role', kind: 'call', run: (q, f) => q(`SELECT app.update_chantier($1, '{"city": "Fès"}'::jsonb)`, [f.siteHidden]) },
  {
    code: 'site_requests.draft',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q, f) => q(`SELECT app.draft_site_request_once(gen_random_uuid(), $1, NULL, '', '[{"text": "Ciment", "qty": 1}]'::jsonb)`, [f.site]),
  },
  // Projets (0066). The two timesheet probes pass their permission check, then meet an unknown
  // line (not_found), which the DO block swallows: only forbidden_role escapes.
  {
    code: 'tasks.manage',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q, f) => q(`SELECT app.task_create_once(gen_random_uuid(), $1, 'Probe', NULL, '{}'::jsonb)`, [f.project]),
  },
  {
    code: 'timesheets.log',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q) =>
      q(`DO $$ BEGIN PERFORM app.timesheet_delete_draft(gen_random_uuid());
           EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'not_found' THEN RAISE; END IF; END $$`),
  },
  {
    code: 'timesheets.approve',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q) =>
      q(`DO $$ BEGIN PERFORM app.timesheet_validate(ARRAY[gen_random_uuid()]);
           EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'not_found' THEN RAISE; END IF; END $$`),
  },
  // Pointage (0080). site: every user of A is a member, so only the code decides. The approve probe
  // passes its check, then meets an unknown sheet (not_found, swallowed).
  {
    code: 'attendance.draft',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q, f) => q(`SELECT app.attendance_sheet_save_once(gen_random_uuid(), $1, app.today(), NULL, NULL, '[]'::jsonb)`, [f.site]),
  },
  {
    code: 'attendance.approve',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q) =>
      q(`DO $$ BEGIN PERFORM app.attendance_sheet_validate(gen_random_uuid());
           EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'not_found' THEN RAISE; END IF; END $$`),
  },
  // Marchés publics (0068). The manage and submit probes pass their permission check, then meet an
  // unknown tender (not_found), which the DO block swallows: only forbidden_role escapes.
  { code: 'tenders.view', deny: 'forbidden_role', kind: 'call', run: (q) => q('SELECT * FROM app.guarantees_blocked()') },
  {
    code: 'tenders.manage',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q) =>
      q(`DO $$ BEGIN PERFORM app.tender_set_stage(gen_random_uuid(), 'etude');
           EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'not_found' THEN RAISE; END IF; END $$`),
  },
  {
    code: 'tenders.submit',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q) =>
      q(`DO $$ BEGIN PERFORM app.tender_decide_go(gen_random_uuid(), true, NULL);
           EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'not_found' THEN RAISE; END IF; END $$`),
  },
  // Marchés contracts (0130). manage / post pass their permission check, then meet an unknown
  // contract / décompte (not_found), which the DO block swallows: only forbidden_role escapes.
  { code: 'contracts.view', deny: 'forbidden_role', kind: 'call', run: (q) => q('SELECT * FROM app.public_payments()') },
  {
    code: 'contracts.manage',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q) =>
      q(`DO $$ BEGIN PERFORM app.contract_update(gen_random_uuid(), '{}'::jsonb);
           EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'not_found' THEN RAISE; END IF; END $$`),
  },
  // The invoice also needs sales.manage (tested in db/test/decomptes.test.ts): the probe is its guard.
  { code: 'contracts.post', deny: 'forbidden_role', kind: 'call', run: (q) => q(`SELECT app.require_permission('contracts.post')`) },
  // Wholesale G2 (0089): a new price list (the permission check comes first).
  {
    code: 'pricelists.manage',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q) => q(`SELECT app.save_price_list('{"name": "Probe"}'::jsonb)`),
  },
  // Wholesale G3 (0165): the credit limit of an unknown customer (the permission check comes first).
  {
    code: 'credit.manage',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q) =>
      q(`DO $$ BEGIN PERFORM app.set_customer_credit(gen_random_uuid(), 1, NULL);
           EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'not_found' THEN RAISE; END IF; END $$`),
  },
  // Wholesale G4 (0166): the rep's customer list.
  { code: 'sales.own', deny: 'forbidden_role', kind: 'call', run: (q) => q('SELECT app.rep_customers()') },
  // Messages (1628): the guard every function starts with (the switch comes after it: db/test/team-chat.test.ts).
  { code: 'team_chat.use', deny: 'forbidden_role', kind: 'call', run: (q) => q(`SELECT app.require_permission('team_chat.use')`) },
  { code: 'team_chat.monitor', deny: 'forbidden_role', kind: 'call', run: (q) => q(`SELECT app.require_permission('team_chat.monitor')`) },
  // AI connectors (0098): the consent functions need a live OAuth request and a personal device too
  // (db/test/ai-connectors-rights, api/test/mcp-oauth), so the probe is the guard they start with.
  { code: 'connectors.link', deny: 'forbidden_role', kind: 'call', run: (q) => q(`SELECT app.require_permission('connectors.link')`) },
  // Boîte de réception (0115): the company key for an upload; reading the list; rejecting an item
  // (unknown item -> not_found, past the guard).
  {
    code: 'inbox.submit',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q) => q(`SELECT * FROM app.inbox_upload_key(gen_random_uuid(), 'k1:${'A'.repeat(80)}')`),
  },
  { code: 'inbox.view', deny: 'forbidden_role', kind: 'call', run: (q) => q(`SELECT app.require_permission('inbox.view')`) },
  {
    code: 'inbox.process',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q) =>
      q(`DO $$ BEGIN PERFORM app.inbox_reject(gen_random_uuid());
           EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'not_found' THEN RAISE; END IF; END $$`),
  },
  { code: 'inbox.manage', deny: 'forbidden_role', kind: 'call', run: (q) => q(`SELECT * FROM app.inbox_links_list()`) },
  // CRM (0145): stages are seeded for every company; the owner's card is nobody else's own card.
  { code: 'crm.view', deny: 'zero_rows', kind: 'rows', run: (q) => q('SELECT id FROM crm_stages') },
  { code: 'crm.view_all', deny: 'zero_rows', kind: 'rows', run: (q, f) => q('SELECT id FROM opportunities WHERE id = $1', [f.opp]) },
  { code: 'crm.manage', deny: 'forbidden_role', kind: 'call', run: (q) => q(`SELECT app.crm_tag_save(NULL, 'Probe', 0)`) },
  { code: 'crm.configure', deny: 'forbidden_role', kind: 'call', run: (q) => q(`SELECT app.crm_lost_reason_save(NULL, 'Probe', true)`) },
  // Ledger (0230): ledger.view reads the seeded journals; the three others have no function yet (their
  // functions arrive in Tasks 2-11), so the probe is the guard itself.
  { code: 'ledger.view', deny: 'zero_rows', kind: 'rows', run: (q) => q('SELECT id FROM ledger_journals') },
  { code: 'ledger.post_manual', deny: 'forbidden_role', kind: 'call', run: (q) => q(`SELECT app.require_permission('ledger.post_manual')`) },
  { code: 'ledger.setup', deny: 'forbidden_role', kind: 'call', run: (q) => q(`SELECT app.require_permission('ledger.setup')`) },
  { code: 'periods.close', deny: 'forbidden_role', kind: 'call', run: (q) => q(`SELECT app.require_permission('periods.close')`) },
  // The payroll operations follow the foundation. Probe their real DB permission guard now.
  ...['payroll.view', 'payroll.prepare', 'payroll.check', 'payroll.post', 'payroll.pay', 'payroll.declare'].map((code): Probe => ({
    code, deny: 'forbidden_role', kind: 'call', run: (q) => q('SELECT app.require_permission($1)', [code]),
  })),
  // 0195: the pre-upload check (a new job id: limits only)
  { code: 'data.import', deny: 'forbidden_role', kind: 'call', run: (q) => q(`SELECT app.import_upload_check(gen_random_uuid(), 'customers')`) },
  // sage-task-3
  { code: 'bank.view', deny: 'forbidden_role', kind: 'call', run: q => q('SELECT * FROM app.bank_statements_list()') },
  { code: 'bank.import', deny: 'forbidden_role', kind: 'call', run: q => q(`DO $$ BEGIN
    PERFORM app.bank_statement_grid_once(gen_random_uuid(),gen_random_uuid(),current_date,current_date,0,0,'[]');
    EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'not_found' THEN RAISE; END IF; END $$`) },
  { code: 'bank.reconcile', alsoNeeds: 'cash.manage', deny: 'forbidden_role', kind: 'call', run: q => q(`DO $$ BEGIN
    PERFORM app.bank_confirm_once(gen_random_uuid(),gen_random_uuid(),'[{}]');
    EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'not_found' THEN RAISE; END IF; END $$`) },
  { code: 'portal.manage', kind: 'call', deny: 'forbidden_role', run: (q) => q(`SELECT app.portal_contacts_list(NULL)`) },
  // W5-3 debt collection reminders (1200-1202)
  { code: 'collection.view', deny: 'forbidden_role', kind: 'call', run: (q) => q('SELECT * FROM app.collection_queue()') },
  { code: 'collection.send', deny: 'forbidden_role', kind: 'call', run: (q, f) => q(`SELECT app.collection_pause('customer', $1::uuid, 'Probe', NULL)`, [f.customer]) },
  // 1400 Calculateur de devis: open the app; the money reads; a formula beyond the three shapes
  { code: 'calc.use', deny: 'forbidden_role', kind: 'call', run: (q) => q('SELECT app.calc_home()') },
  { code: 'calc.price', alsoNeeds: 'costs.view', deny: 'forbidden_role', kind: 'call', run: (q) => q('SELECT app.calc_rates_amounts()') },
  {
    code: 'calc.templates',
    deny: 'forbidden_role',
    kind: 'call',
    run: (q) => q(`DO $$ DECLARE e uuid; s uuid := gen_random_uuid(); l uuid := gen_random_uuid(); BEGIN
      e := app.calc_create(gen_random_uuid(), '{"templateKey": "libre", "title": "Probe"}'::jsonb, '{}'::jsonb, '[]'::jsonb);
      PERFORM app.calc_save(e, 1, jsonb_build_object(
        'sections', jsonb_build_object('upsert', jsonb_build_array(jsonb_build_object('id', s, 'groupId', NULL, 'position', 1, 'title', 'S',
          'mode', 'lines', 'priceNo', NULL, 'unit', NULL, 'qty', NULL)), 'remove', '[]'::jsonb),
        'lines', jsonb_build_object('upsert', jsonb_build_array(jsonb_build_object('id', l, 'sectionId', s, 'position', 1, 'kind', 'other',
          'costCategory', 'other', 'label', 'P', 'unit', NULL, 'itemId', NULL, 'libraryRowId', NULL, 'rateId', NULL, 'inputs', '{}'::jsonb,
          'qtyTyped', NULL, 'qtyFormula', '2 * 3', 'wasteBp', 0, 'step', NULL, 'publishes', NULL, 'publishesBasis', 'net', 'percentBase', NULL)),
          'remove', '[]'::jsonb)),
        jsonb_build_array(jsonb_build_object('id', l, 'qtyNet', '6.000', 'qty', '6.000', 'state', 'active', 'error', NULL, 'detail', NULL)));
    END $$`),
  },
];

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let fx: Fixture;

function ctx(company: SeededCompany, role: Role): UserCtx {
  return { userId: company.userIds[role], companyId: company.companyId };
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  const cat = await seedCatalog(t, A.companyId);
  const prod = await seedProduction(t, A.companyId);
  await seedProduction(t, B.companyId);
  const partners = await seedPartners(t, A);
  const owner = ctx(A, 'owner');
  const worker = ctx(A, 'worker');
  const account = await instrumentAccount(t, { co: A, as: (role) => ctx(A, role) });
  const [book] = await t.asUser(owner, (q) => q<{ id: string }>('SELECT app.instrument_book_create($1::jsonb) AS id', [
    JSON.stringify({ client_event_id: crypto.randomUUID(), bank_account_id: account, kind: 'cheque', first_number: '0000001', last_number: '0000001' }),
  ]));
  await t.asUser(owner, (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 120000, 'test', NULL)`, [cat.wood, cat.warehouse]));
  const project = (await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_project('Cuisine', 'test/c.jpg')::text AS id`)))[0]!.id;
  const run = (await t.asUser(owner, (q) => q<{ id: string }>('SELECT app.create_production_run($1, 1)::text AS id', [prod.product])))[0]!.id;
  const usage = (
    await t.asUser(worker, (q) =>
      q<{ id: string }>(`SELECT app.propose_material_usage($1, $2, $3, $4, 1, 'used', 'tap_count', $5)::text AS id`, [
        crypto.randomUUID(),
        run,
        cat.wood,
        cat.piece,
        prod.e1,
      ]),
    )
  )[0]!.id;
  await t.asUser(worker, (q) => q(`SELECT app.log_ai_proposal('usage', NULL, 'seed-model', 1, 1, 0, '{}'::jsonb)`));
  // A sent PO (WOOD 10) and a draft receipt of 1 WOOD against it: post_receipt takes the PO price.
  const po = (
    await t.asUser(owner, (q) =>
      q<{ id: string }>('SELECT app.create_purchase_order($1, $2::jsonb)::text AS id', [
        partners.supplier,
        JSON.stringify([{ item_id: cat.wood, unit_id: cat.piece, qty: 10, line_total_centimes: 120000, vat_centimes: 20000 }]),
      ]),
    )
  )[0]!.id;
  await t.asUser(owner, (q) => q('SELECT app.send_purchase_order($1)', [po]));
  const poLine = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM purchase_order_lines WHERE purchase_order_id = $1', [po])))[0]!.id;
  const receipt = (
    await t.asUser(owner, (q) =>
      q<{ id: string }>(`SELECT app.draft_receipt($1, $2, 'test/bl.jpg', NULL, $3::jsonb, $4)::text AS id`, [
        crypto.randomUUID(),
        partners.supplier,
        JSON.stringify([{ item_id: cat.wood, unit_id: cat.piece, qty: 1, po_line_id: poLine }]),
        po,
      ]),
    )
  )[0]!.id;
  // A draft quote, a draft invoice (sales.view reads it, 0029) and a draft delivery note of 1 WOOD
  // (sales.post posts it).
  await t.asUser(owner, (q) => q(`SELECT app.create_quote($1, '[]'::jsonb)`, [partners.customer]));
  await t.asUser(owner, (q) => q(`SELECT app.create_invoice($1, '[]'::jsonb)`, [partners.customer]));
  const deliveryNote = (
    await t.asUser(owner, (q) =>
      q<{ id: string }>('SELECT app.create_delivery_note($1, $2::jsonb)::text AS id', [
        partners.customer,
        JSON.stringify([{ item_id: cat.wood, qty: 1 }]),
      ]),
    )
  )[0]!.id;
  // One customer and one supplier payment (payments.view / supplier_payments.view read them, 0033).
  await t.asUser(owner, (q) => q(`SELECT app.record_customer_payment($1, 'transfer', 100, '2026-01-02')`, [partners.customer]));
  await t.asUser(owner, (q) => q(`SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'transfer', 100, '2026-01-02', '{}'::jsonb, NULL, '[]'::jsonb)`, [partners.supplier]));
  // A cash register (cash.view reads it, 0032).
  const register = (await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_cash_register('Caisse')::text AS id`)))[0]!.id;
  // A proposed expense (expenses.view reads it, expenses.confirm rejects it, 0034).
  const expense = (
    await t.asUser(owner, (q) =>
      q<{ id: string }>(`SELECT app.propose_expense($1, 'test/ticket.jpg', NULL, '{"total_centimes": 1000}'::jsonb)::text AS id`, [
        crypto.randomUUID(),
      ]),
    )
  )[0]!.id;
  const chantier = async (name: string) =>
    (
      await t.asUser(owner, (q) =>
        q<{ id: string }>(`SELECT app.create_chantier_once(gen_random_uuid(), NULL, $1, NULL, '{}'::jsonb, 'suivi', NULL)::text AS id`, [name]),
      )
    )[0]!.id;
  const site = await chantier('Villa');
  const siteHidden = await chantier('Immeuble');
  await t.asUser(owner, (q) =>
    q('SELECT app.set_chantier_members($1, $2::jsonb)', [site, JSON.stringify(Object.values(A.userIds).map((u) => ({ user_id: u, role: 'lecture' })))]),
  );
  const opp = (
    await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.opportunity_create_once(gen_random_uuid(), 'Probe card', NULL, '{}'::jsonb)::text AS id`))
  )[0]!.id;
  await t.asUser(owner, (q) => q('SELECT app.set_cash_forecast(true)'));
  fx = { cat, prod, run, usage, project, supplier: partners.supplier, chequeBook: book!.id, receipt, customer: partners.customer, deliveryNote, register, expense, site, siteHidden, opp };
});

afterAll(async () => {
  await t.db.close();
});

/** Runs one probe as the user in a transaction that is always rolled back. */
async function probe(c: UserCtx, p: Probe): Promise<Outcome> {
  const db = t.db;
  await db.exec('BEGIN');
  try {
    await db.query('SET LOCAL ROLE app_user');
    await db.query(`SELECT set_config('app.user_id', $1, true)`, [c.userId]);
    await db.query(`SELECT set_config('app.company_id', $1, true)`, [c.companyId]);
    await db.query(`SELECT set_config('app.device_id', '', true)`);
    const rows = await p.run(db.query.bind(db), fx);
    if (p.kind === 'call') return 'allow';
    return rows.length > 0 ? 'allow' : 'zero_rows';
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('forbidden_role')) return 'forbidden_role';
    if (/permission denied/.test(msg)) return 'permission_denied';
    throw new Error(`${p.code}: unexpected error ${msg}`);
  } finally {
    await db.exec('ROLLBACK');
  }
}

async function outcomes(c: UserCtx): Promise<Record<string, Outcome>> {
  const out: Record<string, Outcome> = {};
  for (const p of MATRIX) out[p.code] = await probe(c, p);
  return out;
}

function expected(held: readonly string[]): Record<string, Outcome> {
  return Object.fromEntries(MATRIX.map((p) => [p.code, held.includes(p.code) && (!p.alsoNeeds || held.includes(p.alsoNeeds)) ? 'allow' : p.deny]));
}

describe('permission matrix', () => {
  it('has exactly one probe for every code in PERMISSIONS', () => {
    expect(MATRIX.map((p) => p.code).sort()).toEqual([...PERMISSION_CODES].sort());
    expect(new Set(MATRIX.map((p) => p.code)).size).toBe(MATRIX.length);
  });

  for (const role of ROLES) {
    it(`template role ${role}: every probe allowed or denied exactly as TEMPLATE_ROLES says`, async () => {
      expect(await outcomes(ctx(A, role))).toEqual(expected(TEMPLATE_ROLES[role]));
    });
  }

  it('a custom role holding one permission at a time: that probe and its requires closure allowed, all others denied', async () => {
    const owner = ctx(A, 'owner');
    const solo = (await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_role('Solo')::text AS id`)))[0]!.id;
    await t.asUser(owner, (q) => q('SELECT app.set_member_role($1, $2)', [A.userIds.rep, solo]));
    const user = ctx(A, 'rep');
    for (const code of PERMISSION_CODES) {
      const closure = (
        await t.asUser(owner, (q) => q<{ p: string[] }>('SELECT app.set_role_permissions($1, ARRAY[$2]::text[]) AS p', [solo, code]))
      )[0]!.p;
      expect(closure).toContain(code);
      expect([code, await outcomes(user)]).toEqual([code, expected(closure)]);
    }
    // 44 codes x 44 probes, each in its own transaction: ~16 s alone on Postgres 16, over the 30 s
    // default when the whole suite runs in parallel there.
  }, 120_000);
});

describe('wage rate written only through app.set_employee_hourly_cost (wages.edit)', () => {
  let W: SeededCompany;
  let wProd: SeededProduction;
  let hr: UserCtx;

  beforeAll(async () => {
    W = await seedCompany(t, 'Atelier W');
    wProd = await seedProduction(t, W.companyId);
    const owner = ctx(W, 'owner');
    const rh = (await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_role('RH sans paie')::text AS id`)))[0]!.id;
    const got = await t.asUser(owner, (q) => q<{ p: string[] }>(`SELECT app.set_role_permissions($1, '{employees.edit}') AS p`, [rh]));
    expect(got[0]!.p).toEqual(['employees.edit', 'employees.view']);
    await t.asUser(owner, (q) => q('SELECT app.set_member_role($1, $2)', [W.userIds.rep, rh]));
    hr = ctx(W, 'rep');
  });

  it('employees.edit only: creates an employee (cost 0), edits the name, cannot touch the wage', async () => {
    const e = (
      await t.asUser(hr, (q) =>
        q<{ id: string }>(
          `INSERT INTO employees (company_id, display_name, face_photo_path) VALUES ($1, 'E9', 'test/e9.jpg') RETURNING id::text AS id`,
          [W.companyId],
        ),
      )
    )[0]!.id;
    const cost = await t.asAdmin((q) => q<{ c: string }>('SELECT hourly_cost_centimes::text AS c FROM employees WHERE id = $1', [e]));
    expect(cost[0]!.c).toBe('0');
    const history = await t.asAdmin((q) => q(`
      SELECT day_rate_centimes, valid_from = date_trunc('month', now() AT TIME ZONE 'Africa/Casablanca')::date AS current_month
        FROM app.project_attendance_card_rates WHERE company_id = $1 AND employee_id = $2`, [W.companyId, e]));
    expect(history).toEqual([{ day_rate_centimes: null, current_month: true }]);
    const renamed = await t.asUser(hr, (q) => q(`UPDATE employees SET display_name = 'E9 bis' WHERE id = $1 RETURNING id`, [e]));
    expect(renamed.length).toBe(1);
    await expect(t.asUser(hr, (q) => q('UPDATE employees SET hourly_cost_centimes = 1 WHERE id = $1', [e]))).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      t.asUser(hr, (q) =>
        q(`INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes) VALUES ($1, 'E10', 'x.jpg', 1)`, [
          W.companyId,
        ]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(t.asUser(hr, (q) => q('SELECT app.set_employee_hourly_cost($1, 1)', [e]))).rejects.toThrow('forbidden_role');
  });

  it('office (wages.edit): 9000 shows in employee_costs and the audit trail masks the change', async () => {
    const office = ctx(W, 'office');
    await t.asUser(office, (q) => q('SELECT app.set_employee_hourly_cost($1, 9000)', [wProd.e1]));
    const costs = await t.asUser(office, (q) =>
      q<{ c: string }>('SELECT hourly_cost_centimes::text AS c FROM employee_costs WHERE id = $1', [wProd.e1]),
    );
    expect(costs[0]!.c).toBe('9000');
    const audit = await t.asUser(ctx(W, 'owner'), (q) =>
      q<{ old_row: { hourly_cost_centimes: string }; new_row: { hourly_cost_centimes: string }; user_id: string }>(
        `SELECT old_row, new_row, user_id::text FROM audit_log
          WHERE table_name = 'employees' AND action = 'update' AND row_id = $1 ORDER BY id`,
        [wProd.e1],
      ),
    );
    expect(audit.length).toBe(1);
    expect(audit[0]!.old_row.hourly_cost_centimes).toBe('[masqué]');
    expect(audit[0]!.new_row.hourly_cost_centimes).toBe('[masqué]');
    expect(audit[0]!.user_id).toBe(W.userIds.office);

    await expect(t.asUser(office, (q) => q('SELECT app.set_employee_hourly_cost($1, -1)', [wProd.e1]))).rejects.toThrow('invalid_amount');
    await expect(t.asUser(office, (q) => q('SELECT app.set_employee_hourly_cost($1, NULL)', [wProd.e1]))).rejects.toThrow(
      'invalid_amount',
    );
    await expect(t.asUser(office, (q) => q('SELECT app.set_employee_hourly_cost($1, 1)', [fx.prod.e1]))).rejects.toThrow('not_found');
    const a = await t.asAdmin((q) => q<{ c: string }>('SELECT hourly_cost_centimes::text AS c FROM employees WHERE id = $1', [fx.prod.e1]));
    expect(a[0]!.c).toBe('6000');
  });

  it('checker (no wages.edit) -> forbidden_role', async () => {
    await expect(t.asUser(ctx(W, 'checker'), (q) => q('SELECT app.set_employee_hourly_cost($1, 1)', [wProd.e1]))).rejects.toThrow(
      'forbidden_role',
    );
  });
});

// #456 (migration 1458): calc.price alone is the SALE right (sale prices and the quote); the COST right is calc.price AND
// costs.view (the matrix probe above for calc.price, calc_rates_amounts, keeps alsoNeeds costs.view: never loosened).
describe('calc.price: sale right alone, cost right needs costs.view', () => {
  it('a role with calc.price only passes the sale gates and is refused every cost gate; with costs.view the cost gates open', async () => {
    const owner = ctx(A, 'owner');
    const role = (await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_role('Vendeur')::text AS id`)))[0]!.id;
    await t.asUser(owner, (q) => q('SELECT app.set_member_role($1, $2)', [A.userIds.rep, role]));
    const user = ctx(A, 'rep');
    const gate = async (sql: string, ai = false): Promise<string> => {
      try {
        await t.asUser(user, async (q) => {
          if (ai) await q(`SET LOCAL app.ai_channel = '1'`);
          return q(`DO $$ BEGIN PERFORM ${sql}; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'not_found' THEN RAISE; END IF; END $$`);
        });
        return 'allow';
      } catch (err) {
        return err instanceof Error && err.message.includes('forbidden_role') ? 'forbidden_role' : `error: ${String(err)}`;
      }
    };
    // the sale ops (calc.price alone) ...
    const preview = `app.calc_quote_preview(gen_random_uuid())`;
    const priceSet = `app.calc_price_set(gen_random_uuid(), 1, '{}'::jsonb)`;
    // ... and the quote ops (calc.price + sales.manage)
    const quoteOps = [`app.calc_to_quote(gen_random_uuid(), gen_random_uuid(), 1, false, NULL, NULL)`, `app.calc_update_quote(gen_random_uuid(), 1, false)`];
    const cost = [`app.calc_rates_amounts()`, `app.calc_price_lists(NULL)`, `app.calc_unvalued_items()`, `app.calc_costs_set(gen_random_uuid(), 1, '[]'::jsonb)`];
    const set = (codes: string[]) => t.asUser(owner, (q) => q('SELECT app.set_role_permissions($1, $2::text[])', [role, codes]));
    await set(['calc.price']);
    for (const s of [preview, priceSet]) expect([s, await gate(s)]).toEqual([s, 'allow']);
    for (const s of quoteOps) expect([s, await gate(s)]).toEqual([s, 'forbidden_role']); // no sales.manage
    for (const s of cost) expect([s, await gate(s)]).toEqual([s, 'forbidden_role']);
    expect([preview, await gate(preview, true)]).toEqual([preview, 'forbidden_role']); // AI channel
    await set(['calc.price', 'sales.manage']);
    for (const s of [preview, priceSet, ...quoteOps]) expect([s, await gate(s)]).toEqual([s, 'allow']);
    for (const s of cost) expect([s, await gate(s)]).toEqual([s, 'forbidden_role']);
    for (const s of [priceSet, ...quoteOps]) expect([s, await gate(s, true)]).toEqual([s, 'forbidden_role']);
    await set(['calc.price', 'sales.manage', 'costs.view']);
    for (const s of [preview, priceSet, ...quoteOps, ...cost]) expect([s, await gate(s)]).toEqual([s, 'allow']);
    await set(['calc.use']);
    expect([preview, await gate(preview)]).toEqual([preview, 'forbidden_role']);
  });
});
