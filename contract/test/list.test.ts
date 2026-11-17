// Plan 4b S1: the ListQuery of quotes.list. Every value is an enum of the op; limit at most 80.
import { describe, expect, it } from 'vitest';
import { ALL_OPS, QuotesQuery } from '../src/index.js';

describe('ListQuery (quotes.list)', () => {
  it('defaults fill in', () => {
    expect(QuotesQuery.parse({})).toEqual({ filters: [], groupBy: null, search: null, sort: { field: 'date', dir: 'desc' }, offset: 0, limit: 80 });
  });

  it('anything outside the enums, an empty search, limit > 80 or an extra key is refused', () => {
    expect(QuotesQuery.safeParse({ filters: ['draft', 'mine'] }).success).toBe(true);
    expect(QuotesQuery.safeParse({ filters: ['drop'] }).success).toBe(false);
    expect(QuotesQuery.safeParse({ sort: { field: 'id', dir: 'asc' } }).success).toBe(false);
    expect(QuotesQuery.safeParse({ limit: 81 }).success).toBe(false);
    expect(QuotesQuery.safeParse({ search: { field: 'customer', text: '  ' } }).success).toBe(false);
    expect(QuotesQuery.safeParse({ extra: 1 }).success).toBe(false);
  });

  it('only invoices.post among the sales ops asks for a fresh PIN', () => {
    const sales = ALL_OPS.filter((o) => /^(quotes|orders|invoices|customers|checks|vat)\./.test(o.name));
    expect(sales.filter((o) => o.stepUp).map((o) => o.name)).toEqual(['invoices.post']);
    expect(sales.some((o) => o.shop)).toBe(false);
  });
});
