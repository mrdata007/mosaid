READY R2-T15-001 [S2] Enforce live revision check on tender_bid, guarantee, and company_qualification approvals without expectedRev
Branch: gemini/fix-R2-T15-001   Commit: e358303b0e1e9190e5434c822ddda9605857bebb   Based on main: 5a429eb
Migration: 0408_checks_decide_live_rev
Root cause: `app.decide_text_check_at` (`0232_supplier_invoice_check_rev.sql`) checked live revisions for `tender_bid`, `guarantee`, and `company_qualification` only when `p_expected_rev IS NOT NULL`, allowing stale approvals when `expectedRev` was omitted or when `app.decide_text_check` was called directly.
Fix: `db/migrations/0408_checks_decide_live_rev.sql` updates `app.decide_text_check_at` to lock and verify live revision whenever `p_approve IS TRUE OR p_expected_rev IS NOT NULL` (preserving `0231` four-eyes and rejecting without `expectedRev`), and adds `BEFORE UPDATE OF status` trigger `text_checks_live_rev_stale` as a DB-level backstop for direct SQL calls. Bumped `api/test/health.test.ts`.
Tests: new tests in `db/test/tenders-mp1b.test.ts` (11/11) and `api/test/tenders-mp1b.test.ts` (9/9); db 76/76 across 4 suites, api 45/45 across 5 suites, tsc clean.
Risk: Low — matches `supplier_invoice` behavior from `0232`; rejections without `expectedRev` remain allowed.
