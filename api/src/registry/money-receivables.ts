import { moneyReceivableCheck, moneyReceivables, moneyRecordContact } from '@erp/contract';
import { registerOp } from '../op-registry.js';

// 1537 checks the company, financial permissions and invoice visibility again for each operation.
const view = ['cash.view', 'payments.view', 'supplier_payments.view', 'sales.view', 'collection.view'];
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
