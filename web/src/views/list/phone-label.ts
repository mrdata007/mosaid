import type { ColumnDef } from './types';

/** Widgets whose value explains itself on a phone card: no label needed. */
const SELF_EXPLAINING = new Set(['date', 'money', 'activity', 'badge']);

/**
 * Does this column keep its label on a phone card?
 * No for dates, the activity clock, amounts, status chips, the emphasised total and the record's title (first column).
 * A column can opt back in with `phoneLabel: true`.
 */
export function keepsPhoneLabel<Row>(c: ColumnDef<Row>, index: number): boolean {
  if (c.phoneLabel) return true;
  if (index === 0 || c.emphasis || c.strong) return false;
  return !SELF_EXPLAINING.has(c.widget);
}
