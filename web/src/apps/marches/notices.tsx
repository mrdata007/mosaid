import { daysFromToday } from '../../lib/calendarDay';
import { PvUpload } from './pv-upload';
import { stripNoticeHtml } from './notice-text';
// Marchés › Appels d'offres › Avis publiés (plan new-apps §6.10: M-MP-05 list + cards, M-MP-06 notice sheet). The
// notices are read from the official portal by the importer (contract ops/notices.ts); this screen only reads them and
// "follows" one (tenders.create_from_notice). Rules:
// - imported text is plain text: React text nodes only, never HTML;
// - times are the server's *Local wall-clock strings (formatted by localText, never converted in the browser); J-n and
//   its colour are the server's (daysLeft / deadlineChip, the shared DeadlineChip);
// - a field the importer could not read (null or in missingFields) says "à vérifier sur le portail";
// - "Suivre cet appel d'offres" keeps one clientEventId per follow attempt while its outcome is unknown (rule of
//   comptabilite/money.tsx through events.ts withTenderEvent); a notice without nature asks for it first; created =
//   false = "Déjà suivi" and that tender opens.
// List and cards come from the shared list / kanban engines (the cards through the kanban `board` hook); the estimate
// range and caution ceiling are kept in a small store beside the search (the view state owns the address).
import { tenderNoticesGet, tenderNoticesList, tenderNoticesStatus, tendersCreateFromNotice, type OpInput, type OpOutput } from '@erp/contract';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, useSyncExternalStore } from 'react';
import { Link, useNavigate } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { opKey, useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { showStubs } from '../../views/replica';
import type { FormDef } from '../../views/form/types';
import { parseMoney } from '../../views/form/parse';
import { defineKanban } from '../../views/kanban/types';
import { codeGroups, groupLabel, useShownGroupBy } from '../../views/list/group-label';
import { defineList, type ColumnDef, type RowOf } from '../../views/list/types';
import { Pager } from '../../views/Pager';
import { toListQuery, type SearchDef } from '../../views/search/model';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { ViewControlPanel } from '../../views/ViewControlPanel';
import type { LabelKey } from '../registry';
import { grants } from '../permissions';
import { CONTENT_EVENT_MS, contentKey, NOTHING_WRITTEN, refusalOf, tenderCode, withTenderEvent } from './events';
import { NEW_TENDER } from './refusals';
import { buyerText, deadlineTone, localText } from './logic';
import { BidPriceCard } from './bid-price';
import { NoticeAiBlock } from './notice-ai';
import { NoticeRecoTab } from './reco';
import { DeadlineChip, mk, mt, Row } from './ui';

export type Notice = OpOutput<typeof tenderNoticesGet>;
type NoticeRow = RowOf<typeof tenderNoticesList>;
type NoticeField = Notice['missingFields'][number];
type Nature = 'travaux' | 'fournitures' | 'services';
const NATURES: readonly Nature[] = ['travaux', 'fournitures', 'services'];
const PROCEDURES = ['aoo', 'aor', 'concours', 'consultation', 'bon_de_commande', 'autre'] as const;
const NO_ID = '00000000-0000-4000-8000-000000000000';
export const NOTICES_BASE = '/a/marches/avis';
export const TENDERS_BASE = '/a/marches/appels-offres';
const nk = (s: string) => mk(`notices.${s}`);

// ---- pure helpers (tested) -----------------------------------------------------------------------------

export { stripNoticeHtml };

/** The value the sheet shows for one field: the text as imported, or null when it must be checked on the portal. */
export function noticeText(n: Notice, field: NoticeField): string | null {
  if (n.missingFields.includes(field)) return null;
  switch (field) {
    case 'procedure':
      return n.procedure === null ? null : mt(`procedure.${n.procedure}`);
    case 'nature':
      return n.nature === null ? null : mt(`nature.${n.nature}`);
    case 'reference':
      return n.reference;
    case 'object':
      return n.object === null ? null : stripNoticeHtml(n.object);
    case 'buyer':
      return buyerText(n);
    case 'place':
      return n.place;
    case 'deadline':
      return n.submissionDeadlineLocal === null ? null : localText(n.submissionDeadlineLocal);
    case 'estimate':
      return n.estimateCentimes === null ? null : '';
    case 'caution':
      return n.cautionCentimes === null ? null : '';
    case 'qualification':
      return n.qualificationText;
    case 'site_visit':
      return n.siteVisitLocal === null ? null : localText(n.siteVisitLocal);
    case 'opening':
      return n.openingLocal === null ? null : localText(n.openingLocal);
  }
}

/** A typed amount -> centimes for the op (null = empty or not understood: not sent). */
export function rangeCentimes(text: string): number | null | 'invalid' {
  if (!text.trim()) return null;
  const c = parseMoney(text);
  return c === null || c > 100_000_000_000_000 ? 'invalid' : c;
}

/** The refusal of tenders.create_from_notice in plain words (marches:notices.errors.* first, then marches:errors.*). */
export function followErrorKey(e: unknown): LabelKey {
  const r = refusalOf(e);
  if (r === 'notice_unreadable' || r === 'deadline_passed') return nk(`errors.${r}`);
  return NEW_TENDER[r] ?? mk(`errors.${tenderCode(e)}`);
}

// ---- estimate range / caution ceiling (beside the search) -----------------------------------------------

export interface NoticeRange {
  estMin: string;
  estMax: string;
  cautMax: string;
}
const EMPTY_RANGE: NoticeRange = { estMin: '', estMax: '', cautMax: '' };
let range: NoticeRange = EMPTY_RANGE;
const listeners = new Set<() => void>();
export function setNoticeRange(next: NoticeRange): void {
  range = next;
  listeners.forEach((l) => l());
}
export function resetNoticeRange(): void {
  setNoticeRange(EMPTY_RANGE);
}
function useNoticeRange(): NoticeRange {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => range,
    () => range,
  );
}
const sent = (t: string) => {
  const c = rangeCentimes(t);
  return c === 'invalid' ? null : c;
};
/** The op input beside the ListQuery (ListViewDef.useInput). */
export function useNoticeInput(): Record<string, unknown> {
  const r = useNoticeRange();
  return { estimateMinCentimes: sent(r.estMin), estimateMaxCentimes: sent(r.estMax), cautionMaxCentimes: sent(r.cautMax) };
}

