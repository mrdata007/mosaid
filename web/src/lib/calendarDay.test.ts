import { describe, expect, it } from 'vitest';
import { daysFromToday } from './calendarDay';

describe('Moroccan calendar dates', () => {
  it('compares civil days including just after midnight in Casablanca', () => {
    const now = new Date('2026-12-14T23:30:00Z');
    expect(daysFromToday('2026-12-16T10:00', now)).toBe(1);
    expect(daysFromToday('2026-12-15', now)).toBe(0);
    expect(daysFromToday('2026-11-10', now)).toBe(-35);
  });

  it('keeps the server fallback for invalid or absent dates', () => {
    expect(daysFromToday(null)).toBeNull();
    expect(daysFromToday('2026-02-29')).toBeNull();
    expect(daysFromToday('15/12/2026')).toBeNull();
  });
});
