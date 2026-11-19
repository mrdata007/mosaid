# Triage — Gemini money & stock review (2026-11-18)

Review: `feature-plan-4b-web-2026-11-18-gemini-money-stock.md` (static, 30 findings: 16 High, 11 Medium, 3 Low).
Each claim was checked against the LIVE definition (highest-numbered migration that defines it) by three
independent Sonnet readers; detailed notes with repros live outside the repo (session notes folder).
Paths are `db/migrations/` unless they start with `api/` or `contract/`.

Ids: H1..H16, M1..M11, L1..L3 in review order. Letters = sub-claims.

Verdicts: **CONFIRMED** = the code does what the review says. **DESIGN** = it does, but a migration header
says it is on purpose (a product call, not a bug). **FALSE** = the code does not do that. **UNSURE** = not traced.

## High

| Id | Claim | Verdict | Evidence |
|---|---|---|---|
| H1a | credit note `return_to` with no delivered-quantity check | CONFIRMED | 0031:160-162, 0035:431-437 |
| H1b | order-policy invoice lines post without stock movement | CONFIRMED | 0077:434-440 |
| H1c | posted credit note lowers `invoiced`, so the fake return repeats | CONFIRMED | 0077:63-69 |
| H1d | `deliveries.cancel` returns stock a second time | CONFIRMED (only when the invoice line has no delivery-note line) | 0028:1208, 0077 `_delivery_note_linked` |
| H2a | blank `salesOrderLineId` skips `over_invoiced` | CONFIRMED | 0029:349-375, 0077:117-124 |
| H2b | `post_invoice` auto-delivers on the order, `invoiced` stays 0 | CONFIRMED | 0077:434-460, 0028:1015-1019 |
| H2c | second invoice naming the line also posts (20 billed on 10) | CONFIRMED | 0077:63-69 |
| H2d | delivery with no order line skips `over_delivered` | CONFIRMED | 0028:1015-1019, 1141-1148 |
| H3a | `bills.get` omits receiptLineId / unitId / returnQty / projectId | CONFIRMED | api/src/registry/accounting.ts:370-374, contract/src/ops/accounting.ts:143-155 |
| H3b | `receipts.get` / `purchase_orders.get` give no receipt line id | CONFIRMED | api/src/registry/purchasing.ts:264-273, 350-364 |
| H3c | `bills.update` with lines re-inserts them, `receipt_line_id` lost | CONFIRMED (only when `lines` is sent) | 0026:300, 512-514 |
| H3d | confirm then posts a second receipt (stock doubles) | CONFIRMED | 0099:769-793 |
| H4a | per-line revaluation re-reads on-hand, same units revalued twice | CONFIRMED | 0099:796-815 |
| H4b | direct chantier: bill price difference not on the project | DESIGN | 0079:42-44 ("the project keeps the receipt price") |
| H5a | settled VAT dated only by payment clearing day; a declared month changes | CONFIRMED (0036 header lists it as a known limit) | 0036:277-284 |
| H5b | release-by-mistake counted between clearing and release day | CONFIRMED (`_aging` ignores these) | 0036:282, 0033:508-523 |
| H5c | unlinked supplier credit notes not in settled VAT | CONFIRMED as behaviour; accounting question | 0036:296-300 |
| H6 | NULL `vat_rate_bp` → `vat.summary` 500 (`output_mismatch`) | CONFIRMED | 0026:122, 0034:113, contract/src/ops/accounting.ts:183 |
| H7a | `stock.post` has no step-up | CONFIRMED | contract/src/ops/stock.ts:9-24 |
| H7b | `stock.post` has no clientEventId, a retry double-posts | CONFIRMED | api/src/registry/stock.ts:8-14 |
| H7c | `projectId` on opening/receipt zeroes or inverts project material cost | CONFIRMED | 0023:128, 0079:1186-1219 |
| H7d | manual adjustment on a site store without its project | CONFIRMED (low impact) | 0023:128 |
| H8a | `transfer_in` into a direct store never charged/consumed | CONFIRMED (header covers receipts only; transfers not mentioned) | 0079:1219, 0054:24-84 |
| H8b | switch suivi → direct with stock in the store | CONFIRMED | 0079:492-494 |
| H9a-c | `locations` / `stock_levels` / `stock_movements` reads not walled by site | CONFIRMED | 0005:92-98, 0006:128, 0030:54 |
| H10a | `close_sales_order` ignores invoiced > delivered | CONFIRMED | 0059:105-130 |
| H10b | race `invoices.post` vs `orders.close` | CONFIRMED | 0077:111-136, 335 |
| H10c | race `invoices.create` vs `orders.cancel`; `post_invoice` never checks cancelled | CONFIRMED | 0077:171, 335 |
| H11a | `item_costs` locked in line order (deadlock) | CONFIRMED | 0025:851/928, 0028:1157/1239, 0035:431, 0099:814, 0079:1054 |
| H11b | bill-line trigger locks POs in array order; receipt_lines in position order | CONFIRMED | 0099:592-604, 656, 706, 725 |
| H11c | `post_credit_note` vs `_record_payment` lock order | CONFIRMED | 0035:369/392, 0033:379-382 |
| H11d | `40P01` unmapped → 500 | CONFIRMED | api/src/errors.ts:74-90 |
| H12a-c | `steps.record` race / late sync leaves a start open forever | CONFIRMED | 0011:84-90, 160-175, 253 |
| H13a | uncapped `unitPriceCentimes` → values > 2^53 → 500 on reads | CONFIRMED | contract/src/ops/sales.ts:17, 0028:116 |
| H13b | uncapped `stock.post` value → unit cost 1e16 → 500 | CONFIRMED (`stock.items`) | contract/src/ops/stock.ts:19 |
| H13c | tender line money | CONFIRMED (1e16..9.2e18 window) | 0068:241 |
| H14a-d | list totals: credit notes positive, cancelled / bounced included | CONFIRMED | api/src/registry/invoicing.ts:190-207, accounting.ts:79-81, 107-197, 320-336 |
| H15a | `tracks_batches` can flip with stock present | CONFIRMED ("never issuable" overstated: flipping back recovers) | 0088:345-358 |
| H15b | `base_unit_id` guard checks movements only | CONFIRMED (1000x undervalue claim UNSURE) | 0088:348-352 |
| H15c | `stock_item_id` changeable any time | CONFIRMED (double charge not traced) | 0041:597-603 |
| H16a-b | Checker hash omits receipt_line_id / project_id; approved bill can then create stock | CONFIRMED | 0075:172-185, 0099:768-790 |

