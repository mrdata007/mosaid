# General ledger integration review — STOP

**Hold the merge and live activation.** On PostgreSQL 16, four ordinary workflows independently produced two incorrect historical VAT figures, an incorrectly classified sales return, and disclosure of a VAT declaration to a colleague without ledger access. A balanced trial balance would detect neither accounting error.

Reviewed Gemini's `ae5e4baf047816fa5e6a6120d9b8664370d0bbcf` against `origin/main` at `3a1f1eef526079dd3f8ad7e7f87055927fc004e7`. All line references below refer to the integrated tree. The review used CLAUDE.md, revision 6 of the ledger plan, READY-ledger.md and the unsigned accountant responses dated 2026-11-20. All execution used invented data in a disposable local database. [Gemini source](https://github.com/mrdata007/mosaid/tree/ae5e4baf047816fa5e6a6120d9b8664370d0bbcf)

## Ranked findings

1. **Blocker · instalments can declare more VAT than the whole invoice.** An invoice for 25 centimes HT plus 5 VAT was settled by nine transfers of 3 centimes in January and one of 3 in February. The sales VAT rows from `app.ledger_vat_return` were **+9 in January and −4 in February**. There was no February return or credit note. The sum eventually reaches 5, but January can already have been filed. The calculation accumulates individually rounded shares and corrects them on final settlement. Allocate each rate's cumulative entitlement from exact amounts, emit the difference from the previous entitlement, and bound it by the invoiced VAT. Test small instalments across two declarations, multiple rates, both directions and reversals. D7's per-allocation rounding also needs this qualification. See `db/migrations/0311_ledger_vat.sql:492`, `:527`, `:556` and the analogous purchase calculation at `:737`.

2. **Blocker · a return can reverse the wrong revenue account.** A posted service invoice credited 10,000 centimes to 7124. After an authorized rule change for free-text sales to 7111, a full return against that invoice line debited **7111** for 10,000. The original 7124 credit remained. Both entries balance, but sales by activity are wrong. Return postings resolve today's rules and item nature again. Use the original posting dimensions for linked returns, including partial quantities and VAT. Keep the plan's separate treatment of commercial discounts. Exercise mapping changes between source and return on both sides of the ledger. Sales reproduced on PG16 at `db/migrations/0303_ledger_post_sales.sql:109`, `:123`, `:137`. The supplier builder also resolves rules at posting time at `db/migrations/0304_ledger_post_purchases.sql:403`.

3. **Blocker · audit history discloses restricted ledger data.** After an owner declared VAT, a same-company custom role with `audit.view` and its prerequisites had `ledger.view = false`, saw **0** rows directly in `vat_returns`, and could read **1** corresponding audit snapshot, including its deductions field. The direct table policy works. The audit trigger copies the declaration and the existing audit policy hides only registered tables. Register the necessary ledger read rules, review every newly audited ledger table (including withholding certificates), and test allowed and denied roles through SQL and the audit API. See `db/migrations/0311_ledger_vat.sql:115`, `:140`, `:143`; `db/migrations/0261_audit_read_rules.sql:35`; `db/migrations/0305_ledger_post_treasury.sql:79`. This reproduction was within one tenant.

4. **Blocker · a later cancellation changes the VAT deduction for an earlier month.** On 4 March a supplier had a 480,000-centime cash expense followed by a separate 240,000-centime cash bill payment (40,000 VAT). The March report allowed **3,333 centimes** on the bill under the configured 500,000 daily ceiling. Cancelling the first expense months later changed the March figure to **40,000**. No March payment or rate changed. The cash-ceiling helper filters on the expense's *current* status; the same query filters payments on current cancellation status. Reconstruct the supplier's spend as of the relevant date and recognize later adjustments in their proper period. Test an open historical report and the following period after a frozen declaration. The reproduction used the report before declaration. See `db/migrations/0311_ledger_vat.sql:361`, `:368`, `:742`.

5. **High · the API can execute an activation that D6 reserves for the CLI.** Revision 6, line 250, requires the CLI when the measured workload exceeds 10 seconds. Both HTTP registry entries invoke the activation functions. The executor converts a database cancellation into `ledger_cli_required` after a 15-second timeout. For example, a workload measured at 12 seconds can still commit over HTTP. A lock wait can produce the same cancellation on a small dossier. Fast owner activation is covered, as is the simulated timeout; neither proves refusal *before* work for a dossier classified as CLI-only. Enforce the classification on the server and exercise both HTTP operations with a classified dossier. The CLI itself sets the company/user context, assumes the application role, checks the plan and records a successful activation in staff audit. See `api/src/registry/ledger.ts:328`, `api/src/executor.ts:61` and `:214`, `api/test/ledger-ops.test.ts:431`, `api/src/cli/ledger-activate.ts:63`. I scaled the committed timing fixture to 20,000 invented invoices and 30,000 stock movements. A successful PostgreSQL 16 dry run took **67.206 seconds** inside the activation call (23,650 replayed events and two carry-in entries). The full DB suite was running on the same machine, so this is a workload observation, not a production capacity estimate. See `db/test/ledger-activation.test.ts:952`.

6. **High · key report reconciliations and the accountant's web workflow remain unfinished.** An accountant opening the ledger menu cannot complete the chart, journal and report workflow from the replica-only actions. Three integrated report assertions are still TODO, including reconciliation of 3421 to receivables and the CPC result to the actual 1191/1199 year-close posting. A wrong report can therefore pass the focused suite even when postings balance. Complete those checks against the same replayed dossier and exercise the accountant's screens before selling the workflow. See `web/src/apps/registry.ts:279`, `:287`, `:320`, `:479`; `db/test/ledger-reports.test.ts:478`; revision 6, line 957.

