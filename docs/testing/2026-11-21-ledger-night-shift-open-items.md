# Lead notes — ledger night shift (carry into later briefs)

## Integration (lead, after wave merges)
- Merge migration 0243: union `_ledger_checks_sales`, `_ledger_checks_purchases`, `_ledger_checks_treasury`, `_ledger_checks_stock` into `app.ledger_checks`.
- Patch `_ledger_checks_sales` receivables: minus recorded VAT withholdings (snippet from Task 6 report).
- Receivables check red until Task 6 merged with Task 4 — merge 4 and 6 together.
- README rows: 0233 (Task 4 report), 0234, 0235, 0236 (Task 7 report); client_events kinds holdback_release, ledger_document_option (0233).
- Task 16 it.todo ledger assertions: filled by Tasks 5/6 if they did it.

## Task 8 brief
- Carry in retenue de garantie on pre-go-live invoices (sec-t4 M2) + acceptance test (release after go-live leaves 3423 at 0).
- Stock openings identified by journal AN, not origin (per_move opening uses origin auto). Monthly check cutoff = books_start - 1 → carry-in consistent.
- Opening balance dated before books_start → period_locked: clear message.

## Task 10 brief
- Unlock reverses month-end entries (stock month, advances move) AND frees the source key (lock:<lock event id>), relock rewrites; test lock → movement after unlock → relock → stock: = 0.
- Call `_ledger_post_stock_month(company, period_id)` inside the lock txn before numbering and before status locked.
- Lock `ledger_settings` before the month row (deadlock with nature change); cope with 'closing' entries numbered in an open month.
- Reversals at year reopen keep the original entry's origin (review-t12 M) — reports' `_ledger_is_pair` depends on it.

- From verdict-t7: F2 monthly `stock:` row differs after a movement in a locked month and after unlock → monthly expected value ignores movements created after that month's lock; run checks before the stock entry or after the flip, never between. F3 a zero month burns the key and ledger_source_events is immutable → key `lock:<n>` per unlock AND reversal at unlock. The 4 tests in verdict-t7.md. Month function inside the 3-second timing.

## Task 8 brief (more, verdict-t7)
- Carry-in owns all stock before books_start in both modes, per frozen nature, equal to the check at books_start − 1; replay calls the poster, originals before reversals; skip rows count as handled in events_posted; never detect the books opening by journal AN or origin; no mode change while paused.

## Task 11 / 12 notes
- Task 11 refuses manual entries on stock accounts. Task 12 project cost from stock_movements, not the ledger tag.

## Task 13 brief
- Replace the permanent VAT-settings freeze (prorata changes yearly) and rewrite the H2 test that fakes `vat_returns` (will break with 0241).
- Advance rate option: raise document_linked once a VAT return covers it (TODO in 0233).

## Task 14 brief
- Meta test: every ledger write op is stepUp (no PIN in DB).
- ledger.setup with finance (plan D8) — PIN through ops.

## Later / open
- T7 M2: stock_movements.project_id set after insert not on ledger lines.
- review-t12: ledger_partner_lines no pagination.
- M5: wages visible through ledger.view (ledger.view requires costs.view → wages.view per reviewer; Fable says undecided) — Ali.
- bills.reject has no stepUp (small separate fix).
- Chart: one source; diff vs a second list before go-live; accountant signs cgnc.csv; 6165 for lost VAT.

## Added during wave 2
- Task 6 (692f28e2): receivables snippet in its report (add to `_ledger_checks_sales` v_exp); README 0235 + kinds vat_withholding, vat_withholding_cancel; `expectLedgerClean` must skip blocking=false rows (bank_vs_typed); `ledger_not_live` error code missing (withholding on ledger-off → invalid_event); withholding cancel dated today; cancel after VAT return = Task 13 TODO.
- verdict-t4 at merge: merge 4 with 6; union `_ledger_checks_sales`; 0232 allowed_prefixes `{71}` for sales_* keys and `{6}` for contract_penalties; health pin + README rows; tell contracts lane about release_holdback_once.
- receivables check (integration fixer): payment status AS OF the date (cheque bounced next month must not block earlier lock); LCN in hand on 3425 counted; + withholding term.
- Task 8: retenue carry-in test, replay of releases, old documents equal on both sides. Task 13: return lock on advance rate; exemption kinds joined to live 0 % lines (choice lost at draft save). Task 10: à-nouveaux nets to zero on customer accounts.
- Accountant/Ali: credit note on a décompte invoice — reverse the retenue on 3423 or not? May a "discount" credit note also return goods to stock?

