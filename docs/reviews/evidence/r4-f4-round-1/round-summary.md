# R4 round 1 · freeze F4.1

**Round 1 did not qualify as clean.** 4 S1, 3 S2, 2 S3 and 0 S4 on `freeze-F4.1` (`407cce620ed06fbfd9439d0fd289c6c21e07044c`). Opened on 2026-12-06 in the Casablanca test calendar. The qualifying streak remains at zero.

All product requests used the local Docker copy `mosaid-r4-f41-407cce62`. The runner verified the two image revisions and used the loopback gateway at `R4_ALLOW_TARGET=127.0.0.1`. Each profile and starting path used a distinct fresh synthetic company. The hunter fixture was adapted to use +999 phones, fictional labels and the requested mobile viewports.

## Findings

| # | Severity | Finding | GitHub |
| --- | --- | --- | --- |
| 1 | S1 | Public VAT converter displays HT, VAT and TTC that differ by a centime | [#437](https://github.com/mrdata007/mosaid/issues/437) |
| 2 | S1 | Decimal-comma bids change the public tender reference price | [#438](https://github.com/mrdata007/mosaid/issues/438) |
| 3 | S2 | The late-payment calculator keeps its previous penalty after the payment date is cleared | [#439](https://github.com/mrdata007/mosaid/issues/439) |
| 4 | S2 | The Arabic language links leave the tools and Excel templates hubs | [#440](https://github.com/mrdata007/mosaid/issues/440) |
| 5 | S3 | The cookie details link opens a 404 on the public tools hub | [#441](https://github.com/mrdata007/mosaid/issues/441) |
| 6 | S3 | Tools and template pages clip header controls at 360px | [#442](https://github.com/mrdata007/mosaid/issues/442) |
| 7 | S1 | Delegated Calculateur pricing shows owner-only costs without the cost-view grant | [#443](https://github.com/mrdata007/mosaid/issues/443) |
| 8 | S2 | The regular quote print stays French and left-to-right in the Arabic session | [#444](https://github.com/mrdata007/mosaid/issues/444) |
| 9 | S1 | Calculateur supplier-price help sends an unredacted priced PDF to the model adapter | [#445](https://github.com/mrdata007/mosaid/issues/445) |

## Trade sessions

| Trade | Start | Language | Viewport | First posted invoice |
| --- | --- | --- | --- | --- |
| Négoce | From zero | French | 1280 × 800 | 1 |
| Négoce | Excel/CSV import | Arabic | 360 × 640 | 42 |
| BTP / construction | From zero | Arabic | 390 × 844 | 1 |
| BTP / construction | Excel/CSV import | French | 1280 × 800 | 42 |
| Atelier / fabrication | From zero | French | 1280 × 800 | 1 |
| Atelier / fabrication | Excel/CSV import | Arabic | 360 × 640 | 42 |
| Services | From zero | Arabic | 390 × 844 | 1 |
| Services | Excel/CSV import | French | 1280 × 800 | 42 |

The eight sessions converted a fresh demo lead, opened the owner guide through the initial welcome, enrolled the Checker and posted the first invoice. The four import cases used the customer workbook, supplier, item, opening-balance and series CSVs. The kit checked receivables of 125.50 MAD and payables of 73.25 MAD. See [ERP session evidence](erp-results.json).

## Calculateur amounts and trade workflows

- The eight live-copy calculator scenarios reconciled both VAT rates, a 10% discount, centime rounding and the quote totals. The accepted estimates were frozen. The BTP and Services scenarios also checked single project seeding on replay, initial actuals and the planned cost against the calculation. The Arabic annex showed the same 381.67 HT, 72.89 VAT and 454.56 TTC as its BTP quote. See [ERP results](erp-results.json) and [Arabic annex](quote-annex-ar-1.png).
- The frozen PostgreSQL fixtures covered HT and TTC stock and purchasing, supplier row VAT conversion, the disabled Base de prix action for TTC valuation, cost and budget snapshots, purchase-draft replay, fabrication cost, and tender cost writeback with a missing quantity. The market refresh wrote zero keys on the empty stack. Separate synthetic fixtures exercised the five-owner median and ten-owner band.
- Seven roles were exercised on the normal calculator entry paths. The owner opened all five calculator screens. The two quantity-only roles and the site-scoped pricer returned quantity-only data in the observed home and editor responses. The delegated pricer returned cost or margin figures despite lacking the cost-view grant. The Checker and read-only role were checked at home-navigation level. See [redacted matrix](role-matrix.json).

## AI provider

The default-off checks observed no calculator help call. The fake adapter checked template and bordereau inputs with synthetic data. The supplier-price document check captured the source PDF with its printed price intact. The transitive scan of model-facing routines and views ran against the frozen migrations. See [fake provider evidence](ai-price-capture.json).

## Website and Excel templates

The public site run visited the French tool and template pages at both mobile widths. The Arabic language switches led to the Arabic marketing homepage. The runner exercised all six calculator pages, including all five displayed VAT rates, and recorded no third-party requests before consent or after refusal in those sessions. Six downloads opened in Excel and eleven representative formulas recalculated after changing inputs in memory. See [website results](website-results.json) and [Excel recalculation evidence](workbook-recalculation.json).

## F4.1 flows

- Quote and confirmed-invoice previews sent nothing to the fake provider until clicked. A double tap delivered one message with the company Reply-To, the sender name ending in “via Mosaid” and a PDF attachment. A typed address was saved to an empty customer card and the populated card kept its stored address on a subsequent send.
- The Arabic accepted quote opened the invoice dialog. The Pointage document fit both phone viewport widths. Relances opened as a queue. A mobile smoke covered 16 standard routes at each width.
- The payroll fixtures exercised checked-month posting with a fresh PIN, payroll rights and posted payslips. Focused UI fixtures exercised double tap, PIN retry and the posted next step. The PIN fixture verified renewal at 59 minutes and expiration after 61 minutes without renewal.
- The subscription page displayed TTC prices. Synthetic billing fixtures exercised the plan transitions and the invoice PDF. The daily email job ran in dry-run mode for December 6 and December 29 and recorded zero sends.

## Prior findings

| Finding | F4.1 recheck |
| --- | --- |
| [#350](https://github.com/mrdata007/mosaid/issues/350) | Western-digit decimal quantity and unit price composed once in the Arabic invoice form. |
| [#351](https://github.com/mrdata007/mosaid/issues/351) | All nine default lot choices displayed in Arabic in a new chantier. |
| [#352](https://github.com/mrdata007/mosaid/issues/352) | The new receipt displayed the default warehouse in Arabic. |
| [#357](https://github.com/mrdata007/mosaid/issues/357) | All eight demo conversions completed with the ordinary conversion action. |
| [#366](https://github.com/mrdata007/mosaid/issues/366) | Western-digit composition produced one phone value in the company and customer forms. |
| [#374](https://github.com/mrdata007/mosaid/issues/374) | A benign public upload on the copy stored the single composed synthetic phone. Chromium IME was emulated. The disposable upload fixture used its local unscanned test mode. |
| [#372](https://github.com/mrdata007/mosaid/issues/372) | With the company install-app setting enabled, the owner could display the one-time Western-digit enrolment code. The evidence records its presence only. |
| [#369](https://github.com/mrdata007/mosaid/issues/369) | The Arabic activity settings showed Arabic labels and none of the six previous French labels. |
| [#373](https://github.com/mrdata007/mosaid/issues/373) | The transitive code scan ran successfully. The live finance-agent A4 scenario remains unverified. |

## Untested or partial coverage

- Arabic versions of the tool and template hubs were unavailable through the locale switch. Native phone keyboards, OS-level IME behaviour and a manual review of every layout polish change remain unverified. The original Arabic-Indic input sequences were excluded as requested.
- The role review covered normal UI navigation and its observed responses. The remaining export, search, dashboard and cross-company cases were outside that coverage. Adversarial upload testing and voice and chat provider payloads remain unverified.
- The billing job coverage was dry-run only. It leaves delivery, every reminder threshold and the once-per-event send behavior unverified. The RISMA PDF and some payroll and next-step cases used isolated fixtures. The overdue-strip handoff, all Relances card actions and the full end-to-end time-to-payroll handoff remain unverified.
- The tender fixtures covered missing quantity and a linked cost writeback. A complete browser tender pass combining an explicit zero, decimals, two rates and two lots remains unverified. The round used only the fresh synthetic profiles. The optional Mon Atelier clone rehearsal was outside this run.

## Teardown

The disposable Docker project's containers, volumes, networks and two image tags were removed. The final project inventory showed zero containers, volumes and networks. Product source remained at the freeze. Published commits contain evidence and this report.

[Round log on #92](https://github.com/mrdata007/mosaid/issues/92)
