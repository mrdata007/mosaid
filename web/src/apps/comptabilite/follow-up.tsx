// Follow-up states of RECEIVED cheques and LCN (1485, MONEY): « Endosser », « Protêt », « Solder l'impayé ».
// Each dialog makes its clientEventId when it opens (money.tsx rules: the same id after a network failure, a new one
// after a refusal that wrote nothing). Nothing is computed here: amounts are typed or copied from the server; the
// database refuses every wrong move (a deposited paper cannot be endorsed), the screen only does not offer it.
import { paymentsEndorse, paymentsList, paymentsProtest, paymentsReturnEndorsement, paymentsSettleBounced, type OpOutput } from '@erp/contract';
import { useId, useState } from 'react';
import { useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { parseMoney } from '../../views/form/parse';
import { formatDateValue } from '../../views/list/widgets';
import { PartnerPicker, type Partner } from '../partner-pick';
import type { LabelKey } from '../registry';
import { RefusalLine, Row, todayIso, useMoneyWrite, useOpenDocuments } from './money';
import { checkAllocations, DocRow } from './payment.new';

const k = (s: string) => `compta:money.${s}` as LabelKey;
const SP = ' ';

/** What the three dialogs need of the payment on screen (the payments.get answer fits). */
export interface FollowUpPayment {
  id: string;
  amountCentimes: number;
  paidOn: string;
  partnerId: string | null;
  partnerName: string | null;
  instrumentNumber: string | null;
}

// ---- « Endossé » ------------------------------------------------------------------------------------------------

export function EndorseDialog({ rec, onClose }: { rec: FollowUpPayment; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useMoneyWrite();
  const ids = useId();
  const [text, setText] = useState('');
  const [supplier, setSupplier] = useState<Partner | null>(null);
  const [endorsedOn, setEndorsedOn] = useState<string | null>(todayIso());
  const [note, setNote] = useState('');
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<'allocation' | 'allocTooMuch' | null>(null);
  const open = useOpenDocuments('out', supplier?.id ?? '', supplier?.name ?? '', supplier !== null);

  function submit() {
    if (!supplier || !endorsedOn) return;
    const listed = new Set(open.docs.map((d) => d.id));
    const checked = checkAllocations(Object.fromEntries(Object.entries(typed).filter(([id]) => listed.has(id))), rec.amountCentimes);
    if ('error' in checked) return setProblem(checked.error);
    setProblem(null);
    void w.run(
      (clientEventId) =>
        client.callOp(paymentsEndorse, {
          clientEventId,
          paymentId: rec.id,
          supplierId: supplier.id,
          endorsedOn,
          allocations: checked.allocations,
          ...(note.trim() ? { note: note.trim() } : {}),
        }),
      onClose,
      k('endorse.done'),
    );
  }

  return (
    <Dialog
      title={label(k('endorse.title'))}
      onClose={onClose}
      buttons={[
        { label: label(w.retryable ? k('retry') : k('endorse.confirm')), primary: true, disabled: w.busy || w.blocked || !supplier || !endorsedOn, onClick: submit },
        { label: label(k('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text">{label(k('endorse.body'))}</p>
        <p className="o-dialog__text">
          <strong dir="ltr">{rec.instrumentNumber}</strong>
          {SP}
          <Money centimes={rec.amountCentimes} />
        </p>
        {supplier ? (
          <p className="o-dialog__text">
            <strong>{label(k('endorse.supplier'))}</strong>
            {SP}
            {supplier.name}
            {SP}
            <button
              type="button"
              className="o-link"
              disabled={w.busy}
              onClick={() => {
                setSupplier(null);
                setTyped({});
              }}
            >
              {label(k('new.change'))}
            </button>
          </p>
        ) : (
          <PartnerPicker
            side="supplier"
            text={text}
            onText={setText}
            onPick={setSupplier}
            labels={{ field: label(k('endorse.supplier')), placeholder: label(k('new.search')), loading: label(k('loading')), none: label(k('new.none')), failed: label(k('refusal.other')) }}
          />
        )}
        <Row labelKey={k('endorse.date')} id={`${ids}-d`}>
          <DateInput id={`${ids}-d`} value={endorsedOn} onChange={setEndorsedOn} invalid={!endorsedOn} required />
        </Row>
        {supplier && (
          <fieldset className="o-money__docs">
            <legend className="o-field__label">{label(k('endorse.bills'))}</legend>
            {open.isPending ? (
              <p role="status">{label(k('loading'))}</p>
            ) : open.error ? (
              <RefusalLine refusal="other" />
            ) : open.docs.length === 0 ? (
              <p className="o-dialog__text">{label(k('allocate.noneOut'))}</p>
            ) : (
              open.docs.map((d) => (
                <DocRow key={d.id} doc={d} value={typed[d.id] ?? ''} disabled={w.busy} onChange={(v) => setTyped((t) => ({ ...t, [d.id]: v }))} amountLabel={label(k('allocate.amount'))} />
              ))
            )}
          </fieldset>
        )}
        <Row labelKey={k('endorse.note')} id={`${ids}-n`}>
          <textarea id={`${ids}-n`} className="o-field__input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </Row>
        {problem && (
          <p className="o-money__refusal" role="alert">
            {label(k(`new.invalid.${problem}`))}
          </p>
        )}
        {w.busy && <p role="status">{label(k('working'))}</p>}
        <RefusalLine refusal={w.refusal} mismatch="endorse" />
      </div>
    </Dialog>
  );
}

// ---- « Endossement retourné » -----------------------------------------------------------------------------------

export function ReturnEndorsementDialog({ rec, onClose }: { rec: FollowUpPayment; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useMoneyWrite();
  const ids = useId();
  const [returnedOn, setReturnedOn] = useState<string | null>(todayIso());
  const [note, setNote] = useState('');

  function submit() {
    if (!returnedOn) return;
    void w.run(
      (clientEventId) => client.callOp(paymentsReturnEndorsement, { clientEventId, paymentId: rec.id, returnedOn, ...(note.trim() ? { note: note.trim() } : {}) }),
      onClose,
      k('returnEndorsement.done'),
    );
  }

  return (
    <Dialog
      title={label(k('returnEndorsement.title'))}
      onClose={onClose}
      buttons={[
        { label: label(w.retryable ? k('retry') : k('returnEndorsement.confirm')), destructive: true, disabled: w.busy || w.blocked || !returnedOn, onClick: submit },
        { label: label(k('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text">{label(k('returnEndorsement.body'))}</p>
        <p className="o-dialog__text">
          <strong dir="ltr">{rec.instrumentNumber}</strong>
          {SP}
          <Money centimes={rec.amountCentimes} />
        </p>
        <Row labelKey={k('returnEndorsement.date')} id={`${ids}-d`}>
          <DateInput id={`${ids}-d`} value={returnedOn} onChange={setReturnedOn} invalid={!returnedOn} required />
        </Row>
        <Row labelKey={k('returnEndorsement.note')} id={`${ids}-n`}>
          <textarea id={`${ids}-n`} className="o-field__input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </Row>
        {w.busy && <p role="status">{label(k('working'))}</p>}
        <RefusalLine refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

// ---- « Protêt » -------------------------------------------------------------------------------------------------

export function ProtestDialog({ rec, onClose }: { rec: FollowUpPayment; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useMoneyWrite();
  const ids = useId();
  const [protestOn, setProtestOn] = useState<string | null>(todayIso());
  const [cost, setCost] = useState('');
  const [note, setNote] = useState('');
  const [invalid, setInvalid] = useState(false);

  function submit() {
    const cents = cost.trim() === '' ? null : parseMoney(cost);
    if (!protestOn || cents === null || cents < 0) return setInvalid(true);
    setInvalid(false);
    void w.run(
      (clientEventId) =>
        client.callOp(paymentsProtest, { clientEventId, paymentId: rec.id, protestOn, costCentimes: cents, ...(note.trim() ? { note: note.trim() } : {}) }),
      onClose,
      k('protest.done'),
    );
  }

  return (
    <Dialog
      title={label(k('protest.title'))}
      onClose={onClose}
      buttons={[
        { label: label(w.retryable ? k('retry') : k('protest.confirm')), primary: true, disabled: w.busy || w.blocked || !protestOn, onClick: submit },
        { label: label(k('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text">{label(k('protest.body'))}</p>
        <Row labelKey={k('protest.date')} id={`${ids}-d`}>
          <DateInput id={`${ids}-d`} value={protestOn} onChange={setProtestOn} invalid={!protestOn} required />
        </Row>
        <Row labelKey={k('protest.cost')} id={`${ids}-c`}>
          <input id={`${ids}-c`} className="o-field__input" inputMode="decimal" value={cost} aria-invalid={invalid || undefined} onChange={(e) => setCost(e.target.value)} />
        </Row>
        <Row labelKey={k('protest.note')} id={`${ids}-n`}>
          <textarea id={`${ids}-n`} className="o-field__input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </Row>
        {invalid && (
          <p className="o-money__refusal" role="alert">
            {label(k('protest.invalidCost'))}
          </p>
        )}
        {w.busy && <p role="status">{label(k('working'))}</p>}
        <RefusalLine refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

// ---- « Impayé soldé » -------------------------------------------------------------------------------------------

type PaymentRow = OpOutput<typeof paymentsList>['rows'][number];

/** The payments of the same customer that may pay a bounced paper: another one, alive, received on or after the bounced one. */
export function settlementCandidates(rows: readonly PaymentRow[], rec: FollowUpPayment): PaymentRow[] {
  return rows.filter(
    (r) => r.id !== rec.id && r.partnerId === rec.partnerId && r.status !== 'bounced' && r.status !== 'cancelled' && r.paidOn >= rec.paidOn,
  );
}

export function SettleBouncedDialog({ rec, onClose }: { rec: FollowUpPayment; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useMoneyWrite();
  const ids = useId();
  const [chosen, setChosen] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const list = useOp(paymentsList, {
    filters: ['recorded', 'deposited', 'cleared', 'endorsed'],
    groupBy: null,
    groupKey: null,
    search: rec.partnerName ? { field: 'partner' as const, text: rec.partnerName.slice(0, 100) } : null,
    sort: { field: 'date' as const, dir: 'desc' as const },
    offset: 0,
    limit: 80,
  });
  const candidates = settlementCandidates(list.data?.rows ?? [], rec);

  function submit() {
    if (!chosen) return;
    void w.run(
      (clientEventId) => client.callOp(paymentsSettleBounced, { clientEventId, paymentId: rec.id, settledByPaymentId: chosen, ...(note.trim() ? { note: note.trim() } : {}) }),
      onClose,
      k('settle.done'),
    );
  }

  return (
    <Dialog
      title={label(k('settle.title'))}
      onClose={onClose}
      buttons={[
        { label: label(w.retryable ? k('retry') : k('settle.confirm')), primary: true, disabled: w.busy || w.blocked || !chosen, onClick: submit },
        { label: label(k('cancel')), onClick: onClose },
      ]}
    >
      <div className="o-money">
        <p className="o-dialog__text">{label(k('settle.body'))}</p>
        {list.isPending ? (
          <p role="status">{label(k('loading'))}</p>
        ) : list.error ? (
          <RefusalLine refusal="other" />
        ) : candidates.length === 0 ? (
          <p className="o-dialog__text">{label(k('settle.none'))}</p>
        ) : (
          <fieldset className="o-money__docs">
            <legend className="o-field__label">{label(k('settle.payment'))}</legend>
            {candidates.map((r) => (
              <label key={r.id} className="o-money__doc">
                <input type="radio" name={`${ids}-pay`} value={r.id} checked={chosen === r.id} onChange={() => setChosen(r.id)} />
                <span className="o-money__doc-number" dir="ltr">
                  {r.instrumentNumber ?? `${r.year ?? ''}/${String(r.number ?? '').padStart(4, '0')}`}
                </span>
                <span className="o-money__doc-date">{formatDateValue(r.paidOn)}</span>
                <Money centimes={r.amountCentimes} />
              </label>
            ))}
          </fieldset>
        )}
        <Row labelKey={k('settle.note')} id={`${ids}-n`}>
          <textarea id={`${ids}-n`} className="o-field__input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </Row>
        {w.busy && <p role="status">{label(k('working'))}</p>}
        <RefusalLine refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

