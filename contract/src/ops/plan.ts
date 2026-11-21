// The company's plan (0060, plan 4b Brief T): free trial -> read-only -> blocked; active; locked.
// The API applies access itself (api/src/executor.ts): read_only -> every write answers 403
// account_read_only; blocked -> only PLAN_BLOCKED_ALLOW runs, everything else 403 account_blocked.
import { z } from 'zod';
import { defineOp } from '../op.js';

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
  }),
  shop: true,
});

/** The ops a BLOCKED company may still run (the lock page needs them). Pinned by api/test/plan-trial.test.ts. */
export const PLAN_BLOCKED_ALLOW: readonly string[] = Object.freeze(['plan.status', 'me.permissions', 'me.company']);

/**
 * The only writes a READ-ONLY company may still make (never when blocked), each with its own rule in
 * planReadOnlyWriteAllowed: devices.revoke (a lost or stolen phone), people.set_active ONLY with
 * active = false (removing a person; re-activating stays refused). Their permission / PIN rules are
 * unchanged. Pinned by api/test/setup-ops.test.ts and api/test/plan-trial.test.ts.
 */
export const PLAN_READ_ONLY_WRITE_ALLOW: readonly string[] = Object.freeze(['devices.revoke', 'people.set_active']);

/** True when this op with this (already validated) input may write for a read-only company. */
export function planReadOnlyWriteAllowed(opName: string, input: unknown): boolean {
  if (opName === 'devices.revoke') return true;
  if (opName === 'people.set_active') {
    return typeof input === 'object' && input !== null && (input as { active?: unknown }).active === false;
  }
  return false;
}

export const PLAN_TIERS = ['atelier', 'pro', 'marches'] as const;
export const PlanTier = z.enum(PLAN_TIERS);
export type PlanTierValue = z.infer<typeof PlanTier>;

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
  'items.find_by_code',
  'items.packaging',
]);

export const PRO_IMPORT_TARGETS: readonly string[] = Object.freeze(['site_opening_stock']);

/**
 * Returns the minimum pricing plan tier required to execute `opName` with validated `input`,
 * or null if the op is included in all plans (Atelier+).
 */
export function requiredPlanForOp(opName: string, input: unknown): PlanTierValue | null {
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
  }
  return null;
}

export const PLAN_OPS = [planStatus, planSummary] as const;
