// W3-D (GA-07): Per-store stock breakdown (product sheet tab + Stock list expandable row) and
// delivery source-store filtering/availability helpers. Respects costs.view and stock_value.view:
// values / unit costs are never shown without permission and never faked as 0 when null.
import { locationLabel } from './location-label';
import { locationsList, stockByLocation, type OpOutput } from '@erp/contract';
import { useMemo } from 'react';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { useLabel, usePermissions } from '../../shell/context';
import type { Option } from '../../views/form/types';
import { qtyInput } from '../../views/form/parse';
import { formatQty } from '../../views/list/widgets';
import { ErrorState, Loading } from '../../views/states/states';
import type { LabelKey } from '../registry';
import type { Product } from '../ventes/produits.form';
import { unitLabel } from '../../i18n/seed-label';
import './stock-by-store.css';

export type LocationRow = OpOutput<typeof locationsList>[number];
export type StockByLocationRow = OpOutput<typeof stockByLocation>[number];

const k = (s: string) => `inventaire:stock.perStore.${s}` as LabelKey;
const NO_ID = '00000000-0000-4000-8000-000000000000';
const SP = ' ';

/**
 * Stores offered as source of a delivery note (create dialog and draft BL):
 * active non-damaged stores holding at least one of the BL's items, plus the active default warehouse
 * and (on a draft) the current store. If no store holds any stock yet (or stock data is absent),
 * falls back to all active non-damaged stores so a draft can still be prepared. Default store first.
 */
export function deliveryStoreOptions(
  locations: readonly Pick<LocationRow, 'id' | 'name' | 'kind' | 'isDefault' | 'active'>[],
  byLocation: readonly Pick<StockByLocationRow, 'itemId' | 'locationId' | 'qtyBase'>[],
  itemIds: readonly string[],
  currentId: string | null = null,
): { options: Option[]; defaultId: string | null; hasHolders: boolean } {
  const usable = locations.filter((l) => (l.active && l.kind !== 'damaged') || (currentId !== null && l.id === currentId));
  const defaultId = usable.find((l) => l.isDefault && l.active && l.kind !== 'damaged')?.id ?? null;
  const wanted = new Set(itemIds);
  const heldByLoc = new Map<string, Set<string>>();
  for (const row of byLocation) {
    if (!wanted.has(row.itemId) || !(Number(row.qtyBase) > 0)) continue;
    let set = heldByLoc.get(row.locationId);
    if (!set) heldByLoc.set(row.locationId, (set = new Set()));
    set.add(row.itemId);
  }
  const holders = usable.filter((l) => (heldByLoc.get(l.id)?.size ?? 0) > 0);
  const hasHolders = holders.length > 0;
  const kept = hasHolders
    ? usable.filter((l) => (heldByLoc.get(l.id)?.size ?? 0) > 0 || l.id === defaultId || (currentId !== null && l.id === currentId))
    : usable;
  const sorted = [...kept].sort((a, b) => {
    if (a.id === defaultId && b.id !== defaultId) return -1;
    if (b.id === defaultId && a.id !== defaultId) return 1;
    const ca = heldByLoc.get(a.id)?.size ?? 0;
    const cb = heldByLoc.get(b.id)?.size ?? 0;
    if (cb !== ca) return cb - ca;
    return a.name.localeCompare(b.name, 'fr');
  });
  return { options: sorted.map((l) => ({ value: l.id, label: locationLabel(l.name, l.isDefault) })), defaultId, hasHolders };
}

/**
 * Plain-language availability summary for the chosen source store of a delivery note.
 * An undefined result is still loading or unavailable. A completed empty result means zero stock.
 */
export function deliveryStoreAvailability(
  byLocation: readonly Pick<StockByLocationRow, 'itemId' | 'locationId' | 'qtyBase'>[] | undefined,
  locationId: string | null,
  lines: readonly { itemId: string; qtyBase: number }[],
): { covered: boolean; shortCount: number } | null {
  if (!locationId || lines.length === 0 || !byLocation) return null;
  const stockAt = new Map<string, number>();
  for (const r of byLocation) {
    if (r.locationId === locationId) stockAt.set(r.itemId, (stockAt.get(r.itemId) ?? 0) + Number(r.qtyBase));
  }
  const neededByItem = new Map<string, number>();
  for (const l of lines) {
    neededByItem.set(l.itemId, (neededByItem.get(l.itemId) ?? 0) + l.qtyBase);
  }
  let shortCount = 0;
  for (const [itemId, need] of neededByItem) {
    if ((stockAt.get(itemId) ?? 0) + 1e-9 < need) shortCount += 1;
  }
  return { covered: shortCount === 0, shortCount };
}

