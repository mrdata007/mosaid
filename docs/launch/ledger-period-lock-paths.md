# Month locks and ledger entry dates

The migrations through 1506 contain four textual inserts into `ledger_entries`. Two belong to earlier definitions in 0300:635 and 0308:528. The installed database has two writers, both in `db/migrations/1267_issued_number_register.sql`.

- `app._ledger_post` checks the books start, month and fiscal year at lines 1015–1045. It inserts at 1052. Ordinary posting fails with `period_locked` or `year_closed`. When a caller requests a date change, the writer advances past each locked month and keeps the supplied document date. A repeated source event returns the first result.
- `app._ledger_reverse_entry` inserts at 1114. It copies the original entry date. A reversal of an ordinary locked entry fails at the table trigger, even if the date of the cancellation is in an open month.
- Both inserts fire `ledger_entries_period_guard` before each row (0308:116–117). Its current body (0319:182–201) reads the company and month for the **final entry date** under `FOR SHARE`. A posting racing a lock must wait for the locked row and recheck. See `ledger-periods.concurrent.test.ts` on PostgreSQL 16.

## Direct callers

The migration numbers and lines below locate the calls in the installed function bodies. The test names are relative to `db/test` and omit `.test.ts`. A row can cover multiple entry points, including activation replay. The shared writer tests in `ledger-core` exercise each ordinary source and reversal. The last column identifies additional business tests. A shared writer case alone does not exercise the whole document flow.

| Business event | Call sites | Locked month | Additional tests |
|---|---|---|---|
| Customer invoice, credit note, opening | 0315:524 | Refuse | ledger-sales, ledger-activation |
| Release of contract retention | 0303:250 | Refuse, retention remains outstanding | ledger-sales |
| Supplier invoice or credit, supplier opening | 0315:550 | Move ordinary bills to the first open day. Refuse openings. | ledger-purchases, ledger-activation |
| Expense confirmation or cancellation | 0304:567 renamed to `_ledger_from_expense_native` at 0329:236, fiscal supplement at 0329:275 | Move to the first open day | ledger-purchases, cgi-settlement |
| Payment status, including received instruments | 1485:478 | Refuse | ledger-treasury, received-instrument-states |
| Bank unlink reversing a payment | 1180:130 | Reverse on original date through the trigger | issued-bank-link |
| Cash movement | 0305:323 | Refuse | ledger-treasury |
| Customer refund or its cancellation | 1601:611 | Refuse. A cancellation is dated in an open month. | customer-refunds |
| VAT withheld or cancelled | 0305:401 | Refuse | ledger-treasury |
| Tax adjustment on supplier allocation or release | 0329:90 | Refuse | cgi-settlement |
| VAT declaration and cash adjustment | 0329:1148, 1160 | Refuse | ledger-vat |
| Item reclassification, individual stock move | 0302:547, 0306:153 | Move to the first open day | ledger-rules, ledger-stock |
| Opening carry at activation | 0307:393 | Refuse | ledger-activation |
| Manual entry or opening, dated reversal | 1165:722, 0309:291 | Refuse | ledger-manual |
| Occasional payroll payment, reverse or replay | 1031:160, 187, 194 | Refuse. Original-date reversal uses the trigger. | payroll-occasional |
| Payroll settlement, advance, posting, reversal or replay | 1189:239, 273, 283, 310, 317 | Refuse. Original-date reversals use the trigger. | payroll-posting, cheque-extras |
| Cheque or effect handover and clearing, including payroll clearing | 1189:140, 365, 670 | Refuse | issued-instruments, cheque-extras |
| Rejection, cancellation or bank unlink, payroll and other categories | 1189:382, 795, 861, 1172 | Reverse on original date through the trigger | issued-bank-link, cheque-extras |
| Payroll carry correction after a pre-start handover | 1189:827, 1241:419 | Move to the first open day | cheque-extras, payroll-posting |

## Internal closing entries

The trigger has five explicit exceptions. Their callers supply the source types. Ordinary postings cannot choose them through the ledger form.

| Source | Call sites | Purpose | Tests |
|---|---|---|---|
| `stock_month` | 0308:224 | Monthly stock adjustment. An existing locked month uses immediate numbering. | ledger-stock, ledger-periods |
| `advance_move` | 0308:449, 455 | Customer advance and next-day mirror. Both calls request refusal if already locked. | ledger-periods |
| `cash_count_close` with `month_end` origin only | 0319:128 | Year-end cash difference | ledger-cash-differences |
| `year_close` | 0319:270, 300, 316, 342, 346 | Accrual, result, mirror, carry and opening. The mirror moves to the first open day. | ledger-periods, ledger-core |
| `period_reversal` | 0308:816, 0319:415 | Undo the internal entries on reopening a month or fiscal year | ledger-periods, ledger-cash-differences |

## Recheck after changing a poster

```sh
git grep -inE 'insert[[:space:]]+into[[:space:]]+(public\.)?ledger_entries\b' -- db/migrations db/src api/src
git grep -inE '\b(_ledger_post|_ledger_reverse_entry)[[:space:]]*\(' -- db/migrations db/src api/src
npm --prefix db test -- test/ledger-core.test.ts test/ledger-sales.test.ts test/ledger-purchases.test.ts test/ledger-treasury.test.ts
npm --prefix db test -- test/cgi-settlement.test.ts test/payroll-occasional.test.ts
npm --prefix db test -- test/ledger-periods.test.ts test/ledger-periods.concurrent.test.ts test/ledger-vat.test.ts
```

Run on isolated PGlite and PostgreSQL 16 test databases. The catalogue test checks the installed trigger, the two writers and the 36 posting calls and 10 reversal calls in 31 functions. It counts direct calls after function replacement and renaming. Review any dynamic SQL separately and add a business test when introducing a new path.
