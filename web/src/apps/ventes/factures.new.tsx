// "Nouveau" on Ventes › Factures clients (audit N2, REVIEW STOP: money): a free-form DRAFT invoice. The person picks
// the customer (partner-pick.tsx), may give the invoice and due dates (left empty: the posting day is used), and
// types the lines: an optional item, a description, the quantity, an optional unit, the unit price and the VAT rate
// (from vat.rates, active ones). invoices.create makes the draft (sales.manage) and it opens; posting stays the
// form's Confirmer (invoices.post, sales.post, PIN). No amount is shown or computed here: HT / VAT / TTC are the
// database's, read on the draft. The event id and the fixed body follow factures.draft.ts (NewInvoiceWrite).
// FW1 (UX audit 2026-12-01):
// - MOS-UX-001: typed work is never lost by accident. While a customer or a line is filled, Échap, the close button,
//   Annuler, an in-app link or Back ask first ("Enregistrer le brouillon / Ne pas enregistrer / Rester", as the quote
//   form's leave guard), and a reload or a tab close gets the browser's own warning (beforeunload).
// - MOS-UX-013: the quote form's defaults. A new line has VAT 20 %; the dates show today and today + the customer's
//   payment terms. Left as shown they are sent empty, exactly as before (the database takes the posting day and the
//   customer's terms: app._resolved_due), so a draft confirmed another day is never back-dated.
// - MOS-UX-008: every problem at once, each under its own line and field (aria-invalid + aria-describedby), a
//   summary line, the focus on the first one. Untouched empty lines are left out, as on the quote form.
import { customersGet } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useBlocker, useLocation, useNavigate } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { Many2One } from '../../views/form/Many2One';
import { dateText } from '../../views/form/parse';
import { useToast } from '../../views/states/states';
import { todayIso } from '../comptabilite/money';
import { itemPickSource } from '../items-pick';
import { PartnerPicker, type Partner } from '../partner-pick';
import { grants } from '../permissions';
import type { LabelKey } from '../registry';
import { useUnitOptions, useVatOptions } from './devis.form';
import { vatOptionsFor } from './vat2026';
import {
  addDays,
  checkNewInvoice,
  createRetryable,
  descriptionAfterItemChange,
  linesToSend,
  MAX_LINES,
  NewInvoiceWrite,
  planNewInvoice,
  untouchedLine,
  type CreateRefusal,
  type FieldProblem,
  type LineField,
  type NewInvoiceProblem,
  type TypedLine,
} from './factures.draft';
import { INVOICE_PATH } from './factures.logic';
import { LatePayerBanner } from './wholesale/LatePayerBanner';
import './factures.css';

const SP = ' ';
const k = (s: string) => `ventes:newInvoice.${s}` as LabelKey;
const NO_ID = '00000000-0000-4000-8000-000000000000';

interface Row extends TypedLine {
  key: string;
  /** The item was changed and the description typed for the old one was kept: said under the line. */
  descriptionKept?: boolean;
  /** The picked item's name (shown in the picker; the old name when another item is picked). */
  itemName?: string | null;
}

/** GA-04: the line's product picker asks the server as typed (items.pick), never the whole catalogue per line. */
const ITEMS = itemPickSource();

/** As the quote form (devis.form.ts newQuoteLine): quantity 1, VAT 20 %. */
export const DEFAULT_VAT_BP = '2000';

let seq = 0;
const blank = (): Row => ({ key: `l${++seq}`, itemId: null, description: '', qty: '1', unitId: null, price: '', vatRateBp: DEFAULT_VAT_BP });

/** A date field: shown as proposed (auto: sent empty) until the person changes it. */
type DateField = { auto: true } | { auto: false; value: string | null };

/** The customer's payment terms in days (customers.get, partners.view); null when unknown or not visible. */
function useCustomerTerms(customer: Partner | null): number | null {
  const granted = usePermissions();
  const enabled = customer !== null && grants(granted, ['partners.view']);
  const q = useOp(customersGet, { customerId: customer?.id ?? NO_ID }, { enabled });
  return enabled ? (q.data?.paymentTermsDays ?? null) : null;
}

