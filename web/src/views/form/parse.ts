// Turning what a person types into the values an op takes. French style: "1 234,50" (spaces, no-break
// spaces or dots between thousands; comma or dot before decimals). No arithmetic on amounts besides
// reading the digits: centimes are built from the integer and decimal digits as strings.

/** "1 234,5" -> 123450 centimes; null when it is not an amount (more than 2 decimals, letters, sign). */
export function parseMoney(text: string): number | null {
  const s = text.replace(/[\s  ]/g, '').replace(/MAD$/i, '');
  if (s === '') return null;
  const m = /^(\d{1,3}(?:\.\d{3})+|\d+)(?:[,.](\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const units = m[1]!.replace(/\./g, '');
  const cents = (m[2] ?? '').padEnd(2, '0');
  const n = Number(`${units}${cents}`);
  return Number.isSafeInteger(n) ? n : null;
}

/** Centimes -> "1234,50" for an input (no grouping, so it can be typed over). */
export function moneyInput(centimes: number): string {
  const neg = centimes < 0;
  const abs = String(Math.abs(centimes)).padStart(3, '0');
  return `${neg ? '-' : ''}${abs.slice(0, -2)},${abs.slice(-2)}`;
}

/** "1,5" or "1.5" -> 1.5; null when not a number. Quantities only (the database rounds to 3 decimals). */
export function parseQty(text: string): number | null {
  const s = text.replace(/[\s  ]/g, '').replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** "12.500" from the database -> "12,5" for display and editing. */
export function qtyInput(decimal: string): string {
  const [i, f = ''] = decimal.split('.');
  const frac = f.replace(/0+$/, '');
  return frac ? `${i},${frac}` : (i ?? '0');
}
