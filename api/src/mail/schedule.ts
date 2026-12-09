// Which automatic e-mails are due on a given Casablanca day, and the period keys that make each one go out
// once per period. Pure: the day itself comes from the database (app._casablanca_day), never from a JS
// time zone, and every computation below works on the date alone (UTC arithmetic on a date has no clock).
import { MAIL_KINDS, type CasaDay, type MailKind } from './types.js';

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

function parse(iso: string): Date {
  const m = ISO_DAY.exec(iso);
  if (!m) throw new Error('invalid_date');
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.toISOString().slice(0, 10) !== iso) throw new Error('invalid_date');
  return d;
}

export function casaDayFromIso(iso: string): CasaDay {
  const d = parse(iso);
  return { iso, weekday: (((d.getUTCDay() + 6) % 7) + 1) as CasaDay['weekday'], dom: d.getUTCDate() };
}

/** Monday: C1, C2, M2. The 1st: C3. Monday to Friday: M1. Every day: I1 and the cheque / LCN due-date reminders (instrument_due). In send order (I1 last). */
export function dueKinds(d: CasaDay): MailKind[] {
  const due = new Set<MailKind>(['i1_owner', 'instrument_due']);
  if (d.weekday === 1) ['c1_reminder', 'c2_quote', 'm2_deadlines'].forEach((k) => due.add(k as MailKind));
  if (d.dom === 1) due.add('c3_statement');
  if (d.weekday <= 5) due.add('m1_new');
  return MAIL_KINDS.filter((k) => due.has(k));
}

/** '2026-W47': the ISO week (Monday start; week 1 holds the year's first Thursday). */
export function isoWeekKey(iso: string): string {
  const d = parse(iso);
  const thursday = new Date(d);
  thursday.setUTCDate(d.getUTCDate() + 3 - ((d.getUTCDay() + 6) % 7));
  const year = thursday.getUTCFullYear();
  const week = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / 86_400_000 / 7) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** The month a statement sent on `iso` covers: the month before ('2026-11-01' -> '2026-10'). */
export function monthKey(iso: string): string {
  const d = parse(iso);
  const prev = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  return prev.toISOString().slice(0, 7);
}
