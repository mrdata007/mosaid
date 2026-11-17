# Plan 2b — CEO-configurable roles with permissions, and VAT-inclusive amounts — Implementation Plan

## For Ali — 5 lines

1. **You make the roles.** Each company starts with 8 ready-made roles (owner, admin, office, checker, worker, warehouse, rep, driver). You can copy, rename and change them, and tick what each one may see or do (wage rates, purchase prices, stock value, profit, confirming, …).
2. **The owner role always has everything and cannot be changed or removed**, and a company can never be left without an owner. Only owners edit roles and people (you can make a second owner).
3. **A shared shop phone can only ever send drafts** — the system refuses to put wages, prices or confirming on a role used by a shop phone, even by mistake.
4. **Amounts include VAT.** Every purchase amount is stored with VAT inside, and the VAT part is kept beside it so the accountant can get the without-VAT figure. Stock cost, estimates and budgets use the with-VAT amount unless the company is switched to "without VAT" (for companies that get their VAT back).
5. **No new service, no monthly cost, nothing to install.** 6 tasks, database only. Every role change is written in the audit trail. Three questions for you are at the bottom.

---

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the fixed role enum (`app.member_role`, `app.require_role`, `app.current_role()`) with per-company roles that carry permissions from a fixed catalogue, without weakening Row Level Security or cross-company isolation; and make inbound amounts VAT-inclusive (TTC) with the VAT part stored beside them.

**Architecture:** Same package `db/`, same pattern as Plan 2. Five new migrations `0012`–`0016` on top of `0001`–`0011` (applied files are never edited — the runner raises `migration_changed`). Permission checks are one function, `app.has_permission(code)`, used in RLS policies, in `security_barrier` views and (through `app.require_permission(code)`) in `SECURITY DEFINER` functions. **The database grants to `app_user` do not get wider**: every sensitive column that is not granted today stays not granted; only the predicate changes from "role is in a list" to "role has this permission".

**Tech Stack:** unchanged (Node 24, TypeScript strict, PGlite 0.5.x, Vitest). No new dependency. No paid call.

**Decisions this plan implements:** `DECISIONS.md` rows of 2026-11-17 "Roles are set by the CEO (owner)" and "Amounts include VAT (costs stored TTC)". They replace row "Costs and profit are owner-only" and the README money rule "stored HT".

**Branch:** `feature/roles-and-vat` from `main` (Plan 2 is merged).

## Global Constraints

- All Plan 2 global constraints still hold (hosting-neutral PG 16 only, money in `bigint` centimes, no DELETE grant to `app_user`, errors are codes, `SECURITY DEFINER` sets `search_path` and filters the company itself).
- **Company isolation is never expressed through a permission.** Every policy keeps `company_id = (SELECT app.current_company_id())` as its first term; `app.has_permission` is only ever AND-ed to it. A meta-test enforces this.
- **Default deny.** A permission the role does not hold, an unknown code, an inactive role, no membership: all `false`. A permission added to the catalogue later is held by the owner role only until the CEO grants it.
- **Error code stays `forbidden_role`** for "your role does not allow this" (about 55 existing assertions and the UI picture depend on it). `not_member` unchanged. New codes: `unknown_permission`, `owner_role_locked`, `role_in_use`, `role_name_taken`, `draft_only_role`, `basis_locked`.
- **Templates reproduce today's behaviour exactly** for `office`, `checker`, `worker`, `warehouse`, `rep`, `driver`. That is why almost every existing test keeps passing untouched. Tests that must change are listed per task with the reason; no other test may be edited.
- **No Moroccan legal fact is encoded.** VAT is stored as an **amount in centimes** taken from the document, never as a rate. Rates, regimes and invoice mentions stay in Plan 3 **[Verify]**.
- Never claim a pass without the printed output. The concurrency test stays *skipped* on PGlite; say so.

## Review Focus

1. **Company A's role or permission leaks into company B** → a role id from B cannot be assigned in A (composite FK), B's owner editing A's role gets `not_found`, `has_permission` is `false` with the company pointed at B. (Tasks 1, 3)
2. **A sensitive column becomes readable by the wrong role** → meta-test: `app_user` has no SELECT on any column in `SENSITIVE_COLUMNS`; matrix test: for each template role and each guarded surface, expected allow / deny. (Tasks 2, 4)
3. **A check is forgotten in the switch** → `DROP FUNCTION app.current_role()` without `CASCADE` fails if a policy or view still uses it; meta-test fails on any function body that still contains `require_role` or `current_role`, and on any permission literal missing from the catalogue. (Task 2)
4. **The CEO locks himself out, or someone promotes himself** → owner role cannot be edited, deactivated or stripped; last active owner cannot be moved to another role; only owners write roles and memberships. (Task 3)
5. **A shared shop phone gets cost data** → a role with a shop-account member refuses non-draft permissions, and a shop account refuses a non-draft role. (Task 3)
6. **VAT silently changes stock value** → with VAT `0` and basis `ttc` every Plan 2 number is unchanged; basis cannot change once the company has stock movements. (Task 5)

## Design decisions (answers to the five design questions)

### D1. Data model

