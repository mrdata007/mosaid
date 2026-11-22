// Money is integer centimes (PROJECT.md). Shown French-style whatever the browser: 90 720,00 DH —
// narrow no-break space between thousands, comma before centimes, no-break space before the currency.
// fr-MA in ICU groups with a dot, so the group separator is set here, not left to the locale.
import { LOCALE } from './index';

const GROUP = ' ';
const BEFORE_CURRENCY = ' ';
/** The one currency label on screen (plan W10c): "DH", as in the reference and as people say it. The ISO code stays in exports and code. */
export const CURRENCY_LABEL = 'DH';

const number2 = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: true });

export function formatNumber2(value: number): string {
  return number2
    .formatToParts(value)
    .map((p) => (p.type === 'group' ? GROUP : p.type === 'decimal' ? ',' : p.type === 'minusSign' ? '-' : p.value))
    .join('');
}

const number0 = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0, useGrouping: true });

/** A whole number the same way as money: narrow no-break space between thousands (chart axes, counts). */
export function formatNumber0(value: number): string {
  return number0
    .formatToParts(value)
    .map((p) => (p.type === 'group' ? GROUP : p.type === 'minusSign' ? '-' : p.value))
    .join('');
}

/** The long date of the header in the active language: ar-MA in Arabic, fr-MA otherwise (Casablanca day). */
export function formatLongDate(date: Date, language: string): string {
  return new Intl.DateTimeFormat(language === 'ar' ? 'ar-MA' : 'fr-MA', { dateStyle: 'long', timeZone: 'Africa/Casablanca' }).format(date);
}

export function formatMoney(centimes: number, currency = CURRENCY_LABEL): string {
  if (!Number.isSafeInteger(centimes)) throw new RangeError('money must be integer centimes');
  return `${formatNumber2(centimes / 100)}${BEFORE_CURRENCY}${currency}`;
}
