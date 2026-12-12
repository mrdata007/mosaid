import type { ledgerPeriods, OpOutput } from '@erp/contract';

export type Period = OpOutput<typeof ledgerPeriods>[number];
export type TimeSlot = Pick<Period, 'startDate' | 'endDate' | 'entries' | 'status' | 'yearStatus' | 'vatDeclared' | 'history'>;
export type MonthRights = { owner: boolean; close: boolean };

/** A quiet company may have no fiscal year yet. The lock operation creates the missing periods itself. */
export function calendar(periods: Period[], start: string, today: string): TimeSlot[] {
  const known = new Map(periods.map((p) => [p.startDate, p]));
  const result: TimeSlot[] = [];
  if (!start || start > today) return result;
  const d = new Date(start.slice(0, 7) + '-01T00:00:00Z');
  while (Number.isFinite(d.valueOf()) && d.toISOString().slice(0, 10) <= today) {
    const first = d.toISOString().slice(0, 10);
    d.setUTCMonth(d.getUTCMonth() + 1);
    const end = new Date(d.getTime() - 86400000).toISOString().slice(0, 10);
    result.push(known.get(first) ?? { startDate: first, endDate: end, entries: 0, status: 'open', yearStatus: 'open' });
  }
  return result;
}

export function monthAction(p: TimeSlot, periods: TimeSlot[], today: string, rights: MonthRights) {
  if (p.yearStatus === 'closed') return 'yearClosed';
  if (p.status === 'locked') {
    if (p.vatDeclared) return 'declared';
    if (!rights.owner || !rights.close) return 'ownerOnly';
    if (periods.some((x) => x.startDate > p.startDate && x.status === 'locked')) return 'later';
    return 'unlock';
  }
  if (!rights.close) return 'readOnly';
  if (p.endDate >= today) return 'unfinished';
  if (periods.some((x) => x.startDate < p.startDate && x.status === 'open')) return 'earlier';
  return 'lock';
}

export function monthInput(start: string) {
  return { year: Number(start.slice(0, 4)), month: Number(start.slice(5, 7)) };
}
