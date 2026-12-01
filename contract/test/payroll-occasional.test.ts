// W4-4: the golden arithmetic of occasional payments (the database computes the same: db/test/payroll-occasional.test.ts)
// and the input rules of the ops (CIN, RIB, gross bounds, no cash). Invented figures.
import { describe, expect, it } from 'vitest';
import {
  OCCASIONAL_OPS,
  OCCASIONAL_WITHHOLDING_CODE,
  isPayrollOp,
  occasionalWithholding,
  payrollOccasionalCreate,
  payrollOccasionalPayeeRibSet,
  payrollOccasionalPayeeSave,
} from '../src/index.js';

/** [gross, rate_bp, withholding, net]: hand-computed, half away from zero to the centime (same table as the db test). */
const GOLDEN: [number, number, number, number][] = [
  [100000, 3000, 30000, 70000],
  [1, 3000, 0, 1],
  [2, 3000, 1, 1],
  [5, 3000, 2, 3],
  [15, 3000, 5, 10],
  [25, 3000, 8, 17],
  [123457, 3000, 37037, 86420],
  [333335, 3000, 100001, 233334],
  [100000000, 3000, 30000000, 70000000],
  [7, 2500, 2, 5],
  [12345, 0, 0, 12345],
];

const ID = '00000000-0000-4000-8000-000000000001';

describe('occasionalWithholding', () => {
  it('gross × rate, rounded half away from zero to the centime; net = gross − withholding', () => {
    for (const [gross, bp, withholding, net] of GOLDEN) {
      expect([gross, bp, occasionalWithholding(gross, bp)]).toEqual([gross, bp, { withholdingCentimes: withholding, netCentimes: net }]);
    }
  });

  it('refuses what the database refuses: no zero or negative gross, no fraction, a rate in 0..10 000', () => {
    expect(() => occasionalWithholding(0, 3000)).toThrow(RangeError);
    expect(() => occasionalWithholding(-5, 3000)).toThrow(RangeError);
    expect(() => occasionalWithholding(1.5, 3000)).toThrow(RangeError);
    expect(() => occasionalWithholding(100, 10001)).toThrow(RangeError);
    expect(occasionalWithholding(100, 10000)).toEqual({ withholdingCentimes: 100, netCentimes: 0 });
  });
});

describe('the ops', () => {
  it('eleven payroll ops (switch, AI wall, never a model tool), the legal code named once', () => {
    expect(OCCASIONAL_OPS).toHaveLength(11);
    expect(OCCASIONAL_OPS.every((op) => isPayrollOp(op.name) && op.name.startsWith('payroll.occasional_') && !op.shop)).toBe(true);
    expect(OCCASIONAL_WITHHOLDING_CODE).toBe('payroll.occasional_withholding');
  });

  it('CIN kept in capitals without spaces; a bad one refused', () => {
    const base = { clientEventId: ID, payeeId: null, fullName: 'Prestataire fictif', address: 'Rue fictive' };
    expect(payrollOccasionalPayeeSave.input.parse({ ...base, cin: 'ab 123.456' }).cin).toBe('AB123456');
    for (const cin of ['123456', 'ABC123', 'AB12', '']) expect(payrollOccasionalPayeeSave.input.safeParse({ ...base, cin }).success, cin).toBe(false);
  });

  it('RIB: 24 digits with their key', () => {
    const base = { clientEventId: ID, payeeId: ID };
    expect(payrollOccasionalPayeeRibSet.input.parse({ ...base, rib: '0117 8000 0012 3456 7890 1296' }).rib).toBe('011780000012345678901296');
    expect(payrollOccasionalPayeeRibSet.input.safeParse({ ...base, rib: '0117 8000 0012 3456 7890 1297' }).success).toBe(false);
  });

  it('a draft: whole centimes from 1 to 1 000 000 DH, virement or cheque only (cash is not in v1)', () => {
    const base = { clientEventId: ID, payeeId: ID, paidOn: '2026-06-01', description: 'Travail fictif', method: 'virement' };
    expect(payrollOccasionalCreate.input.safeParse({ ...base, grossCentimes: 100_000_000 }).success).toBe(true);
    for (const grossCentimes of [0, 100_000_001, 10.5]) expect(payrollOccasionalCreate.input.safeParse({ ...base, grossCentimes }).success).toBe(false);
    expect(payrollOccasionalCreate.input.safeParse({ ...base, grossCentimes: 100, method: 'especes' }).success).toBe(false);
  });
});
