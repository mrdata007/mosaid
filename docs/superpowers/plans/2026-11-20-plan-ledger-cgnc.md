# Plan Ledger — General ledger + Moroccan chart of accounts (CGNC) — Implementation Plan

*Revision 3 (2026-11-20), after two independent QA reviews (accounting, technical) and a re-check. What changed and what was not taken: see "QA answers" near the end.*

## For Ali — 5 lines

1. **This is the accountant's book.** Every invoice, supplier bill, payment, cheque, cash move, expense and stock move writes its own accounting lines by itself, in the Moroccan chart of accounts (CGNC, classes 1 to 8). The accountant gets the balance, the grand livre, the journals, a simple bilan and CPC, and a TVA sheet with the list of deducted invoices.
2. **It cannot drift.** The lines are written in the same step as the document, so a document without its lines cannot exist. Debit always equals credit (the database refuses anything else). Nothing is ever edited or deleted: a mistake is fixed by a reverse entry. A closed month cannot move.
3. **It starts on a date you choose, switched off until then.** Each company turns it on once, with a "books start" day (normally 1 January). Years before that day stay with the old accountant and are not rebuilt; only what is still open on that day is carried in (who owes what, stock, cash, cheques in hand). The switch refuses to go live unless the books match the documents to the centime.
4. **No new service, no monthly cost, nothing to install.** 17 tasks in 8 blocks, about 57 working days (11 to 12 weeks) of building and review. ERPNext is used for ideas only; no code is copied.
5. **The accountant must sign the chart, the posting table and the VAT rules before a real company goes live.** 19 questions are at the bottom, each with a default, so building is not blocked.

---

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Mosaid a double-entry general ledger on the CGNC chart. Every money or stock-value event posts one balanced entry in the same transaction. Add period locking, year closing, manual entries, the standard reports and a VAT return view.

**Architecture:** Same packages (`db/`, `contract/`, `api/`, `web/`), same patterns. Migrations `0230`–`0242` (block `0230`–`0249` to be held, see "Migration numbers"). 17 new tables (2 global reference tables, 15 company tables), written **only** by `SECURITY DEFINER` functions. Posting is done by `AFTER` triggers on the fact tables that already exist (`invoices`, `invoice_holdbacks`, `supplier_invoices`, `expenses`, `payment_status_history`, `cash_movements`, `stock_movements`). **No existing posting function is restated and no existing table gets a new column.** One internal function, `app._ledger_post`, is the only writer of entries.

**Tech Stack:** unchanged (Node 24, TypeScript strict, PGlite 0.5.x, Postgres 16, Vitest). No new dependency. No paid call.

**Spec:** `DECISIONS.md` 2026-11-20 (keep Mosaid; ledger + CGNC first); `db/gaps/comptabilite.md`; design doc §6.7; context brief `ledger-context.md`; QA reports `qa-accounting.md`, `qa-technical.md`. Facts re-checked on `main`: **main now ends at `0224_produced_items`** (merged, aa44ce94; health pin = that name); `0230`–`0249` are free on every local and remote ref (re-checked by the third QA). `tg_payment_status_history` (0035) and `tg_site_direct_use` (0079) are existing triggers of the same kind as the ones this plan adds. The technical QA ran a PGlite spike: statement triggers with transition tables, nested triggers and sub-transaction rollback all work (not yet run on PG 16).

**Branch:** `feature/ledger` from `main` (NOT from the stale checkout `feature/web-next-steps-2`, which stops at 0113).

**Not in this plan:** DGI e-invoicing (UBL) — next plan, once the DGI publishes its spec. Payroll (CNSS, AMO, IR) — later plan. Depreciation and the fixed-asset register (buying equipment IS handled: class 2 + 34551). Bank statement import and bank reconciliation. Several bank accounts chosen per payment. Lettrage screen (matching stays `payment_allocations`). Analytic plans beyond the project column. The official liasse fiscale and the livre d'inventaire (the bilan / CPC here are working views). LCN discounting at the bank (escompte, 5520). Stamp duty on cash-paid invoices. Exemption kind per invoice line (one company setting in v1). Multi-currency. Switching a company's cost basis after stock exists. Making the aging screens subtract holdbacks that are never released (penalties, withholdings).

**Before starting (lead):** (1) write the hold of `0230`–`0249` into `STATUS.md`; (2) cut `feature/ledger` from fresh `main`; re-check `git ls-tree --name-only main db/migrations/ | tail` and every open branch; (3) send the accountant the chart seed, the posting table (D4) and the VAT rules (D7) — his answer is a gate for go-live and for Block F's defaults, not for building.

## Global Constraints

- Every existing rule still holds: PG 16 features only, `bigint` centimes, MAD only, no INSERT / UPDATE / DELETE grant to `app_user`, errors are codes, `SECURITY DEFINER` sets `search_path = app, public, pg_temp` and filters the company itself, policies = company term AND permission term, never a role name in SQL.
- **The ledger never recomputes money.** It copies amounts already stored on documents and movements (`ht / vat / ttc_centimes`, `total_centimes`, `vat_centimes`, `value_centimes`, holdback amounts). No rounding happens in the ledger. (The VAT return does split by rate; its rounding rule is in D7.)
- **One writer.** Only `app._ledger_post` inserts into `ledger_entries` / `ledger_lines`. It is not granted to `app_user`.
- **Append-only.** Entries and lines: no UPDATE, no DELETE, no TRUNCATE, for every role, `app_owner` included (`immutable_row`). One exception: the legal number of an entry is set once.
- **Old tests must not move.** The ledger is OFF for a company until it is activated, and a company that is OFF behaves exactly as today. The existing db and api suites (145 and 135 `*.test.ts` files on main) pass unchanged. Allowed edits are listed per task (shared lists, the health pin).
- **Locks.** The ledger takes `ledger_settings` (share) and one `fiscal_periods` row (share) **wherever a fact row is written**, in the middle of business transactions, not last. Rule that keeps this safe: **any function that locks `ledger_settings` or a fiscal period FOR UPDATE (activation, settings save, lock / unlock / close) takes no other business lock after it.** This sentence goes in the header of 0230, 0237 and 0238. The ledger takes no counter lock when posting (D2).
- **Trigger functions** are `SECURITY DEFINER` with `search_path` (like `tg_payment_status_history`). New triggers are named `ledger_post`; on `stock_movements` the AFTER triggers then fire in name order `audit_row`, `ledger_post`, `stock_movements_site_direct` — each is independent of the others.
- **Read functions never lock and never create rows** (no `FOR SHARE`, no lazy creation of years): read-only companies run in `READ ONLY` transactions.
- **Dates:** entry date is a `date`; `app.today()` for "today". Tests use fixed past dates.
- **Enum rule:** new enum *types* may be created and used in one file. This plan adds no value to an existing enum.
- **No Moroccan accounting or tax fact without a `[Verify]` tag and one home.** Account numbers live in the chart seed and in the rules seed only, never inside a function body. Functions use rule keys (`customers`, `vat_collected`, …). Thresholds and rates of the VAT rules live in `ledger_settings`.
- **New error codes:** `period_locked`, `year_closed`, `unbalanced_entry`, `account_not_postable`, `control_account`, `rule_missing`, `ledger_not_live`, `ledger_mismatch`, `basis_conflict`, `account_in_use`. **Each must be added in the task that first raises it** to `contract/src/errors.ts` (`DB_CODES`), `api/src/errors.ts` (status: `period_locked`, `year_closed`, `ledger_not_live`, `ledger_mismatch`, `account_in_use` → 409; the others → 400) and the French error labels in `web/src/i18n/fr/`. Otherwise an existing op such as `invoices.post` answers HTTP 500 the day a month is locked.
- **Lists to keep up to date in the task that adds the object:** `PERMISSIONS` + `TEMPLATE_ROLES` + `MATRIX`, `web/src/apps/permissions.ts`, `db/test/departments-and-pricing.test.ts` (finance template pin), `SENSITIVE_COLUMNS`, `AUDITED_TABLES` / `NOT_AUDITED`, `ALLOWLIST` (rls-meta), `db/README.md` "client_events kinds", `api/test/read-ops.ts` (`READ_OPS`), `api/test/setup-ops.test.ts`, the error lists above, and **`api/test/health.test.ts` (pin) in every task that adds a migration**.
- **Audit:** `ledger_entries`, `ledger_lines`, `ledger_source_events` go in `NOT_AUDITED` ("append-only; the source document is audited"). Every other new company table gets `app.audit_row()`.
- **Every ledger test ends with the helper `expectLedgerClean(db)`**: `app.ledger_checks()` returns only zero differences. The function exists from Task 1 and grows one family of rows per task.
- Never claim a pass without the printed output. Concurrency tests stay skipped on PGlite; say so.

## Review Focus

1. **An entry does not balance** → `_ledger_post` checks; a statement trigger on `ledger_lines` re-checks; a direct INSERT as `app_owner` of a one-sided line fails `unbalanced_entry`. (Task 1)
2. **A posted entry is changed or removed** → UPDATE / DELETE / TRUNCATE as `app_owner` → `immutable_row`; a second reversal → `already_reversed`. (Tasks 1, 11)
3. **A document exists without its entry, or with two** → unique key (source type, source id, source event); every handled event leaves a row in `ledger_source_events`; check `events_posted` = 0; a failed posting rolls the business event back. (Tasks 1, 4–8)
4. **The books and the documents disagree** → `app.ledger_checks()`: customers, suppliers, each cash box, stock value per stock account, cheques in hand, sales and VAT per month, all equal to the document tables to the centime. (Tasks 4–8)
5. **A cost or revenue is counted twice** → one source table = one trigger; cash rows written by a payment or an expense are skipped by the cash trigger; stock transfers post nothing; a bill posts the purchase, its receipt posts the stock. (Tasks 5, 6, 7)
6. **A locked month moves, or holds an entry without a number** → posting into it → `period_locked` (sales, payments, cash) or the entry slides to the first open day (purchases, expenses, stock); only the year-close entries (accrual, closing, their reversals at a reopen) are allowed in, and they are numbered at once; unlock only newest-first, by the owner, with a reason. (Task 10)
7. **A manual entry breaks a sub-ledger** → manual lines on stock, cash and instrument accounts → `control_account`; manual lines on partner accounts need the partner and are counted by the checks. (Task 11)
8. **Years already filed are rebuilt** → nothing is dated before `books_start`; no fiscal year exists before it. (Task 8)
9. **The VAT sheet is wrong** → advances, old invoices paid after the start, VAT withheld by public buyers, non-deductible VAT, prorata, VAT credit carried and used: one test each. (Task 13)
10. **Profit or stock value leaks** → `ledger.view` requires `costs.view` + `stock_value.view`; admin template does not get it; matrix probe for the 4 new codes; every new table has the permission in its SELECT policy; views are `security_invoker`. (Tasks 1, 14)
11. **Company A sees or posts into company B** → composite FKs on every table; one cross-company test per function family; rls-meta. (every task)
12. **An old number moves** → full existing suites green with the ledger off; then a "shadow" run with the ledger on must also be green and clean. (Tasks 1–9)
13. **Two people at once, or a slow call** → posting vs month lock; activation vs a payment and a stock receipt in flight; timing targets under the API's 15-second limit. Raced on PG 16. (Tasks 8, 10, 17)
14. **A legal "fact" slips in** → account numbers only in the two seeds; VAT regime, period, prorata, limits are company settings; everything tagged in the [Verify] register. (Tasks 2, 3, 13)

## Design decisions

### D1. Data model

