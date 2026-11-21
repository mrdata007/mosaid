// The small ledger fields of the document forms (plan Ledger D9), each a button of the form's "Actions" menu that opens a
// short dialog and writes with a PIN: the reason of a credit note (retour / remise commerciale), the exemption kind of a
// 0 % invoice line, the VAT rate of an advance on a payment, "TVA retenue à la source" on an invoice. Every write carries
// the dialog's event id (the same id after a lost answer: nothing done twice). The database says what it refuses
// (period_locked, document_linked, ...); the dialogs print it in French. The account of a supplier bill line without item
// is a stub of the replica build only: bills.get does not give the line ids ledger.bill_line_account_set needs.
import { invoicesGet, ledgerDocumentOptionSet, ledgerVatWithholdingRecord, billsGet, paymentsGet, type OpOutput } from '@erp/contract';
import { useId, useState } from 'react';
import { useApiClient } from '../../api/query';
import { useLabel } from '../../shell/context';
import { DateInput } from '../../views/form/DateInput';
import { parseMoney } from '../../views/form/parse';
import type { FormAction } from '../../views/form/types';
import { cat, ConfirmDialog, Field, lk, parsePercentBp, percentText, RefusalBox, useLedgerWrite } from './ledger.shared';
import { todayIso } from './money';
import { Dialog } from '../../views/dialog/Dialog';

type Invoice = NonNullable<OpOutput<typeof invoicesGet>>;
type Bill = NonNullable<OpOutput<typeof billsGet>>;
type Payment = NonNullable<OpOutput<typeof paymentsGet>>;

export const EXEMPTION_KINDS = ['art92_with_deduction', 'art94_suspension', 'art91_without_deduction', 'out_of_scope'] as const;
export const CREDIT_REASONS = ['return', 'discount'] as const;

// ---- credit note reason (customer credit note and supplier credit note) ----------------------------------------------

