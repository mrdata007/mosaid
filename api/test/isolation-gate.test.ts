// Gate 11 isolation test (SECURITY): proves that a registered test company (app.test_companies) can
// NEVER read or write a real (non-test) company's rows through ANY op family in REGISTRY or the MCP
// connector, and that clone-company / deleteTestCompany never copy into or mutate/delete a non-test
// company. Uses synthetic fictitious companies only (never live data or real secrets).
//
// Structure:
//   1. Static / structural invariants (run locally without any DB or PG16): 100% REGISTRY op-family
//      coverage, 100% MCP tool coverage, clone-company source & policy guards.
//   2. DB + API + MCP + clone-company isolation proofs (run on PGlite locally AND PG 16 in CI when
//      TEST_DATABASE_URL is set).
//   3. Multi-connection concurrent pool isolation (PG 16 ONLY via describe.skipIf(!onPg)).
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { isPayrollOp } from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, createInvoice, approveInvoiceText, postInvoice, serviceLine, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { instrumentBill } from '../../db/test/fixtures/issued-instruments.js';
import { makePasswordHasher } from '../src/auth/password.js';
import { makePinHasher } from '../src/auth/pin.js';
import { cloneCompany, deleteTestCompany } from '../src/cli/clone-company.js';
import {
  catalog,
  copyBusinessRows,
  deleteBusinessRows,
  deletionTables,
  prepareCopy,
  withoutBusinessTriggers,
} from '../src/cli/company-copy-data.js';
import { stageCompanyFiles } from '../src/cli/company-copy-files.js';
import { copyTables, skippedTables } from '../src/cli/company-copy-policy.js';
import { runIssueCredentials } from '../src/cli/issue-credentials.js';
import { pgPool, type DbPool } from '../src/db.js';
import { encryptStream, newDataKey, wrapKey } from '../src/files/crypto.js';
import { DRAFT_TOOL_OPS, READ_TOOL_OPS, TOOL_OPS } from '../src/mcp/tools.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { codeFor, countingHasher, ownerPhone, PEPPER, post } from './auth-helpers.js';
import { bearer, fakeSessions, onPg, poolFor, testConfig } from './helpers.js';
import { Browser, link, MCP, modern, toolText } from './mcp-helpers.js';

// -------------------------------------------------------------------------------------------------
// Representative probes covering 100% of op families in REGISTRY + explicit cross-tenant writes.
// -------------------------------------------------------------------------------------------------

interface RealSentinels {
  companyId: string;
  companyName: string;
  ownerUserId: string;
  otherUserId: string;
  deviceId: string;
  roleId: string;
  customer: string;
  supplier: string;
  item: string;
  unit: string;
  warehouse: string;
  product: string;
  step: string;
  employee: string;
  quote: string;
  order: string;
  delivery: string;
  invoice: string;
  payment: string;
  paymentProposal: string;
  bill: string;
  po: string;
  receipt: string;
  run: string;
  project: string;
  task: string;
  chantier: string;
  /** 1628: a group of REAL with one message. */
  teamChat: string;
  teamChatMessage: string;
  siteRequest: string;
  /** 1310: REAL's own Mosaid IA proposals (transfer, partner, filing), never decided from another company. */
  aiTransferDraft: string;
  aiPartnerDraft: string;
  aiFilingDraft: string;
  tender: string;
  guarantee: string;
  contract: string;
  decompte: string;
  driveFolder: string;
  driveDoc: string;
  opportunity: string;
  priceList: string;
  bankAccount: string;
  instrumentBook: string;
  instrumentLeaf: string;
  issuedInstrument: string;
  cashRecurring: string;
  payRun: string;
  notice: string;
  secretEmail: string;
  secretPhone: string;
  sentinelStrings: string[];
  sentinelIds: string[];
}

type ProbeExpect =
  /** Own-company list/status read (no foreign ID): must return HTTP 200 and never leak REAL data. */
  | 'own_200'
  /** Foreign-ID op expected to fail in SQL with a 4xx refusal (400/404/409, never 200, never 401/forbidden_role/invalid_input). */
  | 'foreign_refuse'
  /** Foreign-ID SELECT op whose RLS contract returns HTTP 200 with null or an empty collection. */
  | 'foreign_empty';

interface FamilyProbe {
  family: string;
  op: string;
  expect: ProbeExpect;
  payload: (r: RealSentinels) => Record<string, unknown>;
}

