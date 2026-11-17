# Plan 2 — Data Core (phase 1a: tenancy, numbering, stock, production memory, estimate, projects, audit) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the database core that every phase-1a screen will sit on: companies and roles with strict isolation, gap-free document numbers, stock valued at CMUP, the production memory (runs, step taps, material usage proposed then confirmed), the deterministic cost estimate, project budget vs. actuals, and an audit trail. Every rule is proven by a test with hand-computed numbers.

**Architecture:** One package `db/`. Plain PostgreSQL SQL migrations in `db/migrations/` applied in order by a small TypeScript runner. Tables live in schema `public`; helper and business functions live in schema `app`. The server connects as a low-privilege role (`app_user`) and sets who is asking with `set_config('app.user_id' | 'app.company_id' | 'app.device_id', …, true)` per transaction; Row Level Security reads these through `app.current_user_id()` / `app.current_company_id()`. Ledger tables (stock movements, counters, audit) are written **only** through `app.*` functions. Tests run the real migrations on an in-process Postgres (PGlite), so no Docker is needed.

**Tech Stack:** Node 24, TypeScript (strict), `@electric-sql/pglite` (0.5.x at time of writing), Vitest, `tsx`. Optional, only for the fallback / concurrency run: `pg` + Docker `postgres:16`.

**Spec:** `docs/2026-11-16-ai-erp-morocco-design.md` (§0 no-reading rule and field classes; §5.7 money; §6.1 production memory and estimate; §6.2 stock; §6.5 only as "later"; §6.11 project history; §7 RLS, numbering, audit, testing; §7.1 roles and trust; §7.2 offline rules; §8 entities; §9 phase 1a).

**Not in this plan (comes in Plan 3 — commercial documents):** suppliers, customers, purchase orders / receipts / supplier invoices, quotes, sales orders, delivery notes, invoices, credit notes, payments, opening balances for money, expenses, manual bank balance, TVA. Also not here: the API layer, login/PIN/lockout, photo storage, the AI calls themselves, offline sync transport, dashboards. This plan only gives them tables and functions to stand on.

## Global Constraints

- **Hosting-neutral.** Migrations use only standard PostgreSQL 16 features. No Supabase-only objects (`auth.uid()`, `auth.users`, `storage.*`). Hosting is still an open gate (spec §9); nothing here depends on the answer.
- **PGlite is not Postgres 16 and has one connection.** Task 1 records the real `server_version` it embeds **[Verify in Task 1]**. So: (a) no feature newer than PG 16 in migrations; (b) true concurrency cannot be tested on PGlite — the concurrency test in Task 3 runs only against Docker `postgres:16` and **must pass once before the pilot**. Installing Docker needs Ali's OK.
- **Money:** `bigint` centimes, MAD only, column names end in `_centimes`. No `float`, no `money` type. Quantities: `numeric(14,3)` in the item's base unit. Rounding: half away from zero (`round()` on `numeric`), once per line; totals are sums of rounded lines.
- **Isolation:** every table has `company_id uuid not null` and RLS enabled, except the allowlist `users`, `schema_migrations`. Policies are written `TO app_user` only (default deny for every other role). `app_user` owns no table, has no `BYPASSRLS`, and has **no DELETE grant anywhere** (rows are deactivated, never deleted).
- **Server is the only authority (spec §7.2).** Devices send drafts with a client-made `client_event_id uuid`; the same id sent twice gives one row. The server never drops a draft: if a draft fails a check it is stored with `needs_check = true` and a `check_reason` code. Numbers, costs, `server_at` and stock are set by the server only.
- **Who may confirm (spec §7.1):** only `owner` and `office` confirm or post. `worker`, `warehouse`, `rep`, `driver` create drafts only. `checker` reads everything in this plan and writes nothing. **Costs and profit are owner-only [Ali, 2026-11-17]:** stock values, cost estimates, budgets, margins and project profit are readable by `owner` only. `office` may **write** employee hourly costs (setup/payroll) but cannot read estimates, budgets, margins, stock values or project profit; `checker` cannot read any of them. Audit log and AI log: owner only.
- **`SECURITY DEFINER` functions** always `SET search_path = app, public, pg_temp`, always filter by `app.current_company_id()` themselves, and each one has a cross-company test.
- **Errors are codes, not sentences** (the UI turns them into a picture and a sound, spec §0): `raise exception` with the message set to one of `not_member`, `forbidden_role`, `insufficient_stock`, `no_conversion`, `already_decided`, `run_not_closable`, `budget_frozen`, `immutable_row`, `migration_changed`.
- **Photos:** stored as a `*_photo_path text` key; where files live is decided with hosting. Items, products and steps cannot exist without a photo (`not null`) — spec §0.
- **Time:** `timestamptz`. Every device event stores `device_at` and `server_at` (spec §7.2).
- **No Moroccan legal fact is encoded here.** Legal number format, invoice mentions and whether gap-free numbering is legally required for each document type are **[Verify]** and belong to Plan 3; this plan only provides the counter.
- Installs stay inside `db/`. No secrets in the repo. No paid API call anywhere in this plan.

## Review Focus

1. **Company A sees or changes company B's data** → every table returns 0 rows across companies; pointing `app.company_id` at a company without a membership gives 0 rows and blocked writes; a meta-test fails if any new table lacks RLS. (Task 2; meta-test re-run in every later task)
2. **A document number is skipped or given twice** → a rolled-back transaction gives its number back; 20 parallel callers get exactly 1..20. (Task 3)
3. **Stock goes below zero or stock value drifts by centimes** → issue beyond the level at that location is refused with nothing written; issuing the last unit takes the whole remaining value so value ends at exactly 0. (Task 5)
4. **Offline replay or a worker posting stock** → same `client_event_id` twice = one row; a `worker` calling confirm gets `forbidden_role` and stock does not move. (Task 6)
5. **Estimate built from the wrong inputs** → abnormal runs are left out, price is the last purchase price (not CMUP), an item missing from a run counts as 0 for that run. (Task 7)

