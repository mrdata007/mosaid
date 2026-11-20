// "Nouveau" on Paiements / Paiements fournisseurs (audit N4, REVIEW STOP: money): a payment that starts from the
// partner, not from one invoice. The person picks the customer (or supplier), types the payment as usual, and may
// share it over SEVERAL open invoices (one amount per invoice) or over none: what is not allocated stays free (an
// advance) and is allocated later with "Affecter" on the payment. payments.record / supplier_payments.record take
// the allocations in the same call, so the payment and its allocations are one write (one event id, PIN asked by the
// API client, money.tsx rules). Nothing is computed here: the amounts are typed; the sum is only checked against the
// payment so a typing mistake is said before the PIN (the database refuses over_allocated again).
import { customersList, paymentsRecord, suppliersList, supplierPaymentsRecord } from '@erp/contract';
import { useId, useState } from 'react';
import { useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { parseMoney } from '../../views/form/parse';
import { formatDateValue } from '../../views/list/widgets';
import type { LabelKey } from '../registry';
import { PaymentFields, RefusalLine, usePaymentFields, useMoneyWrite, useOpenDocuments, type Direction, type OpenDocument, type PaymentFieldValues } from './money';

const SP = ' ';
const k = (s: string) => `compta:money.${s}` as LabelKey;

export interface Partner {
  id: string;
  name: string;
}

export type AllocationCheck = { allocations: { documentId: string; amountCentimes: number }[] } | { error: 'allocation' | 'allocTooMuch' };

/**
 * The allocations typed (document id -> amount text): a blank skips the invoice; not a positive amount is `allocation`;
 * more than the payment in total is `allocTooMuch` (the database refuses over_allocated too, and an amount above
 * what an invoice still owes).
 */
export function checkAllocations(typed: Readonly<Record<string, string>>, paymentCentimes: number): AllocationCheck {
  const allocations: { documentId: string; amountCentimes: number }[] = [];
  let sum = 0;
  for (const [documentId, text] of Object.entries(typed)) {
    if (text.trim() === '') continue;
    const cents = parseMoney(text);
    if (cents === null || cents < 1) return { error: 'allocation' };
    allocations.push({ documentId, amountCentimes: cents });
    sum += cents;
  }
  return sum > paymentCentimes ? { error: 'allocTooMuch' } : { allocations };
}

/** The record input of a payment from the partner: the typed payment and its allocations (none = an advance). */
export function newPaymentInput(direction: Direction, partnerId: string, f: PaymentFieldValues, allocations: { documentId: string; amountCentimes: number }[], clientEventId: string) {
  const instrument = f.method === 'cheque' || f.method === 'lcn';
  const base = {
    clientEventId,
    method: f.method,
    amountCentimes: f.amountCentimes,
    paidOn: f.paidOn,
    instrument: instrument ? { instrumentNumber: f.number.trim(), ...(f.bank.trim() ? { bankName: f.bank.trim() } : {}), ...(f.dueDate ? { dueDate: f.dueDate } : {}) } : {},
    cashRegisterId: f.method === 'cash' ? f.cashRegisterId : null,
    allocations,
  };
  return direction === 'in' ? { ...base, customerId: partnerId } : { ...base, supplierId: partnerId };
}

/** The partner search: a few matches of what was typed (2 characters at least). */
function usePartnerSearch(direction: Direction, text: string) {
  const t = text.trim().slice(0, 100);
  const on = t.length >= 2;
  const common = { filters: ['active' as const], groupBy: null, offset: 0, limit: 8, groupKey: null, sort: { field: 'name' as const, dir: 'asc' as const } };
  const customers = useOp(customersList, { ...common, search: { field: 'name', text: t } }, { enabled: on && direction === 'in' });
  const suppliers = useOp(suppliersList, { ...common, search: { field: 'name', text: t } }, { enabled: on && direction === 'out' });
  const q = direction === 'in' ? customers : suppliers;
  return { on, pending: on && q.isPending, error: q.error, rows: on ? (q.data?.rows ?? []).map((r): Partner => ({ id: r.id, name: r.name })) : [] };
}

export function NewPaymentDialog({ direction, onClose }: { direction: Direction; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useMoneyWrite();
  const ids = useId();
  const [text, setText] = useState('');
  const [partner, setPartner] = useState<Partner | null>(null);
  const search = usePartnerSearch(direction, text);
  const f = usePaymentFields('');
  const open = useOpenDocuments(direction, partner?.id ?? '', partner?.name ?? '', partner !== null);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<'partner' | 'allocation' | 'allocTooMuch' | null>(null);

  function submit() {
    if (!partner) return setProblem('partner');
    const fields = f.validate();
    if (!fields) return;
    const checked = checkAllocations(typed, fields.amountCentimes);
    if ('error' in checked) return setProblem(checked.error);
    setProblem(null);
    void w.run(
      (eventId) => {
        const input = newPaymentInput(direction, partner.id, fields, checked.allocations, eventId);
        return direction === 'in'
          ? client.callOp(paymentsRecord, input as Parameters<typeof client.callOp<typeof paymentsRecord>>[1])
          : client.callOp(supplierPaymentsRecord, input as Parameters<typeof client.callOp<typeof supplierPaymentsRecord>>[1]);
      },
      onClose,
      k('recorded'),
    );
  }

  return (
    <Dialog
      title={label(k('new.title'))}
      onClose={onClose}
      buttons={[
        { label: label(w.retryable ? k('retry') : k('register.confirm')), primary: true, disabled: w.busy || w.blocked || !partner, onClick: submit },
        { label: label(k('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-money">
        {partner ? (
          <p className="o-dialog__text">
            <strong>{label(k(direction === 'in' ? 'new.customer' : 'new.supplier'))}</strong>
            {SP}
            {partner.name}
            {SP}
            <button
              type="button"
              className="o-link"
              disabled={w.busy}
              onClick={() => {
                setPartner(null);
                setTyped({});
              }}
            >
              {label(k('new.change'))}
            </button>
          </p>
        ) : (
          <PartnerPicker direction={direction} text={text} onText={setText} search={search} onPick={setPartner} ids={ids} />
        )}
        {partner && (
          <>
            <PaymentFields f={f} ids={ids} />
            <fieldset className="o-money__docs">
              <legend className="o-field__label">{label(k('new.allocations'))}</legend>
              <p className="o-dialog__text">{label(k('new.advanceHint'))}</p>
              {open.isPending ? (
                <p role="status">{label(k('loading'))}</p>
              ) : open.error ? (
                <RefusalLine refusal="other" />
              ) : open.docs.length === 0 ? (
                <p className="o-dialog__text">{label(k(direction === 'in' ? 'allocate.noneIn' : 'allocate.noneOut'))}</p>
              ) : (
                open.docs.map((d) => <DocRow key={d.id} doc={d} value={typed[d.id] ?? ''} disabled={w.busy} onChange={(v) => setTyped((t) => ({ ...t, [d.id]: v }))} amountLabel={label(k('allocate.amount'))} />)
              )}
            </fieldset>
          </>
        )}
        {problem && (
          <p className="o-money__refusal" role="alert">
            {label(k(`new.invalid.${problem}`))}
          </p>
        )}
        {w.busy && <p role="status">{label(k('working'))}</p>}
        <RefusalLine refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

function DocRow({ doc, value, disabled, onChange, amountLabel }: { doc: OpenDocument; value: string; disabled: boolean; onChange: (v: string) => void; amountLabel: string }) {
  return (
    <div className="o-money__doc">
      <span className="o-money__doc-number">{doc.number}</span>
      <span className="o-money__doc-date">{doc.date ? formatDateValue(doc.date) : ''}</span>
      <Money centimes={doc.openCentimes} />
      <input className="o-field__input" inputMode="decimal" aria-label={`${amountLabel} ${doc.number}`} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

function PartnerPicker({ direction, text, onText, search, onPick, ids }: { direction: Direction; text: string; onText: (v: string) => void; search: ReturnType<typeof usePartnerSearch>; onPick: (p: Partner) => void; ids: string }) {
  const label = useLabel();
  return (
    <div className="o-field">
      <label className="o-field__label" htmlFor={`${ids}-p`}>
        {label(k(direction === 'in' ? 'new.customer' : 'new.supplier'))}
      </label>
      <div className="o-field__value">
        <input id={`${ids}-p`} className="o-field__input" type="search" value={text} placeholder={label(k('new.search'))} onChange={(e) => onText(e.target.value)} />
        {search.pending && <p role="status">{label(k('loading'))}</p>}
        {search.error && <RefusalLine refusal="other" />}
        {search.on && !search.pending && !search.error && search.rows.length === 0 && <p className="o-dialog__text">{label(k('new.none'))}</p>}
        <ul className="o-money__partners">
          {search.rows.map((p) => (
            <li key={p.id}>
              <button type="button" className="o-link" onClick={() => onPick(p)}>
                {p.name}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** The "Nouveau" dialogs of the two payment lists (a list definition is a .ts file: the components live here). */
export const NewCustomerPaymentDialog = ({ onClose }: { onClose: () => void }) => <NewPaymentDialog direction="in" onClose={onClose} />;
export const NewSupplierPaymentDialog = ({ onClose }: { onClose: () => void }) => <NewPaymentDialog direction="out" onClose={onClose} />;
