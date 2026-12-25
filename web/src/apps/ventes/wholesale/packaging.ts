// Wholesale GW1: packagings are the item's unit conversions (plan G-4: no second "conditionnement" table).
// Pure helpers for the unit picker of a line (I-99 / I-101: only the item's units, marked for sale or for
// purchase), the two optional columns Qté de conditionnements · Conditionnement (I-103 / I-104, drawn from
// the line's unit and quantity) and the product form's whole-list writes (items.save packagings / barcodes).
import type { OpOutput, itemsPackaging } from '@erp/contract';
import type { Option } from '../../../views/form/types';
import { unitLabel } from '../../../i18n/seed-label';

export type ItemPackaging = NonNullable<OpOutput<typeof itemsPackaging>>;
export type PackagingRow = ItemPackaging['packagings'][number];

/** "12.000000" -> "12", "0.016667" -> "0,016667", "2.500" -> "2,5" (the ratio in grey, I-95). */
export function factorText(decimal: string): string {
  const [i, f = ''] = decimal.split('.');
  const frac = f.replace(/0+$/, '');
  return frac ? `${i},${frac}` : (i ?? '0');
}

/** A packaging's name: its label ("Carton de 12"), else its unit code. */
export const packagingName = (p: Pick<PackagingRow, 'label' | 'unitCode'>): string => p.label ?? unitLabel(p.unitCode);

/** "Carton de 12 (12 Unité)": the option text of a unit picker (I-95 / I-99 ratio after the name). */
export function packagingOption(p: PackagingRow, baseUnitCode: string): Option {
  return { value: p.unitId, label: `${packagingName(p)} (${factorText(p.factorToBase)} ${unitLabel(baseUnitCode, p.factorToBase)})` };
}

/**
 * The units a line may take for this item: its base unit first, then its packagings marked for this use
 * (I-99: sale lines; I-101: purchase lines). The line's current unit stays offered even when its flag
 * was removed since, so an old line still shows what it holds.
 */
export function unitOptionsFor(pack: ItemPackaging, use: 'sale' | 'purchase', currentUnitId: string | null = null): Option[] {
  const base: Option = { value: pack.baseUnitId, label: unitLabel(pack.baseUnitCode) };
  const allowed = pack.packagings.filter((p) => (use === 'sale' ? p.forSale : p.forPurchase) || p.unitId === currentUnitId);
  return [base, ...allowed.map((p) => packagingOption(p, pack.baseUnitCode))];
}

/** Qté de conditionnements · Conditionnement of a line (I-104): only when the line's unit is a packaging. */
export function packagingCells(pack: ItemPackaging | null | undefined, unitId: string | null, qty: string): { qty: string; name: string } {
  const p = pack && unitId ? pack.packagings.find((x) => x.unitId === unitId) : undefined;
  return p ? { qty, name: packagingName(p) } : { qty: '', name: '' };
}

/** items.save `packagings` (the WHOLE list) from the read rows, with one row changed, added or removed. */
export type PackagingInput = { unitId: string; factorToBase: number; label: string | null; forSale: boolean; forPurchase: boolean };

export function packagingsInput(rows: readonly PackagingRow[]): PackagingInput[] {
  return rows.map((p) => ({ unitId: p.unitId, factorToBase: Number(p.factorToBase), label: p.label, forSale: p.forSale, forPurchase: p.forPurchase }));
}

/** items.save `barcodes` (the WHOLE list). */
export function barcodesInput(rows: readonly { code: string; unitId: string | null }[]): { code: string; unitId: string | null }[] {
  return rows.map((b) => ({ code: b.code, unitId: b.unitId }));
}

/** What a keyboard scanner types (contract Barcode): 1..64 printable ASCII characters, no space. */
export const BARCODE = /^[!-~]{1,64}$/;
export const isBarcode = (text: string): boolean => BARCODE.test(text.trim());
