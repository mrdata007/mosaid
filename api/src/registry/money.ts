// Money writes (Plan 4b, REVIEW STOP): one app.*_once call each (0047: permission, event lock, replay,
// then the existing function). stepUp is enforced by the executor from the contract.
import {
  billsAttachFile,
  billsConfirm,
  billsPropose,
  billsReject,
  billsRequestCheck,
  billsUpdate,
  paymentsAllocate,
  paymentsReleaseAllocation,
  supplierPaymentsAllocate,
  supplierPaymentsReleaseAllocation,
  creditNotesCreate,
  creditNotesPost,
  paymentsRecord,
  paymentsSetStatus,
  supplierPaymentsRecord,
  supplierPaymentsSetStatus,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, ok, snakeKeys, str } from '../rows.js';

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
  // 0055: post a draft credit note (sales.post), cheque / LCN cleared or bounced, reject a proposed bill.
  registerOp(creditNotesPost, {
    sql: `SELECT app.post_credit_note_once($1, $2)::text AS id`,
    params: (i) => [i.clientEventId, i.creditNoteId],
    guard: { permission: 'sales.post' },
    map: idOf,
  }),
  registerOp(paymentsSetStatus, {
    sql: `SELECT app.set_payment_status_once($1, $2, 'in', $3::app.payment_status, $4::date)::text AS id`,
    params: (i) => [i.clientEventId, i.paymentId, i.status, i.statusOn],
    guard: { permission: 'payments.record' },
    map: idOf,
  }),
  registerOp(supplierPaymentsSetStatus, {
    sql: `SELECT app.set_payment_status_once($1, $2, 'out', $3::app.payment_status, $4::date)::text AS id`,
    params: (i) => [i.clientEventId, i.paymentId, i.status, i.statusOn],
    guard: { permission: 'supplier_payments.record' },
    map: idOf,
  }),
  registerOp(billsReject, {
    sql: `SELECT app.reject_supplier_invoice($1) AS done`,
    params: (i) => [i.billId],
    guard: { permission: 'purchases.manage' },
    map: ok,
  }),
  // 0074: allocate / release an existing payment (permission of the direction, then the event).
  registerOp(paymentsAllocate, {
    sql: `SELECT app.allocate_payment_once($1, 'in', $2, $3, $4)::text AS id`,
    params: (i) => [i.clientEventId, i.paymentId, i.documentId, i.amountCentimes],
    guard: { permission: 'payments.record' },
    map: idOf,
  }),
  registerOp(supplierPaymentsAllocate, {
    sql: `SELECT app.allocate_payment_once($1, 'out', $2, $3, $4)::text AS id`,
    params: (i) => [i.clientEventId, i.paymentId, i.documentId, i.amountCentimes],
    guard: { permission: 'supplier_payments.record' },
    map: idOf,
  }),
  registerOp(paymentsReleaseAllocation, {
    sql: `SELECT app.release_allocation_once($1, 'in', $2)::text AS id`,
    params: (i) => [i.clientEventId, i.allocationId],
    guard: { permission: 'payments.record' },
    map: idOf,
  }),
  registerOp(supplierPaymentsReleaseAllocation, {
    sql: `SELECT app.release_allocation_once($1, 'out', $2)::text AS id`,
    params: (i) => [i.clientEventId, i.allocationId],
    guard: { permission: 'supplier_payments.record' },
    map: idOf,
  }),
  // 0075: vendor bills entered by hand (a file is optional: "sans pièce" needs the Checker).
  // 0099: with purchaseOrderId the database makes the lines from the order (received - billed); NULL = the 0075 path.
  registerOp(billsPropose, {
    sql: `SELECT app.propose_supplier_bill_once($1, $2, $3::app.payable_kind, $4::jsonb, $5::jsonb, $6::uuid)::text AS id`,
    params: (i) => [
      i.clientEventId, i.fileId, i.kind, JSON.stringify(snakeKeys(i.header)), JSON.stringify(i.lines.map((l) => snakeKeys(l))), i.purchaseOrderId ?? null,
    ],
    guard: { permission: 'purchases.draft' },
    map: idOf,
  }),
  registerOp(billsUpdate, {
    sql: `SELECT app.update_supplier_invoice($1, $2::jsonb, $3::jsonb) AS done`,
    params: (i) => [i.billId, JSON.stringify(snakeKeys(i.header)), i.lines === null ? null : JSON.stringify(i.lines.map((l) => snakeKeys(l)))],
    guard: { permission: 'purchases.manage' },
    map: ok,
  }),
  registerOp(billsAttachFile, {
    sql: `SELECT app.attach_supplier_invoice_file($1, $2)::text AS id`,
    params: (i) => [i.billId, i.fileId],
    guard: { permission: 'purchases.manage' },
    map: idOf,
  }),
  registerOp(billsRequestCheck, {
    sql: `SELECT app.request_supplier_invoice_check($1)::text AS check_id`,
    params: (i) => [i.billId],
    guard: { permission: 'purchases.manage' },
    map: (rows) => ({ checkId: str(rows[0]?.check_id) }),
  }),
];
