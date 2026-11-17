import { describe, expect, it } from 'vitest';
import { EMPTY_VIEW_STATE, parseViewState, serializeViewState, type ViewState } from '../../url-state';
import {
  activeFilters,
  dateOptions,
  facets,
  removeFacet,
  removeLastFacet,
  setSearch,
  toggleFilter,
  toggleGroupBy,
  toListQuery,
  type SearchDef,
} from '../model';

const DEF: SearchDef = {
  filters: [
    { id: 'mine', labelKey: 'ventes:devis.filters.mine', group: 1 },
    { id: 'draft', labelKey: 'ventes:devis.filters.draft', group: 2 },
    { id: 'sent', labelKey: 'ventes:devis.filters.sent', group: 2 },
    { id: 'created', labelKey: 'ventes:devis.columns.createdAt', group: 3, options: [{ id: '2026-11', label: 'novembre' }] },
  ],
  groupBys: [
    { id: 'customer', labelKey: 'ventes:devis.groupBy.customer' },
    { id: 'status', labelKey: 'ventes:devis.groupBy.status' },
  ],
  searchFields: [
    { id: 'customer', labelKey: 'ventes:devis.search.customer' },
    { id: 'number', labelKey: 'ventes:devis.search.number' },
  ],
  defaultFilters: ['mine'],
  maxGroupBys: 2,
};

const S0: ViewState = EMPTY_VIEW_STATE;
const LIST = { sortFields: ['date', 'number'], defaultSort: { field: 'date', dir: 'desc' as const }, pageSize: 80 };

describe('search model', () => {
  it('defaults apply until the URL chooses', () => {
    expect(activeFilters(DEF, S0)).toEqual(['mine']);
    expect(activeFilters(DEF, { ...S0, filters: [] })).toEqual([]);
  });

  it('toggle adds and removes; unknown ids are dropped', () => {
    const a = toggleFilter(DEF, S0, 'draft');
    expect(a.filters).toEqual(['mine', 'draft']);
    expect(toggleFilter(DEF, a, 'mine').filters).toEqual(['draft']);
    expect(activeFilters(DEF, { ...S0, filters: ['draft', 'hack;drop table'] })).toEqual(['draft']);
  });

  it('one facet per filter group (OR inside), in group order; group-by facet keeps the order chosen', () => {
    let s: ViewState = { ...S0, ...toggleFilter(DEF, S0, 'sent') };
    s = { ...s, ...toggleFilter(DEF, s, 'draft') };
    s = { ...s, ...toggleGroupBy(DEF, s, 'status') };
    s = { ...s, ...toggleGroupBy(DEF, s, 'customer') };
    s = { ...s, ...setSearch(DEF, s, 'customer', '  Atlas ') };
    expect(facets(DEF, s)).toEqual([
      { kind: 'filter', group: 1, values: ['mine'] },
      { kind: 'filter', group: 2, values: ['sent', 'draft'] },
      { kind: 'groupBy', values: ['status', 'customer'] },
      { kind: 'search', field: 'customer', text: 'Atlas' },
    ]);
  });

  it('toggling an active group-by removes it, others keep their order', () => {
    const s = toggleGroupBy(DEF, toggleGroupBy(DEF, S0, 'status'), 'customer');
    expect(toggleGroupBy(DEF, s, 'status').groupBy).toEqual(['customer']);
  });

  it('group-by beyond what the op accepts replaces the last level', () => {
    const one = { ...DEF, maxGroupBys: 1 };
    const s = toggleGroupBy(one, toggleGroupBy(one, S0, 'customer'), 'status');
    expect(s.groupBy).toEqual(['status']);
  });

  it('facet removal: a filter facet clears its whole group; group-by and search facets go', () => {
    const s: ViewState = { ...S0, filters: ['mine', 'draft', 'sent'], groupBy: ['status'], search: [{ field: 'number', text: '12' }] };
    const [f1, f2, g, q] = facets(DEF, s);
    expect(removeFacet(DEF, s, f2!).filters).toEqual(['mine']);
    expect(removeFacet(DEF, s, f1!).filters).toEqual(['draft', 'sent']);
    expect(removeFacet(DEF, s, g!).groupBy).toEqual([]);
    expect(removeFacet(DEF, s, q!).search).toEqual([]);
    expect(removeLastFacet(DEF, s).search).toEqual([]);
  });

  it('removing the default filter is remembered (f= in the URL)', () => {
    const s = removeFacet(DEF, S0, facets(DEF, S0)[0]!);
    const url = serializeViewState({ ...S0, ...s });
    expect(url).toBe('f=');
    expect(activeFilters(DEF, parseViewState(url))).toEqual([]);
  });

  it('a new search replaces the previous one; empty or unknown field is ignored', () => {
    const a = setSearch(DEF, S0, 'customer', 'Atlas');
    expect(setSearch(DEF, a, 'number', '15').search).toEqual([{ field: 'number', text: '15' }]);
    expect(setSearch(DEF, a, 'number', '   ')).toBe(a);
    expect(setSearch(DEF, a, 'salary', 'x')).toBe(a);
  });

  it('URL round trip keeps every facet', () => {
    const s: ViewState = { ...S0, filters: ['draft', 'created:2026-11'], groupBy: ['customer'], search: [{ field: 'customer', text: 'Atlas' }], page: 2 };
    const back = parseViewState(serializeViewState(s));
    expect(facets(DEF, back)).toEqual(facets(DEF, s));
    expect(back.page).toBe(2);
  });

  it('to ListQuery: enums only, one group-by, one search, sort fallback, offset from page', () => {
    const v: ViewState = {
      view: 'list',
      filters: ['draft', 'bogus'],
      groupBy: ['nope', 'status', 'customer'],
      search: [{ field: 'number', text: '12' }],
      sort: { field: 'salary', dir: 'asc' },
      page: 3,
    };
    expect(toListQuery(DEF, v, LIST)).toEqual({
      filters: ['draft'],
      groupBy: 'status',
      search: { field: 'number', text: '12' },
      sort: { field: 'date', dir: 'desc' },
      offset: 160,
      limit: 80,
    });
  });

  it('date options: last three months, four quarters, three years', () => {
    const opts = dateOptions(new Date(2026, 0, 15), (d) => d.toLocaleDateString('fr-FR', { month: 'long' }), (n) => `T${n}`);
    expect(opts.map((o) => o.id)).toEqual(['2026-01', '2025-12', '2025-11', '2026-q4', '2026-q3', '2026-q2', '2026-q1', '2026', '2025', '2024']);
    expect(opts.slice(0, 3).map((o) => o.label)).toEqual(['janvier', 'décembre', 'novembre']);
  });
});
