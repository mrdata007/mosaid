// Calendar date arithmetic on plain yyyy-mm-dd strings (UTC noon, so no time zone can move a day).
// Weeks start on Monday (fr-MA, as the reference: LUN. … DIM.); week numbers are ISO 8601.

const at = (iso: string): Date => {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d, 12));
};
const iso = (d: Date): string => d.toISOString().slice(0, 10);

export function addDays(day: string, n: number): string {
  const d = at(day);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
}

export function addMonths(day: string, n: number): string {
  const d = at(day);
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1, 12));
  return iso(target);
}

/** 0 = Monday … 6 = Sunday. */
export function weekday(day: string): number {
  return (at(day).getUTCDay() + 6) % 7;
}

export function startOfWeek(day: string): string {
  return addDays(day, -weekday(day));
}

export function startOfMonth(day: string): string {
  return `${day.slice(0, 7)}-01`;
}

export function daysBetween(a: string, b: string): number {
  return Math.round((at(b).getTime() - at(a).getTime()) / 86_400_000);
}

/** ISO 8601 week number. */
export function isoWeek(day: string): number {
  const d = at(day);
  d.setUTCDate(d.getUTCDate() - weekday(day) + 3); // the Thursday of this week decides the year
  const week1 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4, 12));
  return 1 + Math.round((daysBetween(iso(week1), iso(d)) - 3 + ((week1.getUTCDay() + 6) % 7)) / 7);
}

/** The 6 x 7 days of the month grid around `day` (Monday first), as the reference. */
export function monthGrid(day: string): string[][] {
  const first = startOfWeek(startOfMonth(day));
  return Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, i) => addDays(first, w * 7 + i)));
}

export type Scale = 'day' | 'week' | 'month' | 'year';

/** The period shown for a scale, both ends kept; the year is cut in quarters (the op takes <= 92 days). */
export function periods(scale: Scale, day: string): { from: string; to: string }[] {
  if (scale === 'day') return [{ from: day, to: day }];
  if (scale === 'week') return [{ from: startOfWeek(day), to: addDays(startOfWeek(day), 6) }];
  if (scale === 'month') {
    const g = monthGrid(day);
    return [{ from: g[0]![0]!, to: g[5]![6]! }];
  }
  const y = day.slice(0, 4);
  return [
    { from: `${y}-01-01`, to: `${y}-03-31` },
    { from: `${y}-04-01`, to: `${y}-06-30` },
    { from: `${y}-07-01`, to: `${y}-09-30` },
    { from: `${y}-10-01`, to: `${y}-12-31` },
  ];
}

/** Move by one unit of the scale (‹ ›). */
export function step(scale: Scale, day: string, dir: 1 | -1): string {
  if (scale === 'day') return addDays(day, dir);
  if (scale === 'week') return addDays(day, 7 * dir);
  if (scale === 'month') return addMonths(day, dir);
  return `${Number(day.slice(0, 4)) + dir}-01-01`;
}

/**
 * Month cells never grow (F1): `lines` = how many chip lines fit in a cell (measured; null = not measured yet,
 * e.g. tests without layout, then 3 lines). Everything fits -> all chips; else lines - 1 chips and "+n de plus".
 */
export function fitChips(count: number, lines: number | null): { shown: number; more: number } {
  const room = Math.max(1, lines ?? 3);
  if (count <= room) return { shown: count, more: 0 };
  const shown = room - 1;
  return { shown, more: count - shown };
}

/** Chip lines that fit in `space` px for chips `chip` px high, `gap` px apart. */
export function chipLines(space: number, chip: number, gap: number): number {
  if (!(chip > 0) || !(space > 0)) return 0;
  return Math.floor((space + gap) / (chip + gap));
}