---

### Task 1: Package scaffold + migration runner + test harness (proves PGlite is good enough)

**Files:**
- Create: `db/package.json`, `db/tsconfig.json` (`strict: true`), `db/vitest.config.ts`, `db/README.md` (how to run; Docker fallback), `.gitattributes` at repo root (`*.sql text eol=lf`)
- Create: `db/src/db.ts`, `db/src/migrate.ts`, `db/src/testing.ts`
- Create: `db/migrations/0001_roles_and_context.sql`
- Test: `db/test/pglite-capabilities.test.ts`, `db/test/migrate.test.ts`

**Interfaces — produces:**
- `interface Db { exec(sql: string): Promise<void>; query<T>(sql: string, params?: unknown[]): Promise<T[]>; close(): Promise<void> }`
- `openPglite(): Promise<Db>` (in-memory); `openPg(url: string): Promise<Db>` (only loaded when `TEST_DATABASE_URL` is set)
- `migrate(db: Db, dir: string): Promise<string[]>` — returns the versions it applied; table `schema_migrations(version text primary key, name text, checksum text, applied_at timestamptz)`
- `createTestDb(): Promise<TestDb>`, `TestDb = { db: Db; asAdmin<T>(fn: (q: Db['query']) => Promise<T>): Promise<T>; asUser<T>(ctx: { userId: string; companyId: string; deviceId?: string }, fn: (q: Db['query']) => Promise<T>): Promise<T> }` — `asUser` opens a transaction, runs `SET LOCAL ROLE app_user` and the three `set_config(…, true)` calls, then `fn`
- SQL (0001): roles `app_owner` (owns everything, never used at runtime) and `app_user` (`NOLOGIN NOBYPASSRLS`); schema `app`; `app.current_user_id() returns uuid`, `app.current_device_id() returns uuid` — read `current_setting('app.user_id' | 'app.device_id', true)`, empty or missing → `NULL`

- [ ] **Step 1:** Create package files; `npm i -D typescript vitest tsx @types/node @electric-sql/pglite` inside `db/`. Verify `npx tsc --version` prints a version.
- [ ] **Step 2: Write failing capability tests** (raw PGlite, no migrations) — this is the go / no-go for PGlite:
  - `SHOW server_version` returns a value → print it and write it into `db/README.md`
  - `CREATE ROLE t_user NOLOGIN`; table `t(id int, tenant text)` with rows `(1,'a'),(2,'b')`; `ENABLE ROW LEVEL SECURITY`; policy `tenant = current_setting('app.tenant', true)`; `GRANT SELECT`; inside a transaction `SET LOCAL ROLE t_user` + `set_config('app.tenant','a',true)` → `select count(*)` = `1`; after the transaction ends → count = `2` (role and setting did not leak)
  - same role, no setting → count = `0`
  - a `plpgsql` function that `raise exception 'boom'` → the query rejects with a message containing `boom`
  - a `SECURITY DEFINER` function owned by the creator, called as `t_user`, can count all `2` rows
  - `select gen_random_uuid()` returns a uuid; `percentile_cont(0.5) within group (order by x)` over `1,2,4` = `2`; `UNIQUE NULLS NOT DISTINCT` rejects a second `(1, NULL)`
- [ ] **Step 3:** `npx vitest run test/pglite-capabilities.test.ts` → all must PASS as written (they test PGlite, not our code). **If any fails: stop, do not work around it.** Switch the harness to Docker `postgres:16` through `openPg` (ask Ali before installing Docker) and note it in the README.
- [ ] **Step 4: Write failing tests** (`migrate.test.ts`), using a temp folder of tiny migrations:
  - two files `0001_a.sql`, `0002_b.sql` → `migrate` returns `['0001','0002']`; second call returns `[]`
  - `0002` contains a syntax error → rejects; `0001` stays applied, nothing from `0002` exists (each file is one transaction)
  - an applied file edited afterwards → rejects with `migration_changed`
  - same file with `\r\n` instead of `\n` → **not** treated as changed (checksum is sha256 of the LF-normalised text; the repo sits on Windows + OneDrive)
  - after `createTestDb()`: `app.current_user_id()` is `NULL` with no setting, and equals the uuid passed to `asUser`
- [ ] **Step 5:** Run → FAIL. Implement `db.ts`, `migrate.ts`, `testing.ts`, `0001`. Run → PASS. `npx tsc --noEmit` clean.
- [ ] **Step 6:** Commit `feat(db): migration runner, PGlite test harness, session context`.

### Task 2: Tenancy — companies, users, memberships, enrolled devices, isolation

**Files:** Create `db/migrations/0002_tenancy.sql`, `db/src/seed.ts`; Test `db/test/tenancy.test.ts`, `db/test/rls-meta.test.ts`

**Interfaces:**
- Consumes: `createTestDb`, `asUser`, `asAdmin`, `app.current_user_id()` (Task 1)
- Produces (SQL):
  - `type app.member_role as enum ('owner','office','checker','worker','warehouse','rep','driver')`
  - `companies(id uuid pk, name text, overhead_bp integer not null default 0, created_at)`; here the company's own `id` plays the part of `company_id`
  - `users(id uuid pk, display_name text, face_photo_path text, is_shop_account boolean not null default false, active boolean)` — global table (one user, several companies)
  - `memberships(company_id, user_id, role app.member_role, active boolean, primary key (company_id, user_id))`
  - `enrolled_devices(id uuid pk, company_id, label text, user_id uuid null, enrolled_by uuid, enrolled_at, revoked_at timestamptz null)`
  - `app.current_company_id() returns uuid` — `STABLE SECURITY DEFINER`; returns the `app.company_id` setting **only if** an active membership exists for `(app.current_user_id(), that company)`, else `NULL`
  - `app.current_role() returns app.member_role` — role of that membership, else `NULL`
  - `app.require_role(variadic allowed app.member_role[]) returns void` — raises `not_member` or `forbidden_role`
  - Policy pattern for every later table: `USING (company_id = (select app.current_company_id()))` (the sub-select lets Postgres evaluate it once per query)
