// V5 "Créer les factures" (catalogue buttons-ventes A1, R-A1-creer-facture-dialog.jpg): one field "Créer une
// facture" with three choices — Facture normale and the two Acompte options (1568, invoices.create_deposit) — then
// "Créer une facture brouillon" / "Annuler". Opened from an order (V-03), on a selection of orders (V-01 / V-05 / V-08
// "Créer des factures") or on chosen delivery notes (Bons de livraison à facturer).
// The event ids are made when the dialog opens (InvoiceRun) and reused on "Réessayer"; the button is
// blocked from the first click (a double click sends one request; a retry after a lost answer sends the
// same id and body, so the database answers the same draft). One order made -> its draft opens.
// V5-fix (Verdict 0077): an order is invoiced by its lines (invoices.create); 'over' (already invoiced or a
// draft exists) shows "Voir les factures" (its one live invoice, else the order with its Factures button).
// Facture d'acompte (REVIEW STOP: money): the two Acompte choices are live only for ONE open order (locked or not);
// several orders or delivery notes keep them disabled with the reason said. A percentage (1 to 99 %) or a TTC amount
// (above 0, up to orders.get depositRoomCentimes, the database's figure) is checked here first and the deposit TTC
// shown; the database splits the VAT and checks the ceiling again (deposit_over_order). Its event id is made when the dialog opens
// (DepositWrite) and reused on "Réessayer"; the draft deposit invoice opens once made.
import { ordersGet } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import type { LabelKey } from '../registry';
import { i18n } from '../../i18n';
import {
  DELIVERIES_KEY,
  depositAvailability,
  depositBasisOf,
  depositRetryable,
  DepositWrite,
  INVOICE_PATH,
  invoiceDeliveries,
  invoiceOrders,
  InvoiceRun,
  planDeposit,
  type DepositMode,
  type DepositProblem,
  type DepositRefusal,
  type InvoiceResult,
} from './factures.logic';
import { InfoHint } from '../../views/info/InfoHint';
import './factures.css';

export { INVOICE_PATH };

const k = (s: string) => `ventes:invoiceDialog.${s}` as LabelKey;

const NO_ORDER = '00000000-0000-4000-8000-000000000000';

type Choice = 'normal' | DepositMode;
const SEP = ' · ';

