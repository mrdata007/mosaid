# Ledger L2 — migrations 0319–0329

The release branch is `codex/procurement-intelligence-phase2`. PR #9 integrates the accepted 0318 on main, the sales evidence reviewed at `d58a7732` and the RAS filing reviewed at `e624aa56`. [PR #9](https://github.com/mrdata007/mosaid/pull/9)

| Area | Behavior to verify |
|---|---|
| 0324 sales | Article 91, 92 or 94 on an issued line determines its ledger treatment. A documented out-of-scope sale carries its own evidence and UBL category O. Linked credits retain the original basis. Where a filed historical split cannot be proved, the company keeps its filed classification and can continue filing with an accountant warning. |
| 0325–0326 filing | The 0318 deduction checkpoint and the original-account RAS settlement are saved in the filing transaction. A preview upgrade recovers missing checkpoints, including the first recognition period of earlier allocations. Signed declarations and prior journal entries retain their original values. |
| 0327–0329 settlement | The ledger switch controls the Article 193 refusal and backdated settlement checks. Active books assess supplier cash payments and expenses against one daily and monthly limit. Confirmation, allocation, cancellation and filing use signed integer centimes. |
| ARF and classification | Company and supplier certificates are evaluated on the payment date. Renewals retain the previous issue date. A correction or a clear retracts the displaced date for future assessments. Changing a draft document's classification requires its usual permission and refreshes its approval. Company and partner settings retain their PIN. |
| Migration | New classification columns use constant defaults and checked text. PostgreSQL 16 can add them to populated companies, customers, suppliers, sales and purchase invoices without replacing a heap. Published preview hashes have explicit upgrade paths, and the standard CI workflow matches main. |

### Follow-up migration 0330 — certificate change reasons

Company and supplier certificate edits require an explicit renewal or correction when replacing, clearing or re-entering a previously recorded date. Initial entry and unchanged dates can omit the reason. Renewal retains the displaced certificate for assessments on dates it covers. Correction retracts the displaced date. The audit log records who made the choice and the old and new dates, including a re-entry where the old date is blank.

The current certificate and explicitly documented renewals can support a new assessment on the payment date. Historical edits with no recorded reason cannot establish a renewal. Existing signed settlement evidence and filings retain their original values. The accountant's register records the remaining verification for rollout.

### Populated database upgrades

