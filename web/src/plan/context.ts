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

/**
 * The read-only sentence for this person (strip, toast and error box say the same words). An owner whose plan is
 * 'active' and read-only is a paying company past its grace (an active company without dates is always full).
 */
export function readOnlyKey(plan: PlanStatus | null): 'readOnly.owner' | 'readOnlyPaid.owner' | 'readOnly.other' {
  if (!plan?.isOwner) return 'readOnly.other';
  return plan.state === 'active' ? 'readOnlyPaid.owner' : 'readOnly.owner';
}

/** Whole days from one yyyy-mm-dd to another (b - a); never moved through a time zone. */
export function daysBetween(a: string, b: string): number {
  const t = (s: string) => {
    const [y, m, d] = s.split('-').map(Number);
    return Date.UTC(y!, (m ?? 1) - 1, d ?? 1);
  };
  return Math.round((t(b) - t(a)) / 86_400_000);
}

/** '2026-12-31' -> '31/12/2026'. */
export function frDay(iso: string): string {
  return iso.split('-').reverse().join('/');
}

/** From this many days before paid_until the owner is reminded (the 10-day and 3-day marks of the billing mails). */
export const RENEWAL_NOTICE_DAYS = 10;
export const RENEWAL_URGENT_DAYS = 3;

export type PaidNotice =
  | { kind: 'renewal'; days: number; paidUntil: string; urgent: boolean }
  | { kind: 'overdue'; paidUntil: string; graceUntil: string };

/**
 * The paid-subscription notice shown to the owner while access is still full: renewal in 10 days or less (urgent at
 * 3), or overdue and inside the grace. null for everyone else (no subscription, trial, read-only: the red strip
 * and the lock page speak then).
 */
export function paidNotice(plan: PlanStatus | null): PaidNotice | null {
  const s = plan?.subscription;
  if (!plan || !plan.isOwner || plan.state !== 'active' || plan.access !== 'full' || !s || !s.paidUntil || !s.graceUntil || s.daysToPaidUntil === null) return null;
  const d = s.daysToPaidUntil;
  if (d < 0) return { kind: 'overdue', paidUntil: s.paidUntil, graceUntil: s.graceUntil };
  if (d <= RENEWAL_NOTICE_DAYS) return { kind: 'renewal', days: d, paidUntil: s.paidUntil, urgent: d <= RENEWAL_URGENT_DAYS };
  return null;
}

/**
 * Days until the account is blocked, for a paying company that is read-only (1 = blocked tomorrow). The first blocked day
 * is grace_until + 31: 30 days read-only after the grace, the same window as a trial. null when not known.
 */
export function paidDaysUntilBlock(plan: PlanStatus | null): number | null {
  const s = plan?.subscription;
  if (!plan || plan.state !== 'active' || plan.access !== 'read_only' || !s || !s.paidUntil || !s.graceUntil || s.daysToPaidUntil === null) return null;
  return s.daysToPaidUntil + daysBetween(s.paidUntil, s.graceUntil) + 31;
}

/** The bank transfer selector only lists prepaid terms. Other period codes belong to history. */
export function transferOptionLabel(period: string): 'transfer.optionSemiannual' | 'transfer.optionYearly' | null {
  if (period === 'semiannual') return 'transfer.optionSemiannual';
  if (period === 'yearly') return 'transfer.optionYearly';
  return null;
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

/** Above this many days left the owner sees the calm 1-line dismissible strip (A4: days 1-5 of a 7-day trial). */
export const HIDE_ABOVE_DAYS = 2;