- `permissions` — global, read-only catalogue (fixed list; the same list lives in `db/src/permissions.ts`, a test keeps them equal). Columns: `code text primary key`, `requires text[] not null default '{}'` (permissions that are added automatically with it), `shop_safe boolean not null default false` (may sit on a shared-shop-phone role).
- `company_roles(id, company_id, name, template_key text null, is_owner boolean, draft_only boolean, active, created_at)` — `unique (company_id, id)`, unique `(company_id, lower(name))`, **exactly one `is_owner` role per company** (partial unique index + trigger).
- `role_permissions(company_id, role_id, permission_code)` — PK `(role_id, permission_code)`, FK `(company_id, role_id) → company_roles(company_id, id)`, FK `permission_code → permissions`. The owner role has **no rows**: `is_owner` means "everything", so it can never be incomplete.
- `memberships.role_id uuid not null`, FK `(company_id, role_id) → company_roles(company_id, id)`. One role per member per company. Column `memberships.role` and type `app.member_role` are dropped.

**Catalogue (22 codes)** and what each one replaces:

| Code | Guards (today's rule) | requires | shop_safe |
|---|---|---|---|
| `company.edit` | `companies` name update (owner) | | |
| `devices.manage` | enrol / revoke devices (owner) | | |
| `catalog.edit` | units, items, conversions, locations, batches, products, steps — write (owner, office) | | |
| `numbering.view` | `document_counters` read (owner, office, checker) | | |
| `stock.view_movements` | `stock_movements` rows, quantities only (owner, office, checker, warehouse) | | yes |
| `stock.post` | `post_stock_movement`, `transfer_stock` (owner, office) | `stock.view_movements` | |
| `stock_value.view` | `item_costs`, `item_cmup`, all rows of `stock_movement_values` (owner) | `purchase_prices.view` | |
| `purchase_prices.view` | `item_last_purchase_price`; `stock_movement_values` rows of type `receipt` / `opening` (owner) | | |
| `employees.view` | `employees` rows without cost (owner, office, checker) | | |
| `employees.edit` | `employees` insert / update, not the cost (owner, office) | `employees.view` | |
| `wages.view` | view `employee_costs` (owner, office) | `employees.view` | |
| `wages.edit` | `app.set_employee_hourly_cost` — new (owner, office) | `wages.view` | |
| `production.draft` | `record_step_event`, `propose_material_usage`, `log_ai_proposal` (all but checker) | | yes |
| `production.manage` | `create_production_run`, `set_run_abnormal`, `close_production_run`, `auto_pause_open_steps` (owner, office) | | |
| `production.confirm` | `confirm_material_usage`, `reject_material_usage`, `decide_step_event` (owner, office) | | |
| `sale_prices.view` | view `project_sale_prices` (owner, office, checker) | | |
| `projects.manage` | `create_project`, `accept_project` (owner, office) | `sale_prices.view` | |
| `projects.assign_run` | `assign_run_to_project` (owner) | | |
| `costs.view` | estimate, `run_step_minutes`, budgets read, `project_actuals`, `project_budget_totals`, `company_overhead_bp` (owner) | `wages.view`, `purchase_prices.view`, `sale_prices.view` | |
| `costs.edit` | `set_company_overhead_bp`, `add_estimate_to_budget`, budget lines write (owner) | `costs.view` | |
| `ai_log.view` | `ai_proposals` read (owner) | | |
| `audit.view` | `audit_log` read (owner) | `costs.view`, `stock_value.view` | |

*Managing roles* and *managing members* are **not in the catalogue on purpose**: they are hard-wired to `app.is_owner()` — see D5.

Why `requires`: an estimate line shows the purchase price and the hourly rate, and the audit log holds old and new wage and value columns. Granting `costs.view` or `audit.view` without those would be a leak the CEO cannot see; so the system adds them and shows them ticked.

**Template roles** (created for every company by `app.create_template_roles`; the CEO edits copies or the templates themselves, except `owner`):

| Template | draft_only | Permissions |
|---|---|---|
| `owner` | | everything (`is_owner`) |
| `admin` | | all of `office` + `purchase_prices.view` **[Ali's example; question 1]** |
| `office` | | `catalog.edit`, `numbering.view`, `stock.view_movements`, `stock.post`, `employees.view`, `employees.edit`, `wages.view`, `wages.edit`, `production.draft`, `production.manage`, `production.confirm`, `sale_prices.view`, `projects.manage` |
| `checker` | | `numbering.view`, `stock.view_movements`, `employees.view`, `sale_prices.view` |
| `worker` | yes | `production.draft` |
| `warehouse` | yes | `production.draft`, `stock.view_movements` |
| `rep` | | `production.draft` |
| `driver` | | `production.draft` |

Templates are a starting copy. Changing a template in a later migration does not touch companies that already exist.

**Device-only roles.** A shop phone signs in as a shop-account user (`users.is_shop_account`) with a membership, exactly as today. New rule: a role marked `draft_only` may hold only `shop_safe` permissions, and a shop-account user may hold only a `draft_only` role. Both sides are enforced by triggers, so no path (function, direct insert, later plans) can put wages or confirming on a shared phone. "Pick your face" stays attribution, not security (spec §7.1). Rep and driver have their own login, so their templates are not forced to `draft_only`; the CEO may give a trusted driver more.

### D2. How checks work (no weaker RLS)

- `app.has_permission(p_code text) returns boolean` — `STABLE SECURITY DEFINER`. True only if `app.current_company_id()` is not null **and** the member's role is active **and** (`is_owner` or a `role_permissions` row exists). Looked up per query, so a change by the CEO applies on the user's next request (nothing cached in a token).
- `app.require_permission(p_code text) returns void` — raises `not_member`, `unknown_permission` (code not in the catalogue), or `forbidden_role`. `app.require_member()` raises `not_member` only. `app.is_owner() returns boolean`.
- **Rows:** RLS policies become `company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('…'))`. The sub-select is evaluated once per query, as today.
- **Columns:** PostgreSQL column grants belong to the database role (`app_user`), not to the app role, so they cannot follow a per-company setting. Mechanism (already used by Plan 2, kept): the sensitive column is **never granted** to `app_user`; it is read only through (a) a `security_barrier` view owned by `app_owner` that filters company + `has_permission`, or (b) a `SECURITY DEFINER` function that calls `require_permission`. Sensitive columns: `employees.hourly_cost_centimes`, `step_events.hourly_cost_centimes`, `stock_movements.value_centimes` and `vat_centimes`, `projects.sale_price_centimes` and `sale_vat_centimes`, `companies.overhead_bp` and `cost_basis`.
- **Functions:** the 25 business functions keep their bodies; only the guard line changes (D3).

### D3. Migration path

| Migration | What | State after |
|---|---|---|
| `0012_permissions` | catalogue, `company_roles`, `role_permissions`, `memberships.role_id` (nullable, backfilled), `has_permission` / `require_permission` / `require_member` / `is_owner` / `my_permissions`, `create_template_roles`. **Additive only.** | old checks still run on `memberships.role`; all 155 tests pass unchanged |
| `0013_permission_checks` | every policy, view and function switched; `role_id` made `NOT NULL`; `role`, `app.member_role`, `app.require_role`, `app.current_role()` dropped; last-owner guard moved to `is_owner` | the switch |
| `0014_role_management` | role API, guardrails, audit on role tables | CEO can configure |
| `0015_wage_write` | wage rate written only through a function behind `wages.edit` | wages split from employee setup |
| `0016_vat` | `cost_basis`, VAT part on inbound movements and sale price | TTC |

How the switch is written (Task 2): policies with `ALTER POLICY … USING (…) WITH CHECK (…)`; views with `CREATE OR REPLACE VIEW … WITH (security_barrier = true)` (same columns, so owner and grants stay); functions by **rewriting the guard line in place** — a `DO` block walks a fixed list `(function signature, permission code)`, takes `pg_get_functiondef(oid)`, replaces `app.require_role(…)` with `app.require_permission('code')`, **raises unless exactly one replacement was made**, and executes it. Reason: restating 25 full bodies by hand (about 1,000 lines, several of them already superseded in `0011`) risks copying an old version; the in-place rewrite guarantees the body is the one in force and the assertions make it fail loudly. `CREATE OR REPLACE` keeps owner and EXECUTE grants.

### D4. VAT

- **Stored:** on each inbound priced stock movement (`opening`, `receipt`) the **TTC line total** and the **VAT part** inside it (`vat_centimes`, `0 ≤ vat ≤ total`). HT is always derived: `total − vat`. On a project: `sale_price_centimes` is TTC, plus `sale_vat_centimes`.
- **Company setting** `companies.cost_basis`: `'ttc'` (default) or `'ht'`. `'ht'` is for companies that recover their VAT; the accountant confirms which one applies **[Verify with accountant before the pilot]**.
- **What uses what:**

| Figure | Uses |
|---|---|
| Movement `value_centimes`, CMUP, stock value | cost basis: TTC total by default; `total − vat` when basis is `ht` |
| Last purchase price → estimate, budget lines | same basis (it is `value_centimes / qty` of the last receipt) |
| Labour, overhead | no VAT; overhead is a % on top of materials + labour as before |
| Project actual cost | sum of movement values + labour → same basis |
| Sale price shown | TTC as typed |
| **Gross margin** | `(sale_price − sale_vat) − total cost`. VAT charged to the customer is owed to the state and is never profit. With no VAT on the sale this is simply sale price − cost. **[Call — question 3]** |
| Accountant export (Plan 3) | TTC, VAT and HT per source line, from the stored pair |

- `cost_basis` can be changed only while the company has **no stock movement** (`basis_locked` otherwise). Changing it later needs the value-only revaluation movement already on the Plan 3 to-do list.
- Existing data: no production data exists; existing rows get `vat_centimes = 0`, basis `ttc`, so every hand-computed number in Plan 2's tests is unchanged.

### D5. Guardrails

- **Who edits roles and people: owners only**, hard-wired (`app.is_owner()`), not a grantable permission. A grantable "manage roles" lets its holder tick everything for himself; a grantable "manage members" lets him move himself into a stronger role. If Ali wants to delegate later, add it then with the rule "may only give what you hold yourself". The CEO can already create a **second owner** by assigning the owner role.
- **Owner role is locked:** cannot be renamed away from `is_owner`, deactivated, made `draft_only`, or given / stripped permission rows (`owner_role_locked`). No second `is_owner` role.
- **Last owner guard stays**, now on `company_roles.is_owner`: the last active owner cannot be moved to another role, deactivated (membership or user) or deleted (`last_owner`).
- A role with active members cannot be deactivated (`role_in_use`); an inactive role grants nothing.
- **Audit:** `company_roles` and `role_permissions` join `AUDITED_TABLES` (`memberships` is already there), so every create / rename / tick / untick / reassignment is logged with user, device and time. Readable by owners and by roles the CEO gives `audit.view`.
- PIN re-entry before editing roles belongs to the login plan (spec §7.1); noted there, not built here.

---

### Task 1: Permission catalogue, company roles, `has_permission` (additive)

**Files:**
- Create: `db/migrations/0012_permissions.sql`, `db/src/permissions.ts`
- Modify: `db/src/seed.ts`; `db/test/rls-meta.test.ts` (allowlist + sanity list)
- Test: `db/test/permissions.test.ts`

**Interfaces:**
- Consumes: `app.current_user_id()`, `app.current_company_id()`, `createTestDb`, `asUser`, `asAdmin`
- Produces (SQL):
  - `permissions(code text primary key check (code ~ '^[a-z_]+\.[a-z_]+$'), requires text[] not null default '{}', shop_safe boolean not null default false)` — the 22 rows of D1; RLS on, one `SELECT` policy `USING (true)` `TO app_user`; no write grant
  - `company_roles(id uuid pk, company_id, name text check (btrim(name) <> ''), template_key text null, is_owner boolean not null default false, draft_only boolean not null default false, active boolean not null default true, created_at, unique (company_id, id))`; unique index `(company_id, lower(name))`; partial unique index `(company_id) where is_owner`; check `not (is_owner and draft_only)`
  - `role_permissions(company_id, role_id, permission_code text references permissions, primary key (role_id, permission_code), foreign key (company_id, role_id) references company_roles (company_id, id))`
  - `memberships.role_id uuid null` + FK `(company_id, role_id) → company_roles (company_id, id)`; backfilled from `role::text = template_key`
  - `app.has_permission(p_code text) returns boolean`; `app.require_permission(p_code text) returns void`; `app.require_member() returns void`; `app.is_owner() returns boolean`; `app.my_permissions() returns text[]` (all codes for an owner; for the client to choose which tiles to show) — all granted to `app_user`
  - `app.create_template_roles(p_company_id uuid) returns void` — **not** granted to `app_user`; idempotent; the migration calls it for every existing company
  - Policies: `company_roles` and `role_permissions` — `SELECT` for `company_id = current company AND app.is_owner()`; no write grant (written by Task 3 functions)
- Produces (TS): `PERMISSIONS: readonly { code: string; requires: readonly string[]; shopSafe: boolean }[]`; `TEMPLATE_ROLES: Record<Role, readonly string[]>`; `seedCompany` now returns `userIds` for 8 roles (adds `admin`) and `roleIds: Record<Role, string>`; it calls `app.create_template_roles` and writes **both** `role` and `role_id` (until Task 2; the `admin` user gets `role = 'office'` for now)

**Decisions:** `permissions` is global like `users`, so it joins the meta-test `ALLOWLIST` with a comment (no tenant data, read-only). `has_permission` on an unknown code returns `false`; `require_permission` raises `unknown_permission` so a typo in a function cannot pass silently.

- [ ] **Step 1: Write failing tests** (companies `A`, `B`):
  - `select count(*) from permissions` = `22`; the set of codes, `requires` and `shop_safe` equals `PERMISSIONS` exactly
  - after `seedCompany`: A has `8` roles, one `is_owner`; `role_permissions` for A's `office` equals `TEMPLATE_ROLES.office`; for `owner` → `0` rows
  - A's owner: `has_permission('audit.view')` = `true`, and `true` for every code in the catalogue; `has_permission('nope.nope')` = `false`; `require_permission('nope.nope')` → `unknown_permission`
  - A's office: `has_permission('wages.view')` = `true`, `('costs.view')` = `false`; A's admin: `('purchase_prices.view')` = `true`, `('costs.view')` = `false`; A's worker: `('production.draft')` = `true`, `('stock.post')` = `false`
  - A's office with `companyId = B` → `has_permission('wages.view')` = `false`, `require_permission('wages.view')` → `not_member`; no context → `not_member`
  - office's role set `active = false` (as admin) → `has_permission('wages.view')` = `false`
  - `my_permissions()` as A's checker = the 4 checker codes, sorted
  - a membership in A pointing at a B `role_id` → rejected by the composite FK
  - second `is_owner` role in A → rejected; A's office `select` on `company_roles` → `0` rows; A's owner → `8`; B's owner sees none of A's
  - as A's owner: `insert into role_permissions …` → permission denied; `select app.create_template_roles(…)` → permission denied
  - `create_template_roles(A)` a second time (as admin) → still `8` roles
  - `rls-meta.test.ts` passes with the 3 new tables
- [ ] **Step 2:** `npx vitest run test/permissions.test.ts test/rls-meta.test.ts` → FAIL.
- [ ] **Step 3:** Implement `0012`, `permissions.ts`, seed change.
- [ ] **Step 4:** Full `npx vitest run` → PASS. **Allowed test edits:** `tenancy.test.ts` membership count `7 → 8` (new `admin` template user); `rls-meta.test.ts` allowlist. Nothing else.
- [ ] **Step 5:** Commit `feat(db): permission catalogue, company roles, has_permission`.

### Task 2: Switch every check from role lists to permissions; drop the enum

**Files:**
- Create: `db/migrations/0013_permission_checks.sql`
- Modify: `db/src/seed.ts` (stop writing `role`); tests listed in Step 4
- Test: `db/test/permission-meta.test.ts`

**Interfaces:**
- Consumes: Task 1
- Produces:
  - Policies altered (company term unchanged, role term replaced): `companies_update` → `company.edit`; `memberships_insert` / `_update` → `app.is_owner()`; `enrolled_devices_insert` / `_update` → `devices.manage`; `document_counters_select` → `numbering.view`; `units` / `items` / `item_unit_conversions` / `locations` / `batches` / `products` / `product_steps` `_insert` / `_update` → `catalog.edit`; `stock_movements_select` → `stock.view_movements`; `item_costs_select` → `stock_value.view`; `employees_select` → `employees.view`; `employees_insert` / `_update` → `employees.edit`; `ai_proposals_select` → `ai_log.view`; `project_budgets_select`, `project_budget_lines_select` → `costs.view`; `project_budget_lines_insert` / `_update` → `costs.edit`; `audit_log_select` → `audit.view`
  - Views replaced (same columns): `employee_costs` → `wages.view`; `project_sale_prices` → `sale_prices.view`; `stock_movement_values` → `stock_value.view` **or** (`movement_type in ('receipt','opening')` and `purchase_prices.view`)
  - Functions, guard line rewritten in place (D3). Fixed list:
    - `costs.view`: `company_overhead_bp()`, `run_step_minutes(uuid)`, `estimate_product_lines(uuid, numeric)`, `estimate_product_cost(uuid, numeric)`, `project_actuals(uuid)`, `project_budget_totals(uuid)`
    - `costs.edit`: `set_company_overhead_bp(integer)`, `add_estimate_to_budget(uuid, uuid, numeric)`
    - `stock.post`: `post_stock_movement(…10 args…)`, `transfer_stock(uuid, uuid, uuid, uuid, numeric)`
    - `purchase_prices.view`: `item_last_purchase_price(uuid)`
    - `production.manage`: `create_production_run(uuid, numeric, uuid)`, `set_run_abnormal(uuid, boolean, text)`, `close_production_run(uuid)`, `auto_pause_open_steps(timestamptz)`
    - `production.draft`: `record_step_event(…)`, `propose_material_usage(…)`, `log_ai_proposal(…)`
    - `production.confirm`: `confirm_material_usage(uuid, numeric)`, `reject_material_usage(uuid)`, `decide_step_event(uuid, boolean)`
    - `projects.manage`: `create_project(text, text)`, `accept_project(uuid, bigint)`
    - `projects.assign_run`: `assign_run_to_project(uuid, uuid)`
    - `app.require_member()`: `list_employee_faces()`
  - `app.assert_company_has_owner`, `app.tg_memberships_keep_owner`, `app.tg_users_keep_owner` rewritten to join `company_roles` on `is_owner`; triggers `memberships_keep_owner_upd` / `_del` dropped and recreated on `UPDATE OF role_id, active, company_id` (the old trigger names column `role`, so it must go before the column)
  - `memberships.role_id` → `NOT NULL`; grants `INSERT (company_id, user_id, role_id, active)`, `UPDATE (role_id, active)`
  - Dropped, **without `CASCADE`**, in this order: `app.require_role(app.member_role[])`, `app.current_role()`, column `memberships.role`, type `app.member_role`
  - TS: `SENSITIVE_COLUMNS` in `permission-meta.test.ts` — later plans must add every new cost, wage or price column that must not be granted

**Decisions:** No behaviour change for the six old roles — this task is a pure re-expression, proven by the existing suite. Two deliberate widenings, both from Ali's decision: `admin` exists, and receipt / opening values can be shown to a role with `purchase_prices.view` only. Old `audit_log` rows for `memberships` keep their `role` key (history is not rewritten).

- [ ] **Step 1: Write failing tests** (`permission-meta.test.ts`):
  - no function in schema `app` has `require_role` or `current_role(` in `pg_proc.prosrc`; `to_regprocedure('app.current_role()')` is `NULL`; type `app.member_role` does not exist; `memberships` has no column `role`
  - every literal found by `/(?:has|require)_permission\('([^']+)'\)/` in all `app` function bodies, all policy expressions (`pg_get_expr(polqual / polwithcheck)`) and all view definitions is a code in `permissions`
  - every policy on a `public` table except `permissions` and `users` contains `app.current_company_id()` in its `USING` or `WITH CHECK` text (company term never replaced by a permission)
  - for each `(table, column)` in `SENSITIVE_COLUMNS` = `employees.hourly_cost_centimes`, `step_events.hourly_cost_centimes`, `stock_movements.value_centimes`, `projects.sale_price_centimes`, `companies.overhead_bp`: `has_column_privilege('app_user', …, 'SELECT')` is `false`
  - every other `*_centimes` column that `app_user` **can** select sits on a table whose `SELECT` policy contains `has_permission(` (expected: `item_costs`, `project_budgets`, `project_budget_lines`); a new one without it fails
  - A's admin: `select value_centimes from stock_movement_values` returns the receipt and opening rows only; A's owner: all rows; A's office: `0` rows
  - A's admin `item_last_purchase_price(WOOD)` → the price; A's office → `forbidden_role`
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `0013`. The `DO` block must raise (and so roll the migration back) if any listed function does not contain exactly one `app.require_role(` call.
- [ ] **Step 4:** Full `npx vitest run` → PASS. **Allowed test edits, each with its reason in the commit body:**
  - `tenancy.test.ts`, `owner-guards.test.ts`, `audit.test.ts`: statements that write `memberships.role` now write `role_id` (column dropped); `require_role('owner','office')` assertions become `require_permission('stock.post')` (function dropped). Expected outcomes stay the same.
  - any `::app.member_role` cast in tests or seed removed.
  - No assertion on `forbidden_role`, `permission denied`, row counts or amounts may change. If one does, stop: a template or a mapping is wrong.
- [ ] **Step 5:** `npx tsc --noEmit` clean. Commit `feat(db): permission checks replace fixed roles`.

### Task 3: Role management for the CEO, with guardrails and audit

**Files:**
- Create: `db/migrations/0014_role_management.sql`
- Modify: `db/test/audit.test.ts` (`AUDITED_TABLES` + 2 tables)
- Test: `db/test/roles.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2, `app.audit_row()`
- Produces (all `SECURITY DEFINER`, all start with `app.is_owner()` else `forbidden_role`, all scoped to `app.current_company_id()`; a role of another company → `not_found`):
  - `app.create_role(p_name text, p_copy_from uuid default null, p_draft_only boolean default false) returns uuid` — copies the permissions (and `draft_only`) of `p_copy_from`; copying the owner role → `owner_role_locked`
  - `app.rename_role(p_role_id uuid, p_name text) returns void`
  - `app.set_role_permissions(p_role_id uuid, p_codes text[]) returns text[]` — replaces the whole set; adds everything in `requires` (transitively); returns the final sorted list
  - `app.set_role_active(p_role_id uuid, p_active boolean) returns void`
  - `app.set_member_role(p_user_id uuid, p_role_id uuid) returns void`
  - `app.list_roles() returns table (id uuid, name text, template_key text, is_owner boolean, draft_only boolean, active boolean, permissions text[], members integer)`
  - Triggers (hold for every write path, including direct ones): `company_roles` — owner role locked; `role_permissions` — no rows on the owner role, `draft_only` role accepts only `shop_safe` codes; `memberships` — a `users.is_shop_account` member needs a `draft_only` role, and the target role must be active
  - Audit triggers: `company_roles` (row id = `id`), `role_permissions` (row id = `role_id:permission_code`)

**Decisions:** owners only (D5). `set_role_permissions` deletes and inserts as `app_owner` inside the function; `app_user` still has no DELETE anywhere. Role names are free text shown in the office text layer; on picture screens a role is shown by the faces of its members (UI plan). Names unique per company, case-insensitive.

- [ ] **Step 1: Write failing tests:**
  - **Ali's example.** Owner: `create_role('Chef atelier')`, `set_role_permissions(…, {wages.view, purchase_prices.view})` → returns `{employees.view, purchase_prices.view, wages.view}`. `set_member_role(X, that role)`. As X: `select hourly_cost_centimes from employee_costs` → `2` rows; `item_last_purchase_price(WOOD)` → a number; `estimate_product_cost(P, 1)` → `forbidden_role`; `select * from item_costs` → `0` rows. A second role "Opérateur" with `{production.draft}` → `employee_costs` `0` rows, `item_last_purchase_price` → `forbidden_role`
  - untick: `set_role_permissions(Chef atelier, {})` → X's next `employee_costs` read returns `0` rows (same session, new transaction)
  - `set_role_permissions(R, {costs.view})` → result contains `wages.view`, `purchase_prices.view`, `sale_prices.view`, `employees.view`
  - `set_role_permissions(R, {nope.nope})` → `unknown_permission`, role unchanged
  - `create_role('Bureau 2', office)` → same permission set as `office`; `create_role('x', ownerRole)` → `owner_role_locked`; `create_role('OFFICE')` → `role_name_taken`
  - owner role: `set_role_permissions(owner, {})`, `set_role_active(owner, false)`, and a direct `update company_roles set is_owner = false` as `app_owner` → each `owner_role_locked`; `rename_role(owner, 'Patron')` → ok
  - last owner: `set_member_role(the only owner, office)` → `last_owner`; with a second owner assigned first → succeeds; then the remaining one → `last_owner`
  - A's office and A's admin calling each of the five write functions → `forbidden_role`; A's admin `update memberships set role_id = <owner role> where user_id = <self>` → `0` rows changed
  - B's owner: `set_role_permissions(<A role>, …)` → `not_found`; `set_member_role(<A user>, <B role>)` → `not_found`; `set_member_role(<B user>, <A role>)` → `not_found`
  - `set_role_active(worker, false)` with an active member → `role_in_use`; after moving the member → ok, and `set_member_role(…, that role)` → rejected
  - shop phone: `set_role_permissions(worker, {production.draft, wages.view})` → `draft_only_role`; a shop-account user moved to `office` → `draft_only_role`; `create_role('Dépôt 2', warehouse)` is `draft_only`
  - `list_roles()` as owner → `8` + created rows with member counts; as office → `forbidden_role`
  - audit: after `set_role_permissions` that adds one code and removes one → one `insert` and one `delete` row for `role_permissions`, `user_id` = the owner; `set_member_role` → a `memberships` `update` row with old and new `role_id`
  - meta: both new tables are in `AUDITED_TABLES` and carry the trigger
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS (plus `rls-meta`, `permission-meta`).
- [ ] **Step 5:** Commit `feat(db): owner-managed roles with lockout and shop-phone guards`.

### Task 4: Wage write split and the permission matrix

**Files:**
- Create: `db/migrations/0015_wage_write.sql`
- Modify: `db/src/seed.ts` (unchanged API; seeds still write the cost as admin); `db/test/production.test.ts`, `db/test/audit.test.ts` (cost writes)
- Test: `db/test/permission-matrix.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3
- Produces:
  - `employees.hourly_cost_centimes` gets `DEFAULT 0`; `INSERT` and `UPDATE` on that column revoked from `app_user`
  - `app.set_employee_hourly_cost(p_employee_id uuid, p_centimes bigint) returns void` — `wages.edit`; `p_centimes` NULL or `< 0` → `invalid_amount`; another company's employee → `not_found`
  - TS: `MATRIX` — one row per guarded surface (one probe query per code, 22 in all) with the expected result for each of the 8 template roles, generated from `TEMPLATE_ROLES`

**Decisions:** today one check ("owner / office write employees") covers both the face and the wage; with separate `employees.edit` and `wages.edit` the wage needs its own door. A function is used (not a column trigger) so the write is explicit and audited by the existing `employees` trigger.

- [ ] **Step 1: Write failing tests:**
  - role with `employees.edit` only: inserts an employee (cost `0`), `update employees set display_name` ok, `update employees set hourly_cost_centimes = 1` → permission denied, `set_employee_hourly_cost` → `forbidden_role`
  - role with `wages.edit`: `set_employee_hourly_cost(E1, 9000)` → `employee_costs` shows `9000`; audit row with old `6000` and new `9000`; `-1` → `invalid_amount`; B's employee → `not_found`
  - `permission-matrix.test.ts`: for every template role and every surface, the probe gives exactly the expected allow / deny (`forbidden_role`, `0` rows or `permission denied` as listed in `MATRIX`); the matrix has a row for **every** code in `PERMISSIONS` (a new permission without a probe fails)
  - same matrix for a custom role holding **one** permission at a time: that probe is allowed, all probes not in its `requires` closure are denied
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
  **Allowed test edits:** in `production.test.ts` / `audit.test.ts`, office or owner statements that set `hourly_cost_centimes` by `INSERT` / `UPDATE` now call `app.set_employee_hourly_cost` (column write revoked). Amounts and audit expectations unchanged.
- [ ] **Step 5:** Commit `feat(db): wage write behind wages.edit, permission matrix test`.

### Task 5: VAT-inclusive amounts

**Files:**
- Create: `db/migrations/0016_vat.sql`
- Test: `db/test/vat.test.ts`; Modify `db/test/permission-meta.test.ts` (`SENSITIVE_COLUMNS`)

**Interfaces:**
- Consumes: Tasks 2–4, `app.post_stock_movement`, `app.accept_project`, `app.project_actuals`
- Produces:
  - `type app.cost_basis as enum ('ttc','ht')`; `companies.cost_basis app.cost_basis not null default 'ttc'` (not granted to `app_user`)
  - `app.company_cost_basis() returns app.cost_basis` — any member (it only says how amounts are typed); `app.set_company_cost_basis(p_basis app.cost_basis) returns void` — `costs.edit`; raises `basis_locked` if the company has any `stock_movements` row
  - `stock_movements.vat_centimes bigint not null default 0 check (vat_centimes >= 0)` — not granted; added as a column of view `stock_movement_values`
  - `app.post_stock_movement(…same 10 parameters…, p_vat_centimes bigint default 0) returns uuid` — old 10-argument function dropped, guard `stock.post`. For `opening` / `receipt`: `p_total_value_centimes` is the **TTC line total**; require `0 ≤ p_vat_centimes ≤ p_total_value_centimes` else `invalid_movement`; stored `vat_centimes = p_vat_centimes`; `value_centimes = total` (basis `ttc`) or `total − vat` (basis `ht`). Other types: `p_vat_centimes` must be `0`
  - `projects.sale_vat_centimes bigint not null default 0` (not granted; added to view `project_sale_prices`); `project_budgets.planned_sale_vat_centimes bigint not null default 0`
  - `app.accept_project(p_project_id uuid, p_sale_price_centimes bigint, p_sale_vat_centimes bigint default 0) returns void` — old signature dropped; `0 ≤ vat ≤ price` else `invalid_amount`
  - `app.project_actuals` type gains `sale_vat_centimes bigint`; `gross_margin_centimes = (sale_price − sale_vat) − total_cost`; `gross_margin_bp = round(margin × 10000 / (sale_price − sale_vat))`, `NULL` when that base is `NULL` or `0`

**Decisions:** D4. The ledger stays single-valued (one `value_centimes`, one CMUP) — no parallel HT ledger. HT for the accountant is derived from the stored TTC + VAT pair on source lines. Outbound movements carry `vat_centimes = 0`; their value follows the CMUP, which already sits on the company's basis. VAT is an amount from the document; no rate is stored here.

- [ ] **Step 1: Write failing tests** (fresh company, basis `ttc` unless said):
  - `company_cost_basis()` = `ttc` for a new company; worker can call it; `set_company_cost_basis('ht')` as office → `forbidden_role`
  - receipt WOOD `10` for `120000` with VAT `20000` → movement `value_centimes 120000`, `vat_centimes 20000`; `item_cmup` = `12000`; `item_last_purchase_price` = `12000`
  - second company set to `ht` **before** any movement: same receipt → `value_centimes 100000`, `vat_centimes 20000`, CMUP `10000`, last purchase price `10000`
  - after that receipt: `set_company_cost_basis('ttc')` → `basis_locked`
  - receipt with VAT `120001` on total `120000` → `invalid_movement`; negative VAT → `invalid_movement`; `issue_production` with `p_vat_centimes = 5` → `invalid_movement`
  - receipt called with the old 10 arguments (no VAT) → `vat_centimes 0`, value = total (every Plan 2 stock number unchanged)
  - issue `4` WOOD after the `ttc` receipt → `value_centimes −48000`, `vat_centimes 0`
  - estimate on basis `ttc`: wood line `unit_price_centimes` equals the TTC unit price `12000`
  - project: actual cost `277000` (Plan 2 Task 8 fixture numbers), `accept_project(PRJ, 600000, 100000)` → `sale_price_centimes 600000`, `sale_vat_centimes 100000`, `gross_margin_centimes 223000`, `gross_margin_bp 4460`
  - `accept_project(PRJ2, 500000)` (no VAT) → margin as in Plan 2 (`223000`, `4460`); `accept_project(…, 500000, 500001)` → `invalid_amount`
  - `app_user` cannot select `stock_movements.vat_centimes`, `projects.sale_vat_centimes`, `companies.cost_basis` (added to `SENSITIVE_COLUMNS`); a role with `purchase_prices.view` reads `vat_centimes` of receipts through `stock_movement_values`
  - B's owner cannot change A's basis; audit has a `companies` row for the basis change
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Full run → PASS.
  **Allowed test edits:** `projects.test.ts` assertions that compare the whole `project_actuals` row gain `sale_vat_centimes: 0` (new field). No amount changes.
- [ ] **Step 5:** Commit `feat(db): VAT-inclusive amounts with VAT part and company cost basis`.

### Task 6: Documentation and full verification

**Files:** Modify `db/README.md`, `STATUS.md`; propose (do not apply without the lead) a dated note in `docs/2026-11-16-ai-erp-morocco-design.md` §7.1 and `PROJECT.md` "Current job"

- [ ] **Step 1:** `db/README.md`: migrations table `0012`–`0016`; replace section "Cost visibility (owner only)" with the permission catalogue and template table (D1); replace the "Money rule" paragraph with D4; add error codes; add "lists later plans must keep up to date": `PERMISSIONS` + `MATRIX`, `SENSITIVE_COLUMNS`; rule for later plans: **never write a role name in SQL — add a permission**; update the "choices worth knowing" lines that say "owner only".
- [ ] **Step 2:** `STATUS.md`: close the three waiting items now settled (office reading wages, office seeing purchase prices, HT money rule) and add the open questions below.
- [ ] **Step 3:** From `db/`: `npx vitest run` and `npx tsc --noEmit`; paste the passed / skipped counts as printed.
- [ ] **Step 4 (Docker, already approved by Ali):** full suite + `numbering.concurrent` against `postgres:16`; record the output in the README. This is the first run of `0012`–`0016` on the real target version — `ALTER POLICY`, `pg_get_functiondef` rewrite and `security_barrier` views must behave the same there.
- [ ] **Step 5:** Commit `docs(db): roles, permissions and VAT`.

---

## Self-review

- **Coverage:** Q1 data model → D1, Tasks 1 and 3; Q2 mechanism → D2, Task 2 (+ meta-tests); Q3 migration path → D3, per-task "allowed test edits"; Q4 VAT → D4, Task 5; Q5 guardrails → D5, Task 3.
- **Each Review Focus line has its test** in the task named beside it.
- **Cost:** none. No new package, service or API call.
- **Risks:**
  1. The in-place guard rewrite (Task 2) is the least ordinary step. It is fenced by: exactly-one-replacement assertion, drop without `CASCADE`, the body-scan meta-test, and the unchanged 155-test suite. Fallback if it misbehaves on real PG 16: restate the 25 functions by hand from their newest definitions (`0011` where it exists).
  2. `has_permission` runs once per query through a sub-select; if a policy is ever written without the `(SELECT …)` wrapper it runs per row. The policy meta-test should also check the wrapper.
  3. With basis `ttc`, a company that charges VAT to customers **and** recovers VAT on purchases will see a margin that is too low (costs carry VAT it gets back). Such a company must be set to `ht` at setup — accountant's call, before its first stock movement.
  4. Audit rows hold wage and value columns; that is why `audit.view` pulls in `costs.view`. The redacted audit view for the accountant stays on the Plan 3 list.
  5. Templates fix today's behaviour; anything Ali wants different by default (questions 1–2) is a one-line change in `create_template_roles` before the pilot — after that it is per-company data.
- **Not in this plan:** the role-editing screens (pictures, no reading), PIN re-entry before editing roles, invites, per-document VAT lines and rates (Plan 3), switching cost basis after stock exists (needs revaluation movements, Plan 3).

## Questions only Ali can answer

1. **Admin role, out of the box:** office rights + wage rates + purchase prices (what this plan sets). Should a new admin also see **stock value and profit / margins** by default, or do you tick those yourself per company?
2. **Roles and people:** only owners can change roles and assign people (recommended, safest). Do you want an admin to be able to do it too?
3. **Profit when the customer pays VAT:** the plan counts profit as *sale price without its VAT − costs*. And for the pilot company: does it charge VAT and get VAT back on purchases? If yes, the accountant should confirm it is set to "without VAT" before the first stock entry.
