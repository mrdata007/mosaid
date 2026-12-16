import { z } from 'zod';
import { defineOp } from '../op.js';
import { moneyWeekly, moneyWeeklyRows } from './weekly-money.js';

export const moneyFinanceWeekly = defineOp({
  name: 'money.finance_weekly',
  input: z.strictObject({ includeProgress: z.boolean().optional() }),
  output: moneyWeekly.output.safeExtend({
    progress: z.strictObject({
      invoices: z.int().min(0).max(4).nullable(),
      instruments: z.int().min(0).max(1).nullable(),
    }).optional(),
  }).refine(({ state, progress }) => !progress || state === 'learning'),
});

export const moneyFinanceWeeklyRows = defineOp({
  name: 'money.finance_weekly_rows',
  input: moneyWeeklyRows.input.extend({ includeReminders: z.boolean().optional() }),
  output: moneyWeeklyRows.output.safeExtend({
    rows: z.array(moneyWeeklyRows.output.shape.rows.element.extend({
      reminderRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    })).max(50),
  }),
});
