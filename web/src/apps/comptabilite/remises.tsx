// Comptabilité › Clients › Remises en banque (M-C-81, Mosaid; REVIEW STOP: money): the bank deposit slip.
// List: bank_deposits.list (newest first, cut in the page). Form: bank_deposits.get; a draft is saved with
// bank_deposits.save (payments.record, no PIN: a draft moves no money): bank, account, day and its cheques,
// picked only among those instruments.list says may go on a slip (depositable). "Valider" =
// bank_deposits.done (payments.record + PIN, one clientEventId per dialog, kept on a network failure or a
// cancelled PIN: the same id is safe; renewed only after a refusal that wrote nothing). A done slip is read only
// with its REM- number. The total and every amount are the server's (a new line says "non enregistré" until
// saved). No PDF yet (no server route): no print button.
import { bankDepositsCancel, bankDepositsDone, bankDepositsGet, bankDepositsList, bankDepositsSave, instrumentsList, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import type { FormAction, FormDef, Many2OneSource, Option } from '../../views/form/types';
import { defineLocalList, localPage, type BadgeTone } from '../../views/list/types';
import { formatDateValue } from '../../views/list/widgets';
import { useToast } from '../../views/states/states';
import type { Status } from '../../mosaid/Shape';
import { localText } from '../inbox/logic';
import type { LabelKey } from '../registry';
import { MoneyEvent, todayIso, useActiveBankAccounts } from './money';

const k = (s: string) => `compta:remises.${s}` as LabelKey;
type SlipRow = OpOutput<typeof bankDepositsList>[number];
export type Slip = NonNullable<OpOutput<typeof bankDepositsGet>>;
type SlipStatus = Slip['status'];
type Depositable = OpOutput<typeof instrumentsList>[number];

export const SLIP_STATUS: Record<SlipStatus, { tone: BadgeTone; s: Status; labelKey: LabelKey }> = {
  draft: { tone: 'info', s: 'draft', labelKey: k('status.draft') },
  done: { tone: 'success', s: 'ok', labelKey: k('status.done') },
  cancelled: { tone: 'neutral', s: 'danger', labelKey: k('status.cancelled') },
};

/** The slip's name: its REM- number once done, else "Brouillon". */
export const slipTitle = (r: { displayNumber: string | null }) => r.displayNumber ?? i18n.t('remises.draftTitle', { ns: 'compta' });

export const REMISES_LIST = defineLocalList<typeof bankDepositsList, SlipRow>({
  op: bankDepositsList,
  key: 'compta.remises.list',
  phoneOrder: ['number', 'bank', 'total', 'depositedOn', 'status'],
  rowId: (r) => r.id,
  columns: [
    { id: 'number', labelKey: k('columns.number'), widget: 'text', value: slipTitle, strong: true, width: 140, info: (r) => r.status === 'draft' },
    { id: 'depositedOn', labelKey: k('columns.depositedOn'), widget: 'date', value: (r) => r.depositedOn, sort: 'date', width: 130 },
    { id: 'bank', labelKey: k('columns.bank'), widget: 'text', value: (r) => [r.bankName, r.bankAccount ? '•••• ' + r.bankAccount.replace(/\s/g, '').slice(-4) : null].filter(Boolean).join(' · '), sort: 'bank', grow: true },
    { id: 'account', labelKey: k('columns.account'), widget: 'text', value: (r) => r.bankAccount ? '•••• ' + r.bankAccount.replace(/\s/g, '').slice(-4) : null, optional: 'hide', width: 200 },
    { id: 'lines', labelKey: k('columns.lines'), widget: 'text', value: (r) => String(r.lineCount), width: 120 },
    { id: 'total', labelKey: k('columns.total'), widget: 'money', value: (r) => r.totalCentimes, sort: 'total', emphasis: true, width: 130 },
    { id: 'status', labelKey: k('columns.status'), widget: 'badge', value: (r) => r.status, badge: (r) => SLIP_STATUS[r.status], width: 110 },
  ],
  search: {
    filters: [
      { id: 'draft', labelKey: 'compta:filterSets.slipDraft', group: 1 },
      { id: 'done', labelKey: 'compta:filterSets.slipDone', group: 1 },
      { id: 'cancelled', labelKey: 'compta:filterSets.slipCancelled', group: 1 },
    ],
    groupBys: [],
    searchFields: [
      { id: 'number', labelKey: k('search.number') },
      { id: 'bank', labelKey: k('search.bank') },
    ],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['date', 'bank', 'total'],
  defaultSort: { field: 'date', dir: 'desc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  createNeeds: ['payments.record'],
  // G6: say why it is empty, not "Cliquez sur Nouveau" (the button is on the screen)
  emptyHelp: { titleKey: k('emptyTitle'), bodyKeys: [k('emptyHelp')] },
  page: (all, q) => {
    const states = q.filters.filter((f): f is SlipStatus => f in SLIP_STATUS);
    const rows = states.length ? all.filter((r) => states.includes(r.status)) : all;
    return localPage(rows, q, {
      search: { number: (r) => r.displayNumber ?? '', bank: (r) => r.bankName ?? '' },
      // no day yet (a fresh draft) sorts as the newest
      sort: { date: (r) => r.depositedOn ?? '9999-12-31', bank: (r) => r.bankName ?? '', total: (r) => r.totalCentimes },
    });
  },
});

// ---- the form -------------------------------------------------------------------------------------------

export interface SlipLine {
  key: string;
  instrument: Option | null;
  customer: string | null;
  dueDate: string | null;
  bank: string | null;
  /** The server's amount; null for a line picked since the last save ("non enregistré"). */
  amount: number | null;
}

export interface SlipDraft {
  bankAccountId?: string | null;
  bankName: string;
  bankAccount: string;
  depositedOn: string | null;
  note: string;
  lines: SlipLine[];
}

let seq = 0;
const newKey = () => `new-${++seq}`;
const methodLabel = (m: Slip['lines'][number]['method']) => i18n.t(`money.method.${m}`, { ns: 'compta' });
const instrumentLabel = (r: { method: Slip['lines'][number]['method']; instrumentNumber: string | null }) => `${methodLabel(r.method)} ${r.instrumentNumber ?? ''}`.trim();

const DEPOSITABLE = { direction: 'in', depositable: true } as const;
function useDepositable() {
  return useOp(instrumentsList, DEPOSITABLE as never);
}

/** The cheques a slip may take (instruments.list depositable), searched by number or customer in the page. */
export const depositableSource: Many2OneSource = {
  useOptions(text) {
    const q = useDepositable();
    const t = text.trim().toLocaleLowerCase('fr');
    const rows = (q.data ?? []) as Depositable[];
    const found = t ? rows.filter((r) => `${r.instrumentNumber ?? ''} ${r.partnerName}`.toLocaleLowerCase('fr').includes(t)) : rows;
    return { options: found.slice(0, 8).map((r) => ({ value: r.paymentId, label: `${instrumentLabel(r)} · ${r.partnerName}` })), loading: q.isPending };
  },
};

/** A picked line's details from the depositable list (cached by the picker), else what the slip said. */
function usePicked(line: SlipLine): Depositable | null {
  const q = useDepositable();
  return line.instrument ? (((q.data ?? []) as Depositable[]).find((r) => r.paymentId === line.instrument!.value) ?? null) : null;
}

export function toSlipDraft(r: Slip | null): SlipDraft {
  return {
    ...(r?.bankAccountId ? { bankAccountId: r.bankAccountId } : {}),
    bankName: r?.bankName ?? '',
    bankAccount: r?.bankAccount ?? '',
    depositedOn: r?.depositedOn ?? null,
    note: r?.note ?? '',
    lines: (r?.lines ?? []).map((l) => ({
      key: l.paymentId,
      instrument: { value: l.paymentId, label: instrumentLabel(l) },
      customer: l.customerName,
      dueDate: l.dueDate,
      bank: l.bankName,
      amount: l.amountCentimes,
    })),
  };
}

/** bank_deposits.save input (pure): a new slip sends only what was typed (the server fills the company's bank). */
export function saveInput(d: SlipDraft, rec: Slip | null) {
  const paymentIds = [...new Set(d.lines.flatMap((l) => (l.instrument ? [l.instrument.value] : [])))];
  const text = (s: string) => (s.trim() ? s.trim() : null);
  if (!rec) {
    return {
      ...(d.bankAccountId ? { bankAccountId: d.bankAccountId } : {}),
      ...(text(d.bankName) ? { bankName: text(d.bankName) } : {}),
      ...(text(d.bankAccount) ? { bankAccount: text(d.bankAccount) } : {}),
      ...(d.depositedOn ? { depositedOn: d.depositedOn } : {}),
      ...(text(d.note) ? { note: text(d.note) } : {}),
      paymentIds,
    };
  }
  return {
    id: rec.id,
    ...(d.bankAccountId ? { bankAccountId: d.bankAccountId } : rec.bankAccountId ? { bankAccountId: null } : {}),
    bankName: text(d.bankName),
    bankAccount: text(d.bankAccount),
    depositedOn: d.depositedOn,
    note: text(d.note),
    paymentIds,
  };
}

const NO_ID = '00000000-0000-4000-8000-000000000000';
const DONE_CODES = ['instrument_unavailable', 'empty_document', 'invalid_date', 'already_decided', 'invalid_transition'] as const;
type DoneCode = (typeof DONE_CODES)[number];
/** Refusals of bank_deposits.done raised before any write: the next attempt gets a new event id. */
const DONE_NOTHING_WRITTEN = ['instrument_unavailable', 'empty_document', 'invalid_date', 'invalid_transition', 'not_found', 'forbidden', 'invalid_input', 'period_locked', 'year_closed'];

/** What a failed "Valider" says: a slip refusal of its own, or the money dialogs' words (network, PIN…). */
export function doneRefusal(e: unknown): { key: LabelKey; renew: boolean } {
  if (!(e instanceof ApiFailure)) return { key: 'compta:money.refusal.other' as LabelKey, renew: false };
  if ((DONE_CODES as readonly string[]).includes(e.code)) return { key: k(`errors.${e.code as DoneCode}`), renew: DONE_NOTHING_WRITTEN.includes(e.code) };
  const money = e.code === 'network' || e.status >= 500 ? 'network' : e.code === 'pin_required' ? 'pin' : e.status === 403 ? 'forbidden' : ['invalid_event', 'not_found', 'invalid_input', 'period_locked', 'year_closed'].includes(e.code) ? e.code : 'other';
  return { key: `compta:money.refusal.${money}` as LabelKey, renew: DONE_NOTHING_WRITTEN.includes(money) };
}

/** "Valider" (PIN): the day of the deposit, then bank_deposits.done with this dialog's event id. */
export function SlipDoneDialog({ rec, onClose }: { rec: Slip; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const ids = useId();
  const [event] = useState(() => new MoneyEvent());
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<{ key: LabelKey; renew: boolean; code: string } | null>(null);
  const [day, setDay] = useState<string | null>(rec.depositedOn ?? todayIso());
  async function submit() {
    if (sending.current || !day) return;
    sending.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      await client.callOp(bankDepositsDone, { clientEventId: event.current, id: rec.id, depositedOn: day });
      await queryClient.invalidateQueries();
      toast.success(label(k('done.done')));
      onClose();
    } catch (e) {
      const r = doneRefusal(e);
      if (r.renew) event.afterFailure('invalid_input');
      setRefusal({ ...r, code: e instanceof ApiFailure ? e.code : 'other' });
      if (!r.renew) await queryClient.invalidateQueries();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  // the same id goes out again after a network failure or a cancelled PIN: "Réessayer"
  const retry = refusal !== null && !refusal.renew && refusal.code !== 'invalid_event' && refusal.code !== 'already_decided';
  const blocked = refusal?.code === 'invalid_event' || refusal?.code === 'already_decided';
  return (
    <Dialog
      title={label(k('done.title'))}
      onClose={onClose}
      buttons={[
        { label: label(retry ? k('done.retry') : k('done.confirm')), primary: true, disabled: busy || blocked || !day, onClick: () => void submit() },
        { label: label(k('done.cancel')), onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text">{label(k('done.body'))}</p>
        <div className="o-field">
          <label className="o-field__label" htmlFor={`${ids}-d`}>
            {label(k('done.date'))}
          </label>
          <div className="o-field__value">
            <DateInput id={`${ids}-d`} value={day} onChange={setDay} invalid={!day} required />
          </div>
        </div>
        {busy && <p role="status">{label(k('done.working'))}</p>}
        {refusal && (
          <p className="o-money__refusal" role="alert">
            {label(refusal.key)}
          </p>
        )}
      </div>
    </Dialog>
  );
}

const doneAction: FormAction<Slip> = { id: 'done', labelKey: k('actions.done'), primary: true, needs: ['payments.record'], dialog: SlipDoneDialog };
const printAction: FormAction<Slip> = { id: 'print', labelKey: k('actions.print'), pdf: 'bank_deposit', needs: ['payments.view'] };
const cancelAction: FormAction<Slip> = {
  id: 'cancel',
  labelKey: k('actions.cancel'),
  destructive: true,
  needs: ['payments.record'],
  confirm: { titleKey: k('cancel.title'), bodyKey: k('cancel.body'), confirmKey: k('cancel.confirm'), backKey: k('cancel.back') },
  run: (client, r) => client.callOp(bankDepositsCancel, { id: r.id }),
  reloadOn: ['invalid_transition'],
  errorKeys: { invalid_transition: k('errors.invalid_transition') },
};

const field = (id: 'bankName' | 'bankAccount' | 'note', labelKey: LabelKey, widget: 'char' | 'text') => ({
  id,
  labelKey,
  widget,
  get: (d: SlipDraft) => d[id],
  set: (d: SlipDraft, v: unknown) => ({ ...d, [id]: typeof v === 'string' ? v : '' }),
});

export const REMISE_FORM: FormDef<Slip, SlipDraft, SlipLine> = {
  key: 'compta.remises.form',
  editNeeds: ['payments.record'],
  useRecord(id) {
    const q = useOp(bankDepositsGet, { id: id ?? NO_ID }, { enabled: id !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  title: (r) => (r ? slipTitle(r) : null),
  toDraft: toSlipDraft,
  validate: () => ({}),
  async save(client, d, rec) {
    const out = await client.callOp(bankDepositsSave, saveInput(d, rec));
    return out.id;
  },
  saveErrorKeys: { instrument_unavailable: k('errors.instrument_unavailable'), invalid_transition: k('errors.invalid_transition') },
  canEdit: (r) => r === null || r.status === 'draft',
  status: (r) => r?.status ?? 'draft',
  steps: [
    { id: 'draft', labelKey: k('status.draft') },
    { id: 'done', labelKey: k('status.done') },
  ],
  extraSteps: [{ id: 'cancelled', labelKey: k('status.cancelled') }],
  actions: (r) => {
    if (!r) return [];
    if (r.status === 'draft') return [doneAction, cancelAction];
    if (r.status === 'done') return [{ ...printAction, primary: true }];
    return [printAction];
  },
  left: [
    {
      id: 'bankAccountId',
      labelKey: k('fields.bankAccount'),
      widget: 'selection',
      useHidden: () => useActiveBankAccounts().banks.length <= 1,
      useOptions: () => useActiveBankAccounts().banks.map((b) => ({ value: b.id, label: b.label })),
      get: (d) => d.bankAccountId ?? '',
      set: (d, v) => ({ ...d, bankAccountId: typeof v === 'string' && v ? v : null }),
    },
    field('bankName', k('fields.bank'), 'char'),
    field('bankAccount', k('fields.account'), 'char'),
    { id: 'depositedOn', labelKey: k('fields.depositedOn'), widget: 'date', get: (d) => d.depositedOn, set: (d, v) => ({ ...d, depositedOn: typeof v === 'string' && v ? v : null }) },
  ],
  right: [
    field('note', k('fields.note'), 'char'),
    { id: 'createdAt', labelKey: k('fields.createdAt'), widget: 'char', get: (_d, r) => (r ? localText(r.createdAtLocal) : null), readOnly: () => true, hidden: (r) => r === null },
    { id: 'doneAt', labelKey: k('fields.doneAt'), widget: 'char', get: (_d, r) => (r?.doneAtLocal ? localText(r.doneAtLocal) : null), readOnly: () => true, hidden: (r) => !r?.doneAtLocal },
  ],
  tabs: [{ id: 'lines', labelKey: k('tabLines') }],
  lines: {
    get: (d) => d.lines,
    set: (d, lines) => ({ ...d, lines }),
    key: (l) => l.key,
    newLine: () => ({ key: newKey(), instrument: null, customer: null, dueDate: null, bank: null, amount: null }),
    stubLinks: [],
    addKey: k('addLine'),
    columns: [
      {
        id: 'instrument',
        labelKey: k('line.instrument'),
        widget: 'many2one',
        width: 260,
        get: (l) => l.instrument,
        set: (l, v) => ({ ...l, instrument: (v as Option | null) ?? null, customer: null, dueDate: null, bank: null, amount: null }),
        source: depositableSource,
        // the picked cheque's words only (number), the customer is the next column
        useDisplay: (l) => {
          const p = usePicked(l);
          return p ? instrumentLabel(p) : (l.instrument?.label ?? '');
        },
      },
      { id: 'customer', labelKey: k('line.customer'), widget: 'char', get: (l) => l.customer, useDisplay: (l) => usePicked(l)?.partnerName ?? l.customer ?? '' },
      {
        id: 'dueDate',
        labelKey: k('line.dueDate'),
        widget: 'char',
        width: 240,
        get: (l) => l.dueDate,
        useDisplay: (l) => {
          const day = usePicked(l)?.agreedDueDate ?? l.dueDate;
          return day ? formatDateValue(day) : '';
        },
      },
      { id: 'bank', labelKey: k('line.bank'), widget: 'char', width: 160, optional: 'hide', get: (l) => l.bank, useDisplay: (l) => usePicked(l)?.bankName ?? l.bank ?? '' },
      { id: 'amount', labelKey: k('line.amount'), widget: 'amount', width: 130, get: (l) => l.amount },
    ],
  },
  totals: (r) => (r ? [{ labelKey: k('total'), centimes: r.totalCentimes, big: true }] : []),
};
