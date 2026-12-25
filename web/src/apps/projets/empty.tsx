// G12 / G3 (UI review 2026-11-30): Projet's empty lists and kanbans say WHY they are empty. "Mes tâches" opens with
// "Mes tâches" + "Tâches ouvertes" ticked and "Toutes les tâches" with "Tâches ouvertes": when that hides everything
// the screen names the active filter and clears it in one click; an unfiltered empty screen gives one next step
// (as the CRM and Fabrication empty states do).
import { Link } from 'react-router';
import { i18n } from '../../i18n';
import { useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { activeFilters, type SearchDef, type SearchState } from '../../views/search/model';
import { FilterEmpty } from '../../views/states/FilterEmpty';
import type { EmptyProps } from '../../views/states/nothing-yet';
import { Empty } from '../../views/states/states';
import { grants } from '../permissions';
import type { LabelKey } from '../registry';
import { pk } from './ui';

/** What an empty screen shows the filter as: the names of its active filters, then each searched text in quotes. */
export function activeFilterNames(search: SearchDef, state: SearchState, label: (k: LabelKey) => string): string[] {
  const names = activeFilters(search, state).map((id) => {
    const f = search.filters.find((x) => x.id === id.split(':')[0]);
    return f ? label(f.labelKey) : id;
  });
  return [...names, ...state.search.map((s) => i18n.t('emptyState.searchText', { ns: 'projet', text: s.text }))];
}

function ProjetEmpty({ kind, nothing, create }: EmptyProps & { kind: 'tasks' | 'projects' }) {
  const a = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const search = a.action.list?.search as SearchDef | undefined;
  const names = search ? activeFilterNames(search, a.state, label) : [];
  if (names.length > 0 && !nothing) {
    return (
      <FilterEmpty
        names={names}
        help={label(pk(`emptyState.${kind}Filtered`))}
        onShowAll={() => a.setState({ ...a.state, filters: [], search: [], groupBy: [], page: 1 })}
      />
    );
  }
  const canCreate = grants(granted, kind === 'tasks' ? ['tasks.manage'] : ['projects.manage']);
  return (
    <div className="o-list-empty">
      <Empty title={label(pk(`emptyState.${kind}Title`))} help={label(pk(`emptyState.${kind}${canCreate ? 'Create' : 'Ask'}`))} action={canCreate && create ? { label: label('views:new'), onClick: create } : undefined} />
      {kind === 'tasks' && (
        <Link className="o-btn o-btn--secondary" to="/a/projet/projets">
          {label(pk('emptyState.openProjects'))}
        </Link>
      )}
    </div>
  );
}

/** Mes tâches / Toutes les tâches (list and cards). */
export function TasksEmpty({ nothing, create }: EmptyProps) {
  return <ProjetEmpty kind="tasks" nothing={nothing} create={create} />;
}

/** Projets (list and cards). */
export function ProjectsEmpty({ nothing, create }: EmptyProps) {
  return <ProjetEmpty kind="projects" nothing={nothing} create={create} />;
}
