# 04. Multi-tenant security, roles and audit trail

Method: static reading of the migrations, API and tests, plus a comparison with Tryton and iDempiere. No database was run. Nothing was changed. "Latest definition" means the last migration that replaces the object.

**Verdict: no P0.** I found no path that lets one company read or write another's data, or lets a user raise their own rights. The gaps are in the audit trail: what is recorded, and the fact that nobody in the company can read it properly.

## 1. What Mosaid does today

### Request entry and database roles
- The API login is a NOINHERIT, NOBYPASSRLS member of the runtime roles (`deploy/bootstrap.sql:11`, `db/migrations/0038_auth.sql:10`). Staff have a separate role and login that the customer API cannot assume (`0205_staff_core.sql:10`, `deploy/admin-login.sql:13`).
- One operation = one transaction with `SET LOCAL ROLE app_user` and transaction-local user, company, device and session settings (`api/src/executor.ts:175-181`). SQL is fixed per operation; no table or column name comes from the client.
- Entry order: session, shop-phone refusal, PIN, role and context, plan gate, pack gate (`executor.ts:358-412`).
- Every request re-checks the session, revoked device, inactive user or membership and lock state (`auth.session_context`, `0156_lockout_and_recovery.sql:209`).

### Row-level security and permissions
- `app.current_company_id()` returns a company only for an active user with an active membership (`0002_tenancy.sql:76-88`).
- `app.has_permission` / `app.is_owner` (latest: `0112_connector_rules.sql:15` and `:38`) require an active role and cut AI connectors down to connector-safe codes, owner included.
- A meta-test fails any new public table without `company_id`, RLS, a policy and the right owner (`db/test/rls-meta.test.ts`). Another guards sensitive cost, wage and price columns and permission literals (`db/test/permission-meta.test.ts`).
- A non-owner user administrator can only assign roles whose rights they hold themselves (`app._covers_role`, `0039_people_and_setup.sql:82`; `set_member_role` latest in `0930_no_second_owner.sql:113`). Only the owner edits role permissions (`0014_role_management.sql:291`).

### PIN step-up
- Business step-up: 60 minutes sliding. Account-security operations: PIN typed in the last 5 minutes (`executor.ts:74`, `:81`, `:91-115`, `:300-306`). Money amount thresholds are also gated in the database (PIN reduction, `1320_pin_reduction.sql`).

### Audit log
- `audit_log` holds company, table, row id, action, full old row, full new row, user, device, time (`0010_audit.sql:18-30`). Trigger `app.audit_row()` (`0010_audit.sql:36-78`). Update, delete and truncate are blocked even for the table owner (`0010_audit.sql:114-134`).
- Sensitive values are masked at write time (`app.audit_row_masked`, latest `0409_audit_read_rules_and_rib_mask.sql:21`).
- Reading needs `audit.view`, then a per-table permission, payroll, cheque and HR walls (latest policy `1222_inbox_hr_gatekeeper.sql:327`).
- A test keeps the audited list equal to the real triggers and forces every table with a money column to be audited or excused in writing (`db/test/audit.test.ts:529`, `:548`, list `NOT_AUDITED` at `:273`).
- What users actually see: a per-record history of a few chosen fields (`app.record_thread`, `0046_chatter_review.sql:122`; field list `chatter_tracked_fields`, `0045_chatter.sql:116` and later), and the Drive log (`api/src/registry/drive.ts:440-456`). Exports are logged too (`0600_export_log.sql`).

### AI and support access
- Connectors: no PIN, ever (`api/src/mcp/session.ts`), read tools run in READ ONLY transactions, restricted permission codes.
- Voice and text chat: read-only tool set, no PIN, payroll walled by the AI-channel marker (`api/src/voice-chat/tools.ts:94`, `api/src/ai/channel.ts`). Agent writes need a human approval that cannot come from an AI channel, and re-check permission and PIN (`api/src/agent/decide.ts`).
- Staff tools return metadata (masked e-mail, no business rows) and journal every action in `staff.audit_log`. I found no "log in as the customer" path (searched `impersonat`, `act_as`, `support_access` in `api/src/admin`).

