// Delivery notes and invoices (Plan 4b S2, for V5 "À facturer"; database: 0028 / 0029 / 0035).
// No rule here: numbers, totals, the invoicing_live lock (not_live), the Checker (check_required)
// and stock come from the database. Posting and cancelling a posted note need a fresh PIN.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Decimal, GroupKey, Id, IdAnswer, listPage, listQuery, Ok, Qty, Timestamp } from './common.js';
import { IsoDate } from './sales.js';

// ---- delivery notes ---------------------------------------------------------------------------

export const DeliveryRow = z.strictObject({
  id: Id,
  number: z.number().int().nullable(),
  year: z.number().int().nullable(),
  /** The printed number built by the database (0056: BL-YYYY-NNNN); null for a draft (shown as Brouillon / Nouveau). */
  displayNumber: z.string().nullable(),
  status: z.enum(['draft', 'posted', 'cancelled']),
  deliveryDate: IsoDate,
  customerId: Id,
  customerName: z.string(),
  salesOrderId: Id.nullable(),
  /** Posted and no line on a live (not cancelled) invoice yet. */
  toInvoice: z.boolean(),
  createdAt: Timestamp,
});

/**
 * sales.view. Filters: 'mine' AND (status filters OR-ed) AND 'to_invoice' (posted, no line on a live
 * invoice: the "À facturer" list). Search: customer (contains) or number (BL-2026-0211, 2026-211, 211 or 0211; 0056). Groups: customer /
 * status (no amounts on a delivery note: sums are null).
 */
export const DeliveriesQuery = listQuery({
  filters: ['mine', 'draft', 'posted', 'cancelled', 'to_invoice'],
  groupBys: ['customer', 'status'],
  searchFields: ['customer', 'number'],
  sortFields: ['date', 'number', 'customer', 'status'],
  defaultSort: { field: 'date', dir: 'desc' },
});
export const deliveriesList = defineOp({ name: 'deliveries.list', input: DeliveriesQuery, output: listPage(DeliveryRow) });

/** sales.view. One note with its lines (no price on a delivery note); null if not found. */
export const deliveriesGet = defineOp({
  name: 'deliveries.get',
  input: z.strictObject({ deliveryNoteId: Id }),
  output: DeliveryRow.extend({
    locationId: Id,
    lines: z.array(
      z.strictObject({
        position: z.number().int(),
        itemId: Id,
        description: z.string(),
        unitId: Id,
        qty: Decimal,
        salesOrderLineId: Id.nullable(),
      }),
    ),
  }).nullable(),
});

/** sales.manage. A draft note (from an order or not); posting takes the stock out. */
export const deliveriesCreate = defineOp({
  name: 'deliveries.create',
  input: z.strictObject({
    customerId: Id,
    lines: z
      .array(
        z.strictObject({
          itemId: Id.optional(),
          description: z.string().trim().min(1).max(300).optional(),
          unitId: Id.optional(),
          qty: Qty,
          salesOrderLineId: Id.optional(),
        }),
      )
      .min(1)
      .max(200),
    salesOrderId: Id.nullable().default(null),
    projectId: Id.nullable().default(null),
    locationId: Id.nullable().default(null),
  }),
  output: IdAnswer,
});

/** sales.post, step-up. draft -> posted: numbered, stock out (insufficient_stock, over_delivered). */
export const deliveriesPost = defineOp({
  name: 'deliveries.post',
  input: z.strictObject({ deliveryNoteId: Id }),
  output: z.strictObject({ number: z.number().int() }),
  stepUp: true,
});

/** sales.post, step-up. Cancels a note with a reason; the database decides what that undoes (an invoiced note -> document_linked). */
export const deliveriesCancel = defineOp({
  name: 'deliveries.cancel',
  input: z.strictObject({ deliveryNoteId: Id, reason: z.string().trim().min(1).max(300) }),
  output: Ok,
  stepUp: true,
});

// ---- invoices ---------------------------------------------------------------------------------

export const InvoiceRow = z.strictObject({
  id: Id,
  kind: z.enum(['invoice', 'credit_note', 'opening']),
  status: z.enum(['draft', 'posted', 'cancelled']),
  number: z.number().int().nullable(),
  year: z.number().int().nullable(),
  /** The printed number (e.g. FA-2026-0001), set by the database at posting. */
  displayNumber: z.string().nullable(),
  invoiceDate: IsoDate.nullable(),
  dueDate: IsoDate.nullable(),
  customerId: Id,
  customerName: z.string(),
  salesOrderId: Id.nullable(),
  htCentimes: z.number().int(),
  vatCentimes: z.number().int(),
  ttcCentimes: z.number().int(),
  createdAt: Timestamp,
});

/**
 * sales.view. Filters: 'mine' AND (status filters OR-ed) AND (kind filters OR-ed). Search: customer
 * (contains) or number (the printed number, exact). Groups: customer / status with server sums.
 */
export const InvoicesQuery = listQuery({
  filters: ['mine', 'draft', 'posted', 'cancelled', 'invoices', 'credit_notes'],
  groupBys: ['customer', 'status'],
  searchFields: ['customer', 'number'],
  sortFields: ['date', 'due', 'number', 'customer', 'total', 'status'],
  defaultSort: { field: 'date', dir: 'desc' },
}).extend(GroupKey);
export const invoicesList = defineOp({ name: 'invoices.list', input: InvoicesQuery, output: listPage(InvoiceRow) });

/** sales.view. One invoice with its lines; null if not found. */
export const invoicesGet = defineOp({
  name: 'invoices.get',
  input: z.strictObject({ invoiceId: Id }),
  output: InvoiceRow.extend({
    pricesIncludeVat: z.boolean(),
    lines: z.array(
      z.strictObject({
        position: z.number().int(),
        itemId: Id.nullable(),
        description: z.string(),
        unitId: Id.nullable(),
        qty: Decimal,
        unitPriceCentimes: z.number().int(),
        vatRateBp: z.number().int(),
        htCentimes: z.number().int(),
        vatCentimes: z.number().int(),
        ttcCentimes: z.number().int(),
        deliveryNoteLineId: Id.nullable(),
        salesOrderLineId: Id.nullable(),
      }),
    ),
  }).nullable(),
});

/** sales.manage. One draft invoice from posted delivery notes of one customer (prices from the order). */
export const invoicesCreateFromDeliveries = defineOp({
  name: 'invoices.create_from_deliveries',
  input: z.strictObject({ deliveryNoteIds: z.array(Id).min(1).max(50), invoiceDate: IsoDate.nullable().default(null) }),
  output: IdAnswer,
});

/** sales.manage. Cancels a draft invoice (a posted one is corrected by a credit note). */
export const invoicesCancelDraft = defineOp({
  name: 'invoices.cancel_draft',
  input: z.strictObject({ invoiceId: Id }),
  output: Ok,
});

export const INVOICING_OPS = [
  deliveriesList,
  deliveriesGet,
  deliveriesCreate,
  deliveriesPost,
  deliveriesCancel,
  invoicesList,
  invoicesGet,
  invoicesCreateFromDeliveries,
  invoicesCancelDraft,
] as const;
