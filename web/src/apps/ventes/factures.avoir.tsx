// C-11 "Avoir" on a posted customer invoice (catalogue comptabilite.md C-11-dialog-avoir.jpg): the dialog
// titled "Avoir", then "Extourner" makes ONE draft credit note (credit_notes.create, sales.manage, PIN asked by
// the API client), dated by the server (date null = its today). It starts as the whole-invoice reversal it always
// was: every invoice line (invoices.get lineId) for its own quantity, no stock return (as Odoo: goods come back by a
// return, not by the credit note). N3 (REVIEW STOP: money + stock): the person may lower a quantity, skip a line and,
// for an item line, say the goods go back to stock (usable or damaged): see creditPlan. The clientEventId is made when
// the dialog opens and the first click fixes the request, so "Réessayer" sends the same id and body (0055: same id ->
// the same draft). The draft opens; Confirmer there is credit_notes.post. Odoo's "Motif affiché sur l'avoir" and
// "Journal" have no database field yet, and "Extourner et créer une facture" has no op: drawn inert in the replica
// build only.
import { creditNotesCreate } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { useApiClient } from '../../api/query';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { parseQty, qtyInput } from '../../views/form/parse';
import { i18n } from '../../i18n';
import type { LabelKey } from '../registry';
import { useUnitOptions } from './devis.form';
import type { Invoice } from './factures.form';
import { CREDIT_NOTE_PATH, recordPath } from './links';

const SP = ' ';
const k = (s: string) => `ventes:creditNoteDialog.${s}` as LabelKey;

export type CreditRefusal = 'over' | 'network' | 'forbidden' | 'other' | 'nothing' | 'invalid' | 'too_much';

/** credit_notes.create input for the whole invoice: every line for its quantity (copied, nothing computed). */
export function creditInput(rec: Invoice, clientEventId: string) {
  return {
    clientEventId,
    invoiceId: rec.id,
    lines: rec.lines.filter((l) => Number(l.qty) > 0).map((l) => ({ invoiceLineId: l.lineId, qty: Number(l.qty) })),
    date: null,
  };
}

// ---- a credit note by line (audit N3) ----------------------------------------------------------------------------
// Nothing is computed here: the amounts and the stock return are the database's (credit_notes.create; over_credit
// when the invoice is already covered; the draft is confirmed with credit_notes.post).

export type ReturnChoice = 'none' | 'stock' | 'damaged';
export interface CreditEdit {
  qty: string;
  returnTo: ReturnChoice;
}
type CreditLine = { invoiceLineId: string; qty: number; returnTo?: 'stock' | 'damaged' };

/** The starting point: every line for its invoiced quantity, no stock return. */
export function defaultEdits(rec: Invoice): Record<string, CreditEdit> {
  return Object.fromEntries(rec.lines.filter((l) => Number(l.qty) > 0).map((l) => [l.lineId, { qty: qtyInput(l.qty), returnTo: 'none' as const }]));
}

export type CreditPlan = { lines: CreditLine[] } | { error: 'nothing' | 'invalid' | 'too_much' };

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * The lines to credit from what was typed: a blank or 0 skips a line; more than the invoiced quantity is refused
 * here (the server also counts the earlier credit notes). A stock return is only sent for an item line.
 */
export function creditPlan(rec: Invoice, edits: Readonly<Record<string, CreditEdit>>): CreditPlan {
  const lines: CreditLine[] = [];
  for (const l of rec.lines) {
    const e = edits[l.lineId];
    if (!e || e.qty.trim() === '') continue;
    const qty = parseQty(e.qty);
    if (qty === null || qty < 0) return { error: 'invalid' };
    if (qty === 0) continue;
    if (round3(qty) > round3(Number(l.qty))) return { error: 'too_much' };
    lines.push({ invoiceLineId: l.lineId, qty: round3(qty), ...(l.itemId && e.returnTo !== 'none' ? { returnTo: e.returnTo } : {}) });
  }
  return lines.length === 0 ? { error: 'nothing' } : { lines };
}

/**
 * L14: the new credit note opens under Comptabilité › Notes de crédit (sales.view, as the invoices), so its
 * breadcrumb leads to the credit notes list; the invoices lists (Ventes or Comptabilité) never show it.
 */
