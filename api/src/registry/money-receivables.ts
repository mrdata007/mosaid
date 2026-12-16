import { defineOp, MoneyEmailReview, moneyReceivableCheck, moneyReceivables, moneyRecordContact, z } from '@erp/contract';
import { registerOp } from '../op-registry.js';

// 1537 checks the company, financial permissions and invoice visibility again for each operation.
const view = ['cash.view', 'payments.view', 'supplier_payments.view', 'sales.view', 'collection.view'];
// Route-only. No public operation, agent commit or batch accepts an e-mail claim.
export const MONEY_EMAIL_INTERNAL_ENTRIES = [
  registerOp(defineOp({
    name: 'money._email_review', input: MoneyEmailReview, output: z.record(z.string(), z.unknown()),
  }), {
    sql: 'SELECT app.money_email_review($1::uuid, $2::text) AS v',
    params: i => [i.invoiceId, i.revision], guard: 'owner', map: rows => rows[0]?.v as never,
  }),
  registerOp(defineOp({
    name: 'money._email_claim', input: MoneyEmailReview.extend({ digest: z.string() }), output: z.uuid(),
  }), {
    sql: 'SELECT app.money_email_claim($1::uuid, $2::text, $3::text) AS v',
    params: i => [i.invoiceId, i.revision, i.digest], guard: 'owner', map: rows => rows[0]?.v as never,
  }),
  registerOp(defineOp({
    name: 'money._email_finish',
    input: z.strictObject({ id: z.uuid(), status: z.enum(['sent','failed','unknown']) }), output: z.boolean(),
  }), {
    sql: 'SELECT app.money_email_finish($1::uuid, $2::text) AS v',
    params: i => [i.id, i.status], guard: 'owner', map: rows => rows[0]?.v as never,
  }),
];
export const MONEY_RECEIVABLE_ENTRIES = [
  registerOp(moneyReceivables, {
    sql: 'SELECT app.money_receivables($1::text) AS v',
    params: i => [i.after],
    guard: { allOf: view },
    map: rows => rows[0]?.v as never,
  }),
  registerOp(moneyReceivableCheck, {
    sql: 'SELECT app.money_receivable_check($1::uuid, $2::text) AS v',
    params: i => [i.invoiceId, i.revision],
    guard: { allOf: [...view, 'collection.send'] },
    map: rows => rows[0]?.v as never,
  }),
  registerOp(moneyRecordContact, {
    sql: 'SELECT app.money_record_contact($1::uuid, $2::text, $3::text, $4::date, $5::uuid) AS v',
    params: i => [i.invoiceId, i.revision, i.channel, i.promiseOn, i.eventId],
    guard: { allOf: [...view, 'collection.send'] },
    map: rows => rows[0]?.v as never,
  }),
];
