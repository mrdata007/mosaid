# READY-ledger.md

- **Branch:** `gemini/ledger-integrate` (cut from latest `origin/main` @ `a6d20d7`)
- **Source:** `origin/night-shift/2026-11-20-ledger` (`82da2d0`; verified all 12 sub-branches `-t4`..`-t16` have 0 commits ahead of `82da2d0`)
- **Plan:** `docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md` updated to **Revision 6 (as built)** with renumbered migrations `0300`–`0313`
- **Untouched per rules:** `api/test/health.test.ts`, `STATUS.md`, `DECISIONS.md`, `db/README.md`, `main`

---

## 1. Migration Map (`0230`–`0243` → `0300`–`0313`)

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

---

## 2. What Changed During Rebase onto `main` (`a6d20d7`)

- **Zero SQL function overlaps** between the 14 ledger migrations (`0300`–`0313`) and all `main` migrations since merge-base `05a9891` (`0214`–`0263`). No `main` migration was edited.
- **3-way merged 15 shared files cleanly**, resolving 3 straightforward conflicts:
  - `api/src/executor.ts`: preserved `main`'s `opStatement()` (`prepare` hook for `bank_accounts.*`) inside the ledger's `try/catch` mapping PostgreSQL `57014` (`query_canceled`) on `LEDGER_LONG_OPS` (`ledger.activate`, `ledger.activate_check`) to HTTP 409 `ledger_cli_required`.
  - `api/src/registry/index.ts`: kept both `BANK_ACCOUNTS_ENTRIES` (`main`) and `LEDGER_ENTRIES` (`ledger`).
  - `contract/src/index.ts`: kept `VOICE_CHAT_OPS`, `BANK_ACCOUNTS_OPS` (`main`), and `LEDGER_OPS` (`ledger`) in imports, exports, and `ALL_OPS`.
- **Updated renumbered migration file references** in:
  - `db/test/ledger-rules.test.ts` (`0300`, `0301`, `0302`)
  - `db/test/cgnc-chart.test.ts` (`0301`)
  - `db/test/ledger-purchases.test.ts` (`0304`)
  - `db/migrations/0313_ledger_checks_union.sql` (header comment)
  - `docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md` (Revision 6 migrations note)
- **Verified core invariants:**
  - Read-only / permission-gated: users without `ledger.view` get `403 forbidden_role` and 0 RLS rows; `app_user` cannot write any ledger table; `ledger.view` / `ledger.post_manual` / `ledger.setup` / `periods.close` are non-connector-safe and non-shop-safe.
  - Integer centimes only (`bigint`), never recomputes document totals (`ht / vat / ttc_centimes`, `total_centimes`, `vat_centimes`, `value_centimes` copied verbatim).
  - Debits always equal credits (enforced inside `app._ledger_post` AND by statement trigger on `ledger_lines`; direct 1-sided `INSERT` even as `app_owner` raises `unbalanced_entry`).

---

## 3. Verification & Test Numbers

- **Typecheck (`tsc --noEmit`):** `contract` PASS · `db` PASS · `api` PASS · `web` PASS (0 errors across all 4 packages).
- **`contract` (`npm test`):** 26/26 files, **228/228 passed**.
- **`db` (ledger + meta + main regression suites, `--hookTimeout=60000 --maxWorkers=2`):**
  - All 17 ledger & meta suites: **426/426 passed** (3 `todo` in `ledger-reports.test.ts`): `cgnc-chart` (16), `expense-cash-events` (8), `ledger-core` (29), `ledger-rules` (32), `ledger-sales` (18), `ledger-purchases` (33), `ledger-treasury` (37), `ledger-stock` (passed), `ledger-activation` (passed), `ledger-periods` (passed), `ledger-manual` (21), `ledger-reports` (33 + 3 todo), `ledger-vat` (passed), `audit` (passed), `permission-matrix` (passed), `permission-meta` (13), `rls-meta` (7).
  - Main regression suites (`audit-privacy`, `bank-accounts`, `invoices`, `delivery-returns`, `cash`, `departments-and-pricing`, `admin-without-costs`, `groundwork`): verified green.
  - *(Note: `*.concurrent.test.ts` require a live PG 16 `TEST_DATABASE_URL` and stay skipped on PGlite.)*
- **`api` (ledger + meta + touched suites, `--hookTimeout=60000 --maxWorkers=2`):** 10/10 files, **145/145 passed** (`ledger-ops` 28, `ledger-errors` 10, `expense-cash-ops` 13, `setup-ops` 26 [full 14-role × all-ops matrix + shop probe + plan gates], `registry-meta` 7, `auth` 22, `executor` 10, `inventory-flow` 7, `items-v6` 18, `bank-accounts` 4). *(Note: `api/test/health.test.ts` was left untouched per rules and still pins `0263` until the lead updates it on merge.)*
- **`web`:** `npm run lint` (**PASS**, 0 warnings/errors) · `npm run build` (**PASS**, bundle budget & `no-admin-in-app` clean) · touched suites (`shell.test.tsx`, `parametres/__tests__/*`, `i18n/*`): 11/11 files, **198/198 passed**.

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
