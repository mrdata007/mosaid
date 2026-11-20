// Audit L5 (0220): a delivery note names its order's printed number and its live invoices (list row and get).
import { describe, expect, it } from 'vitest';
import { deliveriesGet, deliveriesList } from '../src/index.js';

const ID = '7d1b2c3e-0000-4000-8000-000000000001';
const INV = '7d1b2c3e-0000-4000-8000-000000000002';

const row = {
  id: ID,
  number: 211,
  year: 2026,
  displayNumber: 'BL-2026-0211',
  status: 'posted',
  deliveryDate: '2026-11-14',
  customerId: ID,
  customerName: 'Client',
  salesOrderId: ID,
  salesOrderDisplayNumber: 'BC-2026-0002',
  toInvoice: false,
  createdAt: '2026-11-14T09:00:00Z',
  invoices: [{ id: INV, displayNumber: null, status: 'draft' }],
};
const page = (r: object) => ({ rows: [r], total: 1, groups: [], totals: null });

describe('deliveries: order number and live invoices (0220)', () => {
  it('list row: invoices (a draft has no number) and the order number are read', () => {
    expect(deliveriesList.output.safeParse(page(row)).success).toBe(true);
    expect(deliveriesList.output.safeParse(page({ ...row, salesOrderId: null, salesOrderDisplayNumber: null, invoices: [] })).success).toBe(true);
  });

  it('both fields are required; a cancelled invoice is never sent; no extra key in an invoice', () => {
    const { invoices: _i, ...noInvoices } = row;
    const { salesOrderDisplayNumber: _s, ...noOrder } = row;
    expect(deliveriesList.output.safeParse(page(noInvoices)).success).toBe(false);
    expect(deliveriesList.output.safeParse(page(noOrder)).success).toBe(false);
    expect(deliveriesList.output.safeParse(page({ ...row, invoices: [{ id: INV, displayNumber: 'FA-2026-0001', status: 'cancelled' }] })).success).toBe(false);
    expect(deliveriesList.output.safeParse(page({ ...row, invoices: [{ id: INV, displayNumber: null, status: 'draft', kind: 'invoice' }] })).success).toBe(false);
  });

  it('get carries the same fields', () => {
    const note = { ...row, locationId: ID, lines: [], returns: [] };
    expect(deliveriesGet.output.safeParse(note).success).toBe(true);
    const { invoices: _i, ...noInvoices } = note;
    expect(deliveriesGet.output.safeParse(noInvoices).success).toBe(false);
  });
});
