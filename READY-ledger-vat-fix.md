# READY for Codex re-review · migration 0318

Branch `claude/ledger-vat-fix` · Code `5fd0b28654e27fb3123a48d49a9c3eef9023a6df` · Reviewed base `4df08c0a`.

1. An idle month moved a centime because an allocation whose base, gross VAT and cash loss all rounded to zero disappeared from the filing order. Each declaration now records every counted allocation and its actual shares in the same snapshot as the return.
2. Upgrading recalculated prior entitlements and could give March an adjustment that disagreed with the filed relevé. The migration carries forward the filed amounts by document, payment, rate and asset class. The populated 0317 fixture now files March with zero movement and byte-identical January and February records.

The five original regression cases failed on each engine at the reviewed base. The repair also covers genuine reversals, surviving shares, earlier 0316 filings, equal transaction timestamps and a concurrent allocation committed after filing. Every 0318 scenario finishes with `expectLedgerClean`.

| Gate | PGlite | PostgreSQL 16.16 |
| --- | --- | --- |
| VAT rate lock | 39 passed, 3 two-session cases skipped | 42 passed |
| Full DB | 2,509 passed, 49 skipped | 2,557 passed, 1 skipped |
| Full API | 1,903 passed, 2 failed, 11 skipped | 1,912 passed, 2 failed, 2 skipped |

Contract passed all 228 tests. Contract, DB and API typechecks and web lint passed. Both engines reproduced the two API failures on `4df08c0a` and the repair. They concern the Casablanca date in the CSV filename (`admin-demo-ai`) and the Casablanca date in the system prompt (`voice-chat-prompt`).

Older filings stored a combined amount when the same payment had several allocations in one bucket. Where the original individual split cannot be recovered, the migration apportions the exact filed total deterministically. An experimental database that already ran the rejected 0318 has the old checksum. The verified upgrade path starts from 0317 or earlier. The original 20,000-event benchmark was not repeated.

Codex re-review requested for the branch tip containing this report.

---

# READY: ledger VAT per-rate lock (branch claude/ledger-vat-fix, cut from 36322374)

## Cause (plain words)
`app._ledger_vat_ded_rows` (db/migrations/0311_ledger_vat.sql, CTEs `l5`/`l6`/`l7`, lines 863-895, and the subtraction in `brow`, `l.lc[gs.i] - l.lp[gs.i] AS r_lost`) gave each payment its share of the bill's VAT with two independent running splits over the whole bill's per-rate VAT: one for the cumulative VAT entitlement (`sc`), one for the cumulative cash loss (`lc`). A payment's per-rate part was the difference of two consecutive splits of each. The two splits hand their next centime to different rates, so a payment whose whole VAT is disallowed (loss = gross) still showed gross [100 000, 100 001] against loss [100 001, 100 000]: net -1 at 10 % and +1 at 20 %, total correct. The reference loop in db/test/fixtures/ledger-vat-reference.sql (lines 355-358, 371) had the same flaw.

## Fix (db/migrations/0317_ledger_vat_rate_lock.sql)
`_ledger_vat_ded_rows` restated from 0311 (nothing in 0314/0315/0316 replaces it; owner and privileges kept by CREATE OR REPLACE), same set-based statement, no loop. Gross VAT of a payment per rate is unchanged (difference of the cumulative monotone split, fixed once declared). The loss of a payment (`round(share * over / payment)`, unchanged) is now split over THAT payment's own gross VAT per rate with `_ledger_vat_split_mono`. A rate can lose at most what it received in the payment, so: a fully disallowed payment nets to 0 at every rate; a partly disallowed one takes its loss in proportion to its own gross; nothing declared moves later; no rate goes negative unless the gross itself is negative (credit note, cancelled payment: split falls back to the largest-remainder rule as before). Totals unchanged to the centime. Expense rows were already per document (untouched). The reference loop got the same rule (this is a test fixture, the old loop reproduced the same flaw).

## Tests
- `db/test/ledger-vat-rate-lock.test.ts` (new, 12 tests). Failing first on 36322374 (4 of 12 failed: both Codex cases with `expected [ -1, 1 ] to deeply equal [ 0, 0 ]`, plus two property cases with a negative relevé rate).
  - Codex's exact case in both modes (`all`, and `excess` with an earlier 500 000 cash payment): January [1, 0] declared, February 10 % = 0 and 20 % = 0 in the declaration lines, the relevé, the re-read after declaring, and the frozen `vat_returns.deductions`; January unchanged; ledger checks clean.
  - A partly disallowed payment (daily ceiling half used): no negative rate, total = share - loss, relevé = declaration lines, frozen.
  - Property: 9 cases (modes excess / all / off x seeds 11, 29, 47): seeded-random bills (2-3 rates, 3-4 bills), 3-6 partial transfers or cash payments each plus loose cash payments, over four months, each month declared. Per month: no negative rate, per-rate relevé = declaration lines, month total = an independent model (cumulative entitlement per bill, daily 500 000 / monthly 5 000 000 ceiling rules, loss per payment) to the centime, the declared month reads the same afterwards; life total = model; a rate never exceeds its bills' VAT; ledger checks clean.
- `ledger-vat`, `ledger-vat-speed` (old loop vs new, 0 differences, lost rows > 0), `ledger-rereview-fixes` pass.

## Results
| Engine | db | contract | api |
|---|---|---|---|
| PGlite | 2481 pass, 1 fail, 46 skipped (marches-reco speed timeout, load; 39/39 pass alone, and on repeat) | 228/228 | 1907 pass, 9 skipped (first run: the knowledge package was not installed, 115 files failed to load; after `npm ci` in knowledge: all pass) |
| PG16 (Docker, port 54411, fsync off, removed) | 2526 pass, 1 fail (cost-basis.concurrent 15 free races, 30 s timeout under load; 4/4 pass alone), 1 skipped | 228/228 | 1913 pass, 3 fail (imports-openings x2, setup-ops: timeouts under load; 44/44 pass alone) |
No failure involved VAT; the timeouts are load flakes (all suites ran 3 workers at once). A first PG16 run on a default (fsync on) container timed out in setup hooks; discarded and redone with fsync off. The two Casablanca-date api tests Codex named passed here.

## Speed (PG16, 20 000 events, perf script adapted to this worktree)
20 000 events (5 727 invoices, 2 913 bills, 5 582 payments, 9 143 stock moves), 16 592 entries / 45 309 lines after activation (78 s, CLI mode), ledger checks 0.7 s, no red check. Declarations months 1-9: 0.55 to 1.52 s each. Month 10: read 0.24 s (0.27 s again), declare 1.28 s: read + declare = 1.5 s, under the 2 s limit.

## Notes
- Migration 0317 is below the highest (0507): the health pin in api/test/health.test.ts was not touched.
- Migrations 0300-0316 were not edited. Nothing pushed.
