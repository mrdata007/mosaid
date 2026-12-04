// When a view's op cannot honour some active search facets (its fixed SQL has no such filter), the view
// says so instead of showing data that looks filtered but is not (a stub never fakes data, W-D4).
import { useTranslation } from 'react-i18next';
import { useLabel } from '../../shell/context';
import { activeFilters, type SearchDef, type SearchState } from '../search/model';

/** Labels of the active filters / searches / group-bys that `supported` does not cover. */
export function unappliedFacets(def: SearchDef, s: SearchState, supported: { filters: readonly string[]; search: boolean; groupBy: boolean }): string[] {
  const out: string[] = [];
  for (const id of activeFilters(def, s)) if (!supported.filters.includes(id)) out.push(`filter:${id}`);
  if (!supported.search) for (const q of s.search) out.push(`search:${q.field}`);
  if (!supported.groupBy) for (const g of s.groupBy) out.push(`groupBy:${g}`);
  return out;
}

export function NotApplied({ def, ids }: { def: SearchDef; ids: string[] }) {
  const { t, i18n } = useTranslation('views');
  const label = useLabel();
  if (ids.length === 0) return null;
  const names = ids.map((x) => {
    const [kind, id] = x.split(':') as [string, string];
    const found = kind === 'filter' ? def.filters.find((f) => f.id === id) : kind === 'search' ? def.searchFields.find((f) => f.id === id) : def.groupBys.find((g) => g.id === id);
    return found ? label(found.labelKey) : id;
  });
  return (
    <p className="o-not-applied" role="note">
      {t('analysis.notApplied', { names: new Intl.ListFormat(i18n.language === 'ar' ? 'ar-MA' : 'fr-MA', { type: 'conjunction' }).format(names) })}
    </p>
  );
}
