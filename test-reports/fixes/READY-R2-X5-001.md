READY R2-X5-001 [S2] Gate price and bank tables in audit_read_rules and mask bank_account RIB in audit triggers
Branch: gemini/fix-R2-X5-001   Commit: c2f855243b3793a0a341e05042f785a398dfa16f   Based on main: 5a429eb
Migration: 0409_audit_read_rules_and_rib_mask
Root cause: `public.audit_read_rules` (`0261`) omitted purchase-price, sale-price, and bank tables, allowing `audit.view` readers without `purchase_prices.view`, `sale_prices.view`, or `cash.manage` to inspect those rows; `company_legal_details` and `bank_deposits` also audited plaintext `bank_account` RIB via `app.audit_row()`.
Fix: `db/migrations/0409_audit_read_rules_and_rib_mask.sql` adds 11 rules to `public.audit_read_rules`, updates `app.audit_row_masked()` to fall back to `company_id` for company-keyed tables without `id`, and switches `company_legal_details` and `bank_deposits` audit triggers to `app.audit_row_masked('bank_account')` (`[masqué]`). Did not touch `employees` (Codex 0263). Updated `db/test/audit.test.ts` and `api/test/health.test.ts`.
Tests: new tests in `db/test/audit-privacy.test.ts` (6/6); `db/test/audit.test.ts` (9/9), `db/test/bank-accounts.test.ts` (3/3 +1 skipped), `api/test/health.test.ts` (5/5), tsc clean.
Risk: Low — strictly tightens audit log privacy for non-privileged `audit.view` readers and masks RIBs in new audit entries.
