// Kanban (plan W13; catalogue G-16, V-01-kanban): the action's list op drawn as cards, 3 columns of
// 400 at 1280. Not grouped: a flat grid with the list's pager. Grouped (Regrouper par): one column per
// group of the server (label and count), each column loading its own cards with groupKey, a "+" that opens
// a new record. Cards open the record. No drag: no op changes a quote's status or customer freely (status
// moves are business actions on the form), so nothing is dragged (W13 report).
// The views catalogue first (i18n/index.ts): this engine's chunk loads it.
import '../../i18n/ns/views';
import type { OpInput } from '@erp/contract';
import { useEffect, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { Shape } from '../../mosaid/Shape';
import { useAction } from '../../shell/ActionPage';
import { grants } from '../../apps/permissions';
import { useLabel, usePermissions, type ViewProps } from '../../shell/context';
import { bureauView } from '../bureau/Bureau';
import { ActivityClock } from '../list/ActivityClock';
import { groupLabel, useShownGroupBy } from '../list/group-label';
import { BuildingIcon, CaretDownIcon, InvoiceIcon, PersonIcon, PictureIcon, SalesIcon, StarIcon } from '../icons';
import { Pager } from '../Pager';
import { ProgressBar } from '../ProgressBar';
import { showStubs } from '../replica';
import { canImport } from '../import/access';
import { importHref, loadImportRoute } from '../import/route';
import { activeFilters, toListQuery } from '../search/model';
import { useNothingYet } from '../states/nothing-yet';
import { Empty, ErrorState, Loading } from '../states/states';
import { ViewControlPanel } from '../ViewControlPanel';
import type { KanbanViewDef } from './types';
import './kanban.css';

// oxlint-disable-next-line typescript/no-explicit-any -- rows are typed by each definition (defineKanban)
type AnyKanban = KanbanViewDef<any>;

interface Page {
  rows: unknown[];
  total: number;
  groups: { key: string | null; label: string | null; htCentimes?: number | null; count: number }[];
}

export function KanbanView({ action }: ViewProps) {
  const def = action.kanban;
  if (!def) return null;
  if (def.board) {
    const Board = def.board;
    return <Board />;
  }
  return <KanbanScreen def={def} />;
}

function Card({ def, row, onOpen: openRecord }: { def: AnyKanban; row: never; onOpen: () => void }) {
  const label = useLabel();
  const navigate = useNavigate();
  const granted = usePermissions();
  const withAction = (card: React.ReactNode) => {
    const Action = def.cardAction;
    return Action && !showStubs() ? <div className="o-kanban__entry">{card}<Action rec={row} /></div> : card;
  };
  const onOpen = def.openPath ? () => void navigate(def.openPath!(row)) : openRecord;
  if (def.directory && !showStubs()) {
    const DirectoryCard = def.directory.card;
    return <DirectoryCard row={row} initials={initialsOf(def.title(row))} onOpen={onOpen} />;
  }
  const amount = def.amount?.(row) ?? null;
  const badge = def.badge?.(row);
  const bar = def.progress?.(row) ?? null;
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpen();
    }
  };
  if (def.image) {
    const src = def.image(row);
    return (
      <article className="o-kanban__card o-kanban__card--image" role="button" tabIndex={0} onClick={onOpen} onKeyDown={keys}>
        {(src || def.imagePlaceholder || showStubs()) && <div className="o-kanban__image">{src ? <Photo src={src} alt={def.title(row)} /> : <PictureIcon className="o-kanban__image-art" />}</div>}
        <div className="o-kanban__details o-kanban__details--image">
          <span className="o-kanban__title o-kanban__title--wrap" title={def.title(row)}>{def.title(row)}</span>
          {amount !== null && grants(granted, def.amountNeeds ?? []) && (
            <span className="o-kanban__price">
              <Money centimes={amount} />
            </span>
          )}
          {(def.lines?.(row) ?? []).map((l, i) => (
            <span key={i} className="o-kanban__muted">
              {l}
            </span>
          ))}
          {badge && (
            <span className="o-badge o-kanban__badge" data-tone={badge.tone} data-s={badge.s}>
              {badge.s && <Shape s={badge.s} />}
              {label(badge.labelKey)}
            </span>
          )}
        </div>
        {showStubs() && (
          <span className="o-kanban__star" aria-disabled="true">
            <StarIcon />
          </span>
        )}
      </article>
    );
  }
  if (def.picture) {
    const sub = def.subtitle(row);
    return withAction(
      <article className="o-kanban__card o-kanban__card--picture" role="button" tabIndex={0} onClick={onOpen} onKeyDown={keys}>
        <div className="o-kanban__picture" aria-hidden="true">
          {def.initials ? <span className="o-kanban__initials">{initialsOf(def.title(row))}</span> : def.picture(row) === 'company' ? <BuildingIcon /> : <PersonIcon />}
        </div>
        <div className="o-kanban__details">
          <span className="o-kanban__title" title={def.title(row)}>{def.title(row)}</span>
          {sub && <span className="o-kanban__subline"><bdi>{sub}</bdi></span>}
          {(def.activity || def.counters) && (
            <div className="o-kanban__line o-kanban__line--end">
              <span className="o-kanban__counters">
                {(def.counters?.(row) ?? []).map((c) => (
                  <span key={c.id} className="o-kanban__counter" title={label(c.labelKey)} aria-label={`${label(c.labelKey)} ${c.count}`}>
                    {c.icon === 'sales' ? <SalesIcon className="o-kanban__counter-icon" /> : <InvoiceIcon className="o-kanban__counter-icon" />}
                    {showStubs() ? c.count : (c.text ?? `${c.count} ${label(c.labelKey)}`)}
                  </span>
                ))}
              </span>
              {def.activity && <ActivityClock written={!showStubs()} state={def.activity(row)} className="o-kanban__activity" />}
            </div>
          )}
        </div>
      </article>
    );
  }
  const card = (
    <article
      className="o-kanban__card"
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <div className="o-kanban__line">
        <span className="o-kanban__title" title={def.title(row)}>{def.title(row)}</span>
        {amount !== null && (
          <span className="o-kanban__amount">
            <Money centimes={amount} />
          </span>
        )}
      </div>
      {bar && (
        <div className="o-kanban__progress">
          <ProgressBar value={bar.bp} max={10000} label={bar.label} />
          <bdi dir="ltr">{bar.text}</bdi>
        </div>
      )}
      <div className="o-kanban__line o-kanban__line--end">
        <span className="o-kanban__sub">
          <span dir="ltr">{def.subtitle(row)}</span>
          {def.activity && <ActivityClock written={!showStubs()} state={def.activity(row)} className="o-kanban__activity" />}
        </span>
        {badge && (
          <span className="o-badge o-kanban__badge" data-tone={badge.tone} data-s={badge.s}>
            {badge.s && <Shape s={badge.s} />}
            {label(badge.labelKey)}
          </span>
        )}
      </div>
    </article>
  );
  return withAction(card);
}

