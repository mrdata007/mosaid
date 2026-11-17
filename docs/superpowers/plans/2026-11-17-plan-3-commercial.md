# Plan 3 — Commercial documents (review to-do, buying, sales & invoicing, payments) — Implementation Plan

## For Ali — 5 lines

1. **This is the paper trail.** Buying (orders, goods in, supplier invoices read from a photo), selling (quote from the cost estimate + your margin, order, delivery note, invoice, credit note) and money (cash, cheque, transfer, LCN; who owes us / who we owe by age; cash box; expenses by photo; a monthly VAT sheet).
2. **Invoices are safe.** Numbers never skip and never go back in date. A posted invoice can never be changed, only corrected by a credit note. The first invoice of each customer, and any change to legal details, waits for the Checker.
3. **The reviewers' list is done first:** stock corrections, finished products enter stock when a run is closed, work times are frozen at close, projects can be closed / cancelled / reopened.
4. **The AI only proposes; a person confirms.** Shop phones send photos and drafts and never see prices. 22 new rights for you to tick. Out of the box: *office* = sales + customer payments; *admin* = buying + supplier payments + expenses + VAT sheet.
5. **No new service, no monthly cost, nothing to install.** 14 tasks, database only. Legal points (invoice mentions, ICE format, VAT rules) are marked "to verify": the accountant must confirm them before the pilot. Four questions for you are at the bottom.

---

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the ERP its commercial documents at the database layer: first close the Plan 2 / 2b review to-do list, then buying, sales and invoicing, payments, cash, expenses and the monthly TVA summary — each rule proven by a test with hand-computed numbers, each access behind a permission.

**Architecture:** Same package `db/`, same pattern as Plans 2 and 2b. Fourteen new migrations `0018`–`0031` on top of `0001`–`0017` (applied files are never edited). Documents are plain tables written **only** through `SECURITY DEFINER` functions in schema `app`; a document is a *draft / proposal* until a human posts or confirms it; after that it is immutable and corrected only by a new document (credit note, reversal, cancel function). Stock moves only through the ledger of `0006`; cash only through a new append-only cash ledger. Access is one permission check per function / policy (`app.require_permission`, `app.has_permission`).

**Tech Stack:** unchanged (Node 24, TypeScript strict, PGlite 0.5.x, Vitest). No new dependency. No paid call.

**Spec:** `docs/2026-11-16-ai-erp-morocco-design.md` §0 (field classes, Checker), §5.3 (e-invoicing), §5.8 (payment habits), §6.3, §6.4, §6.5, §6.11, §7.1; `DECISIONS.md` (roles by permission, amounts TTC with the VAT part, pilot on HT basis, margin = sale − sale VAT − cost); `db/README.md` ("Plan 3 to-do", rules and lists for later plans).

**Branch:** `feature/commercial` from `main`.

**Not in this plan:** bank statement import / matching, accountant export (and the redacted audit view that goes with it), payroll, distribution (price lists, credit limits, rounds, rep / driver apps), tenders, e-invoice submission, PDFs, the API, login / PIN re-entry, the AI calls themselves, switching a company's cost basis after stock exists (the revaluation primitive is here; the guided switch is not).

**Before starting:** the Postgres 16 run of `0012`–`0017` is still pending (`STATUS.md`). Recommended before Task 1; mandatory in Task 14.

## Global Constraints

- All Plan 2 / 2b constraints still hold: PG 16 features only, `bigint` centimes, no DELETE grant to `app_user`, errors are codes, `SECURITY DEFINER` sets `search_path` and filters the company itself, every policy keeps `company_id = (SELECT app.current_company_id())` AND-ed with `(SELECT app.has_permission('…'))`, **never a role name in SQL**.
- **Enum values:** PostgreSQL refuses to *use* a new enum value in the transaction that adds it (checked on PGlite: `unsafe use of new value`), and each migration is one transaction. So `0018` only adds values; they are used from `0019` on. New enum *types* can be created and used in one file.
- **Draft → posted.** Numbers are assigned **only at posting**, inside the posting transaction, with `app.next_document_number`. A posting that fails gives the number back. Drafts have no number, so abandoned drafts leave no gap.
- **Posted = immutable for every role, `app_owner` included** (`immutable_row`), except columns named in the task (status changes made by cancel functions; `project_id` on cost lines).
- **Dates:** business dates are `date`. `app.today()` = today in `Africa/Casablanca`. No document dated in the future (`invalid_date`). Tests use fixed past dates and pass `p_as_of`, so they do not depend on the day they run.
- **Amounts on documents:** every sales line stores three amounts, `ht_centimes + vat_centimes = ttc_centimes` (CHECK). Purchases store the TTC total and the VAT amount **as printed on the supplier's paper** (Plan 2b rule). Totals are sums of rounded lines.
- **AI never posts.** A photo gives a proposal row (`proposed` / `needs_check`) linked to its `ai_proposals` row. Stock, cash and balances change only in a `confirm_…` / `post_…` function called by a human holding the right permission. Draft functions never fail on content (stored with `needs_check` and a reason), are idempotent on `client_event_id`, return only an id.
- **`jsonb` parameters** have fixed keys listed in the task; an unknown key or a wrong type → `invalid_event`.
- **Lock order** (avoids deadlocks; to be raced on PG 16): document row → date guard / counter → `item_costs` → `stock_levels` → cash register.
- **No Moroccan legal fact is encoded without a [Verify] tag and a single home.** No VAT rate is seeded. Tests use `2000` bp as a *test value only*. The [Verify] register is at the end; Task 14 copies it to the README as a pilot gate.
- **New error codes:** `project_closed`, `project_not_closable`, `run_closed`, `reversal_not_possible`, `already_reversed`, `no_stock_item`, `batch_required`, `price_required`, `empty_document`, `document_linked`, `invalid_date`, `backdated`, `totals_mismatch`, `duplicate_document`, `duplicate_partner`, `invalid_ice`, `invalid_rate`, `check_required`, `missing_mentions`, `delivery_required`, `over_delivered`, `over_credit`, `over_allocated`, `partner_mismatch`, `invalid_transition`, `insufficient_cash`.
- **Lists to keep up to date in the task that adds the object:** `PERMISSIONS` + `TEMPLATE_ROLES` + `MATRIX` probe, `SENSITIVE_COLUMNS`, `COST_TABLES`, `AUDITED_TABLES` / `NOT_AUDITED`, `ALLOWLIST` in `rls-meta`. Each task ends with the full suite green.
- Never claim a pass without the printed output. Concurrency tests stay skipped on PGlite; say so.

## Review Focus

1. **An invoice number is skipped, reused or out of date order** → rollback gives the number back; cancelled drafts leave no gap; year comes from the invoice date; a date before the last posted one → `backdated`. (Task 10)
2. **A posted document is changed** → UPDATE / DELETE as `app_owner` on posted invoices, receipts, delivery notes, confirmed supplier invoices, payments, cash and stock ledgers → `immutable_row`. (Tasks 2, 7, 8, 9, 10, 11, 12)
3. **A cost is counted twice or lost** → finished goods carry materials + labour once; a produced item delivered on a job adds nothing to that job; receipt + later invoice post one quantity and only the price difference; reversal is an exact mirror or refused. (Tasks 2, 3, 8, 9, 13)
4. **The AI or a shop phone moves stock or money** → after every `propose_…` / `draft_…` call stock levels, cash and balances are unchanged; the drafting role cannot read the row back or confirm it. (Tasks 7, 8, 13)
5. **A price leaks to the wrong role** → matrix probe for each of the 22 new codes; `SENSITIVE_COLUMNS` for margin columns; every new table with a `*_centimes` column has a permission in its SELECT policy. (every task; Tasks 9, 13)
6. **Money is counted twice in "who owes us"** → bounced / cancelled instruments release their allocations; credit notes reduce the invoice once; allocation above the payment or the open amount → `over_allocated`. (Task 12)
7. **Company A sees or touches company B** → one cross-company test per function family (`not_found` / `0` rows); `rls-meta` on every new table. (every task)
8. **An old number moves** → the Plan 2 / 2b suites pass unchanged; allowed test edits are listed per task. (Tasks 1–5, 13)
9. **A legal "fact" slips in** → ICE format, mention list, VAT rounding live in one named place each, all tagged; mention rules carry `verified = false`. (Tasks 6, 10, 13)

## Design decisions

### D1. Stock corrections (review to-do)

- The ledger stays append-only. Two new row kinds: **`revaluation`** (quantity `0`, no location, value = the change) and **`reversal`** (exact mirror of one earlier row: `−qty`, `−value`, same item / location / batch / project, `reverses_id` → the original, at most one per row).
- A mirror that would leave the item with negative value, or zero quantity with a non-zero value, is refused (`reversal_not_possible`); the fix is then an adjustment plus a revaluation. No silent re-pricing.
- The public `app.post_stock_movement` keeps its five manual types. Document-owned types (`production_output`, `delivery`, `customer_return`, `supplier_return`) go only through the internal `app._post_stock_movement`, which `app_user` cannot call — so nobody can fake a delivery with `stock.post`.
- `app._last_purchase_price` ignores reversed receipts.

### D2. What a job costs — the no-double-count rule **[Call]**

