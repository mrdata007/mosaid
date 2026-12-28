// "Nouveau" on Ventes › Factures clients (audit N2, REVIEW STOP: money): a free-form DRAFT invoice. The person picks
// the customer (partner-pick.tsx), may give the invoice and due dates (left empty: the posting day is used), and
// types the lines: an optional item, a description, the quantity, an optional unit, the unit price and the VAT rate
// (from vat.rates, active ones). invoices.create makes the draft (sales.manage) and it opens; posting stays the
// form's Confirmer (invoices.post, sales.post, PIN). Live HT / TVA / TTC totals preview uses exact BigInt half-up
// per-rate VAT math matching the backend (factures.draft.ts previewNewInvoiceTotals); saved totals come from the draft.
// The event id and the fixed body follow factures.draft.ts (NewInvoiceWrite).
// FW1 (UX audit 2026-12-01) & UX-02 (UX audit 2026-12):
// - MOS-UX-001 / UX-02: typed work is never lost by accident. While any field (customer, search text, dates, or any
//   line field) is modified, Échap, backdrop click, the close button, Annuler, an in-app link or Back ask first
//   ("Enregistrer le brouillon / Ne pas enregistrer / Rester", matching the quote form's leave guard), and a reload or
//   a tab close gets the browser's own warning (beforeunload). Clean empty modals close immediately with no prompt.
// - MOS-UX-013: the quote form's defaults. A new line has VAT 20 %; the dates show today and today + the customer's
//   payment terms. Left as shown they are sent empty, exactly as before (the database takes the posting day and the
//   customer's terms: app._resolved_due), so a draft confirmed another day is never back-dated.
// - MOS-UX-008: every problem at once, each under its own line and field (aria-invalid + aria-describedby), a
//   summary line, the focus on the first one. Untouched empty lines are left out, as on the quote form.
import '../../i18n/ns/ventes';
import { customersGet, meCompany, pricesForLine } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useBlocker, useLocation, useNavigate } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { formatNumber } from '../../i18n/format';
import { Money } from '../../i18n/Money';
import { badDateIn } from '../../lib/bad-date';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { Many2One } from '../../views/form/Many2One';
import { dateText, moneyInput, parseQty, qtyInput } from '../../views/form/parse';
import { ErrorState, Loading, useToast } from '../../views/states/states';
import type { Invoice } from './factures.form';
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
  lineModified,
  linesToSend,
  MAX_LINES,
  NewInvoiceWrite,
  planNewInvoice,
  previewNewInvoiceTotals,
  type CreateRefusal,
  type FieldProblem,
  type LineField,
  type NewInvoiceProblem,
  type TypedLine,
} from './factures.draft';
import { INVOICE_PATH } from './factures.logic';
import { LatePayerBanner } from './wholesale/LatePayerBanner';
import { CustomerInvoiceNeeds } from './customer-needs';
import { useCanSeePrices } from './wholesale/lines';
import './factures.css';

const SP = ' ';
const k = (s: string) => `ventes:newInvoice.${s}` as LabelKey;
const NO_ID = '00000000-0000-4000-8000-000000000000';
/** Western digits (0-9) rate formatter for mixed-VAT breakdown (2000 -> "20", 1250 -> "12,5"). */
const formatRate = (bp: number) => formatNumber(bp / 100, { maximumFractionDigits: 2 });

interface Row extends TypedLine {
  key: string;
  /** The item was changed and the description typed for the old one was kept: said under the line. */
  descriptionKept?: boolean;
  /** The picked item's name (shown in the picker; the old name when another item is picked). */
  itemName?: string | null;
  /** The price the price list proposed for this line: replaced by the next proposal, a typed one never. */
  autoPrice?: string | undefined;
  /** An item was picked here: its price and VAT rate are asked for. */
  proposes?: boolean;
  /** The person chose the VAT rate: a proposal keeps it. */
  vatTyped?: boolean;
  /** The basis (priceBasis) whose price was answered or refused; another one on the line = its price is still to come. */
  pricedFor?: string;
  /** The basis whose price could not be read, not yet said by « Créer ». */
  unread?: string | undefined;
}