7. **Medium · reports cannot represent the entire range of valid postings at the API boundary.** SQL stores integer centimes and uses exact numeric intermediates for ratios. However, PostgreSQL JSON numbers become JavaScript numbers and the contract requires a safe integer. For example, 91 valid postings of 100,000,000,000,000 centimes on the same debit account and matching credit account yield a 9,100,000,000,000,000-centime balance. PostgreSQL can represent it, but the API output validator rejects a balance of that magnitude with `output_mismatch`. Use an exact wire representation for aggregates or enforce and document an end-to-end supported bound. See `contract/src/ops/ledger.ts:26` and `:384`, `api/src/registry/ledger.ts:117`, `api/src/executor.ts:190`. I posted all 91 entries on PG16. SQL returned the exact debit balance as 9100000000000000; the actual registry mapping failed its output schema.

## Posting, locking and access review

| Path | Observed behavior and limits |
|---|---|
| Journal invariant | The posting engine totals debit and credit in integer centimes, rejects a difference, and protects the header/lines relationship. The line trigger and deferred header check also cover direct database writes. Company-qualified keys prevent linking another company's account. See `db/migrations/0300_ledger_core.sql:279`, `:299`, `:562` and `db/test/ledger-core.test.ts:375`. |
| Sales and purchases | Sales debit 3421 TTC, credit revenue by nature (7111/7121/7124), and group stored VAT by rate into 4455. Holdbacks have separate legs. Purchases credit 4411 and debit the mapped purchase/asset and deductible VAT (34551/34552); non-deductible VAT stays in cost. The posters consume posted/confirmed facts. They do not reprice the source invoice or change its status. A draft cancelled before posting has no entry; a posted sale is corrected by credit note (see `db/migrations/0029_invoices.sql:615`). The return defect above survives these checks. See `0303_ledger_post_sales.sql:121` and `:193`; `0304_ledger_post_purchases.sql:401` and `:452` in `db/migrations/`. |
| Treasury and instruments | The history-based builder uses the payment's direction, method and old/new state. Incoming cheques pass through 51111/51112 and LCN through 3425/51132 to 5141. Outgoing instruments use 51419/4415 as applicable. Bounce/cancellation moves balances back according to status. These ledger writes consume payment transitions and do not clear the instrument themselves. See `db/migrations/0305_ledger_post_treasury.sql:91` and `:167`. |
| Expenses and stock | A confirmed expense credits the cash/bank counterpart; cancellation of an in-ledger expense swaps its stored lines. A pre-activation carried-in expense is reconstructed, so it has no original entry to mirror. Stock uses 31xx against the relevant variation account (e.g. 3111/6114 for merchandise), monthly or per movement. The movement reversal reuses the original variation leg and uses the current stock account if an item was reclassified. See `db/migrations/0307_ledger_activation.sql:304`, `:330`; `db/migrations/0306_ledger_post_stock.sql:72`, `:218`; `db/migrations/0308_ledger_periods.sql:142`. |
| Period locks and PIN | Ordinary posting checks the fiscal month under a database lock. Late-slide sources preserve the document date and book in an open month. System closing and carry-forward have explicit exceptions. Manual OD/BQ/AN entry uses SQL permission and event replay protection; manual entry and reversal require a recent PIN at the API boundary. Closing uses `periods.close`; reopening/activation also requires owner authority. See `db/migrations/0308_ledger_periods.sql:97`, `:677`; `db/migrations/0309_ledger_manual.sql:108`, `:120`; `contract/src/ops/ledger.ts:395`, `:405`, `:413`, `:416`. |
| Direct reads and role delta | Regular ledger and report reads require `ledger.view` in SQL/API and scope to the session company. The catalogue grows **75 → 79**. The four additions are `ledger.view`, `ledger.post_manual`, `ledger.setup` and `periods.close`. Owners acquire the new permissions. New finance roles also gain the **existing** `stock_value.view` plus the first three ledger permissions. Migration 0300 inserts template grants; existing non-owner company roles receive no backfill. The finance-template widening is explicit in D8. Admin cost exclusions and shop/connector restrictions persist. The SQL role test titled “finance role has the 3” only asserts the admin result (`db/test/ledger-core.test.ts:408`); assert the actual finance grants on new and pre-migration companies. The audit snapshot is a separate access path. See `db/src/permissions.ts:146`, `:192`, `:293`; `db/migrations/0300_ledger_core.sql:43`; `api/src/registry/ledger.ts:77`. |

## Integration with current main

I merged the fetched main into a detached ledger checkout. The final unpublished local merge was `06df853218c74f2ee6d04340801f9fc458cb5892`. Its diff against main adds 14 migrations, 0300–0313, and edits no existing migration. Current main contains the 0214–0263 work and **0500_rep_scope_once.sql**. No 0400–0409 migration is present on that ref.

I checked all 11 executable `CREATE OR REPLACE FUNCTION` statements, covering ten distinct names, against definitions on that main commit. All replace functions introduced in this ledger series. None overwrites a definition already shipped on the checked main. I also tested the upgrade order separately on PG16: first migrate to main including 0500, then migrate that database to the integrated tree. Exactly 0300–0313 applied. All five functions replaced by 0500 retained identical PostgreSQL definitions after the upgrade (the rep customer scope, customer/quote/order reads and price-list check).

| Replacing migration | Previous ledger definition |
|---|---|
| 0302 | `save_ledger_account` (0301) |
| 0304 | `set_ledger_document_option_once` (0303) |
| 0307 | `_ledger_lines_expense` (0304) |
| 0308 | `_ledger_checks_stock` (0306). This migration also drops the ledger series' own earlier stock-month overload. |
| 0311 | `save_ledger_settings` (0302), `cancel_vat_withholding_once` (0305), `_ledger_period_declared` (0308), `set_ledger_document_option_once` (0304) |
| 0313 | `ledger_checks` (0300), `_ledger_checks_sales` (0303), `_ledger_checks_purchases` (0304) |

## The 15 accountant decisions

“Working default” means suitable for internal bookkeeping or an accountant-reviewed draft under the stated conditions. The research responses are unsigned. The gate in each row identifies the claim or workflow that needs written acceptance.