| Cost reaches the project through | Movement carries `project_id`? |
|---|---|
| Material used by its production runs (`issue_production` / `return_production`) | yes (as today) |
| Worker time on its runs | (labour, as today) |
| Finished product entering stock (`production_output`) | **never** — it would cancel the materials |
| Delivery of an item the company **makes** (an item that is some product's `stock_item_id`) | **never** — its cost is already on the runs |
| Delivery / customer return of an item the company **buys** | yes |
| Receipt of goods | **never** — stock is not a job cost until used or delivered |
| Supplier-invoice lines without a stock item (transport, subcontracting) and expenses | `other_centimes` (Task 13) |

A made-to-stock product sold on a job: the owner assigns its run to the project (existing `assign_run_to_project`). Finished-goods value = net confirmed materials + frozen labour, **no overhead** (overhead stays an estimate uplift).

### D3. Documents and statuses

| Document | Tables | Statuses | Numbered when | Posts |
|---|---|---|---|---|
| Purchase order | `purchase_orders` + `_lines` | draft → sent → closed / cancelled | sent | nothing |
| Receipt | `receipts` + `receipt_lines` | draft → posted → cancelled | posted | stock in (`receipt`, TTC + VAT part) |
| Supplier invoice / credit note / opening balance | `supplier_invoices` + `_lines` (`kind`) | proposed / needs_check → confirmed / rejected | confirmed | price difference, on-the-spot receipt, `supplier_return` |
| Quote | `quotes` + `quote_lines` | draft → sent → accepted / refused / expired | sent | nothing |
| Sales order | `sales_orders` + `_lines` | open → closed / cancelled | created | nothing |
| Delivery note | `delivery_notes` + `_lines` (no prices) | draft → posted → cancelled | posted | stock out (`delivery`, CMUP) |
| Invoice / credit note / opening balance | `invoices` + `invoice_lines` (`kind`) | draft → posted (or draft → cancelled) | posted | optional delivery; `customer_return` |
| Payment | `payments` + `payment_allocations` | recorded → deposited → cleared / bounced; cancelled | recorded | cash ledger when cash |
| Expense | `expenses` | proposed / needs_check → confirmed / rejected | confirmed | cash ledger when cash |

Opening balances are documents of `kind = 'opening'` (no lines, no VAT, no number, outside the TVA summary), so allocation and aging treat them like any invoice.

### D4. VAT on documents

- **Sales:** a line has a quantity, a unit price, and a rate chosen from the company's own `vat_rates` table (empty until the accountant / Checker fills it). The company setting `prices_include_vat` (default `true`, per "amounts include VAT") is copied onto each document and says what the typed unit price means. One function, `app._line_amounts`, is the only place that splits an amount:
  - price includes VAT: `ttc = round(qty × price)`, `vat = round(ttc × rate / (10000 + rate))`, `ht = ttc − vat`
  - price without VAT: `ht = round(qty × price)`, `vat = round(ht × rate / 10000)`, `ttc = ht + vat`
  - **[Verify with the accountant]** per-line rounding vs rounding on the total per rate.
- **Purchases and expenses:** TTC total + VAT amount as printed (never recomputed); the printed rate is stored only as an optional label for the TVA summary.
- **Quote from the estimate:** `HT = round(cost × 10000 / (10000 − margin_bp))`, so the margin shown later by `project_actuals` (`(sale − VAT − cost) / (sale − VAT)`) is the one the owner asked for.

### D5. Numbering and dates (review to-do)

- Series: `sales_invoice`, `sales_credit_note` (gap-free, dated), plus `quote`, `sales_order`, `delivery_note`, `purchase_order`, `receipt`, `supplier_invoice`, `payment_in`, `payment_out`, `expense` (gap-free, undated).
- The year is the year of the **document date**, never of "now".
- `document_date_guards(company_id, doc_type, last_date)`: posting does one `INSERT … ON CONFLICT DO UPDATE … WHERE excluded.last_date >= last_date RETURNING`; no row back → `backdated`. The row lock is held to commit, so two postings cannot cross. This gives "no backdating into a year already numbered" and numbers in date order. **[Verify]** that date order is what the law asks, and the printed number format (stored as `year` + `number`; printing is the PDF plan).

### D6. Checker gate (§0 field class 3)

- `text_checks` holds one row per *version* of a text subject: `company_legal`, `customer`, `supplier`, `invoice`. Each subject has a revision counter; a change to its legal / text fields bumps it and opens a `waiting` check (the older waiting one becomes `superseded`). Approval is per revision, so an edit after approval needs a new approval.
- **Posting a sales invoice needs:** company legal details approved, the customer's legal details approved, and — when it is the customer's **first** invoice — the invoice's own text (descriptions, rate choices) approved at its current revision. Otherwise `check_required`. Credit notes need the first two.
- Supplier legal changes open a check and show in the waiting list but **block nothing here [Call]** (blocking would stall buying when the Checker is remote; the accountant export will flag them).
- The check stores a snapshot of what was approved. Who requested and who approved are both recorded; self-approval is **not** blocked **[Call]** (a small pilot may have one literate person).
- Machine checks (field class 2) run in every posting function: totals arithmetic, VAT sums, duplicate supplier reference, ICE shape, rate in the company list, required mentions.

### D7. Payments, aging, TVA summary

- A payment has a method (`cash`, `cheque`, `transfer`, `lcn`) and, for cheque / LCN, instrument fields (number, bank, drawer, due date — required for LCN) and a status. Cash and transfer are `cleared` at once; cheque and LCN start `recorded`.
- An invoice's **open amount** = TTC − credit notes that correct it − live allocations (not released, payment not bounced / cancelled). Aging buckets by days past the due date at `p_as_of`: not due, 1–30, 31–60, 61–90, over 90. A separate column shows how much of what is "paid" sits on cheques / LCN **not yet cleared** (question 3).
- **TVA summary = two neutral tables**, no regime encoded: (a) by invoice date, per rate; (b) by payment-cleared date, totals. Which one the company declares, and when purchase VAT is deductible, is **[Verify with the accountant]**.

### D8. Permissions (22 new codes → 44)

| Code | Guards | requires | shop_safe | Task | Templates (besides owner) |
|---|---|---|---|---|---|
| `stock.correct` | `revalue_item`, `reverse_stock_movement` | `stock.post`, `stock_value.view` | | 2 | — |
| `projects.close` | `close_project`, `cancel_project`, `reopen_project` | `projects.manage` | | 5 | — |
| `partners.view` | `customers`, `suppliers` rows | | | 6 | admin, office, checker |
| `partners.edit` | create / update customers, suppliers | `partners.view` | | 6 | admin, office |
| `text.check` | `decide_text_check`, `waiting_checks`, `text_checks` rows | `partners.view` | | 6 | checker |
| `purchases.draft` | `draft_receipt`, `propose_supplier_invoice` | | yes | 7 | admin, office, warehouse |
| `purchases.view` | purchase orders, receipts, supplier invoices | `purchase_prices.view`, `partners.view` | | 7 | admin |
| `purchases.manage` | PO write, edit drafts, reject | `purchases.view` | | 7 | admin |
| `purchases.post` | `post_receipt`, `cancel_receipt`, `confirm_supplier_invoice`, supplier opening balance | `purchases.manage`, `stock.post` | | 7 | admin |
| `sales.view` | quotes, orders, delivery notes, invoices | `sale_prices.view`, `partners.view` | | 9 | admin, office, checker |
| `sales.manage` | drafts of all sales documents, quote accept | `sales.view` | | 9 | admin, office |
| `sales.post` | `post_delivery_note`, `post_invoice`, `post_credit_note`, customer opening balance | `sales.manage`, `stock.post` | | 9 | admin, office |
| `cash.view` | cash registers, cash ledger, bank balance | | | 11 | admin, office |
| `cash.manage` | registers, opening, bank moves, count | `cash.view` | | 11 | admin |
| `payments.view` | customer payments, receivables aging | `sales.view` | | 12 | admin, office |
| `payments.record` | record / allocate / status of customer payments | `payments.view` | | 12 | admin, office |
| `supplier_payments.view` | supplier payments, payables aging | `purchases.view` | | 12 | admin |
| `supplier_payments.record` | record / allocate / status of supplier payments | `supplier_payments.view` | | 12 | admin |
| `expenses.draft` | `propose_expense` | | yes | 13 | admin, office, driver |
| `expenses.view` | `expenses` rows | | | 13 | admin |
| `expenses.confirm` | confirm / reject expenses, categories | `expenses.view` | | 13 | admin |
| `vat.view` | `vat_summary`, `vat_settled_summary` | `sales.view`, `purchases.view`, `expenses.view` | | 13 | admin |

Also: `production.manage` gains `requires: stock.post` (closing a run now posts finished goods — same reasoning as `0017`). Company legal details, VAT rates and `prices_include_vat` reuse the existing `company.edit`. Quote-from-estimate needs `sales.manage` **and** `costs.view`. `assign_cost_to_project` reuses `projects.assign_run`. Buying sits on `admin` because it shows purchase prices, which `office` does not see today (question 2).

---

### Task 1: Groundwork — enum values, template table, `app.today()`

**Files:**
- Create: `db/migrations/0018_enum_values.sql`, `db/migrations/0019_commercial_groundwork.sql`
- Modify: `db/test/rls-meta.test.ts` (`ALLOWLIST`), `db/test/permissions.test.ts` (literal `22` → `PERMISSIONS.length`)
- Test: `db/test/groundwork.test.ts`

**Interfaces — produces:**
- `0018`: `ALTER TYPE app.movement_type ADD VALUE` for `revaluation`, `reversal`, `production_output`, `delivery`, `customer_return`, `supplier_return`. Nothing else in the file.
- `template_role_permissions(template_key text, permission_code text references permissions, primary key (template_key, permission_code))` — global, no grant to `app_user`, filled from today's lists; later tasks only `INSERT` rows.
- `app.create_template_roles(p_company_id uuid)` restated to read that table (role shells — key, `is_owner`, `draft_only` — stay in the function). Same result as today.
- `app.today() returns date` — `STABLE`, granted to `app_user`.

**Decisions:** each later task adds its own permission rows, template rows, TS entries and matrix probe, so the suite is green after every task. Companies that already exist keep their roles (Plan 2b rule).

- [ ] **Step 1: Write failing tests:**
  - `pg_enum` holds `14` labels for `app.movement_type`
  - a company seeded after the migration: `8` roles; `role_permissions` of `office` equals `TEMPLATE_ROLES.office` (unchanged, 13 codes); `admin` 14; `owner` `0` rows
  - `template_role_permissions`: set per key equals `TEMPLATE_ROLES` minus `owner`; `select` as A's owner → permission denied
  - `app.today()` equals `(now() at time zone 'Africa/Casablanca')::date`; a worker can call it
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full `npx vitest run` → PASS (allowed edits: the two listed above).
- [ ] **Step 5:** Commit `feat(db): commercial groundwork (enum values, template table, today)`.

### Task 2: Stock corrections — value-only revaluation and reversal

**Files:**
- Create: `db/migrations/0020_stock_corrections.sql`
- Modify: `db/src/permissions.ts`, `db/test/permission-matrix.test.ts`
- Test: `db/test/stock-corrections.test.ts`

**Interfaces:**
- Consumes: `0006` / `0011` / `0016` stock functions, `app.audit_row()`
- Produces:
  - `stock_movements`: `location_id` nullable; `reverses_id uuid null references stock_movements (id)` with a unique index (one reversal per row); `reason text null`; the two old checks (`qty_base <> 0` and the sign check — **look the real names up, do not guess**) replaced by one: revaluation ⇒ `qty_base = 0`, no location, `value_centimes <> 0`; any other type ⇒ `qty_base <> 0`, a location, and the old sign rule; plus `(movement_type = 'reversal') = (reverses_id is not null)`. `SELECT` on the two new columns granted like the quantity columns.
  - `app._post_stock_movement(…same 11 parameters as the public function…) returns uuid` — **not granted**; the body in force (`0016`) without the guard, plus: `production_output` (inbound, value given `≥ 0`, VAT `0`), `customer_return` (inbound, valued like `return_production`), `delivery` and `supplier_return` (outbound at CMUP); `revaluation`, `reversal` and the transfer types → `invalid_movement`
  - `app.post_stock_movement(…)` — `CREATE OR REPLACE`: `stock.post`, type must be `opening`, `receipt`, `issue_production`, `return_production` or `adjustment` (else `invalid_movement`), then calls the internal one
  - `app.revalue_item(p_item_id uuid, p_new_total_value_centimes bigint, p_reason text) returns uuid` — `stock.correct`; item quantity `0`, new value `< 0`, no change, or blank reason → `invalid_movement` / `invalid_event`
  - `app.reverse_stock_movement(p_movement_id uuid, p_reason text) returns uuid` — `stock.correct`; refuses (`invalid_movement`) reversals, revaluations, transfer legs and rows owned by a document (`source_type` in `material_usage`, `receipt_line`, `delivery_note_line`, `invoice_line`, `supplier_invoice_line`, `production_run`); second time → `already_reversed`
  - `app._reverse_stock_movement(p_movement_id uuid, p_reason text, p_source_type text, p_source_id uuid) returns uuid` — not granted; used by document cancel functions; rules of D1
  - `app._last_purchase_price` restated: last `receipt` row that has no reversal
  - Permission `stock.correct` (D8)

- [ ] **Step 1: Write failing tests** (basis `ttc`):
  - receipt WOOD `10` for `120000`; `revalue_item(WOOD, 100000, 'prix corrigé')` → one row: type `revaluation`, `qty_base 0`, `value_centimes −20000`, `location_id` NULL; `item_cmup` `10000`; then issue `4` → `−40000`
  - `revalue_item` on an item with quantity `0` → `invalid_movement`; blank reason → `invalid_event`; same value as now → `invalid_movement`
  - receipt `10` for `120000`, `reverse_stock_movement` → row `reversal`, `−10`, `−120000`, `reverses_id` set, `vat_centimes 0`; level `0`; `item_costs` `0 / 0`; again → `already_reversed`; reversing the reversal → `invalid_movement`
  - receipt `10` / `120000`, issue `4` (`−48000`), reverse the issue → `+4 / +48000`; level `10`, value `120000`
  - receipts `10` / `100000` and `10` / `200000`, issue `10` (`−150000`), reverse the second receipt → `reversal_not_possible`, no row written
  - receipts `10` / `100000` then `10` / `200000` → last purchase price `20000`; reverse the second → `10000`
  - a movement with `project_id` reversed → the reversal carries the same `project_id`
  - `post_stock_movement(…, 'delivery', …)` as owner → `invalid_movement`; `select app._post_stock_movement(…)` as owner → permission denied
  - `update stock_movements set reason = 'x'` as `app_owner` → `immutable_row`
  - office → `forbidden_role` on both functions; B's owner on A's movement → `not_found`
  - matrix probe for `stock.correct`
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS; `stock.test.ts` and `vat.test.ts` untouched.
- [ ] **Step 5:** Commit `feat(db): revaluation and reversal stock movements`.

### Task 3: Closing a run — frozen times and labour, finished products into stock

**Files:**
- Create: `db/migrations/0021_run_close.sql`
- Modify: `db/src/permissions.ts`, `db/src/seed.ts` (optional `chair` stock item for product P), `db/test/audit.test.ts` (`NOT_AUDITED`)
- Test: `db/test/run-close.test.ts`

**Interfaces:**
- Consumes: `app._interval_minutes`, `app.close_production_run`, `app._post_stock_movement`
- Produces:
  - `run_step_totals(company_id, run_id, step_id, employee_id, minutes numeric, labour_centimes bigint, primary key (run_id, step_id, employee_id))` — written once at close, UPDATE / DELETE → `immutable_row`; SELECT policy `costs.view`; in `NOT_AUDITED` ("written once at close; the close is an audited `production_runs` row"); backfilled for runs already closed
  - `app._run_minutes(p_company_id uuid) returns table (run_id, step_id, employee_id, minutes, labour_centimes)` — frozen rows for closed runs, live figures for the others; `app.run_step_minutes`, the estimate's input query (`0008`) and `app.project_actuals` read it instead of `_interval_minutes`
  - `products.stock_item_id uuid null` → `items` (composite FK), unique per company; writable under `catalog.edit`
  - `production_runs.output_qty numeric(14,3) null`, `output_movement_id uuid null`
  - `app.close_production_run(p_run_id uuid, p_output_qty numeric default null, p_output_location_id uuid default null, p_output_batch_id uuid default null) returns void` — old 1-argument function dropped; `production.manage`. Same checks as today, then: freeze the totals; if the product has a stock item, post `production_output` for `coalesce(p_output_qty, quantity)` (`≤ 0` → `invalid_quantity`) into the given or default warehouse, value = net confirmed materials of the run + frozen labour, `project_id` NULL, `source_type 'production_run'`; batch-tracked output without a batch → `batch_required`
  - `permissions`: `production.manage` requires `stock.post`; existing roles closed under `requires` (same statement as `0017`)

**Decisions:** D2. A closed run is never rewritten: an overlapping tap entered later on another run still splits *that* run's time, but the closed run keeps its figures. Abnormal runs still put their goods in stock.

- [ ] **Step 1: Write failing tests:**
  - **Freeze.** E1 (6000 / h) on R1, S1, 08:00–09:00 → `run_step_minutes(R1)` = `60` min, `6000`. Close R1. Then on open R2, E1 S1 08:00–09:00 the same day (accepted by the office). `run_step_minutes(R1)` still `60` / `6000` (without the freeze: `30` / `3000`); R2 = `30` / `3000`; `run_step_totals` has `1` row for R1; `update` as `app_owner` → `immutable_row`
  - the estimate fixture: `estimate_product_cost(P, 10)` still `380000` (`310000` + `70000`), range `332733..429800`; `project_actuals` still `207000` / `70000` / `277000`
  - **Finished goods.** P linked to stock item CHAIR. WOOD receipt `10` for `120000`; run R, quantity `2`, in project PRJ; usage `4` WOOD confirmed (`−48000`); E1 `60` min. Close → one `production_output` row: CHAIR `+2`, `value_centimes 54000`, `project_id` NULL; `item_cmup(CHAIR)` `27000`; `stock_levels` CHAIR `2` in the default warehouse; `output_movement_id` set. `project_actuals(PRJ)`: materials `48000`, labour `6000`, total `54000`
  - `close_production_run(R, 1)` on the same set-up → CHAIR `+1` for `54000`
  - product without a stock item → no output row (Plan 2 behaviour); `p_output_qty 0` → `invalid_quantity`
  - `set_role_permissions(X, {production.manage})` returns `production.manage`, `stock.post`, `stock.view_movements`
  - worker → `forbidden_role`; B's office on A's run → `not_found`
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS. **Allowed test edits:** `PERMISSIONS` entry for `production.manage`; nothing else (1-argument calls resolve through the defaults).
- [ ] **Step 5:** Commit `feat(db): freeze run times at close, finished goods into stock`.

### Task 4: Batch split (FEFO) on usage confirm, and undoing a confirmed usage

**Files:**
- Create: `db/migrations/0022_usage_batches.sql`
- Test: `db/test/usage-batches.test.ts`; Modify `db/test/production.test.ts` (one assertion, below)

**Interfaces:**
- Consumes: `app.suggest_batches`, `app.confirm_material_usage` (`0011` body, `0013` guard), `app._reverse_stock_movement`
- Produces:
  - `app.confirm_material_usage(p_usage_id uuid, p_qty_base numeric default null)` restated: batch-tracked item and no batch on the draft → split by `app.suggest_batches`; one movement per batch, all with `source_id` = the usage; `stock_movement_id` = the first; not enough in the location → `needs_check` / `insufficient_stock`, nothing posted
  - `app.reverse_material_usage(p_usage_id uuid, p_reason text) returns void` — `production.confirm`; run must be open (`run_closed`); reverses every movement of the usage; the usage becomes `rejected` (`qty_base` and `stock_movement_id` cleared; the audit row keeps the history)

- [ ] **Step 1: Write failing tests** (VARNISH tracks batches; B1 expiry `2027-01-31`, receipt `5` for `50000`; B2 expiry `2027-06-30`, receipt `10` for `100000`):
  - usage `8`, no batch → `confirmed`; `2` movements: (B1, `−5`, `−50000`), (B2, `−3`, `−30000`); levels B1 `0`, B2 `7`
  - usage `20`, no batch → `needs_check`, reason `insufficient_stock`, `0` movements
  - usage `2` with batch B2 given → `1` movement (B2, `−2`, `−20000`)
  - `assign_run_to_project` moves both movements of the first usage (`2` rows get the project)
  - `reverse_material_usage(first usage)` → `2` reversal rows (`+5 / +50000`, `+3 / +30000`); usage `rejected`; levels B1 `5`, B2 `8`; after the run is closed → `run_closed`
  - worker → `forbidden_role`; B's office → `not_found`
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS. **Allowed test edit:** the `production.test.ts` case "batch-tracked item → `invalid_movement`" becomes the FEFO split (behaviour replaced on purpose).
- [ ] **Step 5:** Commit `feat(db): FEFO batch split on usage confirm, usage reversal`.

### Task 5: Project lifecycle — close, cancel, reopen, and blocks

**Files:**
- Create: `db/migrations/0023_project_lifecycle.sql`
- Modify: `db/src/permissions.ts`, `db/test/permission-matrix.test.ts`
- Test: `db/test/project-lifecycle.test.ts`

**Interfaces — produces:**
- `projects.cancel_reason text null`
- `app.close_project(p_project_id uuid) returns void` — `accepted` → `closed`, `closed_at` set; a draft project or an open run on it → `project_not_closable`; already closed / cancelled → `already_decided`
- `app.cancel_project(p_project_id uuid, p_reason text) returns void` — `draft` / `accepted` → `cancelled`; open run → `project_not_closable`
- `app.reopen_project(p_project_id uuid) returns void` — `closed` → `accepted` (budget stays frozen); cancelled → `already_decided`
- `app._require_open_project(p_project_id uuid) returns void` — NULL passes; closed / cancelled → `project_closed`. Called by `create_production_run`, `assign_run_to_project` (target), `_post_stock_movement` (when a project is given) and by every document function of Tasks 7–13
- All three public functions: `projects.close`

**Decisions:** costs stay on a cancelled project (the work was real). Reopen exists because supplier invoices often arrive after a job is closed; without it a closed job would be a dead end.

- [ ] **Step 1: Write failing tests:**
  - accepted PRJ with an open run → `close_project` → `project_not_closable`; after closing the run → status `closed`, `closed_at` not NULL
  - on the closed PRJ: `create_production_run(P, 1, PRJ)`, `assign_run_to_project(R2, PRJ)`, `post_stock_movement(… p_project_id => PRJ)` → each `project_closed`
  - `project_actuals(PRJ)` still readable and unchanged; `reopen_project` → `accepted`, `closed_at` NULL, `frozen_at` unchanged; then `create_production_run(P, 1, PRJ)` works
  - `cancel_project(draft, 'client parti')` → `cancelled`, reason stored; `reopen_project` on it → `already_decided`
  - office (has `projects.manage`, not `projects.close`) → `forbidden_role`; B's owner → `not_found`; one audit row per status change
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): close, cancel and reopen projects`.

### Task 6: Partners, legal details, VAT rates and the Checker gate

**Files:**
- Create: `db/migrations/0024_partners_and_checks.sql`
- Modify: `db/src/permissions.ts`, `db/src/seed.ts` (`seedPartners`: one approved customer, one supplier, approved company legal details, test rate `2000`), `db/test/permission-matrix.test.ts`, `db/test/audit.test.ts`
- Test: `db/test/partners.test.ts`

**Interfaces — produces:**
- `company_legal_details(company_id primary key, legal_name, legal_form, capital_text, ice, tax_id, trade_register, professional_tax, cnss_number, address, city, phone, email, bank_name, bank_account, legal_rev integer, updated_by, updated_at)` — all text, nullable (which are required is Task 10 **[Verify]**); readable by every member; `app.set_company_legal_details(p_details jsonb) returns integer` (`company.edit`; returns the new revision)
- `vat_rates(id, company_id, rate_bp integer check (rate_bp between 0 and 10000), label text, active boolean, unique (company_id, rate_bp))` — readable by every member; **no row seeded**; `app.set_vat_rate(p_rate_bp integer, p_label text, p_active boolean default true) returns uuid` (`company.edit`)
- `customers` and `suppliers`, same shape: `(id, company_id, name, photo_path not null, legal_name, ice, tax_id, address, city, phone, is_company boolean default true, payment_terms_days integer null, active, legal_rev integer, created_by, created_at)`; unique `(company_id, ice)` where not NULL; SELECT policy `partners.view`; no direct write grant
- `app.create_customer(p_name text, p_photo_path text, p_legal jsonb default '{}') returns uuid`, `app.update_customer(p_customer_id uuid, p_fields jsonb) returns void`, and the same pair for suppliers — `partners.edit`; duplicate ICE → `duplicate_partner`
- `app.is_valid_ice(p_ice text) returns boolean` — **the one home of the ICE shape: 15 digits [Verify]**; used by the write functions (`invalid_ice`), not by a CHECK constraint
- `type app.check_status as enum ('waiting','approved','rejected','superseded')`; `text_checks(id, company_id, subject_type, subject_id, subject_rev, snapshot jsonb, status, requested_by, requested_at, decided_by, decided_at, note, unique (company_id, subject_type, subject_id, subject_rev))` — SELECT policy `text.check`
- `app.decide_text_check(p_check_id uuid, p_approve boolean, p_note text default null) returns void`; `app.waiting_checks() returns table (id uuid, subject_type text, subject_id uuid, requested_at timestamptz)` — `text.check`
- `app.text_check_status(p_subject_type text, p_subject_id uuid) returns text` (`approved` / `waiting` / `rejected` / `none`, for the current revision) — `partners.view`
- `app._text_approved(p_subject_type text, p_subject_id uuid, p_rev integer) returns boolean` — internal
- Permissions `partners.view`, `partners.edit`, `text.check`; audit on the five tables

**Decisions:** D6. Legal fields (bump the revision): `legal_name`, `ice`, `tax_id`, `address`, `city`, `is_company`; for the company, every column. Name, photo, phone and payment terms do not.

- [ ] **Step 1: Write failing tests:**
  - `create_customer('Café Atlas', 'test/c1.jpg', {legal_name: 'Café Atlas SARL', ice: '001234567000089'})` → `legal_rev 1`, one `waiting` check whose snapshot has the legal keys; `text_check_status` = `waiting`
  - ICE `'12345'` → `invalid_ice`; blank photo → `invalid_event`; the same ICE again in A → `duplicate_partner`; in B → fine
  - checker approves → `approved`; `update_customer` phone only → revision still `1`, still `approved`; `legal_name` changed → revision `2`, `waiting`, the approved row of revision 1 kept
  - two legal edits before a decision → first check `superseded`, exactly one `waiting`; deciding a decided check → `already_decided`
  - office `decide_text_check` → `forbidden_role`; worker `select` on `customers` → `0` rows; B's checker on A's check → `not_found`
  - `set_company_legal_details` as office → `forbidden_role`; as owner → revision `1` then `2`, each `waiting`
  - a new company has `0` rows in `vat_rates`; `set_vat_rate(2000, 'test')` → `1` row; `set_vat_rate(10001, …)` → `invalid_amount`
  - audit rows for customer create, legal update and the decision; matrix probes for the three codes
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): customers, suppliers, legal details, Checker gate`.

