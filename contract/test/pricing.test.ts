import { API_ERROR_CODES } from '../src/errors.js';
import { aiCreditCapMicroUsd } from '../src/pricing-server.js';
import { expect, it } from 'vitest';
import {
  AI_ACTION_CREDITS, aiCreditsStatus, FEATURED_TIER, PRICING_TERMS,
  PRICING_TIERS, TOPUP_PACKS, type AiCreditStatus,
} from '../src/index.js';

it.each([
  ['trial', 0, 0, 0, null, 200, 800_000, 160],
  ['basic', 299, 2990, 249, 2, 2000, 8_000_000, 1600],
  ['pro', 799, 7990, 666, 8, 5500, 22_000_000, 4400],
  ['marches', 1600, 16000, 1333, null, 11000, 44_000_000, 8800],
] as const)('locks %s prices, limits and capabilities', (id, monthly, annual, effective, seats, credits, cap, warning) => {
  const plan = PRICING_TIERS[id];
  const premium = id === 'pro' || id === 'marches';
  expect(plan).toMatchObject({ monthlyHtDh: monthly, annualHtDh: annual, effectiveMonthlyHtDh: effective,
    maxLogins: seats, baseCredits: credits, warningCredits: warning,
    thinkingLevels: premium ? ['low', 'medium', 'high', 'xhigh'] : ['low', 'medium'],
    xhighAllowed: premium, multiUserRolesAllowed: premium });
  expect(aiCreditCapMicroUsd(plan.baseCredits)).toBe(cap);
  expect(aiCreditCapMicroUsd(plan.warningCredits)).toBe(cap * 0.8);
});

it('prices actions and prepaid packs independently of subscription fees', () => {
  expect(FEATURED_TIER).toBe('pro');
  expect(PRICING_TERMS).toMatchObject({ trialDays: 7, trialRequiresCard: false, setupHtDh: 0, vatPercent: 20, annualRolloverDays: 30 });
  expect(AI_ACTION_CREDITS).toEqual({ deterministic: 0, low: 1, medium: 3, high: 3, xhigh: 22 });
  expect(TOPUP_PACKS.map(p => [p.id, p.priceHtDh, p.credits, aiCreditCapMicroUsd(p.credits)])).toEqual([
    ['pack_boost', 119, 1000, 4_000_000], ['pack_pro', 349, 3000, 12_000_000], ['pack_marches', 899, 8000, 32_000_000],
  ]);
  for (const n of [-1, 0.1, Number.MAX_SAFE_INTEGER]) expect(() => aiCreditCapMicroUsd(n)).toThrow();
});

it('limits the tenant status to public fields even when provider spend triggers the warning first', () => {
  const status: AiCreditStatus = {
    currentTier: 'pro', usedCredits: 100, totalCredits: 5500, baseCredits: 5500, bonusCredits: 0, rolloverCredits: 0,
    pctUsed: 80, throttleState: 'warning_80', xhighAllowed: false, multiUserRolesAllowed: true,
    topupPacks: [...TOPUP_PACKS], upgradeOptions: ['marches'],
  };
  expect(API_ERROR_CODES).toContain('AI_CREDITS_EXHAUSTED');
  expect(aiCreditsStatus.name).toBe('ai.credits_status');
  expect(aiCreditsStatus.input.safeParse({ companyId: 'other' }).success).toBe(false);
  expect(aiCreditsStatus.output.parse(status)).toEqual(status);
  expect(aiCreditsStatus.output.safeParse({ ...status, usedCredits: 5500, pctUsed: 100, throttleState: 'exhausted' }).success).toBe(true);
  expect(aiCreditsStatus.output.safeParse({ ...status, usedCredits: 5600, pctUsed: 100, throttleState: 'exhausted' }).success).toBe(true);
  for (const change of [
    { usedCredits: 5600, pctUsed: 99, throttleState: 'warning_80' },
    { usedCredits: 5600, pctUsed: 100, throttleState: 'ok' },
    { usedCredits: 5500, pctUsed: 100, throttleState: 'ok' },
    { usedCredits: 5500, pctUsed: 0, throttleState: 'ok' },
    { usedCredits: 4400, pctUsed: 79, throttleState: 'ok' },
    { pctUsed: 80, throttleState: 'ok', xhighAllowed: true },
    { pctUsed: 100, throttleState: 'warning_80' },
    ...(['basic','trial'] as const).flatMap(currentTier => {
      const baseCredits = PRICING_TIERS[currentTier].baseCredits;
      const limited = { currentTier, baseCredits, totalCredits: baseCredits, usedCredits: 0, pctUsed: 0,
        throttleState: 'ok', multiUserRolesAllowed: false, xhighAllowed: false, upgradeOptions: ['pro','marches'] };
      expect(aiCreditsStatus.output.safeParse({ ...status, ...limited }).success).toBe(true);
      return [{ ...limited, xhighAllowed: true, multiUserRolesAllowed: true },
        { ...limited, xhighAllowed: true }, { ...limited, multiUserRolesAllowed: true }];
    }),
    { promptTokens: 2 }, { actualUsdCostMicroUsd: 1 }, { xhighAllowed: true }, { usedCredits: -1 },
    { currentTier: 'atelier' }, { totalCredits: 1 }, { upgradeOptions: ['trial'] }, { topupPacks: [{ ...TOPUP_PACKS[0], cap: 4 }] },
    { topupPacks: [{ ...TOPUP_PACKS[0], credits: 99999 }] }])
    expect(aiCreditsStatus.output.safeParse({ ...status, ...change }).success).toBe(false);
});
