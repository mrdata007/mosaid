READY R2-T02-001 [S1] Credit notes with return_to mint phantom stock on undelivered or partially-delivered order invoices
Branch: gemini/fix-R2-T02-001   Commit: 99194f5a81fc86aac4c0d8a4f19532670e975f48   Based on main: 5a429eb
Migration: 0403_credit_note_delivered_ceiling
Root cause: `app.tg_credit_after_return()` (`0168_delivery_returns.sql`) guarded the delivered-quantity ceiling with `IF v_ret > 0 AND ...`, skipping it whenever no bon de retour existed; `app.post_credit_note` also did not re-check delivered quantities under lock at posting time.
Fix: `db/migrations/0403_credit_note_delivered_ceiling.sql` removes the `v_ret > 0` gate so order-linked credit notes with `return_to IN ('stock', 'damaged')` are always capped at `delivered - returned - other_stock_credit_notes` (while `return_to IS NULL` billing-only credits and counter-sale invoices stay unaffected), and `app.post_credit_note` locks `sales_order_lines` and re-verifies before posting stock returns. Bumped `api/test/health.test.ts`.
Tests: new `db/test/delivery-returns.test.ts` (0-delivered refusal, partial-delivered ceiling, billing-only allowance, post after delivery cancel); db 160/160 across 9 sales/returns/money suites, api 10/10 (`health`, `delivery-returns-flow`), tsc clean.
Risk: Low — only affects order-linked credit notes requesting physical stock returns (`return_to IN ('stock', 'damaged')`).
