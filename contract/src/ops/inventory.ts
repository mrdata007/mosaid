// Inventaire + Fabrication reads (Plan 4b Block 3). Built from the tables and read functions that
// exist (0005 catalog, 0006 stock, 0007 production, 0020 corrections, 0021 run close); names follow
// the database and are aligned with the catalogue (inventaire.md) later. No writes here.
//
// Who sees what (the database decides; the API only declares it):
//   quantities, locations, batches, runs, products, usage lines  every member (RLS: own company)
//   stock moves and transfers                                     stock.view_movements
//   values (item stock value, movement values)                    stock_value.view (receipt / opening
//                                                                 values also with purchase_prices.view)
//   minutes of a run                                              every member (app.run_step_times, 0050)
//   labour of a run                                               costs.view (app.run_step_minutes)
//   output value of a run (materials + labour)                    costs.view AND stock_value.view
// A value the caller may not see is null, never 0.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Decimal, GroupKey, Id, InvoicePolicy, listPage, listQuery, PositiveQty, Timestamp } from './common.js';
import { IsoDate } from './sales.js';
import { StockDestructionPV } from './stock.js';

const LocationKind = z.enum(['warehouse', 'vehicle', 'damaged', 'site']);
export const MovementType = z.enum([
  'opening',
  'receipt',
  'issue_production',
  'return_production',
  'transfer_out',
  'transfer_in',
  'adjustment',
  'to_damaged',
  'revaluation',
  'reversal',
  'production_output',
  'delivery',
  'customer_return',
  'supplier_return',
]);

// ---- stock on hand ------------------------------------------------------------------------------

/**
 * One row per stock level (item x location x batch). Filters: location kinds OR-ed, AND 'in_stock'
 * (quantity > 0; levels emptied to 0 stay in the table). Search: item (code or name contains),
 * location (contains), batch (number contains). locationId (0104): that location only (exact id); a
 * location of another company, unknown, or the store of a site the caller may not see -> not_found.
 */
export const stockOnHand = defineOp({
  name: 'stock.on_hand',
  input: listQuery({
    filters: ['warehouse', 'vehicle', 'damaged', 'site', 'in_stock'],
    groupBys: ['item', 'location'],
    searchFields: ['item', 'location', 'batch'],
    sortFields: ['item', 'location', 'qty', 'expiry'],
    defaultSort: { field: 'item', dir: 'asc' },
  })
    .extend(GroupKey)
    .extend({ locationId: Id.nullable().optional() }),
  output: listPage(
    z.strictObject({
      itemId: Id,
      itemCode: z.string(),
      itemName: z.string(),
      unitCode: z.string(),
      locationId: Id,
      locationName: z.string(),
      locationKind: LocationKind,
      batchId: Id.nullable(),
      batchNumber: z.string().nullable(),
      expiryDate: IsoDate.nullable(),
      qtyBase: Decimal,
    }),
  ),
});

/**
 * One row of stock.items / items.get. `valueCentimes` = item_costs total (stock_value.view, else null).
 * `unitCostCentimes` = the CMUP (item_costs total / total quantity), rounded to the centime, null when
 * nothing is in stock. Decision (V6): it needs costs.view AND stock_value.view. The database lets only
 * stock_value.view read item_costs, and qtyBase is shown to every member, so a unit cost without
 * stock_value.view would give the total value away (unit cost x quantity). A costs.view-only role
 * (template finance) gets null.
 */
export const StockItemRow = z.strictObject({
  id: Id,
  code: z.string(),
  name: z.string(),
  photoPath: z.string(),
  unitId: Id,
  unitCode: z.string(),
  active: z.boolean(),
  tracksBatches: z.boolean(),
  minQtyBase: Decimal.nullable(),
  qtyBase: Decimal,
  usableQtyBase: Decimal,
  belowMin: z.boolean(),
  valueCentimes: z.number().int().nullable(),
  unitCostCentimes: z.number().int().nullable(),
  /** Sale price per base unit in the company's current mode + its VAT rate; null without sale_prices.view. */
  salePriceCentimes: z.number().int().nullable(),
  saleVatRateBp: z.number().int().nullable(),
  /** 0077: order | delivery (see InvoicePolicy). */
  invoicePolicy: InvoicePolicy,
});

