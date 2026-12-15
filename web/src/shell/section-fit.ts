// The app's menu row (nav.design-path, desktop >= 64rem): one row, never a ragged second line. The entries that do not
// fit go into « Plus », in their order; the entry of the current screen always stays in the row (owner 2026-12-15:
// with 11 entries in Marchés publics the row wrapped and the back chevron and « Applications » sat between two lines).

/**
 * Which entries stay in the row. `widths` in order, `room` the row's width, `more` the « Plus » button's width, `gap`
 * between entries, `active` the current screen's entry (-1 when none). Returns the indexes kept in the row, in order;
 * all of them when everything fits.
 */
export function fitSections(widths: readonly number[], room: number, more: number, gap: number, active: number): number[] {
  const all = widths.map((_, i) => i);
  const span = (list: readonly number[]) => list.reduce((sum, i, n) => sum + widths[i]! + (n ? gap : 0), 0);
  if (span(all) <= room + 0.5) return all;
  const budget = room - more - gap;
  const kept: number[] = [];
  for (const i of all) {
    if (span([...kept, i]) > budget + 0.5) break;
    kept.push(i);
  }
  if (active >= 0 && active < widths.length && !kept.includes(active)) {
    while (kept.length && span([...kept, active]) > budget + 0.5) kept.pop();
    kept.push(active);
  }
  return kept;
}

/** The entry of the current screen: its own action, or the group that holds it. */
export function activeSection(sections: readonly { action?: string; children?: readonly { action?: string; children?: readonly unknown[] }[] }[], action: string | undefined): number {
  if (!action) return -1;
  const holds = (node: { action?: string; children?: readonly unknown[] }): boolean =>
    node.action === action || (node.children ?? []).some((child) => holds(child as { action?: string; children?: readonly unknown[] }));
  return sections.findIndex(holds);
}
