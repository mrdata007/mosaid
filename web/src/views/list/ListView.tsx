// A list screen from its definition (plan W7): search model <-> URL <-> ListQuery -> the op -> table.
// Every state: loading skeleton, error + retry, empty, rows; selection bar; optional columns per browser.
// The views catalogue first (i18n/index.ts): this engine's chunk loads it.
import '../../i18n/ns/views';
import { meCompany, type OpInput } from '@erp/contract';
import { useMemo, useState, useTransition, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { isStringArray, readPref, writePref } from '../../lib/prefs';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useOpenable } from '../../apps/links';
import { grants } from '../../apps/permissions';
import { visibleMenu, type MenuNode } from '../../apps/registry';
import { useLabel, usePermissions, type ViewProps } from '../../shell/context';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { bureauView, ListSummary } from '../bureau/Bureau';
import { ControlPanel } from '../ControlPanel';
import { ReadOnlyNote, useReadOnly } from '../read-only';
import { Dropdown } from '../Dropdown';
import { CloseIcon, CopyIcon, ExportIcon, GearIcon, MoreIcon, PlusIcon, PrintIcon, TrashIcon } from '../icons';
import { Pager } from '../Pager';
import './phone-header.css';
import { showStubs } from '../replica';
import { activeFilters, toListQuery, type SearchState } from '../search/model';
import { SearchBar } from '../search/SearchBar';
import { openPdf } from '../preview/pdf';
import { Empty, ErrorState, Loading, useToast } from '../states/states';
import { useNothingYet } from '../states/nothing-yet';
import { ViewSwitcher } from '../ViewSwitcher';
import { canImport } from '../import/access';
import { importHref, loadImportRoute } from '../import/route';
import { ExportDialog } from './ExportDialog';
import { groupLabel, useShownGroupBy } from './group-label';
import { ListTable, type ListGroupData } from './ListTable';
import type { ListViewDef, SelectionAction } from './types';

interface Page<Row> {
  rows: Row[];
  total: number;
  groups: ListGroupData[];
  totals: { count: number; htCentimes: number | null; ttcCentimes: number | null; openCentimes?: number | null } | null;
}

/** bills.list counts every status in totals.count. For a partial page ask for the
 * filtered status groups so the count always covers the same records as the amount. */
function ConfirmedCount({ def, query, page }: { def: ListViewDef; query: object; page: Page<{ status: string }> }) {
  const partial = page.total > page.rows.length;
  const groups = useOp(def.op, { ...query, groupBy: 'status', groupKey: null, offset: 0 } as OpInput<typeof def.op>, { enabled: partial });
  if (!partial) return page.rows.filter(r => r.status === 'confirmed').length;
  const result = groups.data as Page<never> | undefined;
  if (!result) return '—';
  return result.groups.find(g => g.key === 'confirmed')?.count ?? 0;
}

/** Rows of one open group: the same query with groupKey (the server filters; nothing is matched here). */
// oxlint-disable-next-line typescript/no-explicit-any -- rows are typed by each definition (defineList)
function GroupRowsLoader({ def, query, groupKey, render }: { def: ListViewDef<any>; query: object; groupKey: string | null; render: (rows: never[]) => ReactNode }) {
  const q = useOp(def.op, { ...query, groupKey: { value: groupKey }, offset: 0 } as OpInput<typeof def.op>);
  const page = q.data as Page<never> | undefined;
  if (q.isPending)
    return (
      <tr>
        <td colSpan={99}>
          <Loading rows={1} />
        </td>
      </tr>
    );
  if (q.isError)
    return (
      <tr>
        <td colSpan={99}>
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        </td>
      </tr>
    );
  return <>{render(page?.rows ?? [])}</>;
}

export function ListView({ action }: ViewProps) {
  const def = action.list;
  if (!def) return null;
  // a stub list (a table the database lacks) exists in the replica build only
  if (def.source?.kind === 'none' && !showStubs()) return <NotBuilt />;
  return <ListScreen def={def} />;
}

function NotBuilt() {
  const { t } = useTranslation('shell');
  const a = useAction();
  return (
    <>
      <div className="o-cp">
        <div className="o-cp__start">
          <Breadcrumbs crumbs={a.crumbs} />
        </div>
      </div>
      <div className="o-content">
        <Empty help={t('notBuilt')} />
      </div>
    </>
  );
}

