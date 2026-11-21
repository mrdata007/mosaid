READY R2-T05-001 [S2] Reject inactive locations inside app._post_stock_movement for document postings
Branch: gemini/fix-R2-T05-001   Commit: 3c6259157b389dabe96715ff6c5a92972cb94c3a   Based on main: 5a429eb
Migration: 0407_stock_post_active_location
Root cause: `0236_stock_reject_inactive_locations.sql` (T05-002) only guarded the 4 direct stock ops and did not check `locations.active` inside `app._post_stock_movement` (`0023_project_lifecycle.sql`), allowing document postings (`post_invoice`, `confirm_supplier_invoice`, `post_delivery_note`, `post_receipt`, `post_delivery_return`) to move stock into/out of archived locations.
Fix: `db/migrations/0407_stock_post_active_location.sql` restates `app._post_stock_movement` with `locations.active = true` enforcement (raising `invalid_movement`, matching `0236`). Historical reversals (`app._reverse_stock_movement`) and delivery cancellations on now-inactive locations remain unaffected. Bumped `api/test/health.test.ts`.
Tests: new suite in `db/test/stock-prod-ops.test.ts` (14/14); db 87/87 across 5 suites (`stock-prod-ops`, `delivery-returns`, `stock`, `stock-corrections`, `invoices`), api 15/15 (`stock-writes`, `health`), tsc clean.
Risk: Low — only blocks new stock movements on deactivated locations; reversals stay allowed.
