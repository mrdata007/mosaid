# Plan Ledger — General ledger + Moroccan chart of accounts (CGNC) — Implementation Plan

*Revision 5 (2026-11-20), after two independent QA reviews, a re-check, the accountant's answers and a QA of revision 4 (see "Revision 5" near the end)*

*Revision 4: the accountant's answers (`docs/research/2026-11-20-expert-comptable-reponses.md` — advice, not signed). What changed: see "Accountant's answers (revision 4)" and "Back to the accountant" near the end.*

## For Ali — 5 lines

1. **This is the accountant's book.** Every invoice, supplier bill, payment, cheque, cash move, expense and stock move writes its own accounting lines by itself, in the Moroccan chart of accounts (CGNC, classes 1 to 8). The accountant gets the balance, the grand livre, the journals, a simple bilan and CPC, and a TVA sheet with the list of deducted invoices (the fields the DGI's Simpl-TVA asks for).
2. **It cannot drift.** The lines are written in the same step as the document, so a document without its lines cannot exist. Debit always equals credit (the database refuses anything else). Nothing is ever edited or deleted: a mistake is fixed by a reverse entry. A closed month cannot move.
3. **It starts on a date you choose, switched off until then.** Each company turns it on once, with a "books start" day (normally 1 January). Years before that day stay with the old accountant and are not rebuilt; only what is still open on that day is carried in (who owes what, stock, cash, cheques in hand). The switch refuses to go live unless the books match the documents to the centime.
4. **No new service, no monthly cost, nothing to install.** 17 tasks in 8 blocks, about 67 working days (13 to 14 weeks) of building and review. ERPNext is used for ideas only; no code is copied.
5. **The accountant has answered the 17 questions; his answers are built into this revision** (stock booked once a month by default, VAT rules tightened, a numbered opening entry each year, cheques we write on a waiting account). His reply is advice, not signed, and a few points did not match the official chart or the tax sources we could open: **14 points go back to him** (list at the end, ready in French). Nothing goes live before his written yes.

---

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Mosaid a double-entry general ledger on the CGNC chart. Every money or stock-value event posts one balanced entry in the same transaction. Add period locking, year closing, manual entries, the standard reports and a VAT return view.

**Architecture:** Same packages (`db/`, `contract/`, `api/`, `web/`), same patterns. Migrations `0230`–`0242` (block `0230`–`0249` to be held, see "Migration numbers"). 21 new tables (4 global reference and seed tables, 17 company tables), written **only** by `SECURITY DEFINER` functions. Posting is done by `AFTER` triggers on the fact tables that already exist (`invoices`, `invoice_holdbacks`, `supplier_invoices`, `expenses`, `payment_status_history`, `cash_movements`, `stock_movements`), plus the ledger's own `ledger_vat_withholdings`. **No existing posting function is restated and no existing table gets a new column.** One internal function, `app._ledger_post`, is the only writer of entries.

**Tech Stack:** unchanged (Node 24, TypeScript strict, PGlite 0.5.x, Postgres 16, Vitest). No new dependency. No paid call.

**Spec:** `DECISIONS.md` 2026-11-20 (keep Mosaid; ledger + CGNC first); `db/gaps/comptabilite.md`; design doc §6.7; context brief `ledger-context.md`; QA reports `qa-accounting.md`, `qa-technical.md`; the accountant's answers `docs/research/2026-11-20-expert-comptable-reponses.md`. Facts re-checked on `main`: **main now ends at `0224_produced_items`** (merged, aa44ce94; health pin = that name); `0230`–`0249` are free on every local and remote ref (re-checked by the third QA). `tg_payment_status_history` (0035) and `tg_site_direct_use` (0079) are existing triggers of the same kind as the ones this plan adds. The technical QA ran a PGlite spike: statement triggers with transition tables, nested triggers and sub-transaction rollback all work (not yet run on PG 16).

**Branch:** `feature/ledger` from `main` (NOT from the stale checkout `feature/web-next-steps-2`, which stops at 0113).

**Not in this plan:** DGI e-invoicing (UBL) — next plan, once the DGI publishes its spec. Payroll (CNSS, AMO, IR) — later plan. Depreciation and the fixed-asset register (buying equipment IS handled: class 2 + 34551). Bank statement import and bank reconciliation. Several bank accounts chosen per payment. Lettrage screen (matching stays `payment_allocations`). Analytic plans beyond the project column. The official liasse fiscale and the livre d'inventaire (the bilan / CPC here are working views). LCN discounting at the bank (escompte, 5520). Stamp duty on cash-paid invoices. The Simpl-TVA **XML file** itself (the relevé is built with the same fields and exported as CSV; the XML needs the DGI's file specification, not found). Mosaid as the **payer** who must withhold VAT from its own suppliers (art. 117). A field for the bailiff's report (PV) on destroyed goods. Multi-currency. Switching a company's cost basis after stock exists. Making the aging screens subtract holdbacks that are never released (penalties, withholdings).

**Before starting (lead):** (1) write the hold of `0230`–`0249` into `STATUS.md`; (2) cut `feature/ledger` from fresh `main`; re-check `git ls-tree --name-only main db/migrations/ | tail` and every open branch; (3) send the accountant the "Back to the accountant" list, then the chart seed and the posting table (D4) he asked for — his written yes is the gate for go-live, not for building.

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
6. **A locked month moves, or holds an entry without a number** → posting into it → `period_locked` (sales, payments, cash) or the entry slides to the first open day (purchases, expenses, stock); only entries written by a month lock or a year close (month-end entries, accrual, closing, zeroing, à-nouveaux, and their reversals) are allowed in, and they are numbered at once; unlock only newest-first, by the owner, with a reason. (Task 10)
7. **A manual entry breaks a sub-ledger** → manual lines on stock, cash and instrument accounts → `control_account`; manual lines on partner accounts need the partner and are counted by the checks. (Task 11)
8. **Years already filed are rebuilt** → nothing is dated before `books_start`; no fiscal year exists before it. (Task 8)
9. **The VAT sheet is wrong** → advances (at their own rate), old invoices paid after the start, VAT withheld at source (declared at its date), VAT on penalties, non-deductible VAT, cash ceiling, prorata, exemption kinds, VAT credit carried and used: one test each. (Task 13)
10. **Profit or stock value leaks** → `ledger.view` requires `costs.view` + `stock_value.view`; admin template does not get it; matrix probe for the 4 new codes; every new table has the permission in its SELECT policy; views are `security_invoker`. (Tasks 1, 14)
11. **Company A sees or posts into company B** → composite FKs on every table; one cross-company test per function family; rls-meta. (every task)
12. **An old number moves** → full existing suites green with the ledger off; then a "shadow" run with the ledger on must also be green and clean. (Tasks 1–9)
13. **Two people at once, or a slow call** → posting vs month lock; activation vs a payment and a stock receipt in flight; timing targets under the API's 15-second limit. Raced on PG 16. (Tasks 8, 10, 17)
14. **A legal "fact" slips in** → account numbers only in the two seeds; VAT regime, period, prorata, limits are company settings; everything tagged in the [Verify] register. (Tasks 2, 3, 13)

## Design decisions

### D1. Data model

