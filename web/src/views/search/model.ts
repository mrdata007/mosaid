// Search model (plan W7): facets <-> URL view state <-> the op's ListQuery. Pure functions.
// The server runs fixed SQL: every value sent is one of the op's enums (W-D4), so anything not in the
// view definition is dropped here before it reaches the request.
import { moroccoDay } from '@erp/contract';
import type { LabelKey } from '../../apps/registry';
import type { ViewState } from '../url-state';

export interface FilterOption {
  id: string;
  label: string;
}

export interface FilterDef {
  id: string;
  labelKey: LabelKey;
  /** Filters of the same group are OR-ed and share one facet; groups are AND-ed (separated in the panel). */
  group: number;
  /** Sub-options (e.g. a date filter's months / quarters / years); the value sent is "id:option". */
  options?: FilterOption[];
  /** One option at a time: choosing one replaces the other (a period filter: the op takes one period). */
  single?: true;
  /** Exclusive group: choosing this filter unticks the other filters of its group (the op takes one value for the group). */
  exclusive?: true;
  /** No op filter behind it: drawn inert in the replica build only, never active. */
  stub?: true;
  /** Permissions the filter needs (me.permissions); without them it is not drawn (e.g. M-C-80 Fournisseurs: supplier_payments.view). */
  needs?: readonly string[];
}

export interface GroupByDef {
  id: string;
  labelKey: LabelKey;
  /** No op dimension behind it: drawn inert in the replica build only, never active. */
  stub?: true;
}

/** A human-readable caption for an exact search supplied by an in-app link. */
export interface SearchCaption {
  field: string;
  value: string;
  name: string;
}

export interface SearchFieldDef {
  id: string;
  labelKey: LabelKey;
  /** For an exact record filter, resolve the chip independently of the value sent to the server. */
  useFacetLabel?: (value: string) => string;
}

export interface SearchDef {
  filters: FilterDef[];
  groupBys: GroupByDef[];
  searchFields: SearchFieldDef[];
  defaultFilters: string[];
  /**
   * Filters always sent but never shown as a facet, unless one of `unless` is chosen (e.g. the reference hides
   * archived records without a facet: 'active' unless 'archived').
   */
  implicitFilters?: { id: string; unless: string[] }[];
  /** How many group-by levels the op accepts (the S1 list ops: 1). Adding one more replaces the last. */
  maxGroupBys: number;
  /** G6: the box grows downward and the facets wrap on a second line (analysis screens), instead of scrolling inside the box. */
  wrapFacets?: boolean;
}

export type SearchState = Pick<ViewState, 'filters' | 'groupBy' | 'search'>;

export type Facet =
  | { kind: 'filter'; group: number; values: string[] }
  | { kind: 'groupBy'; values: string[] }
  | { kind: 'search'; field: string; text: string };

const filterIds = (def: SearchDef) => new Set(def.filters.filter((f) => !f.stub).flatMap((f) => [f.id, ...(f.options ?? []).map((o) => `${f.id}:${o.id}`)]));
const liveGroupBy = (def: SearchDef, id: string) => def.groupBys.some((d) => d.id === id && !d.stub);

/** The filters in force: the URL's, or the view's defaults when the URL never chose. */
export function activeFilters(def: SearchDef, s: SearchState): string[] {
  const known = filterIds(def);
  return (s.filters ?? def.defaultFilters).filter((f) => known.has(f));
}

export function toggleFilter(def: SearchDef, s: SearchState, id: string): SearchState {
  const cur = activeFilters(def, s);
  if (cur.includes(id)) return { ...s, filters: cur.filter((f) => f !== id) };
  const me = def.filters.find((f) => f.id === id);
  if (me?.exclusive) {
    const mates = new Set(def.filters.filter((f) => f.group === me.group).map((f) => f.id));
    return { ...s, filters: [...cur.filter((f) => !mates.has(f)), id] };
  }
  const [base, opt] = id.split(':');
  const single = opt !== undefined && def.filters.some((f) => f.id === base && f.single);
  return { ...s, filters: [...(single ? cur.filter((f) => !f.startsWith(`${base}:`)) : cur), id] };
}

export function toggleGroupBy(def: SearchDef, s: SearchState, id: string): SearchState {
  if (!liveGroupBy(def, id) && !s.groupBy.includes(id)) return s;
  if (s.groupBy.includes(id)) return { ...s, groupBy: s.groupBy.filter((g) => g !== id) };
  const kept = s.groupBy.length >= def.maxGroupBys ? s.groupBy.slice(0, def.maxGroupBys - 1) : s.groupBy;
  return { ...s, groupBy: [...kept, id] };
}

