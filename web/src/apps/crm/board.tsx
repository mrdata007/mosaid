// CR-01 Mon pipeline: the shared drag board (views/kanban/DragBoard, built for the CRM and the tenders). Columns =
// crm_stages.list; each column its own opportunities.list (groupBy stage, groupKey = the stage, position order) under
// the search of the action (same filters, search text: the URL). Heads: the count, the expected revenue and the
// activity bar from opportunities.aggregate byStage (red overdue / orange today / green planned; the sums are the
// server's). A drop sends opportunities.set_stage { opportunityId, stageId, afterId }, then reads again the columns it
// touched and the heads: positions are the server's, never computed here; a refusal (e.g. a lost card:
// invalid_transition) puts the card back and says why. Quick create at the top of a column (name, contact / company,
// expected revenue) -> opportunities.create with one clientEventId per box (events.ts). Read-only without crm.manage.
// The column gear and "+ Étape" (crm_stages.save) only with crm.configure.
import { crmStagesList, opportunitiesAggregate, opportunitiesCreate, opportunitiesList, opportunitiesSetStage } from '@erp/contract';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { opKey, useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { activityTypeLabel } from '../../views/chatter/activity-type-label';
import { parseMoney } from '../../views/form/parse';
import { GearIcon, PlusIcon } from '../../views/icons';
import { QuickTitle } from '../../views/kanban/QuickTitle';
import { DragBoard, type BoardColumn, type Move } from '../../views/kanban/DragBoard';
import { defineKanban } from '../../views/kanban/types';
import { ActivityClock } from '../../views/list/ActivityClock';
import { formatDateValue } from '../../views/list/widgets';
import { toListQuery, toggleFilter } from '../../views/search/model';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { ViewControlPanel } from '../../views/ViewControlPanel';
import { grants } from '../permissions';
import '../../views/bureau/bureau.css';
import { StageDialog } from './config';
import { withCrmEvent } from './events';
import { stageLabel, activityBar, BASE, ck, columnInput } from './logic';
import { OPP_SEARCH, PIPELINE_LIST, type OppRow } from './opportunities';
import { Avatar, Refusal, Stars, TagChips } from './ui';
import { useMediaQuery } from '../../styles/useMediaQuery';

function OppCard({ o }: { o: OppRow }) {
  const label = useLabel();
  const who = o.partnerName || o.customerName || o.contactName;
  return (
    <article className="o-crm-card" aria-label={o.name} data-state={o.state}>
      {o.state === 'won' && (
        <span className="o-crm-card__ribbon" data-tone="success">
          {label(ck('ribbon.won'))}
        </span>
      )}
      {o.state === 'lost' && (
        <span className="o-crm-card__ribbon" data-tone="danger">
          {label(ck('state.lost'))}
        </span>
      )}
      <Link className="o-crm-card__title" to={`${BASE}/${o.id}`} title={o.name}>
        <bdi>{o.name}</bdi>
      </Link>
      {who && <bdi className="o-crm-card__muted">{who}</bdi>}
      {o.expectedRevenueCentimes > 0 && (
        <span className="o-crm-card__amount">
          <Money centimes={o.expectedRevenueCentimes} />
        </span>
      )}
      <TagChips ids={o.tagIds} />
      {o.nextActivity && (
        <div className="o-crm-card__next" data-state={o.activityState}>
          <bdi>{o.nextActivity.summary || activityTypeLabel(o.nextActivity.typeName)}</bdi>
          <bdi dir="ltr"><time dateTime={o.nextActivity.dueDate}>{formatDateValue(o.nextActivity.dueDate)}</time></bdi>
        </div>
      )}
      <div className="o-crm-card__bottom">
        <Stars value={o.priority} />
        <ActivityClock state={o.activityState} />
        {o.nextActivity && o.activityState !== 'none' && <span>{label(`views:activityView.due.${o.activityState}`)}</span>}
        <span className="o-crm-card__end">{o.salespersonName && <Avatar name={o.salespersonName} />}</span>
      </div>
    </article>
  );
}

function QuickCreate({ stageId, onDone, onClose }: { stageId: string; onDone: (stageId: string) => Promise<void>; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [revenue, setRevenue] = useState('');
  const [bad, setBad] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // one event per box: kept on a network failure, renewed after a success (events.ts)
  const [eventKey, setEventKey] = useState(() => `crm.quick:${crypto.randomUUID()}`);
  const add = async () => {
    if (!name.trim() || busy) return;
    const cents = revenue.trim() ? parseMoney(revenue) : 0;
    if (cents === null) {
      setBad(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await withCrmEvent(eventKey, (clientEventId) => client.callOp(opportunitiesCreate, { clientEventId, stageId, name: name.trim(), partnerName: contact.trim(), expectedRevenueCentimes: cents }));
      setEventKey(`crm.quick:${crypto.randomUUID()}`);
      setName('');
      setContact('');
      setRevenue('');
      await onDone(stageId);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="o-crm-quick"
      aria-label={label(ck('board.quickCreate'))}
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <QuickTitle label={label(ck('fields.name'))} placeholder={label(ck('board.namePlaceholder'))} value={name} onChange={setName} />
      <label className="o-crm-quick__label">
        {label(ck('fields.partnerName'))}
        <input className="o-field__input" placeholder={label(ck('board.contactPlaceholder'))} value={contact} onChange={(e) => setContact(e.target.value)} />
      </label>
      <label className="o-crm-quick__label">
        {label(ck('fields.revenue'))}
        <input className="o-field__input" inputMode="decimal" placeholder={label(ck('board.revenuePlaceholder'))} aria-invalid={bad || undefined} value={revenue} onChange={(e) => (setRevenue(e.target.value), setBad(false))} />
      </label>
      {bad && (
        <p className="o-field__error" role="alert">
          {label('views:form.invalidAmount')}
        </p>
      )}
      <div className="o-crm-quick__buttons">
        <button type="submit" className="o-btn o-btn--primary" disabled={busy}>
          {label(ck('board.add'))}
        </button>
        <button type="button" className="o-btn o-btn--secondary" onClick={onClose}>
          {label('views:dialog.cancel')}
        </button>
      </div>
      <Refusal error={error} />
    </form>
  );
}

/** The column head's activity bar: the server's counts as widths (red / orange / green), the rest grey. */
function ActivityBar({ s }: { s: { count: number; overdue: number; today: number; planned: number } }) {
  const w = activityBar(s);
  const text = i18n.t('board.activityBar', { ns: 'crm', overdue: s.overdue, today: s.today, planned: s.planned });
  return (
    <span className="o-crm-bar" role="img" aria-label={text} title={text}>
      <span className="o-crm-bar__part" data-tone="overdue" style={{ inlineSize: `${w.overdue}%` }} />
      <span className="o-crm-bar__part" data-tone="today" style={{ inlineSize: `${w.today}%` }} />
      <span className="o-crm-bar__part" data-tone="planned" style={{ inlineSize: `${w.planned}%` }} />
    </span>
  );
}

const shortcuts = OPP_SEARCH.filters.filter(({ id }) => id === 'my_activities' || id === 'overdue');

export function PipelineBoard() {
  const label = useLabel();
  const a = useAction();
  const navigate = useNavigate();
  const granted = usePermissions();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [moving, setMoving] = useState(false);
  const [quick, setQuick] = useState<string | null>(null);
  // the stage dialog of a column's gear, or 'new' ("+ Étape"); crm.configure only
  const [stageEdit, setStageEdit] = useState<{ id: string; name: string; folded: boolean; isWon: boolean } | 'new' | null>(null);
  const [refusal, setRefusal] = useState<unknown>(null);
  const base = toListQuery(OPP_SEARCH, a.state, { sortFields: PIPELINE_LIST.sortFields, defaultSort: PIPELINE_LIST.defaultSort, pageSize: 80 });
  const stages = useOp(crmStagesList, {});
  const aggInput = { filters: base.filters as never, search: (base.search ?? null) as never, tagId: null };
  const agg = useOp(opportunitiesAggregate, aggInput);
  const columns = useQueries({
    queries: (stages.data ?? []).map((s) => ({ queryKey: opKey(opportunitiesList, columnInput(base, s.id)), queryFn: () => client.callOp(opportunitiesList, columnInput(base, s.id)) })),
  });
  const canWrite = grants(granted, ['crm.manage']);
  const canConfigure = grants(granted, ['crm.configure']);
  const reread = async (stageIds: string[]) => {
    await Promise.all([...new Set(stageIds)].map((sid) => queryClient.invalidateQueries({ queryKey: opKey(opportunitiesList, columnInput(base, sid)) })));
    await queryClient.invalidateQueries({ queryKey: [opportunitiesAggregate.name] });
  };
  const move = async (m: Move): Promise<boolean> => {
    setRefusal(null);
    try {
      await client.callOp(opportunitiesSetStage, { opportunityId: m.itemId, stageId: m.toColumn, afterId: m.afterItemId });
      await reread([m.fromColumn, m.toColumn]);
      return true;
    } catch (e) {
      setRefusal(e);
      toast.warning(label(ck('board.moveRefused')));
      await reread([m.fromColumn, m.toColumn]);
      return false;
    }
  };

  const pending = columns.some((c) => c.isPending);
  const empty = !!stages.data?.length && columns.every((c) => c.isSuccess && c.data.rows.length === 0);
  const showEmpty = empty && agg.isSuccess && quick === null;
  const filtered = base.search || base.filters.some((id) => id !== 'mine');
  const offerCreate = showEmpty && canWrite && !filtered;
  const phone = useMediaQuery('(width < 48em)');
  // a computer keeps « Nouveau » at the top even on an empty board (drawn outlined); a phone has the box's button only
  const showNew = canWrite && !!stages.data?.length && !pending && quick === null && !(empty && agg.isPending) && !(phone && offerCreate);

  let body;
  if (stages.isPending) body = <Loading rows={4} />;
  else if (stages.isError) body = <ErrorState error={stages.error} onRetry={() => void stages.refetch()} />;
  else if (stages.data.length === 0) {
    body = (
      <Empty
        title={label(ck('stages.emptyTitle'))}
        help={label(ck(canConfigure ? 'board.noStage' : 'board.awaitStage'))}
        action={canConfigure ? { label: label(ck('board.newStage')), onClick: () => setStageEdit('new') } : undefined}
      />
    );
  } else {
    const failed = columns.find((c) => c.isError);
    const cols: BoardColumn<OppRow>[] = stages.data.map((s, i) => {
      const sum = agg.isSuccess ? agg.data.byStage.find((x) => x.stageId === s.id) : undefined;
      const title = stageLabel(s.name);
      return {
        id: s.id,
        folded: s.folded,
        emptyState: empty || columns[i]?.isError || quick === s.id ? null : undefined,
        items: (columns[i]?.data?.rows ?? []) as OppRow[],
        head: (
          <header className="o-crm-col__head">
            <div className="o-crm-col__line">
              <span className="o-crm-col__title" title={title}><bdi>{title}</bdi></span>
              {canConfigure && (
                <button type="button" className="o-crm-col__btn" aria-label={i18n.t('board.stageSettings', { ns: 'crm', stage: stageLabel(s.name) })} title={label(ck('stages.edit'))} onClick={() => setStageEdit(s)}>
                  <GearIcon />
                </button>
              )}
              {canWrite && (
                <button type="button" className="o-crm-col__btn" aria-label={i18n.t('board.quickIn', { ns: 'crm', stage: stageLabel(s.name) })} title={label(ck('board.quickCreate'))} onClick={() => setQuick(s.id)}>
                  <PlusIcon />
                </button>
              )}
            </div>
            {agg.isSuccess && (
              <div className="o-crm-col__line">
                <span className="o-crm-col__count" data-zero={!sum?.count || undefined}>{sum?.count ?? 0}</span>
                <span className="o-crm-col__sum">{sum && sum.expectedRevenueCentimes > 0 && <Money centimes={sum.expectedRevenueCentimes} />}</span>
                {sum && <ActivityBar s={sum} />}
              </div>
            )}
          </header>
        ),
        top: quick === s.id ? <QuickCreate stageId={s.id} onDone={(sid) => reread([sid])} onClose={() => setQuick(null)} /> : undefined,
      };
    });
    body = (
      <>
        <div className="o-crm-tools">
          {shortcuts.map((f) => (
            <button
              key={f.id}
              type="button"
              className="o-btn o-btn--secondary"
              aria-pressed={base.filters.includes(f.id)}
              onClick={() => a.setState({ ...a.state, ...toggleFilter(OPP_SEARCH, a.state, f.id), page: 1 })}
            >
              {label(f.labelKey)}
            </button>
          ))}
          {canWrite && !empty && !pending && (
            <p className="o-crm-hint">
              <span>{label(ck('board.dragHint'))}</span>
              <span className="o-crm-hint__touch">{label(ck('board.holdHint'))}</span>
            </p>
          )}
          {canConfigure && (
            <button type="button" className="o-btn o-btn--secondary o-crm-newstage" onClick={() => setStageEdit('new')}>
              {label(ck('board.newStage'))}
            </button>
          )}
        </div>
        {(failed || agg.isError) && (
          <ErrorState error={failed?.error ?? agg.error} onRetry={() => {
            columns.forEach((c) => { if (c.isError) void c.refetch(); });
            if (agg.isError) void agg.refetch();
          }} />
        )}
        <Refusal error={refusal} />
        {showEmpty && (
          <Empty
            title={label(ck(offerCreate ? 'board.emptyTitle' : 'board.nothingVisible'))}
            help={label(ck(offerCreate ? 'board.emptyHelp' : 'board.checkFilters'))}
            action={offerCreate ? { label: label(ck('board.quickCreate')), onClick: () => void navigate(`${BASE}/new`) } : undefined}
          />
        )}
        {pending ? <Loading rows={4} /> : (
          <DragBoard
            columns={cols}
            idOf={(o) => o.id}
            card={(o) => <>
              <OppCard o={o} />
              {canWrite && <select className="o-field__input o-stage-jump" value="" disabled={moving}
                aria-label={`${label(ck('moveToStage'))} · ${o.name}`}
                onKeyDown={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}
                onChange={e => {
                  setMoving(true);
                  void move({ itemId: o.id, fromColumn: o.stageId, toColumn: e.target.value, afterItemId: null }).finally(() => setMoving(false));
                }}>
                <option value="" disabled>{label(ck('moveToStage'))}</option>
                {stages.data.filter(s => s.id !== o.stageId).map(s => <option key={s.id} value={s.id}>{stageLabel(s.name)}</option>)}
              </select>}
            </>}
            columnLabel={(id) => stageLabel(stages.data.find((s) => s.id === id)?.name ?? '')}
            canDrag={canWrite && !moving}
            touchHold
            onMove={move}
          />
        )}
      </>
    );
  }
  return (
    <div className="o-view" data-bureau="pipeline">
      <ViewControlPanel search={OPP_SEARCH} prefsKey={PIPELINE_LIST.key} showNew={showNew} newPath={`${BASE}/new`} />
      <div className="o-content o-crm-board-content" data-empty={empty || undefined}>{body}</div>
      {stageEdit && <StageDialog stage={stageEdit === 'new' ? null : stageEdit} onClose={() => setStageEdit(null)} />}
    </div>
  );
}

/** CR-01: the drag board instead of the generic cards (the kanban view draws `board`). */
export const PIPELINE_KANBAN = defineKanban({
  list: PIPELINE_LIST,
  title: (r) => r.name,
  amount: (r) => r.expectedRevenueCentimes,
  subtitle: (r) => r.partnerName || r.contactName,
  board: PipelineBoard,
});