## Medium

| Id | Claim | Verdict | Impact | Evidence |
|---|---|---|---|---|
| M1a | copies of an approved quote line skip the discount limit | CONFIRMED | money | 0089:772-779 |
| M1b | `_check_line_limit` uses today, not the invoice date | CONFIRMED | cosmetic | 0089:627 |
| M2 | `suggest_batches` before the item_costs lock | CONFIRMED | false `insufficient_stock`, retry works | 0027:175, 0028:1160-1170 |
| M3 | `create_from_deliveries` FOR SHARE → duplicate drafts | CONFIRMED | stuck draft (cancel_draft recovers) | 0077:238-263 |
| M4a | draft receipt on a draft PO → `purchase_orders.update` 500 (23503) | CONFIRMED | 500 | 0025:389, 251 |
| M4b | changing the receipt's PO with lines=null keeps old po_line_id | CONFIRMED | wrong link | 0025:741-753 |
| M4c | typed-total lines skip PO-line check; cleared header skips PO status | CONFIRMED | PO received qty wrong | 0025:798-828 |
| M4d | no receipt/PO supplier match at post | CONFIRMED | wrong link | 0025:765-860 |
| M4e | race `receipts.post` vs `purchase_orders.cancel` | **FALSE** | none: cancel has no posted-receipt check (0025:455-470), same as post-then-cancel | 0025:455-470 |
| M5a | supplier credit note never frees the receipt line | CONFIRMED | stock/payable if user forces the workaround | 0030:64-75, 0099 |
| M5b | supplier `over_credit` checks total, not VAT | CONFIRMED | VAT | 0099:699-702 |
| M5c | unlinked supplier credit note can never be allocated | CONFIRMED | stays unallocated in aging | 0033:258-260, 0035:654-657 |
| M5d | draft line with an unconvertible unit blocks `bills.propose`; huge qty → empty_document | CONFIRMED / huge-qty part FALSE (by design) | 400 | 0099:449-453 |
| M6a | scrapped stock stays in item_costs (CMUP) | DESIGN (0006 header) | money | 0006:4, 0054:24-85 |
| M6b | `scrap_stock_once` doesn't filter active damaged location | CONFIRMED | cosmetic | 0102:232 |
| M6c | site_direct reversal needs stock.correct; billed receipt strands stock | DESIGN / UNSURE | workflow | 0079:36-41 |
| M7a | no op creates batches for made / opening stock | CONFIRMED | feature gap (400 `batch_required`) | 0025:854, 0027:327 |
| M7b | `ON CONFLICT DO NOTHING` drops a new expiry date | CONFIRMED | expired lot sold | 0025:854-857 |
| M8 | `runs.get` usage value = first FEFO movement only | CONFIRMED (run cost itself right) | display | api/src/registry/inventory.ts:570 |
| M9a | packaging rounding drift blocks full re-invoice; factor ≥ 2001 → 0.000 | CONFIRMED (arithmetic) | 400, rare | 0077:293-300, 0031:191 |
| M9b | cancelled draft credit note → false over_credit | UNSURE | ~1 centime | 0031:167-184 |
| M9c | `_po_bill_lines` cumulative rounding VAT > total | CONFIRMED (arithmetic) | needs unrealistic VAT share | 0099:509-515 |
| M10a | no step-up on runs.close, usages.*, set_wage, workers.*, projects.accept, timesheets.validate, guarantees.* | CONFIRMED | security | contract/src/ops/production.ts, people.ts, attendance.ts, projects.ts, tenders.ts |
| M10b | no clientEventId on runs.close, usages.*, invoices.post | CONFIRMED | retry → 409, no double effect | contract/src/ops/sales.ts:286 |
| M11a | margin bp `::integer` overflow | CONFIRMED (400 not 500: 22003 mapped) | absurd data only | 0066:1285, 0031:220, 0068:772 |
| M11b | concurrent default price list → 23505 → 500 | CONFIRMED | rare 500 | 0089:869-927 |
| M11c | 40P01 / 57014 unmapped; 55P03 unmapped | CONFIRMED / 55P03 **FALSE** (no NOWAIT or lock_timeout anywhere) | 500 | api/src/errors.ts:74-90 |