/** "Atelier Bois du Souss" -> "AB"; one word -> its first two letters; nothing usable -> "?". */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const first = (w: string) => Array.from(w.replace(/^[^\p{L}\p{N}]+/u, ''))[0] ?? '';
  const out = words.length >= 2 ? first(words[0]!) + first(words[1]!) : Array.from(words[0] ?? '').filter((c) => /[\p{L}\p{N}]/u.test(c)).slice(0, 2).join('');
  return out === '' ? '?' : out.toLocaleUpperCase();
}

/** A record's photo; a file that cannot be read falls back to the drawn placeholder (no broken image). */
function Photo({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <PictureIcon className="o-kanban__image-art" />;
  return <img className="o-kanban__photo" src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} />;
}

/**
 * The empty state of the cards: the SAME words and buttons as the list of the definition (its emptyHelp / emptyActions
 * / importTarget), or the kanban's own `emptyHelp`; a filtered search says to widen it. A bare "Aucun enregistrement"
 * told a new customer nothing (UI sweep round 2).
 */
function KanbanEmpty({ def, canCreate, nothing }: { def: AnyKanban; canCreate: boolean; nothing: boolean }) {
  const a = useAction();
  const list = def.list;
  const { t } = useTranslation('views');
  const label = useLabel();
  const navigate = useNavigate();
  const location = useLocation();
  const granted = usePermissions();
  if (showStubs()) return <Empty />;
  const filtered = !nothing && (a.state.search.length > 0 || activeFilters(list.search, a.state).length > 0);
  const guidance = filtered || (def.directory && !canCreate) ? undefined : (def.emptyHelp ?? list.emptyHelp);
  const withButtons = list.emptyActions === true && !filtered;
  const startNew = filtered || !canCreate || list.createDialog ? undefined : () => void navigate(list.newPath ?? `/a/${a.app.id}/${a.actionId}/new`);
  const startImport = withButtons && canImport(granted, list.importTarget) ? () => void loadImportRoute().then(() => navigate(importHref(location.search, 'new'))) : undefined;
  const help = guidance ? guidance.bodyKeys.map(label).join(' ') : filtered ? t('list.emptyFiltered') : startImport ? t('list.emptyStartOrImport') : undefined;
  return (
    <div className="o-list-empty">
      <Empty
        title={guidance ? label(guidance.titleKey) : filtered ? t('list.noResult') : t('list.emptyNamed', { name: a.crumbs[0]?.label ?? '' })}
        {...(help ? { help } : {})}
        action={filtered
          ? { label: t('list.clearSearch'), onClick: () => a.setState({ ...a.state, filters: [], search: [], groupBy: [], page: 1 }) }
          : startNew && { label: t('new'), onClick: startNew }}
        secondary={startImport && { label: t('list.emptyImport'), onClick: startImport }}
      />
    </div>
  );
}