/** Hook for delivery source store choices and availability hint (create dialog and draft BL). */
export function useDeliveryStores(
  itemIds: readonly string[],
  currentId: string | null = null,
): { options: Option[]; defaultId: string | null; byLocation: StockByLocationRow[] | undefined; loading: boolean } {
  const uniqueIds = useMemo(() => [...new Set(itemIds.filter(Boolean))], [itemIds]);
  const locs = useOp(locationsList, {});
  const stock = useOp(stockByLocation, { itemIds: uniqueIds.length > 0 ? uniqueIds : [NO_ID] }, { enabled: uniqueIds.length > 0 });
  const rows = uniqueIds.length > 0 ? (stock.data ?? []) : [];
  const plan = deliveryStoreOptions(locs.data ?? [], rows, uniqueIds, currentId);
  return { options: plan.options, defaultId: plan.defaultId, byLocation: stock.isSuccess ? rows : undefined, loading: locs.isPending };
}

/** Shared per-store stock breakdown table: quantities for all, unit cost & value gated by permissions. */
export function StockByStoreTable({ itemId, unitCode }: { itemId: string; unitCode: string }) {
  const label = useLabel();
  const granted = usePermissions();
  const q = useOp(stockByLocation, { itemIds: [itemId] });
  const showValue = granted.has('stock_value.view');
  const showUnitCost = showValue && granted.has('costs.view');

  if (q.isPending) return <Loading rows={2} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const rows = q.data ?? [];
  if (rows.length === 0) {
    return <p className="o-store-stock__empty">{label(k('empty'))}</p>;
  }

  return (
    <div className="o-store-stock">
      <table className="o-store-stock__table" aria-label={label(k('tableLabel'))}>
        <thead>
          <tr>
            <th>{label(k('store'))}</th>
            <th>{label(k('kind'))}</th>
            <th data-num="true">{label(k('qty'))}</th>
            {showUnitCost && <th data-num="true">{label(k('unitCost'))}</th>}
            {showValue && <th data-num="true">{label(k('value'))}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.locationId} data-damaged={r.locationKind === 'damaged' || undefined}>
              <td className="o-store-stock__name">{locationLabel(r.locationName)}</td>
              <td>{label(`inventaire:locationKind.${r.locationKind}` as LabelKey)}</td>
              <td data-num="true">
                <bdi dir="ltr">
                  {formatQty(r.qtyBase)}
                  {SP}
                  {unitLabel(unitCode, r.qtyBase)}
                </bdi>
              </td>
              {showUnitCost && <td data-num="true">{r.unitCostCentimes !== null ? <Money centimes={r.unitCostCentimes} /> : label(k('none'))}</td>}
              {showValue && <td data-num="true">{r.valueCentimes !== null ? <Money centimes={r.valueCentimes} /> : label(k('none'))}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Product sheet tab panel ("Stock par dépôt"). */
export function ProductStockByStorePanel({ rec }: { rec: Product }) {
  return <StockByStoreTable itemId={rec.id} unitCode={rec.unitCode} />;
}

/** Stock list expandable row detail. */
export function StockRowExpand({ row }: { row: { id: string; unitCode: string } }) {
  return <StockByStoreTable itemId={row.id} unitCode={row.unitCode} />;
}

/** Compact availability text for a chosen store on a delivery note or dialog. */
export function deliveryStoreHintText(
  byLocation: readonly Pick<StockByLocationRow, 'itemId' | 'locationId' | 'qtyBase'>[] | undefined,
  locationId: string | null,
  lines: readonly { itemId: string; qtyBase: number }[],
): string | null {
  const status = deliveryStoreAvailability(byLocation, locationId, lines);
  if (!status) return null;
  if (status.covered) return i18n.t('deliveries.storeAvailable', { ns: 'inventaire' });
  return i18n.t('deliveries.storeShort', { ns: 'inventaire', count: status.shortCount });
}

/** Formats a store option hint showing quantity held for a single-item check. */
export function storeQtySummary(rows: readonly Pick<StockByLocationRow, 'locationName' | 'qtyBase'>[], unitCode: string): string {
  return rows.map((r) => `${locationLabel(r.locationName)}: ${qtyInput(r.qtyBase)} ${unitLabel(unitCode, r.qtyBase)}`).join(' · ');
}