### Task 7: Buying — purchase orders and receipts

**Files:**
- Create: `db/migrations/0025_purchasing.sql`
- Modify: `db/src/permissions.ts`, `db/test/permission-matrix.test.ts`, `db/test/audit.test.ts`
- Test: `db/test/purchasing.test.ts`

**Interfaces — produces:**
- `purchase_orders(id, company_id, number, year, supplier_id, status, order_date, expected_date, note, created_by, created_at)`; `purchase_order_lines(id, company_id, purchase_order_id, position, item_id, unit_id, qty, qty_base, line_total_centimes, vat_centimes)` (TTC + VAT part, `0 ≤ vat ≤ total`)
- `receipts(id, company_id, number, year, supplier_id null, purchase_order_id null, status, receipt_date, supplier_ref, location_id, photo_path, ai_proposal_id, client_event_id, needs_check, check_reason, drafted_by, posted_by, posted_at)`; `receipt_lines(id, company_id, receipt_id, position, item_id null, description, unit_id, qty, qty_base, batch_number, expiry_date, batch_id, line_total_centimes null, vat_centimes, po_line_id null, stock_movement_id null)`
- `app.tg_posted_immutable()` — generic trigger for this and later tasks: header not in its draft status → only the columns named in the trigger arguments may change; lines of such a header → no insert / update / delete except the named columns
- `app.create_purchase_order(p_supplier_id uuid, p_lines jsonb, p_expected_date date default null) returns uuid`; `app.update_purchase_order(p_po_id uuid, p_lines jsonb, p_expected_date date) returns void`; `app.send_purchase_order(p_po_id uuid) returns integer`; `app.close_purchase_order(p_po_id uuid)`; `app.cancel_purchase_order(p_po_id uuid)` — `purchases.manage`; line keys `item_id, unit_id, qty, line_total_centimes, vat_centimes`
- `app.po_remaining(p_po_id uuid) returns table (po_line_id uuid, item_id uuid, ordered_qty_base numeric, received_qty_base numeric, remaining_qty_base numeric)` — `purchases.view`
- `app.draft_receipt(p_client_event_id uuid, p_supplier_id uuid, p_photo_path text, p_ai_proposal_id uuid, p_lines jsonb, p_purchase_order_id uuid default null) returns uuid` — `purchases.draft` (shop-safe); line keys `item_id, description, unit_id, qty, batch_number, expiry_date, po_line_id`; **a price key → `invalid_event`**
- `app.update_receipt_draft(p_receipt_id uuid, p_header jsonb, p_lines jsonb) returns void` — `purchases.manage` (supplier, date, location, prices)
- `app.post_receipt(p_receipt_id uuid) returns integer` — `purchases.post`. Checks: draft (`already_decided`), supplier set, at least one line (`empty_document`), every line has an item, a quantity `> 0` and a conversion, a price of its own or from its PO line pro rata (`price_required`), a batch when the item tracks batches (`batch_required`; the batch row is created from number + expiry), date not in the future. Posts one `receipt` movement per line (TTC total + VAT part; the ledger value follows the company basis), `source_type 'receipt_line'`, no project (D2); assigns the number
- `app.cancel_receipt(p_receipt_id uuid, p_reason text) returns void` — `purchases.post`; mirrors every movement; refused when a confirmed supplier invoice is matched to it (`document_linked`)
- Policies: all four tables `purchases.view`. Permissions `purchases.draft / view / manage / post`. Audit on the four tables.

