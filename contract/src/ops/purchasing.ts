// Achats reads (Plan 4b; database 0025). Names follow the database; the catalogue (achats.md) is being
// written and names are aligned later. purchases.view (it requires purchase_prices.view and
// partners.view, so prices and suppliers are visible). Amounts are the stored line values summed.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { SetDraftAllocation } from './draft-allocation.js';
import { Decimal, Expected, GroupKey, Id, IdAnswer, listPage, listQuery, Ok, PhotoPath, PositiveQty, Revised, SavedDraft, Timestamp, WithRevision } from './common.js';
import { ActivityState, IsoDate } from './sales.js';

/** Search as customers.list (0721): 'all' = name, legal name, city, ICE or phone; accents and case ignored. */
export const suppliersList = defineOp({
  name: 'suppliers.list',
  input: listQuery({
    filters: ['active', 'archived'],
    groupBys: ['city'],
    searchFields: ['all', 'name', 'phone', 'city', 'ice'],
    sortFields: ['name', 'city'],
    defaultSort: { field: 'name', dir: 'asc' },
  }).extend(GroupKey).extend({ exactName: z.boolean().optional() }),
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
/**
 * Filters of the order list, calendar and aggregate (one SQL condition, registry/purchasing.ts).
 * waiting / late (A3d) = the purchase_orders.kpis counts, word for word: sent, not fully received,
 * expected date today or later or none (waiting) / before today (late); today = Africa/Casablanca.
 */
export const PO_FILTERS = ['mine', 'draft', 'sent', 'closed', 'cancelled', 'to_receive', 'to_bill', 'to_send', 'waiting', 'late'] as const;
/**
 * Received = base quantity on POSTED receipts (app.po_remaining's rule), per order line: nothing = no
 * line received; full = every line received >= ordered; partial otherwise. No lines -> nothing.
 */
export const PoReceiptStatus = z.enum(['nothing', 'partial', 'full', 'not_required']);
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
  /** BCF-YYYY-NNNN (0099, app._doc_display_number); null for a draft ("demande de prix": no number yet). */
  displayNumber: z.string().nullable(),
  status: z.enum(PO_STATUSES),
  /** A delivered RFQ is still a draft until the buyer confirms the order. */
  rfqSentAt: Timestamp.nullable().optional(),
  orderDate: IsoDate.nullable(),
  expectedDate: IsoDate.nullable(),
  supplierId: Id,
  supplierName: z.string(),
  /** The supplier's own reference of the order (Odoo "Référence fournisseur", 0099). */
  supplierRef: z.string().nullable(),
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
/** A list row: activityState = the worst planned activity on the order (one app.record_activity_states call per page, 0057). */
export const PurchaseOrderListRow = PurchaseOrderRow.extend({ activityState: ActivityState });
/**
 * purchases.view. Filters: 'mine' (made by me) AND (status filters, OR-ed) AND 'to_receive' (sent and
 * not fully received) AND 'to_bill' (billingStatus = to_bill) AND 'waiting' / 'late' (the KPI rules);
 * every status by default. Search: supplier (contains) or number ('BCF-2026-0041', '2026-41', '41':
 * app._doc_number_matches). Totals: HT / TTC.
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
  output: listPage(PurchaseOrderListRow),
});
/**
 * purchases.view. One order in full. receipts = receipts of the order (header link, or a line on one
 * of its lines), every status; bills = supplier bills with a line on one of those receipts' lines,
 * every status. Per line, base quantities: ordered, received (posted receipts), billed (confirmed bills).
 */
export const purchaseOrdersGet = defineOp({
  name: 'purchase_orders.get',
  input: z.strictObject({ purchaseOrderId: Id, ...WithRevision }),
  output: PurchaseOrderRow.extend({
    ...Revised,
    note: z.string().nullable(),
    projectId: Id.nullable().optional(),
    createdByName: z.string().nullable(),
    createdAt: Timestamp,
    /** Copied from the company when the order was made (0099): true = unit prices include VAT, false = HT. */
    pricesIncludeVat: z.boolean(),
    receipts: z.array(
      z.strictObject({
        id: Id,
        number: z.number().int().nullable(),
        year: z.number().int().nullable(),
        displayNumber: z.string().nullable(),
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
        itemId: Id.nullable(),
        itemName: z.string(),
        unitId: Id.nullable(),
        serviceUnit: z.string().nullable().optional(),
        qty: Decimal,
        /**
         * 0099: 'unit_price' = unitPriceCentimes (per unit of the line, HT or TTC as pricesIncludeVat) and
         * vatRateBp set, the amounts made by the database (app._line_amounts); 'typed_total' = an older line
         * (or one typed as printed) whose TTC / VAT could not be turned into a unit price: both null.
         */
        priceSource: z.enum(['unit_price', 'typed_total']),
        unitPriceCentimes: z.number().int().nullable(),
        vatRateBp: z.number().int().nullable(),
        /** lineTotalCentimes - vatCentimes. */
        htCentimes: z.number().int(),
        lineTotalCentimes: z.number().int(),
        vatCentimes: z.number().int(),
        orderedQtyBase: Decimal,
        receivedQty: Decimal,
        billedQty: Decimal,
        /** 0732 (GA-03): still to receive, never below 0 (max(ordered - received, 0), base units). */
        remainingQtyBase: Decimal,
        /** 0732 (GA-03): received beyond the order ("Reçu en trop : +N"), 0 when not over (base units). */
        overQtyBase: Decimal,
      }),
    ),
  }).nullable(),
});

const PoCounts = z.strictObject({ toSend: z.number().int(), waiting: z.number().int(), late: z.number().int() });
/**
 * purchases.view. Header figures of the order list, all made in SQL (today = Africa/Casablanca):
 *   toSend  = drafts without a successful RFQ delivery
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
        displayNumber: z.string().nullable(),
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
      /** BCF-YYYY-NNNN as purchase_orders.get shows it; null only if the order has no number. */
      displayNumber: z.string().nullable(),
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

export const receiptsSetAllocation = defineOp({
  name: 'receipts.set_allocation',
  input: SetDraftAllocation,
  output: IdAnswer,
});

export const ReceiptRow = z.strictObject({
  allocationReleased: z.boolean().optional(),
  allocationVersion: z.number().int().nonnegative().optional(),
  id: Id,
  number: z.number().int().nullable(),
  year: z.number().int().nullable(),
  /** BRF-YYYY-NNNN (0099); null for a draft. */
  displayNumber: z.string().nullable(),
  status: z.enum(['draft', 'posted', 'cancelled']),
  receiptDate: IsoDate.nullable(),
  supplierId: Id.nullable(),
  supplierName: z.string().nullable(),
  supplierRef: z.string().nullable(),
  purchaseOrderId: Id.nullable(),
  needsCheck: z.boolean(),
  /** Pending standalone valuation. No price, role or account identifier is exposed. */
  valuation: z.strictObject({ assigneeName: z.string().nullable(), mine: z.boolean() }).nullable().optional(),
});
/**
 * Filters: status values OR-ed, AND 'needs_check'. Search: supplier, number ('BRF-2026-0012', '2026-12',
 * '12'), supplier reference. purchaseOrderId (A3d): only the receipts of that order, by the rule of
 * purchase_orders.get receipts[] (header link, or a line on one of its lines); another company's id -> none.
 */
export const receiptsList = defineOp({
  name: 'receipts.list',
  input: listQuery({
    filters: ['draft', 'posted', 'cancelled', 'needs_check', 'my_valuations'],
    groupBys: ['supplier', 'status'],
    searchFields: ['supplier', 'number', 'reference'],
    sortFields: ['date', 'number', 'supplier', 'status'],
    defaultSort: { field: 'date', dir: 'desc' },
  })
    .extend(GroupKey)
    .extend({ purchaseOrderId: Id.nullable().default(null) }),
  output: listPage(ReceiptRow),
});
export const receiptsGet = defineOp({
  name: 'receipts.get',
  input: z.strictObject({ receiptId: Id, ...WithRevision }),
  output: ReceiptRow.extend({
    ...Revised,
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
        allocatedQtyBase: Decimal.nullable().optional(),
        /** W2-C: the item's name and whether it is lot-tracked (lot + expiry asked on the line); absent on older answers. */
        itemName: z.string().nullable().optional(),
        tracksBatches: z.boolean().optional(),
        /**
         * 0732 (GA-03): quantity over what is still open on the line's ORDER LINE (app.receipt_po_lines: all this receipt's
         * lines on that order line + other posted receipts - ordered, base units; the sum receipts.post checks): 0 when not
         * over, null without an order line. The same value on each line of one order line.
         */
        overQtyBase: Decimal.nullable(),
        /**
         * 0732: what the over-receipt question names, per order line: this receipt's quantity on it (all its lines), the
         * ordered quantity and what other posted receipts already brought; null without an order line. Absent on older answers.
         */
        orderLineQtyBase: Decimal.nullable().optional(),
        orderedQtyBase: Decimal.nullable().optional(),
        receivedQtyBase: Decimal.nullable().optional(),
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
/**
 * An order line as Odoo (0099): unit price per unit of the line (HT, or TTC when the company's prices
 * include VAT: the order copies prices_include_vat when it is made) + quantity + unit + VAT rate (active
 * in the company list, else invalid_rate). HT / VAT / TTC are made by the database (app._line_amounts,
 * the quote / invoice maths), never by the client.
 */
export const PoLinePriced = z.strictObject({
  itemId: Id,
  unitId: Id,
  qty: PositiveQty,
  unitPriceCentimes: Money,
  vatRateBp: z.number().int().min(0).max(10000),
});
/** @deprecated The 0025 line (TTC and VAT as the supplier printed them; priceSource 'typed_total'). Kept until the web and site requests move to PoLinePriced. */
export const PoLineTyped = z.strictObject({ itemId: Id, unitId: Id, qty: PositiveQty, lineTotalCentimes: Money, vatCentimes: Money });
const PoServiceLine = z.strictObject({ serviceLabel: z.string().trim().min(1).max(300), serviceUnit: z.string().max(20).nullable(), qty: PositiveQty, unitPriceCentimes: Money, vatRateBp: PoLinePriced.shape.vatRateBp });
export const PoLine = z.union([PoLinePriced, PoLineTyped, PoServiceLine]);
const SupplierRef = z.string().trim().min(1).max(100);

/** purchases.manage. A draft order ("Demande de prix"), no number. supplierRef: the supplier's reference (optional). */
export const purchaseOrdersCreate = defineOp({
  name: 'purchase_orders.create',
  input: z.strictObject({
    clientEventId: Id,
    supplierId: Id,
    lines: z.array(PoLine).max(200),
    expectedDate: IsoDate.nullable().default(null),
    supplierRef: SupplierRef.nullable().optional(),
  }),
  output: IdAnswer,
});
/** purchases.manage. Replaces the lines, expected date and supplierRef (absent or null clears it, as expectedDate) of a draft; not a draft -> invalid_transition. */
export const purchaseOrdersUpdate = defineOp({
  name: 'purchase_orders.update',
  input: z.strictObject({
    clientEventId: Id,
    purchaseOrderId: Id,
    lines: z.array(PoLine).max(200),
    expectedDate: IsoDate.nullable().default(null),
    supplierRef: SupplierRef.nullable().optional(),
    ...Expected,
  }),
  output: SavedDraft,
});
/**
 * purchases.manage. Sets (null clears) the supplier's reference of a draft or sent order (it often
 * arrives with the supplier's confirmation); closed / cancelled -> invalid_transition. Setting the same
 * value again changes nothing (no clientEventId needed).
 */
export const purchaseOrdersSetSupplierRef = defineOp({
  name: 'purchase_orders.set_supplier_ref',
  input: z.strictObject({ purchaseOrderId: Id, supplierRef: SupplierRef.nullable() }),
  output: Ok,
});
/**
 * purchases.manage. draft -> sent: numbered and dated today (no e-mail is sent). The database has one
 * order step: only the "Confirmer la commande" button calls it (e-mail is off in the pilot).
 * Not a draft -> already_decided; no line -> empty_document.
 */
export const purchaseOrdersSend = defineOp({
  name: 'purchase_orders.send',
  input: z.strictObject({ clientEventId: Id, purchaseOrderId: Id, ...Expected }),
  output: z.strictObject({ number: z.number().int() }),
});
/** purchases.manage. draft / sent -> cancelled (posted receipts stay). Otherwise invalid_transition. */
export const purchaseOrdersCancel = defineOp({
  name: 'purchase_orders.cancel',
  input: z.strictObject({ clientEventId: Id, purchaseOrderId: Id, draftOnly: z.boolean().optional() }),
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
/**
 * purchases.view. app.po_remaining: per order line, ordered / received on posted receipts / left. 0732 (GA-03): left is
 * never below 0 (max(ordered - received, 0)); what came beyond the order is overQtyBase ("Reçu en trop : +N").
 */
export const purchaseOrdersRemaining = defineOp({
  name: 'purchase_orders.remaining',
  input: z.strictObject({ purchaseOrderId: Id }),
  output: z.array(
    z.strictObject({ poLineId: Id, itemId: Id, orderedQtyBase: Decimal, receivedQtyBase: Decimal, remainingQtyBase: Decimal, availableQtyBase: Decimal.optional(), overQtyBase: Decimal }),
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
    // Optional pair binds a full remaining-quantity proposal to the preview.
    expectedLocationId: Id.optional(),
    expectedDate: IsoDate.optional(),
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
    ...Expected,
  }),
  output: SavedDraft,
});
/**
 * purchases.post (no PIN since the 2026-12-04 PIN reduction). draft -> posted: numbered, one receipt movement per line.
 * 0732 (GA-03): a quantity above what is still open on its order line (ordered - posted receipts, base units) needs
 * confirmOver: true ("Recevoir quand même"), else 409 over_receipt_unconfirmed (nothing written; the same
 * clientEventId may come back with the yes). No hard block, no tolerance.
 */
export const receiptsPost = defineOp({
  name: 'receipts.post',
  input: z.strictObject({ clientEventId: Id, receiptId: Id, confirmOver: z.boolean().default(false), ...Expected }),
  output: z.strictObject({ number: z.number().int() }),
});
/**
 * purchases.post. posted -> cancelled (every movement mirrored) or draft -> cancelled. PIN (pinGate when, 1320): only for a POSTED receipt.
 * Reason required. Matched to a confirmed bill -> document_linked; stock gone -> insufficient_stock.
 */
export const receiptsCancel = defineOp({
  name: 'receipts.cancel',
  input: z.strictObject({ clientEventId: Id, receiptId: Id, reason: z.string().trim().min(1).max(500) }),
  output: Ok,
  pinGate: 'when',
});

export const PURCHASING_OPS = [
  suppliersList,
  purchaseOrdersList,
  purchaseOrdersGet,
  receiptsList,
  receiptsGet,
  receiptsSetAllocation,
  purchaseOrdersCreate,
  purchaseOrdersUpdate,
  purchaseOrdersSend,
  purchaseOrdersCancel,
  purchaseOrdersClose,
  purchaseOrdersSetSupplierRef,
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
