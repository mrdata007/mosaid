# READY-ledger.md

- **Branch:** `gemini/ledger-integrate` (merged with latest `origin/main` @ `aab6d55`)
- **Source:** `origin/night-shift/2026-11-20-ledger` (`82da2d0`; verified all 12 sub-branches `-t4`..`-t16` have 0 commits ahead of `82da2d0`) + Codex review (`codex/ledger-review` @ `7ebc0a08`) fixes in `0314_ledger_review_fixes.sql`
- **Plan:** `docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md` updated to **Revision 6 (as built)** with renumbered migrations `0300`–`0314`
- **Untouched per rules:** `api/test/health.test.ts`, `STATUS.md`, `DECISIONS.md`, `db/README.md`, `main`

---

## 1. Migration Map (`0230`–`0243` → `0300`–`0314`)

| Old (`night-shift/2026-11-20-ledger`) | New (`gemini/ledger-integrate`) | Purpose |
|---|---|---|
| `0230_ledger_core.sql` | `0300_ledger_core.sql` | Ledger core (accounts, journals, entries, lines, balance guard, checks, permissions) |
| `0231_cgnc_chart.sql` | `0301_cgnc_chart.sql` | CGNC chart of accounts per company (~835 accounts + 4 technical accounts) |
| `0232_ledger_rules.sql` | `0302_ledger_rules.sql` | Posting rules and frozen item natures |
| `0233_ledger_post_sales.sql` | `0303_ledger_post_sales.sql` | Sales posting (invoices, credit notes, holdbacks) |
| `0234_ledger_post_purchases.sql` | `0304_ledger_post_purchases.sql` | Purchases posting (supplier bills, expenses) |
| `0235_ledger_post_treasury.sql` | `0305_ledger_post_treasury.sql` | Treasury posting (payments, cheques, LCN, cash, withholding) |
| `0236_ledger_post_stock.sql` | `0306_ledger_post_stock.sql` | Stock posting (monthly at lock or per-movement option) |
| `0237_ledger_activation.sql` | `0307_ledger_activation.sql` | Books start, activation, carry-in, replay, pause / resume |
| `0238_ledger_periods.sql` | `0308_ledger_periods.sql` | Fiscal months, legal numbering, year close, à-nouveaux |
| `0239_ledger_manual.sql` | `0309_ledger_manual.sql` | Manual ledger entries and reversals |
| `0240_ledger_reports.sql` | `0310_ledger_reports.sql` | Reports (balance, grand livre, journals, bilan, CPC) |
| `0241_ledger_vat.sql` | `0311_ledger_vat.sql` | VAT return, relevé des déductions, CSV, declaration, settings history |
| `0242_expense_cash_events.sql` | `0312_expense_cash_events.sql` | Expense & cash replay-safe `*_once` wrappers |
| `0243_ledger_checks_union.sql` | `0313_ledger_checks_union.sql` | Unified `app.ledger_checks` across all areas |
| *(review fix)* | `0314_ledger_review_fixes.sql` | Codex independent review (`7ebc0a08`) fixes for Findings 1–5 |

---

## 2. Codex Independent Review (`7ebc0a08`) — All 7 Findings FIXED