const FAMILY_PROBES: readonly FamilyProbe[] = [
  { family: 'account', op: 'account.get', expect: 'own_200', payload: () => ({}) },
  { family: 'accounting', op: 'accounting.dashboard', expect: 'own_200', payload: () => ({}) },
  { family: 'activities', op: 'activities.for_record', expect: 'foreign_refuse', payload: (r) => ({ recordType: 'customer', recordId: r.customer }) },
  { family: 'activity_types', op: 'activity_types.list', expect: 'own_200', payload: () => ({}) },
  { family: 'ai', op: 'ai.budget', expect: 'own_200', payload: () => ({}) },
  { family: 'ai_connections', op: 'ai_connections.list', expect: 'own_200', payload: () => ({}) },
  { family: 'ai_connectors', op: 'ai_connectors.settings', expect: 'own_200', payload: () => ({}) },
  // 1310: Mosaid IA drafts (transfer / partner / filing proposals); the foreign-id creates are in CROSS_TENANT_WRITES.
  { family: 'ai_drafts', op: 'ai_drafts.list', expect: 'own_200', payload: () => ({}) },
  // 1535: the agent is off on every company until companies.agent_actions is turned on: a foreign id -> 409 ai_disabled
  { family: 'agent', op: 'agent.action_get', expect: 'foreign_refuse', payload: (r) => ({ id: r.customer }) },
  // 1400-1407: Calculateur de devis (own-company reads; a foreign calculation answers not_found, api/test/calc.test.ts)
  { family: 'calc', op: 'calc.list', expect: 'own_200', payload: () => ({}) },
  { family: 'calc_templates', op: 'calc_templates.list', expect: 'own_200', payload: () => ({}) },
  { family: 'calc_libraries', op: 'calc_libraries.list', expect: 'own_200', payload: () => ({}) },
  { family: 'calc_rates', op: 'calc_rates.list', expect: 'own_200', payload: () => ({}) },
  { family: 'calc_settings', op: 'calc_settings.get', expect: 'own_200', payload: () => ({}) },
  // 1442: the proposals of Mosaid IA of the calculator (own company only; a foreign id is not found, calc-ai.test.ts)
  { family: 'calc_ai', op: 'calc_ai.drafts', expect: 'own_200', payload: () => ({}) },
  // 1579: Mosaid Capture (own-company list; foreign capture id is not_found, capture.test.ts / capture-http.test.ts)
  { family: 'capture', op: 'capture.list', expect: 'own_200', payload: () => ({}) },
  { family: 'ai_proposals', op: 'ai_proposals.list', expect: 'foreign_empty', payload: (r) => ({ tenderId: r.tender }) },
  { family: 'ai_tool_calls', op: 'ai_tool_calls.list', expect: 'own_200', payload: () => ({ limit: 20 }) },
  { family: 'amendments', op: 'amendments.list', expect: 'foreign_empty', payload: (r) => ({ contractId: r.contract }) },
  { family: 'attachements', op: 'attachements.list', expect: 'foreign_empty', payload: (r) => ({ contractId: r.contract }) },
  { family: 'attendance', op: 'attendance.list', expect: 'own_200', payload: () => ({}) },
  { family: 'bank_accounts', op: 'bank_accounts.list', expect: 'own_200', payload: () => ({}) },
  { family: 'bank_deposits', op: 'bank_deposits.list', expect: 'own_200', payload: () => ({}) },
  { family: 'bank_statements', op: 'bank_statements.list', expect: 'own_200', payload: () => ({}) },
  { family: 'barcodes', op: 'barcodes.list', expect: 'own_200', payload: () => ({}) },
  { family: 'batches', op: 'batches.list', expect: 'own_200', payload: () => ({}) },
  { family: 'bills', op: 'bills.get', expect: 'foreign_empty', payload: (r) => ({ billId: r.bill }) },
  { family: 'cash', op: 'cash.registers', expect: 'own_200', payload: () => ({}) },
  // W5-2 (1190-1192): the forecast is switched on for TEST in beforeAll so both ops reach their SQL.
  { family: 'cash_forecast', op: 'cash_forecast.get', expect: 'own_200', payload: () => ({ days: 30 }) },
  { family: 'cash_recurring', op: 'cash_recurring.list', expect: 'own_200', payload: () => ({ includeInactive: false }) },
  { family: 'chantiers', op: 'chantiers.get', expect: 'foreign_empty', payload: (r) => ({ projectId: r.chantier }) },
  { family: 'chatter', op: 'chatter.summary', expect: 'foreign_refuse', payload: (r) => ({ recordType: 'customer', recordId: r.customer }) },
  { family: 'checks', op: 'checks.waiting', expect: 'own_200', payload: () => ({}) },
  { family: 'collection', op: 'collection.prepare', expect: 'foreign_refuse', payload: (r) => ({ customerId: r.customer }) },
  { family: 'company', op: 'company.legal_get', expect: 'own_200', payload: () => ({}) },
  { family: 'company_qualifications', op: 'company_qualifications.list', expect: 'own_200', payload: () => ({}) },
  {
    family: 'contract_guarantees',
    op: 'contract_guarantees.save',
    expect: 'foreign_refuse',
    payload: (r) => ({ clientEventId: randomUUID(), contractId: r.contract, kind: 'autre', fields: { amountCentimes: 100 } }),
  },
  { family: 'contract_lines', op: 'contract_lines.list', expect: 'foreign_empty', payload: (r) => ({ contractId: r.contract }) },
  { family: 'contract_term_sets', op: 'contract_term_sets.list', expect: 'own_200', payload: () => ({}) },
  { family: 'contracts', op: 'contracts.get', expect: 'foreign_empty', payload: (r) => ({ contractId: r.contract }) },
  { family: 'credit_notes', op: 'credit_notes.return_lots', expect: 'foreign_refuse', payload: (r) => ({ invoiceId: r.invoice }) },
  { family: 'crm_lost_reasons', op: 'crm_lost_reasons.list', expect: 'own_200', payload: () => ({}) },
  { family: 'crm_stages', op: 'crm_stages.list', expect: 'own_200', payload: () => ({}) },
  { family: 'contact_classification', op: 'contact_classification.get', expect: 'foreign_refuse', payload: (r) => ({ kind: 'customer', id: r.customer }) },
  { family: 'contact_directory', op: 'contact_directory.list', expect: 'own_200', payload: () => ({}) },
  { family: 'crm_tags', op: 'crm_tags.list', expect: 'own_200', payload: () => ({}) },
  { family: 'crm_teams', op: 'crm_teams.list', expect: 'own_200', payload: () => ({}) },
  {
    family: 'customer_open_items',
    op: 'customer_open_items.add',
    expect: 'foreign_refuse',
    payload: (r) => ({ clientEventId: randomUUID(), customerId: r.customer, reference: 'ISO-PROBE', amountCentimes: 1000, date: '2026-01-15' }),
  },
  { family: 'customer_prices', op: 'customer_prices.list', expect: 'foreign_empty', payload: (r) => ({ customerId: r.customer }) },
  // 1601: money given back to a customer, on a customer of another company.
  { family: 'customer_refunds', op: 'customer_refunds.options', expect: 'foreign_refuse', payload: (r) => ({ customerId: r.customer }) },
  { family: 'customers', op: 'customers.get', expect: 'foreign_empty', payload: (r) => ({ customerId: r.customer }) },
  { family: 'decomptes', op: 'decomptes.get', expect: 'foreign_empty', payload: (r) => ({ decompteId: r.decompte }) },
  { family: 'deliveries', op: 'deliveries.get', expect: 'foreign_empty', payload: (r) => ({ deliveryNoteId: r.delivery }) },
  { family: 'delivery_returns', op: 'delivery_returns.list', expect: 'own_200', payload: () => ({}) },
  { family: 'delivery_zones', op: 'delivery_zones.list', expect: 'own_200', payload: () => ({}) },
  { family: 'devices', op: 'devices.list', expect: 'own_200', payload: () => ({}) },
  { family: 'discount_limits', op: 'discount_limits.list', expect: 'own_200', payload: () => ({}) },
  { family: 'drive', op: 'drive.record_documents', expect: 'foreign_empty', payload: (r) => ({ recordType: 'customer', recordId: r.customer }) },
  { family: 'drive_actions', op: 'drive_actions.list', expect: 'foreign_refuse', payload: (r) => ({ folderId: r.driveFolder, config: false }) },
  { family: 'drive_documents', op: 'drive_documents.get', expect: 'foreign_empty', payload: (r) => ({ id: r.driveDoc }) },
  { family: 'drive_events', op: 'drive_events.list', expect: 'own_200', payload: () => ({ limit: 20 }) },
  { family: 'drive_folders', op: 'drive_folders.get', expect: 'foreign_empty', payload: (r) => ({ id: r.driveFolder }) },
  { family: 'drive_tags', op: 'drive_tags.list', expect: 'own_200', payload: () => ({}) },
  { family: 'drive_versions', op: 'drive_versions.list', expect: 'foreign_empty', payload: (r) => ({ documentId: r.driveDoc }) },
  { family: 'employees', op: 'employees.list', expect: 'own_200', payload: () => ({}) },
  { family: 'enrolments', op: 'enrolments.list', expect: 'own_200', payload: () => ({}) },
  { family: 'expenses', op: 'expenses.list', expect: 'own_200', payload: () => ({}) },
  { family: 'finance_agent', op: 'finance_agent.status', expect: 'own_200', payload: () => ({}) },
  { family: 'finance_alerts', op: 'finance_alerts.list', expect: 'own_200', payload: () => ({ limit: 20, offset: 0 }) },
  { family: 'finance_letters', op: 'finance_letters.list', expect: 'own_200', payload: () => ({ limit: 20, offset: 0 }) },
  {
    family: 'fiscal',
    op: 'fiscal.set_customer',
    expect: 'foreign_refuse',
    payload: (r) => ({ id: r.customer, kind: 'PRIVATE_ASSUJETTI', publicProcurement: true, turnoverCentimes: null }),
  },
  { family: 'followers', op: 'followers.list', expect: 'foreign_refuse', payload: (r) => ({ recordType: 'customer', recordId: r.customer }) },
  { family: 'guarantees', op: 'guarantees.get', expect: 'foreign_empty', payload: (r) => ({ guaranteeId: r.guarantee }) },
  { family: 'holdbacks', op: 'holdbacks.list', expect: 'own_200', payload: () => ({ state: 'open' }) },
  { family: 'imports', op: 'imports.list', expect: 'own_200', payload: () => ({}) },
  { family: 'inbox', op: 'inbox.list', expect: 'own_200', payload: () => ({}) },
  { family: 'inbox_links', op: 'inbox_links.list', expect: 'own_200', payload: () => ({}) },
  { family: 'inbox_public', op: 'inbox_public.status', expect: 'own_200', payload: () => ({}) },
  { family: 'install_app', op: 'install_app.status', expect: 'own_200', payload: () => ({}) },
  { family: 'instrument_books', op: 'instrument_books.get', expect: 'foreign_refuse', payload: (r) => ({ id: r.instrumentBook }) },
  { family: 'instruments', op: 'instruments.list', expect: 'own_200', payload: () => ({}) },
  { family: 'invoices', op: 'invoices.get', expect: 'foreign_empty', payload: (r) => ({ invoiceId: r.invoice }) },
  { family: 'issued', op: 'issued.get', expect: 'foreign_refuse', payload: (r) => ({ id: r.issuedInstrument }) },
  { family: 'items', op: 'items.get', expect: 'foreign_empty', payload: (r) => ({ itemId: r.item }) },
  {
    family: 'leaves',
    op: 'leaves.void',
    expect: 'foreign_refuse',
    payload: (r) => ({ leafId: r.instrumentLeaf, state: 'spoiled', reason: 'Isolation probe' }),
  },
  { family: 'ledger', op: 'ledger.entries', expect: 'own_200', payload: () => ({ from: '2025-01-01', to: '2026-12-31' }) },
  { family: 'locations', op: 'locations.list', expect: 'own_200', payload: () => ({}) },
  { family: 'mail', op: 'mail.outbox_list', expect: 'own_200', payload: () => ({ limit: 20 }) },
  // 1627: Dossiers (a folder is a project)
  { family: 'marche_folders', op: 'marche_folders.get', expect: 'foreign_refuse', payload: (r) => ({ folderId: r.project }) },
  // 1628: Messages (the switch is on in both companies)
  { family: 'assistant_alerts', op: 'assistant_alerts.today', expect: 'own_200', payload: () => ({}) },
  { family: 'contact_sources', op: 'contact_sources.list', expect: 'own_200', payload: () => ({ view: 'new' }) },
  { family: 'team_chat', op: 'team_chat.thread', expect: 'foreign_refuse', payload: (r) => ({ chatId: r.teamChat }) },
  { family: 'marches_reco', op: 'marches_reco.profile_get', expect: 'own_200', payload: () => ({}) },
  { family: 'me', op: 'me.company', expect: 'own_200', payload: () => ({}) },
  { family: 'members', op: 'members.pick', expect: 'own_200', payload: () => ({ q: null }) },
  { family: 'money', op: 'money.weekly', expect: 'own_200', payload: () => ({}) },
  {
    family: 'notes',
    op: 'notes.post',
    expect: 'foreign_refuse',
    payload: (r) => ({ recordType: 'customer', recordId: r.customer, body: 'cross-tenant probe', clientEventId: randomUUID() }),
  },
  { family: 'notice_ai', op: 'notice_ai.get', expect: 'foreign_empty', payload: (r) => ({ noticeId: r.notice }) },
  { family: 'notices', op: 'notices.mine', expect: 'own_200', payload: () => ({}) },
  { family: 'onboarding', op: 'onboarding.status', expect: 'own_200', payload: () => ({}) },
  { family: 'opportunities', op: 'opportunities.get', expect: 'foreign_empty', payload: (r) => ({ opportunityId: r.opportunity }) },
  { family: 'orders', op: 'orders.get', expect: 'foreign_empty', payload: (r) => ({ orderId: r.order }) },
  { family: 'packagings', op: 'packagings.list', expect: 'own_200', payload: () => ({}) },
  { family: 'partners', op: 'partners.index', expect: 'own_200', payload: () => ({ kind: 'customers' }) },
  { family: 'payables', op: 'payables.aging', expect: 'own_200', payload: () => ({ asOf: '2026-12-31' }) },
  {
    family: 'payment_clocks',
    op: 'payment_clocks.save',
    expect: 'foreign_refuse',
    payload: (r) => ({ decompteId: r.decompte, filedOn: '2026-03-01' }),
  },
  { family: 'payments', op: 'payments.get', expect: 'foreign_empty', payload: (r) => ({ paymentId: r.payment }) },
  { family: 'payroll', op: 'payroll.employee_profile', expect: 'foreign_refuse', payload: (r) => ({ employeeId: r.employee }) },
  { family: 'people', op: 'people.list', expect: 'own_200', payload: () => ({}) },
  { family: 'plan', op: 'plan.status', expect: 'own_200', payload: () => ({}) },
  { family: 'portal', op: 'portal.contacts_list', expect: 'foreign_empty', payload: (r) => ({ customerId: r.customer }) },
  {
    family: 'price_list_rules',
    op: 'price_list_rules.save',
    expect: 'foreign_refuse',
    payload: (r) => ({ priceListId: r.priceList, itemId: r.item, minQty: 1, fixedPriceCentimes: 90 }),
  },
  { family: 'price_lists', op: 'price_lists.get', expect: 'foreign_empty', payload: (r) => ({ id: r.priceList }) },
  { family: 'prices', op: 'prices.for_line', expect: 'foreign_refuse', payload: (r) => ({ customerId: r.customer, lines: [{ itemId: r.item, qty: 1 }] }) },
  { family: 'products', op: 'products.get', expect: 'foreign_empty', payload: (r) => ({ productId: r.product }) },
  { family: 'project_lots', op: 'project_lots.list', expect: 'foreign_empty', payload: (r) => ({ projectId: r.chantier }) },
  { family: 'project_tags', op: 'project_tags.list', expect: 'own_200', payload: () => ({}) },
  { family: 'projects', op: 'projects.get', expect: 'foreign_empty', payload: (r) => ({ projectId: r.project }) },
  { family: 'public_buyers', op: 'public_buyers.list', expect: 'own_200', payload: () => ({}) },
  { family: 'public_payments', op: 'public_payments.list', expect: 'own_200', payload: () => ({ state: 'late' }) },
  { family: 'purchase_orders', op: 'purchase_orders.get', expect: 'foreign_empty', payload: (r) => ({ purchaseOrderId: r.po }) },
  { family: 'quotes', op: 'quotes.get', expect: 'foreign_empty', payload: (r) => ({ quoteId: r.quote }) },
  { family: 'receipts', op: 'receipts.get', expect: 'foreign_empty', payload: (r) => ({ receiptId: r.receipt }) },
  { family: 'receivables', op: 'receivables.aging', expect: 'own_200', payload: () => ({}) },
  { family: 'receptions', op: 'receptions.list', expect: 'foreign_empty', payload: (r) => ({ contractId: r.contract }) },
  { family: 'recovery', op: 'recovery.get', expect: 'own_200', payload: () => ({}) },
  { family: 'rep', op: 'rep.quote_get', expect: 'foreign_empty', payload: (r) => ({ quoteId: r.quote }) },
  { family: 'rep_scopes', op: 'rep_scopes.list', expect: 'own_200', payload: () => ({}) },
  { family: 'roles', op: 'roles.list', expect: 'own_200', payload: () => ({}) },
  { family: 'runs', op: 'runs.get', expect: 'foreign_empty', payload: (r) => ({ runId: r.run }) },
  { family: 'service_orders', op: 'service_orders.list', expect: 'foreign_empty', payload: (r) => ({ contractId: r.contract }) },
  { family: 'shopfloor', op: 'shopfloor.board', expect: 'own_200', payload: () => ({}) },
  { family: 'site_requests', op: 'site_requests.get', expect: 'foreign_empty', payload: (r) => ({ requestId: r.siteRequest }) },
  {
    family: 'site_stock',
    op: 'site_stock.use',
    expect: 'foreign_refuse',
    payload: (r) => ({ clientEventId: randomUUID(), projectId: r.chantier, itemId: r.item, qtyBase: 1 }),
  },
  {
    family: 'steps',
    op: 'steps.record',
    expect: 'foreign_refuse',
    payload: (r) => ({
      clientEventId: randomUUID(),
      runId: r.run,
      stepId: r.step,
      employeeId: r.employee,
      kind: 'start',
      deviceAt: new Date().toISOString(),
    }),
  },
  { family: 'stock', op: 'stock.items', expect: 'own_200', payload: () => ({}) },
  { family: 'stock_counts', op: 'stock_counts.list', expect: 'own_200', payload: () => ({}) },
  { family: 'stock_lots', op: 'stock_lots.list', expect: 'own_200', payload: () => ({}) },
  // the assistant's reports: grouped by supplier, so another company's supplier would show by id and name
  { family: 'supplier_invoices', op: 'supplier_invoices.aggregate', expect: 'own_200', payload: () => ({ rows: 'supplier' }) },
  {
    family: 'supplier_open_items',
    op: 'supplier_open_items.add',
    expect: 'foreign_refuse',
    payload: (r) => ({ clientEventId: randomUUID(), supplierId: r.supplier, reference: 'ISO-PROBE', amountCentimes: 1000, date: '2026-01-15' }),
  },
  { family: 'supplier_payments', op: 'supplier_payments.list', expect: 'own_200', payload: () => ({}) },
  { family: 'supplier_returns', op: 'supplier_returns.list', expect: 'own_200', payload: () => ({}) },
  { family: 'suppliers', op: 'suppliers.get', expect: 'foreign_empty', payload: (r) => ({ supplierId: r.supplier }) },
  { family: 'task_stages', op: 'task_stages.list', expect: 'foreign_empty', payload: (r) => ({ projectId: r.project }) },
  { family: 'tasks', op: 'tasks.get', expect: 'foreign_empty', payload: (r) => ({ taskId: r.task }) },
  {
    family: 'tender_history',
    op: 'tender_history.add_public',
    expect: 'foreign_refuse',
    // A notice id the caller cannot resolve must be refused (not_found), never written to the caller's history.
    payload: () => ({
      clientEventId: randomUUID(),
      decidedOn: '2026-01-15',
      nature: 'travaux',
      buyerName: 'Isolation probe buyer',
      object: 'Cross-tenant probe',
      estimateCentimes: 100000,
      winningAmountCentimes: 90000,
      noticeId: randomUUID(),
    }),
  },
  { family: 'tender_lines', op: 'tender_lines.list', expect: 'foreign_empty', payload: (r) => ({ tenderId: r.tender }) },
  {
    family: 'tender_lots',
    op: 'tender_lots.save',
    expect: 'foreign_refuse',
    payload: (r) => ({ tenderId: r.tender, lotNo: 99, object: 'Cross-tenant probe' }),
  },
  { family: 'tender_notices', op: 'tender_notices.status', expect: 'own_200', payload: () => ({}) },
  { family: 'tender_requirements', op: 'tender_requirements.list', expect: 'foreign_empty', payload: (r) => ({ tenderId: r.tender }) },
  { family: 'tender_templates', op: 'tender_templates.list', expect: 'own_200', payload: () => ({ nature: 'travaux' }) },
  { family: 'tenders', op: 'tenders.get', expect: 'foreign_empty', payload: (r) => ({ tenderId: r.tender }) },
  // 1130 (#276): the in-app terms (owner/member acceptance state of the own company; no foreign id).
  { family: 'terms', op: 'terms.pending', expect: 'own_200', payload: () => ({}) },
  { family: 'text_chat', op: 'text_chat.status', expect: 'own_200', payload: () => ({}) },
  { family: 'timesheets', op: 'timesheets.list', expect: 'own_200', payload: () => ({}) },
  { family: 'transfers', op: 'transfers.list', expect: 'own_200', payload: () => ({}) },
  { family: 'units', op: 'units.list', expect: 'own_200', payload: () => ({}) },
  { family: 'usages', op: 'usages.lots', expect: 'foreign_refuse', payload: (r) => ({ runId: r.run, itemId: r.item }) },
  { family: 'vat', op: 'vat.summary', expect: 'own_200', payload: () => ({ year: 2026, month: 1 }) },
  { family: 'vault', op: 'vault.expiring', expect: 'own_200', payload: () => ({ withinDays: 365 }) },
  { family: 'voice', op: 'voice.status', expect: 'own_200', payload: () => ({}) },
  { family: 'voice_chat', op: 'voice_chat.status', expect: 'own_200', payload: () => ({}) },
  // 1581/1584: WhatsApp sender links (own caller rows only; cross-tenant link revoke tested in db/api whatsapp.test.ts)
  { family: 'whatsapp', op: 'whatsapp.status', expect: 'own_200', payload: () => ({}) },
  { family: 'whatsapp', op: 'whatsapp.my_links', expect: 'own_200', payload: () => ({}) },
  { family: 'workers', op: 'workers.list', expect: 'own_200', payload: () => ({}) },
];

