// Permission codes the database knows (copy of db/src/permissions.ts; a test keeps them equal).
// Screens appear from these codes only (me.permissions), never from a role name (plan, global constraints).
export const PERMISSION_CODES = [
  'company.edit',
  'catalog.edit',
  'numbering.view',
  'stock.view_movements',
  'stock.post',
  'stock_value.view',
  'purchase_prices.view',
  'employees.view',
  'employees.edit',
  'wages.view',
  'wages.edit',
  'production.draft',
  'production.manage',
  'production.confirm',
  'sale_prices.view',
  'projects.manage',
  'projects.assign_run',
  'costs.view',
  'costs.edit',
  'ai_log.view',
  'audit.view',
  'stock.correct',
  'projects.close',
  'partners.view',
  'partners.edit',
  'text.check',
  'purchases.draft',
  'purchases.view',
  'purchases.manage',
  'purchases.post',
  'sales.view',
  'sales.manage',
  'sales.post',
  'cash.view',
  'cash.manage',
  'payments.view',
  'payments.record',
  'supplier_payments.view',
  'supplier_payments.record',
  'expenses.draft',
  'expenses.view',
  'expenses.confirm',
  'vat.view',
  'users.manage',
] as const;
export type PermissionCode = (typeof PERMISSION_CODES)[number];

/** All of `needs` granted. */
export function grants(granted: ReadonlySet<string>, needs: readonly PermissionCode[]): boolean {
  return needs.every((n) => granted.has(n));
}