/** Siblings in the same menu are the next places to work when a list has few records. */
function siblingActions(nodes: MenuNode[], current: string): MenuNode[] {
  if (nodes.some((node) => node.action === current)) return nodes.filter((node) => node.action && node.action !== current);
  return nodes.flatMap((node) => node.children ? siblingActions(node.children, current) : []);
}

function RelatedListActions() {
  const { app, actionId } = useAction();
  const granted = usePermissions();
  const label = useLabel();
  const { t } = useTranslation('views');
  const location = useLocation();
  const siblings = siblingActions(visibleMenu(app, granted), actionId).slice(0, 3);
  if (!siblings.length) return null;
  return (
    <nav className="o-list-related" aria-label={t('list.related', { app: label(app.nameKey) })}>
      <h2>{t('list.related', { app: label(app.nameKey) })}</h2>
      <div>
        {siblings.map((node) => (
          <Link key={node.id} to={`/a/${app.id}/${node.action}`} state={{ from: location.pathname + location.search }}
            aria-label={t('openApp', { ns: 'shell', name: label(node.labelKey) })}>
            {label(node.labelKey)}
          </Link>
        ))}
      </div>
    </nav>
  );
}

const NO_ROWS: Page<never> = { rows: [], total: 0, groups: [], totals: null };

