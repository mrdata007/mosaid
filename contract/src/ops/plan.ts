// The company's plan (0060, plan 4b Brief T): free trial -> read-only -> blocked; active; locked.
// The API applies access itself (api/src/executor.ts): read_only -> every write answers 403
// account_read_only; blocked -> only PLAN_BLOCKED_ALLOW runs, everything else 403 account_blocked.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Rib } from '../rib.js';

export const PLAN_TIERS = ['atelier', 'pro', 'marches'] as const;
export const PlanTier = z.enum(PLAN_TIERS);
export type PlanTierValue = z.infer<typeof PlanTier>;

export const PlanState = z.enum(['trial', 'active', 'locked']);
export const PlanAccess = z.enum(['full', 'read_only', 'blocked']);

/** 1391: how often a company pays (yearly = 12 months for the price of 10), and where its subscription stands. */
export const PlanPeriod = z.enum(['quarterly', 'semiannual', 'yearly']);
export const SubscriptionPhaseValue = z.enum(['none', 'pending', 'paid', 'grace', 'read_only', 'blocked']);
/**
 * Owner only (1391). paidUntil = the last day paid; graceUntil = the last day of full access (paidUntil + 10 days,
 * unless staff extended it). daysToPaidUntil is negative once paidUntil has passed. paymentRef is what the client
 * writes on the transfer; the amounts are in centimes (HT from the price grid, TTC with 20 % VAT).
 */
/**
 * Review C of #646: the next payment of a company still on an old monthly choice (monthly payment has ended): one per period,
 * quarterly then yearly, of its tier, by the very rule the payment check uses. amountHtCentimes is the subscription, setupHtCentimes
 * the setup fee it carries (a company that never paid, quarterly only), VAT 20 % on the total, amountTtcCentimes the transfer.
 */
export const SubscriptionNextOption = z.strictObject({
  period: PlanPeriod,
  amountHtCentimes: z.number().int(),
  setupHtCentimes: z.number().int(),
  vatCentimes: z.number().int(),
  amountTtcCentimes: z.number().int(),
});
export type SubscriptionNextOptionValue = z.infer<typeof SubscriptionNextOption>;

export const PlanSubscription = z.strictObject({
  phase: SubscriptionPhaseValue,
  paidUntil: z.iso.date().nullable(),
  graceUntil: z.iso.date().nullable(),
  daysToPaidUntil: z.number().int().nullable(),
  planTier: PlanTier,
  /** A period stored before the quarterly / yearly rule (monthly) stays readable. */
  period: z.enum(['monthly', 'quarterly', 'semiannual', 'yearly']),
  paymentRef: z.string(),
  /** Null on an old monthly choice (review C): nothing can be paid under it; see nextOptions. */
  amountHtCentimes: z.number().int().nullable(),
  /** 1518: the setup fee still due on the next transfer (first quarterly period only); amountTtcCentimes includes it. */
  setupHtCentimes: z.number().int().nullable().default(0),
  amountTtcCentimes: z.number().int().nullable(),
  /** Review C: the choice is the old monthly one: monthly payment has ended, the next payment is one of nextOptions. */
  monthlyClosed: z.boolean().optional(),
  nextOptions: z.array(SubscriptionNextOption).nullable().optional(),
});

/**
 * 1455: the price grid of the plan page. Amounts in centimes: HT from the grid (per quarter; per year = 10 months for 12),
 * the same with 20 % VAT (TTC is the figure to pay), and the monthly list price HT. Names are the grid's own names.
 */
export const PlanOffer = z.strictObject({
  tier: PlanTier,
  label: z.string(),
  monthlyHtCentimes: z.number().int(),
  quarterlyHtCentimes: z.number().int(),
  quarterlyTtcCentimes: z.number().int(),
  yearlyHtCentimes: z.number().int(),
  yearlyTtcCentimes: z.number().int(),
  /** 1518: the one-time setup fee of the tier (HT and TTC), charged on the first quarterly invoice, waived with a yearly one. */
  setupHtCentimes: z.number().int().default(0),
  setupTtcCentimes: z.number().int().default(0),
  maxLogins: z.number().int().nullable(),
  monthlyAiDocs: z.number().int(),
});
/** setupDue (1518): the caller's company has never paid and is a trial, so its first quarterly invoice would carry the setup fee. */
export const PlanOffers = z.strictObject({ vatBp: z.number().int(), setupDue: z.boolean().default(false), tiers: z.array(PlanOffer) });

