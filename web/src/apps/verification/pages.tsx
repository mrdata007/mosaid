import '../../i18n/ns/verification';
import '../../i18n/ns/compta';
import '../../i18n/ns/marches';
import '../../i18n/ns/views';
import { checksBulkIds, checksCount, checksPage, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { Shape } from '../../mosaid/Shape';
import { Breadcrumbs, useAction, type Crumb } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Pager } from '../../views/Pager';
import { formatDateValue } from '../../views/list/widgets';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { BulkActions } from './BulkActions';
import { isContact, MAX_SELECTION, type CheckRow, type Selected } from './bulk';
import { QueueFilters, pageInput, pageNumber } from './QueueFilters';
import { AGE_FILTERS, ageDays, checksGetAny, checksWaitingAny, personName, subjectOf, type WaitingRow } from './logic';
import { StatusBadge } from './StatusBadge';
import '../../views/status-tabs.css';
import '../../views/bureau/bureau.css';
import './verification.css';
import MissingRecord from '../../shell/MissingRecord';

const CheckReview = lazy(() => import('./review').then(m => ({ default: m.CheckReview })));

function useCrumbs(checkTitle: string | null): Crumb[] {
  const a = useAction();
  const label = useLabel();
  const [params] = useSearchParams();
  const title = label(a.action.titleKey);
  if (!checkTitle) return [{ label: title }];
  const back = new URLSearchParams(params);
  back.delete('c');
  const q = back.toString();
  return [{ label: title, to: `/a/${a.app.id}/${a.actionId}${q ? `?${q}` : ''}` }, { label: checkTitle }];
}

function ReviewScreen({ checkId, asked, pageLoaded }: { checkId: string; asked?: WaitingRow; pageLoaded: boolean }) {
  const { t } = useTranslation('verification');
  const q = useOp(checksGetAny, { checkId });
  // An external link can open a waiting bill outside the displayed page. Its original lines
  // are only present in the waiting snapshot; ordinary queue navigation already has them.
  const needsSnapshot = pageLoaded && !asked && q.data?.status === 'waiting' && q.data.subjectType === 'supplier_invoice';
  const legacy = useOp(checksWaitingAny, { includePartnerName: true }, { enabled: needsSnapshot });
  const crumbs = useCrumbs(asked?.partnerName ?? (q.data ? t(`subject.${subjectOf(q.data.subjectType)}`) : t('review.back')));
  // the sheet of CheckReview draws the review's own H1 (FW4: one H1 per view); a check that is not found has no sheet,
  // so the header keeps the title
  if (q.isSuccess && !q.data) return <div className="o-form-view o-verif" data-bureau="form"><MissingRecord to={crumbs[0]!.to!} message={t('review.notFound')} /></div>;
  return <div className="o-form-view o-verif" data-bureau="form"><ControlPanel start={<Breadcrumbs crumbs={crumbs} heading={q.isError} />} />
    <div className="o-content"><Suspense fallback={<Loading rows={6} />}><CheckReview key={checkId} checkId={checkId} asked={asked ?? legacy.data?.find(r => r.id === checkId)} /></Suspense></div></div>;
}

/** Stands for the supplier's reference inside the translated "name · ref", so the reference gets its own element. */
const REF_SLOT = '\u0000';

/** "Peintures Sahara · PS-0410" with the reference never broken at its hyphen (visual audit T1, D16: "PS- / 0410"). */
function BillReference({ text, refText }: { text: string; refText: string }) {
  const [before, after = ''] = text.split(REF_SLOT);
  return <>{before}<bdi className="o-verif__ref">{refText}</bdi>{after}</>;
}

