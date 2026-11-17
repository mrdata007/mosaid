# db — data core

Plain PostgreSQL migrations (`migrations/NNNN_name.sql`) applied in order by `src/migrate.ts`, tested on an in-process Postgres (PGlite). No Docker needed for normal tests.

## Run

```bash
cd db
npm install
npx vitest run        # all tests
npx tsc --noEmit      # typecheck
```

## Pieces

- `src/db.ts` — `Db` interface (`exec`, `query`, `close`); `openPglite()` (fresh in-memory DB) and `openPg(url)` (real Postgres, one connection).
- `src/migrate.ts` — `migrate(db, dir)`: each file is one transaction together with its `schema_migrations` row. Checksum is sha256 of the LF-normalised text, so CRLF checkouts are not "changed". An edited applied file stops everything with `migration_changed`.
- `src/testing.ts` — `createTestDb()` gives a migrated DB plus `asAdmin(fn)` and `asUser({ userId, companyId, deviceId? }, fn)`. `asUser` runs one transaction: `SET LOCAL ROLE app_user` and `set_config('app.user_id' | 'app.company_id' | 'app.device_id', …, true)`, then `fn`. Nothing leaks after the transaction.

## PGlite go / no-go (Task 1, 2026-11-17)

`test/pglite-capabilities.test.ts` checks PGlite itself. Result: **GO**, all 8 pass.

- `@electric-sql/pglite` 0.5.16, **`server_version` = 18.6**.
- Roles, `SET LOCAL ROLE`, RLS policies driven by `current_setting(…, true)`, no leak after the transaction, plpgsql `raise exception`, `SECURITY DEFINER`, `gen_random_uuid()`, `percentile_cont`, `UNIQUE NULLS NOT DISTINCT`: all work.

**Watch out:** PGlite embeds Postgres 18, but our target is Postgres 16. PGlite will happily accept features added in 17 or 18, so a migration can pass here and fail on the real server. Keep migrations to PG 16 features and run the Docker check below before the pilot.

PGlite has one connection, so true concurrency (Task 3 numbering race) cannot be tested on it.

## Fallback / concurrency run: Docker `postgres:16`

Needs Docker Desktop (Ali installs it) and the `pg` driver (`npm i -D pg` inside `db/`, ask first).

```bash
docker run --rm -d --name erp-pg -e POSTGRES_PASSWORD=dev -p 54329:5432 postgres:16
TEST_DATABASE_URL=postgres://postgres:dev@localhost:54329/postgres npx vitest run
```

With `TEST_DATABASE_URL` set, `createTestDb()` uses `openPg` instead of PGlite. It migrates the database it is given, so point it at a fresh, throw-away database. Roles are cluster-wide; `0001` creates them only if missing.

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

Plan file numbers from Task 6 on are shifted by one. The runner only accepts `NNNN_name.sql`, so `0004a` is not possible.

**Cost visibility (owner only):** `item_costs`, view `item_cmup`, view `stock_movement_values`, `app.item_last_purchase_price`, `app.company_overhead_bp`. Office / checker / warehouse see movement quantities (`stock_movements` without `value_centimes`); every member sees `stock_levels`.

**Extra error codes** beyond the plan list: `last_owner`, `invalid_movement`, `not_found` (row missing or in another company), `invalid_event` (bad draft input, e.g. a device sending `auto_pause`), `invalid_quantity` (estimate asked for a quantity of 0 or less).

## Production memory (0007) — choices worth knowing

- **Step time** comes from the phone clock (`device_at`); `server_at` is kept beside it. A phone more than 5 minutes ahead of the server gives `check_reason = 'clock_ahead'` (still counted, flagged).
- **Draft checks** (stored, never dropped): `run_closed`, `no_open_start`, `already_started` (a second start while one is open — not in the plan, added) are left out of the time maths; `clock_ahead` is counted.
- **Overlap split:** one employee's overlapping intervals (any runs) share each slice of time evenly.
- **Labour** = minutes × hourly cost copied onto the `start` event; later cost changes do not rewrite history. `app.run_step_minutes` has labour, so it is **owner only**.
- **Employees:** owner / office / checker see the rows; `hourly_cost_centimes` is writable (owner / office) but never selectable from the table — owner / office read it through view `employee_costs`. Workers see faces only, through `app.list_employee_faces()`.
- **AI log** (`ai_proposals`): owner only. Rejecting a usage line also marks its AI proposal `rejected`.
- **Checker writes nothing**, so checker cannot send step events or usage drafts either (plan said "any role").
- Confirming usage on a batch-tracked item fails with `invalid_movement` for now: the draft has no batch picker yet.

## Estimate (0008) — choices worth knowing

- **Owner only.** Office, checker, worker get `forbidden_role`. Another company's owner asking for your product gets `n_runs 0`.
- Inputs: closed, non-abnormal runs; net confirmed usage (used − returned) per unit; step minutes after the overlap split; **last purchase price** (not CMUP); step rate = average **current** hourly cost of the employees who did that step.
- Medians and p10 / p90 use `app._percentile_cont`: the same interpolation as Postgres `percentile_cont`, but in exact `numeric` (the built-in works in floating point).
- The range (low / high) prices each run with **the estimate's lines only**: an item whose median is 0 (e.g. used in one run of three) is left out of the range too.
- A line item with no purchase price → every amount `NULL` and its id in `missing_price_item_ids`.
- Fixture with the plan's hand-computed numbers: `test/fixtures/estimate.ts` (`seedEstimateFixture`, reused by Task 8).