/** 1455 (owner only): one RISMA invoice in the list of the subscription page. */
export const PlanInvoiceItem = z.strictObject({
  id: z.uuid(),
  invoiceNumber: z.string(),
  invoiceDate: z.iso.date(),
  planLabel: z.string(),
  periodStart: z.iso.date(),
  periodEnd: z.iso.date(),
  ttcCentimes: z.number().int(),
});

/**
 * Any signed-in session (shop phone included). daysLeft measures Casablanca days until read-only.
 * Zero is the first read-only day. Minus 30 is the first blocked day. daysLeft and trialEndsOn
 * are null for everyone but the owner.
 */
export const planStatus = defineOp({
  name: 'plan.status',
  input: z.strictObject({}),
  output: z.strictObject({
    state: PlanState,
    access: PlanAccess,
    daysLeft: z.number().int().nullable(),
    trialEndsOn: z.iso.date().nullable(),
    isOwner: z.boolean(),
    /** Owner-only: Mosaid's own bank account for paying the subscription (the same for every client). Null or absent when not set. */
    subscriptionPayment: z.strictObject({ rib: Rib, holder: z.string(), bank: z.string().nullable() }).nullable().optional(),
    /** The pricing plan (0420); the web hides the screens of locked modules. Optional for older answers. */
    tier: PlanTier.optional(),
    /** Owner only (1391): the paid subscription (dates, phase, what to pay). Null or absent: no plan choice recorded. */
    subscription: PlanSubscription.nullable().optional(),
    /** 1455: the price grid (names and prices, TTC shown first). Absent for an older answer. */
    offers: PlanOffers.optional(),
    /** 1455, owner only: the RISMA invoices of the company (newest first). */
    invoices: z.array(PlanInvoiceItem).optional(),
  }),
  shop: true,
});

/**
 * 1455: the data of one RISMA invoice, for the PDF (owner only; the same figures as the admin's invoice, frozen when the payment
 * was recorded). The PDF itself is drawn by POST /v1/plan/invoices/:id/pdf.
 */
export const planInvoicePrint = defineOp({
  name: 'plan.invoice_print',
  input: z.strictObject({ paymentId: z.uuid() }),
  output: z.strictObject({
    paymentId: z.uuid(),
    invoiceNumber: z.string(),
    invoiceDate: z.iso.date(),
    receivedOn: z.iso.date(),
    reference: z.string(),
    planTier: PlanTier,
    planLabel: z.string(),
    period: z.enum(['monthly', 'quarterly', 'semiannual', 'yearly']),
    periodStart: z.iso.date(),
    periodEnd: z.iso.date(),
    listHtCentimes: z.number().int(),
    discountReason: z.string().nullable(),
    /** 1518: the setup fee inside htCentimes (printed as its own line « Frais de mise en service »). */
    setupHtCentimes: z.number().int().default(0),
    htCentimes: z.number().int(),
    vatBp: z.number().int(),
    vatCentimes: z.number().int(),
    ttcCentimes: z.number().int(),
    buyer: z.record(z.string(), z.unknown()),
    seller: z.record(z.string(), z.unknown()),
  }),
});

/** The answer of POST /v1/plan/invoices/:id/pdf. */
export const PlanInvoicePdfAnswer = z.strictObject({ fileName: z.string(), pdfBase64: z.string(), bytes: z.number().int() });

// Onboarding: only the two guide flags and the session-bound welcome claim may
// write on a limited account. The executor refuses these operations in batches.
const PLAN_ONBOARDING_WRITES = ['onboarding.set_later', 'onboarding.hide', 'onboarding.welcome_once'] as const;

export function planOnboardingWriteAllowed(opName: string): boolean {
  return PLAN_ONBOARDING_WRITES.some((name) => name === opName);
}

