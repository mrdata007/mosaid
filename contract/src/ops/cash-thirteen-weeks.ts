import { z } from 'zod';
import { defineOp } from '../op.js';
import { CashForecastLineKind, CashRecurringDirection } from './cash-forecast.js';
import { IsoDate } from './sales.js';
import { Id } from './common.js';

// No JSON number conversion at any stage, even for aggregate balances.
const amount = z.string().regex(/^-?(0|[1-9][0-9]*)$/);
const flow = z.string().regex(/^[1-9][0-9]*$/);
const line = z.strictObject({
  kind: CashForecastLineKind, id: Id.nullable(), due: IsoDate.nullable(),
  label: z.string().nullable(), reference: z.string().nullable(),
  direction: CashRecurringDirection, centimes: flow, estimate: z.boolean(),
});
const balances = { with: amount.nullable(), without: amount.nullable() };
const week = z.strictObject({
  from: IsoDate, to: IsoDate, in: flow.nullable(), out: flow.nullable(), ...balances,
  days: z.array(z.strictObject({ day: IsoDate, ...balances, rows: z.array(line) })).length(7),
});
const projection = z.strictObject({
  state: z.literal('ready'), basis: z.enum(['ready', 'bank', 'empty', 'partial', 'paper']),
  bankDay: IsoDate.nullable(), payroll: z.boolean(), vat: z.boolean(),
  opening: z.strictObject({
    centimes: amount,
    rows: z.array(z.strictObject({
      kind: z.enum(['cash', 'bank']), label: z.string().nullable(), date: IsoDate, centimes: amount,
    })).min(1),
  }).nullable(),
  firstWith: IsoDate.nullable(), firstWithout: IsoDate.nullable(),
  excluded: z.array(line), weeks: z.array(week).length(13),
});
export type CashProjection = z.infer<typeof projection>;
export type CashProjectionLine = z.infer<typeof line>;

export const moneyCashThirteenWeeks = defineOp({
  name: 'money.cash_thirteen_weeks',
  input: z.strictObject({}),
  output: z.union([z.strictObject({ state: z.enum(['off', 'disabled']) }), projection]),
});
