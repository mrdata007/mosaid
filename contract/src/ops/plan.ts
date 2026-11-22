// The company's plan (0060, plan 4b Brief T): free trial -> read-only -> blocked; active; locked.
// The API applies access itself (api/src/executor.ts): read_only -> every write answers 403
// account_read_only; blocked -> only PLAN_BLOCKED_ALLOW runs, everything else 403 account_blocked.
import { z } from 'zod';
import { defineOp } from '../op.js';

export const PLAN_TIERS = ['atelier', 'pro', 'marches'] as const;
export const PlanTier = z.enum(PLAN_TIERS);
export type PlanTierValue = z.infer<typeof PlanTier>;

export const PlanState = z.enum(['trial', 'active', 'locked']);
export const PlanAccess = z.enum(['full', 'read_only', 'blocked']);

/**
 * Any signed-in session (shop phone included). daysLeft = last trial day - today (Casablanca): 30 on
 * day one, 0 on the last day, negative once over; null when not in trial. daysLeft and trialEndsOn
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
    /** The pricing plan (0420); the web hides the screens of locked modules. Optional for older answers. */
    tier: PlanTier.optional(),
  }),
  shop: true,
});

// Onboarding: only the two guide flags and the session-bound welcome claim may
// write on a limited account. The executor refuses these operations in batches.
const PLAN_ONBOARDING_WRITES = ['onboarding.set_later', 'onboarding.hide', 'onboarding.welcome_once'] as const;

export function planOnboardingWriteAllowed(opName: string): boolean {
  return PLAN_ONBOARDING_WRITES.some((name) => name === opName);
}

/** The only ops a blocked company may run. */
export const PLAN_BLOCKED_ALLOW: readonly string[] = Object.freeze([
  'plan.status', 'me.permissions', 'me.company',
  // Onboarding
  'onboarding.status', ...PLAN_ONBOARDING_WRITES,
]);

/** The only writes a read-only company may make directly. */
export const PLAN_READ_ONLY_WRITE_ALLOW: readonly string[] = Object.freeze([
  'devices.revoke', 'people.set_active',
  // Onboarding
  ...PLAN_ONBOARDING_WRITES,
]);

/** True when this op with this (already validated) input may write for a read-only company. */
export function planReadOnlyWriteAllowed(opName: string, input: unknown): boolean {
  if (opName === 'devices.revoke' || planOnboardingWriteAllowed(opName)) return true;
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
    maxLogins: z.number().int(),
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
  'ai_proposals.',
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

export const MARCHES_RECORD_TYPES: readonly string[] = Object.freeze(['tender', 'guarantee']);
/**
 * Chatter / notes / activities / followers / record documents on a Pro-only record (CRM opportunity,
 * project and its tasks (a chantier's thread is its project's), production run). Writes need 'pro';
 * reads follow the read rule (isPlanReadOp).
 */
export const PRO_RECORD_TYPES: readonly string[] = Object.freeze(['opportunity', 'project', 'project_task', 'production_run']);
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
  'crm_lost_reasons.',
  // Projects & timesheets
  'projects.',
  'project_tags.',
  'tasks.',
  'task_stages.',
  'timesheets.',
]);

export const PRO_PLAN_OPS: readonly string[] = Object.freeze([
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
export const PLAN_CORE_OPS: readonly string[] = Object.freeze(['prices.for_line']);

export const PRO_IMPORT_TARGETS: readonly string[] = Object.freeze(['site_opening_stock']);

/**
 * Returns the minimum pricing plan tier required to execute `opName` with validated `input`,
 * or null if the op is included in all plans (Atelier+).
 */
export function requiredPlanForOp(opName: string, input: unknown): PlanTierValue | null {
  if (PLAN_CORE_OPS.includes(opName)) return null;
  if (MARCHES_PLAN_OPS.includes(opName) || MARCHES_PLAN_PREFIXES.some((p) => opName.startsWith(p))) {
    return 'marches';
  }
  if (PRO_PLAN_OPS.includes(opName) || PRO_PLAN_PREFIXES.some((p) => opName.startsWith(p))) {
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

/**
 * Decision of 2026-11-21 (gate writes, not reads): after a downgrade a company still reads and exports
 * what it wrote in a locked module. These op names are reads (list / get / pdf / export / reports):
 * the gate lets them run, in a READ ONLY transaction (PostgreSQL refuses any write: 403
 * plan_module_locked, so a name listed here by mistake still writes nothing). Every other op of a
 * locked module is a write: 403 plan_module_locked before its SQL. api/test/plan-gate-reads.test.ts
 * keeps this rule equal to the read list of the API tests for every locked op.
 */
const PLAN_READ_VERBS =
  /\.(list|get|aggregate|calendar|summary|thread|waiting|status|mine|items|moves|suggest|remaining|progress|journal|sheet|sheet_get|month|export|preview|board|open|cost_lines|capacity|digest|patterns|similar|price_position|paper_alerts|alerts_list|history_list|profile_get|match_link|expiring|dossier|for_record|without_cnss|my_sites|to_confirm|proposals|tender_bordereau|credit_holds|customers|orders|quotes|quote_get|record_documents)$/;

/** True when `opName` only reads (see PLAN_READ_VERBS). */
export function isPlanReadOp(opName: string): boolean {
  return PLAN_READ_VERBS.test(opName);
}

/**
 * The gate's answer for one call on a company at `tier`: 'ok' (the plan has the module), 'read' (a
 * locked module, a read: runs read-only), 'locked' (a locked module, a write: 403 plan_module_locked).
 */
export function planGateFor(tier: PlanTierValue, opName: string, input: unknown): 'ok' | 'read' | 'locked' {
  const needed = requiredPlanForOp(opName, input);
  if (!needed || planTierAllows(tier, needed)) return 'ok';
  return isPlanReadOp(opName) ? 'read' : 'locked';
}

export const PLAN_OPS = [planStatus, planSummary, planLegacy] as const;
