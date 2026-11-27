// "Nouveau" on Ventes › Factures clients (audit N2, REVIEW STOP: money): a free-form DRAFT invoice. The person picks
// the customer (partner-pick.tsx), may give the invoice and due dates (left empty: the posting day is used), and
// types the lines: an optional item, a description, the quantity, an optional unit, the unit price and the VAT rate
// (from vat.rates, active ones). invoices.create makes the draft (sales.manage) and it opens; posting stays the
// form's Confirmer (invoices.post, sales.post, PIN). No amount is shown or computed here: HT / VAT / TTC are the
// database's, read on the draft. The event id and the fixed body follow factures.draft.ts (NewInvoiceWrite).
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useApiClient } from '../../api/query';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { Many2One } from '../../views/form/Many2One';
import { dateText } from '../../views/form/parse';
import { useToast } from '../../views/states/states';
import { itemPickSource } from '../items-pick';
import { PartnerPicker, type Partner } from '../partner-pick';
import type { LabelKey } from '../registry';
import { useUnitOptions, useVatOptions } from './devis.form';
import { vatOptionsFor } from './vat2026';
import { createRetryable, descriptionAfterItemChange, MAX_LINES, NewInvoiceWrite, planNewInvoice, type CreateRefusal, type NewInvoiceProblem, type TypedLine } from './factures.draft';
import { INVOICE_PATH } from './factures.logic';
import './factures.css';

const SP = ' ';
const k = (s: string) => `ventes:newInvoice.${s}` as LabelKey;

interface Row extends TypedLine {
  key: string;
  /** The item was changed and the description typed for the old one was kept: said under the line. */
  descriptionKept?: boolean;
  /** The picked item's name (shown in the picker; the old name when another item is picked). */
  itemName?: string | null;
}

/** GA-04: the line's product picker asks the server as typed (items.pick), never the whole catalogue per line. */
const ITEMS = itemPickSource();

let seq = 0;
const blank = (): Row => ({ key: `l${++seq}`, itemId: null, description: '', qty: '1', unitId: null, price: '', vatRateBp: null });