| # | Decision | Review judgment |
|---:|---|---|
| 1 | Technical opening account 8900/8901 | **Working default.** Keep 8900 separately identified, outside statutory result lines, and require a zero balance at close. Its official presentation belongs in the chart sign-off. |
| 2 | Numbered à-nouveaux and closing/opening pair | **Annual-books gate.** Obtain acceptance of the numbered AN, partner detail, dates and export presentation before promising an auditable statutory year close. |
| 3 | Cash count differences | **Working default.** Park differences in 3497/4497 pending investigation. The accountant must approve the final classification before clearing them. |
| 4 | Cash VAT ceiling | **Filing gate for affected purchases.** Excess-only and whole-payment disallowance produce different deductible VAT. Validate the thresholds, effective dates and mode for the dossier. |
| 5 | Gifts and excluded categories | **VAT/IS gate.** The 100 MAD threshold's tax scope and the non-deductible category list need separate confirmation before automatically preparing either tax result. |
| 6 | Withholding on works and public/private services | **Affected-contract gate.** Recording an evidenced certificate amount and date is reasonable. A décompte label alone cannot establish the applicable tax regime or rate. |
| 7 | Withholding as payer | **Pilot eligibility gate.** Establish whether the pilot owes supplier withholding. If it does, the missing payer workflow precludes claiming full coverage. |
| 8 | Simpl-TVA XML and payment codes | **Native submission gate.** A CSV for accountant review is a safe intermediate export. Obtain the official schema and code table, then validate an accepted submission before advertising DGI compatibility. |
| 9 | Advances, 34582 and month-end 4421 | **VAT and month-close gate for advances.** Confirm the receipt rate, reversal on allocation and month-end-only reclassification against worked examples, including different rates. |
| 10 | Monthly CMUP stock variation | **Working default.** A dossier can adopt a documented monthly method and reconcile inventory at close. Have its accountant approve that method before issuing statutory figures. |
| 11 | Expense payment date and cheque/LCN deduction | **Working default with evidence of payment.** Use actual payment/bank debit and leave the deposit tolerance disabled. Obtain written approval before using the result in a filed VAT return. |
| 12 | Penalties, guarantee release and destruction PV | **Affected-contract or scrap gate.** Confirm the penalty tax point, VAT on retained amounts and documentary requirements for destruction. Retain evidence pending that decision. |
| 13 | Supplier rebates outside merchandise/materials | **Affected-report gate.** Rent, transport and fixed-asset rebates can require different treatment. Require an accountant-selected account before reporting the transaction. |
| 14 | Unmapped expenses defaulting to 61251 | **Statutory classification gate.** A warning still leaves an unclassified rent or transport bill reported as water/electricity. Resolve outstanding mappings before certifying CPC or tax figures. |
| 15 | Signed full chart and D4 posting map | **General release gate for selling accounting or activating a live pilot.** Obtain explicit written sign-off on the versioned chart and posting table, then reconcile the pilot opening, movements, VAT and year-end reports. |

## Verification on the local merge

PostgreSQL **16.16** on loopback, fresh databases per suite, invented fixtures. I ran root `npm run typecheck` and the complete Vitest suites from `contract`, `db` and `api` (`vitest run --maxWorkers=3`, with the local PostgreSQL test URL). The full run began on local merge `f67c4e0b` (main `08b07cf0`). During the API suite I merged the latest main again. Only STATUS.md and the production Compose manifest changed; all source, migrations, tests, dependencies and test configuration were byte-identical. I also ran the focused PG16 ledger suites separately on the final merge. The ledger counts below are subsets of the full runs. The separate upgrade, VAT, return, privacy, numeric-range and 50,000-event checks above used the same integrated source.

| Check | Result |
|---|---|
| Typecheck | Passed for db, contract, API, web and knowledge. |
| Full contract | 228 passed across 26 files. |
| Full database | 2,418 passed, 3 TODO across 172 files. |
| Database ledger, chart and expense/cash tests | 384 passed, 3 TODO across 16 files. Includes all 6 tests in the three PG16 concurrency suites. The TODOs are the report reconciliations named in finding 6. |
| Full API | 1,782 passed, 2 failed, 2 skipped across 150 files. Both failures also reproduced on main without the ledger. |
| API ledger operations, errors and expense/cash operations | All 51 passed across 3 files. |

The two API failures compare Casablanca dates. In `api/test/admin-demo-ai.test.ts:210`, the CSV filename used 20 November where the test expected 21 November. In `api/test/voice-chat-prompt.test.ts:9`, the prompt returned Saturday 21 November where the test expected Sunday 22 November. Both failed identically when the two complete files ran on main (20 other tests passed). The two skips belong to saved real-page notice-parser fixtures. Neither failing date check explains the four release blockers above.

## Re-review

**Verdict — STOP.** The original single-rate instalment, single-line return and 91-posting trial-balance examples now pass. Related, valid inputs still produce a negative VAT line on a positive receipt, post a sales return to collected VAT instead of revenue, and omit recoverable VAT from a purchase return. Those entries balance. A trial balance alone cannot detect the misclassification. **Three findings are fixed (3, 4, 5); four remain open (1, 2, 6, 7).**

Reviewed Gemini commit `6c5d602db76fcd1bbfda866ecde11c7f2b51e495` on a detached local checkout. Merging the fetched main `aab6d5516a9476baca5d0e14e88ee11404dc7ae0` reported “Already up to date”. I used invented data on PostgreSQL 16.16, the original review probes, the application HTTP server, and Gemini's regression tests. Amounts below are integer centimes. [Reviewed source](https://github.com/mrdata007/mosaid/tree/6c5d602db76fcd1bbfda866ecde11c7f2b51e495)

