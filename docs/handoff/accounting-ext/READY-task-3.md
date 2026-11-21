# Sage Task 3 · bank statement import and matching

**Self-review verdict: blocked for merge.** The lead’s independent money and privacy review is pending. The manual reconciliation flow is available on the branch. A user cannot yet import a CSV or Excel file through the application.

| Item | Reviewed version |
| --- | --- |
| Branch | `codex/sage-b1-bank-import` |
| Implementation | `1097433694567cfe8d0a0404820e6f501f677a68` |
| Merged main | `a6d20d7b78ce3d85a1526c825783839983d4eb0d` |
| New migrations | `0268_bank_statements.sql`, `0269_bank_matching.sql`, `0270_bank_line_ops.sql` |

## What works

- The statement parser reads CSV and XLSX through the existing import reader. Ten invented files cover Attijariwafa, Bank of Africa / BMCE, Banque Populaire, CIH and Société Générale Maroc. Compatibility with real bank exports is untested.
- In Comptabilité → Rapprocher, authorized users can enter statement rows, inspect exact discrepancies, see candidate payments and confirm selected matches. SQL checks opening continuity, dates, running balances and closing totals in integer centimes. Duplicate rows are refused. A statement with a discrepancy cannot be matched.
- Proposals have no money side effects. A fresh PIN and both `bank.reconcile` and `cash.manage` are required for confirmation. Each confirmed cheque or LCN transition goes through the existing payment operation. A repeated confirmation with the same event ID returns the recorded result. A failed item rolls back the request.
- Full-face clearances and bounces, deposit slips with up to 50 items, and partial links to cleared transfers are supported. A user can undo a link that did not change payment status. Recognized tax, CNSS, loan, discount and agios lines are reserved for the accountant. Bank reads are company-scoped and audit reads have separate SQL rules. Sensitive lines and account-number-like labels are masked.
- The acceptance test balances 120,000.00 MAD to 177,350.00 MAD. Changing the closing balance to 177,530.00 MAD blocks matching with a 180.00 MAD gap. Two concurrent connections confirm the same slip once. Its two cheques clear on the bank date, outgoing cheque 4471 clears, the transfer keeps its original date, and the unknown debit stays open. The 150.00 MAD fee test uses a separately confirmed bank expense with invented evidence and explicit tax inputs.

## Verification

Full runs at the implementation commit used `./node_modules/.bin/vitest run --maxWorkers=3` from each package, in the order below.

| Package | Passed | Failed | Skipped | Total |
| --- | ---: | ---: | ---: | ---: |
| Contract | 228 | 0 | 0 | 228 |
| Database | 2,024 | 12 | 0 | 2,036 |
| API | 1,724 | 23 | 2 | 1,749 |
| Web | 1,921 | 4 | 0 | 1,925 |

All 26 new B1 tests passed (8 database, 11 parser, 2 preview, 4 HTTP operations and 1 web screen). Root `npm run typecheck` and `npm --prefix web run lint` both exited 0.

A PostgreSQL 16 upgrade from the main schema at 0263 applied exactly the three new migrations. A second run applied none. The existing finance role and the Task 1 bank-account audit read rule survived the upgrade.

### Failure comparison with main

I reran the failing cases in a separate checkout of the exact base with the same PostgreSQL 16 test setup.

- **Database:** All 12 also failed on main. The failures cover existing intake/connector grant expectations and tender detail, lot and refresh comparisons, including bigint strings compared with numbers.
- **API:** 18 of the 23 also failed on main (auth concurrency, import re-pick, notices refresh, demo dates and voice). Two registry matrix cases failed under load on the feature branch and both passed when rerun alone. The three remaining assertions are branch-specific: the protected health test expects 0263 and reports 0270; the auth and executor tests expect 75 owner permissions and receive 78.
- **Web:** All four also failed on main. They involve date expectations in demo exports, accounting reports, attendance and chatter.

## Open decisions and remaining work

1. Approve disposal of the source after parsing, or authorize document-specific Drive access for the encrypted original. The existing shared-role folder permissions cannot enforce the individual-uploader rule. The 5 MiB preview handler passes its own route tests. Mounting it in the application requires an edit to `api/src/server.ts` outside the brief’s allowed paths. File selection, retention and third-user access still need end-to-end verification.
2. Decide when a partially matched cheque or LCN clears and what undo means after posting or releasing allocations. Both operations are withheld pending that decision. The recommended policy and compensating-operation alternative are in [the decision note](BLOCKED-task-3.md).
3. Creation of a payment, expense or cash movement from an unmatched line is incomplete. The existing expense operation requires evidence and explicit tax inputs. The 6147 category mapping is unavailable on this base. No VAT treatment was assumed.
4. Payroll matching and real bank statements were unavailable for verification. A future payroll integration still needs tests for its private read paths. Large slips cannot currently be cleared in one confirmation above 50 items.

## Integration notes

Shared append-only additions under `sage-task-3` cover the permission catalogues, API read classification, test request bodies and French labels. The role editor catalogue and Comptabilité screen registration expose the new entries. API regression tests and the ten synthetic files sit under `api/test/`, alongside the existing suite. The branch includes the plan, decision note and reports. Existing migrations, the health test, STATUS.md, DECISIONS.md and db/README.md were left intact. At integration the lead owns the health migration pin and project status and migration documentation. The existing API auth and executor tests hard-code 75 owner permissions. This branch returns 78. Their test files are outside the Task 3 edit list. Recommend authorizing assertions against the complete permission catalogue in both files.

Only the feature branch is published. The lead owns the merge and deployment.
