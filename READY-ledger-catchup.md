# READY-ledger-catchup.md

- **Branch:** `claude/ledger-catchup` = `claude/ledger-fixes` (833e1f18) + main a41a6edc merged + the later ledger work from `night-shift/2026-11-20-ledger` + two clean-ups. Not pushed. Migration 0316 not used. No new migration (highest is still 0503, health pin untouched). `main`, `api/test/health.test.ts` and `DECISIONS.md` not touched.
- **Left out on purpose:** the Task 15 web screens (1041d7db, 95d01a70, 248f26db) and the two Codex items (refusing ambiguous supplier returns; making the activation test deterministic).

## Commits (oldest first, after 833e1f18)

| Commit | What |
|---|---|
| `20f41278` merge: main a41a6edc into claude/ledger-catchup | the merge, 6 conflicts (below) |
| `a9ee02a2` final batch F1-F4 (d06830ee) | `declare_vat_return_once` refuses with `ledger_mismatch` while a blocking check is red (before and after the settlement); `vat_returns_entry` per return; `_ledger_zeroing_ids` once per check function; CSV coalesce; plan wording |
| `99577791` speed A (67190049) | ANALYZE in `_ledger_replay`; month-lock recheck `_ledger_mismatch_detail_lock`; stock check computes the Casablanca day once |
| `959227e4` speed A review (a07b7ddd) | lock recheck also covers treasury; `opening_balance` rule limited to class 8 |
| `f8f19105` speed B (6d691e03) | VAT figures set-based, one pass per call; narrow post-insert gate; `enable_nestloop` / `jit` off and `plan_cache_mode` on the two big functions; test `ledger-vat-speed` + `db/test/fixtures/ledger-vat-reference.sql` |
| `4fc3c43d` speed B tests (2b3dbc17) | "everything" comparison; plan cache on the VAT functions |
| `8ce6e4fa` hand merge of speed B with 0314 / 0315 | see "Merged by hand" |
| `a5f1a4e3` fix | my hand merge used `q.tot_a` in the same SELECT that defines it; now `sum_a + pen` (caught by the speed test) |
| `0fc49655` docs (3753fdb4) | `db/README.md` "General ledger", `docs/deploy/ledger-runbook.md`, `db/gaps/comptabilite.md` (runbook said 0240, now 0310) |
| `5e5fef77` docs (03b600fa) | pilot dry-run report |
| `762a8995`, `a211fd6e` | speed report on PG16 (final version from the build branch); a note on both reports that they use the old numbers 0230-0243 (+70) |
| `60ca988d` item 2 | duplicate `app.create_cash_register_once` removed from 0312 (see below) |
| `c799c35b` item 3 | `ledger-ops.test.ts`: stale PIN = now - 120 minutes, title says 120 minutes |
| `90b43cb3` web | Arabic wording for 11 ledger error labels, 4 permission names and the VAT "rate not stated" label (see "Shaky") |

All commits are `git cherry-pick -x` where they were ports (conflict only in STATUS.md and the deleted speed report, resolved by hand). Rename detection mapped the old file names (0235, 0237, 0238, 0241, 0243) onto 0305, 0307, 0308, 0311, 0313.

## Merge conflicts (main a41a6edc) and how they were resolved

| File | Resolution |
|---|---|
| `STATUS.md` | both sides' lines kept |
| `api/src/executor.ts` (`runOp`) | both: the 15 s cut (57014 -> `ledger_cli_required` for ledger long ops) wraps main's `lockedRead` handling (25006 -> 403 `plan_module_locked`). `STEP_UP_MS` stays main's 60 minutes (that line did not conflict) |
| `api/src/op-registry.ts` (`Guard`) | main's type: `anyOf` with `allowShop?` (a superset of the ledger's `anyOf`) |
| `api/test/setup-ops.test.ts` (`allowed`) | main's `r === 'owner' \|\| anyOf.some(...)` |
| `api/test/items-v6.test.ts` | finance sees the unit cost (ledger: `stock_value.view`, 10257) AND main's list: rep, admin, ventes, magasin, worker see null |
| `contract/test/contracts.test.ts` | PIN ops = main's three + the ledger's `contracts.holdback_release` (4 names, sorted) |

The permission catalogue count came out right with no edit (contract 228/228, db permission tests pass).

## Merged by hand against 0314 / 0315

Checked every function the ported commits change against everything 0314 / 0315 define. Overlap was only the VAT figure functions:

- `_ledger_vat_sales(uuid, date)` and `_ledger_vat_ded_rows` (`CREATE OR REPLACE` in 0314 and again in 0315 would have put the old per-document loops back, and 0314's `ded_rows(uuid, date, date)` was a dead overload next to speed B's 2-argument one). **Final definition now only in 0311**, set-based, with all fixes: exact cumulative VAT on instalments bounded by the invoiced VAT, same for the bases (0314 f1); `_ledger_vat_split_mono` instead of `_ledger_vat_split` (0315 f1); cash ceiling as of `p_as_of` (0314 f4). Removed from 0314 (sections 3 and 4) and 0315 (section 2), with a pointer comment.
- `_ledger_vat_cash_over`: the 7-argument version (0314 f4) and its 6-argument wrapper moved into 0311 (owner / revoke lines too); speed B's callers pass `p_as_of`.
- `_ledger_vat_split_mono` moved from 0315 into 0311 (next to `_ledger_vat_split`), because 0311 now calls it.
- `db/test/fixtures/ledger-vat-reference.sql` (the old loops the speed test compares with) now carries the 0314 / 0315 semantics, so "old loops vs set-based" still compares like with like. 0 differences at the dates tested.