function QueueTable({ rows, history, selected, toggle, open, locked }: {
  rows: CheckRow[]; history: boolean; selected: Map<string, Selected>; toggle: (rows: CheckRow[], add: boolean) => void;
  open: (id: string) => void; locked: boolean;
}) {
  const { t } = useTranslation('verification');
  const contactRows = rows.filter(r => isContact(r.subjectType));
  const checked = contactRows.filter(r => selected.has(r.id)).length;
  const unknown = t('deletedUser');
  const cells = history ? ['requestedBy','status','decidedBy','decidedAt'] as const : ['requestedBy','requestedAt','age'] as const;
  return <div className="o-list__scroll o-verif__waiting">
    <table className="o-list o-verif__list"><thead><tr>
      {!history && <th className="o-list__head o-verif__check"><label>
        <input type="checkbox" aria-label={t('bulk.thisPage')} checked={checked > 0 && checked === contactRows.length}
          ref={el => { if (el) el.indeterminate = checked > 0 && checked < contactRows.length; }}
          disabled={!contactRows.length || locked} onChange={e => toggle(contactRows, e.target.checked)} />
        <span className="o-verif__mobile-label">{t('bulk.thisPage')}</span></label></th>}
      {(['type','subject',...cells] as const).map(k => <th key={k} className="o-list__head">{t(`col.${k}`)}</th>)}
    </tr></thead><tbody>{rows.map(row => {
      const type = subjectOf(row.subjectType);
      const name = row.partnerName || row.bill?.supplierName;
      const bulk = isContact(row.subjectType);
      const days = ageDays(row.requestedAt, new Date());
      return <tr key={row.id} className="o-list__row" data-check={row.id} aria-selected={bulk && !history ? selected.has(row.id) : undefined} onClick={() => open(row.id)}>
        {!history && <td className="o-list__cell o-verif__check" onClick={e => e.stopPropagation()}>
          <label title={bulk ? undefined : t('bulk.individual')}>
            <input type="checkbox" aria-label={bulk ? t('bulk.pick', { name: name || t(`subject.${type}`) }) : t('bulk.individual')}
              checked={selected.has(row.id)} disabled={locked || !bulk || (!selected.has(row.id) && selected.size >= MAX_SELECTION)}
              onChange={e => toggle([row], e.target.checked)} /></label>
        </td>}
        <td className="o-list__cell"><button type="button" className="o-verif__open" onClick={e => { e.stopPropagation(); open(row.id); }}>
          <Shape s={type === 'unknown' ? 'warn' : 'info'} />{t(`subject.${type}`)}
        </button>{!history && !bulk && <small className="o-verif__hint">{t('bulk.individual')}</small>}</td>
        <td className="o-list__cell">{row.partnerName && <bdi>{row.partnerName}</bdi>}
          {!row.partnerName && bulk && t('waiting.partnerHidden')}
          {/* BTP-010: the worker, the tender, the contract... (checks.waiting subjectLabel) */}
          {!row.partnerName && !bulk && !row.bill && row.subjectLabel && <bdi>{row.subjectLabel}</bdi>}
          {row.bill && <span className="o-verif__bill"><bdi>{row.bill.supplierName && row.bill.supplierRef ? <BillReference text={t('billReference', { name: row.bill.supplierName, ref: REF_SLOT })} refText={row.bill.supplierRef} /> : row.bill.supplierName || <bdi className="o-verif__ref">{row.bill.supplierRef}</bdi>}</bdi>
            {row.bill.totalCentimes !== null && <Money centimes={row.bill.totalCentimes} />}</span>}</td>
        <td className="o-list__cell"><small className="o-verif__mobile-label">{t('col.requestedBy')} </small><bdi>{personName(row.requestedByName, unknown)}</bdi></td>
        {history ? <>
          <td className="o-list__cell"><StatusBadge status={row.status} />{row.selfApproved && <small className="o-verif__hint">{t('history.self')}</small>}{row.note && <p><bdi>{row.note}</bdi></p>}
            {row.batchSize && <small>{t('history.batch', { n: row.batchSize })}</small>}</td>
          <td className="o-list__cell"><small className="o-verif__mobile-label">{t('col.decidedBy')} </small><bdi>{personName(row.decidedByName, unknown)}</bdi></td>
          <td className="o-list__cell"><time dir="ltr" dateTime={row.decidedAt!}>{formatDateValue(row.decidedAt!)}</time></td>
        </> : <>
          <td className="o-list__cell"><time dir="ltr" dateTime={row.requestedAt}>{formatDateValue(row.requestedAt)}</time></td>
          <td className="o-list__cell"><span className="o-verif__age" data-old={days >= 7 || undefined}>{days >= 7 && <Shape s="warn" />}{days ? t('age.days', { count: days }) : t('age.today')}</span></td>
        </>}
      </tr>;
    })}</tbody></table>
  </div>;
}

