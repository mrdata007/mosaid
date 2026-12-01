// G9 (UI review 2026-11-30): the pure rules of the Échéances month calendar. Days are plain yyyy-mm-dd text (the
// server's Casablanca day): the grid only lays days out (views/calendar/dates.ts, UTC noon), no hour or time zone is
// converted. Weeks start on Monday. The urgency (days left, colour) is the server's, only put into words here.
import type { OpOutput, tendersCalendar } from '@erp/contract';
import { addDays, daysBetween, startOfWeek, weekday } from '../../views/calendar/dates';
import { monthRange, shiftMonth, type Chip } from './logic';

export type CalendarEvent = OpOutput<typeof tendersCalendar>[number];

/** The page a deadline opens (the list and the calendar open the same one): the caution, else the tender. */
export function eventLink(e: Pick<CalendarEvent, 'kind' | 'tenderId' | 'guaranteeId'>): string {
  return e.kind === 'guarantee_release' && e.guaranteeId ? `/a/marches/cautions/${e.guaranteeId}` : `/a/marches/appels-offres/${e.tenderId}`;
}

export type EcheancesView = 'list' | 'calendar';
/** The view Échéances starts on, kept in this browser (lib/prefs: a screen preference, `.start` like home.start). pages.tsx writes the same key as a literal (the storage test reads it). */
export const VIEW_PREF_KEY = 'marches.echeances.start';
export const isEcheancesView = (v: unknown): v is EcheancesView => v === 'list' || v === 'calendar';

export interface GridDay {
  day: string;
  /** false = a day of the month before / after, drawn only to fill the week. */
  inMonth: boolean;
}

/** The weeks (Monday first) that hold the month: 4 to 6 rows of 7 days, the edges filled from the next months. */
export function monthWeeks(year: number, month: number): GridDay[][] {
  const { from, to } = monthRange(year, month);
  const first = startOfWeek(from);
  const last = addDays(to, 6 - weekday(to));
  const count = (daysBetween(first, last) + 1) / 7;
  const ym = from.slice(0, 7);
  return Array.from({ length: count }, (_, w) =>
    Array.from({ length: 7 }, (_, i) => {
      const day = addDays(first, w * 7 + i);
      return { day, inMonth: day.slice(0, 7) === ym };
    }),
  );
}

export interface Urgency {
  tone: Chip;
  /** passed = the server's grey (the moment is behind us); today; days = n days ahead. */
  key: 'passed' | 'today' | 'days';
  n: number;
}

/**
 * The words of a deadline's urgency, from the server's daysLeft and chip (tenders.calendar, app.deadline_chip:
 * whole Casablanca days, red under 3, orange 3 to 7, neutral 8 to 14, green after, grey once passed). Nothing is
 * counted here (ruling 5); the colour is always drawn with these words (never colour alone).
 */
export function urgency(e: Pick<CalendarEvent, 'daysLeft' | 'chip'>): Urgency {
  if (e.chip === 'grey') return { tone: 'grey', key: 'passed', n: Math.abs(e.daysLeft) };
  if (e.daysLeft === 0) return { tone: e.chip, key: 'today', n: 0 };
  return { tone: e.chip, key: 'days', n: e.daysLeft };
}

/**
 * The day an arrow key moves to: left / right one day, up / down one week; Home / End the week's start / end;
 * PageUp / PageDown one month (same day number, kept inside the month). In RTL the grid is mirrored, so left is
 * the next day. null = not a moving key.
 */
export function moveDay(day: string, key: string, rtl: boolean): string | null {
  switch (key) {
    case 'ArrowRight':
      return addDays(day, rtl ? -1 : 1);
    case 'ArrowLeft':
      return addDays(day, rtl ? 1 : -1);
    case 'ArrowDown':
      return addDays(day, 7);
    case 'ArrowUp':
      return addDays(day, -7);
    case 'Home':
      return startOfWeek(day);
    case 'End':
      return addDays(startOfWeek(day), 6);
    case 'PageUp':
      return sameDayInMonth(day, -1);
    case 'PageDown':
      return sameDayInMonth(day, 1);
    default:
      return null;
  }
}

function sameDayInMonth(day: string, by: -1 | 1): string {
  const { year, month } = shiftMonth(Number(day.slice(0, 4)), Number(day.slice(5, 7)), by);
  const { to } = monthRange(year, month);
  const d = Math.min(Number(day.slice(8)), Number(to.slice(8)));
  return `${to.slice(0, 8)}${String(d).padStart(2, '0')}`;
}

/** The day that holds the keyboard focus when a month opens: today if it is in the month, else the 1st. */
export function focusStart(year: number, month: number, today: string): string {
  const { from, to } = monthRange(year, month);
  return today >= from && today <= to ? today : from;
}

/** The year and month of a yyyy-mm-dd day. */
export const monthOf = (day: string) => ({ year: Number(day.slice(0, 4)), month: Number(day.slice(5, 7)) });
