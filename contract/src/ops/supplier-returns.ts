// L3 Stock: supplier returns from a posted receipt (docs/specs/2026-11-25/L3-stock.md part B; database 0590 /
// 0592 / 0593). Lane L3 owns this file.
//
// A return is born on a POSTED receipt: its lines are receipt lines, each at most received minus already returned
// (posted returns + confirmed supplier credit notes that sent goods back). Lot = the receipt line's by default; the
// keeper may pick another (FEFO suggestion, batches.suggest) when it is short. Posting (same right as posting a
// receipt, purchases.post; no PIN) moves the goods out once ('supplier_return' movements); cancel mirrors them,
// refused once a confirmed credit note is linked. A credit note line linked to a posted return line moves no stock
// at its confirmation (no double exit).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Decimal, GroupKey, Id, listPage, listQuery, Ok, PositiveQty, Timestamp } from './common.js';
import { IsoDate } from './sales.js';

export const SupplierReturnStatus = z.enum(['draft', 'posted', 'cancelled']);
const Note = z.string().trim().min(1).max(500);
/** A returned quantity in the item's base unit: above 0, at most 3 decimals. */
export const ReturnQty = PositiveQty.refine((n) => Math.round(n * 1000) / 1000 === n, { message: 'max_3_decimals' });

export const SupplierReturnRow = z.strictObject({
  id: Id,
  number: z.number().int().nullable(),
  year: z.number().int().nullable(),
  /** RTF-YYYY-NNNN once posted; null for a draft. */
  displayNumber: z.string().nullable(),
  status: SupplierReturnStatus,
  returnDate: IsoDate,
  receiptId: Id,
  receiptDisplayNumber: z.string().nullable(),
  supplierId: Id,
  supplierName: z.string(),
  locationId: Id,
  locationName: z.string(),
  lineCount: z.number().int(),
});

/** purchases.view. Filters (status, OR-ed); search supplier, number, receipt number. receiptId: that receipt's returns. */
export const supplierReturnsList = defineOp({
  name: 'supplier_returns.list',
  input: listQuery({
    filters: ['draft', 'posted', 'cancelled'],
    groupBys: ['supplier', 'status'],
    searchFields: ['supplier', 'number', 'receipt'],
    sortFields: ['date', 'number', 'supplier', 'status'],
    defaultSort: { field: 'date', dir: 'desc' },
  })
    .extend(GroupKey)
    .extend({ receiptId: Id.nullable().default(null) }),
  output: listPage(SupplierReturnRow),
});

/** purchases.view. null = not found (another company, a hidden site store). */
export const supplierReturnsGet = defineOp({
  name: 'supplier_returns.get',
  input: z.strictObject({ returnId: Id }),
  output: SupplierReturnRow.omit({ lineCount: true })
    .extend({
      note: z.string().nullable(),
      createdAt: Timestamp,
      postedAt: Timestamp.nullable(),
      cancelledAt: Timestamp.nullable(),
      cancelReason: z.string().nullable(),
      /** A supplier credit note line points at one of its lines (cancel is refused once that note is confirmed). */
      creditNoteLinked: z.boolean(),
      lines: z.array(
        z.strictObject({
          id: Id,
          position: z.number().int(),
          receiptLineId: Id,
          itemId: Id,
          itemCode: z.string(),
          itemName: z.string(),
          unitCode: z.string(),
          batchId: Id.nullable(),
          batchNumber: z.string().nullable(),
          expiryDate: IsoDate.nullable(),
          qtyBase: Decimal,
          movementId: Id.nullable(),
        }),
      ),
    })
    .nullable(),
});

/** purchases.view. Per item line of a POSTED receipt: received, already returned, still returnable. null = not found / not posted. */
export const supplierReturnsRemaining = defineOp({
  name: 'supplier_returns.remaining',
  input: z.strictObject({ receiptId: Id }),
  output: z
    .array(
      z.strictObject({
        receiptLineId: Id,
        position: z.number().int(),
        itemId: Id,
        itemCode: z.string(),
        itemName: z.string(),
        unitCode: z.string(),
        tracksBatches: z.boolean(),
        batchId: Id.nullable(),
        batchNumber: z.string().nullable(),
        expiryDate: IsoDate.nullable(),
        receivedQtyBase: Decimal,
        returnedQtyBase: Decimal,
        remainingQtyBase: Decimal,
      }),
    )
    .nullable(),
});

