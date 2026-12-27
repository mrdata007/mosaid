// FW2 (UX audit 2026-12-01, MOS-UX-015): "Stock insuffisant" on Valider names the lines the store cannot cover, with what
// is asked and what that store holds (stock.by_location, read after the refusal), and the way out (another store, a
// stock count). The server's refusal (insufficient_stock, nothing written) stays the only rule: this list only explains
// it. As the store hint of the draft note (stock-by-store.tsx), quantities are compared in the item's base unit.
import { locationsList, stockByLocation, unitsList } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { qtyInput } from '../../views/form/parse';
import { unitLabel } from '../../i18n/seed-label';
import { locationLabel } from './location-label';

const NO_ID = '00000000-0000-4000-8000-000000000000';

export interface NoteLine {
  itemId: string;
  description: string;
  unitId: string;
  qty: string;
  qtyBase?: string | null;
  baseUnitId?: string | null;
  /** 1604: a service needs no stock: never named as missing. */
  isService?: boolean | undefined;
}

/** The note's items whose total asked is above what the store holds (in the same order as the lines). Pure. */
export function shortLines(
  lines: readonly NoteLine[],
  byLocation: readonly { itemId: string; locationId: string; qtyBase: string | number }[],
  locationId: string,
): { line: NoteLine; asked: number; available: number }[] {
  const held = new Map<string, number>();
  for (const r of byLocation) if (r.locationId === locationId) held.set(r.itemId, (held.get(r.itemId) ?? 0) + Number(r.qtyBase));
  const goods = lines.filter((l) => !l.isService);
  const asked = new Map<string, number>();
  for (const l of goods) asked.set(l.itemId, (asked.get(l.itemId) ?? 0) + Number(l.qtyBase ?? l.qty));
  const seen = new Set<string>();
  const out: { line: NoteLine; asked: number; available: number }[] = [];
  for (const l of goods) {
    if (seen.has(l.itemId)) continue;
    seen.add(l.itemId);
    const need = asked.get(l.itemId) ?? 0;
    const have = held.get(l.itemId) ?? 0;
    if (have + 1e-9 < need) out.push({ line: l, asked: need, available: Math.max(0, have) });
  }
  return out;
}

/** ErrorDialog.detail of Valider refused with insufficient_stock: which product, how many asked, how many in that store. */
export function ShortStockDetail({ rec }: { rec: { locationId: string; lines: readonly NoteLine[] } }) {
  const { t } = useTranslation('inventaire');
  const ids = [...new Set(rec.lines.map((l) => l.itemId))];
  const stock = useOp(stockByLocation, { itemIds: ids.length > 0 ? ids : [NO_ID] }, { enabled: ids.length > 0 });
  const stores = useOp(locationsList, {});
  const units = useOp(unitsList, {});
  if (stock.isPending) return <p className="o-dialog__text" role="status">{t('shortStock.loading')}</p>;
  if (stock.isError) return <p className="o-dialog__text">{t('shortStock.failed')}</p>;
  const store = locationLabel(stores.data?.find((l) => l.id === rec.locationId)?.name) ?? t('shortStock.thisStore');
  const unit = (id: string) => unitLabel(units.data?.find((u) => u.id === id)?.code ?? '');
  const short = shortLines(rec.lines, stock.data ?? [], rec.locationId);
  if (short.length === 0) return <p className="o-dialog__text">{t('shortStock.none', { store })}</p>;
  return (
    <ul className="o-dialog__text o-short-stock" data-testid="short-stock">
      {short.map((s) => (
        <li key={s.line.itemId}>
          {t('shortStock.line', { item: s.line.description, asked: qtyInput(String(s.asked)), unit: unit(s.line.baseUnitId ?? s.line.unitId), available: qtyInput(String(s.available)), store })}
        </li>
      ))}
    </ul>
  );
}
