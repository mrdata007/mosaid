// The control panel shared by the record views other than the list (kanban, calendar, pivot, graph,
// activity; catalogue G-08): Nouveau (when the action has a form and the view shows it), breadcrumb, gear
// (stub), the search bar of the action's list definition (the search is kept when the view changes: it
// lives in the URL), then the pager (when given) and the view switcher.
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Breadcrumbs, useAction } from '../shell/ActionPage';
import { grants } from '../apps/permissions';
import { usePermissions } from '../shell/context';
import { ControlPanel } from './ControlPanel';
import { GearIcon, PlusIcon } from './icons';
import { canImport } from './import/access';
import { ImportGear } from './import/ImportGear';
import { showStubs } from './replica';
import { useMediaQuery } from '../styles/useMediaQuery';
import type { SearchDef, SearchState } from './search/model';
import { SearchBar } from './search/SearchBar';
import { ViewSwitcher } from './ViewSwitcher';

export function ViewControlPanel({ search, prefsKey, showNew, pager, newPath, newStub = false }: { search: SearchDef; prefsKey: string; showNew: boolean; pager?: ReactNode; newPath?: string | undefined; newStub?: boolean }) {
  const { t } = useTranslation('views');
  const a = useAction();
  const granted = usePermissions();
  // Nouveau opens the form, as on the list (when createNeeds is omitted, inherit the form's editNeeds for a new record)
  const formNeeds = typeof a.action.form?.editNeeds === 'function' ? a.action.form.editNeeds(null) : a.action.form?.editNeeds;
  const createNeeds = a.action.list?.createNeeds ?? formNeeds ?? [];
  const list = a.action.list;
  // Audit M6: the views offer the list's own "Nouveau" (its dialog, its address), so it stays put when the view changes
  const Dialog = showStubs() ? undefined : list?.createDialog;
  const [creating, setCreating] = useState(false);
  const canCreate = showNew && !list?.noCreate && grants(granted, createNeeds) && (Dialog !== undefined || (a.action.form !== undefined && (showStubs() || !list?.createStub)));
  const setSearch = (s: SearchState) => a.setState({ ...a.state, ...s, page: 1 });
  const phone = useMediaQuery('(width < 48em)');
  const trail = !showStubs() && !phone;
  const create = (
    <>
      {canCreate && (Dialog ? (
        <button type="button" className="o-btn o-btn--primary" onClick={() => setCreating(true)}>
          <PlusIcon className="o-list-create-icon" />{t('new')}
        </button>
      ) : (
        <Link className="o-btn o-btn--primary" to={newPath ?? list?.newPath ?? `/a/${a.app.id}/${a.actionId}/new`}>
          {!showStubs() && <PlusIcon className="o-list-create-icon" />}{t('new')}
        </Link>
      ))}
      {newStub && showStubs() && (
        <button type="button" className="o-btn o-btn--primary" aria-disabled="true">
          {t('new')}
        </button>
      )}
    </>
  );
  const gear = canImport(granted, a.action.list?.importTarget) ? (
    <ImportGear target={a.action.list?.importTarget} />
  ) : (
    showStubs() && (
      <button type="button" className="o-cp__gear" aria-disabled="true" aria-label={t('actions')}>
        <GearIcon />
      </button>
    )
  );
  return (
    <>
    <ControlPanel
      start={trail ? <Breadcrumbs crumbs={a.crumbs} /> : <>{create}<Breadcrumbs crumbs={a.crumbs} />{gear}</>}
      middle={<SearchBar def={search} prefsKey={prefsKey} state={a.state} onChange={setSearch} title={a.crumbs[0]?.label ?? ''} />}
      end={
        <>
          {pager}
          <ViewSwitcher views={a.action.views} order={a.action.refViews} active={a.view} onChange={(v) => a.setState({ ...a.state, view: v, page: 1 })} />
        </>
      }
      actions={trail ? <>{gear}{create}</> : undefined}
    />
    {creating && Dialog && <Dialog onClose={() => setCreating(false)} />}
    </>
  );
}