export function NewInvoiceDialog({ onClose }: { onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const ids = useId();
  // made once, when the dialog opens (factures.draft.ts: kept after a lost answer, renewed only after a refusal that wrote nothing)
  const [write] = useState(() => new NewInvoiceWrite());
  const sending = useRef(false);
  // something went out without a certain answer: the list is read again on close (a draft may exist)
  const unsure = useRef(false);
  const [busy, setBusy] = useState(false);
  const [fixed, setFixed] = useState(false);
  const [problem, setProblem] = useState<NewInvoiceProblem | null>(null);
  const [refusal, setRefusal] = useState<CreateRefusal | null>(null);
  const [text, setText] = useState('');
  const [customer, setCustomer] = useState<Partner | null>(null);
  const [invoiceDateField, setInvoiceDateField] = useState<DateField>({ auto: true });
  const [dueDateField, setDueDateField] = useState<DateField>({ auto: true });
  const [lines, setLines] = useState<Row[]>(() => [blank()]);
  // after a refused "Créer": every problem is drawn (and follows the typing until it is fixed)
  const [showProblems, setShowProblems] = useState(false);
  const [focusTick, setFocusTick] = useState(0);
  // MOS-UX-001: Échap / close / Annuler asked to leave; the router blocker covers links and Back
  const [askLeave, setAskLeave] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const locked = busy || fixed;

  const terms = useCustomerTerms(customer);
  const today = todayIso();
  // what the fields show; what is sent stays empty while a field is still the proposal (the database decides then)
  const shownInvoiceDate = invoiceDateField.auto ? today : invoiceDateField.value;
  const shownDueDate = dueDateField.auto ? (terms !== null ? addDays(shownInvoiceDate ?? today, terms) : null) : dueDateField.value;
  const sentDates = { invoiceDate: invoiceDateField.auto ? null : invoiceDateField.value, dueDate: dueDateField.auto ? null : dueDateField.value };
  const problems = showProblems && !locked ? checkNewInvoice(customer?.id ?? null, { invoiceDate: shownInvoiceDate, dueDate: shownDueDate }, lines) : null;

  // typed work worth a question before it goes (a customer picked, or a line touched)
  const dirty = customer !== null || lines.some((l) => !untouchedLine(l));
  // the leave guard reads this at navigation time (set after each render; cleared at once when the draft is made)
  const dirtyRef = useRef(dirty);
  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirtyRef.current && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // the focus goes to the first field in error after a refused "Créer"
  useEffect(() => {
    if (focusTick === 0) return;
    box.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [focusTick]);

  const close = () => {
    if (unsure.current) void queryClient.invalidateQueries();
    onClose();
  };
  /** Échap, the close button, Annuler: ask first while typed work would be lost. */
  const requestClose = () => (dirty && !busy ? setAskLeave(true) : close());

  async function create() {
    if (sending.current) return;
    // a body not fixed yet: every problem is said at once, nothing is sent
    if (!write.fixed && checkNewInvoice(customer?.id ?? null, { invoiceDate: shownInvoiceDate, dueDate: shownDueDate }, lines).count > 0) {
      setShowProblems(true);
      setProblem(null);
      setRefusal(null);
      setFocusTick((n) => n + 1);
      return;
    }
    sending.current = true;
    setBusy(true);
    setProblem(null);
    setRefusal(null);
    try {
      const r = await write.send(client, () => planNewInvoice(customer?.id ?? null, sentDates, linesToSend(lines)));
      setFixed(write.fixed);
      if ('problem' in r) return setProblem(r.problem);
      if ('refusal' in r) {
        unsure.current = unsure.current || write.fixed;
        return setRefusal(r.refusal);
      }
      // made: nothing is lost any more, leaving needs no question
      dirtyRef.current = false;
      await queryClient.invalidateQueries();
      onClose();
      toast.success(label(k('made')));
      navigate(`${INVOICE_PATH}/${encodeURIComponent(r.id)}`, { state: { from: `${location.pathname}${location.search}` } });
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const leaving = askLeave || blocker.state === 'blocked';
  const stay = () => {
    setAskLeave(false);
    if (blocker.state === 'blocked') blocker.reset();
  };
  const discard = () => {
    dirtyRef.current = false;
    setAskLeave(false);
    if (blocker.state === 'blocked') blocker.proceed();
    else close();
  };
  const saveDraft = () => {
    // the draft opens once made (create goes to it); a problem keeps the dialog open with every field marked
    setAskLeave(false);
    if (blocker.state === 'blocked') blocker.reset();
    void create();
  };

  const retry = refusal !== null && createRetryable(refusal);
  // a refusal the dialog cannot settle (no session, an unknown code, invalid_event): a way out to the list, read again
  const stuck = refusal === 'other' || refusal === 'invalid_event';
  const put = (key: string, patch: Partial<Row>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const err = (name: string) => `${ids}-${name}-err`;
  const firstKey = lines[0]?.key;

  return (
    <>
      <Dialog
        title={label(k('title'))}
        onClose={requestClose}
        buttons={[
          { label: label(k(retry ? 'retry' : 'create')), primary: true, disabled: busy || refusal === 'invalid_event', onClick: () => void create() },
          ...(stuck
            ? [
                {
                  label: label(k('closeToList')),
                  onClick: () => {
                    unsure.current = true;
                    close();
                  },
                },
              ]
            : [{ label: label(k('cancel')), onClick: requestClose }]),
        ]}
      >
        <div className="o-new-invoice" ref={box}>
          <p className="o-dialog__text">{label(k('intro'))}</p>
          {customer ? (
            <p className="o-dialog__text">
              <strong>{label(k('customer'))}</strong>
              {SP}
              {customer.name}
              {SP}
              {!locked && (
                <button type="button" className="o-link" onClick={() => setCustomer(null)}>
                  {label(k('change'))}
                </button>
              )}
            </p>
          ) : (
            <>
              <PartnerPicker
                side="customer"
                text={text}
                onText={setText}
                onPick={(p) => {
                  setCustomer(p);
                  setProblem(null);
                }}
                invalid={problems?.customer === true}
                describedBy={problems?.customer ? err('customer') : undefined}
                labels={{ field: label(k('customer')), placeholder: label(k('search')), loading: label(k('loading')), none: label(k('none')), failed: label(k('failed')) }}
              />
              {problems?.customer && (
                <p className="o-field__error" id={err('customer')}>
                  {label(k('problem.customer'))}
                </p>
              )}
            </>
          )}
          <LatePayerBanner customerId={customer?.id} />
          <div className="o-new-invoice__dates">
            <div className="o-field">
              <label className="o-field__label" htmlFor={`${ids}-d`}>
                {label(k('invoiceDate'))}
              </label>
              <div className="o-field__value">
                {locked ? <span>{dateText(shownInvoiceDate)}</span> : <DateInput id={`${ids}-d`} value={shownInvoiceDate} onChange={(v) => setInvoiceDateField({ auto: false, value: v })} />}
              </div>
            </div>
            <div className="o-field">
              <label className="o-field__label" htmlFor={`${ids}-e`}>
                {label(k('dueDate'))}
              </label>
              <div className="o-field__value">
                {locked ? (
                  <span>{dateText(shownDueDate)}</span>
                ) : (
                  <DateInput id={`${ids}-e`} value={shownDueDate} onChange={(v) => setDueDateField({ auto: false, value: v })} invalid={problems?.dates === true || problem === 'dates'} describedBy={problems?.dates ? err('dates') : undefined} />
                )}
                {problems?.dates && (
                  <p className="o-field__error" id={err('dates')}>
                    {label(k('problem.dates'))}
                  </p>
                )}
              </div>
            </div>
          </div>
          <p className="o-dialog__text">{label(k('datesHint'))}</p>
          {dueDateField.auto && terms !== null && <p className="o-dialog__text">{i18n.t('newInvoice.termsHint', { ns: 'ventes', days: terms })}</p>}
          <fieldset className="o-new-invoice__lines">
            <legend className="o-field__label">{label(k('lines'))}</legend>
            <div className="o-new-invoice__line o-new-invoice__head" aria-hidden="true">
              {(['item', 'description', 'qty', 'unit', 'price', 'vat'] as const).map((c) => (
                <span key={c}>{label(k(`head.${c}`))}</span>
              ))}
              <span />
            </div>
            {lines.map((l, i) => (
              <LineRow
                key={l.key}
                line={l}
                n={i + 1}
                invoiceDate={shownInvoiceDate}
                disabled={locked}
                problems={problems?.lines[l.key] ?? (problems?.list && l.key === firstKey ? { description: 'description' } : {})}
                listError={problems?.list && l.key === firstKey ? err('list') : undefined}
                onChange={(patch) => put(l.key, patch)}
                onRemove={lines.length > 1 ? () => setLines((ls) => ls.filter((x) => x.key !== l.key)) : null}
              />
            ))}
            {problems?.list && (
              <p className="o-field__error" id={err('list')}>
                {label(k(`problem.${problems.list}`))}
              </p>
            )}
            {!locked && lines.length < MAX_LINES && (
              <button type="button" className="o-link" onClick={() => setLines((ls) => [...ls, blank()])}>
                {label(k('addLine'))}
              </button>
            )}
          </fieldset>
          {busy && (
            <p className="o-dialog__text" role="status">
              {label(k('working'))}
            </p>
          )}
          {problems && problems.count > 0 && (
            <p className="o-new-invoice__refusal" role="alert">
              {i18n.t('newInvoice.fix.summary', { ns: 'ventes', count: problems.count })}
            </p>
          )}
          {problem && (
            <p className="o-new-invoice__refusal" role="alert">
              {label(k(`problem.${problem}`))}
            </p>
          )}
          {refusal && (
            <p className="o-new-invoice__refusal" role="alert">
              {label(k(`refusal.${refusal}`))}
            </p>
          )}
        </div>
      </Dialog>
      {leaving && (
        <Dialog
          title={label(k('leave.title'))}
          onClose={stay}
          buttons={[
            { label: label(k('leave.save')), primary: true, onClick: saveDraft },
            { label: label(k('leave.discard')), destructive: true, onClick: discard },
            { label: label(k('leave.stay')), onClick: stay },
          ]}
        >
          <p className="o-dialog__text">{label(k('leave.body'))}</p>
        </Dialog>
      )}
    </>
  );
}

/** The message of one field in error, with the line's number (catalogue ventes:newInvoice.fieldError.*). */
const fieldText = (p: FieldProblem, line: number) => i18n.t(`newInvoice.fieldError.${p}` as 'newInvoice.fieldError.price', { ns: 'ventes', line });

function LineRow({
  line,
  n,
  invoiceDate,
  disabled,
  problems,
  listError,
  onChange,
  onRemove,
}: {
  line: Row;
  n: number;
  invoiceDate: string | null;
  disabled: boolean;
  problems: Partial<Record<LineField, FieldProblem>>;
  /** The "add at least one line" message, tied to this (first) line's description. */
  listError?: string | undefined;
  onChange: (patch: Partial<Row>) => void;
  onRemove: (() => void) | null;
}) {
  const label = useLabel();
  const units = useUnitOptions();
  const ids = useId();
  // VAT 2026: 7 % / 14 % only for an invoice dated before 2026 (a line keeps the rate it already has)
  const rates = vatOptionsFor(useVatOptions(), invoiceDate, { keep: line.vatRateBp });
  const name = (key: string) => `${label(k(`line.${key}`))}${SP}${n}`;
  // shown above each field on a phone only (the header row is hidden there); the field keeps its own aria-label
  const cell = (key: 'item' | 'description' | 'qty' | 'unit' | 'price' | 'vat') => (
    <span className="o-new-invoice__cell-label" aria-hidden="true">
      {label(k(`head.${key}`))}
    </span>
  );
  const errId = (f: LineField) => `${ids}-${f}-err`;
  // the list's own message ("add at least one line") replaces the first description's
  const own = (f: LineField) => problems[f] !== undefined && !(f === 'description' && listError);
  /** aria-invalid / aria-describedby of one field. */
  const a11y = (f: LineField) => {
    const by = [own(f) ? errId(f) : undefined, f === 'description' ? listError : undefined].filter(Boolean).join(' ');
    return { 'aria-invalid': problems[f] !== undefined || undefined, 'aria-describedby': by || undefined };
  };
  const message = (f: LineField) =>
    own(f) ? (
      <span className="o-field__error" id={errId(f)}>
        {fieldText(problems[f]!, n)}
      </span>
    ) : null;
  function pickItem(item: { value: string; label: string } | null) {
    const itemId = item?.value ?? null;
    if (itemId === line.itemId) return;
    // the old item's name as description goes (the database writes the new item's name); a typed one stays, said
    const old = line.itemId ? (line.itemName ?? null) : null;
    const next = line.itemId ? descriptionAfterItemChange(line.description, old) : { description: line.description, kept: false };
    onChange({ itemId, itemName: item?.label ?? null, unitId: null, description: next.description, descriptionKept: next.kept });
  }
  return (
    <div className="o-new-invoice__line">
      <label className="o-new-invoice__cell">
        {cell('item')}
        {disabled ? (
          <input className="o-field__input" aria-label={name('item')} value={line.itemName ?? ''} disabled readOnly />
        ) : (
          <Many2One id={`${line.key}-item`} label={name('item')} placeholder={label(k('noItem'))} value={line.itemId ? { value: line.itemId, label: line.itemName ?? '' } : null} onChange={pickItem} source={ITEMS} />
        )}
      </label>
      <label className="o-new-invoice__cell">
        {cell('description')}
        <input className="o-field__input" aria-label={name('description')} {...a11y('description')} value={line.description} maxLength={300} disabled={disabled} onChange={(e) => onChange({ description: e.target.value, descriptionKept: false })} />
        {message('description')}
      </label>
      <label className="o-new-invoice__cell">
        {cell('qty')}
        <input className="o-field__input o-new-invoice__num" inputMode="decimal" aria-label={name('qty')} {...a11y('qty')} value={line.qty} disabled={disabled} onChange={(e) => onChange({ qty: e.target.value })} />
        {message('qty')}
      </label>
      <label className="o-new-invoice__cell">
        {cell('unit')}
        <select className="o-field__input" aria-label={name('unit')} value={line.unitId ?? ''} disabled={disabled} onChange={(e) => onChange({ unitId: e.target.value || null })}>
          <option value="">{label(k('defaultUnit'))}</option>
          {units.map((u) => (
            <option key={u.value} value={u.value}>
              {u.label}
            </option>
          ))}
        </select>
      </label>
      <label className="o-new-invoice__cell">
        {cell('price')}
        <input className="o-field__input o-new-invoice__num" inputMode="decimal" aria-label={name('price')} {...a11y('price')} value={line.price} disabled={disabled} onChange={(e) => onChange({ price: e.target.value })} />
        {message('price')}
      </label>
      <label className="o-new-invoice__cell">
        {cell('vat')}
        <select className="o-field__input" aria-label={name('vat')} {...a11y('vat')} value={line.vatRateBp ?? ''} disabled={disabled} onChange={(e) => onChange({ vatRateBp: e.target.value || null })}>
          <option value="" />
          {rates.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
        {message('vat')}
      </label>
      {onRemove && !disabled ? (
        <button type="button" className="o-link" aria-label={name('remove')} onClick={onRemove}>
          {label(k('remove'))}
        </button>
      ) : (
        <span />
      )}
      {line.descriptionKept && (
        <p className="o-new-invoice__note" role="note">
          {label(k('descriptionKept'))}
        </p>
      )}
    </div>
  );
}
