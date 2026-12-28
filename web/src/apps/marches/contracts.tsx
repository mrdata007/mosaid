// Marchés › Marchés (MP3, spec 2026-11-19 "Web"): M-MP-20 list and board by status, M-MP-21 contract form, the
// "Créer le marché" dialog of a won tender. The form: statusbar Notifié › En cours › Réception provisoire ›
// Réception définitive › Soldé (Ajourné / Résilié when in them; they follow the service orders and receptions, the
// server moves them); smart buttons Projet · Décomptes · Factures · Cautions (the server's counts); tabs Conditions
// (the terms, edited in place, "Demander la vérification"), Bordereau, Ordres de service, Attachements, Décomptes,
// Avenants, Cautions, Réceptions, Paiements (contract-panels.tsx). Every amount and date is the server's: the web
// formats them only. Writes that create a record carry a clientEventId by the rule of events.ts (comptabilité
// money.tsx: one per dialog, kept for the retry). Rights are the server's (canManage / canPost).
import { contractsCreateFromTender, contractsGet, contractsList, contractsRequestTermsCheck, contractsSetStatus, contractsUpdate, contractsUpdateTerms, tendersSetBuyer, type OpInput } from '@erp/contract';
import { useQueries } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useApiClient, useOp, opKey } from '../../api/query';
import { useQueryClient } from '@tanstack/react-query';
import { Money } from '../../i18n/Money';
import type { Status } from '../../mosaid/Shape';
import { useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { showStubs } from '../../views/replica';
import type { FieldDef, FormAction, FormDef, Option, SmartButton } from '../../views/form/types';
import { dateText, parseDateText } from '../../views/form/parse';
import { DragBoard, type BoardColumn } from '../../views/kanban/DragBoard';
import { defineKanban } from '../../views/kanban/types';
import { codeGroups } from '../../views/list/group-label';
import { defineList, type BadgeTone, type ColumnDef, type RowOf } from '../../views/list/types';
import { toListQuery } from '../../views/search/model';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { ViewControlPanel } from '../../views/ViewControlPanel';
import { AmendmentsPanel, AttachementsPanel, ContractDecomptesPanel, ContractGuaranteesPanel, ContractLinesPanel, ContractPaymentsPanel, NewDecompteDialog, ReceptionsPanel, ServiceOrdersPanel } from './contract-panels';
import { CONTRACT_EXTRA_STEPS, CONTRACT_STATUSES, CONTRACT_STEPS, contractButtons, parseDays, partyKey, perMilleText, bpText, TERM_SETS, termsChanges, termsDraft, termsErrors, type Contract, type ContractStatus, type TermsDraft } from './contract-logic';
import { BuyerPicker, buyerId, NO_BUYER, type BuyerChoice } from './buyer';
import { withTenderEvent } from './events';
import type { Tender } from './logic';
import { mk, mt, Refusal, Row, useWrite } from './ui';
import { CONTRACT_WINDOWS } from './refusals';

type CRow = RowOf<typeof contractsList>;
const NO_ID = '00000000-0000-4000-8000-000000000000';
export const C_BASE = '/a/marches/contrats';
export const STATUS_TONE: Record<ContractStatus, BadgeTone> = { notifie: 'info', en_cours: 'primary', ajourne: 'warning', recu_provisoire: 'success', recu_definitif: 'success', solde: 'neutral', resilie: 'danger' };
const STATUS_SHAPE: Record<ContractStatus, Status> = { notifie: 'info', en_cours: 'info', ajourne: 'warn', recu_provisoire: 'ok', recu_definitif: 'ok', solde: 'ok', resilie: 'danger' };
export const contractStatusKey = (s: string) => mk(`contractStatus.${s}`);
const statusBadge = (r: { status: ContractStatus }) => ({ tone: STATUS_TONE[r.status], s: STATUS_SHAPE[r.status], labelKey: contractStatusKey(r.status) });

export const CONTRACT_SEARCH = {
  filters: [
    ...CONTRACT_STATUSES.map((s) => ({ id: s, labelKey: mk(`filterSets.contract.${s}`), group: 1 })),
    { id: 'public', labelKey: mk('filterSets.client.public'), group: 2 },
    { id: 'private', labelKey: mk('filterSets.client.private'), group: 2 },
    { id: 'late', labelKey: mk('contract.filterLate'), group: 3 },
  ],
  groupBys: [
    { id: 'status', labelKey: mk('contract.status') },
    { id: 'client_kind', labelKey: mk('contract.clientKind') },
    { id: 'customer', labelKey: mk('contract.customer') },
    { id: 'nature', labelKey: mk('fields.nature') },
  ],
  searchFields: [
    { id: 'number', labelKey: mk('contract.number') },
    { id: 'object', labelKey: mk('fields.object') },
    { id: 'customer', labelKey: mk('contract.customer') },
  ],
  defaultFilters: [],
  maxGroupBys: 1,
};

/** M-MP-20: N° · Client · Objet · Notifié le · Montant actuel TTC · Facturé TTC · Fin prévue · Retard · Statut. */
export const CONTRACTS_LIST = defineList({
  op: contractsList,
  key: 'marches.contracts',
  phoneOrder: ['object', 'number', 'invoiced', 'current', 'status', 'customer'],
  rowId: (r: CRow) => r.id,
  columns: [
    { id: 'number', labelKey: mk('contract.number'), widget: 'text', value: (r: CRow) => r.number, sort: 'number', strong: true, width: 120 },
    { id: 'customer', labelKey: mk('contract.customer'), widget: 'text', value: (r: CRow) => r.customerName, width: 180 },
    { id: 'object', labelKey: mk('fields.object'), widget: 'text', value: (r: CRow) => r.object, grow: true },
    { id: 'kind', labelKey: mk('contract.clientKind'), widget: 'text', value: (r: CRow) => mt(`clientKind.${r.clientKind}`), width: 90, optional: 'show' },
    { id: 'notified', labelKey: mk('contract.approvalNotifiedOn'), widget: 'date', value: (r: CRow) => r.approvalNotifiedOn, sort: 'notified', width: 120, optional: 'show' },
    { id: 'current', labelKey: mk('contract.currentTtc'), widget: 'money', value: (r: CRow) => r.currentTtcCentimes, sort: 'amount', width: 150 },
    { id: 'invoiced', labelKey: mk('contract.invoicedTtc'), widget: 'money', value: (r: CRow) => r.invoicedTtcCentimes, width: 150, optional: 'show' },
    { id: 'end', labelKey: mk('contract.plannedEndOn'), widget: 'date', value: (r: CRow) => r.plannedEndOn, width: 120, optional: 'show' },
    { id: 'late', labelKey: mk('contract.daysLate'), widget: 'text', value: (r: CRow) => (r.daysLate > 0 ? mt('contract.lateDays', { count: r.daysLate }) : ''), danger: (r: CRow) => r.daysLate > 0, width: 110 },
    { id: 'status', labelKey: mk('contract.status'), widget: 'badge', value: (r: CRow) => r.status, badge: statusBadge, width: 160 },
  ] as ColumnDef<CRow>[],
  search: CONTRACT_SEARCH,
  groupLabel: codeGroups({ client_kind: mk('clientKind'), nature: mk('nature') }),
  sortFields: ['number', 'created', 'notified', 'amount'],
  defaultSort: { field: 'created', dir: 'desc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  // a contract is born from a won tender ("Créer le marché" on its form)
  noCreate: true,
});

// ---- board by status ------------------------------------------------------------------------------------

function contractColumnInput(base: ReturnType<typeof toListQuery>, status: string): OpInput<typeof contractsList> {
  const filters = ((base.filters as string[] | undefined) ?? []).filter((f) => f === 'public' || f === 'private' || f === 'late') as OpInput<typeof contractsList>['filters'];
  return { ...(base as OpInput<typeof contractsList>), filters, groupBy: 'status', groupKey: { value: status }, offset: 0, limit: 80 };
}

function ContractCard({ c }: { c: CRow }) {
  const label = useLabel();
  return (
    <article className="o-mp-card" aria-label={c.number}>
      <div className="o-mp-card__top">
        <Link className="o-mp-card__title" to={`${C_BASE}/${c.id}`}>
          {c.number}
        </Link>
        {c.daysLate > 0 && (
          <span className="o-mp-chip" data-tone="red">
            {mt('contract.lateDays', { count: c.daysLate })}
          </span>
        )}
      </div>
      <span className="o-mp-card__buyer">{c.customerName}</span>
      <span className="o-mp-card__object">{c.object}</span>
      <span className="o-mp-card__amount" title={label(mk('contract.currentTtc'))}>
        <Money centimes={c.currentTtcCentimes} />
      </span>
      <dl className="o-mp-card__facts">
        <div>
          <dt>{label(mk('contract.invoicedTtc'))}</dt>
          <dd>
            <Money centimes={c.invoicedTtcCentimes} />
          </dd>
        </div>
        {c.plannedEndOn && (
          <div>
            <dt>{label(mk('contract.plannedEndOn'))}</dt>
            <dd dir="ltr">{dateText(c.plannedEndOn)}</dd>
          </div>
        )}
      </dl>
      <div className="o-mp-card__bottom">
        <span className="o-mp-muted">{mt(`clientKind.${c.clientKind}`)}</span>
      </div>
    </article>
  );
}

const BOARD_STATUSES = CONTRACT_STATUSES.filter((s) => s !== 'resilie');

/** M-MP-20 board: one column per status (read only: the status follows the service orders and receptions). */
export function ContractBoard() {
  const label = useLabel();
  const a = useAction();
  const client = useApiClient();
  const base = toListQuery(CONTRACT_SEARCH, a.state, { sortFields: CONTRACTS_LIST.sortFields, defaultSort: CONTRACTS_LIST.defaultSort, pageSize: 80 });
  const columns = useQueries({ queries: BOARD_STATUSES.map((s) => ({ queryKey: opKey(contractsList, contractColumnInput(base, s)), queryFn: () => client.callOp(contractsList, contractColumnInput(base, s)) })) });
  const failed = columns.find((c) => c.isError);
  const pending = columns.some((c) => c.isPending);
  const empty = !pending && columns.every((c) => (c.data?.rows.length ?? 0) === 0);
  const cols: BoardColumn<CRow>[] = BOARD_STATUSES.map((s, i) => ({
    id: s,
    items: (columns[i]?.data?.rows ?? []) as CRow[],
    head: (
      <header className="o-mp-col__head" data-stage={s}>
        <span className="o-mp-col__title">{label(contractStatusKey(s))}</span>
        <span className="o-mp-col__count" data-zero={(columns[i]?.data?.total ?? 0) === 0 || undefined}>
          {columns[i]?.data?.total ?? 0}
        </span>
      </header>
    ),
  }));
  return (
    <div className="o-mp-board" data-bureau={showStubs() ? undefined : 'pipeline'}>
      <ViewControlPanel search={CONTRACT_SEARCH} prefsKey={CONTRACTS_LIST.key} showNew={false} />
      <div className="o-content o-mp-board-content">
        {failed && <ErrorState error={failed.error} onRetry={() => columns.forEach((c) => void c.refetch())} />}
        {pending ? <Loading rows={4} /> : empty && !failed ? <Empty title={label(mk('contract.emptyTitle'))} help={label(mk('contract.emptyHelp'))} /> : null}
        {!pending && <DragBoard columns={cols} idOf={(c) => c.id} card={(c) => <ContractCard c={c} />} columnLabel={(id) => label(contractStatusKey(id))} canDrag={false} onMove={async () => false} />}
      </div>
    </div>
  );
}

export const CONTRACTS_KANBAN = defineKanban({
  list: CONTRACTS_LIST,
  title: (r) => r.number,
  amount: (r) => r.currentTtcCentimes,
  subtitle: (r) => r.customerName,
  badge: statusBadge,
  board: ContractBoard,
});

// ---- "Créer le marché" on a won tender ------------------------------------------------------------------

/** contracts.create_from_tender: number, notification date, execution days, term set (one event per dialog). */
export function NewContractDialog({ rec, onClose }: { rec: Tender; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [f, setF] = useState({ number: '', notified: '', days: '', termSet: '' });
  const [bad, setBad] = useState<Partial<Record<'number' | 'notified' | 'days' | 'buyer', true>>>({});
  // S1-2: a tender without its buyer customer asks for it first (tenders.set_buyer), never a bare invalid_event
  const needsBuyer = rec.buyerCustomerId === null;
  const [buyer, setBuyer] = useState<BuyerChoice>(NO_BUYER);
  const made = useRef<string | null>(null);
  const linked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const sending = useRef(false);
  const [eventKey] = useState(() => `contract.new:${crypto.randomUUID()}`);
  const set = (k: keyof typeof f) => (v: string) => (setF((x) => ({ ...x, [k]: v })), setBad((b) => ({ ...b, [k]: undefined })));
  const create = async () => {
    const notified = parseDateText(f.notified);
    const days = parseDays(f.days);
    const b: typeof bad = {};
    if (!f.number.trim()) b.number = true;
    if (notified === null || notified === 'invalid') b.notified = true;
    if (days === null || days === 'invalid' || days < 1) b.days = true;
    if (needsBuyer && !linked.current && buyer.kind === 'none') b.buyer = true;
    setBad(b);
    if (Object.keys(b).length > 0 || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      if (needsBuyer && !linked.current) {
        const customerId = await buyerId(client, buyer, made);
        await client.callOp(tendersSetBuyer, { tenderId: rec.id, customerId });
        linked.current = true;
      }
      const content = { tenderId: rec.id, number: f.number.trim(), approvalNotifiedOn: notified as string, executionDays: days as number, termSet: (f.termSet || null) as OpInput<typeof contractsCreateFromTender>['termSet'] };
      const { id } = await withTenderEvent(eventKey, (clientEventId) => client.callOp(contractsCreateFromTender, { clientEventId, ...content }));
      await queryClient.invalidateQueries();
      onClose();
      void navigate(`${C_BASE}/${id}`);
    } catch (e) {
      setError(e);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const err = (k: keyof typeof bad, key: string) =>
    bad[k] ? (
      <p className="o-field__error" role="alert">
        {label(key as never)}
      </p>
    ) : null;
  return (
    <Dialog
      title={label(mk('createContract.title'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('createContract.submit')), primary: true, onClick: () => void create(), disabled: busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-mp-dialog__text o-mp-muted">{mt('createContract.body', { reference: rec.reference })}</p>
      {needsBuyer && (
        <>
          <p className="o-mp-warn">{mt('createContract.buyerFirst', { name: rec.buyerName })}</p>
          <BuyerPicker value={buyer} onChange={(c) => (setBuyer(c), setBad((x) => ({ ...x, buyer: undefined })))} suggestName={rec.buyerName} invalid={bad.buyer} />
          {err('buyer', mk('createContract.buyerRequired'))}
        </>
      )}
      <Row labelKey={mk('contract.number')}>{(id) => <input id={id} className="o-field__input" maxLength={60} aria-invalid={bad.number || undefined} value={f.number} onChange={(e) => set('number')(e.target.value)} />}</Row>
      {err('number', 'views:form.required')}
      <Row labelKey={mk('contract.approvalNotifiedOn')} hint={mk('dates.hint')}>
        {(id) => <input id={id} className="o-field__input" dir="ltr" inputMode="numeric" placeholder={label(mk('dates.placeholder'))} aria-invalid={bad.notified || undefined} value={f.notified} onChange={(e) => set('notified')(e.target.value)} />}
      </Row>
      {err('notified', mk('dates.invalid'))}
      <Row labelKey={mk('contract.executionDays')}>{(id) => <input id={id} className="o-field__input" inputMode="numeric" aria-invalid={bad.days || undefined} value={f.days} onChange={(e) => set('days')(e.target.value)} />}</Row>
      {err('days', 'views:form.invalidNumber')}
      <Row labelKey={mk('contract.termSet')} info={label(mk('createContract.termSetHint'))}>
        {(id) => (
          <select id={id} className="o-field__input" value={f.termSet} onChange={(e) => set('termSet')(e.target.value)}>
            <option value="">{label(mk('createContract.termSetDefault'))}</option>
            {TERM_SETS.map((s) => (
              <option key={s} value={s}>
                {label(mk(`termSet.${s}`))}
              </option>
            ))}
          </select>
        )}
      </Row>
      <Refusal error={error} keys={CONTRACT_WINDOWS.create} />
    </Dialog>
  );
}

// ---- M-MP-21 form ---------------------------------------------------------------------------------------

export interface ContractDraft extends TermsDraft {
  number: string;
  object: string;
  approvalNotifiedOn: string | null;
  executionDays: string;
}

export function contractDraft(r: Contract | null): ContractDraft {
  return {
    number: r?.number ?? '',
    object: r?.object ?? '',
    approvalNotifiedOn: r?.approvalNotifiedOn ?? null,
    executionDays: r ? String(r.executionDays) : '',
    ...termsDraft(r?.terms ?? null),
  };
}

/** The header fields that changed, as contracts.update takes them (a key absent = unchanged). */
export function contractFields(d: ContractDraft, r: Contract): Record<string, unknown> {
  const f: Record<string, unknown> = {};
  if (d.number.trim() !== r.number) f.number = d.number.trim();
  if (d.object.trim() !== r.object) f.object = d.object.trim();
  if (d.approvalNotifiedOn && d.approvalNotifiedOn !== r.approvalNotifiedOn) f.approvalNotifiedOn = d.approvalNotifiedOn;
  const days = parseDays(d.executionDays);
  if (typeof days === 'number' && days !== r.executionDays) f.executionDays = days;
  return f;
}

const closed = (r: Contract | null) => r !== null && (r.status === 'solde' || r.status === 'resilie');
const ro = (r: Contract | null) => r === null || !r.canManage || closed(r);
type CF = FieldDef<ContractDraft, Contract>;
const char = (id: keyof ContractDraft, labelKey: string, o: Partial<CF> = {}): CF => ({ id, labelKey: mk(labelKey), widget: 'char', get: (d) => d[id], set: (d, v) => ({ ...d, [id]: String(v ?? '') }), readOnly: ro, ...o });
const check = (id: 'retenueReplacedByCaution' | 'revisable' | 'paymentDecree', labelKey: string, o: Partial<CF> = {}): CF => ({ id, labelKey: mk(labelKey), widget: 'boolean', get: (d) => d[id], set: (d, v) => ({ ...d, [id]: v === true }), readOnly: ro, ...o });
const shown = (id: string, labelKey: string, value: (r: Contract) => string | null): CF => ({ id, labelKey: mk(labelKey), widget: 'char', get: (_d, r) => (r ? value(r) : null), readOnly: () => true });
const money = (id: string, labelKey: string, value: (r: Contract) => number): CF => ({ id, labelKey: mk(labelKey), widget: 'money', get: (_d, r) => (r ? value(r) : null), readOnly: () => true });
const pct = () => '%';
const ca = (id: string, o: Partial<FormAction<Contract>> = {}): FormAction<Contract> => ({ id, labelKey: mk(`cActions.${id}`), ...o });

function useTermSetOptions(): Option[] {
  const label = useLabel();
  return TERM_SETS.map((s) => ({ value: s, label: label(mk(`termSet.${s}`)) }));
}
function useBasisOptions(): Option[] {
  const label = useLabel();
  return (['ttc', 'ht'] as const).map((s) => ({ value: s, label: label(mk(`retenueBasis.${s}`)) }));
}

export function contractActions(r: Contract | null): FormAction<Contract>[] {
  if (!r) return [];
  const which = contractButtons(r);
  const out: FormAction<Contract>[] = [];
  if (which.includes('requestTermsCheck'))
    out.push(ca('requestTermsCheck', { primary: r.termsCheckState !== 'approved', run: (c, rec) => c.callOp(contractsRequestTermsCheck, { contractId: rec.id }), doneKey: mk('check.asked'), reloadOnDecided: true, errorKeys: { terms_incomplete: mk('errors.terms_incomplete') } }));
  if (which.includes('newDecompte')) out.push(ca('newDecompte', { dialog: NewDecompteFromContract }));
  if (which.includes('solde')) out.push(ca('solde', { confirm: { titleKey: mk('cSolde.title'), bodyKey: mk('cSolde.body') }, run: (c, rec) => c.callOp(contractsSetStatus, { contractId: rec.id, status: 'solde', note: null }), reloadOn: ['invalid_transition'] }));
  if (which.includes('resilie')) out.push(ca('resilie', { dialog: ResilierDialog }));
  return out;
}

function NewDecompteFromContract({ rec, onClose }: { rec: Contract; onClose: () => void }) {
  return <NewDecompteDialog contractId={rec.id} clientKind={rec.clientKind} onClose={onClose} />;
}

export function contractSmartButtons(r: Contract): SmartButton[] {
  return [
    { id: 'dossier', labelKey: mk('cSmart.dossier'), count: null, icon: 'document', to: `/a/marches/dossier?contract=${r.id}` },
    { id: 'project', labelKey: mk('cSmart.project'), count: null, icon: 'document', to: `/a/projet/taches-projet?p=${encodeURIComponent(r.projectId)}` },
    { id: 'decomptes', labelKey: mk(r.clientKind === 'private' ? 'cSmart.situations' : 'cSmart.decomptes'), count: r.decompteCount, icon: 'invoice', to: `/a/marches/decomptes?contract=${r.id}` },
    { id: 'invoices', labelKey: mk('cSmart.invoices'), count: r.invoiceCount, icon: 'invoice', to: '/a/ventes/factures' },
    { id: 'guarantees', labelKey: mk('cSmart.guarantees'), count: r.guaranteeCount, icon: 'document', to: '/a/marches/cautions' },
  ];
}

export const CONTRACT_FORM: FormDef<Contract, ContractDraft> = {
  key: 'marches.contract.form',
  editNeeds: ['contracts.manage'],
  useRecord(rid) {
    const q = useOp(contractsGet, { contractId: rid ?? NO_ID }, { enabled: rid !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  titleLabelKey: mk('contract.title'),
  titleField: char('number', 'contract.number', { required: true }),
  title: (r) => r?.number ?? null,
  toDraft: contractDraft,
  validate: (d) => {
    const e: Record<string, 'required' | 'invalidNumber'> = { ...termsErrors(d) };
    if (!d.number.trim()) e.number = 'required';
    if (!d.object.trim()) e.object = 'required';
    const days = parseDays(d.executionDays);
    if (days === null) e.executionDays = 'required';
    else if (days === 'invalid' || days < 1) e.executionDays = 'invalidNumber';
    return e;
  },
  async save(client, d, r) {
    if (!r) throw new Error('a contract is created from its tender');
    const fields = contractFields(d, r);
    if (Object.keys(fields).length > 0) await client.callOp(contractsUpdate, { contractId: r.id, fields: fields as OpInput<typeof contractsUpdate>['fields'] });
    const terms = termsChanges(d, r.terms);
    if (Object.keys(terms).length > 0) await client.callOp(contractsUpdateTerms, { contractId: r.id, terms: terms as OpInput<typeof contractsUpdateTerms>['terms'] });
    return r.id;
  },
  saveErrorKeys: { duplicate_document: mk('errors.contract_number_taken'), invalid_date: mk('errors.invalid_date_contract') },
  canEdit: (r) => !ro(r),
  status: (r) => r?.status ?? 'notifie',
  steps: CONTRACT_STEPS.map((s) => ({ id: s, labelKey: contractStatusKey(s) })),
  extraSteps: CONTRACT_EXTRA_STEPS.map((s) => ({ id: s, labelKey: contractStatusKey(s) })),
  banner: (r) => {
    if (r.status === 'resilie') return { tone: 'danger', labelKey: mk('cBanner.resilie'), text: mt('cBanner.resilie', { note: r.resiliationNote ?? '' }) };
    if (r.deadline.daysLate > 0) return { tone: 'warning', labelKey: mk('cBanner.late'), text: mt('cBanner.late', { count: r.deadline.daysLate }) };
    if (r.termsCheckState === 'approved') return null;
    if (r.termsCheckState === 'waiting') return { tone: 'info', labelKey: mk('cBanner.waiting') };
    if (r.termsCheckState === 'rejected') return { tone: 'danger', labelKey: mk('cBanner.rejected') };
    return { tone: 'warning', labelKey: mk(r.termsCheckRedo ? 'cBanner.redo' : 'cBanner.none') };
  },
  smartButtons: contractSmartButtons,
  actions: (r) => contractActions(r),
  left: [
    shown('customer', 'contract.customer', (r) => r.customerName),
    { ...shown('party', 'contract.clientKind', (r) => `${mt(`clientKind.${r.clientKind}`)} — ${mt(partyKey(r.clientKind))}`) },
    char('object', 'fields.object', { required: true, widget: 'text' }),
    shown('nature', 'fields.nature', (r) => mt(`nature.${r.nature}`)),
  ],
  right: [
    { id: 'approvalNotifiedOn', labelKey: mk('contract.approvalNotifiedOn'), widget: 'date', get: (d) => d.approvalNotifiedOn, set: (d, v) => ({ ...d, approvalNotifiedOn: (v as string | null) ?? null }), readOnly: ro } satisfies CF,
    char('executionDays', 'contract.executionDays', { required: true, suffix: () => mt('fields.days') }),
    money('initialTtc', 'contract.initialTtc', (r) => r.amounts.initialTtcCentimes),
    money('currentTtc', 'contract.currentTtc', (r) => r.amounts.currentTtcCentimes),
    money('invoicedTtc', 'contract.invoicedTtc', (r) => r.amounts.invoicedTtcCentimes),
    shown('plannedEnd', 'contract.plannedEndOn', (r) => (r.deadline.plannedEndOn ? dateText(r.deadline.plannedEndOn) : mt('contract.noStart'))),
  ],
  tabs: [
    {
      id: 'conditions',
      labelKey: mk('cTabs.conditions'),
      left: [
        { id: 'termSet', labelKey: mk('contract.termSet'), widget: 'selection', useOptions: useTermSetOptions, get: (d) => d.termSet, set: (d, v) => ({ ...d, termSet: String(v ?? '') }), readOnly: ro } satisfies CF,
        char('cautionDefinitiveBp', 'terms.cautionDefinitiveBp', { suffix: pct }),
        char('cautionDefinitiveDays', 'terms.cautionDefinitiveDays', { suffix: () => mt('fields.days') }),
        char('retenueBp', 'terms.retenueBp', { suffix: pct }),
        char('retenueCapBp', 'terms.retenueCapBp', { suffix: pct }),
        { id: 'retenueBasis', labelKey: mk('terms.retenueBasis'), widget: 'selection', useOptions: useBasisOptions, get: (d) => d.retenueBasis, set: (d, v) => ({ ...d, retenueBasis: String(v ?? '') }), readOnly: ro } satisfies CF,
        check('retenueReplacedByCaution', 'terms.retenueReplacedByCaution'),
        char('penaltyPerDay', 'terms.penaltyPerDay', { suffix: () => mt('terms.perMillePerDay') }),
        char('penaltyCapBp', 'terms.penaltyCapBp', { suffix: pct }),
      ],
      right: [
        char('paymentDays', 'terms.paymentDays', { suffix: () => mt('fields.days') }),
        check('paymentDecree', 'terms.paymentDecree', { readOnly: (r) => ro(r) || r?.clientKind === 'private', hidden: (r) => r?.clientKind === 'private' }),
        char('guaranteeMonths', 'terms.guaranteeMonths', { suffix: () => mt('terms.months') }),
        check('revisable', 'terms.revisable'),
        char('revisionFormula', 'terms.revisionFormula', { widget: 'text' }),
        // BTP-012: not required while the prices are not revisable (0661); said under the field
        char('revisionVatRateBp', 'terms.revisionVatRateBp', { suffix: pct, hintAlways: true, useHint: (d) => (d.revisable ? null : mt('terms.revisionVatOptional')), hintStyle: 'note' }),
        char('advanceTerms', 'terms.advanceTerms', { widget: 'text' }),
        shown('termsCheck', 'terms.check', (r) => mt(r.termsCheckState === 'none' && r.termsCheckRedo ? 'checkState.redo' : `checkState.${r.termsCheckState}`)),
        shown('termsSummary', 'terms.summary', (r) => mt('terms.summaryText', { retenue: bpText(r.terms.retenueBp), cap: bpText(r.terms.retenueCapBp), penalty: perMilleText(r.terms.penaltyPerDayMillionths), penaltyCap: bpText(r.terms.penaltyCapBp) })),
      ],
    },
    { id: 'bordereau', labelKey: mk('cTabs.lines'), panel: ContractLinesPanel },
    { id: 'os', labelKey: mk('cTabs.serviceOrders'), panel: ServiceOrdersPanel },
    { id: 'attachements', labelKey: mk('cTabs.attachements'), panel: AttachementsPanel },
    { id: 'decomptes', labelKey: mk('cTabs.decomptes'), panel: ContractDecomptesPanel },
    { id: 'avenants', labelKey: mk('cTabs.amendments'), panel: AmendmentsPanel },
    { id: 'cautions', labelKey: mk('cTabs.guarantees'), panel: ContractGuaranteesPanel },
    { id: 'receptions', labelKey: mk('cTabs.receptions'), panel: ReceptionsPanel },
    { id: 'paiements', labelKey: mk('cTabs.payments'), panel: ContractPaymentsPanel },
  ],
};

/** Résilier: a note is required (contracts.set_status resilie). */
function ResilierDialog({ rec, onClose }: { rec: Contract; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [note, setNote] = useState('');
  const [missing, setMissing] = useState(false);
  const submit = () => {
    if (!note.trim()) {
      setMissing(true);
      return;
    }
    void w.run(() => client.callOp(contractsSetStatus, { contractId: rec.id, status: 'resilie', note: note.trim() }), onClose);
  };
  return (
    <Dialog
      title={label(mk('cResilie.title'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('cActions.resilie')), destructive: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-mp-dialog__text">{label(mk('cResilie.body'))}</p>
      <Row labelKey={mk('cResilie.note')}>{(id) => <textarea id={id} className="o-field__input o-field__textarea" maxLength={2000} value={note} onChange={(e) => (setNote(e.target.value), setMissing(false))} />}</Row>
      {missing && (
        <p className="o-field__error" role="alert">
          {label('views:form.required')}
        </p>
      )}
      <Refusal error={w.error} keys={CONTRACT_WINDOWS.terminate} />
    </Dialog>
  );
}