export const creditNotePath = (id: string) => recordPath(CREDIT_NOTE_PATH, id);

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
  // made once, when the dialog opens; a retry sends the same id and body
  const [eventId] = useState(() => crypto.randomUUID());
  const sending = useRef(false);
  const sent = useRef<{ clientEventId: string; invoiceId: string; lines: CreditLine[]; date: null } | null>(null);
  const [edits, setEdits] = useState(() => defaultEdits(rec));
  // the request is fixed from the first click on (a retry sends the same one): the lines stop being editable
  const [fixed, setFixed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<CreditRefusal | null>(null);

  async function reverse() {
    // blocked from the first click: a double click sends one request
    if (sending.current) return;
    let input = sent.current;
    if (!input) {
      const plan = creditPlan(rec, edits);
      if ('error' in plan) return setRefusal(plan.error);
      input = { clientEventId: eventId, invoiceId: rec.id, lines: plan.lines, date: null };
    }
    sending.current = true;
    sent.current = input;
    setFixed(true);
    setBusy(true);
    setRefusal(null);
    try {
      const { id } = await client.callOp(creditNotesCreate, input);
      await queryClient.invalidateQueries();
      onClose();
      navigate(creditNotePath(id), { state: { from: `${location.pathname}${location.search}` } });
    } catch (e) {
      setRefusal(creditRefusalOf(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  // a wrong quantity is only said (the lines stay editable); after a send only a lost answer is asked again
  const editable = refusal === 'nothing' || refusal === 'invalid' || refusal === 'too_much';
  const buttons =
    refusal && refusal !== 'network' && !editable
      ? [{ label: label(k('close')), primary: true, onClick: onClose }]
      : [
          { label: label(refusal === 'network' ? k('retry') : k('reverse')), primary: true, disabled: busy, onClick: () => void reverse() },
          { label: label(k('reverseAndInvoice')), stub: true, onClick: () => undefined },
          { label: label(k('ignore')), onClick: onClose },
        ];

  return (
    <Dialog title={label(k('title'))} onClose={onClose} buttons={buttons}>
      <p>{i18n.t('creditNoteDialog.body', { ns: 'ventes', number: rec.displayNumber ?? '' })}</p>
      <ul className="o-delivery-lines">
        {rec.lines
          .filter((l) => edits[l.lineId])
          .map((l) => (
            <CreditRow
              key={l.lineId}
              line={l}
              edit={edits[l.lineId]!}
              disabled={busy || fixed}
              onChange={(e) => setEdits((all) => ({ ...all, [l.lineId]: e }))}
              qtyLabel={label(k('qty'))}
              invoicedLabel={label(k('invoiced'))}
              returnLabel={label(k('return.label'))}
              choices={{ none: label(k('return.none')), stock: label(k('return.stock')), damaged: label(k('return.damaged')) }}
            />
          ))}
      </ul>
      {busy && <p role="status">{label(k('working'))}</p>}
      {refusal && <p role="alert">{label(k(`refusal.${refusal}`))}</p>}
    </Dialog>
  );
}

function CreditRow({
  line,
  edit,
  disabled,
  onChange,
  qtyLabel,
  invoicedLabel,
  returnLabel,
  choices,
}: {
  line: Invoice['lines'][number];
  edit: CreditEdit;
  disabled: boolean;
  onChange: (e: CreditEdit) => void;
  qtyLabel: string;
  invoicedLabel: string;
  returnLabel: string;
  choices: Record<ReturnChoice, string>;
}) {
  const unit = useUnitOptions().find((u) => u.value === line.unitId)?.label ?? '';
  return (
    <li className="o-delivery-lines__row o-delivery-lines__row--credit">
      <span className="o-delivery-lines__name">{line.description}</span>
      <span className="o-delivery-lines__left">
        {invoicedLabel}
        {SP}
        {qtyInput(line.qty)}
        {SP}
        {unit}
      </span>
      <input
        className="o-field__input o-delivery-lines__qty"
        inputMode="decimal"
        aria-label={`${qtyLabel} ${line.description}`}
        value={edit.qty}
        disabled={disabled}
        onChange={(e) => onChange({ ...edit, qty: e.target.value })}
      />
      {line.itemId && (
        <select
          className="o-field__input o-delivery-lines__return"
          aria-label={`${returnLabel} ${line.description}`}
          value={edit.returnTo}
          disabled={disabled}
          onChange={(e) => onChange({ ...edit, returnTo: e.target.value as ReturnChoice })}
        >
          {(['none', 'stock', 'damaged'] as const).map((c) => (
            <option key={c} value={c}>
              {choices[c]}
            </option>
          ))}
        </select>
      )}
    </li>
  );
}
