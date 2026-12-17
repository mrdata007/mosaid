// « Fait — et ensuite ? » (flow gap #6): after Confirmer on a quote, Confirmer on an invoice and a recorded payment,
// a panel above the sheet offers the next step in big buttons, instead of a toast that says nothing more.
//   quote confirmed     -> open its order for delivery · Créer la facture (the order's invoice dialog) · Retour aux devis
//   invoice confirmed   -> Envoyer par e-mail · Enregistrer un paiement (when something is owed) · Retour aux factures
//   payment recorded    -> Retour aux factures · Envoyer par e-mail (the invoice still owed also: Enregistrer un autre paiement)
// The action that succeeds calls `markDone(kind, id)`; the panel (a notice of the form) shows while the record is in the
// state that kind leads to. No accounting here: every button opens the existing dialog or list. A flag lives 10 minutes
// and ends with "Fermer" or with the first button used.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { TruckIcon } from '../../views/icons';
import { useOpenable } from '../links';
import { usePermissions } from '../../shell/context';
import { InvoicePaymentDialog } from '../comptabilite/money';
import { CreateInvoicesDialog } from './factures.dialog';
import { INVOICE_PATH, ORDER_PATH, QUOTE_PATH, recordPath } from './links';
import { InvoiceSendDialog } from './sales-mail-dialog';
import './next-step.css';

export type NextStepKind = 'quote-confirmed' | 'invoice-posted' | 'payment-recorded';

const LIFETIME_MS = 10 * 60 * 1000;
const flags = new Map<string, { kind: NextStepKind; at: number }>();
const listeners = new Set<() => void>();
let version = 0;
const emit = () => {
  version += 1;
  listeners.forEach((l) => l());
};

/** An action succeeded on record `id`: its next-step panel shows. */
/** Drops the flags older than their lifetime (the snapshot moves, so the panel goes). */
function prune(): void {
  const now = Date.now();
  for (const [k, f] of flags) {
    if (now - f.at > LIFETIME_MS) {
      flags.delete(k);
      version += 1;
    }
  }
}

export function markDone(kind: NextStepKind, id: string): void {
  flags.set(id, { kind, at: Date.now() });
  emit();
}

export function clearDone(id: string): void {
  if (flags.delete(id)) emit();
}

/** Tests: forget every flag. */
export function resetNextSteps(): void {
  flags.clear();
  emit();
}

function useFlag(id: string): NextStepKind | null {
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => {
      prune();
      return version;
    },
  );
  return flags.get(id)?.kind ?? null;
}

interface Doc {
  id: string;
  status: string;
}
interface QuoteDoc extends Doc {
  orderId: string | null;
}
interface InvoiceDoc extends Doc {
  customerId: string;
  openCentimes: number | null;
  payments: readonly unknown[];
}

type Dialogs = 'invoice' | 'send' | 'payment' | null;