function ReasonDialog({ target, onClose }: { target: { type: 'invoice' | 'supplier_invoice'; id: string }; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const ids = useId();
  const [reason, setReason] = useState<(typeof CREDIT_REASONS)[number]>('return');
  return (
    <ConfirmDialog
      title={label(lk('fields.reason.title'))}
      body={label(lk('fields.reason.body'))}
      confirm={label(lk('save'))}
      call={(clientEventId) => client.callOp(ledgerDocumentOptionSet, { clientEventId, targetType: target.type, targetId: target.id, option: 'credit_note_reason', value: reason })}
      onClose={onClose}
    >
      <fieldset className="o-lg-radios">
        <legend>{label(lk('fields.reason.legend'))}</legend>
        {CREDIT_REASONS.map((r) => (
          <label key={r}>
            <input type="radio" name={`${ids}-r`} checked={reason === r} onChange={() => setReason(r)} /> {label(lk(`fields.reason.value.${r}`))}
          </label>
        ))}
      </fieldset>
    </ConfirmDialog>
  );
}

// ---- exemption kind of a 0 % line ------------------------------------------------------------------------------------

function ExemptionDialog({ rec, onClose }: { rec: Invoice; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const ids = useId();
  const zero = rec.lines.filter((l) => l.vatRateBp === 0);
  const [lineId, setLineId] = useState(zero[0]?.lineId ?? '');
  const [kind, setKind] = useState<(typeof EXEMPTION_KINDS)[number]>('art92_with_deduction');
  return (
    <ConfirmDialog
      title={label(lk('fields.exemption.title'))}
      body={label(lk('fields.exemption.body'))}
      confirm={label(lk('save'))}
      call={(clientEventId) => client.callOp(ledgerDocumentOptionSet, { clientEventId, targetType: 'invoice_line', targetId: lineId, option: 'exemption_kind', value: kind })}
      onClose={onClose}
    >
      <Field id={`${ids}-l`} labelKey={lk('fields.exemption.line')}>
        <select id={`${ids}-l`} className="o-field__input" value={lineId} onChange={(e) => setLineId(e.target.value)}>
          {zero.map((l) => (
            <option key={l.lineId} value={l.lineId}>
              {cat(l.position, '. ', l.description)}
            </option>
          ))}
        </select>
      </Field>
      <Field id={`${ids}-k`} labelKey={lk('fields.exemption.kind')}>
        <select id={`${ids}-k`} className="o-field__input" value={kind} onChange={(e) => setKind(e.target.value as (typeof EXEMPTION_KINDS)[number])}>
          {EXEMPTION_KINDS.map((x) => (
            <option key={x} value={x}>
              {label(lk(`fields.exemption.value.${x}`))}
            </option>
          ))}
        </select>
      </Field>
    </ConfirmDialog>
  );
}

// ---- VAT rate of an advance --------------------------------------------------------------------------------------------

function AdvanceDialog({ rec, onClose }: { rec: Payment; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useLedgerWrite();
  const ids = useId();
  const [text, setText] = useState(percentText(2000));
  const [bad, setBad] = useState(false);
  function submit() {
    const bp = parsePercentBp(text);
    if (bp === null) return setBad(true);
    setBad(false);
    void w.run((clientEventId) => client.callOp(ledgerDocumentOptionSet, { clientEventId, targetType: 'payment', targetId: rec.id, option: 'advance_vat_rate_bp', value: String(bp) }), onClose);
  }
  return (
    <Dialog
      title={label(lk('fields.advance.title'))}
      onClose={w.busy ? () => undefined : onClose}
      centered
      buttons={[
        { label: label(w.retryable ? lk('retry') : lk('save')), primary: true, disabled: w.locked, onClick: submit },
        { label: label(lk('cancel')), disabled: w.busy, onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text">{label(lk('fields.advance.body'))}</p>
        <Field id={`${ids}-r`} labelKey={lk('fields.advance.rate')}>
          <input id={`${ids}-r`} className="o-field__input" inputMode="decimal" dir="ltr" aria-invalid={bad || undefined} value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
        {bad && (
          <p className="o-money__refusal" role="alert">
            {label(lk('settings.invalid.advance'))}
          </p>
        )}
        {w.busy && <p role="status">{label(lk('working'))}</p>}
        <RefusalBox refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

// ---- TVA retenue à la source on an invoice -----------------------------------------------------------------------------

function WithholdingDialog({ rec, onClose }: { rec: Invoice; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useLedgerWrite();
  const ids = useId();
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState<string | null>(todayIso());
  const [cert, setCert] = useState('');
  const [bad, setBad] = useState<string | null>(null);
  function submit() {
    const cents = parseMoney(amount);
    if (cents === null || cents < 1) return setBad('amount');
    if (!date) return setBad('date');
    if (!cert.trim()) return setBad('cert');
    setBad(null);
    void w.run((clientEventId) => client.callOp(ledgerVatWithholdingRecord, { clientEventId, invoiceId: rec.id, amountCentimes: cents, withheldOn: date, certificateRef: cert.trim() }), onClose);
  }
  return (
    <Dialog
      title={label(lk('fields.withholding.title'))}
      onClose={w.busy ? () => undefined : onClose}
      centered
      buttons={[
        { label: label(w.retryable ? lk('retry') : lk('save')), primary: true, disabled: w.locked, onClick: submit },
        { label: label(lk('cancel')), disabled: w.busy, onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text">{label(lk('fields.withholding.body'))}</p>
        <Field id={`${ids}-a`} labelKey={lk('fields.withholding.amount')}>
          <input id={`${ids}-a`} className="o-field__input" inputMode="decimal" dir="ltr" aria-invalid={bad === 'amount' || undefined} value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field id={`${ids}-d`} labelKey={lk('fields.withholding.date')}>
          <DateInput id={`${ids}-d`} value={date} onChange={setDate} invalid={bad === 'date'} required />
        </Field>
        <Field id={`${ids}-c`} labelKey={lk('fields.withholding.certificate')}>
          <input id={`${ids}-c`} className="o-field__input" maxLength={100} aria-invalid={bad === 'cert' || undefined} value={cert} onChange={(e) => setCert(e.target.value)} />
        </Field>
        {bad && (
          <p className="o-money__refusal" role="alert">
            {label(lk(`fields.withholding.invalid.${bad}`))}
          </p>
        )}
        {w.busy && <p role="status">{label(lk('working'))}</p>}
        <RefusalBox refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

// ---- the form actions ---------------------------------------------------------------------------------------------------

const act = <R,>(id: string, extra: Partial<FormAction<R>>): FormAction<R> => ({ id: `ledger-${id}`, labelKey: lk(`fields.${id}.action`), ...extra });

/** The ledger buttons in the "Actions" menu of an invoice or a customer credit note (a posted or draft document, never a cancelled one). */
export function invoiceLedgerActions(r: Invoice | null): FormAction<Invoice>[] {
  if (!r || r.status === 'cancelled') return [];
  const out: FormAction<Invoice>[] = [];
  if (r.kind === 'credit_note') out.push(act<Invoice>('reason', { needs: ['sales.manage'], dialog: ({ rec, onClose }) => <ReasonDialog target={{ type: 'invoice', id: rec.id }} onClose={onClose} /> }));
  if (r.lines.some((l) => l.vatRateBp === 0)) out.push(act<Invoice>('exemption', { needs: ['sales.manage'], dialog: ExemptionDialog }));
  if (r.kind !== 'credit_note' && r.status === 'posted') out.push(act<Invoice>('withholding', { needs: ['payments.record'], dialog: WithholdingDialog }));
  return out;
}

/** A supplier credit note: its reason. The account of a bill line without item waits for the line ids (stub, replica build only). */
export function billLedgerActions(r: Bill | null): FormAction<Bill>[] {
  if (!r) return [];
  const out: FormAction<Bill>[] = [];
  if (r.kind === 'credit_note' && r.status === 'confirmed') out.push(act<Bill>('reason', { needs: ['purchases.post'], dialog: ({ rec, onClose }) => <ReasonDialog target={{ type: 'supplier_invoice', id: rec.id }} onClose={onClose} /> }));
  if (r.lines.some((l) => l.itemId === null)) out.push(act<Bill>('lineAccount', { stub: true }));
  return out;
}

/** The VAT rate of an advance: a customer payment with a part not allocated to an invoice. */
export function paymentLedgerActions(r: Payment | null): FormAction<Payment>[] {
  if (!r || r.direction !== 'in' || r.status === 'cancelled' || r.status === 'bounced') return [];
  return r.amountCentimes > r.allocatedCentimes ? [act<Payment>('advance', { needs: ['payments.record'], dialog: AdvanceDialog })] : [];
}