// oxlint-disable-next-line typescript/no-explicit-any -- rows are typed by each definition (defineList)
function ListScreen({ def }: { def: ListViewDef<any> }) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const a = useAction();
  const [openingRecord, startOpeningRecord] = useTransition();
  const extra = def.useInput?.();
  const query = { ...toListQuery(def.search, a.state, def), ...extra };
  const source = def.source;
  // 'local': the op answers the whole set once (one cache entry), the page is cut here; 'none': no op at all
  const noOp = source?.kind === 'none' || source?.kind === 'empty';
  // a 'local' op may still take more input beside the ListQuery (useInput, e.g. M-C-80 Portefeuille: direction / due)
  const q = useOp(def.op, (source ? { ...def.useInput?.() } : query) as OpInput<typeof def.op>, { keepPrevious: true, enabled: !noOp });
  const page = (
    noOp ? NO_ROWS : source?.kind === 'local' ? (q.data === undefined ? undefined : { ...source.page(q.data, query), groups: [], totals: null }) : q.data
  ) as Page<never> | undefined; // rows typed by the definition (defineList)
  const pending = noOp ? false : q.isPending;
  // a live selection action's dialog (e.g. V5 "Créer des factures"), on the ids chosen when it was clicked
  const [acting, setActing] = useState<{ action: SelectionAction; ids: string[]; rows: readonly unknown[] } | null>(null);
  const [creating, setCreating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const queryKey = JSON.stringify(query);

  // selection belongs to one query: a new page / filter starts empty
  const [selection, setSelection] = useState<{ key: string; ids: Set<string> }>({ key: queryKey, ids: new Set() });
  const selected = selection.key === queryKey ? selection.ids : new Set<string>();
  const setSelected = (ids: Set<string>) => setSelection({ key: queryKey, ids });

  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [expandedRowState, setExpandedRowState] = useState<{ key: string; ids: Set<string> }>({ key: queryKey, ids: new Set() });
  const expandedRows = expandedRowState.key === queryKey ? expandedRowState.ids : new Set<string>();
  const toggleRow = (id: string) => {
    const next = new Set(expandedRows);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setExpandedRowState({ key: queryKey, ids: next });
  };
  const granted = usePermissions();
  const openable = useOpenable();
  const readOnly = useReadOnly();
  const navigate = useNavigate();
  const location = useLocation();
  // a column the person may not see (e.g. Coût without costs.view) is not drawn, not even as an optional one
  const packOff = useOp(meCompany, {}, { enabled: Boolean(def.packColumns) }).data?.constructionPack === false;
  const dropped = packOff ? def.packColumns : undefined;
  const allowed = useMemo(() => def.columns.filter((c) => (!c.stub || showStubs()) && !(c.liveOnly && showStubs()) && grants(granted, c.needs ?? []) && !dropped?.includes(c.id)), [def.columns, granted, dropped]);
  const optional = allowed.filter((c) => c.optional);
  const inventoryPrices = def.key === 'ventes.variantes.list' && ['inventaire', 'fabrication'].includes(a.app.id);
  const columnPref = (inventoryPrices ? a.app.id + '.' : '') + def.key;
  const defaultShown = optional.filter((c) => c.optional === 'show' && !(inventoryPrices && c.widget === 'money')).map((c) => c.id);
  const [shownOptional, setShownOptional] = useState<Set<string>>(() => new Set(readPref(`${columnPref}.columns`, defaultShown, isStringArray)));
  // the ones the person chose themselves (not the list's defaults): they are fitted first (ListTable)
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set([...shownOptional].filter((id) => !defaultShown.includes(id))));
  const bureau = bureauView();
  const wide = useMediaQuery('(width >= 75em)');
  const panel = bureau && wide && def.bureauList && def.banner;
  const directory = bureau ? a.action.kanban?.directory : undefined;
  const nothing = useNothingYet(def, a.state, !showStubs() && !q.isPending && !q.isError && page?.total === 0, extra);
  const activeFilterIds = useMemo(() => new Set(activeFilters(def.search, a.state)), [def.search, a.state]);
  const columns = useMemo(
    () => allowed.filter((c) => !c.optional || shownOptional.has(c.id) || (c.showWhenFilter?.some((f) => activeFilterIds.has(f)) ?? false)),
    [allowed, shownOptional, activeFilterIds],
  );

  const setSearch = (s: SearchState) => a.setState({ ...a.state, ...s, page: 1 });
  const rows = page?.rows ?? [];
  const groupBy = query.groupBy;
  const shownGroupBy = useShownGroupBy(groupBy, q);
  const listColumns = useMemo(() => {
    const layout = def.bureauList;
    if (!bureau || !layout || !wide || groupBy) return columns;
    const rank = (id: string) => id === layout.partner ? -1 : id === layout.amount ? 1 : 0;
    return [...columns].sort((a, b) => rank(a.id) - rank(b.id));
  }, [bureau, columns, def.bureauList, groupBy, wide]);
  const GroupRows = useMemo(
    () =>
      groupBy
        ? (props: { groupKey: string | null; render: (rows: never[]) => ReactNode }) => <GroupRowsLoader def={def} query={query} {...props} />
        : null,
    // a new query (filters, sort, group) = new loaders
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [def, queryKey],
  );

  const toggleOptional = (id: string) => {
    const next = new Set(shownOptional);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setShownOptional(next);
    setTicked(new Set(next.has(id) ? [...ticked, id] : [...ticked].filter((other) => other !== id)));
    writePref(`${columnPref}.columns`, [...next]);
  };

  const onSort = (field: string) => {
    const cur = query.sort;
    const dir = cur.field === field && cur.dir === 'asc' ? 'desc' : 'asc';
    a.setState({ ...a.state, sort: { field, dir }, page: 1 });
  };

  const canExport = !source && !!page && !q.isError && !q.isPlaceholderData;
  const exportItem = (close: () => void) => (
    <button type="button" role="menuitem" className="o-menu__item" disabled={!canExport} onClick={() => { close(); setExporting(true); }}>
      <ExportIcon className="o-menu__icon" />{t('actionsMenu.export')}
    </button>
  );
  const hasImport = canImport(granted, def.importTarget);
  const createText = def.createLabel ? label(def.createLabel) : t('new');
  const newLabel = <>{!showStubs() && <PlusIcon className="o-list-create-icon" />}{createText}</>;
  const phone = useMediaQuery('(width < 48em)');
  const formNeeds = typeof a.action.form?.editNeeds === 'function' ? a.action.form.editNeeds(null) : a.action.form?.editNeeds;
  const createNeeds = def.createNeeds ?? formNeeds ?? [];
  const hasCreate = !def.noCreate && (def.createDialog || !def.createStub ? grants(granted, createNeeds) : showStubs());
  // On a read-only phone list the pager already has touch-size controls. Keep the title compact.
  const menuWithPager = phone && canExport && !hasCreate && !hasImport && !groupBy && !!page?.total;
  const actionsMenu = canExport || hasImport ? (
    <Dropdown
      label={hasImport ? t('import.gear') : t('actions')}
      button={phone ? <MoreIcon /> : <GearIcon />}
      buttonClassName="o-cp__gear"
      menuClassName="o-menu"
      align={menuWithPager ? 'end' : 'start'}
    >
      {(close) => <>
        {canExport && exportItem(close)}
        {hasImport && (['new', 'recent'] as const).map((view) => (
          <button key={view} type="button" role="menuitem" className="o-menu__item" disabled={readOnly && view === 'new'} onClick={() => {
            close();
            void loadImportRoute().then(() => navigate(importHref(location.search, view)));
          }}>{t(view === 'new' ? 'import.menu' : 'import.recent')}</button>
        ))}
      </>}
    </Dropdown>
  ) : showStubs() && <button type="button" className="o-cp__gear" aria-disabled="true" aria-label={t('actions')}><GearIcon /></button>;
  const session = useSession();
  const toast = useToast();
  const printOne = () => {
    // a grouped list's rows are not in page.rows: the selection itself names the record
    const [id] = selected;
    if (!def.printPdf || !id) return;
    // the tab opens inside the click (openPdf); the language is the session's, like the form's print
    openPdf(session.transport, def.printPdf, id).catch(() => toast.warning(t('list.printFailed')));
  };
  const selectionBar = selected.size > 0 && (
    <div className="o-selection" role="region" aria-label={t('list.selected', { count: selected.size })}>
      <span className="o-selection__count">
        <span className="o-selection__label">
          <Trans t={t} i18nKey="list.selectedRich" count={selected.size} values={{ count: selected.size }} components={{ n: <strong className="o-selection__n" /> }} />
        </span>
        <button type="button" className="o-selection__clear" aria-label={t('list.clearSelection')} onClick={() => setSelected(new Set())}>
          <CloseIcon />
        </button>
      </span>
      {def.selectionSummary && <strong>{def.selectionSummary(rows.filter(r => selected.has(def.rowId(r))))}</strong>}
      {showStubs() && page && selected.size === rows.length && page.total > rows.length && (
        <button type="button" className="o-btn o-btn--secondary" aria-disabled="true">
          {t('list.selectAllTotal', { total: page.total })}
        </button>
      )}
      {def.selectionActions
        .filter((s) => (!s.stub || showStubs()) && grants(granted, s.needs ?? []))
        .map((s) => (
          <button
            key={s.id}
            type="button"
            className="o-btn o-btn--secondary"
            aria-disabled={s.stub || undefined}
            disabled={readOnly && !s.stub}
            onClick={s.stub || !s.dialog ? undefined : () => {
              const chosen = rows.filter(row => selected.has(def.rowId(row)));
              setActing({ action: s, ids: chosen.map(def.rowId), rows: chosen });
            }}
          >
            {label(s.labelKey)}
          </button>
        ))}
      {def.printPdf && selected.size === 1 && (
        <button type="button" className="o-btn o-btn--secondary" onClick={printOne}>
          <PrintIcon className="o-btn__icon" />
          {t('print')}
        </button>
      )}
      {showStubs() && (
        <>
          {/* V-01-select: icon + label buttons, icons before the first menu group (our own drawings) */}
          {!def.printPdf && <button type="button" className="o-btn o-btn--secondary" aria-disabled="true">
            <PrintIcon className="o-btn__icon" />
            {t('print')}
          </button>}
          <div className="o-actions-menu">
            <Dropdown
              button={
                <>
                  <GearIcon className="o-btn__icon" />
                  {t('actions')}
                </>
              }
              buttonClassName="o-btn o-btn--secondary"
              menuClassName="o-menu"
            >
              {(close) => (
                <>
                  {exportItem(close)}
                  {([
                    ['duplicate', CopyIcon],
                    ['delete', TrashIcon],
                  ] as const).map(([k, Icon]) => (
                    <button key={k} type="button" role="menuitem" aria-disabled="true" className="o-menu__item">
                      <Icon className="o-menu__icon" />
                      {t(`actionsMenu.${k}`)}
                    </button>
                  ))}
                  <hr className="o-menu__sep" />
                  {def.actionMenu.map((m) => (
                    <button key={m.id} type="button" role="menuitem" aria-disabled={m.stub || undefined} className="o-menu__item">
                      {label(m.labelKey)}
                    </button>
                  ))}
                </>
              )}
            </Dropdown>
          </div>
        </>
      )}
    </div>
  );

  const hinted = def.selectionHint && selected.size === 0 && rows.length > 0
    ? def.selectionActions.filter((s) => !s.stub && grants(granted, s.needs ?? []))
    : [];
  const selectionHint = def.selectionHint && hinted.length > 0 && (
    <div className="o-selection-hint">
      {hinted.map((s) => (
        <button key={s.id} type="button" className="o-btn o-btn--secondary" disabled aria-describedby={`${def.key}-hint`}>{label(s.labelKey)}</button>
      ))}
      <p id={`${def.key}-hint`}>{label(def.selectionHint)}</p>
    </div>
  );

  let body;
  if (pending) body = <Loading rows={5} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (source?.kind === 'empty' && def.emptyHelp && !showStubs())
    body = (
      <div className="o-list-empty">
        <Empty title={label(def.emptyHelp.titleKey)} help={def.emptyHelp.bodyKeys.filter((k) => k !== def.emptyHelp!.exampleKey).map(label).join(' ')} />
        {def.emptyHelp.exampleKey && <details><summary>{label('views:exampleDetail')}</summary><p>{label(def.emptyHelp.exampleKey)}</p></details>}
      </div>
    );
  else if (source?.kind === 'empty' && def.emptyHelp)
    body = (
      <div className="o-list__scroll o-list--help">
        {/* N16: on a phone an empty table's header only breaks its words */}
        {!phone && (
          <ListTable
            phoneCards={def.phoneCards === true || !!def.phoneOrder}
            phoneSortMenu={{ ...query.sort, columns: allowed }}
            phoneOrder={def.phoneOrder}
            phoneCompact={def.phoneCompact}
            openRowLabel={def.openRowLabel}
            documentPanel={Boolean(panel)}
            columns={listColumns}
            optional={optional}
            shownOptional={shownOptional}
          ticked={ticked}
            onToggleOptional={toggleOptional}
            rows={[]}
            rowId={def.rowId}
            groups={null}
            GroupRows={null}
            totals={null}
            expanded={expanded}
            onToggleGroup={() => undefined}
            sort={{ field: '', dir: 'desc' }}
            onSort={() => undefined}
            selected={selected}
            onSelect={() => undefined}
            onSelectPage={() => undefined}
            onOpen={() => undefined}
          />
        )}
        <HelpBox help={def.emptyHelp} />
      </div>
    );
  else if (!page || (page.total === 0 && (!def.minRows || !showStubs()))) {
    const filtered = nothing !== 'yes' && (a.state.search.length > 0 || activeFilters(def.search, a.state).length > 0);
    const canCreate = !readOnly && !def.noCreate && !def.createStub && grants(granted, def.createNeeds ?? []);
    const guidance = filtered ? undefined : (directory && canCreate ? a.action.kanban?.emptyHelp : undefined) ?? def.emptyHelp;
    const related = guidance?.link;
    const withButtons = def.emptyActions === true && !filtered;
    const offerCreate = filtered ? hasCreate && !readOnly : canCreate;
    const create = def.createDialog ? () => setCreating(true) : () => void navigate(def.newPath ?? `/a/${a.app.id}/${a.actionId}/new`);
    const newAction = offerCreate ? { label: createText, onClick: create } : undefined;
    const startImport = withButtons && hasImport && !readOnly ? () => void loadImportRoute().then(() => navigate(importHref(location.search, 'new'))) : undefined;
    const noPhoto = def.key === 'employes.photo' && !a.state.search.length && activeFilterIds.size === 1 && activeFilterIds.has('photo_missing');
    body = noPhoto ? <Empty title={t('noPhotoMissing')} action={{ label: t('showAllEmployees'), onClick: () => navigate('/a/employes/employes') }} /> : showStubs() ? <Empty /> : nothing === 'checking' ? <Loading rows={4} /> : def.empty ? <def.empty nothing={nothing === 'yes'} create={canCreate ? create : undefined} /> : (
      <div className="o-list-empty">
        <Empty
          // the list's own words, else one sentence made from its name (UI audit 2026-12-25)
          title={guidance ? label(guidance.titleKey) : filtered ? t('list.noResult') : t('list.emptyNamed', { name: a.crumbs[0]?.label ?? '' })}
          help={guidance ? guidance.bodyKeys.map(label).join(' ') : filtered ? t('list.emptyFiltered') : startImport ? t('list.emptyStartOrImport') : undefined}
          action={filtered
            ? { label: t('list.clearSearch'), onClick: () => setSearch({ filters: [], search: [], groupBy: [] }) }
            : newAction}
          secondary={filtered ? newAction : startImport && { label: t('list.emptyImport'), onClick: startImport }}
        />
        {related && openable(related.to) && (
          <Link className="o-btn o-btn--secondary" to={related.to} state={{ from: location.pathname + location.search }}>
            {label(related.labelKey)}
          </Link>
        )}
      </div>
    );
  }
  else
    body = (
      <div className="o-list__scroll" aria-busy={q.isPlaceholderData || undefined}>
        {def.key === 'ventes.aFacturer.list' && <button type="button" className="o-btn o-btn--secondary" aria-pressed={query.sort.field === 'date' && query.sort.dir === 'asc'} onClick={() => a.setState({ ...a.state, sort: { field: 'date', dir: 'asc' }, page: 1 })}>{t('oldest')}</button>}
        {/* C05 (visual audit 2026-12-18): the active filters' names; with none, the "Toutes" tab already says it (no second "Toutes") */}
        {def.key === 'compta.invoices.list' && !groupBy && page.totals && def.search.filters.some(f => activeFilterIds.has(f.id)) && (
          <p className="o-summary-controls">{def.search.filters.filter(f => activeFilterIds.has(f.id)).map(f => label(f.labelKey)).join(' · ')}</p>
        )}
        {bureau && !groupBy && page.totals && <ListSummary count={def.totalsOnly === 'confirmed' ? <ConfirmedCount def={def} query={query} page={page} /> : page.total} totals={page.totals} allowed={allowed} only={def.totalsOnly} />}
        <ListTable
          phoneCards={def.phoneCards === true || !!def.phoneOrder}
          phoneSortMenu={{ ...query.sort, columns: allowed }}
          phoneOrder={def.phoneOrder}
          phoneCompact={def.phoneCompact}
          openRowLabel={def.openRowLabel}
          documentPanel={Boolean(panel)}
          columns={listColumns}
          optional={optional}
          shownOptional={shownOptional}
          ticked={ticked}
          onToggleOptional={toggleOptional}
          rows={rows}
          rowId={def.rowId}
          groups={groupBy ? page.groups.map((g) => ({ ...g, label: groupLabel(def, shownGroupBy, g) })) : null}
          GroupRows={GroupRows}
          totals={page.totals}
          totalsOnly={def.totalsOnly}
          expanded={expanded}
          onToggleGroup={(k) => {
            const next = new Set(expanded);
            if (next.has(k)) next.delete(k);
            else next.add(k);
            setExpanded(next);
          }}
          // the arrow shows a sort the person chose; the view's default order has none (V-05: Date de la commande)
          sort={a.state.sort && a.state.sort.field === query.sort.field ? query.sort : { field: '', dir: 'desc' }}
          onSort={onSort}
          selected={selected}
          onSelect={(id) => {
            const next = new Set(selected);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            setSelected(next);
          }}
          onSelectPage={() => {
            const ids = rows.map(def.rowId);
            setSelected(ids.every((id) => selected.has(id)) ? new Set() : new Set(ids));
          }}
          onOpen={(id, row) => {
            if (def.rowOpens === false) return;
            // The URL changes before a lazy record replaces its list. Keep the old
            // controls inert during that transition, with Retour still available in the shell.
            if (!def.rowPath) return startOpeningRecord(() => a.openRecord(id, rows.map(def.rowId)));
            const to = openable(def.rowPath(row));
            if (to) void navigate(to, { state: { from: `${location.pathname}${location.search}` } });
          }}
          minRows={showStubs() ? def.minRows : undefined}
          rowExpand={def.rowExpand}
          expandedRows={expandedRows}
          onToggleRow={toggleRow}
        />
      </div>
    );

  // on a computer the gear and Nouveau end the title row (controlpanel.css); phones keep them beside the title
  const trail = !showStubs() && !phone;
  const createButton = readOnly && hasCreate ? (
    <button type="button" className="o-btn o-btn--primary" disabled>
      {newLabel}
    </button>
  ) : def.noCreate ? null : def.createDialog ? (
    grants(granted, def.createNeeds ?? []) && (
      <button type="button" className="o-btn o-btn--primary" onClick={() => setCreating(true)}>
        {newLabel}
      </button>
    )
  ) : !def.createStub ? (
    grants(granted, def.createNeeds ?? []) && (
      <Link className="o-btn o-btn--primary" to={def.newPath ?? `/a/${a.app.id}/${a.actionId}/new`}>
        {newLabel}
      </Link>
    )
  ) : (
    showStubs() && (
      <button type="button" className="o-btn o-btn--primary" aria-disabled="true">
        {newLabel}
      </button>
    )
  );
  const search = <SearchBar searchCaption={location.state?.searchCaption} def={dropped ? { ...def.search, searchFields: def.search.searchFields.filter((f) => !dropped.includes(f.id)) } : def.search} prefsKey={def.key} state={a.state} onChange={setSearch} title={a.crumbs[0]?.label ?? ''} />;
  return (
    <div className="o-list-view" data-std="" data-bureau={bureau ? 'list' : undefined} data-list={def.key}
      inert={openingRecord} aria-hidden={openingRecord || undefined}
      data-panel={panel ? true : undefined} data-documents={bureau && def.bureauList ? true : undefined}>
      <ControlPanel
        start={trail ? <Breadcrumbs crumbs={a.crumbs} /> : (
          <>
            {createButton}
            <Breadcrumbs crumbs={a.crumbs} />
            {!menuWithPager && actionsMenu}
          </>
        )}
        middle={selectionBar || (!panel && search)}
        end={
          <>
            {page && !groupBy && !phone && <Pager page={a.state.page} pageSize={def.pageSize} total={page.total} onPage={(p) => a.setState({ ...a.state, page: p })} />}
            {menuWithPager && actionsMenu}
            <ViewSwitcher views={a.action.views} order={a.action.refViews} active={a.view} onChange={(v) => a.setState({ ...a.state, view: v })} />
          </>
        }
        actions={trail ? <>{actionsMenu}{createButton}</> : undefined}
      />
      {directory && <directory.filters />}
      {def.banner && (panel ? (
        <aside className="o-bureau-filters" aria-label={t('search.filters')}>
          <h2>{t('search.filters')}</h2>
          {!selectionBar && search}
          <def.banner />
        </aside>
      ) : <def.banner />)}
      <div className="o-content">
        {readOnly && (hasCreate || hasImport || def.selectionActions.length > 0) && <ReadOnlyNote />}
        {selectionHint}
        {body}
        {phone && page && !groupBy && !q.isError && (
          <div className="o-mobile-pager"><Pager page={a.state.page} pageSize={def.pageSize} total={page.total} label={a.crumbs[0]?.label ?? ''} onPage={(p) => a.setState({ ...a.state, page: p })} /></div>
        )}
        {!showStubs() && page && !q.isError && !q.isPlaceholderData && !groupBy && page.total <= 6 && <RelatedListActions />}
      </div>
      {exporting && page && <ExportDialog op={def.op.name} query={query} columns={columns.filter(c => !c.stub).map(c =>
        def.key === 'achats.receipts.list' && c.id === 'reference' ? 'reference2' : c.id)}
        total={page.total} onClose={() => setExporting(false)} />}
      {acting?.action.dialog && <acting.action.dialog ids={acting.ids} rows={acting.rows} onClose={() => setActing(null)} />}
      {creating && def.createDialog && <def.createDialog onClose={() => setCreating(false)} />}
    </div>
  );
}

