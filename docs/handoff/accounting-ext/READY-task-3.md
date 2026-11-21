# Sage Task 3 · bank statement import and matching

**Independent review: SHIP WITH FIXES.** The five pre-merge fixes are implemented. The lead owns the merge and deployment.

| Item | Reviewed version |
| --- | --- |
| Branch | `codex/sage-b1-bank-import` |
| Implementation | `d91ffae946be2d0447a58844cd019d76a2e36552` |
| Merged main | `aab6d5516a9476baca5d0e14e88ee11404dc7ae0` |
| New migrations | `0268_bank_statements.sql`, `0269_bank_matching.sql`, `0270_bank_line_ops.sql` |

## What works

- The statement parser reads CSV and XLSX through the existing import reader. Ten invented files cover Attijariwafa, Bank of Africa / BMCE, Banque Populaire, CIH and Société Générale Maroc. Compatibility with real bank exports is untested.
- In Comptabilité → Rapprocher, authorized users can upload a CSV or Excel file or enter rows manually, edit the preview, save the facts, inspect exact discrepancies, see candidate payments and confirm selected matches. SQL checks opening continuity, dates, running balances and closing totals in integer centimes. The server discards the original after parsing. It retains a SHA-256 fingerprint on the statement. Uploading the same bytes again on the same account is refused even when the reviewer changes the grid. Independent line fingerprints check overlap across different files. A statement with a discrepancy cannot be matched.
- Proposals have no money side effects. A fresh PIN and both `bank.reconcile` and `cash.manage` are required for confirmation. Each confirmed cheque or LCN transition goes through the existing payment operation. A repeated confirmation with the same event ID returns the recorded result. A failed item rolls back the request.
- A partial cheque or LCN match writes a reconciliation fact. A separate, explicit confirmation clears the instrument on the bank date of the final centime. A bounce still requires the full face amount. Partial status transitions and undo of a status-changing match are refused. Before link-only undo the screen explains that the payment status and released allocations stay as they are.
- Unmatched lines remain à traiter. Recognized fees, tax, CNSS, loan, discount and agios lines are reserved for the accountant. No bank line creates an expense or supplies an account or VAT rate. Bank reads are company-scoped, audit reads have SQL rules, and account-number-like labels are masked.
- The acceptance test balances 120,000.00 MAD to 177,350.00 MAD. Changing the closing balance to 177,530.00 MAD blocks matching with a 180.00 MAD gap. Two concurrent connections confirm the same slip once. Its two cheques clear on the bank date, outgoing cheque 4471 clears, the transfer keeps its original date, and the unknown debit stays open. The 150.00 MAD fee stays open for the accountant and the expense table stays empty.

## Changes after independent review

- A live bank clear prevents undoing any link to the same payment. A 99-centime link followed by a one-centime clear retains the full 100 centimes for both cheques and LCNs. An unmatched 99-centime line no longer offers the cleared instrument.
- Confirmation snapshots the offered target IDs under the company reconciliation lock before processing any split or slip member. An authorized selection outside that set is stored and audited as a manual override and displayed as « rapprochement manuel ». A replay produces one set of matches.
- The upload preview and SQL grid recognize compact and grouped IBANs and labelled compte/RIB/IBAN numbers of ten or more digits. Ordinary references remain readable. The line audit masks the entire label. Saved statement lines contain the masked account text even for privileged readers.
- TVA, timbre, DGI, remboursement prêt and ECH PRET route to the accountant. An authorized bank reader with cash.manage and a recent PIN can release a keyword-only flag. The audit records who changed it. Human-set holds still need reconciliation authority. Finance/admin visibility follows the existing bank.view rule; confirming a match still requires both cash.manage and bank.reconcile.
- The bounce dialog names the instrument and lists active invoice/bill allocations and amounts that will become due again. The deposit dialog lists the instruments being cleared. Both require explicit confirmation through the existing step-up, and the screen explains how to clear a slip with more than 50 instruments in parts.

## Verification

Verification used invented data and a local PostgreSQL 16.16 instance. Upgrading a database already at main's migration 0500 applied 0268, 0269 and 0270. The five functions replaced in 0500 kept identical definitions.

| Full suite | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Contract | 228 | 0 | 0 |
| Database | 2,046 | 0 | 0 |
| API | 1,768 | 2 | 2 |
| Web | 1,924 | 4 | 0 |
| Knowledge | 67 | 0 | 0 |

All 36 B1 tests passed (12 SQL, 11 parser, 2 preview, 7 application HTTP and 4 web). The PostgreSQL tests cover instrument status, active match amounts, proposal exclusion, override audit and company isolation. The UI tests check the effect list and confirm that opening either dialog sends zero writes. The full typecheck, web lint and production web build passed, including the bundle budget.

The initial database run missed three timing thresholds while web tests competed for CPU. Both affected files passed in isolation (57 tests), and the complete final database rerun passed all 2,046 tests.

All six API/web failures reproduced on main without B1. They concern Casablanca date expectations in the demo CSV filename (API and web), voice prompt, report month, attendance and chatter. Both skipped API tests use optional saved portal pages.

## Limits and integration work

- All three decisions are closed in the [decision record](BLOCKED-task-3.md). B2 owns fee posting and the 6147 mapping.
- The upload and reviewed-grid HTTP bodies are each limited to 5 MiB. The dedicated grid route authenticates the importer before accepting the larger JSON body and uses the normal operation executor. Other operation routes retain their existing body limits.
- Verification used invented statements only. Payroll matching is outside B1. A deposit confirmation covers up to 50 constituent payments. Existing company roles are preserved on upgrade. An owner can grant the B1 rights to the intended users.

## Integration notes

Shared append-only additions under `sage-task-3` cover the permission catalogues, API read classification, test request bodies and French labels. The role editor catalogue and Comptabilité screen registration expose the new entries. API regression tests and the ten synthetic files sit under `api/test/`, alongside the existing suite. The branch includes the plan, decision note and reports. The pre-merge fixes revise B1’s unshipped migrations 0268 and 0270. Main's migration files and api/test/health.test.ts have no feature diff. A development database that already applied the earlier B1 checksums needs a fresh migration run from main. The auth test compares the owner’s exact permission codes at initial login and after owner reset. The executor test independently checks the same catalogue. Both comparisons preserve duplicates and ignore ordering.

Only the feature branch is published. The lead owns the merge and deployment.