- Produces (TS): `seedCompany(t: TestDb, name: string): Promise<{ companyId: string; userIds: Record<'owner'|'office'|'checker'|'worker'|'warehouse'|'rep'|'driver', string>; deviceId: string }>`

**Decisions:** RLS is `ENABLE`d, not `FORCE`d: `app_owner` bypasses it so `SECURITY DEFINER` helpers can read `memberships` without recursion; the meta-test guards the other side (no table owned by `app_user`). A shared shop phone signs in as a **shop account** user (`is_shop_account`, role `worker` or `warehouse`); the face picked on screen is an *employee* recorded on each event — attribution, not security (spec §7.1) **[Call]**. Memberships and devices are written by `owner` only; users see only users who share their current company.

- [ ] **Step 1: Write failing tests** with companies `A` and `B` from `seedCompany`:
  - A's owner: `select count(*) from companies` = `1`; `memberships` = `7`; `enrolled_devices` = `1`
  - A's owner with `companyId` set to **B** (no membership there): `app.current_company_id()` is `NULL`; `companies`, `memberships`, `enrolled_devices` each return `0` rows
  - A's owner `update companies set name='x' where id = <B>` → `0` rows changed; `insert into memberships (company_id = B, …)` → rejected by RLS
  - A's `office` inserts a membership in A → rejected; A's `owner` → succeeds
  - a membership set `active = false` → that user's `app.current_company_id()` becomes `NULL`
  - a user with memberships in A and B sees only A's rows with `companyId = A`, only B's with `companyId = B`
  - `app.require_role('owner','office')` as A's worker → `forbidden_role`; with no context → `not_member`
  - `delete from memberships` as A's owner → permission denied
  - (`rls-meta.test.ts`) for every table in `public` except the allowlist: has column `company_id` (or is `companies`), `relrowsecurity = true`, at least one policy, owner is `app_owner`; `app_user` has `rolbypassrls = false` and no `DELETE` privilege on any table
- [ ] **Step 2:** `npx vitest run test/tenancy.test.ts test/rls-meta.test.ts` → FAIL.
- [ ] **Step 3:** Implement `0002` and `seed.ts`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(db): tenancy, roles and cross-company isolation`.

### Task 3: Gap-free document numbering

**Files:** Create `db/migrations/0003_numbering.sql`; Test `db/test/numbering.test.ts`, `db/test/numbering.concurrent.test.ts`

**Interfaces:**
- Consumes: Task 2
- Produces: `document_counters(company_id, doc_type text check (doc_type ~ '^[a-z_]+$'), year integer, last_number integer not null, primary key (company_id, doc_type, year))`; `app.next_document_number(p_company_id uuid, p_doc_type text, p_year integer) returns integer`

**Decisions:** One statement — `insert … on conflict (company_id, doc_type, year) do update set last_number = document_counters.last_number + 1 returning last_number` — which takes the row lock and holds it to the end of the caller's transaction. It is gap-free **only because** it is called inside the same transaction that inserts the document; so `EXECUTE` is revoked from `app_user` and only document-creating functions (`app.create_production_run`, `app.create_project`, later invoices) call it. `app_user` gets `SELECT` on counters for owner/office/checker, no writes. The caller passes the year (server date in Africa/Casablanca). How the number is printed on a legal document is Plan 3 **[Verify]**.

- [ ] **Step 1: Write failing tests** (called through `asAdmin`):
  - company A, `'production_run'`, `2026` → `1`, `2`, `3` on three calls
  - A, `'project'`, `2026` → `1`; A, `'production_run'`, `2027` → `1`; company B, `'production_run'`, `2026` → `1`
  - begin; call → `4`; rollback; call again → `4` (no gap)
  - `p_doc_type = 'Invoice 1'` → rejected by the check
  - through `asUser` (A's owner): `select app.next_document_number(…)` → permission denied; `update document_counters …` → permission denied; B's counters are not visible
  - (`numbering.concurrent.test.ts`, `describe.skipIf(!process.env.TEST_DATABASE_URL)`) 20 connections each open a transaction, call for A / `'production_run'` / `2030`, commit → results sorted equal `1..20`
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS (concurrent test reports *skipped*; say so, do not report it as passed).
- [ ] **Step 5:** Commit `feat(db): gap-free document numbering`.
- [ ] **Step 6 (needs Ali's OK for Docker):** run the concurrent test once against `postgres:16`; record the output in `db/README.md`.

### Task 4: Items, units and conversions, locations, batches

**Files:** Create `db/migrations/0004_catalog.sql`; Modify `db/src/seed.ts`; Test `db/test/catalog.test.ts`

**Interfaces:**
- Consumes: Task 2
- Produces:
  - `units(id, company_id, code text, icon text, unique (company_id, code))`
  - `items(id, company_id, code text, name text, photo_path text not null, base_unit_id uuid, min_qty_base numeric(14,3) null, tracks_batches boolean default false, active boolean, unique (company_id, code))`
  - `item_unit_conversions(company_id, item_id, unit_id, factor_to_base numeric(18,6) check (factor_to_base > 0), primary key (item_id, unit_id))`
  - `type app.location_kind as enum ('warehouse','vehicle','damaged')`; `locations(id, company_id, kind, name text, photo_path text, is_default boolean, active boolean)` — one default warehouse per company (partial unique index); exactly one `damaged` per company
  - `batches(id, company_id, item_id, batch_number text, expiry_date date null, unique (company_id, item_id, batch_number))`
  - `app.to_base_qty(p_item_id uuid, p_unit_id uuid, p_qty numeric) returns numeric(14,3)`
  - TS: `seedCatalog(t, companyId): Promise<{ wood: string; screw: string; piece: string; box: string; warehouse: string; vehicle: string; damaged: string }>` — `WOOD` (base unit `piece`), `SCREW` (base `piece`, `box` = `100` pieces)

**Decisions:** Composite foreign keys `(company_id, …)` so a row can never point at another company's item, unit or location. Setup tables are written by `owner`/`office`, read by every role of the company. Base unit conversion is implicit (factor 1).

- [ ] **Step 1: Write failing tests:**
  - insert an item without `photo_path` → rejected
  - `to_base_qty(SCREW, box, 2.5)` → `250.000`; `to_base_qty(SCREW, piece, 7)` → `7.000`; `to_base_qty(WOOD, box, 1)` → `no_conversion`
  - result with more than 3 decimals (factor `0.333333`, qty `1`) → `0.333`
  - A's worker can `select` items; `insert` → rejected; A's office insert → ok
  - an A conversion row pointing at a B item → rejected by the composite FK
  - second default warehouse in A → rejected; second `damaged` → rejected
  - duplicate `(item, batch_number)` → rejected
  - `rls-meta.test.ts` still passes with the 5 new tables
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(db): items, units, locations, batches`.

