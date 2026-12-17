import { z } from 'zod';
import { defineOp } from './op.js';

/** Mosaid IA commercial catalogue. Prices in DH before TVA. */
export const PRICING_TERMS = {
  trialDays: 7, trialRequiresCard: false, setupHtDh: 0, vatPercent: 20,
  annualFreeMonths: 2, annualRolloverDays: 30, warningPercent: 80,
} as const;

export const AI_ACTION_CREDITS = {
  deterministic: 0, low: 1, medium: 3, high: 3, xhigh: 22,
} as const;

const standard = ['low', 'medium'] as const;
const advanced = [...standard, 'high', 'xhigh'] as const;
function tier(monthlyHtDh: number, maxLogins: number | null, baseCredits: number, premium: boolean) {
  const annualHtDh = monthlyHtDh * (12 - PRICING_TERMS.annualFreeMonths);
  return {
    monthlyHtDh, annualHtDh, effectiveMonthlyHtDh: Math.round(annualHtDh / 12),
    maxLogins, baseCredits, warningCredits: baseCredits * PRICING_TERMS.warningPercent / 100,
    thinkingLevels: premium ? advanced : standard, xhighAllowed: premium, multiUserRolesAllowed: premium,
  } as const;
}

export const PRICING_TIERS = {
  trial: tier(0, null, 200, false),
  basic: tier(299, 2, 2_000, false),
  pro: tier(799, 8, 5_500, true),
  marches: tier(1_600, null, 11_000, true),
} as const;
export const PricingTier = z.enum(['trial', 'basic', 'pro', 'marches']);
export type PricingTier = z.infer<typeof PricingTier>;
export const PaidPricingTier = PricingTier.exclude(['trial']);
export const FEATURED_TIER = 'pro' as const;

export const TOPUP_PACKS = [
  { id: 'pack_boost', priceHtDh: 119, credits: 1_000 },
  { id: 'pack_pro', priceHtDh: 349, credits: 3_000 },
  { id: 'pack_marches', priceHtDh: 899, credits: 8_000 },
] as const;
export type TopupPack = (typeof TOPUP_PACKS)[number];

const credits = z.int().nonnegative();
const pack = z.strictObject({
  id: z.enum(['pack_boost', 'pack_pro', 'pack_marches']), priceHtDh: z.int().positive(), credits: z.int().positive(),
}).refine(value => TOPUP_PACKS.some(p => p.id === value.id && p.priceHtDh === value.priceHtDh && p.credits === value.credits));

/** pctUsed reflects the more constrained of the two limits, capped at 100. */
export const AiCreditStatus = z.strictObject({
  currentTier: PricingTier,
  usedCredits: credits, totalCredits: credits, baseCredits: credits, bonusCredits: credits, rolloverCredits: credits,
  pctUsed: z.number().min(0).max(100),
  throttleState: z.enum(['ok', 'warning_80', 'exhausted']),
  xhighAllowed: z.boolean(), multiUserRolesAllowed: z.boolean(),
  topupPacks: z.array(pack), upgradeOptions: z.array(PaidPricingTier),
}).superRefine((s, ctx) => {
  const tier = PRICING_TIERS[s.currentTier];
  const state = s.pctUsed === 100 ? 'exhausted' : s.pctUsed >= PRICING_TERMS.warningPercent ? 'warning_80' : 'ok';
  // The private spend cap can advance the public meter, never lower it.
  // A downgrade can reduce the allowance below audited usage. Only the percentage is capped.
  const minimum = s.usedCredits >= s.totalCredits ? 100 : Number(100n * BigInt(s.usedCredits) / BigInt(s.totalCredits));
  const reject = (field: string) => ctx.addIssue({ code: 'custom', path: [field], message: 'Inconsistent credit status' });
  if (s.baseCredits !== tier.baseCredits) reject('baseCredits');
  if (s.totalCredits !== s.baseCredits + s.bonusCredits + s.rolloverCredits) reject('totalCredits');
  if (s.pctUsed < minimum) reject('pctUsed');
  if (s.throttleState !== state) reject('throttleState');
  if (s.xhighAllowed && (!tier.xhighAllowed || state !== 'ok')) reject('xhighAllowed');
  if (s.multiUserRolesAllowed && !tier.multiUserRolesAllowed) reject('multiUserRolesAllowed');
});
export type AiCreditStatus = z.infer<typeof AiCreditStatus>;

// Register with the protected database reader when metering lands.
export const aiCreditsStatus = defineOp({
  name: 'ai.credits_status', input: z.strictObject({}), output: AiCreditStatus,
});