## Low

| Id | Claim | Verdict | Evidence |
|---|---|---|---|
| L1a | no per-employee-per-day minutes cap | CONFIRMED | 0066:1018-1097 |
| L1b | `assign_cost_lot` 404 on timesheet_line | CONFIRMED | 0079:850 |
| L1c | archived chantier / closed project lot writes allowed | CONFIRMED | 0079:961-1083 |
| L2a | long PDFs: one cell per page, watermark on last page only | CONFIRMED (60 lines → 132 pages, measured) | api/src/pdf/render.ts:147-172 |
| L2b | opening invoice PDF reprint 409 after a legal edit | CONFIRMED | api/src/pdf/routes.ts:164-177 |
| L2c | `files_select` lets sales/expenses holders read `document` files by id | CONFIRMED | 0064:514-526 |
| L2d | unit price not labelled HT/TTC | CONFIRMED | api/src/pdf/render.ts:123 |
| L3a | expired batches and site stores count as usable in low-stock | CONFIRMED | 0006:440-456 |
| L3b | delivery says `insufficient_stock` not `expired_only` | CONFIRMED | 0028:1166 |
| L3c | `batch_required` missing on 4 ops | CONFIRMED | 0102, 0006:175-189 |
| L3d | `runs.close` accepts a site output location | CONFIRMED | 0027:329 |

## Fixes, grouped by theme

Status filled in after the fixes (see "Fix status" below).

1. **Credit notes and stock returns** — H1, M9a, (supplier side) M5a/M5b/M5d.
2. **Invoice and delivery caps when `salesOrderLineId` is missing** — H2, M1a, M3.
3. **PO bill edit losing the receipt link** — H3, H16, M4a-d, M7b.
4. **CMUP / chantier costs** — H4a (H4b design), H7c/d, H8, H15, M2, M6b, M8, M11a.
5. **VAT summary NULL crash and list totals** — H5a/b (H5c open), H6, H13, H14.
6. **Races, lock order (40P01), missing guards, site read policies** — H7a/b, H9, H10, H11, H12, M10a, M11b/c.

## Fix status

