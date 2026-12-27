// Numbers and dates on the admin screens (French, Morocco). Days arrive as 'YYYY-MM-DD' (Casablanca day,
// already computed by the database): shown as written, never moved through a time zone.
import { ADMIN_LOCALE } from './i18n';
import { GROUP } from '../i18n/format';

/** '2026-11-20' -> '20/11/2026'; null or a wrong shape -> ''. */
export function formatDay(day: string | null | undefined): string {
  const m = day ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(day) : null;
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

const UNITS = ['o', 'Ko', 'Mo', 'Go', 'To'] as const;

/** 1073741824 -> '1 Go'; 1610612736 -> '1,5 Go' (powers of 1024, one decimal at most). */
export function formatBytes(n: number): string {
  let v = Math.max(0, n);
  let u = 0;
  while (v >= 1024 && u < UNITS.length - 1) {
    v /= 1024;
    u++;
  }
  const num = new Intl.NumberFormat(ADMIN_LOCALE, { maximumFractionDigits: 1 })
    .formatToParts(v)
    .map((p) => (p.type === 'group' ? GROUP : p.type === 'decimal' ? ',' : p.type === 'minusSign' ? '-' : p.value))
    .join('');
  return `${num} ${UNITS[u]}`;
}

/** Share of the quota used, 0-100 (rounded); 0 when the quota is 0. */
export function percentUsed(used: number, quota: number): number {
  return quota > 0 ? Math.round((used / quota) * 100) : 0;
}

/** micro-USD -> '10,00 $US'. */
export function formatUsd(micro: number): string {
  return new Intl.NumberFormat(ADMIN_LOCALE, { style: 'currency', currency: 'USD', minimumFractionDigits: 2 }).format(micro / 1_000_000);
}

/** Integer centimes -> '1 078,80 DH' (comma before the centimes, no-break space between thousands, as the app shows money). */
export function formatDh(centimes: number): string {
  if (!Number.isSafeInteger(centimes)) throw new RangeError('money must be integer centimes');
  const parts = new Intl.NumberFormat(ADMIN_LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: true }).formatToParts(centimes / 100);
  const n = parts.map((p) => (p.type === 'group' ? GROUP : p.type === 'decimal' ? ',' : p.type === 'minusSign' ? '-' : p.value)).join('');
  return `${n}\u00a0DH`;
}

/** 3600 -> '3 600' (no-break space between thousands, like the money; fr-MA would show a dot). */
export function formatCount(n: number): string {
  return new Intl.NumberFormat(ADMIN_LOCALE)
    .formatToParts(n)
    .map((p) => (p.type === 'group' ? GROUP : p.type === 'decimal' ? ',' : p.type === 'minusSign' ? '-' : p.value))
    .join('');
}

export const GIB = 1024 ** 3;
