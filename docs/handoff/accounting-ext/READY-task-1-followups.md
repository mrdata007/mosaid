# READY for integrator review · sage-task-1 follow-ups

```
Branch: codex/sage-x0-followups
Commit: 140b2235 (reviewed integration tree)
Based on main: 5a429eb5697803012868f3c7f04c52740aff7b1b
Migrations: 0263_mask_employee_audit_and_guard_bank_history
```

Astra 6.2 approved both implementation steps and the whole diff against the updated main. The required green-suite merge gate is blocked. The protected API health assertion pins migration `0262_bank_accounts`. The integrator owns its update for the new migration.

## Changes

- Migration 0263 attaches the existing masking trigger to employees and masks CIN, hourly cost, and day rate in both sides of new audit snapshots. Actor, device, timestamp, row identity and ordinary field history are still recorded. Historical snapshots remain immutable.
- The bank-account audit rule requires both `audit.view` and `cash.manage` in the caller’s company. The sensitive-table coverage check now includes bank accounts without an exemption.
- The shared batch executor refuses all four bank writes with HTTP 409 and code `bank_write_online_only` before per-operation validation, key preparation or writes. The real import-check route exercises the refusal with a test-only import target. Direct bank operations and batch reads were also tested.

## Verification

- PostgreSQL 16 focused DB run passed 71/71 across the audit, chatter, permissions and bank suites. The focused API runs passed 5/5 for the SQL changes and 18/18 for the batch changes. The PGlite bank API run passed 4/4.
- PostgreSQL 16 upgrade from 0262 verified that a genuine pre-upgrade employee audit row has exactly the same saved snapshot afterward, a post-upgrade update is masked, and a repeated migration run applies zero migrations.
- Web typecheck and lint passed. Web had 1920 passes and four Casablanca date failures, all four reproduced in a focused main rerun. The later main merge changed API and handoff files only.
- PostgreSQL 16's 10,000-document DB benchmark passed in isolated reruns on both main and the branch.

## Full suites

Contract, DB and API suites were rerun after merging main at `5a429eb5`. Database and API tests used PostgreSQL 16.16. All package typechecks passed.

| Suite | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Contract | 228 | 0 | 0 |
| DB | 2016 | 12 | 0 |
| API | 1709 | 21 | 2 |
| Web | 1920 | 4 | 0 |

All 12 DB failures and 18 of the API failures reproduced on main. The two API setup cases that failed around rep operations in the full run passed 2/2 when rerun in isolation on the branch. The protected health assertion expected 0262 and received 0263.

## Open points

- The employee masks apply at the time a new audit row is written. An authorized reader can still see historical values already present in older audit snapshots. An update to a private employee field stays visible as an audit event, but chatter has no old/new private value to display for that update.
- Production imports have no bank target. The repository has no separate offline replay endpoint. A delayed request to the ordinary single-operation endpoint follows that endpoint’s normal authentication, PIN and key requirements.
