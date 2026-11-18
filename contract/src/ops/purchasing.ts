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

export const PO_STATUSES = ['draft', 'sent', 'closed', 'cancelled'] as const;
/** Filters of the order list, calendar and aggregate (one SQL condition, registry/purchasing.ts). */
export const PO_FILTERS = ['mine', 'draft', 'sent', 'closed', 'cancelled', 'to_receive', 'to_bill'] as const;
/**
 * Received = base quantity on POSTED receipts (app.po_remaining's rule), per order line: nothing = no
 * line received; full = every line received >= ordered; partial otherwise. No lines -> nothing.
 */
export const PoReceiptStatus = z.enum(['nothing', 'partial', 'full']);
/**
 * Billed = base quantity matched on CONFIRMED supplier bills through the receipt lines of the order
 * (app._receipt_line_invoiced_qty's rule, 0030). As Odoo (bills on received quantities): to_bill =
 * some line has received > billed; fully_billed = nothing left to bill and something was received
 * (a closed, partly received order is fully_billed once what came is billed); else nothing_to_bill.
 * Cancelled orders follow the same rule (goods received stay owed).
 */
export const PoBillingStatus = z.enum(['nothing_to_bill', 'to_bill', 'fully_billed']);

export const PurchaseOrderRow = z.strictObject({
  id: Id,
  number: z.number().int().nullable(),
  year: z.number().int().nullable(),
  status: z.enum(PO_STATUSES),
  orderDate: IsoDate.nullable(),
  expectedDate: IsoDate.nullable(),
  supplierId: Id,
  supplierName: z.string(),
  /** TTC: the stored line totals summed. */
  totalCentimes: z.number().int(),
  vatCentimes: z.number().int(),
  /** totalCentimes - vatCentimes. */
  htCentimes: z.number().int(),
  /** Display name of the member who made the order ("Acheteur"). */
  buyerName: z.string().nullable(),
  receiptStatus: PoReceiptStatus,
  billingStatus: PoBillingStatus,
});
/**
 * purchases.view. Filters: 'mine' (made by me) AND (status filters, OR-ed) AND 'to_receive' (sent and
 * not fully received) AND 'to_bill' (billingStatus = to_bill); every status by default. Search:
 * supplier (contains) or number (exact). Totals: HT / TTC.
 */
export const purchaseOrdersList = defineOp({
  name: 'purchase_orders.list',
  input: listQuery({
    filters: PO_FILTERS,
    groupBys: ['supplier', 'status'],
    searchFields: ['supplier', 'number'],
    sortFields: ['date', 'number', 'supplier', 'total', 'status'],
    defaultSort: { field: 'date', dir: 'desc' },
  }).extend(GroupKey),
  output: listPage(PurchaseOrderRow),
});
/**
 * purchases.view. One order in full. receipts = receipts of the order (header link, or a line on one
 * of its lines), every status; bills = supplier bills with a line on one of those receipts' lines,
 * every status. Per line, base quantities: ordered, received (posted receipts), billed (confirmed bills).
 */
export const purchaseOrdersGet = defineOp({
  name: 'purchase_orders.get',
  input: z.strictObject({ purchaseOrderId: Id }),
  output: PurchaseOrderRow.extend({
    note: z.string().nullable(),
    createdByName: z.string().nullable(),
    receipts: z.array(
      z.strictObject({
        id: Id,
        number: z.number().int().nullable(),
        year: z.number().int().nullable(),
        status: z.enum(['draft', 'posted', 'cancelled']),
        receiptDate: IsoDate.nullable(),
      }),
    ),
    bills: z.array(
      z.strictObject({
        id: Id,
        number: z.number().int().nullable(),
        year: z.number().int().nullable(),
        kind: z.string(),
        status: z.string(),
        supplierRef: z.string().nullable(),
        invoiceDate: IsoDate.nullable(),
        totalCentimes: z.number().int().nullable(),
      }),
    ),
    lines: z.array(
      z.strictObject({
        poLineId: Id,
        position: z.number().int(),
        itemId: Id,
        itemName: z.string(),
        unitId: Id,
        qty: Decimal,
        lineTotalCentimes: z.number().int(),
        vatCentimes: z.number().int(),
        orderedQtyBase: Decimal,
        receivedQty: Decimal,
        billedQty: Decimal,
      }),
    ),
  }).nullable(),
});

const PoCounts = z.strictObject({ toSend: z.number().int(), waiting: z.number().int(), late: z.number().int() });
/**
 * purchases.view. Header figures of the order list, all made in SQL (today = Africa/Casablanca):
 *   toSend  = drafts
 *   waiting = sent, not fully received, expected date today or later, or none
 *   late    = sent, not fully received, expected date before today
 *   mine    = the same three on the orders I made
 *   Last 7 days (order date today-6 … today, sent or closed): sent7d (count), bought7dCentimes (TTC
 *   sum), avgOrderCentimes (TTC average, rounded; null without orders), leadDays (average of order
 *   date minus creation day, one decimal; null without orders).
 */