export function CreateInvoicesDialog({ kind, ids, onClose }: { kind: 'orders' | 'deliveries'; ids: string[]; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const fieldId = useId();
  // made once, when the dialog opens: one event per order (or one for the chosen notes)
  const [run] = useState(() => new InvoiceRun(kind === 'orders' ? ids : [DELIVERIES_KEY]));
  // and one for a deposit (kept on "Réessayer"; renewed only after a refusal that wrote nothing)
  const [deposit] = useState(() => new DepositWrite());
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<InvoiceResult[] | null>(null);
  // null = not picked yet: the default below (Facture normale, or a deposit when nothing is left to invoice)
  const [picked, setChoice] = useState<Choice | null>(null);
  const [value, setValue] = useState('');
  const [tried, setTried] = useState(false);
  const [refusal, setRefusal] = useState<DepositRefusal | null>(null);

  // a deposit is on ONE order: read it (status, TTC, the database's deposit room)
  const single = kind === 'orders' && ids.length === 1;
  const orderId = single ? ids[0]! : NO_ORDER;
  const order = useOp(ordersGet, { orderId }, { enabled: single });
  const available = depositAvailability(kind, ids.length, order.isPending ? undefined : (order.data ?? null), order.isError);
  const basis = order.data ? depositBasisOf(order.data) : null;
  const live = available === 'live' && basis !== null;
  // an open order with no line left to invoice: Facture normale is not possible (said), a deposit is chosen first
  const normalBlocked = single && order.data?.status === 'open' && !order.data.lines.some((l) => Number(l.toInvoiceLineQty) > 0);
  const choice: Choice = picked ?? (normalBlocked && live ? 'percent' : 'normal');
  const isDeposit = choice !== 'normal' && live;
  const plan = isDeposit ? planDeposit(basis!, choice, value) : null;
  const problem: DepositProblem | 'required' | null = !plan || !('error' in plan) ? null : value.trim() === '' ? (tried ? 'required' : null) : plan.error;
  const locked = deposit.fixed;

  const go = (path: string) => {
    onClose();
    navigate(path, { state: { from: `${location.pathname}${location.search}` } });
  };
  const openInvoice = (id: string) => go(`${INVOICE_PATH}/${encodeURIComponent(id)}`);

  async function create() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      // a retry asks again only for what was not made, with the same event ids and bodies
      const made = (results ?? []).filter((r) => r.invoiceId);
      const todo = kind === 'orders' ? ids.filter((id) => !made.some((r) => r.key === id)) : ids;
      const fresh = kind === 'orders' ? await invoiceOrders(client, run, todo) : [await invoiceDeliveries(client, run, todo)];
      const all = kind === 'orders' ? ids.map((id) => made.find((r) => r.key === id) ?? fresh.find((r) => r.key === id)!) : fresh;
      await queryClient.invalidateQueries();
      const only = all.length === 1 ? all[0]! : null;
      if (only?.invoiceId) {
        openInvoice(only.invoiceId);
        return;
      }
      setResults(all);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  async function createDeposit() {
    if (sending.current || !isDeposit || !basis) return;
    setTried(true);
    // nothing is sent while the figure is wrong (a fixed body is sent again as it was)
    if (!deposit.fixed && (!plan || 'error' in plan)) return;
    sending.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      const sent = await deposit.send(client, () => planDeposit(basis, choice as DepositMode, value));
      if ('invoiceId' in sent) {
        await queryClient.invalidateQueries();
        openInvoice(sent.invoiceId);
        return;
      }
      if ('refusal' in sent) {
        setRefusal(sent.refusal);
        // the order's deposits moved (another deposit, a credit note): read them again for the next try
        if (sent.refusal === 'over' || sent.refusal === 'state' || sent.refusal === 'changed') void order.refetch();
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const canRetry = results?.some((r) => r.retry) ?? false;
  const depositRetry = isDeposit && refusal !== null && depositRetryable(refusal) && locked;
  const buttons = results
    ? [
        ...(canRetry ? [{ label: label(k('retry')), primary: true, disabled: busy, onClick: () => void create() }] : []),
        { label: label(k('close')), primary: !canRetry, onClick: onClose },
      ]
    : [
        {
          label: label(k(depositRetry ? 'retry' : isDeposit ? 'createDeposit' : 'create')),
          primary: true,
          disabled: busy || (isDeposit && refusal === 'event') || (choice === 'normal' && normalBlocked),
          onClick: () => void (isDeposit ? createDeposit() : create()),
        },
        { label: label(k('cancel')), onClick: onClose },
      ];

  const pick = (c: Choice) => {
    if (locked) return;
    setChoice(c);
    setValue('');
    setTried(false);
    setRefusal(null);
  };
  const why = available === 'live' ? null : label(k(`deposit.why.${available}`));

  return (
    <Dialog title={label(k('title'))} onClose={onClose} buttons={buttons} centered>
      {results ? (
        <ul className="o-invoice-results" aria-live="polite">
          {results.map((r) => (
            <li key={r.key} className="o-invoice-results__row" data-made={r.invoiceId ? true : undefined}>
              {r.label && <strong className="o-invoice-results__label">{r.label}</strong>}
              {r.invoiceId ? (
                <>
                  <span>{label(k('made'))}</span>
                  <button type="button" className="o-link" onClick={() => openInvoice(r.invoiceId!)}>
                    {label(k('open'))}
                  </button>
                </>
              ) : (
                <>
                  <span role="alert">{label(k(`refusal.${r.refusal ?? 'other'}`))}</span>
                  {r.link && (
                    <button type="button" className="o-link" onClick={() => go(r.link!)}>
                      {label(k('seeInvoices'))}
                    </button>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <div className="o-invoice-choice">
          <span className="o-invoice-choice__label">
            {/* the radiogroup's name stays the field's words only; the native title tooltip became the shared "i" */}
            <span id="invoice-kind-label">{label(k('field'))}</span>
            <InfoHint label={label(k('helpMark'))}>{label(k('help'))}</InfoHint>
          </span>
          <div className="o-invoice-choice__options" role="radiogroup" aria-labelledby="invoice-kind-label">
            <label className="o-radio o-invoice-choice__option" data-soon={normalBlocked ? true : undefined}>
              <input
                type="radio"
                name="invoice-kind"
                value="normal"
                checked={choice === 'normal'}
                disabled={locked || normalBlocked}
                aria-describedby={normalBlocked ? `${fieldId}-normal-why` : undefined}
                onChange={() => pick('normal')}
              />
              {label(k('normal'))}
            </label>
            {normalBlocked && (
              <span className="o-invoice-choice__soon" id={`${fieldId}-normal-why`}>
                {label(k('normalBlocked'))}
              </span>
            )}
            {(['percent', 'amount'] as const).map((x) => (
              <label key={x} className="o-radio o-invoice-choice__option" data-soon={live ? undefined : true}>
                <input
                  type="radio"
                  name="invoice-kind"
                  value={x === 'amount' ? 'fixed' : x}
                  checked={choice === x && live}
                  disabled={!live || (locked && choice !== x)}
                  aria-describedby={why ? `${fieldId}-why` : undefined}
                  onChange={() => pick(x)}
                />
                {label(k(x === 'amount' ? 'fixed' : 'percent'))}
              </label>
            ))}
            {why && (
              <span className="o-invoice-choice__soon" id={`${fieldId}-why`}>
                {why}
              </span>
            )}
          </div>
          {isDeposit && (
            <>
              <label className="o-invoice-choice__label o-invoice-deposit__label" htmlFor={`${fieldId}-value`}>
                {label(k(`deposit.${choice}Label`))}
              </label>
              <div className="o-invoice-deposit">
                <span className="o-invoice-deposit__input">
                  <input
                    id={`${fieldId}-value`}
                    className="o-field__input"
                    inputMode="decimal"
                    autoComplete="off"
                    dir="ltr"
                    value={value}
                    disabled={locked}
                    aria-invalid={problem ? true : undefined}
                    aria-describedby={`${fieldId}-hint${problem ? ` ${fieldId}-problem` : ''}`}
                    placeholder={label(k(`deposit.${choice}Placeholder`))}
                    onChange={(e) => {
                      setValue(e.target.value);
                      setRefusal(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void createDeposit();
                    }}
                  />
                  <span className="o-invoice-deposit__unit">{label(k(choice === 'percent' ? 'deposit.percentUnit' : 'deposit.amountUnit'))}</span>
                </span>
                <span className="o-invoice-deposit__hint" id={`${fieldId}-hint`}>
                  {label(k('deposit.orderTtc'))} <Money centimes={basis!.orderTtcCentimes} />
                  {SEP}
                  {label(k('deposit.room'))} <Money centimes={basis!.roomCentimes} />
                </span>
                {plan && 'input' in plan && (
                  <strong className="o-invoice-deposit__ttc" role="status">
                    {label(k('deposit.ttc'))} <Money centimes={plan.ttcCentimes} />
                  </strong>
                )}
                {problem && (
                  <span className="o-invoice-deposit__problem" id={`${fieldId}-problem`} role="alert">
                    {label(k(`deposit.problem.${problem}`))}
                  </span>
                )}
                {refusal && (
                  <span className="o-invoice-deposit__problem" role="alert">
                    {label(k(`deposit.refusal.${refusal}`))}
                  </span>
                )}
              </div>
            </>
          )}
          {ids.length > 1 && (
            <p className="o-invoice-choice__count">{i18n.t(kind === 'orders' ? 'invoiceDialog.count' : 'invoiceDialog.deliveriesCount', { ns: 'ventes', count: ids.length })}</p>
          )}
          {busy && (
            <p className="o-invoice-choice__count" role="status">
              {label(k('working'))}
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}

/** The order form's "Créer une facture" (V-03): the dialog on this one order. */
export function OrderInvoiceDialog({ rec, onClose }: { rec: { id: string }; onClose: () => void }) {
  return <CreateInvoicesDialog kind="orders" ids={[rec.id]} onClose={onClose} />;
}

/** The accepted quote's « Créer la facture »: the dialog on the order the quote became (quotes.get orderId). */
export function QuoteInvoiceDialog({ rec, onClose }: { rec: { orderId: string | null }; onClose: () => void }) {
  return rec.orderId ? <CreateInvoicesDialog kind="orders" ids={[rec.orderId]} onClose={onClose} /> : null;
}

/** A posted delivery note's form: "Créer une facture" on this one note (N2, REVIEW STOP: money; the draft is made by the database). */
export function DeliveryInvoiceDialog({ rec, onClose }: { rec: { id: string }; onClose: () => void }) {
  return <CreateInvoicesDialog kind="deliveries" ids={[rec.id]} onClose={onClose} />;
}

/** "Créer des factures" on a selection of orders (V-01 / V-05 / V-08). */
export function OrdersInvoiceDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  return <CreateInvoicesDialog kind="orders" ids={ids} onClose={onClose} />;
}

/** "Créer une facture" on chosen delivery notes (one customer). */
export function DeliveriesInvoiceDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  return <CreateInvoicesDialog kind="deliveries" ids={ids} onClose={onClose} />;
}
