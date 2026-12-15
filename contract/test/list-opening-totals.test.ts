// Tester 2026-12-14 (#668): invoices.list / bills.list send totals.openingCentimes only when asked (withOpening),
// so a browser tab still on an older bundle (ListTotals without the field, strict) keeps parsing the old shape.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { billsList, invoicesList } from '../src/index.js';

const OLD_TOTALS = z.strictObject({
  count: z.number().int(),
  htCentimes: z.number().int().nullable(),
  ttcCentimes: z.number().int().nullable(),
  openCentimes: z.number().int().nullable().optional(),
});
const page = (totals: object) => ({ rows: [], total: 0, groups: [], totals });
const oldShape = { count: 3, htCentimes: 14_900, ttcCentimes: 31_120_380, openCentimes: 31_120_380 };
const newShape = { ...oldShape, openingCentimes: 31_102_500 };

describe('withOpening: the opening balances apart, opt-in', () => {
  it.each([invoicesList, billsList])('$name takes withOpening (true / false / absent), still refuses an unknown key', (op) => {
    expect(op.input.safeParse({ withOpening: true }).success).toBe(true);
    expect(op.input.safeParse({ withOpening: false }).success).toBe(true);
    expect(op.input.parse({})).not.toHaveProperty('withOpening');
    expect(op.input.safeParse({ withOpening: 'yes' }).success).toBe(false);
    expect(op.input.safeParse({ withOpenings: true }).success).toBe(false);
  });

  it.each([invoicesList, billsList])('$name output: both shapes parse; the old shape is what an older bundle accepts', (op) => {
    expect(op.output.parse(page(oldShape)).totals).toEqual(oldShape);
    expect(op.output.parse(page(newShape)).totals).toEqual(newShape);
    // why the flag: an older bundle's strict totals refuse the new key, and accept the answer without it
    expect(OLD_TOTALS.safeParse(newShape).success).toBe(false);
    expect(OLD_TOTALS.safeParse(oldShape).success).toBe(true);
  });
});
