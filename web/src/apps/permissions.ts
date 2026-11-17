// Permission codes the database knows (db/migrations: permission catalogue). Screens appear from these
// codes only (me.permissions), never from a role name (plan, global constraints).
export const PERMISSION_CODES = [
  'costs.edit',
  'costs.view',
  'partners.edit',
  'partners.view',
  'purchases.draft',
  'purchases.manage',
  'purchases.post',
  'purchases.view',
  'sales.manage',
  'sales.post',
  'sales.view',
  'stock.correct',
  'stock.post',
  'stock.view_movements',
  'users.manage',
  'wages.edit',
  'wages.view',
] as const;
export type PermissionCode = (typeof PERMISSION_CODES)[number];

/** All of `needs` granted. */
export function grants(granted: ReadonlySet<string>, needs: readonly PermissionCode[]): boolean {
  return needs.every((n) => granted.has(n));
}
