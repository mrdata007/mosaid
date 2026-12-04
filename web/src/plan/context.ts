// The company's plan as the API says it (plan.status, 0060), shared by the shell (strips, lock page) and
// the error state (the read-only sentence). null = not known (still loading, or the API did not answer):
// the screens then behave as today and the API still refuses what the plan does not allow.
import type { OpOutput, planStatus } from '@erp/contract';
import { createContext, useContext } from 'react';

export type PlanStatus = OpOutput<typeof planStatus>;

export const PlanContext = createContext<PlanStatus | null>(null);

export function usePlan(): PlanStatus | null {
  return useContext(PlanContext);
}

/** The read-only sentence for this person (strip, toast and error box say the same words). */
export function readOnlyKey(plan: PlanStatus | null): 'readOnly.owner' | 'readOnly.other' {
  return plan?.isOwner ? 'readOnly.owner' : 'readOnly.other';
}

/** The gold strip's sentence, or null when there is none to show (never a negative day count). */
export function trialKey(plan: PlanStatus | null): { key: 'trial.days' | 'warning.beforeEdit' | 'warning.tomorrowEdit'; n: number } | null {
  if (!plan || !plan.isOwner || plan.state !== 'trial' || plan.access !== 'full') return null;
  const n = plan.daysLeft;
  if (n === null || !Number.isInteger(n) || n < 0) return null;
  // Day 0 is the first read-only day (the server never sends it with full access), so it has no text.
  if (n === 0) return null;
  if (n === 1) return { key: 'warning.tomorrowEdit', n };
  return { key: n <= HIDE_ABOVE_DAYS ? 'warning.beforeEdit' : 'trial.days', n };
}

/** Above this many days left the owner may hide the gold strip for the day (plan 4b: "> 7 days"). */
export const HIDE_ABOVE_DAYS = 7;
