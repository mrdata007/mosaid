// View state lives in the query string (plan W6), so a link, a reload or the back button restores it:
//   view=list  f=filter1,filter2  g=group1,group2  q=field:text (repeatable)  sort=field | -field  page=2
// Values are plain strings here; each view definition (W7) keeps only the ones its op accepts.

export interface ViewState {
  view: string | null;
  /** null = never chosen in this URL: the view applies its default filters. [] = the person removed them all. */
  filters: string[] | null;
  groupBy: string[];
  search: { field: string; text: string }[];
  sort: { field: string; dir: 'asc' | 'desc' } | null;
  /** 1-based. */
  page: number;
}

export const EMPTY_VIEW_STATE: ViewState = { view: null, filters: null, groupBy: [], search: [], sort: null, page: 1 };

const list = (v: string | null): string[] => (v ? v.split(',').filter((x) => x !== '') : []);

export function parseViewState(query: string | URLSearchParams): ViewState {
  const p = typeof query === 'string' ? new URLSearchParams(query) : query;
  const sortRaw = p.get('sort');
  const page = Number(p.get('page'));
  return {
    view: p.get('view') || null,
    filters: p.has('f') ? list(p.get('f')) : null,
    groupBy: list(p.get('g')),
    search: p
      .getAll('q')
      .map((q) => {
        const i = q.indexOf(':');
        return i > 0 ? { field: q.slice(0, i), text: q.slice(i + 1) } : null;
      })
      .filter((x): x is { field: string; text: string } => x !== null && x.text.trim() !== ''),
    sort: sortRaw ? (sortRaw.startsWith('-') ? { field: sortRaw.slice(1), dir: 'desc' } : { field: sortRaw, dir: 'asc' }) : null,
    page: Number.isInteger(page) && page >= 1 ? page : 1,
  };
}

/** Query string without the leading "?"; defaults are left out so links stay short. */
export function serializeViewState(s: ViewState): string {
  const p = new URLSearchParams();
  if (s.view) p.set('view', s.view);
  if (s.filters !== null) p.set('f', s.filters.join(','));
  if (s.groupBy.length) p.set('g', s.groupBy.join(','));
  for (const q of s.search) p.append('q', `${q.field}:${q.text}`);
  if (s.sort) p.set('sort', s.sort.dir === 'desc' ? `-${s.sort.field}` : s.sort.field);
  if (s.page > 1) p.set('page', String(s.page));
  return p.toString();
}
