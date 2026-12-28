// Comptabilité money writes (REVIEW STOP: money). Every dialog makes its clientEventId when it opens and sends
// the same id on "Réessayer" after a network failure (the server answers the same result, nothing twice). A
// refusal that wrote nothing (over_allocated, invalid_transition…) gives the next attempt a new id, so an edited
// amount is not refused as invalid_event. The PIN is asked by the API client on pin_required (stepUp ops); a
// cancelled PIN writes nothing. Buttons are blocked from the first click (a double click sends one request).
// No amount is computed here: amounts are typed (parseMoney) or copied from the server.
import {
  bankAccountsList,
  billsList,
  cashRegisters,
  instrumentsRejectionReasons,
  invoicesList,
  moroccoDay,
  paymentsAllocate,
  paymentsWriteWarning,
  paymentsRecord,
  paymentsReleaseAllocation,
  paymentsSetStatus,
  statementAccounts,
  supplierPaymentsAllocate,
  supplierPaymentsRecord,
  supplierPaymentsReleaseAllocation,
  supplierPaymentsSetStatus,
  type InstrumentRejectionReasonCode,
  type OpOutput,
  type z,
} from '@erp/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { ApiClient } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { formatMoney } from '../../i18n/format';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { moneyInput, parseMoney } from '../../views/form/parse';
import { formatDateValue } from '../../views/list/widgets';
import { useToast } from '../../views/states/states';
import { grants } from '../permissions';
import type { LabelKey } from '../registry';

import { declares, SettlementEvidence, settlementEvidence, type ProofForm } from './settlement-evidence';
import { PayWholeDialog, useMayCorrectNature, WithholdingLine, type WithholdingDue } from './withholding-line';

const k = (s: string) => `compta:money.${s}` as LabelKey;

export type Direction = 'in' | 'out';
export type Method = 'cash' | 'cheque' | 'transfer' | 'lcn';
export type PaymentStatus = 'recorded' | 'deposited' | 'cleared' | 'bounced' | 'cancelled' | 'endorsed';
export type NewStatus = 'deposited' | 'cleared' | 'bounced' | 'cancelled';

/** Today in Morocco (the database's day for payment and status dates), as YYYY-MM-DD. */
export const todayIso = moroccoDay;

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
  'cheque_future_date',
  'invalid_event',
  'already_decided',
  // 1608: the bill was changed since the person opened it
  'draft_changed',
  'not_found',
  'invalid_amount',
  'cash_default_required',
  'insufficient_cash',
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
  // FW2 (MOS-UX-007): bills.confirm 409, the number is already posted for this supplier (was "Réponse inattendue")
  'duplicate_document',
  // 1170 (P0-2): payments set_status 409, a handed-over cheque / LCN: its outcome is recorded in the cheque module
  'issued_paper_managed',
  // 1189 (W4-7b): a category (salaries, VAT, rent...) on an LCN book; categories are for cheques only
  'category_not_on_lcn',
  // 1485: endorsing a paper that sits on a live deposit slip
  'instrument_unavailable',
  // 1595: expenses.confirm with the books on (the category's account, the month) and its project
  'expense_category_account_required',
  'account_not_postable',
  'period_locked',
  'year_closed',
  'rule_missing',
  'project_closed',
  // 1601: money given back to a customer (ventes/refund.tsx), and the payment it was taken from
  'refund_above_credit',
  'refund_before_credit',
  'refund_linked',
  'refund_matched',
  // 1607: a payment or an expense still matched to a bank statement line cannot be cancelled
  'bank_matched',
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
export const NOTHING_WRITTEN: readonly Refusal[] = ['draft_changed', 'cash_default_required', 'insufficient_cash', 'over_allocated', 'seller_cash_art_193', 'backdated_settlement', 'last_closed_turnover_ht_required', 'ras_certificate_required', 'net_settlement_mismatch', 'partner_mismatch', 'invalid_transition', 'invalid_date', 'cheque_future_date', 'invalid_amount', 'not_found', 'forbidden', 'invalid_input', 'check_required', 'empty_document', 'batch_required', 'supplier_return_link_required', 'supplier_return_link_invalid', 'supplier_return_posting_unavailable', 'supplier_discount_original_required', 'supplier_discount_account_unavailable', 'supplier_discount_stock_return', 'duplicate_document', 'issued_paper_managed', 'category_not_on_lcn', 'instrument_unavailable', 'expense_category_account_required', 'account_not_postable', 'period_locked', 'year_closed', 'rule_missing', 'project_closed', 'refund_above_credit', 'refund_before_credit', 'refund_linked', 'refund_matched', 'bank_matched'];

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
      // nothing written, the advice read before is old: read again without holding the button the refusal brings
      if (r === 'net_settlement_mismatch') void queryClient.invalidateQueries();
      // maybe already written under this id: show the record as it now is
      if (r === 'invalid_event' || r === 'other' || r === 'already_decided' || r === 'draft_changed') await queryClient.invalidateQueries();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  // the same id goes out again: say "Réessayer" (except invalid_event: reload and check first)
  const retryable = refusal !== null && !NOTHING_WRITTEN.includes(refusal) && refusal !== 'invalid_event' && refusal !== 'already_decided';
  return { busy, refusal, run, retryable, blocked: refusal === 'invalid_event' || refusal === 'draft_changed', eventId: () => event.current };
}

