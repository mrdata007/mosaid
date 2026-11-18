// Achats reads (Plan 4b; database 0025). Names follow the database; the catalogue (achats.md) is being
// written and names are aligned later. purchases.view (it requires purchase_prices.view and
// partners.view, so prices and suppliers are visible). Amounts are the stored line values summed.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Decimal, GroupKey, Id, IdAnswer, listPage, listQuery, Ok, PhotoPath, PositiveQty } from './common.js';
import { IsoDate } from './sales.js';

export const suppliersList = defineOp({
  name: 'suppliers.list',
  input: listQuery({
    filters: ['active', 'archived'],
    groupBys: ['city'],
    searchFields: ['name', 'city', 'ice'],
    sortFields: ['name', 'city'],
    defaultSort: { field: 'name', dir: 'asc' },
  }).extend(GroupKey),
  output: listPage(
    z.strictObject({
      id: Id,
      name: z.string(),
      photoPath: z.string(),
      legalName: z.string().nullable(),
      ice: z.string().nullable(),
      city: z.string().nullable(),
      phone: z.string().nullable(),
      active: z.boolean(),
    }),
  ),
});

export const PurchaseOrderRow = z.strictObject({
  id: Id,
  number: z.number().int().nullable(),
  year: z.number().int().nullable(),
  status: z.enum(['draft', 'sent', 'closed', 'cancelled']),
  orderDate: IsoDate.nullable(),
  expectedDate: IsoDate.nullable(),
  supplierId: Id,
  supplierName: z.string(),
  totalCentimes: z.number().int(),
  vatCentimes: z.number().int(),
});
/** Filters: status values OR-ed. Search: supplier (contains) or number (exact). Totals: HT / TTC. */
export const purchaseOrdersList = defineOp({
  name: 'purchase_orders.list',
  input: listQuery({
    filters: ['draft', 'sent', 'closed', 'cancelled'],
    groupBys: ['supplier', 'status'],
    searchFields: ['supplier', 'number'],
    sortFields: ['date', 'number', 'supplier', 'total', 'status'],
    defaultSort: { field: 'date', dir: 'desc' },
  }).extend(GroupKey),
  output: listPage(PurchaseOrderRow),
});
export const purchaseOrdersGet = defineOp({
  name: 'purchase_orders.get',
  input: z.strictObject({ purchaseOrderId: Id }),
  output: PurchaseOrderRow.extend({
    note: z.string().nullable(),
    lines: z.array(
      z.strictObject({
        position: z.number().int(),
        itemId: Id,
        unitId: Id,
        qty: Decimal,
        lineTotalCentimes: z.number().int(),
        vatCentimes: z.number().int(),
      }),
    ),
  }).nullable(),
});

export const ReceiptRow = z.strictObject({
  id: Id,
  number: z.number().int().nullable(),
  year: z.number().int().nullable(),
  status: z.enum(['draft', 'posted', 'cancelled']),
  receiptDate: IsoDate.nullable(),
  supplierId: Id.nullable(),
  supplierName: z.string().nullable(),
  supplierRef: z.string().nullable(),
  purchaseOrderId: Id.nullable(),
  needsCheck: z.boolean(),
});
/** Filters: status values OR-ed, AND 'needs_check'. Search: supplier, number, supplier reference. */
export const receiptsList = defineOp({
  name: 'receipts.list',
  input: listQuery({
    filters: ['draft', 'posted', 'cancelled', 'needs_check'],
    groupBys: ['supplier', 'status'],
    searchFields: ['supplier', 'number', 'reference'],
    sortFields: ['date', 'number', 'supplier', 'status'],
    defaultSort: { field: 'date', dir: 'desc' },
  }).extend(GroupKey),
  output: listPage(ReceiptRow),
});
export const receiptsGet = defineOp({
  name: 'receipts.get',
  input: z.strictObject({ receiptId: Id }),
  output: ReceiptRow.extend({
    locationId: Id.nullable(),
    lines: z.array(
      z.strictObject({
        position: z.number().int(),
        itemId: Id.nullable(),
        description: z.string().nullable(),
        unitId: Id.nullable(),
        qty: Decimal.nullable(),
        batchNumber: z.string().nullable(),
        expiryDate: IsoDate.nullable(),
        lineTotalCentimes: z.number().int().nullable(),
        vatCentimes: z.number().int().nullable(),
        poLineId: Id.nullable(),
        /** Quantity over what is still open on the order line (app.receipt_over_qty, 0053): 0 when not over, null without an order line. */
        overQtyBase: Decimal.nullable(),
        /** Other draft receipts on the same order line (not counted in overQtyBase until posted). */
        openDrafts: z.array(z.strictObject({ receiptId: Id, qtyBase: Decimal.nullable() })),
      }),
    ),
  }).nullable(),
});

// ---- writes (0025 functions; 0052 adds the clientEventId replay as 0047 does for money) -----------
// The same clientEventId with the same content -> the first answer, nothing done twice; with other
// content or for another kind of write -> invalid_event. A new dialog = a new clientEventId.

const Money = z.number().int().min(0).max(1_000_000_000_000);
export const PoLine = z.strictObject({ itemId: Id, unitId: Id, qty: PositiveQty, lineTotalCentimes: Money, vatCentimes: Money });

