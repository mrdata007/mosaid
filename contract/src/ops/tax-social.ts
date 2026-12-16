import { z } from 'zod';
import { defineOp } from '../op.js';
import { IsoDate } from './sales.js';
import { Id } from './common.js';

const cents = z.string().regex(/^-?(0|[1-9][0-9]*)$/);
const vat = z.strictObject({
  start: IsoDate, end: IsoDate, baseDate: IsoDate,
  period: z.enum(['monthly', 'quarterly']), regime: z.enum(['encaissement', 'debit']),
  estimate: cents.nullable(),
  rows: z.array(z.strictObject({
    side: z.enum(['collected', 'deductible']), rateBp: z.number().int().nullable(), centimes: cents,
  })),
  declaration: z.strictObject({ id: Id, due: cents, credit: cents }).nullable(),
});
const run = z.strictObject({
  id: Id, month: IsoDate, contribution: cents.nullable(), remaining: cents.nullable(),
  transfers: z.array(z.strictObject({ id: Id, date: IsoDate, centimes: cents })),
  checkCheques: z.boolean(),
});
const report = z.strictObject({
  state: z.literal('ready'), today: IsoDate,
  vat: vat.nullable(), cnss: z.array(run).nullable(),
});
export type TaxSocialReport = z.infer<typeof report>;
export const moneyTaxSocial = defineOp({
  name: 'money.tax_social',
  input: z.strictObject({}),
  output: z.union([z.strictObject({ state: z.enum(['off', 'restricted']) }), report]),
});
