import type { ledgerSettings, ledgerVatHistory, ledgerVatReturn, OpOutput } from '@erp/contract';
import { isolated } from '../../../i18n/format';
import type { Period } from './periods';

export type Frequency = OpOutput<typeof ledgerSettings>['vatPeriod'];
export type Filing = {
  year: number; period: number; kind: Frequency;
  start: string; end: string; frozen: boolean; locked: boolean;
};
export type Figures = OpOutput<typeof ledgerVatReturn>;
export const vatPage = '/a/comptabilite/declaration-tva';
export const vatTotals = ['collected', 'deductible', 'lost', 'withheld', 'credit_used', 'due', 'credit'] as const;
export function filings(booksStart: string, frequency: Frequency, periods: Period[], today: string, history: OpOutput<typeof ledgerVatHistory> = []): Filing[] {
  const locked = (end: string) => periods.some(r => r.endDate === end && r.status === 'locked');
  // The calendar can be missing for older nil returns. Only the return register
  // defines the date range and frequency of an immutable filing.
  const result: Filing[] = history.map(r => ({ ...r, frozen: true, locked: locked(r.end) }));
  const step = frequency === 'quarterly' ? 3 : 1;
  const last = result.at(-1);
  const d = new Date((last?.end ?? booksStart) + 'T00:00:00Z');
  if (last) d.setUTCDate(d.getUTCDate() + 1);
  else d.setUTCMonth(Math.floor(d.getUTCMonth() / step) * step, 1);
  while (Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) <= today) {
    const start = d.toISOString().slice(0, 10);
    const year = d.getUTCFullYear();
    const period = d.getUTCMonth() / step + 1;
    d.setUTCMonth(d.getUTCMonth() + step, 1);
    const end = new Date(d.getTime() - 86400000).toISOString().slice(0, 10);
    // The settlement posts into the final month. A locked earlier month does not prevent a quarterly filing.
    result.push({ year, period, kind: frequency, start, end, frozen: false, locked: locked(end) });
  }
  return result;
}

export function filingState(f: Filing, all: Filing[], today: string, allowed: boolean) {
  if (f.frozen) return 'frozen';
  if (!allowed) return 'reader';
  if (f.end > today) return 'unfinished';
  if (all.some((x) => x.start < f.start && !x.frozen)) return 'earlier';
  if (f.locked) return 'locked';
  return 'ready';
}

export function rateLabel(bp: number | null) {
  if (bp === null) return '—';
  return isolated(`${(bp / 100).toFixed(2).replace(/\.?0+$/, '').replace('.', ',')} %`);
}

export function saveDeductions(f: Filing, csv: string) {
  const blob = new Blob([csv.startsWith('\uFEFF') ? csv : '\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'TVA-' + f.start + '-' + f.end + '.csv';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
