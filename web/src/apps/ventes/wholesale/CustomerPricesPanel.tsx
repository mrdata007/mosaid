// GW2 — customer form, tab "Ventes & Achats" (V-45): the customer's "Liste de prix" (none = the company's
// default list) and the M- table "Prix du client" (customer_prices.*): Produit · Unité · Prix · Valable
// jusqu'au. Read with sale_prices.view; written with pricelists.manage (admin + owner). A price stored in
// the other VAT mode for an item without a sale VAT rate comes back null: "TVA de vente manquante".
import { customerPricesDelete, customerPricesList, customerPricesSave, customersSetPriceList, priceListsList } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { refreshAfterWrite, useApiClient, useOp, type RefreshScope } from '../../../api/query';
import { formatMoney } from '../../../i18n/format';
import { useLabel, usePermissions } from '../../../shell/context';
import { DateInput } from '../../../views/form/DateInput';
import { Many2One } from '../../../views/form/Many2One';
import { parseMoney, dateText } from '../../../views/form/parse';
import type { Option } from '../../../views/form/types';
import { CloseIcon } from '../../../views/icons';
import { ErrorState, Loading } from '../../../views/states/states';
import type { LabelKey } from '../../registry';
import { wholesaleError } from './errors';
import { useItemPackaging } from './lines';
import { packagingName } from './packaging';
import { itemSource } from './PriceRulesPanel';
import './wholesale.css';
import { unitLabel } from '../../../i18n/seed-label';

const k = (s: string) => `ventes:wholesale.customer.${s}` as LabelKey;

/** GA-04: the customer's list or own prices changed: the customer and price reads refresh, not the whole cache. */
export const CUSTOMER_PRICES_REFRESH: RefreshScope = { only: ['customers.', 'customer_prices.', 'price_lists.', 'prices.'] };

export function CustomerPricesPanel({ rec }: { rec: { id: string } }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const canManage = usePermissions().has('pricelists.manage');
  const prices = useOp(customerPricesList, { customerId: rec.id });
  const lists = useOp(priceListsList, {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function write(run: () => Promise<unknown>): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await run();
      await refreshAfterWrite(queryClient, CUSTOMER_PRICES_REFRESH);
      return true;
    } catch (e) {
      setError(wholesaleError(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (prices.isPending) return <Loading rows={2} />;
  if (prices.isError) return <ErrorState error={prices.error} onRetry={() => void prices.refetch()} />;
  if (!prices.data) return <ErrorState error={null} />;
  const data = prices.data;
  const live = (lists.data ?? []).filter((l) => l.active || l.id === data.priceListId);
  const defaultList = (lists.data ?? []).find((l) => l.isDefault);

  return (
    <div className="o-wholesale-customer">
      <div className="o-wholesale-section">{label(k('section'))}</div>
      <div className="o-wholesale-form">
        <label className="o-field__label" htmlFor="customer-pricelist">
          {label(k('priceList'))}
        </label>
        {canManage ? (
          <select
            id="customer-pricelist"
            className="o-field__input"
            value={data.priceListId ?? ''}
            disabled={busy}
            onChange={(e) => void write(() => client.callOp(customersSetPriceList, { customerId: rec.id, priceListId: e.target.value || null }))}
          >
            <option value="">{defaultList ? `${label(k('companyDefault'))} (${defaultList.name})` : label(k('companyDefault'))}</option>
            {live.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        ) : (
          <span id="customer-pricelist">{data.priceListName ?? (defaultList ? `${label(k('companyDefault'))} (${defaultList.name})` : label(k('companyDefault')))}</span>
        )}
      </div>
      <div className="o-wholesale-section">{label(k('prices'))}</div>
      <table className="o-wholesale-table">
        <thead>
          <tr>
            <th>{label(k('columns.item'))}</th>
            <th>{label(k('columns.unit'))}</th>
            <th data-num>{label(k('columns.price'))}</th>
            <th>{label(k('columns.validTo'))}</th>
            <th aria-label={label(k('delete'))} />
          </tr>
        </thead>
        <tbody>
          {data.prices.length === 0 && (
            <tr>
              <td colSpan={5} className="o-wholesale-muted">
                {label(k('empty'))}
              </td>
            </tr>
          )}
          {data.prices.map((p) => (
            <tr key={p.id}>
              <td>{p.itemName}</td>
              <td>{unitLabel(p.unitCode)}</td>
              <td data-num className={p.priceCentimes === null ? 'o-wholesale-warning' : undefined}>
                {p.priceCentimes === null ? label(k('vatMissing')) : formatMoney(p.priceCentimes)}
              </td>
              <td>{dateText(p.validTo)}</td>
              <td>
                {canManage && (
                  <button type="button" className="o-lines__delete" aria-label={`${label(k('delete'))} ${p.itemName}`} disabled={busy} onClick={() => void write(() => client.callOp(customerPricesDelete, { id: p.id }))}>
                    <CloseIcon />
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {canManage && <NewPrice busy={busy} onSave={(input) => write(() => client.callOp(customerPricesSave, { customerId: rec.id, ...input }))} />}
      {error && (
        <p className="o-field__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function NewPrice({ busy, onSave }: { busy: boolean; onSave: (input: { itemId: string; unitId: string | null; priceCentimes: number; validTo: string | null }) => Promise<boolean> }) {
  const label = useLabel();
  const [item, setItem] = useState<Option | null>(null);
  const [unitId, setUnitId] = useState('');
  const [price, setPrice] = useState('');
  const [validTo, setValidTo] = useState<string | null>(null);
  const pack = useItemPackaging(item?.value ?? null);
  const cents = parseMoney(price);
  const ok = item !== null && cents !== null;
  return (
    <div className="o-wholesale-actions">
      <div style={{ minWidth: 220 }}>
        <Many2One id="cp-item" label={label(k('columns.item'))} value={item} placeholder={label(k('columns.item'))} onChange={(o) => (setItem(o), setUnitId(''))} source={itemSource} />
      </div>
      <select className="o-field__input" aria-label={label(k('columns.unit'))} value={unitId} disabled={!item} onChange={(e) => setUnitId(e.target.value)}>
        <option value="">{unitLabel(pack?.baseUnitCode ?? '')}</option>
        {(pack?.packagings ?? []).map((p) => (
          <option key={p.unitId} value={p.unitId}>
            {packagingName(p)}
          </option>
        ))}
      </select>
      <input className="o-field__input o-wholesale-limit-input" inputMode="decimal" aria-label={label(k('columns.price'))} placeholder={label(k('columns.price'))} value={price} aria-invalid={(price !== '' && cents === null) || undefined} onChange={(e) => setPrice(e.target.value)} />
      <div style={{ width: 130 }}>
        <DateInput id="cp-valid-to" value={validTo} invalid={false} onChange={setValidTo} />
      </div>
      <button
        type="button"
        className="o-btn o-btn--secondary"
        disabled={busy || !ok}
        onClick={() =>
          ok &&
          void onSave({ itemId: item.value, unitId: unitId || null, priceCentimes: cents, validTo }).then((done) => {
            if (!done) return;
            setItem(null);
            setPrice('');
            setValidTo(null);
          })
        }
      >
        {label(k('add'))}
      </button>
    </div>
  );
}