/** The only ops a blocked company may run. */
export const PLAN_BLOCKED_ALLOW: readonly string[] = Object.freeze([
  'plan.status', 'me.permissions', 'me.company',
  // 1455: the owner of a blocked company can still download his RISMA invoices (the offers come with plan.status)
  'plan.invoice_print',
  // Onboarding
  'onboarding.status', ...PLAN_ONBOARDING_WRITES,
]);

/** The only writes a read-only company may make directly. */
export const PLAN_READ_ONLY_WRITE_ALLOW: readonly string[] = Object.freeze([
  'devices.revoke', 'people.set_active', 'whatsapp.link_revoke',
  // 1635: taking one's own Google access back is always possible
  'contact_sources.disconnect',
  // Onboarding
  ...PLAN_ONBOARDING_WRITES,
]);

/** True when this op with this (already validated) input may write for a read-only company. */
export function planReadOnlyWriteAllowed(opName: string, input: unknown): boolean {
  if (opName === 'devices.revoke' || opName === 'contact_sources.disconnect' || planOnboardingWriteAllowed(opName)) return true;
  if (opName === 'whatsapp.link_revoke') {
    // Only self-revoke (userId omitted) is permitted on read-only accounts.
    return typeof input === 'object' && input !== null && (input as { userId?: unknown }).userId === undefined;
  }
  if (opName === 'people.set_active') {
    return typeof input === 'object' && input !== null && (input as { active?: unknown }).active === false;
  }
  return false;
}

export const PLAN_TIER_RANK: Record<PlanTierValue, number> = {
  atelier: 1,
  pro: 2,
  marches: 3,
};

export function planTierAllows(actual: PlanTierValue, required: PlanTierValue): boolean {
  return PLAN_TIER_RANK[actual] >= PLAN_TIER_RANK[required];
}

/** Read-only summary of the company's pricing plan and current usage (for Paramètres). */
export const planSummary = defineOp({
  name: 'plan.summary',
  input: z.strictObject({}),
  output: z.strictObject({
    planTier: PlanTier,
    maxLogins: z.number().int().nullable(),
    activeLogins: z.number().int(),
    monthlyAiDocs: z.number().int(),
    extraAiDocs: z.number().int(),
    usedAiDocs: z.number().int(),
  }),
  shop: true,
});

/** A locked module the company has records in (0424, app.plan_legacy_modules). */
export const PLAN_LEGACY_MODULES = ['chantiers', 'crm', 'fabrication', 'marches', 'projets'] as const;
export const PlanLegacyModule = z.enum(PLAN_LEGACY_MODULES);

/**
 * Any member. The modules the plan locks where the company has records, each with the caller's own
 * codes there (empty list on Marchés). The web shows them under "Données de votre ancienne formule":
 * read and export only (every write of a locked module answers 403 plan_module_locked).
 */
export const planLegacy = defineOp({
  name: 'plan.legacy',
  input: z.strictObject({}),
  output: z.array(z.strictObject({ module: PlanLegacyModule, codes: z.array(z.string()) })),
  // any member, like plan.status (a shop phone gets only its own codes, usually none)
  shop: true,
});

/** Op prefixes requiring the Marchés plan. */
export const MARCHES_PLAN_PREFIXES: readonly string[] = Object.freeze([
  'tenders.',
  'tender_lots.',
  'tender_lines.',
  'tender_requirements.',
  'tender_templates.',
  'tender_notices.',
  'tender_history.',
  'public_buyers.',
  'guarantees.',
  'company_qualifications.',
  'contracts.',
  'contract_lines.',
  'contract_term_sets.',
  'contract_guarantees.',
  'service_orders.',
  'amendments.',
  'receptions.',
  'attachements.',
  'decomptes.',
  'holdbacks.',
  'payment_clocks.',
  'public_payments.',
  'marches_reco.',
  'marche_folders.',
  'ai_proposals.',
  'notice_ai.',
]);

export const MARCHES_PLAN_OPS: readonly string[] = Object.freeze([
  'vault.expiring',
  'documents.tender_bordereau',
  'ai.tender_read_begin',
  'ai.tender_go_begin',
]);

export const MARCHES_CHECK_SUBJECTS: readonly string[] = Object.freeze([
  'tender_bid',
  'guarantee',
  'company_qualification',
  'contract_terms',
  'decompte_approved',
]);