- [ ] **Step 1: Write failing tests** (basis `ttc` unless said):
  - `create_purchase_order` (WOOD `10` pieces, `120000`, VAT `20000`) → `draft`, number NULL; `send_purchase_order` → `1`, current year
  - warehouse shop phone: `draft_receipt` (photo, WOOD `6`, the PO) → a draft; stock levels unchanged; the same `client_event_id` again → still `1` receipt; a line with `line_total_centimes` → `invalid_event`; `select` on `receipts` as warehouse → `0` rows; `post_receipt` as warehouse → `forbidden_role`
  - admin `post_receipt` → number `1`; movement `receipt` `+6`, `value_centimes 72000`, `vat_centimes 12000`; `po_remaining` → `4`
  - the same on a company with basis `ht` → `value_centimes 60000`, `vat_centimes 12000`
  - second receipt, `4` WOOD typed at `50000` / VAT `8333` → `item_cmup` `12200`, last purchase price `12500`
  - no price and no PO → `price_required`, nothing posted; VARNISH without a batch → `batch_required`; with `'L1'`, `2027-01-31` → batch created, level on that batch
  - SCREW `2` boxes → `qty_base 200`
  - posted receipt: `update receipt_lines …` as `app_owner` → `immutable_row`; `post_receipt` again → `already_decided`; date tomorrow → `invalid_date`
  - `cancel_receipt` → reversal `−6 / −72000`, status `cancelled`, level back
  - office → `forbidden_role` on post; B's admin → `not_found`; matrix probes for the four codes
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): purchase orders and receipts`.

### Task 8: Supplier invoices by photo, supplier credit notes, opening balances

**Files:**
- Create: `db/migrations/0026_supplier_invoices.sql`
- Modify: `db/test/cost-tables-meta.test.ts` (`COST_TABLES` + `supplier_invoice_lines`), `db/test/audit.test.ts`
- Test: `db/test/supplier-invoices.test.ts`

**Interfaces — produces:**
- `type app.payable_kind as enum ('invoice','credit_note','opening')`; `type app.proposal_doc_status as enum ('proposed','needs_check','confirmed','rejected')`
- `supplier_invoices(id, company_id, kind, number, year, supplier_id null, supplier_ref, invoice_date, due_date, total_centimes, vat_centimes, status, check_reason, photo_path, ai_proposal_id, client_event_id, corrects_id null, proposed_by, decided_by, decided_at)`
- `supplier_invoice_lines(id, company_id, supplier_invoice_id, position, item_id null, description, unit_id null, qty null, line_total_centimes, vat_centimes, vat_rate_bp null, receipt_line_id null, return_qty null, project_id null, stock_movement_id null, price_diff_centimes null, price_diff_posted boolean null)` — `project_id` only on lines without an item (CHECK); FK `(company_id, project_id) → projects`
- `app.propose_supplier_invoice(p_client_event_id uuid, p_photo_path text, p_ai_proposal_id uuid, p_header jsonb, p_lines jsonb, p_kind app.payable_kind default 'invoice') returns uuid` — `purchases.draft`; photo required; never fails on content: no supplier → `needs_check` / `no_supplier`, lines not summing to the header → `needs_check` / `totals_mismatch`
- `app.update_supplier_invoice(p_id uuid, p_header jsonb, p_lines jsonb) returns void`; `app.reject_supplier_invoice(p_id uuid) returns void` — `purchases.manage`
- `app.confirm_supplier_invoice(p_id uuid, p_receive_location_id uuid default null) returns integer` — `purchases.post`. Machine checks: supplier and supplier reference set; date not in the future; at least one line; Σ line totals = header total and Σ line VAT = header VAT (`totals_mismatch`); same supplier + same reference (trimmed, case-insensitive) already confirmed → `duplicate_document`; project open. Effects per line:
  - item line matched to a posted receipt line (same supplier and item, one invoice line per receipt line): difference between the invoice value and the receipt's ledger value (company basis) → one `revaluation` movement when the item still has stock (`price_diff_posted true`); when the stock is already gone the difference is only stored (`false`)
  - item line not matched → received now: a posted receipt is created at the given or default warehouse (batch-tracked item → `batch_required`: receive it first)
  - line without an item → no stock; cost of its project in Task 13
  - credit note: amounts typed positive; `corrects_id` optional; Σ credit notes on one invoice ≤ its total (`over_credit`); `return_qty` on an item line → `supplier_return` out of stock at CMUP
- `app.set_supplier_opening_balance(p_supplier_id uuid, p_amount_centimes bigint, p_as_of date, p_due_date date default null) returns uuid` — `purchases.post`; one per supplier (`already_decided`)
- `app.assign_cost_to_project(p_source text, p_id uuid, p_project_id uuid) returns void` — `projects.assign_run`; `p_source = 'supplier_invoice_line'` (lines without an item); `'expense'` is added in Task 13
- Confirmed rows immutable except `supplier_invoice_lines.project_id`. Policies `purchases.view`. Audit on both tables. Number series `supplier_invoice` is our registration number (year of the confirmation day).

- [ ] **Step 1: Write failing tests** (basis `ttc`):
  - warehouse proposes (photo, `{supplier_ref: 'F-778', total 120000, vat 20000}`, one line WOOD `10`, `120000` / `20000`) → `proposed`; stock unchanged; warehouse cannot read it back. Admin confirms → number `1`; a posted receipt exists; movement `receipt` `+10`, `120000`, VAT `20000`; the `ai_proposals` row is `confirmed`
  - on a basis-`ht` company the same → `value_centimes 100000`
  - header `120000`, lines `119000` → `needs_check` at proposal; `confirm` → `totals_mismatch`, nothing posted
  - a second invoice with reference `' f-778 '`, same supplier → `duplicate_document`; same reference, other supplier → fine
  - receipt of `10` WOOD posted at `100000`, invoice line matched at `120000` → one `revaluation` `+20000`, no quantity; item value `120000`, CMUP `12000`. Same case after all `10` were issued → no movement, `price_diff_centimes 20000`, `price_diff_posted false`
  - line `'Transport'` `6000` / VAT `1000` on project PRJ → no stock movement; `assign_cost_to_project` to PRJ2 → `project_id` changed; onto a closed project → `project_closed`
  - credit note `12000` / VAT `2000` on invoice 1 returning `1` WOOD → `supplier_return` `−1 / −12000`; a credit note of `200000` → `over_credit`
  - `set_supplier_opening_balance(S1, 500000, '2025-01-01')` → `kind opening`, `confirmed`, number NULL; again → `already_decided`
  - confirmed: `update supplier_invoices set total_centimes …` as `app_owner` → `immutable_row`; office confirm → `forbidden_role`; B → `not_found`
  - meta: `supplier_invoice_lines` in `COST_TABLES` with its FK
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): supplier invoices by photo, credit notes, opening balances`.