/** purchases.manage. A draft order ("Demande de prix"), no number. */
export const purchaseOrdersCreate = defineOp({
  name: 'purchase_orders.create',
  input: z.strictObject({ clientEventId: Id, supplierId: Id, lines: z.array(PoLine).max(200), expectedDate: IsoDate.nullable().default(null) }),
  output: IdAnswer,
});
/** purchases.manage. Replaces the lines and expected date of a draft; not a draft -> invalid_transition. */
export const purchaseOrdersUpdate = defineOp({
  name: 'purchase_orders.update',
  input: z.strictObject({ clientEventId: Id, purchaseOrderId: Id, lines: z.array(PoLine).max(200), expectedDate: IsoDate.nullable().default(null) }),
  output: Ok,
});
/**
 * purchases.manage. draft -> sent: numbered and dated today (no e-mail is sent). The database has one
 * order step: only the "Confirmer la commande" button calls it (e-mail is off in the pilot).
 * Not a draft -> already_decided; no line -> empty_document.
 */
export const purchaseOrdersSend = defineOp({
  name: 'purchase_orders.send',
  input: z.strictObject({ clientEventId: Id, purchaseOrderId: Id }),
  output: z.strictObject({ number: z.number().int() }),
});
/** purchases.manage. draft / sent -> cancelled (posted receipts stay). Otherwise invalid_transition. */
export const purchaseOrdersCancel = defineOp({
  name: 'purchase_orders.cancel',
  input: z.strictObject({ clientEventId: Id, purchaseOrderId: Id }),
  output: Ok,
});
/**
 * purchases.manage. sent -> closed: nothing more is expected on the order ("Verrouiller"; no unlock).
 * app.close_purchase_order (0025); moves no stock, no clientEventId. Not sent -> invalid_transition.
 */
export const purchaseOrdersClose = defineOp({
  name: 'purchase_orders.close',
  input: z.strictObject({ purchaseOrderId: Id }),
  output: Ok,
});
/** purchases.view. app.po_remaining: per order line, ordered / received on posted receipts / left. */
export const purchaseOrdersRemaining = defineOp({
  name: 'purchase_orders.remaining',
  input: z.strictObject({ purchaseOrderId: Id }),
  output: z.array(
    z.strictObject({ poLineId: Id, itemId: Id, orderedQtyBase: Decimal, receivedQtyBase: Decimal, remainingQtyBase: Decimal }),
  ),
});

export const ReceiptLineIn = z.strictObject({
  itemId: Id,
  unitId: Id.nullable().default(null),
  qty: PositiveQty,
  description: z.string().trim().min(1).max(200).nullable().default(null),
  batchNumber: z.string().trim().min(1).max(60).nullable().default(null),
  expiryDate: IsoDate.nullable().default(null),
  poLineId: Id.nullable().default(null),
});

/**
 * purchases.draft. A draft receipt (app.draft_receipt): items and quantities, never a price; the
 * default warehouse and today's date. Idempotent on clientEventId in the database itself (the same id
 * again -> the same receipt). Content problems are kept with needs_check, never refused.
 */
export const receiptsDraft = defineOp({
  name: 'receipts.draft',
  input: z.strictObject({
    clientEventId: Id,
    supplierId: Id.nullable().default(null),
    purchaseOrderId: Id.nullable().default(null),
    photoPath: PhotoPath.nullable().default(null),
    lines: z.array(ReceiptLineIn).max(200),
  }),
  output: IdAnswer,
  // Shop phones send goods-in drafts (Magasin role holds purchases.draft; the worker template does not).
  shop: true,
});
/**
 * purchases.manage. Edit a draft receipt: header fields given are set (null clears, except the date);
 * lines given replace them (strict, prices allowed: lineTotalCentimes + vatCentimes together).
 * Not a draft -> already_decided; a future date -> invalid_date. Clears needs_check.
 */
export const receiptsUpdate = defineOp({
  name: 'receipts.update',
  input: z.strictObject({
    clientEventId: Id,
    receiptId: Id,
    header: z
      .strictObject({
        supplierId: Id.nullable().optional(),
        receiptDate: IsoDate.optional(),
        locationId: Id.nullable().optional(),
        supplierRef: z.string().trim().min(1).max(100).nullable().optional(),
        purchaseOrderId: Id.nullable().optional(),
      })
      .default({}),
    lines: z
      .array(ReceiptLineIn.extend({ lineTotalCentimes: Money.nullable().default(null), vatCentimes: Money.nullable().default(null) }))
      .max(200)
      .nullable()
      .default(null),
  }),
  output: Ok,
});
/** purchases.post, PIN step-up (stock moves). draft -> posted: numbered, one receipt movement per line. */
export const receiptsPost = defineOp({
  name: 'receipts.post',
  input: z.strictObject({ clientEventId: Id, receiptId: Id }),
  output: z.strictObject({ number: z.number().int() }),
  stepUp: true,
});
/**
 * purchases.post, PIN step-up. posted -> cancelled (every movement mirrored) or draft -> cancelled.
 * Reason required. Matched to a confirmed bill -> document_linked; stock gone -> insufficient_stock.
 */
export const receiptsCancel = defineOp({
  name: 'receipts.cancel',
  input: z.strictObject({ clientEventId: Id, receiptId: Id, reason: z.string().trim().min(1).max(500) }),
  output: Ok,
  stepUp: true,
});

export const PURCHASING_OPS = [
  suppliersList,
  purchaseOrdersList,
  purchaseOrdersGet,
  receiptsList,
  receiptsGet,
  purchaseOrdersCreate,
  purchaseOrdersUpdate,
  purchaseOrdersSend,
  purchaseOrdersCancel,
  purchaseOrdersClose,
  purchaseOrdersRemaining,
  receiptsDraft,
  receiptsUpdate,
  receiptsPost,
  receiptsCancel,
] as const;
