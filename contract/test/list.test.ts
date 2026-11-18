// Plan 4b S1: the ListQuery of quotes.list. Every value is an enum of the op; limit at most 80.
import { describe, expect, it } from 'vitest';
import { ALL_OPS, ordersAggregate, ordersList, QuotesQuery, quotesAggregate, quotesCalendar, quotesList } from '../src/index.js';

describe('ListQuery (quotes.list)', () => {
  it('defaults fill in', () => {
    expect(QuotesQuery.parse({})).toEqual({ filters: [], groupBy: null, search: null, sort: { field: 'date', dir: 'desc' }, offset: 0, limit: 80, groupKey: null });
  });

  it('anything outside the enums, an empty search, limit > 80 or an extra key is refused', () => {
    expect(QuotesQuery.safeParse({ filters: ['draft', 'mine'] }).success).toBe(true);
    expect(QuotesQuery.safeParse({ filters: ['drop'] }).success).toBe(false);
    expect(QuotesQuery.safeParse({ sort: { field: 'id', dir: 'asc' } }).success).toBe(false);
    expect(QuotesQuery.safeParse({ limit: 81 }).success).toBe(false);
    expect(QuotesQuery.safeParse({ search: { field: 'customer', text: '  ' } }).success).toBe(false);
    expect(QuotesQuery.safeParse({ extra: 1 }).success).toBe(false);
  });

  it('aggregates: enum dimensions only, never the same twice; calendar at most 92 days', () => {
    expect(quotesAggregate.input.safeParse({ rows: 'status', cols: 'month' }).success).toBe(true);
    expect(quotesAggregate.input.safeParse({ rows: 'status', cols: 'status' }).success).toBe(false);
    expect(quotesAggregate.input.safeParse({ rows: 'q.created_by' }).success).toBe(false);
    expect(quotesAggregate.input.safeParse({ rows: 'status', measure: 'cost' }).success).toBe(false);
    expect(quotesCalendar.input.safeParse({ dateFrom: '2026-01-01', dateTo: '2026-04-03' }).success).toBe(true);
    expect(quotesCalendar.input.safeParse({ dateFrom: '2026-01-01', dateTo: '2026-04-04' }).success).toBe(false);
  });

  it('0057: calendar takes the 7 quote filters + search; aggregates take search; list rows carry activityState', () => {
    expect(quotesCalendar.input.parse({ dateFrom: '2026-01-01', dateTo: '2026-01-31' })).toEqual({
      dateFrom: '2026-01-01',
      dateTo: '2026-01-31',
      filters: [],
      search: null,
    });
    const cal = { dateFrom: '2026-01-01', dateTo: '2026-01-31' };
    expect(quotesCalendar.input.safeParse({ ...cal, filters: ['mine', 'sent'], search: { field: 'number', text: '211' } }).success).toBe(true);
    expect(quotesCalendar.input.safeParse({ ...cal, filters: ['open'] }).success).toBe(false);
    expect(quotesCalendar.input.safeParse({ ...cal, search: { field: 'notes', text: 'x' } }).success).toBe(false);
    expect(quotesCalendar.input.safeParse({ ...cal, search: { field: 'customer', text: ' ' } }).success).toBe(false);
    expect(quotesAggregate.input.parse({ rows: 'status' })).toMatchObject({ search: null });
    expect(quotesAggregate.input.safeParse({ rows: 'status', search: { field: 'customer', text: 'acme' } }).success).toBe(true);
    expect(ordersAggregate.input.safeParse({ rows: 'status', filters: ['to_invoice'], search: { field: 'number', text: 'BC-2026-0001' } }).success).toBe(true);
    expect(ordersAggregate.input.safeParse({ rows: 'status', search: { field: 'status', text: 'x' } }).success).toBe(false);
    const row = quotesList.output.shape.rows.element.shape;
    expect(row.activityState.unwrap().options).toEqual(['none', 'overdue', 'today', 'planned']);
    expect(ordersList.output.shape.rows.element.shape.activityState.unwrap().options).toEqual(['none', 'overdue', 'today', 'planned']);
  });

  it('only the posting ops ask for a fresh PIN', () => {
    const sales = ALL_OPS.filter((o) => /^(quotes|orders|invoices|customers|checks|vat|deliveries)\./.test(o.name));
    expect(sales.filter((o) => o.stepUp).map((o) => o.name).sort()).toEqual(['deliveries.cancel', 'deliveries.post', 'invoices.post']);
    expect(sales.some((o) => o.shop)).toBe(false);
  });
});