export const MARCHES_RECORD_TYPES: readonly string[] = Object.freeze(['tender', 'guarantee', 'public_contract', 'decompte', 'marche_folder']);
/**
 * Chatter / notes / activities / followers / record documents on a Pro-only record (CRM opportunity,
 * product, project and its tasks (a chantier's thread is its project's), production run). Writes need 'pro';
 * reads follow the read rule (isPlanReadOp).
 */
export const PRO_RECORD_TYPES: readonly string[] = Object.freeze(['opportunity', 'project', 'project_task', 'production_run', 'product']);
export const MARCHES_IMPORT_TARGETS: readonly string[] = Object.freeze(['tender_lines']);

/** Op prefixes requiring at least the Pro plan (manufacturing, sites, timekeeping, wholesale, CRM, projects). */
export const PRO_PLAN_PREFIXES: readonly string[] = Object.freeze([
  // Manufacturing
  'products.',
  'runs.',
  'steps.',
  'usages.',
  'shopfloor.',
  // Construction sites
  'chantiers.',
  'project_lots.',
  'site_requests.',
  'site_stock.',
  // Timekeeping
  'attendance.',
  // Wholesale
  'price_lists.',
  'price_list_rules.',
  'customer_prices.',
  'discount_limits.',
  'prices.',
  'barcodes.',
  'packagings.',
  'delivery_zones.',
  'rep.',
  'rep_scopes.',
  'delivery_returns.',
  'instruments.',
  'bank_deposits.',
  // CRM
  'opportunities.',
  'crm_stages.',
  'crm_tags.',
  'crm_teams.',
  'crm_lost_reasons.',
  'contact_sources.',
  // Projects & timesheets
  'projects.',
  'project_tags.',
  'tasks.',
  'task_stages.',
  'timesheets.',
  // W5-7 Customer portal (Pro and Marchés only)
  'portal.',
]);

// Customer cheque and LCN exposure shares the portfolio tier.
export const PRO_PLAN_OPS: readonly string[] = Object.freeze([
  'money.instrument_exposure',
  'money.margins',
  'workers.propose',
  'workers.proposals',
  'workers.accept',
  'workers.reject',
  'customers.set_price_list',
  'customers.set_credit',
  'customers.set_credit_hold',
  'customers.set_salesperson',
  'customers.set_visit',
]);

/**
 * Core form helpers that sit under a Pro prefix but serve Atelier's quote / order / purchase forms:
 * never gated. prices.for_line answers the item's own sale price on Atelier (0424: no price list, no
 * customer price), so a downgraded company's old lists never price a new line.
 */
export const PLAN_CORE_OPS: readonly string[] = Object.freeze(['prices.for_line', 'instruments.rejection_reasons', 'contact_sources.disconnect']);

export const PRO_IMPORT_TARGETS: readonly string[] = Object.freeze(['site_opening_stock']);

/**
 * 2026-12-18 (owner): the cash forecast ("Prévisions de trésorerie", the 13-week view and its simulation,
 * the recurring cash items, the company switch) is sold in Pro and Marchés only. These ops need 'pro' and,
 * on a lower plan, get NO read either: the one exception to the 2026-11-21 rule that a locked module's old
 * data stays readable. Every call answers 403 plan_module_locked. Stored rows (recurring cash items) are
 * neither deleted nor altered: unreachable on Atelier, back as they were on an upgrade.
 */
export const PLAN_NO_READ_WHEN_LOCKED_OPS: readonly string[] = Object.freeze([
  'cash_forecast.get',
  'money.cash_thirteen_weeks',
  'company.set_cash_forecast',
  // a name ending with a dot is a prefix: every cash_recurring.* op
  'cash_recurring.',
]);

/** True for an op that a lower plan may not even read (2026-12-18, the cash forecast). */
export function planNoReadWhenLocked(opName: string): boolean {
  return PLAN_NO_READ_WHEN_LOCKED_OPS.some((p) => (p.endsWith('.') ? opName.startsWith(p) : opName === p));
}

/**
 * Returns the minimum pricing plan tier required to execute `opName` with validated `input`,
 * or null if the op is included in all plans (Atelier+).
 */
