# Night shift report — ledger + CGNC (2026-11-20 → 21)

**Branch:** `night-shift/2026-11-20-ledger` in `C:\dev\moussaid-ledger-build` (cut from `feature/ledger-plan` = main + the plan). **Not pushed, not merged into main.**
**Review:** `git diff main...night-shift/2026-11-20-ledger` (72 commits after the job card, migrations 0230–0243).

## Done
- Plan: revisions 4 → 6 (accountant's answers, two QA rounds, "as built" note). Plan file on the branch is rev 5 + rev 6.
- Built, each with tests, a Sonnet security read and a Fable verdict (fixes in before merge):

| Task | What | Migration |
|---|---|---|
| 1–3 (Block A) | Core ledger (entries, balance guard, append-only), CGNC chart (885 accounts + 4 technical), posting rules, frozen item nature, settings | 0230–0232 |
| 4 | Sales post (invoices, credit notes with reason, marché holdbacks, retenue release) | 0233 |
| 5 | Supplier bills and expenses post (deductibility, ICE + IF, categories) | 0234 |
| 6 | Payments, cheques, LCN, cash, VAT withheld at source | 0235 |
| 7 | Stock posts (monthly by default, per movement as option) | 0236 |
| 8 | Books start, activation with carry-in, replay, pause / resume | 0237 |
| 10 | Month lock with legal numbering, unlock, year close (4417 accrual, 1191/1199, numbered à-nouveaux) | 0238 |
| 11 | Manual entries and reversals | 0239 |
| 12 | Reports: balance, grand livre, journals, livre des tiers, bilan, CPC | 0240 |
| 13 | VAT return (encaissement / débit), relevé des déductions + CSV, declaration + settlement entry | 0241 |
| 14 | 39 API ops (18 read / 21 write, all PIN) + CLI `npm run ledger-activate` | — |
| 15 | 8 web screens + VAT tabs + small fields on forms | — |
| 16 | Expense and cash ops (old hole) | 0242 |
| — | One union of all checks (`ledger_checks`) | 0243 |

## Tested (last full runs on the branch)
- PGlite: db 2274 passed / 0 failed (after d06830ee; ledger files re-run green), api 1636, contract 228, web 1884, root typecheck clean.
- Postgres 16 (throw-away Docker): db 2304 / api 1639 passed; failures = the 17 that already fail on the base commit (tender notices, connector-drafts, inbox-reader, imports-repick, auth.concurrent, notices-refresh, setup-ops ×2) + load timeouts that pass alone.
- Web e2e: 514 passed, 26 failed — all in files that already fail on the base (old baseline drift). Ledger screens e2e 22 / 22.
- Speed on PG16: `docs/testing/2026-11-21-ledger-speed-pg16.md`.

## Failed / not good enough yet
- **Activation speed:** 5 000 events ≈ 17 s, 20 000 ≈ 163–290 s (stale planner stats → each insert scans the ledger). Fix found, not applied: ANALYZE the ledger tables every 1 000 events in `_ledger_replay` (20 000: 163 s → 35 s in a test DB).
- **VAT figures** recompute the year ~7 times per call: at 20 000 events a declaration passes 15 s from month 5. Needs a compute-once rewrite.
- Lock and declare run the full checks twice; `_casablanca_day` called 167 000 times in the stock check (minor).

## Left
- Task 9 (pilot dry run on a copy of the real data) — waits for your OK.
- Task 17 (docs + final full verification), the speed fixes above, and the open items in `docs/testing/2026-11-21-ledger-night-shift-open-items.md` (before the pilot / before go-live lists).
- 3 web stubs: account on a bill line without item, expense categories in the activation wizard, quarterly-VAT warning.
- Plan revision 5 reached the build late (my slip); every rev-5 point was checked afterwards — two were missing and are now fixed (advances = net credit only; year-end check).

## Your call
1. OK to copy the pilot database to this PC for the Task 9 dry run, and a quiet hour for the real activation?
2. May the "Finance" ledger view show wage totals (it can today, through costs.view)?
3. Send the accountant the sign-off pack (claude.ai artifact "Mosaid — Dossier de validation comptable") plus the new questions in the open-items file?
4. Next shift: speed fixes + Task 17, then merge to main after your review?
