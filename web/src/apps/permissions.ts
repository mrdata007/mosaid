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
  'drive.view',
  'drive.upload',
  'drive.manage',
  'sites.view',
  'sites.view_all',
  'sites.manage',
  'site_requests.draft',
  'tasks.manage',
  'timesheets.log',
  'timesheets.approve',
  'attendance.draft',
  'attendance.approve',
  'tenders.view',
  'tenders.manage',
  'tenders.submit',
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
  'chatter.post',
  'pricelists.manage',
  'connectors.link',
] as const;
export type PermissionCode = (typeof PERMISSION_CODES)[number];

/** All of `needs` granted. */
export function grants(granted: ReadonlySet<string>, needs: readonly PermissionCode[]): boolean {
  return needs.every((n) => granted.has(n));
}

/**
 * A link (e.g. a smart button's `to`) to a screen the person may not open: drawn without its link (inert),
 * never a click that lands on a refused page. `needs` = the target action's rights.
 */
export function linkAllowed<T extends { to?: string; needs?: readonly PermissionCode[]; inert?: boolean }>(b: T, granted: ReadonlySet<string>): T {
  if (!b.to || grants(granted, b.needs ?? [])) return b;
  const { to: _to, ...rest } = b;
  return { ...rest, inert: true } as T;
}
