// "Nouveau" on Paiements / Paiements fournisseurs (audit N4, REVIEW STOP: money): a payment that starts from the
// partner, not from one invoice. The person picks the customer (or supplier), types the payment as usual, and may
// share it over SEVERAL open invoices (one amount per invoice) or over none: what is not allocated stays free (an
// advance) and is allocated later with "Affecter" on the payment. payments.record / supplier_payments.record take
// the allocations in the same call, so the payment and its allocations are one write (one event id, PIN asked by the
// API client, money.tsx rules). Nothing is computed here: the amounts are typed; the sum is only checked against the
// payment so a typing mistake is said before the PIN (the database refuses over_allocated again).
import { paymentsRecord, supplierPaymentsRecord, z } from '@erp/contract';
import { useQuery } from '@tanstack/react-query';
import { useSession } from '../../auth/session';
import { useId, useRef, useState } from 'react';
import { useApiClient } from '../../api/query';
import { Money } from '../../i18n/Money';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { moneyInput, parseMoney } from '../../views/form/parse';
import { formatDateValue } from '../../views/list/widgets';
import { PartnerPicker, type Partner } from '../partner-pick';
import type { LabelKey } from '../registry';
import { Art193Dialog, mismatchOf, PaymentFields, RefusalLine, usePaymentFields, useMoneyWrite, useOpenDocuments, withholdingText, type Direction, type Mismatch, type OpenDocument, type PaymentFieldValues } from './money';

import { declares, SettlementEvidence, settlementEvidence, type ProofForm } from './settlement-evidence';
import { PayWholeDialog, WithholdingLine, type WithholdingDue } from './withholding-line';

const SP = ' ';
const k = (s: string) => `compta:money.${s}` as LabelKey;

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
    ...(f.method !== 'cash' && f.bankAccountId ? { bankAccountId: f.bankAccountId } : {}),
    allocations,
  };
  return direction === 'in' ? { ...base, customerId: partnerId } : { ...base, supplierId: partnerId };
}