### Task 9: Sales — quotes from the estimate, orders, delivery notes

**Files:**
- Create: `db/migrations/0027_sales_documents.sql`
- Modify: `db/src/permissions.ts`, `db/test/permission-matrix.test.ts`, `db/test/permission-meta.test.ts` (`SENSITIVE_COLUMNS`), `db/test/audit.test.ts`
- Test: `db/test/sales-documents.test.ts`

**Interfaces — produces:**
- `companies.prices_include_vat boolean not null default true`; `app.company_prices_include_vat() returns boolean` (any member); `app.set_company_prices_include_vat(p_value boolean) returns void` (`company.edit`)
- `units.ubl_code text null` (unit code for e-invoices, filled later; `catalog.edit`)
- `app._line_amounts(p_qty numeric, p_unit_price_centimes bigint, p_vat_rate_bp integer, p_include_vat boolean, out ht bigint, out vat bigint, out ttc bigint)` — `IMMUTABLE`, D4, the only place amounts are split
- **Sales line shape** (reused by quotes, orders, invoices): `position, item_id null, description text not null, unit_id null, qty numeric(14,3), unit_price_centimes bigint, vat_rate_bp integer, ht_centimes, vat_centimes, ttc_centimes`, CHECK `ht + vat = ttc`
- `quotes(id, company_id, number, year, customer_id, project_id null, status, quote_date, valid_until, prices_include_vat, ht_centimes, vat_centimes, ttc_centimes, estimate_cost_centimes null, margin_bp null, created_by, created_at)` + `quote_lines`; `estimate_cost_centimes` and `margin_bp` **not granted** (`SENSITIVE_COLUMNS`), read through `app.quote_margin(p_quote_id uuid) returns table (estimate_cost_centimes bigint, margin_bp integer)` (`costs.view`)
- `sales_orders(…, customer_id, quote_id null, project_id null, status, order_date, totals)` + `sales_order_lines` (shape + `quote_line_id`)
- `delivery_notes(id, company_id, number, year, customer_id, sales_order_id null, project_id null, status, delivery_date, location_id, posted_by, posted_at)` + `delivery_note_lines(id, company_id, delivery_note_id, position, item_id, description, unit_id, qty, qty_base, sales_order_line_id null)` — **no prices on a delivery note**
- `app.create_quote(p_customer_id uuid, p_lines jsonb, p_project_id uuid default null, p_valid_until date default null) returns uuid`; `app.update_quote(p_quote_id uuid, p_lines jsonb, p_valid_until date) returns void`; `app.send_quote(p_quote_id uuid) returns integer`; `app.refuse_quote(p_quote_id uuid) returns void` — `sales.manage`; line keys `item_id, description, unit_id, qty, unit_price_centimes, vat_rate_bp`; a rate not active in `vat_rates` → `invalid_rate`
- `app.create_quote_from_estimate(p_customer_id uuid, p_product_id uuid, p_qty numeric, p_margin_bp integer, p_vat_rate_bp integer, p_project_id uuid default null) returns uuid` — `sales.manage` **and** `costs.view`; product without a stock item → `no_stock_item`; no estimate → `no_estimate`; margin outside `0..9999` → `invalid_amount`; price per D4
- `app.accept_quote(p_quote_id uuid) returns uuid` — `sales.manage`; `sent` → `accepted`, creates the order (lines copied); if the quote has a draft project, also needs `projects.manage` and accepts it with the quote's TTC and VAT (budget frozen)
- `app.create_sales_order(p_customer_id uuid, p_lines jsonb, p_project_id uuid default null) returns uuid`; `app.close_sales_order(p_order_id uuid)`; `app.cancel_sales_order(p_order_id uuid)` — `sales.manage`
- `app.order_progress(p_order_id uuid) returns table (order_line_id uuid, ordered_qty_base numeric, delivered_qty_base numeric, invoiced_qty numeric)` — `sales.view`
- `app.create_delivery_note(p_customer_id uuid, p_lines jsonb, p_sales_order_id uuid default null, p_project_id uuid default null, p_location_id uuid default null) returns uuid` — `sales.manage`
- `app.post_delivery_note(p_delivery_note_id uuid) returns integer` — `sales.post`; more than the order's remaining quantity → `over_delivered`; batch-tracked items split FEFO; not enough stock → `insufficient_stock` and **nothing** is written; `delivery` movements at CMUP, `source_type 'delivery_note_line'`, project per D2
- `app.cancel_delivery_note(p_delivery_note_id uuid, p_reason text) returns void` — `sales.post`; mirrors the movements; invoiced → `document_linked`
- Sent quotes and posted delivery notes immutable. Policies `sales.view` on the six tables. Permissions `sales.view / manage / post`. Audit on the six tables.