// ---- search, list ---------------------------------------------------------------------------------------

export const NOTICE_SEARCH: SearchDef = {
  filters: [
    ...PROCEDURES.map((p) => ({ id: p, labelKey: mk(`filterSets.procedure.${p}`), group: 1 })),
    ...NATURES.map((x) => ({ id: x, labelKey: mk(`nature.${x}`), group: 2 })),
    { id: 'due_week', labelKey: nk('filters.dueWeek'), group: 3 },
    { id: 'due_month', labelKey: nk('filters.dueMonth'), group: 4 },
    { id: 'with_caution', labelKey: nk('filters.withCaution'), group: 5 },
    { id: 'followed', labelKey: nk('filters.followed'), group: 6 },
    { id: 'not_followed', labelKey: nk('filters.notFollowed'), group: 7 },
    { id: 'show_closed', labelKey: nk('filters.showClosed'), group: 8 },
  ],
  groupBys: (['procedure', 'nature', 'buyer', 'place'] as const).map((g) => ({ id: g, labelKey: nk(`groupBy.${g}`) })),
  searchFields: (['words', 'reference', 'buyer', 'place', 'qualification'] as const).map((f) => ({ id: f, labelKey: nk(`search.${f}`) })),
  defaultFilters: [],
  maxGroupBys: 1,
};

function chipText(r: NoticeRow): string {
  if (r.deadlineChip === null) return '';
  const days = daysFromToday(r.submissionDeadlineLocal) ?? r.daysLeft;
  if (r.deadlineChip === 'grey' || (days !== null && days < 0)) return mt('chip.closed');
  return days === 0 ? mt('chip.today') : mt('chip.days', { count: days ?? 0 });
}

