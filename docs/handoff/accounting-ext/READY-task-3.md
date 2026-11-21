# Sage Task 3 · bank statement import and matching

**Self-review verdict: ready for the lead’s independent review.** The lead’s money, retention and accountant-routing decisions are implemented. The API owner tests compare all returned codes with the full permission catalogue. The integration test exceptions are listed below.

| Item | Reviewed version |
| --- | --- |
| Branch | `codex/sage-b1-bank-import` |
| Implementation | `fb4480d4280e532965a08cd0bce7d2caa798221a` |
| Merged main | `a6d20d7b78ce3d85a1526c825783839983d4eb0d` |
| New migrations | `0268_bank_statements.sql`, `0269_bank_matching.sql`, `0270_bank_line_ops.sql` |

## What works

- The statement parser reads CSV and XLSX through the existing import reader. Ten invented files cover Attijariwafa, Bank of Africa / BMCE, Banque Populaire, CIH and Société Générale Maroc. Compatibility with real bank exports is untested.
- In Comptabilité → Rapprocher, authorized users can upload a CSV or Excel file or enter rows manually, edit the preview, save the facts, inspect exact discrepancies, see candidate payments and confirm selected matches. SQL checks opening continuity, dates, running balances and closing totals in integer centimes. The server discards the original after parsing. It retains a SHA-256 fingerprint on the statement. Uploading the same bytes again on the same account is refused even when the reviewer changes the grid. Independent line fingerprints check overlap across different files. A statement with a discrepancy cannot be matched.
- Proposals have no money side effects. A fresh PIN and both `bank.reconcile` and `cash.manage` are required for confirmation. Each confirmed cheque or LCN transition goes through the existing payment operation. A repeated confirmation with the same event ID returns the recorded result. A failed item rolls back the request.
- A partial cheque or LCN match writes a reconciliation fact. A separate, explicit confirmation clears the instrument on the bank date of the final centime. A bounce still requires the full face amount. Partial status transitions and undo of a status-changing match are refused. Before link-only undo the screen explains that the payment status and released allocations stay as they are.
- Unmatched lines remain à traiter. Recognized fees, tax, CNSS, loan, discount and agios lines are reserved for the accountant. No bank line creates an expense or supplies an account or VAT rate. Bank reads are company-scoped, audit reads have SQL rules, and account-number-like labels are masked.
- The acceptance test balances 120,000.00 MAD to 177,350.00 MAD. Changing the closing balance to 177,530.00 MAD blocks matching with a 180.00 MAD gap. Two concurrent connections confirm the same slip once. Its two cheques clear on the bank date, outgoing cheque 4471 clears, the transfer keeps its original date, and the unknown debit stays open. The 150.00 MAD fee stays open for the accountant and the expense table stays empty.

## Verification

Full runs at the implementation commit used `./node_modules/.bin/vitest run --maxWorkers=3` from each package, in the order below.

| Package | Passed | Failed | Skipped | Total |
| --- | ---: | ---: | ---: | ---: |
| Contract | 228 | 0 | 0 | 228 |
| Database | 2,026 | 12 | 0 | 2,038 |
| API | 1,728 | 21 | 2 | 1,751 |
| Web | 1,922 | 4 | 0 | 1,926 |

All 31 B1 tests passed (10 database, 11 parser, 2 preview, 6 application HTTP and 2 web). The web test saves reviewed facts through the grid with the original fingerprint. The API test exercises upload authorization, the size cap, a reviewed grid above 64 KiB and a duplicate after editing. Both instrument types have a last-centime concurrency and replay test using separate PostgreSQL connections. Root `npm run typecheck` and `npm --prefix web run lint` both exited 0.

A PostgreSQL 16 upgrade from the main schema at 0263 applied exactly the three new migrations. A second run applied none. The existing finance role and the Task 1 bank-account audit read rule survived the upgrade.

### Failure comparison with main

Failure names were compared with the independently rerun cases from the previous handoff at the same main commit and PostgreSQL version.

- **Database:** All 12 failures also occurred on main. The 2,000-project listing timing check passed in this full run. The failures cover existing intake/connector grant expectations and tender detail, lot and refresh comparisons, including bigint strings compared with numbers.
- **API:** 18 of the 21 also failed on main (auth concurrency, import re-pick, notices refresh, demo dates and voice). Two registry matrix cases failed under load on the feature branch and both passed when rerun alone. The remaining failure is the protected health test. Its pin expects migration 0263 and the branch reports 0270. The auth and executor owner-permission tests both passed.
- **Web:** All four also failed on main. They involve date expectations in demo exports, accounting reports, attendance and chatter.

## Limits and integration work

- All three decisions are closed in the [decision record](BLOCKED-task-3.md). B2 owns fee posting and the 6147 mapping.
- The upload and reviewed-grid HTTP bodies are each limited to 5 MiB. The dedicated grid route authenticates the importer before accepting the larger JSON body and uses the normal operation executor. Other operation routes retain their existing body limits.
- Verification used invented statements only. Payroll matching is outside B1. A deposit confirmation covers up to 50 constituent payments. Existing company roles are preserved on upgrade. An owner can grant the B1 rights to the intended users.

## Integration notes

Shared append-only additions under `sage-task-3` cover the permission catalogues, API read classification, test request bodies and French labels. The role editor catalogue and Comptabilité screen registration expose the new entries. API regression tests and the ten synthetic files sit under `api/test/`, alongside the existing suite. The branch includes the plan, decision note and reports. Existing migrations, the health test, STATUS.md, DECISIONS.md and db/README.md were left intact. At integration the lead owns the health migration pin and project status and migration documentation. The auth test compares the owner’s exact permission codes at initial login and after owner reset. The executor test independently checks the same catalogue. Both comparisons preserve duplicates and ignore ordering.

Only the feature branch is published. The lead owns the merge and deployment.
