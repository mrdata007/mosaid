# TASK 3 — Bank statement import and matching (phase B1)

**BLOCKED until:** (1) Task 1 (`feature/ext-x0`) is merged into `integration/ledger-ext`, and (2) Ali has given **two real statements per bank the pilots use** (PDF as downloaded, or Excel, names blacked out) and says so in writing. Without (2), build **CSV / Excel only** and say no PDF parser exists yet. Do not start before the lead says "Task 1 merged".

Read `README.md` in this folder first. Design: `docs/superpowers/specs/2026-11-21-ledger-extensions.md`, **section 2.2 (B1 only, not B2)**, section 2.5 (the three `bank.*` codes), section 2.6 (CNDP). Existing code to read before coding: migrations `0032_cash`, `0033_payments`, `0035_plan3_final_fixes` (`set_payment_status`, `payment_status_history`), `0055_remaining_ops`, `0167_instrument_portfolio` (`bank_deposits`, `bank_deposit_lines`), `0195_imports` (the Excel / CSV reader, its limits and error codes), `0064` (Drive, locked folders), and X0's `bank_accounts`, `legal_parameters`, audit read rules.

**Branch:** `feature/ext-bank` (cut from `integration/ledger-ext` after Task 1 is merged)
**Migrations reserved:** `0268`–`0270` only (`0268_bank_statements`, `0269_bank_matching`, `0270_bank_line_ops`). `0271` and `0272` are **B2** (needs the ledger) — do not write them.
**Size:** about 18 working days. Work in the sub-tasks below, one commit each, stop after 3.6.

## Goal

A person uploads a bank statement; code checks it adds up; code proposes which payments, deposit slips, cash moves and expenses each line matches; a person confirms. **No AI. Nothing leaves the server.** This phase works **without the ledger**: confirming acts on payments, as the office does by hand today.

## Sub-tasks

**3.1 Tables, permissions, privacy reads (`0268`)**
- Tables per design 2.2 step 6: `bank_statements` (account, period, opening, closing, file ref, parser, check result, status `proposed → needs_check → balanced → reconciled`), `bank_statement_lines` (dates, label, signed amount in centimes, extracted reference, hash, status), `bank_matches` (line, target type and id, amount, signals, confirmed by / at, undone by / at). Statement immutable once `balanced`; a wrong one is **voided whole** and re-imported. A match is undone by its own audited op. **No column is added to any ledger table.**
- `bank_statement_lines.label` is **not granted to `app_user`**; lines are read only through `app.bank_lines(...)`, which **masks the label** ("Virement — masqué") for any reader without `payroll.view` when the line is matched to a wage payment, was marked personal by a person, or — checked by code **at import** — contains an employee's name tokens or RIB. Residual risk is stated in the design; do not claim more.
- New permission codes `bank.view`, `bank.import`, `bank.reconcile` exactly as design 2.5 (requires closure, templates finance + admin; `bank.view` **cannot** be granted without `payments.view`: add the closure test). None shop-safe or connector-safe.
- Add **audit read rules** (X0 table) for the three new tables → `bank.view`. Add them to `AUDITED_TABLES`, rls-meta, `SENSITIVE_COLUMNS` (`label`).
- The statement **file** is stored encrypted in a locked Drive folder `Finance / Relevés`; it can be opened only by the owner, by a holder of `bank.import` + `payroll.view`, and by the uploader.

**3.2 Parsers and import (API, no migration)**
- CSV / Excel through the **existing 0195 reader** (same limits and error codes). A PDF **with a text layer** only if Ali gave samples: one parser per bank layout behind one interface; no OCR, no AI. A scanned or photographed statement is typed into the same grid by a person.
- Duplicate lines against earlier statements (hash of date, amount, label) are refused.

**3.3 Machine checks (blocking)**
- opening + sum of lines = closing; printed running balance per line when present; dates inside the period; opening = previous statement's closing for that account. A failed check leaves the statement `needs_check` with the **gap in DH**. **No matching before it balances.**

**3.4 Proposals (deterministic code)**
- Candidates per line: customer and supplier payments not yet matched, **done deposit slips** (`bank_deposits.total_centimes`), cash-to-bank moves, bank-paid expenses. An **exact amount to the centime** is required for any automatic proposal; then instrument number found in the label, date window, partner name tokens. Windows are company settings. One line may cover several items (a slip); one item may span several lines; the match row carries the amount. Never edit an amount.

**3.5 Confirm ops (`0270`, PIN, `bank.reconcile`)**
- Confirming a cheque or LCN line calls the existing `app.set_payment_status(…, 'cleared', bank date)`; a slip line clears each payment of the slip; a bounce calls the same function with `bounced`. In chunks of **50 per request** (API limit 15 s). Own money events in a closed ledger month answer `period_locked` if that error exists on your branch; otherwise leave it, B2 adds it.
- "Create from the line" opens the **existing** dialogs, pre-filled; a person confirms through the normal op (customer payment, supplier payment, bank-paid expense — fees mapped to the 6147 category — cash ↔ bank move). **LCN discount, agios, loan instalments, CNSS and tax debits are NOT booked here**: the line is flagged "pour le comptable". No `misc_payments` table.

**3.6 Web screens**
- A Comptabilité screen: statement list, import grid, line list beside what was found (green / orange), confirm and undo. French strings in `web/src/i18n/fr/`. General app, not in the construction pack (see `CLAUDE.md`). Follow the look of the existing Comptabilité screens.

## You may touch

`db/migrations/0268–0270_*.sql`; `db/test/`; `db/src/permissions.ts` (the three codes only); `api/src/bank/` (new), `api/src/registry/` and `contract/src/` (bank ops); `web/src/apps/comptabilite/bank*` (new) and the registry / i18n lists; the shared lists in README "You DO append". **Nothing in the ledger, payments, cash or payroll code.** If the existing `set_payment_status` is not enough as is, **stop and report**.

## Done when (real output)

Use these numbers exactly (design 2.2 tests):
- [ ] Statement opening 120 000,00; lines +60 000,00 (slip REM of two cheques 25 000,00 + 35 000,00), −40 000,00 (our cheque n° 4471), −150,00 (fees), +50 000,00 (customer transfer), −12 500,00 (unknown); closing 177 350,00 → `balanced`.
- [ ] Closing typed 177 530,00 → `needs_check`, gap 180,00, **no proposal**.
- [ ] After confirming: the two customer cheques `cleared` on the bank date; our cheque `cleared`; fees become a bank-paid expense of 150,00; the transfer links to its payment with **no status change**; the last line stays unmatched.
- [ ] A user without `payroll.view` reads a wage-matched line **masked through every read op**; `bank.view` without `payments.view` cannot be granted (closure test).
- [ ] Second import of the same file → duplicates refused. Statement file not openable by a third user. Company A never sees company B.
- [ ] A statement that does not sum is never matchable. Confirm twice at once → second gets the first result (event id) and no double effect (Postgres 16 concurrency test).
- [ ] Two real redacted statements per pilot bank parse to their **printed closing balance** (only if Ali supplied them; otherwise say "not tested").
- [ ] `test:db`, `test:contract`, `test:api`, `test:web`, `typecheck` green with counts; one Postgres 16 run.

## Not in this task

B2 (bank accounts inside the ledger, reclass entries, reconciliation report): needs the ledger. AI reading of statements: **forbidden** until the lawyer's written opinion and the CNDP step are on record. Payroll lines. Live bank feed (does not exist in Morocco).

**Then stop (REVIEW STOP: money and private data) and write the report.**