## 2. Where Tryton is stronger
- **Rules are data.** Record rules are stored as filters with separate read, write, create and delete modes, combined as global (all must pass) and per-group (any may pass). The same definition filters searches and checks single records, and the error names the rule that refused.
- **Field-level access** is a table (model, field, group, read/write), checked centrally by the storage layer, not per function.
- **Record history** can be switched on for any model: each version is kept in a parallel history table, so a past state can be queried directly, with no screen-specific field list.

What to take: only the idea of one central, declarative place for "which fields show in history, and who may see them". Do not take a generic rule engine. Small companies will not configure one, and Mosaid's fixed policies are easier to test.

## 3. Where iDempiere is stronger
- **Change log per field:** one entry per changed column with old and new value, user, session and event type (insert, update, delete), switched on per table. Passwords, encrypted and non-loggable columns are skipped.
- **Every application write goes through one persistence base class**, so logging is not forgotten for a new screen.
- **Access matrix** per role at table, column, record, window and process level.

What to take: record *which columns changed*, even when values must stay secret. Do not take the matrix or application-level logging: Mosaid's database triggers are a better guarantee, because they also catch writes that bypass the application.

## 4. Edge cases Mosaid currently misses

### E1. A masked bank-account change is invisible. CONFIRMED
`company_legal_details.bank_account` and `bank_deposits.bank_account` are replaced by `[masqué]` in both snapshots (`0409_audit_read_rules_and_rib_mask.sql:59-60`, triggers `:72`, `:76`). Scenario: someone with rights changes the company bank account printed on invoices, a customer pays it, and the owner later opens the history. It shows an update whose old and new rows look identical, apart from anything else changed at the same time. The owner cannot tell the account was the thing that changed. The same applies to every masked column (employee CIN, hourly cost, day rate: `0263_mask_employee_audit_and_guard_bank_history.sql`). Supplier RIBs already keep the last 4 digits visible for this reason (`1483_bank_letters.sql:50`) and pay terms keep their own dated history; the company bank account does neither (I searched the audit tests and the migrations for a changed-column marker; there is none).

### E2. Product card changes leave no trace. CONFIRMED
`items` has one audit trigger, only for `invoice_policy` (`0077_invoice_policy.sql:51-52`). `app_user` may change `code, name, base_unit_id, min_qty_base, tracks_batches, active` (`0005_catalog.sql:115`), and definer functions update items (for example `0594_stock_settings_and_lots.sql:51`). Scenario: batch tracking is switched off for a product, or it is deactivated or renamed; nobody can say who or when. `locations`, `batches`, `products`, `product_steps`, `units` and `users` (names) are also absent from `AUDITED_TABLES`. The money-column meta-test does not catch them because they have no `*_centimes` column. `batches.expiry_date` is updatable by grant (`0005_catalog.sql:118`); I found no operation that uses it, so that one is SUSPECTED only.

### E3. The owner cannot read the audit log. CONFIRMED
`audit.view` exists and rows are collected, but the only readers are `record_thread` (a short field list) and `drive.log`. Searched: `audit_log` and `audit.view` in `api/src`, `contract/src`, `web/src`; the `web/src/admin/*Audit*` pages are the staff journal, not the company's. Scenario: "who changed this customer's credit limit, the sale price, or this employee's role?" The data is there, but answering needs a database query by us. This also covers deleted lines: `record_thread` shows nothing for child rows (quote lines, invoice lines, allocations).

### E4. Actor and channel are thin. CONFIRMED (by schema)
`audit_log` has only `user_id` and `device_id` (`0010_audit.sql:18-30`; no later `ALTER TABLE`). (a) A write approved from Mosaid IA in the app looks the same as a hand-typed one. (The approval itself is in `agent_pending_actions`, but nothing links the row change to it.) Connectors can be told apart through the device kind. (b) Command-line, staff and import-recovery writes have a NULL user (see `db/test/audit.test.ts:439`), and the company has no view of the staff journal. Scenario: the owner sees a change by "nobody".