export function requiredPlanForOp(opName: string, input: unknown): PlanTierValue | null {
  if (PLAN_CORE_OPS.includes(opName)) return null;
  if (MARCHES_PLAN_OPS.includes(opName) || MARCHES_PLAN_PREFIXES.some((p) => opName.startsWith(p))) {
    return 'marches';
  }
  if (PRO_PLAN_OPS.includes(opName) || PRO_PLAN_PREFIXES.some((p) => opName.startsWith(p)) || planNoReadWhenLocked(opName)) {
    return 'pro';
  }
  if (typeof input === 'object' && input !== null) {
    const obj = input as { recordType?: unknown; linked?: { recordType?: unknown }; target?: unknown };
    if (opName.startsWith('imports.') && typeof obj.target === 'string') {
      if (MARCHES_IMPORT_TARGETS.includes(obj.target)) return 'marches';
      if (PRO_IMPORT_TARGETS.includes(obj.target)) return 'pro';
    }
    const rt = typeof obj.recordType === 'string' ? obj.recordType : typeof obj.linked?.recordType === 'string' ? obj.linked.recordType : null;
    if (rt && MARCHES_RECORD_TYPES.includes(rt)) return 'marches';
    if (rt && PRO_RECORD_TYPES.includes(rt)) return 'pro';
  }
  return null;
}