/** After the write commits, only its immutable warning is read or retried. */
export function Art193Dialog({ eventId, titleKey, onClose }: { eventId: string; titleKey: LabelKey; onClose: () => void }) {
  const label = useLabel();
  const warning = useOp(paymentsWriteWarning, { clientEventId: eventId }, { retry: false });
  useEffect(() => {
    if (warning.isSuccess && warning.data.art193Warning === false) onClose();
  }, [warning.isSuccess, warning.data, onClose]);

  const close = { label: label(k('close')), onClick: onClose };
  const buttons = warning.isError
    ? [{ label: label(k('retry')), primary: true, disabled: warning.isFetching, onClick: () => void warning.refetch() }, close]
    : [{ ...close, primary: true }];
  return (
    <Dialog title={label(titleKey)} onClose={onClose} buttons={buttons}>
      <div className="o-money">
        {warning.isError ? (
          <p role="alert">{label(k('art193ReadFailed'))}</p>
        ) : warning.data?.art193Warning ? (
          <p className="o-money__refusal" role="alert" data-testid="art193-warning">{label(k('art193Warning'))}</p>
        ) : (
          <p role="status">{label(k('art193Checking'))}</p>
        )}
      </div>
    </Dialog>
  );
}

/** On a supplier's bill a wrong net is VAT to withhold: the line on screen has the button, or the window has no amount to show
 *  (several bills that reach the limit together; one whose calculation could not be read) and offers to pay whole. */
export type Mismatch = 'supplier' | 'endorse' | 'several' | 'unread';

/** What a wrong net means here. `plain`: the bills paid without a declared withholding. */
export function mismatchOf(direction: Direction, lineShown: boolean, bills: number, plain: number): Mismatch | undefined {
  if (direction === 'in') return undefined;
  if (lineShown) return 'supplier';
  return plain === 0 ? undefined : bills > 1 ? 'several' : 'unread';
}

export function RefusalLine({ refusal, mismatch, onWhole, payment }: { refusal: Refusal | null; mismatch?: Mismatch | undefined; onWhole?: () => void; /** a window that pays a document: an amount has its bounds */ payment?: boolean }) {
  const label = useLabel();
  const mayCorrect = useMayCorrectNature();
  if (!refusal) return null;
  const withheld = refusal === 'net_settlement_mismatch' ? mismatch : undefined;
  return (
    <>
      <p className="o-money__refusal" role="alert">
        {label(k(withheld ? `withholding.refused.${withheld === 'supplier' && !mayCorrect ? 'supplierAsk' : withheld}` : payment && refusal === 'invalid_amount' ? 'refusal.payment_amount' : `refusal.${refusal}`))}
      </p>
      {onWhole && (withheld === 'several' || withheld === 'unread') && (
        <button type="button" className="o-btn" onClick={onWhole}>{label(k('withholding.whole.pay'))}</button>
      )}
    </>
  );
}

/** One labelled row of a money dialog. */
export function Row({ labelKey, children, id }: { labelKey: LabelKey; children: ReactNode; id: string }) {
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
  /** Said at the top of the window: who is paid / paying, and for which document. */
  partnerName?: string | null;
  number?: string | null;
}

export interface ActiveBankOption {
  id: string;
  label: string;
  bankName: string | null;
  ribLast4: string | null;
  isDefault: boolean;
}