/** M-MP-05 list: Procédure · Référence · Acheteur · Objet · Date limite · J-n · Estimation · Caution · Lieu · Suivi. */
export const NOTICES_LIST = defineList({
  op: tenderNoticesList,
  key: 'marches.notices',
  rowId: (r: NoticeRow) => r.id,
  columns: [
    { id: 'procedure', labelKey: nk('columns.procedure'), widget: 'text', value: (r: NoticeRow) => (r.procedure ? mt(`procedure.${r.procedure}`) : ''), width: 150, optional: 'show' },
    { id: 'reference', labelKey: mk('columns.reference'), widget: 'text', value: (r: NoticeRow) => r.reference ?? mt('notices.missing'), strong: true, width: 130 },
    { id: 'buyer', labelKey: mk('columns.buyer'), widget: 'text', value: (r: NoticeRow) => buyerText(r) ?? mt('notices.missing'), width: 180 },
    { id: 'object', labelKey: mk('columns.object'), widget: 'text', value: (r: NoticeRow) => (r.object ? stripNoticeHtml(r.object) : mt('notices.missing')), grow: true },
    { id: 'deadline', labelKey: mk('columns.deadline'), widget: 'text', value: (r: NoticeRow) => localText(r.submissionDeadlineLocal), sort: 'deadline', width: 140 },
    { id: 'chip', labelKey: mk('columns.chip'), widget: 'text', value: chipText, danger: (r: NoticeRow) => deadlineTone(daysFromToday(r.submissionDeadlineLocal) ?? r.daysLeft, r.deadlineChip) === 'red', width: 90 },
    { id: 'estimate', labelKey: mk('columns.estimate'), widget: 'money', value: (r: NoticeRow) => r.estimateCentimes, sort: 'estimate', width: 150 },
    { id: 'caution', labelKey: nk('columns.caution'), widget: 'money', value: (r: NoticeRow) => r.cautionCentimes, sort: 'caution', width: 130 },
    { id: 'place', labelKey: nk('columns.place'), widget: 'text', value: (r: NoticeRow) => r.place, width: 130, optional: 'show' },
    { id: 'followed', labelKey: nk('columns.followed'), widget: 'badge', value: (r: NoticeRow) => (r.followedTenderId ? 'suivi' : null), badge: (r: NoticeRow) => (r.followedTenderId ? { tone: 'success', s: 'ok', labelKey: nk('followedBadge') } : null), width: 90 },
  ] as ColumnDef<NoticeRow>[],
  search: NOTICE_SEARCH,
  groupLabel: codeGroups({ procedure: mk('procedure'), nature: mk('nature') }),
  sortFields: ['deadline', 'read', 'estimate', 'caution'],
  defaultSort: { field: 'deadline', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  // notices are written by the importer only
  noCreate: true,
  useInput: useNoticeInput,
  banner: NoticesBanner,
});

// ---- top line and amount inputs -------------------------------------------------------------------------

/** "Mis à jour le …" (tender_notices.status), or "Import arrêté" with the reason. */
export function ImportStatus() {
  const label = useLabel();
  const q = useOp(tenderNoticesStatus, {});
  if (q.isPending) return null;
  if (q.isError)
    return (
      <p className="o-mp-notices__status o-mp-muted" role="status">
        {label(nk('statusError'))}
      </p>
    );
  const s = q.data;
  if (s.stopped || s.halted)
    return (
      <p className="o-mp-notices__status o-mp-notices__status--stopped" role="alert">
        <strong>{label(nk('stopped'))}</strong>
        {s.halted ? <span>{label(nk('halted'))}</span> : s.stoppedReason ? <span>{mt('notices.stopReasonLine', { reason: label(nk(`stopReason.${s.stoppedReason}`)) })}</span> : null}
        {s.lastGoodRunLocal && <span dir="ltr">{mt('notices.stoppedSince', { at: localText(s.lastGoodRunLocal) })}</span>}
      </p>
    );
  return (
    <p className="o-mp-notices__status o-mp-muted" role="status">
      {s.lastGoodRunLocal ? mt('notices.updated', { at: localText(s.lastGoodRunLocal) }) : label(nk('neverRun'))}
      {(daysFromToday(s.lastGoodRunLocal) ?? 0) < 0 && <strong>{mt('verifyNotice')}</strong>}
    </p>
  );
}

function AmountInput({ field, labelKey }: { field: keyof NoticeRange; labelKey: LabelKey }) {
  const label = useLabel();
  const r = useNoticeRange();
  const [text, setText] = useState(r[field]);
  const bad = rangeCentimes(text) === 'invalid';
  const apply = () => {
    if (text !== r[field]) setNoticeRange({ ...range, [field]: text });
  };
  return (
    <label className="o-mp-notices__amount">
      <span className="o-mp-muted">{label(labelKey)}</span>
      <input
        className="o-field__input"
        inputMode="decimal"
        dir="ltr"
        aria-invalid={bad || undefined}
        title={bad ? label(nk('range.invalid')) : undefined}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={apply}
        onKeyDown={(e) => {
          if (e.key === 'Enter') apply();
        }}
      />
    </label>
  );
}

/** Above the list and the cards: the import line, then the estimate range and the caution ceiling. */
export function NoticesBanner() {
  return (
    <section className="o-mp-notices__banner">
      <ImportStatus />
      <div className="o-mp-notices__amounts">
        <AmountInput field="estMin" labelKey={nk('range.estMin')} />
        <AmountInput field="estMax" labelKey={nk('range.estMax')} />
        <AmountInput field="cautMax" labelKey={nk('range.cautMax')} />
      </div>
    </section>
  );
}

// ---- cards ----------------------------------------------------------------------------------------------

function Missing() {
  const label = useLabel();
  return <span className="o-mp-missing">{label(nk('missing'))}</span>;
}

export function NoticeCard({ n }: { n: NoticeRow }) {
  const label = useLabel();
  const cleanObject = n.object ? stripNoticeHtml(n.object) : null;
  return (
    <article className="o-mp-card o-mp-notice-card" aria-label={n.reference ?? cleanObject ?? label(nk('sheet'))}>
      <div className="o-mp-card__top">
        <span className="o-mp-muted o-mp-notice-card__procedure">{n.procedure ? label(mk(`procedure.${n.procedure}`)) : label(nk('missing'))}</span>
        {n.followedTenderId && (
          <span className="o-mp-chip" data-tone="green">
            {label(nk('followedBadge'))}
          </span>
        )}
        <DeadlineChip daysLeft={n.daysLeft} chip={n.deadlineChip} local={n.submissionDeadlineLocal} />
      </div>
      <Link className="o-mp-card__title" to={`${NOTICES_BASE}/${n.id}`}>
        {n.reference ?? label(nk('missing'))}
      </Link>
      <span className="o-mp-card__buyer">{buyerText(n) ?? <Missing />}</span>
      <span className="o-mp-card__object">{cleanObject ?? <Missing />}</span>
      <span className="o-mp-card__amount" title={label(mk('fields.estimate'))}>
        {n.estimateCentimes !== null ? <Money centimes={n.estimateCentimes} /> : <Missing />}
      </span>
      <dl className="o-mp-card__facts">
        <div>
          <dt>{label(mk('card.caution'))}</dt>
          <dd>{n.cautionCentimes !== null ? <Money centimes={n.cautionCentimes} /> : <Missing />}</dd>
        </div>
        <div>
          <dt>{label(mk('card.qualification'))}</dt>
          <dd>{n.qualificationText ?? <Missing />}</dd>
        </div>
        {n.submissionDeadlineLocal && !n.deadlineChip && (
          <div>
            <dt>{label(mk('card.deadline'))}</dt>
            <dd dir="ltr">{localText(n.submissionDeadlineLocal)}</dd>
          </div>
        )}
        {n.place && (
          <div>
            <dt>{label(nk('columns.place'))}</dt>
            <dd><bdi>{n.place}</bdi></dd>
          </div>
        )}
      </dl>
    </article>
  );
}

function groupInput(base: object, extra: Record<string, unknown>, key: string | null, limit: number): OpInput<typeof tenderNoticesList> {
  return { ...(base as OpInput<typeof tenderNoticesList>), ...extra, groupKey: { value: key }, offset: 0, limit };
}

/** M-MP-05 cards: the list op's rows as notice cards; grouped = one section per server group. */
export function NoticeBoard() {
  const label = useLabel();
  const a = useAction();
  const extra = useNoticeInput();
  const client = useApiClient();
  const query = toListQuery(NOTICE_SEARCH, a.state, NOTICES_LIST);
  const q = useOp(tenderNoticesList, { ...(query as OpInput<typeof tenderNoticesList>), ...extra }, { keepPrevious: true });
  const groups = query.groupBy && q.data ? q.data.groups : [];
  const shownGroupBy = useShownGroupBy(query.groupBy, q);
  const groupQs = useQueries({
    queries: groups.map((g) => {
      const input = groupInput(query, extra, g.key, NOTICES_LIST.pageSize);
      return { queryKey: opKey(tenderNoticesList, input), queryFn: () => client.callOp(tenderNoticesList, input) };
    }),
  });
  let body;
  if (q.isPending) body = <Loading rows={4} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.total === 0) body = <Empty title={label(nk('emptyTitle'))} help={label(nk('emptyHelp'))} />;
  else if (query.groupBy)
    body = (
      <div className="o-mp-notices__groups">
        {groups.map((g, i) => {
          const gq = groupQs[i];
          const name = groupLabel(NOTICES_LIST, shownGroupBy, g) ?? '—';
          return (
            <section key={g.key ?? ''} className="o-mp-notices__group" aria-label={name}>
              <h2 className="o-mp-notices__group-title">
                <span>{name}</span>
                <span className="o-mp-muted">{g.count}</span>
              </h2>
              {gq?.isError ? (
                <ErrorState error={gq.error} onRetry={() => void gq.refetch()} />
              ) : !gq?.data ? (
                <Loading rows={2} />
              ) : (
                <div className="o-mp-notices__grid">
                  {gq.data.rows.map((n) => (
                    <NoticeCard key={n.id} n={n} />
                  ))}
                </div>
              )}
            </section>
          );
        })}
      </div>
    );
  else
    body = (
      <div className="o-mp-notices__grid" aria-busy={q.isPlaceholderData || undefined}>
        {q.data.rows.map((n) => (
          <NoticeCard key={n.id} n={n} />
        ))}
      </div>
    );
  return (
    <div className="o-view o-kanban-view" data-bureau={showStubs() ? undefined : 'pipeline'}>
      <ViewControlPanel
        search={NOTICE_SEARCH}
        prefsKey={NOTICES_LIST.key}
        showNew={false}
        pager={q.data && !query.groupBy ? <Pager page={a.state.page} pageSize={NOTICES_LIST.pageSize} total={q.data.total} onPage={(p) => a.setState({ ...a.state, page: p })} /> : null}
      />
      <NoticesBanner />
      <div className="o-content o-kanban-content">{body}</div>
    </div>
  );
}