// Additional list reads (including newly merged ops from df8a4e27) for families whose primary probe was a targeted get.
const ADDITIONAL_LIST_PROBES: readonly { op: string; expect: ProbeExpect; payload: (r: RealSentinels) => Record<string, unknown> }[] = [
  { op: 'customers.list', expect: 'own_200', payload: () => ({}) },
  { op: 'customer_refunds.list', expect: 'foreign_empty', payload: (r) => ({ customerId: r.customer }) },
  { op: 'suppliers.list', expect: 'own_200', payload: () => ({}) },
  { op: 'items.list', expect: 'own_200', payload: () => ({}) },
  { op: 'items.names', expect: 'foreign_empty', payload: (r) => ({ ids: [r.item] }) },
  // 1310: REAL's proposals are never read from the test company (null).
  { op: 'ai_drafts.get', expect: 'foreign_empty', payload: (r) => ({ id: r.aiTransferDraft }) },
  { op: 'ai_drafts.get', expect: 'foreign_empty', payload: (r) => ({ id: r.aiFilingDraft }) },
  { op: 'products.list', expect: 'own_200', payload: () => ({}) },
  { op: 'quotes.list', expect: 'own_200', payload: () => ({}) },
  { op: 'expenses.aggregate', expect: 'own_200', payload: () => ({ rows: 'supplier' }) },
  { op: 'orders.list', expect: 'own_200', payload: () => ({}) },
  { op: 'deliveries.list', expect: 'own_200', payload: () => ({}) },
  { op: 'invoices.list', expect: 'own_200', payload: () => ({}) },
  { op: 'bills.list', expect: 'own_200', payload: () => ({}) },
  { op: 'purchase_orders.list', expect: 'own_200', payload: () => ({}) },
  { op: 'receipts.list', expect: 'own_200', payload: () => ({}) },
  { op: 'payments.list', expect: 'own_200', payload: () => ({}) },
  // 1300: proposed customer payments (list own; a REAL proposal reads null)
  { op: 'payments.proposals', expect: 'own_200', payload: () => ({ status: null }) },
  { op: 'payments.proposal_get', expect: 'foreign_empty', payload: (r) => ({ proposalId: r.paymentProposal }) },
  { op: 'chantiers.list', expect: 'own_200', payload: () => ({}) },
  { op: 'projects.list', expect: 'own_200', payload: () => ({}) },
  { op: 'tasks.list', expect: 'own_200', payload: () => ({}) },
  { op: 'site_requests.list', expect: 'own_200', payload: () => ({}) },
  { op: 'tenders.list', expect: 'own_200', payload: () => ({}) },
  { op: 'guarantees.list', expect: 'own_200', payload: () => ({}) },
  { op: 'contracts.list', expect: 'own_200', payload: () => ({}) },
  { op: 'assistant_alerts.get', expect: 'own_200', payload: () => ({}) },
  { op: 'team_chat.list', expect: 'own_200', payload: () => ({}) },
  { op: 'team_chat.people', expect: 'own_200', payload: () => ({}) },
  { op: 'team_chat.monitor_list', expect: 'own_200', payload: () => ({}) },
  { op: 'team_chat.monitor_log', expect: 'own_200', payload: () => ({}) },
  { op: 'team_chat.work', expect: 'own_200', payload: () => ({}) },
  { op: 'team_chat.work_people', expect: 'foreign_refuse', payload: (r) => ({ recordType: 'customer', recordId: r.customer }) },
  { op: 'chatter.thread', expect: 'foreign_refuse', payload: (r) => ({ recordType: 'marche_folder', recordId: r.project }) },
  { op: 'team_chat.get', expect: 'foreign_refuse', payload: (r) => ({ chatId: r.teamChat }) },
  { op: 'team_chat.monitor_thread', expect: 'foreign_refuse', payload: (r) => ({ chatId: r.teamChat }) },
  { op: 'marche_folders.list', expect: 'own_200', payload: () => ({}) },
  { op: 'marche_folders.expenses', expect: 'foreign_refuse', payload: (r) => ({ folderId: r.project }) },
  { op: 'marche_folders.products', expect: 'foreign_refuse', payload: (r) => ({ folderId: r.project }) },
  { op: 'marche_folders.invoices', expect: 'foreign_refuse', payload: (r) => ({ folderId: r.project }) },
  { op: 'contracts.dossier', expect: 'foreign_refuse', payload: (r) => ({ contractId: r.contract }) },
  { op: 'decomptes.list', expect: 'own_200', payload: () => ({}) },
  { op: 'drive_documents.list', expect: 'own_200', payload: () => ({}) },
  { op: 'drive_folders.list', expect: 'own_200', payload: () => ({ includeArchived: true }) },
  { op: 'drive_folders.roles', expect: 'own_200', payload: () => ({}) },
  { op: 'opportunities.list', expect: 'own_200', payload: () => ({}) },
  { op: 'price_lists.list', expect: 'own_200', payload: () => ({}) },
  { op: 'runs.list', expect: 'own_200', payload: () => ({}) },
  { op: 'instrument_books.list', expect: 'own_200', payload: () => ({}) },
  { op: 'issued.list', expect: 'own_200', payload: () => ({}) },
  { op: 'payroll.runs_list', expect: 'own_200', payload: () => ({}) },
  { op: 'payroll.payment_sources', expect: 'own_200', payload: () => ({}) },
  { op: 'payroll.advances_list', expect: 'own_200', payload: () => ({}) },
  { op: 'payroll.run_get', expect: 'foreign_refuse', payload: (r) => ({ runId: r.payRun }) },
  { op: 'payroll.run_payments_list', expect: 'foreign_refuse', payload: (r) => ({ runId: r.payRun }) },
  { op: 'payroll.transfer_batches_list', expect: 'foreign_empty', payload: (r) => ({ runId: r.payRun }) },
];

