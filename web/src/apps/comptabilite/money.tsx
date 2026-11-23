// Comptabilité money writes (REVIEW STOP: money). Every dialog makes its clientEventId when it opens and sends
// the same id on "Réessayer" after a network failure (the server answers the same result, nothing twice). A
// refusal that wrote nothing (over_allocated, invalid_transition…) gives the next attempt a new id, so an edited
// amount is not refused as invalid_event. The PIN is asked by the API client on pin_required (stepUp ops); a
// cancelled PIN writes nothing. Buttons are blocked from the first click (a double click sends one request).
// No amount is computed here: amounts are typed (parseMoney) or copied from the server.
import {
  billsList,
  cashRegisters,
  invoicesList,
  paymentsAllocate,
  paymentsWriteWarning,
  paymentsRecord,
  paymentsReleaseAllocation,
  paymentsSetStatus,
  supplierPaymentsAllocate,
  supplierPaymentsRecord,
  supplierPaymentsReleaseAllocation,
  supplierPaymentsSetStatus,
  type OpOutput,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState, type ReactNode } from 'react';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { moneyInput, parseMoney } from '../../views/form/parse';
import { formatDateValue } from '../../views/list/widgets';
import { useToast } from '../../views/states/states';
import { grants } from '../permissions';
import type { LabelKey } from '../registry';

import { SettlementEvidence, settlementEvidence, type ProofForm } from './settlement-evidence';

const k = (s: string) => `compta:money.${s}` as LabelKey;

export type Direction = 'in' | 'out';
export type Method = 'cash' | 'cheque' | 'transfer' | 'lcn';
export type PaymentStatus = 'recorded' | 'deposited' | 'cleared' | 'bounced' | 'cancelled';
export type NewStatus = 'deposited' | 'cleared' | 'bounced' | 'cancelled';

/** Today in Morocco (the database's day for payment and status dates), as YYYY-MM-DD. */
export function todayIso(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** The status moves the database allows (contract money.ts payments.set_status), per method and status. */
export function statusMoves(method: Method, status: PaymentStatus): NewStatus[] {
  const instrument = method === 'cheque' || method === 'lcn';
  if (instrument && status === 'recorded') return ['deposited', 'cleared', 'bounced', 'cancelled'];
  if (instrument && status === 'deposited') return ['cleared', 'bounced'];
  if (instrument && status === 'cleared') return ['bounced'];
  if (!instrument && status === 'cleared') return ['cancelled'];
  return [];
}

/** The refusals a money dialog says in plain French; anything else is "other". */
export const REFUSALS = [
  'network',
  'pin',
  'forbidden',
  'over_allocated', 'seller_cash_art_193', 'backdated_settlement', 'last_closed_turnover_ht_required', 'ras_certificate_required', 'net_settlement_mismatch',
  'partner_mismatch',
  'invalid_transition',
  'invalid_date',
  'invalid_event',
  'already_decided',
  'not_found',
  'invalid_amount',
  'invalid_input',
  'check_required',
  'empty_document',
  'batch_required',
  'supplier_return_link_required',
  'supplier_return_link_invalid',
  'supplier_return_posting_unavailable',
  'other',
  'supplier_discount_original_required',
  'supplier_discount_account_unavailable',
  'supplier_discount_stock_return',
] as const;
export type Refusal = (typeof REFUSALS)[number];

export function refusalOf(e: unknown): Refusal {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.code === 'pin_required') return 'pin';
  if (e.status === 403) return 'forbidden';
  // bad_answer (a 2xx with a broken body: it may have been written), unknown_code, anything else: 'other'
  return (REFUSALS as readonly string[]).includes(e.code) ? (e.code as Refusal) : 'other';
}

/**
 * Refusals that are certain to have written nothing: the client refused the input before sending
 * (invalid_input), or the database raised before its write (the wrapper's permission / not_found / amount /
 * date / transition / partner checks; any raise rolls the whole transaction back, event row included).
 * Only these renew the event id. Everything else keeps it: network, cancelled PIN, bad_answer, unknown codes,
 * already_decided, and invalid_event (the same id already carries another content: it may have been
 * written — never renewed, the screen asks to reload and check).
 */
