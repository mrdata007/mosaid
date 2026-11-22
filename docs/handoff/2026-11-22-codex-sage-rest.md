# Mosaid: the rest of Sage parity (handoff to Codex: Astra 6.2 lead and reviewer, Sol 6.2 builder)

**Repo:** GitHub `mrdata007/mosaid` (private). Base: `main`.
**Lead:** a Claude session on Ali's computer. It does an independent review of every money phase and merges. You never merge `main`.

Already done and live on main: X0 foundations (0260–0263), B1 bank statement import (0268–0270), the e-invoice file generator (not wired).

---

## Rules (they win over everything)

1. **Read first:** `CLAUDE.md`, then `docs/handoff/2026-11-21-sage-parity-gemini-codex.md` (the earlier rules all still hold), then the spec `docs/superpowers/specs/2026-11-21-ledger-extensions.md` on branch `feature/accounting-extensions` (sections 2.1, 2.2, 2.5, 2.6 and 3).
2. **Branches:**
   - one per phase, cut from the latest `main`;
   - push only that branch; never push or merge `main`;
   - never force-push or delete a branch.
3. **Never edit** `api/test/health.test.ts`, `STATUS.md`, `DECISIONS.md` or `db/README.md`. Shared lists are append-only in a block marked with your phase.
4. **Migration numbers:**
   - **Phase A:** 0264–0267.
   - **Phase B2:** 0271–0275.
   - Never edit an existing migration. A correction is a new file in your range.
5. **Money:**
   - Integer centimes only; aggregates go to the API as exact string centimes (the ledger's `ExactCentimes`).
   - Debits equal credits in every test.
   - Source documents (invoices, payments, statements) never change because of your phase.
6. **PIN rule (Ali):** a PIN only for rare, high-stakes actions. The business window is 60 minutes, sliding. Don't add a PIN to routine actions (building or downloading an export is routine; changing an export profile is not money).
7. **Privacy (law 09-08):**
   - No name, CIN, CNSS number or wage rate in any export pack.
   - The outside-accountant role sees the export desk only.
   - No salary, RIB or statement line in logs or error bodies.
8. **Data and safety:** fake data only. Never touch the live server or any outside account. Never print secrets. No new npm packages without asking the lead (the spec says CSV only, no spreadsheet writer).
9. **Tests on both engines:** PGlite (default) and PostgreSQL 16 (`TEST_DATABASE_URL`). Run the full contract, db and api suites, plus web if touched, then web lint. Re-run timeouts alone before calling them failures.
10. **Unclear money, tax or legal point:** write a BLOCKED note with options and Astra's recommendation. Never guess.

---

## Step 0: re-review the ledger fixes (Astra, review only)

The general ledger lives on `gemini/ledger-integrate`. You stopped it twice. The last 3 open findings were fixed by a Claude builder on branch **`claude/ledger-fixes`** (pushed to GitHub with this handoff), in correction migration `0315_ledger_rereview_fixes.sql`:
1. mixed-rate VAT going negative;
2. multi-line returns;
3. HTTP 500 on huge journal entries.
The accountant screens stay hidden in production (decided).

- Reproduce your original scenarios on PostgreSQL 16 against `claude/ledger-fixes`, merged locally with the latest `main`.
- Update `docs/reviews/ledger-review-codex.md` on `codex/ledger-review` with a "Re-review 2" section: each finding FIXED / NOT FIXED with evidence, plus a final verdict.
- Branch tip to review: `claude/ledger-fixes` at **833e1f18** (includes `READY-ledger-fixes.md`).
- Two lead decisions to apply, as Sol's builds on a new branch `codex/ledger-final` cut from `claude/ledger-fixes` (allowed only for these two items; Astra reviews):
  1. Ambiguous supplier return lines (a credit-note line matching several original bill lines): **refuse** with a clear error asking the user to link the line. Never spread proportionally.
  2. The activation timing test (`ledger-activation.test.ts` "2 000 posted invoices … real activation") fails on slow machines because of 0314's 10-second rule. Make it deterministic: force the classification through the setting or a test hook instead of real timing. The production rule stays.
  Use a new migration 0316 if SQL is needed. After that, give your verdict on `codex/ledger-final`.
- Otherwise change no code in this step.
- **The ledger merges into `main` only after your SHIP.** It then stays switched off for customers until Ali's accountant answers the 15 questions.

## Step 1: Phase A, accountant export (after the ledger is on main)

Branch `codex/sage-a-export`, migrations 0264–0267. Spec section 2.1, exactly:
- **Dataset:** `app.export_journal(from, to)` as the single dataset; every format is a rendering of it.
- **Final vs draft:**
  - A locked month is final.
  - An unlocked month is `BROUILLARD`, with no legal numbers and no batch recorded.
- **Batches:**
  - `export_batches` is append-only, with the sha256 of each file.
  - The same locked month gives the same bytes twice.
  - If the month is unlocked after export, the batch is flagged.
- **Profiles:** `export_profiles` as data. Ship `csv_generic` plus one starter profile. CSV only, `;` separator.
- **Outside accountant:**
  - new template role `comptable_externe` with `ledger.external_read`;
  - the export desk only;
  - 403 on every `ledger.*`, `employees.*`, `payroll.*` and `drive_documents.*` op;
  - their pack holds no payroll file.
- **Permissions:** add `ledger.export` (finance), following spec 2.5, including why `ledger.external_read` skips the closure.
- **Pack contents:**
  - the journal file;
  - balance, grand livre and livre des tiers;
  - the relevé CSV;
  - a pièces ZIP only if it can be built without a new package (otherwise list it as open).
- **Acceptance:** the spec's test list for 2.1, plus "the fiduciaire imports one locked month and his trial balance equals ours to the centime" (simulate with the fixture; the real fiduciaire test is Ali's).
- Write `READY-sage-a.md`. **REVIEW STOP:** the lead's independent money and privacy review comes before merge.

## Step 2: Phase B2, bank accounts in the ledger (after A is merged)

Branch `codex/sage-b2-bank-ledger`, migrations 0271–0275. Spec section 2.2 "B2":
- link `bank_accounts` to 5141 sub-accounts through ledger rules;
- the reassignment entry (Dr 514101 / Cr 5141) for payments recorded before any bank account existed, with `bank_unassigned` returning to 0;
- bank reconciliation in the ledger checks (restating the checks union from its LATEST definition on main).
- **Acceptance:** the spec's B2 test (books 189 850,00 − 12 500,00 unmatched = statement 177 350,00) and `expectLedgerClean`.
- Write `READY-sage-b2.md`. **REVIEW STOP** as above.

## Not now

- Payroll (phase C): only when Ali names a pilot that needs it.
- Wiring the e-invoice generator: waits for the DGI's official spec.

---

## Hand-off format (for each step)

```
READY <step> <title>
Branch: <name>   Commit: <sha>   Based on main: <sha>
Migrations: <list>
What: <short list, files>
Tests: new <files>; PGlite and PG16: contract x/x, db x/x, api x/x, web x/x, lint clean
Astra's review: <verdict + notes>
Risk / open: <BLOCKED items with options>
```