function KanbanScreen({ def }: { def: AnyKanban }) {
  const a = useAction();
  const list = def.list;
  const directory = bureauView() ? def.directory : undefined;
  const granted = usePermissions();
  const formNeeds = typeof a.action.form?.editNeeds === 'function' ? a.action.form.editNeeds(null) : a.action.form?.editNeeds;
  const createNeeds = list.createNeeds ?? formNeeds ?? [];
  const canCreate = !list.noCreate && !list.createStub && grants(granted, createNeeds);
  const { t } = useTranslation('views');
  const label = useLabel();
  const forecast = list.key === 'crm.prevision' && !a.state.groupBy.length;
  const [period, setPeriod] = useState('');
  const query = toListQuery(list.search, forecast ? { ...a.state, groupBy: ['close_month'] } : a.state, list);
  // a 'local' list (the op answers the whole small set, e.g. workers.list) is cut in the page, as ListView does
  const local = list.source?.kind === 'local' ? list.source : null;
  const q = useOp(list.op, (local ? {} : query) as OpInput<typeof list.op>, { keepPrevious: true });
  const page = (local ? (q.data === undefined ? undefined : { ...local.page(q.data, query), groups: [] }) : q.data) as Page | undefined;
  const periods = forecast ? page?.groups ?? [] : [];
  const current = periods.find(g => (g.key ?? 'undated') === period);
  const groups = current ? [current] : page?.groups ?? [];
  const horizon = groups.reduce((sum, g) => sum + (g.htCentimes ?? 0), 0);
  const shownGroupBy = useShownGroupBy(query.groupBy, q);
  // some groups come as codes (status, month): the kanban's own words, else those of its list
  const groupName = (g: Page['groups'][number]): string => {
    if (shownGroupBy === 'close_month' && g.key == null) return t('undated');
    const key = shownGroupBy && def.groupLabelKey?.(shownGroupBy, g.key);
    return key ? label(key) : (groupLabel(list, shownGroupBy, g) ?? t('list.noGroup'));
  };
  const open =(rows: unknown[]) => (id: string) => a.openRecord(id, rows.map((r) => list.rowId(r as never)));

  const nothing = useNothingYet(list, a.state, !showStubs() && !q.isPending && !q.isError && page?.total === 0);
  const navigate = useNavigate();

  let body;
  if (q.isPending) body = <Loading rows={4} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (!page || page.total === 0) body = nothing === 'checking' ? <Loading rows={4} /> : list.empty && !showStubs() ? <list.empty nothing={nothing === 'yes'} create={canCreate && !list.createDialog ? () => void navigate(list.newPath ?? `/a/${a.app.id}/${a.actionId}/new`) : undefined} /> : <KanbanEmpty def={def} canCreate={canCreate} nothing={nothing === 'yes'} />;
  else if (query.groupBy)
    body = (
      <div className="o-kanban o-kanban--grouped" aria-busy={q.isPlaceholderData || undefined}>
        {groups.map((g) => (
          <GroupColumn key={g.key ?? ''} def={def} query={query} group={g} name={groupName(g)} canCreate={canCreate} />
        ))}
      </div>
    );
  else
    body = (
      <div className="o-kanban" aria-busy={q.isPlaceholderData || undefined}>
        {page.rows.map((r) => (
          <Card key={list.rowId(r as never)} def={def} row={r as never} onOpen={() => open(page.rows)(list.rowId(r as never))} />
        ))}
      </div>
    );

  return (
    <div className={def.className ? `o-view o-kanban-view ${def.className}` : 'o-view o-kanban-view'}
      data-std={directory ? '' : undefined} data-bureau={directory ? 'list' : undefined}>
      <ViewControlPanel
        search={list.search}
        prefsKey={list.key}
        showNew={canCreate}
        newPath={list.newPath}
        newStub={list.createStub}
        pager={page && !query.groupBy ? <Pager page={a.state.page} pageSize={list.pageSize} total={page.total} onPage={(p) => a.setState({ ...a.state, page: p })} /> : null}
      />
      {periods.length > 0 && <div className="o-summary-controls">
        <label>{t('closePeriod')} <select className="o-field__input" value={current ? period : ''} onChange={e => setPeriod(e.target.value)}>
          <option value="">{t('allPeriods')}</option>
          {periods.map(g => <option key={g.key ?? 'undated'} value={g.key ?? 'undated'}>{t('numberedOption', { label: groupName(g), n: g.count })}</option>)}
        </select></label>
        {groups.every(g => g.htCentimes != null) && Number.isSafeInteger(horizon) && <strong>{t('revenueTotal')} <Money centimes={horizon} /></strong>}
      </div>}
      {list.banner && <list.banner />}
      {directory && <directory.filters />}
      <div className="o-content o-kanban-content">{body}</div>
    </div>
  );
}