| # | Severity | Finding | Status | Fix | Tests |
|---:|---|---|---|---|---|
| **1** | Blocker | Instalments can declare more VAT than the whole invoice | **FIXED** | `0314_ledger_review_fixes.sql`: `_ledger_vat_sales` and `_ledger_vat_ded_rows` compute exact cumulative VAT entitlement from cumulative settled amounts, bounded by invoiced/billed VAT (`least(v_vp, greatest(0, round(v_tot_a::numeric * v_vp / v_tp)::bigint))`), emitting only the delta from prior declarations. Updated `db/test/ledger-vat.test.ts:409` (`3809` → `3810`, exact cumulative rounding, life total `200000`). | `db/test/ledger-review-fixes.test.ts` (3 tests: Codex 9×3+1×3 Jan/Feb sales repro, multi-rate 20%+10% sales, purchases 9×3+1×3 + cancellation reversal) + `db/test/ledger-vat.test.ts` (47/47) |
| **2** | Blocker | Return reverses the wrong revenue/purchase account after rule change | **FIXED** | `0314_ledger_review_fixes.sql`: `_ledger_lines_invoice` and `_ledger_lines_supplier_invoice` look up the original posted ledger entry for linked credit notes (`reason <> 'discount'`) and reuse its exact original accounts (`customer`/`supplier`, revenue/purchase, VAT) and `project_id` (both full and partial returns). Commercial discounts (`reason = 'discount'`) keep their separate discount accounts. | `db/test/ledger-review-fixes.test.ts` (2 tests: sales partial+remaining return after `sales_no_item` 7124→7111 change + commercial discount 7129; supplier partial return after `purchase_no_item` rule change) |
| **3** | Blocker | Audit history discloses restricted ledger data (`vat_returns`, withholdings, etc.) | **FIXED** | `0314_ledger_review_fixes.sql`: registered all 14 audited ledger tables (`ledger_accounts`, `ledger_journals`, `fiscal_years`, `fiscal_periods`, `ledger_settings`, `ledger_account_rules`, `ledger_item_natures`, `ledger_document_options`, `ledger_line_accounts`, `ledger_vat_withholdings`, `ledger_activations`, `ledger_opening_vat`, `ledger_vat_settings_history`, `vat_returns`) in `public.audit_read_rules` with `permission_code = 'ledger.view'`. Also tightened finance-role assertion in `db/test/ledger-core.test.ts:418`. | `db/test/ledger-review-fixes.test.ts` (SQL allowed/denied roles) + `api/test/ledger-ops.test.ts` (Finding 3 audit API probe for allowed owner vs denied `audit.view`-only role) |
| **4** | Blocker | Later cancellation rewrites cash VAT ceiling for an earlier month | **FIXED** | `0314_ledger_review_fixes.sql`: added `app._ledger_vat_cash_over(..., p_as_of date)` filtering cash payments by `eff <= p_as_of AND (ended IS NULL OR ended > p_as_of)` and cash expenses by `expense_date <= p_as_of AND (confirmed OR cancel_day > p_as_of)`; wired into `_ledger_vat_ded_rows` for both bills and expenses. | `db/test/ledger-review-fixes.test.ts` (open historical March report stays 83,333 after later cancellation; cancellation month after frozen March recognises −80,000 + 36,667 = −43,333) |
| **5** | High | API can execute an activation D6 reserves for the CLI | **FIXED** | `0314_ledger_review_fixes.sql`: added `ledger_settings.cli_activation_required`, `app._ledger_requires_cli_activation` (flag OR >3,000 post-start replayable events), and up-front `ledger_cli_required` guard in `app.ledger_activate` BEFORE any work when `app.ledger_cli <> 'on'` (dry-runs >10 s also set `cli_activation_required = true`). `api/src/cli/ledger-activate.ts` sets `app.ledger_cli = 'on'`; `api/src/executor.ts` sets `app.ledger_cli = 'off'`. | `db/test/ledger-review-fixes.test.ts` (SQL refusal with 0 fiscal years/activations created, CLI flag succeeds) + `api/test/ledger-ops.test.ts` (both `ledger.activate_check` and `ledger.activate` return `409 ledger_cli_required` up front; CLI succeeds) |
| **6** | High | 3 TODO report reconciliations and unfinished web screens | **FIXED** | Completed all 3 TODO reconciliations in `db/test/ledger-reports.test.ts` against a real replayed dossier (3421 closing = `ledger_checks` receivables, full activation replay bilan/CPC balance, CPC net result = `close_fiscal_year_once` 1191 posting + 2026 opening AN). Kept all CGNC ledger web screens hidden in pilot/prod (`replicaOnly: true`, showing "not built" in replica mode) and documented explicitly in `web/src/apps/registry.ts`. | `db/test/ledger-reports.test.ts` (31/31 passed, 0 TODOs) |
| **7** | Medium | Large aggregate totals fail API safe-integer validation (`output_mismatch`) | **FIXED** | Exact base-10 string centimes wire format (`ExactCentimes = z.string().regex(/^-?\d+$/)` in `contract/src/ops/ledger.ts`, SQL `::text` casts in `api/src/registry/ledger.ts`) for all aggregate report & check outputs (`account_lines`, `trial_balance`, `partner_ledger`, `balance_sheet`, `cpc`, `vat_return`, `checks`, `partner_checks`, `close_checklist`). | `api/test/ledger-ops.test.ts` (Finding 7: 91 postings of `100_000_000_000_000` centimes = `"9100000000000000"` > `Number.MAX_SAFE_INTEGER` succeed through `trial_balance`, `account_lines`, and `balance_sheet`) |

---

## 3. Verification & Test Numbers (PostgreSQL 16 + PGlite)

- **Typecheck (`tsc --noEmit`):** `contract` PASS · `db` PASS · `api` PASS (0 errors).
- **`contract` (`vitest run`):** 26/26 files, **228/228 passed**.
- **`db` on PostgreSQL 16 (`TEST_DATABASE_URL`, Docker `postgres:16`):**
  - All 19 ledger, chart, expense/cash, audit-privacy & permission suites: **415/415 passed, 0 TODOs** (including all 3 PG16 concurrency suites: `ledger-periods.concurrent`, `ledger-activation.concurrent`, `ledger-manual.concurrent`, plus `ledger-review-fixes` 8/8, `ledger-reports` 31/31, `ledger-vat` 47/47, `ledger-activation` 41/41, `ledger-core` 29/29).
  - Security & meta suites (`permission-matrix` 19, `audit` 9, `permission-meta` 13, `rls-meta` 7): **4/4 files, 48/48 passed**.