1. **NOT FIXED — VAT by rate.** The original 25 HT + 5 VAT invoice, settled with nine payments of 3 in January and one of 3 in February, now reports **5 and 0**. On a three-rate invoice, the aggregate also stays correct, but the declared amount at one rate goes backwards. I invoiced HT/VAT of 43/3 at 7%, 10/1 at 10%, and 15/3 at 20%. I received 32, 11 and 32 in successive months and declared each month. In rate order 7%, 10%, 20%, the monthly VAT rows were **(1, 1, 1), (1, −1, 1), (1, 1, 1)**. February had only a positive receipt. Reapplying largest-remainder splitting to each cumulative total can take a previously declared centime away from one rate. Track cumulative entitlement per rate so positive settlements cannot reverse previously declared VAT at that rate. See `db/migrations/0314_ledger_review_fixes.sql:606` and `db/migrations/0311_ledger_vat.sql:179`.

2. **NOT FIXED — returns on both sales and purchases.** A one-line sales invoice credited 7124 for 10,000; after changing the rule to 7111, its return correctly debited 7124 for 10,000. The one-line supplier regression likewise preserves the original expense account after the rule changes. Multi-line returns still fail because posting combines lines with identical account and tags, while 0314 assumes one ledger position per source line. See `db/migrations/0300_ledger_core.sql:534`.

   - **Sales:** Two service lines of 3,000 and 10,000 HT posted as one 13,000 credit to 7124 and one 2,600 credit to 4455. After the rule change I returned only the second line. The return credited 3421 for 12,000 and **debited 4455 for all 12,000**. The required debits were 10,000 to 7124 and 2,000 to 4455. See `db/migrations/0314_ledger_review_fixes.sql:125` and `:170`.
   - **Purchases:** On an 18,000 TTC bill, the first two source lines posted 13,000 HT to 6126 and a third posted 2,000 HT to 6142; recoverable VAT was 3,000 on 34552. I changed the default rule and returned only the second line, 10,000 HT plus 2,000 VAT. The return **credited 6142 for 12,000**, with zero credit to 6126 or 34552. Preserve the original account, tax treatment and dimensions for each identifiable source line; refuse an ambiguous linked return before posting. See `db/migrations/0314_ledger_review_fixes.sql:278`, `:317` and `:331`.

3. **FIXED — audit disclosure.** Under a same-company role with `audit.view` and without `ledger.view`, my declared January return yielded zero direct rows and zero audit snapshots containing deductions. The HTTP probe returned 200 with an empty list for the restricted auditor; the owner saw the declaration. There is an important coverage distinction: Gemini registers that HTTP operation **only in the test registry**. The shipped tenant chatter API rejects `vat_returns` as a record type (HTTP 400 for both roles). On the separate staff listener, a real signed-in tenant auditor calling `GET /admin/v1/audit` received **401 no_session**. That route reads the staff journal. There is no shipped general tenant VAT-audit listing to exercise with both roles. The SQL rule covers the actual snapshot read. See `db/migrations/0314_ledger_review_fixes.sql:22`, `api/test/ledger-ops.test.ts:552`, `contract/src/ops/chatter.ts:10` and `api/src/admin/auth-routes.ts:155`.

4. **FIXED — date of cash-ceiling adjustments.** In the original example, a 480,000 cash expense preceded a separate 240,000 cash bill payment with 40,000 VAT to the same supplier. The bill's March deduction was **3,333 before and 3,333 after** the later expense cancellation. I also ran the frozen-declaration regression. In its taxable-expense variant the cancellation period shows **−43,333** deductible VAT: −80,000 on the cancelled expense plus 36,667 recovered on the bill. The intervening April delta is zero. See `db/migrations/0314_ledger_review_fixes.sql:399`, `:789`, `:840` and `db/test/ledger-review-fixes.test.ts:388`.

5. **FIXED — CLI classification at both HTTP entry points.** I repeated the 20,000-invoice/30,000-stock-movement fixture from the first review, without setting the manual CLI flag. Using an authorized owner session, both `ledger.activate_check` and `ledger.activate` returned **409 ledger_cli_required**. The dossier still had **0 fiscal years, 0 entries and 0 activations**. The separate explicitly flagged dossier test returned the same two refusals and succeeded through the CLI. See `db/migrations/0314_ledger_review_fixes.sql:864`, `:955` and `api/test/ledger-ops.test.ts:603`.

6. **NOT FIXED — report reconciliations pass; the accountant's screens are still missing.** The integrated replay checks 3421 closing debit = receivables expected = actual = **50,000**, with zero difference. Bilan actif equals passif, and CPC profit is **50,000**. The year-close entry credits 1191 for **50,000**, and the next year's opening carries debit 3421 and credit 1191 of **50,000** each. The three TODOs have executable assertions. The original finding also covered the accountant's chart, journal, lock and report workflow. The registry still hides the replica-only actions in production; this branch supplies no working replacement screens. See `db/test/ledger-reports.test.ts:555`, `:570`, `:588`, `:608` and `web/src/apps/registry.ts:280`.

7. **NOT FIXED — aggregate report reads pass; a valid large journal entry is unreadable.** The exact 91 × 100,000,000,000,000 case now passes: SQL and the report wire value agree on **"9100000000000000"**. The HTTP regressions check the trial balance, running account balance and balance sheet. I then submitted the same 91 debit/credit pairs in one permitted 182-line `ledger.post_manual` request. The write returned **200**, and `ledger.trial_balance` still returned the exact string. Both **`ledger.entries` and `ledger.entry_get` returned 500 internal**. Their aggregate entry totals still pass through JSON numbers and safe-integer validation. Apply the exact wire representation to the entry header and its merged lines, then test list and detail after a successful write at this boundary. See `contract/src/ops/ledger.ts:71`, `:91`, `:113`, `api/src/registry/ledger.ts:88` and `api/src/executor.ts:190`.

### Migration compatibility and verification

I migrated a fresh PG16 database through current main, including 0500, captured all **1,086** existing ordinary functions in schema `app` by signature and definition, then applied the reviewed branch. Exactly 0300–0314 ran; all 1,086 definitions remained identical. The six replacements in 0314 target functions introduced by the ledger migrations. Neither the 0214–0263 definitions nor the five rep functions replaced by 0500 lost a change.