// F2: A locked module still allows these explicit reads. Every other name defaults to a write.
// The executor also puts locked reads in a READ ONLY transaction.
export const PLAN_READ_OPS: readonly string[] = Object.freeze([
  'account.get',
  'accounting.dashboard',
  'accounting.invoice_gaps',
  'activities.for_record',
  'money.director_access',
  'money.finance_weekly',
  'money.finance_weekly_rows',
  'activities.mine',
  'activities.my_summary',
  'activity_types.list',
  'ai.budget',
  'ai.usage_summary',
  // 1310: Mosaid IA drafts
  'ai_drafts.get',
  'ai_drafts.list',
  // 1535: Mosaid IA agent runtime
  'agent.action_get',
  'agent.thread_get',
  'agent.threads_list',
  'ai_connections.list',
  'ai_connections.mine',
  'ai_connectors.settings',
  'ai_proposals.get',
  'ai_proposals.list',
  'ai_tool_calls.list',
  'amendments.list',
  'attachements.get',
  'attachements.list',
  'attendance.export',
  'attendance.list',
  'attendance.month',
  'attendance.my_sites',
  'attendance.sheet_get',
  'attendance.without_cnss',
  'bank_accounts.list',
  'bank_deposits.get',
  'bank_deposits.list',
  'bank_statements.accounts',
  'bank_statements.lines',
  'bank_statements.list',
  'bank_statements.matches',
  'bank_statements.proposals',
  'barcodes.list',
  'batches.list',
  'batches.suggest',
  'bills.get',
  'bills.late_list',
  'instrument_books.accounts',
  'instrument_books.list',
  'instrument_books.get',
  'issued.bank_line_candidates',
  'issued.get',
  'issued.list',
  'issued.document_reserved',
  'issued.non_supplier_categories',
  'issued.duplicate_candidates',
  'bills.list',
  'cash.registers',
  'cash_forecast.get',
  'money.bank_gaps',
  'money.cash_thirteen_weeks',
  'cash_recurring.list',
  'chantiers.aggregate',
  'chantiers.costs_by_lot',
  'chantiers.get',
  'chantiers.list',
  'chantiers.progress',
  'chatter.summary',
  'chatter.thread',
  'checks.get',
  'checks.waiting',
  // L2 verification (2026-11-26)
  'checks.page',
  'checks.count',
  'checks.bulk_ids',
  // W5-3 debt collection reminders (1200-1202)
  'collection.prepare',
  'collection.queue',
  'money.receivables',
  'money.receivable_check',
  'collection.settings_get',
  'company.bid_price_help_status',
  'company.cost_basis_switch_get',
  'company.cost_basis_switch_lines',
  'company.cost_basis_switch_preview',
  'company.invoice_numbering',
  'company.legal_get',
  'company.preview_legal',
  'company.letterhead_get',
  'company.owner_transfer_get',
  'company_qualifications.list',
  'connectors.produced_items',
  'contract_lines.list',
  'contract_term_sets.list',
  'contracts.dossier',
  'contracts.get',
  'contracts.list',
  'crm_lost_reasons.list',
  'contact_classification.get',
  'contact_directory.list',
  'crm_stages.list',
  'crm_tags.list',
  'crm_teams.list',
  'customer_prices.list',
  'customer_refunds.list',
  'customer_refunds.options',
  'customers.credit_check',
  'customers.credit_colour',
  'customers.credit_hold',
  'customers.exposure',
  'customers.get',
  'customers.get_mail',
  'customers.late_status',
  'customers.list',
  'customers.statement',
  'decomptes.get',
  'decomptes.list',
  'deliveries.get',
  'deliveries.list',
  'delivery_returns.get',
  'delivery_returns.list',
  'delivery_zones.list',
  'devices.list',
  'discount_limits.list',
  'documents.legal',
  'documents.legal_purchase',
  'documents.tender_bordereau',
  'documents.bank_deposit_pdf',
  'documents.letterhead',
  'drive.record_documents',
  'drive.retention',
  'drive.usage',
  'drive_actions.list',
  'drive_documents.aggregate',
  'drive_documents.get',
  'drive_documents.list',
  'drive_events.list',
  'drive_folders.get',
  'drive_folders.list',
  'drive_folders.roles',
  'drive_tags.list',
  'drive_versions.list',
  'employees.faces',
  'employees.list',
  'employees.missing_photo',
  'enrolments.list',
  'expenses.aggregate',
  'expenses.categories',
  'expenses.get',
  'expenses.habit',
  'expenses.list',
  'files.face_placeholder',
  'files.get',
  'finance_agent.own_rules',
  'finance_agent.status',
  'finance_alerts.count',
  'finance_alerts.get',
  'finance_alerts.list',
  'finance_letters.get',
  'finance_letters.latest',
  'finance_letters.list',
  'files.open_face',
  'files.open_inbox',
  'followers.list',
  'guarantees.get',
  'guarantees.list',
  'holdbacks.list',
  'imports.cells',
  'imports.get',
  'imports.head',
  'imports.item_matches',
  'imports.list',
  'imports.precheck',
  'imports.refs_find',
  'imports.refused_cells',
  'imports.rows',
  'imports.targets',
  'inbox.bin_list',
  'inbox.counts',
  'inbox.get',
  'inbox.bill_arithmetic',
  'inbox.list',
  'inbox_links.list',
  'inbox_public.status',
  'install_app.status',
  'money.tax_social',
  'money.instrument_exposure',
  'money.margins',
  'instruments.list',
  'instruments.totals',
  'instruments.rejection_reasons',
  'instruments.alerts',
  'money.weekly',
  'money.weekly_rows',
  'money.weekly_email',
  'invoices.aggregate',
  'invoices.get',
  'invoices.list',
  'invoices.missing_checks',
  'invoices.missing_mentions',
  'invoices.next_number',
  'items.find_by_code',
  'items.get',
  'items.list',
  'items.names',
  'items.packaging',
  'items.pick',
  'items.purchase_history',
  'ledger.account_lines',
  'ledger.accounts',
  'ledger.balance_sheet',
  'ledger.bank_lines',
  'ledger.bank_reconciliation',
  'ledger.checks',
  'ledger.close_checklist',
  'ledger.cpc',
  'ledger.entries',
  'ledger.entry_get',
  'ledger.journals',
  'ledger.partner_checks',
  'ledger.partner_ledger',
  'ledger.od_drafts',
  'ledger.periods',
  'ledger.rules',
  'ledger.settings',
  'ledger.trial_balance',
  'ledger.vat_deductions',
  'ledger.vat_deductions_csv',
  'ledger.vat_return',
  'ledger.vat_history',
  'ledger.vat_review',
  'locations.list',
  'mail.outbox_list',
  'mail.prefs_get',
  'mail.settings_get',
  'marches_reco.alerts_list',
  'marches_reco.capacity',
  'marche_folders.candidates',
  'marche_folders.clients',
  'marche_folders.expenses',
  'marche_folders.get',
  'marche_folders.invoices',
  'marche_folders.list',
  'marche_folders.products',
  'marches_reco.contracts',
  'marches_reco.digest',
  'marches_reco.get',
  'marches_reco.history_list',
  'marches_reco.list',
  'marches_reco.market',
  'marches_reco.overview',
  'marches_reco.paper_alerts',
  'marches_reco.patterns',
  'marches_reco.price_position',
  'marches_reco.profile_get',
  'marches_reco.similar',
  'me.company',
  'me.permissions',
  'members.pick',
  'notice_ai.get',
  'notices.mine',
  'notices.owner_admins',
  'notices.owner_not_activated',
  'opportunities.aggregate',
  'opportunities.get',
  'opportunities.list',
  // 1421: the card's calculations (CRM prefix = Pro; a locked CRM stays readable)
  'opportunities.calcs',
  'orders.aggregate',
  'orders.calendar',
  'orders.get',
  'orders.list',
  'packagings.list',
  'partners.index',
  'payables.aging',
  'payments.get',
  'payments.proposal_get',
  'payments.proposals',
  'payments.list',
  'payments.write_warning',
  'fiscal.withholding_advice',
  'payroll._transfer_data',
  'payroll.advance_get',
  'payroll.advances_list',
  'payroll.cnss_month',
  'payroll.dts_communes',
  'payroll.dts_declarant',
  'payroll.dts_identities',
  'payroll.dts_year',
  'payroll.employee_profile',
  'payroll.ir_remittances',
  'payroll.occasional_get',
  'payroll.occasional_list',
  'payroll.occasional_payees_list',
  'payroll.occasional_rate',
  'payroll.occasional_year',
  'payroll.opening_ytd_list',
  'payroll.payment_sources',
  'payroll.payslips_list',
  'payroll.rubrics_list',
  'payroll.run_get',
  'payroll.run_payments_list',
  'payroll.runs_list',
  'payroll.settings_list',
  'payroll.transfer_batches_list',
  'people.list',
  'plan.invoice_print',
  'plan.legacy',
  'plan.status',
  'plan.summary',
  'portal.contacts_list',
  'portal.events_list',
  'portal.shared_documents_list',
  'price_lists.get',
  'price_lists.list',
  'price_lists.preview',
  'prices.for_line',
  'products.cost_for_calc',
  'products.get',
  'products.list',
  'project_lots.list',
  'project_tags.list',
  'projects.aggregate',
  'projects.calc_compare',
  'projects.calc_margins',
  'projects.collaborators',
  'projects.cost_lines',
  'projects.get',
  'projects.journal',
  'projects.list',
  'projects.sheet',
  'public_buyers.list',
  'public_payments.list',
  'purchase_orders.aggregate',
  'purchase_orders.calc_plan',
  'purchase_orders.calendar',
  'purchase_orders.get',
  'purchase_orders.kpis',
  'purchase_orders.list',
  'purchase_orders.remaining',
  'quotes.aggregate',
  'quotes.calendar',
  'quotes.get',
  'quotes.list',
  'quotes.margin_analysis',
  'receipts.get',
  'receipts.list',
  // L3 stock (2026-11-26)
  'stock_counts.list',
  'stock_counts.get',
  'stock_lots.list',
  // 0741: first count of an imported company
  'stock_counts.lines',
  'stock_counts.area_options',
  'stock.first_count_progress',
  // W2-C (0666): the Avoir dialog's lots
  'credit_notes.return_lots',
  'supplier_returns.list',
  'supplier_returns.get',
  'supplier_returns.remaining',
  'supplier_returns.credit_links',
  'receivables.aging',
  'receptions.list',
  'recovery.get',
  'rep.credit_holds',
  'rep.customers',
  'rep.orders',
  'rep.quote_get',
  'rep.quotes',
  'rep_scopes.list',
  'roles.assignable',
  'roles.list',
  'runs.get',
  'runs.list',
  'runs.open',
  'service_orders.list',
  'shopfloor.board',
  'site_requests.get',
  'site_requests.list',
  'stock.by_location',
  'stock.items',
  'stock.moves',
  'stock.on_hand',
  'stock.openings',
  'stock.reorder',
  'supplier_invoices.aggregate',
  'supplier_payments.get',
  'supplier_payments.list',
  'suppliers.get',
  'suppliers.list',
  'task_stages.list',
  'tasks.aggregate',
  'tasks.calendar',
  'tasks.get',
  'tasks.list',
  'tender_lines.list',
  'tender_notices.get',
  'tender_notices.list',
  'tender_notices.match_link',
  'tender_notices.status',
  'tender_requirements.list',
  'tender_templates.list',
  'tenders.aggregate',
  'tenders.bid_price_help',
  'tenders.calendar',
  'tenders.get',
  'tenders.list',
  'terms.overview',
  'terms.pending',
  'terms.text',
  'ai.credits_status',
  'text_chat.status',
  'timesheets.aggregate',
  'timesheets.list',
  'transfers.get',
  'transfers.list',
  'units.list',
  'usages.to_confirm',
  // W2-E (0681): the lots of an item for the office's picker
  'usages.lots',
  'vat.rates',
  // 1600: the accountant file's expenses sheet
  'vat.recoverable_expenses',
  'vat.summary',
  'vault.expiring',
  'voice.status',
  'voice_chat.status',
  // 1581/1584: WhatsApp sender links
  'whatsapp.links_list',
  'whatsapp.my_links',
  'whatsapp.status',
  'workers.identity_check',
  'workers.list',
  'workers.proposals',
  // Onboarding
  'onboarding.status',
  'company.onboarding_get',
  // 1400-1407 Calculateur de devis (core, every plan: never locked; listed so the classification stays explicit)
  'calc.home',
  'calc.list',
  'calc.get',
  'calc.for_quote',
  'calc.refresh_costs',
  'calc.quote_preview',
  'calc.items',
  'calc.purchase_prices',
  'calc.unvalued_items',
  'calc.own_hints',
  'calc.price_base',
  'calc.price_lists',
  'calc.price_list_rows',
  'calc.attachments',
  'calc.stats',
  'calc.annex_map',
  // 1423: versions and the compare only read the amounts the engine stored
  'calc.versions',
  'calc.compare',
  'calc_templates.list',
  'calc_libraries.list',
  'calc_libraries.rows',
  'calc_rates.list',
  'calc_rates.amounts',
  'calc_settings.get',
  // 1442: the proposals of Mosaid IA and the newest printed price of a supplier
  'calc_ai.state',
  'calc_ai.drafts',
  'calc_ai.old_prices',
  // 1579/1582: Mosaid Capture reads
  'capture.status',
  'capture.list',
  'capture.get',
  'capture.accuracy',
  // 1370: the owner's industry (read by later consumers)
  'company.industry_get',
  // 1628: Messages (monitor_thread writes its log line, so it is not here)
  'company.team_chat',
  'team_chat.get',
  'team_chat.list',
  'team_chat.monitor_list',
  'team_chat.monitor_log',
  'team_chat.people',
  'team_chat.push_key',
  'team_chat.state',
  'team_chat.thread',
  'team_chat.work',
  'team_chat.work_people',
  // 1634: the assistant's alerts
  'assistant_alerts.get',
  'assistant_alerts.today',
  // 1635: contacts from Google and the phone
  'contact_sources.list',
  'contact_sources.status',
]);
const planReadOps: ReadonlySet<string> = new Set(PLAN_READ_OPS);

export function isPlanReadOp(opName: string): boolean {
  return planReadOps.has(opName);
}

/**
 * The gate's answer for one call on a company at `tier`: 'ok' (the plan has the module), 'read' (a
 * locked module, a read: runs read-only), 'locked' (a locked module, a write: 403 plan_module_locked).
 */
export function planGateFor(tier: PlanTierValue, opName: string, input: unknown): 'ok' | 'read' | 'locked' {
  const needed = requiredPlanForOp(opName, input);
  if (!needed || planTierAllows(tier, needed)) return 'ok';
  return isPlanReadOp(opName) && !planNoReadWhenLocked(opName) ? 'read' : 'locked';
}

export const PLAN_OPS = [planStatus, planSummary, planLegacy, planInvoicePrint] as const;
