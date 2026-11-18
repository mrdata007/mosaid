// The explicit list of read ops (no write), shared by registry-meta.test.ts (a read needs no app.*
// write call) and setup-ops.test.ts (a read runs for a read-only company, 0060).
// An op is a read when its name starts with one of these; everything else is a write.
export const READ_PREFIXES = ['me.', 'devices.list', 'plan.status'];
// Task 4 reads (fixed SELECTs on tables under RLS, or on an app.* read function).
export const READ_OPS = new Set([
  'people.list',
  'roles.list',
  'roles.assignable',
  'employees.faces',
  'employees.list',
  'units.list',
  'items.list',
  'locations.list',
  'products.list',
  'runs.open',
  'usages.to_confirm',
  'files.get',
  // Plan 4b S1
  'customers.list',
  'checks.waiting',
  'vat.rates',
  'quotes.list',
  'quotes.get',
  'orders.list',
  'orders.get',
  // Plan 4b S2 + aggregates
  'deliveries.list',
  'deliveries.get',
  'invoices.list',
  'invoices.get',
  'quotes.aggregate',
  'orders.aggregate',
  'quotes.calendar',
  'quotes.margin_analysis',
  // Plan 4b W12a chatter reads
  'chatter.summary',
  'chatter.thread',
  'activities.for_record',
  'activities.mine',
  'activities.my_summary',
  'activity_types.list',
  'followers.list',
  'members.pick',
  // Plan 4b V9 (internal, PDF route)
  'documents.legal',
  // Comptabilité reads
  'payments.list',
  'supplier_payments.list',
  'payments.get',
  'supplier_payments.get',
  'bills.list',
  'bills.get',
  'receivables.aging',
  'payables.aging',
  'vat.summary',
  'cash.registers',
  // Achats reads
  'suppliers.list',
  'purchase_orders.list',
  'purchase_orders.get',
  'receipts.list',
  'receipts.get',
  'purchase_orders.remaining',
  // Inventaire + Fabrication reads
  'stock.on_hand',
  'stock.items',
  'stock.reorder',
  'stock.moves',
  'transfers.list',
  'batches.list',
  'batches.suggest',
  'runs.list',
  'runs.get',
  'products.get',
  // Plan 4b verdict V4 (Brief A)
  'customers.get',
  'orders.calendar',
  // Plan 4b V6 Produits
  'items.get',
  // Drive (0064)
  'drive_folders.list',
  'drive_folders.get',
  'drive_documents.list',
  'drive_documents.aggregate',
  'drive_documents.get',
  'drive_versions.list',
  'drive_tags.list',
  'drive_events.list',
  'drive.usage',
  'drive.record_documents',
  // A3b (0076)
  'invoices.aggregate',
  'checks.get',
  'suppliers.get',
  'accounting.dashboard',
  // A3c Achats reads
  'purchase_orders.kpis',
  'purchase_orders.aggregate',
  'purchase_orders.calendar',
  'items.purchase_history',
  // Chantiers (0079)
  'chantiers.list',
  'chantiers.aggregate',
  'chantiers.get',
  'chantiers.progress',
  'project_lots.list',
  'site_requests.list',
  'site_requests.get',
  // Voice (0110)
  'voice.status',
]);
export const isRead = (name: string) => READ_OPS.has(name) || READ_PREFIXES.some((p) => name.startsWith(p));
