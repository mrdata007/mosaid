// Which automatic e-mails are due on a Casablanca day (design 2026-11-20 §2), and the period keys.
import { describe, expect, it } from 'vitest';
import { casaDayFromIso, dueKinds, isoWeekKey, monthKey } from '../src/mail/schedule.js';

describe('dueKinds', () => {
  it('a Monday: the weekly customer e-mails, both Marchés e-mails, the owner summary last', () => {
    expect(dueKinds(casaDayFromIso('2026-11-16'))).toEqual(['c1_reminder', 'c2_quote', 'm1_new', 'm2_deadlines', 'instrument_due', 'i1_owner']);
  });
  it('a Tuesday: the daily Marchés e-mail, the cheque / LCN due dates and the owner summary', () => {
    expect(dueKinds(casaDayFromIso('2026-11-17'))).toEqual(['m1_new', 'instrument_due', 'i1_owner']);
  });
  it('a Saturday: the cheque / LCN due dates and the owner summary (no Marchés digest at the weekend)', () => {
    expect(dueKinds(casaDayFromIso('2026-11-21'))).toEqual(['instrument_due', 'i1_owner']);
  });
  it('the 1st of the month (a Tuesday) adds the statement', () => {
    expect(dueKinds(casaDayFromIso('2026-12-01'))).toEqual(['c3_statement', 'm1_new', 'instrument_due', 'i1_owner']);
  });
  it('a Monday that is the 1st: everything', () => {
    expect(dueKinds(casaDayFromIso('2027-02-01'))).toEqual(['c1_reminder', 'c2_quote', 'c3_statement', 'm1_new', 'm2_deadlines', 'instrument_due', 'i1_owner']);
  });
});

describe('casaDayFromIso', () => {
  it('reads weekday (ISO, Monday = 1) and day of month from the date alone', () => {
    expect(casaDayFromIso('2026-11-16')).toEqual({ iso: '2026-11-16', weekday: 1, dom: 16 });
    expect(casaDayFromIso('2026-11-22')).toEqual({ iso: '2026-11-22', weekday: 7, dom: 22 });
  });
  it('refuses anything that is not a YYYY-MM-DD date', () => {
    expect(() => casaDayFromIso('2026-11-16T00:00:00Z')).toThrow('invalid_date');
    expect(() => casaDayFromIso('2026-02-30')).toThrow('invalid_date');
  });
});

describe('period keys', () => {
  it('ISO week', () => {
    expect(isoWeekKey('2026-11-16')).toBe('2026-W47');
    expect(isoWeekKey('2026-11-22')).toBe('2026-W47');
    expect(isoWeekKey('2027-01-01')).toBe('2026-W53');
    expect(isoWeekKey('2026-01-01')).toBe('2026-W01');
  });
  it('the statement covers the month before the day', () => {
    expect(monthKey('2026-11-01')).toBe('2026-10');
    expect(monthKey('2027-01-01')).toBe('2026-12');
  });
});