- [ ] **Step 1: Write failing tests** (test rate `2000`; customer approved):
  - `_line_amounts`: (`3`, `10000`, `2000`, include) → `25000 / 5000 / 30000`; (`1`, `9999`, `2000`, include) → `8332 / 1667 / 9999`; (`3`, `3333`, `2000`, exclude) → `9999 / 2000 / 11999`; rate `0` → VAT `0`
  - `create_quote` CHAIR `3` at `10000` → totals `25000 / 5000 / 30000`; rate `1400` (not in the list) → `invalid_rate`
  - **From the estimate** (estimate fixture, P linked to CHAIR): `create_quote_from_estimate(C1, P, 10, 2000, 2000)` → line unit price `57000`, quote `475000 / 95000 / 570000`; `quote_margin` → `380000`, `2000`. With `prices_include_vat = false` → unit price `47500`, same totals
  - office → `forbidden_role` on `create_quote_from_estimate`; `select margin_bp from quotes` as office → permission denied; margin `10000` → `invalid_amount`; product without a stock item → `no_stock_item`
  - `send_quote` → number `1`; `update_quote` afterwards → `already_decided`; a line updated as `app_owner` → `immutable_row`
  - `accept_quote` with draft project PRJ → an order with totals `570000`; PRJ `accepted`, `sale_price_centimes 570000`, `sale_vat_centimes 95000`, budget `frozen_at` set; again → `already_decided`
  - CHAIR opening `10` for `380000`. Delivery note from the order, `4` CHAIR, on PRJ → movement `delivery` `−4 / −152000`, **`project_id` NULL** (made item); `order_progress` delivered `4`; `7` more → `over_delivered`
  - delivery note `2` WOOD (bought, CMUP `12000`) on PRJ → `−24000` **with** `project_id = PRJ`
  - `20` CHAIR → `insufficient_stock`, `0` movements, status still `draft`; `8` VARNISH → `2` movements (B1 `−5`, B2 `−3`)
  - `cancel_delivery_note` → reversal rows, level back
  - a quote on a closed project → `project_closed`; checker reads quotes, `create_quote` → `forbidden_role`; worker `0` rows; B → `not_found`; matrix probes for the three codes
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): quotes from the estimate, sales orders, delivery notes`.

### Task 10: Invoices and credit notes — numbering, immutability, mentions, Checker

**Files:**
- Create: `db/migrations/0028_invoices.sql`
- Modify: `db/test/rls-meta.test.ts` (`ALLOWLIST` + `invoice_mention_rules`), `db/test/audit.test.ts`, `db/test/permission-matrix.test.ts` (fixture gains an invoice)
- Test: `db/test/invoices.test.ts`, `db/test/invoice-numbering.test.ts`

**Interfaces — produces:**
- `invoice_mention_rules(key text primary key, scope text, required boolean, verified boolean not null default false, note text)` — global, read-only. Seeded with a **provisional** list, every row `verified = false` **[Verify each with the accountant / CGI]**: `seller.legal_name`, `seller.legal_form`, `seller.capital_text`, `seller.address`, `seller.ice`, `seller.tax_id`, `seller.trade_register`, `seller.professional_tax`, `seller.cnss_number`, `buyer.legal_name`, `buyer.address`, `buyer.ice` (business customers), `document.due_date`
- `document_date_guards(company_id, doc_type, last_date, primary key (company_id, doc_type))` — D5; audited
- `type app.receivable_kind as enum ('invoice','credit_note','opening')`; `type app.invoice_status as enum ('draft','posted','cancelled')`
- `invoices(id, company_id, kind, number, year, status, customer_id, project_id null, sales_order_id null, corrects_invoice_id null, invoice_date, due_date, delivery_date, currency text default 'MAD' check (currency = 'MAD'), prices_include_vat, ht_centimes, vat_centimes, ttc_centimes, payment_terms_text, seller_legal jsonb, buyer_legal jsonb, text_rev integer, posted_by, posted_at, unique (company_id, kind, year, number))`
- `invoice_lines` — sales line shape + `delivery_note_line_id null`, `sales_order_line_id null`, `corrects_line_id null`, `return_to text null check (return_to in ('stock','damaged'))`, `vat_exemption_note text null` **[Verify wording]**
- view `invoice_vat_totals` (`security_invoker`): `invoice_id, vat_rate_bp, ht_centimes, vat_centimes`
- `app.create_invoice(p_customer_id uuid, p_lines jsonb, p_invoice_date date default null, p_due_date date default null, p_sales_order_id uuid default null, p_project_id uuid default null) returns uuid`; `app.create_invoice_from_delivery_notes(p_delivery_note_ids uuid[], p_invoice_date date default null) returns uuid` (prices from the order lines; a note without an order → `price_required`; a line already invoiced → `document_linked`); `app.update_invoice(p_invoice_id uuid, p_header jsonb, p_lines jsonb) returns void` (bumps `text_rev` when a description, rate or exemption note changes); `app.cancel_draft_invoice(p_invoice_id uuid) returns void` — `sales.manage`
- `app.invoice_missing_mentions(p_invoice_id uuid) returns text[]` — `sales.view`
- `app.request_invoice_check(p_invoice_id uuid) returns uuid` — `sales.manage`; a `text_checks` row at the current `text_rev` with the text to approve
- `app.post_invoice(p_invoice_id uuid, p_deliver_location_id uuid default null) returns integer` — `sales.post`. In this order: draft (`already_decided`); has lines (`empty_document`); stored totals = recomputed totals (`totals_mismatch`); every rate active (`invalid_rate`); date not in the future (`invalid_date`); project open; required mentions present (`missing_mentions`); Checker gate D6 (`check_required`); stock: an item line not linked to a delivery-note line needs `p_deliver_location_id` — a delivery note is then created and posted in the same transaction — else `delivery_required`; date guard (`backdated`); legal snapshots; number (`sales_invoice`, year of `invoice_date`); status `posted`
- `app.create_credit_note(p_invoice_id uuid, p_lines jsonb, p_date date default null) returns uuid` — `sales.manage`; line keys `invoice_line_id, qty, return_to`; more than invoiced minus already credited → `over_credit`; crediting all that remains of a line takes its **remaining amounts** (no rounding drift)
- `app.post_credit_note(p_credit_note_id uuid) returns integer` — `sales.post`; own series and guard (`sales_credit_note`); mentions; company and customer legal approved; `return_to` → `customer_return` into the default warehouse or the damaged location, project per D2
- `app.set_customer_opening_balance(p_customer_id uuid, p_amount_centimes bigint, p_as_of date, p_due_date date default null) returns uuid` — `sales.post`; one per customer
- Posted invoices and their lines: **no UPDATE, no DELETE, for any role**. Paid amounts are never stored on the invoice (derived in Task 12). Policies `sales.view`. Audit on `invoices`, `invoice_lines`, `document_date_guards`.

**UBL-ready (spec §5.3) — where each piece lives:** document type → `kind`; id → `year` + `number`; issue / due / delivery dates; currency; seller and buyer party → `seller_legal` / `buyer_legal` snapshots; credit-note reference → `corrects_invoice_id`; line id, description, quantity, unit code (`units.ubl_code`), unit price, line amount without VAT → `invoice_lines`; tax category, rate, exemption reason → line; tax subtotals → `invoice_vat_totals`; monetary totals → header; payment means → Task 12. The exact UBL profile and signature are **[Verify]** (e-invoicing decree).

- [ ] **Step 1: Write failing tests** (company legal and customer approved, rate `2000`, fixed past dates):
  - **Numbering.** A draft has number NULL. Post invoice dated `2024-12-30` → `2024 / 1`; dated `2025-01-02` → `2025 / 1`; dated `2024-12-31` → `backdated` and the `2024` counter is still `1`; dated `2025-01-02` again → `2025 / 2`; dated tomorrow → `invalid_date`
  - post A, cancel draft B, post C → C is A's number `+ 1`
  - a post that fails late (`insufficient_stock` on the on-the-spot delivery) consumes nothing: the next successful post gets that number, and `document_date_guards` is unchanged
  - **Immutable.** On a posted invoice, as `app_owner`: `update invoices set due_date …`, `update invoice_lines …`, `delete from invoice_lines …` → each `immutable_row`; `update_invoice` → `already_decided`
  - **Arithmetic.** CHAIR `3` at `10000` → `25000 / 5000 / 30000`; `invoice_vat_totals` → (`2000`, `25000`, `5000`). A draft whose stored `ttc_centimes` was set to `30001` by the admin connection → `totals_mismatch`
  - **Mentions.** Company legal without ICE → `missing_mentions`; `invoice_missing_mentions` = `{seller.ice}`
  - **Checker.** First invoice of a customer without an approved invoice check → `check_required`; `request_invoice_check` + approval → posts. A description edited after approval (`text_rev 2`) → `check_required` again. Second invoice of that customer → no invoice check needed. Then the customer's `legal_name` changes → `check_required` until approved; same after a company legal change
  - **Snapshot.** After posting, the customer's legal name is changed and approved → the posted invoice's `buyer_legal ->> 'legal_name'` is still the old one
  - **Delivery.** Item line CHAIR `2`, no delivery note: with a location → a posted delivery note and a `−2` movement; without → `delivery_required`
  - from a delivery note of `4` CHAIR at order price `57000` → `190000 / 38000 / 228000`; the same note again → `document_linked`
  - **Credit note.** `1` of the `3` CHAIR → `8333 / 1667 / 10000`, series `sales_credit_note` number `1`, `return_to 'stock'` → `+1` CHAIR; then the remaining `2` → `16667 / 3333 / 20000` (sum = the invoice exactly); one more → `over_credit`
  - `set_customer_opening_balance(C1, 250000, '2025-01-01')` → posted, number NULL, VAT `0`, no row in `invoice_vat_totals`
  - office posts (has `sales.post`); checker → `forbidden_role`; worker `0` rows; B → `not_found`
  - every row of `invoice_mention_rules` has `verified = false` (the test names the pilot gate)
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): invoices and credit notes, gap-free dated numbering, Checker gate`.