Root typecheck passed. Full suites used `vitest run --maxWorkers=3` per package with the local PostgreSQL test URL. Contract passed **228/228** in 26 files. Database passed **2,427/2,427** in 173 files. The separate focused run passed **39/39** across the correction and report files; the three HTTP regression cases for findings 3, 5 and 7 also passed. These suite counts do not include my independent counterexamples.

The full API suite finished with **1,802 passed, 2 failed and 2 skipped** across 151 files. The demo CSV filename and voice prompt failed their Casablanca-date expectations. I reran both complete files on unmodified main `aab6d551` on the same PG16 instance: the identical two cases failed and the other 20 passed. The full API suite therefore remains red independently of the reproducible ledger defects.

## Re-review 2

**STOP. A positive cash payment can put negative deductible VAT on the frozen declaration and the relevé.** I reviewed catchup `bf7f3b57` against main `777e3f54` in a detached local integration on PostgreSQL 16.16. All amounts below are integer centimes from invented fixtures.

### Findings from the preceding review

| Finding | Result | Evidence |
|---|---|---|
| 1. Mixed-rate VAT on instalments | **NOT FIXED** | Both original 7% / 10% / 20% transfer cases pass. Receipts of 32, 11 and 32 produce monthly totals of 3, 1 and 3 and finish at 3, 1 and 3 per rate. A cash ceiling on a later supplier payment still moves an earlier deduction between rates. See the example below. |
| 2. Multi-line returns | **FIXED for identifiable lines** | After a rule change, returning the second sales line debits 7124 for 10,000 and 4455 for 2,000. The corresponding supplier return credits 6126 for 10,000 and 34552 for 2,000. The regression checks source totals, exact account postings and balanced entries. Catchup still spreads an ambiguous supplier return across its candidate lines. The final-branch decision is reviewed below. |
| 3. VAT audit visibility | **FIXED** | The PG16 audit regression passes for a same-company auditor without ledger access and an owner with access. The tenant audit-list endpoint used by this regression is test-only, as recorded in the prior review. |
| 4. Cash-ceiling date | **FIXED** | The cancellation regression preserves the earlier deduction and applies the adjustment in the cancellation period. The seven-argument cash-ceiling function receives the report date on both bill and expense paths. |
| 5. Activation classification | **FIXED** | Both HTTP operations return 409 on an unflagged dossier with 20,000 posted invoices and 30,000 stock movements. The requests create zero fiscal years, entries and activations. The flagged dossier also returns 409 at both endpoints and succeeds via CLI. |
| 6. Report reconciliation and screens | **FIXED within the lead's accepted scope** | The report assertions cover the trial balance, Bilan/CPC and year close. The lead accepted the accountant screens staying hidden in production. |
| 7. Large journal entry | **FIXED** | The actual HTTP write, list and detail tests return 200 for 91 debit/credit pairs of 100,000,000,000,000. The header and both merged lines agree with SQL at the exact string `"9100000000000000"` per side. |

### Blocking case in the hand-merged VAT calculation

Start monthly books on 1 January 2025. Confirm a supplier bill with two lines. The 10% line has TTC 1,100,011 and VAT 100,001. The 20% line has TTC 600,006 and VAT 100,001. Allocate a transfer of 9 on 3 January, declare January, then pay the remaining 1,700,008 in cash on 3 February. Use the normal daily ceiling of 500,000. I tested both supported modes. In `all` mode the payment itself exceeds the ceiling. In `excess` mode a separate cash payment of 500,000 to the same supplier earlier that day exhausts the ceiling. The February bill payment is fully disallowed in each case.

| Deductible VAT by rate | 10% | 20% |
|---|---:|---:|
| January, declared | 1 | 0 |
| February, expected | 0 | 0 |
| February, actual before and after declaration | −1 | +1 |

Both declarations succeeded. The February relevé reported net/lost VAT of −1/100,001 at 10% and +1/100,000 at 20%. All blocking ledger checks passed and debits equalled credits. A user can therefore freeze incorrect per-rate figures even when the total deductible VAT is correct.

In `db/migrations/0311_ledger_vat.sql`, `l4` computes a cash loss for the payment. At lines 868–882, `l6` independently splits cumulative gross VAT and cumulative loss over the **whole bill’s** weights, then `brow` subtracts the previous splits. The two sequences can allocate their next centime to different rates. Allocate the loss against the current payment’s actual gross VAT per rate, bounded by each rate’s available amount. Require the same per-rate result for the draft, stored return and relevé, including when the daily ceiling is only partly exhausted. This needs a correction beyond Sol’s two authorized changes.

### Catchup and migration checks

The final sales and deductible-row functions, the seven-argument cash-ceiling function with its six-argument wrapper, and the monotone split are defined in 0311. No later definition in 0314 or 0315 replaces them. PostgreSQL reports all five signatures owned by `app_owner` with no `app_user` execute privilege. The reference-loop comparisons and both F1 declaration-gate examples passed. I verified the replay ANALYZE statements, the post-lock treasury recheck, the class-8 opening-balance restriction, and the single cash-register function from 0400. A PG16 upgrade from all 204 migrations on main applied just 0300–0315 and preserved all 1,131 pre-existing ordinary app function definitions.

The focused catchup integration run passed 83 database tests and 43 API tests, including the voice and mail-marchés files corrected on main. Commit 90b43cb3 adds 11 Arabic ledger errors, four permission names and the VAT rate-unknown label. Native wording review remains open and nonblocking.

### Sol’s two lead decisions on the final branch

Reviewed `codex/ledger-final` at `eb79dec6`, cut from `bf7f3b57`, with 0316 as the only new migration. I tested its integration with main `777e3f54` locally. Applying 0316 to the PG16 upgrade database changed precisely two existing functions, the supplier content hash and the supplier posting builder. A pre-existing bill with no explicit line links retains its original hash.