// Explicit cross-tenant mutation attempts passing REAL's actual entity UUIDs.
const CROSS_TENANT_WRITES: readonly { op: string; payload: (r: RealSentinels) => Record<string, unknown> }[] = [
  // 1310: an AI draft never names another company's store, item or document.
  {
    op: 'ai_drafts.transfer_create',
    payload: (r) => ({ clientEventId: randomUUID(), fromLocationId: r.warehouse, toLocationId: r.warehouse.replace(/.$/, (c) => (c === '0' ? '1' : '0')), lines: [{ itemId: r.item, qtyBase: 1 }] }),
  },
  { op: 'ai_drafts.filing_propose', payload: (r) => ({ clientEventId: randomUUID(), documentId: r.driveDoc, folderId: r.driveFolder }) },
  // REAL's own proposals, by id: never accepted, validated or refused from the test company.
  { op: 'ai_drafts.accept', payload: (r) => ({ id: r.aiPartnerDraft }) },
  { op: 'ai_drafts.accept', payload: (r) => ({ id: r.aiFilingDraft }) },
  { op: 'ai_drafts.accept_transfer', payload: (r) => ({ clientEventId: randomUUID(), id: r.aiTransferDraft }) },
  { op: 'ai_drafts.reject', payload: (r) => ({ id: r.aiTransferDraft }) },
  { op: 'ai_drafts.reject', payload: (r) => ({ id: r.aiPartnerDraft }) },
  { op: 'customers.update', payload: (r) => ({ customerId: r.customer, fields: { phone: '0522999999' } }) },
  { op: 'suppliers.update', payload: (r) => ({ supplierId: r.supplier, fields: { phone: '0522999998' } }) },
  {
    op: 'invoices.update',
    payload: (r) => ({ invoiceId: r.invoice, dueDate: '2027-01-31', lines: [{ description: 'Tamper', qty: 1, unitPriceCentimes: 100, vatRateBp: 2000 }] }),
  },
  { op: 'invoices.post', payload: (r) => ({ invoiceId: r.invoice }) },
  { op: 'invoices.cancel_draft', payload: (r) => ({ invoiceId: r.invoice }) },
  {
    op: 'quotes.update',
    payload: (r) => ({ quoteId: r.quote, lines: [{ description: 'Tamper', qty: 1, unitPriceCentimes: 100, vatRateBp: 2000 }] }),
  },
  { op: 'orders.cancel', payload: (r) => ({ orderId: r.order }) },
  { op: 'bills.update', payload: (r) => ({ billId: r.bill, header: { supplierRef: 'TAMPER' } }) },
  { op: 'bills.reject', payload: (r) => ({ billId: r.bill }) },
  {
    op: 'payments.record',
    payload: (r) => ({ clientEventId: randomUUID(), customerId: r.customer, method: 'transfer', amountCentimes: 100, paidOn: '2026-01-15' }),
  },
  {
    op: 'supplier_payments.record',
    payload: (r) => ({ clientEventId: randomUUID(), supplierId: r.supplier, method: 'transfer', amountCentimes: 100, paidOn: '2026-01-15' }),
  },
  {
    op: 'customer_refunds.record',
    payload: (r) => ({ clientEventId: randomUUID(), customerId: r.customer, method: 'transfer', amountCentimes: 100, refundedOn: '2026-01-15' }),
  },
  // 1300: propose on a REAL customer / invoice, confirm or reject a REAL proposal -> refused, nothing written.
  {
    op: 'payments.propose',
    payload: (r) => ({ clientEventId: randomUUID(), customerId: r.customer, method: 'transfer', amountCentimes: 100, paidOn: '2026-01-15', allocations: [{ documentId: r.invoice, amountCentimes: 100 }] }),
  },
  { op: 'payments.confirm_proposal', payload: (r) => ({ clientEventId: randomUUID(), proposalId: r.paymentProposal }) },
  { op: 'payments.reject_proposal', payload: (r) => ({ proposalId: r.paymentProposal }) },
  { op: 'people.rename', payload: (r) => ({ userId: r.otherUserId, displayName: 'Tampered' }) },
  { op: 'people.set_active', payload: (r) => ({ userId: r.otherUserId, active: false }) },
  { op: 'people.set_role', payload: (r) => ({ userId: r.otherUserId, roleId: r.roleId }) },
  { op: 'roles.rename', payload: (r) => ({ roleId: r.roleId, name: 'Tampered Role' }) },
  { op: 'devices.revoke', payload: (r) => ({ deviceId: r.deviceId }) },
  { op: 'employees.set_wage', payload: (r) => ({ employeeId: r.employee, hourlyCostCentimes: 1 }) },
  { op: 'bank_accounts.deactivate', payload: (r) => ({ clientEventId: randomUUID(), accountId: r.bankAccount }) },
  // W5-2 (1190): REAL's recurring cash line must not be edited or archived from TEST.
  {
    op: 'cash_recurring.update',
    payload: (r) => ({
      id: r.cashRecurring,
      label: 'Tampered',
      direction: 'in',
      amountCentimes: 1,
      category: 'other',
      frequency: 'monthly',
      dayOfMonth: 1,
      startOn: '2026-01-01',
      endOn: null,
    }),
  },
  { op: 'cash_recurring.archive', payload: (r) => ({ id: r.cashRecurring, active: false }) },
  { op: 'drive_documents.rename', payload: (r) => ({ id: r.driveDoc, name: 'Tampered' }) },
  { op: 'drive_documents.trash', payload: (r) => ({ id: r.driveDoc }) },
  { op: 'projects.update', payload: (r) => ({ projectId: r.project, fields: { description: 'Tampered' } }) },
  { op: 'tasks.update', payload: (r) => ({ taskId: r.task, fields: { priority: 1 } }) },
  { op: 'chantiers.update', payload: (r) => ({ projectId: r.chantier, fields: { city: 'Tampered' } }) },
  { op: 'tenders.update', payload: (r) => ({ tenderId: r.tender, fields: { place: 'Tampered' } }) },
  { op: 'team_chat.send', payload: (r) => ({ chatId: r.teamChat, clientEventId: randomUUID(), body: 'Tampered' }) },
  { op: 'team_chat.delete', payload: (r) => ({ messageId: r.teamChatMessage }) },
  { op: 'team_chat.group_rename', payload: (r) => ({ chatId: r.teamChat, title: 'Tampered' }) },
  { op: 'marche_folders.save', payload: (r) => ({ clientEventId: randomUUID(), folderId: r.project, fields: { title: 'Tampered' } }) },
  { op: 'marche_folders.archive', payload: (r) => ({ folderId: r.project, archived: true }) },
  { op: 'contracts.update', payload: (r) => ({ contractId: r.contract, fields: { object: 'Tampered' } }) },
  { op: 'opportunities.update', payload: (r) => ({ opportunityId: r.opportunity, fields: { city: 'Tampered' } }) },
  { op: 'stock.post', payload: (r) => ({ itemId: r.item, locationId: r.warehouse, type: 'receipt', qtyBase: 1, totalValueCentimes: 100 }) },
  {
    op: 'fiscal.set_company',
    payload: (r) => ({ id: r.companyId, kind: 'PRIVATE_ASSUJETTI', publicProcurement: true, turnoverCentimes: null, arfIssuedOn: null }),
  },
  { op: 'fiscal.set_supplier', payload: (r) => ({ id: r.supplier, kind: 'PRIVATE_ASSUJETTI', arfIssuedOn: null }) },
  {
    op: 'payroll.pay_terms_set',
    payload: (r) => ({
      clientEventId: randomUUID(),
      employeeId: r.employee,
      validFrom: '2026-01-01',
      payBasis: 'mois',
      amountCentimes: 100,
      timeSource: 'manual',
      seniorityStart: null,
      cimrMember: false,
      contractKind: 'cdi',
    }),
  },
  { op: 'payroll.rib_set', payload: (r) => ({ clientEventId: randomUUID(), employeeId: r.employee, rib: '0117 8000 0012 3456 7890 1296' }) },
  {
    op: 'payroll.advance_give',
    payload: (r) => ({
      clientEventId: randomUUID(),
      employeeId: r.employee,
      amountCentimes: 50000,
      givenOn: '2026-01-20',
      method: 'virement',
      bankAccountId: r.bankAccount,
      cashRegisterId: null,
      recoverMode: 'next',
      recoverCentimes: null,
      note: 'Cross-tenant probe',
    }),
  },
  {
    op: 'payroll.run_pay',
    payload: (r) => ({
      clientEventId: randomUUID(),
      runId: r.payRun,
      kind: 'wages',
      method: 'virement',
      paidOn: '2026-01-31',
      amountCentimes: 50000,
      bankAccountId: r.bankAccount,
      cashRegisterId: null,
      reference: 'ISO-PAY',
      note: null,
    }),
  },
  { op: 'issued.cancel', payload: (r) => ({ id: r.issuedInstrument, reason: 'Tamper' }) },
  { op: 'followers.add', payload: (r) => ({ recordType: 'customer', recordId: r.customer, userId: r.ownerUserId }) },
];

const PROBED_MCP_READ_TOOLS = [
  'mosaid_contexte',
  'rechercher',
  'lister',
  'consulter',
  'totaux',
  'creances_clients',
  'dettes_fournisseurs',
  'compta_tableau_de_bord',
  'tva_resume',
  'caisses',
  'paiements',
  'stock',
  'chantiers',
  'production',
  'projets',
  'marches',
  'search',
  'fetch',
] as const;

const PROBED_MCP_DRAFT_TOOLS = [
  'creer_devis_brouillon',
  'creer_demande_de_prix_brouillon',
  'proposer_facture_fournisseur',
  'creer_demande_chantier',
  'creer_reception_brouillon',
  'creer_transfert_brouillon',
  'proposer_classement_document',
  'creer_fiche_partenaire_brouillon',
  'creer_facture_brouillon',
  'proposer_encaissement_client',
] as const;

// -------------------------------------------------------------------------------------------------
// 1. Structural / static invariants (run locally without any DB or PG16).
// -------------------------------------------------------------------------------------------------

describe('Gate 11 static invariants (no DB required)', () => {
  it('FAMILY_PROBES covers 100% of op families in REGISTRY and every sampled op exists', () => {
    const registryFamilies = [...new Set([...REGISTRY.keys()].map((name) => name.split('.')[0]!))].sort();
    const probedFamilies = [...new Set(FAMILY_PROBES.map((p) => p.family))].sort();
    expect(probedFamilies).toEqual(registryFamilies);

    for (const probe of FAMILY_PROBES) {
      expect(REGISTRY.has(probe.op), `missing op ${probe.op}`).toBe(true);
      expect(probe.op.startsWith(`${probe.family}.`), `${probe.op} vs ${probe.family}`).toBe(true);
    }
    for (const extra of [...ADDITIONAL_LIST_PROBES, ...CROSS_TENANT_WRITES]) {
      expect(REGISTRY.has(extra.op), `missing op ${extra.op}`).toBe(true);
    }
  });

  it('MCP probe lists cover 100% of READ_TOOL_OPS and DRAFT_TOOL_OPS, with zero stepUp or payroll ops', () => {
    expect([...PROBED_MCP_READ_TOOLS].sort()).toEqual(Object.keys(READ_TOOL_OPS).sort());
    expect([...PROBED_MCP_DRAFT_TOOLS].sort()).toEqual(Object.keys(DRAFT_TOOL_OPS).sort());
    for (const [tool, ops] of Object.entries(TOOL_OPS)) {
      for (const op of ops) {
        expect(isPayrollOp(op), `${tool} must never map payroll op ${op}`).toBe(false);
        const entry = REGISTRY.get(op);
        if (entry) expect(entry.op.stepUp, `${tool} must never map stepUp op ${op}`).toBe(false);
      }
    }
  });

  it('clone-company source and policy enforce test-company registration, fresh UUID target, and sensitive-table exclusion', () => {
    const cliDir = fileURLToPath(new URL('../src/cli/', import.meta.url));
    const cloneSrc = readFileSync(join(cliDir, 'clone-company.ts'), 'utf8');
    const dataSrc = readFileSync(join(cliDir, 'company-copy-data.ts'), 'utf8');
    const filesSrc = readFileSync(join(cliDir, 'company-copy-files.ts'), 'utf8');

    // cloneCompany always generates a fresh UUID, refuses any existing company target, and never accepts a target UUID.
    expect(cloneSrc).toContain("throw new Error('Target is an existing company')");
    expect(cloneSrc).toContain('const id = randomUUID()');
    expect(cloneSrc).toMatch(/export async function cloneCompany\(db: Db, root: string, master: MasterKey \| null, sourceId: string, newName: string\)/);

    // Every cloned company is unconditionally registered in app.test_companies with origin = 'clone'.
    expect(dataSrc).toContain(`INSERT INTO app.test_companies(company_id, origin) VALUES ($1, 'clone')`);

    // deleteTestCompany requires BOTH app.test_companies membership AND the "(copie test)" suffix.
    expect(cloneSrc).toContain('JOIN app.test_companies t ON t.company_id=c.id');
    expect(cloneSrc).toContain(`endsWith('(copie test)')`);

    // reconcileFiles requires the clone's ownership mark before cleaning up a directory.
    expect(filesSrc).toContain(`const ownerMark = '.mosaid-test-copy'`);

    // Sensitive tables (test registry, memberships, devices, audit, mail_outbox, payroll) must never be in copyTables.
    const copied = new Set<string>(copyTables);
    for (const forbidden of [
      'app.test_companies',
      'memberships',
      'enrolled_devices',
      'audit_log',
      'mail_outbox',
      ...skippedTables['Payroll (personal pay data)'],
      ...skippedTables['Cheque and LCN register'],
    ]) {
      expect(copied.has(forbidden), `${forbidden} must never be copied`).toBe(false);
    }
  });
});

// -------------------------------------------------------------------------------------------------
// 2. Full DB + API + MCP + clone-company isolation proofs (PGlite locally & PG 16 in CI).
// -------------------------------------------------------------------------------------------------

function assertNoLeak(raw: string, label: string, r: RealSentinels): void {
  expect(raw, `${label}: leaked REAL companyId`).not.toContain(r.companyId);
  for (const id of r.sentinelIds) {
    expect(raw, `${label}: leaked REAL sentinel UUID ${id}`).not.toContain(id);
  }
  for (const text of r.sentinelStrings) {
    expect(raw, `${label}: leaked REAL sentinel text ${text}`).not.toContain(text);
  }
}

async function bytesOf(iter: AsyncIterable<Buffer>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of iter) chunks.push(chunk);
  return Buffer.concat(chunks);
}

