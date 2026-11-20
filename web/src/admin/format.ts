// Numbers and dates on the admin screens (French, Morocco). Days arrive as 'YYYY-MM-DD' (Casablanca day,
// already computed by the database): shown as written, never moved through a time zone.
import { ADMIN_LOCALE } from './i18n';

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
  return `${new Intl.NumberFormat(ADMIN_LOCALE, { maximumFractionDigits: 1 }).format(v)} ${UNITS[u]}`;
}

/** Share of the quota used, 0-100 (rounded); 0 when the quota is 0. */
export function percentUsed(used: number, quota: number): number {
  return quota > 0 ? Math.round((used / quota) * 100) : 0;
}

/** micro-USD -> '10,00 $US'. */
export function formatUsd(micro: number): string {
  return new Intl.NumberFormat(ADMIN_LOCALE, { style: 'currency', currency: 'USD', minimumFractionDigits: 2 }).format(micro / 1_000_000);
}

export function formatCount(n: number): string {
  return new Intl.NumberFormat(ADMIN_LOCALE).format(n);
}

export const GIB = 1024 ** 3;
