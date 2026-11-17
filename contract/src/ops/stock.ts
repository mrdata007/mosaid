// Stock in by hand (stock.post): opening stock, a receipt typed in, a count adjustment. Every other
// movement type belongs to a document or to production and is refused by the database.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer, Qty } from './common.js';

export const stockPost = defineOp({
  name: 'stock.post',
  input: z.strictObject({
    itemId: Id,
    locationId: Id,
    batchId: Id.nullable().optional(),
    type: z.enum(['opening', 'receipt', 'adjustment']),
    /** In the item's base unit; an adjustment may be negative. */
    qtyBase: Qty,
    /** Total paid in centimes (opening / receipt), on the company's cost basis. */
    totalValueCentimes: z.number().int().nullable().optional(),
    vatCentimes: z.number().int().min(0).optional(),
    projectId: Id.nullable().optional(),
  }),
  output: IdAnswer,
});

export const STOCK_OPS = [stockPost] as const;
