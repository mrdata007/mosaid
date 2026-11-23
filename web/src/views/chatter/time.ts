// Dates of the chatter: day separators ("16 novembre 2026") and relative times ("il y a 1 jour"), in
// Casablanca time, through Intl (plan W-D6). Pure functions: `now` is passed in so tests are fixed.
import { i18n, LOCALE } from '../../i18n';

const TZ = 'Africa/Casablanca';
const dayFmt = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ });
const arabicDay = new Intl.DateTimeFormat('ar-MA', { day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ });
const arabicRelative = new Intl.RelativeTimeFormat('ar-MA', { numeric: 'always' });
const dayKeyFmt = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: TZ });
const rel = new Intl.RelativeTimeFormat(LOCALE, { numeric: 'always' });

/** yyyy-mm-dd of an instant, in Casablanca time (groups the thread by day). */
export function dayKey(iso: string): string {
  return dayKeyFmt.format(new Date(iso));
}

/** "16 novembre 2026". */
export function dayLabel(iso: string): string {
  return (i18n.language === 'ar' ? arabicDay : dayFmt).format(new Date(iso));
}

/** "il y a 1 jour", "il y a 5 minutes", "il y a 0 seconde" -> the largest whole unit, as the reference. */
export function relativeTime(iso: string, now: Date): string {
  const relative = i18n.language === 'ar' ? arabicRelative : rel;
  const s = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 1000));
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 365 * 86400],
    ['month', 30 * 86400],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ];
  for (const [unit, size] of units) if (s >= size) return relative.format(-Math.floor(s / size), unit);
  return relative.format(-s, 'second');
}

/** Today (Casablanca) + n days, as yyyy-mm-dd: the default due date of a new activity (its type's days). */
export function isoDatePlus(now: Date, days: number): string {
  const [y, m, d] = dayKey(now.toISOString()).split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** First letter of a name for the drawn avatar (no photo of a person, DECISIONS 2026-11-18). */
export function initial(name: string | null | undefined): string {
  return (name ?? '').trim().charAt(0).toUpperCase() || '?';
}
