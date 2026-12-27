// C-11 "Avoir" on a posted customer invoice (catalogue comptabilite.md C-11-dialog-avoir.jpg): the dialog
// titled "Avoir", then "Créer l'avoir" makes ONE draft credit note (credit_notes.create, sales.manage, PIN asked by
// the API client), dated by the server (date null = its today). It starts as the whole-invoice reversal it always
// was: every invoice line (invoices.get lineId) for its own quantity, no stock return (as Odoo: goods come back by a
// return, not by the credit note). N3 (REVIEW STOP: money + stock): the person may lower a quantity, skip a line and,
// for an item line, say the goods go back to stock (usable or damaged): see creditPlan. The clientEventId is made when
// the dialog opens and the first click fixes the request, so "Réessayer" sends the same id and body (0055: same id ->
// the same draft). The draft opens; Confirmer there is credit_notes.post. Odoo's "Motif affiché sur l'avoir" and
// "Journal" have no database field yet, and "Extourner et créer une facture" has no op: drawn inert in the replica
// build only.
// EPI-004 (0666): a lot-tracked item going back to stock asks for its lot (credit_notes.return_lots): the lot that
// invoice line delivered is chosen first; "Lots livrés" (no lot sent) lets the database put it back into the
// delivered lots. The delivery-note return of an invoiced line stays refused ("Déjà facturé").
// 1568: a deposit invoice's line is credited by MONEY (the database takes what is left of it, not deducted, not yet
// credited); a deduction line is credited whole at its own figures. Neither offers a quantity: the whole line is sent
// and the row says the amount in money (the line TTC as the ceiling for a deposit line), never a quantity.
// 1571 (tryout): on a deposit the dialog states what this credit note takes, line by line and in total, from the
// server's figures (invoices.get lines[].creditLeftTtcCentimes: not deducted, not credited yet), with deposit words
// (no quantity to lower); a line with nothing left is not sent; nothing left at all = only "Fermer".
import { creditNotesCreate, creditNotesReturnLots, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { formatDateValue } from '../../views/list/widgets';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { parseQty, qtyInput } from '../../views/form/parse';
import { i18n } from '../../i18n';
import { showStubs } from '../../views/replica';
import { formatMoney } from '../../i18n/format';
import type { LabelKey } from '../registry';
import { useUnitOptions } from './devis.form';
import type { Invoice } from './factures.form';
import { CREDIT_NOTE_PATH, recordPath } from './links';

const SP = ' ';
const k = (s: string) => `ventes:creditNoteDialog.${s}` as LabelKey;

export type CreditRefusal = 'over' | 'network' | 'forbidden' | 'other' | 'nothing' | 'invalid' | 'too_much';

// ---- a credit note by line (audit N3) ----------------------------------------------------------------------------
// Nothing is computed here: the amounts and the stock return are the database's (credit_notes.create; over_credit
// when the invoice is already covered; the draft is confirmed with credit_notes.post).

export type ReturnChoice = 'none' | 'stock' | 'damaged';
export interface CreditEdit {
  qty: string;
  returnTo: ReturnChoice;
  /** EPI-004: the lot a lot-tracked item goes back into; '' = the lots that line delivered (the database's choice). */
  batchId?: string;
}
type CreditLine = { invoiceLineId: string; qty: number; returnTo?: 'stock' | 'damaged'; batchId?: string };
export type ReturnLots = OpOutput<typeof creditNotesReturnLots>;

/** The starting point: every line for its invoiced quantity, no stock return. */
export function defaultEdits(rec: Invoice): Record<string, CreditEdit> {
  return Object.fromEntries(rec.lines.filter((l) => Number(l.qty) > 0).map((l) => [l.lineId, { qty: qtyInput(l.qty), returnTo: 'none' as const }]));
}

/** EPI-004: the lot first offered for a line: the one it delivered when it delivered exactly one, else '' (the delivered lots). */
export function defaultLot(lots: ReturnLots[number]['lots'] | undefined): string {
  const delivered = (lots ?? []).filter((l) => l.deliveredQtyBase !== null);
  return delivered.length === 1 ? delivered[0]!.batchId : '';
}

/** Whether a line has goods to put back: an item that is not a service (1604: nothing of a service was ever in stock). */
export const canGoBack = (l: Pick<Invoice['lines'][number], 'itemId' | 'isService'>): boolean => l.itemId !== null && !l.isService;

export type CreditPlan = { lines: CreditLine[] } | { error: 'nothing' | 'invalid' | 'too_much' };

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * 1571: on a posted deposit, what this credit note takes of each line (invoices.get creditLeftTtcCentimes) and in
 * total. known = false when the answer has no such figure (an older server): the database still takes what is left.
 */
export function depositCredit(rec: Pick<Invoice, 'lines'>): { lines: Record<string, number>; totalCentimes: number; known: boolean } {
  const lines: Record<string, number> = {};
  let known = true;
  for (const l of rec.lines) {
    if (l.deductsInvoiceId) continue;
    if (typeof l.creditLeftTtcCentimes !== 'number') known = false;
    else lines[l.lineId] = Math.max(l.creditLeftTtcCentimes, 0);
  }
  return { lines, totalCentimes: Object.values(lines).reduce((a, b) => a + b, 0), known };
}

/**
 * The lines to credit from what was typed: a blank or 0 skips a line; more than the invoiced quantity is refused
 * here (the server also counts the earlier credit notes). A stock return is only sent for a line that has goods (canGoBack).
 */
export function creditPlan(rec: Invoice, edits: Readonly<Record<string, CreditEdit>>): CreditPlan {
  const lines: CreditLine[] = [];
  for (const l of rec.lines) {
    const e = edits[l.lineId];
    if (!e || e.qty.trim() === '') continue;
    // 1571: a deposit line with nothing left (deducted or credited) is not sent (the database would refuse it)
    if (rec.isDeposit && !l.deductsInvoiceId && l.creditLeftTtcCentimes === 0) continue;
    const qty = parseQty(e.qty);
    if (qty === null || qty < 0) return { error: 'invalid' };
    const q = round3(qty);
    if (q === 0) continue;
    if (q > round3(Number(l.qty))) return { error: 'too_much' };
    const back = canGoBack(l) && e.returnTo !== 'none';
    lines.push({ invoiceLineId: l.lineId, qty: q, ...(back ? { returnTo: e.returnTo as 'stock' | 'damaged' } : {}), ...(back && e.batchId ? { batchId: e.batchId } : {}) });
  }
  return lines.length === 0 ? { error: 'nothing' } : { lines };
}

/**
 * L14: the new credit note opens under Comptabilité › Notes de crédit (sales.view, as the invoices), so its
 * breadcrumb leads to the credit notes list; the invoices lists (Ventes or Comptabilité) never show it.
 */
export const creditNotePath = (id: string) => recordPath(CREDIT_NOTE_PATH, id);

/** "LOT-1 · livré 3 · exp. 05/12/2026" (delivered first) or "LOT-2 · exp. …". */
function lotText(x: ReturnLots[number]['lots'][number]): string {
  const parts = [x.batchNumber];
  if (x.deliveredQtyBase !== null) parts.push(i18n.t('creditNoteDialog.lot.deliveredQty', { ns: 'ventes', qty: qtyInput(x.deliveredQtyBase) }));
  if (x.expiryDate) parts.push(i18n.t('creditNoteDialog.lot.expiry', { ns: 'ventes', date: formatDateValue(x.expiryDate) }));
  return parts.join(' · ');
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
  // made once, when the dialog opens; a retry sends the same id and body
  const [eventId, setEventId] = useState(() => crypto.randomUUID());
  const sending = useRef(false);
  const sent = useRef<{ clientEventId: string; invoiceId: string; lines: CreditLine[]; date: null } | null>(null);
  const [edits, setEdits] = useState(() => defaultEdits(rec));
  // EPI-004: the lots of the lot-tracked lines (a failure only hides the lot choice: the database then uses the delivered lots)
  const lotsQ = useOp(creditNotesReturnLots, { invoiceId: rec.id }, { enabled: rec.lines.some(canGoBack) });
  const lotsByLine = new Map((lotsQ.data ?? []).map((x) => [x.invoiceLineId, x.lots]));
  // the request is fixed from the first click on (a retry sends the same one): the lines stop being editable
  const [fixed, setFixed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<CreditRefusal | null>(null);
  // 1571: a deposit is credited by money: what is left of it, as the server says
  const deposit = rec.isDeposit === true;
  const left = deposit ? depositCredit(rec) : null;
  const nothingLeft = left !== null && left.known && left.totalCentimes === 0;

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
      const r = creditRefusalOf(e);
      setRefusal(r);
      // 'over' (earlier credit notes already cover some of it) wrote nothing: the quantities may be lowered, with a new id
      if (r === 'over') {
        sent.current = null;
        setEventId(crypto.randomUUID());
        setFixed(false);
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  // a wrong quantity is only said (the lines stay editable); after a send only a lost answer is asked again
  const editable = refusal === 'nothing' || refusal === 'invalid' || refusal === 'too_much' || refusal === 'over';
  const buttons =
    nothingLeft || (refusal && refusal !== 'network' && !editable)
      ? [{ label: label(k('close')), primary: true, onClick: onClose }]
      : [
          { label: label(refusal === 'network' ? k('retry') : k(showStubs() ? 'reverse' : 'create')), destructive: true, disabled: busy, onClick: () => void reverse() },
          { label: label(k('reverseAndInvoice')), stub: true, onClick: () => undefined },
          { label: label(k('ignore')), onClick: onClose },
        ];

  return (
    <Dialog title={label(k('title'))} onClose={onClose} buttons={buttons}>
      <p>{i18n.t(deposit ? 'creditNoteDialog.deposit.body' : 'creditNoteDialog.body', { ns: 'ventes', number: rec.displayNumber ?? '' })}</p>
      <ul className="o-delivery-lines">
        {rec.lines
          .filter((l) => edits[l.lineId])
          .map((l) => (
            <CreditRow
              key={l.lineId}
              line={l}
              money={deposit ? 'deposit' : l.deductsInvoiceId ? 'deduction' : null}
              leftCentimes={left?.lines[l.lineId]}
              edit={edits[l.lineId]!}
              disabled={busy || fixed}
              lots={lotsByLine.get(l.lineId)}
              onChange={(e) => setEdits((all) => ({ ...all, [l.lineId]: e }))}
              qtyLabel={label(k('qty'))}
              invoicedLabel={label(k('invoiced'))}
              returnLabel={label(k('return.label'))}
              choices={{ none: label(k('return.none')), stock: label(k('return.stock')), damaged: label(k('return.damaged')) }}
            />
          ))}
      </ul>
      {left && left.known && !nothingLeft && (
        <p className="o-delivery-lines__total">{i18n.t('creditNoteDialog.deposit.total', { ns: 'ventes', amount: formatMoney(left.totalCentimes) })}</p>
      )}
      {nothingLeft && <p role="status">{label(k('deposit.nothing'))}</p>}
      {busy && <p role="status">{label(k('working'))}</p>}
      {refusal && <p role="alert">{label(k(deposit && refusal === 'over' ? 'deposit.over' : `refusal.${refusal}`))}</p>}
    </Dialog>
  );
}

function CreditRow({
  line,
  money,
  leftCentimes,
  edit,
  lots,
  disabled,
  onChange,
  qtyLabel,
  invoicedLabel,
  returnLabel,
  choices,
}: {
  line: Invoice['lines'][number];
  /** 1568: credited by money, whole line (a deposit line: what is left of it; a deduction line: its own figures). */
  money?: 'deposit' | 'deduction' | null;
  /** 1571: a deposit line: what this credit note takes of it (server figure); undefined = not known (older answer). */
  leftCentimes?: number | undefined;
  edit: CreditEdit;
  /** EPI-004: the item's lots when it is lot-tracked (undefined = not tracked, or not loaded). */
  lots?: ReturnLots[number]['lots'] | undefined;
  disabled: boolean;
  onChange: (e: CreditEdit) => void;
  qtyLabel: string;
  invoicedLabel: string;
  returnLabel: string;
  choices: Record<ReturnChoice, string>;
}) {
  const label = useLabel();
  const unit = useUnitOptions().find((u) => u.value === line.unitId)?.label ?? '';
  const lot = edit.batchId ?? defaultLot(lots);
  if (money) {
    // a deposit line: what this note takes (the server's figure); without it, the database's rule in words
    const text =
      money === 'deduction'
        ? i18n.t('creditNoteDialog.deductionWhole', { ns: 'ventes', amount: formatMoney(Math.abs(line.ttcCentimes)) })
        : leftCentimes === undefined
          ? i18n.t('creditNoteDialog.deposit.lineUnknown', { ns: 'ventes' })
          : leftCentimes === 0
            ? i18n.t('creditNoteDialog.deposit.lineNothing', { ns: 'ventes' })
            : i18n.t('creditNoteDialog.deposit.line', { ns: 'ventes', amount: formatMoney(leftCentimes) });
    return (
      <li className="o-delivery-lines__row o-delivery-lines__row--credit">
        <span className="o-delivery-lines__name">{line.description}</span>
        <span className="o-delivery-lines__money">{text}</span>
      </li>
    );
  }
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
      {canGoBack(line) && (
        <select
          className="o-field__input o-delivery-lines__return"
          aria-label={`${returnLabel} ${line.description}`}
          value={edit.returnTo}
          disabled={disabled}
          onChange={(e) => onChange({ ...edit, returnTo: e.target.value as ReturnChoice, batchId: edit.batchId ?? defaultLot(lots) })}
        >
          {(['none', 'stock', 'damaged'] as const).map((c) => (
            <option key={c} value={c}>
              {choices[c]}
            </option>
          ))}
        </select>
      )}
      {canGoBack(line) && lots && edit.returnTo !== 'none' && (
        <select
          className="o-field__input o-delivery-lines__return"
          aria-label={`${label(k('lot.label'))} ${line.description}`}
          value={lot}
          disabled={disabled}
          onChange={(e) => onChange({ ...edit, batchId: e.target.value })}
        >
          <option value="">{label(k('lot.delivered'))}</option>
          {lots.map((x) => (
            <option key={x.batchId} value={x.batchId}>
              {lotText(x)}
            </option>
          ))}
        </select>
      )}
    </li>
  );
}
