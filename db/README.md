# db — data core

Plain PostgreSQL migrations (`migrations/NNNN_name.sql`) applied in order by `src/migrate.ts`, tested on an in-process Postgres (PGlite). No Docker needed for normal tests.

## Run

```bash
cd db
npm install
npx vitest run        # all tests
npx tsc --noEmit      # typecheck
```

Last full run (2026-11-17, after `0041_auth_hardening`, migrations up to `0041`, branch `feature/plan-4-apps`):

- **PGlite** (Postgres 18.6, no env var): 44 files passed, 3 skipped; 627 tests passed, 12 skipped.
- **Postgres 16** (Docker `postgres:16`, `TEST_DATABASE_URL`): 47 files, 639 tests passed (last 2 full runs). Before that: one full run had 7 file-level setup failures (cause not captured; those files pass alone and in later runs), and two runs had the custom-role loop of `permission-matrix.test.ts` (44 codes x 44 probes, ~16 s alone) go over the 30 s test timeout under parallel load, which then broke the next `beforeAll` of that file. That one test now has a 120 s timeout.
- `tsc` clean (db, contract, api).

After `0040`: PGlite 612 passed / 12 skipped; Postgres 16.16 624 passed.

Previous: after `0037` (branch `feature/plan-3`): PGlite 565 passed / 12 skipped; Postgres 16.16 577 passed.

**Skipped on PGlite on purpose:** `test/numbering.concurrent.test.ts` (20 parallel callers get 1..20) and `test/cost-basis.concurrent.test.ts` (cost basis vs first receipt). They need real Postgres (`TEST_DATABASE_URL`, see the Docker section) because PGlite has one connection. Both pass on Postgres 16; re-run them after any change to numbering, stock posting or the cost basis.

**Rules for later plans:**

- **Never write a role name in SQL.** Check access with `app.require_permission('<code>')` in functions and `(SELECT app.has_permission('<code>'))` in policies and views (always inside a sub-select, AND-ed to the company term). Need a new kind of access? Add a permission: a row in a migration **and** an entry in `PERMISSIONS` (`src/permissions.ts`), plus a probe in `MATRIX`. `test/permissions.test.ts` keeps the TS list and the table equal. A new code is held by owners only until the CEO ticks it for another role.
- Managing roles and people is **not** a permission: it stays hard-wired to `app.is_owner()`.
- New sensitive columns go in `SENSITIVE_COLUMNS`, new cost tables in `COST_TABLES`, new audited tables in `AUDITED_TABLES` (below).

**Lists later plans must keep up to date:**

- `PERMISSIONS` in `src/permissions.ts` + `MATRIX` in `test/permission-matrix.test.ts` — every permission code, its `requires`, whether it is shop-safe; one allow / deny probe per code.
- `SENSITIVE_COLUMNS` in `test/permission-meta.test.ts` — every new cost, wage or price column that `app_user` must not read directly (only through a `security_barrier` view or a `SECURITY DEFINER` function that checks a permission).
- `COST_TABLES` in `test/cost-tables-meta.test.ts` — every cost document (supplier invoice, expense, payslip line, ...) with `project_id` and a foreign key to `projects`.
- `AUDITED_TABLES` in `test/audit.test.ts` — every financial, payroll and tender table, with the `audit_row` trigger attached. A table with a `*_centimes` column that is neither audited nor in `NOT_AUDITED` (with a reason) fails the test.

## Pieces

- `src/db.ts` — `Db` interface (`exec`, `query`, `close`); `openPglite()` (fresh in-memory DB) and `openPg(url)` (real Postgres, one connection).
- `src/migrate.ts` — `migrate(db, dir)`: each file is one transaction together with its `schema_migrations` row. Checksum is sha256 of the LF-normalised text, so CRLF checkouts are not "changed". An edited applied file stops everything with `migration_changed`.
- `src/testing.ts` — `createTestDb()` gives a migrated DB plus `asAdmin(fn)` and `asUser({ userId, companyId, deviceId? }, fn)`. `asUser` runs one transaction: `SET LOCAL ROLE app_user` and `set_config('app.user_id' | 'app.company_id' | 'app.device_id', …, true)`, then `fn`. Nothing leaks after the transaction.

## PGlite go / no-go (Task 1, 2026-11-17)

`test/pglite-capabilities.test.ts` checks PGlite itself. Result: **GO**, all 8 pass.

- `@electric-sql/pglite` 0.5.16, **`server_version` = 18.6**.
- Roles, `SET LOCAL ROLE`, RLS policies driven by `current_setting(…, true)`, no leak after the transaction, plpgsql `raise exception`, `SECURITY DEFINER`, `gen_random_uuid()`, `percentile_cont`, `UNIQUE NULLS NOT DISTINCT`: all work.

**Watch out:** PGlite embeds Postgres 18, but our target is Postgres 16. PGlite will happily accept features added in 17 or 18, so a migration can pass here and fail on the real server. Keep migrations to PG 16 features and run the Docker check below before the pilot.

PGlite has one connection, so true concurrency (numbering race, cost-basis race) cannot be tested on it; those run on Postgres 16 (Docker section).

**Drive (0064) last run, 2026-11-18, branch `feature/drive-api`:** PGlite 55 files passed / 7 skipped, 740 tests passed / 20 skipped; Postgres 16 (Docker, port 54349) 62 files, 760 tests passed (`test/drive-quota.concurrent.test.ts` included: room for one file, 6 parallel uploads -> one wins, five `quota_exceeded`; first key asked by 6 callers -> one key).

**Projets (0066) last run, 2026-11-18, branch `feature/projets-api` on f822fae (C1 merged):** PGlite 62 files passed / 11 skipped, 877 tests passed / 29 skipped; Postgres 16.16 (Docker, port 54367, from empty) 73 files, 906 tests passed (`test/project-tasks-drag.concurrent.test.ts` included).

**Drive master key (API, not the database):** `FILES_MASTER_KEY` = 32 random bytes in base64, `FILES_MASTER_KEY_ID` = its short label (default `k1`). Only in the server environment and in the owner's two sealed copies; never in git, a log or a chat. Lost key = every Drive file lost. Not set: the API starts, Drive uploads / downloads answer 500. Backup copy and restore drill: `npm --prefix api run drive-backup -- export --out <dir>` / `-- restore --from <dir> --file <id> --to <path>` (api/src/files/backup.ts).

## client_events kinds

`public.client_events.kind` has no CHECK list since 0064 (dropped with `DROP CONSTRAINT IF EXISTS client_events_kind_check`, no list added back): branches that each rewrote the list would wipe each other's kinds depending on merge order. This table is the list; a new `*_once` function adds its kind here. The kind still matters: `app._event_begin` refuses an event id replayed with another kind (`invalid_event`).

