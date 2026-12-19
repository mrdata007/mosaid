// Plan changes (trial / active / locked): the rules shared by the server CLI (cli/set-plan.ts) and
// the admin program (write-routes.ts). The database applies the same ones again (app.admin_set_plan,
// 0060; staff.set_plan_once, 0207). A wrong value throws Error('invalid_input').
export const PLAN_STATES = ['trial', 'active', 'locked'] as const;
export type PlanStateArg = (typeof PLAN_STATES)[number];

export const TRIAL_DAYS_MIN = 1;
export const TRIAL_DAYS_MAX = 365;
/** A trial started or restarted without a number of days: 7 (migration 1577, app.admin_set_plan; the same 7 as
 * PRICING_TERMS.trialDays and a new company's column default). The database applies it: the API sends NULL. */
export const TRIAL_DAYS_DEFAULT = 7;
export const PLAN_NOTE_MAX = 500;

export interface PlanChange {
  state: PlanStateArg;
  /** trial only: the new trial ends Casablanca-today + N days (default 7 in the database, migration 1577). */
  trialDays?: number | null;
}

export const isPlanState = (s: unknown): s is PlanStateArg => typeof s === 'string' && (PLAN_STATES as readonly string[]).includes(s);

/** trialDays only with 'trial', and 1..365. */
export function checkPlanChange(c: PlanChange): void {
  if (!isPlanState(c.state)) throw new Error('invalid_input');
  const d = c.trialDays ?? null;
  if (d === null) return;
  if (c.state !== 'trial' || !Number.isInteger(d) || d < TRIAL_DAYS_MIN || d > TRIAL_DAYS_MAX) throw new Error('invalid_input');
}

/** Suspending a company or lifting a suspension (to or from 'locked') is an admin action (plan §4 0207). */
export function planChangeNeedsAdmin(from: PlanStateArg | null, to: PlanStateArg): boolean {
  return to === 'locked' || from === 'locked';
}