No overlap (my ports and 0314 / 0315 touch different functions, so nothing to merge): `declare_vat_return_once`, `_ledger_checks_vat / sales / purchases / treasury / stock`, `ledger_checks_by_partner`, `ledger_vat_deductions_csv`, `_ledger_replay`, `lock_period_once`, `_ledger_mismatch_detail*` (mine); `_ledger_lines_invoice`, `_ledger_lines_supplier_invoice`, `_ledger_from_invoice`, `_ledger_from_supplier_invoice`, `ledger_activate`, `_ledger_requires_cli_activation`, `_ledger_return_pieces`, `_ledger_record_source_lines` (0314 / 0315 only).

## Item 2: duplicate cash register function

0312 and main's 0400 both created `app.create_cash_register_once(uuid, text, text)`, so a fresh migrate failed at 0400. Removed from 0312 (function, grant list, header line) together with op `cash.register_create` (contract `money.ts`, `api/src/registry/money.ts`, setup-ops BODIES). Kept: 0400 and `cash.create_register`. `expense-cash-ops.test.ts` now calls `cash.create_register`; `expense-cash-events.test.ts` lost its register test and the `cash_register_create` kind (main's `cash.test.ts` and `cash-registers.test.ts` cover it); README kinds list updated. Grep afterwards: no other caller (the only remaining mentions are 0400, main's registry entry, `cash.test.ts`, and the plan document's history).

## Tests (real counts, 2026-11-22)

A fresh migrate runs at the start of every db / api test file, so the suites below prove it on both engines. All new runs on the merged tree; the PG16 runs used `--maxWorkers=3 --hookTimeout=300000 --testTimeout=180000` (the machine was shared with other agents' jobs: with the default 60 s hook, files timed out on the first PG16 try, that run was discarded).

| Suite | PGlite | Postgres 16.x (Docker, port 54410, removed) |
|---|---|---|
| contract | 228 / 228 | (no database) |
| db | 5 failed, 2448 passed, 45 skipped (2498) | 4 failed, 2494 passed (2498) |
| api | 4 failed, 1899 passed, 9 skipped (1912) | 4 failed, 1908 passed (1912) |
| web (`vitest run`) | 1967 / 1967 (after the Arabic fix; the first run had 6 failures, below) | not applicable |
| typecheck (db, contract, api, web, knowledge) | pass | |
| web lint (`oxlint --deny-warnings` + stylelint) | pass (no output) | |
| web build (`vite build` + budget + no-admin check) | pass, first load 201.3 kB (budget 250) | |

Failures, all explained:
- **Fail on main a41a6edc too** (I ran those files on a clean checkout of a41a6edc on PGlite in a scratch worktree, since removed; the same tests fail here on PG16 too): api `voice-admin-costs` (2) and `voice-chat-ops` (2), on both engines; db `mail-marches` (2: "due this week" tests), on both engines; web `arabic.test.tsx` compta.json (`rapports.vat.rateUnknown` missing).
- **Fail on this branch only, same cause as `claude/ledger-fixes`** (its READY says the same): db `ledger-activation` "2 000 posted invoices ... dry run, then real activation" (both engines): it calls activation through the API path, and 0314's gate answers `ledger_cli_required` for that size. This is the Codex "make the activation test deterministic" item, left alone as instructed.
- **Load only, pass when re-run alone:** db `migrate.test.ts` and `marches-reco` speed (PGlite full run; alone 86 passed), `money-a3b` 300 ms test (PG16 full run; alone 18/18), four web files in the first web run (alone 141/141).
- **Fixed here:** web Arabic parity for ledger keys (compta `ledgerErrors.*`, parametres `codes.ledger_*` / `periods_close`), plus main's own `rateUnknown`.
- **My F1 test** (`ledger-vat.test.ts`, "final batch F1": no VAT declaration while the books are red; an information row does not block): 2 / 2 pass on the merged tree on PGlite; `ledger-vat` + `ledger-vat-speed` together 56 / 56 on PG16 (the speed test also passes on PGlite: 0 differences old loops vs set-based).

## Speed, Postgres 16.16, 20 000 events (5 727 invoices, 2 913 bills, 5 582 payments, 9 143 stock moves; 16 592 entries / 45 309 lines after activation)

Script: the one in the perf folder (`perf-pre.mts` data generator, adapted only in its worktree path, plus a short measurement script on the kept database; both in this session's scratchpad). `app.ledger_cli = on` as the CLI sets it (without it 0314 refuses, by design). Shared machine: read as plus or minus 2x.

| Call | Before (d06830ee, old report) | Now |
|---|---|---|
| activation dry run | 202 s | **42.7 s** |
| real activation, right after the dry run (same connection) | did not finish in 39 min | **44.6 s** |
| `ledger_checks()` cold / warm | 0.82 / 0.64 s (quiet) | **0.43 / 0.53 s** |
| lock month 1 / month 2 | 1.4 to 3.6 s | **0.86 / 0.97 s** |
| VAT read, month 10 (9 undeclared months in between) | 15.3 s | **0.25 s** |
| VAT declaration, month 10 (months 1-9 declared before, each 0.4-0.9 s) | 11 to 17 s | **0.85 s** |

Checks after activation: no blocking row red. Declaration order matters (month N needs 1..N-1 declared, and a locked month cannot be declared: `invalid_transition` / `period_locked`) - normal rules, not a regression.

## Shaky / to know

- **Arabic wording is mine** (16 short strings): needs a native read before it ships. French is the source of truth.
- The ported speed / pilot reports talk about files 0230-0243 (+70 = the current names) and their "before" numbers come from the old tree; the note at the top of each says so.
- The README's migration table does not list 0300-0315 rows (the integrated branch never had them); only the "General ledger" section was ported, as asked.
- I did not run main's full suites; only the failing files above were run on main. A full main baseline would be the fully certain way to prove "the 4 + 2 + 1 fail on main only".
