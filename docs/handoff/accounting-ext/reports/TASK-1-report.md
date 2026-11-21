# BLOCKED sage-task-1 Foundations X0

```
Branch: codex/sage-x0
Commit: 24be6aa8faf0bb7def6a68e9f96e42d737b9e090 (reviewed implementation)
Based on main: 2dae55952761230275ca1692b16d847925529954
Migrations: 0260_legal_parameters, 0261_audit_read_rules, 0262_bank_accounts
```

Astra 6.2 approved the whole implementation diff after reviewing each step and the wrapped-key test-fixture fix. The integration gate remains open because the protected health test expects `0226_voice_chat_finish` and the brief requires green full suites.

## Done

- `0260_legal_parameters.sql` and `api/src/cli/set-legal-parameter.ts` add immutable, dated legal parameters, two lookup functions, and the admin CLI. The table starts empty. The new error codes are available in the contract, API mapping and French catalog.
- `0261_audit_read_rules.sql` adds a secondary permission to listed audit history and the reusable masking trigger. DB and HTTP tests exercise tenant isolation, allowed and denied roles, old history, masked CIN and wages, and retained metadata. The coverage test detects a removed rule inside a rolled-back transaction.
- `0262_bank_accounts.sql`, `contract/src/ops/bank-accounts.ts` and `api/src/registry/bank-accounts.ts` add company bank accounts and five operations. Listing exposes the final four RIB digits. Mutations require `cash.manage` and a recent PIN. The API seals the RIB with the existing company key, and the bank audit trigger records an explicit projection.
- Scope outside the detailed file list was limited to the user-authorized wiring in `api/src/server.ts`, `api/src/executor.ts` and `api/src/op-registry.ts`, the requested API tests and this handoff. All protected files and earlier migrations match main.

## Tested

- PostgreSQL 16.16 accepted the migrations on fresh test databases and as an upgrade from the 160 migrations through `0226_voice_chat_finish`. The upgrade applied 0260–0262 in order and a replay applied zero. A real CLI invocation on the local test database inserted a fake figure and rejected an overlapping one.
- Legal focused suites passed 13/13 on PGlite and 13/13 on PG16. Files include `db/test/legal-parameters.test.ts` and `db/test/legal-parameter-cli.test.ts`.
- Audit focused suites passed 33 DB and 2 API tests on PGlite. The PG16 rerun passed 24 targeted DB and 2 API tests. The new files are `db/test/audit-privacy.test.ts`, `db/test/fixtures/audit-privacy.ts` and `api/test/audit-privacy.test.ts`.
- `db/test/bank-accounts.test.ts` passed 4/4 on PG16, including a two-connection default switch and replay. `api/test/bank-accounts.test.ts` passed 3/3 on each engine. The corrected `setup-ops` fake key passed the three affected role cases on PGlite.
- Full branch suites ran after fetching and merging `origin/main`, which was already an ancestor. The commands were `tsc --noEmit -p .` and `vitest run --maxWorkers=4` in each package. DB and API used local PostgreSQL 16.16 with disposable test databases.
- On the branch, contract passed 228/228. DB had 1992 passed and 11 failed. All 11 DB failures also occurred on main. The affected suites cover connector and intake grants and tender notice details, lots and refresh.
- The full API run had 1663 passed, 21 failed and 2 skipped. Twenty failures also occurred on main. The sole branch-specific failure was `GET /healthz` in the protected health suite. The endpoint reported `0262_bank_accounts` and the assertion still expected `0226_voice_chat_finish`.
- Web had 1919 passed and 4 failed. The same four Casablanca date assertions failed in a focused rerun on main. Web lint and all four package typechecks passed.
- Main baseline at `2dae5595` with PG16 had contract 228/228, DB 1974 passed and 13 failed, and API 1659 passed, 20 failed and 2 skipped. The DB run-close timeout and document-open performance selection passed when rerun in isolation. The API setup role-rep and read-only probes passed 2/2 in isolated reruns on main and on the branch.

## Risk

The new audit policy applies to existing snapshots at read time. An audit reader who lacks the additional tender permission loses access to tender price-line history. Bank operations depend on the existing company file key being available under the configured master key.

## Decisions and open points

### Legal parameter verification

The spec calls for unsigned production rows to stay unverified until the accountant signs. The task also requires immutable rows and rejects overlapping dates for the same code. Together those rules leave no way to verify an unsigned row for its original validity dates.

1. Hold unsigned production figures in the reviewed input file and insert them after signature.
2. Store signatures as separate immutable attestations that reference the original parameter row.
3. Allow a narrowly authorized one-time update of verification fields.

Ali approved option 1 for X0. Stage unsigned production figures in the reviewed input file. Import them after signature. The strict read still rejects an unsigned row. An open-ended row also precludes a later row for the same code under the overlap rule. Confirm the validity end before importing a figure expected to change. A future supersession workflow would need its own design.

### Bank account encryption

The existing 0064 key lookup requires `drive.upload`. Bank account management requires `cash.manage`. The crypto primitives can reuse the company data key, but the current key lookup couples access to Drive. The brief requires a decision when the helper cannot be reused as-is.

1. Authorize a bank-scoped internal key lookup guarded by `cash.manage`, using the existing 0064 company key and encryption primitives.
2. Require `drive.upload` in addition to `cash.manage`, changing who can manage bank accounts.
3. Defer bank-account operations until key access can be shared across domains.

Ali approved option 1 and the narrow server and executor wiring outside the task brief’s allowlist. Astra selected `cash.manage` for listing sanitized bank accounts and for writes. The new table uses a dedicated safe-field audit projection. The reusable trigger remains unattached, as the task specifies.

### Audit role coverage and API scope

`audit.view` requires `costs.view`, which requires `wages.view` and transitively `employees.view`. A valid role with `audit.view` and without wage or employee access cannot be created today. The API also has no production operation that reads `public.audit_log` and the task limits new production operations to bank accounts.

1. Preserve the existing permission graph and test table-specific denial with a valid role missing an independent permission. Exercise the SQL policy through the API executor with a test-only registry operation.
2. Approve a change to the permission graph and a production audit endpoint, and define which roles may see each sensitive field.

Astra selected option 1 for X0. The HTTP audit probe uses a valid custom role and the normal application executor. A separate production `chatter.thread` regression verifies the wage permission and the absence of CIN. Stock history keeps its existing company-level scope. The table rule cannot express the per-site location filter that applies to live stock reads.

## Left for integration

- Update the health migration pin to the highest migration present at integration and run the full suites again. The integrator also owns the migration and client-event inventory in `db/README.md`, the task status, and any decision records.
- Leave the reusable masking trigger unattached until a later task calls for it. B1 owns the bank read rule when `bank.view` exists. The X0 meta-test exemption applies only to the safe bank audit projection.

**Done · Tested · Failed · Left · Your call.**
