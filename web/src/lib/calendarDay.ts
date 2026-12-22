import { moroccoDay } from '@erp/contract';

/** Difference between civil days in Morocco, independent of the device zone and DST. */
export function daysFromToday(local: string | null | undefined, now = new Date()): number | null {
  if (!local) return null;
  const day = local.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const target = Date.parse(day);
  if (!Number.isFinite(target) || new Date(target).toISOString().slice(0, 10) !== day) return null;
  return (target - Date.parse(moroccoDay(now))) / 86400000;
}
