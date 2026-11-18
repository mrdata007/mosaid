// Achats reads (Plan 4b; database 0025). Names follow the database; the catalogue (achats.md) is being
// written and names are aligned later. purchases.view (it requires purchase_prices.view and
// partners.view, so prices and suppliers are visible). Amounts are the stored line values summed.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Decimal, GroupKey, Id, listPage, listQuery } from './common.js';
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
      }),
    ),
  }).nullable(),
});

export const PURCHASING_OPS = [suppliersList, purchaseOrdersList, purchaseOrdersGet, receiptsList, receiptsGet] as const;