export const NOTHING_WRITTEN: readonly Refusal[] = ['over_allocated', 'seller_cash_art_193', 'backdated_settlement', 'last_closed_turnover_ht_required', 'ras_certificate_required', 'net_settlement_mismatch', 'partner_mismatch', 'invalid_transition', 'invalid_date', 'invalid_amount', 'not_found', 'forbidden', 'invalid_input', 'check_required', 'empty_document', 'batch_required', 'supplier_return_link_required', 'supplier_return_link_invalid', 'supplier_return_posting_unavailable', 'supplier_discount_original_required', 'supplier_discount_account_unavailable', 'supplier_discount_stock_return'];

/**
 * One money write per dialog: the event id made when the dialog opens; kept after a network failure or a
 * cancelled PIN (the write may have happened / nothing happened: the same id is safe), renewed after a
 * refusal that wrote nothing (so the person can change the amount and try again).
 */
export class MoneyEvent {
  private id: string;
  constructor(private readonly make: () => string = () => crypto.randomUUID()) {
    this.id = make();
  }
  get current(): string {
    return this.id;
  }
  afterFailure(r: Refusal): void {
    if (NOTHING_WRITTEN.includes(r)) this.id = this.make();
  }
}

/** Busy flag, refusal and the one-request guard of a money dialog. */
export function useMoneyWrite(shared?: MoneyEvent) {
  const [event] = useState(() => shared ?? new MoneyEvent());
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const queryClient = useQueryClient();
  const toast = useToast();
  const label = useLabel();
  async function run(write: (eventId: string) => Promise<unknown>, onDone: () => void, doneKey: LabelKey = k('done')) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      await write(event.current);
      await queryClient.invalidateQueries();
      toast.success(label(doneKey));
      onDone();
    } catch (e) {
      const r = refusalOf(e);
      event.afterFailure(r);
      setRefusal(r);
      // maybe already written under this id: show the record as it now is
      if (r === 'invalid_event' || r === 'other' || r === 'already_decided') await queryClient.invalidateQueries();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  // the same id goes out again: say "Réessayer" (except invalid_event: reload and check first)
  const retryable = refusal !== null && !NOTHING_WRITTEN.includes(refusal) && refusal !== 'invalid_event' && refusal !== 'already_decided';
  return { busy, refusal, run, retryable, blocked: refusal === 'invalid_event', eventId: () => event.current };
}

/**
 * Art. 193 (ledger off): a cash settlement of a document of 20 000 DH or more is recorded, not refused.
 * After a successful money write, payments.write_warning reads the flag saved by that write (by its event
 * id). The writes themselves keep answering { id } (browsers loaded earlier still parse them).
 *   - set: the dialog stays open on the warning until Fermer;
 *   - the read fails: the dialog stays open, says the payment is written but the check could not be
 *     read, and offers Réessayer (the same read again) and Fermer. It never closes silently;
 *   - clear or unknown (a write made before the flag existed): the dialog closes as before.
 */
export type Art193View = 'form' | 'warned' | 'unread';
export function useArt193Warning(onClose: () => void) {
  const client = useApiClient();
  const warned = useRef(false);
  const unread = useRef<string | null>(null);
  const [view, setView] = useState<Art193View>('form');
  const [busy, setBusy] = useState(false);
  async function read(clientEventId: string): Promise<'warned' | 'clear' | 'failed'> {
    try {
      return (await client.callOp(paymentsWriteWarning, { clientEventId })).art193Warning === true ? 'warned' : 'clear';
    } catch {
      return 'failed';
    }
  }
  return {
    view,
    busy,
    after: async <T,>(answer: T, clientEventId: string): Promise<T> => {
      const r = await read(clientEventId);
      if (r === 'warned') warned.current = true;
      if (r === 'failed') unread.current = clientEventId;
      return answer;
    },
    done: () => (warned.current ? setView('warned') : unread.current ? setView('unread') : onClose()),
    retry: async () => {
      if (!unread.current) return;
      setBusy(true);
      const r = await read(unread.current);
      setBusy(false);
      if (r === 'failed') return;
      unread.current = null;
      if (r === 'warned') setView('warned');
      else onClose();
    },
  };
}