- **`db` on PGlite:** `ledger-review-fixes` (8), `ledger-reports` (31), `ledger-core` (29), `audit-privacy` (5): **4/4 files, 73/73 passed**.
- **`api` on PostgreSQL 16 (`TEST_DATABASE_URL`, Node `v24.22.3`):**
  - `ledger-ops` (31/31, including Findings 3, 5, 7), `setup-ops` (26/26 — full 14-role × all-ops matrix + shop probe + plan gates), `ledger-errors` (10/10), `registry-meta` (7/7): **4/4 files, 74/74 passed**.
- **`api` on PGlite (Node `v24.22.3`):**
  - `ledger-ops` (31), `expense-cash-ops` (13), `audit-privacy` (2), `health` (5), `bigint-columns` (1): **5/5 files, 52/52 passed**.

---

## 4. Open Accounting Questions for a Moroccan Accountant (Do Not Guess — Needs Written Sign-Off Before Pilot Go-Live)

Carried directly from the plan's "Back to the accountant" register (unsigned advice of 2026-11-20 in `docs/research/2026-11-20-expert-comptable-reponses.md` + `docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md`):

1. **Technical opening account (`8900` vs `8901`):** Official published CGNC class 8 stops at 8100–8800. Mosaid uses technical account `8900 Bilan d'ouverture` (outside liasse, must balance to `0,00` before first year close). Confirm `8900` or specify preferred account number.
2. **À-nouveaux entry format:** At year close, Mosaid zeroes balance-sheet accounts on the last day and posts a numbered opening entry in journal `AN` on day 1 of the next fiscal year (with partner detail), without pivot accounts `8901`/`8902`. Confirm suitability for tax audit (Loi 9-88) and Simpl-IS export.
3. **Final accounts for cash count differences:** Differences are parked in `3497`/`4497` as advised. In our CGNC table, `6585` = bad debts, `7586` = gifts/donations received, and `6588`/`7588` = other non-current prior-year items. Which final accounts should be proposed when clearing `3497`/`4497`?
4. **Cash VAT deduction ceiling (CGI Art. 106-II — 5 000 DH TTC/day, 50 000 DH TTC/month per supplier):** Beyond the threshold, is only the excess fraction's VAT non-deductible (current default) or the entire VAT of the affected payments?
5. **Gifts threshold (CGI Art. 106-I — 100 DH TTC):** Confirm whether the 100 DH TTC cap applies to VAT or only to IS, and sign off on the exact list of expense categories defaulted to `vat_deductible = false`.
6. **VAT withholding at source (RAS TVA, CGI Art. 117-IV & V) scope:** On a public **works** contract (`marché de travaux`), confirm whether a décompte withholding line is legally a VAT withholding (Art. 117-IV vs V-a/b/c). Currently Mosaid codes no rate and records only the certificate amount, date, and reference.
7. **VAT withholding as payer (Art. 117-IV):** Does the pilot company itself need to withhold VAT from suppliers lacking a tax-regularity certificate (not in v1)?
8. **Simpl-TVA Relevé des déductions XML spec:** Provide the official DGI XML specification (and payment-method table 1–7) so CSV export can be upgraded to native Simpl-TVA XML.
9. **Customer advances (`4421`):** VAT is declared on receipt via `34582` at the payment's rate and reversed on invoice allocation; balance reclass `3421 -> 4421` runs at month-end (reversed next day) rather than intraday. Confirm sufficiency.
10. **Monthly stock variation default (`31xx` vs `6114`/`6124x`/`7132x`):** Confirm monthly CMUP variation at month lock as default with `per_move` kept as a per-company option.
11. **Expenses & cheque/LCN VAT deduction date:** Confirm expenses are deducted on their payment date (always paid same day in Mosaid) and cheques/LCN on bank debit date (with "deposit in same month" tolerance disabled by default).
12. **Marché penalties, retenue de garantie, & scrap PV:** Confirm VAT on penalty-offset portion declared on first décompte settlement, `3423` TTC for retenue de garantie (VAT on release), and whether Mosaid needs a field for the bailiff's destruction report (PV) reference on scrapped stock.
13. **Supplier discounts outside merchandise/materials:** For a discount on rent (`6131`), transport (`6142`), or fixed assets, confirm default account (`6129`, original account, or `6139`/`6149`).
14. **Default unmapped expense account (`61251`):** `61251` is water/electricity in CGNC; confirm keeping `61251` as fallback (with warning check `expenses_on_default_account`) or blocking expense confirmation until the category has an account.
15. **Written sign-off on the full CGNC CSV (`db/data/cgnc.csv`, ~835 accounts) and D4 posting table** before activating the ledger on any live pilot company.
