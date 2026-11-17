// Money is integer centimes (PROJECT.md). Shown French-style whatever the browser: 90 720,00 MAD —
// narrow no-break space between thousands, comma before centimes, no-break space before the currency.
// fr-MA in ICU groups with a dot, so the group separator is set here, not left to the locale.
import { LOCALE } from './index';

const GROUP = ' ';
const BEFORE_CURRENCY = ' ';

const number2 = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: true });

export function formatNumber2(value: number): string {
  return number2
    .formatToParts(value)
    .map((p) => (p.type === 'group' ? GROUP : p.type === 'decimal' ? ',' : p.type === 'minusSign' ? '-' : p.value))
    .join('');
}

export function formatMoney(centimes: number, currency = 'MAD'): string {
  if (!Number.isSafeInteger(centimes)) throw new RangeError('money must be integer centimes');
  return `${formatNumber2(centimes / 100)}${BEFORE_CURRENCY}${currency}`;
}