/**
 * One row per item: quantity in every location, usable quantity (all but the damaged location),
 * the minimum, `belowMin` = listed by app.low_stock_items(), and the stock value (item_costs total,
 * stock_value.view; else null). Filters: active / archived OR-ed; AND in_stock, below_min, tracks_batches.
 * Search (0721, accents and case ignored): 'all' (GA-06, the default of Enter) = every word inside the code or
 * the name, or a barcode of the item exactly; 'name' / 'code' = the text inside that field.
 */
export const stockItems = defineOp({
  name: 'stock.items',
  input: listQuery({
    filters: ['active', 'archived', 'in_stock', 'below_min', 'tracks_batches'],
    groupBys: ['unit'],
    searchFields: ['all', 'name', 'code'],
    sortFields: ['code', 'name', 'qty', 'value'],
    defaultSort: { field: 'code', dir: 'asc' },
  }).extend(GroupKey),
  output: listPage(StockItemRow),
});

/**
 * One item (product form, V6): the stock.items row + the smart-button counts, or null for an unknown
 * id and for another company's id (same answer). Every member but the shop phone (as stock.items).
 *   movesIn / movesOut  stock movements of the item with qty > 0 / < 0 (revaluations have no quantity
 *                       and are not counted); a transfer counts once on each side. stock.view_movements,
 *                       else null.
 *   costCentimes        the catalogue cost (item_catalog_costs; its policy shows it with costs.view only), category,
 *                       itemType: as items.list sends them (BUG-002, retest 2026-11-26).
 *   qtySold             sum of qty_base of the item's sales order lines, orders not cancelled (open and
 *                       closed), in the base unit. sales.view, else null.
 */
export const itemsGet = defineOp({
  name: 'items.get',
  input: z.strictObject({ itemId: Id }),
  output: StockItemRow.extend({
    /** The company's catalogue cost of the item (what an import or items.save stores), costs.view only, else null (as items.list). */
    costCentimes: z.number().int().nullable().optional(),
    category: z.string().nullable().optional(),
    itemType: z.enum(['stockable', 'service', 'consumable']).nullable().optional(),
    /** 1606: true when some stock does not fit tracksBatches (no batch on an item that tracks them, or the reverse); left out otherwise. */
    batchMismatch: z.boolean().optional(),
    movesIn: z.number().int().nullable(),
    movesOut: z.number().int().nullable(),
    qtySold: Decimal.nullable(),
  }).nullable(),
});

/**
 * Per-store stock breakdown for one or more items (W3-D / GA-07). Aggregates across batches per
 * (item, location) for rows with non-zero stock, respecting 0170 site-stock privacy and value/cost
 * permissions: valueCentimes needs stock_value.view (else null), unitCostCentimes needs costs.view
 * AND stock_value.view (else null).
 */
export const StockByLocationRow = z.strictObject({
  itemId: Id,
  locationId: Id,
  locationName: z.string(),
  locationKind: LocationKind,
  isDefault: z.boolean(),
  active: z.boolean(),
  qtyBase: Decimal,
  valueCentimes: z.number().int().nullable(),
  unitCostCentimes: z.number().int().nullable(),
});

export const stockByLocation = defineOp({
  name: 'stock.by_location',
  input: z.strictObject({ itemIds: z.array(Id).min(1).max(200) }),
  output: z.array(StockByLocationRow),
});

/**
 * Reorder list = app.low_stock_items() + open confirmed PO quantities (0747, W3-D / GA-08).
 * onOrderQtyBase = remaining base qty on confirmed open POs (status = 'sent', minus posted receipts,
 * floored at 0 per PO line). suggestedQtyBase = max(minQtyBase - (qtyBase + onOrderQtyBase), 0).
 */
