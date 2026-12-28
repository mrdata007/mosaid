// Marchés › Appels d'offres (plan new-apps §6.6 M-MP-01 board, M-MP-02 list, M-MP-10 form, create dialog; Verdict MP1
// web brief W10a). The board is the shared drag board of W8: a drop between Repéré / Étude / Préparation sends
// tenders.set_stage and reads the columns again; Déposé, Gagné, Perdu are reached by their buttons, and a drop there
// goes back with its sentence (rule 1). Cards (rule 2): buyer, object, estimate in big digits, J-n chip from the
// server, papers ring, caution, qualification, opening, the official notice link. Hours are Casablanca wall-clock
// text (rule 3). The form follows canManage / canSubmit (rule 6); a filed or closed tender is read-only (rule 9).
// "Nouveau" opens the create dialog over the board or list (?new=1) with one event id per dialog (rule 10).
// MP1b: list rows / cards carry the activity clock (activityState), the late-filing mark and the site visit (server
// text); the form prints the bordereau (the server's PDF, kind tender) and tells "vérification à refaire" (checkRedo).
// Marchés AI: the IA tab (ai.tsx) holds "Lire le dossier (IA)", "Avis IA (go / no-go)" and the tender's proposals.
import { daysFromToday } from '../../lib/calendarDay';
import { membersPick, PortalUrl, tendersAggregate, tendersCancel, tendersCreate, tendersDecideGo, tendersGet, tendersList, tendersRequestCheck, tendersSetBuyer, tendersSetStage, tendersUpdate, type OpInput } from '@erp/contract';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { useApiClient, useOp, opKey } from '../../api/query';
import { BuyerNotice, BuyerPicker, buyerId, NO_BUYER, type BuyerChoice } from './buyer';
import { formatMoney } from '../../i18n/format';
import { Money } from '../../i18n/Money';
import type { Status } from '../../mosaid/Shape';
import { useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { Dropdown } from '../../views/Dropdown';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { BuildingIcon, CalendarViewIcon, CheckIcon, FilterIcon, PaperclipIcon, StarIcon } from '../../views/icons';
import { showStubs } from '../../views/replica';
import type { FieldDef, FormAction, FormDef, Many2OneSource, Option, SmartButton } from '../../views/form/types';
import { moneyInput, parseMoney, normalizeNumberText } from '../../views/form/parse';
import { DragBoard, type BoardColumn, type Move } from '../../views/kanban/DragBoard';
import { defineKanban } from '../../views/kanban/types';
import { codeGroups } from '../../views/list/group-label';
import { defineList, type BadgeTone, type ColumnDef, type RowOf } from '../../views/list/types';
import { toListQuery, toggleFilter } from '../../views/search/model';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { ActivityClock } from '../../views/list/ActivityClock';
import { ViewControlPanel } from '../../views/ViewControlPanel';
import { grants } from '../permissions';
import { AiPanel } from './ai';
import { withTenderEvent } from './events';
import { BOARD_STAGES, dropRefusal, deadlineTone, isReadOnly, localText, parseLocalText, tenderButtons, variantText, variantValue, type Stage, type Tender } from './logic';
import { importActions } from '../../views/import/ImportGear';
import { FileDialog, LostDialog, WonDialog } from './dialogs';
import { NewContractDialog } from './contracts';
import { CreateProjectDialog, CreateQuoteDialog } from './next';
import { BordereauPanel, LotsPanel, PapersPanel, ResultPanel, SummaryPanel } from './panels';
import { ProgressBar } from '../../views/ProgressBar';
import { DeadlineChip, LocalInput, mk, mt, PapersRing, Refusal, Row, useWrite } from './ui';
import { NEW_TENDER, TENDER } from './refusals';

type TenderRow = RowOf<typeof tendersList>;
const NO_ID = '00000000-0000-4000-8000-000000000000';
export const BASE = '/a/marches/appels-offres';

export const stageKey = (s: Stage) => mk(`stage.${s}`);
const STAGE_TONE: Record<Stage, BadgeTone> = { repere: 'neutral', etude: 'info', preparation: 'primary', depose: 'warning', gagne: 'success', perdu: 'danger', annule: 'neutral' };
/** Colour and shape per state (DESIGN 3.2), so won and lost are told apart without reading. */
const STAGE_SHAPE: Record<Stage, Status> = { repere: 'info', etude: 'info', preparation: 'info', depose: 'warn', gagne: 'ok', perdu: 'danger', annule: 'danger' };
const NATURES = ['travaux', 'fournitures', 'services'] as const;
const PROCEDURES = ['aoo', 'aor', 'concours', 'consultation', 'bon_de_commande', 'autre'] as const;

export const TENDER_SEARCH = {
  filters: [
    { id: 'mine', labelKey: mk('filters.mine'), group: 1 },
    { id: 'due_week', labelKey: mk('filters.dueWeek'), group: 1 },
    { id: 'open', labelKey: mk('filters.open'), group: 2 },
    ...(['repere', 'etude', 'preparation', 'depose', 'gagne', 'perdu', 'annule'] as const).map((s) => ({ id: s, labelKey: mk(`filterSets.stage.${s}`), group: 3 })),
  ],
  groupBys: [
    { id: 'stage', labelKey: mk('groupBy.stage') },
    { id: 'nature', labelKey: mk('groupBy.nature') },
    { id: 'buyer', labelKey: mk('groupBy.buyer') },
    { id: 'responsible', labelKey: mk('groupBy.responsible') },
  ],
  searchFields: [
    { id: 'reference', labelKey: mk('search.reference') },
    { id: 'object', labelKey: mk('search.object') },
    { id: 'buyer', labelKey: mk('search.buyer') },
  ],
  defaultFilters: [],
  maxGroupBys: 1,
};

/** M-MP-02: Référence · Acheteur · Objet · Date limite (text) · J-n · Estimation · Offre TTC · Pièces · Étape. */
export const TENDERS_LIST = defineList({
  op: tendersList,
  key: 'marches.tenders',
  rowId: (r: TenderRow) => r.id,
  columns: [
    { id: 'reference', labelKey: mk('columns.reference'), widget: 'text', value: (r: TenderRow) => r.reference, sort: 'reference', strong: true, width: 130 },
    { id: 'buyer', labelKey: mk('columns.buyer'), widget: 'text', value: (r: TenderRow) => r.buyerName, width: 180 },
    { id: 'object', labelKey: mk('columns.object'), widget: 'text', value: (r: TenderRow) => r.object, grow: true },
    { id: 'deadline', labelKey: mk('columns.deadline'), widget: 'text', value: (r: TenderRow) => localText(r.submissionDeadlineLocal), sort: 'deadline', width: 140 },
    { id: 'chip', labelKey: mk('columns.chip'), widget: 'text', value: (r: TenderRow) => chipText(daysFromToday(r.submissionDeadlineLocal) ?? r.daysLeft, r.deadlineChip), danger: (r: TenderRow) => deadlineTone(daysFromToday(r.submissionDeadlineLocal) ?? r.daysLeft, r.deadlineChip) === 'red', width: 90 },
    { id: 'estimate', labelKey: mk('columns.estimate'), widget: 'money', value: (r: TenderRow) => r.estimateCentimes, sort: 'estimate', width: 150 },
    { id: 'caution', labelKey: mk('columns.caution'), widget: 'text', value: cautionCell, width: 190, optional: 'show' },
    { id: 'bid', labelKey: mk('columns.bid'), widget: 'money', value: (r: TenderRow) => r.bidTtcCentimes || null /* 0 = not priced yet */, width: 150, optional: 'show' },
    { id: 'papers', labelKey: mk('columns.papers'), widget: 'text', value: (r: TenderRow) => (r.papersRing ? mt('ring.text', { ready: r.papersReady, total: r.papersTotal }) : ''), width: 80, optional: 'show' },
    { id: 'siteVisit', labelKey: mk('columns.siteVisit'), widget: 'text', value: (r: TenderRow) => localText(r.siteVisitLocal), width: 140, optional: 'hide' },
    { id: 'late', labelKey: mk('columns.late'), widget: 'text', value: (r: TenderRow) => (r.submittedLateEntry ? mt('card.late') : ''), danger: (r: TenderRow) => r.submittedLateEntry, width: 110, optional: 'hide' },
    { id: 'activity', labelKey: mk('columns.activity'), widget: 'activity', value: (r: TenderRow) => r.activityState, optional: 'show', width: 63 },
    { id: 'stage', labelKey: mk('columns.stage'), widget: 'badge', value: (r: TenderRow) => r.stage, badge: (r: TenderRow) => (r.submittedLateEntry ? { tone: 'warning', s: 'warn', labelKey: mk('card.stageLate') } : { tone: STAGE_TONE[r.stage], s: STAGE_SHAPE[r.stage], labelKey: stageKey(r.stage) }), width: 120 },
  ] as ColumnDef<TenderRow>[],
  // D30, phone: one labelled column per card, reference first (marches.css leaves the secondary figures to the record).
  phoneOrder: ['reference', 'buyer', 'estimate', 'deadline', 'chip', 'stage'],
  search: TENDER_SEARCH,
  groupLabel: codeGroups({ nature: mk('nature') }),
  sortFields: ['deadline', 'created', 'estimate', 'reference'],
  defaultSort: { field: 'deadline', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  newPath: `${BASE}?new=1`,
  createNeeds: ['tenders.manage'],
  banner: TenderListBanner,
});

/** 0506: the caution of a row: "30 000,00 DH", or the sum of the lots' cautions with "(somme des lots)"; '' without one. */
export function cautionCell(r: Pick<TenderRow, 'cautionCentimes' | 'cautionFromLots'>): string {
  if (r.cautionCentimes === null) return '';
  const amount = formatMoney(r.cautionCentimes);
  return r.cautionFromLots ? `${amount} ${mt('notices.lots.sum')}` : amount;
}

const BOARD_SHORTCUTS = TENDER_SEARCH.filters.filter(({ id }) => id === 'mine' || id === 'due_week');

function TenderOverview() {
  const label = useLabel();
  const a = useAction();
  const location = useLocation();
  const origin = { from: location.pathname + location.search };
  const phone = useMediaQuery('(width < 48em)');
  if (showStubs()) return null;
  const isActive = (id: string) => (a.state.filters ?? TENDER_SEARCH.defaultFilters).includes(id);
  const toggle = (id: string) => a.setState({ ...a.state, ...toggleFilter(TENDER_SEARCH, a.state, id), page: 1 });
  // D38, phone: the shortcut filters and the two pages share one menu, so the first tender starts higher.
  if (phone) {
    return (
      <section className="tender-overview" aria-label={label(mk('board.heading'))}>
        <Dropdown button={<><FilterIcon />{label(mk('board.shortcuts'))}</>} buttonClassName="o-btn o-btn--secondary" menuClassName="o-menu">
          {(close) => (
            <>
              {BOARD_SHORTCUTS.map((f) => (
                <button key={f.id} type="button" role="menuitemcheckbox" aria-checked={isActive(f.id)} className="o-menu__item" onClick={() => { toggle(f.id); close(); }}>
                  {label(f.labelKey)}
                  {isActive(f.id) && <CheckIcon />}
                </button>
              ))}
              <Link role="menuitem" className="o-menu__item" to="/a/marches/echeances" state={origin}><CalendarViewIcon />{label(mk('menu.echeances'))}</Link>
              <Link role="menuitem" className="o-menu__item" to="/a/marches/recommandes" state={origin}><StarIcon />{label(mk('menu.recommandes'))}</Link>
            </>
          )}
        </Dropdown>
      </section>
    );
  }
  return (
    <section className="tender-overview" aria-label={label(mk('board.heading'))}>
      <div className="tender-overview__heading">
        <BuildingIcon />
        {/* the view's H1 is its title in the breadcrumb (FW4); this line is the board's subheading */}
        <h2>{label(mk('board.heading'))}</h2>
      </div>
      <div className="tender-overview__filters" role="group" aria-label={label(mk('board.heading'))}>
        {BOARD_SHORTCUTS.map((f) => (
          <button key={f.id} type="button" className="o-btn o-btn--secondary tender-overview__chip" aria-pressed={isActive(f.id)} onClick={() => toggle(f.id)}>
            {label(f.labelKey)}
          </button>
        ))}
      </div>
      <div className="tender-overview__links">
        <Link to="/a/marches/echeances" state={origin}><CalendarViewIcon />{label(mk('menu.echeances'))}</Link>
        <Link to="/a/marches/recommandes" state={origin}><StarIcon />{label(mk('menu.recommandes'))}</Link>
      </div>
    </section>
  );
}

function TenderListBanner() {
  return <><TenderOverview /><NewTenderHost /></>;
}

function chipText(daysLeft: number | null, chip: TenderRow['deadlineChip']): string {
  if (chip === null) return '';
  if (chip === 'grey' || (daysLeft != null && daysLeft < 0)) return mt('chip.closed');
  return daysLeft === 0 ? mt('chip.today') : mt('chip.days', { count: daysLeft ?? 0 });
}

// ---- M-MP-01 board -------------------------------------------------------------------------------------

/** The tenders.list input of one column (the same key is read again after a drag). */
export function columnInput(base: ReturnType<typeof toListQuery>, stage: Stage): OpInput<typeof tendersList> {
  return { ...(base as OpInput<typeof tendersList>), filters: (base.filters as OpInput<typeof tendersList>['filters'] ?? []).filter((f) => f === 'mine' || f === 'due_week'), groupBy: 'stage', groupKey: { value: stage }, offset: 0, limit: 80 };
}

function TenderCard({ t }: { t: TenderRow }) {
  const label = useLabel();
  const object = <span className="o-mp-card__object"><bdi>{t.object}</bdi></span>;
  return (
    <article className={showStubs() ? 'o-mp-card' : 'o-mp-card tender-card'} aria-label={t.reference}>
      {/* what the tender is about comes first, in the page and when read aloud */}
      {!showStubs() && object}
      <div className="o-mp-card__top">
        <Link className="o-mp-card__title" to={`${BASE}/${t.id}`}>
          <bdi dir="auto">{t.reference}</bdi>
        </Link>
        <DeadlineChip daysLeft={t.daysLeft} chip={t.deadlineChip} local={t.submissionDeadlineLocal} />
      </div>
      <span className="o-mp-card__buyer">{!showStubs() && <BuildingIcon />}<bdi>{t.buyerName}</bdi></span>
      {showStubs() && object}
      {t.estimateCentimes !== null && (
        <span className="o-mp-card__amount" title={label(mk('fields.estimate'))}>
          {!showStubs() && <small>{label(mk('columns.estimate'))}</small>}
          <Money centimes={t.estimateCentimes} wrapCurrency />
        </span>
      )}
      <dl className="o-mp-card__facts">
        {t.cautionCentimes !== null && (
          <div>
            <dt>{label(mk('card.caution'))}</dt>
            <dd>
              <Money centimes={t.cautionCentimes} wrapCurrency />
              {t.cautionFromLots && <span className="o-mp-muted"> {mt('notices.lots.sum')}</span>}
            </dd>
          </div>
        )}
        {t.qualificationText && (
          <div>
            <dt>{label(mk('card.qualification'))}</dt>
            <dd>{t.qualificationText}</dd>
          </div>
        )}
        {t.submissionDeadlineLocal && !t.deadlineChip && (
          <div>
            <dt>{label(mk('card.deadline'))}</dt>
            <dd dir="ltr">{localText(t.submissionDeadlineLocal)}</dd>
          </div>
        )}
        {t.openingLocal && (
          <div>
            <dt>{label(mk('card.opening'))}</dt>
            <dd dir="ltr">{localText(t.openingLocal)}</dd>
          </div>
        )}
        {t.siteVisitLocal && (
          <div>
            <dt>{label(mk('card.siteVisit'))}</dt>
            <dd dir="ltr">{localText(t.siteVisitLocal)}</dd>
          </div>
        )}
      </dl>
      {t.submittedLateEntry && (
        <span className="o-mp-chip o-mp-card__late" data-tone="orange">
          {label(mk('card.late'))}
        </span>
      )}
      <div className="o-mp-card__bottom">
        <ActivityClock state={t.activityState} />
        {t.papersRing && <span className={showStubs() ? undefined : 'tender-card__papers'}>
          {!showStubs() && <><PaperclipIcon /><span>{label(mk('columns.papers'))}</span></>}
          <PapersRing ready={t.papersReady} total={t.papersTotal} ring={t.papersRing} />
          {!showStubs() && t.papersTotal > 0 && <ProgressBar value={t.papersReady} max={t.papersTotal} label={mt('ring.label', { ready: t.papersReady, total: t.papersTotal })} />}
        </span>}
        {t.portalUrl && (
          <a className="o-mp-card__link" href={t.portalUrl} target="_blank" rel="noreferrer noopener">
            {label(mk('card.notice'))}
          </a>
        )}
      </div>
    </article>
  );
}

export function TenderBoard() {
  const label = useLabel();
  const a = useAction();
  const granted = usePermissions();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [refusal, setRefusal] = useState<unknown>(null);
  const base = toListQuery(TENDER_SEARCH, a.state, { sortFields: TENDERS_LIST.sortFields, defaultSort: TENDERS_LIST.defaultSort, pageSize: 80 });
  const agg = useOp(tendersAggregate, {});
  const columns = useQueries({ queries: BOARD_STAGES.map((s) => ({ queryKey: opKey(tendersList, columnInput(base, s)), queryFn: () => client.callOp(tendersList, columnInput(base, s)) })) });
  const canWrite = grants(granted, ['tenders.manage']);
  const reread = async (stages: string[]) => {
    await Promise.all(stages.map((s) => queryClient.invalidateQueries({ queryKey: opKey(tendersList, columnInput(base, s as Stage)) })));
    await queryClient.invalidateQueries({ queryKey: [tendersAggregate.name] });
  };
  const move = async (m: Move): Promise<boolean> => {
    setRefusal(null);
    const from = m.fromColumn as Stage;
    const to = m.toColumn as Stage;
    if (from === to) return true; // no position on a tender: the column keeps the server's order
    const local = dropRefusal(from, to);
    if (local) {
      setRefusal(local);
      toast.warning(label(mk('board.moveRefused')));
      return false;
    }
    try {
      await client.callOp(tendersSetStage, { tenderId: m.itemId, stage: to as 'repere' | 'etude' | 'preparation' });
      await reread([from, to]);
      return true;
    } catch (e) {
      setRefusal(e);
      toast.warning(label(mk('board.moveRefused')));
      await reread([from, to]);
      return false;
    }
  };
  const failed = columns.find((c) => c.isError);
  const pending = columns.some((c) => c.isPending);
  const empty = !pending && columns.every((c) => (c.data?.rows.length ?? 0) === 0);
  const cols: BoardColumn<TenderRow>[] = BOARD_STAGES.map((s, i) => {
    const sum = agg.data?.byStage.find((x) => x.stage === s);
    return {
      id: s,
      items: (columns[i]?.data?.rows ?? []) as TenderRow[],
      head: (
        <header className="o-mp-col__head" data-stage={s}>
          <span className="o-mp-col__title">{label(stageKey(s))}</span>
          {/* "…" while the totals load; a stage with no tender then has no count at all */}
          {(sum || !agg.data) && (
            <span className="o-mp-col__count" data-zero={(sum?.count ?? 0) === 0 || undefined}>
              <bdi dir="ltr">{sum ? sum.count : '…'}</bdi>
            </span>
          )}
          {sum && sum.estimateCentimes > 0 && (
            <span className="o-mp-col__sum">
              <Money centimes={sum.estimateCentimes} wrapCurrency />
            </span>
          )}
        </header>
      ),
    };
  });
  return (
    <div className="o-mp-board" data-bureau={showStubs() ? undefined : 'pipeline'}>
      <ViewControlPanel search={TENDER_SEARCH} prefsKey={TENDERS_LIST.key} showNew={canWrite} newPath={`${BASE}?new=1`} />
      <NewTenderHost />
      <div className={showStubs() ? 'o-content o-mp-board-content' : 'o-content o-mp-board-content tender-workboard'}>
        <TenderOverview />
        {failed && <ErrorState error={failed.error} onRetry={() => columns.forEach((c) => void c.refetch())} />}
        <Refusal error={refusal} keys={TENDER} />
        {pending ? <Loading rows={4} /> : empty && !failed ? <Empty title={label(mk('board.emptyTitle'))} help={label(mk(a.state.search.length || a.state.filters?.length ? 'board.emptyFiltered' : canWrite ? 'board.emptyHelp' : 'board.emptyReadOnly'))} /> : null}
        {!pending && <DragBoard columns={cols} idOf={(t) => t.id} card={(t) => <TenderCard t={t} />} columnLabel={(id) => label(stageKey(id as Stage))} canDrag={canWrite} touchHold={!showStubs()} onMove={move} />}
      </div>
    </div>
  );
}

/** M-MP-01: the drag board instead of the generic cards (the kanban view draws `board`). */
export const TENDERS_KANBAN = defineKanban({
  list: TENDERS_LIST,
  title: (r) => r.reference,
  subtitle: (r) => r.buyerName,
  board: TenderBoard,
});

// ---- create dialog -------------------------------------------------------------------------------------

function NewTenderHost() {
  const [params, setParams] = useSearchParams();
  if (params.get('new') !== '1') return null;
  const close = () => {
    const next = new URLSearchParams(params);
    next.delete('new');
    setParams(next, { replace: true });
  };
  return <NewTenderDialog onClose={close} />;
}

type Missing = Partial<Record<'reference' | 'buyer' | 'object' | 'url' | 'deadline' | 'estimate' | 'caution', true>>;

export function NewTenderDialog({ onClose }: { onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [f, setF] = useState({ url: '', reference: '', buyer: '', object: '', nature: 'travaux', deadline: '', estimate: '', caution: '' });
  const [buyer, setBuyer] = useState<BuyerChoice>(NO_BUYER);
  const made = useRef<string | null>(null);
  const [bad, setBad] = useState<Missing>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const sending = useRef(false);
  const [eventKey] = useState(() => `tender.new:${crypto.randomUUID()}`);
  const set = (k: keyof typeof f) => (v: string) => (setF((x) => ({ ...x, [k]: v })), setBad((b) => ({ ...b, [k]: undefined })));
  const pickBuyer = (c: BuyerChoice) => {
    setBuyer(c);
    // the typed buyer name follows a chosen customer while it is empty or was the previous customer's
    if (c.kind === 'customer') setF((x) => ({ ...x, buyer: x.buyer.trim() === '' || (buyer.kind === 'customer' && x.buyer === buyer.name) ? c.name : x.buyer }));
    setBad((b) => ({ ...b, buyer: undefined }));
  };
  const create = async () => {
    const deadline = parseLocalText(f.deadline);
    const estimate = f.estimate.trim() ? parseMoney(f.estimate) : null;
    const caution = f.caution.trim() ? parseMoney(f.caution) : null;
    const b: Missing = {};
    if (!f.reference.trim()) b.reference = true;
    if (!f.buyer.trim()) b.buyer = true;
    if (!f.object.trim()) b.object = true;
    if (f.url.trim() && !PortalUrl.safeParse(f.url.trim()).success) b.url = true;
    if (deadline === 'invalid') b.deadline = true;
    if (f.estimate.trim() && estimate === null) b.estimate = true;
    if (f.caution.trim() && caution === null) b.caution = true;
    setBad(b);
    if (Object.keys(b).length > 0 || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const customerId = await buyerId(client, buyer, made);
      const content = {
        reference: f.reference.trim(),
        buyerName: f.buyer.trim(),
        object: f.object.trim(),
        nature: f.nature as (typeof NATURES)[number],
        ...(customerId ? { buyerCustomerId: customerId } : {}),
        ...(f.url.trim() ? { portalUrl: f.url.trim() } : {}),
        ...(deadline ? { submissionDeadline: deadline } : {}),
        ...(estimate !== null ? { estimateCentimes: estimate } : {}),
        ...(caution !== null ? { cautionCentimes: caution } : {}),
      };
      const { id } = await withTenderEvent(eventKey, (clientEventId) => client.callOp(tendersCreate, { clientEventId, ...content }));
      // 0214: the same link through tenders.set_buyer marks the customer a public buyer (idempotent; create alone does not)
      if (customerId) await client.callOp(tendersSetBuyer, { tenderId: id, customerId });
      await queryClient.invalidateQueries();
      onClose();
      void navigate(`${BASE}/${id}`);
    } catch (e) {
      setError(e);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const err = (k: keyof Missing, key = 'views:form.required') =>
    bad[k] ? (
      <p className="o-field__error" role="alert">
        {label(key as never)}
      </p>
    ) : null;
  return (
    <Dialog
      title={label(mk('create.title'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('create.submit')), primary: true, onClick: () => void create(), disabled: busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-mp-dialog__text o-mp-muted">{label(mk('create.help'))}</p>
      <Row labelKey={mk('fields.portalUrl')} hint={mk('create.urlHint')} info={label(mk('create.urlInfo'))}>
        {(id) => <input id={id} className="o-field__input" dir="ltr" inputMode="url" placeholder={label(mk('create.urlPlaceholder'))} aria-invalid={bad.url || undefined} value={f.url} onChange={(e) => set('url')(e.target.value)} />}
      </Row>
      {err('url', mk('create.urlInvalid'))}
      <Row labelKey={mk('fields.reference')}>{(id) => <input id={id} className="o-field__input" aria-invalid={bad.reference || undefined} value={f.reference} onChange={(e) => set('reference')(e.target.value)} />}</Row>
      {err('reference')}
      <Row labelKey={mk('fields.buyer')}>{(id) => <input id={id} className="o-field__input" aria-invalid={bad.buyer || undefined} value={f.buyer} onChange={(e) => set('buyer')(e.target.value)} />}</Row>
      {err('buyer')}
      <BuyerPicker value={buyer} onChange={pickBuyer} suggestName={f.buyer} />
      <Row labelKey={mk('fields.object')}>{(id) => <textarea id={id} className="o-field__input o-field__textarea" aria-invalid={bad.object || undefined} value={f.object} onChange={(e) => set('object')(e.target.value)} />}</Row>
      {err('object')}
      <Row labelKey={mk('fields.nature')}>
        {(id) => (
          <select id={id} className="o-field__input" value={f.nature} onChange={(e) => set('nature')(e.target.value)}>
            {NATURES.map((x) => (
              <option key={x} value={x}>
                {label(mk(`nature.${x}`))}
              </option>
            ))}
          </select>
        )}
      </Row>
      <Row labelKey={mk('fields.deadline')} hint={mk('fields.localHint')}>
        {(id) => <LocalInput id={id} value={f.deadline} invalid={bad.deadline} onChange={set('deadline')} />}
      </Row>
      {err('deadline', mk('fields.localInvalid'))}
      <Row labelKey={mk('fields.estimate')}>{(id) => <input id={id} className="o-field__input" inputMode="decimal" aria-invalid={bad.estimate || undefined} value={f.estimate} onChange={(e) => set('estimate')(e.target.value)} />}</Row>
      {err('estimate', 'views:form.invalidAmount')}
      <Row labelKey={mk('fields.caution')}>{(id) => <input id={id} className="o-field__input" inputMode="decimal" aria-invalid={bad.caution || undefined} value={f.caution} onChange={(e) => set('caution')(e.target.value)} />}</Row>
      {err('caution', 'views:form.invalidAmount')}
      <Refusal error={error} keys={NEW_TENDER} />
    </Dialog>
  );
}

// ---- M-MP-10 form --------------------------------------------------------------------------------------

export interface TenderDraft {
  reference: string;
  buyerName: string;
  object: string;
  nature: string;
  procedure: string;
  portalUrl: string;
  deadline: string;
  opening: string;
  siteVisit: string;
  questions: string;
  estimate: string;
  caution: string;
  place: string;
  qualification: string;
  validity: string;
  responsible: Option | null;
  openingPlace: string;
  agrements: string;
  variant: string;
}

const money = (c: number | null) => (c === null ? '' : moneyInput(c));

export function tenderDraft(r: Tender | null): TenderDraft {
  return {
    reference: r?.reference ?? '',
    buyerName: r?.buyerName ?? '',
    object: r?.object ?? '',
    nature: r?.nature ?? 'travaux',
    procedure: r?.procedure ?? '',
    portalUrl: r?.portalUrl ?? '',
    deadline: localText(r?.submissionDeadlineLocal ?? null),
    opening: localText(r?.openingLocal ?? null),
    siteVisit: localText(r?.siteVisitLocal ?? null),
    questions: localText(r?.questionsDeadlineLocal ?? null),
    estimate: money(r?.estimateCentimes ?? null),
    caution: money(r?.cautionCentimes ?? null),
    place: r?.place ?? '',
    qualification: r?.qualificationText ?? '',
    validity: r?.offerValidityDays === null || r?.offerValidityDays === undefined ? '' : String(r.offerValidityDays),
    responsible: r?.responsibleUserId ? { value: r.responsibleUserId, label: r.responsibleName ?? '' } : null,
    openingPlace: r?.openingPlace ?? '',
    agrements: r?.agrements ?? '',
    variant: variantText(r?.variant),
  };
}

const LOCAL_FIELDS = [
  ['deadline', 'submissionDeadline'],
  ['opening', 'openingAt'],
  ['siteVisit', 'siteVisitAt'],
  ['questions', 'questionsDeadline'],
] as const;

/** The fields that changed, as tenders.update takes them (a key absent = unchanged). Times stay text. */
export function tenderFields(d: TenderDraft, r: Tender | null): Record<string, unknown> {
  const b = tenderDraft(r);
  const f: Record<string, unknown> = {};
  const text = (k: keyof TenderDraft, out: string, nullable = true) => {
    const v = String(d[k] ?? '').trim();
    if (v !== String(b[k] ?? '').trim()) f[out] = v === '' && nullable ? null : v;
  };
  text('reference', 'reference', false);
  text('buyerName', 'buyerName', false);
  text('object', 'object', false);
  if (d.nature !== b.nature) f.nature = d.nature;
  if (d.procedure !== b.procedure) f.procedure = d.procedure || null;
  text('portalUrl', 'portalUrl');
  for (const [k, out] of LOCAL_FIELDS) if (d[k].trim() !== b[k]) f[out] = parseLocalText(d[k]);
  if (d.estimate.trim() !== b.estimate) f.estimateCentimes = d.estimate.trim() ? parseMoney(d.estimate) : null;
  if (d.caution.trim() !== b.caution) f.cautionCentimes = d.caution.trim() ? parseMoney(d.caution) : null;
  text('place', 'place');
  text('qualification', 'qualificationText');
  if (d.validity.trim() !== b.validity) f.offerValidityDays = d.validity.trim() ? Number(normalizeNumberText(d.validity)) : null;
  if ((d.responsible?.value ?? null) !== (b.responsible?.value ?? null)) f.responsibleUserId = d.responsible?.value ?? null;
  text('openingPlace', 'openingPlace');
  text('agrements', 'agrements');
  if (d.variant !== b.variant) f.variant = variantValue(d.variant);
  return f;
}

const memberSource: Many2OneSource = {
  useOptions(text) {
    const q = useOp(membersPick, { q: text.trim() || null });
    return { options: (q.data ?? []).map((m) => ({ value: m.userId, label: m.displayName })), loading: q.isPending };
  },
};
function useNatureOptions(): Option[] {
  const label = useLabel();
  return NATURES.map((x) => ({ value: x, label: label(mk(`nature.${x}`)) }));
}
function useVariantOptions(): Option[] {
  const label = useLabel();
  return [
    { value: 'oui', label: label(mk('variant.oui')) },
    { value: 'non', label: label(mk('variant.non')) },
  ];
}
function useProcedureOptions(): Option[] {
  const label = useLabel();
  return PROCEDURES.map((x) => ({ value: x, label: label(mk(`procedure.${x}`)) }));
}

type TF = FieldDef<TenderDraft, Tender>;
const char = (id: keyof TenderDraft, labelKey: string, o: Partial<TF> = {}): TF => ({ id, labelKey: mk(labelKey), widget: 'char', get: (d) => d[id], set: (d, v) => ({ ...d, [id]: String(v ?? '') }), ...o });
const localField = (id: keyof TenderDraft, labelKey: string, readOnly: (r: Tender | null) => boolean): TF => char(id, labelKey, { placeholderKey: mk('fields.localPlaceholder'), readOnly });
const dh = () => mt('fields.dh');
const fa = (id: string, o: Partial<FormAction<Tender>> = {}): FormAction<Tender> => ({ id, labelKey: mk(`actions.${id}`), ...o });

export function tenderActions(r: Tender | null): FormAction<Tender>[] {
  if (!r) return [];
  const which = tenderButtons(r);
  const out: FormAction<Tender>[] = [];
  if (which.includes('go')) out.push(fa('go', { primary: r.stage !== 'preparation', confirm: { titleKey: mk('go.title'), bodyKey: mk('go.body') }, run: (c, rec) => c.callOp(tendersDecideGo, { tenderId: rec.id, go: true, note: null }), reloadOnDecided: true }));
  if (which.includes('nogo')) out.push(fa('nogo', { destructive: true, dialog: NoGoDialog }));
  if (which.includes('requestCheck'))
    out.push(
      fa('requestCheck', {
        run: (c, rec) => c.callOp(tendersRequestCheck, { tenderId: rec.id }),
        doneKey: mk('check.asked'),
        reloadOnDecided: true,
        errorKeys: { tender_not_ready: mk('errors.check_not_ready'), deadline_passed: mk('errors.deadline_passed'), check_required: mk('errors.tender_check') },
      }),
    );
  if (which.includes('file')) out.push(fa('file', { primary: true, dialog: FileDialog }));
  if (which.includes('won')) out.push(fa('won', { primary: true, dialog: WonDialog }));
  if (which.includes('lost')) out.push(fa('lost', { destructive: true, dialog: LostDialog }));
  // MP3: a won tender becomes a contract (its won lines frozen, the project, the prepared definitive caution)
  if (r.stage === 'gagne' && r.canManage && r.contractId === null) out.push(fa('createContract', { primary: true, needs: ['contracts.manage'], dialog: NewContractDialog }));
  // C1b: the next steps of a won tender open the new project / quote form filled from it (nothing written before Enregistrer)
  if (r.stage === 'gagne' && r.projectId === null) out.push(fa('createProject', { needs: ['projects.manage'], dialog: CreateProjectDialog }));
  if (r.stage === 'gagne') out.push(fa('createQuote', { needs: ['sales.manage'], dialog: CreateQuoteDialog }));
  // MP1b: the server's bordereau des prix / détail estimatif (kind tender, tenders.view: every reader may print;
  // the draft / ANNULÉ marks, figures and amounts in words are the server's). Opens in a new tab to read or print.
  out.push(fa('printBordereau', { pdf: 'tender', needs: ['tenders.view'] }));
  if (which.includes('cancel')) out.push(fa('cancel', { destructive: true, dialog: CancelDialog }));
  return out;
}

/** Cautions filtered to one tender: guarantees.list search field 'tender' (its reference). */
export const tenderCautionsPath = (reference: string) => `/a/marches/cautions?q=${encodeURIComponent(`tender:${reference}`)}`;

export function tenderSmartButtons(r: Tender): SmartButton[] {
  return [
    { id: 'documents', labelKey: mk('smart.documents'), count: r.documentCount, icon: 'document', ...(r.driveFolderId ? { to: `/a/documents/documents?ws=${r.driveFolderId}`, needs: ['drive.view'] as const } : { inert: true }) },
    // L11: the cautions of this tender (the list's "Appel d'offres" search facet: the reference, removable)
    { id: 'caution', labelKey: mk('smart.caution'), count: r.guaranteeCount, icon: 'invoice', to: tenderCautionsPath(r.reference) },
  ];
}

const locked = (r: Tender | null) => r !== null && isReadOnly(r.stage);

/** 0506: a fact copied from the notice on "Suivre", read-only; not drawn when the tender has none. */
const fromNotice = (id: string, labelKey: string, value: (r: Tender) => string | null, o: Partial<TF> = {}): TF => ({
  id,
  labelKey: mk(labelKey),
  widget: 'char',
  get: (_d, r) => (r ? (value(r) ?? '') : ''),
  readOnly: () => true,
  hidden: (r) => r === null || value(r) === null,
  ...o,
});
const NOTICE_LEFT: TF[] = [fromNotice('published', 'fields.published', (r) => (r.publishedLocal ? localText(r.publishedLocal) : null)), fromNotice('noticeType', 'fields.noticeType', (r) => r.noticeType)];
const NOTICE_RIGHT: TF[] = [
  fromNotice('activityDomains', 'fields.activityDomains', (r) => r.activityDomains, { widget: 'text' }),
  fromNotice('plansPrice', 'fields.plansPrice', (r) => (r.plansPriceCentimes === null ? null : moneyInput(r.plansPriceCentimes)), { suffix: dh }),
];
/** 0215: after filing the opening (date, place) may still move (a postponed opening), and the responsible. */
const filed = (r: Tender | null) => r !== null && r.stage === 'depose';
const lockedAfterFiling = (r: Tender | null) => locked(r) && !filed(r);

export const TENDER_FORM: FormDef<Tender, TenderDraft> = {
  key: 'marches.tender.form',
  editNeeds: ['tenders.manage'],
  newPath: `${BASE}?new=1`,
  useRecord(rid) {
    const q = useOp(tendersGet, { tenderId: rid ?? NO_ID }, { enabled: rid !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  chatter: (r) => ({ recordType: 'tender', recordId: r.id }),
  titleLabelKey: mk('fields.reference'),
  titleField: char('reference', 'fields.reference', { required: true, readOnly: locked }),
  title: (r) => r?.reference ?? null,
  toDraft: tenderDraft,
  validate: (d) => {
    const e: Record<string, 'required' | 'invalidNumber' | 'invalidAmount'> = {};
    if (!d.reference.trim()) e.reference = 'required';
    if (!d.buyerName.trim()) e.buyerName = 'required';
    if (!d.object.trim()) e.object = 'required';
    for (const [k] of LOCAL_FIELDS) if (parseLocalText(d[k]) === 'invalid') e[k] = 'invalidNumber';
    if (d.estimate.trim() && parseMoney(d.estimate) === null) e.estimate = 'invalidAmount';
    if (d.caution.trim() && parseMoney(d.caution) === null) e.caution = 'invalidAmount';
    if (d.validity.trim() && !/^\d{1,4}$/.test(normalizeNumberText(d.validity))) e.validity = 'invalidNumber';
    if (d.portalUrl.trim() && !PortalUrl.safeParse(d.portalUrl.trim()).success) e.portalUrl = 'invalidNumber';
    return e;
  },
  async save(client, d, r) {
    if (!r) throw new Error('tenders are created by the dialog');
    const fields = tenderFields(d, r);
    if (Object.keys(fields).length > 0) await client.callOp(tendersUpdate, { tenderId: r.id, fields: fields as OpInput<typeof tendersUpdate>['fields'] });
    return r.id;
  },
  saveErrorKeys: { ...NEW_TENDER, invalid_event: mk('errors.invalid_event') },
  canEdit: (r) => r !== null && r.canManage && (!isReadOnly(r.stage) || r.stage === 'depose'),
  notice: BuyerNotice,
  status: (r) => r?.stage ?? 'repere',
  steps: (['repere', 'etude', 'preparation', 'depose', 'gagne'] as const).map((s) => ({ id: s, labelKey: stageKey(s) })),
  extraSteps: [
    { id: 'perdu', labelKey: stageKey('perdu') },
    { id: 'annule', labelKey: stageKey('annule') },
  ],
  banner: (r) => {
    if (r.submittedLateEntry) return { tone: 'warning', labelKey: mk('banner.late'), text: mt('banner.late', { note: r.submittedNote ?? '' }) };
    if (r.stage === 'annule') return { tone: 'danger', labelKey: mk('banner.cancelled'), text: mt('banner.cancelled', { reason: r.cancelReason ?? '' }) };
    if (r.checkState === 'rejected') return { tone: 'danger', labelKey: mk('banner.rejected') };
    // MP1b (0103 checkRedo): an approved revision was edited since; the new one was never asked
    if (r.checkState === 'none' && r.checkRedo && !isReadOnly(r.stage)) return { tone: 'warning', labelKey: mk('banner.redo') };
    if (r.stage === 'depose') return { tone: 'info', labelKey: mk('banner.filed') };
    return null;
  },
  smartButtons: tenderSmartButtons,
  actions: (r) => tenderActions(r),
  // Excel import of the bordereau des prix (plan T7: tender_lines.import, pack)
  gear: (r) => (r && r.canManage && !isReadOnly(r.stage) ? importActions<Tender>('tender_lines') : []),
  left: [
    char('buyerName', 'fields.buyer', { required: true, readOnly: locked }),
    char('object', 'fields.object', { required: true, readOnly: locked, widget: 'text' }),
    { id: 'nature', labelKey: mk('fields.nature'), widget: 'selection', useOptions: useNatureOptions, get: (d) => d.nature, set: (d, v) => ({ ...d, nature: String(v ?? 'travaux') }), readOnly: locked } satisfies TF,
    { id: 'procedure', labelKey: mk('fields.procedure'), widget: 'selection', useOptions: useProcedureOptions, get: (d) => d.procedure, set: (d, v) => ({ ...d, procedure: String(v ?? '') }), readOnly: locked } satisfies TF,
    char('portalUrl', 'fields.portalUrl', { readOnly: locked, placeholderKey: mk('create.urlPlaceholder') }),
  ],
  right: [
    localField('deadline', 'fields.deadline', locked),
    char('estimate', 'fields.estimate', { suffix: dh, readOnly: locked }),
    char('caution', 'fields.caution', { suffix: dh, readOnly: locked }),
    { id: 'responsible', labelKey: mk('fields.responsible'), widget: 'many2one', source: memberSource, get: (d) => d.responsible, set: (d, v) => ({ ...d, responsible: (v as Option | null) ?? null }), readOnly: lockedAfterFiling } satisfies TF,
  ],
  tabs: [
    { id: 'resume', labelKey: mk('tabs.summary'), panel: SummaryPanel },
    {
      id: 'details',
      labelKey: mk('tabs.details'),
      left: [
        localField('opening', 'fields.opening', lockedAfterFiling),
        char('openingPlace', 'fields.openingPlace', { readOnly: lockedAfterFiling }),
        localField('siteVisit', 'fields.siteVisit', locked),
        localField('questions', 'fields.questions', locked),
        char('place', 'fields.place', { readOnly: locked }),
        ...NOTICE_LEFT,
      ],
      right: [
        char('qualification', 'fields.qualification', { widget: 'text', readOnly: locked }),
        char('agrements', 'fields.agrements', { widget: 'text', readOnly: locked }),
        { id: 'variant', labelKey: mk('fields.variant'), widget: 'selection', useOptions: useVariantOptions, get: (d) => d.variant, set: (d, v) => ({ ...d, variant: String(v ?? '') }), readOnly: locked } satisfies TF,
        char('validity', 'fields.validity', { suffix: () => mt('fields.days'), readOnly: locked }),
        ...NOTICE_RIGHT,
      ],
    },
    { id: 'lots', labelKey: mk('tabs.lots'), panel: LotsPanel },
    { id: 'dossier', labelKey: mk('tabs.papers'), panel: PapersPanel },
    { id: 'bordereau', labelKey: mk('tabs.lines'), panel: BordereauPanel },
    // Marchés AI (0141): read the tender file, go / no-go advice, the AI proposals of the tender
    { id: 'ia', labelKey: mk('tabs.ai'), panel: AiPanel },
    { id: 'resultat', labelKey: mk('tabs.result'), panel: ResultPanel, when: (r) => r !== null && (r.stage === 'depose' || r.stage === 'gagne' || r.stage === 'perdu' || r.stage === 'annule') },
  ],
};

// ---- small dialogs -------------------------------------------------------------------------------------

/** No-go: the tender is cancelled and its provisoires released (tenders.decide_go go=false). */
function NoGoDialog({ rec, onClose }: { rec: Tender; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [note, setNote] = useState('');
  return (
    <Dialog
      title={label(mk('nogo.title'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('actions.nogo')), destructive: true, onClick: () => void w.run(() => client.callOp(tendersDecideGo, { tenderId: rec.id, go: false, note: note.trim() || null }), onClose), disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-mp-dialog__text">{label(mk('nogo.body'))}</p>
      <Row labelKey={mk('nogo.note')}>{(id) => <textarea id={id} className="o-field__input o-field__textarea" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</Row>
      <Refusal error={w.error} keys={TENDER} />
    </Dialog>
  );
}

/** Annuler: a reason is required (tenders.cancel); the provisoires are released. */
function CancelDialog({ rec, onClose }: { rec: Tender; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  const submit = () => {
    if (!reason.trim()) {
      setMissing(true);
      return;
    }
    void w.run(() => client.callOp(tendersCancel, { tenderId: rec.id, reason: reason.trim() }), onClose);
  };
  return (
    <Dialog
      title={label(mk('cancel.title'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('actions.cancel')), destructive: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={mk('cancel.reason')}>{(id) => <textarea id={id} className="o-field__input o-field__textarea" maxLength={500} value={reason} onChange={(e) => (setReason(e.target.value), setMissing(false))} />}</Row>
      {missing && (
        <p className="o-field__error" role="alert">
          {label('views:form.required')}
        </p>
      )}
      <Refusal error={w.error} keys={TENDER} />
    </Dialog>
  );
}

