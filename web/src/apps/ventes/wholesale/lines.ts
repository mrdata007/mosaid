// Wholesale line hooks for the quote / order lines (GW1 + GW2): the unit picker limited to the item's units
// (I-99), the packaging cells (I-103 / I-104), the scan on the product cell (items.find_by_code), the
// orange mark under the proposal and the over-limit sentence. Used by devis.form.ts / commandes.form.ts.
import { itemsFindByCode, itemsPackaging, pricesForLine } from '@erp/contract';
import { useApiClient, useOp } from '../../../api/query';
import { ApiFailure } from '../../../api/errors';
import type { ApiClient } from '../../../api/client';
import { i18n } from '../../../i18n';
import { formatMoney } from '../../../i18n/format';
import { usePermissions } from '../../../shell/context';
import type { Option } from '../../../views/form/types';
import { isBarcode, packagingCells, unitOptionsFor, type ItemPackaging } from './packaging';
import { NO_LIMIT_BP, percentText, underProposal, type PricedLine } from './pricing';

const NO_ID = '00000000-0000-4000-8000-000000000000';

/** The item's weight, packagings and barcodes (every member; cached per item). */
export function useItemPackaging(itemId: string | null): ItemPackaging | null | undefined {
  const q = useOp(itemsPackaging, { itemId: itemId ?? NO_ID }, { enabled: itemId !== null });
  return itemId === null ? null : q.data;
}

/**
 * I-99 / I-101: a line with an item offers only its units (base + packagings marked for this use); a line
 * without one keeps the shared list (undefined = the column's useOptions).
 */
export function lineUnitsFor(use: 'sale' | 'purchase') {
  return function useLineUnits(line: { item: Option | null; unitId: string | null }): Option[] | undefined {
    const pack = useItemPackaging(line.item?.value ?? null);
    return pack ? unitOptionsFor(pack, use, line.unitId) : undefined;
  };
}

/** I-104: Qté de conditionnements / Conditionnement of a line, from its unit and quantity (G-4). */
export function packagingCellOf(which: 'qty' | 'name') {
  return function usePackagingText(line: { item: Option | null; unitId: string | null; qty: string }): string {
    const pack = useItemPackaging(line.item?.value ?? null);
    return packagingCells(pack, line.unitId, line.qty)[which];
  };
}

/** The scan of a product cell: a typed code + Enter -> the item and its unit; unknown -> "introuvable". */
export async function findByCode(client: ApiClient, text: string): Promise<{ item: Option; unitId: string } | string> {
  const code = text.trim();
  if (!isBarcode(code)) return i18n.t('wholesale.scan.notFound', { ns: 'ventes', code });
  try {
    const hit = await client.callOp(itemsFindByCode, { code });
    return { item: { value: hit.itemId, label: hit.itemName }, unitId: hit.unitId };
  } catch (e) {
    if (e instanceof ApiFailure && e.status === 404) return i18n.t('wholesale.scan.notFound', { ns: 'ventes', code });
    return i18n.t('wholesale.scan.failed', { ns: 'ventes' });
  }
}

/** LineColumn.useEnterText of a product cell: the line gets the item and the code's unit, priced again. */
export function scanInto<L extends { item: Option | null; unitId: string | null }>(fill: (line: L, hit: { item: Option; unitId: string }) => L) {
  return function useScan() {
    const client = useApiClient();
    return async (line: L, text: string): Promise<L | string> => {
      const hit = await findByCode(client, text);
      return typeof hit === 'string' ? hit : fill(line, hit);
    };
  };
}

/** The orange mark's sentence (M-): under the proposed net, or the list's price skipped (VAT mode). */
export function useUnderMark(line: PricedLine): string | null {
  const why = underProposal(line);
  if (why === 'vatSkipped') return i18n.t('wholesale.mark.vatSkipped', { ns: 'ventes' });
  if (why === 'under') return i18n.t('wholesale.mark.under', { ns: 'ventes', price: formatMoney(line.proposal!.netCentimes!) });
  return null;
}

/** The person may read prices (sale_prices.view): without it no proposal is asked and no Rem.% drawn. */
export function useCanSeePrices(): boolean {
  return usePermissions().has('sale_prices.view');
}

// ---- over the limit (discount_over_limit) -----------------------------------------------------------

/** discount_over_limit with the person's maximum when it could be read (prices.for_line). */
export class OverLimitFailure extends ApiFailure {
  constructor(readonly maxDiscountBp: number | null) {
    super(400, 'discount_over_limit');
  }
}

/** On discount_over_limit: ask the person's maximum once (one prices.for_line on the first item line). */
export async function overLimit(client: ApiClient, e: unknown, customerId: string | null, lines: readonly { itemId?: string; unitId?: string; qty: number }[], pricesIncludeVat?: boolean): Promise<unknown> {
  if (!(e instanceof ApiFailure) || e.code !== 'discount_over_limit') return e;
  const first = lines.find((l) => l.itemId && l.qty > 0);
  if (!first?.itemId) return new OverLimitFailure(null);
  try {
    const r = await client.callOp(pricesForLine, { customerId, date: null, pricesIncludeVat, lines: [{ itemId: first.itemId, unitId: first.unitId ?? null, qty: first.qty }] });
    return new OverLimitFailure(r.maxDiscountBp);
  } catch {
    return new OverLimitFailure(null);
  }
}

/** The French sentence of an over-limit refusal (FormDef.saveErrorText). */
export function overLimitText(e: unknown): string | null {
  if (!(e instanceof ApiFailure) || e.code !== 'discount_over_limit') return null;
  const max = e instanceof OverLimitFailure ? e.maxDiscountBp : null;
  return max === null || max >= NO_LIMIT_BP
    ? i18n.t('wholesale.overLimit.plain', { ns: 'ventes' })
    : i18n.t('wholesale.overLimit.withMax', { ns: 'ventes', max: percentText(max) });
}
