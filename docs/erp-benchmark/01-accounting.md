# 01. Accounting and ledger integrity: Mosaid vs Tryton vs iDempiere

Analysis only. No code was changed and nothing was run against a database. Line numbers are on the benchmark worktree, at the latest definition of each function.

Clean-room note: Tryton (GPLv3) and iDempiere (GPLv2) were read for business rules and patterns only. Everything proposed below is a new design for Mosaid.

**Bottom line:** the ledger core is in good shape, and on immutability and safety it is stricter than both references. There is one real integrity gap (P0, small to fix), at the border between bank reconciliation and cancellation. The rest is workflow.

## 1. What Mosaid does today

Paths are under `db/migrations/` unless stated.

**Structure and immutability**
- Double entry in integer centimes, one side per line: `0300_ledger_core.sql` (entries, lines, source events, fiscal years and months).
- Entries, lines and source events refuse UPDATE, DELETE and TRUNCATE for every role (`0300:240-267`). The only exception is setting the legal number once.
- Balance is checked by a statement trigger, and a header with no lines is refused at commit (`0300:295`, `0300:312`).
- One writer, `app._ledger_post` (`1267_issued_number_register.sql:902`). It is not callable by the app role, is idempotent per source event, nets identical lines, and requires a partner on partner accounts.
- Posting is automatic from documents, by triggers and event posters (`0303`-`0306`, `1189`, `1485`, `1601`).

**Periods and year end**
- Months lock oldest first, only when finished and when the books agree with the documents. Month-end entries and legal numbers are written inside the lock (`0308_ledger_periods.sql:661`).
- Unlock: owner only, reason required, newest month only, refused if VAT was declared or the year is closed (`0308:751`, `1508_ledger_period_declared.sql`).
- A second guard on insert rejects any entry dated in a locked month (`0319_ledger_cash_differences.sql:182`).
- Year close: goods-received-not-billed accrual and its mirror, result entry, balance carry-forward and opening, check that 8900 is zero; reopen reverses them (`0319:204`, `0319:367`).
- Numbering gaps are a blocking check (`1267:1370`).

**Reversal (contre-passation)**
- Manual entries only, once, with a reason, dated in an open month and not before the original (`0309_ledger_manual.sql:232`).
- Automatic entries are undone by undoing their document. A posted sales invoice is corrected by credit note only. Cancelled expenses post a mirror entry dated the cancellation day (`0304_ledger_post_purchases.sql:501-515`).
- Control accounts (stock, cash, cheques and notes in hand) refuse manual entries (`0302_ledger_rules.sql:237`).

**Rounding and currency**
- VAT per line or per rate with largest-line remainder distribution (`0735_vat_rounding_per_rate.sql:63`, `:111`).
- Partial settlement VAT uses differences of cumulative amounts, so no centime is lost over instalments (`0327_cgi_settlement_math.sql`, `app._cgi_apportion`).
- MAD only (`0029_invoices.sql:154`).

**Reconciliation**
- Open items are tracked through `payment_allocations` (append-only, release once). The payment row and the document are locked (`0033_payments.sql:416`, `1100_cheque_reserved_payments.sql`).
- Bank statement matching with undo and void rules (`0269`, `0270`, `1180`, `1189`).
- Books-vs-documents checks: `app.ledger_checks` (`0971_ledger_ai_payroll_wall.sql:261`), run at month lock, at VAT filing and on the close screen (`web/src/apps/comptabilite/ledger/ClosePeriod.tsx`).

## 2. Where Tryton is stronger

(`modules/account/`: `move.py`, `period.py`, `fiscalyear.py`)

- **Line-level lettering.** Lines on the same account and party are matched into a reconciliation that must net to zero. An unreconciled line is an open item by definition, including opening balances and manual entries.
- **Residuals are handled at reconciliation time.** If the lines do not net to zero, the user must pick a write-off method, which posts the difference to a chosen account; foreign-currency differences get their own exchange entry. Nothing stays open over a few centimes.
- **Cancel is one generic action.** Any posted move can produce a linked counter-move (swapped or negated). If the original period is closed, the user is warned and it is dated today. The user sees the date change.
- **Period states are explicit.** Open, closed (can reopen) and locked (final); closing refuses while unposted moves exist. Journals can also be closed per period.

