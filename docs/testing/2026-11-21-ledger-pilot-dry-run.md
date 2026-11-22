> Note (ledger-catchup): written when the ledger migrations were still numbered 0230-0243. They are now 0300-0313 (add 70); 0311 also carries the 0314 / 0315 VAT fixes since this branch.

# Ledger activation on a COPY of the pilot data (2026-11-21)

Totals only, no names. Source `practice2` (Ali's Odoo export, old schema, 42 migrations applied, read only) was dumped
(`pg_dump -Fc`, 2.4 MB) into a throw-away `postgres:16` container `erp-pg-pilot` (port 54404, database `pilot`, left STOPPED).
Roles made as `deploy/bootstrap.sql` + `deploy/roles.sql` do (erp_migrator, erp_api, the NOLOGIN roles, GRANT SET on
`app.key_probe`). Code: branch night-shift/2026-11-20-ledger, 8da4f340. Nothing was written to the source. The dump stays in
the scratchpad (`...\scratchpad\pilot\practice2.dump`) on this PC only.

## What the data really holds
- 1 company, 167 customers, 330 suppliers, 13 056 items.
- 189 invoices, **all `kind = opening`** (opening receivables, no lines, VAT 0), status posted, total 23 665 435,54 MAD.
  Dates: 2023 = 126 (5 748 319,17), 2024 = 39 (14 904 956,68), 2025 = 20 (1 725 359,69), 2026 = 4 (1 286 800,00). 54 distinct customers.
- **Nothing else**: 0 supplier invoices, 0 payments, 0 expenses, 0 stock movements, 0 stock levels. So no payables, no stock value.

## Steps and what happened
1. Dump + restore: fine. Restored objects keep their owners; only `public.schema_migrations` was owned by `postgres`
   (the source was loaded as superuser), so the migration login got `permission denied for table schema_migrations`.
   Fixed on the COPY with `ALTER TABLE public.schema_migrations OWNER TO erp_migrator`. A real server loaded the same way needs the same line.
2. `npm run migrate` (api): applied 0043..0243 (122 files, incl. the whole ledger 0230-0243) in **10.5 s**. **No `migration_changed`**:
   no applied old migration was edited since 0042.
3. Settings as the owner (`app.save_ledger_settings`): stock_posting monthly, VAT regime encaissement, VAT period monthly (all were already the defaults).
   Books start = **2026-01-01** (fiscal year starts in January, `fiscal_start_month` 1; latest document is 2026-09-01, so the current fiscal year is 2026).
   Recovers VAT = yes.
4. **First dry run refused: `basis_conflict`** (0.2 s). The company's `cost_basis` was `ttc` (default) and the owner answered "we recover VAT".
   Fix = the project's own switch `app.set_company_cost_basis('ht')`, run as the owner. The plan says this is a prerequisite
   outside the ledger; the pilot company must be switched to `ht` BEFORE activation (and the owner told).
5. Dry run (CLI, `--dry-run --operator "Claude night shift test"`): **ok = true, 0 blocking diffs**, CLI wall time 1.69 s (function 271 ms), events replayed 4, carry-in entries 1.
6. Real activation on the copy (CLI): **1.97 s wall**, activation recorded + staff journal row. Result: 5 entries, 62 lines
   (1 carry-in entry with 54 lines = 53 customers + account 8900; 4 invoice entries for the 2026 openings).
7. After activation: `ledger_checks()` 120 / 151 / 134 ms (33 rows), `ledger_trial_balance(2026-01-01, 2026-12-31)` 8 ms.
   `ANALYZE` on ledger_entries, ledger_lines, ledger_accounts: 3 + 2 + 5 ms. **Honest gap:** my first timed run of the checks
   failed (wrong column name in my query) and the ANALYZE ran before I could repeat it, so I have no "before ANALYZE" checks timing.
   After ANALYZE the checks take 65-151 ms. With 5 entries the stale-stats problem of the speed report cannot show; it needs the 20 000-event data set, not this one.

## Carry-in totals by account (books start 2026-01-01, MAD)
| account | name | debit | credit |
|---|---|---|---|
| 3421 | Clients | 22 378 635,54 | 0 |
| 8900 | Bilan d'ouverture | 0 | 22 378 635,54 |

Carry-in = the 185 opening invoices dated before 2026 (23 665 435,54 - 1 286 800,00 = 22 378 635,54). The 4 opening invoices dated in 2026
(1 286 800,00) are not carried in; they are replayed as normal events (invoice entries) in 2026.

Trial balance 2026 after activation: 3421 Clients debit 23 665 435,54; 8900 credit 23 665 435,54. Nothing else.

## Comparison with the documents
- Customers (3421): ledger 23 665 435,54 = documents 23 665 435,54 (189 unpaid invoices). **Diff 0.** Check `receivables` 0.
- Suppliers: ledger 0 = documents 0. **Diff 0 but only because no supplier balance was imported** (330 suppliers, zero bills).

## Every check row (dry run; centimes)
| code | expected | actual | diff | blocking |
|---|---|---|---|---|
| `balanced` | 2366543554 | 2366543554 | 0 | yes |
| `bought_finished_items` | 0 | 0 | 0 | no |
| `cheques_deposited` | 0 | 0 | 0 | yes |
| `cheques_in_hand` | 0 | 0 | 0 | yes |
| `cheques_issued` | 0 | 0 | 0 | yes |
| `damaged_stock_value` | 0 | 0 | 0 | no |
| `events_posted` | 0 | 0 | 0 | yes |
| `expenses_on_default_account` | 0 | 0 | 0 | no |
| `notes` | 0 | 0 | 0 | yes |
| `notes_deposited` | 0 | 0 | 0 | yes |
| `notes_issued` | 0 | 0 | 0 | yes |
| `number_gaps` | 0 | 0 | 0 | yes |
| `opening_account` | 0 | -2366543554 | -2366543554 | no |
| `open_runs_value` | 0 | 0 | 0 | no |
| `payables` | 0 | 0 | 0 | yes |
| `purchase_vat` | 0 | 0 | 0 | yes |
| `purchase_vat_docs` | 0 | 0 | 0 | yes |
| `receivables` | 2366543554 | 2366543554 | 0 | yes |
| `received_not_billed` | 0 | 0 | 0 | no |
| `stock:3111`, `3121`, `3122`, `3123`, `3151` | 0 | 0 | 0 | yes |
| `stock_today:3111`, `3121`, `3122`, `3123`, `3151` | 0 | 0 | 0 | no |
| `unbalanced_entries` | 0 | 0 | 0 | yes |
| `unnumbered_locked` | 0 | 0 | 0 | no |
| `vat_returns_entry` | 0 | 0 | 0 | yes |
| `vat_withheld_account` | 0 | 0 | 0 | no |

The only non-zero row is `opening_account` (non-blocking): account 8900 is not zero because the opening balance sheet is one-sided.

## What differs and why (data gaps from the Odoo import)
1. **One-sided opening balance (8900 = 23 665 435,54).** Only customer receivables were loaded. Bank, cash, stock, fixed assets,
   supplier debts, capital, reserves, loans, VAT credit are not in the data, so 8900 cannot net to zero. The accountant must supply the
   rest of the opening balance sheet (or a decision on how to book it) before go-live; otherwise the books show a 23.7 M MAD "opening" credit.
2. **Receivables have no invoice lines and no VAT** (all `opening` kind, VAT 0). Fine for the ledger (the carry-in uses totals), but there is
   no HT/TVA split, so the VAT on those old sales (encaissement regime: due when the customer pays) is unknown. The accountant must decide the VAT split (or a rate) for the 189 openings.
3. **No payables.** 330 suppliers with zero bills or balances. Real supplier debts are missing, so the books understate what is owed.
4. **No stock.** 13 056 items, 0 movements, so stock accounts 31xx are 0. The real stock value must be loaded (an opening receipt per item) before the first monthly stock posting.
5. **Cost basis was `ttc`.** Had to be switched to `ht` first (step 4). Needs the owner's confirmation that the company is a VAT payer.
6. Customers: 167 loaded, 54 have an invoice, 53 carried in (one has only 2026 openings).

## What must change before a real go-live
- If the production database is loaded like this copy, `schema_migrations` must be owned by erp_migrator (or load it as erp_migrator).
- Switch cost basis to `ht` (owner decision) before the activation, and make the wizard / runbook say so; `basis_conflict` is not obvious to a non-technical owner.
- Load the missing opening data (supplier balances, stock, bank/cash, capital, VAT credit) so 8900 reaches zero; decide the VAT split of the openings.
- Re-run this dry run on the corrected data. Re-time the checks on a bigger data set (the 20 000-event one) with and without ANALYZE: this pilot is too small (5 entries) to show the speed problem.
- The CLI path works and is fast here (about 2 s). It needs `DATABASE_ADMIN_URL` (erp_migrator); no time-limit problem seen.