| Kind | Written by |
|---|---|
| `customer_payment`, `supplier_payment`, `credit_note`, `bill_confirm` | 0047 |
| `po_create`, `po_update`, `po_send`, `po_cancel`, `receipt_update`, `receipt_post`, `receipt_cancel` | 0052 |
| `stock_transfer`, `stock_scrap`, `stock_revalue`, `stock_reverse` | 0054 |
| `credit_note_post`, `payment_status` | 0055 |
| `drive_create` (`app.drive_create_document_once`), `drive_version` (`app.drive_new_version_once`), `drive_version_restore` (`app.drive_restore_version_once`), `drive_folder` (`app.drive_save_folder_once`) | 0064 |
| `invoice_create`, `invoice_from_deliveries`, `payment_allocate`, `allocation_release` | 0074 (A3) |
| `bill_propose` | 0075 (A3) |
| `chantier_create`, `site_request`, `site_request_po`, `site_request_transfer`, `site_stock_use`, `site_stock_count` (a count that moved nothing stores the store's location id as its result) | 0079 (C1) |
| `attendance_sheet_save`, `attendance_sheet_sign`, `worker_propose`, `attendance_day_correct` | 0080 (C2a) |
| `worker_reject` | 0105 |
| `project_create` (`app.project_create_once`), `task_create` (`app.task_create_once`), `timesheet_log` (`app.timesheet_log_once`) | 0066 (PJ1) |
| `tender_create` (`app.tender_create_once`) | 0068 (MP1) |
| `drive_delete` | `app.drive_delete_permanently` (0107): replay = ok, nothing done twice |
| `run_create`, `product_save`, `delivery_create`, `delivery_post`, `delivery_cancel`, `stock_count` (a count that moved nothing stores the location id as its result) | 0102 (SP1) |

## Fallback / concurrency run: Docker `postgres:16`

**Last Postgres 16 run: 2026-11-17 after `0041` — 47 files, 639 tests passed (migrations 0001–0041); api suite on the same server: 8 files, 84 tests passed.**

How to run (Docker Desktop running; `pg` is a dev dependency):

```bash
# Git Bash: put Docker's folder on PATH, or `docker pull` fails on docker-credential-desktop
export PATH="/c/Program Files/Docker/Docker/resources/bin:$PATH"
docker run --rm -d --name erp-pg -e POSTGRES_PASSWORD=dev -p 54329:5432 postgres:16
cd db
TEST_DATABASE_URL=postgres://postgres:dev@localhost:54329/postgres npx vitest run
docker stop erp-pg     # --rm removes the container
```

`TEST_DATABASE_URL` is an **admin** URL (it must be allowed to `CREATE DATABASE`). With it set, every `createTestDb()` creates its own database `erp_test_<random>`, migrates it, and drops it on `close()` (`DROP DATABASE … WITH (FORCE)`), so test files run in parallel and nothing is left behind. `TestDb.url` is that database's URL, for tests that open extra connections. Roles are cluster-wide: the harness creates `app_owner` / `app_user` once under an advisory lock, and `0001` creates them only if missing. Without `TEST_DATABASE_URL` nothing changes: PGlite in memory.

## Migrations so far

| File | What |
|---|---|
| `0001_roles_and_context` | `app_owner` / `app_user`, schema `app`, session readers |
| `0002_tenancy` | companies, users, memberships, devices, `current_company_id` / `current_role` / `require_role` |
| `0003_numbering` | gap-free `document_counters` + `app.next_document_number` |
| `0004_owner_guards` | review fixes: `companies.overhead_bp` owner-only (`app.company_overhead_bp()` / `app.set_company_overhead_bp()`), last active owner can't be removed / demoted / deactivated (`last_owner`) |
| `0005_catalog` | Plan Task 4 (plan said 0004): units, items, conversions, locations, batches, `app.to_base_qty` |
| `0006_stock` | Plan Task 5 (plan said 0005): ledger, levels, CMUP, transfers, low stock, FEFO |
| `0007_production` | Plan Task 6 (plan said 0006): employees, products / steps, runs, step events (device + server time), AI proposal log, material usage proposed → confirmed (posts stock via `app.post_stock_movement`) |
| `0008_estimate` | Plan Task 7 (plan said 0007): `app.estimate_product_cost` / `app.estimate_product_lines`, owner only, deterministic SQL |
| `0009_projects` | Plan Task 8 (plan said 0008): projects, budget frozen on acceptance, actuals (materials, labour, gross margin), project FK on `production_runs` / `stock_movements` |
| `0010_audit` | Plan Task 9 (plan said 0009): `audit_log` + `app.audit_row()` trigger on the core records, append-only, owner-only reading |
| `0011_review_fixes` | After Sonnet QA + Fable review: late / long step events wait for a decision, owner-only run reassignment, safe usage drafts, foreign ids in stock -> `invalid_movement`, AI log caps |
| `0012_permissions` | Plan 2b Task 1: permission catalogue (`permissions`), per-company `company_roles` + `role_permissions`, 8 template roles, `app.has_permission` / `is_owner` / `my_permissions` / `require_permission` (additive) |
| `0013_permission_checks` | Plan 2b Task 2: every policy, view and function check switched from fixed roles to permissions (guard lines rewritten in place); drops `require_role`, `current_role`, `memberships.role` |
| `0014_role_management` | Plan 2b Task 3: owner-only role functions (`create_role`, `rename_role`, `set_role_permissions`, `set_role_active`, `set_member_role`, `list_roles`), guard triggers (owner role locked, inactive role, shop phone draft-only), audit on roles; fixes the 0013 delete trigger |
| `0015_wage_write` | Plan 2b Task 4: wage rate written only through `app.set_employee_hourly_cost` (`wages.edit`), audited |
| `0016_vat` | Plan 2b Task 5: amounts TTC with the VAT part stored (`stock_movements.vat_centimes`, `projects.sale_vat_centimes`, `project_budgets.planned_sale_vat_centimes`), company `cost_basis` `ttc` / `ht`, margin on the sale price without its VAT |
| `0017_permission_fixes` | Review fixes: `production.confirm` requires `stock.post` (confirming usage posts stock; existing roles closed under `requires`); `set_company_cost_basis(NULL)` -> `invalid_event` |
| `0018_enum_values` | Plan 3 Task 1: new stock movement types (enum values only) |
| `0019_commercial_groundwork` | Plan 3 Task 1: commercial groundwork, incl. `template_role_permissions` (what each template role holds for a new company) |
| `0020_stock_corrections` | Plan 3 Task 2: value-only revaluation and reversal of stock movements |
| `0021_run_close` | Plan 3 Task 3: closing a production run: frozen minutes and labour, finished products into stock |
| `0022_usage_batches` | Plan 3 Task 4: FEFO batch split on usage confirm, undoing a confirmed usage; system source types kept off the public posting function |
| `0023_project_lifecycle` | Plan 3 Task 5: project close, cancel, reopen, and blocks on closed projects |
| `0024_partners_and_checks` | Plan 3 Task 6: customers, suppliers, company legal details, VAT rates, the Checker gate |
| `0025_purchasing` | Plan 3 Task 7: purchase orders and receipts |
| `0026_supplier_invoices` | Plan 3 Task 8: supplier invoices by photo, supplier credit notes, supplier opening balances |
| `0027_block1_review_fixes` | Review fixes on 0020–0023: closed-project blocks, expired batches skipped by FEFO, stricter `source_type` |
| `0028_sales_documents` | Plan 3 Task 9: quotes (by hand or from the cost estimate), sales orders, delivery notes |
| `0029_invoices` | Plan 3 Task 10: invoices and credit notes, dated numbering, immutability, required mentions, Checker gate |
| `0030_block2_review_fixes` | Review fixes on 0024–0026: partial supplier invoices and matched quantities, stock partly consumed, supplier document rules |
| `0031_block3_review_fixes` | Review fixes on 0028–0029: payment terms as approved text, partial credit notes, real quote margin |
| `0032_cash` | Plan 3 Task 11: cash register ledger and manual bank balance |
| `0033_payments` | Plan 3 Task 12: payments, allocation to invoices, who owes us / who we owe |
| `0034_expenses_and_vat_summary` | Plan 3 Task 13: expenses by photo, other project costs, monthly TVA summary |
| `0035_plan3_final_fixes` | Final review fixes (Sonnet Block 4 + Fable): advance payments and status-as-of in the aging, payment status history, cancel an expense, cleared cheque may bounce, customer / supplier credit, `invoicing_live` switch, frozen `display_number` |
| `0036_departments_and_pricing` | Ali's decisions 2026-11-17: department role templates (no `office` for new companies, `warehouse` -> `magasin`), prices typed without VAT for new companies, invoice number format locked once live, VAT months that never change after the fact |
| `0037_admin_without_costs` | admin template without stock value or profit (no costs.view / costs.edit / stock_value.view / audit.view / stock.correct); untouched 0036 admin roles trimmed, CEO-edited ones kept |
| `0038_auth` | Plan 4 Task 3: login — schema `auth` (credentials, phone secrets, one-time enrolment codes, sessions, append-only `auth.events`), role `app_auth`, lockout after 5 wrong PINs counted before the comparison, owner functions `create_enrolment` / `revoke_device` / `list_devices` |
| `0039_people_and_setup` | Plan 4 Task 4 + delegated account admin: permission `users.manage` (admin template), people functions (`create_member`, `create_shop_account`, `set_member_active`, `reset_pin`, `unlock_member`, `list_members`, `list_assignable_roles`; `set_member_role` / `create_enrolment` / `revoke_device` / `list_devices` restated), setup writes as functions (`save_unit`, `save_item`, `save_location`, `save_product`, `save_product_steps`, `save_employee`), guarded reads (`list_employees`, `usages_to_confirm`, `open_runs`) |
| `0040_files` | Plan 4 Task 5: `files` (photo / document records; bytes on disk behind the API), written only by `app.register_file` (idempotent on the id), read under RLS: catalog and material for every member, documents only with purchases.view / sales.view / expenses.view |
| `0041_auth_hardening` | Block A security review: "may choose a PIN" right expires after 24 h and closes on all the person's phones once a PIN is set; `reset_pin(user, device)` / `unlock_member(user, device)` open it on one phone chosen by the admin; `devices.manage` removed (code, templates, roles, direct grants and policies on `enrolled_devices`); `other_company` for `create_enrolment` / `reset_pin` / `unlock_member`; upload caps per company (500 files or 1 GiB per 24 h) and per person (100 files or 200 MiB), `quota_exceeded`; photo columns of the 0039 people / set-up functions take only `file:<uuid>` |
| `0042_odoo_import` | for `tools/odoo-import`: `import_refs` (owner only, Odoo ref unique per company + entity), opening **open items** with the Odoo number (`opening_ref`) on `invoices` / `supplier_invoices`, `app.add_customer_open_item` / `app.add_supplier_open_item` |
| `0043_web_login` | browser login (Plan 4b W4): `auth.web_state(secret_hash, token_hash)` -> `no_device` (no row) / `needs_pin` / `signed_out` / `signed_in` (a live session of THIS device only) + display name, a read that counts no attempt; `auth.redeem_web_enrolment(code_hash, secret_hash)` redeems personal codes only (a shop code is left unused). Both SECURITY DEFINER, `app_auth` only; no table change |
| `0044_web_reenrol` | review fix (W4): `auth.revoke_web_device(secret_hash)` revokes a personal device and its sessions (event `device_revoked`, by the person); called by `POST /v1/web/enrol` after a valid redeem when the browser still held an older device cookie. `app_auth` only |
| `0045_chatter` | W12a chatter (design `docs/superpowers/plans/2026-11-18-plan-4b-chatter.md`): `record_notes`, `activity_types`, `record_activities`, `record_followers` (RLS on, **no app_user privilege**, forced on the three record tables), global `chatter_tracked_fields`; permission `chatter.post` (templates admin, achats, ventes, finance, rh, production, checker, rep; not magasin: draft-only); `app.chatter_require` (not_found / forbidden_role / chatter.post) first in every function; thread = notes + tracked audit fields filtered by `needs_permission`; activity types seeded per company by trigger |
| `0046_chatter_review` | W12a review fixes: `record_thread` also returns `at_text` (exact keyset cursor); project chatter needs `projects.manage`; `my_activities` label only when the caller passes the See check (`app._chatter_visible`); `record_activity_state` revoked from app_user; activity icon `^[a-z_-]{1,60}$`; idempotent inserts with ON CONFLICT; duplicate type key -> `code_taken`; old audit_log index dropped |
| `0047_money_events` | idempotent money writes: `client_events` (RLS forced, no app_user privilege) + `app.record_customer_payment_once`, `record_supplier_payment_once`, `create_credit_note_once`, `confirm_supplier_invoice_once` (same permission first, transaction lock per event, identical replay -> same id, other kind or other content (request_hash) -> invalid_event) |
| `0048_file_owner` | review fix M1: `register_file` treats an existing id as "the same file" only for the person who registered it (another creator -> `invalid_event`); server PDF ids are an HMAC of a server secret |
| `0049_quote_confirm_cancel` | W-D4b §5: quote status `cancelled`; quotes check relaxed (a cancelled quote may have no number); `app.confirm_quote` (draft or sent -> order in one transaction: send_quote then accept_quote) and `app.cancel_quote` (draft / sent -> cancelled), sales.manage; `cancelled_at` / `cancelled_by` (trigger allows them after send) |
| `0050_run_step_times` | `app.run_step_times(run)`: step, employee, minutes (no labour), same figures as `run_step_minutes`, guard `app.require_member()` (member-level; 0013 list not editable) |
| `0051_quote_transitions` | quote status only along draft -> sent / cancelled, sent -> accepted / refused / cancelled / expired, for every role (trigger, invalid_transition) |
| `0052_purchase_events` | idempotent Achats writes as 0047: `create / update / send / cancel_purchase_order_once`, `update_receipt_draft_once`, `post_receipt_once`, `cancel_receipt_once` (same permission, event lock, replay = first result, other content -> invalid_event); client_events kinds extended |
| `0053_over_receipt_note` | over-receipt allowed, never silent: `app.receipt_over_qty(line)` (purchases.view, from po_remaining); `post_receipt_once` writes one receipt note listing the excess (bill-posted receipts do not) |
| `0054_stock_events` | idempotent Inventaire writes as 0047: `transfer_stock_once`, `scrap_stock_once` (into the damaged location, required reason on both rows via internal `_transfer_stock`), `revalue_item_once` (expected value, else `value_changed`), `reverse_stock_movement_once`; client_events kinds extended |
| `0055_remaining_ops` | ops left open by the reviews: `post_credit_note_once` (sales.post) and `set_payment_status_once` (payments.record in / supplier_payments.record out, direction checked; cheque / LCN cleared, bounced) as 0047; `reject_supplier_invoice` and `close_purchase_order` used as they are (no event); `app.purge_client_events(keep_days >= 30)` for the admin login only (not granted to app_user; `api` script `npm run purge-events -- --days 90`), index on `client_events.created_at` |
| `0056_doc_display_numbers` | W10c-3: printed numbers built on read by one fixed function, numbering unchanged: `app._doc_display_number(kind, year, number)` quote `DV-YYYY-NNNN`, sales order `BC-…`, delivery note `BL-…` (4 digits at least; draft -> NULL); `app._doc_number_matches` for the number search (`DV-2026-0211`, `2026-211`, `211`, `0211`; another prefix -> no match). Pure, granted to app_user. Invoices keep their stored `display_number` |
| `0057_list_activity_states_and_filters` | Verdict W12-W14 §5 (a)-(c), read-only: `app.record_activity_states(type, ids[])` (SECURITY DEFINER, pinned search_path, the type's See code checked once, caller's company only, an unknown / other-company id gives no row; one call per list page, `record_activity_state` stays revoked); `app._quote_list_match` / `app._order_list_match`: the filter + search condition written once, used by quotes.list / quotes.calendar / quotes.aggregate / quotes.margin_analysis and orders.list / orders.aggregate (granted to app_user) |
| `0058_order_cancel_drafts_and_aggregate` | Verdict V4 addendum A2 + A3: `app.cancel_sales_order` / `app.close_sales_order` cancel the order's DRAFT delivery notes in the same transaction (internal `app._cancel_order_draft_notes`, not granted: same columns as `cancel_delivery_note` on a draft, one audit line per note, reason `commande annulée` / `commande clôturée`); posted notes untouched; cancel still `document_linked` with a posted note or an invoice (nothing changed); lock order notes -> order (as posting). `app._order_list_match` gains `p_hide_cancelled` (last argument, as the quotes one; 9-argument form dropped): orders.aggregate true, orders.list / orders.calendar false |
| `0059_order_lock` | Plan 4b Brief L, the lock as Odoo: `sales_orders.locked` beside the status (immutable trigger allows `status`, `locked` only); `companies.lock_confirmed_orders` (column readable by members, set by `app.set_company_lock_confirmed_orders`, company.edit); BEFORE INSERT trigger `sales_orders_born_locked` copies the setting (every way an order is born); `app.lock_sales_order` / `app.unlock_sales_order` (sales.manage, one column, one audit line); cancel / close refuse a locked order (`invalid_transition`, after not_found, before document_linked) |
| `0060_plan_and_trial` | Plan 4b Brief T (REVIEW STOP: access rule): `companies.plan_state` (`trial` / `active` / `locked`, existing rows `active`, new rows `trial`) and `trial_ends_on` (Casablanca date, last day included, default Casablanca-today + 30, CHECK trial has an end); neither column granted to app_user. Pure `app._plan_access` (trial: <= end full, <= end + 30 read_only, then blocked; active full; locked blocked); `app.plan_status()` (definer, any member; dates for the owner only); `company_plan_events` (no app_user grant) written by `app.admin_set_plan` (admin login only: `npm run set-plan`). The API applies access in runOp (read_only = `SET TRANSACTION READ ONLY`, blocked = allow-list) |
| `0063_new_apps_enum_values` | Plan new apps §2 (D1): chatter record types `drive_document`, `project_task`, `opportunity`, `tender`, `public_contract`, `guarantee`, `decompte`, `inbox_item` (values only; `app.chatter_require` answers `not_found` for a type whose table does not exist yet, 0064) |
| `0064_drive` | Plan new apps §3, slice D1 (REVIEW STOP: files, keys, rights). Codes `drive.view` / `drive.upload` / `drive.manage` (templates: admin all; achats, ventes, finance, rh, production view + upload; checker view). `files`: kind `drive` (pdf, jpeg, png, webp, docx, xlsx, text/plain, 25 MB), `enc` (`none` / `aesgcm-v1`) + `key_id`; `app.register_file(..., enc, key_id)` (7 args; the 5-arg form refuses drive); drive bytes count against `company_storage.quota_bytes` (default 1 GiB; `app.admin_set_storage_quota`, admin login), row-locked. `company_file_keys` (wrapped data keys; RLS forced, owner policy, no app_user privilege; never changed, retire once). `drive_folders` (+ 7 system folders per company by trigger, never deleted / moved / archived), `drive_folder_access` (role read / write; nearest folder with rules decides, none = everyone with the codes, owner always write), `drive_documents` (folder AND linked-record rule: `app.drive_doc_visible`), `drive_document_versions` and `drive_events` (immutable for every role, `seq` order), tags (category > tag). Writes: `drive_*` definer functions, creates through client events (`drive_create_document_once`, `drive_new_version_once`, `drive_restore_version_once`, `drive_save_folder_once`). `files_select` restated: a drive file only through a visible version. `app.drive_open_file` = one `download` log line + the wrapped key (file route). `app.chatter_require` restated (+ `drive_document`, ELSE not_found) |
| `0066_project_tasks_and_timesheets` | Plan new apps §4, slice PJ1 (REVIEW STOP: labour cost figure). Codes `tasks.manage`, `timesheets.log`, `timesheets.approve` (+ log) (templates: admin and production all three). `projects` + `customer_id`, `manager_user_id`, `health` (checked text, separate from the lifecycle), `allocated_minutes`, `description`, `task_label`. `project_tags` (+ links to projects and tasks), `project_task_stages` (À faire · En cours · Terminé seeded per project by trigger, backfilled; `is_closed` stage -> task done), `project_tasks` (one level of sub-tasks; positions given by the server, every placing write locks all stage rows of the project first), `project_task_assignees` (employees). `timesheet_lines` (minutes 1..1440, hourly cost copied, `draft` / `validated` frozen for every role, `source` checked text `manual` / `shop`; own lines with timesheets.log, all with approve or tasks.manage; cost only via `app.timesheet_line_cost`, costs.view). `app.project_actuals` restated once: labour + validated lines. Cost kind (`subcontracting`, `equipment`, `transport`, `bank_fees`, `penalties`, `other`) on `expense_categories` (default other), `expenses` and `supplier_invoice_lines` (own kind wins; posted guards restated to allow `cost_kind`), `app.set_project_cost_kind` (projects.assign_run), `app.project_cost_lines` / `app.project_other_by_kind` / `app.project_sheet` (costs.view). `app.project_journal` (projects.manage; each linked kind behind its own See code). `app.chatter_require` (+ `project_task`: tasks.manage) and `app._chatter_table` restated. Lower number merged after 0074–0077: it restates nothing they restated |
| `0068_tenders` | Plan new apps §6, slice MP1 (REVIEW STOP: rights, owner-only costs, Checker gate, caution amounts). Codes `tenders.view` / `tenders.manage` (+view) / `tenders.submit` (+manage) (templates: admin all three; ventes view + manage; checker view). `customers.is_public_buyer` + `buyer_type` (`app.customer_set_public_buyer`, partners.edit). `tenders` (stage repere / etude / preparation / depose / gagne / perdu / annule; deadlines timestamptz typed and printed in Africa/Casablanca; portal link stored never fetched, host allow-list, stable key refConsultation + orgAcronyme unique per company; `bid_rev` = the revision the Checker approves; `prices_include_vat` fixed at creation, default false), `tender_lots`, `tender_requirements` (state computed on the submission day from the attached / same-type Drive paper the caller can read: pret / expire / manquant / sans_objet; ring per tender), `tender_requirement_templates` (travaux seeded per company, `to_check`), `tender_price_lines` (section / prix; amounts from `app._line_amounts`, rate from `app._rate_active`; `estimated_cost_centimes` not granted: `app.tender_line_costs` / `app.tender_totals`, costs.view), `guarantees` (MP1 writes provisoire only; CHECK `guarantees_owner_check` tender required, for 0070 to drop; amount = the caution asked or a typed reason; a_constituer -> active -> a_liberer -> mainlevee_demandee -> liberee / saisie; prepared and kept in step with the caution; lost / cancelled -> released + activity), `company_qualifications` (C-11). "Marquer déposé" (`app.tender_mark_submitted`) refuses `tender_not_ready` / `deadline_passed` / `check_required`. Drive folder per tender (Marchés publics / year / reference / 9 sub-folders); `app.drive_level` restated (0064 body + the marches root closed without tenders.view). `app.chatter_require` / `app._chatter_table` restated from 0066 (+ `tender`, `guarantee`). Fix pass (Verdict MP1): bids HT only (`prices_include_vat` CHECK false); `app.tender_amounts` = VAT per lot and per rate on the summed line HT (line VAT never summed), used by totals (+ `vat_by_rate`), the won amount and the Checker snapshot; filing gate: every bid lot has a priced line and no line without a lot (F2), each required active provisoire Checker-approved at its current revision (F4), after the deadline a stated Casablanca time + note 10..500 + portal receipt, `submitted_late_entry` / `submitted_note` + a chatter line (F5); `price_from_estimate` owner only. Lower number merged after 0074–0079: restates nothing they restated; the text_checks subject list is in 0100 because 0075 rewrites that CHECK |
| `0074_document_open_and_money_once` | Step A3 (REVIEW STOP: money): `app.document_open(direction, ids, as_of)` (definer; per document: open / credit / paid / pending, state `not_paid` / `partial` / `in_payment` / `paid`, overdue days; same CTEs as `app._aging`, which is untouched; no rows without payments.view + sales.view / supplier_payments.view + purchases.view); replay-safe `app.create_invoice_once`, `app.create_invoice_from_delivery_notes_once`, `app.allocate_payment_once`, `app.release_allocation_once` (0047 pattern, new client_events kinds) |
| `0075_bill_without_file` | Ali 2026-11-18 (REVIEW STOP: money): a hand-made supplier bill may have no file (CHECK restated: file required only with an AI proposal); file attached later once (`app.attach_supplier_invoice_file`, set-once trigger, posted guard allows `photo_path`); Checker gate: text_checks subject `supplier_invoice`, `app.request_supplier_invoice_check` (snapshot = content hash), trigger refuses confirming a bill without a file unless an approved check holds its current hash (`check_required`); `app.propose_supplier_bill_once` (replay-safe proposal); `app.propose_supplier_invoice` restated with that one change |
| `0076_money_a3b` | Step A3b (REVIEW STOP: money): `app._document_open_rows` restated in one pass (grouped joins, one DISTINCT ON for payment status; same figures); self-approval guard in `app.decide_text_check` for `supplier_invoice` (non-owner who asked or proposed -> `forbidden_role`; owner allowed while `app._owner_may_self_approve()` is true) and `supplier_invoice_check_state.self_approved` counts the proposer; `app.text_check_get` (text.check: one check, the bill as it is now + `contentChanged`); `app.update_invoice_draft` (update_invoice + the order line ceiling, `over_invoiced`); `app.save_unit` duplicate -> `duplicate_unit` |
| `0077_invoice_policy` | Ali 2026-11-18 (REVIEW STOP: money), like Odoo per product: `items.invoice_policy` (`order` default = Odoo 17 default, `delivery`), audited on change only, set by `app.save_item`; `app.order_line_invoicing(line_ids)` = the per-line figures (ordered / delivered / invoiced = live invoices minus POSTED credit notes / basis by policy, delivered for every item line of a CLOSED order / to_invoice), read by orders.list/get/aggregate/calendar; `app._invoice_over_order` (order lines locked FOR UPDATE, then summed; `over_invoiced`) at the end of `create_invoice`, `create_invoice_from_delivery_notes`, `update_invoice_draft` and in `post_invoice` before the stock part; `app.update_invoice` no longer granted to `app_user` |
| `0078_construction_enum_values` | Construction plan C1: chatter record types `site_log`, `attendance_sheet`, `site_request`, `equipment`, `maintenance_request`; location kind `site` (values only) |
| `0079_chantiers` | Construction plan C1 (REVIEW STOP: row rule, stock location tied to a project). A chantier = a project (`chantiers`, PK project_id). Codes `sites.view` / `sites.view_all` (+view) / `sites.manage` (+view_all) / `site_requests.draft` (shop-safe); admin template all four; new template `chef_chantier` "Chef de chantier" (sites.view, site_requests.draft, purchases.draft, expenses.draft, stock.view_movements; not draft-only), added to every company (`app.create_template_roles` restated with a 13th row). **Row rule** `app.can_see_site(project)` = owner OR sites.view_all OR a `chantier_members` row: SELECT policies of `chantiers`, `project_lots`, `project_cost_lots` (+ costs.view or sites.manage), `chantier_members`, `site_requests`, `site_request_lines`; no app_user write privilege on any; writes = definer functions, not visible -> `not_found`. `project_lots.planned_amount_centimes` not granted (`app.lot_planned_amount`, costs.view). `project_budget_lines.lot_id` (0009 frozen trigger unchanged). Site store: `locations.project_id` + `site_mode` (`suivi` / `direct`), kind site <=> project <=> mode (CHECK), one per project, app_user INSERT now column-level (not the two new columns). `direct`: AFTER INSERT trigger on `stock_movements` (receipt into a direct site store -> `issue_production` at the receipt row's value with the project, source `site_direct`, same transaction). Drive system key `chantiers` (made at the first chantier: Chantiers / <year> / <label> / 6 sub-folders). Functions: `create_chantier_once`, `update_chantier`, `set_chantier_members`, `save_project_lot`, `set_lot_progress`, `chantier_progress`, `assign_cost_lot`, `draft_site_request_once`, `refuse_site_request`, `site_request_to_po_once`, `site_request_to_transfer_once`, `site_stock_use_once`, `site_stock_count_once`. No cost function restated (`project_actuals`, `_post_stock_movement`, `save_employee`, bills / expenses untouched). Audited: `chantiers`, `project_lots`, `chantier_members` |
| `0080_site_attendance` | Construction plan C2a pointage (REVIEW STOP: personal data, wages, site-phone writes). Codes `attendance.draft` (shop-safe; chef_chantier + admin) / `attendance.approve` (+ employees.view, sites.view_all; admin). `employees` + worker_kind, trade, pay_basis, `day_rate_centimes` (not granted; view `employee_day_rates`, wages.view; written by save_employee with wages.edit), `id_number` (CIN, unique -> `duplicate_id_number`), `cnss_number` / `cnss_state` (derived), hired_on / left_on, `id_document_id` (Drive, RH tree), identity_rev. `app.save_employee` restated once (keys added; Checker subject `worker_identity` on an identity change of an employee with CIN / CNSS). `app.drive_upload_key` + `app.register_file` (7 args) rewritten in place: attendance.draft (personal login, not a shop account) may store an encrypted drive file. Tables `worker_proposals` (ID photo = locked `cin` document in RH / Pièces d'identité; refused -> bin), `attendance_sheets` (brouillon -> signe (PIN, never a shop account) -> valide / rejete; one per project and day), `attendance_days` (present / demi / absent, minutes, overtime; across sites at most one full day per worker and date -> `worker_busy`, advisory lock; validated = immutable for every role, corrections = reversal + correction rows). Site row rule of 0079 on the three tables. Reads: `attendance_sheet_get`, `attendance_sheets_list`, `worker_proposals_list`, `attendance_month` (validated only; gross = day rate x days, wages.view), `workers_without_cnss`, `attendance_export_csv`, `workers_list`, `worker_identity_check_get`. No timesheet line, no cost figure, no contribution. Audited: the three tables |
| `0100_tender_check_subjects` | MP1: text_checks subjects `tender_bid`, `guarantee`, `company_qualification` (the one subject_type CHECK dropped and re-added with the FULL list, `worker_identity` of 0080 included; must run after 0075 / 0080). 0100, not 0099 (Achats A3d), Fable verdict MP1. Also restates `app.decide_text_check` from the 0080 body + F3: the requester of a `tender_bid` / `guarantee` / `company_qualification` check cannot decide it, except the owner under `app._owner_may_self_approve()` |
| `0099_achats_a3d` | Brief A3d (REVIEW STOP: money). Order lines as Odoo: `purchase_order_lines.unit_price_centimes` / `vat_rate_bp` / `price_source` (`unit_price` / `typed_total`), `purchase_orders.prices_include_vat` copied from the company at creation (trigger), BEFORE trigger `purchase_order_lines_amounts` = `app._line_amounts` for priced lines; `app._insert_po_lines` restated (priced or typed lines). Back-fill: a line becomes `unit_price` when exactly one company VAT rate gives its stored TTC / VAT back. `app._doc_prefix` + `purchase_order` BCF, `receipt` BRF; `app._doc_number_matches` 2- or 3-letter prefix. `purchase_orders.supplier_ref` (header trigger allows it after draft), `app.set_purchase_order_supplier_ref`; `create_purchase_order_once` / `update_purchase_order_once` replaced (+ `p_supplier_ref`). `app.propose_supplier_bill_once(…, p_po_id)` + `app._po_bill_lines`: bill lines from an order (received - bills not rejected). Event kinds reused (`po_create`, `po_update`, `bill_propose`) |
| `0102_stock_prod_ops` | Step SP1 (REVIEW STOP: stock moves), gaps I-00 / F-00, pattern 0047 / 0054 (permission first, event lock, same content -> first result, other -> invalid_event): `app.create_production_run_once`, `app.save_product_with_steps_once` (save_product + save_product_steps in one transaction; answers product id + active step ids, replay too), `app.create_delivery_note_once` / `post_delivery_note_once` (replay -> the number) / `cancel_delivery_note_once`; a NULL event on the run / delivery wrappers runs the plain function (older callers). `app.count_stock_once` (stock.post: one `adjustment` of counted - level, source `stock_count`, same -> NULL; site store -> invalid_movement). `transfer_stock_once` / `scrap_stock_once` restated from 0054 + `batch_required` for a tracked item without batch (internal `app._require_batch_if_tracked`); `_check_item_batch` unchanged. No other function restated |
| `0105_pointage_ops` | Pointage follow-ups (REVIEW STOP: personal data; gaps M-PT-00). The CIN typed on the site: `worker_proposal_ids` (no app_user grant, RLS forced, update -> `immutable_row`, audit row with the number masked), `app._cin_ref` (app._id_ref + 1-2 letters then digits), `app._rh_ids_visible(doc)` (= `app.drive_level` of the ID card's RH folder). `app.propose_worker_once` + `p_id_number` (DEFAULT NULL; 7-arg version dropped; no CIN = the 0080 hash). `app.accept_worker_proposal` (0080 body; id_number omitted -> the site CIN for an RH reader). `app.worker_proposals_list` (0080 body + `idNumber` for employees.view AND RH reader, note for employees.view only, `proposedAtLocal`). `app.attendance_sheet_get` / `app.attendance_sheets_list` (0080 bodies + `signedAtLocal`, `app.casablanca_local`). New `app.attendance_my_sites()` (attendance.draft, shop-safe: visible open sites). Refused worker (Ali 2026-11-18, the office chooses): `app.reject_worker_proposal_once(event, proposal, note, delete_id)` = the 0101 refusal (keep guard) + optional HARD delete of the CIN (employees.view + RH rule; audit 'CIN supprimé', no number), `app.delete_proposal_id_number(proposal)` later on a refused proposal; accept's typed CIN through `app._cin_ref`; client_events kind `worker_reject` |
| `0103_tenders_mp1b` | Step MP1b (Marchés, after W10a): `app.number_in_words(bigint)` / `app.amount_in_words(centimes)` — French words for Moroccan papers ("vingt et un", "soixante et onze", "quatre-vingts" / "quatre-vingt mille", "deux cents" / "deux cent mille" / "deux cents millions", "mille" invariable, "un million de dirhams", "... dirhams et N centimes"; 0 .. 999 999 999 999 999; negative -> invalid_amount; pure, granted to app_user; reused later by contracts / décomptes / invoices). `app.record_activity_states` restated from the 0057 body + `tender` / `guarantee` (tenders.view). `app.marches_check_redo(subject, id)` (tenders.view): current revision never asked AND an older one approved = "vérification à refaire". `app._drive_check_link` restated from its only body (0064) with `tender` / `guarantee` linkable (record rule = `chatter_require` 0068, unchanged; `drive_level` not touched). Restatement chain from here: `record_activity_states` 0057 -> 0103; `_drive_check_link` 0064 -> 0103 |
| `0107_drive_cancelled_keep` | Ali 2026-11-18 (REVIEW STOP: permanent deletion): documents of CANCELLED records kept (`app._drive_doc_keep` restated from 0101: sales orders in every state, supplier bills and expenses also rejected; invoices / delivery notes / receipts / purchase orders already kept cancelled). `app.drive_linked_state` (draft / active / cancelled / missing) -> `linkedRecordState` on document reads. `app.drive_doc_deletable` (QA, 10-year keeping): only a record cancelled from its draft, never posted (invoice: no number and no posted_at; delivery note, receipt, purchase order: no number, given at posting / sending and kept on cancel; supplier bill / expense: rejected, never confirmed; sales orders never, born numbered) -> `deletable` on reads. `app.drive_delete_permanently(document, confirm, event)`: drive.manage (+ PIN at the API), confirm true, `deletable` (else `document_linked`); optional client event (kind `drive_delete`); rows gone, bytes queued (`drive_purge_queue` reason `deleted`), storage lowered, one `purge` log line {by: permanent_delete} without content. Version guard restated (this function, this document only); document guard restated (the move to a tombstone passes) |
| `0087_wholesale_enum_values` | Wholesale plan G1: chatter record types `price_list`, `delivery_return`, `delivery_round`, `bank_deposit` (values only; not wired into `app.chatter_require` yet, so `not_found`) |
| `0088_item_barcodes_and_packaging` | Wholesale plan G1 (packaging = the unit conversions we have, G-4): `item_unit_conversions` + `label`, `for_sale` / `for_purchase` (default true; the writers do not refuse the other units) and an audit trigger; `items.weight_grams`; `item_barcodes` (unit null = base unit, unique per company -> `code_taken`, 1..64 printable ASCII, FK to the item's conversion, every member reads, no direct write, audited). `app.save_item` restated (0077 body) with keys `weight_grams`, `packagings` (the whole list; factor change / removal of a unit used by a document line -> `document_linked`; a removed unit takes its barcodes), `barcodes` (the whole list). `app.find_item_by_code(code)` (invoker, unknown / other company / archived item -> `not_found`). `app._item_unit_in_use` (one place; a meta test checks it names every table holding item_id + unit_id) |
| `0089_price_lists` | Wholesale plan G2 (REVIEW STOP: money). Code `pricelists.manage` (+ sale_prices.view; template admin only, Verdict F2). `price_lists` (one default, mode copied at creation, dates), `price_list_rules` (item or every item, unit or base, min qty, fixed XOR discount, a fixed price needs an item (F3), dates, position; soft delete; one live rule per key -> `duplicate_rule`), `customer_item_prices` (beats every list), `customers.price_list_id`, `discount_limits` (per role or person). RLS read sale_prices.view (limits: pricelists.manage), no direct write, all audited. ONE price function `app._price_resolve` (customer price > customer's list else default list, first rule by item > unit > min qty > position > item sale price > null; stored mode converted with the item's sale rate as `item_sale_price_now`) behind `app.price_for` (sale_prices.view, company mode), `app.price_list_preview` and the discount limit check. `quote_lines` / `sales_order_lines` + `list_price_centimes`, `discount_bp`, `price_rule_id`, filled by the SERVER from the proposal (`app._line_price_fields`; client list price / rule ignored, discount_bp a hint), net rule trigger on INSERT / UPDATE; order line copies its quote line. Discount limit `app._check_line_limit` (net under the proposal by more than `app.my_max_discount_bp()` -> `discount_over_limit`; owner 10000, else person row > role row > 0; no item or no signed-in member = no check) on every sales line writer: `app._write_quote_lines` (skips a line identical to a stored one, F4; estimate quotes included), BEFORE INSERT triggers on `sales_order_lines` (direct lines) and `invoice_lines` (kind invoice; a line at or above its order line's net in the same unit is not re-judged). `price_answer.vat_mode_skipped` flags a price skipped for want of a VAT rate. `app._write_quote_lines`, `app._insert_sales_order`, `app.create_sales_order` restated. Writes: `save_price_list`, `archive_price_list`, `save_price_list_rule`, `delete_price_list_rule`, `save_customer_price`, `delete_customer_price`, `set_customer_price_list`, `set_discount_limit`; read `discount_limits_overview`. No invoice function restated |
| `0101_rh_folder_and_drive_purge` | RH-folder fix + Drive purge (REVIEW STOP: personal data, bytes removal; Ali decisions 10 + 16, Verdicts C2a 8 / D1 8 / MP1 3). `app.drive_level` restated from the 0068 body: the RH root without a rule needs `employees.edit` (owner, admin, rh; the Checker and finance are out), marches rule kept. `app.worker_check_photo(check, 'id' / 'face')`: text.check, a WAITING `worker_identity` check only (ID document of the snapshot, still in the RH tree, one `download` log line; or the face photo); route `GET /v1/check-photos/:checkId/:which`. `company_drive_retention` (bin 30 d, refused photos 30 d, worker who left 12 months, unattached 24 h; `app.drive_retention` drive.view, `app.set_drive_retention` owner only + PIN; audited). `app.purge_drive(dry_run, now)` (erp_migrator only, every company): one `purge` line per file in `drive_events` (user = nil uuid), versions / tags / files rows deleted, storage lowered, bytes queued in `drive_purge_queue` for `npm run purge-drive`; a document still referenced (worker proposal, tender paper) stays as a hidden frozen tombstone (`purged_at`); `drive_document_versions` deletable only by the purge (`app.drive_purge` = on and a caller that is neither app_user nor app_owner). `drive_documents_select` and `app.drive_can_read` restated (tombstone hidden). Security review: `app._drive_doc_keep` (payment / tender / guarantee / contract / décompte always; non-draft invoice, delivery note, receipt, purchase order; open / closed sales order (quotes not kept); confirmed / needs_check supplier bill; expense not rejected) re-checked by the purge and by trigger `drive_documents_guard` (no bin, unlink or re-link: `document_linked`); `app.reject_worker_proposal` restated from 0080 (+1 condition): the refusal goes through and a kept ID document stays out of the bin |

**`0013` and `0014` must always ship together.** `0013` alone carries a bug: its BEFORE DELETE trigger on `memberships` returns NULL for non-owner rows, which silently cancels the delete. `0014` fixes it. Never leave a database stopped at `0013`.

Plan file numbers from Task 6 on are shifted by one. The runner only accepts `NNNN_name.sql`, so `0004a` is not possible.

### Plan 3 migration numbers — the real files

Plan 3 has 18 files, `0018`–`0035`. The plan's file numbers are out of date. `0027_block1_review_fixes`, `0030_block2_review_fixes` and `0031_block3_review_fixes` are review fixes, not plan tasks, so **Tasks 9–10 are one number higher than the plan says and Tasks 11–13 (Block 4) three higher**. Use the file names below:

| Plan 3 task | Real file(s) |
|---|---|
| Task 1 (enum values, groundwork) | `0018_enum_values`, `0019_commercial_groundwork` |
| Task 2 (stock corrections) | `0020_stock_corrections` |
| Task 3 (run close) | `0021_run_close` |
| Task 4 (usage batches) | `0022_usage_batches` |
| Task 5 (project lifecycle) | `0023_project_lifecycle` |
| Task 6 (partners and checks) | `0024_partners_and_checks` |
| Task 7 (purchasing) | `0025_purchasing` |
| Task 8 (supplier invoices) | `0026_supplier_invoices` |
| Review fixes, Block 1 | `0027_block1_review_fixes` |
| Task 9 (sales documents) | `0028_sales_documents` (plan said `0027`) |
| Task 10 (invoices) | `0029_invoices` (plan said `0028`) |
| Review fixes, Block 2 | `0030_block2_review_fixes` |
| Review fixes, Block 3 | `0031_block3_review_fixes` |
| Task 11 (cash) | `0032_cash` (plan said `0029`) |
| Task 12 (payments) | `0033_payments` (plan said `0030`) |
| Task 13 (expenses, TVA summary) | `0034_expenses_and_vat_summary` (plan said `0031`) |
| Final review fixes | `0035_plan3_final_fixes` |

Note: the header comment of `0027_block1_review_fixes` says "Task 13 -> 0032". That is wrong; Task 13 is `0034`. The table above is the correct mapping.

Before creating a file, check the last number in `migrations/` and take the next one.

`0027_block1_review_fixes` (review of 0020–0023):

- `assign_run_to_project` checks the run's **current** project too: a run on a closed / cancelled project cannot be moved off it (`project_closed`); its costs stay where they are.
- Manual `reverse_stock_movement` refuses a movement whose project is closed / cancelled (`project_closed`). Document cancel functions (they call `_reverse_stock_movement`) keep their own rules.
- **Expired batches** [decision 2026-11-17]: FEFO (`suggest_batches`, `confirm_material_usage`) skips batches with `expiry_date < app.today()` (expiring today is still usable). Good stock short but good + expired would cover it -> `needs_check` / `expired_only`, nothing posted; short even with the expired stock -> `insufficient_stock` as before. A batch set by hand on the draft is used as given (no expiry check).
- Public `post_stock_movement`: `source_type` must match `^[a-z0-9_]{1,40}$` (checked raw: no trim, no case folding) and not be in `app._system_source_types()`; else `invalid_movement` (NULL too). Tabs, newlines, NBSP, zero-width and full-width look-alikes are refused. **Later plans: manual source labels must be plain lower-case ASCII.**
- `close_production_run` refuses a `damaged` location for finished goods (`invalid_movement`).
- Tests: `test/block1-review-fixes.test.ts`.

`0030_block2_review_fixes` (review of 0024–0026) [lead decisions 2026-11-17]:

- **Partial supplier invoices.** Price difference of a line matched to a receipt line = (invoice unit price − receipt unit price) × invoiced qty, i.e. invoice value − round(receipt ledger value × invoiced base qty / received base qty); never total vs total. The base qty matched is stored on the invoice line (`matched_qty_base`, also for goods received by the invoice itself; lines confirmed before 0030 count as the whole receipt line). Several invoices / lines can match one receipt line until it is used up; more than remains → `over_invoiced` (replaces the old one-line-per-receipt-line `document_linked`). `app.receipt_line_open_qty(receipt_line)` (`purchases.view`) gives what is left. A matched line needs a quantity (`invalid_quantity`).
- **Stock partly consumed:** only the share still on hand (item's company-wide qty, capped at the invoiced qty) is posted as a revaluation; the rest is stored on the line: `price_diff_unposted_centimes` + `price_diff_unposted_reason` `consumed` (or `negative_value` when the change would make the item's value negative; then nothing is posted). `price_diff_posted` = a revaluation was posted.
- Item line of an invoice without a quantity → `needs_check` / `no_quantity` (a line reason found at insertion, e.g. `invalid_qty`, wins).
- **Revaluation rows of `stock_movements` need `purchase_prices.view`** on top of `stock.view_movements` (policy): office, warehouse, checker do not see that a price changed.
- Supplier opening balance with due date before the as-of date → `invalid_event`. Invoice / credit note with total 0 → `needs_check` / `zero_total` (a flag only; confirming is not blocked). One AI proposal feeds one document: `propose_supplier_invoice` with an `ai_proposal_id` already on a supplier document or a material usage → `document_linked` (unique index backstop on `supplier_invoices`).
- Tests: `test/block2-review-fixes.test.ts`.

`0031_block3_review_fixes` (review of 0028–0029) [lead decisions 2026-11-17]:

- **Payment terms are approved text.** `app.update_invoice` bumps `text_rev` when `payment_terms_text` changes (also NULL -> text), like a description, rate or exemption note change; the waiting invoice check becomes `superseded`. Several changes in one call bump once. A customer's first invoice then needs a new approval (`check_required`).
- **Partial credit notes, cumulative pricing.** A part of a line = `app._line_amounts(already credited qty + this qty)` − amounts already credited (posted and draft credit notes); all that is left still takes the line's remaining amounts. Pieces never add up to more than the line (4 × 0.001 of a 0.004 line at 500, TTC 2 -> 1, 0, 1, 0). A piece may be 0.
- **`app.quote_margin` returns the real margin**: `round((ht − estimate cost) × 10000 / ht)` from the quote's rounded HT (NULL for a quote by hand or HT 0; may be negative). `quotes.margin_bp` still stores the margin asked (not granted).
- **Kept as is:** `post_credit_note` needs company and customer legal details approved; while a change waits for the Checker -> `check_required` (drafts can still be created).
- Tests: `test/block3-review-fixes.test.ts`.

`0035_plan3_final_fixes` (Sonnet Block 4 review + Fable final review) [lead decisions 2026-11-17]:

- **Advance payments.** Allocating a payment to a document dated after it stays allowed. In `receivables_aging` / `payables_aging` an allocation counts only from **max(payment date, document date)**; before that the amount is the payment's unallocated advance (5000 paid 2025-01-05 on an invoice of 2025-03-02: as of 2025-02-01 unallocated 5000; as of 2025-03-31 allocated).
- **Aging at a past date = the facts of that date.** New append-only table `payment_status_history` (status, `on_day`; written by a trigger on `payments` at recording and at every status change; back-filled for older payments, whose intermediate `deposited` is not known). New column `payment_allocations.released_on` = the day a bounce / cancel released it. An allocation counts at `p_as_of` when the payment's status that day is not bounced / cancelled, it was not released by then, and payment and document are both dated by then. A **manual** `release_allocation` ("allocated by mistake") leaves `released_on` NULL: it counts at no date. A cheque bounced after the as-of date shows as paid-waiting (pending) at that date. Still on today's status: `instruments_due`, `vat_settled_summary`.
- **Cleared cheque / LCN can bounce** (bank reversal): `cleared -> bounced` (date not before clearing); allocations released, the invoice is owed again. Cleared -> deposited / cancelled stay `invalid_transition`; cash / transfer cannot bounce.
- **Credit note on a paid document:** never negative debt. A document's negative open amount goes to a separate column: `receivables_aging.customer_credit_centimes` (we owe the customer), `payables_aging.supplier_credit_centimes` (the supplier owes us). Both functions were re-created with that last column.
- **`app.cancel_expense(expense_id, reason)`** (`expenses.confirm`): confirmed -> `cancelled` (new value of `app.proposal_doc_status`), `cancelled_by` / `cancelled_at` / `cancel_reason`, number kept. A cash expense gets a `reversal` row (+total, source `expense`, dated today). Out of project actuals and both TVA summaries (they count confirmed expenses only). Errors: `invalid_event` (reason NULL / blank), `not_found`, `already_decided` (cancelled), `invalid_transition` (not confirmed), `project_closed`. `insufficient_cash` is checked by `_post_cash` but cannot fire: the reversal puts cash back. Guard trigger: only confirmed -> cancelled, with all three cancel columns; a cancelled expense never changes again.
- **Pilot safety switch `companies.invoicing_live`** (default **false**). `post_invoice` / `post_credit_note` raise `not_live` right after the draft check while it is false; a trigger on `invoices` refuses any draft -> posted invoice / credit note too (backstop). `app.set_invoicing_live(bool)`: **owner only**; switching on needs every `required` row of `invoice_mention_rules` `verified = true` (else `mentions_unverified`); switching off is always allowed. Members can read the flag.
  **Test fixtures switch it on directly as the admin** (`seedInvoicing(t, name, { live })`, default `true`; `goLive(t, companyId)` in `test/fixtures/invoicing.ts`), without verifying the rules. `test/plan3-final-fixes.test.ts` verifies the rules **in its own database only** to test the real switch; `invoices.test.ts` still checks the shipped rules are all unverified.
- **Printed number `invoices.display_number`**, built at posting from `companies.invoice_number_format`, default `'{kind_prefix}-{year}-{number:0000}'` -> `FA-2025-0001` (invoice), `AV-2025-0001` (credit note). **[Verify with Ali / accountant: the format and the FA / AV prefixes.]** Tokens `{kind_prefix}`, `{year}`, `{number}` / `{number:0…0}` (zero padding; a wider number is printed whole). `app.set_invoice_number_format(text)`: owner only; all three tokens required, no other braces, at most 64 characters (`invalid_event`). A new format applies to later postings only. Frozen: posted rows are immutable; CHECK display_number set <=> posted invoice / credit note; unique per company. Openings have none.
- Not audited on purpose: `payment_status_history` (append-only, no amount).
- Tests: `test/plan3-final-fixes.test.ts`. `test/payments.test.ts`: the old "cleared cheque -> bounced is refused" assertion now checks cleared -> deposited / cancelled (refused), per the decision.

**Error codes added in 0035:** `not_live` (posting an invoice / credit note while `invoicing_live` is false), `mentions_unverified` (switching invoicing on while a required mention rule is unverified).

`0036_departments_and_pricing` [Ali 2026-11-17, DECISIONS.md]:

- **Department role templates.** A company created from now on gets 12 roles: `owner`, `admin`, `achats` (Achats), `ventes` (Ventes), `finance` (Finance), `rh` (RH), `magasin` (Magasin), `production` (Production), `checker`, `worker`, `rep`, `driver`. Draft-only: `worker`, `magasin`. Lists in the table under "Access" below and in `TEMPLATE_ROLES`. They are starting templates the CEO edits.
  - **New companies no longer get `office`.** Existing companies keep their `office` role exactly as it was (id, name, 23 codes, members). Its `template_role_permissions` rows stay, frozen, so the old list is still on record.
  - **`warehouse` is renamed `magasin`** (the key in `template_role_permissions` and in existing companies' `company_roles.template_key`). The role keeps its id, codes and members; its name becomes `Magasin` only if it was still the untouched `warehouse` and no other role is called Magasin.
  - **Existing companies get the missing department roles** (achats, ventes, finance, rh, production). Their other roles, including `admin`, keep their codes (templates are a starting copy). If the CEO already has a role with the same name (e.g. his own "Finance"), the template is skipped and his role is left alone.
  - **Admin = every code of the catalogue** (until 0037, which takes stock value and profit off the admin template). What stays the owner's alone is not a permission: roles and members, `set_invoicing_live`, `set_invoice_number_format` (hard-wired to `app.is_owner()`).
- **Prices typed without VAT for new companies:** `companies.prices_include_vat` default `false` (existing companies keep their value). VAT is added at the bottom; rounding stays line by line (`app._line_amounts`: HT = round(qty x price), VAT = round(HT x rate / 10000)). Example: 3 x 3333 + 1 x 2 + 1 x 2 at 20 % -> HT 10003, VAT 2000 + 0 + 0 = 2000 (one rounding on the total would give 2001).
- **Invoice number format locked** (`format_locked`): `app.set_invoice_number_format` checks owner (`forbidden_role`), then the format (`invalid_event`), then refuses while `invoicing_live` is true **or** once a numbered invoice / credit note exists (switching invoicing off does not unlock it). A trigger on `companies` refuses the same change from any other write path. Set the format **before** going live.
- **VAT months never change after the fact** **[Verify with the accountant]**. A later event shows in the month it happens, as a negative line; an earlier month is never rewritten.
  - `app.vat_summary` (document date): a cancelled expense stays in its expense month and adds a line `source = 'expense_cancelled'` (negative base and VAT) in the month it was cancelled (`cancelled_at`, Casablanca). Credit notes were already in their own month. (Replaces 0035's "a cancelled expense drops out of both summaries".)
  - `app.vat_settled_summary` (money date): per document, settled VAT at the end of a day D = V if the allocations counted at D reach T, else the sum of round(allocation x V / T); T and V = the document net of credit notes dated on or before D; an allocation counts from the first day its payment was `cleared` (`payment_status_history`) until its release day (`released_on` for a bounce / cancel, else the day of `released_at` for a release by hand). A month = settled(last day) - settled(day before the month). Without credit notes or releases this gives exactly the 0034 figures. Now: a cheque cleared in April and bounced in May -> April keeps its VAT, May has the negative; a credit note in July on an invoice paid in June -> June unchanged, July negative; a transfer cancelled later or an allocation released by hand -> negative on that day; a cancelled expense -> + on its date, - on the cancellation day. A month where a credit note does not move the settled VAT gives no row. (Replaces "still on today's status" of 0035 for this function.)
  - **Not covered:** a document, payment or status **typed with a date in an earlier month** still lands in that month (event date, not typing date). Locking declared months would need a "declared" flag per month (not built).
- Test helper: `seedCompany` now seeds a company **as it stands after upgrading from before 0036** (the 12 templates + the legacy `office` role, prices with VAT), so older tests keep their meaning. Tests that relied on admin being "purchase prices without stock value" now use `achats` (admin holds everything). Tests: `test/departments-and-pricing.test.ts` (new-company templates, upgrade of a pre-0036 database, HT lines, format lock, stable VAT months).

**Error code added in 0036:** `format_locked`.

`0037_admin_without_costs` [Ali 2026-11-17]:

- **Admin no longer sees stock value or profit by default.** The `admin` template = every code of the catalogue **except** `costs.view`, `stock_value.view` and every code whose `requires` chain reaches one of them: today `costs.view`, `costs.edit`, `stock_value.view`, `audit.view`, `stock.correct` (39 of 44 codes). `stock_value.view` goes too because it is what opens `item_costs`, `item_cmup` and the non-purchase values of `stock_movement_values`. Admin keeps `purchase_prices.view`, so it still sees receipt / opening values and the last purchase price. The CEO ticks the removed codes on the role if he wants them. Same list in `TEMPLATE_ROLES.admin` (`ADMIN_EXCLUDED` in `src/permissions.ts`) and in `template_role_permissions`.
- **Existing companies, rule:** an admin role (`template_key = 'admin'`) whose codes are **exactly** the 0036 admin template set (every code, never edited) loses those 5 codes. An admin role the CEO **edited** in any way (added or removed any code) is **left as it is**, cost codes included. Admin roles from before 0036 hold the older list (no cost codes) and are not touched.
- Owner (no rows, everything) and every other template (`finance` keeps `costs.view`) are unchanged.
- Tests: `test/admin-without-costs.test.ts` (admin gets 0 rows from `item_costs` / `item_cmup` / `audit_log`, purchase values only from `stock_movement_values`, `forbidden_role` from `project_actuals` / `quote_margin`; upgrade of a 0036 database: untouched admin trimmed, CEO-edited admin kept, finance and owner unchanged).

`0038_odoo_import` [Ali 2026-11-17, DECISIONS "Odoo import"; used by `tools/odoo-import`, see its `MAPPING.md`]:

- **`import_refs`**: one row per record brought in from Odoo — (company, source `odoo`, entity `customer | supplier | product | customer_invoice | supplier_bill`, Odoo ref) unique, `target_id` (our row), `data` jsonb (values we have no column for yet: email, sale price, cost, category, Odoo total; ≤ 16 KB). **Owner only**, hard-wired to `app.is_owner()` like the invoicing switch (an import is a CEO action; `data` may hold costs): SELECT policy, `app.record_import_ref(entity, ref, target, data)` (target must exist in the entity's table in the company -> `not_found`; same ref -> `duplicate_document`; bad entity / blank ref / non-object data -> `invalid_event`) and `app.find_import_ref(entity, ref)`. Append-only (app_user: SELECT only). No `*_centimes` column, so not audited; the rows it points to are.
- **Opening open items.** New nullable column `opening_ref` on `invoices` and `supplier_invoices` (only on `kind = 'opening'`). NULL = the old lump opening balance; set = one unpaid document from before the system, referenced by its Odoo number. The "one opening per partner" indexes now mean "one **lump** opening per partner"; `opening_ref` is unique per company and table. `app.add_customer_open_item(customer, reference, amount, date, due)` (`sales.post`, dates like the customer opening: `invalid_date`) and `app.add_supplier_open_item(supplier, reference, supplier_ref, amount, date, due)` (`purchases.post`, due before date -> `invalid_event` like the supplier opening). A lump opening and open items never mix for one partner (`already_decided` both ways; the old functions already refuse when any opening exists). Same reference twice -> `duplicate_document`. Openings stay posted / confirmed at once, unnumbered, outside mentions and TVA summaries; they count in the agings by their own date and due date.
- Tests: `test/odoo-import-support.test.ts`.

## Access: roles and permissions (0012–0014, 0017)

Access is **by permission**, not by fixed role [Ali 2026-11-17]. Each company has its own roles; each role holds a set of permission codes. The CEO (owner) creates, copies, renames and ticks roles and assigns people.

- **Owner has everything.** The owner role (`is_owner`) holds every code and has no `role_permissions` rows, so it can never be incomplete. It cannot be deleted, deactivated, made draft-only or lose `is_owner` (`owner_role_locked`). The last active owner cannot be removed (`last_owner`).
- **Only owners edit roles** (hard-wired to `app.is_owner()`, not a permission, so nobody can tick rights for himself). **People** are managed by owners and, since 0039, by a holder of `users.manage` within limits (see "Delegated account admin" below).
- **Shop phones are draft-only.** A `users.is_shop_account` member must be on a `draft_only` role, and a draft-only role holds only shop-safe codes (`production.draft`, `stock.view_movements`) (`draft_only_role`).
- **`requires`:** ticking a code adds what it needs, transitively. E.g. `costs.view` adds wages, purchase and sale prices; `production.confirm` adds `stock.post` (0017: confirming usage posts stock).
- Default deny: unknown code, inactive role, no role, no membership -> no access. A change applies on the user's next request.
- Templates created with each company (0036): `owner`, `admin`, `achats`, `ventes`, `finance`, `rh`, `magasin` and `worker` (draft-only), `production`, `checker`, `rep`, `driver`. `office` is legacy (companies from before 0036 only). Exact lists in `TEMPLATE_ROLES` (`src/permissions.ts`); every list is closed under `requires`. Templates are a starting copy; after that they are per-company data.

  | Template (name) | Codes (requires included) |
  |---|---|
  | `admin` | every code of the catalogue except stock value and profit (0037): no costs.view / costs.edit / stock_value.view / audit.view / stock.correct (39 of 44: `users.manage` added in 0039, `devices.manage` removed in 0041); not owner: role editing, invoicing switch and number format stay the owner's |
  | `achats` (Achats) | purchases.draft / view / manage / post, purchase_prices.view, partners.view, supplier_payments.view / record, stock.post, stock.view_movements |
  | `ventes` (Ventes) | sales.view / manage / post (quotes, orders, delivery notes, invoices, credit notes), sale_prices.view, partners.view / edit, payments.view / record, stock.post, stock.view_movements; no costs.view |
  | `finance` (Finance) | cash.view / manage (incl. bank balance), payments.view / record (incl. allocations), supplier_payments.view / record, expenses.draft / view / confirm (confirm, reject, cancel), vat.view, costs.view; required: sales.view, purchases.view, sale_prices.view, purchase_prices.view, partners.view, wages.view, employees.view |
  | `rh` (RH) | employees.view / edit, wages.view / edit (payroll later) |
  | `magasin` (Magasin) | production.draft, stock.view_movements, purchases.draft (the old `warehouse`, draft-only) |
  | `production` (Production) | production.draft / manage / confirm, stock.post, stock.view_movements |
  | `checker` | numbering.view, stock.view_movements, employees.view, sale_prices.view, partners.view, text.check, sales.view |
  | `worker` | production.draft (draft-only) |
  | `rep` | production.draft |
  | `driver` | production.draft, expenses.draft |
  | `office` (legacy) | catalog.edit, numbering.view, stock.view_movements, stock.post, employees.view / edit, wages.view / edit, production.draft / manage / confirm, sale_prices.view, projects.manage, partners.view / edit, purchases.draft, sales.view / manage / post, cash.view, payments.view / record, expenses.draft |

  Mapping notes: supplier invoices are under `purchases.manage`; "customers" is `partners.edit`, which also covers suppliers (one code for both); "picking" has no code of its own (delivery-note posting is `sales.post`), so `magasin` keeps the old warehouse rights only.
- Cost data (`item_costs`, `item_cmup`, `stock_movement_values`, `app.item_last_purchase_price`, `app.company_overhead_bp`, estimates, budgets, actuals, audit log) is behind `costs.view`, `stock_value.view`, `purchase_prices.view`, `wages.view` or `audit.view`. Every member still sees `stock_levels` and movement quantities need `stock.view_movements`. **Where a section below says "owner only", read: the permission named there, which the owner holds by default** (those sections describe Plan 2, before 0013).

**Money rule (0016)** [Ali 2026-11-17: amounts include VAT]:

- Amounts are typed **TTC** (VAT inside). The **VAT part is stored beside them as an amount** (`vat_centimes`, never a rate). HT is always derived: total − VAT.
- Each company has a **cost basis**, `ttc` (default) or `ht`, which decides the figure that feeds movement values, CMUP, stock value, last purchase price, estimates, budgets and actual cost. Set with `app.set_company_cost_basis` (`costs.edit`), **locked at the company's first stock movement** (`basis_locked`; switching later needs revaluation movements, Plan 3).
- **Gross margin = (sale price − sale VAT) − cost.** VAT charged to the customer is never profit.
- **Watch out:** under `ttc`, a company that recovers VAT on purchases sees a margin that is **too low** (its costs carry VAT it gets back). The accountant decides the basis **before the first stock entry**.

**Rounding:** view `item_cmup` returns the CMUP as an **unrounded** `numeric` (centimes per base unit). Anything that shows or stores it rounds **half-up to whole centimes** at that point; posted movement values are already rounded by `app.post_stock_movement`.

**Trust model:** the API connects as a login role and, per request, runs only **fixed, parameterised queries** as `app_user` (`SET LOCAL ROLE app_user` + `set_config(..., true)`, see `src/testing.ts`). It never runs raw SQL sent by a client. The database **trusts** `app.user_id`, `app.company_id` and `app.device_id` as set by the API (it checks membership and role, not who set them). Device revocation and invites belong to the login plan.

**Extra error codes** beyond the plan list: `last_owner`, `invalid_movement`, `not_found` (row missing or in another company), `invalid_event` (bad draft input, e.g. a device sending `auto_pause`), `invalid_quantity` (estimate asked for a quantity of 0 or less).

**Error codes added or widened in 0012–0017:**

| Code | When |
|---|---|
| `not_member` | no valid company context (no active membership) |
| `unknown_permission` | a function or the CEO names a code that is not in the catalogue |
| `forbidden_role` | (kept from Plan 2) the role lacks the permission, or a non-owner manages roles |
| `role_inactive` | putting a member on an inactive role |
| `owner_role_locked` | deleting, deactivating, making draft-only or ticking codes on the owner role; making a second owner role |
| `draft_only_role` | a shop account on a non-draft role, a non-shop-safe code on a draft-only role, or leaving draft-only while a shop account uses the role |
| `role_name_taken` | creating or renaming a role to a name already used in the company (case-insensitive) |
| `role_in_use` | deactivating a role that still has active members |
| `basis_locked` | changing the cost basis after the company's first stock movement |
| `invalid_event` | also: `set_role_active` with NULL, `set_company_cost_basis(NULL)` (0017) |
| `invalid_amount` | also: wage rate (0015), sale VAT below 0 or above the sale price (0016) |
| `invalid_movement` | also: receipt / opening VAT below 0 or above its total, or VAT on any other movement type (0016) |

## Production memory (0007) — choices worth knowing

- **Step time** comes from the phone clock (`device_at`); `server_at` is kept beside it. A phone more than 5 minutes ahead of the server gives `check_reason = 'clock_ahead'` (still counted, flagged).
- **Late or long events wait for a decision (0011):** `device_at` more than 12 h before `server_at` -> `past_event`; an event closing an interval longer than 12 h (finish or `auto_pause`) -> `long_interval`. Stored with `needs_check`, kept in the start / finish order, but an interval touching a waiting event is **not counted** in minutes or labour. Owner / office decide with `app.decide_step_event(id, accept)` (`decision`, `decided_by`, `decided_at`; `needs_check` goes false, the reason stays). An interval over 12 h counts only once its closing event is accepted; a rejected event leaves the order. A run with a waiting event cannot be closed. Probe test: start 10 days ago + finish now -> nothing counted until both are accepted.
- Reason order (first that applies): `run_closed`, `no_open_start`, `already_started`, `past_event`, `long_interval`, `clock_ahead`.
- **Draft checks** (stored, never dropped): `run_closed`, `no_open_start`, `already_started` (a second start while one is open — not in the plan, added) are left out of the time maths; `clock_ahead` is counted.
- **Overlap split:** one employee's overlapping intervals (any runs) share each slice of time evenly.
- **Labour** = minutes × hourly cost copied onto the `start` event; later cost changes do not rewrite history. `app.run_step_minutes` has labour, so it is **owner only**.
- **Employees:** owner / office / checker see the rows; `hourly_cost_centimes` is writable (owner / office) but never selectable from the table — owner / office read it through view `employee_costs`. Workers see faces only, through `app.list_employee_faces()`.
- **AI log** (`ai_proposals`): owner only. Rejecting a usage line also marks its AI proposal `rejected`.
- **Checker writes nothing**, so checker cannot send step events or usage drafts either (plan said "any role").
- Confirming usage on a batch-tracked item fails with `invalid_movement` for now: the draft has no batch picker yet.
- **Usage drafts never fail on the quantity (0011):** a quantity that is NULL, <= 0, rounds to 0 at 3 decimals, or is too big is stored as `needs_check` / `invalid_qty`, with what the device sent in `sent_qty` / `sent_unit_id` (`proposed_qty_base` is then the rounded value or 0). The office rejects it or confirms with a quantity; confirming with no valid quantity -> `invalid_quantity`. `ai_photo` without photo or proposal -> `invalid_event`.
- **AI log caps (0011):** `app.log_ai_proposal` rejects a payload (model output) over 64 KB, `cost_micro_usd` outside 0..10,000,000, negative tokens or a blank kind / model with `invalid_event`.

## Estimate (0008) — choices worth knowing

- **Owner only.** Office, checker, worker get `forbidden_role`. Another company's owner asking for your product gets `n_runs 0`.
- Inputs: closed, non-abnormal runs; net confirmed usage (used − returned) per unit; step minutes after the overlap split; **last purchase price** (not CMUP); step rate = average **current** hourly cost of the employees who did that step.
- Medians and p10 / p90 use `app._percentile_cont`: the same interpolation as Postgres `percentile_cont`, but in exact `numeric` (the built-in works in floating point).
- The range (low / high) prices each run with **the estimate's lines only**: an item whose median is 0 (e.g. used in one run of three) is left out of the range too.
- A line item with no purchase price → every amount `NULL` and its id in `missing_price_item_ids`.
- Fixture with the plan's hand-computed numbers: `test/fixtures/estimate.ts` (`seedEstimateFixture`, reused by Task 8).

## Projects (0009) — choices worth knowing

- **Owner only** for budgets and actuals [Ali 2026-11-17] — the plan said owner / office / checker. `project_budgets`, `project_budget_lines`, `app.add_estimate_to_budget`, `app.project_budget_totals`, `app.project_actuals`: owner only. `app.create_project`, `app.accept_project`: owner / office. `app.assign_run_to_project`: **owner only** since 0011 (it moves costs between projects).
- `projects` rows: every member (workers pick a job by photo), but column `sale_price_centimes` is not granted; owner / office / checker read it through view `project_sale_prices`. [Call: hiding the sale price from shop roles is not in the plan.]
- **Budget = a copy of the estimate** (`app.estimate_product_lines` + one `overhead` line from `app.estimate_product_cost`; nothing recomputed). Several products can be added to one draft budget. No included run or a missing price → `no_estimate`.
- **Frozen on acceptance:** `accept_project` sets the sale price on project and budget, `status 'accepted'`, `frozen_at`. After that a trigger raises `budget_frozen` on any insert / update / delete of budget rows, for every role incl. `app_owner`. Before that the owner may edit line amounts or add lines by hand.
- **Actuals:** materials = −sum of the project's stock movement values (CMUP); labour = minutes × hourly cost copied on each start event, over the project's runs (all statuses); other = 0 until Plan 3; `gross_margin_bp` NULL without a sale price (or a sale price of 0).
- `assign_run_to_project` moves the run and its material-usage movements (only `project_id` changes). Closed / cancelled projects are not blocked yet.
- **Cost documents need a project link:** `test/cost-tables-meta.test.ts` holds `COST_TABLES = ['stock_movements', 'production_runs']`. **Every later plan that adds a cost document (supplier invoice, expense, payslip line, ...) must add its table there**, with `project_id` and a foreign key `(company_id, project_id) → projects`. The test also fails on any table with a `project_id` column but no such key.
- Extra error codes: `no_estimate`, `invalid_amount` (sale price NULL or below 0).

## Audit trail (0010) — choices worth knowing

- `app.audit_row()` (AFTER INSERT / UPDATE / DELETE, per row) writes `audit_log`: table, `row_id`, action, `old_row` / `new_row` as jsonb, `user_id`, `device_id`, `at`. An UPDATE that changes nothing writes nothing.
- `row_id`: the `id` column, or the trigger's arguments joined with `:` (`memberships` → `user_id`, `document_counters` → `project:2026`, `project_budgets` → `project_id`).
- Audited (`AUDITED_TABLES`): `companies`, `memberships`, `enrolled_devices`, `document_counters`, `employees`, `stock_movements`, `material_usages`, `production_runs`, `projects`, `project_budgets`, `project_budget_lines`.
- Not audited, on purpose: `step_events` (already append-only), `item_costs` (derived; each change is an audited stock movement). `users` is global (no `company_id`) and is not audited yet — sign-in / user changes come with the login plan.
- **Append-only for everyone:** `app_user` has SELECT only; a trigger raises `immutable_row` on UPDATE / DELETE / TRUNCATE even for `app_owner`.
- **Owner only** reads it [Ali 2026-11-17] — the plan said owner / office / checker.
- Old and new rows carry cost columns (e.g. `hourly_cost_centimes`, `value_centimes`); fine because reading the log needs `audit.view`, which requires `costs.view` and `stock_value.view` (since 0012/0013).

## Stock: foreign ids (0011)

`app.post_stock_movement` and `app.transfer_stock` answer `invalid_movement` (never a raw foreign-key error) for an item, location, batch or project of another company, and for a batch of another item.

## Plan 4: login, people, set-up, files (0038–0040)

**Login (0038).** Schema `auth`, owned by `app_owner`, readable by nobody: `credentials` (phone number, PIN hash + salt made by the API with scrypt and a pepper the database never sees, failed count, lock), `device_secrets` (SHA-256 of each phone's secret), `enrolments` (SHA-256 of one-time codes, 10 minutes), `sessions` (SHA-256 of tokens, 12 h), `events` (append-only: ids, kinds and times, never a hash). Role `app_auth` may only execute the `auth.*` login functions; `app_user` cannot see the schema. The attempt is counted **before** the API compares the PIN; 5 wrong -> locked; a locked person's sessions stop.

**Delegated account admin (0039)** [DECISIONS 2026-11-17, "like Google Admin"; limits are Claude's call]:

- New code `users.manage` (no `requires`, not shop-safe). In the **admin template** for new companies; the owner holds it implicitly. **Existing companies' admin roles are not changed** (no migration widens a right); the CEO ticks it.
- A holder may: add people (`create_member`: user + membership + phone, no PIN yet; `create_shop_account`), deactivate / reactivate them in this company (`set_member_active`, ends their sessions), reset a PIN (`reset_pin`: PIN cleared, sessions end, one phone may choose a new PIN — login answers `new_pin_required`; since 0041 the admin names that phone), unlock (`unlock_member`: the old PIN is forgotten too, like a reset; since 0041 on a named phone), make phone codes and revoke phones (`create_enrolment`, `revoke_device`, `list_devices`), give an existing role (`set_member_role`), and read `list_members` / `list_assignable_roles`.
- Limits, in the database, for a holder who is not an owner (`forbidden_role`):
  1. never acts on a person on the owner role, never gives the owner role;
  2. never gives a role holding a code he does not hold himself;
  3. never acts on a person whose role holds a code he does not hold (a phone code or a PIN reset for a stronger account would be a take-over of that account);
  4. role editing (`create_role`, `rename_role`, `set_role_permissions`, `set_role_active`, `list_roles`) stays owner-only.
- `reset_pin` is refused for a person who is also a member of another company (one PIN serves every company), for the owner too — `forbidden_role` in 0039, `other_company` since 0041 (also for `unlock_member` and `create_enrolment`); `invalid_event` for a shop account.
- Every action is written to `auth.events` with `by_user_id` (and `role_id` for `member_created`, `shop_account_created`, `role_assigned`). New kinds: `member_created`, `shop_account_created`, `member_deactivated`, `member_reactivated`, `pin_reset`, `role_assigned`; `unlocked` now also has a `by_user_id`. `memberships` and `enrolled_devices` stay in the audit log as before.
- Direct table writes to `memberships` stay owner-only by policy (the API never uses them).

**Set-up writes (0039).** Every write the registry holds is one `app.*` call. `save_unit`, `save_item`, `save_location`, `save_product`, `save_product_steps` (`catalog.edit`) and `save_employee` (`employees.edit`) take `jsonb` with fixed keys: an unknown key -> `invalid_event`; `id` absent or null = create; a key present = set it, absent = unchanged. Items and products need a photo; an item without a code gets the next `IT-nnnn` (name = code); an item's base unit cannot change once it has stock movements (`invalid_event`). `save_product_steps` takes the steps in their new order; a step left out is deactivated and moved after the list, never deleted. The wage never goes through `save_employee` (key refused): it stays `app.set_employee_hourly_cost` (`wages.edit`). The direct table grants of 0005 / 0007 are unchanged (later hardening).

**Reads (0039).** `list_employees` (`employees.view`) and `usages_to_confirm` (`production.confirm`) raise `forbidden_role`, so a shop phone is refused rather than given an empty list. `open_runs` (any member): open runs with the product's active steps in order and who is on each step now.

**Files (0040).** `files(id, company_id, kind, mime, bytes, sha256, created_by, created_at)`. The phone makes the id before upload; `app.register_file(id, kind, mime, bytes, sha256)` (any member) returns the id, and the very same call again returns it again (offline retry); the same id with other bytes, another kind or from another company -> `invalid_event`. Kinds: `catalog` and `material` are seen by every member of the company; `document` (prices on it) only with `purchases.view`, `sales.view` or `expenses.view` — so a shop phone that sent a delivery-note photo cannot read it back. PDF only as a document. The API reads the row as the caller before serving the bytes (`GET /v1/files/:id`: not visible = 404). The type is read from the bytes by the API (JPEG / PNG / WebP / PDF), at most 5 MB. A photo column holds `file:<id>`.

**Error codes added in 0039:**

| Code | When |
|---|---|
| `phone_taken` | `create_member` with a phone number another person already has (any company) |
| `code_taken` | `save_unit` / `save_item` with a code already used in the company |
| `forbidden_role` | also: a `users.manage` holder outside his limits (owner, owner role, a role or person holding a code he lacks); `reset_pin` on a member of another company until 0041 (now `other_company`) |

API-only codes (in `contract/src/errors.ts`, not raised by the database): `invalid_code`, `invalid_login`, `weak_pin`, `pin_not_allowed` (0038), `new_pin_required` (login after a PIN reset, 0039), `invalid_file` (upload whose bytes are not an allowed type, or a PDF outside `document`, 0040), `too_large` (over 5 MB, HTTP 413).

**Security review fixes (0041)** [DECISIONS 2026-11-17 "Security review answers (Block A)"]:

- **PIN right expires.** `auth.device_secrets.may_set_pin_until`: 24 h after the enrolment or the reset. `auth.pin_context` / `auth.set_pin` accept a phone only while the right is open and not expired. `set_pin` locks the credential, re-reads the right, then closes it on **every** phone of the person (a second phone's stale right cannot replace the PIN; two phones racing: the first wins).
- **Reset / unlock on one chosen phone.** `app.reset_pin(user_id, device_id)` (returns nothing) and `app.unlock_member(user_id, device_id)`: the admin picks the phone the person holds in front of him; it must be an active, non-shop phone of that person in this company (`not_found`). Every other phone of the person loses the right — so after an unlock, the phone that caused the lock (e.g. a thief's) cannot set the PIN. Lost phone: `revoke_device` + a new code. The one-argument forms are dropped. A locked-out sole owner is unlocked by Mosaid support (`npm run reset-owner`, after a call and an ID check).
- **`devices.manage` removed** (catalogue now 44 codes). `app_user` has no INSERT / UPDATE / DELETE on `enrolled_devices` (table and column grants revoked, insert / update policies dropped): a phone row is made only by `auth.redeem_enrolment` and revoked only by `app.revoke_device` (owner or `users.manage`).
- **`other_company`**: `create_enrolment`, `reset_pin`, `unlock_member` on a person who is also a member of another company (a phone code or a PIN reset from one company would take over a login that serves another).
- **Upload caps**: `app.register_file` refuses a NEW file (`quota_exceeded`) when, over the last 24 hours, the company already has 500 files or the new file would pass 1 GiB, or the caller himself already has 100 files or would pass 200 MiB (so one member or a stolen shop phone cannot use up the company's window). Serialised per company with an advisory lock. A retry of a file already registered is always answered.
- **Lock order**: `_forget_pin` (reset / unlock) locks the credential row first, then the phone row — the same order as `auth.set_pin`, so the two cannot deadlock.
- **Photo references**: `create_member`, `save_item`, `save_location`, `save_product`, `save_product_steps`, `save_employee` take only `file:<uuid>` (stored lower-case; `invalid_event` otherwise; a location photo may stay empty). Existing rows are not touched. Older write paths (projects, partners, usage lines, direct table writes) are checked only by the API contract (`PhotoPath`), not in the database.
- API side (no database change): QR-only enrolment (the 8-digit form is refused by the schema), `/v1/auth/enrol` limited per IP only, 10 per minute by default (`ENROL_IP_MAX_PER_MIN`; no global failure counter: it would let anyone block every company's enrolment, and a 256-bit QR code cannot be guessed), a shop session runs only ops flagged `shop` (403 `forbidden_role` from the API), uploads check the session before the body is read, per-IP limits on `/v1/op`, `/v1/files`, `/healthz`.

**Error codes added in 0041:**

| Code | When |
|---|---|
| `other_company` | `create_enrolment` / `reset_pin` / `unlock_member` on a person who is also a member of another company (HTTP 403) |
| `quota_exceeded` | `register_file`: the company's or the caller's 24-hour upload cap is reached (HTTP 409) |

## Views guard

`test/rls-meta.test.ts` fails on any view in schema `app` or `public` that is neither `security_invoker = true` nor calls `app.current_company_id()` in its definition (a view otherwise runs as `app_owner`, which bypasses RLS).

## Not done yet / pending

**The accountant must verify before the pilot.** Each item is marked `[Verify]` (or `verified = false`) in the migration named:

- **Invoice mentions:** every row of `invoice_mention_rules` is `verified = false` and provisional (`0029_invoices`). Required fields, wording and the due-date rule are unconfirmed. Until each required row is verified, the owner cannot switch `invoicing_live` on (`0035`), so no real invoice can be posted.
- **Printed invoice number:** format `{kind_prefix}-{year}-{number:0000}` and prefixes FA / AV (`0035`) — Ali / accountant to confirm. Settle it before going live: the format is locked from then on (`0036`).
- **Stable VAT months** (`0036`): a later bounce, cancelled expense, credit note or release shows as a negative line in its own month; earlier months never change. Confirm this is how the declaration is corrected, and what to do with a document typed with a date in a month already declared.
- **ICE format:** the 15-digit shape, the check digit and other forms (`0024_partners_and_checks`).
- **VAT rounding and VAT regime:** how each amount is split (`0028_sales_documents`, `0034_expenses_and_vat_summary`), the TVA summary's regime and deductibility (`0034`). No VAT rate is seeded; the accountant gives the rates in force (`0024`).
- **E-invoicing fields:** the UBL unit codes and the required fields (`0028`, `0029`).

**Later plans (not started):** bank statement import, accountant export, payroll, distribution rounds, tenders, and the apps.

## Plan 3 to-do (from the review)

- DONE 0020: value-only revaluation movements and reversal movements (the ledger is append-only; corrections go through new rows).
- DONE 0021: freeze minutes and labour per run when it is closed, and finished products into stock (`close_production_run`).
- DONE 0022: batch split (FEFO, `app.suggest_batches`) when confirming usage of a batch-tracked item.
- DONE 0023: `close_project` / `cancel_project` / reopen functions, and block new runs / reassignment onto closed or cancelled projects.
- Invoice numbering: the year comes from the invoice date; no backdating into a year already numbered.
- Redacted audit view for the accountant (no wage or cost columns they should not see).