| Table | What it holds | Key rules |
|---|---|---|
| `cgnc_accounts` (global) | The official chart: code, French name, level (class 1 digit, rubrique 2, poste 3, compte 4, sub 5). About 835 rows. | Read-only reference. No company column (rls-meta ALLOWLIST). |
| `ledger_accounts` | The company's chart. `code` (digits, 1 to 10), `name`, `is_group`, `from_template`, `active`, `partner_kind` (`customer` / `supplier` / none). | Copied from `cgnc_accounts` for every company (trigger on company creation, like 0217, plus back-fill). Parent = the longest existing shorter code. **Template rows are locked** (code, name, group flag). **Groups are levels 1–3 only. Every 4- and 5-digit account is postable, whether the official chart or the company gives it sub-accounts or not** (3421 has 34211 / 34212 in the official list and must still take postings), so a default rule can never point at a group. The company may add sub-accounts under any 4- or 5-digit account and rename or deactivate its own. An account with lines can never be deleted or change code (`account_in_use`). |
| `ledger_journals` | Seven fixed journals per company: `VT` ventes, `AC` achats, `BQ` banque, `CS` caisse, `ST` stock, `OD` opérations diverses, `AN` à-nouveaux. | Seeded. Renaming only. |
| `ledger_entries` | One accounting entry (pièce): `seq` (identity), journal, `entry_date`, `doc_date`, `origin` (`auto`, `manual`, `opening`, `closing`, `accrual`, `vat`), `source_type`, `source_id`, `source_event`, `label`, `reverses_id` (unique), `number` + `fiscal_year` (NULL until numbered), `crossed_year` flag, `total_centimes`, who, when. | UNIQUE (company, source_type, source_id, source_event). Append-only. |
| `ledger_lines` | The lines: entry, `line_no`, account, `debit_centimes`, `credit_centimes` (both ≥ 0, exactly one > 0), `label`, and the tags `customer_id`, `supplier_id`, `project_id`, `cash_register_id`, `vat_rate_bp`, `vat_base_centimes`; `entry_date` copied. | Append-only. A line on an account with `partner_kind` must carry that partner. Indexes `(company_id, account_id, entry_date)` and `(company_id, entry_id)`. |
| `ledger_source_events` | One row per source event the ledger has **handled**: same key as an entry, `entry_id` (NULL when nothing had to be posted), `reason` (`posted`, `zero`, `covered_by_payment`, `transfer`, `before_start`, …). | Written by `_ledger_post` and by every builder's early exit. The single home of "this event needs no entry". |
| `fiscal_years` + `fiscal_periods` | Year (start, end, `open` / `closed`, closing entry) and its 12 months (`open` / `locked`). | Created at activation (from `books_start` to next year) and at each year close (the following year). A lazy `ON CONFLICT DO NOTHING` creation stays in the posting path as a fallback. None before `books_start`. |
| `ledger_settings` | One row per company: `live`, `live_at`, `books_start`, `fiscal_start_month` (default 1), `vat_regime`, `vat_period`, `vat_prorata_bp` (default 10000), `advance_vat_rate_bp` (default 2000), `exempt_sales_kind`, `cash_deduction_limit_centimes` (NULL = rule off), `expense_vat_needs_supplier` (default true), `default_item_nature`. | |
| `ledger_account_rules` | `key` → account, optionally narrowed by `scope_type` + `scope_id` (expense category, supplier, cash register, item) or `vat_rate_bp`; plus `vat_deductible` (default true) on purchase / expense rules. | Rule keys are a fixed list in code. Every key always has a company default. An account used by a rule cannot be deactivated. **An account is a "control" account when a control key points at it** (stock, cash, cheques and notes in hand). A control key cannot be re-pointed while its account has a balance (`account_in_use`), and stock keys take no `item` scope (the per-account stock check depends on it). |
| `ledger_item_natures` | `id`, item, the **frozen** nature of each stock item (D3). | Written once, at the item's first posted movement or at activation (`INSERT … ON CONFLICT DO NOTHING`, then re-read, so two first movements at once agree). Changed only by `set_item_ledger_nature_once`. |
| `ledger_line_accounts` | Optional account + `vat_deductible` chosen for one supplier-bill line without item, before confirmation. | Lets rent, fees, transport or equipment go to the right account (D4). |
| `ledger_opening_vat` | The VAT (amount, rate) hidden inside an opening open item (an invoice issued before Mosaid, still unpaid). | Typed by the accountant or the import. Used only by the VAT return (D7). |
| `ledger_period_events`, `ledger_activations` | Small logs: who locked / unlocked / closed what and when, with the reason and the count of numbered entries; each real activation. | Append-only. Their id is what the `_once` wrappers store in `client_events.result_id` (uuid) and rebuild the answer from. |
| `cgnc_report_lines` (global), `vat_returns` | Bilan / CPC layout; declared VAT returns. | Tasks 12, 13. |

