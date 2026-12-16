import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id } from './common.js';
import { IsoDate } from './sales.js';

const Centimes = z.string().regex(/^[1-9][0-9]*$/);
const Token = z.string().regex(/^[a-f0-9]{64}$/);
const Manual = z.enum(['call', 'whatsapp']);
const Selection = { invoiceId: Id, revision: Token };
// Dedicated, single-document HTTP routes. No destination, sender, amount or text in requests.
export const MoneyEmailReview = z.strictObject(Selection);
export const MoneyEmailConfirm = MoneyEmailReview.extend({ approval: Token, confirm: z.literal(true) });
export const MoneyEmailDraft = z.strictObject({
  from: z.email(), to: z.email(), subject: z.string(), text: z.string(),
  language: z.enum(['fr', 'ar']), approval: Token,
});
export const MoneyEmailResult = z.strictObject({ status: z.enum(['sent', 'failed', 'unknown']) });
const Row = z.strictObject({
  ...Selection,
  customer: z.string(),
  reference: z.string(),
  kind: z.enum(['invoice', 'opening']),
  dueDate: IsoDate.nullable(),
  daysLate: z.int().nonnegative().nullable(),
  openCentimes: Centimes,
  lastContact: z.strictObject({
    date: IsoDate,
    channel: z.enum(['call', 'whatsapp', 'email', 'share', 'copy']),
  }).nullable(),
  promiseOn: IsoDate.nullable(),
  pause: z.strictObject({
    scope: z.enum(['invoice', 'customer']),
    reason: z.string(),
    until: IsoDate.nullable(),
  }).nullable(),
  phone: z.string().nullable(),
  action: z.enum(['allowed', 'view', 'paused', 'promised', 'undated', 'not_due', 'disabled']),
}).refine(r => (r.action === 'allowed' || r.phone === null)
  && (r.dueDate === null) === (r.daysLate === null)
  && (r.action !== 'allowed' || (r.pause === null && (r.daysLate ?? 0) > 0)));
export type ReceivableRow = z.infer<typeof Row>;

export const moneyReceivables = defineOp({
  name: 'money.receivables',
  input: z.strictObject({ after: Token.nullable() }),
  output: z.strictObject({
    state: z.enum(['off', 'empty', 'ready', 'stale']),
    today: IsoDate,
    totalCentimes: Centimes.nullable(),
    count: z.int().nonnegative(),
    rows: z.array(Row).max(25),
    next: Token.nullable(),
  }).refine(r => r.state === 'ready'
    ? r.totalCentimes !== null && r.rows.length > 0 && r.count >= r.rows.length
    : r.totalCentimes === null && !r.rows.length && !r.count && r.next === null),
});

export const moneyReceivableCheck = defineOp({
  name: 'money.receivable_check',
  input: z.strictObject(Selection),
  output: z.strictObject({ valid: z.boolean() }),
});

// Explicit log of a real conversation. No draft, recipient or monetary value is accepted.
export const moneyRecordContact = defineOp({
  name: 'money.record_contact',
  input: z.strictObject({ ...Selection, channel: Manual, promiseOn: z.iso.date().nullable(), eventId: Id }),
  output: z.strictObject({ recorded: z.boolean() }),
});

export const MONEY_RECEIVABLE_OPS = [moneyReceivables, moneyReceivableCheck, moneyRecordContact] as const;
