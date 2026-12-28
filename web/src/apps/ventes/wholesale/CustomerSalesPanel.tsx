// GW3 — customer form, tab Ventes & Achats (V-07 / K-10): VENTES block with Vendeur (customers.set_salesperson,
// sales.manage; members.pick), Zone + Note de visite (customers.set_visit, partners.edit; delivery_zones.list),
// read-only for everyone else; then the GW2 price list + customer prices (sale_prices.view). The values come
// from customers.get (0166 fields).
import { customersSetSalesperson, customersSetVisit, deliveryZonesList, membersPick } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApiClient, useOp } from '../../../api/query';
import { useLabel, usePermissions } from '../../../shell/context';
import { useToast } from '../../../views/states/states';
import type { LabelKey } from '../../registry';
import { CustomerPricesPanel } from './CustomerPricesPanel';
import { wholesaleError } from './errors';
import './wholesale.css';

const k = (s: string) => `ventes:reps.customer.${s}` as LabelKey;

export interface CustomerRepFields {
  id: string;
  salespersonUserId?: string | null | undefined;
  salespersonName?: string | null | undefined;
  zoneId?: string | null | undefined;
  zoneName?: string | null | undefined;
  visitNote?: string | null | undefined;
}

/** customers.set_visit input from the typed note: '' = none. */
export function visitInput(customerId: string, zoneId: string | null, note: string) {
  return { customerId, zoneId, visitNote: note.trim() === '' ? null : note.trim() };
}

function RepBlock({ rec }: { rec: CustomerRepFields }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const granted = usePermissions();
  const canRep = granted.has('sales.manage');
  const canVisit = granted.has('partners.edit');
  const people = useOp(membersPick, { q: null }, { enabled: canRep });
  const zones = useOp(deliveryZonesList, {});
  const [note, setNote] = useState(rec.visitNote ?? '');
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function write(run: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await run();
      await queryClient.invalidateQueries();
      toast.success(label('views:form.saved' as LabelKey));
    } catch (e) {
      setError(wholesaleError(e));
    } finally {
      setBusy(false);
    }
  }

  const zoneId = rec.zoneId ?? null;
  const liveZones = (zones.data ?? []).filter((z) => z.active || z.id === zoneId);
  // the current rep stays offered even when members.pick (20 at most) leaves him out
  const reps = people.data ?? [];
  const repOptions = rec.salespersonUserId && !reps.some((p) => p.userId === rec.salespersonUserId) ? [{ userId: rec.salespersonUserId, displayName: rec.salespersonName ?? '' }, ...reps] : reps;

  return (
    <>
      <div className="o-wholesale-section">{label(k('section'))}</div>
      <div className="o-wholesale-form">
        <label className="o-field__label" htmlFor="customer-salesperson">
          {label(k('salesperson'))}
        </label>
        {canRep ? (
          <select
            id="customer-salesperson"
            className="o-field__input"
            value={rec.salespersonUserId ?? ''}
            disabled={busy || people.isPending}
            onChange={(e) => void write(() => client.callOp(customersSetSalesperson, { customerId: rec.id, userId: e.target.value || null }))}
          >
            <option value="">{label(k('nobody'))}</option>
            {repOptions.map((p) => (
              <option key={p.userId} value={p.userId}>
                {p.displayName}
              </option>
            ))}
          </select>
        ) : (
          <span id="customer-salesperson">{rec.salespersonName ?? label(k('nobody'))}</span>
        )}
        <label className="o-field__label" htmlFor="customer-zone">
          {label(k('zone'))}
        </label>
        {canVisit ? (
          <select id="customer-zone" className="o-field__input" value={zoneId ?? ''} disabled={busy} onChange={(e) => void write(() => client.callOp(customersSetVisit, visitInput(rec.id, e.target.value || null, note)))}>
            <option value="">{label(k('noZone'))}</option>
            {liveZones.map((z) => (
              <option key={z.id} value={z.id}>
                {z.name}
              </option>
            ))}
          </select>
        ) : (
          <span id="customer-zone">{rec.zoneName ?? label(k('noZone'))}</span>
        )}
        <label className="o-field__label" htmlFor="customer-visit">
          {label(k('visitNote'))}
        </label>
        {canVisit ? (
          <span className="o-wholesale-actions" style={{ marginTop: 0 }}>
            <textarea id="customer-visit" className="o-field__input" rows={2} maxLength={500} value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} />
            {note.trim() !== (rec.visitNote ?? '') && (
              <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => void write(() => client.callOp(customersSetVisit, visitInput(rec.id, zoneId, note)))}>
                {label(k('save'))}
              </button>
            )}
          </span>
        ) : (
          <span id="customer-visit">{rec.visitNote ?? ''}</span>
        )}
      </div>
      {error && (
        <p className="o-field__error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** The tab's panel: the rep block for every reader of the customer, the prices with sale_prices.view. */
export function CustomerSalesPanel({ rec }: { rec: CustomerRepFields }) {
  const seesPrices = usePermissions().has('sale_prices.view');
  return (
    <div className="o-wholesale-customer">
      <RepBlock key={`${rec.zoneId ?? ''}|${rec.visitNote ?? ''}`} rec={rec} />
      {seesPrices && <CustomerPricesPanel rec={rec} />}
    </div>
  );
}