### Task 11: Cash register and manual bank balance

**Files:**
- Create: `db/migrations/0029_cash.sql`
- Modify: `db/src/permissions.ts`, `db/test/permission-matrix.test.ts`, `db/test/audit.test.ts`
- Test: `db/test/cash.test.ts`

**Interfaces — produces:**
- `cash_registers(id, company_id, name, photo_path, active)`; `cash_movements(id, seq, company_id, register_id, kind, amount_centimes (signed, <> 0), occurred_on, source_type, source_id, note, created_by, created_at)` — kinds `opening`, `payment_in`, `payment_out`, `expense`, `to_bank`, `from_bank`, `count_adjustment`, `reversal`; append-only (`immutable_row`)
- view `cash_register_balances` (`security_invoker`): `register_id, balance_centimes`
- `bank_balance_entries(id, company_id, as_of, amount_centimes, note, entered_by, entered_at)` — the manual bank balance of phase 1a (spec §6.13); the newest row is the current one
- `app.create_cash_register(p_name text, p_photo_path text default null) returns uuid`; `app.post_cash_movement(p_register_id uuid, p_kind text, p_amount_centimes bigint, p_occurred_on date, p_note text default null) returns uuid` (kinds `opening`, `to_bank`, `from_bank`; amount typed positive); `app.count_cash(p_register_id uuid, p_counted_centimes bigint) returns bigint` (the difference; writes a `count_adjustment` when not `0`); `app.set_bank_balance(p_as_of date, p_amount_centimes bigint) returns uuid` — `cash.manage`
- `app.cash_position() returns table (cash_centimes bigint, bank_centimes bigint, bank_as_of date)` — `cash.view`
- `app._post_cash(p_register_id uuid, p_kind text, p_signed_centimes bigint, p_on date, p_source_type text, p_source_id uuid) returns uuid` — not granted; locks the register; a balance below `0` → `insufficient_cash`
- Policies `cash.view`. Permissions `cash.view`, `cash.manage`. Audit on the three tables.