/** How long "Créer" waits for a price on its way before it goes on with what is on the screen. */
const PRICE_WAIT_MS = 5000;

/** What the price of a line is asked for (a price rule can depend on each); null = nothing to ask. */
function priceAsk(line: Row, canSee: boolean) {
  const qty = parseQty(line.qty);
  return line.proposes && canSee && line.itemId && qty !== null && qty > 0 ? { itemId: line.itemId, unitId: line.unitId, qty } : null;
}

const priceBasis = (customerId: string | null, pricesIncludeVat: boolean | undefined, ask: NonNullable<ReturnType<typeof priceAsk>>) =>
  [customerId, ask.itemId, ask.unitId, ask.qty, pricesIncludeVat].join('|');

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

/** Never copy links to order/delivery lines, verification, exemption evidence or settlement. */
export function copiedInvoiceLines(source: Invoice, pricesIncludeVat: boolean): Row[] {
  // 1568: a deposit deducted is not copied (a copy deducts nothing; the database writes deductions from an order only)
  return source.lines.filter((l) => !l.deductsInvoiceId).map((l) => ({
    ...blank(), itemId: l.itemId, description: l.description, unitId: l.unitId,
    qty: qtyInput(l.qty), vatRateBp: String(l.vatRateBp),
    price: source.pricesIncludeVat === pricesIncludeVat ? moneyInput(l.unitPriceCentimes) : '',
  }));
}

export function DuplicateInvoice({ rec, onClose }: { rec: Invoice; onClose: () => void }) {
  const company = useOp(meCompany, {});
  if (company.isPending) return <Loading rows={4} />;
  if (!company.data) return <ErrorState error={company.error} onRetry={company.refetch} />;
  return <NewInvoiceDialog onClose={onClose} source={rec} />;
}

/** Opened from a folder (Marchés > Dossiers, 1627): its client, the lines proposed, and the draft filed in it. */
export interface InvoiceFolder {
  id: string;
  customer: Partner;
  /** Prices as the company types them (`pricesIncludeVat`), an empty price is to type. */
  lines: (Partial<TypedLine> & { itemName?: string | null })[];
  pricesIncludeVat: boolean;
}

