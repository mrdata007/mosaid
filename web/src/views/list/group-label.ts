// The words of a group (F13, screen test 2026-12-22: "bounced (1)", "posted (39)"). The server names a group of records
// with the record's name, and a group of a code (a status, a payment method) with the code itself. Every grouped list and
// kanban asks here: the definition's own words (ListViewDef.groupLabel), else those of the column's status chip, else the
// server's label (a name, a city).
import { useState } from 'react';
import type { LabelKey } from '../../apps/registry';
import { i18n } from '../../i18n';
import type { ColumnDef, ListViewDef } from './types';

/** What naming a group reads of a list, whatever its rows. */
interface GroupedList {
  columns: readonly Pick<ColumnDef<never>, 'id' | 'badge'>[];
  groupLabel?: ListViewDef['groupLabel'];
}
interface Group {
  key: string | null;
  label: string | null;
}

/** The words of a catalogue key; null when the catalogue has none (a key is never shown). */
const words = (key: string): string | null => (i18n.exists(key) ? i18n.t(key as unknown as 'app.name') : null);

/**
 * A ListViewDef.groupLabel for the codes no status chip names: the group-by -> where the catalogue keeps its words, e.g.
 * { method: 'compta:money.method' } reads "compta:money.method.cheque". Any other group keeps the server's label.
 */
export function codeGroups(catalogue: Readonly<Record<string, LabelKey>>): NonNullable<ListViewDef['groupLabel']> {
  return (groupBy, key, label) => (key !== null && catalogue[groupBy] ? words(`${catalogue[groupBy]}.${key}`) : null) ?? label;
}

/** What a group is called on screen; null = the group without a value ("Aucun"). */
export function groupLabel(def: GroupedList, groupBy: string | null, g: Group): string | null {
  if (groupBy === null) return g.label;
  const label = def.groupLabel ? def.groupLabel(groupBy, g.key, g.label) : g.label;
  // a label that is not the key is already words: a record's name, or the definition's
  if (g.key === null || (label !== null && label !== g.key)) return label;
  const badge = def.columns.find((c) => c.id === groupBy)?.badge?.({ [groupBy]: g.key } as never);
  return (badge && (badge.text ?? words(badge.labelKey))) ?? label;
}

/**
 * The group-by of the groups on screen. While another grouping loads, the last answer stays (keepPrevious): its groups are
 * still those of the previous group-by, and are named by it. (State set while rendering: React's own pattern for a value
 * kept from an earlier render; it stops as soon as both are equal.)
 */
export function useShownGroupBy(groupBy: string | null, answer: { isSuccess: boolean; isPlaceholderData: boolean }): string | null {
  const [shown, setShown] = useState(groupBy);
  if (!answer.isSuccess || answer.isPlaceholderData || shown === groupBy) return shown;
  setShown(groupBy);
  return groupBy;
}
