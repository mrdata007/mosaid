// FW1 (UX audit 2026-12-01): the two ops behind the invoice-form fixes.
// - company.set_invoicing_live stays a step-up op (MOS-UX-003: the PIN; api/src/executor.ts keeps it fresh);
// - invoices.next_number (0946, MOS-UX-004) is a plain read: no PIN, allowed on a locked plan, a nullable number.
import { describe, expect, it } from 'vitest';
import { ALL_OPS, companySetInvoicingLive, invoicesNextNumber, PLAN_READ_OPS } from '../src/index.js';

const ID = '7d1b2c3e-0000-4000-8000-000000000001';

describe('FW1 contract', () => {
  it('switching official invoicing is a step-up op', () => {
    expect(companySetInvoicingLive.stepUp).toBe(true);
    expect(ALL_OPS).toContain(companySetInvoicingLive);
  });

  it('invoices.next_number: a read, no PIN, the printed number or null', () => {
    expect(ALL_OPS).toContain(invoicesNextNumber);
    expect(invoicesNextNumber.stepUp).toBe(false);
    expect(PLAN_READ_OPS).toContain('invoices.next_number');
    expect(invoicesNextNumber.input.parse({ invoiceId: ID })).toEqual({ invoiceId: ID });
    expect(() => invoicesNextNumber.input.parse({ invoiceId: ID, number: 3 })).toThrow();
    expect(invoicesNextNumber.output.parse({ displayNumber: 'FA-2026-0003' })).toEqual({ displayNumber: 'FA-2026-0003' });
    expect(invoicesNextNumber.output.parse({ displayNumber: null })).toEqual({ displayNumber: null });
  });
});
