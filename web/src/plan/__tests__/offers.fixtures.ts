// 1455: the price grid and the RISMA invoices as plan.status answers them (the same figures as db/test/billing-mails.test.ts).
import { PRICING_TIERS, TOPUP_PACKS, type AiCreditStatus } from '@erp/contract';
import type { DemoPlan } from '../../apps/fixtures';

/** Local TEST balances. The older plan.status grid below deliberately disagrees with the catalogue. */
export function creditFixture(currentTier: AiCreditStatus['currentTier'] = 'trial', overrides: Partial<AiCreditStatus> = {}): AiCreditStatus {
  const { baseCredits, xhighAllowed, multiUserRolesAllowed } = PRICING_TIERS[currentTier];
  return {
    currentTier, usedCredits: 0, totalCredits: baseCredits, baseCredits, bonusCredits: 0, rolloverCredits: 0,
    pctUsed: 0, throttleState: 'ok', xhighAllowed, multiUserRolesAllowed, topupPacks: [...TOPUP_PACKS],
    upgradeOptions: currentTier === 'marches' ? [] : currentTier === 'pro' ? ['marches'] : ['pro', 'marches'],
    ...overrides,
  };
}

export const OFFERS: NonNullable<DemoPlan['offers']> = {
  vatBp: 2000,
  // 1518: a trial company that never paid: its first quarterly invoice carries the setup fee (990 / 1 990 / 3 990 DH HT)
  setupDue: true,
  tiers: [
    { tier: 'atelier', label: 'Atelier', monthlyHtCentimes: 29900, quarterlyHtCentimes: 89700, quarterlyTtcCentimes: 107640, yearlyHtCentimes: 299000, yearlyTtcCentimes: 358800, setupHtCentimes: 99000, setupTtcCentimes: 118800, maxLogins: 5, monthlyAiDocs: 100 },
    { tier: 'pro', label: 'Pro', monthlyHtCentimes: 79900, quarterlyHtCentimes: 239700, quarterlyTtcCentimes: 287640, yearlyHtCentimes: 799000, yearlyTtcCentimes: 958800, setupHtCentimes: 199000, setupTtcCentimes: 238800, maxLogins: 12, monthlyAiDocs: 300 },
    { tier: 'marches', label: 'Marchés', monthlyHtCentimes: 149900, quarterlyHtCentimes: 449700, quarterlyTtcCentimes: 539640, yearlyHtCentimes: 1499000, yearlyTtcCentimes: 1798800, setupHtCentimes: 399000, setupTtcCentimes: 478800, maxLogins: 25, monthlyAiDocs: 600 },
  ],
};

export const INVOICE_ID = '7f1c2a3e-1111-4222-8333-444455556666';
export const INVOICES: NonNullable<DemoPlan['invoices']> = [
  { id: INVOICE_ID, invoiceNumber: 'FAC-2026-0007', invoiceDate: '2026-12-01', planLabel: 'Pro', periodStart: '2026-12-01', periodEnd: '2027-02-28', ttcCentimes: 287640 },
];

export const withOffers = (plan: DemoPlan, extra: Partial<DemoPlan> = {}): DemoPlan => ({ ...plan, offers: OFFERS, ...extra });
