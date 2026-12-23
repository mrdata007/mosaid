import type { ColumnDef } from './types';
import { isReferenceColumn } from './widgets';

/** Widgets whose value explains itself on a phone card: no label needed. */
const SELF_EXPLAINING = new Set(['date', 'money', 'activity', 'badge']);
/** Several of these on one card are told apart only by their label. */
const NEEDS_LABEL_IF_MANY = new Set(['date', 'money']);

/**
 * Where a label-less cell sits on a phone card: undefined for the title and the emphasised total
 * (the layout places them), 'quiet' for dates and the activity clock (own muted line), 'own' for the rest.
 */
export function phoneLine<Row>(c: ColumnDef<Row>, index: number, columns: readonly ColumnDef<Row>[] = []): 'quiet' | 'own' | undefined {
  if (keepsPhoneLabel(c, index, columns) || index === 0 || c.emphasis || c.strong) return undefined;
  return c.widget === 'date' || c.widget === 'activity' ? 'quiet' : 'own';
}

/**
 * Does this column keep its label on a phone card?
 * No for dates, the activity clock, amounts, status chips, the emphasised total and the record's title (first column).
 * Exception: when a card has more than one date (or amount) column, they all keep their label.
 * A column can also opt in with `phoneLabel: true`.
 */
export function keepsPhoneLabel<Row>(c: ColumnDef<Row>, index: number, columns: readonly ColumnDef<Row>[] = []): boolean {
  if (c.phoneLabel || c.phoneLabelKey) return true;
  if (index === 0 || c.emphasis || c.strong) return false;
  if (NEEDS_LABEL_IF_MANY.has(c.widget)) {
    const same = columns.filter((o, i) => o.widget === c.widget && i !== 0 && !o.emphasis && !o.strong).length;
    if (same > 1) return true;
  }
  return !SELF_EXPLAINING.has(c.widget);
}

/** Compact card: the figure drawn beside the name (the second field, when it is an amount or a quantity). */
export function isLead<Row>(c: ColumnDef<Row>, index: number): boolean {
  return index === 1 && (c.widget === 'money' || c.widget === 'number');
}

/**
 * Compact card: this value needs no visible label (screen readers still get it): the figure beside the name, a status
 * chip, the record's number, its own date. Every other amount or date says what it is ("Échéance", "Reste à payer").
 */
export function speaksForItself<Row>(c: ColumnDef<Row>, index: number): boolean {
  return isLead(c, index) || c.widget === 'badge' || c.id === 'date' || isReferenceColumn(c);
}
