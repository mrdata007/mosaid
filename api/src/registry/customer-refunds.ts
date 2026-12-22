// Customer refunds (1601, REVIEW STOP: money): one app.* call each; every rule is the database's.
import { customerRefundsCancel, customerRefundsList, customerRefundsOptions, customerRefundsRecord } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, int, str, strOrNull } from '../rows.js';

const read = { permission: 'payments.view' } as const;
// money out to a customer: as recording a payment and as paying a supplier, together (like payments.endorse)
const write = { allOf: ['payments.record', 'supplier_payments.record'] } as const;

export const CUSTOMER_REFUND_ENTRIES = [
  registerOp(customerRefundsOptions, {
    sql: 'SELECT app.customer_refund_options($1, $2) AS v',
    params: (i) => [i.customerId, i.creditNoteId], guard: read, map: (rows) => rows[0]?.v as never,
  }),
  registerOp(customerRefundsList, {
    sql: `SELECT id, number, customer_id, customer_name, credit_note_id, credit_note_number, method, amount_centimes, refunded_on::text AS refunded_on,
                 cash_register_name, bank_account_label, note, cancelled_on::text AS cancelled_on, cancel_reason
            FROM app.customer_refunds_rows($1, $2, $3::date, $4::date, $5, $6)`,
    params: (i) => [i.customerId ?? null, i.creditNoteId ?? null, i.from ?? null, i.to ?? null, i.limit, i.offset],
    guard: read,
    map: (rows) => rows.map((r) => ({
      id: str(r.id),
      number: str(r.number),
      customerId: str(r.customer_id),
      customerName: str(r.customer_name),
      creditNoteId: strOrNull(r.credit_note_id),
      creditNoteNumber: strOrNull(r.credit_note_number),
      method: str(r.method) as 'cash' | 'transfer',
      amountCentimes: int(r.amount_centimes),
      refundedOn: str(r.refunded_on),
      cashRegisterName: strOrNull(r.cash_register_name),
      bankAccountLabel: strOrNull(r.bank_account_label),
      note: strOrNull(r.note),
      cancelledOn: strOrNull(r.cancelled_on),
      cancelReason: strOrNull(r.cancel_reason),
    })),
  }),
  registerOp(customerRefundsRecord, {
    sql: 'SELECT app.record_customer_refund_once($1, $2, $3, $4::app.payment_method, $5, $6::date, $7, $8, $9)::text AS id',
    params: (i) => [i.clientEventId, i.customerId, i.creditNoteId, i.method, i.amountCentimes, i.refundedOn, i.cashRegisterId, i.bankAccountId, i.note ?? null],
    guard: write, map: idOf,
  }),
  registerOp(customerRefundsCancel, {
    sql: 'SELECT app.cancel_customer_refund_once($1, $2, $3::date, $4)::text AS id',
    params: (i) => [i.clientEventId, i.refundId, i.cancelledOn, i.reason], guard: write, map: idOf,
  }),
];
