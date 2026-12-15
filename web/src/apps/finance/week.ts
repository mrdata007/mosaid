import type { WeeklyMoneyKey, WeeklyMoneyRow } from '@erp/contract';
import { formatDateValue } from '../../views/list/widgets';
import { addDays } from '../pointage/logic';
import { COMPTABILITE, grantsAction } from '../registry';

export const DOT = ' · ';

export function weekRange(first: string) {
  return formatDateValue(first) + ' – ' + formatDateValue(addDays(first, 6));
}

// Both dates come from the company calendar. No browser time zone or DST offset.
export function daysUntil(today: string, due: string) {
  return (Date.parse(due) - Date.parse(today)) / 86_400_000;
}

export function recordLink(key: WeeklyMoneyKey, row: WeeklyMoneyRow, grants: ReadonlySet<string>) {
  const action = row.source === 'invoice' ? 'factures'
    : row.source === 'bill' ? 'factures-fournisseurs'
    : row.source === 'issued' ? 'cheques-emis'
    : key === 'incoming' ? 'paiements' : 'paiements-fournisseurs';
  const target = COMPTABILITE.actions[action];
  if (!target || !grantsAction(grants, target)) return null;
  const base = `/a/comptabilite/${action}`;
  return base + (row.source === 'issued' ? '?instrument=' : '/') + encodeURIComponent(row.id);
}
