// The input an aggregate view sends (pivot and graph share it): the search's filters as op filters (a mapped
// filter may stand for several), the text search, and the period of the date filter's option (V7: "Date de la
// commande : 365 derniers jours", a month, a quarter or a year). Everything else active in the search is
// listed as "not applied" (a view never shows data that looks filtered but is not).
import { filtersInForce, searchOf, type SearchState } from '../search/model';
import { unappliedFacets } from './NotApplied';
import type { AggregateViewDef } from './types';

export interface Period {
  dateFrom: string;
  dateTo: string;
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const lastDay = (y: number, m: number) => new Date(y, m, 0).getDate(); // m = 1..12

/**
 * One option of a date filter -> its period, both ends kept, in the browser's calendar (the company's day).
 * '365d' = the 365 days before today and today; 'YYYY-MM' a month; 'YYYY-qN' a quarter; 'YYYY' a year.
 */
export function periodOf(option: string, today: Date): Period | null {
  if (option === '365d') {
    const from = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 365);
    return { dateFrom: iso(from), dateTo: iso(today) };
  }
  let m = /^(\d{4})-(\d{2})$/.exec(option);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    if (mo < 1 || mo > 12) return null;
    return { dateFrom: `${m[1]}-${m[2]}-01`, dateTo: `${m[1]}-${m[2]}-${String(lastDay(y, mo)).padStart(2, '0')}` };
  }
  m = /^(\d{4})-q([1-4])$/.exec(option);
  if (m) {
    const y = Number(m[1]);
    const first = (Number(m[2]) - 1) * 3 + 1;
    const last = first + 2;
    return { dateFrom: `${m[1]}-${String(first).padStart(2, '0')}-01`, dateTo: `${m[1]}-${String(last).padStart(2, '0')}-${String(lastDay(y, last)).padStart(2, '0')}` };
  }
  m = /^(\d{4})$/.exec(option);
  if (m) return { dateFrom: `${m[1]}-01-01`, dateTo: `${m[1]}-12-31` };
  return null;
}

export interface AggregateQuery {
  filters: string[];
  search: { field: string; text: string } | null;
  dateFrom: string | null;
  dateTo: string | null;
  /** Facets the op cannot honour ("filter:id", "search:field", "groupBy:id"). */
  unapplied: string[];
}

export function aggregateQuery(def: AggregateViewDef, state: SearchState, today: Date = new Date()): AggregateQuery {
  const active = filtersInForce(def.search, state);
  const filters: string[] = [];
  const applied: string[] = [];
  let period: Period | null = null;
  for (const f of active) {
    const mapped = def.filterMap?.[f];
    if (mapped) {
      filters.push(...mapped);
      applied.push(f);
    } else if (def.opFilters.includes(f)) {
      filters.push(f);
      applied.push(f);
    } else if (def.periodFilter && f.startsWith(`${def.periodFilter}:`) && period === null) {
      // one period per call: the date filter keeps one option at a time (FilterDef.single)
      period = periodOf(f.slice(def.periodFilter.length + 1), today);
      if (period) applied.push(f);
    }
  }
  const unapplied = unappliedFacets(def.search, state, { filters: applied, search: true, groupBy: true }).filter((x) => !(x.startsWith('groupBy:') && def.groupByDimension[x.slice(8)]));
  return { filters: [...new Set(filters)], search: searchOf(def.search, state), dateFrom: period?.dateFrom ?? null, dateTo: period?.dateTo ?? null, unapplied };
}