- **Ambiguous supplier returns — FIXED.** A credit for 4,800 TTC against two identical original lines on different accounts is refused. The credit stays proposed and has no journal entry. Selecting the second line produces a debit of 4,800 to 4411 and credits of 4,000 to 6142 and 800 to 34552. A link to a different bill is refused. The link is readable via `bills.get`, editable via `bills.update` and included in Checker approval. The purchase screen provides the original-line selector. Commercial discounts retain their own account. An already-confirmed historic credit with ambiguous lines can still block replay. A legacy multi-line posting without reliable line provenance is refused.
- **Deterministic activation — FIXED.** The test sets the dossier’s CLI-required flag after the dry run, asserts refusal on the ordinary activation path, and runs real activation through the transaction-local CLI setting. The checks still cover replay, stock and balance. Production classification and timeout code are unchanged.
- **Final VAT verdict — STOP.** The final integration reproduced the same frozen −1/+1 and the same relevé in both modes. The release needs a separate VAT correction and a regression for a transfer followed by a fully disallowed cash payment. The accountant export remains gated on SHIP and the lead’s merge.

### F4 — Arabic ledger wording

Compared the 16 additions in catchup commit `90b43cb3` with their French keys and the existing Arabic accounting catalogue, including the trial balance, VAT and closing labels. “Keep” retains the Arabic in the preceding column. Ali’s native reader should check the medium-confidence rows. Wording does not affect the STOP verdict above.

| Key | French | Current Arabic (catchup) | Proposed Arabic | Confidence / reader note |
|---|---|---|---|---|
| `ledgerErrors.period_locked` | Ce mois est verrouillé : choisissez une date dans un mois ouvert. Rien n'a été enregistré. | هذا الشهر مقفل: اختر تاريخًا في شهر مفتوح. لم يتم تسجيل أي شيء. | Keep | High |
| `ledgerErrors.year_closed` | Cet exercice est clôturé : choisissez une date dans un exercice ouvert. Rien n'a été enregistré. | هذه السنة المحاسبية مقفلة: اختر تاريخًا في سنة مفتوحة. لم يتم تسجيل أي شيء. | Keep | Medium — Ali to confirm the local distinction between year close and month lock. |
| `ledgerErrors.unbalanced_entry` | L'écriture n'est pas équilibrée (débit différent du crédit). Rien n'a été enregistré. | القيد غير متوازن (المدين لا يساوي الدائن). لم يتم تسجيل أي شيء. | Keep | High |
| `ledgerErrors.account_not_postable` | Ce compte ne reçoit pas d'écritures (compte de regroupement ou désactivé). Choisissez un compte de détail actif. | هذا الحساب لا يقبل قيودًا (حساب تجميعي أو معطّل). اختر حسابًا تفصيليًا نشطًا. | Keep | High |
| `ledgerErrors.account_in_use` | Ce compte a déjà des écritures, des sous-comptes ou une règle comptable : il ne peut pas être modifié ainsi. | هذا الحساب يحتوي على قيود أو حسابات فرعية أو قاعدة محاسبية: لا يمكن تعديله بهذه الطريقة. | Keep | High |
| `ledgerErrors.ledger_mismatch` | Les contrôles de la comptabilité montrent un écart : corrigez-le avant de verrouiller, de clôturer ou d'activer (l'essai à blanc montre les écarts). Rien n'a été enregistré. | تُظهر ضوابط المحاسبة فرقًا: صحّحه قبل القفل أو الإقفال أو التفعيل (التجربة الجافة تُظهر الفروق). لم يتم تسجيل أي شيء. | تُظهر ضوابط المحاسبة فرقًا: صحّحه قبل القفل أو الإقفال أو التفعيل (تُظهر المحاكاة الفروق). لم يتم تسجيل أي شيء. | High — the literal “dry experiment” means something different. Use the accounting simulation term. |
| `ledgerErrors.ledger_cli_required` | L'activation est trop longue pour cette fenêtre (plus de 15 secondes). Rien n'a été enregistré : demandez-nous de la lancer depuis le serveur (commande ledger-activate). | التفعيل يستغرق وقتًا أطول من هذه النافذة (أكثر من 15 ثانية). لم يتم تسجيل أي شيء: اطلب منا تشغيله من الخادم (الأمر ledger-activate). | Keep | Medium — faithful to French. Both texts say 15 seconds. Migration 0314 also classifies a dry run above 10 seconds. Lead to confirm the explanatory number in both languages. |
| `ledgerErrors.ledger_not_live` | La comptabilité n'est pas activée pour cette société, ou elle est désactivée ou en pause. | المحاسبة غير مفعّلة لهذه الشركة، أو أنها معطّلة أو متوقفة مؤقتًا. | Keep | High |
| `ledgerErrors.rule_missing` | Une règle comptable manque pour cette opération : demandez au comptable de la compléter dans Comptabilité, Règles. | تنقص قاعدة محاسبية لهذه العملية: اطلب من المحاسب إكمالها في المحاسبة، القواعد. | Keep | Medium — Ali to confirm the navigation wording. |
| `ledgerErrors.basis_conflict` | La base de coût (TTC) ne va pas avec la TVA : une société qui facture la TVA doit être en base HT. Rien n'a été enregistré. | أساس التكلفة (شامل الضريبة) لا يتوافق مع الضريبة على القيمة المضافة: الشركة التي تُفوتر الضريبة يجب أن تكون على أساس خارج الضريبة. لم يتم تسجيل أي شيء. | Keep | Medium — Ali to confirm the Moroccan HT/TTC phrasing. |
| `ledgerErrors.control_account` | Ce compte (stock, caisse, chèques ou effets en portefeuille) ne reçoit pas d'écriture manuelle : il suit les documents. Choisissez un autre compte. | هذا الحساب (المخزون أو الصندوق أو الشيكات أو الأوراق التجارية في المحفظة) لا يقبل قيدًا يدويًا: فهو يتبع المستندات. اختر حسابًا آخر. | Keep | High |
| `rapports.vat.rateUnknown` | Taux non précisé | نسبة غير محددة | Keep | High |
| `codes.ledger_view` | Voir la comptabilité (grand livre, balance, états) | عرض المحاسبة (دفتر الأستاذ، ميزان المراجعة، القوائم) | Keep | Medium — Ali to confirm whether القوائم needs المالية for clarity. |
| `codes.ledger_post_manual` | Passer des écritures comptables manuelles | تسجيل قيود محاسبية يدوية | Keep | High |
| `codes.ledger_setup` | Régler le plan comptable et les règles d'écriture | ضبط المخطط المحاسبي وقواعد القيد | Keep | Medium — Ali to confirm the local term for plan comptable. |
| `codes.periods_close` | Verrouiller les mois et clôturer l'exercice | قفل الأشهر وإقفال السنة المحاسبية | Keep | High |

