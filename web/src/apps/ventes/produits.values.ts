// Small pure helpers of the Produits screens (catalogue V-10 / V-11 / V-12): the photo address of an item
// and the unit cost shown in the "Coût" column. Nothing here is an official figure: the cost is the
// database's CMUP total (item_costs, sent only with stock_value.view) divided by the quantity it covers, for
// display; the column itself is drawn only with costs.view (plan Block 2 V6). A server field would be better
// (STATUS: missing op `stock.items` unitCostCentimes).
import { apiBase } from '../../api/transport';

const FILE_PATH = /^file:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** "file:<uuid>" -> the API address of that photo; a placeholder (Odoo import, web) -> null (drawn placeholder). */
export function photoUrl(path: string | null | undefined): string | null {
  const m = path ? FILE_PATH.exec(path) : null;
  return m ? `${apiBase()}/v1/files/${m[1]!.toLowerCase()}` : null;
}

/**
 * Unit cost in centimes = stock value / quantity in stock, rounded to the centime. null when the caller may not
 * see the value (the server sends null) or when nothing is in stock (no CMUP to show, never an invented 0).
 */
export function unitCostCentimes(valueCentimes: number | null, qtyBase: string): number | null {
  if (valueCentimes === null) return null;
  const qty = Number(qtyBase);
  if (!Number.isFinite(qty) || qty <= 0) return null;
  return Math.round(valueCentimes / qty);
}