/** One search facet at a time (the op takes one { field, text }); a new one replaces the old. */
export function setSearch(def: SearchDef, s: SearchState, field: string, text: string): SearchState {
  const t = text.trim();
  if (!t || !def.searchFields.some((f) => f.id === field)) return s;
  return { ...s, search: [{ field, text: t }] };
}

export function facets(def: SearchDef, s: SearchState): Facet[] {
  const active = activeFilters(def, s);
  const groups = [...new Set(def.filters.map((f) => f.group))];
  const out: Facet[] = [];
  for (const g of groups) {
    const values = active.filter((id) => def.filters.find((f) => f.id === id.split(':')[0])?.group === g);
    if (values.length) out.push({ kind: 'filter', group: g, values });
  }
  const gb = s.groupBy.filter((g) => liveGroupBy(def, g));
  if (gb.length) out.push({ kind: 'groupBy', values: gb });
  for (const q of s.search) if (def.searchFields.some((f) => f.id === q.field)) out.push({ kind: 'search', field: q.field, text: q.text });
  return out;
}

export function removeFacet(def: SearchDef, s: SearchState, facet: Facet): SearchState {
  if (facet.kind === 'filter') return { ...s, filters: activeFilters(def, s).filter((v) => !facet.values.includes(v)) };
  if (facet.kind === 'groupBy') return { ...s, groupBy: [] };
  return { ...s, search: s.search.filter((q) => q.field !== facet.field || q.text !== facet.text) };
}

/** The last facet goes (Backspace in an empty search box). */
export function removeLastFacet(def: SearchDef, s: SearchState): SearchState {
  const all = facets(def, s);
  const last = all[all.length - 1];
  return last ? removeFacet(def, s, last) : s;
}

export interface ListQueryLike {
  filters: string[];
  groupBy: string | null;
  search: { field: string; text: string } | null;
  sort: { field: string; dir: 'asc' | 'desc' };
  offset: number;
  limit: number;
}

/** The search sent to the op (the list's ListSearch; calendar and aggregates take the same object). */
export function searchOf(def: SearchDef, s: SearchState): { field: string; text: string } | null {
  const q = s.search.find((x) => def.searchFields.some((f) => f.id === x.field));
  return q ? { field: q.field, text: q.text.slice(0, 100) } : null;
}

/** View state -> the op's ListQuery. Only enum values of this view survive. */
/** The filters sent to the op: the chosen ones plus the implicit ones (never a facet; e.g. "À facturer" on V-08). */
export function filtersInForce(def: SearchDef, s: SearchState): string[] {
  const chosen = activeFilters(def, s);
  const implicit = (def.implicitFilters ?? []).filter((f) => !f.unless.some((u) => chosen.includes(u))).map((f) => f.id);
  return [...chosen, ...implicit];
}

export function toListQuery(
  def: SearchDef,
  v: ViewState,
  o: { sortFields: readonly string[]; defaultSort: { field: string; dir: 'asc' | 'desc' }; pageSize: number },
): ListQueryLike {
  const search = searchOf(def, v);
  const sort = v.sort && o.sortFields.includes(v.sort.field) ? v.sort : o.defaultSort;
  const groupBy = v.groupBy.find((g) => liveGroupBy(def, g)) ?? null;
  return {
    filters: filtersInForce(def, v),
    groupBy,
    search,
    sort,
    offset: (v.page - 1) * o.pageSize,
    limit: o.pageSize,
  };
}

/** Month / quarter / year options of a date filter, counted back from `today` in Morocco (as the reference shows them). */
export function dateOptions(today: Date, monthName: (d: Date) => string, quarterLabel: (n: number) => string): FilterOption[] {
  const [y, m] = moroccoDay(today).split('-').map(Number) as [number, number];
  const months: FilterOption[] = [0, 1, 2].map((back) => {
    const d = new Date(Date.UTC(y, m - 1 - back, 1, 12)); // noon: the same month in every time zone
    return {
      id: d.toISOString().slice(0, 7),
      get label() {
        return monthName(d);
      },
    };
  });
  const quarters: FilterOption[] = [4, 3, 2, 1].map((n) => ({
    id: `${y}-q${n}`,
    get label() {
      return quarterLabel(n);
    },
  }));
  const years: FilterOption[] = [0, 1, 2].map((back) => ({ id: String(y - back), label: String(y - back) }));
  return [...months, ...quarters, ...years];
}