function Panel({ rec, kind, onDone }: { rec: Doc; kind: NextStepKind; onDone: () => void }) {
  const { t } = useTranslation('ventes');
  const navigate = useNavigate();
  const granted = usePermissions();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const canManage = granted.has('sales.manage');
  const quote = rec as QuoteDoc;
  const openable = useOpenable();
  const order = kind === 'quote-confirmed' && canManage && quote.orderId
    ? openable(recordPath(ORDER_PATH, quote.orderId)) : null;
  const invoice = rec as InvoiceDoc;
  const owed = kind !== 'quote-confirmed' && invoice.openCentimes !== null && invoice.openCentimes > 0;
  const canPay = owed && granted.has('payments.record');
  const back = (path: string) => {
    onDone();
    navigate(path);
  };
  const buttons: { id: string; label: string; primary?: boolean; run: () => void }[] = [];
  if (kind === 'quote-confirmed') {
    if (canManage && quote.orderId) buttons.push({ id: 'invoice', label: t('next.createInvoice'), primary: true, run: () => setDialog('invoice') });
    buttons.push({ id: 'back', label: t('next.backQuotes'), primary: !buttons.length, run: () => back(QUOTE_PATH) });
  } else {
    // posted invoice (just confirmed) or just paid: the order of the screen follows what is still to do
    const send = canManage && invoice.status === 'posted' ? { id: 'send', label: t('next.send'), run: () => setDialog('send') } : null;
    const pay = canPay ? { id: 'payment', label: t(kind === 'payment-recorded' ? 'next.payAgain' : 'next.pay'), run: () => setDialog('payment') } : null;
    if (kind === 'invoice-posted') {
      if (send) buttons.push({ ...send, primary: true });
      if (pay) buttons.push({ ...pay, primary: !send });
    } else {
      if (pay) buttons.push(pay);
      if (send) buttons.push(send);
    }
    buttons.push({ id: 'back', label: t('next.backInvoices'), primary: buttons.length === 0 || kind === 'payment-recorded', run: () => back(INVOICE_PATH) });
  }
  // at most one primary button: the first marked one
  let seen = false;
  const shown = buttons.map((b) => {
    const primary = Boolean(b.primary) && !seen;
    if (primary) seen = true;
    return { ...b, primary };
  });
  // the panel stays: a cancelled dialog changes nothing, a recorded payment turns it into "payment recorded"
  const close = () => setDialog(null);
  return (
    <section className="o-next" aria-labelledby="o-next-title" data-testid="next-step" data-kind={kind}>
      <h2 className="o-next__title" id="o-next-title">
        {t('next.title')}
      </h2>
      <p className="o-next__said">{t(`next.said.${kind}`)}</p>
      <div className="o-next__buttons">
        {order && (
          <Link className="o-btn o-btn--outline o-next__btn o-next__order" to={order} onClick={onDone}>
            <TruckIcon />{t('next.openOrder')}
          </Link>
        )}
        {shown.map((b) => (
          <button key={b.id} type="button" className={b.primary ? 'o-btn o-btn--primary o-next__btn' : 'o-btn o-btn--secondary o-next__btn'} onClick={b.run}>
            {b.label}
          </button>
        ))}
        <button type="button" className="o-link o-next__close" onClick={onDone}>
          {t('next.close')}
        </button>
      </div>
      {dialog === 'invoice' && quote.orderId && <CreateInvoicesDialog kind="orders" ids={[quote.orderId]} onClose={close} />}
      {dialog === 'send' && <InvoiceSendDialog rec={rec} onClose={close} />}
      {dialog === 'payment' && <InvoicePaymentWithNext rec={invoice} onClose={close} />}
    </section>
  );
}

/** The panel of a quote's form: shows after Confirmer, while the quote is the accepted one. */
export function QuoteNextStep({ rec }: { rec: QuoteDoc }) {
  const flag = useFlag(rec.id);
  if (flag !== 'quote-confirmed' || rec.status !== 'accepted') return null;
  return <Panel rec={rec} kind={flag} onDone={() => clearDone(rec.id)} />;
}

/** The panel of an invoice's form: after Confirmer (posted) or after a recorded payment. */
export function InvoiceNextStep({ rec }: { rec: InvoiceDoc }) {
  const flag = useFlag(rec.id);
  if ((flag !== 'invoice-posted' && flag !== 'payment-recorded') || rec.status !== 'posted') return null;
  return <Panel rec={rec} kind={flag} onDone={() => clearDone(rec.id)} />;
}

/**
 * Wraps the payment dialog of an invoice: once a payment shows on the record (the dialog stays open on the
 * "Art. 193" screen while the record is read again), the next-step panel is armed.
 */
export function InvoicePaymentWithNext({ rec, onClose }: { rec: InvoiceDoc; onClose: () => void }) {
  const [first] = useState(() => ({ payments: rec.payments.length, open: rec.openCentimes }));
  useEffect(() => {
    if (rec.payments.length > first.payments || (first.open !== null && rec.openCentimes !== null && rec.openCentimes < first.open)) markDone('payment-recorded', rec.id);
  }, [rec.payments.length, rec.openCentimes, rec.id, first.payments, first.open]);
  return <InvoicePaymentDialog rec={rec as never} onClose={onClose} />;
}