export const stockReorder = defineOp({
  name: 'stock.reorder',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({
      itemId: Id,
      code: z.string(),
      name: z.string(),
      unitCode: z.string(),
      qtyBase: Decimal,
      minQtyBase: Decimal,
      /** Always sent by the API (0747); optional only so older fixtures still parse. */
      onOrderQtyBase: Decimal.optional(),
      /** Always sent by the API (0747); optional only so older fixtures still parse. */
      suggestedQtyBase: Decimal.optional(),
    }),
  ),
});

// ---- moves, transfers ---------------------------------------------------------------------------

/**
 * The stock ledger (stock.view_movements). Filters: kind groups OR-ed —
 *   receipts    opening, receipt, supplier_return
 *   deliveries  delivery, customer_return
 *   production  issue_production, return_production, production_output
 *   transfers   transfer_out, transfer_in, to_damaged
 *   corrections adjustment, revaluation, reversal
 * AND incoming (qty > 0) / outgoing (qty < 0). A revaluation has qty 0 and no location.
 * Search: item, location, batch (contains), reason (contains). valueCentimes from
 * stock_movement_values (null when the caller may not see it). locationId (0104): rows of that
 * location only (exact id; checked as in stock.on_hand: not_found for another company's or an unseen
 * site's store). A picking limits the same ledger to one visible receipt (including
 * direct site consumption) or one delivery, including reversals.
 */
export const stockMoves = defineOp({
  name: 'stock.moves',
  input: listQuery({
    filters: ['receipts', 'deliveries', 'production', 'transfers', 'corrections', 'incoming', 'outgoing'],
    groupBys: ['item', 'location', 'type'],
    searchFields: ['item', 'location', 'batch', 'reason'],
    sortFields: ['date', 'item', 'qty', 'type'],
    defaultSort: { field: 'date', dir: 'desc' },
  })
    .extend(GroupKey)
    .extend({
      locationId: Id.nullable().optional(),
      picking: z.strictObject({ kind: z.enum(['receipt', 'delivery']), id: Id }).optional(),
    }),
  output: listPage(
    z.strictObject({
      id: Id,
      occurredAt: Timestamp,
      type: MovementType,
      itemId: Id,
      itemCode: z.string(),
      itemName: z.string(),
      unitCode: z.string(),
      locationId: Id.nullable(),
      locationName: z.string().nullable(),
      batchId: Id.nullable(),
      batchNumber: z.string().nullable(),
      qtyBase: Decimal,
      sourceType: z.string(),
      sourceId: Id.nullable(),
      transferId: Id.nullable(),
      /** This documented withdrawal opens the destruction record in transfers.get. */
      destructionId: Id.optional(),
      projectId: Id.nullable(),
      reversesId: Id.nullable(),
      reason: z.string().nullable(),
      valueCentimes: z.number().int().nullable(),
      // The receipt this row traces back to (receipt / receipt_line / site_direct rows), else null.
      receiptId: Id.nullable(),
      deliveryNoteId: Id.optional(),
    }),
  ),
});

/**
 * Opening stock already in the ledger (stock.view_movements, as stock.moves; the table's policies and
 * the site-store wall apply the same): one row per item x location with an incoming opening — the
 * openings' summed quantity and the id stock.moves lists first for the pair (latest date, then latest
 * seq). One grouped read for the stock-opening imports, instead of paging through stock.moves.
 */
export const stockOpenings = defineOp({
  name: 'stock.openings',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({
      itemId: Id,
      locationId: Id,
      id: Id,
      qtyBase: Decimal,
    }),
  ),
});

export const TransferLineRow = z.strictObject({
  position: z.number().int(),
  itemId: Id,
  itemCode: z.string(),
  itemName: z.string(),
  unitCode: z.string(),
  batchId: Id.nullable(),
  batchNumber: z.string().nullable(),
  qtyBase: Decimal,
});

