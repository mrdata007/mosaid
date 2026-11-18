// C-11 "Avoir" on a posted customer invoice (catalogue comptabilite.md C-11-dialog-avoir.jpg): the dialog
// titled "Avoir", then "Extourner" makes ONE draft credit note of the whole invoice
// (credit_notes.create, sales.manage, PIN asked by the API client): every invoice line (invoices.get
// lineId) for its own quantity, no stock return (as Odoo: goods come back by a return, not by the credit
// note), dated by the server (date null = its today). The clientEventId is made when the dialog opens and
// reused on "Réessayer" (0055: same id -> the same draft). The draft opens; Confirmer there is
// credit_notes.post. Odoo's "Motif affiché sur l'avoir" and "Journal" have no database field yet, and
// "Extourner et créer une facture" has no op: drawn inert in the replica build only.
import { creditNotesCreate } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { useApiClient } from '../../api/query';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { i18n } from '../../i18n';
import type { LabelKey } from '../registry';
import { useAction } from '../../shell/ActionPage';
import type { Invoice } from './factures.form';

const k = (s: string) => `ventes:creditNoteDialog.${s}` as LabelKey;

export type CreditRefusal = 'over' | 'network' | 'forbidden' | 'other';

/** credit_notes.create input for the whole invoice: every line for its quantity (copied, nothing computed). */
export function creditInput(rec: Invoice, clientEventId: string) {
  return {
    clientEventId,
    invoiceId: rec.id,
    lines: rec.lines.filter((l) => Number(l.qty) > 0).map((l) => ({ invoiceLineId: l.lineId, qty: Number(l.qty) })),
    date: null,
  };
}

export function creditRefusalOf(e: unknown): CreditRefusal {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.code === 'over_credit') return 'over';
  if (e.status === 403) return 'forbidden';
  return 'other';
}

export function CreditNoteDialog({ rec, onClose }: { rec: Invoice; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  // the credit note opens in the menu the invoice was opened from (Ventes › Factures or Comptabilité)
  const action = useAction();
  const base = `/a/${action.app.id}/${action.actionId}`;
  // made once, when the dialog opens; a retry sends the same id and body
  const [eventId] = useState(() => crypto.randomUUID());
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<CreditRefusal | null>(null);

  async function reverse() {
    // blocked from the first click: a double click sends one request
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      const { id } = await client.callOp(creditNotesCreate, creditInput(rec, eventId));
      await queryClient.invalidateQueries();
      onClose();
      navigate(`${base}/${encodeURIComponent(id)}`, { state: { from: `${location.pathname}${location.search}` } });
    } catch (e) {
      setRefusal(creditRefusalOf(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const buttons =
    refusal && refusal !== 'network'
      ? [{ label: label(k('close')), primary: true, onClick: onClose }]
      : [
          { label: label(refusal === 'network' ? k('retry') : k('reverse')), primary: true, disabled: busy, onClick: () => void reverse() },
          { label: label(k('reverseAndInvoice')), stub: true, onClick: () => undefined },
          { label: label(k('ignore')), onClick: onClose },
        ];

  return (
    <Dialog title={label(k('title'))} onClose={onClose} buttons={buttons}>
      <p>{i18n.t('creditNoteDialog.body', { ns: 'ventes', number: rec.displayNumber ?? '' })}</p>
      {busy && <p role="status">{label(k('working'))}</p>}
      {refusal && <p role="alert">{label(k(`refusal.${refusal}`))}</p>}
    </Dialog>
  );
}