/** The centred help box of a list the database never fills (catalogue V-09: picture, title, paragraphs). */
function HelpBox({ help }: { help: NonNullable<ListViewDef['emptyHelp']> }) {
  const label = useLabel();
  return (
    <div className="o-list-help" role="status">
      <div className="o-list-help__box">
        <p className="o-list-help__title">
          <HelpArt />
          {label(help.titleKey)}
        </p>
        {help.bodyKeys.map((k) => k === help.exampleKey ? (
          <details key={k}><summary>{label('views:exampleDetail')}</summary><p>{label(k)}</p></details>
        ) : (
          <p key={k} className="o-list-help__text">
            {label(k)}
          </p>
        ))}
      </div>
    </div>
  );
}

/** Our own drawing in the place of the reference's smiling document (reason (d)). */
function HelpArt() {
  return (
    <svg className="o-list-help__art" viewBox="0 0 120 100" aria-hidden="true">
      <circle cx="60" cy="56" r="40" className="o-list-help__disc" />
      <rect x="40" y="18" width="40" height="52" rx="4" className="o-list-help__page" />
      <circle cx="53" cy="40" r="2.5" className="o-list-help__ink" />
      <circle cx="67" cy="40" r="2.5" className="o-list-help__ink" />
      <path d="M51 50 q9 8 18 0" className="o-list-help__smile" />
    </svg>
  );
}