describe('Gate 11 DB, op-family, MCP & clone-company isolation (PGlite / PG 16)', () => {
  let t: TestDb;
  let pool: DbPool;
  let app: FastifyInstance;
  let root: string;
  let realCo: InvoicingCo;
  let testCo: InvoicingCo;
  let mcpTestCo: InvoicingCo;
  let R: RealSentinels;
  let testToken = '';
  let mcpReadToken = '';
  let mcpDraftToken = '';
  let realDriveFileBytes: Buffer;
  let realDriveFileId = '';

  const PIN = '483920';
  const master = { id: 'gate11-master', key: newDataKey() };
  const pins = countingHasher(makePinHasher(PEPPER, { cost: 1024 }));

  const fingerprint = async (companyId: string) => {
    const tables = await catalog(t.db);
    const parts: string[] = [];
    for (const [name, columns] of tables) {
      const key = name === 'companies' ? 'id' : 'company_id';
      if (!columns.some((c) => c.name === key)) continue;
      parts.push(`SELECT '${name}' AS name, count(*)::int AS rows,
        md5(coalesce(string_agg(digest, '' ORDER BY digest), '')) AS hash
        FROM (SELECT md5(to_jsonb(r)::text) AS digest FROM ${name} r WHERE ${key} = $1) s`);
    }
    const rows = await t.asAdmin((q) => q<{ name: string; rows: number; hash: string }>(parts.join(' UNION ALL '), [companyId]));
    return Object.fromEntries(rows.map((row) => [row.name, { rows: row.rows, hash: row.hash }]));
  };

  const op = async (name: string, token: string, payload: object = {}) => {
    const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
    return { status: res.statusCode, raw: res.body, body: JSON.parse(res.body) as { data?: unknown; code?: string } };
  };

  beforeAll(async () => {
    t = await createTestDb();
    root = await mkdtemp(join(tmpdir(), 'mosaid-gate11-'));

    // Synthetic REAL (non-test) company: NEVER inserted into app.test_companies.
    const realName = 'SENTINEL_REAL_COMPANY_9F2A';
    realCo = await seedInvoicing(t, realName);
    const rid = realCo.co.companyId;
    await mkdir(join(root, rid), { recursive: true });

    // Synthetic TEST company: explicitly registered in app.test_companies (origin = 'seed').
    testCo = await seedInvoicing(t, 'Synthetic Test Company (copie test)');
    await t.asAdmin(async (q) => {
      await q(`UPDATE public.companies SET ai_connectors_allowed = false, voice_chat = false, voice_names = false, voice_listening = false, text_chat = false WHERE id = $1`, [
        testCo.co.companyId,
      ]);
      await q(`INSERT INTO app.test_companies (company_id, origin) VALUES ($1, 'seed')`, [testCo.co.companyId]);
      // Keep payroll & construction pack on TEST so payroll.* and construction ops reach their SQL under RLS.
      await q(`UPDATE public.companies SET construction_pack = true, plan_tier = 'marches' WHERE id = $1`, [testCo.co.companyId]);
    });
    await t.asUser(testCo.as('owner'), (q) => q('SELECT app.set_payroll_enabled(true)'));
    // W5-2 (1190): cash forecast on for TEST so cash_forecast.* / cash_recurring.* reach their SQL under RLS.
    await t.asUser(testCo.as('owner'), (q) => q('SELECT app.set_cash_forecast(true)'));

    // Synthetic company for defense-in-depth MCP isolation test (linked with MCP read+draft, then marked in app.test_companies).
    mcpTestCo = await seedInvoicing(t, 'Synthetic MCP Test Co (copie test)');

    // Populate REAL with distinctive sentinel rows across every domain.
    const secretEmail = 'sentinel.real.9f2a@private-client.invalid';
    const secretPhone = '+212698765432';
    const secretCustomerName = 'SENTINEL_CLIENT_9F2A';
    const secretSupplierName = 'SENTINEL_SUPPLIER_9F2A';
    const secretChantierName = 'SENTINEL_CHANTIER_9F2A';
    const secretProjectName = 'SENTINEL_PROJET_9F2A';
    const secretTenderRef = 'SENTINEL-AO-9F2A';
    const secretContractNum = 'SENTINEL-MARCHE-9F2A';
    const secretDocName = 'SENTINEL_DOC_9F2A';
    const secretOppName = 'SENTINEL_OPP_9F2A';
    const secretBillRef = 'SENTINEL-BILL-9F2A';

    await t.asAdmin(async (q) => {
      await q(`UPDATE public.companies SET construction_pack = true, plan_tier = 'marches' WHERE id = $1`, [rid]);
      await q(`UPDATE public.customers SET name = $1, email = $2, phone = $3 WHERE id = $4`, [
        secretCustomerName,
        secretEmail,
        secretPhone,
        realCo.p.customer,
      ]);
      await q(`UPDATE public.suppliers SET name = $1, phone = $2 WHERE id = $3`, [secretSupplierName, secretPhone, realCo.p.supplier]);
    });

    const asRealOwner = <T>(sql: string, params: unknown[] = []) =>
      t.asUser(realCo.as('owner'), (q) => q<T>(sql, params));

    await asRealOwner(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 50, 500000, 'test', NULL)`, [
      realCo.cat.wood,
      realCo.cat.warehouse,
    ]);
    await asRealOwner(`SELECT app.create_cash_register('SENTINEL_CAISSE_9F2A')`);

    const quote = (
      await asRealOwner<{ id: string }>(`SELECT app.create_quote($1, $2::jsonb)::text AS id`, [
        realCo.p.customer,
        JSON.stringify([{ description: 'SENTINEL_QUOTE_LINE_9F2A', qty: 2, unit_price_centimes: 50000, vat_rate_bp: 2000 }]),
      ])
    )[0]!.id;

    const order = (
      await asRealOwner<{ id: string }>(`SELECT app.create_sales_order($1, $2::jsonb)::text AS id`, [
        realCo.p.customer,
        JSON.stringify([{ item_id: realCo.cat.wood, qty: 2, unit_price_centimes: 5000, vat_rate_bp: 2000 }]),
      ])
    )[0]!.id;

    const delivery = (
      await asRealOwner<{ id: string }>(`SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS id`, [
        realCo.p.customer,
        JSON.stringify([{ item_id: realCo.cat.wood, qty: 1 }]),
        order,
        realCo.cat.warehouse,
      ])
    )[0]!.id;

    const invoice = await createInvoice(t, realCo.as('office'), realCo.p.customer, [serviceLine(180000)]);
    await approveInvoiceText(t, realCo, invoice);
    await postInvoice(t, realCo.as('office'), invoice);

    const payment = (
      await asRealOwner<{ id: string }>(
        `SELECT app.record_customer_payment($1, 'transfer', 60000, current_date, '{}'::jsonb, NULL, $2::jsonb)::text AS id`,
        [realCo.p.customer, JSON.stringify([{ document_id: invoice, amount_centimes: 60000 }])],
      )
    )[0]!.id;
    // 1300: a REAL proposed customer payment (Mosaid IA draft), still waiting for a person.
    const paymentProposal = (
      await asRealOwner<{ id: string }>(
        `SELECT app.propose_customer_payment_once($1, $2, 'transfer', 30000, current_date, '{}'::jsonb, $3::jsonb, NULL)::text AS id`,
        [randomUUID(), realCo.p.customer, JSON.stringify([{ document_id: invoice, amount_centimes: 30000 }])],
      )
    )[0]!.id;

    const po = (
      await asRealOwner<{ id: string }>(`SELECT app.create_purchase_order($1, $2::jsonb, NULL)::text AS id`, [
        realCo.p.supplier,
        JSON.stringify([{ item_id: realCo.cat.wood, unit_id: realCo.cat.piece, qty: 5, unit_price_centimes: 1200, vat_rate_bp: 2000 }]),
      ])
    )[0]!.id;

    const receipt = (
      await asRealOwner<{ id: string }>(`SELECT app.draft_receipt($1, $2, 'test/r.jpg', NULL, $3::jsonb, NULL)::text AS id`, [
        randomUUID(),
        realCo.p.supplier,
        JSON.stringify([{ item_id: realCo.cat.wood, unit_id: realCo.cat.piece, qty: 2 }]),
      ])
    )[0]!.id;

    const bill = await instrumentBill(t, realCo, 120000, 20000, 'GOODS', secretBillRef);

    const run = (await asRealOwner<{ id: string }>(`SELECT app.create_production_run($1, 2)::text AS id`, [realCo.prod.product]))[0]!.id;

    const project = (await asRealOwner<{ id: string }>(`SELECT app.create_project($1, 'test/p.jpg')::text AS id`, [secretProjectName]))[0]!.id;
    const task = (
      await asRealOwner<{ id: string }>(`SELECT app.task_create_once(gen_random_uuid(), $1, 'SENTINEL_TASK_9F2A', NULL, '{}'::jsonb)::text AS id`, [
        project,
      ])
    )[0]!.id;

    const chantier = (
      await asRealOwner<{ id: string }>(
        `SELECT app.create_chantier_once(gen_random_uuid(), NULL, $1, NULL, '{}'::jsonb, 'suivi', ARRAY['Gros œuvre'])::text AS id`,
        [secretChantierName],
      )
    )[0]!.id;
    await asRealOwner('SELECT app.set_company_team_chat(true)');
    await t.asUser(testCo.as('owner'), (q) => q('SELECT app.set_company_team_chat(true)'));
    const teamChat = (
      await asRealOwner<{ id: string }>(`SELECT app.team_chat_group_create(gen_random_uuid(), 'SENTINEL_CHAT_9F2A', ARRAY[$1::uuid])::text AS id`, [realCo.co.userIds.ventes])
    )[0]!.id;
    const teamChatMessage = (
      await asRealOwner<{ id: string }>(`SELECT app.team_chat_send($1, gen_random_uuid(), 'SENTINEL_MSG_9F2A', '{}', '{}')::text AS id`, [teamChat])
    )[0]!.id;
    const siteRequest = (
      await asRealOwner<{ id: string }>(
        `SELECT app.draft_site_request_once(gen_random_uuid(), $1, NULL, 'SENTINEL_REQ_9F2A', '[{"text":"Ciment","qty":5}]'::jsonb)::text AS id`,
        [chantier],
      )
    )[0]!.id;

    const tender = (
      await asRealOwner<{ id: string }>(`SELECT app.tender_create_once(gen_random_uuid(), $1::jsonb)::text AS id`, [
        JSON.stringify({
          reference: secretTenderRef,
          buyer_name: 'SENTINEL_BUYER_9F2A',
          object: 'SENTINEL_OBJ_9F2A',
          nature: 'travaux',
          submission_deadline: '2030-12-01T10:00',
          caution_centimes: 50000,
        }),
      ])
    )[0]!.id;
    const guarantee = (
      await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM public.guarantees WHERE company_id = $1 AND tender_id = $2`, [rid, tender]))
    )[0]!.id;

    const contract = (
      await asRealOwner<{ id: string }>(`SELECT app.contract_create_once(gen_random_uuid(), $1::jsonb)::text AS id`, [
        JSON.stringify({
          number: secretContractNum,
          object: 'SENTINEL_CONTRACT_OBJ_9F2A',
          nature: 'travaux',
          client_kind: 'public',
          customer_id: realCo.p.customer,
          approval_notified_on: '2026-01-05',
          execution_days: 90,
          lines: [{ kind: 'prix', price_no: '1', designation: 'Travaux', unit: 'm3', quantity: 10, unit_price_centimes: 5000, vat_rate_bp: 2000 }],
        }),
      ])
    )[0]!.id;

    const decompte = (
      await asRealOwner<{ id: string }>(`SELECT app.decompte_create_once(gen_random_uuid(), $1, '{"period_to":"2026-02-28"}'::jsonb)::text AS id`, [contract])
    )[0]!.id;

    const opportunity = (
      await asRealOwner<{ id: string }>(
        `SELECT app.opportunity_create_once(gen_random_uuid(), $1, NULL, jsonb_build_object('customer_id', $2::text))::text AS id`,
        [secretOppName, realCo.p.customer],
      )
    )[0]!.id;

    const priceList = (
      await asRealOwner<{ id: string }>(`SELECT app.save_price_list($1::jsonb)::text AS id`, [JSON.stringify({ name: 'SENTINEL_LIST_9F2A' })])
    )[0]!.id;

    // Encrypted Drive file + bank account + cheque book + payroll data on REAL.
    const dataKey = newDataKey();
    const kid = randomUUID();
    realDriveFileId = randomUUID();
    const drivePlain = Buffer.from('SENTINEL_DRIVE_CONTENT_9F2A');
    realDriveFileBytes = await bytesOf(encryptStream(Readable.from([drivePlain]), dataKey, realDriveFileId));
    await writeFile(join(root, rid, realDriveFileId), realDriveFileBytes);
    const driveSha = createHash('sha256').update(drivePlain).digest('hex');

    const bankAccount = randomUUID();
    const sealedRib = await bytesOf(
      encryptStream(Readable.from([Buffer.from('011780000099998888777766')]), dataKey, `mosaid-bank-rib-v1:${rid}:${bankAccount}`),
    );
    const notice = randomUUID();
    await t.asAdmin(async (q) => {
      await q(`INSERT INTO public.company_file_keys (company_id, id, wrapped_key) VALUES ($1, $2, $3)`, [
        rid,
        kid,
        wrapKey(master, rid, kid, dataKey),
      ]);
      await q(
        `INSERT INTO public.files (company_id, id, kind, mime, bytes, sha256, created_by, enc, key_id)
         VALUES ($1, $2, 'drive', 'text/plain', $3, $4, $5, 'aesgcm-v1', $6)`,
        [rid, realDriveFileId, drivePlain.length, driveSha, realCo.co.userIds.owner, kid],
      );
      await q(
        `INSERT INTO public.bank_accounts (company_id, id, label, bank_name, rib_key_id, rib_enc, rib_last4)
         VALUES ($1, $2, 'SENTINEL_BANK_9F2A', 'Banque Synthétique', $3, decode($4, 'hex'), '7766')`,
        [rid, bankAccount, kid, sealedRib.toString('hex')],
      );
      await q(
        `INSERT INTO public.tender_notices (id, portal_ref, portal_org, parse_status, official_url)
         VALUES ($1, '991122', 'gate11', 'illisible', 'https://www.marchespublics.gov.ma/test?refConsultation=991122&orgAcronyme=gate11')`,
        [notice],
      );
    });
    dataKey.fill(0);

    const driveFolder = (
      await asRealOwner<{ id: string }>(`SELECT app.drive_save_folder_once(gen_random_uuid(), NULL, NULL, 'SENTINEL_FOLDER_9F2A', '', 0)::text AS id`)
    )[0]!.id;
    const driveDoc = (
      await asRealOwner<{ id: string }>(
        `SELECT app.drive_create_document_once(gen_random_uuid(), $1, $2, $3, NULL, NULL, NULL, NULL, NULL)::text AS id`,
        [driveFolder, secretDocName, realDriveFileId],
      )
    )[0]!.id;
    const aiTransferDraft = (
      await asRealOwner<{ id: string }>(`SELECT app.ai_draft_transfer_create(gen_random_uuid(), $1, $2, $3::jsonb, 'SENTINEL_AIT_9F2A')::text AS id`, [
        realCo.cat.warehouse,
        realCo.cat.vehicle,
        JSON.stringify([{ item_id: realCo.cat.wood, qty_base: 1 }]),
      ])
    )[0]!.id;
    const aiPartnerDraft = (
      await asRealOwner<{ id: string }>(`SELECT app.ai_draft_partner_create(gen_random_uuid(), 'customer', 'SENTINEL_AIP_9F2A', '{}'::jsonb, NULL)::text AS id`)
    )[0]!.id;
    const aiFilingDraft = (
      await asRealOwner<{ id: string }>(`SELECT app.ai_draft_filing_propose(gen_random_uuid(), $1, NULL, '{}'::uuid[], 'customer', $2, NULL)::text AS id`, [
        driveDoc,
        realCo.p.customer,
      ])
    )[0]!.id;

    const instrumentBook = (
      await asRealOwner<{ id: string }>(`SELECT app.instrument_book_create($1::jsonb)::text AS id`, [
        { client_event_id: randomUUID(), bank_account_id: bankAccount, kind: 'cheque', first_number: '0000501', last_number: '0000502' },
      ])
    )[0]!.id;
    const issuedInstrument = (
      await asRealOwner<{ id: string }>(`SELECT app.issued_save($1::jsonb)::text AS id`, [
        {
          client_event_id: randomUUID(),
          book_id: instrumentBook,
          supplier_id: realCo.p.supplier,
          amount_centimes: 50000,
          issue_date: '2026-09-10',
          due_date: '2026-10-10',
          place: 'Rabat',
          allocations: [{ document_id: bill, amount_centimes: 50000 }],
        },
      ])
    )[0]!.id;
    const instrumentLeaf = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`SELECT id::text AS id FROM public.instrument_leaves WHERE company_id = $1 AND book_id = $2 ORDER BY number LIMIT 1`, [
          rid,
          instrumentBook,
        ]),
      )
    )[0]!.id;

    await asRealOwner(`SELECT app.set_payroll_enabled(true)`);
    await asRealOwner(`SELECT app.payroll_settings_set_once($1, '2026-01-01', NULL, NULL, NULL, NULL, false, 300, 600, NULL, NULL)`, [randomUUID()]);
    await asRealOwner(`SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01', 'jour', 25000, 'attendance', NULL, false, 'chantier')`, [
      randomUUID(),
      realCo.prod.e1,
    ]);
    const payRun = (await asRealOwner<{ id: string }>(`SELECT app.payroll_run_open_once($1, 2026, 1)::text AS id`, [randomUUID()]))[0]!.id;
    await asRealOwner(`SELECT app.payroll_run_compute($1)`, [payRun]);

    // W5-2 (1190): a REAL recurring cash line with a sentinel label (cross-tenant write target + leak sentinel).
    await asRealOwner(`SELECT app.set_cash_forecast(true)`);
    const cashRecurring = (
      await asRealOwner<{ id: string }>(
        `SELECT app.cash_recurring_create('SENTINEL_RECURRING_9F2A', 'out', 4321000, 'rent', 'monthly', 5, '2026-01-01'::date, NULL)::text AS id`,
      )
    )[0]!.id;

    R = {
      companyId: rid,
      companyName: realName,
      ownerUserId: realCo.co.userIds.owner,
      otherUserId: realCo.co.userIds.office,
      deviceId: realCo.co.deviceId,
      roleId: realCo.co.roleIds.ventes,
      customer: realCo.p.customer,
      supplier: realCo.p.supplier,
      item: realCo.cat.wood,
      unit: realCo.cat.piece,
      warehouse: realCo.cat.warehouse,
      product: realCo.prod.product,
      step: realCo.prod.s1,
      employee: realCo.prod.e1,
      quote,
      order,
      delivery,
      invoice,
      payment,
      paymentProposal,
      bill,
      po,
      receipt,
      run,
      project,
      task,
      chantier,
      teamChat,
      teamChatMessage,
      siteRequest,
      aiTransferDraft,
      aiPartnerDraft,
      aiFilingDraft,
      tender,
      guarantee,
      contract,
      decompte,
      driveFolder,
      driveDoc,
      opportunity,
      priceList,
      bankAccount,
      instrumentBook,
      instrumentLeaf,
      issuedInstrument,
      cashRecurring,
      payRun,
      notice,
      secretEmail,
      secretPhone,
      sentinelStrings: [
        realName,
        secretEmail,
        secretPhone,
        secretCustomerName,
        secretSupplierName,
        secretChantierName,
        secretProjectName,
        secretTenderRef,
        secretContractNum,
        secretDocName,
        secretOppName,
        secretBillRef,
        'SENTINEL_CAISSE_9F2A',
        'SENTINEL_BANK_9F2A',
        'SENTINEL_FOLDER_9F2A',
        'SENTINEL_LIST_9F2A',
        'SENTINEL_TASK_9F2A',
        'SENTINEL_BUYER_9F2A',
        'SENTINEL_AIT_9F2A',
        'SENTINEL_AIP_9F2A',
        'SENTINEL_RECURRING_9F2A',
      ],
      sentinelIds: [
        rid,
        realCo.co.userIds.owner,
        realCo.co.userIds.office,
        realCo.p.customer,
        realCo.p.supplier,
        realCo.cat.wood,
        realCo.prod.product,
        realCo.prod.e1,
        quote,
        order,
        delivery,
        invoice,
        payment,
        paymentProposal,
        bill,
        po,
        receipt,
        run,
        project,
        task,
        chantier,
        teamChat,
        teamChatMessage,
        siteRequest,
        aiTransferDraft,
        aiPartnerDraft,
        aiFilingDraft,
        tender,
        guarantee,
        contract,
        decompte,
        driveFolder,
        driveDoc,
        opportunity,
        priceList,
        bankAccount,
        instrumentBook,
        issuedInstrument,
        cashRecurring,
        payRun,
      ],
    };

    // Build API server with real DB sessions + MCP routes enabled.
    pool = poolFor(t, 4);
    app = buildServer({
      db: pool,
      config: testConfig({ logLevel: 'silent', pinPepper: PEPPER, mcp: MCP, filesMasterKey: master }),
      pins,
      logStream: new Writable({ write: (_c, _e, cb) => cb() }),
    });
    await app.ready();

    // Enrol & sign in TEST company owner with fresh PIN.
    const testOwner = await ownerPhone(t, app, testCo.co.companyId, testCo.co.userIds.owner, PIN);
    testToken = testOwner.token!;
    expect((await post(app, '/v1/auth/step-up', { pin: PIN }, testToken)).status).toBe(200);

    // Link MCP read+draft tokens on mcpTestCo BEFORE inserting mcpTestCo into app.test_companies (worst-case defense-in-depth).
    const mcpOwner = await ownerPhone(t, app, mcpTestCo.co.companyId, mcpTestCo.co.userIds.owner, PIN);
    expect((await post(app, '/v1/auth/step-up', { pin: PIN }, mcpOwner.token!)).status).toBe(200);
    expect(
      (await op('company.set_ai_connectors', mcpOwner.token!, { allowed: true, vendors: ['claude'], consentVersion: 'v1' })).status,
    ).toBe(200);
    expect((await op('company.set_ai_drafts', mcpOwner.token!, { allowed: true })).status).toBe(200);
    const enrolCode = await codeFor(app, mcpOwner.token!, mcpTestCo.co.userIds.owner);
    const b = new Browser(() => app);
    expect((await b.post('/v1/web/enrol', { code: enrolCode })).status).toBe(200);
    expect((await b.post('/v1/web/login', { pin: PIN })).status).toBe(200);
    mcpReadToken = (await link(app, b, { pin: PIN, drafts: false })).access;
    mcpDraftToken = (await link(app, b, { pin: PIN, drafts: true })).access;
    await t.asAdmin((q) => q(`INSERT INTO app.test_companies (company_id, origin) VALUES ($1, 'seed')`, [mcpTestCo.co.companyId]));
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await t?.db.close();
    if (root) await rm(root, { recursive: true, force: true });
  });

  // -----------------------------------------------------------------------------------------------
  // Boundary 1: app.test_companies & direct DB / RLS / outbound switch guards.
  // -----------------------------------------------------------------------------------------------

  it('app.test_companies boundary: TEST is registered, REAL is not, app_user cannot read/tamper it, and cross-company context yields 0 rows', async () => {
    const reg = await t.asAdmin((q) =>
      q<{ company_id: string }>(`SELECT company_id::text FROM app.test_companies WHERE company_id = ANY($1::uuid[])`, [
        [testCo.co.companyId, R.companyId],
      ]),
    );
    expect(reg.map((r) => r.company_id)).toEqual([testCo.co.companyId]);

    // app_user has zero privileges on app.test_companies (cannot delist TEST or enlist REAL).
    await expect(t.asUser(testCo.as('owner'), (q) => q('SELECT * FROM app.test_companies'))).rejects.toThrow(/permission denied/);
    await expect(
      t.asUser(testCo.as('owner'), (q) => q('DELETE FROM app.test_companies WHERE company_id = $1', [testCo.co.companyId])),
    ).rejects.toThrow(/permission denied/);
    await expect(
      t.asUser(testCo.as('owner'), (q) => q(`INSERT INTO app.test_companies (company_id) VALUES ($1)`, [R.companyId])),
    ).rejects.toThrow(/permission denied/);

    // Pointing app.company_id at REAL as TEST's owner resolves to NULL company and 0 rows on every checked table.
    const spoofed = { userId: testCo.co.userIds.owner, companyId: R.companyId };
    const ctx = await t.asUser(spoofed, (q) => q<{ c: string | null }>('SELECT app.current_company_id()::text AS c'));
    expect(ctx[0]?.c).toBeNull();
    for (const table of ['companies', 'customers', 'suppliers', 'invoices', 'employees', 'memberships', 'files', 'projects', 'tenders', 'contracts']) {
      const [row] = await t.asUser(spoofed, (q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM public.${table}`));
      expect(row?.n, `spoofed context saw rows in ${table}`).toBe(0);
    }

    // Outbound / AI / ledger switches are locked off on registered test companies by trigger guard_test_company_settings.
    await expect(
      t.asAdmin((q) => q('UPDATE public.companies SET ai_connectors_allowed = true WHERE id = $1', [testCo.co.companyId])),
    ).rejects.toThrow('test_company_connectors_disabled');
    await expect(
      t.asAdmin((q) => q('UPDATE public.companies SET voice_chat = true WHERE id = $1', [testCo.co.companyId])),
    ).rejects.toThrow('test_company_connectors_disabled');
    await expect(
      t.asAdmin((q) => q('UPDATE public.ledger_settings SET live = true, live_at = now() WHERE company_id = $1', [testCo.co.companyId])),
    ).rejects.toThrow('test_company_ledger_disabled');
    await expect(
      t.asAdmin((q) => q(`INSERT INTO public.mail_settings (company_id, master_on) VALUES ($1, true) ON CONFLICT (company_id) DO UPDATE SET master_on = true`, [testCo.co.companyId])),
    ).rejects.toThrow('test_company_delivery_disabled');

    // issue-credentials --new-test-owner refuses a non-test company.
    const messages: string[] = [];
    const code = await runIssueCredentials(['--company', R.companyId, '--new-test-owner', 'Intruder', '--confirm'], {
      openDb: async () => ({ ...t.db, close: async () => {} }),
      hasher: async () => makePasswordHasher(testConfig().pinPepper),
      appUrl: 'https://fixture.example',
      out: (line) => messages.push(line),
    });
    expect(code).toBe(1);
    expect(messages.join('\n')).toContain('registered test company');
  });

function isEmptyForeignRead(data: unknown): boolean {
  if (data === null) return true;
  if (Array.isArray(data)) return data.length === 0;
  if (typeof data === 'object' && data !== undefined) {
    const o = data as Record<string, unknown>;
    const keys = Object.keys(o);
    if (keys.length === 0) return true;
    if (Array.isArray(o.rows) && o.rows.length === 0 && (o.total === undefined || o.total === 0)) return true;
    if (Array.isArray(o.ids) && o.ids.length === 0 && keys.length === 1) return true;
    if ('reading' in o && o.reading === null && keys.length === 1) return true;
    if (Array.isArray(o.lines) && o.lines.length === 0 && Array.isArray(o.totals) && o.totals.length === 0) return true;
  }
  return false;
}

function checkProbeOutcome(
  opName: string,
  expected: ProbeExpect,
  res: { status: number; raw: string; body: { data?: unknown; code?: string } },
  r: RealSentinels,
  failures: string[],
): void {
  // No probe may ever crash (500), fail Zod validation (invalid_input), fail auth/PIN (401), or fail RBAC (forbidden_role).
  if (res.status === 500) failures.push(`${opName}: 500 ${res.raw}`);
  else if (res.status === 401) failures.push(`${opName}: 401 (never reached SQL) ${res.raw}`);
  else if (res.body.code === 'forbidden_role') failures.push(`${opName}: forbidden_role (never reached SQL) ${res.raw}`);
  else if (res.body.code === 'invalid_input') failures.push(`${opName}: invalid_input ${res.raw}`);
  else if (expected === 'own_200') {
    if (res.status !== 200) failures.push(`${opName} (own_200): got ${res.status} ${res.raw}`);
  } else if (expected === 'foreign_refuse') {
    if (res.status < 400 || res.status >= 500) failures.push(`${opName} (foreign_refuse): expected 4xx, got ${res.status} ${res.raw}`);
  } else if (res.status !== 200 || !isEmptyForeignRead(res.body.data)) {
    failures.push(`${opName} (foreign_empty): expected 200 empty/null, got ${res.status} ${res.raw.slice(0, 200)}`);
  }
  assertNoLeak(res.raw, opName, r);
}

  // -----------------------------------------------------------------------------------------------
  // Boundary 2: EVERY op family in REGISTRY + explicit cross-tenant write attacks.
  // -----------------------------------------------------------------------------------------------

  it('samples 100% of op families in REGISTRY + cross-tenant writes as TEST owner: strict status codes, zero REAL data leaked, zero REAL rows modified', async () => {
    const beforeReal = await fingerprint(R.companyId);

    // Refresh step-up PIN on TEST owner so stepUp ops pass the PIN gate and actually execute in PostgreSQL.
    expect((await post(app, '/v1/auth/step-up', { pin: PIN }, testToken)).status).toBe(200);

    const familyFailures: string[] = [];
    for (const probe of FAMILY_PROBES) {
      const res = await op(probe.op, testToken, probe.payload(R));
      checkProbeOutcome(probe.op, probe.expect, res, R, familyFailures);
    }

    const listFailures: string[] = [];
    for (const listProbe of ADDITIONAL_LIST_PROBES) {
      const res = await op(listProbe.op, testToken, listProbe.payload(R));
      checkProbeOutcome(listProbe.op, listProbe.expect, res, R, listFailures);
    }

    // Re-refresh PIN before high-risk cross-tenant write attacks: EVERY attack MUST return a 4xx DB refusal (never 200, never 401/forbidden_role).
    expect((await post(app, '/v1/auth/step-up', { pin: PIN }, testToken)).status).toBe(200);
    const writeFailures: string[] = [];
    for (const attack of CROSS_TENANT_WRITES) {
      const res = await op(attack.op, testToken, attack.payload(R));
      checkProbeOutcome(attack.op, 'foreign_refuse', res, R, writeFailures);
    }

    expect({ familyFailures, listFailures, writeFailures }).toEqual({
      familyFailures: [],
      listFailures: [],
      writeFailures: [],
    });

    const afterReal = await fingerprint(R.companyId);
    expect(afterReal).toEqual(beforeReal);
  }, 120_000);

  // -----------------------------------------------------------------------------------------------
  // Boundary 3: MCP connector isolation (trigger block + defense-in-depth across all 22 MCP tools).
  // -----------------------------------------------------------------------------------------------

  it('MCP connector: a registered test company cannot enable AI connectors via API', async () => {
    expect((await post(app, '/v1/auth/step-up', { pin: PIN }, testToken)).status).toBe(200);
    const res = await op('company.set_ai_connectors', testToken, { allowed: true, vendors: ['claude'], consentVersion: 'v1' });
    expect(res.status).toBeGreaterThanOrEqual(400);

    const [row] = await t.asAdmin((q) =>
      q<{ ok: boolean }>(`SELECT auth._may_connect($1, $2, 'claude') AS ok`, [testCo.co.companyId, testCo.co.userIds.owner]),
    );
    expect(row?.ok).toBe(false);
  });

  it('MCP connector defense-in-depth: ALL 18 read tools and ALL 4 draft tools on a test company cannot read or write ANY REAL row', async () => {
    const beforeReal = await fingerprint(R.companyId);

    const callMcp = async (token: string, name: string, args: Record<string, unknown> = {}) => {
      const r = await modern(app, token, 'tools/call', { name, arguments: args });
      expect(r.status, `MCP ${name} HTTP status`).toBe(200);
      assertNoLeak(r.raw, `MCP ${name}`, R);
      return toolText(r);
    };

    // 1. mosaid_contexte reports mcpTestCo, never REAL.
    const ctx = await callMcp(mcpReadToken, 'mosaid_contexte', {});
    expect(ctx.isError).toBe(false);
    expect((ctx.structured as { societe: { id: string } }).societe.id).toBe(mcpTestCo.co.companyId);

    // 2. Broad read tools & searches targeting REAL sentinel strings.
    await callMcp(mcpReadToken, 'rechercher', { type: 'clients', texte: 'SENTINEL' });
    await callMcp(mcpReadToken, 'lister', { type: 'factures' });
    await callMcp(mcpReadToken, 'totaux', { type: 'factures' });
    await callMcp(mcpReadToken, 'creances_clients', {});
    await callMcp(mcpReadToken, 'dettes_fournisseurs', {});
    await callMcp(mcpReadToken, 'compta_tableau_de_bord', {});
    await callMcp(mcpReadToken, 'tva_resume', { annee: 2026, mois: 1 });
    await callMcp(mcpReadToken, 'caisses', {});
    await callMcp(mcpReadToken, 'paiements', { sens: 'clients' });
    await callMcp(mcpReadToken, 'stock', { vue: 'articles' });
    await callMcp(mcpReadToken, 'chantiers', {});
    await callMcp(mcpReadToken, 'production', {});
    await callMcp(mcpReadToken, 'projets', {});
    await callMcp(mcpReadToken, 'marches', {});
    await callMcp(mcpReadToken, 'search', { query: 'SENTINEL' });

    // 3. Direct-by-ID consulter & fetch tools targeting REAL's actual sentinel UUIDs: all refused/not found.
    const targetedReads: [string, string][] = [
      ['clients', R.customer],
      ['fournisseurs', R.supplier],
      ['articles', R.item],
      ['produits', R.product],
      ['devis', R.quote],
      ['commandes', R.order],
      ['factures', R.invoice],
      ['factures_fournisseurs', R.bill],
      ['bons_de_commande', R.po],
      ['livraisons', R.delivery],
      ['receptions', R.receipt],
      ['chantiers', R.chantier],
      ['documents', R.driveDoc],
      ['demandes_chantier', R.siteRequest],
      ['ordres_fabrication', R.run],
    ];
    for (const [type, id] of targetedReads) {
      const c = await callMcp(mcpReadToken, 'consulter', { type, id });
      expect(c.isError, `MCP consulter(${type}, REAL) should fail`).toBe(true);
      const f = await callMcp(mcpReadToken, 'fetch', { id: `${type}:${id}` });
      expect(f.isError, `MCP fetch(${type}:REAL) should fail`).toBe(true);
    }

    // 4. ALL 4 MCP draft tools targeting REAL's entity UUIDs:
    //    - quote / PO / site_request must fail outright (isError: true);
    //    - proposer_facture_fournisseur allows unknown suppliers by dropping supplier_id to NULL with
    //      check_reason = 'no_supplier' strictly inside mcpTestCo (never linking R.supplier or touching REAL).
    const strictRejectDraftCalls: [string, Record<string, unknown>][] = [
      [
        'creer_devis_brouillon',
        { clientId: R.customer, lignes: [{ description: 'Cross-tenant', quantite: 1, prixUnitaireCentimes: 1000, tauxTvaBp: 2000 }], reference: 'iso-q' },
      ],
      [
        'creer_demande_de_prix_brouillon',
        { fournisseurId: R.supplier, lignes: [{ articleId: R.item, uniteId: R.unit, quantite: 1, prixUnitaireCentimes: 1000, tauxTvaBp: 2000 }], reference: 'iso-po' },
      ],
      [
        'creer_demande_chantier',
        { chantierId: R.chantier, lignes: [{ texte: 'Cross-tenant', quantite: 1 }], reference: 'iso-sr' },
      ],
      // 1310: a transfer / filing proposal naming REAL's rows is refused inside the test company.
      ['creer_transfert_brouillon', { depuisMagasinId: R.warehouse, versMagasinId: R.warehouse, lignes: [{ articleId: R.item, quantite: 1 }], reference: 'iso-tr' }],
      ['proposer_classement_document', { documentId: R.driveDoc, dossierId: R.driveFolder, reference: 'iso-fd' }],
      [
        'creer_facture_brouillon',
        { clientId: R.customer, lignes: [{ description: 'Cross-tenant', quantite: 1, prixUnitaireCentimes: 1000, tauxTvaBp: 2000 }], reference: 'iso-inv' },
      ],
      [
        'proposer_encaissement_client',
        { clientId: R.customer, montantCentimes: 1000, date: '2026-01-15', moyen: 'virement', factures: [{ factureId: R.invoice, montantCentimes: 1000 }], reference: 'iso-pay' },
      ],
    ];
    for (const [tool, args] of strictRejectDraftCalls) {
      const d = await callMcp(mcpDraftToken, tool, args);
      expect(d.isError, `MCP draft ${tool} targeting REAL must fail`).toBe(true);
    }

    const billDraft = await callMcp(mcpDraftToken, 'proposer_facture_fournisseur', {
      fournisseurId: R.supplier,
      referenceFournisseur: 'ISO-BILL',
      totalTtcCentimes: 12000,
      tvaCentimes: 2000,
      reference: 'iso-b',
    });
    if (!billDraft.isError) {
      const createdId = String((billDraft.structured as { id: string }).id);
      const [row] = await t.asAdmin((q) =>
        q<{ company_id: string; supplier_id: string | null; status: string; check_reason: string | null }>(
          `SELECT company_id::text, supplier_id::text, status, check_reason FROM public.supplier_invoices WHERE id = $1`,
          [createdId],
        ),
      );
      expect(row).toEqual({
        company_id: mcpTestCo.co.companyId,
        supplier_id: null,
        status: 'needs_check',
        check_reason: 'no_supplier',
      });
    }

    // 1310: a draft receipt naming REAL's supplier / item either fails or stays inside mcpTestCo without REAL's supplier
    // (app.draft_receipt keeps content problems with needs_check, as the bill above).
    const receiptDraft = await callMcp(mcpDraftToken, 'creer_reception_brouillon', {
      fournisseurId: R.supplier,
      lignes: [{ articleId: R.item, quantite: 1 }],
      reference: 'iso-rc',
    });
    if (!receiptDraft.isError) {
      const createdId = String((receiptDraft.structured as { id: string }).id);
      const [row] = await t.asAdmin((q) =>
        q<{ company_id: string; supplier_id: string | null }>(`SELECT company_id::text, supplier_id::text FROM public.receipts WHERE id = $1`, [createdId]),
      );
      expect(row).toEqual({ company_id: mcpTestCo.co.companyId, supplier_id: null });
    }

    expect(await fingerprint(R.companyId)).toEqual(beforeReal);
  }, 120_000);

  // -----------------------------------------------------------------------------------------------
  // Boundary 4: clone-company & deleteTestCompany invariants (all directions).
  // -----------------------------------------------------------------------------------------------

  it('clone-company refuses copying into any existing non-test company (test->non-test, non-test->non-test), deleteTestCompany refuses non-test companies, and copyBusinessRows isolates & masks copies', async () => {
    const beforeReal = await fingerprint(R.companyId);

    // Direction A: copying INTO an existing non-test company is refused (both test -> non-test and non-test -> non-test).
    for (const src of [testCo.co.companyId, R.companyId]) {
      for (const target of [R.companyName, `  ${R.companyName.toLowerCase()}  `, R.companyId]) {
        await expect(cloneCompany(t.db, root, master, src, target)).rejects.toThrow('Target is an existing company');
      }
    }
    expect(await fingerprint(R.companyId)).toEqual(beforeReal);

    // Direction B: deleteTestCompany refuses REAL and refuses any unregistered company even if named "(copie test)".
    await expect(deleteTestCompany(t.db, root, R.companyId)).rejects.toThrow('registered test company');
    const [unreg] = await t.asAdmin((q) =>
      q<{ id: string }>(`INSERT INTO public.companies (name) VALUES ('Unregistered Non-Test (copie test)') RETURNING id::text AS id`),
    );
    await expect(deleteTestCompany(t.db, root, unreg!.id)).rejects.toThrow('registered test company');
    expect(await t.asAdmin((q) => q(`SELECT id FROM public.companies WHERE id = $1`, [unreg!.id]))).toHaveLength(1);

    // Direction C: DB + file-staging copy pipeline (works on Windows and Linux without directory fsync):
    // non-test -> new copy always registers target in app.test_companies (origin='clone'), strips seats/devices/
    // payroll/cheques, masks contacts, disables outbound switches, remaps UUIDs, and never mutates REAL.
    const targetId = randomUUID();
    const stageDir = join(root, 'stage-' + targetId);
    await mkdir(join(stageDir, 'files'), { recursive: true });
    await t.db.exec('BEGIN');
    try {
      const tables = await catalog(t.db);
      await prepareCopy(t.db, R.companyId, targetId);
      const copiedFiles = await stageCompanyFiles(t.db, root, stageDir, R.companyId, targetId, master);
      expect(copiedFiles).toBeGreaterThanOrEqual(1);
      const written = ['companies', ...copyTables, 'ai_budgets', 'mail_settings', 'company_file_keys', 'face_placeholders'];
      await withoutBusinessTriggers(t.db, written, async () => {
        await copyBusinessRows(t.db, tables, R.companyId, targetId, 'DB Staged Clone (copie test)');
        await t.db.query('SELECT app._vat_2026_test_company_rates($1)', [targetId]);
      });
      await t.db.exec('COMMIT');
    } catch (err) {
      await t.db.exec('ROLLBACK');
      throw err;
    }

    expect(await fingerprint(R.companyId)).toEqual(beforeReal);

    const [cloneReg] = await t.asAdmin((q) =>
      q<{ origin: string }>(`SELECT origin FROM app.test_companies WHERE company_id = $1`, [targetId]),
    );
    expect(cloneReg).toEqual({ origin: 'clone' });

    const cloneFp = await fingerprint(targetId);
    for (const mustBeZero of [
      'memberships',
      'enrolled_devices',
      'audit_log',
      'mail_outbox',
      'instrument_books',
      'issued_instruments',
      ...skippedTables['Payroll (personal pay data)'],
    ]) {
      expect(cloneFp[mustBeZero]!.rows, `cloned ${mustBeZero} must be 0`).toBe(0);
    }

    const [cloneFlags] = await t.asAdmin((q) =>
      q<{
        ai_connectors_allowed: boolean;
        ai_drafts_allowed: boolean;
        voice_chat: boolean;
        text_chat: boolean;
        payroll_enabled: boolean;
        payroll_opt_out: boolean;
      }>(
        `SELECT ai_connectors_allowed, ai_drafts_allowed, voice_chat, text_chat, payroll_enabled, payroll_opt_out
           FROM public.companies WHERE id = $1`,
        [targetId],
      ),
    );
    expect(cloneFlags).toEqual({
      ai_connectors_allowed: false,
      ai_drafts_allowed: false,
      voice_chat: false,
      text_chat: false,
      payroll_enabled: false,
      payroll_opt_out: true,
    });

    const cloneCustomers = await t.asAdmin((q) =>
      q<{ id: string; email: string | null; phone: string | null }>(`SELECT id::text, email, phone FROM public.customers WHERE company_id = $1`, [
        targetId,
      ]),
    );
    expect(cloneCustomers.length).toBeGreaterThan(0);
    for (const c of cloneCustomers) {
      expect(c.id).not.toBe(R.customer);
      expect(c.email).not.toBe(R.secretEmail);
      expect(c.phone).not.toBe(R.secretPhone);
    }
    const cloneInvoices = await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM public.invoices WHERE company_id = $1`, [targetId]));
    expect(cloneInvoices.map((i) => i.id)).not.toContain(R.invoice);

    // Clean up staged clone DB rows and verify REAL stays untouched.
    await t.db.exec('BEGIN');
    try {
      const delTables = deletionTables(await catalog(t.db));
      await withoutBusinessTriggers(t.db, ['companies', ...delTables], () => deleteBusinessRows(t.db, delTables, targetId));
      await t.db.exec('COMMIT');
    } catch (err) {
      await t.db.exec('ROLLBACK');
      throw err;
    }
    expect(await t.asAdmin((q) => q(`SELECT id FROM public.companies WHERE id = $1`, [targetId]))).toEqual([]);
    expect(await readFile(join(root, R.companyId, realDriveFileId))).toEqual(realDriveFileBytes);
    expect(await fingerprint(R.companyId)).toEqual(beforeReal);
  }, 120_000);

  // Full cloneCompany / deleteTestCompany including POSIX directory fsync (beginFiles/publishFiles/reconcileFiles).
  // Windows NTFS raises EPERM on directory fsync; CI (Linux) runs this in both PGlite and PG 16 jobs.
  it.skipIf(process.platform === 'win32')(
    'end-to-end cloneCompany and deleteTestCompany (POSIX fsync): test->new and non-test->new clones register in app.test_companies and leave REAL untouched',
    async () => {
      const beforeReal = await fingerprint(R.companyId);

      // test -> new always creates a brand-new registered test company (origin = 'clone').
      const testClone = await cloneCompany(t.db, root, master, testCo.co.companyId, 'Clone Of Test (copie test)');
      expect(testClone.id).not.toBe(testCo.co.companyId);
      expect(testClone.id).not.toBe(R.companyId);
      const [testCloneReg] = await t.asAdmin((q) =>
        q<{ origin: string }>(`SELECT origin FROM app.test_companies WHERE company_id = $1`, [testClone.id]),
      );
      expect(testCloneReg).toEqual({ origin: 'clone' });
      await deleteTestCompany(t.db, root, testClone.id);
      expect(await fingerprint(R.companyId)).toEqual(beforeReal);

      // non-test -> new masked test copy leaves REAL untouched and deletes cleanly.
      const realClone = await cloneCompany(t.db, root, master, R.companyId, 'Masked Clone Of Real (copie test)');
      expect(realClone.id).not.toBe(R.companyId);
      expect(await fingerprint(R.companyId)).toEqual(beforeReal);
      const [realCloneReg] = await t.asAdmin((q) =>
        q<{ origin: string }>(`SELECT origin FROM app.test_companies WHERE company_id = $1`, [realClone.id]),
      );
      expect(realCloneReg).toEqual({ origin: 'clone' });

      await deleteTestCompany(t.db, root, realClone.id);
      expect(await t.asAdmin((q) => q(`SELECT id FROM public.companies WHERE id = $1`, [realClone.id]))).toEqual([]);
      expect(await readdir(root)).not.toContain(realClone.id);
      expect(await readFile(join(root, R.companyId, realDriveFileId))).toEqual(realDriveFileBytes);
      expect(await fingerprint(R.companyId)).toEqual(beforeReal);
    },
    120_000,
  );
});

