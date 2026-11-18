// Small pure helpers of the Produits screens (catalogue V-10 / V-11 / V-12): the photo address of an item
// (the unit cost now comes from the server: stock.items / items.get unitCostCentimes).
import { apiBase } from '../../api/transport';

const FILE_PATH = /^file:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** "file:<uuid>" -> the API address of that photo; a placeholder (Odoo import, web) -> null (drawn placeholder). */
export function photoUrl(path: string | null | undefined): string | null {
  const m = path ? FILE_PATH.exec(path) : null;
  return m ? `${apiBase()}/v1/files/${m[1]!.toLowerCase()}` : null;
}