PostgreSQL 16.16 upgraded three disposable databases from the actual migrations at `409b6292` (main), `253aa1b4` (previous PR #9) and `1a607089` (former L2). Previously applied migrations kept their installation timestamps. The five populated classification tables kept their heap IDs. The second migration run applied zero files in every database.

The two preview databases retained the complete signed return records and replayed the same declaration IDs. The former L2 database also kept its three historical VAT carry rows and two accountant-review rows. The three RAS checkpoint upgrade scenarios passed on PGlite and PostgreSQL 16.

A partial migration set containing 0324 also needs the 0542 UBL reader and the 0543 issued evidence. The runner accepts prerequisites already installed or supplied in the same set. The 0325 preview fixture exercises that upgrade through its next declaration.

A cash expense or purchase with 600,000 centimes gross and 100,000 of VAT can recognize 16,667 of cash loss before filing. The filing tests cover a missing supplier tax ID, its subsequent correction, cancellation, a changed account mapping and a late journal entry. A legacy duplicate is corrected in an open period by a separate balanced entry. A private receipt prevents a second correction when another idle period is filed.

### Separate reproduction on main

At `409b6292`, a synthetic bank-paid purchase at 10% produced a signed September deduction of 50,000 centimes. Deleting the last VAT rule for the account holding that deduction made an otherwise idle October report −50,000. The signed September return retained its figures. This reproduces using the ordinary purchase and transfer operations on main.

## Earlier review of the first tranche

The following records the original 0317-based review at `6c43a442`. Its 0318 hold and test counts belong to that snapshot.

| Review detail | Value |
|---|---|
| Branch | `codex/ledger-l2` |
| Base | `claude/ledger-vat-fix` at `23bd7f23`, including the two decisions from `codex/ledger-final` |
| Code under review | `6c43a442` |
| Migrations | 0319–0324 |

### What changed

| Migration | Operation and accounting result |
|---|---|
| 0319 | CAI-01 keeps each count discrepancy in 3497 or 4497. A supporting manual journal entry can reference that individual count. Fiscal year close transfers the unexplained remainder to 6589 for a shortage or 7589 for a surplus before determining the year's result. Reopening reverses it. 6589 carries the IS non-deductible flag. |
| 0319 | The chart seeds 6589, 7589 and provisional 34553. A company can explicitly select 34553 for Article 117 RAS. Existing RAS rules, issued entries and custom 34553 accounts retain their identity and history. The ledger plan's `[Verify]` register records the names and uses requiring accountant confirmation. |
| 0320 | On the supplier credit form, the operator selects return or off-invoice discount and links the original bill and lines where required. The Checker sees the treatment and a change requires fresh approval. Ordinary bill responses keep their fields. Older credit approvals show a requested reason only when the snapshot captured it. ACH-03 credits 6119 for 611x, 6129 for 612x and 6149 for 613x/614x. ACH-04 credits the original 23xx asset. Commercial discounts leave stock quantity and CMUP unchanged. |
| 0321 | With the ledger active, confirming an expense requires an explicit category-to-CGNC mapping. Before activation, normal expense confirmation stays available. Dry-run, activation and resume validate the expenses entering the books. An accountant can prepare the category mapping through `ledger.rule_save`. For a previously confirmed expense that has no category, a per-expense mapping supplies an accounting destination without editing the source and freezes after posting. |
| 0322 | The supplier fiche records the tax regularity certificate's issue date and alerts when it is missing or expired. The expiry day is six calendar months after issue, using the Casablanca business date and the last valid day of the target month. |
| 0323 | Voluntary destruction requires the authority's PV number, date and uploaded scan. It posts a single terminal withdrawal at CMUP and retains the evidence with company and stock-location access controls. PV uploads use the standard five-argument file registration function with a stock posting permission check. The existing damaged-stock transfer remains reversible. |
| 0324 | Phase 1 migration 0543 requires Article 91, 92 or 94 and a reference on every exempt sale. L2 0324 reads the issued evidence into its accounting classification. The Checker sees changes to the legal text before posting. A linked credit takes the original basis. The statutory check also applies with the ledger off. Activation and resume identify incomplete sales entering the books. Authorized accountants can record documentary proof against an already issued line without altering its text or folio. |
| Web | The décompte and payment screens distinguish retention of guarantee in 3423 from VAT withheld against a certificate under Article 117, in French and Arabic. |

### Verification and release decisions

- Astra reviewed the eight changes through `6c43a442`. All L2 checks passed. The six timezone assertions below also fail on the base `23bd7f23` and constitute the agreed test exception.
- An upgrade of a populated 0317 fixture preserved its posted sources, journal entries and stored declaration. All 23 existing `_ledger_vat_*` definitions had identical hashes. On a second fixture, a missing expense mapping and missing sales proof each rolled back activation. Adding the correct evidence let the same books start successfully on both PGlite and PostgreSQL 16.
- On an explicitly out-of-scope 0% sale, activation identifies the invoice and line. A truly out-of-scope sale needs a decision from the lead and accountant before it can enter these books. An accountant who establishes that the original classification was mistaken can record a documented correction. The old classification and attribution remain in the audit history.
- The separate 0318 review at code `4df08c0a` is **STOP**. Its original late-allocation reproduction passes. An unchanged month can still gain or lose deductible VAT, and upgrading previously filed periods can block the next declaration. [0318 review](https://github.com/mrdata007/mosaid/blob/74e34feb/docs/reviews/ledger-review-codex.md#0318-re-review--stop-at-4df08c0a).
- The non-deductible VAT categories, payment modes 1–7 for the relevé and XML, post-declaration lock, monthly CA/TVA reconciliation, and 7,200 DH cash case await a 0318 SHIP. The dedicated XML export also needs the official XSD or a real exported sample specified in the lead's notes.

### Package results

| Suite | Passed | Failed | Skipped |
|---|---:|---:|---:|
| Contract | 228 | 0 | 0 |
| DB, PGlite | 2,501 | 0 | 46 |
| DB, PostgreSQL 16.16 | 2,546 | 0 | 1 |
| API, PGlite | 1,910 | 2 timezone fixtures | 11 |
| API, PostgreSQL 16.16 | 1,919 | 2 timezone fixtures | 2 |
| Web | 1,982 | 4 timezone fixtures | 1 |
| Web with the upstream portable dates in a disposable checkout | 1,986 | 0 | 1 |

The contract, DB, API and web TypeScript checks passed. Web lint passed. The Checker suite passed all 50 cases, including pending and historical reviews in French and Arabic. The upload, stock and registry checks passed 33/33 in the API and 7/7 in the DB on both engines.

### Reproducing the checks

- In each package, run its standard test script. Run DB and API once with `TEST_DATABASE_URL` unset and again against a disposable PostgreSQL 16 database. The web and contract suites are engine-independent.
- Cash and evidence coverage is in `db/test/ledger-cash-differences.test.ts`, `db/test/cgnc-chart.test.ts` and `db/test/stock-destruction-pv.test.ts`. Supplier and sales coverage is in `db/test/partners.test.ts`, `db/test/ledger-purchases.test.ts`, `db/test/ledger-sales.test.ts` and `db/test/ledger-activation.test.ts`. API tests exercise real posting, uploads, permissions, duplicate requests, the Checker and the ledger switch.
- The local runtime's timezone dataset is `2026e`. Four web assertions and two API assertions assume a different Casablanca offset for hard-coded 2026 instants. Each failed on the untouched `23bd7f23` base. An isolated checkout with only the six upstream fixture changes passed the affected tests. The two complete API files passed 24/24 on each engine. [Upstream portable fixtures](https://github.com/mrdata007/mosaid/commit/81c6d549)


### Marchés integration

Migration 0325 changes the prospective Article 117 default to provisional 34553 [Verify]. An explicit company rule wins, including one that keeps 34581. The upgrade preserves a company's unrelated account already occupying 34553. Historical postings keep their original account IDs. A cancellation reverses the original debit and customer credit. The VAT return freezes each receivable account's share of settlement and reconciles their total to the fiscal figure.

The chart, rule, treasury and VAT suites passed 141 tests on both PostgreSQL 16 and PGlite. Applying the Marchés and ledger migrations in either order also preserved an explicit 34581 override. The Marchés branch owns 0280–0281.

The L2 branch carries the exact 0543 file assigned by Astra on PR #7 so either branch can install first. Existing test databases from the original 0324 preview upgrade transactionally by original checksum. Unknown changes to applied migrations still fail the checksum check.