export function NewPaymentDialog({ direction, onClose }: { direction: Direction; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useMoneyWrite();
  const ids = useId();
  const [text, setText] = useState('');
  const [partner, setPartner] = useState<Partner | null>(null);
  const { transport } = useSession();
  const reservations = useQuery({ queryKey:['issued.supplier-reservations',partner?.id], enabled:direction==='out' && !!partner, retry:false,
    queryFn:() => client.route(() => transport.post('/v1/instrument-print/reservations',{ id:partner!.id }),z.array(z.string().uuid())) });
  const f = usePaymentFields('', direction);
  const open = useOpenDocuments(direction, partner?.id ?? '', partner?.name ?? '', partner !== null);
  const [proof, setProof] = useState<Record<string, ProofForm>>({});
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<'partner' | 'allocation' | 'allocTooMuch' | null>(null);
  const [recordedEvent, setRecordedEvent] = useState<string | null>(null);
  // 1614: by bill, the VAT its line shows; the question (none listed: the server asked, no line did); the amounts paid whole
  const due = useRef<Record<string, WithholdingDue>>({});
  const [question, setQuestion] = useState<Record<string, WithholdingDue> | null>(null);
  const [wholeOk, setWholeOk] = useState<Record<string, number>>({});
  const [mismatch, setMismatch] = useState<Mismatch | undefined>();

  function submit(answer?: 'whole') {
    if (!partner) return setProblem('partner');
    const fields = f.validate();
    if (!fields) return;
    // only what is still listed: an invoice that dropped out of the list (paid meanwhile) no longer takes an amount
    const listed = new Set(open.docs.map((d) => d.id));
    const checked = checkAllocations(Object.fromEntries(Object.entries(typed).filter(([id]) => listed.has(id))), fields.amountCentimes);
    if ('error' in checked) return setProblem(checked.error);
    const plain = checked.allocations.filter((a) => !declares(proof[a.documentId] ?? {}, a.amountCentimes));
    // the answer « Payer la totalité » holds for the bills asked about (all the plain ones when none was named) and these amounts
    const named = question ? Object.keys(question) : [];
    const paidWhole = answer ? { ...wholeOk, ...Object.fromEntries((named.length ? checked.allocations.filter((a) => named.includes(a.documentId)) : plain).map((a) => [a.documentId, a.amountCentimes])) } : wholeOk;
    if (answer) {
      setWholeOk(paidWhole);
      setQuestion(null);
    }
    const isWhole = (a: { documentId: string; amountCentimes: number }) => direction === 'out' && paidWhole[a.documentId] === a.amountCentimes && !declares(proof[a.documentId] ?? {}, a.amountCentimes);
    const asked = Object.fromEntries(checked.allocations.flatMap((a) => {
      const d = due.current[a.documentId];
      return d?.ask && !isWhole(a) ? [[a.documentId, d]] : [];
    }));
    if (Object.keys(asked).length > 0) {
      setProblem(null);
      return setQuestion(asked);
    }
    const allocations = checked.allocations.map(a => {
      const fiscal = settlementEvidence(proof[a.documentId] ?? {}, isWhole(a));
      return fiscal ? { ...a, fiscal } : a;
    });
    setProblem(null);
    // a bill paid whole has its answer: its line is not the one the refusal is about
    setMismatch(mismatchOf(direction, checked.allocations.some((a) => a.documentId in due.current && !isWhole(a)), checked.allocations.length, plain.length));
    void w.run(
      (eventId) => {
        const input = newPaymentInput(direction, partner.id, fields, allocations, eventId);
        return direction === 'in'
          ? client.callOp(paymentsRecord, input as Parameters<typeof client.callOp<typeof paymentsRecord>>[1])
          : client.callOp(supplierPaymentsRecord, input as Parameters<typeof client.callOp<typeof supplierPaymentsRecord>>[1]);
      },
      () => setRecordedEvent(w.eventId()),
      k('recorded'),
    );
  }

  /** « Appliquer »: the net takes the place of what was typed; a payment that was exactly shared out stays so. */
  function applyWithholding(nets: Record<string, Pick<WithholdingDue, 'net' | 'proof'>>) {
    const total = (all: Record<string, string>) => Object.values(all).reduce((sum, v) => sum + (parseMoney(v) ?? 0), 0);
    const next = { ...typed, ...Object.fromEntries(Object.entries(nets).map(([id, n]) => [id, n.net])) };
    if (parseMoney(f.amount) === total(typed)) f.setAmount(moneyInput(total(next)));
    setTyped(next);
    setProof((all) => ({ ...all, ...Object.fromEntries(Object.entries(nets).map(([id, n]) => [id, n.proof])) }));
  }

  if (recordedEvent) return <Art193Dialog eventId={recordedEvent} titleKey={k('new.title')} onClose={onClose} />;
  if (question) {
    return (
      <PayWholeDialog
        withheldCentimes={Object.keys(question).length ? Object.values(question).reduce((sum, d) => sum + d.withheldCentimes, 0) : null}
        text={withholdingText}
        onClose={() => setQuestion(null)}
        onWithhold={() => { applyWithholding(question); setQuestion(null); }}
        onWhole={() => submit('whole')}
      />
    );
  }

  return (
    <Dialog
      title={label(k('new.title'))}
      onClose={onClose}
      buttons={[
        { label: label(w.retryable ? k('retry') : k('register.confirm')), primary: true, disabled: w.busy || w.blocked || !partner, onClick: () => submit() },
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
                setProof({});
              }}
            >
              {label(k('new.change'))}
            </button>
          </p>
        ) : (
          <PartnerPicker
            side={direction === 'in' ? 'customer' : 'supplier'}
            text={text}
            onText={setText}
            onPick={setPartner}
            labels={{ field: label(k(direction === 'in' ? 'new.customer' : 'new.supplier')), placeholder: label(k('new.search')), loading: label(k('loading')), none: label(k('new.none')), failed: label(k('refusal.other')) }}
          />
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
                open.docs.map((d) => <div key={d.id}><DocRow doc={d} value={typed[d.id] ?? ''} disabled={w.busy} onChange={(v) => setTyped((t) => ({ ...t, [d.id]: v }))} amountLabel={label(k('allocate.amount'))} />
                  {reservations.data?.includes(d.id) && <small>{label('compta:issuedCheque.reservedBill')}</small>}
                  {typed[d.id]?.trim() && (
                    <WithholdingLine direction={direction} documentId={d.id} number={d.number} paidOn={f.paidOn} amount={parseMoney(typed[d.id]!)} proof={proof[d.id] ?? {}} disabled={w.busy} text={withholdingText}
                      onApply={(net, next) => applyWithholding({ [d.id]: { net, proof: next } })}
                      onProof={(next) => setProof((all) => ({ ...all, [d.id]: next }))}
                      onDue={(x) => { if (x) due.current[d.id] = x; else delete due.current[d.id]; }} />
                  )}
                  {typed[d.id]?.trim() && <SettlementEvidence text={s => label(k('fiscal.' + s))} value={proof[d.id] ?? {}} change={v => setProof(prev => ({ ...prev, [d.id]: v }))} disabled={w.busy} />}</div>)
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
        <RefusalLine payment refusal={w.refusal} mismatch={mismatch} onWhole={() => setQuestion({})} />
      </div>
    </Dialog>
  );
}

export function DocRow({ doc, value, disabled, onChange, amountLabel }: { doc: OpenDocument; value: string; disabled: boolean; onChange: (v: string) => void; amountLabel: string }) {
  return (
    <div className="o-money__doc">
      <span className="o-money__doc-number">{doc.number}</span>
      <span className="o-money__doc-date">{doc.date ? formatDateValue(doc.date) : ''}</span>
      <Money centimes={doc.openCentimes} />
      <input className="o-field__input" inputMode="decimal" aria-label={`${amountLabel} ${doc.number}`} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

/** The "Nouveau" dialogs of the two payment lists (a list definition is a .ts file: the components live here). */
export const NewCustomerPaymentDialog = ({ onClose }: { onClose: () => void }) => <NewPaymentDialog direction="in" onClose={onClose} />;
export const NewSupplierPaymentDialog = ({ onClose }: { onClose: () => void }) => <NewPaymentDialog direction="out" onClose={onClose} />;
