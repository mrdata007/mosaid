# TASK 1 — Foundations (phase X0)

Read `README.md` in this folder first. Design: `docs/superpowers/specs/2026-11-21-ledger-extensions.md`, **section 2.0 (a), (b), (c)**, section 2.5 (permissions), section 3.2 (migration numbers). Also read the ledger plan `docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md` only for its pattern (definer functions, `SENSITIVE_COLUMNS`, audit lists). You do not touch any ledger object.

**Branch:** `feature/ext-x0` (cut from `feature/accounting-extensions`)
**Migrations reserved:** `0260`–`0263` only. Planned names: `0260_legal_parameters`, `0261_audit_read_rules`, `0262_bank_accounts`, `0263` spare.
**Size:** about 6 working days. **Depends on:** nothing.

## Goal

Three small tables and rules that later phases (bank, payroll, export) need, built first so nothing sensitive is stored before they exist:

1. **`legal_parameters`** — the one home of legal figures (rates, ceilings, dates), dated, with a "verified" tick.
2. **Audit read rules** — the history log (`audit_log`) stops being readable in full by every `audit.view` holder; some tables need a second permission. Plus a **masking audit trigger** for sensitive tables.
3. **`bank_accounts`** — the company's bank accounts, RIB encrypted.

## What to build

**(a) `legal_parameters`** (design 2.0 a)
- Global table, **no company column**, read-only for the app, written **only** by an admin CLI `npm run set-legal-parameter` (model it on `api/src/cli/set-plan.ts` and the `set-plan` script in `api/package.json`).
- Columns: `code`, `valid_from`, `valid_to`, `value jsonb`, `source_url`, `source_date`, `verified_by`, `verified_at`, `verified_doc`. A new figure is a **new row, never an update** (append-only, no UPDATE/DELETE for any role).
- **The migration ships NO value.** Tests insert their own rows, clearly marked as test values.
- One read function `app.legal_parameter(p_code text, p_on date)` returning the row in force on that date. No row: raise `parameter_missing`. Row exists but `verified_at IS NULL`: the function returns it flagged unverified; a second function `app.legal_parameter_verified(code, date)` raises `rate_unverified`. (Later phases choose which one they call.)
- Add `parameter_missing` and `rate_unverified` to the three error lists and French labels.

**(b) Audit read rules** (design 2.0 b)
- New global table `audit_read_rules(table_name, permission_code)`. Change the `audit_log` read policy to: company AND `audit.view` AND (no rule for the row's table OR the reader holds the rule's code). Look at `db/migrations/0010_audit.sql` and `0013_permission_checks.sql` line ~88 for the current policy.
- **Masking audit trigger** (pattern: `0105_pointage_ops.sql`, `worker_proposal_ids`): a variant of `audit_row()` that logs who, when and which row, and writes the sensitive columns as `[masqué]`. Make it reusable (takes the list of columns to mask as a trigger argument). Ship it **unused**: no existing table is switched to it in this task.
- **Meta-test** (add to `db/test/permission-meta.test.ts` or a new file next to it): a table that has a column in `SENSITIVE_COLUMNS` AND an audit trigger must have an `audit_read_rules` row (or be on a short explicit exemption list with a reason).
- **Do this carefully, it changes who can read history on a live server.** For the tables that exist today and are in `SENSITIVE_COLUMNS` with an audit trigger, add a rule using the permission that **already guards that column today** (for example wage columns → `wages.view`). If you cannot tell which permission guards a table, **do not guess**: list it in your report under "Your call" and leave it out. The lead decides.
- The rules for **bank and payroll tables are not seeded here.** Their permission codes (`bank.view`, `payroll.view`) do not exist yet; each later phase adds its own rule rows in its own migration. (Lead's ruling, to keep codes out of X0.)

**(c) `bank_accounts`** (design 2.0 c)
- Per company: `label`, `bank_name`, `rib_enc` (encrypted by the API with the company key from migration `0064`; **last 4 digits in clear** in a separate column), `is_default`, `active`. At most one default per company. **No ledger column.**
- Managed with the existing `cash.manage` permission: definer functions to add, edit, deactivate (never delete), set default, with `_once` wrappers and the PIN. Reads through a definer function that never returns `rib_enc` to the browser, only the last 4.
- Encryption happens in the API, not in SQL: add the API op(s) and the encrypt step, following how `0064` company keys and `company_legal_details.bank_account` (0106) are handled. If the company-key helper is not reusable as is, stop and report instead of inventing a key scheme.
- Add the table to `AUDITED_TABLES`, the rls-meta `ALLOWLIST` pattern as the other company tables, and a `SENSITIVE_COLUMNS` entry for `rib_enc`.

## You may touch

`db/migrations/0260–0263_*.sql`; `db/test/` (new files, plus the meta-test and the shared lists in the README); `db/src/permissions.ts` only if you need a new code (you should not; X0 adds none); `api/src/cli/set-legal-parameter.ts` and `api/package.json` (one script line); `api/src/registry/` and `contract/src/` (new bank-account ops only); the shared lists listed in README "You DO append". **Nothing else.**

## Done when

- [ ] The three migrations exist, use only reserved numbers, run on an empty database **and** on top of `main`'s 0224 files in order.
- [ ] `legal_parameters`: ships no value; insert-only; `legal_parameter` returns the row valid on 2026-03-15 and a different row on 2026-09-01 (two test rows); missing row → `parameter_missing`; unticked row → `rate_unverified` through the strict function; the CLI inserts a row and refuses a second row for the same code with an overlapping validity range.
- [ ] Audit: a user with `audit.view` but without the rule's code reads **0 rows** of a test table that has a rule, and still reads rows of unlisted tables; a masked row shows `[masqué]` in the right columns and keeps who / when / row id; the meta-test fails if you remove a rule (prove it once, say how).
- [ ] `bank_accounts`: one default per company; two companies cannot see each other's rows; a user without `cash.manage` cannot write; the browser never receives `rib_enc`; deactivating keeps the row.
- [ ] Every new error code is in all three lists and has a French label. Every list is still closed under `requires`.
- [ ] Existing suites unchanged in result: `test:db`, `test:contract`, `test:api`, `typecheck` all green (state counts before and after).
- [ ] One Postgres 16 run, or an explicit "not run, Docker not available".

## Not in this task

Any bank statement, payroll table, ledger object, export, e-invoice, web screen, or permission code. Do not switch existing tables to the masking trigger.

## Questions to put in your report if they come up

Which permission guards each existing sensitive table; whether `0064` can encrypt an RIB as is; whether an existing test fails because of the new audit policy and which.

**Then stop (REVIEW STOP) and write the report.**
