import { expect, it } from 'vitest';
import { sourcePath } from '../ledger/model';
import { filingState, filings, rateLabel } from '../ledger/vat';
import type { Period } from '../ledger/periods';

const today = '2026-12-12';
const months = filings('2026-11-01', 'monthly', [], today);
const november = months[0]!;
const december = months[1]!;

it('starts in the containing quarter, counts from one, and handles leap February', () => {
  const quarters = filings('2025-11-01', 'quarterly', [], '2026-04-08');
  expect(quarters.map((x) => [x.year, x.period, x.start, x.end])).toEqual([
    [2025, 4, '2025-10-01', '2025-12-31'], [2026, 1, '2026-01-01', '2026-03-31'], [2026, 2, '2026-04-01', '2026-06-30'],
  ]);
  expect(filings('2024-02-01', 'monthly', [], '2024-02-29')[0]?.end).toBe('2024-02-29');
  expect(filings('', 'monthly', [], today)).toEqual([]);
});

it('matches the server order, right, last day and immutable return rules', () => {
  expect(filingState(november, months, today, false)).toBe('reader');
  expect(filingState(november, months, '2026-11-30', true)).toBe('ready');
  expect(filingState(december, months, today, true)).toBe('unfinished');
  expect(filingState(december, months, '2026-12-31', true)).toBe('earlier');
  expect(filingState({ ...november, locked: true }, months, today, true)).toBe('locked');
  expect(filingState({ ...november, locked: true, frozen: true }, months, today, false)).toBe('frozen');
});

it('the final month determines the settlement lock and declared status', () => {
  const jan: Period = { startDate: '2026-01-01', endDate: '2026-01-31', periodId: 'j', fiscalYearId: 'y', yearStart: '2026-01-01',
    yearEnd: '2026-12-31', yearStatus: 'open', periodNo: 1, status: 'locked', lockedAt: today, entries: 2, unnumbered: 0 };
  const mar: Period = { ...jan, periodNo: 3, periodId: 'm', startDate: '2026-03-01', endDate: '2026-03-31' };
  const first = (periods: Period[]) => filings(jan.startDate, 'quarterly', periods, today)[0]!;
  expect(first([jan]).locked).toBe(false);
  expect(first([jan, mar]).locked).toBe(true);
  const declared = [{ ...mar, vatDeclared: true }];
  const q1 = { year: 2026, period: 1, kind: 'quarterly' as const, start: jan.startDate, end: mar.endDate };
  expect(filings(jan.startDate, 'quarterly', declared, today, [q1])[0]).toMatchObject({ ...q1, locked: true, frozen: true });
  expect(first(declared).frozen).toBe(false); // Overlap alone cannot identify the filing.
});

it('a stored nil quarter without fiscal months stays frozen and the next monthly period is ready', () => {
  const q1 = { year: 2026, period: 1, kind: 'quarterly' as const, start: '2026-01-01', end: '2026-03-31' };
  const all = filings(q1.start, 'monthly', [], today, [q1]);
  expect(all[0]).toMatchObject({ ...q1, frozen: true });
  expect(all[1]).toMatchObject({ start: '2026-04-01', period: 4, kind: 'monthly', frozen: false });
  expect(filingState(all[1]!, all, today, true)).toBe('ready');
});

it('links the settlement journal to the return and renders basis points with Western digits', () => {
  expect(sourcePath({ sourceType: 'vat_return', sourceId: 'test', entryDate: november.end })).toBe('/a/comptabilite/declaration-tva?asOf=2026-11-30');
  expect([0, 1000, 1400, 1850, 1999, 2000, null].map(rateLabel)).toEqual(['0 %', '10 %', '14 %', '18,5 %', '19,99 %', '20 %', '—']);
});