export const TransferRow = z.strictObject({
  id: Id,
  occurredAt: Timestamp,
  toDamaged: z.boolean(),
  itemId: Id,
  itemCode: z.string(),
  itemName: z.string(),
  /** Null on a multi-line transfer (lines may have mixed units). */
  unitCode: z.string().nullable(),
  fromLocationId: Id,
  fromLocationName: z.string(),
  /** Null on a terminal withdrawal for destruction. */
  toLocationId: Id.nullable(),
  toLocationName: z.string(),
  batchId: Id.nullable(),
  batchNumber: z.string().nullable(),
  /** Null on a multi-line transfer (never sum mixed units across lines). */
  qtyBase: Decimal.nullable(),
  /** Why (stock.scrap requires one); null for a plain transfer. */
  reason: z.string().nullable(),
  /** Present on transfers.get for a documented destruction. */
  pv: StockDestructionPV.optional(),
  /** 0746 (W3-D): present on multi-line internal transfers (number of lines, optional note, and lines on transfers.get). */
  lineCount: z.number().int().optional(),
  note: z.string().nullable().optional(),
  lines: z.array(TransferLineRow).optional(),
});

/**
 * Internal transfers and documented stock destruction: one row per transfer or withdrawal.
 * Filters OR-ed: internal (transfer_out / transfer_in), to_damaged. stock.view_movements.
 */
export const transfersList = defineOp({
  name: 'transfers.list',
  input: listQuery({
    filters: ['internal', 'to_damaged'],
    groupBys: ['item', 'from_location', 'to_location'],
    searchFields: ['item', 'location'],
    sortFields: ['date', 'item', 'qty'],
    defaultSort: { field: 'date', dir: 'desc' },
  }).extend(GroupKey),
  output: listPage(TransferRow),
});

/** stock.view_movements (0102). One transfer / scrap by its id (the transfers.list row); null if not found. */
export const transfersGet = defineOp({
  name: 'transfers.get',
  input: z.strictObject({ transferId: Id }),
  output: TransferRow.nullable(),
});

// ---- batches ------------------------------------------------------------------------------------

/**
 * Batches with their quantity in every location. Filters AND-ed: in_stock, expired (expiry before
 * app.today(), as app.suggest_batches), no_expiry. Default order = FEFO (earliest expiry first, no expiry last).
 */
export const batchesList = defineOp({
  name: 'batches.list',
  input: listQuery({
    filters: ['in_stock', 'expired', 'no_expiry'],
    groupBys: ['item'],
    searchFields: ['item', 'batch'],
    sortFields: ['expiry', 'item', 'batch', 'qty'],
    defaultSort: { field: 'expiry', dir: 'asc' },
  }).extend(GroupKey),
  output: listPage(
    z.strictObject({
      id: Id,
      itemId: Id,
      itemCode: z.string(),
      itemName: z.string(),
      unitCode: z.string(),
      batchNumber: z.string(),
      expiryDate: IsoDate.nullable(),
      qtyBase: Decimal,
      createdAt: Timestamp,
    }),
  ),
});

/** FEFO suggestion = app.suggest_batches(item, location, qty): expired batches are never offered (0027); may cover less than asked. */
export const batchesSuggest = defineOp({
  name: 'batches.suggest',
  input: z.strictObject({ itemId: Id, locationId: Id, qtyBase: PositiveQty }),
  output: z.array(
    z.strictObject({ batchId: Id, batchNumber: z.string(), expiryDate: IsoDate.nullable(), qtyBase: Decimal }),
  ),
});

// ---- production ---------------------------------------------------------------------------------

export const RunRow = z.strictObject({
  id: Id,
  number: z.number().int(),
  year: z.number().int(),
  status: z.enum(['open', 'closed', 'cancelled']),
  productId: Id,
  productName: z.string(),
  quantity: Decimal,
  outputQty: Decimal.nullable(),
  isAbnormal: z.boolean(),
  needsCheck: z.boolean(),
  projectId: Id.nullable(),
  /** 0102 (SP1): the project's name (null without a project). */
  projectName: z.string().nullable(),
  /** 0102 (SP1): base unit of the product's stock item (null: the product puts nothing in stock). */
  unitCode: z.string().nullable(),
  /** 0931 (G11): closed with a user-declared total cost instead of recorded lines/labour. */
  costDeclared: z.boolean(),
  createdAt: Timestamp,
  closedAt: Timestamp.nullable(),
});

/**
 * Filters: status values OR-ed; AND abnormal, needs_check. Search: product (contains), number (exact), project
 * (W2-E: the project's id, exact; the project form's "Fabrication" button).
 */