| Table | What it holds | Key rules |
|---|---|---|
| `cgnc_accounts` (global) | The official chart: code, French name, level (class 1 digit, rubrique 2, poste 3, compte 4, sub 5), `partner_kind`. About 835 rows. Two more global seed tables hold the rest of the seed data, so that no account number sits in a function body: `ledger_extra_accounts(code, name, parent_code, partner_kind)` (the 4 technical accounts) and `ledger_rule_defaults(key, code, vat_deductible)`. | Read-only reference. No company column (rls-meta ALLOWLIST). |
| `ledger_accounts` | The company's chart. `code` (digits, 1 to 10), `name`, `is_group`, `from_template`, `active`, `technical` (boolean, default false), `partner_kind` (`customer` / `supplier` / none). | Copied from `cgnc_accounts` for every company (trigger on company creation, like 0217, plus back-fill). Parent = the longest existing shorter code. **Template rows are locked** (code, name, group flag). **Groups are levels 1–3 only. Every 4- and 5-digit account is postable, whether the official chart or the company gives it sub-accounts or not** (3421 has 34211 / 34212 in the official list and must still take postings), so a default rule can never point at a group. The company may add sub-accounts under any 4- or 5-digit account and rename or deactivate its own. An account with lines can never be deleted or change code (`account_in_use`). |
| `ledger_journals` | Seven fixed journals per company: `VT` ventes, `AC` achats, `BQ` banque, `CS` caisse, `ST` stock, `OD` opérations diverses, `AN` à-nouveaux (the opening journal: go-live openings and the numbered opening entry of each year). | Seeded. Renaming only. |
| `ledger_entries` | One accounting entry (pièce): `seq` (identity), journal, `entry_date`, `doc_date`, `origin` (`auto`, `manual`, `opening`, `closing`, `carry_forward`, `accrual`, `vat`, `month_end`), `source_type`, `source_id`, `source_event`, `label`, `reverses_id` (unique), `number` + `fiscal_year` (NULL until numbered), `crossed_year` flag, `total_centimes`, who, when. | UNIQUE (company, source_type, source_id, source_event). Append-only. `closing` = the entry that moves the year's result (6 / 7 → 1191 / 1199). `carry_forward` = the year-end entry that brings classes 1–5 to zero. `month_end` = entries written by a month lock (stock month entry, advances move and its mirror). **Every balance "as of day D" leaves out `carry_forward` entries dated D.** |
| `ledger_lines` | The lines: entry, `line_no`, account, `debit_centimes`, `credit_centimes` (both ≥ 0, exactly one > 0), `label`, and the tags `customer_id`, `supplier_id`, `project_id`, `cash_register_id`, `vat_rate_bp`, `vat_base_centimes`; `entry_date` copied. | Append-only. A line on an account with `partner_kind` must carry that partner. Indexes `(company_id, account_id, entry_date)` and `(company_id, entry_id)`. |
| `ledger_source_events` | One row per source event the ledger has **handled**: same key as an entry, `entry_id` (NULL when nothing had to be posted), `reason` (free text, not blank; values in use: `posted`, `zero`, `covered_by_payment`, `covered_by_expense`, `transfer`, `before_start`, `monthly_stock`, `skipped_kind`). | Written by `_ledger_post` and by every builder's early exit. The single home of "this event needs no entry". |
| `fiscal_years` + `fiscal_periods` | Year (start, end, `open` / `closed`, closing entry) and its 12 months (`open` / `locked`). | Created at activation (from `books_start` to next year) and at each year close (the following year). A lazy `ON CONFLICT DO NOTHING` creation stays in the posting path as a fallback. None before `books_start`. |
| `ledger_settings` | One row per company: `live`, `live_at`, `books_start`, `fiscal_start_month` (default 1), `stock_posting` (`monthly` default / `per_move`), `vat_regime`, `vat_period`, `instrument_vat_date` (`cleared` default / `recorded`), `vat_prorata_bp` (default 10000), `advance_vat_rate_bp` (default 2000, used only when a payment has no rate of its own), `default_exemption_kind` (default `art92_with_deduction`), `cash_deduction_mode` (`excess` default / `all` / `off`), `cash_deduction_day_limit_centimes` (default 500000), `cash_deduction_month_limit_centimes` (default 5000000), `penalty_vat_due` (default true), `expense_vat_needs_supplier` (default true), `default_item_nature`. | The accountant asked for settings "par dossier": every VAT rule he may want to change per company is here, not in code. |
| `ledger_account_rules` | `key` → account, optionally narrowed by `scope_type` + `scope_id` (expense category, supplier, cash register, item) or `vat_rate_bp`; plus `vat_deductible` (default true) on purchase / expense rules. | Rule keys are a fixed list in code. Every key always has a company default. An account used by a rule cannot be deactivated. **An account is a "control" account when a control key points at it** (stock, cash, cheques and notes in hand). A control key cannot be re-pointed while its account has a balance (`account_in_use`), and stock keys take no `item` scope (the per-account stock check depends on it). |
| `ledger_item_natures` | `id`, item, the **frozen** nature of each stock item (D3). | Written once, at the item's first posted movement or at activation (`INSERT … ON CONFLICT DO NOTHING`, then re-read, so two first movements at once agree). Changed only by `set_item_ledger_nature_once`. |
| `ledger_line_accounts` | Optional account + `vat_deductible` chosen for one supplier-bill line without item, before confirmation. | Lets rent, fees, transport or equipment go to the right account (D4). |
| `ledger_opening_vat` | The VAT (amount, rate) hidden inside an opening open item (an invoice issued before Mosaid, still unpaid). | Typed by the accountant or the import. Used only by the VAT return (D7). |
| `ledger_document_options` | Small facts the ledger needs and no document stores today: for a credit note its **reason** (`return` = return or cancellation, `discount` = rabais / remise / ristourne); for an invoice line at 0 % its **exemption kind** (`art92_with_deduction`, `art94_suspension`, `art91_without_deduction`, `out_of_scope`); for a customer payment the **VAT rate of the advance**. | The credit-note reason: before the credit note is posted. The exemption kind: on lines of **posted** invoices (draft lines are re-created at every save, so their ids are not stable). The exemption kind, the payment rate and the receipt number of an expense: until the VAT return that counts them is declared. No existing table changes. |
| `ledger_vat_withholdings` | VAT withheld at source by a customer on one invoice: amount, date, reference of the withholding certificate. | Written by `record_vat_withholding_once`; posts its own entry. Works for public and private customers; no rate or scope is coded. |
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
| `stock_movements` | INSERT with a non-zero value, except transfer legs and `to_damaged` legs. In `monthly` stock mode (the default, D3) the trigger only marks the event `monthly_stock`; the entry is written at month lock | `move` |
| `ledger_vat_withholdings` (the ledger's own) | INSERT, and its cancellation | `record`, `cancel` |

- **Each builder is two functions.** `app._ledger_lines_<source>(id) returns jsonb` is pure: it reads the document and returns the journal, date, label, late rule and lines, and writes nothing. `app._ledger_from_<source>(id)` is the thin poster: it hands that result to `app._ledger_post`. The trigger calls the poster. **The activation replay calls the poster; the carry-in (D6) calls the pure part**, because it must net lines dated before the start, which `_ledger_post` refuses.
- **Every event the trigger sees leaves a row in `ledger_source_events`**, with or without an entry. So "is anything unposted?" is one anti-join, and the skip rules live in one place.
- **No gap-free number at posting time.** A shared counter taken inside a trigger, in the middle of a business transaction, would allow deadlocks. So an entry gets `seq` at once and its **legal, gap-free number per journal and year when its month is locked** (D5).
- **Off / live.** The trigger first reads `ledger_settings.live` with `FOR SHARE`. Off → it does nothing. The share lock closes the race with activation (D6).
- **Zero-value events write no entry** (reason `zero`).
- Allocations and releases of payments post **nothing**: they only match lines that already exist on the customer / supplier account.
- **Emergency exit:** the owner can call `app.ledger_pause()` (`live = false`). Business continues without posting; after the fix, `app.ledger_resume()` replays the missing events by their unique key (same code as activation's replay) and refuses to resume unless the checks are zero. Limit: a missed event dated in a locked month follows the normal rule (refuse or slide), so pause is for hours, not months.

### D3. Stock: booked once a month by default, per movement as an option **[accountant's answer 1]**

- Options: (a) *periodic* — purchases in class 6, stock corrected by a variation entry at period end; (b) *perpetual with a "cost of goods sold" account* — the CGNC has no such account; (c) *perpetual through the CGNC accounts* — every stock movement posts stock (class 3) against the variation account (6114, 6124x, 7132x).
- **Decision: company setting `stock_posting`, default `monthly`.** The accountant advises against per-movement entries for a Moroccan SME (a late bill or a return changes the CMUP after the fact and fills the grand livre with corrections) and asks for the variation entry at month or year end, or an option. So: Mosaid keeps its live stock value (CMUP) as today; **in `monthly` mode the books get one stock entry per month, written when the month is locked**; in `per_move` mode (rev 3 behaviour) every movement posts at once. Purchases go to 6111 / 6121 at the bill in both modes, so the CPC keeps the CGNC shape (achats ± variation).
- **`monthly` mode.** At month lock, for each stock account: target = value of all stock movements dated up to the month's last day for the items of that nature (stored `value_centimes`, summed; nothing recomputed). The entry (journal `ST`, dated the last day) brings the account to its target against the variation account of that nature. `opening` movements dated in that month are booked apart, in journal `AN`, against the opening account (source event `stock_month_opening`), so openings stay in the opening journal. No difference → no entry. The project is not on these lines (job costs stay in the project screens). The stock check compares each stock account with its target at the end of the latest month that has a stock-month entry (none yet → the day before `books_start`, i.e. the carry-in value), plus the nature-reclass entries dated after it.
- **Changing the mode:** free while the ledger is off. Once live: refused (`invalid_transition`) when any stock movement is dated on or after the first day of the oldest open month, so no month is half one way and half the other and no movement is left unbooked.
- **`per_move` mode, one rule for every movement:** value in → debit the item's stock account, credit its variation account; value out → the opposite. Only the `opening` type uses the opening account. Transfers move no value → no entry.
- **Item nature decides the accounts, and it is frozen.** At an item's first posted movement (or at activation, for items that already have movements) the ledger works out the nature once — `finished` when the item is some product's `stock_item_id`, else the company's `default_item_nature` — and stores it in `ledger_item_natures`. It is never derived again. Changing a product's stock item or the company default later does not touch items already frozen. The only way to change it is `set_item_ledger_nature_once`, which posts the reclass of the item's current value in both modes (in `monthly` mode the amount is the item's value as of the last stock-month entry, i.e. what the books hold; the monthly stock check counts these reclass entries). A `reversal` row copies **the accounts of the entry it reverses**, not a recomputed nature.

| Nature | Stock | Variation | Purchase | Sale |
|---|---|---|---|---|
| goods | 3111 | 6114 | 6111 | 7111 |
| raw_material | 3121 | 61241 | 6121 | 7111 |
| consumable | 3122 | 61242 | 6122 | 7111 |
| packaging | 3123 | 61243 | 6123 | 7111 |
| finished | 3151 | 71321 | 6111 (flagged: buying an item marked "made" mixes trade and production; the checks screen lists such bills) | 7121 |

- **HT / TTC cost basis.** The ledger follows `companies.cost_basis`. Basis `ht` = the company recovers VAT: purchases and expenses post HT to class 6 (or class 2) and the VAT to 3455x. Basis `ttc` = the company is outside VAT: purchases post the full TTC, 3455 is never used. **A company that charges VAT on its sales is a VAT payer and must be on `ht`:** activation refuses (`basis_conflict`) when the basis is `ttc` and either the owner answers "we recover VAT" or any posted invoice has VAT above 0. The fix for such a company is the cost-basis switch, a prerequisite that is NOT in this plan; the pilot is on `ht`.
- **Goods received, bill not yet in.** Stock is in the books (at once, or at month end), the purchase is not, so the profit is too high by that value until the bill comes. The month-end checklist shows "received, not billed". **At year close the ledger posts it by itself:** an accrual entry on the last day (Dr the purchase account of each item nature / Cr 4417 Fournisseurs - factures non parvenues, value = the stock value of the unbilled receipts, one credit line per supplier, no VAT; "unbilled" is measured **as of the last day of the year**: receipts dated on or before it, not covered by bills dated on or before it) and its mirror on the first open day of the next year (D5).
- **Runs still open at month or year end:** materials issued to an open run are already a charge with no asset. The checklist shows "value issued to open runs" and proposes the entry Dr 3131 Biens en cours / Cr 7131, to be confirmed by the accountant (a manual entry; 313x accounts are not control accounts).
- **Scrap (confirmed hole):** a scrap is a transfer into the damaged store; `item_costs` counts every store, so the value stays in stock (0006, 0054). **Decision: no entry at scrap; the loss is booked when the damaged goods are counted out** (existing stock count on the damaged store → `adjustment` → variation account). The checklist shows "value sitting in the damaged store" and proposes a provision (61961 / 391x) for the accountant to confirm. The accountant agrees (answer 3) and adds a tax condition: a destruction only counts for tax, and only spares the pay-back of the VAT deducted, with an official report (PV d'huissier); until then the goods stay in stock with the provision. The checklist says so; a field for the PV is not built.

### D4. Posting table (the accountant signs this) **[Verify]**

Account numbers are the seeded defaults of the rule keys; the accountant can re-point any key. Amounts are the stored ones. "Partner" = the line carries the customer or supplier. Every official number below exists under that name in a published PCGE list (checked twice); the official text is still the reference. **Four accounts are not in the official list and are seeded as company technical accounts** (flag `technical`): `8900` opening balance, `34581` VAT withheld at source, `34582` VAT on advances, `51419` cheques written, not yet debited.

**Sales (journal VT)**

| Event | Debit | Credit |
|---|---|---|
| Invoice posted | 3421 Clients — TTC (partner) | 7111 / 7121 / 7124 — HT, one line per account + VAT rate + project; 4455 TVA facturée — one line **per rate found on the document** with its base. Lines at 0 %: revenue line tagged rate 0, no VAT line |
| Credit note posted, reason `return` (return of goods, cancellation, invoicing mistake — the default) | same accounts as the invoice, sides swapped (amounts are stored positive) | 3421 (partner) |
| Credit note posted, reason `discount` (rabais, remise, ristourne on a separate credit note) | 7119 for goods, 7129 for products and services (keys `sales_discount_goods`, `sales_discount_other`) — HT; 4455 — its VAT | 3421 (partner) |
| Line without an item | key `sales_no_item` (default 7124 services; a workshop sets 7121) | |
| **Décompte invoice: what the buyer holds back** (same entry as the invoice, one line per holdback; a negative amount swaps sides) | retenue de garantie → 3423 Clients - retenues de garantie (partner), for the amount held, VAT included; pénalité → 6581 Pénalités sur marchés et dédits; remboursement d'avance → **nothing** (the advance is a payment already recorded); retenue à la source → **nothing at invoice time** (next row); autre → key `holdback_other` (default 3497) | 3421 (partner) |
| **VAT withheld at source recorded** (`record_vat_withholding_once`: invoice, amount, date, certificate reference; any customer, public or private; journal OD) | key `vat_withheld` (default 34581) | 3421 (partner). Dated the day the buyer pays and withholds, as the accountant asks (answer 17), not the invoice day |
| Retenue de garantie released (new function `release_holdback_once`, Task 4) | 3421 (partner) | 3423 (partner) |
| Customer opening balance / open item | 3421 (partner) | opening account 8900 (journal AN) |
| Draft invoice cancelled | nothing | |

**Purchases (journal AC)** — basis `ht` shown; basis `ttc`: no VAT line, the account takes the TTC

| Event | Debit | Credit |
|---|---|---|
| Supplier bill confirmed, line with item | 6111 / 6121 / 6122 / 6123 by the item's nature — line total minus line VAT | 4411 Fournisseurs — TTC (partner) |
| …line without item | the account chosen for the line (`ledger_line_accounts`), else the rule for that **supplier**, else key `purchase_no_item` (default 6126), with the project. So rent can go to 6131, fees to 6136, transport to 6142, a machine to class 2 | |
| …its VAT | 34552 TVA récupérable sur charges, one line per printed rate; **34551 … sur immobilisations when the line's account is class 2**; when the line or rule says "not deductible", the VAT is added to the line's own account instead | |
| …its goods received now | stock entry by the stock trigger | |
| …price difference vs the receipt | stock entry by the stock trigger (`revaluation`), only for the part still in stock; nothing for the part already used (the purchase line already carries the bill price) | |
| Supplier credit note confirmed, reason `return` (default) | 4411 (partner) | the same accounts, sides swapped |
| Supplier credit note confirmed, reason `discount` | 4411 (partner) | 6119 for goods, 6129 for materials and supplies (keys `purchase_discount_goods`, `purchase_discount_materials`) — HT; 3455x — its VAT |
| Supplier opening balance / open item | opening account 8900 (journal AN) | 4411 (partner) |
| Bill rejected | nothing | |

**Expenses (journal CS when paid from a cash box, BQ when paid from the bank)**

| Event | Debit | Credit |
|---|---|---|
| Expense confirmed | the account of its category (rule scope = expense category: **each category is mapped to its own account** — rent 6131, transport 6142, phone 6145, bank fees 6147, repairs 6133, travel and meals 6143 … — in the activation wizard; an unmapped category falls on key `expense_default`, 61251, and is listed on the checks screen until mapped) — total minus VAT, with the project; 34552 — the printed VAT **when deductible** (34551 when the category's account is class 2). Not deductible (VAT then stays in the charge) when: the category rule says so (the art. 106-I list the accountant gave: passenger vehicles and their fuel, travel, receptions, meals, entertainment, gifts — ticked per category in the wizard, not coded), or the expense has no supplier / a supplier missing its ICE or its IF (`suppliers.tax_id`) (`expense_vat_needs_supplier`, on by default) | 5161 Caisses (tagged with the cash box) **or 5141 Banques**. This closes the hole "bank-paid expenses leave no bank trace" |
| Expense cancelled | the same entry, sides swapped, dated the cancel day (`cancelled_at` as a Casablanca day) | |

**Payments, cheques, LCN (journal BQ; cash in CS)** — one entry per status change, moving the amount from where it sat to where it sits now

| Money IN (customer) | Sits in | Money OUT (supplier) | Sits in |
|---|---|---|---|
| cash, recorded | 5161 Caisses (cash box) | cash | 5161 |
| transfer, recorded | 5141 Banques | transfer | 5141 |
| cheque `recorded` | 51111 Chèques en portefeuille | cheque `recorded` / `deposited` | key `cheques_issued` (default **51419** "chèques émis non débités", a company technical account: the bank account 5141 moves only when the cheque clears; a company that prefers the bank credited at once points the key to 5141) |
| cheque `deposited` | 51112 Chèques à l'encaissement | LCN `recorded` / `deposited` | 4415 Fournisseurs - effets à payer (partner) |
| LCN `recorded` | 3425 Clients - effets à recevoir (partner) | any `cleared` | 5141 |
| LCN `deposited` | 51132 Effets à l'encaissement | `bounced` / `cancelled` | back to 4411 (partner) |
| any `cleared` | 5141 Banques | | |
| `bounced` / `cancelled` | back to 3421 (partner) | | |

Example, cheque of 600,00 DH received: recorded → Dr 51111 / Cr 3421; deposited → Dr 51112 / Cr 51111; cleared → Dr 5141 / Cr 51112; bounced later → Dr 3421 / Cr 5141. Allocation and release: no entry. **Customer advances.** A payment not allocated to an invoice is an advance. During the month it sits as a credit on 3421 (allocations still post nothing). **At each month lock the ledger moves, per customer, `min(unallocated payments not bounced or cancelled, the customer's net credit balance on 3421)` as of the month's last day to 4421 Clients - avances et acomptes** (key `customer_advances`; a payment merely not yet matched to an open invoice is not an advance and is not moved; allocations count by their creation day) (Dr 3421 / Cr 4421, partner on both lines, dated the last day) and puts it back on the first day of the next month, so every month-end balance and the bilan show advances on 4421 as the accountant asks (answer 8). The VAT sheet taxes the advance on the day it is received (D7).

**Cash box (journal CS)**

| Event | Debit | Credit |
|---|---|---|
| Opening amount | 5161 (cash box) | opening account 8900 |
| To bank / from bank | 5141 / 5161 | 5161 / 5141 |
| Count difference, missing / extra | key `cash_shortage` (default 3497, waiting account) / 5161 | 5161 / key `cash_surplus` (default 4497). The accountant's advice (answer 11): park the difference on 3497 / 4497 while the error is looked for, then move it by a manual entry. Which final accounts to use goes back to him (his 6586 / 7586 do not match the official list) |
| Manual bank balance (`bank_balance_entries`) | not posted. The checks screen shows "bank in the books vs bank typed" | |

**Stock and production (journal ST)** — value from `stock_movements.value_centimes`, never recomputed

| Movement | Debit | Credit |
|---|---|---|
| `receipt`, `customer_return`, `return_production`, `production_output`, `adjustment` +, `revaluation` + | stock account of the item | variation account of the item |
| `delivery`, `issue_production` (also direct use on a site), `supplier_return`, `adjustment` −, `revaluation` − | variation account (with the project when the movement has one) | stock account |
| `opening` | stock account | opening account 8900 (journal AN) |
| `reversal` | the accounts of the entry it reverses, sides swapped | |
| `transfer_out` / `transfer_in` / `to_damaged` | nothing (D3) | |
| Production run closed | `production_output`: 3151 / 71321 for materials + labour (the stored value) | Wages themselves are not in the books until payroll or a manual entry posts them (risk 8) |

**Opening account.** The accountant refuses 3497 (answer 12) and wants a pivot account that must show exactly 0,00 once the opening balance sheet is typed, with an alert otherwise. Default of key `opening_balance`: **`8900` "Bilan d'ouverture", a company technical account** (he names 8900 / 8901; neither is in the official class 8, which stops at 8800 — goes back to him). The checks row `opening_account` is red while it is not 0, the bilan shows it on its own line "écart d'ouverture", and every year close is refused until it is 0 (the year-end zeroing entry only balances then).

**Odoo import and Excel imports:** they create opening documents, open items and stock openings through the same functions, so they post through the rows above.

### D5. Fiscal years, months, locking, closing

- **Books start.** `ledger_settings.books_start` is chosen at activation (default: first day of the current fiscal year). Nothing is ever dated before it; no fiscal year exists before it. The accountant confirms (answer 14): start on the first day of the fiscal year, from the certified closing balance of the year before, never mid-year. See D6.
- **Fiscal year** = 12 months from `fiscal_start_month` (default January).
- **Entry date** = the business date of the event (invoice date, bill date, payment day, status day, expense date, movement day).
- **Lock a month** (`periods.close`, PIN): only the oldest open month; refused while `ledger_checks()` shows a difference. The checks run first, without any lock; then the month row is locked and only that month's rows are re-checked. Before numbering, the lock writes the month-end entries: the stock entry in `monthly` mode (D3) and the move of advances to 4421 with its mirror on the next day (D4). Locking then gives every entry of the month its legal number, per journal and fiscal year, in (date, seq) order, without gaps.
- **Posting into a locked month:** sales documents, payments, payment status days and cash moves → `period_locked` (the user picks a day in an open month). Supplier bills, expenses and stock movements dated in a locked month → **the entry slides to the first open day**; `doc_date` keeps the real date. Reason: a supplier's paper often arrives late and must still be booked; an own invoice must never be backdated into a declared month. An entry that slides into a later **fiscal year** is flagged (`crossed_year`) and listed for the accountant ("charges of an earlier year"); for goods, the year-end accrual below already put the charge in the right year.
- **Unlock** (owner only, reason required): only the newest locked month, never in a closed year, never a month whose VAT return is declared. **An unlock reverses that month's `month_end` entries** (stock month entry, advances move and its mirror; the reversals are numbered at once) and the next lock writes them again; their source event carries the lock's id (`lock:<ledger_period_events.id>`), so a relock is a new event. The month-end entries are written while the lock holds the period row, with the `closing` late rule. Numbers already given stay; entries added after an unlock are numbered after them at the next lock (so in that month numbers may not follow dates — in the [Verify] register).
- **Close a year** (`periods.close`, PIN): all 12 months locked. Checklist shown first (information, not blocking): income tax posted (Dr 6701 / Cr 4453), wages posted if production output contains labour, a full stock count dated in the last month, work in progress, damaged-stock provision. Then, in one transaction holding the year row FOR UPDATE: (1) the accrual entry "received, not billed" (D3), (2) **the closing entry**, dated the last day (journal OD, origin `closing`), which empties classes 6 and 7 into 1191 (profit) or 1199 (loss). **These, and their reversals at a reopen, are the only entries allowed into a locked month** (`p_late = 'closing'`, accepted only from the close / reopen functions) **and they get their legal number at once** (the next numbers of journal OD for that year). (3) the next fiscal year is created if missing, (4) the mirror of the accrual on the first open day of the next year, (5) **the à-nouveaux**: one entry on the last day (journal `OD`, origin `carry_forward`) that brings every balance-sheet account (classes 1–5, per partner and per cash box) to zero, and one **numbered opening entry in journal `AN` on the first day of the new year** that puts the same balances back. The two net to zero, so running balances and every check are untouched; every balance "as of 31 December" (bilan, trial-balance closing, monthly stock target, checks with a date) leaves the zeroing entry out, so the year-end bilan is not empty; each year's books now end at zero and start with a numbered opening entry, which is what the accountant requires (answer 15: loi 9-88, export to Simpl-IS). Both are written with the `closing` rule and numbered at once, even when January is already locked. They balance by themselves, so no 8901 / 8902 pivot account is used.
- Reports show the à-nouveaux pair as the opening of the year, not as movements. Reopen (owner only) = reverse the closing, accrual and à-nouveaux entries (numbered at once, same rule), only for the newest closed year. The first year's opening is the go-live carry-in plus the accountant's opening entry (D6), which must leave 8900 at zero before that year can be closed.
- **After the close** the accountant posts the allocation of the result by hand (1191 / 1199 → 1140 réserve légale, 1161 / 1169 report à nouveau, 4465 dividendes). Class 1 accounts are open to manual entries.
- **Manual entries and partner accounts.** Manual lines are refused on control accounts (stock, cash, cheques and notes in hand: their only source is the documents). **They are allowed on partner accounts (3421, 3423, 3424, 4411, 4413, 4421, 3411…) when the line names the customer or supplier.** That is how the accountant writes off a bad debt (6182 / 3421), moves a customer to 3424 or clears a small difference. The checks count these manual partner lines on the expected side, and the livre des tiers shows them; the aging screens do not (a line "manual entries" explains the difference per partner).
- **Opening balances at go-live:** D6.

### D6. Switching on: books start, carry-in, replay

- `app.ledger_activate(p_books_start date, p_recovers_vat boolean, p_dry_run boolean) returns jsonb` — `periods.close` AND owner. It:
  1. locks the company's `ledger_settings` row (postings in flight finish first, new ones wait) and takes no other business lock afterwards;
  2. freezes the nature of every item that has movements; creates the fiscal years from `books_start` to next year;
  3. **carries in what is open on `books_start`**, as opening entries dated that day in journal `AN`, each against the opening account: per customer and per supplier the net balance of everything dated before the start (documents, credit notes, payments, holdbacks, VAT withholdings); per stock account the stock value at the start; per cash box its balance; cheques and LCN in hand or deposited on their holding accounts. Technically: the pure part of each builder (`_ledger_lines_<source>`, D2) is run over the events before the start; only its lines on partner and control accounts are kept and netted, everything else (sales, charges, VAT, bank) goes to the opening account. Each such event is marked `before_start`. **No entry, no fiscal year and no result exists before the start**, so years already filed with the DGI are never rebuilt;
  4. replays every event dated on or after the start through the builders, in date order;
  5. runs `ledger_checks()`;
  6. if every difference is 0 and it is not a dry run → `live = true`; otherwise **everything it wrote is rolled back** (PL/pgSQL sub-transaction). A dry run returns the checks. A real run that fails raises `ledger_mismatch` (so nothing is recorded and the same request can be retried after the fix); the differences are read with a dry run.
- Wrapper `app.ledger_activate_once(p_event, p_books_start, p_recovers_vat) returns uuid` (the `ledger_activations` row). The dry run is a plain call, not an `_once`.
- What the accountant still types (journal AN, dated `books_start`, against the opening account): bank, capital, equipment, loans, VAT accounts (4455 on unpaid invoices, 3455, 3456), and everything else of the last filed balance sheet. When he is done the opening account is at zero: that is the "opening complete" check. He also types the VAT hidden in old unpaid invoices (`ledger_opening_vat`), needed by the VAT sheet. While the opening account (8900) is not at zero the checks screen says "bilan d'ouverture déséquilibré" with the amount.
- The carry-in and the replay use stored amounts only; no historical CMUP is rebuilt (the technical QA confirmed `item_costs` is only written next to a movement).
- After go-live: a sales document dated before `books_start` → `period_locked`; a late bill dated before it slides to the first open day.
- **Speed.** The API cuts any call at 15 seconds, and while activation runs every posting of that company waits. Target, measured in Task 9 on PG 16: dry run on the pilot copy and on a made-up company with 50 000 events under 10 seconds. Above that, activation is run from the CLI (admin connection, quiet hour) and the op only reads the result. `ledger_checks` and the reports are timed too, and the month lock in Task 10 (target under 3 seconds each).
- New companies: ledger off by default in this plan; Question 13.

### D7. Reports and VAT

- All reports are `SECURITY DEFINER` read functions over `ledger_lines`, permission `ledger.view`, with `p_from` / `p_to` dates, using the two indexes of D1: **balance générale**, **grand livre**, **journal** (one journal, or all journals in legal-number order = the livre-journal listing), **livre des tiers**, **bilan** and **CPC** as working views grouped by CGNC rubrique and poste with the standard result lines. In the bilan partners are not netted: customers with a credit balance show on the passif (4421), suppliers with a debit balance on the actif (3411), and the opening account 8900, while not zero, on its own line.
- Class 6 and 7 are read from the start of the fiscal year; classes 1–5 are cumulative from `books_start` (the yearly à-nouveaux pair nets to zero and is shown as the opening); a past year not yet closed shows as one line "résultat des exercices non clôturés". Closing entries are left out of the CPC.
- **VAT return view** `app.ledger_vat_return(p_year, p_period)`. Returns start at the period that contains `books_start`. Lines are grouped by **the rates actually found on the documents** (no fixed list), with base and VAT. Every rule below is a company setting (D1), as the accountant asks ("à paramétrer par dossier"): `vat_regime` (`encaissement` default / `debit`), `vat_period` (`monthly` / `quarterly`; the screen warns when last year's taxable sales reach 1 000 000 DH and the setting is quarterly), `instrument_vat_date`, `vat_prorata_bp`, `advance_vat_rate_bp`, `default_exemption_kind`, the three `cash_deduction_*` settings, `penalty_vat_due`.
- **Sales at 0 %** are shown in separate lines by exemption kind (accountant's answer 7): exempt with right to deduct (art. 92), under suspension (art. 94), exempt without right to deduct (art. 91), out of scope. The kind comes from the invoice line (`ledger_document_options`), else from `default_exemption_kind`. The prorata stays a typed setting; the screen warns when art. 91 sales exist and the prorata is 100 %.
- **Collected VAT**
  - `debit`: the 4455 lines of the period.
  - `encaissement`: (a) VAT share of the allocations of cleared payments — the existing 0034 rule, `round(allocation × document VAT / document total)`, last allocation takes the rest — split by rate with the largest-remainder method so the per-rate figures add up exactly to today's `vat_settled_summary` (except invoices with VAT withheld, rule (d)).
  - (b) **Advances** (answer 8): the part of a cleared customer payment not allocated at the end of the period is taxed on the day it was received, **at the rate of the operation it pays for**: the rate typed on the payment (`ledger_document_options`; 0 % with its exemption kind is allowed), else `advance_vat_rate_bp` with the red flag "advance rate not confirmed". When the advance is allocated later, the allocation counts and the advance figure falls away, so nothing is taxed twice. An advance received before `books_start` counts neither way.
  - (c) **Old invoices**: an opening open item paid after the start counts with the VAT typed in `ledger_opening_vat`; none typed → counted at `advance_vat_rate_bp`, red flag "VAT of old invoice not confirmed".
  - (d) **VAT withheld at source** (answers 16–17): counted on **the date of the withholding** (`ledger_vat_withholdings`), on its own line, as collected **and** as already paid. Nothing is declared at the invoice date. For such an invoice the cash rule becomes: VAT share of an allocation = `round(allocation × (VAT − RS) / (TTC − RS))`, RS = the VAT withheld on that invoice (recorded withholdings, else the décompte's `retenue_source` holdback not yet recorded); the last allocation takes the rest of (VAT − RS).
  - (e) **Penalties** (answer 16): the buyer keeps the penalty out of his payment; that set-off counts as a payment received. With `penalty_vat_due` on (default), a penalty holdback counts like an allocation of the same amount, on the day of the first cleared payment of that invoice. So over the invoice's life the whole VAT is declared; the penalty never lowers the tax base. Off → the penalty is not counted at the first payment; its share comes with the last allocation, which takes the rest, so the invoice's whole VAT is still declared over its life.
  - (f) **Retenue de garantie**: its VAT is due only when the retenue is paid (it is then an ordinary allocation).
  - Cheques and LCN count on the day the bank pays them (`instrument_vat_date = cleared`, the accountant's rule for both sides: "débit bancaire"). `recorded` is the tolerance he mentions (same month); off by default.
- **Deductible VAT**
  - Only what the ledger put on 3455x (non-deductible VAT is already inside the charge, D4). **Everything is counted at the real payment, never at the document date** (answer 5): a bill by the allocations of its cleared payments (same rule as sales; cheque and LCN on the day the bank debits them); an expense on its own date, because in Mosaid an expense is by definition paid on the spot, from a cash box or the bank (an unpaid paper is a supplier bill). An old supplier bill (opening open item) paid after the start counts with the VAT typed in `ledger_opening_vat`; none typed → not deducted, flagged. Fixed-asset VAT (34551) on its own line.
  - **Cash ceiling** (answer 6, art. 106-II): cash paid to one supplier above `cash_deduction_day_limit_centimes` in a day (default 5 000 DH TTC) or above `cash_deduction_month_limit_centimes` in a month (default 50 000 DH TTC), cash expenses with a supplier included. Mode `excess` (default, his wording): the VAT share of the part above the ceiling is not deducted. Mode `all`: the whole VAT of those payments is lost (what other sources read in the same article). Mode `off`. The lost VAT is listed line by line and goes to key `vat_lost_charge` in the settlement entry.
  - `vat_prorata_bp` below 10000 → only that share is deducted; the rest is shown and also goes to key `vat_lost_charge`.
  - Items paid more than 12 months ago and still not declared are flagged.
- **Relevé des déductions** `app.ledger_vat_deductions(p_year, p_period)`: one row per bill or expense deducted, with the fields the accountant lists for the DGI's Simpl-TVA file (he says "8 fields" and lists 12; we add the supplier's name): order number, invoice number, description of the good or service, HT, VAT, TTC, supplier IF, supplier ICE, supplier name, rate, payment mode (code 1 to 7 — the code table is in the [Verify] register), payment date, invoice date. Two levels. **Decided at posting, in the books:** no supplier, or a supplier missing its ICE or IF → the VAT never reaches 3455x (D4). **Decided at the return:** a bill without the supplier's invoice number → left out, listed apart with what is missing, and its VAT goes to `vat_lost_charge` in the settlement entry, so 3455x clears. For an **expense**: invoice number = the receipt number typed in `ledger_document_options` (`supplier_doc_ref`), else Mosaid's own expense number, shown in yellow "n° interne"; payment mode from `paid_from` (cash box or bank); no payment reference is asked for cash. So an expense with a known supplier stays deductible. Exported as CSV; the XML file itself is not built (no official file spec found).
- **Catch-up rule:** the figure of a period = everything due from `books_start` up to the end of that period, minus what earlier declared returns already contain. So a late allocation or a bounce lands in the next return, and a declared return never changes.
- `app.declare_vat_return_once` freezes the figures in `vat_returns` and posts the settlement entry on the last day of the period (the "écriture de centralisation" the accountant describes): Dr 4455 (VAT collected on invoices, declared); Dr / Cr key `vat_on_advances` (default 34582) for VAT declared on advances and taken back when they are allocated — so an advance is never taxed twice and 4455 only ever holds invoice VAT; Cr 34552 / 34551 (deducted); Dr key `vat_lost_charge` / Cr 3455x for VAT lost to the cash ceiling, the prorata or a missing invoice number; **Cr 3456 for the VAT credit of earlier returns that this return uses up**; Cr `vat_withheld` (34581) for VAT already withheld by customers; and the balance Cr 4456 TVA due, or Dr 3456 when it is a new credit. What stays on 4455 afterwards is the VAT on invoices not yet paid.
- The existing `vat_summary` / `vat_settled_summary` and the "Rapport de taxes" screen stay as they are.

### D8. Permissions (4 new codes → 80)

| Code | Guards | requires | Templates (besides owner) |
|---|---|---|---|
| `ledger.view` | every ledger table and report | `vat.view`, `costs.view`, `stock_value.view`, `payments.view`, `supplier_payments.view`, `cash.view` | finance |
| `ledger.post_manual` | manual entry, reversal of a manual entry | `ledger.view` | finance |
| `ledger.setup` | sub-accounts, rules, item nature, line accounts, document options, opening VAT, settings | `ledger.view` | finance |
| `periods.close` | lock a month, close a year, declare VAT, activate (with owner) | `ledger.view` | — |

`connector_safe = false` for all four. Not shop-safe. Admin does not get them (they reach `costs.view`). Unlock, reopen a year, activation, pause and resume also need `app.is_owner()`. Existing companies: owners only until the CEO ticks them. **Side effect to accept:** the finance template has `costs.view` today but not `stock_value.view`; with `ledger.view` it gains stock value (the bilan shows it anyway). Question 16.

### D9. API ops and web

- **Read ops** (guard `ledger.view`, listed in `READ_OPS`): `ledger.accounts`, `ledger.journals`, `ledger.entries`, `ledger.entry_get`, `ledger.account_lines`, `ledger.trial_balance`, `ledger.partner_ledger`, `ledger.balance_sheet`, `ledger.cpc`, `ledger.vat_return`, `ledger.vat_deductions`, `ledger.periods`, `ledger.checks`, `ledger.rules`, `ledger.settings`, `ledger.close_checklist`, `ledger.partner_checks`.
- **Write ops** (all `stepUp: true`; `clientEventId` on every op whose function is an `_once`; `account_save`, `rule_save`, `settings_save` and `pause` take none: the same input twice gives the same state): `ledger.account_save`, `ledger.rule_save`, `ledger.settings_save`, `ledger.item_nature_set`, `ledger.bill_line_account_set`, `ledger.opening_vat_set` (`ledger.setup`); `ledger.document_option_set` (`ledger.setup`, or the document's own write right: `sales.manage`, `purchases.manage`, `payments.record`); `ledger.vat_withholding_record`, `ledger.vat_withholding_cancel` (`payments.record`); `ledger.post_manual`, `ledger.reverse` (`ledger.post_manual`); `ledger.period_lock`, `ledger.period_unlock`, `ledger.year_close`, `ledger.year_reopen`, `ledger.vat_declare`, `ledger.activate`, `ledger.activate_check` (the dry run: a write op that never commits, so it is not offered to read-only companies), `ledger.pause`, `ledger.resume` (`periods.close`, some owner); `contracts.holdback_release` (contracts-lane permission).
- **Web (Odoo-like look, replacing existing stub ids in `web/src/apps/comptabilite`):** `plan-comptable`, `journaux`, `pieces`, `grand-livre`, `balance-generale`, `bilan`, `compte-resultat`, `verrouillage` (months, year, checks, checklist, activation). The VAT return and the relevé are tabs on the existing `rapport-taxes`. Small fields on existing forms: the account of a bill line without item; the reason of a credit note (retour / annulation, or remise commerciale); the exemption kind of a 0 % invoice line; the VAT rate of an advance on a payment; "TVA retenue à la source" (amount, date, certificate) on an invoice.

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
| A. Foundations | 1–3 | chart with the 4 technical accounts, rules, settings, the one writer, first checks; only the item-nature reclass can post | 7 days |
| B. Sales (holdbacks, credit-note reasons, exemption kinds), purchases, expenses post | 4–5 | REVIEW STOP: Sonnet security read + Fable verdict | 9 days |
| C. Payments, VAT withholdings, cash, stock (two modes), production post | 6–7 | REVIEW STOP: same | 9 days |
| D. Checks, books start, activation, shadow run | 8–9 | REVIEW STOP + dry run and timing on a copy of the pilot data (Ali's OK) | 7 days |
| E. Months (stock entry, advances to 4421), year close with accruals and à-nouveaux, manual entries | 10–11 | REVIEW STOP | 10 days |
| F. Reports, VAT return + relevé (Simpl-TVA fields), API ops | 12–14 | REVIEW STOP (tax figures, leak check) | 13 days |
| G. Web screens + expense / cash ops | 15–16 | Ali tries it | 8 days |
| H. Docs, Postgres 16, races, final verdict | 17 | Fable final verdict; go-live gate = accountant's signature | 4 days |

About **67 working days (13 to 14 weeks)** of build + review; rough, not measured (rev 3: 57; rev 4: 65; the QA of rev 4 adds 2: month-end entries redone at a relock, VAT settings frozen after a declaration, the relevé rules for expenses; the accountant's answers add about 8 days: two stock modes, the yearly à-nouveaux, advances on 4421, VAT withholdings, credit-note reasons, exemption kinds, cash ceiling, Simpl-TVA fields). This is at the top of the "2–3 months" of DECISIONS 2026-11-20. To ship sooner, Block G (Tasks 15–16) can move to a follow-up: 59 days. Do not start a block while the previous one is red.

---

## Tasks

### Task 1: Core tables, the one writer, the balance guard, first checks, permissions

**Files:**
- Create: `db/migrations/0230_ledger_core.sql`
- Modify: `db/src/permissions.ts`, `web/src/apps/permissions.ts`, `db/test/permission-matrix.test.ts`, `db/test/departments-and-pricing.test.ts`, `db/test/audit.test.ts`, `db/test/rls-meta.test.ts`, `db/test/permission-meta.test.ts`, `db/src/testing.ts` (helpers `expectLedgerClean`, `ledgerOn`, `lockPeriodForTest`), `contract/src/errors.ts`, `api/src/errors.ts`, `web/src/i18n/fr/` error labels, `api/test/health.test.ts`
- Test: `db/test/ledger-core.test.ts`, `api/test/ledger-errors.test.ts`

**Interfaces — produces:**
- Tables `ledger_accounts`, `ledger_journals`, `ledger_entries`, `ledger_lines`, `ledger_source_events`, `fiscal_years`, `fiscal_periods`, `ledger_settings` as in D1, with `company_id`, `UNIQUE (company_id, id)`, composite FKs, RLS (`ledger.view`), `GRANT SELECT` only, append-only triggers on entries, lines and source events (`number`, `fiscal_year` settable once).
- `app._ledger_post(p_company uuid, p_journal text, p_date date, p_doc_date date, p_origin text, p_source_type text, p_source_id uuid, p_source_event text, p_label text, p_lines jsonb, p_late text) returns uuid` — not granted. `p_lines` keys: `account_id, debit, credit, label, customer_id, supplier_id, project_id, cash_register_id, vat_rate_bp, vat_base`. `p_late`: `refuse`, `slide`, or `closing` (only with origins `closing`, `carry_forward`, `accrual`, `opening`, `month_end`, and only from the lock / unlock / close / reopen functions, D5). Merges identical lines, drops zero lines; nothing left → writes the source-event row with reason `zero`, returns NULL; same source key again → the first entry's id; not balanced → `unbalanced_entry`; group / inactive account → `account_not_postable`; missing partner → `invalid_event`; date before `books_start` or in a locked month → `period_locked` or slide (sets `crossed_year` when it changes fiscal year).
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
- **Four company technical accounts** seeded next to the official chart (`from_template = false`, `technical = true`, never renamed or deactivated; data in the global table `ledger_extra_accounts`, read by the copy function): `8900` Bilan d'ouverture, `34581` Etat - TVA retenue à la source, `34582` Etat - TVA sur avances reçues, `51419` Chèques émis non débités. They are NOT in `cgnc.csv`. **[Verify: back to the accountant]**
- `partner_kind` set by the seed: customer on 3421, 3423, 3424, 3425, 3427, 4421; supplier on 4411, 4413, 4415, 4417, 3411.
- `app.save_ledger_account(p_id uuid, p_fields jsonb) returns uuid` — `ledger.setup`; creates a sub-account (code must extend an existing 4- or 5-digit code, digits only, max 10) or edits a company-made one; the parent stays postable; template rows → `immutable_row`; in use → `account_in_use` for a code change.

- [ ] **Step 1: Write failing tests:**
  - a new company has the accounts of `cgnc_accounts` plus the 4 technical ones; none of `8900`, `34581`, `34582`, `51419` is in `cgnc_accounts`; their parents are class `8`, `3458`, `3458` and `5141`; spot checks of exact names: `3421` "Clients", `4411` "Fournisseurs", `4455` "Etat, TVA facturée", `34552` "Etat - TVA récupérable sur charges", `51111` "Chèques en portefeuille", `6114` "Variation de stocks de marchandises", `71321` "Variation des stocks de produits finis", `1191` "Résultat net de l'exercice (solde créditeur)"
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
- `ledger_account_rules(company_id, key, scope_type, scope_id, vat_rate_bp, account_id, vat_deductible)`; keys (fixed list, CHECK): `customers, customer_notes, customer_holdbacks, customer_advances, supplier_advances, suppliers, supplier_notes, supplier_accruals, vat_collected, vat_deductible, vat_deductible_assets, vat_due, vat_credit, vat_withheld, vat_on_advances, vat_lost_charge, bank, cash, cheques_in_hand, cheques_deposited, notes_deposited, cheques_issued, sales_goods, sales_finished, sales_no_item, sales_discount_goods, sales_discount_other, purchase_discount_goods, purchase_discount_materials, purchase_goods, purchase_raw, purchase_consumable, purchase_packaging, purchase_no_item, stock_goods, stock_raw, stock_consumable, stock_packaging, stock_finished, var_goods, var_raw, var_consumable, var_packaging, var_finished, expense_default, contract_penalties, holdback_other, cash_shortage, cash_surplus, opening_balance, result_profit, result_loss`. Scopes: `expense_category`, `supplier`, `cash_register`, `item`. Seeded per company from the global table `ledger_rule_defaults` (the D4 defaults). Control keys: `stock_*`, `cash`, `cheques_in_hand`, `cheques_deposited`, `notes_deposited`, `customer_notes`, `supplier_notes`, `cheques_issued` — with one exception coded in `_ledger_is_control`: an account that is also the `bank` account is never control (a company that points `cheques_issued` at 5141 keeps its manual bank entries).
- `app._ledger_rule(p_company, p_key, p_scope_type default null, p_scope_id default null, p_rate default null) returns ledger_account_rules` — most specific first, then the company default; none → `rule_missing`. `app._ledger_is_control(p_account_id)`.
- `app.save_ledger_rule(...)` — `ledger.setup`; the default row of a key cannot be removed; target must be postable; a control key whose current account has a balance cannot be re-pointed (`account_in_use`); stock keys accept no `item` scope.
- `ledger_item_natures(id, company_id, item_id, nature)`; `app._item_nature(p_item_id)` — returns the frozen row, creating it on first use (D3); `app.set_item_ledger_nature_once(p_event, p_item_id, p_nature) returns uuid` (the nature row's id) — `ledger.setup`, PIN; posts the reclass entry when the item has value and the ledger is live (kind `ledger_item_nature`).
- `app.save_ledger_settings(p_fields jsonb)` — one function for every setting (Task 13 restates it) — `ledger.setup`; keys as in D1 except `live`, `books_start`; `fiscal_start_month` locked once an entry exists.

- [ ] **Step 1: Write failing tests:**
  - every key resolves for a fresh company; `customers` → 3421, `var_finished` → 71321, `expense_default` → 61251, `opening_balance` → 8900, `cheques_issued` → 51419, `vat_withheld` → 34581, `cash_shortage` → 3497, `customer_advances` → 4421, `supplier_advances` → 3411
  - rule `vat_collected` narrowed to rate `2000` → sub-account `44551`; rate `1000` still → 4455, and a line on 4455 is still accepted
  - rule `expense_default` narrowed to expense category "Carburant" → company sub-account `612590` with `vat_deductible = false`; another category → default, deductible
  - rule `purchase_no_item` narrowed to supplier "Loueur" → 6131
  - settings: `stock_posting` defaults to `monthly`; ledger off → switching is free; live, oldest open month empty but a later month has a stock movement → `invalid_transition`; live, no stock movement since the first day of the oldest open month → allowed; `cash_deduction_mode = 'sometimes'` → `invalid_event`
  - deleting / blanking a default → `invalid_event`; deactivating an account used by a rule → `account_in_use`
  - `cheques_issued` → 51419 is a control account; pointed at 5141 instead, 5141 is not control
  - item that is a product's stock item → frozen `finished` at first call; **then the product's `stock_item_id` is moved to another item and the company default is changed → the first item is still `finished`**
  - `set_item_ledger_nature_once` goods → raw material on an item worth `60000`, ledger on, mode `per_move` → entry Dr 3121 / Cr 3111 `60000` (the `monthly` case is tested in Task 7); replay of the event → same id
  - no account number appears in any function body of 0230–0232 (grep test on the migration text for **quoted strings of 4 to 6 digits** outside the INSERTs into the three global seed tables; numeric defaults such as `10000` or `2000` are not quoted and do not count)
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
- `ledger_document_options(id, company_id, target_type, target_id, credit_note_reason, exemption_kind, advance_vat_rate_bp, supplier_doc_ref)` (D1) and `app.set_ledger_document_option_once(p_event, p_target_type, p_target_id, p_option, p_value) returns uuid` — `ledger.setup` or the document's own write right; a credit-note reason only while the credit note is a draft / not confirmed (`already_decided` after; a credit note created and posted in one call keeps the default `return`); **an exemption kind only on a line of a posted invoice**, at 0 % (`_write_invoice_lines`, 0029, deletes and re-creates draft lines at every save), until the VAT return of that period is declared (`document_linked` after) — it changes no entry, only the VAT sheet; no foreign key to `invoice_lines`; the existing `vat_exemption_note` of the line is shown next to the choice; advance rate must be an active company rate (`invalid_rate`) and is refused once a declared VAT return has counted that payment (`document_linked`). Kind `ledger_document_option`.
- `ledger_checks` restated: + `receivables` (all customer partner accounts together, 3423 and 4421 included, vs posted invoices − credit notes − customer payments not bounced / cancelled − penalty and `autre` holdbacks − recorded VAT withholdings + manual partner lines), `sales_ht:<month>`, `vat_collected:<month>:<rate>` (vs `invoices` / `invoice_vat_totals`, from `books_start`). **The sales and VAT rows count only lines of entries made by documents** (`origin = 'auto'`, source invoice), so a VAT settlement, an opening entry or a manual correction never makes them differ.

- [ ] **Step 1: Write failing tests** (ledger on, basis `ht`, prices without VAT):
  - invoice: goods line HT `100000` at 20 % (VAT `20000`) + line without item HT `50000` at 10 % (VAT `5000`) → 1 entry in `VT`: Dr 3421 `175000` (customer set); Cr 7111 `100000`; Cr 7124 `50000`; Cr 4455 `20000` (rate `2000`, base `100000`); Cr 4455 `5000` (rate `1000`, base `50000`)
  - a line HT `30000` at 0 % → revenue line tagged rate `0`, no VAT line
  - credit note for half the goods line (reason `return`, the default) → Dr 7111 `50000`, Dr 4455 `10000`, Cr 3421 `60000`
  - credit note with reason `discount`, HT `10000` + VAT `2000` on the goods line → Dr 7119 `10000`, Dr 4455 `2000`, Cr 3421 `12000`; on a service line → 7129; setting the reason after posting → `already_decided`
  - exemption kind `art91_without_deduction` set on the 0 % line after posting → stored; on a draft line → `invalid_event`; saving another draft still works (no foreign key); on a 20 % line → `invalid_event`
  - a price-includes-VAT invoice: the entry uses the stored `ht / vat / ttc` — no centime differs
  - **décompte invoice** HT `1000000`, VAT `200000`, holdbacks: retenue de garantie `70000`, pénalité `10000`, remboursement d'avance `100000`, retenue à la source `150000` → same entry also has Dr 3423 `70000` (customer), Dr 6581 `10000`, Cr 3421 `80000`; **no line for the advance refund and none for the retenue à la source**; 3421 for that customer = `1120000`; with the `100000` advance received earlier by transfer (a credit on 3421) it is `1020000`; the buyer pays `870000` → `150000` stays on 3421 until the withholding is recorded (Task 6)
  - `release_holdback_once(…, '2025-09-01')` → Dr 3421 `70000` / Cr 3423 `70000`; again → `already_decided`; on the penalty holdback → `invalid_event`; the buyer then pays `70000` → 3421 and 3423 are both `0` for that customer
  - customer opening balance `80000` → journal `AN`: Dr 3421 / Cr 8900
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
- Both read `companies.cost_basis` (D3), the deductibility rules (D4) and, for a supplier credit note, its reason (`ledger_document_options`).
- `ledger_checks` restated: + `payables` (supplier partner accounts, accrual lines on 4417 counted on both sides), `purchase_vat` (cumulative from `books_start`: 3455x lines **of entries made by bills and expenses only** vs their deductible VAT, so a settlement, an opening entry, a prorata or cash-limit correction never makes it differ).

- [ ] **Step 1: Write failing tests:**
  - basis `ht`, bill `120000` with VAT `20000`, one goods line → `AC`: Dr 6111 `100000`; Dr 34552 `20000`; Cr 4411 `120000` (supplier set)
  - same bill, basis `ttc` → Dr 6111 `120000`; Cr 4411 `120000`; no VAT line
  - line without item "Sous-traitance" `6000` / `1000` on a project → Dr 6126 `5000` with the project; Dr 34552 `1000`
  - line without item with a chosen account `6131` (rent) → Dr 6131; supplier rule → its account when no line account is set
  - **equipment:** line `240000` / `40000` with chosen account `2355` → Dr 2355 `200000`; Dr 34551 `40000`
  - **not deductible:** line `12000` / `2000` marked `vat_deductible = false` → Dr its account `12000`, no VAT line
  - supplier credit note `1200` / `200` (reason `return`) → Dr 4411 `1200`; Cr 6126 `1000`; Cr 34552 `200`
  - supplier credit note on goods `2400` / `400`, reason `discount` → Dr 4411 `2400`; Cr 6119 `2000`; Cr 34552 `400`
  - supplier opening balance `45000` (inserted already confirmed) → `AN`: Dr 8900 / Cr 4411
  - bill dated in a locked month → confirmed; entry dated the first open day, `doc_date` = the bill date
  - expense `24000` / VAT `4000`, with a supplier that has an ICE, category mapped to 6145, paid from a cash box → `CS`: Dr 6145 `20000`; Dr 34552 `4000`; Cr 5161 `24000` (cash box set); the same with an unmapped category → Dr 61251 `20000` and the checks information row `expenses_on_default_account` = `1`
  - same expense **without supplier** → Dr 6145 `24000`; Cr 5161 `24000`; with `expense_vat_needs_supplier = false` → split again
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
- `ledger_vat_withholdings(id, company_id, invoice_id, amount_centimes, withheld_on, certificate_ref, cancelled_at, by, at)`; `app.record_vat_withholding_once(p_event, p_invoice_id, p_amount_centimes, p_withheld_on, p_certificate_ref) returns uuid` — `payments.record`; invoice posted, kind `invoice`; total withheld on the invoice ≤ its VAT and ≤ its open amount (`invalid_amount`); date not in the future, not before the invoice, in an open month (`invalid_date`, `period_locked`); certificate reference required. Posts Dr `vat_withheld` / Cr customers (partner), journal OD. `app.cancel_vat_withholding_once(p_event, p_id, p_reason)` posts the mirror, refused once a declared VAT return has counted it (`document_linked`). Kinds `vat_withholding`, `vat_withholding_cancel`. **Mosaid stores what the certificate says; no rate (75 % / 100 %) and no scope (public / private, kind of operation) is coded.**
- `ledger_checks` restated: + `cash:<box>` (one per cash box vs `cash_register_balances`), `cheques_in_hand`, `cheques_deposited`, `notes` (vs payments in those statuses), `cheques_issued` (balance of that account vs supplier cheques recorded or deposited and not cleared / bounced / cancelled; skipped when the key points at the bank account); information row `bank_vs_typed`.

- [ ] **Step 1: Write failing tests:**
  - cash payment in `30000` → Dr 5161 (cash box) / Cr 3421; exactly 1 entry; the cash row has a source-event row `covered_by_payment`
  - transfer in `50000` → Dr 5141 / Cr 3421
  - cheque in `60000`: recorded → Dr 51111 / Cr 3421; deposited → Dr 51112 / Cr 51111; cleared → Dr 5141 / Cr 51112; bounced → Dr 3421 / Cr 5141. Balance of 3421 for that customer is back to where it started
  - cheque recorded → cleared directly → Dr 5141 / Cr 51111; recorded → cancelled → Dr 3421 / Cr 51111
  - LCN in `90000`: Dr 3425 / Cr 3421; deposited Dr 51132 / Cr 3425; cleared Dr 5141 / Cr 51132
  - supplier cheque out `40000`: recorded → Dr 4411 / Cr 51419; cleared → Dr 51419 / Cr 5141; bounced or cancelled before clearing → Dr 51419 / Cr 4411; with the key pointed to 5141 instead: recorded → Dr 4411 / Cr 5141, cleared → no entry, reason `zero`
  - supplier LCN out: Dr 4411 / Cr 4415; cleared Dr 4415 / Cr 5141; bounced before clearing → Dr 4415 / Cr 4411
  - cash payment cancelled → Dr 3421 / Cr 5161, 1 entry
  - bank deposit slip marked done for 2 cheques → 2 entries on the slip day
  - allocate, release → `0` new entries
  - cash box: opening `100000` → Dr 5161 / Cr 8900; to bank `20000` → Dr 5141 / Cr 5161; count shows `-500` → Dr 3497 (`cash_shortage`) / Cr 5161; count shows `+300` → Dr 5161 / Cr 4497
  - **VAT withheld:** on the décompte invoice of Task 4, after the buyer paid `870000`: `record_vat_withholding_once(…, 150000, '2025-04-10', 'ATT-17')` → journal `OD`, Dr 34581 `150000` / Cr 3421 `150000` (customer), dated `2025-04-10`; 3421 for that customer = `0`; a second one of `60000` → `invalid_amount` (above the invoice VAT of `200000`); cancel → mirror entry; works the same on an ordinary invoice to a private customer
  - payment dated in a locked month → `period_locked`; `expectLedgerClean` after each case
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): payments, instruments and cash post to the ledger`.

### Task 7: Stock and production

**Files:**
- Create: `db/migrations/0236_ledger_post_stock.sql`
- Modify: `api/test/health.test.ts`
- Test: `db/test/ledger-stock.test.ts`

**Interfaces — produces:**
- `app._ledger_post_stock_month(p_company uuid, p_period_id uuid) returns uuid` (not granted; called by the month lock of Task 10 and, in the tests here, by a test wrapper): the `monthly` entry of D3. Source key (`stock_month`, period id, `lock:<lock event id>`; the opening part: `stock_month_opening`). **The pure builder `_ledger_lines_stock_movement` always returns the per-movement lines, whatever the mode** (the carry-in of D6 needs them in monthly mode too); only the poster looks at `stock_posting`.
- `app._ledger_from_stock_movement(p_id uuid)`, trigger `ledger_post` on `stock_movements` INSERT (D3, D4). In `monthly` mode it only writes the source-event row `monthly_stock`. The rest of this line is the `per_move` mode. Date = `occurred_at` as a Casablanca day, late = `slide`. Uses `_item_nature` (frozen). A `reversal` row copies the accounts of the entry of the row it reverses (found by source key); when that row has no entry (it was before `books_start`), it uses the frozen nature.
- `ledger_checks` restated: + `stock:<account>` — **one row per stock account**: balance of 3111 / 3121 / 3122 / 3123 / 3151 (and their sub-accounts by rule) vs, in `per_move` mode, `item_costs.total_value_centimes` summed by frozen nature; in `monthly` mode, the value of the stock movements dated up to the end of the latest month that has a stock-month entry (none yet → the day before `books_start`, the carry-in value), by frozen nature, plus nature-reclass entries dated after it, and never counting a `carry_forward` entry of that day (and an information row with today's value). Information rows: `damaged_stock_value`, `open_runs_value`, `received_not_billed`, `bought_finished_items`.

- [ ] **Step 1: Write failing tests** (basis `ht` unless said):
  - **`monthly` mode (default).** March: stock opening of goods `50000`; receipt of goods `10` for `100000`, delivery of `4` (`40000`); raw material received `300000`, `207000` issued to a run; run closed, output `277000`. During March: `0` stock entries, every movement has a source-event row `monthly_stock`. Month entry for March → an entry in `AN` dated `2025-03-31`: Dr 3111 `50000` / Cr 8900 `50000` (the opening movement), and one entry in `ST` dated `2025-03-31`: Dr 3111 `60000`, Dr 3121 `93000`, Dr 3151 `277000`; Cr 6114 `60000`, Cr 61241 `93000`, Cr 71321 `277000`. April: one delivery of goods worth `30000` → April entry Dr 6114 `30000` / Cr 3111 `30000`. A month with no movement → no entry. Calling it twice → same entry
  - a late bill that revalues March stock in April (`+6000`) → nothing changes in March; April's entry carries the `6000`
  - nature change in `monthly` mode: an item worth `60000` at the March entry and `75000` today → reclass entry Dr 3121 / Cr 3111 `60000` dated today; the stock check stays `0`; April's entry brings the other `15000` on the new accounts
  - **`per_move` mode** (all cases below):
  - receipt of goods `10` for `100000` → `ST`: Dr 3111 `100000` / Cr 6114 `100000`; delivery of `4` → Dr 6114 `40000` / Cr 3111 `40000`
  - bill confirmed on that receipt at `110000` HT, `6` still in stock → `revaluation` of **`+6000`** (main posts only the share still on hand, `0099`) → Dr 3111 / Cr 6114 `6000`; the purchase entry of Task 5 shows 6111 `110000`
  - raw material issued to a run `207000` → Dr 61241 (with the project) / Cr 3121; return to stock mirrors it
  - run closed, output value `277000` (materials `207000` + labour `70000`) → Dr 3151 / Cr 71321 `277000`
  - delivery of the finished product → Dr 71321 / Cr 3151
  - customer return via credit note, supplier return via supplier credit note → mirrors
  - stock opening `50000` → `AN`: Dr 3111 / Cr 8900
  - transfer between two stores, scrap into the damaged store → `0` entries, source-event reason `transfer`; count of the damaged store down to `0` → Dr 6114 / Cr 3111 for its value
  - receipt cancelled → the `reversal` row posts the mirror; manual `reverse_stock_movement` and `revalue_item` post
  - **nature frozen:** an item received as goods; later it becomes a product's stock item; its next delivery still posts 6114 / 3111; the reversal of its first receipt posts 3111 / 6114
  - direct-use site: receipt into the site posts 2 entries (in, then consumed with the project)
  - basis `ttc`: receipt `120000` TTC → Dr 3111 `120000`
  - a movement worth `0` → no entry, reason `zero`
  - after each case `expectLedgerClean` (each `stock:<account>` row `0`)
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS; `stock.test.ts`, `stock-corrections.test.ts`, production suites untouched.
- [ ] **Step 5:** Commit `feat(db): stock posts to the ledger, monthly or per movement`.

**REVIEW STOP (Block C): money + stock.** Sonnet security read, then Fable verdict.

### Task 8: Books start, activation, replay, pause

**Files:**
- Create: `db/migrations/0237_ledger_activation.sql`
- Modify: `db/README.md` (kinds), `db/src/testing.ts`, `api/test/health.test.ts`
- Test: `db/test/ledger-activation.test.ts`, `db/test/ledger-activation.concurrent.test.ts`

**Interfaces — produces:**
- `ledger_activations(id, company_id, books_start, recovers_vat, result jsonb, by, at)`.
- `ledger_checks` restated: + `events_posted` (source rows of the 8 source tables without a `ledger_source_events` row), row `opening_account` (balance of the opening account 8900: shown red "bilan d'ouverture déséquilibré" while not 0; it does not block activation or month locks, it blocks every year close). `app.ledger_checks_by_partner(p_kind text)` — drill-down.
- `app.ledger_activate(p_books_start date, p_recovers_vat boolean, p_dry_run boolean default false) returns jsonb` (D6); `app.ledger_activate_once(p_event, p_books_start, p_recovers_vat) returns uuid` (kind `ledger_activate`).
- `app._ledger_carry_in(p_company, p_start)` and `app._ledger_replay(p_company, p_from)` — D6 steps 3 and 4.
- `app.ledger_pause()`, `app.ledger_resume_once(p_event) returns uuid` — owner (D2 emergency exit; resume = replay of missing events + checks, else `ledger_mismatch`).
- `p_books_start` must be the first day of a month and not in the future, else `invalid_date`. Any earlier date is allowed (the accountant decides).

- [ ] **Step 1: Write failing tests:**
  - **cut-off:** a company with history from 2024 (invoice A `120000` unpaid, invoice B paid, a bill half paid, stock received and partly sold, a cheque in hand, a cash box) and events in 2026 (2 invoices, 1 credit note, a bill with receipt, the old cheque cleared, a cheque bounced, a cash expense, a bank expense, a run, a scrap). `ledger_activate('2026-01-01', true, true)` → `ok: true`, every diff `0`, afterwards `0` entries exist and `live` is false
  - real activation → `live` true; **`0` entries dated before `2026-01-01`; no fiscal year before 2026**; journal `AN` on `2026-01-01` holds: Dr 3421 `120000` for A's customer, the supplier balance on 4411, the stock value per stock account, the cash balance, Dr 51111 for the cheque in hand, all against 8900; classes 6 and 7 have nothing from 2024
  - the 2024 cheque clearing in 2026 → Dr 5141 / Cr 51111
  - entry count = the hand-counted number of 2026 events + the carry-in entries (in the default `monthly` mode the 2026 stock movements give no entry: they are counted only in a second run of this test in `per_move` mode); the stock value at the start is in `AN` per stock account in both modes; a second call → `already_decided`
  - basis `ttc` and `p_recovers_vat = true` → `basis_conflict`; basis `ttc` and one posted invoice with VAT → `basis_conflict`
  - forced mismatch (test hook that corrupts one builder) → dry run returns `ok: false` with the differing row; real run → `ledger_mismatch`, `0` entries left, `live` false, the same event id can be retried
  - after activation, one more of each event → checks still all `0`; an invoice dated 2025 → `period_locked`; a bill dated 2025 → entry on the first open day
  - pause → an invoice posts with no entry and `events_posted` = `1`; resume → `0`, entry present
  - office → `forbidden_role`; a non-owner holding `periods.close` → `forbidden_role`
  - (concurrent, PG 16) activation while a payment and a stock receipt are in flight → each ends with exactly one entry, no deadlock
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): ledger books start, activation, replay and pause`.

### Task 9: Shadow run, timing, pilot dry run

**Files:** Modify `db/src/seed.ts` (`seedCompany`) and `db/src/testing.ts` (env `LEDGER_SHADOW=per_move` or `monthly`: every seeded company is created live with `books_start` 2000-01-01, and `asUser` ends each call with `ledger_unbalanced` empty and `events_posted = 0`); `db/package.json` script `test:shadow`; `db/test/ledger-timing.test.ts`.

- [ ] **Step 1:** Run the whole existing db suite twice: `LEDGER_SHADOW=per_move` (so every stock builder meets the existing stock and production suites) and `LEDGER_SHADOW=monthly`. Every test must stay green. A red test = a business flow the ledger breaks or a missing rule: fix the builder, never the old test. Tests that pin row counts of audit or of "all tables" may be exempted by name, listed in the commit.
- [ ] **Step 2:** Same for the api suite (`api/test`).
- [ ] **Step 3 (timing, PG 16):** a generated company with 50 000 events: print the time of the dry-run activation and of `ledger_checks()` (the month lock is timed in Task 10, the trial balance in Task 12). Targets: activation under 10 s, the others under 3 s. Over target → say so; activation then gets the CLI path of D6 in Task 17.
- [ ] **Step 4 (needs Ali's OK: copy of real data):** restore a copy of the pilot database into local Postgres 16, run the dry run with the books start the accountant chose, save the checks and the time to `docs/reviews/ledger-pilot-dry-run.md`. No write on the live server.
- [ ] **Step 5:** Commit `test(db): ledger shadow run and timing`.

**REVIEW STOP (Block D): money + history.** Sonnet security read, then Fable verdict.

### Task 10: Months, legal numbers, year close with accruals and à-nouveaux

**Files:**
- Create: `db/migrations/0238_ledger_periods.sql`
- Modify: `api/test/health.test.ts`, `db/README.md` (kinds)
- Test: `db/test/ledger-periods.test.ts`, `db/test/ledger-periods.concurrent.test.ts`

**Interfaces — produces:**
- `ledger_period_events(id, company_id, fiscal_year_id, period_id, action, reason, numbered_count, by, at)`.
- `app.lock_period_once(p_event uuid, p_year integer, p_month integer) returns uuid` (the log row; the count is read from it) — `periods.close`; not the oldest open month → `invalid_transition`; a blocking check differs → `ledger_mismatch`; month not finished → `invalid_date`. Checks first without lock, then the period row FOR UPDATE, then the month-end entries (stock entry in `monthly` mode via `_ledger_post_stock_month`; advances moved to 4421 with the mirror on the next day), then the month's own rows re-checked and numbered (D5).
- `app.unlock_period_once(p_event, p_year, p_month, p_reason) returns uuid` — owner; `year_closed`, `document_linked` (declared VAT), blank reason → `invalid_event`.
- `app.close_fiscal_year_once(p_event, p_fiscal_year_id) returns uuid`; `app.reopen_fiscal_year_once(p_event, p_fiscal_year_id, p_reason) returns uuid` — D5 (accrual, closing entry numbered at once, mirror, next year created, the à-nouveaux pair). Close is refused while the opening account 8900 is not 0 (`ledger_mismatch`).
- `app.ledger_periods()` and `app.ledger_close_checklist(p_fiscal_year_id)` — reads.
- Kinds `ledger_period_lock`, `ledger_period_unlock`, `ledger_year_close`, `ledger_year_reopen`.

- [ ] **Step 1: Write failing tests:**
  - March 2025 with 3 `VT` entries and 2 `ST` entries → lock → `VT` numbers 1, 2, 3 in (date, seq) order, `ST` 1, 2; April lock continues at 4 and 3; replay of the lock event → same log row
  - locking April before March → `invalid_transition`
  - **advances:** customer C paid `120000` by transfer on 20 March, `50000` of it allocated → lock March writes Dr 3421 `70000` / Cr 4421 `70000` (C on both lines) dated `2025-03-31` and the mirror dated `2025-04-01`; balance of 4421 at `2025-03-31` = `70000`; the `receivables` check is still `0`; a customer with nothing unallocated gets no line; customer D paid `70000` unallocated while an invoice of `100000` is open (net debit `30000`) → nothing moved; customer E, `70000` unallocated and an open invoice of `20000` → `50000` moved
  - **stock, `monthly` mode:** the lock of March writes the March stock entry of Task 7 before numbering, and it carries an `ST` number
  - after the lock: invoice dated in March → `period_locked`; bill dated in March → entry on the first open day; number of a locked entry cannot be changed (`immutable_row`)
  - unlock March while April is locked → `invalid_transition`; unlock April → ok; relock → new entries numbered after the old ones
  - year 2025: sales `600000`, purchases `250000`, variation credit `50000` (this figure includes the receipt that follows), a December receipt of `30000` from supplier S with no bill dated by `2025-12-31` → close: accrual Dr 6111 `30000` / Cr 4417 `30000` (supplier S on the line) dated `2025-12-31`; closing entry moves `370000` to 1191; classes 6 and 7 total `0`; **both entries carry OD numbers that continue December's, with no gap, and no entry of a locked month is without a number**; mirror Dr 4417 / Cr 6111 on the first open day of 2026; fiscal year 2026 exists
  - **à-nouveaux:** the close also writes, on `2025-12-31`, one entry that brings every class 1–5 account to `0` (after it the 2025 trial balance closes at zero on every account), and on `2026-01-01` the entry carrying **the next `AN` number of 2026 (1 when that journal is still empty)** with the same balances, one line per account and partner (3421 per customer, 4411 per supplier, 5161 per cash box); the cumulative balance of every account at `2026-01-01` is unchanged to the centime; `ledger_checks()` all `0`; with January 2026 already locked the entry is still written and numbered
  - closing a year while 8900 shows `1500` → `ledger_mismatch`
  - **as-of balances after the close:** `ledger_balance_sheet('2025-12-31')` is not empty and total actif = total passif; in `monthly` mode, locking January 2026 right after the close works (the stock check ignores the zeroing entry)
  - **unlock and relock:** lock March (stock entry and advances move written) → unlock March → their reversals exist and are numbered → add a March delivery of `10000` and allocate `20000` of C's payment → relock: 3111 at `2025-03-31` is lower by `10000`, 4421 for C at `2025-03-31` = `50000` (not `70000`, not `120000`), checks all `0`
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
  - opening balance in `AN`: Dr 2340 `500000`, Dr 5141 `120000`, Cr 1111 `300000`, Cr 8900 `320000` → posted, origin `opening`
  - a line on 3111, 5161, 51111 or 3425 → `control_account`
  - **bad debt:** Dr 6182 `50000` / Cr 3421 `50000` with the customer → posted; `receivables` check still `0`; `ledger_checks_by_partner` shows the manual line; the same line without customer → `invalid_event`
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
- `app.ledger_balance_sheet(p_as_of date)`, `app.ledger_cpc(p_from date, p_to date)` → rows (section, order, label, amount) from `cgnc_report_lines`; the opening account 8900, while not zero, shows on its own line "écart d'ouverture"; the à-nouveaux pair is shown as the opening of the year, never as movements; 8900 is never read as a class-8 result line; 51419 follows 514 and moves to the passif with it when 514 nets to a credit **[Verify layout with the accountant]**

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
- `app.declare_vat_return_once(p_event, p_year, p_period) returns uuid` — `periods.close`; periods in order from the one containing `books_start`; posts the settlement entry on the last day of the period (must be open); kind `ledger_vat_declare`. `app.save_ledger_settings` is restated here: once a return of the current fiscal year is declared, `vat_regime`, `vat_period`, `instrument_vat_date`, `penalty_vat_due`, the `cash_deduction_*` keys, `default_exemption_kind`, `advance_vat_rate_bp` and `vat_prorata_bp` are refused (`document_linked`); they can change again for a new fiscal year before its first return. Each `vat_returns` row stores the settings it was computed with.

- [ ] **Step 1: Write failing tests:**
  - regime `debit`, March: invoices VAT `20000` (20 %) + `5000` (10 %), bill VAT `12000` paid in March → collected `25000`, deductible `12000`, due `13000`
  - regime `encaissement`: invoice `30000` (VAT `5000`) paid `15000` cash in April and `15000` by cheque cleared in May → April collected `2500`, May `2500` (the existing 0034 numbers); an invoice with two rates: per-rate figures add up exactly to `vat_settled_summary`
  - **advance at its own rate:** `120000` received by transfer in April, not allocated, rate `1000` typed on the payment → April collected `10909` at 10 %; allocated in May to an invoice at 10 % (VAT share `10909`) → May shows `10909 − 10909 = 0`; April's declared return unchanged. The same advance with no rate typed → April `20000` at the default 20 %, flag `advance_rate_unconfirmed`, and May shows `−9091`. Settlement entry of April (first case): Dr 34582 `10909` … ; of May: Dr 4455 `10909` / Cr 34582 `10909`
  - **old invoice:** open item `60000` from before the start, paid in April; with `ledger_opening_vat` `10000` → April collected `10000`; without it → `10000` at the default rate, flag `opening_vat_unconfirmed`
  - **withheld, declared at its date:** the décompte invoice of Task 4 (TTC `1200000`, VAT `200000`), invoice dated March; in March the return shows **nothing** for it. In April the buyer pays `870000` (cleared 10 April) and the withholding of `150000` is recorded on 10 April → April: line "TVA retenue à la source" `150000` (also "already paid" `150000`) + cash share `870000 × 50000 / 1050000` = `41429` + penalty `10000 × 50000 / 1050000` = `476` (set-off counts as paid, `penalty_vat_due` on); April total `191905`. The `100000` advance allocated to it adds `4762`; the retenue de garantie paid later adds the rest, `3333`; **total over the invoice's life = `200000` exactly**. With `penalty_vat_due` off → no `476` in April (April total `191429`); the last payment takes the rest, so the retenue de garantie adds `3809` and the life total is still `200000`
  - **non-deductible** bill line and no-supplier expense of Task 5 → absent from deductible and from the relevé
  - **prorata** `8000` (80 %): deductible `12000` → deducted `9600`, `2400` to `vat_lost_charge`
  - **cash ceiling** (defaults 5 000 DH a day, 50 000 DH a month per supplier): a bill of `600000` (VAT `100000`) paid in cash in one day → mode `excess`: `100000` centimes are above the ceiling, lost VAT `16667`, deducted `83333`, the line is listed; mode `all` → deducted `0`; mode `off` → `100000`. Eleven cash payments of `480000` to one supplier in a month (`5280000`) → the `280000` above the monthly ceiling loses its VAT share. The same bill paid by transfer → fully deducted
  - equipment VAT shows on the 34551 line; **relevé** rows carry the 13 fields of D7 (order number, invoice number, description, HT, VAT, TTC, IF, ICE, supplier name, rate, payment mode code, payment date, invoice date); a bill whose supplier has no ICE → not in the relevé, listed apart "ICE manquant"; an item paid 13 months ago → flag `over_12_months`
  - **payment date rules:** a bill paid by a cheque written 28 March and debited by the bank 3 April → deducted in April (`instrument_vat_date = cleared`); with `recorded` → March. A cash expense dated 15 March → March
  - **exemption kinds:** 0 % sales of `30000` tagged art. 92 and `20000` tagged art. 91 → two lines; an untagged 0 % line follows `default_exemption_kind`; art. 91 sales with prorata 100 % → warning flag
  - catch-up: April declared; an allocation later attached to a payment cleared in April → shows in May; a cheque counted in April that bounces in May → May shows `−2500`
  - **credit carried and used:** March collected `10000`, deductible `25000` → entry Dr 4455 `10000`, Dr 3456 `15000`, Cr 34552 `25000`; April collected `40000`, deductible `5000` → Dr 4455 `40000`, Cr 34552 `5000`, Cr 3456 `15000`, Cr 4456 `20000`; 3456 back to `0`
  - declaring April before March → `invalid_transition`; declared month cannot be unlocked (`document_linked`); first declarable period = the one containing `books_start`
  - **checks survive a declaration:** declare March, type an opening entry on 4455 / 3455 / 3456, then lock March → `ledger_checks()` all `0` and the lock works
  - **settings frozen:** after March is declared, changing `penalty_vat_due` or `cash_deduction_mode` → `document_linked`; `fiscal_start_month` aside, non-VAT settings still change
  - **relevé and the books:** a paid bill without the supplier's invoice number → not deducted, listed "n° de facture manquant", and the settlement entry moves its VAT `20000` from 34552 to `vat_lost_charge`; a cash expense with a supplier (ICE + IF) and no receipt number → deducted, shown with Mosaid's number in yellow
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

**Interfaces — produces:** the 17 read ops and 21 write ops of D9, each one `app.*` call with literal SQL and `$n` params; write ops `stepUp: true` with `clientEventId`; guards declared as in D8.

- [ ] **Step 1: Write failing tests:** each op once as finance (ok) and as office (403); write ops without a fresh PIN → step-up refused; replay of a write op with the same `clientEventId` → same result, with other content → `invalid_event`; `ledger.period_lock` replay returns the same count; `ledger.activate_check` writes nothing; read ops work for a read-only company; `invoices.post` into a locked month → 409 `period_locked`; shop phone and AI connector → refused on all 38.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `api` and `contract` suites + `tsc` → PASS.
- [ ] **Step 5:** Commit `feat(api): ledger ops`.

**REVIEW STOP (Block F): tax figures + leak check.** Sonnet security read, then Fable verdict.

### Task 15: Web screens (8)

**Files:** `web/src/apps/comptabilite/` (new `ledger.ts` / `ledger.*.tsx`), `web/src/apps/comptabilite/screens.ts`, `web/src/apps/registry.ts` (stub ids become real: `plan-comptable`, `journaux`, `pieces`, `grand-livre`, `balance-generale`, `bilan`, `compte-resultat`, `verrouillage`), `web/src/i18n/fr/compta.json`.

- [ ] **Step 1:** `plan-comptable` (tree list, add sub-account dialog) and `journaux` (list).
- [ ] **Step 2:** `pieces` (list with journal / date filters, read form with lines and a link to the source document, "Nouvelle pièce" manual form that refuses to save unless debit = credit and asks the partner on partner accounts, "Extourner" on manual entries).
- [ ] **Step 3:** `balance-generale`, `grand-livre` (click an account in the balance → its lines), `bilan`, `compte-resultat` (read only, date pickers, export CSV in MAD).
- [ ] **Step 4:** `verrouillage`: months with Lock / Unlock, year close with its checklist, the checks list (green / red with the difference, information rows in grey), the activation wizard (books start → recover VAT yes / no → stock mode → VAT regime and period → **one account per expense category, with the "VAT not deductible" tick** → dry run → result → go live), the key rule choices, pause / resume for the owner. VAT return and relevé tabs on `rapport-taxes` (flags in red, export CSV). The small fields of D9 on the bill, credit note, invoice line, payment and invoice forms.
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
- [ ] **Step 3:** From `db/`, `api/`, `contract/`, `web/`: `npx vitest run` and `npx tsc --noEmit`; paste the counts as printed. Run `npm run test:shadow` in both modes.
- [ ] **Step 4 (Postgres 16, Docker):** full suite from an empty database, `0001`–`0242`, including the balance-guard tests of Task 1. Run the concurrent tests of Tasks 8 and 10 and add: two postings on one company at once (no deadlock, both entries balanced); two manual entries with one event id. Record the output in the README.
- [ ] **Step 5:** Propose to the lead: switch the default to "ledger on" for newly created companies (Question 13). Commit `docs(db): general ledger`.

**Final: Fable verdict on the whole branch before merge. Go-live on the pilot = a separate step, with Ali's yes and the accountant's signature.**

---

## [Verify] register (nothing below is confirmed; each has one home)

Article numbers come from the accounting QA and from the accountant's unsigned reply; they are pointers, not facts. What we could check on 2026-11-20 against published sources is said in the row; the official CGI and CGNC texts were not opened.

| Point | Home in the code | Who confirms |
|---|---|---|
| The chart itself (codes, names, levels, groups) | `db/data/cgnc.csv` | accountant |
| Every default of the posting table D4 | seed of `ledger_account_rules` | accountant |
| Stock booked monthly by default, per movement as an option (accountant's answer 1) | `ledger_settings.stock_posting`, `_ledger_post_stock_month`, `_ledger_from_stock_movement` | accountant (written yes) |
| Books start: opening = last filed balance sheet; years before it untouched (loi 9-88 art. 1–2, 11, unverified) | `ledger_activate`, `books_start` | accountant |
| Basis `ttc` only for a company outside VAT | `ledger_activate` (`basis_conflict`) | accountant |
| Credit notes: return = mirror; discount = 7119 / 7129, 6119 / 6129 (answer 9; the four accounts exist in the published list) | `ledger_document_options`, builders of Tasks 4, 5 | accountant |
| Opening pivot account `8900`, must be 0 (answer 12). **Not in the published class 8 (8100–8800)**: seeded as a technical account | rule `opening_balance`, check `opening_account` | accountant — back to him |
| Cash count differences parked on 3497 / 4497 (answer 11). His final accounts (6586 / 7586) do not match the published list (7586 = dons reçus; 6588 / 7588 = "exercices antérieurs") | rules `cash_shortage`, `cash_surplus` | accountant — back to him |
| Cheques we write on a waiting account `51419` until the bank debits them (answer 13); cheques received through 51111 / 51112 | rule `cheques_issued` | accountant |
| Holdbacks: 3423 for the amount held VAT included, VAT due at release; 6581; VAT on the penalty due at the net payment (answer 16) | rules `customer_holdbacks`, `contract_penalties`; `penalty_vat_due`; `ledger_vat_return` | accountant |
| VAT withheld at source declared at the withholding date, on 34581 (answer 17). Scope and rates NOT coded. A published guide (Upsilon, art. 117) reads: IV = equipment and works, 100 % only without a tax-compliance certificate, State and public buyers excluded; V-a = public buyers, 75 %, listed services; V-b = private payers on services by individuals; V-c = large payers, from 1 July 2026 — not the same as the accountant's summary | `ledger_vat_withholdings`, rule `vat_withheld` | accountant — back to him |
| VAT regime default encaissement (CGI art. 95); monthly from 1 000 000 DH (art. 108, unverified) | `ledger_settings` | accountant |
| VAT on advances at receipt, at the rate of the operation; advance shown on 4421 at each month end; VAT through a regularisation account (answer 8) | `ledger_document_options`, `advance_vat_rate_bp`, rule `vat_on_advances`, month lock | accountant |
| VAT date of cheques and LCN = bank payment day, both sides; tolerance at hand-over in the same month (answers 5, 13) | `instrument_vat_date` | accountant |
| All deductible VAT at the real payment, expenses included (answer 5; art. 101-3°, unverified); in Mosaid an expense is paid on its date; 12-month limit | `ledger_vat_return` | accountant |
| Non-deductible VAT, art. 106-I: passenger vehicles and their fuel, travel, receptions, meals, entertainment, gifts (answer 6). His "gifts above 100 MAD" is contradicted by a published guide (no 100 DH tolerance for VAT) | category / line rules, `expense_vat_needs_supplier` | accountant — back to him |
| Cash ceiling 5 000 DH TTC a day and 50 000 a month per supplier (answer 6; both figures confirmed by a published guide on art. 106-II). What is lost — the part above the ceiling or all of it — differs between sources | `cash_deduction_*` settings | accountant — back to him |
| Prorata (art. 104) and exemption kinds: art. 92 with deduction, art. 94 suspension, art. 91 without deduction, out of scope (answer 7) | `vat_prorata_bp`, `default_exemption_kind`, `ledger_document_options` | accountant |
| VAT on fixed assets: separate line, 5-year regularisation (art. 102, unverified) | rule `vat_deductible_assets`; regularisation not built | accountant |
| VAT to pay back on destroyed or missing goods (art. 104, unverified) | not encoded; checklist note next to the 61961 / 391x provision | accountant |
| Relevé des déductions: Simpl-TVA fields (he says 8, lists 12), payment mode codes 1 to 7, XML layout — no official file spec found | `ledger_vat_deductions` | accountant / DGI — back to him |
| VAT rates by date (LF 2024 reform steps) | not encoded: the return uses the rates on the documents | accountant |
| Year result to 1191 / 1199 at close; numbered à-nouveaux entry in journal AN each year (answer 15), written as a zeroing entry + an opening entry, without 8901 / 8902 | `close_fiscal_year_once` | accountant — back to him |
| Accrual "received, not billed" on 4417 at close, without VAT | `close_fiscal_year_once` | accountant |
| Legal numbering given at month lock; after an unlock, numbers may not follow dates | `lock_period_once` | accountant |
| Late supplier papers booked on the first open day, also across a year | `_ledger_post` (`slide`, `crossed_year`) | accountant |
| Bilan / CPC layout | `cgnc_report_lines` | accountant |
| Legal books (livre-journal, livre d'inventaire, cotés et paraphés) and 10-year keeping (loi 9-88 art. 8, 22, unverified) | journal listing built; livre d'inventaire not built; nothing is ever deleted | accountant |
| Yearly physical stock count still required | checklist information row | accountant |
| Destroyed goods: deductible, and VAT not paid back, only with an official report (PV d'huissier) (answer 3) | not encoded; checklist note | accountant |
| Entries can never be changed or deleted, only reversed (his extra ask, loi 9-88) | already the rule since revision 1 (`immutable_row`, reversal entries) | accountant |

### Ledger L2 [Verify] additions (unsigned 22 November 2026 reference)

| Point | Home in the code | Who confirms |
|---|---|---|
| CAI-01, cash count differences through 3497 / 4497. At fiscal year close, a remaining shortage goes to 6589 (Autres charges non courantes, marked non-deductible for IS) and a surplus to 7589 (Autres produits non courants, taxable). Both are outside VAT. | `0319_ledger_cash_differences.sql`, `ledger_accounts.is_non_deductible` | accountant |
| Supplier discounts outside an invoice on expense accounts 613x / 614x use 6149. The current seed reads “Rabais, remises et ristournes obtenus sur autres charges externes”. Confirm that wording and the mapping against the signed chart. | CGNC seed and ACH-03 | accountant |
| 34551 is recoverable VAT on assets and 34552 is recoverable VAT on expenses. The lead approved provisional 34553 (“État – RAS de TVA subie (art. 117)”) as a chart option for explicit setup. Confirm its code, wording and use with the accountant before relying on it. Migration 0325 defaults new Article 117 receivables to provisional 34553 [Verify]. Historical 34581 and explicit company rules remain readable. Account 34582 records VAT on advances. A company’s existing custom 34553 retains its original definition. | CGNC seed, VTE-05 and historic rule `vat_withheld` | accountant |
| [Verify] A backdated Article 117 payment uses the ARF in force on `paid_on`. Each change to an existing certificate requires a recorded renewal or correction. Only a documented renewal carries the displaced certificate forward as evidence for earlier payment dates. Confirm the required evidence and the six-calendar-month expiry boundary (90 days when issued from 2027, `1611_tax_certificate_90_days.sql`). | `0330_arf_change_reason.sql`, `app.supplier_tax_certificate` | accountant |

## QA answers

*History of revisions 2 and 3. Where the accountant later decided otherwise (advances and 4421, exemption kind per line, yearly à-nouveaux, date of the withheld VAT, opening account, cash-difference accounts), the section "Accountant's answers (revision 4)" and the design sections above are the current text.*

Two reviews: accounting (3 blockers, 9 majors, 16 minors) and technical (0 blockers, 10 majors, 14 minors). **Every blocker and major is fixed in the text above**, four of them in a different way than proposed:

| QA point | What was done instead, and why |
|---|---|
| Acc. B2(a): post advances to 4421 and reclass at allocation *(superseded in rev 4: month-end move to 4421)* | **Tax side fixed in full** (the VAT sheet taxes unallocated cleared receipts, D7, Task 13). The ledger keeps advances on 3421. Reason: a reclass at allocation would make every allocation and release post entries; today they post nothing because they only match lines (0033: "paid amounts are never stored on documents"), and the receivables check relies on it. The move to 4421 at closing is now a possible manual entry (D5). |
| Acc. M5(b): a late bill must never slide into a later fiscal year | Kept the slide, flagged `crossed_year` and listed. Reason: once the year is closed the entry cannot go into it, and refusing would leave a real supplier debt out of the books. The distortion QA feared is removed for goods by the automatic 4417 accrual and its mirror (the charge lands in the right year); for a late service bill the accountant sees it on the list. |
| Acc. M9: exemption kind on each 0 % rate or invoice line *(superseded in rev 4: per posted line)* | One company setting `exempt_sales_kind` in v1. Reason: `vat_rates` allows one 0 % row per company and posted invoice lines are immutable; a per-line kind means changing the invoice-writing functions of another lane. Listed in "Not in this plan". The prorata itself is a typed setting, so the return is right for a company with one kind of exempt sale. |
| Tech. M2(a): store the frozen nature in `items.ledger_nature` | Stored in the ledger's own table `ledger_item_natures`. Same effect (frozen at first movement, changed only through the reclass function), and no existing table or grant is touched. |

Minors applied: main at 0223 / 0224 elsewhere; health pin in every migration task; missing shared lists (web permissions copy, finance template pin, `READ_OPS`, error lists); finance gaining `stock_value.view` raised as a question; reads never lock; `security_invoker` view; definer triggers and their order; supplier openings inserted confirmed; expense cancel day; revaluation `6000`; Task 1 uses its own accounts and a lock helper, `backdated` noted; `p_recovers_vat`; table and test counts; `seed.ts`; `NOT_AUDITED`; effort raised; Task 3 is a REVIEW STOP; per-rate rounding defined; pause / resume as the emergency exit; years created at activation and close. Accounting: 6588 / 7588 marked placeholders; 3497 / 4497 by sign; bought "finished" items flagged; result allocation and income tax in the close checklist; livre-journal listing; stock-count and wages information rows; VAT date of cheques, destroyed goods, 12-month flag, monthly threshold warning, relock numbering in the register; neutral label in the Task 5 test.

Minors not applied (listed, with reason):
- *(superseded in rev 4: now built)* Acc. minor 4, a numbered à-nouveaux entry each year: kept computed openings (no risk of counting a balance twice). It is Question 10; if the accountant wants it for his software, it is one generated entry at year close.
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

## Revision 5 (QA of revision 4: ready with notes; no blocker)

- **Notes that touch Tasks 1–3 (T1–T11), already given to the builder and now in the text:** five more `origin` values and who may write into a locked month (Task 1, D1, D5); free-text `reason`; `technical` column; technical accounts never renamed, held in a global seed table, tested as absent from the official list; keys `customer_advances` / `supplier_advances`; `cheques_issued` as a control key except when it is the bank account, with its check row (Task 6); the rule for switching the stock mode; the nature reclass posts in both modes; the grep test looks for quoted 4–6-digit strings; rule defaults in a global seed table (21 tables).
- **Later majors fixed:** M1 an unlock reverses the month-end entries and a relock rewrites them; M2 as-of balances leave out the year-end zeroing entry; M3 stock target before the first lock; M4 the pure stock builder ignores the mode (carry-in); M5 exemption kind on posted lines only; M6 relevé rules for expenses, and VAT refused by the relevé leaves 3455x; M7 penalty off: the last payment takes the rest, life total `200000`; M8 only the net credit of a customer moves to 4421; M9 VAT settings frozen after a declaration; M10 the shadow run runs in both stock modes.
- **Minors applied:** openings of the month in journal AN; 8900 blocks every year close; the AN number wording; credit notes posted in one call keep `return`; layout notes for 8900 and 51419; Block G wording; superseded rows marked; the entry count in monthly mode. Two more points sent back to the accountant (13, 14).

## Accountant's answers (revision 4)

Source: `docs/research/2026-11-20-expert-comptable-reponses.md`. It is an expert's advice, **not signed**; he asks to see the chart and the posting table again before his written yes. "Checked" below means checked on 2026-11-20 against the published PCGE list or a published tax guide, not against the official text.

| His n° (our Q) | His answer | What the plan does now |
|---|---|---|
| 1 (Q1) stock | Periodic recommended, or an option | **Adopted.** `stock_posting` = `monthly` by default, `per_move` as the option (D3, Tasks 7, 10) |
| 2 (Q2) chart | OK; sub-accounts at 6 or 8 digits; partners in a sub-ledger; VAT withholding accounts | **Adopted** (already so: codes up to 10 digits, partner on the line). `34581` added as a technical account |
| 3 (Q9) scrap | OK, with an official report for tax | **Adopted** (already so); PV note in the checklist; PV field not built |
| 4 (Q3) regime | Encaissement, monthly or quarterly, per company | **Adopted** (already settings) |
| 5 (Q4) deduction date | Everything at the real payment; cheque / LCN at the bank debit | **Adopted.** Bills by cleared payments; `instrument_vat_date`; expenses are paid on their date by construction |
| 6 (Q17) non-deductible | ICE + IF + payment reference required; cash ceiling 5 000 / 50 000; art. 106-I list | **Adopted as settings**: ceiling on by default with his figures (checked), mode `excess` (his wording; sources differ → back to him); art. 106-I as ticks per category, not coded |
| 7 (Q18) exempt sales | At least 3 codes: art. 92, art. 94, art. 91 / out of scope | **Adopted**, per invoice line, through the ledger's own table (reverses the rev 3 "one company setting") |
| 8 (Q19) advances | VAT at receipt, at the operation's rate; advance on 4421; VAT through a regularisation account | **Adopted with one change**: rate per payment; VAT through `34582` at declaration; on 4421 **at each month end** rather than at receipt (reason below) |
| 9 (Q5) credit notes | Return = same account; discount = 7119 / 7129, 6119 / 6129; a reason selector | **Adopted** (accounts checked) |
| 10 (Q6) default accounts | Do not pour everything into 6125; category → account; 7111 or 7124 for sales | **Adopted**: mapping in the wizard, default 61251, unmapped expenses listed |
| 11 (Q6) cash differences | 6585 / 7585 or 6586 / 7586; park on 3497 / 4497 first | **Parking adopted** (3497 / 4497). Final accounts **not adopted**: they do not match the published list → back to him |
| 12 (Q7) opening account | Not 3497; pivot 8900 / 8901 that must be 0, with an alert | **Adopted as a technical account** `8900` + red check + block at first year close. Not presented as an official CGNC account → back to him |
| 13 (Q8) cheques | Received: 51111 → 51112 → 5141; written: waiting sub-account | **Adopted** (received: already so; written: `51419` by default, 5141 as the option) |
| 14 (Q15) books start | OK, first day of the year, from the certified closing balance | **Adopted** (already so) |
| 15 (Q10) à-nouveaux | Mandatory numbered entry in an opening journal | **Adopted** (reverses rev 3): generated at year close, numbered, journal AN; no 8901 / 8902 pivot → back to him for the form |
| 16 (Q11) holdbacks | RG on 3423 TTC, VAT at release; penalty on 6581, **its VAT is due** | **Adopted**: `penalty_vat_due` on by default |
| 17 (Q11) VAT withheld | Declared at the payment date, on 34581, against the certificate | **Adopted**: recorded as its own dated fact; nothing at the invoice date (reverses rev 3) |
| Extra: immutability | No change, no delete, reversal only | Already the rule |
| Extra: Simpl-TVA fields | Fields of the DGI file on every purchase | **Adopted for the relevé and a CSV**; the XML file is not built (no official spec found) → back to him |
| Extra: VAT withheld between private companies | Also applies outside public contracts | **Covered without coding the scope**: a withholding can be recorded on any customer invoice. The other side — Mosaid's company withholding from **its** suppliers — is not built → back to him |

**Not adopted as written, and why:**
- **Advance on 4421 at the moment of receipt.** Today an allocation only matches lines and posts nothing; booking each advance on 4421 at receipt would make every allocation and release post an entry and break the receivables check (rev 2 decision). The month-end move gives him 4421 on every balance, bilan and locked month. If he needs it day by day, it is a larger change in the payments lane.
- **8901 / 8902 as CGNC accounts.** The published class 8 has only 8100, 8300, 8400, 8500, 8600, 8800 (result accounts). We use one technical account, `8900`, clearly flagged, and no pivot for the yearly à-nouveaux.
- **6585 / 7585 / 6586 / 7586 for cash differences.** In the published list 6585 is "créances devenues irrécouvrables" and 7586 "dons, libéralités et lots reçus"; 6588 / 7588 exist, as "… des exercices antérieurs". His own practical advice (3497 / 4497 first) is what is built.
- **Rates and scope of the VAT withholding.** Not coded at all: his summary (75 % or 100 % by the State on equipment, works and services; private companies on any service provider) does not match the published guide we read. Mosaid stores the amount on the certificate.
- **"Gifts above 100 MAD" and the exact effect of the cash ceiling.** Kept as settings / ticks; the default follows him; the doubt is on the list below.

## Back to the accountant (14 points, French-ready)

1. **Compte 8900 / 8901.** La liste CGNC publiée s'arrête en classe 8 aux comptes de résultat (8100 à 8800) ; nous n'y trouvons ni 8900 ni 8901 / 8902. Nous avons créé un compte technique `8900 Bilan d'ouverture`, hors liasse, qui doit être soldé à 0,00 (alerte sinon, clôture du premier exercice bloquée). Est-ce acceptable ainsi, ou préférez-vous un autre numéro ?
2. **Écriture d'à-nouveaux.** À la clôture, Mosaid passe une écriture qui solde tous les comptes de bilan au dernier jour, puis une écriture d'ouverture numérotée au journal AN le premier jour de l'exercice suivant (détail par tiers), sans compte pivot 8901 / 8902. Cette forme vous convient-elle pour le contrôle et pour l'export Simpl-IS ?
3. **Écarts de caisse.** Vous citez 6585 / 7585 ou 6586 / 7586. Dans notre liste, 6585 = créances devenues irrécouvrables, 7586 = dons, libéralités et lots reçus, et 6588 / 7588 = autres charges / produits non courants des exercices antérieurs. Nous passons l'écart en 3497 / 4497 comme vous le conseillez ; quels comptes définitifs faut-il proposer ensuite ?
4. **Plafond espèces (art. 106-II).** 5 000 DH TTC par jour et 50 000 DH par mois et par fournisseur sont paramétrés. Au-delà, la TVA perdue est-elle seulement celle de la fraction excédentaire (votre réponse, notre réglage par défaut) ou la totalité de la TVA des paiements concernés (lecture d'autres sources) ? Les dépenses en espèces sans fournisseur identifié sont déjà non déductibles.
5. **Cadeaux (art. 106-I).** Vous indiquez un seuil de 100 MAD TTC par cadeau ; une source publiée dit que ce seuil vaut pour l'IS et non pour la TVA. Lequel retenir ? Merci de valider aussi la liste des catégories à cocher « TVA non déductible ».
6. **RAS de TVA — champ.** D'après un guide publié sur l'art. 117 : IV = biens d'équipement et travaux, 100 % seulement sans attestation de régularité fiscale, l'État et les organismes soumis aux marchés publics étant exclus ; V-a = État et organismes publics, 75 %, prestations de services listées ; V-b = clients privés sur des prestations rendues par des personnes physiques ; V-c = grandes entreprises, à partir du 1er juillet 2026. Sur un marché de **travaux**, la ligne « retenue à la source » d'un décompte est-elle bien une RAS de TVA ? Mosaid n'applique aucun taux : il enregistre le montant, la date et la référence de l'attestation.
7. **RAS de TVA — côté payeur.** La société pilote doit-elle elle-même retenir la TVA de ses fournisseurs (art. 117-IV, fournisseur sans attestation) ? Ce n'est pas prévu dans cette version.
8. **Relevé des déductions Simpl-TVA.** Vous annoncez 8 champs et en listez 12 ; nous avons repris les 12 et ajouté le nom du fournisseur. Pouvez-vous nous transmettre le cahier des charges (ou un fichier XML d'exemple) et la table des modes de paiement 1 à 7 ? En attendant, export CSV.
9. **Avances clients.** La TVA est déclarée à l'encaissement, au taux saisi sur le paiement, par un compte de régularisation `34582`, et annulée lors de l'imputation sur la facture. L'avance figure en 4421 à chaque fin de mois (virement automatique 3421 → 4421, extourné le lendemain) et non le jour même. Est-ce suffisant ?
10. **Stock.** Par défaut, une écriture de variation par mois, à la clôture du mois (31xx contre 6114 / 6124x / 7132x), calculée sur le stock valorisé au CMUP ; l'inventaire permanent reste une option par dossier. D'accord ?
11. **Dépenses et date de déduction.** Dans Mosaid, une dépense est toujours payée le jour même (caisse ou banque) ; une facture non payée est une facture fournisseur. La TVA d'une dépense est donc déduite à sa date. Chèques et LCN : à la date de débit en banque ; la tolérance « remise dans le même mois » est une option désactivée. D'accord ?
12. **Pénalités et retenue de garantie.** TVA de la part compensée par la pénalité : déclarée le jour du premier règlement du décompte. Retenue de garantie : 3423 pour le montant TTC retenu, TVA déclarée à l'encaissement de la retenue. Pour une destruction de marchandises, souhaitez-vous que Mosaid enregistre la référence du PV ?
13. **Remises fournisseurs hors achats de marchandises / matières.** Une remise obtenue sur un loyer (6131), un transport (6142) ou une immobilisation : 6129 par défaut, le compte d'origine, ou 6139 / 6149 ?
14. **Compte par défaut des dépenses.** Vous proposez 61251, qui est « achats de fournitures non stockables (eau, électricité) » dans notre liste : une dépense dont la catégorie n'est pas encore rattachée y apparaîtra comme de l'eau / électricité. Confirmez-vous, ou préférez-vous bloquer la validation tant que la catégorie n'a pas de compte ?

## Self-review

- **Coverage of the brief.** 1 Data model → D1, D5, Tasks 1–3, 10, 11. 2 Posting map → D3, D4, Tasks 4–7 (every event of the context brief has a row; allocations, rejections, drafts, transfers and scraps are listed as "nothing", on purpose). 3 Trigger + back-fill → D2, D6, Tasks 8, 9. 4 Known holes → bank-paid expenses fixed (Task 5); scrap decided (D3); expense / cash ops (Task 16); holdbacks posted (Task 4); cost-basis switch listed as a prerequisite outside the plan. 5 Reports, ops, permissions, web → D7–D9, Tasks 12–15. 6 Migration numbers → table above. 7 Blocks, review stops, effort → "Blocks". 8 Questions → below.
- **Each Review Focus line has its test** in the task named beside it.
- **Cost:** none. No new package, service or API call. No monthly cost.
- **Suggested review stops:** after Task 3, 5, 7, 9, 11, 14, 16, then the final verdict. Money stops = Sonnet security read + Fable verdict; builder and checker are different agents.
- **Risks:**
  1. **A ledger bug now blocks business.** When live, an invoice cannot post if its entry cannot be written. Guards: every rule key always has a default; template accounts stay postable; years are created ahead; the only expected refusal is a locked month, and it now answers a clean 409. The shadow run plays every existing test with the ledger on. Emergency exit: owner pause / resume (D2).
  2. **Two stock modes to build and test.** Monthly is the default the accountant asked for; per movement stays as the option. In monthly mode the stock in the books is right at each locked month end, not day by day, and job cost is not on the stock lines.
  3. **The VAT sheet is the largest piece** (regime, advances at their rate, old invoices, withholding at its date, penalties, non-deductible, cash ceiling, prorata, exemption kinds, credit carry, relevé). Its rules are settings; the defaults now follow the accountant's unsigned answers, and 14 points are back with him. Until he signs, it is a working sheet, not a declaration. If time is short, declare / settlement can ship after the view.
  4. **Carry-in at books start is new code used once per company.** It decides the opening of 3421 / 4411 / stock / cash. Guard: the checks compare those balances to the sub-ledgers to the centime before go-live, and the dry run shows them first.
  5. **Triggers are less visible than calls.** Mitigated by the README trigger table and by `ledger_source_events` + check `events_posted`. A branch that adds a new money table after this plan must add its builder; the check only knows the eight source tables.
  6. **Bank account is one account in v1.** All transfers and cleared cheques hit the default bank account. A company with several banks moves amounts between sub-accounts by hand until the bank plan.
  7. **Holdbacks and the aging screens.** The books now clear penalties and withholdings out of 3421 (advance refunds post nothing: they stay on 3421 as payments), but the aging still shows those amounts as owed on the invoice (existing behaviour). The livre des tiers is right; the aging needs its own small fix (not here).
  8. **Labour in finished goods without payroll.** Output credits 71321 for materials + labour while wages are not a charge until payroll or a manual entry. The CPC is too rosy by the labour amount until then; shown in the close checklist.
  9. **Sliding dates.** A late bill is booked in another month than its paper date. The cash book and the cash account agree in balance, not always day by day.
  10. **Numbers come late.** An entry has no legal number until its month is locked. If the accountant needs one at once, the alternative is commit-time numbering; not built.
  11. **Chart seed accuracy.** About 835 rows typed from the official text. The CSV test and the accountant's signature are the guard.
  12. **Speed.** Activation, month lock and reports must fit the API's 15 seconds. Measured in Task 9; activation falls back to the CLI if not.
  13. **The accountant's reply is advice, not law.** Several of its account numbers and tax details did not match what we could read. Where in doubt the plan uses a setting or a technical account and asks again; a wrong default is a settings change, not a rebuild.
  14. **PG 16 not yet proven** for the statement trigger and the sub-transaction rollback (PGlite only so far). Task 17 Step 4; a deferred trigger is the fallback.
- **Not in this plan:** see the header.

## Questions only the accountant / Ali can answer

Each has a default so building is not blocked. A = accountant, Ali = Ali. **Answered** = the accountant's unsigned reply of 2026-11-20 (his question number in brackets); what is still open with him is in "Back to the accountant".

1. **(A) Stock in the books at every movement, or once a month / a year?** **Answered [1]: periodic recommended, or switchable.** Built: monthly by default, per movement as an option.
2. **(A) Is the chart file right**, classes 1–8 at 4 and 5 digits? **Answered [2]: OK**, sub-accounts at 6 or 8 digits, partners in a sub-ledger. He still has to sign the file itself.
3. **(A) VAT regime of the pilot:** **Answered [4]: encaissement; monthly from 1 000 000 DH or on option, else quarterly; a setting per company.**
4. **(A) When is purchase VAT deductible?** **Answered [5]: always at the real payment, expenses included; cheque / LCN at the bank debit.** Built so.
5. **(A) Credit notes:** **Answered [9]: same account for returns and cancellations; 7119 / 7129 and 6119 / 6129 for discounts; a reason selector.** Built so.
6. **(A) Default accounts:** **Answered [10, 11]: map each expense category to its account; sales 7111 or 7124; cash differences parked on 3497 / 4497.** Built so. Final accounts for cash differences: back to him (point 3).
7. **(A) Opening balances:** **Answered [12]: not 3497; a pivot account that must be 0.** Built with technical account 8900. Its number: back to him (point 1).
8. **(A) Cheques we write:** **Answered [13]: a waiting sub-account until the bank debits them (crediting the bank at once is tolerated).** Built: 51419 by default.
9. **(A + Ali) Scrap:** **Answered [3]: OK — stays in stock with a provision until destroyed under an official report.** Ali: fine as is, or do you want scrap to be a loss the same day (separate stock plan)? Default: as is.
10. **(A) Year end:** **Answered [15]: a numbered à-nouveaux entry is mandatory.** Built. Its exact form: back to him (point 2).
11. **(A) Marché holdbacks:** **Answered [16, 17]: retenue de garantie on 3423; penalty on 6581 and its VAT is due; VAT withheld declared at the payment date on 34581.** Built so. Scope of the withholding: back to him (points 6, 7).
12. **(Ali) Who is the accountant, and does he get his own login** on the Finance role (default: yes)? Nothing goes live before he signs the [Verify] register.
13. **(Ali) New companies:** ledger on from day one once this plan is merged (default: yes, books start = creation month); existing companies switch on themselves.
14. **(Ali) OK to copy the pilot database to your PC for the dry run** of Task 9 (no change on the live server)? Default: wait for your yes.
15. **(A) Books start date of the pilot:** **Answered [14]: first day of the fiscal year, from the certified closing balance of the year before.** Built so.
16. **(Ali) Finance role will also see stock value** (it comes with the ledger). OK? Default: yes.
17. **(A) VAT that cannot be deducted:** **Answered [6]: ICE + IF + payment reference required; cash ceiling 5 000 DH a day / 50 000 a month per supplier; art. 106-I list.** Built as settings. Two doubts back to him (points 4, 5).
18. **(A) Prorata and exempt sales:** **Answered [7]: at least three exemption codes (art. 92, art. 94, art. 91 / out of scope); 100 % prorata is fine for the pilot if it has no art. 91 sales.** Built so.
19. **(A) Advances:** **Answered [8]: VAT at receipt, at the rate of the operation; advance on 4421.** Built: rate per payment; 4421 at each month end. Back to him (point 9).
20. **(Ali) Send the "Back to the accountant" list** (14 points, in French, above) and ask for his written yes on the chart and the posting table. Default: the lead prepares the message, you send it.

---

## Revision 6 (as built, 2026-11-21)

What the build changed against revision 5, so the plan matches the code on `night-shift/2026-11-20-ledger`:

- **M9 replaced.** The VAT settings (regime, prorata, ...) are not frozen for good once a return exists (Block A verdict N1). They are kept by effective period in `ledger_vat_settings_history` (0241); a change applies from its effective period on and never touches a declared return.
- **Penalty VAT.** `penalty_vat_due` off = the penalty VAT is declared with the last payment (life total 200 000).
- **One file restates `ledger_checks`.** `0313_ledger_checks_union.sql` (originally `0243`) is the only file that restates `app.ledger_checks` (core rows + `_ledger_checks_sales`, `_purchases`, `_treasury`, `_stock`, `_activation`, `_periods`, `_vat`). Each task ships its own area function; the integrator adds one line to `0313`.
- **Migrations used: `0300` to `0313`** (renumbered from `0230`–`0243` at integration on `main`: `0300` core, `0301` chart, `0302` rules, `0303` sales, `0304` purchases, `0305` treasury, `0306` stock, `0307` activation, `0308` periods, `0309` manual entries, `0310` reports, `0311` VAT, `0312` expense / cash events, `0313` checks union).
- **Still open:** Task 9 (the pilot dry run, waits for Ali and the accountant), Task 15 (web screens), Task 17.