Integration with main `2e1c1749` also brought in an identical VAT rate label from both branches. Kept the single main definition. The only main change since the PG16 review base `777e3f54` is the queue document.

**PG16 confirmation on the F4 candidate.** On `36322374` (main `2e1c1749` integrated), a fresh local PostgreSQL 16.16 fixture reproduced the blocking case above in both `all` and `excess` modes. In each run the declared January rates were [1, 0] and the frozen February rates were [−1, +1] instead of [0, 0] centimes. The source bill and its lines retained their amounts, journal debits equalled credits and the ledger checks passed before the per-rate assertion failed. **STOP** pending a separately authorized VAT correction.

### Final verification

I ran the full suites against the local integration of `eb79dec6` and `777e3f54`. The API and web failures below also reproduced on a detached checkout of main `777e3f54`. The independent VAT counterexample is outside these counts.

| Full suite | Passed | Failed | Skipped |
|---|---:|---:|---:|
| Contract | 228 | 0 | 0 |
| Database, PostgreSQL 16.16 | 2,515 | 0 | 1 |
| Database, PGlite | 2,469 | 1 | 46 |
| API, PostgreSQL 16.16 | 1,912 | 2 | 2 |
| API, PGlite | 1,903 | 2 | 11 |
| Web | 1,972 | 4 | 1 |

- The PGlite failure was the ordering of Badr and Amina in the staff demo list. The complete file passed 21/21 on the candidate when rerun alone. The PG16 full run passed it.
- The two API failures concern the Casablanca date in the demo CSV filename and the voice prompt. Both failed identically on main on both database engines. The four web failures concern the demo CSV filename, report month boundary, attendance day window and chatter day label. All four failed identically on main in the same runtime.
- Final focused PG16 verification passed 83/83 across activation, returns and reports, plus 47/47 across the ledger and bill API files. The 5,000-event dry run and actual CLI activation completed with 2,239 events replayed and two carry-in entries. The ordinary activation path refused the deliberately flagged dossier.
- Root typecheck and web lint passed. The 16 catchup Arabic strings and the final branch’s new return-link wording still need a native read. That language review is nonblocking.

### Integrated candidate suite evidence

Local runs on `36322374` used the checked-in dependency locks. Typechecking passed in all five packages, web lint passed, and all 228 contract tests passed. The focused PG16 API run passed the three checks for large journal amounts and explicitly linked supplier returns. The separate cash-ceiling probe above remains decisive for the ledger verdict.

| Package and engine | Passed | Failed | Skipped | Follow-up |
|---|---:|---:|---:|---|
| Web | 1,970 | 6 | 1 | The two UI timeouts passed individually. Four date assertions also failed on the F1 main-based candidate. An isolated chatter test expected 18 November at 23:30 UTC on 17 November, while this Node runtime's Casablanca calendar yielded 17 November (tzdata 2026e). |
| Database, PostgreSQL 16.16 | 2,467 | 8 | 41 | The treasury setup timeout skipped 37 tests. All 37 passed on rerun. The VAT exemption assertion passed alone. Both concurrency files passed with a 120-second harness limit (5/5 and 4/4). Project visibility (16/16) and document-open (18/18) passed alone. The tender speed limit and the permission-matrix timeout reproduced independently on the main-based candidates. The matrix timeout was followed by a permissions error in the same fixture. |
| Database, PGlite | 2,469 | 1 | 46 | The tender recommendation speed assertion missed the limit under load. The complete file passed all 39 tests on its standalone rerun. |

For API coverage, the completed full runs under “Final verification” above apply to the F4 candidate. Reconstructing the integration of `eb79dec6` with `777e3f54` gives identical API, contract, db and knowledge trees including tests, fixtures and dependency locks. The only repository differences to `36322374` are the work queue and the Arabic accounting catalogue. After checking that comparison, I stopped the two duplicate API runs on this runner. The lead later merged the six Casablanca date fixture corrections into main at `580692c1`.

## 0317 re-review — STOP at `23bd7f23`

**The original cash-payment case is fixed. A late allocation of an already-paid supplier advance can still freeze a negative deduction at one VAT rate and a positive deduction at another.** I reviewed the requested branch alone. Its code commit `afea27a8` is a direct child of `codex/ledger-final` at `36322374`, including explicit links for ambiguous supplier returns and the deterministic activation test. The next commit adds the builder's report and status entry.

### The remaining case

Run the following on the invented two-rate supplier bill from `db/test/ledger-vat-rate-lock.test.ts`. All amounts are centimes. The 10% line has TTC 1,100,011 and VAT 100,001. The 20% line has TTC 600,006 and VAT 100,001.

1. Confirm the bill on January 2. On January 3 pay the supplier 1,700,008 in cash and leave it unallocated. Test once in `all` mode and once in `excess` mode. In `excess`, first pay 500,000 in unallocated cash to the same supplier that day, exhausting the ceiling.
2. Pay the remaining 9 by transfer on January 4 and allocate that transfer to the bill immediately. Declare January. Its frozen deductible VAT is 1 at 10% and 0 at 20%.
3. **After January is declared**, attach the already-recorded January 3 cash payment to the same bill through `supplier_payments.allocate` (`app.allocate_payment_once`, direction `out`). This is the sole new business event. Read February's draft and relevé, declare February, and inspect the stored deductions.