export const NOTICES_KANBAN = defineKanban({
  list: NOTICES_LIST,
  title: (r) => r.reference ?? '',
  subtitle: (r) => buyerText(r) ?? '',
  board: NoticeBoard,
});

// ---- M-MP-06 notice sheet -------------------------------------------------------------------------------

const SHEET_FIELDS: readonly NoticeField[] = ['reference', 'procedure', 'nature', 'buyer', 'object', 'place', 'deadline', 'opening', 'site_visit', 'estimate', 'caution', 'qualification'];

function FieldValue({ n, field }: { n: Notice; field: NoticeField }) {
  const text = noticeText(n, field);
  if (text === null) return <Missing />;
  const fromLots = (field === 'estimate' && n.estimateFromLots) || (field === 'caution' && n.cautionFromLots);
  if (field === 'estimate' || field === 'caution')
    return (
      <>
        <Money centimes={(field === 'estimate' ? n.estimateCentimes : n.cautionCentimes)!} />
        {fromLots && <span className="o-mp-muted"> {mt('notices.lots.sum')}</span>}
      </>
    );
  const time = field === 'deadline' || field === 'opening' || field === 'site_visit';
  return <span dir={time ? 'ltr' : undefined}>{text}</span>;
}

/** 0213: the lots of a multi-lot notice, one row each (plain text; amounts as money; none = no section). */
function NoticeLots({ n }: { n: Notice }) {
  const label = useLabel();
  if (n.lots.length === 0) return null;
  const dash = '—';
  return (
    <section className="o-mp-notice__details o-mp-notice__lots" aria-label={label(nk('lots.title'))}>
      <h3 className="o-mp-notice__details-title">{mt('notices.lots.titleCount', { count: n.lots.length })}</h3>
      <div className="o-mp-notice__lots-scroll">
        <table className="o-mp-notice__lots-table">
          <thead>
            <tr>
              <th scope="col">{label(nk('lots.no'))}</th>
              <th scope="col">{label(nk('lots.object'))}</th>
              <th scope="col" className="o-num">{label(nk('lots.estimate'))}</th>
              <th scope="col" className="o-num">{label(nk('lots.caution'))}</th>
              <th scope="col">{label(nk('lots.qualification'))}</th>
            </tr>
          </thead>
          <tbody>
            {n.lots.map((l) => (
              <tr key={l.lotNo} data-lot={l.lotNo}>
                <td dir="ltr">{l.lotNo}</td>
                <td><bdi>{l.object ? stripNoticeHtml(l.object) : dash}</bdi></td>
                <td className="o-num">{l.estimateCentimes === null ? dash : <Money centimes={l.estimateCentimes} />}</td>
                <td className="o-num">{l.cautionCentimes === null ? dash : <Money centimes={l.cautionCentimes} />}</td>
                <td><bdi>{[l.qualificationText, l.agrements].filter((x) => x !== null).join(' ; ') || dash}</bdi></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** The sheet's extra details (0212), in this order; only the ones the page gave are shown. */
const DETAIL_FIELDS = ['published', 'noticeType', 'activityDomains', 'openingPlace', 'withdrawalAddress', 'submissionAddress', 'plansPrice', 'agrements', 'meeting', 'variant'] as const;
type DetailField = (typeof DETAIL_FIELDS)[number];

/** A detail's value, or null when the page did not give it (plain text; a list as several lines). */
export function noticeDetail(n: Notice, field: DetailField): string | string[] | null {
  switch (field) {
    case 'published':
      return n.publishedLocal === null ? null : localText(n.publishedLocal);
    case 'noticeType':
      return n.noticeType;
    case 'activityDomains':
      return n.activityDomains === null ? null : n.activityDomains.split(' ; ').filter((x) => x.length > 0);
    case 'openingPlace':
      return n.openingPlace;
    case 'withdrawalAddress':
      return n.withdrawalAddress;
    case 'submissionAddress':
      return n.submissionAddress;
    case 'plansPrice':
      return n.plansPriceCentimes === null ? null : '';
    case 'agrements':
      return n.agrements;
    case 'meeting':
      return n.meeting;
    case 'variant':
      return n.variant === null ? null : mt(`notices.details.variant${n.variant ? 'Yes' : 'No'}`);
  }
}

function NoticeDetails({ n }: { n: Notice }) {
  const label = useLabel();
  const shown = DETAIL_FIELDS.filter((f) => noticeDetail(n, f) !== null);
  if (shown.length === 0) return null;
  return (
    <section className="o-mp-notice__details" aria-label={label(nk('details.title'))}>
      <h3 className="o-mp-notice__details-title">{label(nk('details.title'))}</h3>
      <dl className="o-mp-notice__fields">
        {shown.map((field) => {
          const v = noticeDetail(n, field)!;
          return (
            <div key={field} className="o-mp-notice__field" data-detail={field}>
              <dt>{label(nk(`details.${field}`))}</dt>
              <dd dir={field === 'published' ? 'ltr' : 'auto'}>
                {field === 'plansPrice' ? (
                  <Money centimes={n.plansPriceCentimes!} />
                ) : Array.isArray(v) ? (
                  <ul className="o-mp-notice__list">
                    {v.map((x, i) => (
                      <li key={`${i}-${x}`}>{x}</li>
                    ))}
                  </ul>
                ) : (
                  v
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

/** "Suivre cet appel d'offres": one event per attempt (kept while its outcome is unknown), the tender opens after. */
function useFollow(n: NoticeRow) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const label = useLabel();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const sending = useRef(false);
  const follow = async (nature: Nature | null, onDone?: () => void) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const out = await withTenderEvent(contentKey('notice.follow', n.id, { nature }), (clientEventId) => client.callOp(tendersCreateFromNotice, { clientEventId, noticeId: n.id, nature }), CONTENT_EVENT_MS);
      await queryClient.invalidateQueries();
      toast.success(label(nk(out.created ? 'followed' : 'alreadyFollowed')));
      onDone?.();
      void navigate(`${TENDERS_BASE}/${out.id}`);
    } catch (e) {
      setError(e);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const refusal = error === null ? null : refusalOf(error);
  // money.tsx: "Réessayer" (same event) only when the outcome is unknown
  const retryable = refusal !== null && !NOTHING_WRITTEN.includes(refusal) && refusal !== 'invalid_event' && refusal !== 'notice_unreadable' && refusal !== 'deadline_passed';
  return { busy, error, follow, retryable, clear: () => setError(null) };
}

function FollowRefusal({ error }: { error: unknown }) {
  const label = useLabel();
  if (error === null) return null;
  return (
    <p className="o-mp-refusal" role="alert">
      {label(followErrorKey(error))}
    </p>
  );
}

function NatureDialog({ busy, error, retryable, onPick, onClose }: { busy: boolean; error: unknown; retryable: boolean; onPick: (n: Nature) => void; onClose: () => void }) {
  const label = useLabel();
  const [nature, setNature] = useState<Nature>('travaux');
  return (
    <Dialog
      title={label(nk('natureTitle'))}
      onClose={onClose}
      buttons={[
        { label: label(nk(retryable ? 'retry' : 'natureConfirm')), primary: true, disabled: busy, onClick: () => onPick(nature) },
        { label: label('views:dialog.cancel' as LabelKey), onClick: onClose },
      ]}
    >
      <p className="o-mp-dialog__text">{label(nk('natureBody'))}</p>
      <Row labelKey={nk('fields.nature')}>
        {(id) => (
          <select id={id} className="o-field__input" value={nature} onChange={(e) => setNature(e.target.value as Nature)}>
            {NATURES.map((x) => (
              <option key={x} value={x}>
                {label(mk(`nature.${x}`))}
              </option>
            ))}
          </select>
        )}
      </Row>
      <FollowRefusal error={error} />
    </Dialog>
  );
}

/**
 * "Créer l'appel d'offres" outside the sheet (Recommandés, M-MP-07 / 08): the same follow (one event per attempt, the nature asked
 * when the notice has none, the tender opens after), its refusal said under the button.
 */
export function FollowButton({ n, labelKey }: { n: NoticeRow; labelKey: LabelKey }) {
  const label = useLabel();
  const f = useFollow(n);
  const [asking, setAsking] = useState(false);
  const nature = n.missingFields.includes('nature') ? null : n.nature;
  return (
    <>
      <button type="button" className="o-btn o-btn--primary" disabled={f.busy} onClick={() => (nature === null ? (f.clear(), setAsking(true)) : void f.follow(null))}>
        {label(f.retryable && !asking ? nk('retry') : labelKey)}
      </button>
      {!asking && <FollowRefusal error={f.error} />}
      {asking && <NatureDialog busy={f.busy} error={f.error} retryable={f.retryable} onPick={(x) => void f.follow(x, () => setAsking(false))} onClose={() => setAsking(false)} />}
    </>
  );
}

/** The sheet's body: buttons, "lu le …", every field (missing ones marked). */
export function NoticeSheet({ rec: n }: { rec: Notice }) {
  const label = useLabel();
  const granted = usePermissions();
  const f = useFollow(n);
  const [asking, setAsking] = useState(false);
  const canFollow = grants(granted, ['tenders.manage']);
  const nature = n.missingFields.includes('nature') ? null : n.nature;
  return (
    <div className="o-mp-notice">
      <div className="o-mp-notice__actions">
        {n.followedTenderId ? (
          <Link className="o-btn o-btn--primary" to={`${TENDERS_BASE}/${n.followedTenderId}`}>
            {label(nk('openTender'))}
          </Link>
        ) : (
          canFollow && (
            <button type="button" className="o-btn o-btn--primary" disabled={f.busy} onClick={() => (nature === null ? (f.clear(), setAsking(true)) : void f.follow(null))}>
              {label(nk(f.retryable && !asking ? 'retry' : 'follow'))}
            </button>
          )
        )}
        <a className="o-btn o-btn--secondary" href={n.portalUrl} target="_blank" rel="noopener noreferrer">
          {label(nk('openPortal'))}
        </a>
      </div>
      {canFollow && <PvUpload notice={n} />}
      {!asking && <FollowRefusal error={f.error} />}
      <p className="o-mp-muted o-mp-notice__read" dir="auto">
        {mt('notices.readAt', { at: localText(n.readAtLocal) || n.readAtLocal })}
      </p>
      {/* Ali 2026-11-27: a followed notice is read again at J-7 / J-2; until then the person checks the portal */}
      <p className="o-mp-muted o-mp-notice__reread" dir="auto">
        {n.rereadAtLocal ? mt('notices.reread', { at: localText(n.rereadAtLocal) || n.rereadAtLocal }) : mt('notices.checkPortal')}
      </p>
      <NoticeAiBlock noticeId={n.id} />
      <BidPriceCard noticeId={n.id} noticeLots={n.lots} />
      <dl className="o-mp-notice__fields">
        {SHEET_FIELDS.map((field) => (
          <div key={field} className="o-mp-notice__field" data-field={field}>
            <dt>{label(nk(`fields.${field}`))}</dt>
            <dd>
              <FieldValue n={n} field={field} />
            </dd>
          </div>
        ))}
      </dl>
      <NoticeLots n={n} />
      <NoticeDetails n={n} />
      {asking && <NatureDialog busy={f.busy} error={f.error} retryable={f.retryable} onPick={(x) => void f.follow(x, () => setAsking(false))} onClose={() => setAsking(false)} />}
    </div>
  );
}

/** M-MP-06: a read-only sheet (the notice is never edited by a company); its body is NoticeSheet. */
export const NOTICE_FORM: FormDef<Notice, Record<string, never>> = {
  key: 'marches.notice.form',
  createStub: true,
  useRecord(rid) {
    const q = useOp(tenderNoticesGet, { noticeId: rid ?? NO_ID }, { enabled: rid !== null });
    const notFound = q.error instanceof ApiFailure && q.error.code === 'not_found';
    return { data: notFound ? null : q.data, isPending: q.isPending && rid !== null, error: notFound ? null : q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  titleLabelKey: nk('sheet'),
  title: (r) => (r ? (r.reference ?? mt('notices.missing')) : null),
  toDraft: () => ({}),
  validate: () => ({}),
  save: () => Promise.reject(new Error('a notice is never edited')),
  canEdit: () => false,
  status: () => '',
  steps: [],
  extraSteps: [],
  banner: (r) => {
    if (r.parseStatus === 'illisible') return { tone: 'warning', labelKey: nk('illisible') };
    if (r.parseStatus === 'partiel') return { tone: 'info', labelKey: nk('partiel') };
    return null;
  },
  actions: () => [],
  left: [],
  right: [],
  // M-MP-08 in the sheet: the company's score and reasons (marches_reco.get, read when the tab opens)
  tabs: [
    { id: 'avis', labelKey: nk('tab'), panel: NoticeSheet },
    { id: 'reco', labelKey: nk('recoTab'), panel: NoticeRecoTab, needs: ['tenders.view'] },
  ],
};
