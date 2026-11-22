# READY F2 — Plan gates for linked records and batches

| Branch | Reviewed implementation | Based on main | Migrations |
| --- | --- | --- | --- |
| `codex/f2-plan-gate` | `92864e83` | `2e1c1749` | 0455_plan_record_writes.sql |

## What changed

ID-only activity, note and Drive mutations check the tier of the stored record. A link change also checks the proposed destination. Locked-module reads run in PostgreSQL read-only mode inside a batch. The explicit read inventory in the contract and the write inventory in the tests cover every public and internal registry entry.

## Verification

Changed tests in `api/test/plan-finish.test.ts` and `db/test/chatter.test.ts` cover linked products, contracts and décomptes, downgrade behavior, mixed batch steps and two companies using the legacy path. The new inventory in `api/test/plan-write-ops.ts` lets the classification test detect omissions and overlap. Full runs used synthetic data and a disposable local PostgreSQL 16.16 server. Counts below show the original run and total tests collected.

| Engine | Contract | Database | API |
| --- | --- | --- | --- |
| PGlite | 228 passed / 228 | 2 failed, 2059 passed, 40 skipped / 2101 | 2 failed, 1851 passed, 11 skipped / 1864 |
| PostgreSQL 16.16 | 228 passed / 228 | 2100 passed, 1 skipped / 2101 | 2 failed, 1860 passed, 2 skipped / 1864 |

Web Vitest ran once on this branch independently of the database engine and reported 4 failed, 1970 passed, 1 skipped / 1975. Contract, database, API and web typechecks passed, along with web lint.

On PG16, upgrading a database that already had main’s migrations through 0507 produced the same five affected function definitions, owners and grants as applying all migrations from empty. Applying the migrations again did no work.

Both API runs had the two lead-owned Casablanca date failures. The web run had the four lead-owned date failures. On PGlite, the staff-demo ordering file passed all 21 tests on rerun. The tender-status fixture also failed against the unchanged base database code. It creates three simulated nightly imports back-to-back and orders them by their start time. PostgreSQL 16 passed both files.

## Astra’s review

SHIP for the lead’s independent review. Astra checked the company-scoped SQL and existing role checks, read-only enforcement for a locked read inside a batch, write refusal, and downgrade and legacy behavior for two companies. All nine plan-finish tests passed independently on each engine.

## Risk and open items

The dashboard exceptions belong to the separate B1 commit after F2 reaches main.
