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
  'payroll.view',
  'payroll.prepare',
  'payroll.check',
  'payroll.post',
  'payroll.pay',
  'payroll.declare',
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
  'contracts.view',
  'contracts.manage',
  'contracts.post',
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
  'cheques.prepare',
  'cheques.issue',
  'cash_forecast.manage',
  'expenses.draft',
  'expenses.view',
  'expenses.confirm',
  'vat.view',
  'users.manage',
  'chatter.post',
  'pricelists.manage',
  'credit.manage',
  'sales.own',
  'connectors.link',
  // 0115 Boîte de réception: send papers, open the inbox, process its items; 1221 manage upload links
  'inbox.submit',
  'inbox.view',
  'inbox.process',
  'inbox.manage',
  'crm.view',
  'crm.view_all',
  'crm.manage',
  'crm.configure',
  // 0195 Imports Excel / CSV (the "Importer" button)
  'data.import',
  // 0230 the ledger (comptabilité: grand livre, périodes)
  'ledger.view',
  'ledger.post_manual',
  'ledger.setup',
  'periods.close',
  // sage-task-3
  'bank.view', 'bank.import', 'bank.reconcile',
  // W5-7 (1250)
  'portal.manage',
  // W5-3 (1200)
  'collection.view', 'collection.send',
  // 1300: propose a customer payment (Mosaid IA draft)
  'payments.propose',
  // 1400: Calculateur de devis (quantities; costs, margins, prices; formulas and templates)
  'calc.use', 'calc.price', 'calc.templates',
  // 1628 Messages (team_chat.monitor: read every chat, each look logged)
  'team_chat.use', 'team_chat.monitor',
] as const;
export type PermissionCode = (typeof PERMISSION_CODES)[number];

export type PermissionNeeds = readonly (PermissionCode | readonly PermissionCode[])[];
export const RECEIPT_DRAFT_NEEDS = [['purchases.draft', 'purchases.manage']] as const;

/** Top-level needs are all required. A nested group accepts any of its alternatives. */
export function grants(granted: ReadonlySet<string>, needs: PermissionNeeds): boolean {
  return needs.every((n) => typeof n === 'string' ? granted.has(n) : n.some((code) => granted.has(code)));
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