### Task 5: Stock movements, stock levels, CMUP

**Files:** Create `db/migrations/0005_stock.sql`; Test `db/test/stock.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 4
- Produces:
  - `type app.movement_type as enum ('opening','receipt','issue_production','return_production','transfer_out','transfer_in','adjustment','to_damaged')`
  - `stock_movements(id uuid pk, seq bigint generated always as identity, company_id, item_id, location_id, batch_id null, movement_type, qty_base numeric(14,3)` signed, never 0`, value_centimes bigint` signed`, source_type text, source_id uuid, transfer_id uuid null, project_id uuid null, occurred_at timestamptz, created_by uuid, created_at)` — append-only
  - `stock_levels(company_id, item_id, location_id, batch_id null, qty_base numeric(14,3) check (qty_base >= 0), unique nulls not distinct (item_id, location_id, batch_id))`
  - `item_costs(company_id, item_id primary key, total_qty_base numeric(14,3) check (>= 0), total_value_centimes bigint check (>= 0))`; view `item_cmup(item_id, cmup_centimes numeric)` = value / qty, `NULL` when qty is 0
  - `app.post_stock_movement(p_item_id uuid, p_location_id uuid, p_batch_id uuid, p_type app.movement_type, p_qty_base numeric, p_total_value_centimes bigint, p_source_type text, p_source_id uuid, p_project_id uuid default null, p_occurred_at timestamptz default now()) returns uuid` — `p_total_value_centimes` is required for inbound priced types (`opening`, `receipt`) and must be `NULL` for the rest (server values them at CMUP)
  - `app.transfer_stock(p_item_id, p_from_location_id, p_to_location_id, p_batch_id, p_qty_base numeric) returns uuid` (the `transfer_id`)
  - `app.item_last_purchase_price(p_item_id uuid) returns numeric` — `value_centimes / qty_base` of the newest `receipt` (highest `seq`); if none, the newest `opening`; else `NULL`
  - `app.low_stock_items() returns table (item_id uuid, qty_base numeric, min_qty_base numeric)`; `app.suggest_batches(p_item_id, p_location_id, p_qty_base) returns table (batch_id uuid, qty_base numeric)` — earliest expiry first (FEFO), no-expiry last

**Decisions:** CMUP is per company and item, across all locations (damaged included until a write-off flow exists). Inbound value is the **line total**, never a unit price, so no rounding on the way in. Outbound value = `round(qty × total_value / total_qty)`; **if the movement empties the item, value = all remaining value**. Returns from production come back at the current CMUP. Transfers write two rows with the same `transfer_id` and do not change `item_costs`. The function locks the `item_costs` row `FOR UPDATE` first, then the level row (fixed order, no deadlocks). `app_user` has no INSERT/UPDATE on the three tables; a trigger raises `immutable_row` on any UPDATE of `stock_movements` except a change of `project_id` alone (used by Task 8). Callable by `owner`/`office` directly; workers reach it only through confirmed documents.

- [ ] **Step 1: Write failing tests** (A's office unless said):
  - receipt WOOD `10` for `100000`; receipt `30` for `360000` → `item_costs` = `40` / `460000`; `cmup_centimes` = `11500`
  - issue `15` → movement `qty_base −15`, `value_centimes −172500`; left `25` / `287500`
  - SCREW: receipt `3` for `10000`; issue `1` → `−3333`, left `2` / `6667`; issue `2` → `−6667`, left `0` / `0`; `cmup_centimes` is `NULL`
  - issue `1` more SCREW → `insufficient_stock`; movement count and levels unchanged
  - WOOD: `25` in warehouse, `0` in vehicle → issue `1` from vehicle → `insufficient_stock`
  - `transfer_stock(WOOD, warehouse, vehicle, null, 4)` → levels `21` / `4`; two movements sharing a `transfer_id`; `item_costs` unchanged at `25` / `287500`
  - `receipt` with `p_total_value_centimes = NULL` → rejected; `issue_production` with a value given → rejected; `p_qty_base = 0` → rejected
  - `item_last_purchase_price(WOOD)` = `12000` (the second receipt), not `11500`; item with only an `opening` of `5` for `2500` → `500`; item with no movement → `NULL`
  - `update stock_movements set value_centimes = 1` as `app_owner` → `immutable_row`; A's worker calling `post_stock_movement` → `forbidden_role`; A's worker `select` on `stock_movements` → `0` rows; B's office sees none of A's rows
  - WOOD `min_qty_base = 30`, level `25` → listed by `low_stock_items()`; raise level to `30` → not listed
  - two batches (expiry `2027-01-31` qty `5`, `2026-12-31` qty `5`), `suggest_batches(…, 7)` → `2026-12-31` × `5`, then `2027-01-31` × `2`
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS (plus `rls-meta`).
- [ ] **Step 5:** Commit `feat(db): stock ledger with CMUP and negative-stock guard`.

### Task 6: Production memory — products, steps, runs, step events, material usage, AI proposals

**Files:** Create `db/migrations/0006_production.sql`; Modify `db/src/seed.ts`; Test `db/test/production.test.ts`

**Interfaces:**
- Consumes: Tasks 2–5 (`next_document_number`, `to_base_qty`, `post_stock_movement`)
- Produces (tables, all with `company_id`):
  - `employees(id, display_name, face_photo_path text not null, hourly_cost_centimes bigint not null check (>= 0), user_id uuid null, active)` — hourly cost entered by hand until payroll (spec §6.1)
  - `products(id, name, photo_path not null, active)`; `product_steps(id, product_id, position integer, name, photo_path not null, active, unique (product_id, position))`
  - `production_runs(id, number integer, year integer, product_id, quantity numeric(14,3) check (> 0), project_id uuid null, status app.run_status ('open','closed','cancelled'), is_abnormal boolean default false, abnormal_reason text, needs_check boolean default false, created_by, created_at, closed_by, closed_at, unique (company_id, year, number))`
  - `step_events(id, client_event_id uuid, run_id, step_id, employee_id, device_id, kind app.step_event_kind ('start','finish','auto_pause'), device_at timestamptz, server_at timestamptz default now(), hourly_cost_centimes bigint, needs_check boolean, check_reason text, unique (company_id, client_event_id))`
  - `ai_proposals(id, kind text, source_ref text, model text, input_tokens integer, output_tokens integer, cost_micro_usd bigint, payload jsonb, status app.proposal_status ('proposed','confirmed','rejected'), decided_by, decided_at, created_at)` — the log of every AI call (spec §7)
  - `material_usages(id, client_event_id uuid, run_id, item_id, location_id, batch_id null, direction app.usage_direction ('used','returned'), proposed_qty_base numeric(14,3), qty_base numeric(14,3), source app.usage_source ('ai_photo','tap_count'), photo_path text, ai_proposal_id uuid null, employee_id, device_id, status app.usage_status ('proposed','confirmed','rejected','needs_check'), check_reason text, decided_by, decided_at, stock_movement_id uuid null, unique (company_id, client_event_id))` — check: `source = 'ai_photo'` requires `photo_path` and `ai_proposal_id`
- Produces (functions):
  - `app.create_production_run(p_product_id uuid, p_quantity numeric, p_project_id uuid default null) returns uuid` — owner/office; number from `next_document_number(…, 'production_run', year)`
  - `app.record_step_event(p_client_event_id uuid, p_run_id uuid, p_step_id uuid, p_employee_id uuid, p_kind app.step_event_kind, p_device_at timestamptz) returns uuid` — any role; device from `app.current_device_id()`
  - `app.auto_pause_open_steps(p_at timestamptz) returns integer` — owner/office (the scheduler calls it at closing time)
  - `app.run_step_minutes(p_run_id uuid) returns table (step_id uuid, employee_id uuid, minutes numeric, labour_centimes bigint)`
  - `app.log_ai_proposal(p_kind text, p_source_ref text, p_model text, p_input_tokens integer, p_output_tokens integer, p_cost_micro_usd bigint, p_payload jsonb) returns uuid`
  - `app.propose_material_usage(p_client_event_id uuid, p_run_id uuid, p_item_id uuid, p_unit_id uuid, p_qty numeric, p_direction app.usage_direction, p_source app.usage_source, p_employee_id uuid, p_photo_path text default null, p_ai_proposal_id uuid default null, p_location_id uuid default null) returns uuid` — any role; default location = the default warehouse
  - `app.confirm_material_usage(p_usage_id uuid, p_qty_base numeric default null) returns app.usage_status`; `app.reject_material_usage(p_usage_id uuid) returns void` — owner/office
  - `app.set_run_abnormal(p_run_id uuid, p_is_abnormal boolean, p_reason text) returns void`; `app.close_production_run(p_run_id uuid) returns void` — owner/office
  - `app.list_employee_faces() returns table (id uuid, display_name text, face_photo_path text)` — for the worker's "pick your face" screen, no cost column
  - TS: `seedProduction(t, companyId): Promise<{ product: string; s1: string; s2: string; e1: string; e2: string }>` — `E1` = `6000` centimes/h, `E2` = `4000`

**Decisions:**
- A work interval is a `start` paired with the next `finish` or `auto_pause` for the same run, step and employee (by `device_at`). Durations use **device time** (offline drafts arrive late); `server_at` is kept beside it. An event with `device_at` more than 5 minutes after `server_at` is stored with `check_reason = 'clock_ahead'` **[Call]**.
- Drafts are never dropped: a `finish` with no open `start`, or an event on a closed run, is stored with `needs_check = true` (`'no_open_start'`, `'run_closed'`) and ignored by `run_step_minutes`.
- **Overlap split (spec §6.1):** when one employee has several intervals open at the same moment (any runs), each slice of time is divided evenly between them.
- `hourly_cost_centimes` is copied from the employee onto the `start` event by the server; `labour_centimes = round(minutes / 60 × that cost)` per interval. Later changes to the employee's cost do not rewrite history.
- Confirming a `used` line posts `issue_production` (`source_type 'material_usage'`), a `returned` line posts `return_production`, both carrying the run's `project_id`. If stock at that location is short, nothing is posted and the line becomes `needs_check` / `'insufficient_stock'` (spec §7.2 "to check" list). Confirming also marks the linked `ai_proposals` row `confirmed`. A decided line cannot be decided again.
- `close_production_run` needs: no open interval, no usage in `proposed` or `needs_check`. Only closed runs feed the estimate. Finished goods are **not** put into stock in this plan (see self-review).
- `employees` hourly cost: owner reads/writes; office writes and reads (needed for payroll setup); checker and all other roles see employees without the cost column (use a view or column grant). Test: checker selecting `hourly_cost_centimes` is denied.

- [ ] **Step 1: Write failing tests:**
  - `create_production_run(P, 2)` twice in 2026 → numbers `1`, `2`; as A's worker → `forbidden_role`
  - worker records `start` S1 by E1 at `08:00` and `finish` at `09:00` → `run_step_minutes` = `60`, `labour_centimes 6000`
  - the same `client_event_id` sent twice → same id returned, `count(*)` = `1`
  - overlap: E1 on run A `08:00–10:00` and run B `09:00–11:00` → A `90` minutes, B `90` minutes
  - `finish` with no `start` → row stored, `needs_check true`, `check_reason 'no_open_start'`, minutes unchanged
  - `start` at `16:00`, `auto_pause_open_steps('18:00')` → returns `1`; interval `120` minutes; run `needs_check = true`
  - event stores `device_id` from the session, `device_at` as sent, `server_at` not null
  - E1's cost changed to `9000` after the event → `labour_centimes` still `6000`
  - stock WOOD `40` / `460000`. Worker proposes `used` WOOD `4` pieces (`tap_count`) → status `proposed`, no stock movement. Office confirms → returns `confirmed`; movement `issue_production −4`, `−46000`; `stock_movement_id` set; level `36`
  - worker calls `confirm_material_usage` → `forbidden_role`; level unchanged
  - office confirms with `p_qty_base = 5` on a line proposed at `4` → `qty_base 5`, `proposed_qty_base 4`, movement `−5`
  - propose SCREW `2` `box` → `proposed_qty_base 200.000`
  - propose `used` WOOD `500`, confirm → returns `needs_check`, `check_reason 'insufficient_stock'`, no movement
  - `returned` WOOD `1`, confirm → `return_production +1` valued at current CMUP `11500`
  - confirm twice → `already_decided`; reject → status `rejected`, no movement
  - `ai_photo` usage without `photo_path` → rejected; with `log_ai_proposal(…)` id, after confirm → that proposal's status is `confirmed`
  - `close_production_run` with one `proposed` usage → `run_not_closable`; after deciding it → `closed`
  - B's office cannot confirm A's usage (not found); `list_employee_faces()` as worker returns `2` rows and has no cost column; worker `select` on `employees` → `0` rows
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS (plus `rls-meta`).
- [ ] **Step 5:** Commit `feat(db): production memory with draft events and confirmed usage`.

### Task 7: Estimate engine

**Files:** Create `db/migrations/0007_estimate.sql`, `db/test/fixtures/estimate.ts`; Test `db/test/estimate.test.ts`

**Interfaces:**
- Consumes: Task 5 (`item_last_purchase_price`), Task 6 (`production_runs`, `material_usages`, `run_step_minutes`, `employees`), `companies.overhead_bp`
- Produces:
  - `type app.cost_estimate as (n_runs integer, materials_centimes bigint, labour_centimes bigint, overhead_centimes bigint, total_centimes bigint, low_centimes bigint, high_centimes bigint, missing_price_item_ids uuid[])`
  - `app.estimate_product_cost(p_product_id uuid, p_qty numeric) returns app.cost_estimate` — owner only (test: office and checker calls are denied); `STABLE`; pure SQL/plpgsql, no AI
  - `app.estimate_product_lines(p_product_id uuid, p_qty numeric) returns table (kind text, ref_id uuid, median_per_unit numeric, unit_price_centimes numeric, amount_centimes bigint)` — `kind` = `'material'` (ref = item, per-unit quantity) or `'step'` (ref = step, per-unit minutes, price = hourly cost)
  - TS: `seedEstimateFixture(t, companyId): Promise<{ product: string; runIds: string[] }>` (the fixture below, reused by Task 8)

**Decisions (spec §6.1; statistics left to the builder in §10 — all [Call]):**
- Included runs: `status = 'closed'` and `is_abnormal = false`. `n_runs` = how many.
- Per run and item: net confirmed quantity (`used − returned`) ÷ run quantity. **An item absent from a run counts as 0 for that run.** Median = `percentile_cont(0.5)` across included runs. Items whose median is 0 are left out.
- Per run and step: total minutes (all employees) ÷ run quantity; median across included runs; active steps only.
- Material line = `round(median × p_qty × last purchase price)`. Step line = `round(median minutes × p_qty / 60 × rate)`, where rate = plain average of the **current** `hourly_cost_centimes` of the distinct employees who worked that step in the included runs.
- `overhead_centimes = round((materials + labour) × overhead_bp / 10000)`; `total = materials + labour + overhead`.
- Range: price every included run per unit with the same prices and rates; `p10` and `p90` = `percentile_cont(0.1 / 0.9)`; `low = round(p10 × p_qty × (1 + overhead_bp/10000))`, `high` likewise; then `low = least(low, total)`, `high = greatest(high, total)` so the total always sits inside the range.
- No included run → `n_runs 0`, all amounts `NULL`. An item with no purchase price → its id in `missing_price_item_ids` and all amounts `NULL` (never a silent zero).

**Fixture (hand-computed).** Prices: WOOD receipts `10` for `100000` then `60` for `720000` → last price `12000`; SCREW receipt `1000` for `50000` → `50`. `E1` `6000`/h does only S1; `E2` `4000`/h does only S2.

| Run | Qty | WOOD | SCREW | S1 min | S2 min | Per unit: wood / screw / S1 / S2 | Unit cost (centimes) |
|---|---|---|---|---|---|---|---|
| R1 | 2 | 4 | 40 | 60 | 120 | 2 / 20 / 30 / 60 | 24000 + 1000 + 3000 + 4000 = **32000** |
| R2 | 1 | 3 | 16 | 40 | 50 | 3 / 16 / 40 / 50 | 36000 + 800 + 4000 + 3333.33 = **44133.33** |
| R3 | 4 | 10 | 96 | 100 | 280 | 2.5 / 24 / 25 / 70 | 30000 + 1200 + 2500 + 4666.67 = **38366.67** |
| R4 (abnormal) | 1 | 9 | 100 | 300 | 300 | excluded | — |

Medians: wood `2.5`, screw `20`, S1 `30`, S2 `60`. p10 = `32000 + 0.2 × 6366.67 = 33273.33`; p90 = `38366.67 + 0.8 × 5766.67 = 42980.00`.

- [ ] **Step 1: Write failing tests:**
  - `estimate_product_cost(P, 10)`, overhead `0` → `n_runs 3`, `materials_centimes 310000` (wood `300000` + screw `10000`), `labour_centimes 70000` (S1 `30000` + S2 `40000`), `overhead_centimes 0`, `total_centimes 380000`, `low_centimes 332733`, `high_centimes 429800`, `missing_price_item_ids` empty
  - `estimate_product_lines(P, 10)` → 4 rows; wood row `median_per_unit 2.5`, `unit_price_centimes 12000`, `amount_centimes 300000`; S2 row `60`, `4000`, `40000`
  - `overhead_bp = 1000` → `overhead_centimes 38000`, `total_centimes 418000`, `low_centimes 366007`, `high_centimes 472780`
  - un-flag R4 (`set_run_abnormal(R4, false, null)`) → `n_runs 4` and `materials_centimes` ≠ `310000` (proves R4 was excluded before); flag it again → back to `380000`
  - WOOD's CMUP is not `12000` in the fixture, yet the wood line uses `12000`
  - add a GLUE usage of `1` in R1 only (price `2000`) → medians over 3 runs `0.5, 0, 0` → median `0` → no GLUE line, total unchanged
  - an item used in all runs but with no receipt → all amounts `NULL`, its id in `missing_price_item_ids`
  - product with no closed run → `n_runs 0`, `total_centimes NULL`
  - only R1 closed → `total_centimes = low_centimes = high_centimes = 320000`
  - A's worker → `forbidden_role`; B's office asking for A's product → `n_runs 0`
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(db): deterministic cost estimate with range`.

