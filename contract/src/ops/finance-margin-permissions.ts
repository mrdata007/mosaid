// The shell checks access before loading the margin report and its schemas.
export const marginPermissions = [
  'cash.view', 'payments.view', 'supplier_payments.view', 'sales.view', 'sale_prices.view',
  'purchases.view', 'purchase_prices.view', 'expenses.view', 'costs.view',
] as const;