function QueuePage({ history }: { history: boolean }) {
  const { t } = useTranslation('verification');
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const input = pageInput(params, history);
  const q = useOp(checksPage, input);
  const api = useApiClient();
  const queries = useQueryClient();
  const crumbs = useCrumbs(null);
  const [selected, setSelected] = useState(new Map<string, Selected>());
  const [selecting, setSelecting] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const selectRequest = useRef(0);
  const open = params.get('c');
  if (open) return <ReviewScreen checkId={open} asked={q.data?.rows.find(r => r.id === open)} pageLoaded={q.isSuccess} />;

  function change(key: string, value: string) {
    const p = new URLSearchParams(params);
    if (value === '' || value === 'all' || (key === 'page' && value === '1')) p.delete(key);
    else p.set(key, value);
    if (key === 'page' || key === 'c') return setParams(p);
    applyFilters(p, key === 'q');
  }
  function applyFilters(p: URLSearchParams, replace = false) {
    p.delete('page');
    selectRequest.current++;
    setSelecting(false);
    setError(false);
    setSelected(new Map());
    setParams(p, { replace });
  }
  function clearFilters() {
    const next = new URLSearchParams(params);
    for (const key of ['q', 'type', 'by', 'age', 'decision', 'decidedBy', 'from', 'to', 'sort']) next.delete(key);
    applyFilters(next);
  }
  function toggle(rows: CheckRow[], add: boolean) {
    setSelected(old => {
      const next = new Map(old);
      for (const r of rows) {
        if (!add) next.delete(r.id);
        else if (isContact(r.subjectType) && !next.has(r.id) && next.size < MAX_SELECTION) {
          next.set(r.id, { checkId: r.id, expectedRev: r.subjectRev, type: r.subjectType, label: r.partnerName ?? undefined });
        }
      }
      return next;
    });
  }
  const allowed = (q.data?.facets.types ?? []).filter(f => isContact(f.type));
  const eligible = Math.min(MAX_SELECTION, allowed.reduce((sum, f) => sum + f.count, 0));
  async function selectAll() {
    const request = ++selectRequest.current;
    setSelecting(true); setError(false);
    const { limit: _limit, offset: _offset, ...filters } = input;
    const labels = new Map(q.data?.rows.map(r => [r.id, r.partnerName]));
    try {
      const next = new Map<string, Selected>();
      for (const { type } of allowed) {
        if (!isContact(type) || next.size >= MAX_SELECTION) continue;
        const items = await api.callOp(checksBulkIds, { ...filters, types: [type] });
        if (request !== selectRequest.current) return;
        for (const i of items.slice(0, MAX_SELECTION - next.size)) next.set(i.checkId, {
          ...i, type, label: labels.get(i.checkId) ?? selected.get(i.checkId)?.label,
        });
      }
      setSelected(next);
    } catch { if (request === selectRequest.current) setError(true); }
    finally { if (request === selectRequest.current) setSelecting(false); }
  }
  function processed(ids: string[]) {
    if (!ids.length) return;
    setSelected(old => { const next = new Map(old); for (const id of ids) next.delete(id); return next; });
    for (const name of [checksPage.name, checksCount.name, checksBulkIds.name, checksGetAny.name, checksWaitingAny.name]) {
      void queries.invalidateQueries({ queryKey: [name] });
    }
  }
  const data: OpOutput<typeof checksPage> | undefined = q.data;
  const hasFilters = Boolean(input.search || input.types || input.requestedBy || input.age || input.decision || input.decidedBy || input.from || input.to);
  const canReset = hasFilters || input.sort === 'asc';
  const p = pageNumber(params);
  const current = (history ? input.decision : input.age) ?? 'all';
  const shortcuts = history
    ? (['all', 'approved', 'rejected'] as const).map(value => ({ value, label: t(`quick.${value}`) }))
    : AGE_FILTERS.map(value => ({ value, label: t(`filters.ages.${value}`) }));
  return <div className="o-list-view o-verif" data-bureau="list"><ControlPanel start={<Breadcrumbs crumbs={crumbs} />}
    end={data && data.total > 0 && <Pager page={p} pageSize={50} total={data.total} onPage={n => change('page', String(n))} />} />
    <div className="o-content o-verif__content">
      <QueueFilters params={params} facets={data?.facets} history={history} change={change} />
      <div className="o-verif__strip">
        <div className="o-status-tabs" role="group" aria-label={t(history ? 'col.status' : 'filters.age')}>
          {shortcuts.map(({ value, label }) => (
            <button key={value} type="button" className="o-status-tabs__chip"
              aria-pressed={value === current} disabled={busy || selecting}
              onClick={() => change(history ? 'decision' : 'age', value)}>{label}</button>
          ))}
        </div>
        <div className="o-verif__actions">
          {canReset && <button type="button" className="o-btn" disabled={busy} onClick={clearFilters}>{t('filters.clear')}</button>}
          {!history && eligible > selected.size && <button type="button" className="o-btn o-btn--secondary"
            disabled={busy || selecting} onClick={() => void selectAll()}>{t('bulk.matching', { n: eligible, total: data?.total ?? 0 })}</button>}
        </div>
      </div>
      {error && <p role="alert">{t('bulk.selectionError')}</p>}
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !data ? <Loading rows={6} /> :
        data.rows.length ? <QueueTable rows={data.rows} history={history} selected={selected} toggle={toggle}
          locked={busy || selecting} open={id => change('c', id)} /> :
        p > 1 ? <button className="o-btn" onClick={() => change('page','1')}>{t('filters.first')}</button> :
        <Empty title={t(hasFilters ? 'waiting.noMatch' : history ? 'history.empty' : 'waiting.empty')} help={hasFilters || history ? undefined : t('waiting.emptyHelp')}
          action={hasFilters ? undefined : { label: t(history ? 'waiting.title' : 'history.title'),
            onClick: () => navigate(history ? '/a/verification/attente' : '/a/verification/historique') }} />}
      {!history && <BulkActions selected={selected} selecting={selecting} onClear={() => setSelected(new Map())} onProcessed={processed} onBusy={setBusy} />}
    </div>
  </div>;
}
/** The list's first read, for the shell's direct-link warm-up (shell/context.tsx). */
export { pageInput };
export function WaitingPage() { return <QueuePage key="waiting" history={false} />; }
export function HistoryPage() { return <QueuePage key="decided" history />; }
