import { describe, expect, it } from 'vitest';
import { phoneReadiness } from './phone-readiness.mjs';

describe('the 2,000 ms cold-phone release target', () => {
  it.each([
    [2_001, true, 'XFAIL'],
    [2_000, true, 'XPASS'],
    [1_999, true, 'XPASS'],
    [2_001, false, 'FAIL'],
    [2_000, false, 'PASS'],
  ])('classifies %i ms with expectedFailure=%s as %s', (measurement, expectedFailure, status) => {
    expect(phoneReadiness(measurement, expectedFailure)).toBe(status);
  });

  it.each([undefined, NaN, Infinity, 0, -1])('rejects an invalid observation even with an expected failure', (measurement) => {
    expect(() => phoneReadiness(measurement, true)).toThrow(RangeError);
  });
});