export const purchaseOrdersKpis = defineOp({
  name: 'purchase_orders.kpis',
  input: z.strictObject({}),
  output: PoCounts.extend({
    mine: PoCounts,
    avgOrderCentimes: z.number().int().nullable(),
    bought7dCentimes: z.number().int(),
    leadDays: z.number().nullable(),
    sent7d: z.number().int(),
  }),
});

export const PoAggDimension = z.enum(['supplier', 'status', 'month', 'year', 'item']);
const PoSearch = z.strictObject({ field: z.enum(['supplier', 'number']), text: z.string().trim().min(1).max(100) }).nullable().default(null);
const PoAggMeasures = {
  count: z.number().int(),
  htCentimes: z.number().int(),
  vatCentimes: z.number().int(),
  ttcCentimes: z.number().int(),
  /** Base quantities summed (meaningful per item; mixed units otherwise). */
  orderedQty: Decimal,
  receivedQty: Decimal,
};
/**
 * purchases.view. Orders summed by one or two dimensions (date = order date, or the creation day of a
 * draft). Filters and search as purchase_orders.list (same SQL condition), except that no status filter
 * = every status but cancelled (as orders.aggregate): totals equal the list's totals for the same
 * filters, minus cancelled orders when no status is chosen. With 'item', a cell sums the order
 * LINES of that item and count = orders holding it; totals stay per order. At most 2000 cells + truncated.
 */
export const purchaseOrdersAggregate = defineOp({
  name: 'purchase_orders.aggregate',
  input: z
    .strictObject({
      rows: PoAggDimension,
      cols: PoAggDimension.nullable().default(null),
      filters: z.array(z.enum(PO_FILTERS)).max(PO_FILTERS.length).default([]),
      search: PoSearch,
      dateFrom: IsoDate.nullable().default(null),
      dateTo: IsoDate.nullable().default(null),
    })
    .refine((v) => v.cols === null || v.cols !== v.rows, { message: 'same dimension twice' }),
  output: z.strictObject({
    cells: z.array(
      z.strictObject({
        rowKey: z.string().nullable(),
        rowLabel: z.string().nullable(),
        colKey: z.string().nullable(),
        colLabel: z.string().nullable(),
        ...PoAggMeasures,
      }),
    ),
    truncated: z.boolean(),
    totals: z.strictObject(PoAggMeasures),
  }),
});

/**
 * purchases.view. Orders of a period (order date, or the creation day of a draft) for the calendar;
 * at most 500 + truncated. Filters and search as the list. Period: the rule of quotes.calendar /
 * orders.calendar (periodOk, analysis.ts), dateTo - dateFrom between 0 and 92 days, both ends kept
 * (so up to 93 calendar days: a 3-month view with its edges).
 */
export const purchaseOrdersCalendar = defineOp({
  name: 'purchase_orders.calendar',
  input: z
    .strictObject({
      dateFrom: IsoDate,
      dateTo: IsoDate,
      filters: z.array(z.enum(PO_FILTERS)).max(PO_FILTERS.length).default([]),
      search: PoSearch,
    })
    .refine(
      (v) => {
        const days = (Date.parse(v.dateTo) - Date.parse(v.dateFrom)) / 86_400_000;
        return days >= 0 && days <= 92;
      },
      { message: 'period' },
    ),
  output: z.strictObject({
    rows: z.array(
      z.strictObject({
        id: Id,
        date: IsoDate,
        number: z.number().int().nullable(),
        year: z.number().int().nullable(),
        status: z.enum(PO_STATUSES),
        supplierName: z.string(),
        expectedDate: IsoDate.nullable(),
        ttcCentimes: z.number().int(),
        receiptStatus: PoReceiptStatus,
        billingStatus: PoBillingStatus,
      }),
    ),
    truncated: z.boolean(),
  }),
});

/**
 * purchases.view. The last order lines of an item (sent or closed orders; drafts and cancelled left
 * out), newest order date first; optional supplier. unitPriceHtCentimes = (line total - VAT) / qty in
 * the line's unit, rounded.
 */
export const itemsPurchaseHistory = defineOp({
  name: 'items.purchase_history',
  input: z.strictObject({ itemId: Id, supplierId: Id.nullable().default(null), limit: z.number().int().min(1).max(20).default(20) }),
  output: z.array(
    z.strictObject({
      purchaseOrderId: Id,
      date: IsoDate,
      number: z.number().int(),
      year: z.number().int(),
      status: z.enum(['sent', 'closed']),
      supplierId: Id,
      supplierName: z.string(),
      unitId: Id,
      qty: Decimal,
      lineTotalCentimes: z.number().int(),
      vatCentimes: z.number().int(),
      unitPriceHtCentimes: z.number().int(),
    }),
  ),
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
  purchaseOrdersKpis,
  purchaseOrdersAggregate,
  purchaseOrdersCalendar,
  itemsPurchaseHistory,
  receiptsDraft,
  receiptsUpdate,
  receiptsPost,
  receiptsCancel,
] as const;