### Task 8: Projects, frozen budget, actuals, project link on cost documents

**Files:** Create `db/migrations/0008_projects.sql`; Test `db/test/projects.test.ts`, `db/test/cost-tables-meta.test.ts`

**Interfaces:**
- Consumes: Tasks 3, 5, 6, 7 and `seedEstimateFixture`
- Produces:
  - `projects(id, company_id, number integer, year integer, name text, photo_path text not null, status app.project_status ('draft','accepted','closed','cancelled'), sale_price_centimes bigint null, accepted_at, closed_at, created_by, unique (company_id, year, number))`
  - `project_budgets(project_id primary key, company_id, planned_sale_price_centimes bigint, planned_start date, planned_end date, frozen_at timestamptz null)`
  - `project_budget_lines(id, company_id, project_id, kind app.budget_line_kind ('material','labour','overhead','other'), item_id uuid null, step_id uuid null, planned_qty numeric(14,3)` (base units or minutes)`, planned_centimes bigint, n_runs integer null)`
  - Foreign keys added now on `stock_movements.project_id` and `production_runs.project_id` (columns exist since Tasks 5–6)
  - `app.create_project(p_name text, p_photo_path text) returns uuid` — number via `next_document_number(…, 'project', year)`
  - `app.add_estimate_to_budget(p_project_id uuid, p_product_id uuid, p_qty numeric) returns void` — copies `estimate_product_lines` (+ one `overhead` line) into the budget
  - `app.accept_project(p_project_id uuid, p_sale_price_centimes bigint) returns void` — sets `sale_price_centimes`, `planned_sale_price_centimes`, `status 'accepted'`, `frozen_at = now()`
  - `app.assign_run_to_project(p_run_id uuid, p_project_id uuid) returns void` — updates the run and the `project_id` of its stock movements (the only allowed change to a movement)
  - `type app.project_actuals as (materials_centimes bigint, labour_minutes numeric, labour_centimes bigint, other_centimes bigint, total_cost_centimes bigint, sale_price_centimes bigint, gross_margin_centimes bigint, gross_margin_bp integer)`; `app.project_actuals(p_project_id uuid) returns app.project_actuals`
  - `app.project_budget_totals(p_project_id uuid) returns table (kind app.budget_line_kind, planned_centimes bigint)`
  - TS constant `COST_TABLES = ['stock_movements','production_runs']` in the meta-test — **every later plan that adds a cost document (supplier invoice, expense, payslip line) must add its table here**

