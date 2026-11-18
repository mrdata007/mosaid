// Comptabilité, server half (Plan 4b; catalogue comptabilite.md C-10 … C-26). Reads only, over the
// existing tables and functions (0026 supplier invoices, 0032 cash, 0033 / 0035 payments and aging,
// 0034 / 0036 VAT summary). No rule here: every amount comes from the database. Customer invoices
// and credit notes are invoices.list / invoices.get (invoicing.ts, filters 'invoices' / 'credit_notes').
import { z } from 'zod';
import { defineOp } from '../op.js';
import { GroupKey, Id, listPage, listQuery, Timestamp } from './common.js';
import { IsoDate } from './sales.js';

export const PaymentRow = z.strictObject({
  id: Id,
  number: z.number().int().nullable(),
  year: z.number().int().nullable(),
  method: z.enum(['cash', 'cheque', 'transfer', 'lcn']),
  status: z.enum(['recorded', 'deposited', 'cleared', 'bounced', 'cancelled']),
  amountCentimes: z.number().int(),
  /** Sum of the allocations still in force. */
  allocatedCentimes: z.number().int(),
  paidOn: IsoDate,
  dueDate: IsoDate.nullable(),
  partnerId: Id.nullable(),
  partnerName: z.string().nullable(),
  instrumentNumber: z.string().nullable(),
});

/**
 * Filters: status values OR-ed, AND method values OR-ed. Search: partner (contains) or number
 * (exact). Groups: partner / status / method. Totals: count and amount (in ttcCentimes; htCentimes null).
 */
const paymentsQuery = () =>
  listQuery({
    filters: ['recorded', 'deposited', 'cleared', 'bounced', 'cancelled', 'cash', 'cheque', 'transfer', 'lcn'],
    groupBys: ['partner', 'status', 'method'],
    searchFields: ['partner', 'number'],
    sortFields: ['date', 'amount', 'partner', 'status'],
    defaultSort: { field: 'date', dir: 'desc' },
  }).extend(GroupKey);
export const PaymentsQuery = paymentsQuery();

/** payments.view. Customer payments (Clients › Paiements, C-15). */
export const paymentsList = defineOp({ name: 'payments.list', input: PaymentsQuery, output: listPage(PaymentRow) });
/** supplier_payments.view. Supplier payments (Fournisseurs › Paiements, C-24). */
export const supplierPaymentsList = defineOp({ name: 'supplier_payments.list', input: paymentsQuery(), output: listPage(PaymentRow) });

/** payments.view. One customer payment with its allocations; null if not found (or a supplier payment). */
export const paymentsGet = defineOp({
  name: 'payments.get',
  input: z.strictObject({ paymentId: Id }),
  output: PaymentRow.extend({
    direction: z.enum(['in', 'out']),
    bankName: z.string().nullable(),
    drawerName: z.string().nullable(),
    note: z.string().nullable(),
    createdAt: Timestamp,
    allocations: z.array(
      z.strictObject({
        documentId: Id,
        displayNumber: z.string().nullable(),
        amountCentimes: z.number().int(),
        released: z.boolean(),
      }),
    ),
  }).nullable(),
});

/** supplier_payments.view. One supplier payment with its allocations; null if not found. */
export const supplierPaymentsGet = defineOp({ name: 'supplier_payments.get', input: paymentsGet.input, output: paymentsGet.output });

export const BillRow = z.strictObject({
  id: Id,
  kind: z.enum(['invoice', 'credit_note', 'opening']),
  status: z.enum(['proposed', 'needs_check', 'confirmed', 'rejected', 'cancelled']),
  number: z.number().int().nullable(),
  year: z.number().int().nullable(),
  supplierId: Id.nullable(),
  supplierName: z.string().nullable(),
  supplierRef: z.string().nullable(),
  invoiceDate: IsoDate.nullable(),
  dueDate: IsoDate.nullable(),
  totalCentimes: z.number().int(),
  vatCentimes: z.number().int(),
});

/**
 * purchases.view. Vendor bills (Fournisseurs › Factures, C-20). Filters: status values OR-ed, AND
 * 'invoices' / 'credit_notes' OR-ed. Search: supplier (contains) or the supplier's reference (exact).
 * Totals: HT (total - VAT) and TTC (total).
 */
export const BillsQuery = listQuery({
  filters: ['proposed', 'needs_check', 'confirmed', 'rejected', 'cancelled', 'invoices', 'credit_notes'],
  groupBys: ['supplier', 'status'],
  searchFields: ['supplier', 'reference'],
  sortFields: ['date', 'due', 'total', 'supplier', 'status'],
  defaultSort: { field: 'date', dir: 'desc' },
}).extend(GroupKey);
export const billsList = defineOp({ name: 'bills.list', input: BillsQuery, output: listPage(BillRow) });

/** purchases.view. One vendor bill with its lines; null if not visible. */
export const billsGet = defineOp({
  name: 'bills.get',
  input: z.strictObject({ billId: Id }),
  output: BillRow.extend({
    checkReason: z.string().nullable(),
    photoPath: z.string().nullable(),
    lines: z.array(
      z.strictObject({
        position: z.number().int(),
        itemId: Id.nullable(),
        description: z.string(),
        qty: z.string(),
        lineTotalCentimes: z.number().int(),
        vatCentimes: z.number().int(),
        vatRateBp: z.number().int(),
      }),
    ),
  }).nullable(),
});

export const AgingRow = z.strictObject({
  partnerId: Id,
  partnerName: z.string().nullable(),
  totalOpenCentimes: z.number().int(),
  notDueCentimes: z.number().int(),
  d1To30Centimes: z.number().int(),
  d31To60Centimes: z.number().int(),
  d61To90Centimes: z.number().int(),
  d90PlusCentimes: z.number().int(),
  pendingInstrumentsCentimes: z.number().int(),
  unallocatedCentimes: z.number().int(),
  creditCentimes: z.number().int(),
});
const AsOf = z.strictObject({ asOf: IsoDate.nullable().default(null) });
/** payments.view. "Montants clients à régler" / relances data (C-14, C-16): app.receivables_aging. asOf null = today. */
export const receivablesAging = defineOp({ name: 'receivables.aging', input: AsOf, output: z.array(AgingRow) });
/** supplier_payments.view. "Montants fournisseurs à régler" (C-22): app.payables_aging. */
export const payablesAging = defineOp({ name: 'payables.aging', input: AsOf, output: z.array(AgingRow) });

/** vat.view. The month's VAT summary (app.vat_summary, accrual) and settled VAT (app.vat_settled_summary). */
export const vatSummary = defineOp({
  name: 'vat.summary',
  input: z.strictObject({ year: z.number().int().min(2000).max(2100), month: z.number().int().min(1).max(12) }),
  output: z.strictObject({
    lines: z.array(
      z.strictObject({ side: z.string(), source: z.string(), vatRateBp: z.number().int(), baseHtCentimes: z.number().int(), vatCentimes: z.number().int() }),
    ),
    settled: z.array(z.strictObject({ side: z.string(), vatCentimes: z.number().int() })),
  }),
});

/** cash.view. Cash registers with their balance (view cash_register_balances). */
export const cashRegisters = defineOp({
  name: 'cash.registers',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({ id: Id, name: z.string(), photoPath: z.string().nullable(), active: z.boolean(), balanceCentimes: z.number().int() }),
  ),
});

export const ACCOUNTING_OPS = [
  paymentsList,
  supplierPaymentsList,
  paymentsGet,
  supplierPaymentsGet,
  billsList,
  billsGet,
  receivablesAging,
  payablesAging,
  vatSummary,
  cashRegisters,
] as const;
