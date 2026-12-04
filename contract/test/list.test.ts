// Plan 4b S1: the ListQuery of quotes.list. Every value is an enum of the op; limit at most 80.
import { describe, expect, it } from 'vitest';
import {
  ALL_OPS,
  customersCreate,
  customersGet,
  customersList,
  ordersAggregate,
  ordersCalendar,
  ordersCancel,
  ordersClose,
  ordersGet,
  ordersList,
  PdfDocumentParams,
  PHOTO_PLACEHOLDER_ODOO,
  PHOTO_PLACEHOLDER_WEB,
  QuotesQuery,
  quotesAggregate,
  quotesCalendar,
  quotesList,
} from '../src/index.js';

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
    expect(row.activityState.options).toEqual(['none', 'overdue', 'today', 'planned']);
    expect(ordersList.output.shape.rows.element.shape.activityState.options).toEqual(['none', 'overdue', 'today', 'planned']);
  });

  it('only the posting ops ask for a fresh PIN', () => {
    const sales = ALL_OPS.filter((o) => /^(quotes|orders|invoices|customers|checks|vat|deliveries)\./.test(o.name));
    expect(sales.filter((o) => o.stepUp).map((o) => o.name).sort()).toEqual([
      'checks.decide_company_legal',
      'checks.decide_many',
      'vat.save_rate',
    ]);
    // PIN reduction 2026-12-04: posting is daily work (no PIN); the credit limit above 50 000 DH, lifting a hold and cancelling
    // a POSTED note ask it in the database
    expect(sales.filter((o) => o.pinGate).map((o) => [o.name, o.pinGate]).sort()).toEqual([
      ['customers.set_credit', 'amount'],
      ['customers.set_credit_hold', 'when'],
      ['deliveries.cancel', 'when'],
    ]); // 0165: credit limit; 0186: credit hold; 0217: VAT rates; L2: bulk check decisions; 0774: company_legal approval (switches on official invoicing; single checks.decide stays PIN-free for customer/supplier)
    expect(sales.some((o) => o.shop)).toBe(false);
  });
});

describe('verdict V4 Brief A', () => {
  it('customers.list / customers.get rows: activityState, salesCount, invoiceCount required (null allowed for the counts)', () => {
    const row = customersList.output.shape.rows.element;
    const base = {
      id: '00000000-0000-4000-8000-000000000001', name: 'A', photoPath: PHOTO_PLACEHOLDER_WEB, legalName: null, ice: null, taxId: null,
      address: null, city: null, phone: null, isCompany: false, paymentTermsDays: null, active: true,
      tradeRegister: null, tradeRegisterCity: null, professionalTax: null,
    };
    expect(row.safeParse({ ...base, activityState: 'none', salesCount: null, invoiceCount: null }).success).toBe(true);
    expect(row.safeParse({ ...base, activityState: 'none', salesCount: 2 }).success).toBe(false);
    expect(row.safeParse({ ...base, salesCount: 1, invoiceCount: 0 }).success).toBe(false);
    const got = customersGet.output.unwrap();
    expect(got.safeParse({ ...base, activityState: 'today', salesCount: 1, invoiceCount: 0, checkStatus: 'waiting' }).success).toBe(true);
    expect(got.safeParse({ ...base, activityState: 'today', salesCount: 1, invoiceCount: 0 }).success).toBe(false);
    expect(customersGet.output.safeParse(null).success).toBe(true);
  });

  it('customers.create: photoPath optional, a malformed one still refused; placeholders are one shared pair', () => {
    expect(customersCreate.input.safeParse({ name: 'A' }).success).toBe(true);
    expect(customersCreate.input.safeParse({ name: 'A', photoPath: 'file:00000000-0000-4000-8000-000000000001' }).success).toBe(true);
    expect(customersCreate.input.safeParse({ name: 'A', photoPath: PHOTO_PLACEHOLDER_WEB }).success).toBe(false);
    expect([PHOTO_PLACEHOLDER_WEB, PHOTO_PLACEHOLDER_ODOO]).toEqual(['placeholder:web', 'placeholder:odoo-import']);
  });

  it('orders.calendar: the 5 order filters + search, at most 92 days; orders.cancel / close: no PIN, no clientEventId, not shop', () => {
    const cal = { dateFrom: '2026-01-01', dateTo: '2026-01-31' };
    expect(ordersCalendar.input.parse(cal)).toEqual({ ...cal, filters: [], search: null });
    expect(ordersCalendar.input.safeParse({ ...cal, filters: ['mine', 'to_invoice', 'closed'], search: { field: 'number', text: 'BC-2026-0001' } }).success).toBe(true);
    expect(ordersCalendar.input.safeParse({ ...cal, filters: ['draft'] }).success).toBe(false);
    expect(ordersCalendar.input.safeParse({ dateFrom: '2026-01-01', dateTo: '2026-04-04' }).success).toBe(false);
    expect(ordersCalendar.input.safeParse({ dateFrom: '2026-01-01', dateTo: '2026-04-03' }).success).toBe(true);
    for (const o of [ordersCancel, ordersClose]) {
      expect([o.name, o.stepUp, o.shop]).toEqual([o.name, false, false]);
      expect(o.input.safeParse({ orderId: '00000000-0000-4000-8000-000000000001' }).success).toBe(true);
      expect(o.input.safeParse({ orderId: '00000000-0000-4000-8000-000000000001', clientEventId: '00000000-0000-4000-8000-000000000002' }).success).toBe(false);
    }
  });

  it('orders.get lines carry the line-unit figures (required); PDF kind order', () => {
    const line = ordersGet.output.unwrap().shape.lines.element.shape;
    expect(line.deliveredLineQty.safeParse(null).success).toBe(true);
    expect(line.invoicedLineQty.safeParse(null).success).toBe(false);
    expect(line.toInvoiceLineQty.safeParse('1.000').success).toBe(true);
    expect(PdfDocumentParams.safeParse({ kind: 'order', id: '00000000-0000-4000-8000-000000000001' }).success).toBe(true);
    expect(PdfDocumentParams.safeParse({ kind: 'sales_order', id: '00000000-0000-4000-8000-000000000001' }).success).toBe(false);
  });
});
