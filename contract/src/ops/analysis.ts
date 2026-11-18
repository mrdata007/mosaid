// Aggregates for the quote views (V3: kanban / calendar / pivot / graph) and the sales analysis
// (V7). Fixed ops: dimensions and filters are enums of the contract, measures are fixed columns,
// every sum is made by the database. Cost and margin only through quotes.margin_analysis
// (costs.view). The "activity" view has no data yet (activities come with W12): not here.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id } from './common.js';
import { IsoDate, QuoteStatus } from './sales.js';

export const AggDimension = z.enum(['status', 'customer', 'month', 'year']);
/** Cells returned at most; `truncated` says more existed. */
export const AGG_MAX_CELLS = 2000;

const Period = {
  dateFrom: IsoDate.nullable().default(null),
  dateTo: IsoDate.nullable().default(null),
};

/**
 * Text search of the quote / order lists, with the same meaning as their ListQuery search: customer
 * name (contains, case-insensitive) or number (DV- / BC-2026-0211, 2026-211, 211 or 0211; 0056).
 */
export const ListSearch = z.strictObject({ field: z.enum(['customer', 'number']), text: z.string().trim().min(1).max(100) }).nullable().default(null);

export const QUOTE_FILTERS = ['mine', 'draft', 'sent', 'accepted', 'refused', 'expired', 'cancelled'] as const;

function aggInput<const F extends readonly [string, ...string[]]>(filters: F) {
  return z
    .strictObject({
      rows: AggDimension,
      cols: AggDimension.nullable().default(null),
      filters: z.array(z.enum(filters)).max(filters.length).default([]),
      search: ListSearch,
      ...Period,
    })
    .refine((v) => v.cols === null || v.cols !== v.rows, { message: 'same dimension twice' });
}

export const AggCell = z.strictObject({
  rowKey: z.string().nullable(),
  rowLabel: z.string().nullable(),
  colKey: z.string().nullable(),
  colLabel: z.string().nullable(),
  count: z.number().int(),
  htCentimes: z.number().int(),
  vatCentimes: z.number().int(),
  ttcCentimes: z.number().int(),
  /** orders.aggregate only: HT left to invoice (same rule as orders.list). */
  toInvoiceHtCentimes: z.number().int().optional(),
});
export const AggTotals = z.strictObject({
  count: z.number().int(),
  htCentimes: z.number().int(),
  vatCentimes: z.number().int(),
  ttcCentimes: z.number().int(),
  toInvoiceHtCentimes: z.number().int().optional(),
});
const AggAnswer = z.strictObject({ cells: z.array(AggCell), truncated: z.boolean(), totals: AggTotals });

/**
 * sales.view. Quotes summed by one or two dimensions (date = quote date, or creation date for a
 * draft). Filters and search as quotes.list (one SQL condition shared by quotes.list, quotes.calendar
 * and this op, 0057: 'mine' AND status filters OR-ed AND search), except that no status filter = every
 * status but cancelled; optional period, both ends kept. Cells and totals both follow the search.
 */
export const quotesAggregate = defineOp({
  name: 'quotes.aggregate',
  input: aggInput(QUOTE_FILTERS),
  output: AggAnswer,
});

/**
 * sales.view. Sales orders summed by one or two dimensions (date = order date): the Analyse view.
 * Filters and search as orders.list (shared SQL condition, 0057).
 */
export const ordersAggregate = defineOp({
  name: 'orders.aggregate',
  input: aggInput(['mine', 'open', 'closed', 'cancelled', 'to_invoice']),
  output: AggAnswer,
});

/**
 * sales.view. Quotes of a period (at most 92 days, both ends kept) for the calendar; at most 500.
 * Filters and search exactly as quotes.list (shared SQL condition, 0057; every status by default).
 */
export const quotesCalendar = defineOp({
  name: 'quotes.calendar',
  input: z
    .strictObject({
      dateFrom: IsoDate,
      dateTo: IsoDate,
      filters: z.array(z.enum(QUOTE_FILTERS)).max(QUOTE_FILTERS.length).default([]),
      search: ListSearch,
    })
    .refine((v) => {
      const days = (Date.parse(v.dateTo) - Date.parse(v.dateFrom)) / 86_400_000;
      return days >= 0 && days <= 92;
    }, { message: 'period' }),
  output: z.strictObject({
    rows: z.array(
      z.strictObject({
        id: Id,
        date: IsoDate,
        number: z.number().int().nullable(),
        /** DV-YYYY-NNNN (0056); null for a draft. */
        displayNumber: z.string().nullable(),
        status: QuoteStatus,
        customerName: z.string(),
        ttcCentimes: z.number().int(),
      }),
    ),
    truncated: z.boolean(),
  }),
});

/**
 * costs.view. Quotes made from an estimate (they keep the estimate cost): HT and estimate cost summed
 * by one dimension. Margin = HT - cost, given by the database too. No status filter = all but cancelled.
 */
export const quotesMarginAnalysis = defineOp({
  name: 'quotes.margin_analysis',
  input: z.strictObject({ rows: AggDimension, filters: z.array(z.enum(QUOTE_FILTERS)).max(QUOTE_FILTERS.length).default([]), ...Period }),
  output: z.strictObject({
    cells: z.array(
      z.strictObject({
        rowKey: z.string().nullable(),
        rowLabel: z.string().nullable(),
        count: z.number().int(),
        htCentimes: z.number().int(),
        costCentimes: z.number().int(),
        marginCentimes: z.number().int(),
      }),
    ),
  }),
});

export const ANALYSIS_OPS = [quotesAggregate, ordersAggregate, quotesCalendar, quotesMarginAnalysis] as const;
