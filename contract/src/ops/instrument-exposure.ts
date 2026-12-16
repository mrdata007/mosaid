import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id } from './common.js';
import { IsoDate } from './sales.js';

const Centimes = z.string().regex(/^(0|[1-9][0-9]*)$/);
const Bucket = z.enum(['pending', 'bounced']);
const Page = z.int().positive().max(2_147_483_647);
const Invoice = z.strictObject({
  id: Id,
  reference: z.string(),
  appliedCentimes: Centimes,
  openCentimes: Centimes,
  ifUnpaidCentimes: Centimes.nullable(),
});
const Paper = z.strictObject({
  id: Id,
  method: z.enum(['cheque', 'lcn']),
  status: z.enum(['recorded', 'deposited', 'bounced']),
  reference: z.string(),
  party: z.string(),
  dueDate: IsoDate.nullable(),
  changedOn: IsoDate,
  amountCentimes: Centimes,
  unallocatedCentimes: Centimes.nullable(),
  ifUnpaidCentimes: Centimes.nullable(),
  invoices: z.array(Invoice),
  hasReplacement: z.boolean(),
});
export type ExposurePaper = z.infer<typeof Paper>;

export const moneyInstrumentExposure = defineOp({
  name: 'money.instrument_exposure',
  input: z.strictObject({ bucket: Bucket.optional(), page: Page.optional() }),
  output: z.discriminatedUnion('state', [
    z.strictObject({ state: z.literal('off') }),
    z.strictObject({ state: z.literal('empty'), today: IsoDate }),
    z.strictObject({
      state: z.literal('ready'), today: IsoDate, bucket: Bucket, page: Page,
      pendingCount: z.int().nonnegative(), pendingCentimes: Centimes.nullable(),
      bouncedCount: z.int().nonnegative(), bouncedCentimes: Centimes.nullable(),
      items: z.array(Paper).min(1).max(50),
    }),
  ]),
});
