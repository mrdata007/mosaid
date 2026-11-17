// Permission catalogue and template roles (Plan 2b, D1). The same list lives in table `permissions`
// (migration 0012); test/permissions.test.ts keeps the two exactly equal.
//
// LATER PLANS: never write a role name in SQL — add a permission here AND in a migration.
// A new code is held by the owner role only until the CEO ticks it for another role.
import type { Role } from './seed.js';

export interface Permission {
  code: string;
  /** Codes added automatically with this one (granting it without them would leak). */
  requires: readonly string[];
  /** May sit on a draft_only role (shared shop phone). */
  shopSafe: boolean;
}

export const PERMISSIONS: readonly Permission[] = [
  { code: 'company.edit', requires: [], shopSafe: false },
  { code: 'devices.manage', requires: [], shopSafe: false },
  { code: 'catalog.edit', requires: [], shopSafe: false },
  { code: 'numbering.view', requires: [], shopSafe: false },
  { code: 'stock.view_movements', requires: [], shopSafe: true },
  { code: 'stock.post', requires: ['stock.view_movements'], shopSafe: false },
  { code: 'stock_value.view', requires: ['purchase_prices.view'], shopSafe: false },
  { code: 'purchase_prices.view', requires: [], shopSafe: false },
  { code: 'employees.view', requires: [], shopSafe: false },
  { code: 'employees.edit', requires: ['employees.view'], shopSafe: false },
  { code: 'wages.view', requires: ['employees.view'], shopSafe: false },
  { code: 'wages.edit', requires: ['wages.view'], shopSafe: false },
  { code: 'production.draft', requires: [], shopSafe: true },
  // Closing a run posts its finished goods (migration 0021).
  { code: 'production.manage', requires: ['stock.post'], shopSafe: false },
  // Confirming a usage line posts stock (migration 0017).
  { code: 'production.confirm', requires: ['stock.post'], shopSafe: false },
  { code: 'sale_prices.view', requires: [], shopSafe: false },
  { code: 'projects.manage', requires: ['sale_prices.view'], shopSafe: false },
  { code: 'projects.assign_run', requires: [], shopSafe: false },
  { code: 'costs.view', requires: ['wages.view', 'purchase_prices.view', 'sale_prices.view'], shopSafe: false },
  { code: 'costs.edit', requires: ['costs.view'], shopSafe: false },
  { code: 'ai_log.view', requires: [], shopSafe: false },
  { code: 'audit.view', requires: ['costs.view', 'stock_value.view'], shopSafe: false },
  // Plan 3 (0020): value-only revaluation and reversal of stock movements.
  { code: 'stock.correct', requires: ['stock.post', 'stock_value.view'], shopSafe: false },
  // Plan 3 (0023): close, cancel and reopen projects.
  { code: 'projects.close', requires: ['projects.manage'], shopSafe: false },
  // Plan 3 (0024): customers / suppliers, the Checker's text checks.
  { code: 'partners.view', requires: [], shopSafe: false },
  { code: 'partners.edit', requires: ['partners.view'], shopSafe: false },
  { code: 'text.check', requires: ['partners.view'], shopSafe: false },
  // Plan 3 (0025): buying. The draft code is shop-safe (photo + quantities, never a price).
  { code: 'purchases.draft', requires: [], shopSafe: true },
  { code: 'purchases.view', requires: ['purchase_prices.view', 'partners.view'], shopSafe: false },
  { code: 'purchases.manage', requires: ['purchases.view'], shopSafe: false },
  { code: 'purchases.post', requires: ['purchases.manage', 'stock.post'], shopSafe: false },
  // Plan 3 (0028): quotes, sales orders, delivery notes (and invoices, 0029).
  { code: 'sales.view', requires: ['sale_prices.view', 'partners.view'], shopSafe: false },
  { code: 'sales.manage', requires: ['sales.view'], shopSafe: false },
  { code: 'sales.post', requires: ['sales.manage', 'stock.post'], shopSafe: false },
  // Plan 3 (0032): cash registers, cash ledger, manual bank balance.
  { code: 'cash.view', requires: [], shopSafe: false },
  { code: 'cash.manage', requires: ['cash.view'], shopSafe: false },
  // Plan 3 (0033): payments, allocations, aging.
  { code: 'payments.view', requires: ['sales.view'], shopSafe: false },
  { code: 'payments.record', requires: ['payments.view'], shopSafe: false },
  { code: 'supplier_payments.view', requires: ['purchases.view'], shopSafe: false },
  { code: 'supplier_payments.record', requires: ['supplier_payments.view'], shopSafe: false },
  // Plan 3 (0034): expenses by photo (the draft code is shop-safe), monthly TVA summary.
  { code: 'expenses.draft', requires: [], shopSafe: true },
  { code: 'expenses.view', requires: [], shopSafe: false },
  { code: 'expenses.confirm', requires: ['expenses.view'], shopSafe: false },
  { code: 'vat.view', requires: ['sales.view', 'purchases.view', 'expenses.view'], shopSafe: false },
];

export const PERMISSION_CODES: readonly string[] = PERMISSIONS.map((p) => p.code);

const OFFICE = [
  'catalog.edit',
  'numbering.view',
  'stock.view_movements',
  'stock.post',
  'employees.view',
  'employees.edit',
  'wages.view',
  'wages.edit',
  'production.draft',
  'production.manage',
  'production.confirm',
  'sale_prices.view',
  'projects.manage',
] as const;

/**
 * What each template role holds when a company is created (app.create_template_roles).
 * `owner` lists every code because is_owner means "everything"; in the database the owner role
 * has NO role_permissions rows (so it can never be incomplete).
 * Admin = office + purchase prices; stock value and profit are NOT ticked by default [Ali 2026-11-17].
 */
export const TEMPLATE_ROLES: Record<Role, readonly string[]> = {
  owner: PERMISSION_CODES,
  admin: [
    ...OFFICE,
    'purchase_prices.view',
    'partners.view',
    'partners.edit',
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
  ],
  // Office = sales + invoices + customer payments [DECISIONS 2026-11-17 defaults].
  office: [
    ...OFFICE,
    'partners.view',
    'partners.edit',
    'purchases.draft',
    'sales.view',
    'sales.manage',
    'sales.post',
    'cash.view',
    'payments.view',
    'payments.record',
    'expenses.draft',
  ],
  checker: ['numbering.view', 'stock.view_movements', 'employees.view', 'sale_prices.view', 'partners.view', 'text.check', 'sales.view'],
  worker: ['production.draft'],
  warehouse: ['production.draft', 'stock.view_movements', 'purchases.draft'],
  rep: ['production.draft'],
  driver: ['production.draft', 'expenses.draft'],
};

/** Template roles created with draft_only = true (may be used by a shared shop phone). */
export const DRAFT_ONLY_TEMPLATES: readonly Role[] = ['worker', 'warehouse'];
