// 2026-12-22 (first invoice number): company.invoice_numbering is a plain read (no PIN, allowed on a locked plan) that
// says where the invoice series stands; choosing the number stays company.set_invoice_start_number (owner, PIN).
import { describe, expect, it } from 'vitest';
import { ALL_OPS, companyInvoiceNumbering, companySetInvoiceStartNumber, PLAN_READ_OPS } from '../src/index.js';

describe('company.invoice_numbering', () => {
  it('is a read without a PIN; choosing the number keeps its PIN and is not a read', () => {
    expect(ALL_OPS).toContain(companyInvoiceNumbering);
    expect(companyInvoiceNumbering.stepUp).toBe(false);
    expect(PLAN_READ_OPS).toContain('company.invoice_numbering');
    expect(companySetInvoiceStartNumber.stepUp).toBe(true);
    expect(PLAN_READ_OPS).not.toContain('company.set_invoice_start_number');
  });

  it('takes a year or nothing (this year)', () => {
    expect(companyInvoiceNumbering.input.parse({})).toEqual({});
    expect(companyInvoiceNumbering.input.parse({ year: 2026 })).toEqual({ year: 2026 });
    expect(() => companyInvoiceNumbering.input.parse({ year: 1999 })).toThrow();
    expect(() => companyInvoiceNumbering.input.parse({ year: 2026, companyId: 'x' })).toThrow();
  });

  it('answers the next number or null (not allowed to see it), never 0', () => {
    const answer = { year: 2026, started: false, nextNumber: 451, highestImported: { ref: 'FA-2026-0450', number: 450 } };
    expect(companyInvoiceNumbering.output.parse(answer)).toEqual(answer);
    expect(companyInvoiceNumbering.output.parse({ ...answer, nextNumber: null, highestImported: null })).toEqual({ ...answer, nextNumber: null, highestImported: null });
    expect(() => companyInvoiceNumbering.output.parse({ ...answer, nextNumber: 0 })).toThrow();
  });
});