export function NewInvoiceDialog({ onClose }: { onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const ids = useId();
  // made once, when the dialog opens (factures.draft.ts: kept after a lost answer, renewed only after a refusal that wrote nothing)
  const [write] = useState(() => new NewInvoiceWrite());
  const sending = useRef(false);
  // something went out without a certain answer: the list is read again on close (a draft may exist)
  const unsure = useRef(false);
  const [busy, setBusy] = useState(false);
  const [fixed, setFixed] = useState(false);
  const [problem, setProblem] = useState<NewInvoiceProblem | null>(null);
  const [refusal, setRefusal] = useState<CreateRefusal | null>(null);
  const [text, setText] = useState('');
  const [customer, setCustomer] = useState<Partner | null>(null);
  const [invoiceDate, setInvoiceDate] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState<string | null>(null);
  const [lines, setLines] = useState<Row[]>(() => [blank()]);
  const locked = busy || fixed;

  const close = () => {
    if (unsure.current) void queryClient.invalidateQueries();
    onClose();
  };

  async function create() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setProblem(null);
    setRefusal(null);
    try {
      const r = await write.send(client, () => planNewInvoice(customer?.id ?? null, { invoiceDate, dueDate }, lines));
      setFixed(write.fixed);
      if ('problem' in r) return setProblem(r.problem);
      if ('refusal' in r) {
        unsure.current = unsure.current || write.fixed;
        return setRefusal(r.refusal);
      }
      await queryClient.invalidateQueries();
      onClose();
      toast.success(label(k('made')));
      navigate(`${INVOICE_PATH}/${encodeURIComponent(r.id)}`, { state: { from: `${location.pathname}${location.search}` } });
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const retry = refusal !== null && createRetryable(refusal);
  // a refusal the dialog cannot settle (no session, an unknown code, invalid_event): a way out to the list, read again
  const stuck = refusal === 'other' || refusal === 'invalid_event';
  const put = (key: string, patch: Partial<Row>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  return (
    <Dialog
      title={label(k('title'))}
      onClose={close}
      buttons={[
        { label: label(k(retry ? 'retry' : 'create')), primary: true, disabled: busy || refusal === 'invalid_event', onClick: () => void create() },
        ...(stuck
          ? [
              {
                label: label(k('closeToList')),
                onClick: () => {
                  unsure.current = true;
                  close();
                },
              },
            ]
          : [{ label: label(k('cancel')), onClick: close }]),
      ]}
    >
      <div className="o-new-invoice">
        <p className="o-dialog__text">{label(k('intro'))}</p>
        {customer ? (
          <p className="o-dialog__text">
            <strong>{label(k('customer'))}</strong>
            {SP}
            {customer.name}
            {SP}
            {!locked && (
              <button type="button" className="o-link" onClick={() => setCustomer(null)}>
                {label(k('change'))}
              </button>
            )}
          </p>
        ) : (
          <PartnerPicker
            side="customer"
            text={text}
            onText={setText}
            onPick={(p) => {
              setCustomer(p);
              setProblem(null);
            }}
            labels={{ field: label(k('customer')), placeholder: label(k('search')), loading: label(k('loading')), none: label(k('none')), failed: label(k('failed')) }}
          />
        )}
        <div className="o-new-invoice__dates">
          <div className="o-field">
            <label className="o-field__label" htmlFor={`${ids}-d`}>
              {label(k('invoiceDate'))}
            </label>
            <div className="o-field__value">{locked ? <span>{dateText(invoiceDate)}</span> : <DateInput id={`${ids}-d`} value={invoiceDate} onChange={setInvoiceDate} invalid={problem === 'dates'} />}</div>
          </div>
          <div className="o-field">
            <label className="o-field__label" htmlFor={`${ids}-e`}>
              {label(k('dueDate'))}
            </label>
            <div className="o-field__value">{locked ? <span>{dateText(dueDate)}</span> : <DateInput id={`${ids}-e`} value={dueDate} onChange={setDueDate} invalid={problem === 'dates'} />}</div>
          </div>
        </div>
        <p className="o-dialog__text">{label(k('datesHint'))}</p>
        <fieldset className="o-new-invoice__lines">
          <legend className="o-field__label">{label(k('lines'))}</legend>
          <div className="o-new-invoice__line o-new-invoice__head" aria-hidden="true">
            {(['item', 'description', 'qty', 'unit', 'price', 'vat'] as const).map((c) => (
              <span key={c}>{label(k(`head.${c}`))}</span>
            ))}
            <span />
          </div>
          {lines.map((l, i) => (
            <LineRow key={l.key} line={l} n={i + 1} invoiceDate={invoiceDate} disabled={locked} onChange={(patch) => put(l.key, patch)} onRemove={lines.length > 1 ? () => setLines((ls) => ls.filter((x) => x.key !== l.key)) : null} />
          ))}
          {!locked && lines.length < MAX_LINES && (
            <button type="button" className="o-link" onClick={() => setLines((ls) => [...ls, blank()])}>
              {label(k('addLine'))}
            </button>
          )}
        </fieldset>
        {busy && (
          <p className="o-dialog__text" role="status">
            {label(k('working'))}
          </p>
        )}
        {problem && (
          <p className="o-new-invoice__refusal" role="alert">
            {label(k(`problem.${problem}`))}
          </p>
        )}
        {refusal && (
          <p className="o-new-invoice__refusal" role="alert">
            {label(k(`refusal.${refusal}`))}
          </p>
        )}
      </div>
    </Dialog>
  );
}

function LineRow({ line, n, invoiceDate, disabled, onChange, onRemove }: { line: Row; n: number; invoiceDate: string | null; disabled: boolean; onChange: (patch: Partial<Row>) => void; onRemove: (() => void) | null }) {
  const label = useLabel();
  const units = useUnitOptions();
  // VAT 2026: 7 % / 14 % only for an invoice dated before 2026 (a line keeps the rate it already has)
  const rates = vatOptionsFor(useVatOptions(), invoiceDate, { keep: line.vatRateBp });
  const name = (key: string) => `${label(k(`line.${key}`))}${SP}${n}`;
  // shown above each field on a phone only (the header row is hidden there); the field keeps its own aria-label
  const cell = (key: 'item' | 'description' | 'qty' | 'unit' | 'price' | 'vat') => (
    <span className="o-new-invoice__cell-label" aria-hidden="true">
      {label(k(`head.${key}`))}
    </span>
  );
  function pickItem(item: { value: string; label: string } | null) {
    const itemId = item?.value ?? null;
    if (itemId === line.itemId) return;
    // the old item's name as description goes (the database writes the new item's name); a typed one stays, said
    const old = line.itemId ? (line.itemName ?? null) : null;
    const next = line.itemId ? descriptionAfterItemChange(line.description, old) : { description: line.description, kept: false };
    onChange({ itemId, itemName: item?.label ?? null, unitId: null, description: next.description, descriptionKept: next.kept });
  }
  return (
    <div className="o-new-invoice__line">
      <label className="o-new-invoice__cell">
        {cell('item')}
        {disabled ? (
          <input className="o-field__input" aria-label={name('item')} value={line.itemName ?? ''} disabled readOnly />
        ) : (
          <Many2One id={`${line.key}-item`} label={name('item')} placeholder={label(k('noItem'))} value={line.itemId ? { value: line.itemId, label: line.itemName ?? '' } : null} onChange={pickItem} source={ITEMS} />
        )}
      </label>
      <label className="o-new-invoice__cell">
        {cell('description')}
        <input className="o-field__input" aria-label={name('description')} value={line.description} maxLength={300} disabled={disabled} onChange={(e) => onChange({ description: e.target.value, descriptionKept: false })} />
      </label>
      <label className="o-new-invoice__cell">
        {cell('qty')}
        <input className="o-field__input o-new-invoice__num" inputMode="decimal" aria-label={name('qty')} value={line.qty} disabled={disabled} onChange={(e) => onChange({ qty: e.target.value })} />
      </label>
      <label className="o-new-invoice__cell">
        {cell('unit')}
        <select className="o-field__input" aria-label={name('unit')} value={line.unitId ?? ''} disabled={disabled} onChange={(e) => onChange({ unitId: e.target.value || null })}>
          <option value="">{label(k('defaultUnit'))}</option>
          {units.map((u) => (
            <option key={u.value} value={u.value}>
              {u.label}
            </option>
          ))}
        </select>
      </label>
      <label className="o-new-invoice__cell">
        {cell('price')}
        <input className="o-field__input o-new-invoice__num" inputMode="decimal" aria-label={name('price')} value={line.price} disabled={disabled} onChange={(e) => onChange({ price: e.target.value })} />
      </label>
      <label className="o-new-invoice__cell">
        {cell('vat')}
        <select className="o-field__input" aria-label={name('vat')} value={line.vatRateBp ?? ''} disabled={disabled} onChange={(e) => onChange({ vatRateBp: e.target.value || null })}>
          <option value="" />
          {rates.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
      </label>
      {onRemove && !disabled ? (
        <button type="button" className="o-link" aria-label={name('remove')} onClick={onRemove}>
          {label(k('remove'))}
        </button>
      ) : (
        <span />
      )}
      {line.descriptionKept && (
        <p className="o-new-invoice__note" role="note">
          {label(k('descriptionKept'))}
        </p>
      )}
    </div>
  );
}
