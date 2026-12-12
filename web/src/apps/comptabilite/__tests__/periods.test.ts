import { describe, expect, it } from 'vitest';
import { calendar, monthAction, monthInput, type Period, type TimeSlot } from '../ledger/periods';
import { COMPTABILITE, visibleMenu } from '../../registry';

const today = '2026-12-12';
const owner = { owner: true, close: true };
const closer = { owner: false, close: true };
const reader = { owner: false, close: false };
const months = calendar([], '2026-10-01', today);
const oct = months[0]!;
const nov = months[1]!;
const dec = months[2]!;
const locked = (r: TimeSlot): TimeSlot => ({ ...r, status: 'locked' });

describe('Clôture de période', () => {
  it('uses the existing ledger.view menu permission even for a reader', () => {
    const menu = (p: string[]) => JSON.stringify(visibleMenu(COMPTABILITE, new Set(p), false));
    expect(menu(['ledger.view'])).toContain('cloture-periode');
    expect(menu(['payments.view', 'vat.view'])).not.toContain('cloture-periode');
  });
  it('fills quiet months without drifting across leap years, never offers a future month', () => {
    const rows = calendar([], '2023-12-01', '2024-02-14');
    expect(rows.map((r) => r.endDate)).toEqual(['2023-12-31', '2024-01-31', '2024-02-29']);
    expect(monthInput(rows[1]!.startDate)).toEqual({ year: 2024, month: 1 });
    expect(calendar([], '2027-01-01', today)).toEqual([]);
  });
  it('keeps real locks, history and VAT flags with the correct period', () => {
    const known: Period = { ...oct, periodId: 'o', fiscalYearId: 'y', yearStart: '2026-01-01', yearEnd: '2026-12-31',
      periodNo: 10, status: 'locked', lockedAt: today, entries: 3, unnumbered: 0, vatDeclared: true, history: [] };
    expect(calendar([known], oct.startDate, today)).toEqual([known, nov, dec]);
  });
  it('locks only a finished, earliest open month with periods.close', () => {
    expect(monthAction(oct, months, today, reader)).toBe('readOnly');
    expect(monthAction(oct, months, today, closer)).toBe('lock');
    expect(monthAction(nov, months, today, owner)).toBe('earlier');
    expect(monthAction(nov, [locked(oct), nov, dec], '2026-11-30', owner)).toBe('unfinished');
    expect(monthAction(nov, [locked(oct), nov, dec], '2026-12-01', owner)).toBe('lock');
    expect(monthAction(dec, months, today, owner)).toBe('unfinished');
  });
  it('only the owner with close rights can reopen the latest lock', () => {
    const rows = [locked(oct), locked(nov), dec];
    expect(monthAction(locked(oct), rows, today, owner)).toBe('later');
    expect(monthAction(locked(nov), rows, today, owner)).toBe('unlock');
    expect(monthAction(locked(nov), rows, today, closer)).toBe('ownerOnly');
    expect(monthAction(locked(nov), rows, today, { owner: true, close: false })).toBe('ownerOnly');
    expect(monthAction({ ...locked(nov), yearStatus: 'closed' }, rows, today, owner)).toBe('yearClosed');
    expect(monthAction({ ...locked(nov), vatDeclared: true }, rows, today, owner)).toBe('declared');
  });
});