- [ ] **Step 1: Write failing tests:**
  - opening `100000` → balance `100000`; a second opening → `already_decided`; `to_bank 30000` → `70000`; `to_bank 80000` → `insufficient_cash`, balance unchanged
  - `count_cash(69500)` → returns `−500`, one `count_adjustment` of `−500`, balance `69500`; `count_cash(69500)` again → `0`, no new row
  - `update cash_movements …` as `app_owner` → `immutable_row`
  - `set_bank_balance('2026-11-01', 18200000)` → `cash_position` = (`69500`, `18200000`, `2026-11-01`)
  - office reads the balance, `post_cash_movement` → `forbidden_role`; worker `0` rows; B's admin on A's register → `not_found`; two probes
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): cash register ledger and manual bank balance`.

### Task 12: Payments, allocation, who-owes-us / who-we-owe

**Files:**
- Create: `db/migrations/0030_payments.sql`
- Modify: `db/src/permissions.ts`, `db/test/permission-matrix.test.ts`, `db/test/audit.test.ts`
- Test: `db/test/payments.test.ts`

**Interfaces — produces:**
- `type app.payment_method as enum ('cash','cheque','transfer','lcn')`; `type app.payment_status as enum ('recorded','deposited','cleared','bounced','cancelled')`
- `payments(id, company_id, direction text check (direction in ('in','out')), number, year, customer_id null, supplier_id null, method, amount_centimes > 0, paid_on, status, status_changed_on, instrument_number, bank_name, drawer_name, due_date, photo_path, ai_proposal_id, cash_register_id, note, created_by, created_at)` — CHECKs: exactly the partner of its direction; cash ⇔ a register; cheque / LCN ⇒ an instrument number; LCN ⇒ a due date
- `payment_allocations(id, company_id, payment_id, direction, invoice_id null, supplier_invoice_id null, amount_centimes > 0, released_at null, created_by, created_at)` — exactly one document
- `app.record_customer_payment(p_customer_id uuid, p_method app.payment_method, p_amount_centimes bigint, p_paid_on date, p_instrument jsonb default '{}', p_cash_register_id uuid default null, p_allocations jsonb default '[]', p_photo_path text default null, p_ai_proposal_id uuid default null) returns uuid` — `payments.record`; `app.record_supplier_payment(p_supplier_id uuid, …same…) returns uuid` — `supplier_payments.record`. Instrument keys `number, bank_name, drawer_name, due_date`; allocation keys `document_id, amount_centimes`. Cash and transfer → `cleared`; cheque and LCN → `recorded`. Cash writes the cash ledger (`+` in, `−` out). Recording **is** the human confirmation of a photo-read cheque (the `ai_proposals` row becomes `confirmed`).
- `app.allocate_payment(p_payment_id uuid, p_document_id uuid, p_amount_centimes bigint) returns uuid`; `app.release_allocation(p_allocation_id uuid) returns void` — permission by direction; other partner → `partner_mismatch`; above the payment's free amount or the document's open amount → `over_allocated`; credit notes cannot receive allocations
- `app.set_payment_status(p_payment_id uuid, p_status app.payment_status, p_on date) returns void` — cheque / LCN: `recorded` → `deposited` / `cleared` / `bounced` / `cancelled`; `deposited` → `cleared` / `bounced`. Cash / transfer: `cleared` → `cancelled` (cash writes a `reversal` in the cash ledger). Anything else → `invalid_transition`. `bounced` / `cancelled` release the allocations.
- `app.receivables_aging(p_as_of date) returns table (customer_id uuid, total_open_centimes bigint, not_due_centimes bigint, d1_30_centimes bigint, d31_60_centimes bigint, d61_90_centimes bigint, d90_plus_centimes bigint, pending_instruments_centimes bigint, unallocated_centimes bigint)` — `payments.view`; `app.payables_aging(p_as_of date)` same columns with `supplier_id` — `supplier_payments.view`
- `app.instruments_due(p_until date) returns table (payment_id uuid, direction text, method app.payment_method, amount_centimes bigint, due_date date, status app.payment_status)` — rows of the directions the caller may see
- Payments immutable except `status`, `status_changed_on`. Policies: rows `in` need `payments.view`, rows `out` need `supplier_payments.view` (company term first). Audit on both tables. Permissions: the four payment codes.

**Decisions:** D7. No legal rule on cash limits, stamp duty or payment terms is encoded **[Verify]**. Discounting an LCN at the bank is left for the bank plan.

- [ ] **Step 1: Write failing tests** (C1: opening balance `250000` due `2025-01-01`; INV1 `30000` due `2025-03-31`; INV2 `228000` due `2025-05-10`):
  - `receivables_aging('2025-06-15')` → `d90_plus 250000` (165 days), `d61_90 30000` (76 days), `d31_60 228000` (36 days), total `508000`
  - cash `30000` on `2025-06-16` allocated to INV1 → status `cleared`, number `1`, cash ledger `+30000`; aging on `2025-06-16` → total `478000`
  - LCN `228000`, number `'LCN-1'`, due `2025-07-31`, allocated to INV2 → status `recorded`; aging → total `250000`, `pending_instruments 228000`; `instruments_due('2025-07-31')` → `1` row. An LCN without a due date → `invalid_event`
  - `set_payment_status(LCN, 'bounced', '2025-08-02')` → allocation released; aging on `2025-08-02` → INV2 back, in `d61_90` (84 days), `pending_instruments 0`
  - `cleared` → `deposited` → `invalid_transition`; cancelling the cash payment → cash ledger `−30000` (`reversal`), INV1 open again
  - payment `10000`, allocate `10001` → `over_allocated`; allocate to another customer's invoice → `partner_mismatch`; `300000` on the opening balance → `over_allocated`
  - transfer `50000` with no allocation → `unallocated_centimes 50000`, `total_open` unchanged
  - a posted credit note of `10000` on INV1 → INV1 open `20000`
  - suppliers: invoice `120000` + opening `500000` → `payables_aging` total `620000`; cheque out `120000` allocated → `500000`, `pending_instruments 120000`; cash out above the register balance → `insufficient_cash`
  - office: records a customer payment; `record_supplier_payment` → `forbidden_role`; `select` on `payments` → only `in` rows. Checker → `0` rows. `update payments set amount_centimes …` as `app_owner` → `immutable_row`. B → `not_found`. Four probes.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
- [ ] **Step 5:** Commit `feat(db): payments, allocations, receivables and payables aging`.

### Task 13: Expenses by photo, other project costs, monthly TVA summary

**Files:**
- Create: `db/migrations/0031_expenses_and_vat_summary.sql`
- Modify: `db/src/permissions.ts`, `db/test/permission-matrix.test.ts`, `db/test/cost-tables-meta.test.ts` (`COST_TABLES` + `expenses`), `db/test/audit.test.ts`
- Test: `db/test/expenses.test.ts`, `db/test/vat-summary.test.ts`

**Interfaces — produces:**
- `expense_categories(id, company_id, name, icon not null, active)` — readable by every member (picked by picture); written with `expenses.confirm`
- `expenses(id, company_id, client_event_id, number, year, status app.proposal_doc_status, check_reason, photo_path not null, ai_proposal_id, sent jsonb, category_id, supplier_id null, expense_date, total_centimes, vat_centimes, vat_rate_bp null, paid_from text check (paid_from in ('cash','bank')), cash_register_id, project_id null, proposed_by, decided_by, decided_at)` — SELECT policy `expenses.view`; confirmed rows immutable except `project_id`
- `app.propose_expense(p_client_event_id uuid, p_photo_path text, p_ai_proposal_id uuid, p_fields jsonb) returns uuid` — `expenses.draft` (shop-safe); unreadable content → `needs_check` / `unreadable`, what was sent kept in `sent`
- `app.confirm_expense(p_expense_id uuid, p_fields jsonb) returns integer` — `expenses.confirm`; keys `total_centimes, vat_centimes, vat_rate_bp, expense_date, category_id, supplier_id, paid_from, cash_register_id, project_id`; `0 ≤ vat ≤ total` else `invalid_amount`; cash → cash ledger (`expense`, `−`); project open; `app.reject_expense(p_expense_id uuid) returns void`
- `app.assign_cost_to_project` accepts `'expense'`
- `app.project_actuals` restated: `other_centimes` = confirmed supplier-invoice lines without an item on the project (invoices `+`, credit notes `−`) + confirmed expenses on the project, each on the company basis (TTC, or total − VAT under `ht`); total and margin follow
- `app.vat_summary(p_year integer, p_month integer) returns table (side text, source text, vat_rate_bp integer, base_ht_centimes bigint, vat_centimes bigint)` — `vat.view`; by document date; `collected`: posted invoices and credit notes (credit notes negative) per line rate; `deductible`: confirmed supplier invoices, supplier credit notes and expenses per printed rate (NULL when not known); opening balances excluded
- `app.vat_settled_summary(p_year integer, p_month integer) returns table (side text, vat_centimes bigint)` — `vat.view`; by the day money was really in or out (cash / transfer: `paid_on`; cheque / LCN: the day it became `cleared`); VAT share of each allocation = `round(allocation × document VAT / document total)`, the allocation that finishes the document takes the remainder; expenses on their date
- Permissions `expenses.draft / view / confirm`, `vat.view`. Audit on `expenses`, `expense_categories`.

**Decisions:** D7 — both tables are neutral reports; nothing here says which one is declared **[Verify]**. An expense is paid on the spot (cash or bank); an unpaid bill is a supplier invoice.

- [ ] **Step 1: Write failing tests:**
  - driver proposes (photo, `{total_centimes: 24000, vat_centimes: 4000}`) → `proposed`; cash unchanged; driver `select` → `0` rows; same `client_event_id` → `1` row; no photo → `invalid_event`; `total_centimes: 'abc'` → `needs_check` / `unreadable`
  - admin confirms, paid from a register holding `100000`, on PRJ → number `1`; register `76000`; VAT `24001` on `24000` → `invalid_amount`; onto a closed project → `project_closed`; a rejected expense counts nowhere
  - **Project.** Estimate-fixture project (materials `207000`, labour `70000`), accepted at `600000` with VAT `100000`; expense `24000` / `4000`, line `'Transport'` `6000` / `1000`, supplier credit-note line `1200` / `200`, all on the project → `other_centimes 28800`, `total_cost_centimes 305800`, `gross_margin_centimes 194200`, `gross_margin_bp 3884`. The same three documents on a basis-`ht` company → `other_centimes 24000`
  - a project with no such documents: `project_actuals` unchanged (`277000`, `4460` bp at sale `500000`)
  - **TVA by date**, `vat_summary(2025, 3)`: invoice `25000 / 5000` and credit note `8333 / 1667` in March → rows (`collected`, `invoice`, `2000`, `25000`, `5000`) and (`collected`, `credit_note`, `2000`, `−8333`, `−1667`); supplier invoice `120000` / `20000` printed rate `2000` → (`deductible`, `supplier_invoice`, `2000`, `100000`, `20000`); expense `24000` / `4000` without rate → (`deductible`, `expense`, NULL, `20000`, `4000`); `vat_summary(2025, 2)` → `0` rows; the opening balances appear nowhere
  - **TVA by payment**: an invoice of `30000` (VAT `5000`) paid `15000` cash on `2025-04-05` and `15000` by cheque received in April and cleared on `2025-05-03` → `vat_settled_summary(2025, 4)` `collected 2500`; `(2025, 5)` `collected 2500`; had the cheque bounced → May has no row
  - office → `forbidden_role` on both summaries; `set_role_permissions(X, {vat.view})` returns also `sales.view`, `purchases.view`, `expenses.view` and their own requirements; four probes
  - meta: `expenses` in `COST_TABLES` with its FK
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS. **Allowed test edits:** none in `projects.test.ts` / `vat.test.ts` (their projects have no other costs); if an amount there moves, stop.
- [ ] **Step 5:** Commit `feat(db): expenses by photo, other project costs, TVA summary`.

### Task 14: Documentation and full verification

**Files:** Modify `db/README.md`, `STATUS.md`; propose (do not apply without the lead) a dated note in the design doc §6.4 / §6.5 and in `PROJECT.md` "Current job"

- [ ] **Step 1:** `db/README.md`: migrations table `0018`–`0031`; the 44-code catalogue and template table (D8); D2 "what a job costs"; document / status table (D3); numbering and date rule (D5); Checker gate (D6); new error codes; the four lists with their new entries; **remove the "Plan 3 to-do" items that are done** and keep "redacted audit view" under the accountant-export plan; add the **[Verify] register** below as a pilot gate ("no real invoice before every row is confirmed and `invoice_mention_rules.verified` is true").
- [ ] **Step 2:** `STATUS.md`: Plan 3 built; open questions; the waiting list for Ali and the accountant.
- [ ] **Step 3:** From `db/`: `npx vitest run` and `npx tsc --noEmit`; paste the passed / skipped counts as printed.
- [ ] **Step 4 (Postgres 16, Docker):** full suite from an empty database, `0001`–`0031`; `numbering.concurrent`; and write the three new two-connection tests (skipped on PGlite): two `post_invoice` calls in one series get consecutive numbers and neither is `backdated` wrongly; two cash payments out of one register cannot take it below `0`; two allocations on one invoice cannot exceed its open amount. Record the output in the README.
- [ ] **Step 5:** Commit `docs(db): commercial documents`.

---

## [Verify] register (nothing below is confirmed; each has one home)

| Point | Home in the code | Who confirms |
|---|---|---|
| ICE shape (15 digits; any check digit) | `app.is_valid_ice` | accountant / official source |
| Mandatory invoice mentions, seller and buyer | rows of `invoice_mention_rules` (`verified = false`) | accountant (CGI) |
| Numbering: continuous series, date order, per-year reset, printed format, separate series for credit notes | D5, `post_invoice`, `post_credit_note` | accountant |
| VAT rates in force | `vat_rates` — per company, none seeded | accountant |
| VAT rounding: per line or per total by rate; HT-first or TTC-first | `app._line_amounts` | accountant |
| Wording required on a VAT-exempt line | `invoice_lines.vat_exemption_note` | accountant |
| VAT regime (declared on invoicing or on payment), when purchase VAT is deductible | not encoded; `vat_summary` and `vat_settled_summary` are both given | accountant |
| Cash payments: any ceiling, any stamp duty on cash-settled invoices | not encoded | accountant |
| Legal payment terms and late-payment penalties | not encoded (`due_date` is typed or customer terms) | accountant / lawyer |
| E-invoicing: UBL profile, required fields, unit codes, signature, dates | UBL mapping in Task 10, `units.ubl_code` | official decree |
| Cost basis `ht` for the pilot | `companies.cost_basis` (Plan 2b) | accountant, before the first stock entry |
| How long documents must be kept | not encoded (nothing is ever deleted) | accountant |

## Self-review

- **Coverage of the brief.** Review to-do: revaluation + reversal → Task 2; freeze at close + finished goods → Task 3; batch split → Task 4; close / cancel + blocks → Task 5; numbering by invoice date, no backdating → Task 10. Buying → Tasks 6–8. Sales → Tasks 6, 9, 10. Payments, aging, cash, expenses, TVA → Tasks 11–13. Permissions, sensitive columns, audit → each task + D8. The redacted audit view from the to-do list moves to the accountant-export plan (it has no reader before that).
- **Each Review Focus line has its test** in the task named beside it.
- **Cost:** none. No new package, service or API call.
- **Suggested review stops:** after Task 5 (to-do list closed, old numbers proven unchanged), after Task 8 (buying), after Task 10 (invoicing), after Task 13.
- **Risks:**
  1. **Size.** 14 migrations, about 25 new tables, about 70 functions — roughly Plan 2 and 2b together. Build in the four blocks above; do not start a block with the previous one red.
  2. **Legal rules are provisional.** The plan makes invoices *structurally* safe (numbering, immutability, checks) but the mention list, ICE rule and VAT rounding are placeholders until the accountant signs the register. A real invoice before that is the design's anti-goal.
  3. **D2 is a simplification.** An item that is both bought and made is treated as made (its deliveries never add job cost). A job that sells made-to-stock goods shows their cost only if the owner assigns the run. Good enough for a workshop pilot; revisit with the distributor phase.
  4. **Receipt price vs invoice price.** Stock is valued at the receipt price, then corrected by a revaluation when the invoice differs. If the goods are already used, the difference is stored on the invoice line and is in no job's cost. The last purchase price (estimates) stays the receipt's.
  5. **A closed run is frozen.** A tap entered later on another run that overlaps it no longer re-splits the closed run, so one worker-hour can count 1.5 times across the two runs. Rare (late taps already need approval); visible in `run_step_totals`.
  6. **Exact-mirror reversal can be refused** after the stock was partly used. The message is a code; the office needs a screen path "adjust + revalue" (UI plan).
  7. **`post_stock_movement` is restated a fourth time** (0006, 0011, 0016, now split in two). Take the body from `0016`, change nothing but what Task 2 lists; the untouched `stock.test.ts` and `vat.test.ts` are the proof.
  8. **Concurrency is untested on PGlite** (invoice series, cash balance, allocations). Task 14 Step 4 is not optional before the pilot.
  9. **Self-approval is allowed** on text checks, and supplier legal changes block nothing. Both are choices for a small pilot; both are one-line rules to tighten later.
- **Not in this plan:** see the header; plus advance / deposit invoices, discounts as their own line type, LCN discounting at the bank, credit limits, sales statistics and dashboard queries, PDFs and printed number formats.

## Questions only Ali can answer

1. **Prices on quotes and invoices:** does the pilot type prices **with VAT inside** (what the plan sets by default) or **without VAT**, with VAT added at the bottom? It is one switch per company, but it must be right before the first quote.
2. **Who does what, out of the box:** *office* = sales, invoices, customer payments; *admin* = buying, supplier payments, expenses, cash box control, VAT sheet (because buying shows purchase prices, which office does not see today). OK, or should office do buying too?
3. **A cheque or LCN not yet cashed:** the plan counts the invoice as paid but shows the amount apart as "waiting at the bank", and puts the invoice back as owed if it bounces. Is that how you want to see it, or should it stay "owed" until the bank pays?
4. **Who is the Checker at the pilot, and who is the accountant** who will confirm the legal list (invoice mentions, ICE, VAT rounding and regime)? No real invoice should go out before that list is signed.
