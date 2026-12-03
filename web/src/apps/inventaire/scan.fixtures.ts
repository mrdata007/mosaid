// Invented barcodes for the camera scan tests (unit and e2e): items.find_by_code / items.packaging / items.save over
// one map of codes (a code linked by "Associer à un article" is found afterwards; a code on another item ->
// code_taken). Item 1 (Carreau) has a piece code and a carton-of-12 code, item 2 (Ciment) one code; item 3 (Robinet) none.
import { itemsFindByCode, itemsPackaging, itemsSave, type OpInput } from '@erp/contract';
import type { FixtureEntry } from '../../api/transport';
import { invItemId, invUnitId } from './fixtures';

export const SCAN_CARTON_UNIT = invUnitId(9);
export const SCAN_PIECE_CODE = '6111000000017';
export const SCAN_CARTON_CODE = '6111000000024';
export const SCAN_UNKNOWN_CODE = '4006381333931';
/** Item 2 (Ciment), on no delivery of the demo. */
export const SCAN_CEMENT_CODE = '6111000000031';

export function scanCodeServer() {
  const codes = new Map<string, { itemId: string; unitId: string | null }>([
    [SCAN_PIECE_CODE, { itemId: invItemId(1), unitId: null }],
    [SCAN_CARTON_CODE, { itemId: invItemId(1), unitId: SCAN_CARTON_UNIT }],
    [SCAN_CEMENT_CODE, { itemId: invItemId(2), unitId: null }],
  ]);
  const names: Record<string, [string, string]> = {
    [invItemId(1)]: ['IT-0101', 'Carreau 60x60 gris'],
    [invItemId(2)]: ['IT-0102', 'Ciment CPJ 45'],
    [invItemId(3)]: ['IT-0103', 'Robinet mitigeur'],
    [invItemId(4)]: ['IT-0104', 'Plinthe chêne'],
  };
  const pack = (itemId: string) => ({
    itemId,
    baseUnitId: invUnitId(1),
    baseUnitCode: 'Unité',
    weightGrams: null,
    packagings: itemId === invItemId(1) ? [{ unitId: SCAN_CARTON_UNIT, unitCode: 'Carton', factorToBase: '12.000000', label: 'Carton de 12', forSale: true, forPurchase: true }] : [],
    barcodes: [...codes].filter(([, v]) => v.itemId === itemId).map(([code, v]) => ({ code, unitId: v.unitId })),
  });
  const entries: FixtureEntry[] = [
    {
      op: itemsFindByCode,
      answer: (input) => {
        const c = codes.get((input as OpInput<typeof itemsFindByCode>).code);
        if (!c) return { status: 404, body: { code: 'not_found' } };
        const [code, name] = names[c.itemId]!;
        const carton = c.unitId !== null;
        return {
          status: 200,
          body: { data: { itemId: c.itemId, itemCode: code, itemName: name, photoPath: 'placeholder:item', unitId: c.unitId ?? invUnitId(1), unitCode: carton ? 'Carton' : 'Unité', factorToBase: carton ? '12.000000' : '1.000000' } },
        };
      },
    },
    { op: itemsPackaging, answer: (input) => ({ status: 200, body: { data: pack((input as { itemId: string }).itemId) } }) },
    {
      op: itemsSave,
      answer: (input) => {
        const i = input as OpInput<typeof itemsSave>;
        for (const b of i.barcodes ?? []) {
          const owner = codes.get(b.code);
          if (owner && owner.itemId !== i.id) return { status: 409, body: { code: 'code_taken' } };
        }
        for (const b of i.barcodes ?? []) codes.set(b.code, { itemId: i.id!, unitId: b.unitId ?? null });
        return { status: 200, body: { data: { id: i.id } } };
      },
    },
  ];
  return { entries, codes };
}