New migrations (numbers 0120+ to stay clear of the open branches' 0103-0110): `0120_gemini_a_sales_fixes`,
`0130_gemini_b_purchasing_fixes`, `0140_gemini_c_stock`, `0141_gemini_c_site_rls`, `0142_gemini_c_production_catalog`.
Each bug got a failing test first (`db/test/gemini-a-*`, `gemini-b-*`, `gemini-c-*`, `api/test/gemini-b-lists`,
`api/test/gemini-c-ops`, web `fournisseurs.test.tsx`), then the fix. Independent Sonnet QA: READY WITH FIXES;
its four Medium points and three Low points were then fixed (same migrations, edited before any deploy).

| Id | Status | How |
|---|---|---|
| H1 | FIXED | `_credit_return_over`: a return is capped at delivered minus already returned (create and post); a delivery whose goods came back cannot be cancelled |
| H2 | FIXED | order item line without an order line: matched to the only line of that item, else `invalid_event`; `post_invoice` no longer auto-delivers it |
| H3 | FIXED | `bills.get` gives receiptLineId / unitId / returnQty / projectId, `receipts.get` gives line ids; edit dropping a link while an unlinked line of the item comes in -> `invalid_event`; links dropped by earlier edits remembered (`dropped_receipt_line_ids`) and checked at confirm; web bill form now sends item, unit, receipt link, return, project back |
| H4a | FIXED | price difference spread over all matched units of the item on the bill |
| H4b | NOT CHANGED (design) | 0079 says the project keeps the receipt price |
| H5a | FIXED | allocation counted from greatest(clearing day and the day it was recorded, document date, allocation day): a declared month no longer changes |
| H5b | FIXED | with H5a dating, a hand release is reversed on its release day (as 0036); no past month moves |
| H5c | NOT CHANGED | unlinked supplier credit notes in settled VAT: accountant's call (they can't be allocated today, M5c) |
| H6 | FIXED | `vatRateBp` nullable |
| H7 | FIXED | `post_stock_movement_once` (clientEventId, step-up); no project on opening/receipt; site adjustment only through the count |
| H8 | FIXED | transfer into a direct site store is used at once and charged to the site; suivi -> direct refused with stock in the store |
| H9 | FIXED | site stores the caller can't see are hidden from locations / stock_levels / stock_movements |
| H10 | FIXED | order locked FOR SHARE in create/post invoice, cancelled order refused at post; close refused while invoiced > delivered |
| H11 | FIXED | item_costs, orders, receipt lines, credit note + invoice locked in id order; 40P01 / 40001 -> 409 `busy`, 57014 -> 503 `busy` |
| H12 | FIXED | lock per (run, step, worker); an event older than one already recorded waits for the office (`past_event`) |
| H13 | FIXED | 1e12-centime caps in the contract and in `_line_amounts` / `_post_stock_movement` |
| H14 | FIXED | credit notes negative, cancelled / rejected / bounced rows not summed |
| H15 | FIXED | base unit / batch rule fixed once the item is used anywhere; product's stock item fixed once it has a run |
| H16 | FIXED | Checker hash includes receipt link and project (bills already approved with a link or project need a new approval) |
| M1a | FIXED | one stored approved line excuses one identical line |
| M1b | NOT FIXED | cosmetic (price-list validity on today) |
| M2 | FIXED | batches suggested after the item cost lock (deliveries, usages) |
| M3 | FIXED | delivery notes locked FOR NO KEY UPDATE |
| M4a-d | FIXED | PO link / status / supplier checks on receipts; `purchase_orders.update` -> `document_linked` not 500 |
| M4e | FALSE | - |
| M5a | NOT FIXED | needs a design: a financial credit doesn't undo the first bill's revaluation; freeing the line would revalue twice |
| M5b | FIXED | supplier `over_credit` also on VAT |
| M5c | NOT FIXED | new feature (apply an unlinked supplier credit note) |
| M5d | FIXED | unit without conversion -> `no_conversion`, receipt line of another item refused |
| M6a | NOT CHANGED (design) | damaged stock in CMUP is documented in 0006; changing it is an accounting decision |
| M6b | FIXED | active damaged location only |
| M6c | NOT CHANGED (design) | - |
| M7a | NOT FIXED | new feature (batch creation for made / opening stock) |
| M7b | FIXED | a known batch keeps the earliest expiry date |
| M8 | FIXED | `runs.get` sums every FEFO movement of a usage |
| M9a | FIXED (part) | credit note qty_base remainder fixed; a delivery that rounds to 0.000 in the order unit is still a clean 400 |
| M9b, M9c | NOT FIXED | ~1 centime / unrealistic VAT share |
| M10a | FIXED | step-up on runs.close, usages.*, set_wage, workers.save/accept, projects.accept, timesheets.validate, guarantees.* |
| M10b | NOT FIXED | retry answers 409, no double effect; needs `*_once` wrappers (follow-up) |
| M11a | FIXED | margin bp clamped |
| M11b | FIXED | per-company lock in `save_price_list` |
| M11c | FIXED (40P01/40001/57014) | 55P03 part FALSE |
| L1-L3 | NOT FIXED | Low; listed for later |