## Integration step (verdict-t6 I1-I4) — brief for the integrator
- Merge order: build branch <- t4 (2bde36f0) <- t5 (628bd668) <- t6 (13bc460f) <- 0243. Conflicts: audit.test.ts keep both lines; expense-cash-ops.test.ts keep both tests + company G, drop both it.todo.
- 0243 = only file restating ledger_checks (core + sales + purchases + treasury + stock); later tasks ship area functions + a line added to 0243.
- I2 receivables restated in 0243 (as-of payment status rule in verdict-t6.md), withholdings term; keep 3425 in actual. I3 payables same shape.
- I4 tests: expectLedgerClean blocking rows only; ledger-treasury.test.ts:498 → exactly 0; ledger-purchases.test.ts:426 count; Task 5 API expense test company L → fresh box/company. Health pin → 0243; README rows 0233/0234/0235/0243 + kinds.
- verdict-t4: 0232 allowed_prefixes {71} for sales_* and {6} for contract_penalties.
- Notes N1-N4 (verdict-t6) for later fix list.

## Wave 3 notes
- Merge order: 0238 (Task 10) then 0239 (Task 11); full suite on PG16. README 0239 (kinds ledger_manual / ledger_reverse, token table, trigger, AN rules). health.test pin check (0243 stays last).
- For Ali / accountant: old customer/supplier balances not in Mosaid → OD dated books_start against 8900 with the partner (AN refuses partner lines). OK, or must they be in AN?
- Task 15 form: say where old partner balances go.
- MERGE CLASH: ledger_checks_by_partner defined in 0237 (T8, keep: (kind, as_of)) AND 0239 (T11, drop at merge — different signature → ambiguous one-arg calls). Remove T11's definition + adapt T11 tests to T8's signature.
- Error codes: T11 added control_account, ledger_not_live; T8 adds basis_conflict, ledger_mismatch, year_closed → merge both lists.
- audit.test.ts AUDITED_TABLES: T8, T10, T11 each add a line → keep all.
- Task 8 timing: 5 000 events ~6–15 s; 50 000-event run on PG16 still needed; activation must run from CLI (15 s API cut) — before go-live.
- Pause leaves month lock and nature change unguarded → Task 10 must close (sec-t8 M).
- T8 re-check SHIP WITH NOTES: rerun migrate.test.ts + permission-matrix.test.ts alone on PG16 (4 new timeouts under load). Before pilot dry run: instruments check row, per-partner check in dry run, activation speed-up, CLI script, 50 000-event PG16 timing (5 000 = 15.3 s), accountant answers, Ali OK for data copy. Task 14/web: old occurredAt on stock movement refused for good → clear message, no retry loop.
- verdict-t10 integration must-fix X1: a payment / invoice / cash move dated in a LOCKED month typed during a pause makes resume fail period_locked (unlock refused while paused) → extend tg_ledger_pause_past_guard (0237:139) to refuse dates in locked months during pause + test. Refuse nature change while paused (unguarded in all three files).
- Task 14: return ledger_mismatch detail (mapDbError drops it). Screens: no "as of year end" on a closed year without the pair filter; reopen screen says later months must be unlocked first.
- Integrator: check the two ledger-stock tests in T8 that "switch the guard off for one step" — how (no session-settable bypass allowed).
- Accountant/Ali: goods received before books_start not yet billed → accountant's opening entry 8900 → 4417?
- Integration 2 review SHIP (sec-integration2.md). LOWs at Task 14 merge: duplicate 'ledger_not_live' api/src/errors.ts:57/60; FR label ledger_not_live should also cover "en pause"; "busy" label wording for deadlock retry; X1 test covers 3 of the guarded tables; by_partner returns partner names to ledger.view.

## After Task 13 verdict (rev-5 gaps)
- Merge rev 5 plan (10c036f3) into build branch + short rev-6 note (M9 replaced by settings-by-period; penalty off = with last payment, 200 000).
- M2 partly: ledger_checks as of 31 Dec of a closed year (0238:304) — follow-up.
- M8 not done: 0238:400-416 moves whole unallocated amount to 4421, must be min(unallocated, net credit on 3421) — Task 10 follow-up migration.
- M10: shadow run in both stock modes → Task 9 / 17 briefs.
- Speed gate before pilot: 20 000 invoices + 20 000 bills, declare < 10 s.
- Accountant/Ali: penalty set-off default whole VAT; advances under débit regime taxed at receipt?; payment reference required on bills paid by cheque / transfer?

## Final list (verdict-final-batch)
Before Task 9 (pilot dry run): F1–F4 + reruns; per-partner diffs in dry-run answer (0237:785); activation speed-up; PG16 timings (50 000 events; declaration < 10 s with the new gate); shadow run in both stock modes; pilot-copy pre-checks; 3 it.todo in ledger-reports.test.ts.
Before go-live: accountant signs chart, D4, D7, payment mode codes; Tasks 15 + 17; a read op for declared returns; tighten _ledger_is_pair (0240:162); PIN on bills.reject; pg_has_role('erp_migrator','app_user','SET') on the server before the first CLI run.
For Ali: OK to copy pilot data to local PG16 + quiet hour for activation; may ledger.view see wage totals; OK to send accountant the merged question list.
Accountant (new): a credit that comes only from a credit note stays on 3421.
