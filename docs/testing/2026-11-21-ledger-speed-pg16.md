> Note (ledger-catchup): written when the ledger migrations were still numbered 0230-0243. They are now 0300-0313 (add 70); 0311 also carries the 0314 / 0315 VAT fixes since this branch.

# Ledger speed on real Postgres 16 (worktree C:\dev\moussaid-ledger-perf, d06830ee = db 0230-0243)

No product code changed. Everything below ran on a throw-away Docker `postgres:16` (16.16, port 54403, default settings:
shared_buffers 128 MB, work_mem 4 MB, JIT on; pg_stat_statements + auto_explain). The container is removed.
The PC was shared with other jobs (CPU 35-85 % busy at times): treat every number as plus or minus 2x. Where a run overlapped
another heavy job of mine it is marked "busy".

## The data

Script: `perf\perf.mts` (plain tsx, uses the normal db functions through `createTestDb`/fixtures; no vitest file needed).
One company per database, ledger OFF while documents are created, then activated at books start 2026-01-01.
Mix of N events, dated Jan-Oct 2026, in date order (invoice numbers must not go back): 28 % invoices (2 service lines + 60 % a
stock line, posted, text-checked), 14 % supplier bills (half with a stock line), 20 % customer payments (50 % transfer,
25 % cash, 25 % cheque, 70 % of cheques cleared, 80 % allocated to an invoice), 8 % supplier payments (some cheques),
10 % expenses (cash / bank), 20 % stock movements (receipts, production issues). Plus 60 invoices in 2025 (carry-in),
41 customers, 16 suppliers, one cash box.

| events | invoices | supplier bills | payments | stock moves | ledger entries after activation | ledger lines |
|---|---|---|---|---|---|---|
| 5 000 | 1 465 | 725 | 1 395 | 2 316 | 4 140 | 11 307 |
| 20 000 | 5 727 | 2 913 | 5 582 | 9 143 | 16 592 | 45 309 |