Why this shape (ideas taken from ERPNext's design, no code): one flat, immutable line table that reports read directly (their "GL Entry"); the source document named on every entry; cancel = reverse lines, never delete; accounts as a tree with groups; the partner on receivable / payable lines instead of one account per customer; a lock by period; a closing entry that moves the year's result to equity. Not taken: cost centres, per-warehouse stock accounts, their "stock received but not billed" account (the CGNC way is used instead, D3).

**Balance check in the database.** `_ledger_post` inserts the header, then all lines **in one INSERT statement**. A statement-level trigger on `ledger_lines` (transition table) checks, for each entry touched: at least 2 lines, sum of debits = sum of credits = the header total, and no line of that entry existed before the statement. Proven on PGlite by the QA spike; Task 17 proves it on PG 16. Fallback = a deferred constraint trigger (also spiked).

**One collective account per partner type** (3421 Clients, 4411 Fournisseurs) with the customer / supplier on the line. Not one account per customer.

### D2. How posting is triggered

- **Decision: `AFTER` triggers on the fact tables, inside the business transaction.** If the entry cannot be written, the business event fails and nothing is saved.
- **Why not add a call inside each posting function** (the ERPNext way): it would mean restating about 12 large functions (`post_invoice` is on its 4th version, `confirm_supplier_invoice` its 3rd) while other branches restate them too. One forgotten call = silent unposted documents. Stock value is written from 5 places today, one of them a trigger; a trigger on `stock_movements` catches all of them, and any future writer.
- **One trigger per source table; each builds one entry per event:**

| Source table | Fires when | Entry key (`source_event`) |
|---|---|---|
| `invoices` | INSERT with status `posted`, or UPDATE where status becomes `posted` | `post` |
| `invoice_holdbacks` | UPDATE where `released_on` becomes set (retenue de garantie released) — set by the new `release_holdback_once` (Task 4); nothing on main sets it today | `release` |
| `supplier_invoices` | INSERT with status `confirmed` (openings), or UPDATE where status becomes `confirmed` | `confirm` |
| `expenses` | status becomes `confirmed`; becomes `cancelled` after `confirmed` | `confirm`, `cancel` |
| `payment_status_history` | INSERT (one row per status of a payment, with its day) | `status:<seq>` |
| `cash_movements` | INSERT of kinds `opening`, `to_bank`, `from_bank`, `count_adjustment` (rows written by a payment or an expense are marked `covered_by_payment` / `covered_by_expense`) | `move` |
| `stock_movements` | INSERT with a non-zero value, except transfer legs and `to_damaged` legs | `move` |

- **Each builder is two functions.** `app._ledger_lines_<source>(id) returns jsonb` is pure: it reads the document and returns the journal, date, label, late rule and lines, and writes nothing. `app._ledger_from_<source>(id)` is the thin poster: it hands that result to `app._ledger_post`. The trigger calls the poster. **The activation replay calls the poster; the carry-in (D6) calls the pure part**, because it must net lines dated before the start, which `_ledger_post` refuses.
- **Every event the trigger sees leaves a row in `ledger_source_events`**, with or without an entry. So "is anything unposted?" is one anti-join, and the skip rules live in one place.
- **No gap-free number at posting time.** A shared counter taken inside a trigger, in the middle of a business transaction, would allow deadlocks. So an entry gets `seq` at once and its **legal, gap-free number per journal and year when its month is locked** (D5).
- **Off / live.** The trigger first reads `ledger_settings.live` with `FOR SHARE`. Off → it does nothing. The share lock closes the race with activation (D6).
- **Zero-value events write no entry** (reason `zero`).
- Allocations and releases of payments post **nothing**: they only match lines that already exist on the customer / supplier account.
- **Emergency exit:** the owner can call `app.ledger_pause()` (`live = false`). Business continues without posting; after the fix, `app.ledger_resume()` replays the missing events by their unique key (same code as activation's replay) and refuses to resume unless the checks are zero. Limit: a missed event dated in a locked month follows the normal rule (refuse or slide), so pause is for hours, not months.

### D3. Stock: perpetual, through the CGNC stock-variation accounts **[Call — riskiest for the accountant]**

- Options: (a) *periodic* — purchases in class 6, stock corrected once a year (what most Moroccan SMEs do by hand); (b) *perpetual with a "cost of goods sold" account* — the CGNC has no such account; (c) *perpetual through the CGNC accounts* — purchases still go to 6111 / 6121 when the bill is confirmed, and **every stock movement posts stock (class 3) against the variation account** (6114, 6124x, 7132x).
- **Pick (c).** Mosaid already keeps a live stock value (CMUP) for every movement, so the stock in the books can equal `item_costs` at any minute. The CPC keeps the exact CGNC shape (achats ± variation = achats consommés). The accounting QA confirms this is legitimate CGNC ("inventaire permanent"). Cost: more entries (one per movement), all in journal `ST`. Fallback if the accountant refuses: risk 2.
- **One rule for every movement:** value in → debit the item's stock account, credit its variation account; value out → the opposite. Only the `opening` type uses the opening account. Transfers move no value → no entry.
- **Item nature decides the accounts, and it is frozen.** At an item's first posted movement (or at activation, for items that already have movements) the ledger works out the nature once — `finished` when the item is some product's `stock_item_id`, else the company's `default_item_nature` — and stores it in `ledger_item_natures`. It is never derived again. Changing a product's stock item or the company default later does not touch items already frozen. The only way to change it is `set_item_ledger_nature_once`, which posts the reclass of the item's current value. A `reversal` row copies **the accounts of the entry it reverses**, not a recomputed nature.

| Nature | Stock | Variation | Purchase | Sale |
|---|---|---|---|---|
| goods | 3111 | 6114 | 6111 | 7111 |
| raw_material | 3121 | 61241 | 6121 | 7111 |
| consumable | 3122 | 61242 | 6122 | 7111 |
| packaging | 3123 | 61243 | 6123 | 7111 |
| finished | 3151 | 71321 | 6111 (flagged: buying an item marked "made" mixes trade and production; the checks screen lists such bills) | 7121 |

- **HT / TTC cost basis.** The ledger follows `companies.cost_basis`. Basis `ht` = the company recovers VAT: purchases and expenses post HT to class 6 (or class 2) and the VAT to 3455x. Basis `ttc` = the company is outside VAT: purchases post the full TTC, 3455 is never used. **A company that charges VAT on its sales is a VAT payer and must be on `ht`:** activation refuses (`basis_conflict`) when the basis is `ttc` and either the owner answers "we recover VAT" or any posted invoice has VAT above 0. The fix for such a company is the cost-basis switch, a prerequisite that is NOT in this plan; the pilot is on `ht`.
- **Goods received, bill not yet in.** Stock is in the books (3111 / 6114), the purchase is not, so the profit is too high by that value until the bill comes. The month-end checklist shows "received, not billed". **At year close the ledger posts it by itself:** an accrual entry on the last day (Dr the purchase account of each item nature / Cr 4417 Fournisseurs - factures non parvenues, value = the stock value of the unbilled receipts, one credit line per supplier, no VAT; "unbilled" is measured **as of the last day of the year**: receipts dated on or before it, not covered by bills dated on or before it) and its mirror on the first open day of the next year (D5).
- **Runs still open at month or year end:** materials issued to an open run are already a charge with no asset. The checklist shows "value issued to open runs" and proposes the entry Dr 3131 Biens en cours / Cr 7131, to be confirmed by the accountant (a manual entry; 313x accounts are not control accounts).
- **Scrap (confirmed hole):** a scrap is a transfer into the damaged store; `item_costs` counts every store, so the value stays in stock (0006, 0054). **Decision: no entry at scrap; the loss is booked when the damaged goods are counted out** (existing stock count on the damaged store → `adjustment` → variation account). The checklist shows "value sitting in the damaged store" and proposes a provision (61961 / 391x) for the accountant to confirm. Making a scrap remove value at once is a separate stock plan (Question 9).

### D4. Posting table (the accountant signs this) **[Verify]**

Account numbers are the seeded defaults of the rule keys; the accountant can re-point any key. Amounts are the stored ones. "Partner" = the line carries the customer or supplier. Every number below exists under that name in a published PCGE list (checked twice); the official text is still the reference.

**Sales (journal VT)**

| Event | Debit | Credit |
|---|---|---|
| Invoice posted | 3421 Clients — TTC (partner) | 7111 / 7121 / 7124 — HT, one line per account + VAT rate + project; 4455 TVA facturée — one line **per rate found on the document** with its base. Lines at 0 %: revenue line tagged rate 0, no VAT line |
| Credit note posted | same accounts as the invoice, sides swapped (amounts are stored positive) | 3421 (partner) |
| Line without an item | key `sales_no_item` (default 7124 services; a workshop sets 7121) | |
| **Décompte invoice: what the buyer holds back** (same entry as the invoice, one line per holdback; a negative amount swaps sides) | retenue de garantie → 3423 Clients - retenues de garantie (partner); pénalité → 6581 Pénalités sur marchés et dédits; remboursement d'avance → **nothing** (the advance already sits as a credit on 3421 for that customer, so the invoice's full amount nets against it); retenue à la source → key `vat_withheld` (default 3458, a sub-account "TVA retenue à la source" to be named by the accountant); autre → key `holdback_other` (default 3497) | 3421 (partner) |
| Retenue de garantie released (new function `release_holdback_once`, Task 4) | 3421 (partner) | 3423 (partner) |
| Customer opening balance / open item | 3421 (partner) | opening account 3497 (journal AN) |
| Draft invoice cancelled | nothing | |

**Purchases (journal AC)** — basis `ht` shown; basis `ttc`: no VAT line, the account takes the TTC

| Event | Debit | Credit |
|---|---|---|
| Supplier bill confirmed, line with item | 6111 / 6121 / 6122 / 6123 by the item's nature — line total minus line VAT | 4411 Fournisseurs — TTC (partner) |
| …line without item | the account chosen for the line (`ledger_line_accounts`), else the rule for that **supplier**, else key `purchase_no_item` (default 6126), with the project. So rent can go to 6131, fees to 6136, transport to 6142, a machine to class 2 | |
| …its VAT | 34552 TVA récupérable sur charges, one line per printed rate; **34551 … sur immobilisations when the line's account is class 2**; when the line or rule says "not deductible", the VAT is added to the line's own account instead | |
| …its goods received now | stock entry by the stock trigger | |
| …price difference vs the receipt | stock entry by the stock trigger (`revaluation`), only for the part still in stock; nothing for the part already used (the purchase line already carries the bill price) | |
| Supplier credit note confirmed | 4411 (partner) | the same accounts, sides swapped |
| Supplier opening balance / open item | opening account 3497 (journal AN) | 4411 (partner) |
| Bill rejected | nothing | |

**Expenses (journal CS when paid from a cash box, BQ when paid from the bank)**

| Event | Debit | Credit |
|---|---|---|
| Expense confirmed | the account of its category (rule scope = expense category; default key `expense_default` 6125) — total minus VAT, with the project; 34552 — the printed VAT **when deductible** (34551 when the category's account is class 2). Not deductible (VAT then stays in the charge) when: the category rule says so (cars, fuel, meals, gifts — set by the accountant), or the expense has no supplier / a supplier missing its ICE or its IF (`suppliers.tax_id`) (`expense_vat_needs_supplier`, on by default) | 5161 Caisses (tagged with the cash box) **or 5141 Banques**. This closes the hole "bank-paid expenses leave no bank trace" |
| Expense cancelled | the same entry, sides swapped, dated the cancel day (`cancelled_at` as a Casablanca day) | |

**Payments, cheques, LCN (journal BQ; cash in CS)** — one entry per status change, moving the amount from where it sat to where it sits now

| Money IN (customer) | Sits in | Money OUT (supplier) | Sits in |
|---|---|---|---|
| cash, recorded | 5161 Caisses (cash box) | cash | 5161 |
| transfer, recorded | 5141 Banques | transfer | 5141 |
| cheque `recorded` | 51111 Chèques en portefeuille | cheque `recorded` / `deposited` | key `cheques_issued` (default 5141: the bank is credited when the cheque is written) |
| cheque `deposited` | 51112 Chèques à l'encaissement | LCN `recorded` / `deposited` | 4415 Fournisseurs - effets à payer (partner) |
| LCN `recorded` | 3425 Clients - effets à recevoir (partner) | any `cleared` | 5141 |
| LCN `deposited` | 51132 Effets à l'encaissement | `bounced` / `cancelled` | back to 4411 (partner) |
| any `cleared` | 5141 Banques | | |
| `bounced` / `cancelled` | back to 3421 (partner) | | |

Example, cheque of 600,00 DH received: recorded → Dr 51111 / Cr 3421; deposited → Dr 51112 / Cr 51111; cleared → Dr 5141 / Cr 51112; bounced later → Dr 3421 / Cr 5141. Allocation and release: no entry. A customer advance stays as a credit on 3421; the VAT sheet still taxes it on the day it is received (D7); moving it to 4421 at year end is a manual entry (allowed, D5).

**Cash box (journal CS)**

| Event | Debit | Credit |
|---|---|---|
| Opening amount | 5161 (cash box) | opening account 3497 |
| To bank / from bank | 5141 / 5161 | 5161 / 5141 |
| Count difference, missing / extra | key `cash_shortage` / 5161 | 5161 / key `cash_surplus`. Defaults 6588 / 7588 are placeholders: the official names say "des exercices antérieurs", so the accountant must pick the accounts (Question 6) |
| Manual bank balance (`bank_balance_entries`) | not posted. The checks screen shows "bank in the books vs bank typed" | |

**Stock and production (journal ST)** — value from `stock_movements.value_centimes`, never recomputed

| Movement | Debit | Credit |
|---|---|---|
| `receipt`, `customer_return`, `return_production`, `production_output`, `adjustment` +, `revaluation` + | stock account of the item | variation account of the item |
| `delivery`, `issue_production` (also direct use on a site), `supplier_return`, `adjustment` −, `revaluation` − | variation account (with the project when the movement has one) | stock account |
| `opening` | stock account | opening account 3497 (journal AN) |
| `reversal` | the accounts of the entry it reverses, sides swapped | |
| `transfer_out` / `transfer_in` / `to_damaged` | nothing (D3) | |
| Production run closed | `production_output`: 3151 / 71321 for materials + labour (the stored value) | Wages themselves are not in the books until payroll or a manual entry posts them (risk 8) |

**Opening account.** The default is 3497 (comptes d'attente, débiteurs). It is used on both sides and must end at zero once the accountant has typed the rest of the opening balance sheet. Until then the bilan view shows its balance under 3497 when it is a debit and under 4497 when it is a credit.

**Odoo import and Excel imports:** they create opening documents, open items and stock openings through the same functions, so they post through the rows above.

### D5. Fiscal years, months, locking, closing

- **Books start.** `ledger_settings.books_start` is chosen at activation (default: first day of the current fiscal year). Nothing is ever dated before it; no fiscal year exists before it. See D6.
- **Fiscal year** = 12 months from `fiscal_start_month` (default January).
- **Entry date** = the business date of the event (invoice date, bill date, payment day, status day, expense date, movement day).
- **Lock a month** (`periods.close`, PIN): only the oldest open month; refused while `ledger_checks()` shows a difference. The checks run first, without any lock; then the month row is locked and only that month's rows are re-checked. Locking gives every entry of the month its legal number, per journal and fiscal year, in (date, seq) order, without gaps.
- **Posting into a locked month:** sales documents, payments, payment status days and cash moves → `period_locked` (the user picks a day in an open month). Supplier bills, expenses and stock movements dated in a locked month → **the entry slides to the first open day**; `doc_date` keeps the real date. Reason: a supplier's paper often arrives late and must still be booked; an own invoice must never be backdated into a declared month. An entry that slides into a later **fiscal year** is flagged (`crossed_year`) and listed for the accountant ("charges of an earlier year"); for goods, the year-end accrual below already put the charge in the right year.
- **Unlock** (owner only, reason required): only the newest locked month, never in a closed year, never a month whose VAT return is declared. Numbers already given stay; entries added after an unlock are numbered after them at the next lock (so in that month numbers may not follow dates — in the [Verify] register).
- **Close a year** (`periods.close`, PIN): all 12 months locked. Checklist shown first (information, not blocking): income tax posted (Dr 6701 / Cr 4453), wages posted if production output contains labour, a full stock count dated in the last month, work in progress, damaged-stock provision. Then, in one transaction holding the year row FOR UPDATE: (1) the accrual entry "received, not billed" (D3), (2) **the closing entry**, dated the last day (journal OD, origin `closing`), which empties classes 6 and 7 into 1191 (profit) or 1199 (loss). **These, and their reversals at a reopen, are the only entries allowed into a locked month** (`p_late = 'closing'`, accepted only from the close / reopen functions) **and they get their legal number at once** (the next numbers of journal OD for that year). (3) the next fiscal year is created if missing, (4) the mirror of the accrual on the first open day of the next year.
- Balance-sheet accounts simply keep running; **no à-nouveaux entry is copied each year** (opening balances of a year are computed). Reopen (owner only) = reverse the closing and accrual entries (numbered at once, same rule), only for the newest closed year.
- **After the close** the accountant posts the allocation of the result by hand (1191 / 1199 → 1140 réserve légale, 1161 / 1169 report à nouveau, 4465 dividendes). Class 1 accounts are open to manual entries.
- **Manual entries and partner accounts.** Manual lines are refused on control accounts (stock, cash, cheques and notes in hand: their only source is the documents). **They are allowed on partner accounts (3421, 3423, 3424, 4411, 4413, 4421, 3411…) when the line names the customer or supplier.** That is how the accountant writes off a bad debt (6182 / 3421), moves a customer to 3424, reclasses advances to 4421 or clears a small difference. The checks count these manual partner lines on the expected side, and the livre des tiers shows them; the aging screens do not (a line "manual entries" explains the difference per partner).
- **Opening balances at go-live:** D6.

### D6. Switching on: books start, carry-in, replay

- `app.ledger_activate(p_books_start date, p_recovers_vat boolean, p_dry_run boolean) returns jsonb` — `periods.close` AND owner. It:
  1. locks the company's `ledger_settings` row (postings in flight finish first, new ones wait) and takes no other business lock afterwards;
  2. freezes the nature of every item that has movements; creates the fiscal years from `books_start` to next year;
  3. **carries in what is open on `books_start`**, as opening entries dated that day in journal `AN`, each against the opening account: per customer and per supplier the net balance of everything dated before the start (documents, credit notes, payments, holdbacks); per stock account the stock value at the start; per cash box its balance; cheques and LCN in hand or deposited on their holding accounts. Technically: the pure part of each builder (`_ledger_lines_<source>`, D2) is run over the events before the start; only its lines on partner and control accounts are kept and netted, everything else (sales, charges, VAT, bank) goes to the opening account. Each such event is marked `before_start`. **No entry, no fiscal year and no result exists before the start**, so years already filed with the DGI are never rebuilt;
  4. replays every event dated on or after the start through the builders, in date order;
  5. runs `ledger_checks()`;
  6. if every difference is 0 and it is not a dry run → `live = true`; otherwise **everything it wrote is rolled back** (PL/pgSQL sub-transaction). A dry run returns the checks. A real run that fails raises `ledger_mismatch` (so nothing is recorded and the same request can be retried after the fix); the differences are read with a dry run.
- Wrapper `app.ledger_activate_once(p_event, p_books_start, p_recovers_vat) returns uuid` (the `ledger_activations` row). The dry run is a plain call, not an `_once`.
- What the accountant still types (journal AN, dated `books_start`, against the opening account): bank, capital, equipment, loans, VAT accounts (4455 on unpaid invoices, 3455, 3456), and everything else of the last filed balance sheet. When he is done the opening account is at zero: that is the "opening complete" check. He also types the VAT hidden in old unpaid invoices (`ledger_opening_vat`), needed by the VAT sheet.
- The carry-in and the replay use stored amounts only; no historical CMUP is rebuilt (the technical QA confirmed `item_costs` is only written next to a movement).
- After go-live: a sales document dated before `books_start` → `period_locked`; a late bill dated before it slides to the first open day.
- **Speed.** The API cuts any call at 15 seconds, and while activation runs every posting of that company waits. Target, measured in Task 9 on PG 16: dry run on the pilot copy and on a made-up company with 50 000 events under 10 seconds. Above that, activation is run from the CLI (admin connection, quiet hour) and the op only reads the result. `ledger_checks` and the reports are timed too, and the month lock in Task 10 (target under 3 seconds each).
- New companies: ledger off by default in this plan; Question 13.

### D7. Reports and VAT

- All reports are `SECURITY DEFINER` read functions over `ledger_lines`, permission `ledger.view`, with `p_from` / `p_to` dates, using the two indexes of D1: **balance générale**, **grand livre**, **journal** (one journal, or all journals in legal-number order = the livre-journal listing), **livre des tiers**, **bilan** and **CPC** as working views grouped by CGNC rubrique and poste with the standard result lines. In the bilan partners are not netted: customers with a credit balance show on the passif (4421), suppliers with a debit balance on the actif (3411), the same way 3497 / 4497 is shown.
- Class 6 and 7 are read from the start of the fiscal year; classes 1–5 are cumulative from `books_start`; a past year not yet closed shows as one line "résultat des exercices non clôturés". Closing entries are left out of the CPC.
- **VAT return view** `app.ledger_vat_return(p_year, p_period)`. Returns start at the period that contains `books_start`. Lines are grouped by **the rates actually found on the documents** (no fixed list), with base and VAT. Settings, all **[Verify]**: `vat_regime` (`encaissement` default / `debit`), `vat_period` (`monthly` / `quarterly`; the screen warns when last year's taxable sales reach 1 000 000 DH and the setting is quarterly), `vat_prorata_bp`, `advance_vat_rate_bp`, `exempt_sales_kind` (how 0 % sales are labelled: with / without right to deduct / out of scope), `cash_deduction_limit_centimes`.
- **Collected VAT**
  - `debit`: the 4455 lines of the period.
  - `encaissement`: (a) VAT share of the allocations of cleared payments — the existing 0034 rule, `round(allocation × document VAT / document total)`, last allocation takes the rest — split by rate with the largest-remainder method so the per-rate figures add up exactly to today's `vat_settled_summary` — except invoices with VAT withheld at source, where rule (d) replaces it and the figure differs from today's report on purpose (the test compares those invoices with (d), not with `vat_settled_summary`); (b) **advances: the part of a cleared customer payment not allocated at the end of the period is taxed at `advance_vat_rate_bp`** (VAT inside the amount); when it is allocated later, the allocation counts and the advance figure falls away; (c) **old invoices**: an opening open item paid after the start counts with the VAT typed in `ledger_opening_vat`; if none was typed, it is counted at `advance_vat_rate_bp` and shown in red "VAT of old invoice not confirmed"; (d) **VAT withheld by the buyer** (`retenue_source` holdback, called RS here, account `vat_withheld`): counted **once**, on the invoice date, on its own line, shown as collected **and** as already paid. For such an invoice the cash rule changes so nothing is counted twice: VAT share of an allocation = `round(allocation × (VAT − RS) / (TTC − RS))`, and the last allocation takes the rest of (VAT − RS), never of the full VAT. A refund of advance needs no rule: the advance is a payment already recorded, and allocating it to the invoice counts like any allocation. A penalty is never paid, so its VAT share is never collected **[Verify, Question 11]**; (e) an advance received **before** `books_start` counts neither way: it is not taxed again, and nothing is taken away when it is allocated.
  - Cheques and LCN count on the day they clear **[Verify: some readings use the receipt day or the due date]**.
- **Deductible VAT**
  - Only what the ledger put on 3455x (non-deductible VAT is already inside the charge, D4). Counted when the bill is paid (same allocation rule), expenses on their date **[Verify]**. An old supplier bill (opening open item) paid after the start counts with the VAT typed in `ledger_opening_vat`; none typed → not deducted, flagged. Fixed-asset VAT (34551) on its own line.
  - `cash_deduction_limit_centimes` set → VAT of bills paid in cash above the limit is left out and listed "to regularise" (the accountant posts Dr charge / Cr 3455 by hand). NULL = rule off until the accountant gives the figure.
  - `vat_prorata_bp` below 10000 → only that share is deducted; the rest is shown and goes to key `vat_prorata_charge` in the settlement entry.
  - Items paid more than 12 months ago and still not declared are flagged.
- **Relevé des déductions** `app.ledger_vat_deductions(p_year, p_period)`: one row per bill or expense deducted — supplier name, IF, ICE, document number and date, HT, VAT, rate, payment method, payment day. This is the list the declaration asks for.
- **Catch-up rule:** the figure of a period = everything due from `books_start` up to the end of that period, minus what earlier declared returns already contain. So a late allocation or a bounce lands in the next return, and a declared return never changes.
- `app.declare_vat_return_once` freezes the figures in `vat_returns` and posts the settlement entry on the last day of the period: Dr 4455 (collected, declared); Cr 34552 / 34551 (deducted, plus the prorata part against `vat_prorata_charge`); **Cr 3456 for the VAT credit of earlier returns that this return uses up**; Cr `vat_withheld` for VAT already withheld; and the balance Cr 4456 TVA due, or Dr 3456 when it is a new credit. What stays on 4455 afterwards is the VAT on invoices not yet paid, less the VAT already declared on advances still open (so 4455 can be lower, even a debit, while advances are open; the accountant may give advances their own sub-account).
- The existing `vat_summary` / `vat_settled_summary` and the "Rapport de taxes" screen stay as they are.

### D8. Permissions (4 new codes → 80)

| Code | Guards | requires | Templates (besides owner) |
|---|---|---|---|
| `ledger.view` | every ledger table and report | `vat.view`, `costs.view`, `stock_value.view`, `payments.view`, `supplier_payments.view`, `cash.view` | finance |
| `ledger.post_manual` | manual entry, reversal of a manual entry | `ledger.view` | finance |
| `ledger.setup` | sub-accounts, rules, item nature, line accounts, opening VAT, settings | `ledger.view` | finance |
| `periods.close` | lock a month, close a year, declare VAT, activate (with owner) | `ledger.view` | — |

`connector_safe = false` for all four. Not shop-safe. Admin does not get them (they reach `costs.view`). Unlock, reopen a year, activation, pause and resume also need `app.is_owner()`. Existing companies: owners only until the CEO ticks them. **Side effect to accept:** the finance template has `costs.view` today but not `stock_value.view`; with `ledger.view` it gains stock value (the bilan shows it anyway). Question 16.

### D9. API ops and web

- **Read ops** (guard `ledger.view`, listed in `READ_OPS`): `ledger.accounts`, `ledger.journals`, `ledger.entries`, `ledger.entry_get`, `ledger.account_lines`, `ledger.trial_balance`, `ledger.partner_ledger`, `ledger.balance_sheet`, `ledger.cpc`, `ledger.vat_return`, `ledger.vat_deductions`, `ledger.periods`, `ledger.checks`, `ledger.rules`, `ledger.settings`, `ledger.close_checklist`, `ledger.partner_checks`.
- **Write ops** (all `stepUp: true`; `clientEventId` on every op whose function is an `_once`; `account_save`, `rule_save`, `settings_save` and `pause` take none: the same input twice gives the same state): `ledger.account_save`, `ledger.rule_save`, `ledger.settings_save`, `ledger.item_nature_set`, `ledger.bill_line_account_set`, `ledger.opening_vat_set` (`ledger.setup`); `ledger.post_manual`, `ledger.reverse` (`ledger.post_manual`); `ledger.period_lock`, `ledger.period_unlock`, `ledger.year_close`, `ledger.year_reopen`, `ledger.vat_declare`, `ledger.activate`, `ledger.activate_check` (the dry run: a write op that never commits, so it is not offered to read-only companies), `ledger.pause`, `ledger.resume` (`periods.close`, some owner); `contracts.holdback_release` (contracts-lane permission).
- **Web (Odoo-like look, replacing existing stub ids in `web/src/apps/comptabilite`):** `plan-comptable`, `journaux`, `pieces`, `grand-livre`, `balance-generale`, `bilan`, `compte-resultat`, `verrouillage` (months, year, checks, checklist, activation). The VAT return and the relevé are tabs on the existing `rapport-taxes`. The account picker for a bill line without item is one field on the existing bill form.

## Migration numbers

Main ends at `0224` (merged). **The lead holds `0230`–`0249` for this plan in `STATUS.md` before Task 1.** Used: `0230`–`0242`. `0243`–`0249` stay held for review fixes. No file below restates a function of another lane.

| No. | File | Task | Review |
|---|---|---|---|
| 0230 | `ledger_core` | 1 | **REVIEW STOP** (money structure, rights) |
| 0231 | `cgnc_chart` | 2 | normal + accountant |
| 0232 | `ledger_rules` | 3 | **REVIEW STOP** (the nature change posts money) + accountant |
| 0233 | `ledger_post_sales` | 4 | **REVIEW STOP** (money) |
| 0234 | `ledger_post_purchases` | 5 | **REVIEW STOP** (money) |
| 0235 | `ledger_post_treasury` | 6 | **REVIEW STOP** (money) |
| 0236 | `ledger_post_stock` | 7 | **REVIEW STOP** (stock, money) |
| 0237 | `ledger_activation` | 8 | **REVIEW STOP** (money, history) |
| 0238 | `ledger_periods` | 10 | **REVIEW STOP** (money) |
| 0239 | `ledger_manual` | 11 | **REVIEW STOP** (money, rights) |
| 0240 | `ledger_reports` | 12 | normal (leak check) |
| 0241 | `ledger_vat` | 13 | **REVIEW STOP** (tax figures) |
| 0242 | `expense_cash_events` | 16 | **REVIEW STOP** (money) |

## Blocks

| Block | Tasks | Ends with | Rough effort |
|---|---|---|---|
| A. Foundations | 1–3 | chart, rules, the one writer, first checks; only the item-nature reclass can post | 6 days |
| B. Sales (with holdbacks and their release), purchases, expenses post | 4–5 | REVIEW STOP: Sonnet security read + Fable verdict | 8 days |
| C. Payments, cash, stock, production post | 6–7 | REVIEW STOP: same | 7 days |
| D. Checks, books start, activation, shadow run | 8–9 | REVIEW STOP + dry run and timing on a copy of the pilot data (Ali's OK) | 7 days |
| E. Months, year close with accruals, manual entries | 10–11 | REVIEW STOP | 7 days |
| F. Reports, VAT return + relevé, API ops | 12–14 | REVIEW STOP (tax figures, leak check) | 10 days |
| G. Web screens + expense / cash ops | 15–16 | Ali tries it | 8 days |
| H. Docs, Postgres 16, races, final verdict | 17 | Fable final verdict; go-live gate = accountant's signature | 4 days |

About **57 working days (11 to 12 weeks)** of build + review; rough, not measured. This sits inside the "2–3 months" of DECISIONS 2026-11-20. To ship sooner, Block G (screens, Task 16) can move to a follow-up: 49 days. Do not start a block while the previous one is red.

---

## Tasks

### Task 1: Core tables, the one writer, the balance guard, first checks, permissions

**Files:**
- Create: `db/migrations/0230_ledger_core.sql`
- Modify: `db/src/permissions.ts`, `web/src/apps/permissions.ts`, `db/test/permission-matrix.test.ts`, `db/test/departments-and-pricing.test.ts`, `db/test/audit.test.ts`, `db/test/rls-meta.test.ts`, `db/test/permission-meta.test.ts`, `db/src/testing.ts` (helpers `expectLedgerClean`, `ledgerOn`, `lockPeriodForTest`), `contract/src/errors.ts`, `api/src/errors.ts`, `web/src/i18n/fr/` error labels, `api/test/health.test.ts`
- Test: `db/test/ledger-core.test.ts`, `api/test/ledger-errors.test.ts`

**Interfaces — produces:**
- Tables `ledger_accounts`, `ledger_journals`, `ledger_entries`, `ledger_lines`, `ledger_source_events`, `fiscal_years`, `fiscal_periods`, `ledger_settings` as in D1, with `company_id`, `UNIQUE (company_id, id)`, composite FKs, RLS (`ledger.view`), `GRANT SELECT` only, append-only triggers on entries, lines and source events (`number`, `fiscal_year` settable once).
- `app._ledger_post(p_company uuid, p_journal text, p_date date, p_doc_date date, p_origin text, p_source_type text, p_source_id uuid, p_source_event text, p_label text, p_lines jsonb, p_late text) returns uuid` — not granted. `p_lines` keys: `account_id, debit, credit, label, customer_id, supplier_id, project_id, cash_register_id, vat_rate_bp, vat_base`. `p_late`: `refuse`, `slide`, or `closing` (only with origin `closing` / `accrual`, D5). Merges identical lines, drops zero lines; nothing left → writes the source-event row with reason `zero`, returns NULL; same source key again → the first entry's id; not balanced → `unbalanced_entry`; group / inactive account → `account_not_postable`; missing partner → `invalid_event`; date before `books_start` or in a locked month → `period_locked` or slide (sets `crossed_year` when it changes fiscal year).
- `app._ledger_skip(p_company, p_source_type, p_source_id, p_source_event, p_reason)` — the builders' early exit.
- Statement trigger `ledger_lines_balanced` (D1). View `ledger_unbalanced` `WITH (security_invoker = true)`.
- `app.ledger_checks(p_as_of date default null) returns table (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)` — `ledger.view`; reads only. Rows here: `balanced`, `unbalanced_entries`. **Each of Tasks 4–8 restates it to add its own rows.**
- Seed of the 7 journals for every company (trigger on company creation + back-fill). Settings row per company, `live = false`.
- Permissions (D8). Error codes in the three API / web lists.

- [ ] **Step 1: Write failing tests** (a test-only wrapper calls `_ledger_post` as admin; **the test creates its own accounts** `T1` debit-type, `T2`, one group, one with `partner_kind = customer` — the real chart comes in Task 2):
  - 2 lines `Dr T1 175000 / Cr T2 175000` → 1 entry, total `175000`, 1 source-event row `posted`; lines `Dr 175000 / Cr 174999` → `unbalanced_entry`, nothing written
  - direct `INSERT` of one line as `app_owner` → `unbalanced_entry`; a balanced pair added to an existing entry → `unbalanced_entry`
  - `UPDATE` / `DELETE` / `TRUNCATE` on the three append-only tables as `app_owner` → `immutable_row`
  - same source key twice → same id, still 1 entry; a debit and a credit of `5000` on the same account and tags → NULL, source-event reason `zero`
  - line on the group account → `account_not_postable`; line on the partner account without customer → `invalid_event`
  - `lockPeriodForTest(2025, 3)` then an entry dated `2025-03-10` with `refuse` → `period_locked`; with `slide` → dated `2025-04-01`, `doc_date 2025-03-10`
  - `ledger_checks()` → 2 rows, both `0`; called inside a `READ ONLY` transaction → works
  - office → `0` rows on every table and on the view; B's owner sees none of A's rows; a line pointing at B's account → FK error
  - `set_role_permissions(X, {ledger.view})` also returns `costs.view`, `stock_value.view`, `vat.view`; four matrix probes; admin template has none of the 4; finance template now lists the 3 codes and `stock_value.view`
  - api: a function raising `period_locked` → HTTP 409 with that code, not 500
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full `npx vitest run` + `npx tsc --noEmit` in `db`, `contract`, `api`, `web` → PASS (allowed edits: the lists above).
- [ ] **Step 5:** Commit `feat(db): ledger core (accounts, journals, entries, balance guard, checks)`.

### Task 2: The CGNC chart

**Files:**
- Create: `db/data/cgnc.csv` (code; name; level), `db/scripts/cgnc-to-sql.ts`, `db/migrations/0231_cgnc_chart.sql` (generated INSERTs + copy function)
- Modify: `api/test/health.test.ts`
- Test: `db/test/cgnc-chart.test.ts`

**Interfaces — produces:**
- `cgnc_accounts(code, name, level)` — classes 1 to 8 only. Built **from the official CGNC text**, cross-checked against two published lists; expected size 115 postes, about 422 four-digit and 296 five-digit accounts. **[Verify: accountant signs the file]**. Do not copy any third party's file into git.
- `app._seed_ledger_accounts(p_company uuid)` + trigger on company creation + back-fill: copies the chart (`from_template = true`; **levels 1–3 are groups; every 4- and 5-digit account is postable**, also those that have 5-digit children in the official list).
- `partner_kind` set by the seed: customer on 3421, 3423, 3424, 3425, 3427, 4421; supplier on 4411, 4413, 4415, 4417, 3411.
- `app.save_ledger_account(p_id uuid, p_fields jsonb) returns uuid` — `ledger.setup`; creates a sub-account (code must extend an existing 4- or 5-digit code, digits only, max 10) or edits a company-made one; the parent stays postable; template rows → `immutable_row`; in use → `account_in_use` for a code change.

- [ ] **Step 1: Write failing tests:**
  - a new company has the same number of accounts as `cgnc_accounts`; spot checks of exact names: `3421` "Clients", `4411` "Fournisseurs", `4455` "Etat, TVA facturée", `34552` "Etat - TVA récupérable sur charges", `51111` "Chèques en portefeuille", `6114` "Variation de stocks de marchandises", `71321` "Variation des stocks de produits finis", `1191` "Résultat net de l'exercice (solde créditeur)"
  - every code's parent exists; 8 class roots; no duplicate code
  - the CSV and the migration agree (the test regenerates the SQL from the CSV and compares)
  - owner adds `514101 "BMCE compte courant"` under 5141 → created; **5141 is still postable** (a line on it is accepted); owner adds `44551` under 4455 → 4455 still postable
  - **accounts that have official sub-accounts are postable:** a test line is accepted on each of 3421, 4411, 5161, 6125, 6126, 6131, 6581, 7121, 7124, 3121, 3122, 3123; a line on poste `342` → `account_not_postable`
  - renaming template account 3421 → `immutable_row`; code `34A1` → `invalid_event`; office → `forbidden_role`
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): CGNC chart of accounts per company`.

### Task 3: Posting rules, frozen item nature, settings

**Files:**
- Create: `db/migrations/0232_ledger_rules.sql`
- Modify: `api/test/health.test.ts`, `db/README.md` (kinds)
- Test: `db/test/ledger-rules.test.ts`

**Interfaces — produces:**
- `ledger_account_rules(company_id, key, scope_type, scope_id, vat_rate_bp, account_id, vat_deductible)`; keys (fixed list, CHECK): `customers, customer_notes, customer_holdbacks, suppliers, supplier_notes, supplier_accruals, vat_collected, vat_deductible, vat_deductible_assets, vat_due, vat_credit, vat_withheld, vat_prorata_charge, bank, cash, cheques_in_hand, cheques_deposited, notes_deposited, cheques_issued, sales_goods, sales_finished, sales_no_item, purchase_goods, purchase_raw, purchase_consumable, purchase_packaging, purchase_no_item, stock_goods, stock_raw, stock_consumable, stock_packaging, stock_finished, var_goods, var_raw, var_consumable, var_packaging, var_finished, expense_default, contract_penalties, holdback_other, cash_shortage, cash_surplus, opening_balance, result_profit, result_loss`. Scopes: `expense_category`, `supplier`, `cash_register`, `item`. Seeded per company with the D4 defaults. Control keys: `stock_*`, `cash`, `cheques_in_hand`, `cheques_deposited`, `notes_deposited`, `customer_notes`, `supplier_notes`.
- `app._ledger_rule(p_company, p_key, p_scope_type default null, p_scope_id default null, p_rate default null) returns ledger_account_rules` — most specific first, then the company default; none → `rule_missing`. `app._ledger_is_control(p_account_id)`.
- `app.save_ledger_rule(...)` — `ledger.setup`; the default row of a key cannot be removed; target must be postable; a control key whose current account has a balance cannot be re-pointed (`account_in_use`); stock keys accept no `item` scope.
- `ledger_item_natures(id, company_id, item_id, nature)`; `app._item_nature(p_item_id)` — returns the frozen row, creating it on first use (D3); `app.set_item_ledger_nature_once(p_event, p_item_id, p_nature) returns uuid` (the nature row's id) — `ledger.setup`, PIN; posts the reclass entry when the item has value and the ledger is live (kind `ledger_item_nature`).
- `app.save_ledger_settings(p_fields jsonb)` — `ledger.setup`; keys as in D1 except `live`, `books_start`; `fiscal_start_month` locked once an entry exists.

- [ ] **Step 1: Write failing tests:**
  - every key resolves for a fresh company; `customers` → 3421, `var_finished` → 71321, `expense_default` → 6125
  - rule `vat_collected` narrowed to rate `2000` → sub-account `44551`; rate `1000` still → 4455, and a line on 4455 is still accepted
  - rule `expense_default` narrowed to expense category "Carburant" → company sub-account `612590` with `vat_deductible = false`; another category → default, deductible
  - rule `purchase_no_item` narrowed to supplier "Loueur" → 6131
  - deleting / blanking a default → `invalid_event`; deactivating an account used by a rule → `account_in_use`
  - item that is a product's stock item → frozen `finished` at first call; **then the product's `stock_item_id` is moved to another item and the company default is changed → the first item is still `finished`**
  - `set_item_ledger_nature_once` goods → raw material on an item worth `60000`, ledger on → entry Dr 3121 / Cr 3111 `60000`; replay of the event → same id
  - no account number appears in any function body of 0230–0232 (grep test on the migration text for 4-digit literals outside the seed section)
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): ledger posting rules and frozen item nature`.

**REVIEW STOP (Block A):** structure, rights, immutability, the reclass entry. Send `cgnc.csv`, the D4 table and D7 to the accountant now.

### Task 4: Sales post themselves (with marché holdbacks)

**Files:**
- Create: `db/migrations/0233_ledger_post_sales.sql`
- Modify: `api/test/health.test.ts`, `db/README.md` (kinds)
- Test: `db/test/ledger-sales.test.ts`

**Interfaces — produces:**
- `app._ledger_lines_invoice(p_invoice_id uuid) returns jsonb` (pure, D2) + `app._ledger_from_invoice(p_invoice_id uuid) returns uuid` (thin poster; neither is granted) and trigger `ledger_post` on `invoices` (D2). **Every builder of Tasks 5–7 has the same two-function shape** (`_ledger_lines_x` + `_ledger_from_x`). Kinds `invoice`, `credit_note`, `opening` as in D4, holdback lines included. Date = `invoice_date`, late = `refuse`.
- `app.release_holdback_once(p_event uuid, p_holdback_id uuid, p_released_on date) returns uuid` — the contracts-lane posting permission (`contracts.post`; check the exact code on main); only kind `retenue_garantie` (else `invalid_event`), invoice posted, not yet released (`already_decided`), date not in the future and not before the invoice (`invalid_date`); sets `released_on`. Kind `holdback_release`. **Nothing on main writes `released_on` today (checked by QA), so without this function 3423 would never clear. It writes a contracts-lane table: the lead tells that lane.** If that table's guards refuse the UPDATE, this migration adds `released_on` to their allowed columns.
- `app._ledger_lines_holdback_release` / `app._ledger_from_holdback_release(p_holdback_id uuid)` and trigger on `invoice_holdbacks` (`released_on` set, kind `retenue_garantie`). Date = `released_on`, late = `refuse`.
- `ledger_checks` restated: + `receivables` (all customer partner accounts together, 3423 included, vs posted invoices − credit notes − customer payments not bounced / cancelled − holdbacks posted to non-partner accounts (penalty, withheld VAT, other) + manual partner lines), `sales_ht:<month>`, `vat_collected:<month>:<rate>` (vs `invoices` / `invoice_vat_totals`, from `books_start`). **The sales and VAT rows count only lines of entries made by documents** (`origin = 'auto'`, source invoice), so a VAT settlement, an opening entry or a manual correction never makes them differ.

- [ ] **Step 1: Write failing tests** (ledger on, basis `ht`, prices without VAT):
  - invoice: goods line HT `100000` at 20 % (VAT `20000`) + line without item HT `50000` at 10 % (VAT `5000`) → 1 entry in `VT`: Dr 3421 `175000` (customer set); Cr 7111 `100000`; Cr 7124 `50000`; Cr 4455 `20000` (rate `2000`, base `100000`); Cr 4455 `5000` (rate `1000`, base `50000`)
  - a line HT `30000` at 0 % → revenue line tagged rate `0`, no VAT line
  - credit note for half the goods line → Dr 7111 `50000`, Dr 4455 `10000`, Cr 3421 `60000`
  - a price-includes-VAT invoice: the entry uses the stored `ht / vat / ttc` — no centime differs
  - **décompte invoice** HT `1000000`, VAT `200000`, holdbacks: retenue de garantie `70000`, pénalité `10000`, remboursement d'avance `100000`, retenue à la source `150000` → same entry also has Dr 3423 `70000` (customer), Dr 6581 `10000`, Dr 3458 `150000`, Cr 3421 `230000`; **no line for the advance refund**; 3421 for that customer = `970000`; with the `100000` advance received earlier by transfer (a credit on 3421) it is `870000`, the net the buyer pays
  - `release_holdback_once(…, '2025-09-01')` → Dr 3421 `70000` / Cr 3423 `70000`; again → `already_decided`; on the penalty holdback → `invalid_event`; the buyer then pays `70000` → 3421 and 3423 are both `0` for that customer
  - customer opening balance `80000` → journal `AN`: Dr 3421 / Cr 3497
  - invoice with a project → revenue lines carry `project_id`
  - invoice dated in a locked month → `period_locked` (use a date that passes the `backdated` guard first), invoice still draft
  - ledger off → posting works, `0` entries, `0` source-event rows
  - posting twice (`already_decided`) → still 1 entry; draft cancel → 0 entries
  - `expectLedgerClean` after each case; the full existing `invoices` and décompte suites pass unchanged
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): invoices, credit notes and holdbacks post to the ledger`.

### Task 5: Supplier bills and expenses post themselves

**Files:**
- Create: `db/migrations/0234_ledger_post_purchases.sql`
- Modify: `api/test/health.test.ts`, `db/README.md` (kinds)
- Test: `db/test/ledger-purchases.test.ts`

**Interfaces — produces:**
- `ledger_line_accounts(company_id, supplier_invoice_line_id, account_id, vat_deductible)`; `app.set_bill_line_account_once(p_event, p_line_id, p_account_id, p_vat_deductible) returns uuid` — `ledger.setup` or `purchases.post`; only while the bill is not confirmed; line must have no item; account class 2 or 6, postable (kind `ledger_bill_line_account`).
- `app._ledger_from_supplier_invoice(p_id uuid)`, trigger on `supplier_invoices` (INSERT `confirmed` or UPDATE to `confirmed`). Date = `invoice_date`, late = `slide`.
- `app._ledger_from_expense(p_id uuid, p_event text)`, trigger on `expenses`. Confirm date = `expense_date` (slide); cancel date = `app._casablanca_day(cancelled_at)`.
- Both read `companies.cost_basis` (D3) and the deductibility rules (D4).
- `ledger_checks` restated: + `payables` (supplier partner accounts, accrual lines on 4417 counted on both sides), `purchase_vat` (cumulative from `books_start`: 3455x lines **of entries made by bills and expenses only** vs their deductible VAT, so a settlement, an opening entry, a prorata or cash-limit correction never makes it differ).

- [ ] **Step 1: Write failing tests:**
  - basis `ht`, bill `120000` with VAT `20000`, one goods line → `AC`: Dr 6111 `100000`; Dr 34552 `20000`; Cr 4411 `120000` (supplier set)
  - same bill, basis `ttc` → Dr 6111 `120000`; Cr 4411 `120000`; no VAT line
  - line without item "Sous-traitance" `6000` / `1000` on a project → Dr 6126 `5000` with the project; Dr 34552 `1000`
  - line without item with a chosen account `6131` (rent) → Dr 6131; supplier rule → its account when no line account is set
  - **equipment:** line `240000` / `40000` with chosen account `2355` → Dr 2355 `200000`; Dr 34551 `40000`
  - **not deductible:** line `12000` / `2000` marked `vat_deductible = false` → Dr its account `12000`, no VAT line
  - supplier credit note `1200` / `200` → Dr 4411 `1200`; Cr 6126 `1000`; Cr 34552 `200`
  - supplier opening balance `45000` (inserted already confirmed) → `AN`: Dr 3497 / Cr 4411
  - bill dated in a locked month → confirmed; entry dated the first open day, `doc_date` = the bill date
  - expense `24000` / VAT `4000`, with a supplier that has an ICE, paid from a cash box → `CS`: Dr 6125 `20000`; Dr 34552 `4000`; Cr 5161 `24000` (cash box set)
  - same expense **without supplier** → Dr 6125 `24000`; Cr 5161 `24000`; with `expense_vat_needs_supplier = false` → split again
  - category "Carburant" (rule not deductible) → Dr `612590` `24000`
  - **the hole:** expense paid from the bank → `BQ`: Cr 5141 `24000`
  - expense cancelled → second entry, sides swapped, dated the cancel day; rejected expense → nothing
  - bill rejected → nothing; ledger off → nothing; `expectLedgerClean` after each case
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): supplier bills and expenses post to the ledger`.

**REVIEW STOP (Block B): money.** Sonnet security read, then Fable verdict.

### Task 6: Payments, cheques, LCN, cash

**Files:**
- Create: `db/migrations/0235_ledger_post_treasury.sql`
- Modify: `api/test/health.test.ts`
- Test: `db/test/ledger-treasury.test.ts`

**Interfaces — produces:**
- `app._ledger_holding_account(p_payment payments, p_status app.payment_status) returns uuid` — the D4 "sits in" table, by rule key.
- `app._ledger_from_payment_status(p_history_seq bigint)`, trigger on `payment_status_history` INSERT: moves the payment amount from the previous status's account (first row: the partner account) to the new one. Date = `on_day`, late = `refuse`.
- `app._ledger_from_cash_movement(p_id uuid)`, trigger on `cash_movements` INSERT (D2; skipped kinds leave a source-event row).
- `ledger_checks` restated: + `cash:<box>` (one per cash box vs `cash_register_balances`), `cheques_in_hand`, `cheques_deposited`, `notes` (vs payments in those statuses); information row `bank_vs_typed`.

- [ ] **Step 1: Write failing tests:**
  - cash payment in `30000` → Dr 5161 (cash box) / Cr 3421; exactly 1 entry; the cash row has a source-event row `covered_by_payment`
  - transfer in `50000` → Dr 5141 / Cr 3421
  - cheque in `60000`: recorded → Dr 51111 / Cr 3421; deposited → Dr 51112 / Cr 51111; cleared → Dr 5141 / Cr 51112; bounced → Dr 3421 / Cr 5141. Balance of 3421 for that customer is back to where it started
  - cheque recorded → cleared directly → Dr 5141 / Cr 51111; recorded → cancelled → Dr 3421 / Cr 51111
  - LCN in `90000`: Dr 3425 / Cr 3421; deposited Dr 51132 / Cr 3425; cleared Dr 5141 / Cr 51132
  - supplier cheque out `40000`: recorded → Dr 4411 / Cr 5141; cleared → no entry, source-event reason `zero`
  - supplier LCN out: Dr 4411 / Cr 4415; cleared Dr 4415 / Cr 5141; bounced before clearing → Dr 4415 / Cr 4411
  - cash payment cancelled → Dr 3421 / Cr 5161, 1 entry
  - bank deposit slip marked done for 2 cheques → 2 entries on the slip day
  - allocate, release → `0` new entries
  - cash box: opening `100000` → Dr 5161 / Cr 3497; to bank `20000` → Dr 5141 / Cr 5161; count shows `-500` → Dr `cash_shortage` / Cr 5161
  - payment dated in a locked month → `period_locked`; `expectLedgerClean` after each case
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): payments, instruments and cash post to the ledger`.

### Task 7: Stock and production

**Files:**
- Create: `db/migrations/0236_ledger_post_stock.sql`
- Modify: `api/test/health.test.ts`
- Test: `db/test/ledger-stock.test.ts`

**Interfaces — produces:**
- `app._ledger_from_stock_movement(p_id uuid)`, trigger `ledger_post` on `stock_movements` INSERT (D3, D4). Date = `occurred_at` as a Casablanca day, late = `slide`. Uses `_item_nature` (frozen). A `reversal` row copies the accounts of the entry of the row it reverses (found by source key); when that row has no entry (it was before `books_start`), it uses the frozen nature.
- `ledger_checks` restated: + `stock:<account>` — **one row per stock account**: balance of 3111 / 3121 / 3122 / 3123 / 3151 (and their sub-accounts by rule) vs `item_costs.total_value_centimes` summed by frozen nature. Information rows: `damaged_stock_value`, `open_runs_value`, `received_not_billed`, `bought_finished_items`.

- [ ] **Step 1: Write failing tests** (basis `ht` unless said):
  - receipt of goods `10` for `100000` → `ST`: Dr 3111 `100000` / Cr 6114 `100000`; delivery of `4` → Dr 6114 `40000` / Cr 3111 `40000`
  - bill confirmed on that receipt at `110000` HT, `6` still in stock → `revaluation` of **`+6000`** (main posts only the share still on hand, `0099`) → Dr 3111 / Cr 6114 `6000`; the purchase entry of Task 5 shows 6111 `110000`
  - raw material issued to a run `207000` → Dr 61241 (with the project) / Cr 3121; return to stock mirrors it
  - run closed, output value `277000` (materials `207000` + labour `70000`) → Dr 3151 / Cr 71321 `277000`
  - delivery of the finished product → Dr 71321 / Cr 3151
  - customer return via credit note, supplier return via supplier credit note → mirrors
  - stock opening `50000` → `AN`: Dr 3111 / Cr 3497
  - transfer between two stores, scrap into the damaged store → `0` entries, source-event reason `transfer`; count of the damaged store down to `0` → Dr 6114 / Cr 3111 for its value
  - receipt cancelled → the `reversal` row posts the mirror; manual `reverse_stock_movement` and `revalue_item` post
  - **nature frozen:** an item received as goods; later it becomes a product's stock item; its next delivery still posts 6114 / 3111; the reversal of its first receipt posts 3111 / 6114
  - direct-use site: receipt into the site posts 2 entries (in, then consumed with the project)
  - basis `ttc`: receipt `120000` TTC → Dr 3111 `120000`
  - a movement worth `0` → no entry, reason `zero`
  - after each case `expectLedgerClean` (each `stock:<account>` row `0`)
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS; `stock.test.ts`, `stock-corrections.test.ts`, production suites untouched.
- [ ] **Step 5:** Commit `feat(db): stock movements and production post to the ledger`.

**REVIEW STOP (Block C): money + stock.** Sonnet security read, then Fable verdict.

### Task 8: Books start, activation, replay, pause

**Files:**
- Create: `db/migrations/0237_ledger_activation.sql`
- Modify: `db/README.md` (kinds), `db/src/testing.ts`, `api/test/health.test.ts`
- Test: `db/test/ledger-activation.test.ts`, `db/test/ledger-activation.concurrent.test.ts`

**Interfaces — produces:**
- `ledger_activations(id, company_id, books_start, recovers_vat, result jsonb, by, at)`.
- `ledger_checks` restated: + `events_posted` (source rows of the 7 tables without a `ledger_source_events` row), information row `opening_account` (balance of 3497). `app.ledger_checks_by_partner(p_kind text)` — drill-down.
- `app.ledger_activate(p_books_start date, p_recovers_vat boolean, p_dry_run boolean default false) returns jsonb` (D6); `app.ledger_activate_once(p_event, p_books_start, p_recovers_vat) returns uuid` (kind `ledger_activate`).
- `app._ledger_carry_in(p_company, p_start)` and `app._ledger_replay(p_company, p_from)` — D6 steps 3 and 4.
- `app.ledger_pause()`, `app.ledger_resume_once(p_event) returns uuid` — owner (D2 emergency exit; resume = replay of missing events + checks, else `ledger_mismatch`).
- `p_books_start` must be the first day of a month and not in the future, else `invalid_date`. Any earlier date is allowed (the accountant decides).

- [ ] **Step 1: Write failing tests:**
  - **cut-off:** a company with history from 2024 (invoice A `120000` unpaid, invoice B paid, a bill half paid, stock received and partly sold, a cheque in hand, a cash box) and events in 2026 (2 invoices, 1 credit note, a bill with receipt, the old cheque cleared, a cheque bounced, a cash expense, a bank expense, a run, a scrap). `ledger_activate('2026-01-01', true, true)` → `ok: true`, every diff `0`, afterwards `0` entries exist and `live` is false
  - real activation → `live` true; **`0` entries dated before `2026-01-01`; no fiscal year before 2026**; journal `AN` on `2026-01-01` holds: Dr 3421 `120000` for A's customer, the supplier balance on 4411, the stock value per stock account, the cash balance, Dr 51111 for the cheque in hand, all against 3497; classes 6 and 7 have nothing from 2024
  - the 2024 cheque clearing in 2026 → Dr 5141 / Cr 51111
  - entry count = the hand-counted number of 2026 events + the carry-in entries; a second call → `already_decided`
  - basis `ttc` and `p_recovers_vat = true` → `basis_conflict`; basis `ttc` and one posted invoice with VAT → `basis_conflict`
  - forced mismatch (test hook that corrupts one builder) → dry run returns `ok: false` with the differing row; real run → `ledger_mismatch`, `0` entries left, `live` false, the same event id can be retried
  - after activation, one more of each event → checks still all `0`; an invoice dated 2025 → `period_locked`; a bill dated 2025 → entry on the first open day
  - pause → an invoice posts with no entry and `events_posted` = `1`; resume → `0`, entry present
  - office → `forbidden_role`; a non-owner holding `periods.close` → `forbidden_role`
  - (concurrent, PG 16) activation while a payment and a stock receipt are in flight → each ends with exactly one entry, no deadlock
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): ledger books start, activation, replay and pause`.

### Task 9: Shadow run, timing, pilot dry run

**Files:** Modify `db/src/seed.ts` (`seedCompany`) and `db/src/testing.ts` (env `LEDGER_SHADOW=1`: every seeded company is created live with `books_start` 2000-01-01, and `asUser` ends each call with `ledger_unbalanced` empty and `events_posted = 0`); `db/package.json` script `test:shadow`; `db/test/ledger-timing.test.ts`.

- [ ] **Step 1:** Run the whole existing db suite with `LEDGER_SHADOW=1`. Every test must stay green. A red test = a business flow the ledger breaks or a missing rule: fix the builder, never the old test. Tests that pin row counts of audit or of "all tables" may be exempted by name, listed in the commit.
- [ ] **Step 2:** Same for the api suite (`api/test`).
- [ ] **Step 3 (timing, PG 16):** a generated company with 50 000 events: print the time of the dry-run activation and of `ledger_checks()` (the month lock is timed in Task 10, the trial balance in Task 12). Targets: activation under 10 s, the others under 3 s. Over target → say so; activation then gets the CLI path of D6 in Task 17.
- [ ] **Step 4 (needs Ali's OK: copy of real data):** restore a copy of the pilot database into local Postgres 16, run the dry run with the books start the accountant chose, save the checks and the time to `docs/reviews/ledger-pilot-dry-run.md`. No write on the live server.
- [ ] **Step 5:** Commit `test(db): ledger shadow run and timing`.

**REVIEW STOP (Block D): money + history.** Sonnet security read, then Fable verdict.

### Task 10: Months, legal numbers, year close with accruals

**Files:**
- Create: `db/migrations/0238_ledger_periods.sql`
- Modify: `api/test/health.test.ts`, `db/README.md` (kinds)
- Test: `db/test/ledger-periods.test.ts`, `db/test/ledger-periods.concurrent.test.ts`

**Interfaces — produces:**
- `ledger_period_events(id, company_id, fiscal_year_id, period_id, action, reason, numbered_count, by, at)`.
- `app.lock_period_once(p_event uuid, p_year integer, p_month integer) returns uuid` (the log row; the count is read from it) — `periods.close`; not the oldest open month → `invalid_transition`; a blocking check differs → `ledger_mismatch`; month not finished → `invalid_date`. Checks first without lock, then the period row FOR UPDATE, then the month's own rows re-checked (D5).
- `app.unlock_period_once(p_event, p_year, p_month, p_reason) returns uuid` — owner; `year_closed`, `document_linked` (declared VAT), blank reason → `invalid_event`.
- `app.close_fiscal_year_once(p_event, p_fiscal_year_id) returns uuid`; `app.reopen_fiscal_year_once(p_event, p_fiscal_year_id, p_reason) returns uuid` — D5 (accrual, closing entry numbered at once, mirror, next year created).
- `app.ledger_periods()` and `app.ledger_close_checklist(p_fiscal_year_id)` — reads.
- Kinds `ledger_period_lock`, `ledger_period_unlock`, `ledger_year_close`, `ledger_year_reopen`.

- [ ] **Step 1: Write failing tests:**
  - March 2025 with 3 `VT` entries and 2 `ST` entries → lock → `VT` numbers 1, 2, 3 in (date, seq) order, `ST` 1, 2; April lock continues at 4 and 3; replay of the lock event → same log row
  - locking April before March → `invalid_transition`
  - after the lock: invoice dated in March → `period_locked`; bill dated in March → entry on the first open day; number of a locked entry cannot be changed (`immutable_row`)
  - unlock March while April is locked → `invalid_transition`; unlock April → ok; relock → new entries numbered after the old ones
  - year 2025: sales `600000`, purchases `250000`, variation credit `50000` (this figure includes the receipt that follows), a December receipt of `30000` from supplier S with no bill dated by `2025-12-31` → close: accrual Dr 6111 `30000` / Cr 4417 `30000` (supplier S on the line) dated `2025-12-31`; closing entry moves `370000` to 1191; classes 6 and 7 total `0`; **both entries carry OD numbers that continue December's, with no gap, and no entry of a locked month is without a number**; mirror Dr 4417 / Cr 6111 on the first open day of 2026; fiscal year 2026 exists
  - the bill for that receipt confirmed in 2026 → 6111 of 2026 nets to `0` for it; a bill dated January and confirmed **before** the close leaves the accrual unchanged (measured as of `2025-12-31`)
  - a service bill dated December 2025 confirmed after the close → entry in 2026 with `crossed_year = true`
  - a loss goes to 1199; close with an open month → `invalid_transition`; reopen → reversals numbered at once
  - checklist rows present (income tax, wages, stock count, open runs, damaged stock)
  - timing (PG 16): month lock on the 50 000-event company of Task 9, time printed, target under 3 s
  - (concurrent, PG 16) a posting and a lock of the same month: either the entry is in the month and numbered, or it is refused / slid; never an unnumbered entry in a locked month
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): fiscal months, legal numbering, year close`.

### Task 11: Manual entries, reversal, opening balance

**Files:**
- Create: `db/migrations/0239_ledger_manual.sql`
- Modify: `api/test/health.test.ts`, `db/README.md` (kinds)
- Test: `db/test/ledger-manual.test.ts`

**Interfaces — produces:**
- `app.post_ledger_entry_once(p_event uuid, p_journal text, p_date date, p_label text, p_ref text, p_lines jsonb) returns uuid` — `ledger.post_manual`; journals `OD`, `BQ`, `AN` only; date in an open month, not in the future, not before `books_start`; at least 2 lines; a control account → `control_account`; a partner account without its partner → `invalid_event`; label required; origin `manual` (`opening` in `AN`). Kind `ledger_manual`.
- `app.reverse_ledger_entry_once(p_event, p_entry_id, p_date, p_reason) returns uuid` — manual / opening entries only (an automatic entry is undone by undoing its document → `invalid_event`); once (`already_reversed`); a reversal cannot be reversed. Kind `ledger_reverse`.
- Requires the ledger live (`ledger_not_live`).

- [ ] **Step 1: Write failing tests:**
  - bank fees: Dr 6147 `1500` / Cr 5141 `1500` in `BQ` → 1 entry; same event again → same id; same event, other amount → `invalid_event`
  - opening balance in `AN`: Dr 2340 `500000`, Dr 5141 `120000`, Cr 1111 `300000`, Cr 3497 `320000` → posted, origin `opening`
  - a line on 3111, 5161, 51111 or 3425 → `control_account`
  - **bad debt:** Dr 6182 `50000` / Cr 3421 `50000` with the customer → posted; `receivables` check still `0`; `ledger_checks_by_partner` shows the manual line; the same line without customer → `invalid_event`
  - advances moved: Dr 3421 / Cr 4421 `40000` with the customer → posted
  - work in progress: Dr 3131 / Cr 7131 → posted
  - unbalanced → `unbalanced_entry`; journal `VT` → `invalid_event`; locked month → `period_locked`
  - reverse the bank-fee entry → mirror entry, `reverses_id` set; again → `already_reversed`; reversing an invoice's entry → `invalid_event`
  - office → `forbidden_role`; B's owner on A's entry → `not_found`; ledger off → `ledger_not_live`
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): manual ledger entries and reversals`.

**REVIEW STOP (Block E): money + rights.** Sonnet security read, then Fable verdict.

### Task 12: Reports

**Files:**
- Create: `db/migrations/0240_ledger_reports.sql` (includes global table `cgnc_report_lines`: statement, order, label, account prefixes, sign)
- Modify: `api/test/health.test.ts`, `db/test/rls-meta.test.ts`
- Test: `db/test/ledger-reports.test.ts`

**Interfaces — produces** (all `ledger.view`, `STABLE`, no locks, no row creation):
- `app.ledger_trial_balance(p_from date, p_to date, p_level integer default null)` → account, name, opening debit / credit, period debit / credit, closing debit / credit
- `app.ledger_account_lines(p_account_id uuid, p_from date, p_to date, p_after text, p_limit integer)` → lines with running balance; the cursor is text (exact)
- `app.ledger_entries_list(p_journal text, p_from date, p_to date, p_after text, p_limit integer)` (`p_journal` NULL = every journal in legal-number order: the livre-journal listing), `app.ledger_entry(p_id uuid)`
- `app.ledger_partner_lines(p_kind text, p_partner_id uuid, p_from date, p_to date)`
- `app.ledger_balance_sheet(p_as_of date)`, `app.ledger_cpc(p_from date, p_to date)` → rows (section, order, label, amount) from `cgnc_report_lines`; the opening account shows under 3497 or 4497 by sign **[Verify layout with the accountant]**

- [ ] **Step 1: Write failing tests** on one fixture (the Task 8 history):
  - trial balance: total debits = total credits; closing of 3421 = the receivables check; class 7 opening is `0` at the start of the fiscal year
  - grand livre of 5141: running balance of the last line = its trial-balance closing; paging 2 by 2 returns each line once
  - CPC: produits d'exploitation − charges d'exploitation = hand-computed result = the amount the year close would post
  - bilan: total actif = total passif (with the running result line); a past year not closed appears as one line; a customer with a credit balance of `40000` shows on the passif, not netted against the others
  - partner lines of one customer end at that customer's balance
  - every report runs inside a `READ ONLY` transaction; office → `forbidden_role`; B's owner → `0` rows / `not_found`
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): ledger reports (balance, grand livre, journals, bilan, CPC)`.

### Task 13: VAT return, relevé des déductions, declaration

**Files:**
- Create: `db/migrations/0241_ledger_vat.sql`
- Modify: `api/test/health.test.ts`, `db/README.md` (kinds)
- Test: `db/test/ledger-vat.test.ts`

**Interfaces — produces:**
- `ledger_opening_vat(company_id, invoice_id, supplier_invoice_id, vat_centimes, vat_rate_bp)`; `app.set_opening_vat_once(p_event, p_kind, p_document_id, p_vat_centimes, p_rate_bp) returns uuid` — `ledger.setup`; only `kind = 'opening'` documents; `0 ≤ vat ≤ total` (kind `ledger_opening_vat`).
- `vat_returns(company_id, year, period_no, period_kind, regime, lines jsonb, collected_centimes, deductible_centimes, withheld_centimes, credit_used_centimes, due_centimes, credit_centimes, entry_id, declared_by, declared_at)` — append-only, `ledger.view`.
- `app.ledger_vat_return(p_year integer, p_period integer) returns table (side text, line text, vat_rate_bp integer, base_centimes bigint, vat_centimes bigint, flag text)` — `ledger.view`; all rules of D7.
- `app.ledger_vat_deductions(p_year integer, p_period integer)` — the relevé (D7).
- `app.declare_vat_return_once(p_event, p_year, p_period) returns uuid` — `periods.close`; periods in order from the one containing `books_start`; posts the settlement entry on the last day of the period (must be open); kind `ledger_vat_declare`.

- [ ] **Step 1: Write failing tests:**
  - regime `debit`, March: invoices VAT `20000` (20 %) + `5000` (10 %), bill VAT `12000` paid in March → collected `25000`, deductible `12000`, due `13000`
  - regime `encaissement`: invoice `30000` (VAT `5000`) paid `15000` cash in April and `15000` by cheque cleared in May → April collected `2500`, May `2500` (the existing 0034 numbers); an invoice with two rates: per-rate figures add up exactly to `vat_settled_summary`
  - **advance:** `120000` received by transfer in April, not allocated → April collected `20000` at 20 %; allocated in May to an invoice at 10 % (VAT `10909` on `120000`) → May shows `10909 − 20000 = −9091`; April's declared return unchanged
  - **old invoice:** open item `60000` from before the start, paid in April; with `ledger_opening_vat` `10000` → April collected `10000`; without it → `10000` at the default rate, flag `opening_vat_unconfirmed`
  - **withheld, counted once:** the décompte invoice of Task 4 (TTC `1200000`, VAT `200000`, withheld `150000`); the buyer pays `870000` → line "retenue à la source" `150000` on the invoice date (also "already paid" `150000`) + cash share `870000 × 50000 / 1050000` = `41429`; total `191429`, never above `200000`; the `100000` advance allocated to it adds `4762`; the retenue paid later adds `3333`
  - **non-deductible** bill line and no-supplier expense of Task 5 → absent from deductible and from the relevé
  - **prorata** `8000` (80 %): deductible `12000` → deducted `9600`, `2400` to `vat_prorata_charge`
  - **cash limit** set to `500000`: a bill of `600000` paid in cash → its VAT left out, listed "to regularise"; limit NULL → counted
  - equipment VAT shows on the 34551 line; relevé rows carry supplier IF / ICE, number, date, HT, VAT, rate, method, payment day; an item paid 13 months ago → flag `over_12_months`
  - catch-up: April declared; an allocation later attached to a payment cleared in April → shows in May; a cheque counted in April that bounces in May → May shows `−2500`
  - **credit carried and used:** March collected `10000`, deductible `25000` → entry Dr 4455 `10000`, Dr 3456 `15000`, Cr 34552 `25000`; April collected `40000`, deductible `5000` → Dr 4455 `40000`, Cr 34552 `5000`, Cr 3456 `15000`, Cr 4456 `20000`; 3456 back to `0`
  - declaring April before March → `invalid_transition`; declared month cannot be unlocked (`document_linked`); first declarable period = the one containing `books_start`
  - **checks survive a declaration:** declare March, type an opening entry on 4455 / 3455 / 3456, then lock March → `ledger_checks()` all `0` and the lock works
  - an advance received before `books_start` and allocated after it → no line either way
  - old supplier bill (opening item) paid after the start with `ledger_opening_vat` `8000` → deductible `8000`; without it → `0`, flagged
  - basis `ttc` company → no deductible lines
  - the existing `vat_summary` / `vat_settled_summary` tests untouched
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): VAT return, relevé des déductions, declaration`.

### Task 14: Contract and API ops

**Files:**
- Create: `contract/src/ops/ledger.ts`, `api/src/registry/ledger.ts`, `api/test/ledger-ops.test.ts`
- Modify: `contract/src/index.ts`, `api/src/registry/index.ts`, `api/test/read-ops.ts` (`READ_OPS`), `api/test/setup-ops.test.ts`, `api/test/registry-meta.test.ts` lists if pinned
- Modify (contracts lane, tell that lane): `contract/src/ops/contracts.ts` + `api/src/registry/contracts.ts` (`CONTRACTS_ENTRIES`) for `contracts.holdback_release` — it lives with the other contracts ops, not in the ledger files

**Interfaces — produces:** the 17 read ops and 18 write ops of D9, each one `app.*` call with literal SQL and `$n` params; write ops `stepUp: true` with `clientEventId`; guards declared as in D8.

- [ ] **Step 1: Write failing tests:** each op once as finance (ok) and as office (403); write ops without a fresh PIN → step-up refused; replay of a write op with the same `clientEventId` → same result, with other content → `invalid_event`; `ledger.period_lock` replay returns the same count; `ledger.activate_check` writes nothing; read ops work for a read-only company; `invoices.post` into a locked month → 409 `period_locked`; shop phone and AI connector → refused on all 35.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `api` and `contract` suites + `tsc` → PASS.
- [ ] **Step 5:** Commit `feat(api): ledger ops`.

**REVIEW STOP (Block F): tax figures + leak check.** Sonnet security read, then Fable verdict.

### Task 15: Web screens (8)

**Files:** `web/src/apps/comptabilite/` (new `ledger.ts` / `ledger.*.tsx`), `web/src/apps/comptabilite/screens.ts`, `web/src/apps/registry.ts` (stub ids become real: `plan-comptable`, `journaux`, `pieces`, `grand-livre`, `balance-generale`, `bilan`, `compte-resultat`, `verrouillage`), `web/src/i18n/fr/compta.json`.

- [ ] **Step 1:** `plan-comptable` (tree list, add sub-account dialog) and `journaux` (list).
- [ ] **Step 2:** `pieces` (list with journal / date filters, read form with lines and a link to the source document, "Nouvelle pièce" manual form that refuses to save unless debit = credit and asks the partner on partner accounts, "Extourner" on manual entries).
- [ ] **Step 3:** `balance-generale`, `grand-livre` (click an account in the balance → its lines), `bilan`, `compte-resultat` (read only, date pickers, export CSV in MAD).
- [ ] **Step 4:** `verrouillage`: months with Lock / Unlock, year close with its checklist, the checks list (green / red with the difference, information rows in grey), the activation wizard (books start → recover VAT yes / no → dry run → result → go live), the key rule choices, pause / resume for the owner. VAT return and relevé tabs on `rapport-taxes` (flags in red, export CSV). Account field on a bill line without item.
- [ ] **Step 5:** Web tests + screenshot baselines as the app does; menu entries hidden without `ledger.view`. Commit `feat(web): ledger screens`.

### Task 16: Ops for expenses and cash (existing hole)

**Files:**
- Create: `db/migrations/0242_expense_cash_events.sql`; ops in `contract/src/ops/money.ts`, `api/src/registry/money.ts`; `api/test/expense-cash-ops.test.ts`
- Modify: `db/README.md` (kinds), `api/test/read-ops.ts`, `api/test/health.test.ts`

**Interfaces — produces:** `_once` wrappers (0047 pattern; each stores a row uuid: the expense id, the cash movement id, the register id, the bank balance entry id) `confirm_expense_once`, `cancel_expense_once`, `post_cash_movement_once`, `count_cash_once`, `create_cash_register_once`, `set_bank_balance_once`; ops `expenses.list`, `expenses.get` (reads), `expenses.confirm`, `expenses.reject`, `expenses.cancel`, `cash.move`, `cash.count`, `cash.register_create`, `cash.bank_balance_set` (PIN on the writes; existing permission codes). No change to the original functions. `count_cash` with no difference writes no row: the wrapper then stores the register id.

- [ ] **Step 1: Write failing tests:** each op as the right role / wrong role; replay; an expense confirmed through the op posts its ledger entry; `cash.count` with a difference posts the adjustment entry.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(api): expense and cash ops`. The Notes de frais screen itself is a separate web task.

**REVIEW STOP (Block G): money (Task 16); Ali tries the screens.**

### Task 17: Documentation and full verification

**Files:** Modify `db/README.md`, `STATUS.md`, `db/gaps/comptabilite.md`; `tools/` CLI script `ledger-activate` only if Task 9 timing asked for it; propose (do not apply without the lead) a line in `DECISIONS.md` and `PROJECT.md`

- [ ] **Step 1:** `db/README.md`: migrations `0230`–`0242`; the tables; the trigger table (D2) and **the rule "a new money or stock event needs its builder and its source-event row"**; the posting table (D4); rule keys; the 4 codes; error codes; `client_events` kinds; the lock rule; the [Verify] register as a go-live gate.
- [ ] **Step 2:** `db/gaps/comptabilite.md`: mark which stubs are now built. `STATUS.md`: built / open questions / "Next free migration" line.
- [ ] **Step 3:** From `db/`, `api/`, `contract/`, `web/`: `npx vitest run` and `npx tsc --noEmit`; paste the counts as printed. Run `npm run test:shadow`.
- [ ] **Step 4 (Postgres 16, Docker):** full suite from an empty database, `0001`–`0242`, including the balance-guard tests of Task 1. Run the concurrent tests of Tasks 8 and 10 and add: two postings on one company at once (no deadlock, both entries balanced); two manual entries with one event id. Record the output in the README.
- [ ] **Step 5:** Propose to the lead: switch the default to "ledger on" for newly created companies (Question 13). Commit `docs(db): general ledger`.

**Final: Fable verdict on the whole branch before merge. Go-live on the pilot = a separate step, with Ali's yes and the accountant's signature.**

---

## [Verify] register (nothing below is confirmed; each has one home)

Article numbers come from the accounting QA, who could not open the legal texts; they are pointers for the accountant, not facts.

| Point | Home in the code | Who confirms |
|---|---|---|
| The chart itself (codes, names, levels, groups) | `db/data/cgnc.csv` | accountant |
| Every default of the posting table D4 | seed of `ledger_account_rules` | accountant |
| Perpetual stock through 6114 / 6124x / 7132x on every movement | `_ledger_from_stock_movement` | accountant |
| Books start: opening = last filed balance sheet; years before it untouched (loi 9-88 art. 1–2, 11, unverified) | `ledger_activate`, `books_start` | accountant |
| Basis `ttc` only for a company outside VAT | `ledger_activate` (`basis_conflict`) | accountant |
| Credit notes as a mirror of the invoice (not 7119 / 6119) | builders of Tasks 4, 5 | accountant |
| Opening account 3497 (shown as 4497 when a credit) | rule `opening_balance` | accountant |
| Cash count differences: which accounts (6588 / 7588 are placeholders) | rules `cash_shortage`, `cash_surplus` | accountant |
| Cheques we write: bank credited at once | rule `cheques_issued` | accountant |
| Holdbacks: 3423, 6581, what `retenue_source` really is (VAT withheld, CGI art. 117 / LF 2024, rate and scope unverified), withheld VAT counted once at the invoice date, VAT on penalties | rules `customer_holdbacks`, `contract_penalties`, `vat_withheld`; `ledger_vat_return` | accountant |
| VAT regime default encaissement (CGI art. 95); monthly from 1 000 000 DH (art. 108, unverified) | `ledger_settings` | accountant |
| VAT on advances at receipt; rate used | `advance_vat_rate_bp`, `ledger_vat_return` | accountant |
| VAT date of cheques and LCN: cleared day vs receipt day vs due date | `ledger_vat_return` | accountant |
| Deductible VAT counted when the bill is paid, no one-month delay (art. 101-3°, unverified); expenses on their date; 12-month limit | `ledger_vat_return` | accountant |
| Non-deductible VAT: cars, fuel, meals, gifts, receipts without a proper invoice | category / line rules, `expense_vat_needs_supplier` | accountant |
| Cash payments above a limit lose the deduction (art. 106-II, thresholds unverified) | `cash_deduction_limit_centimes` | accountant |
| Prorata (art. 104) and how 0 % sales are classed (art. 91 / 92 / out of scope) | `vat_prorata_bp`, `exempt_sales_kind` | accountant |
| VAT on fixed assets: separate line, 5-year regularisation (art. 102, unverified) | rule `vat_deductible_assets`; regularisation not built | accountant |
| VAT to pay back on destroyed or missing goods (art. 104, unverified) | not encoded; checklist note next to the 61961 / 391x provision | accountant |
| Relevé des déductions: required columns (art. 112, unverified) | `ledger_vat_deductions` | accountant |
| VAT rates by date (LF 2024 reform steps) | not encoded: the return uses the rates on the documents | accountant |
| Year result to 1191 / 1199 at close; no yearly à-nouveaux entry | `close_fiscal_year_once` | accountant |
| Accrual "received, not billed" on 4417 at close, without VAT | `close_fiscal_year_once` | accountant |
| Legal numbering given at month lock; after an unlock, numbers may not follow dates | `lock_period_once` | accountant |
| Late supplier papers booked on the first open day, also across a year | `_ledger_post` (`slide`, `crossed_year`) | accountant |
| Bilan / CPC layout | `cgnc_report_lines` | accountant |
| Legal books (livre-journal, livre d'inventaire, cotés et paraphés) and 10-year keeping (loi 9-88 art. 8, 22, unverified) | journal listing built; livre d'inventaire not built; nothing is ever deleted | accountant |
| Yearly physical stock count still required | checklist information row | accountant |

## QA answers

Two reviews: accounting (3 blockers, 9 majors, 16 minors) and technical (0 blockers, 10 majors, 14 minors). **Every blocker and major is fixed in the text above**, four of them in a different way than proposed:

| QA point | What was done instead, and why |
|---|---|
| Acc. B2(a): post advances to 4421 and reclass at allocation | **Tax side fixed in full** (the VAT sheet taxes unallocated cleared receipts, D7, Task 13). The ledger keeps advances on 3421. Reason: a reclass at allocation would make every allocation and release post entries; today they post nothing because they only match lines (0033: "paid amounts are never stored on documents"), and the receivables check relies on it. The move to 4421 at closing is now a possible manual entry (D5). |
| Acc. M5(b): a late bill must never slide into a later fiscal year | Kept the slide, flagged `crossed_year` and listed. Reason: once the year is closed the entry cannot go into it, and refusing would leave a real supplier debt out of the books. The distortion QA feared is removed for goods by the automatic 4417 accrual and its mirror (the charge lands in the right year); for a late service bill the accountant sees it on the list. |
| Acc. M9: exemption kind on each 0 % rate or invoice line | One company setting `exempt_sales_kind` in v1. Reason: `vat_rates` allows one 0 % row per company and posted invoice lines are immutable; a per-line kind means changing the invoice-writing functions of another lane. Listed in "Not in this plan". The prorata itself is a typed setting, so the return is right for a company with one kind of exempt sale. |
| Tech. M2(a): store the frozen nature in `items.ledger_nature` | Stored in the ledger's own table `ledger_item_natures`. Same effect (frozen at first movement, changed only through the reclass function), and no existing table or grant is touched. |

Minors applied: main at 0223 / 0224 elsewhere; health pin in every migration task; missing shared lists (web permissions copy, finance template pin, `READ_OPS`, error lists); finance gaining `stock_value.view` raised as a question; reads never lock; `security_invoker` view; definer triggers and their order; supplier openings inserted confirmed; expense cancel day; revaluation `6000`; Task 1 uses its own accounts and a lock helper, `backdated` noted; `p_recovers_vat`; table and test counts; `seed.ts`; `NOT_AUDITED`; effort raised; Task 3 is a REVIEW STOP; per-rate rounding defined; pause / resume as the emergency exit; years created at activation and close. Accounting: 6588 / 7588 marked placeholders; 3497 / 4497 by sign; bought "finished" items flagged; result allocation and income tax in the close checklist; livre-journal listing; stock-count and wages information rows; VAT date of cheques, destroyed goods, 12-month flag, monthly threshold warning, relock numbering in the register; neutral label in the Task 5 test.

Minors not applied (listed, with reason):
- Acc. minor 4, a numbered à-nouveaux entry each year: kept computed openings (no risk of counting a balance twice). It is Question 10; if the accountant wants it for his software, it is one generated entry at year close.
- Acc. minor 6, livre d'inventaire: not built (needs the item-level stock list as a legal document). In "Not in this plan".
- Acc. minor 8, LCN escompte: not built; 3425 / 51132 stay control accounts, so it cannot be booked by hand either. In "Not in this plan"; needs a payment status in the payments lane.
- Acc. minor 13, stamp duty on cash payments: not built. In "Not in this plan".
- Acc. minor 14, **blocking** the year close while wages are missing: made an information row, not a block (a company with no employee on runs would be stuck).

**Revision 3 (re-check by a third reviewer: 18 fixed, 4 partly, 1 new blocker, 5 new majors — all now fixed in the text):**
- N1 (blocker): groups are levels 1–3 only; every 4- and 5-digit account is postable; Task 2 tests the exact accounts the defaults use. This also closes technical M3.
- N2: new `release_holdback_once` (Task 4), since nothing on main sets `released_on`. N3: an advance refund posts nothing. Together they close accounting M6.
- N4: withheld VAT is counted once and the cash share uses (VAT − RS) / (TTC − RS); test rewritten (`191429`, never above `200000`). This closes accounting B2(c).
- N5: every builder is a pure `_ledger_lines_x` plus a thin poster, from Task 4; the carry-in uses the pure part.
- N6: the VAT and sales checks count only lines of entries made by documents; Task 13 proves a month still locks after a declaration.
- Accounting M9 stays one company setting in v1; the reviewer agreed. A later ledger-side table keyed by invoice line can hold a per-line kind without touching the sales lane.
- Notes applied: main at 0224; month-lock timing moved to Task 10; dry run is a non-committing write op; ops for the close checklist and partner drill-down; which write ops carry an event id; `id` on the nature table; accrual measured as of year end, per supplier, counted by the payables check; receivables formula; books-start rule; advances before the start; 4455 note; old supplier VAT; fuel sub-account `612590`; class-2 expenses on 34551; close steps swapped; ICE or IF wording; control keys cannot be re-pointed with a balance; bilan does not net partners.
- Note not applied: a rule key to send crossed-year charges to the "exercices antérieurs" accounts — the list of flagged entries is enough for v1; one key to add if the accountant asks.

## Self-review

- **Coverage of the brief.** 1 Data model → D1, D5, Tasks 1–3, 10, 11. 2 Posting map → D3, D4, Tasks 4–7 (every event of the context brief has a row; allocations, rejections, drafts, transfers and scraps are listed as "nothing", on purpose). 3 Trigger + back-fill → D2, D6, Tasks 8, 9. 4 Known holes → bank-paid expenses fixed (Task 5); scrap decided (D3); expense / cash ops (Task 16); holdbacks posted (Task 4); cost-basis switch listed as a prerequisite outside the plan. 5 Reports, ops, permissions, web → D7–D9, Tasks 12–15. 6 Migration numbers → table above. 7 Blocks, review stops, effort → "Blocks". 8 Questions → below.
- **Each Review Focus line has its test** in the task named beside it.
- **Cost:** none. No new package, service or API call. No monthly cost.
- **Suggested review stops:** after Task 3, 5, 7, 9, 11, 14, 16, then the final verdict. Money stops = Sonnet security read + Fable verdict; builder and checker are different agents.
- **Risks:**
  1. **A ledger bug now blocks business.** When live, an invoice cannot post if its entry cannot be written. Guards: every rule key always has a default; template accounts stay postable; years are created ahead; the only expected refusal is a locked month, and it now answers a clean 409. The shadow run plays every existing test with the ledger on. Emergency exit: owner pause / resume (D2).
  2. **The accountant may want periodic stock.** If he refuses D3, the fallback is small: switch off the stock trigger for the company and post one variation entry per month from `item_costs`. Build that setting only if he asks.
  3. **The VAT sheet is now the largest piece** (regime, advances, old invoices, withholding, non-deductible, prorata, cash limit, credit carry, relevé). Its rules are settings with defaults the accountant has not confirmed. Until he signs, it is a working sheet, not a declaration. If time is short, declare / settlement can ship after the view.
  4. **Carry-in at books start is new code used once per company.** It decides the opening of 3421 / 4411 / stock / cash. Guard: the checks compare those balances to the sub-ledgers to the centime before go-live, and the dry run shows them first.
  5. **Triggers are less visible than calls.** Mitigated by the README trigger table and by `ledger_source_events` + check `events_posted`. A branch that adds a new money table after this plan must add its builder; the check only knows the seven source tables.
  6. **Bank account is one account in v1.** All transfers and cleared cheques hit the default bank account. A company with several banks moves amounts between sub-accounts by hand until the bank plan.
  7. **Holdbacks and the aging screens.** The books now clear penalties and withholdings out of 3421 (advance refunds post nothing: they stay on 3421 as payments), but the aging still shows those amounts as owed on the invoice (existing behaviour). The livre des tiers is right; the aging needs its own small fix (not here).
  8. **Labour in finished goods without payroll.** Output credits 71321 for materials + labour while wages are not a charge until payroll or a manual entry. The CPC is too rosy by the labour amount until then; shown in the close checklist.
  9. **Sliding dates.** A late bill is booked in another month than its paper date. The cash book and the cash account agree in balance, not always day by day.
  10. **Numbers come late.** An entry has no legal number until its month is locked. If the accountant needs one at once, the alternative is commit-time numbering; not built.
  11. **Chart seed accuracy.** About 835 rows typed from the official text. The CSV test and the accountant's signature are the guard.
  12. **Speed.** Activation, month lock and reports must fit the API's 15 seconds. Measured in Task 9; activation falls back to the CLI if not.
  13. **PG 16 not yet proven** for the statement trigger and the sub-transaction rollback (PGlite only so far). Task 17 Step 4; a deferred trigger is the fallback.
- **Not in this plan:** see the header.

## Questions only the accountant / Ali can answer

Each has a default so building is not blocked. A = accountant, Ali = Ali.

1. **(A) Stock in the books at every movement** (through 6114 / 6124 / 7132), or only once a month / a year? Default: every movement.
2. **(A) Is the chart file right**, classes 1–8 at 4 and 5 digits? Default: yes, full official list.
3. **(A) VAT regime of the pilot:** encaissement or débit? Monthly or quarterly? Default: encaissement, monthly.
4. **(A) When is purchase VAT deductible:** when the bill is paid (default), or at the bill date? And expenses: on their date (default)?
5. **(A) Credit notes:** reverse the same sale / purchase account (default), or use 7119 / 7129 and 6119 / 6129?
6. **(A) Default accounts to pick:** lines without item (sales 7124, purchases 6126, expenses 6125); cash count differences (6588 / 7588 are only placeholders); VAT withheld at source (a 3458 sub-account).
7. **(A) Opening balances:** 3497 as the temporary opening account, cleared when the opening balance sheet is typed? Default: yes.
8. **(A) Cheques we write:** credit the bank at once (default), or keep them on a waiting account until the bank debits them?
9. **(A + Ali) Scrap:** damaged goods stay in stock value until counted out, with a provision proposed at month end (default)? Or a loss the same day (needs a stock-engine change, separate plan)?
10. **(A) Year end:** result moved to 1191 / 1199 by one closing entry, no yearly à-nouveaux entry (opening balances computed). Acceptable, or do you need a numbered à-nouveaux entry for your software? Default: computed.
11. **(A) Marché holdbacks:** retenue de garantie → 3423, pénalités → 6581 (or a cut in sales? is their VAT still due?), retenue à la source = VAT withheld, declared once at the invoice date? Default: as written in D4 and D7.
12. **(Ali) Who is the accountant, and does he get his own login** on the Finance role (default: yes)? Nothing goes live before he signs the [Verify] register.
13. **(Ali) New companies:** ledger on from day one once this plan is merged (default: yes, books start = creation month); existing companies switch on themselves.
14. **(Ali) OK to copy the pilot database to your PC for the dry run** of Task 9 (no change on the live server)? Default: wait for your yes.
15. **(A) Books start date of the pilot:** first day of the current fiscal year (default), with the opening typed from the last filed balance sheet?
16. **(Ali) Finance role will also see stock value** (it comes with the ledger). OK? Default: yes.
17. **(A) VAT that cannot be deducted:** which expense categories (cars, fuel, meals, gifts)? Is an expense without a named supplier non-deductible (default: yes)? What is the cash-payment limit (default: rule off)?
18. **(A) Prorata and exempt sales:** does the pilot have a prorata below 100 %? How are its 0 % sales classed? Default: 100 %, "exempt with right to deduct".
19. **(A) Advances:** VAT counted on the day an advance is received, at which rate? Default: yes, 20 %.