/** Active company bank accounts the caller may list (cash.manage -> bankAccountsList, else bank.view -> statementAccounts). */
export function useActiveBankAccounts() {
  const granted = usePermissions();
  const canManageCash = grants(granted, ['cash.manage']);
  const canViewBank = !canManageCash && grants(granted, ['bank.view']);
  const full = useOp(bankAccountsList, {}, { enabled: canManageCash, retry: false });
  const basic = useOp(statementAccounts, {}, { enabled: canViewBank, retry: false });
  const banks: ActiveBankOption[] = canManageCash
    ? (full.data ?? [])
        .filter((a) => a.active)
        .map((a) => ({ id: a.id, label: a.label, bankName: a.bankName, ribLast4: a.ribLast4, isDefault: a.isDefault }))
    : canViewBank
      ? (basic.data ?? []).map((a) => ({ id: a.id, label: a.label, bankName: null, ribLast4: null, isDefault: false }))
      : [];
  const defaultBankId = banks.find((b) => b.isDefault)?.id ?? (banks.length === 1 ? banks[0]?.id : null) ?? null;
  return { canReadBanks: canManageCash || canViewBank, banks, defaultBankId };
}

/** The record input: the typed payment, allocated to the document up to its open amount (the rest stays free). */
export function recordInput(
  t: PaymentTarget,
  f: { method: Method; amountCentimes: number; paidOn: string; number: string; bank: string; dueDate: string | null; cashRegisterId: string | null; bankAccountId?: string | null },
  clientEventId: string,
  form: ProofForm = {},
  whole = false,
) {
  const instrument = f.method === 'cheque' || f.method === 'lcn';
  const base = {
    clientEventId,
    method: f.method,
    amountCentimes: f.amountCentimes,
    paidOn: f.paidOn,
    instrument: instrument ? { instrumentNumber: f.number.trim(), ...(f.bank.trim() ? { bankName: f.bank.trim() } : {}), ...(f.dueDate ? { dueDate: f.dueDate } : {}) } : {},
    cashRegisterId: f.method === 'cash' ? f.cashRegisterId : null,
    ...(f.method !== 'cash' && f.bankAccountId ? { bankAccountId: f.bankAccountId } : {}),
    allocations: t.openCentimes === null || t.openCentimes <= 0 ? [] : [{ documentId: t.documentId, ...(settlementEvidence(form, whole) ? { fiscal: settlementEvidence(form, whole) } : {}), amountCentimes: Math.min(f.amountCentimes, t.openCentimes) }],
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
  bankAccountId?: string | null;
}

/** The fields every "record a payment" dialog shares: method, cash register, bank account, amount, date, cheque / LCN details. */
export function usePaymentFields(initialAmount: string, direction: Direction = 'in') {
  const granted = usePermissions();
  const mayCash = grants(granted, ['cash.view']);
  const registers = useOp(cashRegisters, {}, { enabled: mayCash });
  const active = (registers.data ?? []).filter((r) => r.active);
  const defaultRegister = active.find((r) => r.isDefault)?.id ?? (active.length === 1 ? active[0]?.id : null);
  const bankAccounts = useActiveBankAccounts();
  // Espèces for both directions (wave 1b): the server picks the designated or only till when none is chosen
  // (record_customer_payment_once / record_supplier_payment_once), and refuses when it is ambiguous.
  const allowCash = true;
  const [method, setMethod] = useState<Method>('transfer');
  const [amount, setAmount] = useState(initialAmount);
  const [paidOn, setPaidOn] = useState<string | null>(todayIso());
  const [number, setNumber] = useState('');
  const [bank, setBank] = useState('');
  const [dueDate, setDueDate] = useState<string | null>(null);
  const [register, setRegister] = useState<string | null>(null);
  const [bankAccountId, setBankAccountId] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const instrument = method === 'cheque' || method === 'lcn';
  const showBankPicker = bankAccounts.banks.length > 1 && (method === 'transfer' || (direction === 'out' && instrument));
  const selectedBankId = bankAccountId ?? bankAccounts.defaultBankId ?? null;

  /** The checked values, or null (the first missing one is said under the fields). */
  function validate(): PaymentFieldValues | null {
    const cents = parseMoney(amount);
    const registerMissing = method === 'cash' && mayCash && active.length > 1 && !(register ?? defaultRegister);
    const bankMissing = showBankPicker && !selectedBankId;
    const missing =
      cents === null || cents < 1
        ? 'amount'
        : !paidOn
          ? 'paidOn'
          : instrument && !number.trim()
            ? 'number'
            : method === 'lcn' && !dueDate
              ? 'dueDate'
              : registerMissing
                ? 'register'
                : bankMissing
                  ? 'bankAccount'
                  : null;
    setInvalid(missing);
    if (missing || cents === null || !paidOn) return null;
    const pickedBank = method !== 'cash' && (method === 'transfer' || (direction === 'out' && instrument)) && bankAccounts.banks.length > 1 ? selectedBankId : null;
    return {
      method,
      amountCentimes: cents,
      paidOn,
      number,
      bank,
      dueDate,
      cashRegisterId: method === 'cash' ? register ?? defaultRegister ?? null : null,
      ...(pickedBank ? { bankAccountId: pickedBank } : {}),
    };
  }
  return {
    mayCash,
    active,
    defaultRegister,
    banks: bankAccounts.banks,
    defaultBankId: bankAccounts.defaultBankId,
    bankAccountId,
    setBankAccountId,
    showBankPicker,
    allowCash,
    method,
    setMethod,
    amount,
    setAmount,
    paidOn,
    setPaidOn,
    number,
    setNumber,
    bank,
    setBank,
    dueDate,
    setDueDate,
    register,
    setRegister,
    invalid,
    instrument,
    validate,
  };
}
export type PaymentFieldsState = ReturnType<typeof usePaymentFields>;

export function PaymentFields({ f, ids }: { f: PaymentFieldsState; ids: string }) {
  const label = useLabel();
  return (
    <>
      <Row labelKey={k('register.method')} id={`${ids}-m`}>
        <select id={`${ids}-m`} className="o-field__input" value={f.method} onChange={(e) => f.setMethod(e.target.value as Method)}>
          {methodOptions(f.allowCash).map((m) => (
            <option key={m} value={m}>
              {label(k(`method.${m}`))}
            </option>
          ))}
        </select>
      </Row>
      {f.showBankPicker && (
        <Row labelKey={k('register.bankAccount')} id={`${ids}-ba`}>
          <select
            id={`${ids}-ba`}
            className="o-field__input"
            aria-invalid={f.invalid === 'bankAccount' || undefined}
            value={f.bankAccountId ?? f.defaultBankId ?? ''}
            onChange={(e) => f.setBankAccountId(e.target.value || null)}
          >
            {!f.defaultBankId && <option value="">{label(k('register.chooseBankAccount'))}</option>}
            {f.banks.map((b) => (
              <option key={b.id} value={b.id}>
                {b.label}
              </option>
            ))}
          </select>
        </Row>
      )}
      {f.method === 'cash' && (
        f.mayCash && f.active.length > 0 ? (
          <Row labelKey={k('register.register')} id={`${ids}-r`}>
            <select id={`${ids}-r`} className="o-field__input" aria-invalid={f.invalid === 'register' || undefined} value={f.register ?? f.defaultRegister ?? ''} onChange={(e) => f.setRegister(e.target.value)}>
              {!f.defaultRegister && <option value="">{label(k('register.chooseRegister'))}</option>}
              {f.active.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </Row>
        ) : (
          <p className="o-dialog__text">{label(k('register.cashAutoHint'))}</p>
        )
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

/**
 * FIN-01 (Atelier Bois swarm): paying more than the document's open amount from its own dialog (99 999 typed on
 * 2 712 due). Only the open amount is allocated; the excess stays on the partner as an unallocated credit. The
 * dialog asks once, showing the excess, before sending; null = nothing to ask (no excess, or open amount unknown).
 */
export function paymentExcess(t: Pick<PaymentTarget, 'openCentimes'>, amountCentimes: number): number | null {
  if (t.openCentimes === null || t.openCentimes <= 0) return null;
  return amountCentimes > t.openCentimes ? amountCentimes - t.openCentimes : null;
}

/** The sentences of the withholding line, in the active language. */
export const withholdingText = (key: string, values: Record<string, string> = {}): string =>
  (i18n.t as unknown as (k: string, v: Record<string, string>) => string)(`money.withholding.${key}`, { ns: 'compta', ...values });

export function RegisterPaymentDialog({ target, onClose }: { target: PaymentTarget; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useMoneyWrite();
  const ids = useId();
  const [form, setForm] = useState<ProofForm>({});
  const f = usePaymentFields(target.openCentimes === null ? '' : moneyInput(target.openCentimes), target.direction);
  const [recordedEvent, setRecordedEvent] = useState<string | null>(null);
  // FIN-01: the amount whose excess the person saw and confirmed (a changed amount asks again)
  const [excessOk, setExcessOk] = useState<number | null>(null);
  const typed = parseMoney(f.amount);
  const excess = typed === null ? null : paymentExcess(target, typed);
  const asking = excess !== null && excessOk !== typed;
  const [warned, setWarned] = useState(false);
  // 1614: the VAT the line shows, the question it brings (no amount: the server asked, the line did not), the amount paid whole
  const due = useRef<WithholdingDue | null>(null);
  const [question, setQuestion] = useState<WithholdingDue | 'unknown' | null>(null);
  const [wholeOk, setWholeOk] = useState<number | null>(null);
  const [mismatch, setMismatch] = useState<Mismatch | undefined>();
  // what the bill takes: an amount above what is owed leaves the rest as an advance
  const taken = (cents: number) => (target.openCentimes === null ? cents : Math.min(cents, target.openCentimes));
  const onBill = typed === null ? null : taken(typed);

  function submit(paidWhole = false) {
    const fields = f.validate();
    if (!fields) return;
    if (paymentExcess(target, fields.amountCentimes) !== null && excessOk !== fields.amountCentimes) {
      if (!warned) return setWarned(true);
      setExcessOk(fields.amountCentimes);
    }
    const cents = taken(fields.amountCentimes);
    const whole = paidWhole || (wholeOk === cents && !declares(form, cents));
    if (due.current?.ask && !whole) return setQuestion(due.current);
    setMismatch(mismatchOf(target.direction, due.current !== null, 1, declares(form, cents) ? 0 : 1));
    void w.run(
      (eventId) => {
        const input = recordInput(target, fields, eventId, form, whole);
        return target.direction === 'in'
          ? client.callOp(paymentsRecord, input as Parameters<typeof client.callOp<typeof paymentsRecord>>[1])
          : client.callOp(supplierPaymentsRecord, input as Parameters<typeof client.callOp<typeof supplierPaymentsRecord>>[1]);
      },
      () => setRecordedEvent(w.eventId()),
      k('recorded'),
    );
  }

  if (recordedEvent) return <Art193Dialog eventId={recordedEvent} titleKey={k('register.title')} onClose={onClose} />;
  if (question) {
    return (
      <PayWholeDialog
        withheldCentimes={question === 'unknown' ? null : question.withheldCentimes}
        text={withholdingText}
        onClose={() => setQuestion(null)}
        onWithhold={() => { if (question !== 'unknown') { f.setAmount(question.net); setForm(question.proof); } setQuestion(null); }}
        onWhole={() => { setWholeOk(onBill); setQuestion(null); submit(true); }}
      />
    );
  }

  return (
    <Dialog
      title={label(k('register.title'))}
      onClose={onClose}
      buttons={[
        { label: label(w.retryable ? k('retry') : asking && warned ? k('register.excessConfirm') : k('register.confirm')), primary: true, disabled: w.busy || w.blocked, onClick: () => submit() },
        { label: label(k('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text">
          {target.partnerName && <><strong><bdi>{target.partnerName}</bdi></strong> </>}
          {target.number && <bdi>{target.number}</bdi>}
          {target.openCentimes !== null && <><br />{label(k('register.remaining'))} <strong><Money centimes={target.openCentimes} /></strong></>}
        </p>
        <PaymentFields f={f} ids={ids} />
        {asking && warned && target.openCentimes !== null && (
          <p role="alert" className="o-money__warning">
            {i18n.t(target.direction === 'in' ? 'money.register.excess' : 'money.register.excessSupplier', {
              ns: 'compta', open: formatMoney(target.openCentimes), excess: formatMoney(excess!), amount: formatMoney(typed!),
            })}
          </p>
        )}
        {target.openCentimes !== null && target.openCentimes > 0 && (
          <WithholdingLine direction={target.direction} documentId={target.documentId} number={target.number} paidOn={f.paidOn} amount={onBill} proof={form} disabled={w.busy} text={withholdingText}
            onApply={(amount, proof) => { f.setAmount(amount); setForm(proof); }} onProof={setForm} onDue={(d) => { due.current = d; }} />
        )}
        {target.openCentimes !== null && target.openCentimes > 0 && <SettlementEvidence text={s => label(k('fiscal.' + s))} value={form} change={setForm} disabled={w.busy} />}
        {w.busy && <p role="status">{label(k('working'))}</p>}
        <RefusalLine payment refusal={w.refusal} mismatch={mismatch} onWhole={() => setQuestion('unknown')} />
      </div>
    </Dialog>
  );
}

// ---- payment status (C-15 / C-24): deposited / cleared / bounced / cancelled, PIN -------------------

export function StatusDialog({
  direction,
  paymentId,
  status,
  method,
  onClose,
}: {
  direction: Direction;
  paymentId: string;
  status: NewStatus;
  method?: Method;
  onClose: () => void;
}) {
  const label = useLabel();
  const client = useApiClient();
  const w = useMoneyWrite();
  const ids = useId();
  const [statusOn, setStatusOn] = useState<string | null>(todayIso());
  const instrumentKind = status === 'bounced' && (method === 'cheque' || method === 'lcn') ? method : null;
  const reasons = useOp(
    instrumentsRejectionReasons,
    { kind: instrumentKind },
    { enabled: instrumentKind !== null, retry: false },
  );
  const [reasonCode, setReasonCode] = useState<z.infer<typeof InstrumentRejectionReasonCode> | ''>('');
  const [reasonDetail, setReasonDetail] = useState('');
  const isAr = i18n.language.startsWith('ar');
  const needsDetail = reasonCode === 'autre' && !reasonDetail.trim();
  const op = direction === 'in' ? paymentsSetStatus : supplierPaymentsSetStatus;
  // rejecting or cancelling makes the invoices due again: never the blue answer
  const undoes = status === 'cancelled' || status === 'bounced';
  // our own payment leaves the account: "Payé", not "Encaissé" (money received)
  const words = status === 'cleared' && direction === 'out' ? 'paidOut' : status;
  const submit = () =>
    statusOn &&
    !needsDetail &&
    void w.run(
      (clientEventId) =>
        client.callOp(op, {
          clientEventId,
          paymentId,
          status,
          statusOn,
          ...(reasonCode ? { rejectReasonCode: reasonCode } : {}),
          ...(reasonDetail.trim() ? { rejectReason: reasonDetail.trim() } : {}),
        }),
      onClose,
    );
  return (
    <Dialog
      title={label(k(`status.${words}.title`))}
      onClose={onClose}
      buttons={[
        { label: label(w.retryable ? k('retry') : k(`status.${words}.confirm`)), primary: !undoes, destructive: undoes, disabled: w.busy || w.blocked || !statusOn || needsDetail, onClick: submit },
        { label: label(k('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text">{label(k(`status.${words}.body`))}</p>
        <Row labelKey={k('status.date')} id={`${ids}-d`}>
          <DateInput id={`${ids}-d`} value={statusOn} onChange={setStatusOn} invalid={!statusOn} required />
        </Row>
        {instrumentKind && reasons.data && reasons.data.length > 0 && (
          <Row labelKey={k('status.rejectReason')} id={`${ids}-rr`}>
            <select
              id={`${ids}-rr`}
              className="o-field__input"
              value={reasonCode}
              onChange={(e) => setReasonCode(e.target.value as z.infer<typeof InstrumentRejectionReasonCode> | '')}
            >
              <option value="">{label(k('status.rejectReasonPlaceholder'))}</option>
              {reasons.data.map((r) => (
                <option key={r.code} value={r.code}>
                  {isAr ? r.labelAr : r.labelFr}
                </option>
              ))}
            </select>
          </Row>
        )}
        {instrumentKind && reasonCode !== '' && (
          <Row labelKey={k('status.rejectReasonDetail')} id={`${ids}-rd`}>
            <textarea
              id={`${ids}-rd`}
              className="o-field__input"
              maxLength={500}
              required={reasonCode === 'autre'}
              aria-invalid={needsDetail || undefined}
              value={reasonDetail}
              onChange={(e) => setReasonDetail(e.target.value)}
            />
          </Row>
        )}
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
  return rows
    .filter((r) => r.customerId === partnerId && r.openCentimes !== null && r.openCentimes > 0)
    .map((r) => {
      const opening = i18n.t('factures.opening', { ns: 'compta' });
      const number = r.displayNumber ?? (r.kind === 'opening' ? (r.openingRef ? `${r.openingRef} (${opening})` : opening) : '');
      return { id: r.id, number, date: r.invoiceDate, openCentimes: r.openCentimes! };
    });
}
export function openBillsOf(rows: BillRowT[], partnerId: string): OpenDocument[] {
  return rows.filter((r) => r.supplierId === partnerId && r.openCentimes !== null && r.openCentimes > 0).map((r) => ({ id: r.id, number: r.supplierRef ?? billNumber(r), date: r.invoiceDate, openCentimes: r.openCentimes! }));
}

/** A bill's number as the database stores it (no printed form on bills.list: gaps C-20). */
export function billNumber(r: {
  number: number | null;
  year: number | null;
  kind?: string | null;
  status?: string | null;
  supplierRef?: string | null;
  openingRef?: string | null;
}): string {
  if (r.kind === 'opening' && r.openingRef?.trim()) return r.openingRef.trim();
  if (r.number !== null) return `${r.year ?? ''}/${String(r.number).padStart(4, '0')}`;
  const ref = r.supplierRef?.trim();
  // UX-06: opening or confirmed/posted bills without a sequential number never show "Brouillon"
  if (r.kind === 'opening' || r.status === 'confirmed' || r.status === 'posted') {
    return ref || i18n.t('bills.opening', { ns: 'compta' });
  }
  if (!r.status || r.status === 'proposed' || r.status === 'needs_check') {
    return i18n.t('bills.draft', { ns: 'compta' });
  }
  return ref || '/';
}

export async function loadCustomerOpenInvoices(client: ApiClient, customerId: string): Promise<OpenDocument[]> {
  const docs = new Map<string, OpenDocument>();
  let offset = 0;
  for (;;) {
    const page = await client.callOp(invoicesList, {
      filters: ['posted', 'invoices', 'unpaid'], search: { field: 'customerId', text: customerId },
      sort: { field: 'due', dir: 'asc' }, groupBy: null, groupKey: null, offset, limit: 80,
    });
    for (const doc of openInvoicesOf(page.rows, customerId)) docs.set(doc.id, doc);
    offset += page.rows.length;
    if (page.rows.length === 0 || offset >= page.total) return [...docs.values()];
  }
}

export async function loadSupplierOpenBills(client: ApiClient, supplierId: string): Promise<OpenDocument[]> {
  const docs = new Map<string, OpenDocument>();
  let offset = 0;
  for (;;) {
    const page = await client.callOp(billsList, {
      filters: ['confirmed', 'invoices', 'unpaid'], supplierId, search: null,
      sort: { field: 'due', dir: 'asc' }, groupBy: null, groupKey: null, offset, limit: 80,
    });
    for (const doc of openBillsOf(page.rows, supplierId)) docs.set(doc.id, doc);
    offset += page.rows.length;
    if (!page.rows.length || offset >= page.total) return [...docs.values()];
  }
}

export function useOpenDocuments(direction: Direction, partnerId: string, _partnerName: string, enabled = true) {
  const client = useApiClient();
  const inv = useQuery({
    queryKey: [invoicesList.name, 'allocation', partnerId],
    queryFn: () => loadCustomerOpenInvoices(client, partnerId),
    enabled: enabled && direction === 'in' && Boolean(partnerId),
  });
  const bills = useQuery({
    queryKey: [billsList.name, 'allocation', partnerId],
    queryFn: () => loadSupplierOpenBills(client, partnerId),
    enabled: enabled && direction === 'out' && Boolean(partnerId),
  });
  const q = direction === 'in' ? inv : bills;
  const docs = q.data ?? [];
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
  const [recordedEvent, setRecordedEvent] = useState<string | null>(null);
  const due = useRef<WithholdingDue | null>(null);
  const [question, setQuestion] = useState<WithholdingDue | 'unknown' | null>(null);
  const [wholeOk, setWholeOk] = useState<{ doc: string; cents: number | null } | null>(null);
  const [mismatch, setMismatch] = useState<Mismatch | undefined>();
  function submit(paidWhole = false) {
    const cents = parseMoney(shown);
    if (!doc || cents === null || cents < 1) return;
    const whole = paidWhole || (wholeOk?.doc === doc.id && wholeOk.cents === cents && !declares(form, cents));
    if (due.current?.ask && !whole) return setQuestion(due.current);
    setMismatch(mismatchOf(direction, due.current !== null, 1, declares(form, cents) ? 0 : 1));
    const fiscal = settlementEvidence(form, whole);
    void w.run(
      (clientEventId) =>
        client.callOp(op, { clientEventId, paymentId: payment.id, documentId: doc.id, amountCentimes: cents, ...(fiscal ? { fiscal } : {}) }),
      () => setRecordedEvent(w.eventId()),
      k('allocated'),
    );
  }
  if (recordedEvent) return <Art193Dialog eventId={recordedEvent} titleKey={k('allocate.title')} onClose={onClose} />;
  if (question && doc) {
    return (
      <PayWholeDialog
        withheldCentimes={question === 'unknown' ? null : question.withheldCentimes}
        text={withholdingText}
        onClose={() => setQuestion(null)}
        onWithhold={() => { if (question !== 'unknown') { setAmount(question.net); setForm(question.proof); } setQuestion(null); }}
        onWhole={() => { setAmount(shown); setWholeOk({ doc: doc.id, cents: parseMoney(shown) }); setQuestion(null); submit(true); }}
      />
    );
  }
  return (
    <Dialog
      title={label(k('allocate.title'))}
      onClose={onClose}
      buttons={[
        { label: label(w.retryable ? k('retry') : k('allocate.confirm')), primary: true, disabled: w.busy || w.blocked || !doc, onClick: () => submit() },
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
        {doc && (
          <WithholdingLine key={doc.id} direction={direction} documentId={doc.id} number={doc.number} paidOn={todayIso()} paymentId={payment.id} amount={parseMoney(shown)} proof={form}
            disabled={w.busy} text={withholdingText}
            onApply={(net, proof) => { setAmount(net); setForm(proof); }} onProof={setForm} onDue={(d) => { due.current = d; }} />
        )}
        {doc && <SettlementEvidence text={s => label(k('fiscal.' + s))} value={form} change={setForm} disabled={w.busy} />}
        {w.busy && <p role="status">{label(k('working'))}</p>}
        <RefusalLine payment refusal={w.refusal} mismatch={mismatch} onWhole={() => setQuestion('unknown')} />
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
        { label: label(w.retryable ? k('retry') : k('release.confirm')), destructive: true, disabled: w.busy || w.blocked || !chosen, onClick: submit },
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
export function InvoicePaymentDialog({ rec, onClose }: { rec: PaidDoc & { customerId: string; customerName?: string | null; displayNumber?: string | null; openingRef?: string | null }; onClose: () => void }) {
  return <RegisterPaymentDialog target={{ direction: 'in', partnerId: rec.customerId, documentId: rec.id, openCentimes: rec.openCentimes, partnerName: rec.customerName, number: rec.displayNumber ?? rec.openingRef }} onClose={onClose} />;
}

/** C-21 "Enregistrer un paiement" on a confirmed vendor bill (supplier_payments.record + its allocation). */
export function BillPaymentDialog({ rec, onClose }: { rec: PaidDoc & { supplierId: string | null; supplierName?: string | null } & Parameters<typeof billNumber>[0]; onClose: () => void }) {
  return <RegisterPaymentDialog target={{ direction: 'out', partnerId: rec.supplierId ?? '', documentId: rec.id, openCentimes: rec.openCentimes, partnerName: rec.supplierName, number: billNumber(rec) }} onClose={onClose} />;
}

export function InvoiceReleaseDialog({ rec, onClose }: { rec: PaidDoc; onClose: () => void }) {
  return <ReleaseDialog direction="in" allocations={liveAllocations(rec.payments)} onClose={onClose} />;
}

export function BillReleaseDialog({ rec, onClose }: { rec: PaidDoc; onClose: () => void }) {
  return <ReleaseDialog direction="out" allocations={liveAllocations(rec.payments)} onClose={onClose} />;
}

type PaymentRec = { id: string; method?: Method; partnerId: string | null; partnerName: string | null; amountCentimes: number; allocatedCentimes: number; refundedCentimes?: number | undefined };

/** What no invoice uses yet of a payment, less what was given back to the customer from it (1601). */
export const freeOf = (p: Pick<PaymentRec, 'amountCentimes' | 'allocatedCentimes' | 'refundedCentimes'>): number => p.amountCentimes - p.allocatedCentimes - (p.refundedCentimes ?? 0);

/** A status button's dialog (one component per direction and status, made once). */
const statusDialogs = new Map<string, (p: { rec: PaymentRec; onClose: () => void }) => ReactNode>();
export function statusDialogFor(direction: Direction, status: NewStatus) {
  const key = `${direction}:${status}`;
  let c = statusDialogs.get(key);
  if (!c) {
    c = ({ rec, onClose }) => <StatusDialog direction={direction} paymentId={rec.id} status={status} method={rec.method} onClose={onClose} />;
    statusDialogs.set(key, c);
  }
  return c;
}

export function CustomerAllocateDialog({ rec, onClose }: { rec: PaymentRec; onClose: () => void }) {
  return <AllocateDialog direction="in" payment={{ id: rec.id, partnerId: rec.partnerId ?? '', partnerName: rec.partnerName ?? '', freeCentimes: freeOf(rec) }} onClose={onClose} />;
}

export function SupplierAllocateDialog({ rec, onClose }: { rec: PaymentRec; onClose: () => void }) {
  return <AllocateDialog direction="out" payment={{ id: rec.id, partnerId: rec.partnerId ?? '', partnerName: rec.partnerName ?? '', freeCentimes: rec.amountCentimes - rec.allocatedCentimes }} onClose={onClose} />;
}