**Decisions:** All functions owner/office; `projects` readable by every role (workers pick a job by photo), budgets and actuals by owner/office/checker. Materials actual = `−sum(value_centimes)` of stock movements with that `project_id` (issues minus returns, at CMUP). Labour actual = sum of `run_step_minutes.labour_centimes` over the project's runs (snapshot costs). `other_centimes` is `0` until Plan 3 brings expenses and purchases. `gross_margin_bp = round(margin × 10000 / sale price)`, `NULL` without a sale price. The label stays "gross margin" (spec §6.13). A trigger raises `budget_frozen` on any insert, update or delete of budget rows once `frozen_at` is set — for every role, including `app_owner`. AI-proposed project assignment (spec §6.11) reuses `ai_proposals` + `assign_run_to_project`; the AI call itself is a later plan. Planned-vs-actual duration, money received and days late need Plan 3 data.

- [ ] **Step 1: Write failing tests:**
  - `create_project` twice in 2026 → numbers `1`, `2`; without photo → rejected
  - with the Task 7 fixture: `add_estimate_to_budget(PRJ, P, 10)` → `project_budget_totals` = material `310000`, labour `70000`, overhead `0`; lines carry `n_runs 3`
  - `accept_project(PRJ, 500000)` → `status 'accepted'`, `frozen_at` not null
  - after acceptance: update a budget line → `budget_frozen`; `add_estimate_to_budget` again → `budget_frozen`; delete a line as `app_owner` → `budget_frozen`
  - close a new, very different run of P (estimate changes) → `project_budget_totals` still `310000` / `70000`
  - actuals (in a second company seeded **without** the Task 7 fixture, so the numbers are clean): WOOD receipts `10` for `100000` + `30` for `360000` (stock `40` / `460000`, CMUP `11500`); run for PRJ: confirm `used` WOOD `20` (`−230000`), confirm `returned` WOOD `2` (`+23000`); E1 `300` minutes on S1, E2 `600` minutes on S2 → `materials_centimes 207000`, `labour_minutes 900`, `labour_centimes 70000`, `other_centimes 0`, `total_cost_centimes 277000`, `sale_price_centimes 500000`, `gross_margin_centimes 223000`, `gross_margin_bp 4460`
  - E1's hourly cost changed to `9000` afterwards → `labour_centimes` still `70000`
  - a run created without a project, with one confirmed usage of `−46000` → project actuals unchanged; `assign_run_to_project` → `materials_centimes` rises by `46000` and the movement's `project_id` is set
  - project with no sale price → `gross_margin_bp NULL`
  - A's worker → `project_actuals` gives `forbidden_role`, `select` on `project_budget_lines` gives `0` rows; B's office cannot see or assign to A's project
  - (`cost-tables-meta.test.ts`) each table in `COST_TABLES` has a `project_id` column with a foreign key to `projects`
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS (plus `rls-meta`).
- [ ] **Step 5:** Commit `feat(db): projects with frozen budget and actuals`.