export const runsList = defineOp({
  name: 'runs.list',
  input: listQuery({
    filters: ['open', 'closed', 'cancelled', 'abnormal', 'needs_check'],
    groupBys: ['product', 'status'],
    searchFields: ['product', 'number', 'project'],
    sortFields: ['date', 'number', 'product', 'status'],
    defaultSort: { field: 'date', dir: 'desc' },
  }).extend(GroupKey),
  output: listPage(RunRow),
});

/**
 * One run: its product steps (inactive steps only when the run has minutes on them, W2-E), the usage lines, minutes per step / employee for every member
 * (app.run_step_times: frozen at close, live while open) and labour only with costs.view (else null).
 * Usage values come from stock_movement_values (null when the caller may not see them); the output
 * value (materials + labour) needs costs.view AND stock_value.view.
 */
export const runsGet = defineOp({
  name: 'runs.get',
  input: z.strictObject({ runId: Id }),
  output: RunRow.extend({
    abnormalReason: z.string().nullable(),
    canReplan: z.boolean().optional(),
    splitFromId: Id.nullable().optional(),
    splitReason: z.string().nullable().optional(),
    splitChildren: z.array(RunRow.pick({ id: true, number: true, year: true, quantity: true, status: true })).optional(),
    /** W2-E (0680): the run's store (null = the default warehouse) and its name. */
    locationId: Id.nullable(),
    locationName: z.string().nullable(),
    /** W2-E (0680): why the run was cancelled (null unless cancelled). */
    cancelReason: z.string().nullable(),
    outputValueCentimes: z.number().int().nullable(),
    minutes: z.number(),
    labourCentimes: z.number().int().nullable(),
    steps: z.array(
      z.strictObject({
        stepId: Id,
        position: z.number().int(),
        name: z.string(),
        photoPath: z.string(),
        active: z.boolean(),
        minutes: z.number(),
        labourCentimes: z.number().int().nullable(),
      }),
    ),
    work: z.array(z.strictObject({ stepId: Id, employeeId: Id, minutes: z.number(), labourCentimes: z.number().int().nullable() })),
    usages: z.array(
      z.strictObject({
        id: Id,
        itemId: Id,
        itemCode: z.string(),
        itemName: z.string(),
        unitCode: z.string(),
        locationId: Id,
        batchId: Id.nullable(),
        direction: z.enum(['used', 'returned']),
        proposedQtyBase: Decimal,
        qtyBase: Decimal.nullable(),
        status: z.enum(['proposed', 'confirmed', 'rejected', 'needs_check']),
        source: z.enum(['ai_photo', 'tap_count']),
        checkReason: z.string().nullable(),
        employeeId: Id,
        createdAt: Timestamp,
        decidedAt: Timestamp.nullable(),
        stockMovementId: Id.nullable(),
        valueCentimes: z.number().int().nullable(),
      }),
    ),
  }).nullable(),
});

/** One product with every step (inactive too), its stock item and its run counts by status. */
export const productsGet = defineOp({
  name: 'products.get',
  input: z.strictObject({ productId: Id }),
  output: z
    .strictObject({
      id: Id,
      name: z.string(),
      photoPath: z.string(),
      active: z.boolean(),
      /** tracksBatches (W2-E): closing a run then needs a lot (number + expiry in the close dialog). */
      stockItem: z.strictObject({ id: Id, code: z.string(), name: z.string(), tracksBatches: z.boolean() }).nullable(),
      runs: z.strictObject({ open: z.number().int(), closed: z.number().int(), cancelled: z.number().int() }),
      steps: z.array(
        z.strictObject({ id: Id, position: z.number().int(), name: z.string(), photoPath: z.string(), active: z.boolean() }),
      ),
    })
    .nullable(),
});

export const INVENTORY_OPS = [
  stockOnHand,
  stockByLocation,
  stockItems,
  itemsGet,
  stockReorder,
  stockMoves,
  stockOpenings,
  transfersList,
  transfersGet,
  batchesList,
  batchesSuggest,
  runsList,
  runsGet,
  productsGet,
] as const;
