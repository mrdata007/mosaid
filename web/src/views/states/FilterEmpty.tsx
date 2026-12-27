// G3 (UI review 2026-11-30): one empty-state style for the lists. It says WHY the list is empty and gives ONE next step:
// a button when the person may act, else one plain line. When a filter (often the screen's DEFAULT one, like
// "À faire") hides the rows, the screen names it and "Tout afficher" clears it in one tap.
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { grants, type PermissionNeeds } from '../../apps/permissions';
import type { LabelKey } from '../../apps/registry';
import { activeFilters, type SearchDef, type SearchState } from '../search/model';
import type { EmptyProps } from './nothing-yet';
import { Empty } from './states';

/** The names of the active filters, then each searched text in quotes. */
export function activeFilterNames(search: SearchDef, state: SearchState, label: (k: LabelKey) => string, quote: (text: string) => string): string[] {
  const names = activeFilters(search, state).map((id) => {
    const f = search.filters.find((x) => x.id === id.split(':')[0]);
    return f ? label(f.labelKey) : id;
  });
  return [...names, ...state.search.map((s) => quote(s.text))];
}

/** "Filtre actif : …" + what it hides + "Tout afficher". */
export function FilterEmpty({ names, help, onShowAll }: { names: string[]; help?: string; onShowAll: () => void }) {
  const { t } = useTranslation('views');
  return (
    <div className="o-list-empty" data-filter-active="">
      <Empty title={t('list.filterActive', { names: names.join(', ') })} help={help ?? t('list.filterActiveHelp')} />
      <button type="button" className="o-btn o-btn--secondary" onClick={onShowAll}>
        {t('list.showAll')}
      </button>
    </div>
  );
}

/**
 * The `empty` of a list that has a default filter: the filter named + "Tout afficher" when one is on, else the
 * ListView sentence (a "Nouveau" next step when the person may create, a plain line when not).
 */
export function ListEmpty({ nothing, create, createNeeds, filteredHelp, emptyTitle, emptyHelp }: EmptyProps & { createNeeds: PermissionNeeds; filteredHelp?: string; emptyTitle?: string; emptyHelp?: string }) {
  const { t } = useTranslation('views');
  const a = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const mayCreate = grants(granted, createNeeds);
  const name = a.crumbs[0]?.label ?? '';
  const search = a.action.list?.search as SearchDef | undefined;
  const names = search ? activeFilterNames(search, a.state, label, (text) => t('list.searchText', { text })) : [];
  if (names.length > 0 && !nothing) {
    return <FilterEmpty names={names} help={filteredHelp} onShowAll={() => a.setState({ ...a.state, filters: [], search: [], groupBy: [], page: 1 })} />;
  }
  return (
    <div className="o-list-empty">
      <Empty title={emptyTitle ?? t('list.emptyNamed', { name })} help={emptyHelp}
        action={mayCreate && create ? { label: t('new'), onClick: create } : undefined} />
    </div>
  );
}

/** `empty: listEmpty(['x.manage'])` in a list definition. */
export function listEmpty(createNeeds: PermissionNeeds): (props: EmptyProps) => ReactElement {
  const ListEmptyFor = (props: EmptyProps) => <ListEmpty {...props} createNeeds={createNeeds} />;
  return ListEmptyFor;
}