### Task 9: Audit trail

**Files:** Create `db/migrations/0009_audit.sql`; Modify `db/README.md` (table list, how to run all tests, what is skipped); Test `db/test/audit.test.ts`

**Interfaces:**
- Consumes: all earlier tables
- Produces:
  - `audit_log(id bigint generated always as identity primary key, company_id, table_name text, row_id text, action text check (action in ('insert','update','delete')), old_row jsonb, new_row jsonb, user_id uuid, device_id uuid, at timestamptz default now())`
  - `app.audit_row() returns trigger` — `AFTER INSERT OR UPDATE OR DELETE … FOR EACH ROW`; reads `app.current_user_id()` / `app.current_device_id()`; skips an UPDATE that changes nothing
  - Attached to (TS constant `AUDITED_TABLES`): `companies`, `memberships`, `enrolled_devices`, `document_counters`, `employees`, `stock_movements`, `material_usages`, `production_runs`, `projects`, `project_budgets`, `project_budget_lines`

**Decisions:** `audit_log` is append-only for everyone: no INSERT/UPDATE/DELETE grant to `app_user` (rows come only from the trigger) and a trigger raises `immutable_row` on UPDATE/DELETE even for `app_owner`. Readable by owner/office/checker of the company. Step events are not audited (they are already an append-only log). Spec §7 asks for audit on financial, payroll and tender records: Plans 3+ must add their tables to `AUDITED_TABLES`.