/** One returned line: a receipt line of THAT receipt; batchId absent = the receipt line's lot. */
export const SupplierReturnLineInput = z.strictObject({
  receiptLineId: Id,
  qtyBase: ReturnQty,
  batchId: Id.nullable().optional(),
});
const ReturnBody = {
  /** null = the receipt's location; never a site store or an inactive one (invalid_movement). */
  locationId: Id.nullable().default(null),
  lines: z.array(SupplierReturnLineInput).min(1).max(500),
  note: Note.nullable().default(null),
};

/**
 * purchases.post (as receipts.post). Draft return on a POSTED receipt (else invalid_transition). Over what is left
 * -> over_returned; lot-tracked item without a lot -> batch_required. Same clientEventId + content -> same return.
 */
export const supplierReturnsCreate = defineOp({
  name: 'supplier_returns.create',
  input: z.strictObject({ clientEventId: Id, receiptId: Id, ...ReturnBody }),
  output: z.strictObject({ returnId: Id }),
});

/** purchases.post. Draft only (already_decided): location, lines (fully replaced), note. */
export const supplierReturnsUpdate = defineOp({
  name: 'supplier_returns.update',
  input: z.strictObject({ returnId: Id, ...ReturnBody }),
  output: Ok,
});

/**
 * purchases.post, no PIN (same right as posting a receipt). draft -> posted, numbered, one 'supplier_return'
 * movement per line. Over what is left now -> over_returned; lot short -> insufficient_stock (pick another lot).
 */
export const supplierReturnsPost = defineOp({
  name: 'supplier_returns.post',
  input: z.strictObject({ clientEventId: Id, returnId: Id }),
  output: z.strictObject({ number: z.number().int() }),
});

/** purchases.post. Reason required. posted -> movements mirrored; a confirmed credit note linked -> document_linked. */
export const supplierReturnsCancel = defineOp({
  name: 'supplier_returns.cancel',
  input: z.strictObject({ clientEventId: Id, returnId: Id, reason: Note }),
  output: Ok,
});

/**
 * purchases.manage. Links lines of a DRAFT supplier credit note to posted return lines (null unlinks): same
 * supplier and item, no more than the return line took (supplier_return_link_invalid). At confirmation a linked
 * line moves no stock (the return already did).
 */
export const supplierReturnsLinkCreditNote = defineOp({
  name: 'supplier_returns.link_credit_note',
  input: z.strictObject({
    billId: Id,
    links: z.array(z.strictObject({ lineId: Id, supplierReturnLineId: Id.nullable() })).min(1).max(500),
  }),
  output: Ok,
});

/**
 * purchases.view (0595). The return-link picker of a supplier credit note: per line that sends goods back, its base
 * quantity, its current link and the posted return lines of the same supplier and item still open (what confirmed
 * credit notes do not cover yet). null = not found or not a credit note. At confirmation an unlinked line is linked
 * by itself when exactly one candidate is open; several -> supplier_return_link_required (pick one here).
 */
export const supplierReturnsCreditLinks = defineOp({
  name: 'supplier_returns.credit_links',
  input: z.strictObject({ billId: Id }),
  output: z
    .array(
      z.strictObject({
        lineId: Id,
        position: z.number().int(),
        itemId: Id,
        itemCode: z.string(),
        itemName: z.string(),
        unitCode: z.string(),
        returnQtyBase: Decimal.nullable(),
        supplierReturnLineId: Id.nullable(),
        candidates: z.array(
          z.strictObject({
            returnLineId: Id,
            returnId: Id,
            displayNumber: z.string().nullable(),
            returnDate: IsoDate,
            receiptDisplayNumber: z.string().nullable(),
            qtyBase: Decimal,
            openQtyBase: Decimal,
          }),
        ),
      }),
    )
    .nullable(),
});

export const SUPPLIER_RETURNS_OPS = [
  supplierReturnsList,
  supplierReturnsGet,
  supplierReturnsRemaining,
  supplierReturnsCreate,
  supplierReturnsUpdate,
  supplierReturnsPost,
  supplierReturnsCancel,
  supplierReturnsLinkCreditNote,
  supplierReturnsCreditLinks,
] as const;