### E5. A future audit screen could leak header amounts. SUSPECTED (no reader exists today)
`audit_read_rules` hides line tables behind price permissions (`0409...sql:5-16`) but has no rule for `invoices`, `sales_orders`, `purchase_orders`, `supplier_invoices` or `payments`. `audit.view` only requires `costs.view` and `stock_value.view` (`0012_permissions.sql:47`). A raw viewer built on the table would show document totals to a role lacking `sale_prices.view` or `purchase_prices.view`. I did not check whether any non-owner template role holds `audit.view` by default.

### Known gap (already recorded, not a new finding)
The server accepts any `employeeId` on `steps.record`, `steps.done` and `usages.propose` (`api/src/registry/production.ts:89-99`, `:178-183`), so a station can attribute work to another employee.

## 5. Recommended native implementation

No P0.

### P1
1. **Store the list of changed columns (E1).** Add `changed_columns text[]` to `audit_log`; fill it in `app.audit_row`, `app.audit_row_masked`, `app.audit_bank_account` and `app.tg_inbox_audit`, computed from the *unmasked* OLD and NEW. Names only, never values. For the company and deposit bank accounts, also keep the last 4 digits, as `supplier_bank_details` already does. Files: new migration, `db/test/audit.test.ts`, `db/test/audit-privacy.test.ts`. Effort S. Test: change only the company bank account; expect `changed_columns = {bank_account}` and no plaintext anywhere in the row.
2. **A small company history screen (E3, E5).** One definer function `app.audit_list(filters, cursor)` with `audit.view`, which applies the same conditions as the latest policy, returns only changed columns, and strips amount and price keys the caller lacks rights for (one declarative table: table, column, permission, label key). Read-only, no PIN. Show in Paramètres "Historique": date, person, record, field, before, after; filters by person, record and date. Files: new migration, `contract/src/ops` (new read op), `api/src/registry`, `web/src/apps/parametres`, add index `(company_id, at DESC)`. Effort M. Test: per role, assert hidden amounts stay hidden; company B sees nothing of A.
3. **Audit the master data (E2).** Attach `app.audit_row` to `items` (replacing the invoice-policy-only trigger), `locations`, `batches`, `products`, `product_steps`, `units`, and `users` name/active (the trigger needs a company id for `users`, so log it from the functions that rename or deactivate). Add to `AUDITED_TABLES`. Check the import path volume first: a large catalogue import adds one audit row per item. Files: new migration, `db/test/audit.test.ts`. Effort S. Test: toggle `tracks_batches`, expect one row with that column.

### P2
4. **Record the channel (E4).** Add `channel text` to `audit_log` (`web`, `connector`, `ai`, `cli`, `system`), from the already-set `app.ai_channel` setting and device kind; for CLI and staff writes set a transaction setting and show "Mosaid support" instead of blank. Files: new migration, `api/src/cli`, `api/src/admin/tx.ts`. Effort S. Test: an agent-approved action writes `ai`.
5. **Extend `chatter_tracked_fields`** to customer credit limit and hold, supplier payment terms, and item price, with `needs_permission` set. Effort S.
6. **Growth:** keep `audit_log` as is until it is measured to be large; then partition by month. No hash chain: the append-only triggers plus encrypted backups are proportionate for small companies.
7. **A catalogue-wide function test:** every SECURITY DEFINER function has a pinned `search_path` and no PUBLIC execute. Today this is asserted feature by feature (I searched `prosecdef` and `proacl` in `db/test`). A static scan found no definer function without `search_path`; grants set in loops could not be verified statically. Effort S.
8. **Station identity** (the known gap): when a station has a signed-in or face-recognised worker, the server takes the employee from that session. No new PIN. Effort M.

### Not recommended
A configurable record-rule engine, a column access matrix, more PIN prompts, or application-level logging in place of triggers.

## Where Mosaid is already stronger
- Isolation is enforced by PostgreSQL (RLS, non-bypass roles, definer functions), with meta-tests that fail new tables. Both reference products enforce access mainly in the application layer.
- The audit log is immutable by database trigger and written by the database, so a direct write is still logged.
- Sensitive values are masked before they are stored in history, and history reads have their own permission walls.
- Anti-escalation on role assignment, immediate revocation on each request, two PIN windows.
- Explicit AI limits: no PIN, read-only chat, human approval for agent writes, payroll walled off.
