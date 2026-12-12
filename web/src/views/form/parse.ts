// Turning what a person types into the values an op takes. French style: "1 234,50" (spaces, no-break
// spaces or dots between thousands; comma or dot before decimals). No arithmetic on amounts besides
// reading the digits: centimes are built from the integer and decimal digits as strings.

/**
 * What a person typed in a number field -> plain ASCII: Arabic-Indic (U+0660-0669) and Eastern Arabic/Persian
 * (U+06F0-06F9) digits become 0-9, the Arabic decimal separator U+066B becomes `decimal` (default "."), the Arabic
 * thousands separator U+066C, spaces and no-break spaces are dropped. Everything else is left alone, so the
 * caller's own validation (signs, decimals, letters) stays in charge. Every numeric entry goes through this (#350).
 */
export function normalizeNumberText(text: string, decimal: '.' | ',' = '.'): string {
  const t = text
    .replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) & 0xf))
    .replace(/\u066B/g, decimal)
    .replace(/\u060C/g, ',')
    .replace(/[\s\u00A0\u202F]/g, '');
  // U+066C is accepted only as a real thousands mark (1-3 digits, then groups of exactly 3); anywhere else it stays,
  // so the caller's own check refuses the entry (S1, review of #356)
  const g = /^([-(]?\d{1,3})((?:\u066C\d{3})+)(?![\d\u066C])([\s\S]*)$/.exec(t);
  return g ? g[1] + g[2]!.replace(/\u066C/g, '') + g[3] : t;
}

/** Digits only (PIN, codes, ids, phones, RIB): Arabic-Indic and Persian digits become 0-9, nothing else changes. */
export function normalizeDigits(text: string): string {
  return text.replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) & 0xf));
}

/** Currency labels a person may type after an amount, any case (plan W10c): DH, MAD, dhs, or nothing. */
const CURRENCY_SUFFIX = /(?:dhs|dh|mad)$/i;

/** "1 234,5" -> 123450 centimes; null when it is not an amount (more than 2 decimals, letters, sign). */
export function parseMoney(text: string): number | null {
  const s = normalizeNumberText(text, ',').replace(CURRENCY_SUFFIX, '');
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
  const s = normalizeNumberText(text).replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// Parse the same decimal the server will persist, including half-thousandths.
// Avoid binary rounding just below a half step (e.g. 1.0005).
export function parseStockQty(text: string): number | null {
  const n = parseQty(text);
  if (n === null || n < 0 || n >= 100_000_000_000) return null;
  const [whole, fraction = ''] = normalizeNumberText(text).replace(',', '.').split('.');
  const milli = Number(whole) * 1000 + Number(fraction.padEnd(3, '0').slice(0, 3));
  const qty = (milli + (Number(fraction[3]) >= 5 ? 1 : 0)) / 1000;
  return qty < 100_000_000_000 ? qty : null;
}

/** "12.500" from the database -> "12,5" for display and editing. */
export function qtyInput(decimal: string): string {
  const [i, f = ''] = decimal.split('.');
  const frac = f.replace(/0+$/, '');
  return frac ? `${i},${frac}` : (i ?? '0');
}

/** ISO "2026-12-16" -> "16/12/2026", whatever the browser or Windows locale (plan W-D4b §5). */
export function dateText(iso: string | null): string {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

/**
 * What a person typed in a date field -> ISO "yyyy-mm-dd". Accepts dd/mm/yyyy, d/m/yy, d-m-yyyy, d.m.yyyy,
 * ddmmyyyy and ddmmyy (two-digit years are 20yy), in Western or Arabic-Indic digits. '' -> null (empty). A day that does not exist
 * (31/02/2026) or anything else -> 'invalid'.
 */
export function parseDateText(text: string): string | null | 'invalid' {
  // Arabic-Indic (٠-٩) and Persian (۰-۹) digits read as 0-9: an Arabic keyboard may type them (G2)
  const s = text.trim().replace(/[٠-٩۰-۹]/g, (c) => String(c.charCodeAt(0) & 0xf));
  if (s === '') return null;
  let m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(s);
  if (!m) m = /^(\d{2})(\d{2})(\d{4}|\d{2})$/.exec(s);
  if (!m) return 'invalid';
  const d = Number(m[1]);
  const mo = Number(m[2]);
  const y = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  if (y < 1900 || y > 2999 || mo < 1 || mo > 12 || d < 1) return 'invalid';
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  if (d > last) return 'invalid';
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