- [ ] **Step 1: Write failing tests:**
  - A's office runs `accept_project(PRJ, 500000)` → an `audit_log` row for `projects`, `action 'update'`, `old_row->>'status' = 'draft'`, `new_row->>'status' = 'accepted'`, `user_id` = that office user, `company_id` = A
  - changing `employees.hourly_cost_centimes` `6000 → 9000` → one row with both values
  - a confirmed material usage → rows for `material_usages` (update) and `stock_movements` (insert), `device_id` filled when the session has one
  - an `update` that sets the same values → no new row
  - A's owner `update audit_log …` / `delete from audit_log` → permission denied; as `app_owner` → `immutable_row`
  - A's worker `select` on `audit_log` → `0` rows; B's owner sees none of A's rows
  - meta: every table in `AUDITED_TABLES` has the `audit_row` trigger
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Full check from `db/`: `npx vitest run` (report passed / skipped counts as printed) and `npx tsc --noEmit`. Update the README.
- [ ] **Step 6:** Commit `feat(db): audit trail on core records`.

---

## Self-review
- Coverage: §7 RLS + membership → Task 2; §7 numbering → Task 3; §6.2 stock, CMUP, batches, FEFO, low stock → Tasks 4–5; §6.1 production memory → Task 6; §6.1 estimate → Task 7; §6.11 + §8 project budget and project link → Task 8; §7 audit → Task 9; §7.1 who confirms and §7.2 drafts / two clocks → Tasks 2 and 6; §5.7 money → global constraint; §0 → photos required, errors as codes. §6.5 and all commercial documents → Plan 3, stated at the top.
- Each Review Focus line has its test in the task named beside it.
- Not proven by this plan: real concurrency (Task 3 Step 6 needs Docker `postgres:16`); behaviour on true Postgres 16 (PGlite embeds its own version — recorded in Task 1); performance with large data.
- **[Call]s for Ali or the lead to confirm:** shop phone = shop-account user; durations from device time with a 5-minute clock check; estimate labour rate = average current cost of the workers who did the step; range clamped around the total. (Settled: costs and profit are owner-only — Ali, 2026-11-17.)
- **Gaps in the spec, not decided here:** (1) finished products never enter stock — needed before delivery notes in Plan 3; (2) "Recipe version" (§8) has no defined behaviour — the estimate is computed live and frozen only inside a project budget; (3) no write-off rule for the `damaged` location, so damaged stock still counts in CMUP; (4) hosting gate (§9) is still open — this plan is neutral, Plan 3's file storage is not.