(Stock is posted monthly, so 5 000 events give about 4 100 entries. The builder's "5 000 entries" is about 6 000 events here.)

## Times in seconds (PG16)

"fresh" = a new connection, nothing run before. "after dry" = same connection, dry run first (what the wizard does).

| call | 5 000 events | 20 000 events |
|---|---|---|
| ledger_activate dry run (stock code) | 46 (first run, busy-ish); 17 (fresh, run 5002) | 202 (run 1); 163 (run with pg_stat_statements) |
| ledger_activate real, no dry run before | **18** (run 5001) | **287** (run 20002, quiet) |
| ledger_activate real, right after a dry run | **107** (run 5002); 273 (first run) | **not finished after 39 min, killed** |
| ledger_checks() | 0.34 cold / 0.31 warm | 0.82 / 0.64 quiet (1.1 / 1.4 busy) |
| checks right after a real activation that came after a dry run | **38** (run 5002) | not measured |
| VAT return read (month 1) | 0.65 | 3.7 busy |
| VAT return read, later months | month 4: 3.6 (with profiler), month 6: 1.8 warm / 3.5 cold | month 4: 3.2, month 8: **12.8**, month 10: **15.3** (quiet) |
| declare VAT (checks twice + figures + settlement entry) | Jan 2.8, Feb 3.3, Mar 4.6 (profiler) | Jan 9.6, Feb 14.8 (busy); months 4/5/6: 11.4 / **15.9** / **16.6** (quiet) |
| lock one month | Jan 0.45, Feb 0.42, Mar 0.9 (profiler) | Jan 2.1, Feb 3.6 (busy); months 4/5/6: 1.4 / 1.8 / 1.7 (quiet) |
| trial balance, whole year | 0.14 | 1.0 busy / 0.32 quiet |

Fixed versions tried only in throw-away databases (see H1), same data:

| call | stock | with the fix |
|---|---|---|
| dry run, 20 000 events (ANALYZE every 1 000 events inside `_ledger_replay`) | 163 s | **34.7 s** (1.25 ms per event, linear) |
| real after dry run, 5 000 events (ANALYZE after the replay) | 107 s | **9.3 s** |
| checks after that activation, 5 000 events | 38 s | **0.15 s** |
| dry run, 20 000 events with `plan_cache_mode = force_custom_plan` only | 163 s | 125 s (not enough on its own) |

Generation itself: 5 000 events 347 s, 20 000 events about 650-1 100 s (not part of the product).

## Answer to the PGlite question

PGlite overstated the read paths a lot: on PG16 `ledger_checks` is 0.3 s at 5 000 events (builder: 34 s), a month lock 0.5 s
(builder: 130 s), a VAT declaration 3 s (builder: 98 s). The Task 10 "about 1 s lock" was right for PG16.
But PG16 has its own slow path the PGlite numbers did not point at: the activation replay (H1), and the VAT figures at
20 000 events (H3). My reading, not proven on PGlite: PGlite is one long session, so the cached bad plans of H1 hit it
in every test, which would explain its slow numbers.

Against the API cut at 15 s: activation (always, from about 5 000 events; even the wizard's dry run is 17 s at 5 000),
VAT read from month 8 and VAT declaration from month 5 at 20 000 events.

## Hot spots, worst first

### H1. Replay writes with stale plans: every insert scans the whole ledger (activation, resume, dry run, real-after-dry)
- Where: `app._ledger_replay` (0237) -> `_ledger_event_post` -> `_ledger_post`; statements: the balance guard
  `app.tg_ledger_lines_balanced` (0230, the `EXISTS (... FROM new_lines ... JOIN ledger_entries ... (SELECT count(*) FROM ledger_lines ...))`),
  the foreign-key check `SELECT 1 FROM ONLY ledger_entries ... FOR KEY SHARE` on each line insert, and the
  `SELECT * FROM ledger_source_events WHERE company_id, source_type, source_id, source_event` in `_ledger_post`.
- Numbers (pg_stat_statements, 20 000-event dry run, 163 s): `_ledger_event_post` 27 617 calls = 161 s (5.8 ms each);
  `INSERT INTO ledger_lines` 16 596 calls = 100 s (6.1 ms each, of which the balance trigger 3.7 ms = 62 s); FK check 61 917 calls = 45 s;
  `ledger_source_events` lookup 16 596 calls = 20 s. At 2 000 events the same insert costs 1.1 ms: it grows with the table = quadratic.
- Why (auto_explain, `Seq Scan` plans): the planner thinks `ledger_entries` has 26 rows and `ledger_lines` 1 row (`cost=0.00..1.26 rows=26`)
  while they hold 16 596 / 43 000. Plan from the sample: `Hash Join ... Seq Scan on ledger_entries (rows=26, actual rows=16596)` and
  `Seq Scan on ledger_lines ... Rows Removed by Filter: 42972` once per inserted entry; `Seq Scan on ledger_source_events (Rows Removed by Filter: 21428)`.
  The rows are inserted in one transaction, so autovacuum can never analyze them, and the planner keeps the numbers from when the tables were empty.
  With the same data, estimated with current statistics, the trigger query is 0.3 ms (index scans).
  `force_custom_plan` alone does not repair it (163 -> 125 s): the estimate itself is stale, not only the cached plan.
- Side effect: a dry run first (rolled back) then the real run in the same connection: 107 s instead of 18 s at 5 000 events, and the
  ledger_checks right after it 38 s instead of 0.15 s (the rolled-back rows and stale statistics stay).
- Fix proposal (tested in a throw-away DB): in `_ledger_replay` run
  `ANALYZE public.ledger_entries; ANALYZE public.ledger_lines; ANALYZE public.ledger_source_events;` every 1 000 events (and once before the loop),
  and once more after the loop before `_ledger_checks_json()` in `ledger_activate` and in `ledger_resume_once`.
  Result: 163 s -> 34.7 s at 20 000 events; 107 s -> 9.3 s and 38 s -> 0.15 s at 5 000.
  Extra hardening to consider: make the balance guard do one indexed lookup per new entry (loop over the grouped new lines and read
  `total_centimes` by `(company_id, id)`), so it cannot choose a hash join over the whole table.
  README claim "5 000 events about 15 s" is only true for the fresh real-only run (18 s); with the fix it holds (about 9 s).

### H2. VAT figures recompute the whole year seven times (declare and read cost grows with the month number)
- Where: `app._ledger_vat_figures` (0241) calls `_ledger_vat_cum` (3x: start-1, end, previous) and `_ledger_vat_ded_delta` (twice);
  each runs `_ledger_vat_sales` and `_ledger_vat_ded_rows` from books_start. `declare_vat_return_once` adds the two `ledger_checks` runs.
- Numbers (20 000 events, declare of month 3, profiler): 22.6 s total; figures 16.2 s; `_ledger_vat_sales` 8.8 s; `_ledger_vat_ded_rows` 3.9 s x4;
  the per-bill statement `array_agg(y.rate ...)` 2 676 calls x 1.5 ms = 4 s per pass; per-row helpers `_ledger_vat_pay_eff` / `_ledger_vat_cfg`
  (4 565 calls at 5 000 events). Read at month 10: 15.3 s, at month 4: 3.2 s: cost follows the number of months since books_start.
- Why: a plpgsql FOR-loop over every confirmed bill / allocation / payment since the start, with 1-3 queries per row (N+1), repeated per pass.
  Each inner query is fine on its own (0.7-1 ms, index scan, plan shown with EXPLAIN ANALYZE: `Index Scan using ledger_lines_entry_idx`), the volume is the problem.
- Fix proposal: (1) in one call compute `_ledger_vat_cum` / `_ledger_vat_ded_rows` once per distinct as-of date into a temp table
  (or `CREATE TEMP TABLE ... ON COMMIT DROP`) and reuse it: about 3x less; (2) make the declared periods carry the cumulative
  picture (vat_returns already freezes the lines): compute only the delta from the last declared month instead of from books_start;
  (3) turn the per-bill loop into one set-based query (lines grouped by `source_id` for all bills in the window, allocations joined once).
  Until then the web must call declare / read through a path without the 15 s cut for later months.

### H3. Month lock and declaration run the full check set twice; a per-row function in the stock check
- Where: `lock_period_once` (0238) and `declare_vat_return_once` (0241): `string_agg(... FROM ledger_checks())` before and after.
  Month 3 lock at 20 000 events: 4.5 s with the profiler (the two check runs = 3.8 s); `_ledger_checks_stock` 0.8 s per run;
  `app._casablanca_day(m.occurred_at)` called 166 736 times (0.4 s) in the stock check; `WITH todo ... row_number()` numbering 0.43 s.
- Why: the second run repeats everything although only the lock/declare entries changed. Quiet timing is only 1.4-1.8 s, so this is a "should fix".
- Fix proposal: run the "after" gate only on the areas the lock touched (stock month entry, advances), or reuse the first run's rows for the
  unchanged areas; add a stored `occurred_day` date column (or an expression index on `app._casablanca_day(occurred_at)`) so the stock check
  filters instead of calling the function per row.

### Not hot spots (measured fine)
- `ledger_checks` itself with fresh statistics: 0.3 s at 5 000, 0.6-0.8 s at 20 000 (biggest part `_ledger_checks_stock` 0.47 s, purchases 0.42 s, sales 0.38 s).
- Trial balance 0.14 s / 0.32 s. Month lock 0.4-1.8 s.
- Statistics gap also bites `ledger_checks` inside the activation at 2 000 events (3-4.5 s; `ledger_unbalanced` self-join with `Rows Removed by Join Filter: 2 750 622`):
  same cure as H1 (ANALYZE after the replay).

## Where things are
- Scripts: `perf\perf.mts` (generate + time + profile), `perf-pre.mts` (generate only, stop before activation), `perf-post.mts`, `exp*.mts` (experiments, the fixes are copies in throw-away DBs only), `quiet.mts`.
- Raw results: `perf\result-5000.json`, `perf\resultpost-20000.json`, `perf\prof-dry-20003.json`, logs `log*.txt`, `quiet.out`, plans in `ae.log`, `vat-plans.log`, `act5001.log`.
- 20 000-event first run (`perf\log-20000.txt`) ended by my kill: the real activation after the dry run had run 39 minutes.
- Limits of this run: one data shape (41 customers, 16 suppliers, all 2026), one machine, default Postgres settings; plan problems depend on the
  statistics left behind by earlier work in the database, so a production database with autovacuum history may differ at the start; the
  replay-in-one-transaction effect (H1) does not depend on that.

## Fix A (activation statistics, lighter month-lock recheck, stock check dates computed once)

Branch night-shift/2026-11-20-ledger-speed-a (from 03b600fa). Migrations edited in place (never applied outside tests and throw-away copies).

What changed:
1. `app._ledger_replay` (0237): `ANALYZE` on `ledger_entries`, `ledger_lines`, `ledger_source_events` before the loop, every 1 000 events, and once after the loop
   (so the `_ledger_checks_json()` of `ledger_activate` and `ledger_resume_once` plans on real numbers). ANALYZE runs inside the definer function
   (owner app_owner, owns the tables); it works inside a transaction and a sub-transaction on PG16 and on PGlite (all ledger tests green on both).
   No index or trigger rewrite: with current statistics the report's plans (balance guard, FK check, `ledger_source_events` lookup) are index scans.
2. Month lock (0238): the gate before the flip still runs the full check set. The recheck after the flip is now `app._ledger_mismatch_detail_lock`:
   core rows (balanced, unbalanced), sales, purchases, treasury, stock, activation, periods. Left out: the VAT area only (a lock never writes
   `vat_returns`, the only table its blocking row reads; the gate before the flip already ran it).
   Test `Fix A: the check after the flip ...` (ledger-periods): clean books give NULL, a real difference (700 on receivables) is reported with the
   same text as the full check.
3. Stock check (0238 `_ledger_checks_stock`): the Casablanca day of each movement is computed once in a materialized CTE instead of once per nature and per sum.

Same data and script as above (generate 5 000 / 20 000 events, clone the kept pre-activation database, one fresh session per row), PG16.16, port 54405.
"quiet" = nothing else heavy on the PC; "busy" = other heavy jobs ran at the same time (CPU 80 %), read plus or minus 2x.

| call (seconds) | before, 5 000 events | after, 5 000 (quiet) | before, 20 000 | after, 20 000 (busy) |
|---|---|---|---|---|
| activation dry run | 17 (fresh) to 46 | **9.3** | 163 to 202 | **46** |
| activation real, no dry run before | 18 | **10.7** | 287 | **57** |
| activation real, right after a dry run (same session) | 107 | **8.6** | not finished after 39 min | **65** |
| ledger_checks right after that activation | 38 | **0.13** | not measured | **0.49** |
| ledger_checks cold / warm | 0.34 / 0.31 | 0.16 / 0.13 | 0.82 / 0.64 | 0.47 / 0.39-0.53 |
| lock one month | 0.42-0.9 | **0.28** | 1.4-3.6 | **0.78 / 0.88 / 0.93 / 1.07** (months 1-4) |
| trial balance, year | 0.14 | 0.10 | 0.32-1.0 | 0.31 |

Targets: 20 000-event dry run under 60 s (46, busy: met); month lock under 3 s (1.1 at most: met); checks under 1 s (0.5: met).
A first 5 000 run made while the PC was busy gave dry 21.7 / 51 s and real after dry 30 s: the same code, so treat busy numbers with care.
Events replayed: 6 916 (5 000 run) and 27 612 (20 000 run). Checks after every activation: no blocking row red.
Not changed here: the VAT figures (H2), owned by the parallel 0241 work.
## Fix B: VAT figures computed once per call (worktree C:\dev\moussaid-ledger-speed-b, branch night-shift/2026-11-20-ledger-speed-b)

Migration 0241 edited in place. Measured on a throw-away Docker `postgres:16` (16.16, port 54406, default settings, removed afterwards),
data from the same script as above (`perf-pre.mts` generator, 20 000 events, 16 592 ledger entries after a stock activation), same database
copied twice (`CREATE DATABASE ... TEMPLATE`): "before" = the 0241 of commit 03b600fa, "after" = the new functions applied over it.
Machine quiet (nothing else heavy running during the two runs). Seconds, one run each.

| call (20 000 events) | before | after |
|---|---|---|
| VAT return read, month 1, nothing declared | 1.00 | 0.07 |
| VAT return read, month 4, nothing declared | 7.07 | 0.15 |
| VAT return read, month 10, nothing declared | **23.29** | **0.27** |
| VAT return read, month 4, months 1-3 declared | 5.00 | 0.08 |
| VAT return read, month 10, months 1-9 declared | 5.47 | 0.15 |
| relevé read, month 4 / 10 | 1.43 / 4.18 | 0.03 / 0.03 |
| CSV, month 4 / 10 | 2.05 / 4.09 | 0.03 / 0.03 |
| declare month 1 / 2 / 3 | 3.01 / 4.89 / 6.61 | 0.47 / 0.51 / 0.57 |
| declare month 4 | **14.05** | **0.54** |
| declare month 5 / 6 / 7 / 8 / 9 | 15.96 / 14.75 / 14.37 / 16.71 / 17.56 | 0.68 / 0.71 / 0.79 / 0.70 / 0.72 |
| declare month 10 | **26.97** | **0.89** |

Target (both under 5 s in month 10): met, 0.27 s read and 0.89 s declaration.
Same figures: after the ten declarations the frozen lines (sorted, md5), deductions (md5) and all totals of the ten returns are identical
before and after (collected 5 962 194, 5 598 163, ... 5 944 466; script `measure.mts`, summary line `SUMMARY`).

What changed (all in 0241):
- `_ledger_vat_sales` and `_ledger_vat_ded_rows` are set-based (no loop over documents, no query per bill / invoice / payment): settings by date as
  ranges (`_ledger_vat_cfgs`), payment dates for all payments in one pass (`_ledger_vat_pays`), the per-bill running parts (cumulative allocation,
  rounding, cash ceiling share, largest-remainder split) as window functions ordered like the old loop.
- A read / declaration computes the end-of-period pass once (`_ledger_vat_compute`) and hands it on as jsonb to the aggregation and to the relevé
  (`_ledger_vat_ded_period`); before, a read with undeclared months in between computed the deductible rows 4 times and the sales twice, a declaration
  the deductible rows twice. The CSV and the relevé run the deductible pass once (twice before).
- The declaration reads the FULL check set once, before it writes (under the advisory lock), and after the insert only the checks the settlement can
  move (`_ledger_mismatch_detail_vat`: balanced, unbalanced_entries, vat_returns_entry, period rows).
- Two plan traps found on the way, both fixed with function settings (`SET enable_nestloop = off`, `SET jit = off` on the two big functions):
  the planner sees the CTEs as one row and chose a nested loop that filtered 10 million row pairs (15 s); and with nested loops off the cost estimate is huge
  so JIT compiled for 3 s of a 4 s run (146 ms with JIT off).

Tests: `db/test/ledger-vat.test.ts` unchanged, 49/49 on PGlite and on PG16; new `db/test/ledger-vat-speed.test.ts` (3 random companies compare
the new rows with the old loops, kept as a test-only copy in `db/test/fixtures/ledger-vat-reference.sql`, at six month ends, with a settings change
after two declared months; read through the gap path = read after declaration; a check that turns red only after the settlement refuses the
declaration and writes nothing).

Limits: the generated data has no payment allocated to a supplier bill and no VAT on expenses (the script posts `'[]'` allocations and VAT 0), so the
deductible side is empty in the timings above (its speed-up is shown by the relevé 4.18 -> 0.03 s, which was the per-bill loop over 2 913 bills); its
equality is covered by the random test, not by the 20 000-event run. One machine, one data shape, results plus or minus 2x.

## Fix A + B together (after renumbering)

Tip 921e0a0e (ledger migrations 0300-0313, speed fixes A and B merged). Throw-away Docker `postgres:16` (16.16, port 54409, default settings, removed afterwards).
Same generator as above (20 000 events: 5 727 invoices, 2 913 bills, 5 582 payments, 9 143 stock moves; 16 592 ledger entries / 45 309 lines after activation).
**The PC was at 70-100 % CPU from other jobs (two python processes) during every run below: read the numbers as plus or minus 2-3x, and as worse than a quiet machine.**
One run each unless said. Activation: dry run then real run in the same connection (wizard path).

| call (20 000 events) | seconds | note |
|---|---|---|
| activation dry run | 137 (run 2), 180 (run 1), 120 (re-run on a clone) | Fix A quiet/busy figure was 46; this is over the 60 s target, but the machine was saturated |
| activation real, right after the dry run, same session | 120 (run 2), 165 (run 1) | Fix A table: 65 |
| ledger_checks right after activation / warm | 0.54 / 0.51 (run 2); 1.15 / 1.23 (run 1) | all blocking checks green |
| lock one month (month 1, oldest open) | 1.04 (run 2); 2.1-2.3 (months 1, 2, run 1 DB) | |
| VAT return read, month 10, nothing declared | 0.37 (run 2), 0.87 (run 1) | |
| VAT return read, month 10, months 1-9 declared | 0.31 | |
| VAT declaration months 1 / 2 / 3 / 4 | 1.02 / 1.20 / 1.11 / 1.35 | |
| VAT declaration months 5 / 6 / 7 / 8 / 9 | 2.20 / 2.79 / 2.46 / 1.63 / 1.55 | |
| VAT declaration, month 10 | 1.51 | after months 1-9 declared |

Run 1 = first generated database (all steps in one go); run 2 = second generated database (activation, checks, lock, VAT read); the declarations come from run 1
(in run 2 the lock came first and the declarations were refused because the month was already locked: an order effect of the script, not a bug).
Reads and declarations stay under 3 s in month 10 (Fix B target 5 s: met). Activation did not reach the Fix A figure on this saturated machine; to be re-timed on a quiet one.
