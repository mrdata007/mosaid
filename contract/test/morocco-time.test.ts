// Morocco's day and hour on every device (src/morocco-time.ts): right on a runtime that still says UTC+1 after
// 2026-09-20, and unchanged for the moments before that date.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { moroccoDay, moroccoFormat } from '../src/index.js';
import { oldMoroccoZoneData } from './old-zone-data.js';

const LATE = new Date('2026-12-21T23:30:00Z');
const minute = { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' } as const;

describe('a runtime with the old +1 data', () => {
  let restore = () => {};
  afterEach(() => {
    restore();
    vi.useRealTimers();
  });

  it('really takes tomorrow for today at 23:30 (the bug)', () => {
    restore = oldMoroccoZoneData();
    expect(new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' }).format(LATE)).toBe('2026-12-22');
  });

  it('moroccoDay: the right day at 23:30, until the last millisecond and from midnight', () => {
    restore = oldMoroccoZoneData();
    expect(moroccoDay(LATE)).toBe('2026-12-21');
    expect(moroccoDay(new Date('2026-12-31T23:59:59.999Z'))).toBe('2026-12-31');
    expect(moroccoDay(new Date('2027-01-01T00:00:00Z'))).toBe('2027-01-01');
  });

  it('moroccoDay: today when no moment is given', () => {
    restore = oldMoroccoZoneData();
    vi.useFakeTimers({ toFake: ['Date'], now: LATE });
    expect(moroccoDay()).toBe('2026-12-21');
  });

  it('moroccoFormat: the right hour in any locale and options', () => {
    restore = oldMoroccoZoneData();
    expect(moroccoFormat('fr-FR', minute)(LATE)).toBe('21/12/2026 23:30');
    expect(moroccoFormat('fr-MA', { dateStyle: 'long' })(LATE)).toBe('21 décembre 2026');
    expect(moroccoFormat('en-GB', { hour: '2-digit', hourCycle: 'h23' })(LATE)).toBe('23');
  });
});

// No simulation here: every version of the data agrees on the past, so these run on this runtime's own.
describe('the moments before 2026-09-20 keep the hour Morocco had then', () => {
  const at = moroccoFormat('fr-FR', minute);

  it('UTC+1 in summer, UTC+0 in Ramadan 2026', () => {
    expect(moroccoDay(new Date('2026-07-15T23:30:00Z'))).toBe('2026-07-16');
    expect(at(new Date('2026-07-15T23:30:00Z'))).toBe('16/07/2026 00:30');
    expect(moroccoDay(new Date('2026-03-01T23:30:00Z'))).toBe('2026-03-01');
    expect(at(new Date('2026-03-01T23:30:00Z'))).toBe('01/03/2026 23:30');
  });

  it('the change itself: 02:00 becomes 01:00 (01:00 UTC); one formatter serves both sides', () => {
    expect(at(new Date('2026-09-20T00:59:00Z'))).toBe('20/09/2026 01:59');
    expect(at(new Date('2026-09-20T01:00:00Z'))).toBe('20/09/2026 01:00');
    expect(moroccoDay(new Date('2026-09-19T23:30:00Z'))).toBe('2026-09-20');
    expect(moroccoDay(new Date('2026-09-20T23:30:00Z'))).toBe('2026-09-20');
  });

  it('an unreadable date is refused, as Intl does', () => {
    expect(() => moroccoDay(new Date('nope'))).toThrow(RangeError);
    expect(() => at(new Date('nope'))).toThrow(RangeError);
  });
});