// -------------------------------------------------------------------------------------------------
// 3. PG 16-only multi-connection concurrent pool isolation (TEST vs REAL).
// -------------------------------------------------------------------------------------------------

describe.skipIf(!onPg)('Gate 11 PG 16 concurrent pool isolation (TEST vs REAL)', () => {
  let t: TestDb;
  let realCo: InvoicingCo;
  let testCo: InvoicingCo;

  beforeAll(async () => {
    t = await createTestDb();
    realCo = await seedInvoicing(t, 'PG16_SENTINEL_REAL_CO');
    testCo = await seedInvoicing(t, 'PG16 Test Co (copie test)');
    await t.asAdmin(async (q) => {
      await q(`INSERT INTO app.test_companies (company_id, origin) VALUES ($1, 'clone')`, [testCo.co.companyId]);
      await q(`UPDATE public.customers SET name = 'PG16_SENTINEL_CUSTOMER' WHERE id = $1`, [realCo.p.customer]);
    });
  });

  afterAll(async () => {
    await t?.db.close();
  });

  it('100 interleaved concurrent requests across a 4-connection pool never leak REAL rows to TEST', async () => {
    const pool = pgPool(t.url as string, 4);
    const app = buildServer({
      db: pool,
      config: testConfig(),
      sessions: fakeSessions({
        real: { userId: realCo.co.userIds.owner, companyId: realCo.co.companyId, deviceId: realCo.co.deviceId },
        test: { userId: testCo.co.userIds.owner, companyId: testCo.co.companyId, deviceId: testCo.co.deviceId },
      }),
    });
    await app.ready();
    try {
      const reqs = Array.from({ length: 100 }, (_, i) => ({ who: i % 2 === 0 ? 'test' : 'real', op: i % 4 < 2 ? 'me.company' : 'customers.list' }));
      const answers = await Promise.all(
        reqs.map(async (r) => {
          const res = await app.inject({ method: 'POST', url: `/v1/op/${r.op}`, headers: bearer(r.who), payload: {} });
          return { ...r, status: res.statusCode, raw: res.body };
        }),
      );
      for (const a of answers) {
        expect(a.status).toBe(200);
        if (a.who === 'test') {
          expect(a.raw).not.toContain(realCo.co.companyId);
          expect(a.raw).not.toContain(realCo.p.customer);
          expect(a.raw).not.toContain('PG16_SENTINEL_REAL_CO');
          expect(a.raw).not.toContain('PG16_SENTINEL_CUSTOMER');
        } else if (a.op === 'me.company') {
          expect(a.raw).toContain(realCo.co.companyId);
          expect(a.raw).not.toContain(testCo.co.companyId);
        }
      }
    } finally {
      await app.close();
      await pool.end();
    }
  });
});
