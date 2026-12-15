// The app's menu row (Navbar AppSections): which entry is the current screen's, kept in the row and marked current.

/** The entry of the current screen: its own action, or the group that holds it. */
export function activeSection(sections: readonly { action?: string; children?: readonly { action?: string; children?: readonly unknown[] }[] }[], action: string | undefined): number {
  if (!action) return -1;
  const holds = (node: { action?: string; children?: readonly unknown[] }): boolean =>
    node.action === action || (node.children ?? []).some((child) => holds(child as { action?: string; children?: readonly unknown[] }));
  return sections.findIndex(holds);
}
