// "Créer une livraison" on an open order (audit N1, REVIEW STOP: stock): one line per item still to deliver with the
// quantity to send (pre-filled with what is left, never more), then deliveries.create makes a DRAFT delivery note
// and opens it. Stock moves only when the note is validated (Inventaire, PIN). The event id is made when the dialog
// opens; the first click fixes the request, so "Réessayer" after a lost answer sends the same one and the database
// answers the same note (no double note). See livraison.logic.ts.
// FIN-03 (Atelier Bois 2026-11-26): the store the goods leave from (deliveries.create locationId; default warehouse
// first, never the scrap place nor an inactive one); the default store sends null (the database's default).
import { deliveriesCreate, type ordersGet, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useApiClient } from '../../api/query';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { qtyInput } from '../../views/form/parse';
import { useToast } from '../../views/states/states';
import { useOpenable } from '../links';
import type { LabelKey } from '../registry';
import { useUnitOptions } from './devis.form';
import { deliveryStoreHintText, useDeliveryStores } from '../inventaire/stock-by-store';
import { DELIVERY_PATH } from './links';
import { deliverableLines, planDelivery, refusalOf, type DeliverableLine, type DeliveryInput, type DeliveryRefusal } from './livraison.logic';
import './factures.css';

type Order = NonNullable<OpOutput<typeof ordersGet>>;
const SP = ' ';
const k = (s: string) => `ventes:deliveryDialog.${s}` as LabelKey;

export function CreateDeliveryDialog({ rec, onClose }: { rec: Order; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const openable = useOpenable();
  const lines = deliverableLines(rec);
  // made when the dialog opens (renewed only after a refusal certain to have written nothing); the body is fixed by the first click
  const [eventId, setEventId] = useState(() => crypto.randomUUID());
  const sent = useRef<DeliveryInput | null>(null);
  const sending = useRef(false);
  const [typed, setTyped] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.orderLineId, qtyInput(String(l.remaining))])));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<'nothing' | 'invalid' | 'too_much' | DeliveryRefusal | null>(null);
  const [canRetry, setCanRetry] = useState(false);
  // the request is fixed from the first click on (a retry sends the same one): the quantities stop being editable
  const [fixed, setFixed] = useState(false);
  const draft = rec.deliveries.find((d) => d.status === 'draft');
  const stores = useDeliveryStores(lines.map((l) => l.itemId));
  const [store, setStore] = useState<string | null>(null);
  const storeId = useId();
  const chosenStore = store ?? stores.defaultId;
  const storeHint = deliveryStoreHintText(
    stores.byLocation,
    chosenStore,
    lines.map((l) => ({ itemId: l.itemId, qtyBase: Number(typed[l.orderLineId]?.replace(',', '.') || 0) || l.remaining })),
  );

  async function create() {
    if (sending.current) return;
    let input = sent.current;
    if (!input) {
      const plan = planDelivery(rec, typed);
      if ('error' in plan) return setProblem(plan.error);
      input = { ...plan.input, locationId: store !== null && store !== stores.defaultId ? store : null };
    }
    sending.current = true;
    setBusy(true);
    setProblem(null);
    sent.current = input;
    setFixed(true);
    try {
      const { id } = await client.callOp(deliveriesCreate, { clientEventId: eventId, ...input });
      await queryClient.invalidateQueries();
      const path = openable(`${DELIVERY_PATH}/${encodeURIComponent(id)}`);
      onClose();
      toast.success(label(k('made')));
      if (path) navigate(path, { state: { from: `${location.pathname}${location.search}` } });
    } catch (e) {
      const r = refusalOf(e);
      setProblem(r.refusal);
      setCanRetry(r.retry);
      // a refusal certain to have written nothing: the request may be changed and sent again with a new id
      if (!r.retry) {
        sent.current = null;
        setEventId(crypto.randomUUID());
        setFixed(false);
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={label(k('title'))}
      onClose={onClose}
      centered
      buttons={[
        { label: label(k(canRetry ? 'retry' : 'create')), primary: true, disabled: busy || lines.length === 0, onClick: () => void create() },
        { label: label(k('cancel')), onClick: onClose },
      ]}
    >
      <p className="o-dialog__text">{label(k('intro'))}</p>
      {draft && (
        <p className="o-dialog__text" role="note">
          {label(k('draftExists'))}
        </p>
      )}
      {lines.length > 0 && stores.options.length > 1 && (
        <div className="o-field">
          <label className="o-field__label" htmlFor={storeId}>
            {label(k('from'))}
          </label>
          <div className="o-field__value">
            <select id={storeId} className="o-field__input" value={store ?? stores.defaultId ?? ''} disabled={busy || fixed} onChange={(e) => setStore(e.target.value || null)}>
              {stores.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            {storeHint && <div className="o-field__hint">{storeHint}</div>}
          </div>
        </div>
      )}
      <ul className="o-delivery-lines">
        {lines.map((l) => (
          <LineRow
            key={l.orderLineId}
            line={l}
            value={typed[l.orderLineId] ?? ''}
            disabled={busy || fixed}
            onChange={(v) => setTyped((t) => ({ ...t, [l.orderLineId]: v }))}
            label={label(k('qty'))}
            leftLabel={label(k('left'))}
          />
        ))}
      </ul>
      {busy && (
        <p className="o-dialog__text" role="status">
          {label(k('working'))}
        </p>
      )}
      {problem && (
        <p className="o-dialog__text" role="alert">
          {label(k(`refusal.${problem}`))}
        </p>
      )}
    </Dialog>
  );
}

function LineRow({ line, value, disabled, onChange, label, leftLabel }: { line: DeliverableLine; value: string; disabled: boolean; onChange: (v: string) => void; label: string; leftLabel: string }) {
  const unit = useUnitOptions().find((u) => u.value === line.unitId)?.label ?? '';
  return (
    <li className="o-delivery-lines__row">
      <span className="o-delivery-lines__name">{line.description}</span>
      <span className="o-delivery-lines__left">
        {leftLabel}
        {SP}
        {qtyInput(String(line.remaining))}
        {SP}
        {unit}
      </span>
      <input
        className="o-field__input o-delivery-lines__qty"
        inputMode="decimal"
        aria-label={`${label} ${line.description}`}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    </li>
  );
}