| February deduction | 10% | 20% |
|---|---:|---:|
| Expected net change from matching the fully disallowed cash | 0 | 0 |
| Cash gross VAT in the stored rows | 100,001 | 100,000 |
| Cash VAT lost in the stored rows | 100,001 | 100,000 |
| Adjustment attributed to the unchanged January transfer | −1 | +1 |
| Actual net in the draft, relevé and declared return | **−1** | **+1** |

Both modes produced those figures on PostgreSQL 16.16 and PGlite. January's stored lines and deductions stayed identical. The bill and line totals stayed identical, journal debits equalled credits, and all ledger checks passed. There was no release, cancellation or credit note. The parent commit also reproduced this late-allocation case. On the original review sequence (cash paid **after** the declared transfer), the parent failed in both modes and 0317 passed in both.

**Cause.** In `db/migrations/0317_ledger_vat_rate_lock.sql`, the window at line 119 orders all currently linked allocations by effective payment date. Linking the January 3 payment inserts it ahead of the January 4 transfer in that calculation. At lines 135–140 the transfer's recomputed gross share changes from [1, 0] to [0, 1]. The payment-specific loss at line 147 correctly cancels the cash gross. Subtracting January's frozen transfer then posts the one-centime rate change to February. The supplied property tests enter all payments and allocations before the first declaration, so they cannot exercise this sequence.

**Acceptance for the next review.** Preserve the frozen per-bill, per-payment gross shares by rate and asset/charge class for allocations that are still valid. Account for the newly linked amount against the remaining entitlement and use its actual payment date for the ceiling. Retain explicit delta handling for genuine reversals. In the fixture above require zero adjustment to the transfer at each rate, cash loss equal to cash gross at each rate, and [0, 0] in February's draft, relevé and stored return. Keep the existing chronological, partial-loss and cancellation tests.

### Checks that passed

- PostgreSQL upgrade from `36322374` with January already declared applied only 0317. A second migration run applied nothing. Of the existing ordinary functions in the app schema, only `_ledger_vat_ded_rows(uuid,date)` changed definition. Owners, grants, security-definer flags, function settings and volatility matched. January's stored return survived the upgrade.
- The five PG16 files covering the rate lock, VAT, reference-loop comparison, earlier review fixes and activation passed **120/120**. The rate-lock and earlier-fixes files passed **23/23** on PGlite. A separate partial-loss probe gave [14,706, 14,706] in February and [−14,706, −14,706] on cancellation in March, with both earlier returns intact and balanced books.
- The 20,000-event timing is the builder's measurement in `READY-ledger-vat-fix.md`. The release blocker is the reproducible frozen rate adjustment above. L2 remains gated on ledger SHIP.

## 0318 re-review — STOP at `4df08c0a`

**A declaration can still grant or take away deductible VAT in a month with no business activity.** The original 0317 late-allocation case is fixed on PostgreSQL 16 and PGlite. In both `all` and `excess`, January stays at [1, 0], February is [0, 0] and the transfer has no February adjustment. The earlier chronological payment case and the partial-loss cancellation also pass. The independent cases below use the same public payment, allocation and declaration functions on invented bills. Amounts and [10%, 20%] figures are in centimes.

| Case | Setup | Expected | Actual on PostgreSQL 16 and PGlite |
|---|---|---|---|
| Fresh 0318, disallowed cash | Use `all`. Confirm a January 2 bill with TTC/VAT of 1,100,000/100,000 at 10% and 1,200,000/200,000 at 20%. Allocate a transfer of 1 on January 3, then cash of 700,001 on January 4. Declare January at [0, 0]. Make no further payment, allocation, credit, release or settings change. | February draft and declaration [0, 0] | Both grant [0, 1]. The first allocation rounded to zero for base, VAT and loss at both rates. |
| Fresh 0318, deduction taken away | Use `excess`. Confirm a January 2 bill with TTC/VAT of 11,000/1,000 at 10% and 12,000/2,000 at 20%. First use the same supplier's January 3 cash ceiling with 500,000 unallocated. Allocate 1 in cash on January 3 and 3 by transfer on January 4. Declare January at [0, 1]. Make no February entries. | No February deduction or relevé adjustment | February [0, −1]. The stored 20% rows credit the cash with gross/loss 1/1 and take gross 1 from the transfer. January and the bill are unchanged, and the ledger balances. With the ceiling switched off the monthly total stays zero, but the unchanged payments still acquire spurious offsetting rows. The identical three-mode probe passes on the 0317 parent. |
| Populated 0317 upgrade | On `23bd7f23`, run the 0317 late-cash-allocation reproduction above in `all` mode, including the January [1, 0] and February [−1, 1] declarations. Read March, apply only migration 0318, and read March again. | The stored declarations remain authoritative, with zero March movement | The March draft changes from [0, 0] to [1, −1]. Declaring March raises `ledger_mismatch`. |

At lines 65–80 of `0318_ledger_vat_frozen_rates.sql`, the freeze rank comes from payment IDs present in the stored relevé. Line 1058 of `0311_ledger_vat.sql` omits an allocation when every rounded base, VAT and loss delta is zero. At line 145 of 0318, such an allocation now sorts after a later payment that did appear. That changes the running entitlement even with no new event. The query also derives historical shares again from that order, which can disagree with the amounts actually filed before the upgrade.

The candidate's `db/test/ledger-vat-rate-lock.test.ts` passed 27/27 on each engine, including its seeded properties. The independent unchanged-month and upgrade cases above fail on both. This review used the candidate directly on its 0317 parent and did not repeat the 20,000-event benchmark.

For the next review, preserve the actual declared base, gross VAT and loss by document, payment, rate and asset/charge bucket. Retain the contribution of zero-rounded allocations when recording a new declaration. Exercise both signs of the no-activity error and the populated upgrade, alongside genuine reversals and the now-passing late-allocation tests. Hold the ledger merge and the VAT-dependent L2 items. The separately authorized L2 work can continue on its own branch.
