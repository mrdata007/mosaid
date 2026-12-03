// A scanned code -> the item (items.find_by_code, migration 0088: the item and the unit the code names, a packaging
// code gives its factor) + the item's units (items.packaging) so a screen can add 1 piece or 1 carton = 12 pieces.
// Unknown code / archived item -> 'unknown'; a text that cannot be an item code (a QR with spaces) -> 'notACode'.
import { Barcode, itemsFindByCode, itemsPackaging, itemsSave } from '@erp/contract';
import type { ApiClient } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { qtyInput } from '../form/parse';

export interface ScanHit {
  code: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  /** The unit the code names (the base unit for a code without a packaging). */
  unitId: string;
  unitCode: string;
  /** Base units in one scan of this code (1 for the base unit, 12 for a carton of 12). */
  factor: number;
  baseUnitId: string;
  baseUnitCode: string;
  /** Base units per unit, for every unit of the item (the base unit = 1). */
  factors: Readonly<Record<string, number>>;
}

export type ScanLookup = { kind: 'hit'; hit: ScanHit } | { kind: 'unknown'; code: string } | { kind: 'notACode'; code: string } | { kind: 'failed'; code: string };

export const isItemCode = (code: string) => Barcode.safeParse(code).success;

export async function lookupCode(client: ApiClient, raw: string): Promise<ScanLookup> {
  const code = raw.trim();
  if (!isItemCode(code)) return { kind: 'notACode', code };
  try {
    const found = await client.callOp(itemsFindByCode, { code });
    const pack = await client.callOp(itemsPackaging, { itemId: found.itemId }).catch(() => null);
    const factor = Number(found.factorToBase) > 0 ? Number(found.factorToBase) : 1;
    const baseUnitId = pack?.baseUnitId ?? (factor === 1 ? found.unitId : '');
    const factors: Record<string, number> = {};
    if (baseUnitId) factors[baseUnitId] = 1;
    for (const p of pack?.packagings ?? []) factors[p.unitId] = Number(p.factorToBase);
    factors[found.unitId] = factor;
    return {
      kind: 'hit',
      hit: {
        code,
        itemId: found.itemId,
        itemCode: found.itemCode,
        itemName: found.itemName,
        unitId: found.unitId,
        unitCode: found.unitCode,
        factor,
        baseUnitId,
        baseUnitCode: pack?.baseUnitCode ?? (factor === 1 ? found.unitCode : ''),
        factors,
      },
    };
  } catch (e) {
    if (e instanceof ApiFailure && (e.status === 404 || e.code === 'not_found')) return { kind: 'unknown', code };
    return { kind: 'failed', code };
  }
}

/**
 * "Associer à un article" (catalog.edit): the code is added to the item's codes through items.save (the item's
 * WHOLE list is sent, as the product form does: its codes now + this one on the base unit). The server's rules
 * stay: a code another item has -> code_taken.
 */
export async function linkCode(client: ApiClient, itemId: string, code: string): Promise<void> {
  const pack = await client.callOp(itemsPackaging, { itemId });
  if (!pack) throw new ApiFailure(404, 'not_found');
  const now = pack.barcodes.map((b) => ({ code: b.code, unitId: b.unitId }));
  if (now.some((b) => b.code === code)) return;
  await client.callOp(itemsSave, { id: itemId, barcodes: [...now, { code, unitId: null }] });
}

/** A quantity as people read it: "12", "1,5" (3 decimals at most, comma in French and Arabic screens alike). */
export function qtyText(n: number): string {
  return qtyInput(milli(n).toFixed(3));
}

/** n rounded to the thousandth (the database's quantities). */
export const milli = (n: number) => Math.round(n * 1000) / 1000;
