# Sage Task 3 · B1

Base is main at a6d20d7b. The lead reviews independently before merge.

| Step | Implementation | Verification |
| --- | --- | --- |
| 1 | Parse French CSV and Excel columns through the 0195 reader in api/src/bank. Generate ten invented fixtures for five layouts. | Compare dates, signed centimes and running balances in both formats. Reject ambiguous or foreign-currency inputs. |
| 2 | Migration 0268 adds tenant-scoped statements, lines, read and import permissions, private reads and audit rules. | Check sums independently in SQL. Exercise wrong-company IDs, rejected permissions, immutable snapshots, duplicate lines and content-bound replay. |
| 3 | Migration 0269 stores matching facts and finds exact outstanding payment, completed slip, bank expense and cash movement candidates. | Show both exact alternatives, exclude a near match, and prove that suggestion reads write nothing. |
| 4 | Migration 0270 confirms explicit selections under a fresh API PIN. Existing payment functions own all cheque and LCN transitions. | Test multi-payment deposits, partial transfers, replay on separate PostgreSQL 16 connections, sign, dates, atomic rollback, bounce and undo. Escalate unclear instrument reversal policy. |
| 5 | Register typed API operations and the Comptabilité reconciliation page. Wire statement upload only under the approved retention and visibility rules. | Test normal HTTP operations, file parsing, authorization before file preview, and UI selection without confirmation. |
| 6 | Merge latest main into the feature branch, run every required suite and review all changed files. | Record the verified commit, results, open decisions and merge gate in the handoff. |
