import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id } from './common.js';
import { IsoDate } from './sales.js';

const bucket = z.enum(['credit', 'debit', 'unallocated', 'incoming', 'outgoing']);
export type BankGapBucket = z.infer<typeof bucket>;
const amount = z.string().regex(/^[1-9][0-9]*$/);
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const report = z.strictObject({
  state: z.literal('ready'), today: IsoDate, ledgerLive: z.boolean(), sales: z.boolean(),
  accounts: z.array(z.strictObject({
    id: Id, label: z.string(), active: z.boolean(), lastReconciled: IsoDate.nullable(), ledgerGap: z.boolean(),
    statement: z.strictObject({
      id: Id, from: IsoDate, to: IsoDate, stale: z.boolean(), status: z.enum(['balanced', 'reconciled']),
      closing: z.string().regex(/^-?[0-9]+$/),
    }).nullable(),
  })),
  totals: z.array(z.strictObject({ bucket, count: z.int().positive(), centimes: amount, revision })).max(5),
  rows: z.array(z.strictObject({
    id: Id, day: IsoDate, bank: z.string().nullable(), reference: z.string(),
    statementEnd: IsoDate.nullable(), original: amount, centimes: amount,
    status: z.enum(['recorded', 'deposited', 'cleared']).nullable(),
  })).max(25),
});
export type BankGapReport = z.infer<typeof report>;

export const moneyBankGaps = defineOp({
  name: 'money.bank_gaps',
  input: z.strictObject({ bucket: bucket.optional(), page: z.int().min(1).max(2147483647).optional(), revision: revision.optional() })
    .refine(i => ((i.page ?? 1) === 1 || !!i.revision) && (!i.revision || !!i.bucket)),
  output: z.union([z.strictObject({ state: z.enum(['off', 'restricted', 'changed']) }), report]),
});