/**
 * One column of a grouped kanban: its cards come from the same query with the group's key, one page of the
 * list's size at a time; "Charger plus" asks for the next page of that column (its own offset).
 */
function GroupColumn({ def, query, group, name, canCreate }: { def: AnyKanban; query: object; group: Page['groups'][number]; name: string; canCreate: boolean }) {
  const { t } = useTranslation('views');
  const a = useAction();
  const list = def.list;
  const [pages, setPages] = useState(1);
  const [ids, setIds] = useState<Record<number, string[]>>({});
  // GA-11: a folded column asks nothing until opened
  const [unfolded, setUnfolded] = useState(!def.foldedGroups);
  const offsets = Array.from({ length: pages }, (_, i) => i * list.pageSize);
  const loaded = Object.values(ids).reduce((n, x) => n + x.length, 0);
  const allIds = offsets.flatMap((o) => ids[o] ?? []);
  const lastReady = ids[offsets[offsets.length - 1]!] !== undefined;
  return (
    <section className="o-kanban__column" aria-label={name} data-folded={unfolded ? undefined : 'true'}>
      <header className="o-kanban__column-head">
        {def.foldedGroups ? (
          <button type="button" className="o-kanban__column-toggle" aria-expanded={unfolded} onClick={() => setUnfolded(!unfolded)}>
            <CaretDownIcon className="o-kanban__column-caret" />
            <span className="o-kanban__column-title">{name}</span>
          </button>
        ) : (
          <span className="o-kanban__column-title">{name}</span>
        )}
        <span className="o-kanban__column-count">{group.count}</span>
        {a.action.form && canCreate && (
          <Link className="o-kanban__quick" to={list.newPath ?? `/a/${a.app.id}/${a.actionId}/new`} aria-label={t('new')} title={t('new')}>
            {t('kanban.add')}
          </Link>
        )}
      </header>
      {showStubs() && <div className="o-kanban__progress" aria-hidden="true" />}
      {unfolded && offsets.map((offset) => (
        <ColumnPage
          key={offset}
          def={def}
          query={query}
          group={group}
          offset={offset}
          onRows={(rowIds) => setIds((m) => (m[offset]?.join() === rowIds.join() ? m : { ...m, [offset]: rowIds }))}
          openIds={allIds}
        />
      ))}
      {unfolded && lastReady && group.count > loaded && loaded === pages * list.pageSize && (
        <button type="button" className="o-btn o-btn--secondary o-kanban__load" onClick={() => setPages(pages + 1)}>
          {t('kanban.loadMore')}
        </button>
      )}
    </section>
  );
}

/** One page of a column's cards (offset = this page's start inside the group). */
function ColumnPage({
  def,
  query,
  group,
  offset,
  onRows,
  openIds,
}: {
  def: AnyKanban;
  query: object;
  group: Page['groups'][number];
  offset: number;
  onRows: (ids: string[]) => void;
  openIds: string[];
}) {
  const a = useAction();
  const list = def.list;
  const q = useOp(list.op, { ...query, groupKey: { value: group.key }, offset } as OpInput<typeof list.op>);
  const rows = (q.data as Page | undefined)?.rows;
  const rowIds = rows?.map((r) => list.rowId(r as never));
  useEffect(() => {
    if (rowIds) onRows(rowIds);
  });
  if (q.isPending) return <Loading rows={2} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <>
      {(rows ?? []).map((r) => (
        <Card key={list.rowId(r as never)} def={def} row={r as never} onOpen={() => a.openRecord(list.rowId(r as never), openIds.length > 0 ? openIds : (rowIds ?? []))} />
      ))}
    </>
  );
}