export function NewInvoiceDialog({ onClose, invoicePath = INVOICE_PATH, source, folder }: {
  onClose: () => void; invoicePath?: string; source?: Invoice; folder?: InvoiceFolder;
}) {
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
  const canSee = useCanSeePrices();
  // left while "Créer" was waiting for a price: nothing is made
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // something went out without a certain answer: the list is read again on close (a draft may exist)
  const unsure = useRef(false);
  const [busy, setBusy] = useState(false);
  const [fixed, setFixed] = useState(false);
  const [problem, setProblem] = useState<NewInvoiceProblem | null>(null);
  const [unread, setUnread] = useState(false);
  const [refusal, setRefusal] = useState<CreateRefusal | null>(null);
  const [text, setText] = useState('');
  const [customer, setCustomer] = useState<Partner | null>(() => source ? { id: source.customerId, name: source.customerName } : (folder?.customer ?? null));
  const [invoiceDateField, setInvoiceDateField] = useState<DateField>({ auto: true });
  const [dueDateField, setDueDateField] = useState<DateField>({ auto: true });
  const [invoiceDateTyping, setInvoiceDateTyping] = useState(false);
  const [dueDateTyping, setDueDateTyping] = useState(false);
  const company = useOp(meCompany, {});
  const pricesIncludeVat = company.data?.pricesIncludeVat ?? false;
  const [lines, setLines] = useState<Row[]>(() => source ? copiedInvoiceLines(source, pricesIncludeVat) : folder?.lines.length ? folder.lines.map((l) => ({ ...blank(), ...l })) : [blank()]);
  const [reviewedBasis, setReviewedBasis] = useState(folder?.pricesIncludeVat ?? pricesIncludeVat);
  const staleCopy = (!!source || !!folder) && company.data !== undefined && reviewedBasis !== pricesIncludeVat;
  // Reset before painting the new basis. An uncertain write retains its exact body for replay.
  if (staleCopy && !fixed && !busy) {
    setLines(rows => rows.map(row => ({ ...row, price: '' })));
    setReviewedBasis(pricesIncludeVat);
    setRefusal('price_basis_changed');
  }
  // after a refused "Créer": every problem is drawn (and follows the typing until it is fixed)
  const [showProblems, setShowProblems] = useState(false);
  const [focusTick, setFocusTick] = useState(0);
  // MOS-UX-001 / UX-02: Échap / backdrop / close / Annuler asked to leave; the router blocker covers links and Back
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
  const preview = previewNewInvoiceTotals(lines, pricesIncludeVat);

  // typed work worth a question before it goes (customer picked/typed, dates edited, extra line added, or any line field changed)
  const dirty =
    (customer !== null && !folder) ||
    text.trim() !== '' ||
    !invoiceDateField.auto ||
    !dueDateField.auto ||
    invoiceDateTyping ||
    dueDateTyping ||
    lines.length > 1 ||
    lines.some((l) => lineModified(l, DEFAULT_VAT_BP));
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
  /** Échap, backdrop click, the close button, Annuler: ask first while typed work would be lost. */
  const requestClose = () => {
    if (busy) return;
    if (dirty) setAskLeave(true);
    else close();
  };

  /**
   * The lines with the prices still on their way (the pause before asking included): asked now, and proposed() keeps a
   * typed price. A refused or late answer leaves the price as it is and marks the line unread.
   */
  async function pricedLines(): Promise<Row[]> {
    const incl = company.data?.pricesIncludeVat;
    const customerId = customer?.id ?? null;
    const waiting = lines.flatMap((line) => {
      const ask = priceAsk(line, canSee);
      return ask && line.pricedFor !== priceBasis(customerId, incl, ask) ? [{ key: line.key, ask }] : [];
    });
    if (waiting.length === 0) return lines;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answer = await Promise.race([
      client.callOp(pricesForLine, { customerId, date: null, pricesIncludeVat: incl, lines: waiting.map((w) => w.ask) }).catch(() => null),
      new Promise<null>((done) => {
        timer = setTimeout(done, PRICE_WAIT_MS, null);
      }),
    ]);
    clearTimeout(timer);
    return lines.map((line) => {
      const i = waiting.findIndex((w) => w.key === line.key);
      if (i < 0) return line;
      const basis = priceBasis(customerId, incl, waiting[i]!.ask);
      const p = answer?.lines[i];
      return p ? { ...proposed(line, p), pricedFor: basis, unread: undefined } : { ...line, pricedFor: basis, unread: basis };
    });
  }

  async function create() {
    if (sending.current || (staleCopy && !write.fixed)) return;
    // the leave question saves through here too; the tick gives the cursor back to the box once that window is closed
    if (!write.fixed && badDateIn(box.current)) return setFocusTick((n) => n + 1);
    sending.current = true;
    setBusy(true);
    setProblem(null);
    setRefusal(null);
    try {
      // a fixed body is sent again as it is: no price is asked
      const rows = write.fixed ? lines : await pricedLines();
      if (!alive.current) return;
      if (rows !== lines) setLines(rows);
      // a proposed price that could not be read again would go out unnoticed: said once, the next « Créer » saves
      const older = (l: Row) => {
        const ask = priceAsk(l, canSee);
        return !!ask && l.unread === priceBasis(customer?.id ?? null, company.data?.pricesIncludeVat, ask) && l.price !== '' && l.price === l.autoPrice;
      };
      if (!write.fixed && rows.some(older)) {
        setLines(rows.map((l) => ({ ...l, unread: undefined })));
        setUnread(true);
        return;
      }
      setUnread(false);
      // a body not fixed yet: every problem is said at once, nothing is sent
      if (!write.fixed && checkNewInvoice(customer?.id ?? null, { invoiceDate: shownInvoiceDate, dueDate: shownDueDate }, rows).count > 0) {
        setShowProblems(true);
        setFocusTick((n) => n + 1);
        return;
      }
      const r = await write.send(client, () => {
        const plan = planNewInvoice(customer?.id ?? null, sentDates, linesToSend(rows));
        return (source || folder) && 'input' in plan
          ? { input: { ...plan.input, expectedPricesIncludeVat: reviewedBasis, ...(folder ? { projectId: folder.id } : {}) } }
          : plan;
      });
      setFixed(write.fixed);
      if ('problem' in r) return setProblem(r.problem);
      if ('refusal' in r) {
        unsure.current = unsure.current || write.fixed;
        if (r.refusal === 'price_basis_changed') {
          setLines(rows => rows.map(row => ({ ...row, price: '' })));
          await company.refetch();
        }
        return setRefusal(r.refusal);
      }
      // made: nothing is lost any more, leaving needs no question
      dirtyRef.current = false;
      await queryClient.invalidateQueries();
      toast.success(label(k('made')));
      if (source) {
        navigate(location.pathname.replace(/\/new$/, `/${encodeURIComponent(r.id)}`), { replace: true });
      } else {
        onClose();
        navigate(`${invoicePath}/${encodeURIComponent(r.id)}`, { state: { from: `${location.pathname}${location.search}` } });
      }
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

  // Latest callbacks for backdrop-click and document-level Escape listeners (no stale closures).
  const leavingRef = useRef(leaving);
  const requestCloseRef = useRef(requestClose);
  const stayRef = useRef(stay);
  useEffect(() => {
    leavingRef.current = leaving;
    requestCloseRef.current = requestClose;
    stayRef.current = stay;
  });

  // UX-02: clicking the modal backdrop requests close (closes clean modal, prompts leave-guard when dirty).
  // Dragging from inside the dialog out onto the backdrop never triggers close.
  useEffect(() => {
    const backdrop = box.current?.closest('.o-dialog-backdrop');
    if (!(backdrop instanceof HTMLElement)) return;
    let startedInside = false;
    const onDown = (e: Event) => {
      startedInside = e.target !== backdrop;
    };
    const onClick = (e: MouseEvent) => {
      const ignore = startedInside;
      startedInside = false;
      if (!ignore && e.target === backdrop && !leavingRef.current) {
        requestCloseRef.current();
      }
    };
    backdrop.addEventListener('pointerdown', onDown);
    backdrop.addEventListener('mousedown', onDown);
    backdrop.addEventListener('click', onClick);
    return () => {
      backdrop.removeEventListener('pointerdown', onDown);
      backdrop.removeEventListener('mousedown', onDown);
      backdrop.removeEventListener('click', onClick);
    };
  }, []);

  // UX-02: if focus drifted outside .o-dialog (e.g. after removing a line or clicking backdrop), Escape still works.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (e.target instanceof Element && e.target.closest('.o-dialog')) return;
      e.preventDefault();
      if (leavingRef.current) stayRef.current();
      else requestCloseRef.current();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  // UX-02: when closing the confirm guard via Rester or Escape, keep focus cleanly inside the form dialog.
  const wasLeaving = useRef(false);
  useEffect(() => {
    const prev = wasLeaving.current;
    wasLeaving.current = leaving;
    if (prev && !leaving) {
      const dialog = box.current?.closest('.o-dialog');
      if (dialog && !dialog.contains(document.activeElement)) {
        box.current?.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled), textarea:not(:disabled), button:not(:disabled)')?.focus();
      }
    }
  }, [leaving]);

  // Prevent Chromium from natively clearing <input type="search"> when Escape triggers the leave-guard.
  const onBodyKeyDownCapture = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' && e.target instanceof HTMLInputElement && e.target.type === 'search') {
      e.preventDefault();
    }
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
        <div className="o-new-invoice" ref={box} onKeyDownCapture={onBodyKeyDownCapture}>
          <p className="o-dialog__text">{source ? label('views:actionsMenu.invoiceCopy') : label(k('intro'))}</p>
          {source && source.pricesIncludeVat !== pricesIncludeVat && refusal !== 'price_basis_changed' && <p role="alert">{label('views:actionsMenu.reenterPrices')}</p>}
          {customer ? (
            <p className="o-dialog__text">
              <strong>{label(k('customer'))}</strong>
              {SP}
              {customer.name}
              {SP}
              {!locked && !folder && (
                <button type="button" className="o-link" onClick={() => setCustomer(null)}>
                  {label(k('change'))}
                </button>
              )}
            </p>
          ) : (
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
              error={
                problems?.customer && (
                  <p className="o-field__error" id={err('customer')}>
                    {label(k('problem.customer'))}
                  </p>
                )
              }
              labels={{ field: label(k('customer')), placeholder: label(k('search')), loading: label(k('loading')), none: label(k('none')), failed: label(k('failed')) }}
            />
          )}
          <LatePayerBanner customerId={customer?.id} />
          <CustomerInvoiceNeeds customer={customer ? { value: customer.id, label: customer.name } : null} />
          <div className="o-new-invoice__dates">
            <div className="o-field">
              <label className="o-field__label" htmlFor={`${ids}-d`}>
                {label(k('invoiceDate'))}
              </label>
              <div className="o-field__value">
                {locked ? (
                  <span>{dateText(shownInvoiceDate)}</span>
                ) : (
                  <DateInput
                    id={`${ids}-d`}
                    value={shownInvoiceDate}
                    onChange={(v) => {
                      setInvoiceDateTyping(false);
                      setInvoiceDateField({ auto: false, value: v });
                    }}
                    onDraftChange={(v) => setInvoiceDateTyping(v !== shownInvoiceDate)}
                  />
                )}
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
                  <DateInput
                    id={`${ids}-e`}
                    value={shownDueDate}
                    onChange={(v) => {
                      setDueDateTyping(false);
                      setDueDateField({ auto: false, value: v });
                    }}
                    onDraftChange={(v) => setDueDateTyping(v !== shownDueDate)}
                    invalid={problems?.dates === true || problem === 'dates'}
                    describedBy={problems?.dates ? err('dates') : undefined}
                  />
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
          {dueDateField.auto && terms !== null && <p className="o-dialog__text">{i18n.t('newInvoice.termsHint', { ns: 'ventes', count: terms })}</p>}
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
                customerId={customer?.id ?? null}
                pricesIncludeVat={company.data?.pricesIncludeVat}
                onPropose={(itemId, basis, p) => setLines((ls) => ls.map((x) => {
                  // a late failure for a basis « Créer » already dealt with is not said twice
                  if (x.key !== l.key || x.itemId !== itemId || (!p && x.pricedFor === basis)) return x;
                  return p ? { ...proposed(x, p), pricedFor: basis, unread: undefined } : { ...x, pricedFor: basis, unread: basis };
                }))}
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
          <section className="o-new-invoice__totals" aria-label={label(k('totals.label'))} data-testid="new-invoice-totals">
            <dl className="o-new-invoice__totals-list">
              <div className="o-new-invoice__totals-row" data-total="ht">
                <dt>{label(k('totals.ht'))}</dt>
                <dd>
                  <Money centimes={preview.htCentimes} />
                </dd>
              </div>
              <div className="o-new-invoice__totals-row" data-total="vat">
                <dt>{label(k('totals.vat'))}</dt>
                <dd>
                  <Money centimes={preview.vatCentimes} />
                </dd>
              </div>
              {preview.byRate.length > 1 &&
                preview.byRate.map((b) => {
                  const rate = formatRate(b.vatRateBp);
                  return (
                    <Fragment key={b.vatRateBp}>
                      <div className="o-new-invoice__totals-row o-new-invoice__totals-row--rate" data-rate-base={b.vatRateBp}>
                        <dt>{i18n.t('newInvoice.totals.rateBase', { ns: 'ventes', rate })}</dt>
                        <dd>
                          <Money centimes={b.htCentimes} />
                        </dd>
                      </div>
                      <div className="o-new-invoice__totals-row o-new-invoice__totals-row--rate" data-rate-tax={b.vatRateBp}>
                        <dt>{i18n.t('newInvoice.totals.rateTax', { ns: 'ventes', rate })}</dt>
                        <dd>
                          <Money centimes={b.vatCentimes} />
                        </dd>
                      </div>
                    </Fragment>
                  );
                })}
              <div className="o-new-invoice__totals-row" data-big data-total="ttc">
                <dt>{label(k('totals.ttc'))}</dt>
                <dd>
                  <Money centimes={preview.ttcCentimes} />
                </dd>
              </div>
            </dl>
            {preview.incomplete && <p className="o-new-invoice__totals-note">{label(k('totals.incomplete'))}</p>}
          </section>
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
          {unread && (
            <p className="o-field__error" role="alert">
              {label('ventes:wholesale.pricing.unread')}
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

/** The price list's answer on a line, as on a quote: the price where none was typed, the item's VAT rate where none was chosen. */
export function proposed(line: Row, p: { priceCentimes: number | null; vatRateBp: number | null }): Row {
  const price = p.priceCentimes === null ? '' : moneyInput(p.priceCentimes);
  const typed = line.price.trim() !== '' && line.price !== line.autoPrice;
  return {
    ...line,
    ...(typed ? {} : { price, autoPrice: price }),
    ...(line.vatTyped || p.vatRateBp === null ? {} : { vatRateBp: String(p.vatRateBp) }),
  };
}

function LineRow({
  line,
  n,
  invoiceDate,
  customerId,
  pricesIncludeVat,
  onPropose,
  disabled,
  problems,
  listError,
  onChange,
  onRemove,
}: {
  line: Row;
  n: number;
  invoiceDate: string | null;
  customerId: string | null;
  pricesIncludeVat: boolean | undefined;
  /** The answer for one basis; null = no price could be read. */
  onPropose: (itemId: string, basis: string, p: Parameters<typeof proposed>[1] | null) => void;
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
  const client = useApiClient();
  const canSee = useCanSeePrices();
  // asked again when the customer, the item, the unit or the quantity changes
  const asks = disabled ? null : priceAsk(line, canSee);
  const wanted = asks ? priceBasis(customerId, pricesIncludeVat, asks) : '';
  const answer = useRef(onPropose);
  useEffect(() => {
    answer.current = onPropose;
  });
  useEffect(() => {
    if (!asks) return;
    let gone = false;
    const timer = setTimeout(() => {
      // no proposal (no price, no answer): the line stays for the person to type
      client.callOp(pricesForLine, { customerId, date: null, pricesIncludeVat, lines: [asks] })
        .then((r) => !gone && answer.current(asks.itemId, wanted, r.lines[0] ?? null))
        .catch(() => !gone && answer.current(asks.itemId, wanted, null));
    }, 250);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);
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
    // the label is the item's name, as on a quote's document; the last item's proposed price goes with it
    const description = next.description.trim() ? next.description : (item?.label ?? '');
    onChange({ itemId, itemName: item?.label ?? null, unitId: null, description, descriptionKept: next.kept, proposes: item !== null,
      ...(line.price === line.autoPrice ? { price: '', autoPrice: undefined } : {}) });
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
      </label>
      {message('description')}
      <label className="o-new-invoice__cell">
        {cell('qty')}
        <input className="o-field__input o-new-invoice__num" inputMode="decimal" aria-label={name('qty')} {...a11y('qty')} value={line.qty} disabled={disabled} onChange={(e) => onChange({ qty: e.target.value })} />
      </label>
      {message('qty')}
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
      </label>
      {message('price')}
      <label className="o-new-invoice__cell">
        {cell('vat')}
        <select className="o-field__input" aria-label={name('vat')} {...a11y('vat')} value={line.vatRateBp ?? ''} disabled={disabled} onChange={(e) => onChange({ vatRateBp: e.target.value || null, vatTyped: true })}>
          <option value="" />
          {rates.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
      </label>
      {message('vat')}
      {onRemove && !disabled ? (
        <button type="button" className="o-link o-new-invoice__remove" aria-label={name('remove')} onClick={onRemove}>
          {label(k('remove'))}
        </button>
      ) : (
        <span className="o-new-invoice__remove" />
      )}
      {line.descriptionKept && (
        <p className="o-new-invoice__note" role="note">
          {label(k('descriptionKept'))}
        </p>
      )}
    </div>
  );
}
