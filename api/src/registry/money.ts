// Money writes (Plan 4b, REVIEW STOP): one app.*_once call each (0047: permission, event lock, replay,
// then the existing function). stepUp is enforced by the executor from the contract.
import { billsConfirm, creditNotesCreate, paymentsRecord, supplierPaymentsRecord } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, snakeKeys } from '../rows.js';

/** The database's instrument keys (migration 0033, payments): number, bank_name, drawer_name, due_date. */
const instrument = (i: { instrumentNumber?: string; bankName?: string; drawerName?: string; dueDate?: string }) =>
  JSON.stringify({
    ...(i.instrumentNumber !== undefined ? { number: i.instrumentNumber } : {}),
    ...(i.bankName !== undefined ? { bank_name: i.bankName } : {}),
    ...(i.drawerName !== undefined ? { drawer_name: i.drawerName } : {}),
    ...(i.dueDate !== undefined ? { due_date: i.dueDate } : {}),
  });

const allocations = (a: readonly { documentId: string; amountCentimes: number }[]) =>
  JSON.stringify(a.map((x) => ({ document_id: x.documentId, amount_centimes: x.amountCentimes })));

export const MONEY_ENTRIES = [
  registerOp(paymentsRecord, {
    sql: `SELECT app.record_customer_payment_once($1, $2, $3::app.payment_method, $4, $5::date, $6::jsonb, $7, $8::jsonb)::text AS id`,
    params: (i) => [i.clientEventId, i.customerId, i.method, i.amountCentimes, i.paidOn, instrument(i.instrument), i.cashRegisterId, allocations(i.allocations)],
    guard: { permission: 'payments.record' },
    map: idOf,
  }),
  registerOp(supplierPaymentsRecord, {
    sql: `SELECT app.record_supplier_payment_once($1, $2, $3::app.payment_method, $4, $5::date, $6::jsonb, $7, $8::jsonb)::text AS id`,
    params: (i) => [i.clientEventId, i.supplierId, i.method, i.amountCentimes, i.paidOn, instrument(i.instrument), i.cashRegisterId, allocations(i.allocations)],
    guard: { permission: 'supplier_payments.record' },
    map: idOf,
  }),
  registerOp(creditNotesCreate, {
    sql: `SELECT app.create_credit_note_once($1, $2, $3::jsonb, $4::date)::text AS id`,
    params: (i) => [i.clientEventId, i.invoiceId, JSON.stringify(i.lines.map((l) => snakeKeys(l))), i.date],
    guard: { permission: 'sales.manage' },
    map: idOf,
  }),
  registerOp(billsConfirm, {
    sql: `SELECT app.confirm_supplier_invoice_once($1, $2, $3)::text AS id`,
    params: (i) => [i.clientEventId, i.billId, i.receiveLocationId],
    guard: { permission: 'purchases.post' },
    map: idOf,
  }),
];
