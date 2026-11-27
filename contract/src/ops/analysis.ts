// Aggregates for the quote views (V3: kanban / calendar / pivot / graph) and the sales analysis
// (V7). Fixed ops: dimensions and filters are enums of the contract, measures are fixed columns,
// every sum is made by the database. Cost and margin only through quotes.margin_analysis
// (costs.view). The "activity" view has no data yet (activities come with W12): not here.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id } from './common.js';
import { IsoDate, QuoteStatus } from './sales.js';

export const AggDimension = z.enum(['status', 'customer', 'month', 'year']);
/** orders.aggregate only (0166, V-14 Analyse par vendeurs): + the order's salesperson. */
export const OrderAggDimension = z.enum(['status', 'customer', 'month', 'year', 'salesperson']);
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
export const ORDER_FILTERS = ['mine', 'open', 'closed', 'cancelled', 'to_invoice'] as const;

/** A calendar period: at most 92 days, both ends kept. */
const periodOk = (v: { dateFrom: string; dateTo: string }): boolean => {
  const days = (Date.parse(v.dateTo) - Date.parse(v.dateFrom)) / 86_400_000;
  return days >= 0 && days <= 92;
};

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
  /**
   * orders.aggregate only (Accueil "Reste à facturer", BTP-008): HT of the basis never invoiced. A posted
   * credit note does NOT re-open its quantity here (the sale was reduced, nothing is left to bill), unlike
   * toInvoiceHtCentimes / orders.list, which follow the invoicing ceiling.
   */
  notInvoicedHtCentimes: z.number().int().optional(),
});
export const AggTotals = z.strictObject({
  count: z.number().int(),
  htCentimes: z.number().int(),
  vatCentimes: z.number().int(),
  ttcCentimes: z.number().int(),
  toInvoiceHtCentimes: z.number().int().optional(),
  notInvoicedHtCentimes: z.number().int().optional(),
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
  input: z
    .strictObject({
      rows: OrderAggDimension,
      cols: OrderAggDimension.nullable().default(null),
      filters: z.array(z.enum(ORDER_FILTERS)).max(ORDER_FILTERS.length).default([]),
      search: ListSearch,
      ...Period,
    })
    .refine((v) => v.cols === null || v.cols !== v.rows, { message: 'same dimension twice' }),
  output: AggAnswer,
});

export const INVOICE_FILTERS = ['mine', 'draft', 'posted', 'cancelled', 'invoices', 'credit_notes'] as const;

/**
 * sales.view. Customer invoices and credit notes summed by one or two dimensions (date = invoice date,
 * or creation date for a draft without one): Analyse des factures (C-51). Filters and search as
 * invoices.list ('mine' AND status OR-ed AND kind OR-ed; customer contains / number exact), except
 * that no status filter = every status but cancelled. Credit notes count NEGATIVE in every sum (count
 * stays positive). Openings (balances imported from Odoo) are not invoices of a period: left out.
 */
export const invoicesAggregate = defineOp({
  name: 'invoices.aggregate',
  input: aggInput(INVOICE_FILTERS),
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
    .refine(periodOk, { message: 'period' }),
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
 * sales.view. Sales orders of a period (order date; at most 92 days, both ends kept) for the
 * calendar; at most 500 + truncated. Filters and search exactly as orders.list (app._order_list_match,
 * 0057; to_invoice with the list's rule; every status by default). Row = the quote calendar row plus
 * invoiceStatus (same rule as orders.list).
 */
export const ordersCalendar = defineOp({
  name: 'orders.calendar',
  input: z
    .strictObject({
      dateFrom: IsoDate,
      dateTo: IsoDate,
      filters: z.array(z.enum(ORDER_FILTERS)).max(ORDER_FILTERS.length).default([]),
      search: ListSearch,
    })
    .refine(periodOk, { message: 'period' }),
  output: z.strictObject({
    rows: z.array(
      z.strictObject({
        id: Id,
        date: IsoDate,
        number: z.number().int(),
        /** BC-YYYY-NNNN (0056). */
        displayNumber: z.string(),
        status: z.enum(['open', 'closed', 'cancelled']),
        customerName: z.string(),
        ttcCentimes: z.number().int(),
        invoiceStatus: z.enum(['to_invoice', 'fully_invoiced', 'nothing_to_invoice']),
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

export const ANALYSIS_OPS = [quotesAggregate, ordersAggregate, invoicesAggregate, quotesCalendar, ordersCalendar, quotesMarginAnalysis] as const;
