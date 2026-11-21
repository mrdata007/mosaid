# Accounting extensions — hand-off for Codex and Gemini

Owner: Ali. Lead (integrator, reviews every merge): Claude. Design: `docs/superpowers/specs/2026-11-21-ledger-extensions.md` (Fable 5.2, from `main`). **The design says what to build; the task file says exactly what you do.** If the two disagree, stop and write it in your report. Do not decide it yourself.

Each agent gets **one task file** and works alone on its own branch and files. Read this README first, then your task file.

## The tasks

| Task | File | Who | Days (design estimate) | Starts when |
|---|---|---|---|---|
| 1 | `TASK-1-foundations-X0.md` | Ali assigns | 6 | Now |
| 2 | `TASK-2-einvoice-file.md` | Ali assigns | 5 | Now. Fully separate from Task 1: no shared file except the lists the lead owns. |
| 3 | `TASK-3-bank-import-B1.md` | Ali assigns | 18 | After Task 1 is merged **and** Ali has given real bank statements |
| — | Accountant export (design 2.1), bank-in-ledger (2.2 B2), payroll (2.3) | not written yet | 11 / 6 / 50 | After the ledger is merged (export, B2); after Ali names a pilot that needs it (payroll) |

Do only your task. Do not start another one, even if you finish early. Say so in your report.

## This overrides `.agents/rules/reviewer.md` for these tasks only

That file makes Gemini read-only. For these tasks Ali has assigned implementation, so you **may** create and edit files, but **only** the paths listed in your task file under "You may touch", on your own branch. Everything else in that file still holds: no secrets, no paid calls, no touching `.env`.

## Rules for every task (from `PROJECT.md`, `DECISIONS.md`, the ledger plan)

- **Branch.** Cut your branch from `feature/accounting-extensions` (it holds this brief and the design). Name is in your task file. Never work on `main`. Never push to `main`, never merge, never force-push, never rewrite history. Commit on your branch only.
- **Money** = integer centimes, MAD. No floats. Official figures are computed by code, never by an AI, never sent from the client.
- **Database writes** go only through `SECURITY DEFINER` functions in schema `app` with `search_path = app, public, pg_temp`. `app_user` gets no INSERT / UPDATE / DELETE. Every table has `company_id`, composite FKs and row-level security (company term AND permission term). Never a role name inside SQL.
- **Posted rows are immutable.** A mistake is fixed by a reversal, never an edit. Applied migration files are **never edited**; add a new one.
- **Write operations** use a client event id (`_once` wrapper) and ask for the PIN where the design says so. Same event + same content gives the first result; other content gives `invalid_event`.
- **Errors are codes.** Add each new code to `contract/src/errors.ts`, `api/src/errors.ts`, and the French label in `web/src/i18n/fr/`. No French text hard-coded in code.
- **Permissions.** Every list stays closed under `requires` (`db/test/permissions.test.ts` checks it). New permission codes go in `db/src/permissions.ts` with a matrix probe. Nothing new is shop-safe or connector-safe. The admin template never reaches `costs.view` or `stock_value.view`.
- **Migrations** use only PostgreSQL 16 features (PGlite runs Postgres 18 and will accept things the real server rejects). Use only the numbers your task file reserves. **No renumbering at merge**: main is deployed.
- **Legal figures** (rates, ceilings, deadlines, file layouts) are never constants in code. Tests may use test values, marked as test values.
- **No AI call, no paid service, no deploy, no server order, no secret in a file.** Free npm packages named in your task file are allowed (DECISIONS 2026-11-17); any other package, and any file download, needs Ali's yes first. State the name, source and size when you ask.
- **Delete nothing.** Move to `_to_delete/` and tell Ali.
- **Never claim something ran, passed or worked if you did not run it.** Paste the real test output summary in your report.

## Shared files (the lead owns the lists)

Almost every migration task touches shared lists. To avoid collisions:

- **You do NOT edit:** `api/test/health.test.ts` (the migration pin), `STATUS.md`, `DECISIONS.md`, `db/README.md`. The lead sets these at merge. Say in your report what each needs.
- **You DO append, at the end, in your own block with a comment `// ext-<task>`:** `db/src/permissions.ts` (`PERMISSIONS`, `TEMPLATE_ROLES`, `MATRIX`), `web/src/apps/permissions.ts`, `SENSITIVE_COLUMNS`, `AUDITED_TABLES` / `NOT_AUDITED`, the rls-meta `ALLOWLIST`, `READ_OPS`, `setup-ops`, the three error lists, `web/src/i18n/fr/`, `contract/src/index.ts`, `api/src/registry/index.ts`. Append only; never reorder or reformat existing lines.

## Tests you must run (and report)

```powershell
npm run test:db
npm run test:contract
npm run test:api
npm run typecheck
```

Money or database tasks also need one **Postgres 16** run (Docker `postgres:16`, `TEST_DATABASE_URL`; see `db/README.md`, "Docker"). If Docker is not available to you, say so; the lead runs it. Do not call a task finished without it.

## Stop points

- **REVIEW STOP.** Tasks 1 and 3 touch audit, permissions, money or private data. When your done-when list is green, **stop**. A different agent reviews before anything merges. Do not fix review findings on your own initiative; the lead sends them back.
- **Ask Ali (and stop that step) before:** a download, a package not named here, any spend, anything that needs a login, deleting, publishing.
- **Stop and report, do not guess,** if: a number you need is taken, an existing test breaks and the fix is not in your "You may touch" list, the design contradicts the code, or a legal figure is needed.

## Report (write it, then stop)

File: `docs/handoff/accounting-ext/reports/TASK-<n>-report.md` (the only report file; the lead reads it). End with exactly:

**Done · Tested · Failed · Left · Your call.**

- *Done:* what exists, with file paths.
- *Tested:* each command you ran and its result line (counts). What you did not run.
- *Failed:* anything red, with the first error.
- *Left:* anything in the done-when list not done.
- *Your call:* decisions that are Ali's or the lead's.
- Also list: files touched outside your list (should be none), shared-list edits, the migration files created, and what the lead must do at merge (health pin, README, STATUS).

## Order of merging (the lead does this)

One integration branch `integration/ledger-ext` cut from `main`. Task branches merge into it one at a time; the next one rebases first. The ledger merges into `main` before this work does. Settled by the lead (2026-11-21, not yours to change): the Gemini round-1 fixes keep 0230–0251 and merge first; the ledger is renumbered to **0300–0313** when it merges; later Gemini fix rounds use 0400–0449. This work uses **0260–0299** only. The ledger authority is **revision 6** as built on branch `night-shift/2026-11-20-ledger` (not revision 3 on main): where the design cites the ledger plan, read revision 6.