/** The dialog a money write leaves open when Art. 193 warns. */
export function Art193Dialog({ titleKey, art193, onClose }: { titleKey: LabelKey; art193: ReturnType<typeof useArt193Warning>; onClose: () => void }) {
  const label = useLabel();
  if (art193.view === 'unread') {
    return (
      <Dialog
        title={label(titleKey)}
        onClose={onClose}
        buttons={[
          { label: label(k('retry')), primary: true, disabled: art193.busy, onClick: () => void art193.retry() },
          { label: label(k('close')), onClick: onClose },
        ]}
      >
        <div className="o-money">
          <p className="o-money__refusal" role="alert" data-testid="art193-unread">
            {label(k('art193Unread'))}
          </p>
          {art193.busy && <p role="status">{label(k('working'))}</p>}
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title={label(titleKey)} onClose={onClose} buttons={[{ label: label(k('close')), primary: true, onClick: onClose }]}>
      <div className="o-money">
        <Art193Notice />
      </div>
    </Dialog>
  );
}

export function Art193Notice() {
  const label = useLabel();
  return (
    <p className="o-money__refusal" role="alert" data-testid="art193-warning">
      {label(k('art193Warning'))}
    </p>
  );
}

export function RefusalLine({ refusal }: { refusal: Refusal | null }) {
  const label = useLabel();
  return refusal ? (
    <p className="o-money__refusal" role="alert">
      {label(k(`refusal.${refusal}`))}
    </p>
  ) : null;
}

/** One labelled row of a money dialog. */
function Row({ labelKey, children, id }: { labelKey: LabelKey; children: ReactNode; id: string }) {
  const label = useLabel();
  return (
    <div className="o-field">
      <label className="o-field__label" htmlFor={id}>
        {label(labelKey)}
      </label>
      <div className="o-field__value">{children}</div>
    </div>
  );
}

const methodOptions = (cash: boolean): Method[] => (cash ? ['transfer', 'cheque', 'cash', 'lcn'] : ['transfer', 'cheque', 'lcn']);

// ---- "Enregistrer un paiement" (C-11 / C-21): payments.record / supplier_payments.record ---------------

export interface PaymentTarget {
  direction: Direction;
  partnerId: string;
  documentId: string;
  /** The server's open amount (proposed, editable); null = not visible: no amount proposed, no allocation sent. */
  openCentimes: number | null;
}

/** The record input: the typed payment, allocated to the document up to its open amount (the rest stays free). */
export function recordInput(t: PaymentTarget, f: { method: Method; amountCentimes: number; paidOn: string; number: string; bank: string; dueDate: string | null; cashRegisterId: string | null }, clientEventId: string, form: ProofForm = {}) {
  const instrument = f.method === 'cheque' || f.method === 'lcn';
  const base = {
    clientEventId,
    method: f.method,
    amountCentimes: f.amountCentimes,
    paidOn: f.paidOn,
    instrument: instrument ? { instrumentNumber: f.number.trim(), ...(f.bank.trim() ? { bankName: f.bank.trim() } : {}), ...(f.dueDate ? { dueDate: f.dueDate } : {}) } : {},
    cashRegisterId: f.method === 'cash' ? f.cashRegisterId : null,
    allocations: t.openCentimes === null || t.openCentimes <= 0 ? [] : [{ documentId: t.documentId, ...(settlementEvidence(form) ? { fiscal: settlementEvidence(form) } : {}), amountCentimes: Math.min(f.amountCentimes, t.openCentimes) }],
  };
  return t.direction === 'in' ? { ...base, customerId: t.partnerId } : { ...base, supplierId: t.partnerId };
}

/** The typed payment, checked: what the record ops take (the amount is the person's, never computed). */
export interface PaymentFieldValues {
  method: Method;
  amountCentimes: number;
  paidOn: string;
  number: string;
  bank: string;
  dueDate: string | null;
  cashRegisterId: string | null;
}

/** The fields every "record a payment" dialog shares: method, cash register, amount, date, cheque / LCN details. */
export function usePaymentFields(initialAmount: string) {
  const granted = usePermissions();
  const mayCash = grants(granted, ['cash.view']);
  const registers = useOp(cashRegisters, {}, { enabled: mayCash });
  const active = (registers.data ?? []).filter((r) => r.active);
  const [method, setMethod] = useState<Method>('transfer');
  const [amount, setAmount] = useState(initialAmount);
  const [paidOn, setPaidOn] = useState<string | null>(todayIso());
  const [number, setNumber] = useState('');
  const [bank, setBank] = useState('');
  const [dueDate, setDueDate] = useState<string | null>(null);
  const [register, setRegister] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const instrument = method === 'cheque' || method === 'lcn';

  /** The checked values, or null (the first missing one is said under the fields). */
  function validate(): PaymentFieldValues | null {
    const cents = parseMoney(amount);
    const missing =
      cents === null || cents < 1 ? 'amount' : !paidOn ? 'paidOn' : instrument && !number.trim() ? 'number' : method === 'lcn' && !dueDate ? 'dueDate' : method === 'cash' && !(register ?? active[0]?.id) ? 'register' : null;
    setInvalid(missing);
    if (missing || cents === null || !paidOn) return null;
    return { method, amountCentimes: cents, paidOn, number, bank, dueDate, cashRegisterId: register ?? active[0]?.id ?? null };
  }
  return { mayCash, active, method, setMethod, amount, setAmount, paidOn, setPaidOn, number, setNumber, bank, setBank, dueDate, setDueDate, register, setRegister, invalid, instrument, validate };
}
export type PaymentFieldsState = ReturnType<typeof usePaymentFields>;

export function PaymentFields({ f, ids }: { f: PaymentFieldsState; ids: string }) {
  const label = useLabel();
  return (
    <>
      <Row labelKey={k('register.method')} id={`${ids}-m`}>
        <select id={`${ids}-m`} className="o-field__input" value={f.method} onChange={(e) => f.setMethod(e.target.value as Method)}>
          {methodOptions(f.mayCash && f.active.length > 0).map((m) => (
            <option key={m} value={m}>
              {label(k(`method.${m}`))}
            </option>
          ))}
        </select>
      </Row>
      {f.method === 'cash' && (
        <Row labelKey={k('register.register')} id={`${ids}-r`}>
          <select id={`${ids}-r`} className="o-field__input" aria-invalid={f.invalid === 'register' || undefined} value={f.register ?? f.active[0]?.id ?? ''} onChange={(e) => f.setRegister(e.target.value)}>
            {f.active.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </Row>
      )}
      <Row labelKey={k('register.amount')} id={`${ids}-a`}>
        <input id={`${ids}-a`} className="o-field__input" inputMode="decimal" aria-invalid={f.invalid === 'amount' || undefined} value={f.amount} onChange={(e) => f.setAmount(e.target.value)} />
      </Row>
      <Row labelKey={k('register.date')} id={`${ids}-d`}>
        <DateInput id={`${ids}-d`} value={f.paidOn} onChange={f.setPaidOn} invalid={f.invalid === 'paidOn'} required />
      </Row>
      {f.instrument && (
        <>
          <Row labelKey={k('register.number')} id={`${ids}-n`}>
            <input id={`${ids}-n`} className="o-field__input" aria-invalid={f.invalid === 'number' || undefined} value={f.number} onChange={(e) => f.setNumber(e.target.value)} />
          </Row>
          <Row labelKey={k('register.bank')} id={`${ids}-b`}>
            <input id={`${ids}-b`} className="o-field__input" value={f.bank} onChange={(e) => f.setBank(e.target.value)} />
          </Row>
          <Row labelKey={k('register.dueDate')} id={`${ids}-e`}>
            <DateInput id={`${ids}-e`} value={f.dueDate} onChange={f.setDueDate} invalid={f.invalid === 'dueDate'} required={f.method === 'lcn'} />
          </Row>
        </>
      )}
      {f.invalid && (
        <p className="o-money__refusal" role="alert">
          {label(k(`invalid.${f.invalid}`))}
        </p>
      )}
    </>
  );
}

export function RegisterPaymentDialog({ target, onClose }: { target: PaymentTarget; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useMoneyWrite();
  const ids = useId();
  const [form, setForm] = useState<ProofForm>({});
  const f = usePaymentFields(target.openCentimes === null ? '' : moneyInput(target.openCentimes));
  const art193 = useArt193Warning(onClose);

  function submit() {
    const fields = f.validate();
    if (!fields) return;
    void w.run(
      (eventId) => {
        const input = recordInput(target, fields, eventId, form);
        const written = target.direction === 'in'
          ? client.callOp(paymentsRecord, input as Parameters<typeof client.callOp<typeof paymentsRecord>>[1])
          : client.callOp(supplierPaymentsRecord, input as Parameters<typeof client.callOp<typeof supplierPaymentsRecord>>[1]);
        return written.then((r) => art193.after(r, eventId));
      },
      art193.done,
      k('recorded'),
    );
  }

  if (art193.view !== 'form') return <Art193Dialog titleKey={k('register.title')} art193={art193} onClose={onClose} />;

  return (
    <Dialog
      title={label(k('register.title'))}
      onClose={onClose}
      buttons={[
        { label: label(w.retryable ? k('retry') : k('register.confirm')), primary: true, disabled: w.busy || w.blocked, onClick: submit },
        { label: label(k('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-money">
        <PaymentFields f={f} ids={ids} />
        {target.openCentimes !== null && target.openCentimes > 0 && <SettlementEvidence text={s => label(k('fiscal.' + s))} value={form} change={setForm} disabled={w.busy} />}
        {w.busy && <p role="status">{label(k('working'))}</p>}
        <RefusalLine refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

// ---- payment status (C-15 / C-24): deposited / cleared / bounced / cancelled, PIN -------------------

export function StatusDialog({ direction, paymentId, status, onClose }: { direction: Direction; paymentId: string; status: NewStatus; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useMoneyWrite();
  const ids = useId();
  const [statusOn, setStatusOn] = useState<string | null>(todayIso());
  const op = direction === 'in' ? paymentsSetStatus : supplierPaymentsSetStatus;
  const submit = () => statusOn && void w.run((clientEventId) => client.callOp(op, { clientEventId, paymentId, status, statusOn }), onClose);
  return (
    <Dialog
      title={label(k(`status.${status}.title`))}
      onClose={onClose}
      buttons={[
        { label: label(w.retryable ? k('retry') : k(`status.${status}.confirm`)), primary: true, disabled: w.busy || w.blocked || !statusOn, onClick: submit },
        { label: label(k('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text">{label(k(`status.${status}.body`))}</p>
        <Row labelKey={k('status.date')} id={`${ids}-d`}>
          <DateInput id={`${ids}-d`} value={statusOn} onChange={setStatusOn} invalid={!statusOn} required />
        </Row>
        {w.busy && <p role="status">{label(k('working'))}</p>}
        <RefusalLine refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

// ---- allocate a payment's free amount (C-15 "allouer"), PIN ------------------------------------------

export interface OpenDocument {
  id: string;
  number: string;
  date: string | null;
  openCentimes: number;
}

type InvoiceRowT = OpOutput<typeof invoicesList>['rows'][number];
type BillRowT = OpOutput<typeof billsList>['rows'][number];

/** Open documents of this partner, as the server lists them (search by name, then the partner's own id). */
export function openInvoicesOf(rows: InvoiceRowT[], partnerId: string): OpenDocument[] {
  return rows.filter((r) => r.customerId === partnerId && r.openCentimes !== null && r.openCentimes > 0).map((r) => ({ id: r.id, number: r.displayNumber ?? '', date: r.invoiceDate, openCentimes: r.openCentimes! }));
}
export function openBillsOf(rows: BillRowT[], partnerId: string): OpenDocument[] {
  return rows.filter((r) => r.supplierId === partnerId && r.openCentimes !== null && r.openCentimes > 0).map((r) => ({ id: r.id, number: r.supplierRef ?? billNumber(r), date: r.invoiceDate, openCentimes: r.openCentimes! }));
}

/** A bill's number as the database stores it (no printed form on bills.list: gaps C-20). */
export function billNumber(r: { number: number | null; year: number | null }): string {
  return r.number === null ? i18n.t('bills.draft', { ns: 'compta' }) : `${r.year ?? ''}/${String(r.number).padStart(4, '0')}`;
}

export function useOpenDocuments(direction: Direction, partnerId: string, partnerName: string, enabled = true) {
  const search = partnerName.trim() ? { field: 'customer' as const, text: partnerName.trim().slice(0, 100) } : null;
  const common = { groupBy: null, offset: 0, limit: 80, groupKey: null } as const;
  const inv = useOp(invoicesList, { ...common, filters: ['posted', 'invoices', 'unpaid'], search, sort: { field: 'due', dir: 'asc' } }, { enabled: enabled && direction === 'in' });
  const bills = useOp(
    billsList,
    { ...common, filters: ['confirmed', 'invoices', 'unpaid'], search: search ? { field: 'supplier', text: search.text } : null, sort: { field: 'due', dir: 'asc' } },
    { enabled: enabled && direction === 'out' },
  );
  const q = direction === 'in' ? inv : bills;
  const docs = direction === 'in' ? openInvoicesOf(inv.data?.rows ?? [], partnerId) : openBillsOf(bills.data?.rows ?? [], partnerId);
  return { docs, isPending: q.isPending, error: q.error };
}

export function AllocateDialog({ direction, payment, onClose }: { direction: Direction; payment: { id: string; partnerId: string; partnerName: string; freeCentimes: number }; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useMoneyWrite();
  const ids = useId();
  const open = useOpenDocuments(direction, payment.partnerId, payment.partnerName);
  const [form, setForm] = useState<ProofForm>({});
  const [chosen, setChosen] = useState<string | null>(null);
  const [amount, setAmount] = useState<string | null>(null);
  const doc = open.docs.find((d) => d.id === chosen) ?? null;
  const shown = amount ?? (doc ? moneyInput(Math.min(doc.openCentimes, payment.freeCentimes)) : '');
  const op = direction === 'in' ? paymentsAllocate : supplierPaymentsAllocate;
  const art193 = useArt193Warning(onClose);
  function submit() {
    const cents = parseMoney(shown);
    if (!doc || cents === null || cents < 1) return;
    void w.run(
      (clientEventId) =>
        client
          .callOp(op, { clientEventId, paymentId: payment.id, documentId: doc.id, amountCentimes: cents, ...(settlementEvidence(form) ? { fiscal: settlementEvidence(form) } : {}) })
          .then((r) => art193.after(r, clientEventId)),
      art193.done,
      k('allocated'),
    );
  }
  if (art193.view !== 'form') return <Art193Dialog titleKey={k('allocate.title')} art193={art193} onClose={onClose} />;
  return (
    <Dialog
      title={label(k('allocate.title'))}
      onClose={onClose}
      buttons={[
        { label: label(w.retryable ? k('retry') : k('allocate.confirm')), primary: true, disabled: w.busy || w.blocked || !doc, onClick: submit },
        { label: label(k('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text">
          {label(k('allocate.free'))} <Money centimes={payment.freeCentimes} />
        </p>
        {open.isPending ? (
          <p role="status">{label(k('loading'))}</p>
        ) : open.error ? (
          <RefusalLine refusal={refusalOf(open.error)} />
        ) : open.docs.length === 0 ? (
          <p className="o-dialog__text">{label(k(direction === 'in' ? 'allocate.noneIn' : 'allocate.noneOut'))}</p>
        ) : (
          <fieldset className="o-money__docs">
            <legend className="o-field__label">{label(k('allocate.document'))}</legend>
            {open.docs.map((d) => (
              <label key={d.id} className="o-money__doc">
                <input
                  type="radio"
                  name={`${ids}-doc`}
                  value={d.id}
                  checked={chosen === d.id}
                  onChange={() => {
                    setChosen(d.id);
                    setAmount(null);
                    setForm({});
                  }}
                />
                <span className="o-money__doc-number">{d.number}</span>
                <span className="o-money__doc-date">{d.date ? formatDateValue(d.date) : ''}</span>
                <Money centimes={d.openCentimes} />
              </label>
            ))}
          </fieldset>
        )}
        {doc && (
          <Row labelKey={k('allocate.amount')} id={`${ids}-a`}>
            <input id={`${ids}-a`} className="o-field__input" inputMode="decimal" value={shown} onChange={(e) => setAmount(e.target.value)} />
          </Row>
        )}
        {doc && <SettlementEvidence text={s => label(k('fiscal.' + s))} value={form} change={setForm} disabled={w.busy} />}
        {w.busy && <p role="status">{label(k('working'))}</p>}
        <RefusalLine refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

// ---- "Annuler le lettrage" (C-11 payment popover), PIN ------------------------------------------------

export interface LiveAllocation {
  allocationId: string;
  paidOn: string;
  method: Method;
  amountCentimes: number;
}

/** The allocations still paying the document (released ones cannot be released again). */
export function liveAllocations(payments: { allocationId: string; paidOn: string; method: Method; amountCentimes: number; released: boolean }[]): LiveAllocation[] {
  return payments.filter((p) => !p.released).map(({ allocationId, paidOn, method, amountCentimes }) => ({ allocationId, paidOn, method, amountCentimes }));
}

export function ReleaseDialog({ direction, allocations, onClose }: { direction: Direction; allocations: LiveAllocation[]; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useMoneyWrite();
  const ids = useId();
  const [chosen, setChosen] = useState<string | null>(allocations.length === 1 ? allocations[0]!.allocationId : null);
  const op = direction === 'in' ? paymentsReleaseAllocation : supplierPaymentsReleaseAllocation;
  const submit = () => chosen && void w.run((clientEventId) => client.callOp(op, { clientEventId, allocationId: chosen }), onClose, k('released'));
  return (
    <Dialog
      title={label(k('release.title'))}
      onClose={onClose}
      buttons={[
        { label: label(w.retryable ? k('retry') : k('release.confirm')), primary: true, disabled: w.busy || w.blocked || !chosen, onClick: submit },
        { label: label(k('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text">{label(k('release.body'))}</p>
        <fieldset className="o-money__docs">
          <legend className="o-field__label">{label(k('release.payment'))}</legend>
          {allocations.map((a) => (
            <label key={a.allocationId} className="o-money__doc">
              <input type="radio" name={`${ids}-al`} value={a.allocationId} checked={chosen === a.allocationId} onChange={() => setChosen(a.allocationId)} />
              <span className="o-money__doc-number">{label(k(`method.${a.method}`))}</span>
              <span className="o-money__doc-date">{formatDateValue(a.paidOn)}</span>
              <Money centimes={a.amountCentimes} />
            </label>
          ))}
        </fieldset>
        {w.busy && <p role="status">{label(k('working'))}</p>}
        <RefusalLine refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

// ---- the dialogs as form buttons (FormAction.dialog) --------------------------------------------------

type PaidDoc = { id: string; openCentimes: number | null; payments: { allocationId: string; paidOn: string; method: Method; amountCentimes: number; released: boolean }[] };

/** C-11 "Enregistrer un paiement" on a posted customer invoice (payments.record + its allocation). */
export function InvoicePaymentDialog({ rec, onClose }: { rec: PaidDoc & { customerId: string }; onClose: () => void }) {
  return <RegisterPaymentDialog target={{ direction: 'in', partnerId: rec.customerId, documentId: rec.id, openCentimes: rec.openCentimes }} onClose={onClose} />;
}

/** C-21 "Enregistrer un paiement" on a confirmed vendor bill (supplier_payments.record + its allocation). */
export function BillPaymentDialog({ rec, onClose }: { rec: PaidDoc & { supplierId: string | null }; onClose: () => void }) {
  return <RegisterPaymentDialog target={{ direction: 'out', partnerId: rec.supplierId ?? '', documentId: rec.id, openCentimes: rec.openCentimes }} onClose={onClose} />;
}

export function InvoiceReleaseDialog({ rec, onClose }: { rec: PaidDoc; onClose: () => void }) {
  return <ReleaseDialog direction="in" allocations={liveAllocations(rec.payments)} onClose={onClose} />;
}

export function BillReleaseDialog({ rec, onClose }: { rec: PaidDoc; onClose: () => void }) {
  return <ReleaseDialog direction="out" allocations={liveAllocations(rec.payments)} onClose={onClose} />;
}

type PaymentRec = { id: string; partnerId: string | null; partnerName: string | null; amountCentimes: number; allocatedCentimes: number };

/** A status button's dialog (one component per direction and status, made once). */
const statusDialogs = new Map<string, (p: { rec: PaymentRec; onClose: () => void }) => ReactNode>();
export function statusDialogFor(direction: Direction, status: NewStatus) {
  const key = `${direction}:${status}`;
  let c = statusDialogs.get(key);
  if (!c) {
    c = ({ rec, onClose }) => <StatusDialog direction={direction} paymentId={rec.id} status={status} onClose={onClose} />;
    statusDialogs.set(key, c);
  }
  return c;
}

export function CustomerAllocateDialog({ rec, onClose }: { rec: PaymentRec; onClose: () => void }) {
  return <AllocateDialog direction="in" payment={{ id: rec.id, partnerId: rec.partnerId ?? '', partnerName: rec.partnerName ?? '', freeCentimes: rec.amountCentimes - rec.allocatedCentimes }} onClose={onClose} />;
}

export function SupplierAllocateDialog({ rec, onClose }: { rec: PaymentRec; onClose: () => void }) {
  return <AllocateDialog direction="out" payment={{ id: rec.id, partnerId: rec.partnerId ?? '', partnerName: rec.partnerName ?? '', freeCentimes: rec.amountCentimes - rec.allocatedCentimes }} onClose={onClose} />;
}
