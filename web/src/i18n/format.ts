// Money is integer centimes (PROJECT.md). Shown French-style whatever the browser: 90 720,00 DH —
// no-break space between thousands, comma before centimes, no-break space before the currency.
// fr-MA in ICU groups with a dot, so the group separator is set here, not left to the locale.
// Pure module (no import from ./index): Node/Playwright e2e fixtures import helpers that use this file.
import { moroccoFormat } from '@erp/contract';
import { normalizeDigits } from '../views/form/parse';

const LOCALE = 'fr-MA';

/** Between thousands: a no-break space wide enough to be seen (U+202F is 0.10 em in Archivo), and never a break. */
export const GROUP = '\u00a0';
const BEFORE_CURRENCY = ' ';
/** The one currency label on screen (plan W10c): "DH", as in the reference and as people say it. The ISO code stays in exports and code. */
export const CURRENCY_LABEL = 'DH';

// Grouping is done here, never by ICU: a browser whose locale data groups late or not at all (seen on 8-digit
// totals: "23662312,45 DH") must still show 23 662 312,45. Western digits whatever the page language.
const number2 = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false, numberingSystem: 'latn' });
const number0 = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0, useGrouping: false, numberingSystem: 'latn' });

/** Puts the no-break space between thousands of an integer digit string. */
const group = (digits: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, GROUP);

function spaced(fmt: Intl.NumberFormat, value: number, keepDecimal: boolean): string {
  return fmt
    .formatToParts(value)
    .map((p) => (p.type === 'integer' ? group(p.value) : p.type === 'decimal' ? (keepDecimal ? ',' : '') : p.type === 'minusSign' ? '-' : p.value))
    .join('');
}

export function formatNumber2(value: number): string {
  return spaced(number2, value, true);
}

/** A whole number the same way as money: no-break space between thousands (chart axes, counts). */
export function formatNumber0(value: number): string {
  return spaced(number0, value, false);
}

const customFormats = new Map<string, Intl.NumberFormat>();

/** Any number formatted French-style: no-break space for thousands, comma for decimals (never fr-MA's dot). */
export function formatNumber(value: number, opts?: { minimumFractionDigits?: number; maximumFractionDigits?: number }): string {
  const min = opts?.minimumFractionDigits ?? 0;
  const max = opts?.maximumFractionDigits ?? Math.max(min, 3);
  const key = `${min}:${max}`;
  let fmt = customFormats.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: min, maximumFractionDigits: max, useGrouping: false, numberingSystem: 'latn' });
    customFormats.set(key, fmt);
  }
  return spaced(fmt, value, max > 0);
}

/** The long date of the header in the active language: ar-MA in Arabic, fr-MA otherwise (Casablanca day). */
export function formatLongDate(date: Date, language: string): string {
  return moroccoFormat(language === 'ar' ? 'ar-MA' : 'fr-MA', { dateStyle: 'long' })(date);
}

/** Every bare "20 %" of an Arabic sentence, isolated: unisolated it is drawn "% 20". A run already isolated is left. */
export const isolatePercents = (text: string): string => text.replace(/(?<![\u2066\d.,+\-−])([+\-−]?\d+(?:[.,]\d+)?[ \u00a0]?%)(?![\u2069\d])/g, '\u2066$1\u2069');

/** A signed number of an Arabic sentence, isolated: unisolated, "+5" is drawn "5+" and "-100" "100-". A sign stuck to a
 * number (dates, "09-08", "2-16-344") or already inside an isolate is left; "+ 5", with its space, reads as an operator. */
export const isolateSigned = (text: string): string =>
  text.replace(/(?<=^|[\s(«:،])([+\-−]\d+(?:[ \u00a0.,]\d+)*(?:[ \u00a0]DH)?)(?![\d\-/])/g, '\u2066$1\u2069');

/** In a right-to-left page a bare "107,25 DH" among Arabic words is drawn "DH 107,25": it is isolated left-to-right. Percents built in code go through it too. */
export const isolated = (amount: string): string => (typeof document !== 'undefined' && document.documentElement.dir === 'rtl' ? `\u2066${amount}\u2069` : amount);

/** A label typed or stored with its percent ("TVA 20 %"): on a right-to-left page a Latin one is isolated whole. */
export const isolatedLabel = (label: string): string => (/\d\s?%/.test(label) ? (/[\u0600-\u06ff]/.test(label) ? isolatePercents(label) : isolated(label)) : label);

export function formatMoney(centimes: number, currency = CURRENCY_LABEL): string {
  if (!Number.isSafeInteger(centimes)) throw new RangeError('money must be integer centimes');
  return isolated(`${formatNumber2(centimes / 100)}${BEFORE_CURRENCY}${currency}`);
}

/** Formats a signed integer centimes bigint/string using the app's standard spacing and currency label. */
export function formatBigIntMoney(centimes: bigint | string, currency = CURRENCY_LABEL): string {
  const n = typeof centimes === 'bigint' ? centimes : BigInt(centimes);
  // Even a safe integer can lose a centime when divided by 100 in binary floating point.
  const abs = n < 0n ? -n : n;
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, GROUP);
  const frac = (abs % 100n).toString().padStart(2, '0');
  return isolated(`${n < 0n ? '-' : ''}${whole},${frac}${BEFORE_CURRENCY}${currency}`);
}

/** Display recognized Moroccan numbers in dialling groups. Preserve other numbers verbatim. */
export function formatPhone(value: string): string {
  const digits = normalizeDigits(value).replace(/[\s().-]/g, '');
  const national = /^0([5-8])(\d{2})(\d{2})(\d{2})(\d{2})$/;
  const international = /^(\+212|00212)([5-8])(\d{2})(\d{2})(\d{2})(\d{2})$/;
  if (national.test(digits)) return digits.replace(national, '0$1 $2 $3 $4 $5');
  if (international.test(digits)) return digits.replace(international, '$1 $2 $3 $4 $5 $6');
  return value;
}
