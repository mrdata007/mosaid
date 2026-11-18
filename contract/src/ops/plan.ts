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

export const PLAN_OPS = [planStatus] as const;
