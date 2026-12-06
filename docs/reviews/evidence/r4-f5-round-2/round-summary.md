# R4 round 2 on freeze F5 · 6 December 2026

**Round 2 was not clean.** 11 new findings, including **4 S1, 1 S2, 6 S3 and 0 S4**. The clean-round streak is **0 of 3**. Eight trade sessions reached their first posted invoice, and the website and rights-matrix sessions ran on the same freeze. [Evidence branch](https://github.com/mrdata007/mosaid/tree/codex/r4-f5-round2-evidence/docs/reviews/evidence/r4-f5-round-2)

F5 was `e63743dfa3fd8a3afc92baea5e8933d962199fd3` (`freeze-F5`), with F4.1 as the comparison. The copy was the temporary local Docker project `mosaid-r4-f5-e63743df`, bound to loopback and guarded with `R4_ALLOW_TARGET=127.0.0.1`. All companies and contacts were fresh synthetic fixtures. The site, app and providers were exercised locally. The round used fake email and model providers and no paid keys.

## Trade sessions

| Profile | Start | Session | Viewport | First posted invoice |
| --- | --- | --- | --- | --- |
| Négoce | From zero | French | 1280 × 800 | FA-2026-0001 |
| Négoce | Import | Arabic | 360 × 640 | FA-2026-0042 |
| BTP / construction | From zero | Arabic | 390 × 844 | FA-2026-0001 |
| BTP / construction | Import | French | 1280 × 800 | FA-2026-0042 |
| Atelier / fabrication | From zero | French | 1280 × 800 | FA-2026-0001 |
| Atelier / fabrication | Import | Arabic | 360 × 640 | FA-2026-0042 |
| Services | From zero | Arabic | 390 × 844 | FA-2026-0001 |
| Services | Import | French | 1280 × 800 | FA-2026-0042 |

The hunter covered lead conversion, owner/Checker onboarding and first invoice in the from-zero path. The four imports checked synthetic opening balances of 125.50 and 73.25 MAD and the next number after 41. The first run posted the two French from-zero invoices but timed out waiting for their posted screens at five seconds. Both retests reached the posted UI on fresh fixtures after the test wait was increased to 25 seconds. Each completed session created and rendered a quote PDF. [Trade-session results](https://github.com/mrdata007/mosaid/blob/a2eb0da0996aae06d05eafa6c7fffedc01e4c980/docs/reviews/evidence/r4-f5-round-2/trade-sessions.json)

## Findings

| Round finding | Severity | Finding | GitHub |
| --- | --- | --- | --- |
| 1 | S1 | VAT converter rounds some half-centime inputs down before calculating VAT | [#452](https://github.com/mrdata007/mosaid/issues/452) |
| 2 | S1 | Quote and margin simulator still shows TTC a centime below displayed HT plus VAT | [#453](https://github.com/mrdata007/mosaid/issues/453) |
| 3 | S1 | Guarantee retention simulator's cumulative TTC and retention differ from the displayed lines | [#454](https://github.com/mrdata007/mosaid/issues/454) |
| 4 | S1 | Invoice and quote Excel template TTC totals disagree with the displayed line amounts | [#455](https://github.com/mrdata007/mosaid/issues/455) |
| 5 | S2 | Calculateur blocks delegated sale pricing and quote creation without cost visibility | [#456](https://github.com/mrdata007/mosaid/issues/456) |
| 6 | S3 | Arabic quote PDF keeps French capital and professional-tax labels | [#457](https://github.com/mrdata007/mosaid/issues/457) |
| 7 | S3 | Arabic quote continuation pages omit the pricing table headers | [#458](https://github.com/mrdata007/mosaid/issues/458) |
| 8 | S3 | Quote email preview omits the Arabic attachment language when the message is French | [#459](https://github.com/mrdata007/mosaid/issues/459) |
| 9 | S3 | Devis list has no print action for a selected quote | [#460](https://github.com/mrdata007/mosaid/issues/460) |
| 10 | S3 | Arabic quote preview clips its breadcrumb at 360 px | [#461](https://github.com/mrdata007/mosaid/issues/461) |
| 11 | S3 | Selecting a quote makes the counter overlap pagination in Devis | [#462](https://github.com/mrdata007/mosaid/issues/462) |

## Round 1 retest on F5

| F4.1 finding | Status | Observed on F5 |
| --- | --- | --- |
| [#437](https://github.com/mrdata007/mosaid/issues/437) | Fixed | The two exact cases at both widths gave 83.38 + 16.67 = 100.05 and 100.05 + 10.01 = 110.06. Separate half-centime input, simulator and workbook findings are [#452](https://github.com/mrdata007/mosaid/issues/452)–[#455](https://github.com/mrdata007/mosaid/issues/455). |
| [#438](https://github.com/mrdata007/mosaid/issues/438) | Fixed | The original two decimal-comma competitors gave the 98,333.67 MAD mean and 99,166.83 MAD reference. Alternate grouping and decimal marks, separators, thin and non-breaking spaces and invalid bids were exercised. |
| [#439](https://github.com/mrdata007/mosaid/issues/439) | Fixed | The 310.00 MAD estimate cleared when either date was removed and returned when restored. The early payment showed no penalty. |
| [#440](https://github.com/mrdata007/mosaid/issues/440) | Fixed | The French-only Arabic labels in the tools and templates header/footer were inert and readable at both widths after the menu transition. French and English navigation remained available. |
| [#441](https://github.com/mrdata007/mosaid/issues/441) | Fixed | Fresh-session details links resolved to the legal page and cookies section. Refusal suppressed external requests. Accept exposed the expected requests to the browser fixture, which intercepted them. |
| [#442](https://github.com/mrdata007/mosaid/issues/442) | Fixed | The original tools and templates, their child pages, the announcement and menu controls fit at 360 and 390, including cookie banner and open-menu states. |
| [#443](https://github.com/mrdata007/mosaid/issues/443) | Fixed | The original delegated cost exposure was absent in the Arabic and French editor and captured responses. Same-session revocation also redacted figures on the next request. Delegated sale pricing now fails separately in [#456](https://github.com/mrdata007/mosaid/issues/456). |
| [#444](https://github.com/mrdata007/mosaid/issues/444) | Fixed | The exact issued quote printed right to left with Arabic title, designation on the right, Western digits and 246.90 HT, 49.38 VAT and 296.28 TTC. Additional quote presentation findings are [#457](https://github.com/mrdata007/mosaid/issues/457)–[#462](https://github.com/mrdata007/mosaid/issues/462). |
| [#445](https://github.com/mrdata007/mosaid/issues/445) | Fixed, closure confirmed | The fake provider received just the synthetic supplier PDF chosen by the owner, with its allowed printed supplier price. The prompt contained none of the company-figure sentinels. The benign bordereau and quantity-help fixtures also ran. |

## Calculateur and rights

The eight sessions ran 81 calculator and quote assertions. The normal flows checked centime reconciliation, two VAT rates, discounts, accepted calculations staying frozen, and quote and project replay. Frozen API fixtures covered HT/TTC stock valuation, purchase and fabrication preparation, and repeat creation. The construction tender on the Docker copy used two lots, a 12.5 quantity and 10% and 20% VAT. Zero was rejected. A missing quantity refused all writeback. After matching the tender and calculation quantities, the write added 2.50 DH of unit cost to each priced line while keeping the sale prices, including on replay. The total reconciled at 185.00 + 31.00 = 216.00 DH. [Trade calculations](https://github.com/mrdata007/mosaid/blob/a2eb0da0996aae06d05eafa6c7fffedc01e4c980/docs/reviews/evidence/r4-f5-round-2/trade-sessions.json), [Tender evidence](https://github.com/mrdata007/mosaid/blob/a2eb0da0996aae06d05eafa6c7fffedc01e4c980/docs/reviews/evidence/r4-f5-round-2/tender-results.json)

The extra rights session used the owner, quantity-only, sale pricing without cost visibility, both grants, cost-view without pricing, site-scoped with both grants, read-only and Checker. It captured ordinary list/editor network responses in the tested company. The cost-enabled owner and delegated control showed cost and sale fields. Restricted cases and the same-session cost revocation redacted them. Restricted users lacked the sampled cost menu entries. The seller with the sale pricing grant lost sale figures and both sale actions. Frozen role fixtures also exercised selected versions, comparison, sheet, bridge, rates, price-list and audit paths. [Role matrix](https://github.com/mrdata007/mosaid/blob/a2eb0da0996aae06d05eafa6c7fffedc01e4c980/docs/reviews/evidence/r4-f5-round-2/role-matrix.json), [#456](https://github.com/mrdata007/mosaid/issues/456)

## Arabic quote PDF and email

The PDF checks exercised the customer and session language combinations and omission fallback, the draft and cancellation marks, mixed-script text, 37 lines, a discount and two VAT rates. The normal preview supplied `lang=ar` and the PDF opened and downloaded with an Arabic filename at 360 and 390. The detail print menu also supplied Arabic. The list showed no direct print action. A newly created quote without a customer was rejected before rendering. The matched French F4.1 and F5 examples had pixel-identical table and totals regions. Invoice, order and draft delivery-note controls rendered in French with Arabic requested. [PDF checks](https://github.com/mrdata007/mosaid/blob/a2eb0da0996aae06d05eafa6c7fffedc01e4c980/docs/reviews/evidence/r4-f5-round-2/pdf-verified.json), [Print controls](https://github.com/mrdata007/mosaid/blob/a2eb0da0996aae06d05eafa6c7fffedc01e4c980/docs/reviews/evidence/r4-f5-round-2/pdf-ui-results.json), [French comparison](https://github.com/mrdata007/mosaid/blob/a2eb0da0996aae06d05eafa6c7fffedc01e4c980/docs/reviews/evidence/r4-f5-round-2/french-layout-results.json)

All four email combinations sent through the fake provider returned HTTP 200 and captured exactly one attachment after a double-click. The selected language controlled the message preview. The customer preference took priority for the attached PDF, then the chosen message language. The French preview omitted the Arabic attachment language indicator in the mixed case. [Fake mail evidence](https://github.com/mrdata007/mosaid/blob/a2eb0da0996aae06d05eafa6c7fffedc01e4c980/docs/reviews/evidence/r4-f5-round-2/pdf-ui-results.json), [#459](https://github.com/mrdata007/mosaid/issues/459)

## Website at 360 × 640 and 390 × 844

The six original findings were retested on the French site copy. The VAT run included 784 comparisons across two directions, five rates and both widths. Its 80 mismatches came from four separate half-centime inputs being normalized down before the VAT calculation. All six Excel workbooks opened in desktop Excel and there were 11 formula checks. The native quote and invoice sheets reproduced the displayed-line disagreement with their TTC totals. No external request was observed before consent or after refusal. The browser intercepted the two attempts observed after acceptance. [Website checks](https://github.com/mrdata007/mosaid/blob/a2eb0da0996aae06d05eafa6c7fffedc01e4c980/docs/reviews/evidence/r4-f5-round-2/website-results.json), [Link and layout confirmations](https://github.com/mrdata007/mosaid/blob/a2eb0da0996aae06d05eafa6c7fffedc01e4c980/docs/reviews/evidence/r4-f5-round-2/website-confirmations.json), [Excel recalculation](https://github.com/mrdata007/mosaid/blob/a2eb0da0996aae06d05eafa6c7fffedc01e4c980/docs/reviews/evidence/r4-f5-round-2/workbook-recalculation.json)

## Earlier regressions and lighter checks

| Earlier finding | Status | Observed on F5 |
| --- | --- | --- |
| [#350](https://github.com/mrdata007/mosaid/issues/350) | Fixed | A new Arabic invoice kept Western quantity `1.25` and unit price `19.75`. The accepted-quote invoice dialog also opened. |
| [#351](https://github.com/mrdata007/mosaid/issues/351) | Fixed | Nine Arabic built-in construction lots were present, with the earlier French labels absent. |
| [#352](https://github.com/mrdata007/mosaid/issues/352) | Fixed | The new wholesale company displayed its default warehouse in Arabic. |
| [#357](https://github.com/mrdata007/mosaid/issues/357) | Fixed | Synthetic lead conversion and owner entry succeeded in the hunter sessions. |
| [#366](https://github.com/mrdata007/mosaid/issues/366) | Fixed | One composed Western-digit phone value was retained in both company and customer phone fields. |
| [#374](https://github.com/mrdata007/mosaid/issues/374) | Fixed on the local fixture | The benign upload returned HTTP 201 and stored the synthetic phone once. The copy used its local unscanned test mode. |
| [#372](https://github.com/mrdata007/mosaid/issues/372) | Fixed | Opt-in manual enrolment showed a one-time code and no password field. |
| [#369](https://github.com/mrdata007/mosaid/issues/369) | Fixed | The Arabic activity settings showed Arabic labels and none of the earlier French labels. |
| [#373](https://github.com/mrdata007/mosaid/issues/373) | Runtime not run | The transitive cost scan ran successfully. The A4 finance-agent runtime scenario remains open for verification. |

The 16-route Arabic mobile smoke returned HTTP 200 at both widths. Relances opened as a queue. The focused payroll and PIN tests included posting and the 60-minute sliding policy. Billing email dry-run and market check produced zero sends and zero market writes. The first targeted API run had 34 passing tests and two setup timeouts under load. The focused sequential retry returned nine passes, and the separate fake-model run returned five passes. These were selected tests. [Earlier browser regressions](https://github.com/mrdata007/mosaid/blob/a2eb0da0996aae06d05eafa6c7fffedc01e4c980/docs/reviews/evidence/r4-f5-round-2/earlier-regressions.json), [Mobile routes](https://github.com/mrdata007/mosaid/blob/a2eb0da0996aae06d05eafa6c7fffedc01e4c980/docs/reviews/evidence/r4-f5-round-2/mobile-routes.json), [Supplier request evidence](https://github.com/mrdata007/mosaid/blob/a2eb0da0996aae06d05eafa6c7fffedc01e4c980/docs/reviews/evidence/r4-f5-round-2/ai-provider-evidence.json)

## Coverage gaps and teardown

- The release hunt sampled normal role navigation and same-company operations. Direct wrong-company request probes, adversarial uploaded instructions, voice and chat provider traffic, the full A4 finance scenario, and a migration of existing F4 role records were untested. The clean copy applied migration 1456 on setup.
- Export, search, dashboard, notification and emailed/printed annex permutations were sampled in fixtures where indicated. The exhaustive browser-role and export matrix, the full HT/TTC journey for every profile, every mobile tender and purchase screen, and native phone keyboards were outside the executed coverage.
- The draft delivery-note control, the compared French table/totals, and the exact quote cases support the PDF findings. Bank and IBAN rendering, posted delivery-note print in Arabic, all document layout variants, and a separate native phone PDF viewer were untested. Pointage was exercised at 360; its dedicated 390 probe timed out.
- The lighter pass left the full plan/trial transition suite, live billing delivery, end-to-end payroll UI, and the full 15-PR SaaSFrame sweep unverified. Lifecycle email and n8n were excluded. Production and Mon Atelier data were outside the copy.

The temporary project was taken down with its volumes. Verification found **0 containers, 0 volumes, 0 networks and 0 listeners** for the copy. Its two tagged images and private fixture session files were removed. The evidence branch contains review artifacts only. [Evidence branch](https://github.com/mrdata007/mosaid/tree/codex/r4-f5-round2-evidence/docs/reviews/evidence/r4-f5-round-2)
