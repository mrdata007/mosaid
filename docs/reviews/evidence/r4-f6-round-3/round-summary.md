# R4 round 3 on freeze F6 · 7 December 2026

**Round failed the clean criterion.** There were **1 S1, 2 S2, 0 S3 and 0 S4** findings. The clean-round streak remains **0 of 3**. F6 was `21b7b5620e52a08f3ddff0905df2604e06bcf885` (`freeze-F6`). App and website checks used the approved local Docker copy `mosaid-r4-f6-21b7b5620`, with `R4_ALLOW_TARGET=127.0.0.1`, fresh synthetic data and a fake mail provider. Live and Mon Atelier data stayed outside the round. [Evidence branch](https://github.com/mrdata007/mosaid/tree/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3)

## Findings

| Round item | Severity | Finding |
| --- | --- | --- |
| 1 | S1 | French VAT input drops the decimal comma and overstates tax and totals. Public site, synthetic amount. [#471](https://github.com/mrdata007/mosaid/issues/471) |
| 2 | S2 | The disabled sign-up page displays a registration form alongside the demo link. French and Arabic public pages, no company. [#472](https://github.com/mrdata007/mosaid/issues/472) |
| 3 | S2 | F6 lifecycle allowlists include signup phone, ICE and internal identifiers, and payment amounts. These fields conflict with the written R4 data boundary. The eligible services billing controls were `R4 F6 Trial API Accept 58540` and `R4 F6 Trial API Approve 88218`. The local queue had no configured destinations. [#473](https://github.com/mrdata007/mosaid/issues/473) |

## Trade sessions

| Profile | Start | Language | Viewport | First posted invoice |
| --- | --- | --- | --- | --- |
| Négoce | From zero | French | 1280 × 800 | FA-2026-0001 |
| Négoce | Import | Arabic | 360 × 640 | FA-2026-0042 |
| BTP | From zero | Arabic | 390 × 844 | FA-2026-0001 |
| BTP | Import | French | 1280 × 800 | FA-2026-0042 |
| Atelier / fabrication | From zero | French | 1280 × 800 | FA-2026-0001 |
| Atelier / fabrication | Import | Arabic | 360 × 640 | FA-2026-0042 |
| Services | From zero | Arabic | 390 × 844 | FA-2026-0001 |
| Services | Import | French | 1280 × 800 | FA-2026-0042 |

All eight ran demo conversion, owner and Checker onboarding, PIN and first invoice. The four imports reconciled opening receivables of 125.50 MAD and payables of 73.25 MAD and used the imported invoice sequence. The first French négoce session opened Premiers pas from Accueil. The automatic welcome opened the other seven guides. All eight had a calculation, a delegated seller comparison and a rendered quote in the expected language. All eight seller totals matched the owner’s, and the sampled seller responses and screens showed no cost figures. [Trade sessions](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/trade-sessions.json), [Seller observations](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/trade-sellers.json), [PDF results](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/quote-pdf-verification.json)

## Round 2 re-tests

| F5 issue | F6 status | Observed |
| --- | --- | --- |
| [#452](https://github.com/mrdata007/mosaid/issues/452) | Fixed | The original dot-decimal amounts round once. 780 comparisons passed across 39 amounts, five rates, both directions and both widths. French decimal-comma and grouped input are tracked separately in #471. |
| [#453](https://github.com/mrdata007/mosaid/issues/453) | Fixed | 100.05 HT + 10.01 VAT = 110.06 TTC. Twelve additional centime reconciliation cases per width covered waste, labour, overhead, margin and multiple rates. |
| [#454](https://github.com/mrdata007/mosaid/issues/454) | Fixed | The three lines showed 110.06 TTC and 11.01 retained apiece. Cumulative figures were 330.18 and 33.03. Capped, empty and one-amount cases reconciled, including zero-value placeholder rows. |
| [#455](https://github.com/mrdata007/mosaid/issues/455) | Fixed | Both exact Excel sheets showed 110.06 + 110.06 = 220.12. Five more amounts per sheet reconciled at 10% and 20%. All six downloaded workbooks recalculated in Excel and retained their formula cells. |
| [#456](https://github.com/mrdata007/mosaid/issues/456) | Fixed | The seller saw the sale price, discount, wanted price and quote action at Arabic 390 and French 1280. The wanted-price write, quote creation and update worked, and the sampled ordinary get and preview responses exposed no cost figures. |
| [#457](https://github.com/mrdata007/mosaid/issues/457) | Fixed | At 360 and 390, the Arabic quote showed the translated seller legal labels, Western digits in the same order and 246.90 HT + 49.38 VAT = 296.28 TTC. The buyer legal labels and `100 000 DH` were verified on the issued example. |
| [#458](https://github.com/mrdata007/mosaid/issues/458) | Fixed | Arabic table headers repeated on the continuation pages of the 37-, 71- and 100-line quotes. The 100-line quote spanned three pages. The 37-line total was 9,466.15 DH on its final page. The French control kept its existing continuation layout. |
| [#459](https://github.com/mrdata007/mosaid/issues/459) | Fixed | The French message to an Arabic buyer showed the Arabic attachment indicator. All four customer/message combinations matched the captured language and delivered one PDF to fake mail after a double-click. |
| [#460](https://github.com/mrdata007/mosaid/issues/460) | Fixed | A single selected quote printed in the expected language in three buyer/session combinations. Two selections removed the action. The cancelled-quote control printed. The separate order-row control did not reach selection. |
| [#461](https://github.com/mrdata007/mosaid/issues/461) | Fixed | معاينة fit fully at both widths. Thirteen additional breadcrumb routes per language fit at 360 without document-wide horizontal scroll. |
| [#462](https://github.com/mrdata007/mosaid/issues/462) | Fixed | On 17 documents, the count, clear control and pager were separate at 1280, 1024 and 390 in both languages. Factures and Contacts were checked at 390. Mobile used its compact footer count. |

[Website checks](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/website-checks.json), [Excel recalculation](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/workbook-recalculation.json), [Role evidence](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/role-matrix-f6.json), [Quote UI](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/pdf-ui-results.json), [List controls](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/devis-print-retake.json), [Additional breadcrumbs](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/extra-breadcrumbs.json)

## Calculateur and AI

The supported role views covered the owner, calc.use, seller, combined sale and cost access, cost access alone, site-scoped navigation and read-only navigation. Revoking costs.view removed costs on the next request and kept sale prices. Restoring the right returned the cost fields. The seller’s zero-rate calculation showed À chiffrer with no quote lines and the `to_price` blocker. A 7,000.00 DH wanted price cleared it and produced a quote. Quote creation replay kept the same quote. Repeating an update with the old revision returned a conflict and left the same quote. [Role evidence](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/role-matrix-f6.json)

The tender check covered two lots, a missing and zero quantity, a decimal quantity and 10% and 20% VAT. Once quantities matched, cost writeback changed the two unit costs and preserved sale prices on replay. The total was 185.00 + 31.00 = 216.00 DH. Five selected fake-model fixtures passed, including default OFF and two enabled calculator requests. The selected captured payloads contained none of the planted cost or stock amount markers. [Tender evidence](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/tender-results.json), [Targeted fixtures](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/targeted-fixtures.json)

## Trial sign-up

- **OFF initially.** The six route and method combinations checked returned 404 at the advertised endpoints. The French and Arabic landing pages fit the sampled widths. The registration form remained visible and was filed as #472.
- **ON on the copy.** The allowed-origin preflights returned 204, and the public form submitted synthetic data. Opening a fresh French verification link in the browser sent zero verification POSTs and created no company. The visible confirmation button sent one POST and created a company. Normal Arabic and French API fixtures verified that invalid-checksum registrations went to staff review with the same public submission response. Approve created the trial. Reject and block created none.
- **Activation.** Staff resend succeeded. The fake provider returned one simulated 503. I moved the pending retry forward on the disposable copy. The next attempt sent one activation email and cleared the sealed token. The normal activation and first-login API flow set the owner password and PIN and returned a 30-day trial with zero invoices. The browser began owner activation and confirmed the phone. The browser wizard did not reach signed-in state.
- **OFF before teardown.** The same six method/route checks again returned 404. The purge ran in dry-run mode and found zero due rows in the fresh fixture.

[Switch evidence](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/signup-switch-evidence.json), [Sign-up API](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/signup-api.json), [Confirmation browser evidence](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/signup-browser-verified.json), [Activation retry](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/activation-retry-f6.json)

## Lifecycle email

The scheduled lifecycle sender stayed off. I compared normal operations with 240 synthetic queued rows and one held row lock. In the individual samples, owner PIN login took 213 ms with the sender stopped and 118 ms with the backlog. PIN confirmation took 120 ms and 113 ms. Payment recording took 29 ms and 21 ms. The demo request, staff plan actions and Checker login succeeded in both phases. The repeated payment retained one recorded payment and produced one payment event per eligible company. Registered test companies refused payment as expected. [Lifecycle timing](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/lifecycle-billing.json), [Test-company control](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/lifecycle-f6.json)

The dry-run and the run with destinations unset both claimed and sent zero rows. The no-destination run promoted two additional eligible login candidates and kept them pending. Four selected fixtures passed for exclusion, trigger failure isolation and trial event idempotence. ACL metadata showed no direct SELECT or write grants to the checked application roles for the two tables. [Targeted fixtures](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/targeted-fixtures.json), [Table grants](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/outbox-table-grants.csv)

## Arabic legal labels and public website

All six old-Arabic, official-Arabic and French customer/supplier imports created one record each. ICE, IF, RC and TP mapped to the intended fields and retained their synthetic values. The six initial export books opened in Excel. The accounting and supplier-list outputs used the official Arabic wording where those identifiers were present. The Arabic landing samples for accounting, invoice mentions, e-invoicing and purchase orders fit both phone widths. [Import values](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/legal-import-values.json), [Excel exports](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/exports-excel.json), [Legal label screens](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/legal-label-surfaces.json)

The public-site pass covered the French tools, templates and sign-up pages at both widths. All 51 sampled local links resolved. The Arabic entry stayed inert on the tools and template pages in 28 settled menu checks. The browser recorded zero third-party attempts before consent and blocked the attempted requests after consent. Pay and penalty simulations reconciled across 24 three-decimal cases each per width. The known salary case matched F5 and the known fine stayed 310.00 MAD until a date was cleared. [Website evidence](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/website-checks.json), [Mobile menus](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/website-confirmations.json)

## Earlier regressions and remaining coverage

| Earlier item | F6 observation |
| --- | --- |
| #437–#442 | Fixed in the rechecks, including the known VAT and fines cases, French-only navigation and mobile layout. |
| #443, #444 | Fixed in the sampled role and exact Arabic quote paths. |
| #445 | Accepted design. The selected fake-model checks used the ordinary suggestion and tender flows. |
| #350 | The accepted-quote invoice dialog opened. The exact quantity and unit-price input pair remains unverified. |
| #351, #352 | Fixed. Nine Arabic lots and the Arabic default warehouse appeared. |
| #357 | Fixed in the eight synthetic conversions and first-login sessions. |
| #366 | One composed Western-digit value was retained in the company-phone field. The same contact-form case remains unverified. |
| #374 | The upload regression remains unverified. |
| #372, #369 | The manual-enrolment and activity settings browser checks did not reach a conclusive observation. |
| #373 | The full finance-agent runtime case remains unverified. |

Coverage gaps include migration of pre-existing delegated roles, exhaustive cost-sensitive screen/export permutations, adversarial cross-tenant and site access, origin or rate-limit bypass, verification-token replay, malicious uploads, and the full AI task suite. The sign-up cap and ageing permutations, the full staff-role matrix, native phone keyboard behaviour, the full payroll UI, and every profile-specific stock, purchasing and production permutation remain unverified. [Earlier browser results](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/regression-results.json), [Manual enrolment attempt](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/manual-pairing.json)

## Teardown

The local Docker copy was removed. The final check found zero containers, volumes, networks, tagged images and listeners for the copy. This round provisioned no AWS instance. The host’s automatic execution review blocked deletion of the separate local scratch folder. It remains on disk and the Docker resources and database it referenced were removed. [Teardown proof](https://github.com/mrdata007/mosaid/blob/codex/r4-f6-round3-evidence/docs/reviews/evidence/r4-f6-round-3/teardown.json)