Not worth copying: draft moves that stay editable (Mosaid's post-on-document model is safer), analytic and consolidation modules, per-journal period closing.

## 3. Where iDempiere is stronger

(`org.idempiere.acct/.../doc/`: `Doc.java`, `Fact.java`, `FactLine.java`; `MPeriod.java`, `MAllocationHdr.java`. Note the accounting engine is not under `org.adempiere.base/.../acct/` in this checkout.)

- **One posting pipeline with named failure states.** Unbalanced, unconvertible, period closed, invalid account are distinct statuses kept on the document, so a failed posting is visible and can be retried. Mosaid instead fails the whole business transaction, which is safer but offers no queue.
- **Account validity is checked for every line** before saving, including summary accounts. Mosaid already does the same (`1267`, `account_not_postable`).
- **Period control per document type**, plus an automatic rolling open window. Too heavy for SMEs.
- **Two reversal modes chosen by period state:** same date if the period is open, today if not. Allocation voiding follows that rule automatically.
- **Currency balancing:** a conversion rounding difference goes to a dedicated account or the largest line. Not needed while Mosaid is MAD only.

Weaker than Mosaid: a repost deletes existing accounting rows when the period is open, and suspense balancing can hide an unbalanced document. Do not copy either.

## 4. Edge cases Mosaid currently misses

### 4.1 CONFIRMED: a bank-matched payment or expense can still be cancelled

Scenario: a clerk records a customer transfer and matches it to the statement line (action `link`). Later someone presses "cancel" on the payment, thinking it was a duplicate.

- `app.set_payment_status` releases the allocations and lets the ledger reverse the bank entry, with no look at `bank_matches` (`1320_pin_reduction.sql:402-486`). Its wrapper only guards handed-over cheques (`1185_cheque_rejection_reasons.sql:202-250`).
- `app.cancel_expense` has the same hole (`0035_plan3_final_fixes.sql:780-825`).

Result: the match stays active against a cancelled record. The statement line counts as fully reconciled and cannot be matched to the right payment, the statement can stay `reconciled`, the invoice reopens (and can be chased) although the money is on the bank statement, and ledger 5141 no longer agrees with the statement.

The bank reconciliation report would show an unexplained balance difference, so it is not fully silent, but nothing names the cause.

Proof this is an oversight: customer refunds already refuse exactly this case with `refund_matched` (`1601_customer_refunds.sql:435`).

Searched: every migration mentioning `bank_matches` (0269, 0270, 1165, 1166, 1180, 1181, 1189, 1546, 1601), all triggers on `payments` and `expenses`, and `bank-statements` tests for a cancel case. None guards it.

### 4.2 CONFIRMED: no way to settle a small difference, discount or exchange difference

Scenario: invoice 10 000,00 DH, the customer pays 9 999,50 DH (bank charge), or a supplier invoice in EUR is typed in MAD and the bank debits a different MAD amount.

- The document stays open for the difference for ever, in ageing, reminders and statements.
- A manual OD entry on 3421/4411 does not close it: document balances come only from allocations and credit notes (`app._document_open`, `0328_locked_payment_settlement.sql:706`). The checks deliberately add manual partner lines to the expected side (`1570_deposit_invoices.sql:2296-2332`), so the ledger can show the partner at zero while the invoice still shows open, and nothing flags it.
- The CGNC accounts exist in the chart (6386/7386, 6331/7331, 6585) but no operation posts to them.

Searched: `write.?off`, `abandon`, `escompte`, `écart` across migrations and `contract/src/ops` (only stock write-off exists).

### 4.3 CONFIRMED: a late bill moves to a later month or year without telling the user

Scenario: the 2026 year is closed; in March 2027 the accountant confirms a 2026 service bill (or an expense).

- Supplier bills and expenses post with "slide" (`0304:426`, `0304:544`), so the entry moves to the first open day (`1267:902`, date loop).
- `crossed_year` is stored and returned by the API (`contract/src/ops/ledger.ts:78`), but no web screen reads it.

The 2026 charge lands in the 2027 result and nobody is told. Bills for goods already received are covered by the year-end accrual and its mirror; services and expenses are not.

### 4.4 SUSPECTED: drift between books and documents is only found when someone looks

`ledger_checks` runs at month lock, VAT filing and on the close screen. No scheduled run was found (searched `api/src/cli`, `api/src/admin`, `deploy`, `scripts`, `.github`). A company that never locks months gets no warning, and its entries never receive legal numbers, because numbering happens at lock (`0308:661`). A timer defined outside the repo would not have been seen.

### Checked and not a gap
- Race between posting and locking a month: the insert guard re-reads the month `FOR SHARE` (`0319:182`), so a concurrent post fails with `period_locked`.
- Two reversals at once: advisory lock plus unique `reverses_id` (`0309:232`).
- Over-allocating a payment concurrently: the payment row is locked (`0033:416`).
- Changing the fiscal start month after entries exist: refused (`0311_ledger_vat.sql:1647-1652`).

## 5. Recommended native implementation

### P0 (data integrity)

**P0-1. Refuse to cancel money that the bank statement is matched to.** Effort S.
- New migration restating `app.set_payment_status` (from `1320:402`): when the new status is `cancelled` and an active `bank_matches` row exists for the payment, raise `bank_matched`. Do the same in `app.cancel_expense` (from `0035:780`), by `expense_id`.
- Leave `bounced` allowed: a bank return is a real second event and arrives as its own debit line.
- Link matches can already be undone (`app.bank_undo_once`, `1180:901`), so the user has a way out.
- Take the company bank advisory lock used by the bank functions, or lock the payment row first and have matching do the same, so a match and a cancel cannot cross.
- Add the French message ("Annulez d'abord le rapprochement bancaire") in the API error map and `web/src/apps/comptabilite/money.tsx`.
- Before shipping, run a read-only query for existing active matches on cancelled payments or expenses and fix them.
- Test (`db/test/bank-statements.test.ts`): match, then cancel a transfer and an expense (expect `bank_matched`); undo the match, then cancel (expect success); bounce a bank-cleared cheque (still allowed); concurrent match and cancel.

### P1 (workflow gaps)

**P1-1. "Solder la différence" on an open invoice or bill.** Effort M.
- One append-only table of settlement adjustments (document, amount, reason code, date, reversible once), subtracted in `app._document_open` and in aging and statements, posted through `app._ledger_post`.
- Reason codes map to ledger rules: rounding or bank charge, discount given or received (6386/7386), exchange difference (6331/7331), bad debt (6585, owner and PIN).
- Cap small-difference types (for example 10 DH, owner adjustable). VAT must be decided per reason before building: a discount normally goes through a credit note so VAT is corrected. Get this confirmed; do not let the operation silently change VAT figures.
- Targets: new migration, `contract/src/ops` (next to `customer-refunds.ts`), `api/src/registry/money.ts`, `web/src/apps/comptabilite/money.tsx`.
- Test: partial payment then adjustment closes the document; reversal reopens it; over-amount refused; locked month refused; `ledger_checks` stays at zero.

**P1-2. Tell the user when a posting changes month or year.** Effort S.
- Before confirming a bill or expense dated in a locked month, show "sera comptabilisé le JJ/MM/AAAA"; badge `crossedYear` entries in `web/src/apps/comptabilite/ledger/reports.tsx`; list them in the close checklist (`app.ledger_close_checklist`) so the accountant can reclassify to a prior-period account by OD.
- Test: close a year, confirm an older expense, check the warning, the entry date and the badge.

**P1-3. Nightly health check and lock reminder.** Effort S.
- A job in `api/src/cli/` that, for each live company, evaluates the blocking checks and the unbalanced view, reports failures to the staff diagnostics pulse (`api/src/admin/diagnostics-routes.ts`), and reminds the company when a month finished more than 45 days ago is still open.
- Needs a read-only entry point, because `ledger_checks` requires a user permission.
- Test: seed a mismatch in a test database, expect one alert; a clean company gives none.

### P2 (later)

- **Lettering codes for the accountant.** Derive a letter from allocations and credit notes and show it in `app.ledger_partner_lines` (`0310:426`) and exports. No new reconciliation engine. Effort S/M.
- **Foreign-currency supplier bills.** Store original currency, amount and rate as information; books stay MAD; the difference settles through P1-1. Effort M.
- **Offer to lock the months after filing VAT**, on `VatReturn.tsx`. Effort S.

### Mosaid is already stronger here

- Append-only ledger enforced in the database, against the table owner too; neither reference goes that far.
- Balance guaranteed by trigger, with no suspense account to hide a difference.
- No repost that deletes accounting.
- Gap-free legal numbering assigned at lock, with a blocking gap check.
- Month lock refused while books and documents disagree.
- Unlock limited to owner, newest month, with reason and log, blocked after a VAT filing.
- Idempotent events on posting and money operations, so a double click or retry does not double book.
- Moroccan rules built in (CGNC chart and journals, VAT on collection, retenue à la source, cash limits, cheques and LCN, Loi 69-21 dates).

Do not adopt: editable draft journal entries, suspense or intercompany balancing, multiple accounting schemas, per-document-type period control.
