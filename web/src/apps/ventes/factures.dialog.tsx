// V5 "Créer les factures" (catalogue buttons-ventes A1, R-A1-creer-facture-dialog.jpg): one field "Créer une
// facture" with three choices — Facture normale (the only live one) and the two Acompte options drawn
// disabled with "Bientôt" (no deposit invoice in the database; verdict A3 V5-14) — then "Créer une facture
// brouillon" / "Annuler". Opened from an order (V-03), on a selection of orders (V-01 / V-05 / V-08
// "Créer des factures") or on chosen delivery notes (Bons de livraison à facturer).
// The event ids are made when the dialog opens (InvoiceRun) and reused on "Réessayer"; the button is
// blocked from the first click (a double click sends one request; a retry after a lost answer sends the
// same id and body, so the database answers the same draft). One order made -> its draft opens.
// V5-fix (Verdict 0077): an order is invoiced by its lines (invoices.create); 'over' (already invoiced or a
// draft exists) shows "Voir les factures" (its one live invoice, else the order with its Factures button).
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useApiClient } from '../../api/query';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import type { LabelKey } from '../registry';
import { i18n } from '../../i18n';
import { DELIVERIES_KEY, INVOICE_PATH, invoiceDeliveries, invoiceOrders, InvoiceRun, type InvoiceResult } from './factures.logic';
import './factures.css';

export { INVOICE_PATH };

const k = (s: string) => `ventes:invoiceDialog.${s}` as LabelKey;

export function CreateInvoicesDialog({ kind, ids, onClose }: { kind: 'orders' | 'deliveries'; ids: string[]; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  // made once, when the dialog opens: one event per order (or one for the chosen notes)
  const [run] = useState(() => new InvoiceRun(kind === 'orders' ? ids : [DELIVERIES_KEY]));
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<InvoiceResult[] | null>(null);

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

  const canRetry = results?.some((r) => r.retry) ?? false;
  const buttons = results
    ? [
        ...(canRetry ? [{ label: label(k('retry')), primary: true, disabled: busy, onClick: () => void create() }] : []),
        { label: label(k('close')), primary: !canRetry, onClick: onClose },
      ]
    : [
        { label: label(k('create')), primary: true, disabled: busy, onClick: () => void create() },
        { label: label(k('cancel')), onClick: onClose },
      ];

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
          <span className="o-invoice-choice__label" id="invoice-kind-label">
            {label(k('field'))}
            <sup className="o-invoice-choice__help" title={label(k('help'))}>
              {label(k('helpMark'))}
            </sup>
          </span>
          <div className="o-invoice-choice__options" role="radiogroup" aria-labelledby="invoice-kind-label">
            <label className="o-radio o-invoice-choice__option">
              <input type="radio" name="invoice-kind" value="normal" defaultChecked />
              {label(k('normal'))}
            </label>
            {(['percent', 'fixed'] as const).map((x) => (
              <label key={x} className="o-radio o-invoice-choice__option" data-soon>
                <input type="radio" name="invoice-kind" value={x} disabled />
                {label(k(x))}
                <span className="o-invoice-choice__soon">{label(k('soon'))}</span>
              </label>
            ))}
          </div>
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
