# MOSAID full audit remediation

12 December 2026 · Engineering and verification report · [Draft PR #572](https://github.com/mrdata007/mosaid/pull/572)

## 1. Implementation Summary

**READY WITH CONDITIONS** for an isolated staging rehearsal. The patch covers all 26 findings. Isolated tests establish the core monetary, stock and attendance examples. The user approved the existing VAT rule for separate invoices. The remaining failures also occurred on main. They affect company copy, payroll ledger activation and a Drive permission check. Section 7 details the release conditions.

| Item | Result |
| --- | --- |
| Original checkout | `feature/plan-3` at `7d11b4f1a7a85fdb3a5d7cc5c7e6e887ca6911fe`. Existing untracked files stayed in place. |
| Implementation | `fix/full-audit-remediation` based on `7cf029ecd9f43499af2309211e61fb3fb38bcf00`, the audited revision and main tip at discovery. The money review follows commit `747171b5`. |
| Finding totals | 26 total · 26 implemented · 26 verified against focused checks · 0 awaiting a business decision · 0 already resolved · 0 blocked from implementation |
| Files | 65 modified and 15 created, including this report and both reconciliation files. Generated logs, test databases and dependencies are excluded. |
| Database | 9 new migrations, 1496 through 1504. No earlier migration changed. |
| Regression coverage | 45 new test declarations including parameterized cases and multi-viewport browser coverage. Existing tests also gained assertions. |
| Delivery | Draft PR #572 is open for review. No merge, deployment, shared migration or historical correction. |

**Financial checks.** Splitting the ten-unit supplier bill into one, two or ten lines left 48,000 centimes in stock, 8,000 posted and 12,000 unposted. The three allocations of 3,333, 3,333 and 3,334 reconciled exactly. Both carton billing paths charged 30,000. The approved per-invoice VAT policy produces a one-centime difference in aggregate VAT. Confirmation time for the 200-line case fell from 1,043.1 ms to 213.7 ms in the observed runs.

The repository had no applicable AGENTS.md at the audited revision. I reviewed PROJECT.md, project conventions, database and migration documentation, package scripts, Vitest and Playwright setup before editing. The original checkout was an older feature branch. The complete application was isolated with its own dependencies. The final inspection found changes only in the scoped application, shared contracts, new migrations, tests and audit documents. The inventory and migration list identify all source and test changes.

## 2. Complete Resolution Matrix

The request specifies S0 for the first wave. S1* and S2* record my priority assignments from the second and third waves. “Verified” means the stated focused checks passed. Section 4 preserves failed runs and retries, including checks outside those focused cases. Links in this table lead to the changed files.

| Finding ID | Severity | Root cause | Implementation | Files changed | Regression test | Status |
| --- | --- | --- | --- | --- | --- | --- |
| BE-01 | S0 | Each match could consume the full on-hand balance. | Allocate disjoint quantities under ordered receipt and item locks. | [1496](../../db/migrations/1496_receipt_allocations.sql#L166) | [supplier-invoices.test.ts](../../db/test/supplier-invoices.test.ts#L447) | Verified |
| BE-02 | S0 | Independent rounding lost the final centime. | Subtract consecutive cumulative receipt values. | [1496](../../db/migrations/1496_receipt_allocations.sql#L181) | [supplier-invoices.test.ts](../../db/test/supplier-invoices.test.ts#L481) | Verified |
| BE-03 | S0 | A rounded selling-unit fraction was multiplied by the carton price. | Price the delivered base quantity against the discounted order amount. | [1499](../../db/migrations/1499_delivery_invoice_allocation.sql#L3) | [delivery-note-invoices.test.ts](../../db/test/delivery-note-invoices.test.ts#L106), [release-top12.spec.ts](../../web/e2e/real-api/release-top12.spec.ts#L83) | Verified |
| BE-04 | S0 | An unfinished second run did not count towards the overlap divisor. | Limit a known open interval to its first 12 hours when dividing overlapping time. | [1497](../../db/migrations/1497_known_work_overlap.sql#L3), [1503](../../db/migrations/1503_bound_open_work_overlap.sql#L11) | [run-close.test.ts](../../db/test/run-close.test.ts#L146) | Verified |
| CONTRACT-01 | S0 | A retried create returned the first committed draft even after edits. | Track original content, reconcile the resulting draft and finish store or price initialization before posting. | [receptions.tsx](../../web/src/apps/achats/receptions.tsx#L167), [receptions.tsx](../../web/src/apps/inventaire/receptions.tsx#L287) | [inventaire.test.tsx](../../web/src/apps/inventaire/__tests__/inventaire.test.tsx#L213), [purchasing-writes.test.ts](../../api/test/purchasing-writes.test.ts#L406), [achats.test.tsx](../../web/src/apps/achats/__tests__/achats.test.tsx#L742) | Verified |
| CONTRACT-02 | S0 | A receipt supplier and its order could diverge after editing. | Validate supplier, order, line and item during draft, edit, posting and matching. | [1498](../../db/migrations/1498_purchase_quantity_and_supplier.sql#L76), [1496](../../db/migrations/1496_receipt_allocations.sql#L228), [receptions.tsx](../../web/src/apps/inventaire/receptions.tsx#L347) | [purchasing.test.ts](../../db/test/purchasing.test.ts#L404) | Verified |
| CONTRACT-03 | S0 | Read mapping and draft serialization omitted the project ID. | Preserve the ID from the bill query through the validated update. | [accounting.ts](../../api/src/registry/accounting.ts#L395), [accounting.ts](../../contract/src/ops/accounting.ts#L162), [fournisseurs.ts](../../web/src/apps/comptabilite/fournisseurs.ts#L149) | [accounting-flow.test.ts](../../api/test/accounting-flow.test.ts#L197), [bill-printed-totals.test.ts](../../web/src/apps/comptabilite/__tests__/bill-printed-totals.test.ts#L55) | Verified |
| CONTRACT-04 | S0 | The marks model reduced days to state and overtime. | Round-trip minutes, overtime, lot, notes, proof and proposal links through editing and replay. | [logic.ts](../../web/src/apps/pointage/logic.ts#L49), [outbox.ts](../../web/src/apps/pointage/outbox.ts#L25), [rollcall.tsx](../../web/src/apps/pointage/rollcall.tsx#L182) | [logic.test.ts](../../web/src/apps/pointage/__tests__/logic.test.ts#L73), [outbox.test.ts](../../web/src/apps/pointage/__tests__/outbox.test.ts#L98) | Verified |
| CONTRACT-05 | S0 | Conversion used more decimals than the stored quantity. | Round positive stock quantities to thousandths before conversion, pricing and receipt. | [1498](../../db/migrations/1498_purchase_quantity_and_supplier.sql#L3), [parse.ts](../../web/src/views/form/parse.ts#L58), [commandes.form.ts](../../web/src/apps/achats/commandes.form.ts#L113), [receptions.tsx](../../web/src/apps/achats/receptions.tsx#L79), [receptions.tsx](../../web/src/apps/inventaire/receptions.tsx#L236), [fournisseurs.ts](../../web/src/apps/comptabilite/fournisseurs.ts#L183) | [purchasing.test.ts](../../db/test/purchasing.test.ts#L404), [parse.test.ts](../../web/src/views/form/__tests__/parse.test.ts#L141), [bill-printed-totals.test.ts](../../web/src/apps/comptabilite/__tests__/bill-printed-totals.test.ts#L170) | Verified |
| BE-08 | S0 | An intervening save could be overwritten by a delayed client. | Check supplied revisions under the sheet lock and preserve legacy saves when omitted. Retain the local version on conflict. | [1500](../../db/migrations/1500_attendance_revision.sql#L3), [attendance.ts](../../api/src/registry/attendance.ts#L47), [attendance.ts](../../contract/src/ops/attendance.ts#L112), [fixtures.ts](../../web/src/apps/pointage/fixtures.ts#L92), [rollcall.tsx](../../web/src/apps/pointage/rollcall.tsx#L182), [ar/pointage.json](../../web/src/i18n/ar/pointage.json#L28), [fr/pointage.json](../../web/src/i18n/fr/pointage.json#L28) | [attendance.concurrent.test.ts](../../db/test/attendance.concurrent.test.ts#L39), [attendance-flow.test.ts](../../api/test/attendance-flow.test.ts#L175), [pointage.test.tsx](../../web/src/apps/pointage/__tests__/pointage.test.tsx#L140), [outbox.test.ts](../../web/src/apps/pointage/__tests__/outbox.test.ts#L115) | Verified |
| BE-05 | S1* | Only the preceding tap was inspected. | Serialize by run, check both neighbours and send competing finishes to office review. | [1501](../../db/migrations/1501_production_event_sequence.sql#L28), [1504](../../db/migrations/1504_review_late_finish.sql#L94) | [production.test.ts](../../db/test/production.test.ts#L628) | Verified |
| BE-06 | S1* | Two creators could both see the delivery as available. | Lock delivery headers and order lines in deterministic order and validate the relationship. | [1499](../../db/migrations/1499_delivery_invoice_allocation.sql#L64) | [delivery-note-invoices.test.ts](../../db/test/delivery-note-invoices.test.ts#L59) | Verified |
| BE-07 | S1* | A page read or failed failure report escaped the per-job boundary. | Handle page loading inside each job and catch its failure-report error before continuing. | [worker.ts](../../api/src/inbox/worker.ts#L105) | [inbox-reader-worker.test.ts](../../api/test/inbox-reader-worker.test.ts#L246) | Verified |
| CONTRACT-06 | S1* | A malformed override took the automatic-calculation branch. | Distinguish blank, invalid and explicit amounts in validation, preview and save. | [fournisseurs.ts](../../web/src/apps/comptabilite/fournisseurs.ts#L187) | [bill-printed-totals.test.ts](../../web/src/apps/comptabilite/__tests__/bill-printed-totals.test.ts#L17), [release-top12.spec.ts](../../web/e2e/real-api/release-top12.spec.ts#L366) | Verified |
| FE-01 | S1* | A late reply deleted whatever occupied a site/day key. | Remove only the matching business key and event ID. | [outbox.ts](../../web/src/apps/pointage/outbox.ts#L80), [events.ts](../../web/src/apps/pointage/events.ts#L32), [rollcall.tsx](../../web/src/apps/pointage/rollcall.tsx#L235) | [outbox.test.ts](../../web/src/apps/pointage/__tests__/outbox.test.ts#L98) | Verified |
| FE-02 | S1* | A swallowed storage exception appeared to be a durable save. | Return persistence success, retain the in-memory draft and show an explicit warning. | [prefs.ts](../../web/src/lib/prefs.ts#L18), [outbox.ts](../../web/src/apps/pointage/outbox.ts#L48), [rollcall.tsx](../../web/src/apps/pointage/rollcall.tsx#L244), [ar/pointage.json](../../web/src/i18n/ar/pointage.json#L28), [fr/pointage.json](../../web/src/i18n/fr/pointage.json#L28) | [outbox.test.ts](../../web/src/apps/pointage/__tests__/outbox.test.ts#L122), [pointage.test.tsx](../../web/src/apps/pointage/__tests__/pointage.test.tsx#L160) | Verified |
| FE-03 | S1* | An in-flight save could erase a newer tap. | Lock the marks, overtime, additions and submission handlers until the operation finishes. | [rollcall.tsx](../../web/src/apps/pointage/rollcall.tsx#L143) | [pointage.test.tsx](../../web/src/apps/pointage/__tests__/pointage.test.tsx#L140) | Verified |
| FE-04 | S1* | Only page one was consulted and a missing ID could select another site. | Fetch all active pages, deduplicate and preserve explicit site selection. | [rollcall.tsx](../../web/src/apps/pointage/rollcall.tsx#L56) | [pointage.test.tsx](../../web/src/apps/pointage/__tests__/pointage.test.tsx#L120) | Verified |
| FE-05 | S1* | Name matching and a single page hid eligible bills. | Use exact supplier ID before totals and pagination, then follow all pages. | [accounting.ts](../../contract/src/ops/accounting.ts#L113), [accounting.ts](../../api/src/registry/accounting.ts#L282), [money.tsx](../../web/src/apps/comptabilite/money.tsx#L690), [fixtures.ts](../../web/src/apps/comptabilite/fixtures.ts#L573) | [supplier-allocation.test.ts](../../web/src/apps/comptabilite/__tests__/supplier-allocation.test.ts#L7), [accounting-flow.test.ts](../../api/test/accounting-flow.test.ts#L162) | Verified |
| PERF-01 | S2* | Repeated quantity conversion and per-line aggregate scans grew quadratically. | Materialize converted rows, aggregate by receipt and use ordered window totals. | [1496](../../db/migrations/1496_receipt_allocations.sql#L166) | [supplier-invoices.test.ts](../../db/test/supplier-invoices.test.ts#L447) | Verified |
| CONTRACT-07 | S2* | Reorder used gross receipts after returns. | Share net received quantity across remaining, over-receipt and open-supply calculations. | [1502](../../db/migrations/1502_purchase_replacement_balance.sql#L3) | [po-remaining-returns.test.ts](../../db/test/po-remaining-returns.test.ts#L49) | Verified |
| CONTRACT-08 | S2* | The UI compared selling units with base-unit stock. | Expose the factor and persisted base quantities. Normalize the typed quantity once for preview and submission. | [sales.ts](../../api/src/registry/sales.ts#L409), [invoicing.ts](../../api/src/registry/invoicing.ts#L121), [invoicing.ts](../../contract/src/ops/invoicing.ts#L63), [sales.ts](../../contract/src/ops/sales.ts#L264), [livraison.logic.ts](../../web/src/apps/ventes/livraison.logic.ts#L22), [livraison.dialog.tsx](../../web/src/apps/ventes/livraison.dialog.tsx#L56), [factures.deliver.tsx](../../web/src/apps/ventes/factures.deliver.tsx#L57), [livraisons.tsx](../../web/src/apps/inventaire/livraisons.tsx#L243), [short-stock.tsx](../../web/src/apps/inventaire/short-stock.tsx#L17), [stock-by-store.tsx](../../web/src/apps/inventaire/stock-by-store.tsx#L65), [parse.ts](../../web/src/views/form/parse.ts#L58) | [livraison.test.tsx](../../web/src/apps/ventes/__tests__/livraison.test.tsx#L72), [inventaire.test.tsx](../../web/src/apps/inventaire/__tests__/inventaire.test.tsx#L1041), [parse.test.ts](../../web/src/views/form/__tests__/parse.test.ts#L141) | Verified |
| FE-06 | S2* | Filtering the first 30 results on the device lost the correct supplier. | Pass the supplier with the reference query and show loading, empty and retry states. | [accounting.ts](../../api/src/registry/accounting.ts#L282), [accounting.ts](../../contract/src/ops/accounting.ts#L113), [bills.dialogs.tsx](../../web/src/apps/comptabilite/bills.dialogs.tsx#L292), [fixtures.ts](../../web/src/apps/comptabilite/fixtures.ts#L573), [ar/compta.json](../../web/src/i18n/ar/compta.json#L428), [fr/compta.json](../../web/src/i18n/fr/compta.json#L408) | [fournisseurs.test.tsx](../../web/src/apps/comptabilite/__tests__/fournisseurs.test.tsx#L651) | Verified |
| FE-07 | S2* | Focus could land outside loading or changing dialogs. | Use a labelled fallback, visible enabled controls, wrapping Tab, modal stacking and focus restoration. | [Dialog.tsx](../../web/src/views/dialog/Dialog.tsx#L9) | [focus.test.tsx](../../web/src/views/dialog/__tests__/focus.test.tsx#L6), [audit-dialog.spec.ts](../../web/e2e/audit-dialog.spec.ts#L10) | Verified |
| FE-08 | S2* | A hung fetch or body read could block a mutation indefinitely. | Apply a configurable deadline and caller cancellation to the shared HTTP transport. | [transport.ts](../../web/src/api/transport.ts#L17), [client.ts](../../web/src/api/client.ts#L28), [query.ts](../../web/src/api/query.ts#L26), [states.tsx](../../web/src/views/states/states.tsx#L49), [ar/common.json](../../web/src/i18n/ar/common.json#L39), [fr/common.json](../../web/src/i18n/fr/common.json#L39) | [client.test.ts](../../web/src/api/__tests__/client.test.ts#L217) | Verified |
| FE-09 | S2* | Completed writes retained IDs in module maps. | Release only the matching completed event after its last required step. | [commandes.form.ts](../../web/src/apps/achats/commandes.form.ts#L195), [fournisseurs.ts](../../web/src/apps/comptabilite/fournisseurs.ts#L370), [bills.dialogs.tsx](../../web/src/apps/comptabilite/bills.dialogs.tsx#L134), [receptions.tsx](../../web/src/apps/inventaire/receptions.tsx#L287), [retours.tsx](../../web/src/apps/inventaire/retours.tsx#L190), [factures.form.ts](../../web/src/apps/ventes/factures.form.ts#L310), [events.ts](../../web/src/apps/pointage/events.ts#L43), [outbox.ts](../../web/src/apps/pointage/outbox.ts#L80) | [connections.test.ts](../../web/src/apps/comptabilite/__tests__/connections.test.ts#L151), [inventaire.test.tsx](../../web/src/apps/inventaire/__tests__/inventaire.test.tsx#L770) | Verified |

## 3. Technical Changes

### BE-01 · Stock revaluation

Each match could consume the full on-hand balance. Allocate disjoint quantities under ordered receipt and item locks. The original movement basis, item attribution and unposted reason remain in force. Confirmed matches occupy the prefix. The public signature is unchanged.

**Implementation**  [`db/migrations/1496_receipt_allocations.sql:166,181,353,375`](../../db/migrations/1496_receipt_allocations.sql#L166)

**Verification**  A receipt of 10 worth 100,000, followed by a six-unit issue and a 120,000 bill, leaves four units at 48,000. One, two and ten lines post 8,000 in total and leave 12,000 explicit. Separate bills for three and seven units post 6,000 and 2,000. [`db/test/supplier-invoices.test.ts:447,465`](../../db/test/supplier-invoices.test.ts#L447)

### BE-02 · Receipt residuals

Independent rounding lost the final centime. Subtract consecutive cumulative receipt values. PostgreSQL numeric division carries fractional centimes forward in receipt position order. Earlier confirmed documents remain immutable.

**Implementation**  [`db/migrations/1496_receipt_allocations.sql:181,352`](../../db/migrations/1496_receipt_allocations.sql#L181)

**Verification**  A 10,000 receipt billed as 3,333 + 3,333 + 3,334 reconciles both in one bill and in three. [`db/test/supplier-invoices.test.ts:481`](../../db/test/supplier-invoices.test.ts#L481)

### BE-03 · Mixed delivery units

A rounded selling-unit fraction was multiplied by the carton price. Price the delivered base quantity against the discounted order amount. Net posted returns reduce delivered quantity. Two nullable columns preserve the offset and previous allocated amount for validation. Old rows keep their existing validation. Per-rate VAT remains a document control. See the decision in section 7.

**Implementation**  [`db/migrations/1499_delivery_invoice_allocation.sql:3,11,144,194,248,279`](../../db/migrations/1499_delivery_invoice_allocation.sql#L3)

**Verification**  Three separate pieces total 30,000 TTC, including when grouped. Replacing a cancelled middle allocation of a discounted carton restores 10,000 TTC. The combined document has VAT 5,000. Three independently rounded documents have VAT 5,001. The user chose to retain per-invoice VAT rounding. A returned piece on a discounted 10,000 carton leaves two pieces invoiced at 6,667 TTC with 1,111 VAT. [`db/test/delivery-note-invoices.test.ts:106,143,162,178`](../../db/test/delivery-note-invoices.test.ts#L106), [`web/e2e/real-api/release-top12.spec.ts:83,127,265,316,325,334`](../../web/e2e/real-api/release-top12.spec.ts#L83)

### BE-04 · Known labour overlap

An unfinished second run did not count towards the overlap divisor. Limit a known open interval to its first 12 hours when dividing overlapping time. Pending review is excluded. A missing end cannot earn minutes. Existing as-of visibility and closed-run accounting stay intact.

**Implementation**  [`db/migrations/1497_known_work_overlap.sql:3,39,66,80`](../../db/migrations/1497_known_work_overlap.sql#L3), [`db/migrations/1503_bound_open_work_overlap.sql:11,20,29,68,78,85`](../../db/migrations/1503_bound_open_work_overlap.sql#L11)

**Verification**  A 30-minute stagger over two 90-minute runs leaves each at 60 allocated minutes and 6,000 centimes. The still-open run cannot close. For an 08:00–12:00 shift, a start 24 or 12 hours earlier leaves 240 minutes. A start 10 hours earlier expires at 10:00 and leaves 180 minutes. A start one hour earlier leaves 120. The tests check live project costs, frozen minutes and daily costs. [`db/test/run-close.test.ts:146,455,478`](../../db/test/run-close.test.ts#L146)

### CONTRACT-01 · Receipt retries

A retried create returned the first committed draft even after edits. Track original content, reconcile the resulting draft and finish store or price initialization before posting. The server still replays the original receipt ID. Changes require purchase management rights. A caller lacking that right can open the existing draft, without posting stale quantities.

**Implementation**  [`web/src/apps/achats/receptions.tsx:167,200,213,245`](../../web/src/apps/achats/receptions.tsx#L167), [`web/src/apps/inventaire/receptions.tsx:287,305,327,344`](../../web/src/apps/inventaire/receptions.tsx#L287)

**Verification**  A lost response after five units is followed by an explicit update to two and a repeated post. The stock increase is two. A failed price update reuses the same draft and update identity. The PO component also verifies that a lost five-unit response, followed by an edit to two, produces exactly one posted two-unit receipt. [`web/src/apps/inventaire/__tests__/inventaire.test.tsx:213,770`](../../web/src/apps/inventaire/__tests__/inventaire.test.tsx#L213), [`api/test/purchasing-writes.test.ts:406`](../../api/test/purchasing-writes.test.ts#L406), [`web/src/apps/achats/__tests__/achats.test.tsx:742`](../../web/src/apps/achats/__tests__/achats.test.tsx#L742)

### CONTRACT-02 · Linked suppliers

A receipt supplier and its order could diverge after editing. Validate supplier, order, line and item during draft, edit, posting and matching. Linked orders make the supplier field read-only. Existing inconsistent drafts need review. There is no repair of posted data.

**Implementation**  [`db/migrations/1498_purchase_quantity_and_supplier.sql:76,299,372,461`](../../db/migrations/1498_purchase_quantity_and_supplier.sql#L76), [`db/migrations/1496_receipt_allocations.sql:228`](../../db/migrations/1496_receipt_allocations.sql#L228), [`web/src/apps/inventaire/receptions.tsx:347,559`](../../web/src/apps/inventaire/receptions.tsx#L347)

**Verification**  Cross-supplier creation and header edits are refused. Posting rechecks the link. Valid linked receipt and invoice paths retain the original supplier. [`db/test/purchasing.test.ts:404`](../../db/test/purchasing.test.ts#L404)

### CONTRACT-03 · Service costs

Read mapping and draft serialization omitted the project ID. Preserve the ID from the bill query through the validated update. The optional read field fits older responses. Existing write and actual-cost functions already accept the project. No new column.

**Implementation**  [`api/src/registry/accounting.ts:395`](../../api/src/registry/accounting.ts#L395), [`contract/src/ops/accounting.ts:162`](../../contract/src/ops/accounting.ts#L162), [`web/src/apps/comptabilite/fournisseurs.ts:149,250,278`](../../web/src/apps/comptabilite/fournisseurs.ts#L149)

**Verification**  A description-only edit followed by approval and confirmation leaves 25,000 in project actuals. The component round trip retains the service project. [`api/test/accounting-flow.test.ts:197`](../../api/test/accounting-flow.test.ts#L197), [`web/src/apps/comptabilite/__tests__/bill-printed-totals.test.ts:55`](../../web/src/apps/comptabilite/__tests__/bill-printed-totals.test.ts#L55)

### CONTRACT-04 · Attendance metadata

The marks model reduced days to state and overtime. Round-trip minutes, overtime, lot, notes, proof and proposal links through editing and replay. The API still accepts one identity per day. The server resolves an accepted proposal to its employee. Queued metadata is private device data.

**Implementation**  [`web/src/apps/pointage/logic.ts:49,107,130,141`](../../web/src/apps/pointage/logic.ts#L49), [`web/src/apps/pointage/outbox.ts:25,108`](../../web/src/apps/pointage/outbox.ts#L25), [`web/src/apps/pointage/rollcall.tsx:182,221,235`](../../web/src/apps/pointage/rollcall.tsx#L182)

**Verification**  An unrelated employee edit preserves the other row. Reload restores an accepted proposal to its employee card. The queued proof path and revision are forwarded. [`web/src/apps/pointage/__tests__/logic.test.ts:73,219`](../../web/src/apps/pointage/__tests__/logic.test.ts#L73), [`web/src/apps/pointage/__tests__/outbox.test.ts:98`](../../web/src/apps/pointage/__tests__/outbox.test.ts#L98)

### CONTRACT-05 · Purchase precision

Conversion used more decimals than the stored quantity. Round positive stock quantities to thousandths before conversion, pricing and receipt. The web parser avoids floating-point half-step errors. SQL remains authoritative. No stored factor or historic quantity changes.

**Implementation**  [`db/migrations/1498_purchase_quantity_and_supplier.sql:3,31,76,176`](../../db/migrations/1498_purchase_quantity_and_supplier.sql#L3), [`web/src/views/form/parse.ts:58`](../../web/src/views/form/parse.ts#L58), [`web/src/apps/achats/commandes.form.ts:113,174`](../../web/src/apps/achats/commandes.form.ts#L113), [`web/src/apps/achats/receptions.tsx:79,97`](../../web/src/apps/achats/receptions.tsx#L79), [`web/src/apps/inventaire/receptions.tsx:236,250,276`](../../web/src/apps/inventaire/receptions.tsx#L236), [`web/src/apps/comptabilite/fournisseurs.ts:183,274,363`](../../web/src/apps/comptabilite/fournisseurs.ts#L183)

**Verification**  1.2344 becomes 1.234, 1.2345 becomes 1.235 and 0.0004 rounds to zero and is refused as a purchase quantity. Decimal-script tests include Arabic and Persian digits. [`db/test/purchasing.test.ts:404`](../../db/test/purchasing.test.ts#L404), [`web/src/views/form/__tests__/parse.test.ts:141`](../../web/src/views/form/__tests__/parse.test.ts#L141), [`web/src/apps/comptabilite/__tests__/bill-printed-totals.test.ts:170`](../../web/src/apps/comptabilite/__tests__/bill-printed-totals.test.ts#L170)

### BE-08 · Attendance conflicts

An intervening save could be overwritten by a delayed client. Check supplied revisions under the sheet lock and preserve legacy saves when omitted. Retain the local version on conflict. Existing sheets start at one. Creation expects zero. An omitted revision selects the six-argument function and its original event hash so an older browser can still update a draft. Explicit zero uses the revision-aware overload and cannot overwrite an existing draft. Coordinate client rollout and restrict direct database access.

**Implementation**  [`db/migrations/1500_attendance_revision.sql:3,25,71,172`](../../db/migrations/1500_attendance_revision.sql#L3), [`api/src/registry/attendance.ts:47,49,60,67`](../../api/src/registry/attendance.ts#L47), [`contract/src/ops/attendance.ts:112,182,193`](../../contract/src/ops/attendance.ts#L112), [`web/src/apps/pointage/fixtures.ts:92,319,479,492`](../../web/src/apps/pointage/fixtures.ts#L92), [`web/src/apps/pointage/rollcall.tsx:182,201,237,263,332`](../../web/src/apps/pointage/rollcall.tsx#L182), [`web/src/i18n/ar/pointage.json:28,66`](../../web/src/i18n/ar/pointage.json#L28), [`web/src/i18n/fr/pointage.json:28,66`](../../web/src/i18n/fr/pointage.json#L28)

**Verification**  Two transactions try to replace revision one. Only one succeeds. A stale signature is refused. A legacy re-save updates the same sheet exactly once even on replay. Local edits survive and the user can reload the server version or explicitly keep the local version. [`db/test/attendance.concurrent.test.ts:39`](../../db/test/attendance.concurrent.test.ts#L39), [`api/test/attendance-flow.test.ts:175,453`](../../api/test/attendance-flow.test.ts#L175), [`web/src/apps/pointage/__tests__/pointage.test.tsx:140`](../../web/src/apps/pointage/__tests__/pointage.test.tsx#L140), [`web/src/apps/pointage/__tests__/outbox.test.ts:115`](../../web/src/apps/pointage/__tests__/outbox.test.ts#L115)

### BE-05 · Production sequence

Only the preceding tap was inspected. Serialize by run, check both neighbours and send competing finishes to office review. Replay is checked again under lock. Only an undecided complementary event in the same gap is reclassified. Existing review reasons and closed-run rules apply.

**Implementation**  [`db/migrations/1501_production_event_sequence.sql:28,35,48,69,92`](../../db/migrations/1501_production_event_sequence.sql#L28), [`db/migrations/1504_review_late_finish.sql:94,96`](../../db/migrations/1504_review_late_finish.sql#L94)

**Verification**  An earlier duplicate start stays out of the live sequence. A missing finish can be paired before the next start. An 08:00 start followed by a 17:00 finish and then a noon finish puts the new finish in `past_event` review. Closure waits for the decision. Acceptance freezes 240 minutes and rejection preserves 540. [`db/test/production.test.ts:628,656`](../../db/test/production.test.ts#L628)

### BE-06 · Concurrent delivery invoices

Two creators could both see the delivery as available. Lock delivery headers and order lines in deterministic order and validate the relationship. The same order-policy ceiling applies. A return reduces the net billable quantity. Existing live duplicates require review.

**Implementation**  [`db/migrations/1499_delivery_invoice_allocation.sql:64,90,99,186`](../../db/migrations/1499_delivery_invoice_allocation.sql#L64)

**Verification**  Two independent transactions with spare order quantity yield one live draft and one document_linked refusal. Draft cancellation releases the claim. [`db/test/delivery-note-invoices.test.ts:59,120`](../../db/test/delivery-note-invoices.test.ts#L59)

### BE-07 · Inbox isolation

A page read or failed failure report escaped the per-job boundary. Handle page loading inside each job and catch its failure-report error before continuing. The existing paid-attempt accounting and claim timeout remain in place. If reporting is unavailable, the failed claim still needs recovery after its lease.

**Implementation**  [`api/src/inbox/worker.ts:105,109,219`](../../api/src/inbox/worker.ts#L105)

**Verification**  Injected page-load and reporting failures leave the next claimed document processable. Reader, processing and paid-read retry tests run with this suite. [`api/test/inbox-reader-worker.test.ts:246`](../../api/test/inbox-reader-worker.test.ts#L246)

### CONTRACT-06 · Manual VAT

A malformed override took the automatic-calculation branch. Distinguish blank, invalid and explicit amounts in validation, preview and save. Reuses the existing localized field validation and the existing money grammar. Printed values and explicit zero retain their meaning. No schema change.

**Implementation**  [`web/src/apps/comptabilite/fournisseurs.ts:187,192,363,564,684`](../../web/src/apps/comptabilite/fournisseurs.ts#L187)

**Verification**  Blank, zero and 15,03 remain distinct. Negative, malformed, alphabetic and over-precision amounts fail on current and historical lines. [`web/src/apps/comptabilite/__tests__/bill-printed-totals.test.ts:17,55`](../../web/src/apps/comptabilite/__tests__/bill-printed-totals.test.ts#L17), [`web/e2e/real-api/release-top12.spec.ts:366,387`](../../web/e2e/real-api/release-top12.spec.ts#L366)

### FE-01 · Outbox acknowledgement

A late reply deleted whatever occupied a site/day key. Remove only the matching business key and event ID. Event cleanup is conditional. Confirmed events can be replayed safely if a device fails while writing the acknowledgement.

**Implementation**  [`web/src/apps/pointage/outbox.ts:80,108`](../../web/src/apps/pointage/outbox.ts#L80), [`web/src/apps/pointage/events.ts:32,43`](../../web/src/apps/pointage/events.ts#L32), [`web/src/apps/pointage/rollcall.tsx:235`](../../web/src/apps/pointage/rollcall.tsx#L235)

**Verification**  A newer queued replacement survives both a delayed success and a delayed refusal, including reload. [`web/src/apps/pointage/__tests__/outbox.test.ts:98`](../../web/src/apps/pointage/__tests__/outbox.test.ts#L98)

### FE-02 · Offline storage

A swallowed storage exception appeared to be a durable save. Return persistence success, retain the in-memory draft and show an explicit warning. Other preference callers keep the void API. Memory-only edits cannot survive a page reload. No server write is claimed.

**Implementation**  [`web/src/lib/prefs.ts:18,23,29`](../../web/src/lib/prefs.ts#L18), [`web/src/apps/pointage/outbox.ts:48,60,76`](../../web/src/apps/pointage/outbox.ts#L48), [`web/src/apps/pointage/rollcall.tsx:244,275,417`](../../web/src/apps/pointage/rollcall.tsx#L244), [`web/src/i18n/ar/pointage.json:28`](../../web/src/i18n/ar/pointage.json#L28), [`web/src/i18n/fr/pointage.json:28`](../../web/src/i18n/fr/pointage.json#L28)

**Verification**  Quota and unavailable storage simulations retain the mark and allow retry. The success message is absent on storage failure. [`web/src/apps/pointage/__tests__/outbox.test.ts:122`](../../web/src/apps/pointage/__tests__/outbox.test.ts#L122), [`web/src/apps/pointage/__tests__/pointage.test.tsx:160`](../../web/src/apps/pointage/__tests__/pointage.test.tsx#L160)

### FE-03 · Edits during submission

An in-flight save could erase a newer tap. Lock the marks, overtime, additions and submission handlers until the operation finishes. No API contract change for disabling controls. The sheet revision separately protects a signature from another device.

**Implementation**  [`web/src/apps/pointage/rollcall.tsx:143,217,257,293,311,330`](../../web/src/apps/pointage/rollcall.tsx#L143)

**Verification**  A held save promise and rapid double tap leave one submission and the original mark. Controls re-enable after completion. The sign flow uses the same guard. [`web/src/apps/pointage/__tests__/pointage.test.tsx:140`](../../web/src/apps/pointage/__tests__/pointage.test.tsx#L140)

### FE-04 · Site selection

Only page one was consulted and a missing ID could select another site. Fetch all active pages, deduplicate and preserve explicit site selection. The existing site visibility guard remains authoritative. The default site is used only without an explicit site parameter.

**Implementation**  [`web/src/apps/pointage/rollcall.tsx:56,72,374,386,396`](../../web/src/apps/pointage/rollcall.tsx#L56)

**Verification**  The 81st site opens correctly. An unavailable explicit ID issues no attendance-sheet read for a different site. [`web/src/apps/pointage/__tests__/pointage.test.tsx:120`](../../web/src/apps/pointage/__tests__/pointage.test.tsx#L120)

### FE-05 · Supplier payments

Name matching and a single page hid eligible bills. Use exact supplier ID before totals and pagination, then follow all pages. The new filter is optional. Existing search, confirmed/unpaid criteria, company scope and permissions still apply.

**Implementation**  [`contract/src/ops/accounting.ts:113`](../../contract/src/ops/accounting.ts#L113), [`api/src/registry/accounting.ts:282,359`](../../api/src/registry/accounting.ts#L282), [`web/src/apps/comptabilite/money.tsx:690,711,717`](../../web/src/apps/comptabilite/money.tsx#L690), [`web/src/apps/comptabilite/fixtures.ts:573`](../../web/src/apps/comptabilite/fixtures.ts#L573)

**Verification**  The loader returns all 125 unpaid documents for the requested supplier. The API returns zero rows and zero total for a nonmatching ID. [`web/src/apps/comptabilite/__tests__/supplier-allocation.test.ts:7`](../../web/src/apps/comptabilite/__tests__/supplier-allocation.test.ts#L7), [`api/test/accounting-flow.test.ts:162`](../../api/test/accounting-flow.test.ts#L162)

### PERF-01 · Supplier invoice scaling

Repeated quantity conversion and per-line aggregate scans grew quadratically. Materialize converted rows, aggregate by receipt and use ordered window totals. Reuses the same calculation in validation and posting. No persistent cache or application-level locks.

**Implementation**  [`db/migrations/1496_receipt_allocations.sql:166,181,204,245,353`](../../db/migrations/1496_receipt_allocations.sql#L166)

**Verification**  The same invoice sizes and financial assertions were run before and after the change. Section 6 lists the observed timings. [`db/test/supplier-invoices.test.ts:447`](../../db/test/supplier-invoices.test.ts#L447)

### CONTRACT-07 · Open purchase quantities

Reorder used gross receipts after returns. Share net received quantity across remaining, over-receipt and open-supply calculations. Excludes the active receipt during posting. No supplier return or credit note is rewritten.

**Implementation**  [`db/migrations/1502_purchase_replacement_balance.sql:3,15,51,75`](../../db/migrations/1502_purchase_replacement_balance.sql#L3)

**Verification**  A pending replacement remains on order. A confirmed credit offsets the corresponding obligation, including partial settlement. [`db/test/po-remaining-returns.test.ts:49`](../../db/test/po-remaining-returns.test.ts#L49)

### CONTRACT-08 · Delivery availability

The UI compared selling units with base-unit stock. Expose the factor and persisted base quantities. Normalize the typed quantity once for preview and submission. The additional response fields are optional for older clients. Posted base quantities are authoritative. A preview cannot reserve stock or override batch checks.

**Implementation**  [`api/src/registry/sales.ts:409`](../../api/src/registry/sales.ts#L409), [`api/src/registry/invoicing.ts:121,125,310,318`](../../api/src/registry/invoicing.ts#L121), [`contract/src/ops/invoicing.ts:63,233`](../../contract/src/ops/invoicing.ts#L63), [`contract/src/ops/sales.ts:264`](../../contract/src/ops/sales.ts#L264), [`web/src/apps/ventes/livraison.logic.ts:22,34,39`](../../web/src/apps/ventes/livraison.logic.ts#L22), [`web/src/apps/ventes/livraison.dialog.tsx:56`](../../web/src/apps/ventes/livraison.dialog.tsx#L56), [`web/src/apps/ventes/factures.deliver.tsx:57,116`](../../web/src/apps/ventes/factures.deliver.tsx#L57), [`web/src/apps/inventaire/livraisons.tsx:243`](../../web/src/apps/inventaire/livraisons.tsx#L243), [`web/src/apps/inventaire/short-stock.tsx:17,30,60`](../../web/src/apps/inventaire/short-stock.tsx#L17), [`web/src/apps/inventaire/stock-by-store.tsx:65,72,98`](../../web/src/apps/inventaire/stock-by-store.tsx#L65), [`web/src/views/form/parse.ts:58`](../../web/src/views/form/parse.ts#L58)

**Verification**  Cartons, Arabic digits, blank, zero and decimal inputs use the same quantity for the preview and the plan. A loaded empty stock result differs from a pending query. [`web/src/apps/ventes/__tests__/livraison.test.tsx:72`](../../web/src/apps/ventes/__tests__/livraison.test.tsx#L72), [`web/src/apps/inventaire/__tests__/inventaire.test.tsx:1041`](../../web/src/apps/inventaire/__tests__/inventaire.test.tsx#L1041), [`web/src/views/form/__tests__/parse.test.ts:141`](../../web/src/views/form/__tests__/parse.test.ts#L141)

### FE-06 · Original credit invoice

Filtering the first 30 results on the device lost the correct supplier. Pass the supplier with the reference query and show loading, empty and retry states. Uses the same optional exact supplier filter as allocation. The confirmation control still checks the original.

**Implementation**  [`api/src/registry/accounting.ts:282,359`](../../api/src/registry/accounting.ts#L282), [`contract/src/ops/accounting.ts:113`](../../contract/src/ops/accounting.ts#L113), [`web/src/apps/comptabilite/bills.dialogs.tsx:292,294,338`](../../web/src/apps/comptabilite/bills.dialogs.tsx#L292), [`web/src/apps/comptabilite/fixtures.ts:573`](../../web/src/apps/comptabilite/fixtures.ts#L573), [`web/src/i18n/ar/compta.json:428`](../../web/src/i18n/ar/compta.json#L428), [`web/src/i18n/fr/compta.json:408`](../../web/src/i18n/fr/compta.json#L408)

**Verification**  A single correct invoice is selectable behind 40 other suppliers sharing a reference. Changing an empty query to a match clears the stale selection. [`web/src/apps/comptabilite/__tests__/fournisseurs.test.tsx:651`](../../web/src/apps/comptabilite/__tests__/fournisseurs.test.tsx#L651)

### FE-07 · Dialog keyboard access

Focus could land outside loading or changing dialogs. Use a labelled fallback, visible enabled controls, wrapping Tab, modal stacking and focus restoration. The topmost business dialog yields to the separate step-up prompt. The existing translated close name and calling screen’s close guard are preserved.

**Implementation**  [`web/src/views/dialog/Dialog.tsx:9,42,65,74,92`](../../web/src/views/dialog/Dialog.tsx#L9)

**Verification**  Component checks cover loading, removal, hidden and disabled fields, focus deflection and the separate PIN dialog. Chrome covers both languages, 1280, 820 and 390 CSS pixels, Escape and return focus. [`web/src/views/dialog/__tests__/focus.test.tsx:6,40`](../../web/src/views/dialog/__tests__/focus.test.tsx#L6), [`web/e2e/audit-dialog.spec.ts:10`](../../web/e2e/audit-dialog.spec.ts#L10)

### FE-08 · Transport deadlines

A hung fetch or body read could block a mutation indefinitely. Apply a configurable deadline and caller cancellation to the shared HTTP transport. Defaults are 30 seconds and 120 seconds for uploads. Timeout and cancellation remain network failures with distinct detail. No automatic mutation retry was added. Explicit PIN retry is preserved.

**Implementation**  [`web/src/api/transport.ts:17,40,52`](../../web/src/api/transport.ts#L17), [`web/src/api/client.ts:28,53,70,87`](../../web/src/api/client.ts#L28), [`web/src/api/query.ts:26,103,119`](../../web/src/api/query.ts#L26), [`web/src/views/states/states.tsx:49,53`](../../web/src/views/states/states.tsx#L49), [`web/src/i18n/ar/common.json:39`](../../web/src/i18n/ar/common.json#L39), [`web/src/i18n/fr/common.json:39`](../../web/src/i18n/fr/common.json#L39)

**Verification**  Tests abort an unanswered mutation exactly once, bound a stalled body, separate upload time and cancel during credential lookup before dispatch. [`web/src/api/__tests__/client.test.ts:217`](../../web/src/api/__tests__/client.test.ts#L217)

### FE-09 · Mutation identity lifetime

Completed writes retained IDs in module maps. Release only the matching completed event after its last required step. Unresolved operations deliberately retain identity for a safe retry. Generic money and stock permissions are unchanged.

**Implementation**  [`web/src/apps/achats/commandes.form.ts:195`](../../web/src/apps/achats/commandes.form.ts#L195), [`web/src/apps/comptabilite/fournisseurs.ts:370,468`](../../web/src/apps/comptabilite/fournisseurs.ts#L370), [`web/src/apps/comptabilite/bills.dialogs.tsx:134,148`](../../web/src/apps/comptabilite/bills.dialogs.tsx#L134), [`web/src/apps/inventaire/receptions.tsx:287,327,344`](../../web/src/apps/inventaire/receptions.tsx#L287), [`web/src/apps/inventaire/retours.tsx:190`](../../web/src/apps/inventaire/retours.tsx#L190), [`web/src/apps/ventes/factures.form.ts:310`](../../web/src/apps/ventes/factures.form.ts#L310), [`web/src/apps/pointage/events.ts:43`](../../web/src/apps/pointage/events.ts#L43), [`web/src/apps/pointage/outbox.ts:80`](../../web/src/apps/pointage/outbox.ts#L80)

**Verification**  Repeated PO and bill submissions retain ambiguous IDs and release successes. A partial receipt keeps its draft and update IDs until initialization completes. [`web/src/apps/comptabilite/__tests__/connections.test.ts:151`](../../web/src/apps/comptabilite/__tests__/connections.test.ts#L151), [`web/src/apps/inventaire/__tests__/inventaire.test.tsx:770`](../../web/src/apps/inventaire/__tests__/inventaire.test.tsx#L770)

### File inventory

Each line number below is a change location in the working copy. New migrations are listed in section 5. The companion [reconciliation review](reconciliation.md) and [read-only SQL](reconciliation.sql) are separate deliverables.

| Path | Change | Lines |
| --- | --- | --- |
| [`api/src/inbox/worker.ts`](../../api/src/inbox/worker.ts) | Modified | 105, 109, 219 |
| [`api/src/registry/accounting.ts`](../../api/src/registry/accounting.ts) | Modified | 282, 359, 395 |
| [`api/src/registry/attendance.ts`](../../api/src/registry/attendance.ts) | Modified | 47, 60, 67 |
| [`api/src/registry/invoicing.ts`](../../api/src/registry/invoicing.ts) | Modified | 121, 125, 310, 318 |
| [`api/src/registry/sales.ts`](../../api/src/registry/sales.ts) | Modified | 409 |
| [`api/test/accounting-flow.test.ts`](../../api/test/accounting-flow.test.ts) | Modified | 162, 197 |
| [`api/test/attendance-flow.test.ts`](../../api/test/attendance-flow.test.ts) | Modified | 175, 453 |
| [`api/test/inbox-reader-worker.test.ts`](../../api/test/inbox-reader-worker.test.ts) | Modified | 246 |
| [`api/test/purchasing-writes.test.ts`](../../api/test/purchasing-writes.test.ts) | Modified | 405 |
| [`contract/src/ops/accounting.ts`](../../contract/src/ops/accounting.ts) | Modified | 113, 162 |
| [`contract/src/ops/attendance.ts`](../../contract/src/ops/attendance.ts) | Modified | 112, 182, 193 |
| [`contract/src/ops/invoicing.ts`](../../contract/src/ops/invoicing.ts) | Modified | 63, 233 |
| [`contract/src/ops/sales.ts`](../../contract/src/ops/sales.ts) | Modified | 264 |
| [`db/test/attendance.concurrent.test.ts`](../../db/test/attendance.concurrent.test.ts) | Modified | 39 |
| [`db/test/delivery-note-invoices.test.ts`](../../db/test/delivery-note-invoices.test.ts) | Modified | 5, 29, 32, 105 |
| [`db/test/po-remaining-returns.test.ts`](../../db/test/po-remaining-returns.test.ts) | Modified | 49 |
| [`db/test/production.test.ts`](../../db/test/production.test.ts) | Modified | 628, 656 |
| [`db/test/purchasing.test.ts`](../../db/test/purchasing.test.ts) | Modified | 404 |
| [`db/test/run-close.test.ts`](../../db/test/run-close.test.ts) | Modified | 455, 478 |
| [`db/test/supplier-invoices.test.ts`](../../db/test/supplier-invoices.test.ts) | Modified | 131, 135, 141, 446 |
| [`docs/audit/reconciliation.md`](../../docs/audit/reconciliation.md) | Added | Full file |
| [`docs/audit/reconciliation.sql`](../../docs/audit/reconciliation.sql) | Added | Full file |
| [`web/e2e/audit-dialog.spec.ts`](../../web/e2e/audit-dialog.spec.ts) | Added | Full file |
| [`web/e2e/real-api/release-top12.spec.ts`](../../web/e2e/real-api/release-top12.spec.ts) | Modified | 83, 126, 130, 265, 316, 325, 334, 366, 387 |
| [`web/src/api/__tests__/client.test.ts`](../../web/src/api/__tests__/client.test.ts) | Modified | 5, 217 |
| [`web/src/api/client.ts`](../../web/src/api/client.ts) | Modified | 28, 53, 70, 87, 92, 99 |
| [`web/src/api/query.ts`](../../web/src/api/query.ts) | Modified | 26, 103, 119, 122 |
| [`web/src/api/transport.ts`](../../web/src/api/transport.ts) | Modified | 5, 17, 20, 40, 52, 68, 87, 97 |
| [`web/src/apps/achats/__tests__/achats.test.tsx`](../../web/src/apps/achats/__tests__/achats.test.tsx) | Modified | 741 |
| [`web/src/apps/achats/commandes.form.ts`](../../web/src/apps/achats/commandes.form.ts) | Modified | 26, 113, 149, 174, 195 |
| [`web/src/apps/achats/receptions.tsx`](../../web/src/apps/achats/receptions.tsx) | Modified | 20, 79, 97, 110, 167, 181, 200, 213 |
| [`web/src/apps/comptabilite/__tests__/bill-printed-totals.test.ts`](../../web/src/apps/comptabilite/__tests__/bill-printed-totals.test.ts) | Modified | 17, 55, 169 |
| [`web/src/apps/comptabilite/__tests__/connections.test.ts`](../../web/src/apps/comptabilite/__tests__/connections.test.ts) | Modified | 7, 10, 151 |
| [`web/src/apps/comptabilite/__tests__/fournisseurs.test.tsx`](../../web/src/apps/comptabilite/__tests__/fournisseurs.test.tsx) | Modified | 651 |
| [`web/src/apps/comptabilite/__tests__/supplier-allocation.test.ts`](../../web/src/apps/comptabilite/__tests__/supplier-allocation.test.ts) | Added | Full file |
| [`web/src/apps/comptabilite/bills.dialogs.tsx`](../../web/src/apps/comptabilite/bills.dialogs.tsx) | Modified | 134, 148, 292, 294, 338 |
| [`web/src/apps/comptabilite/fixtures.ts`](../../web/src/apps/comptabilite/fixtures.ts) | Modified | 573 |
| [`web/src/apps/comptabilite/fournisseurs.ts`](../../web/src/apps/comptabilite/fournisseurs.ts) | Modified | 26, 31, 149, 183, 192, 195, 250, 274, 278, 363, 370, 468, 561, 564, 684 |
| [`web/src/apps/comptabilite/money.tsx`](../../web/src/apps/comptabilite/money.tsx) | Modified | 690, 711, 717 |
| [`web/src/apps/inventaire/__tests__/inventaire.test.tsx`](../../web/src/apps/inventaire/__tests__/inventaire.test.tsx) | Modified | 31, 213, 770, 1041 |
| [`web/src/apps/inventaire/livraisons.tsx`](../../web/src/apps/inventaire/livraisons.tsx) | Modified | 243 |
| [`web/src/apps/inventaire/receptions.tsx`](../../web/src/apps/inventaire/receptions.tsx) | Modified | 20, 236, 250, 276, 287, 302, 313, 327, 330, 344, 347, 559 |
| [`web/src/apps/inventaire/retours.tsx`](../../web/src/apps/inventaire/retours.tsx) | Modified | 190 |
| [`web/src/apps/inventaire/short-stock.tsx`](../../web/src/apps/inventaire/short-stock.tsx) | Modified | 4, 17, 30, 60 |
| [`web/src/apps/inventaire/stock-by-store.tsx`](../../web/src/apps/inventaire/stock-by-store.tsx) | Modified | 65, 68, 72, 92, 98, 162 |
| [`web/src/apps/pointage/__tests__/logic.test.ts`](../../web/src/apps/pointage/__tests__/logic.test.ts) | Modified | 15, 73, 219 |
| [`web/src/apps/pointage/__tests__/outbox.test.ts`](../../web/src/apps/pointage/__tests__/outbox.test.ts) | Modified | 98 |
| [`web/src/apps/pointage/__tests__/pointage.test.tsx`](../../web/src/apps/pointage/__tests__/pointage.test.tsx) | Modified | 7, 30, 36, 120 |
| [`web/src/apps/pointage/events.ts`](../../web/src/apps/pointage/events.ts) | Modified | 32, 43 |
| [`web/src/apps/pointage/fixtures.ts`](../../web/src/apps/pointage/fixtures.ts) | Modified | 92, 319, 479, 492 |
| [`web/src/apps/pointage/logic.ts`](../../web/src/apps/pointage/logic.ts) | Modified | 49, 107, 124, 130, 132, 135, 148, 228 |
| [`web/src/apps/pointage/outbox.ts`](../../web/src/apps/pointage/outbox.ts) | Modified | 4, 9, 11, 25, 48, 62, 64, 76, 80, 94, 113, 118, 122, 126, 141 |
| [`web/src/apps/pointage/rollcall.tsx`](../../web/src/apps/pointage/rollcall.tsx) | Modified | 8, 20, 56, 72, 77, 108, 143, 182, 184, 186, 201, 219, 223, 230, 237, 239, 246, 251, 259, 265, 277, 279, 295, 313, 332, 334, 376, 388, 398, 400, 419 |
| [`web/src/apps/ventes/__tests__/livraison.test.tsx`](../../web/src/apps/ventes/__tests__/livraison.test.tsx) | Modified | 21, 72 |
| [`web/src/apps/ventes/factures.deliver.tsx`](../../web/src/apps/ventes/factures.deliver.tsx) | Modified | 57, 116 |
| [`web/src/apps/ventes/factures.form.ts`](../../web/src/apps/ventes/factures.form.ts) | Modified | 310 |
| [`web/src/apps/ventes/livraison.dialog.tsx`](../../web/src/apps/ventes/livraison.dialog.tsx) | Modified | 22, 56 |
| [`web/src/apps/ventes/livraison.logic.ts`](../../web/src/apps/ventes/livraison.logic.ts) | Modified | 5, 10, 22, 34, 39, 72 |
| [`web/src/i18n/ar/common.json`](../../web/src/i18n/ar/common.json) | Modified | 39 |
| [`web/src/i18n/ar/compta.json`](../../web/src/i18n/ar/compta.json) | Modified | 428 |
| [`web/src/i18n/ar/pointage.json`](../../web/src/i18n/ar/pointage.json) | Modified | 28, 66 |
| [`web/src/i18n/fr/common.json`](../../web/src/i18n/fr/common.json) | Modified | 39 |
| [`web/src/i18n/fr/compta.json`](../../web/src/i18n/fr/compta.json) | Modified | 408 |
| [`web/src/i18n/fr/pointage.json`](../../web/src/i18n/fr/pointage.json) | Modified | 28, 66 |
| [`web/src/lib/prefs.ts`](../../web/src/lib/prefs.ts) | Modified | 18, 23, 29 |
| [`web/src/views/dialog/Dialog.tsx`](../../web/src/views/dialog/Dialog.tsx) | Modified | 3, 9, 39, 42, 65, 74, 76, 81, 86, 92 |
| [`web/src/views/dialog/__tests__/focus.test.tsx`](../../web/src/views/dialog/__tests__/focus.test.tsx) | Added | Full file |
| [`web/src/views/form/__tests__/parse.test.ts`](../../web/src/views/form/__tests__/parse.test.ts) | Modified | 2, 141 |
| [`web/src/views/form/parse.ts`](../../web/src/views/form/parse.ts) | Modified | 58 |
| [`web/src/views/states/states.tsx`](../../web/src/views/states/states.tsx) | Modified | 49, 53 |

## 4. Test Execution Results

Node 24.13.1, npm 11.8, Windows PowerShell, PostgreSQL 16.16 on isolated loopback clusters, Vitest and headless Chrome/Chromium. All database jobs used throwaway databases. The real-API browser server uses the disposable database factory with TEST_DATABASE_URL set to the isolated server. Explicit embedded reruns clear that variable and use PGlite. Repeated runs overlap. Totals must not be added together. A dash means that the tool reported no test count. Filtered Vitest cases are counted as skipped. Playwright skips include later tests in a stopped serial workflow.

The final shared-contract run passed all 479 tests in 47 files. The initial focused runs passed 176 database tests in 11 files, 82 API tests in 9 files and 400 frontend tests in 16 files. TypeScript passed across all five packages. Frontend lint and the production build passed. The browser runs passed 52 release scenarios and 8 keyboard checks. These totals describe focused coverage. The full runs and follow-ups are reported separately below.

Each command ran from the worktree. Where set, TEST_DATABASE_URL pointed exclusively to the private test servers. The default cluster used C collation. Port 55692 used ICU fr-MA to check accented text. Both required a local test credential. The table omits credentials. Both PostgreSQL instances were stopped after testing. Runs whose names start with head, together with icuLedgerMain, used an isolated archive of the original main commit. For commands that change directories, the recorded exit is that of the native program.

| Test suite | Command executed | Passed | Failed | Skipped | Status |
| --- | --- | --- | --- | --- | --- |
| Dependencies contract | `npm.cmd --prefix contract ci --no-audit --no-fund` | — | — | — | Exit 0 |
| Baseline contract | `npm.cmd --prefix test-reports/audit/base/contract ci --offline --no-audit --no-fund` | — | — | — | Exit 0 |
| Dependencies knowledge | `npm.cmd --prefix knowledge ci --no-audit --no-fund` | — | — | — | Exit 0 |
| Baseline knowledge | `npm.cmd --prefix test-reports/audit/base/knowledge ci --offline --no-audit --no-fund` | — | — | — | Exit 0 |
| Dependencies db | `npm.cmd --prefix db ci --no-audit --no-fund` | — | — | — | Exit 0 |
| Baseline db | `npm.cmd --prefix test-reports/audit/base/db ci --offline --no-audit --no-fund` | — | — | — | Exit 0 |
| Dependencies api | `npm.cmd --prefix api ci --no-audit --no-fund` | — | — | — | Exit 0 |
| Baseline api | `npm.cmd --prefix test-reports/audit/base/api ci --offline --no-audit --no-fund` | — | — | — | Exit 0 |
| Dependencies web | `npm.cmd --prefix web ci --no-audit --no-fund` | — | — | — | Exit 0 |
| baseline | `npm.cmd --prefix db test -- supplier-invoices.test.ts delivery-returns.test.ts attendance-rules.test.ts --maxWorkers=3` | 70 | 0 | 0 | Exit 0 |
| before | `npm.cmd --prefix db test -- supplier-invoices.test.ts -t "receipt allocation"` | 1 | 7 | 16 | Exit 1 |
| baselineType | `npm.cmd run typecheck` | — | — | — | Exit 0 |
| after | `npm.cmd --prefix db test -- supplier-invoices.test.ts -t "receipt allocation"` | 8 | 0 | 16 | Exit 0 |
| wave1red | `npm.cmd --prefix db test -- purchasing.test.ts delivery-note-invoices.test.ts run-close.test.ts -t "carton\|overlapping start\|rounds box" --maxWorkers=3` | 0 | 4 | 33 | Exit 1 |
| timing | `npm.cmd --prefix db test -- supplier-invoices.test.ts -t "receipt allocation" --reporter=verbose --silent=false` | 8 | 0 | 16 | Exit 0 |
| w1db | `npm.cmd --prefix db test -- purchasing.test.ts delivery-note-invoices.test.ts run-close.test.ts supplier-invoices.test.ts delivery-returns.test.ts invoice-policy.concurrent production.test.ts --maxWorkers=4 --silent=false --reporter=verbose` | 127 | 2 | 0 | Exit 1 |
| w1db2 | `npm.cmd --prefix db test -- purchasing.test.ts delivery-note-invoices.test.ts attendance.concurrent attendance-rules.test.ts run-close.test.ts supplier-invoices.test.ts --maxWorkers=4` | 96 | 0 | 0 | Exit 0 |
| w1api | `npm.cmd --prefix api test -- attendance-flow.test.ts purchasing.test.ts accounting.test.ts --maxWorkers=3` | 10 | 0 | 0 | Exit 0 |
| w1type | `npm.cmd run typecheck` | — | — | — | Exit 1 |
| w1contract | `npm.cmd --prefix contract test -- --maxWorkers=4` | 479 | 0 | 0 | Exit 0 |
| w1web | `npm.cmd --prefix web test -- pointage/ inventaire.test.tsx bill-printed-totals achats.test.tsx --maxWorkers=4` | 217 | 0 | 0 | Exit 0 |
| typeweb | `npm.cmd --prefix web run typecheck` | — | — | — | Exit 1 |
| w2db | `npm.cmd --prefix db test -- production.test.ts delivery-note-invoices.test.ts invoice-policy.concurrent attendance.concurrent --maxWorkers=3` | 56 | 2 | 0 | Exit 1 |
| w2api | `npm.cmd --prefix api test -- inbox-reader-worker.test.ts accounting-flow.test.ts purchasing-writes.test.ts po-billing-returns.test.ts --maxWorkers=3` | 34 | 1 | 0 | Exit 1 |
| w2type | `npm.cmd run typecheck` | — | — | — | Exit 0 |
| w2db2 | `npm.cmd --prefix db test -- production.test.ts po-remaining-returns.test.ts delivery-note-invoices.test.ts --maxWorkers=3` | 57 | 0 | 0 | Exit 0 |
| w2api2 | `npm.cmd --prefix api test -- inbox-reader-worker.test.ts --maxWorkers=2` | 12 | 0 | 0 | Exit 0 |
| w2web | `npm.cmd --prefix web test -- pointage/ supplier-allocation bill-printed-totals --maxWorkers=3` | 96 | 0 | 0 | Exit 0 |
| w2webType | `npm.cmd --prefix web run typecheck` | — | — | — | Exit 0 |
| w3api | `npm.cmd --prefix api test -- sales-flow.test.ts invoicing-flow.test.ts release-purchases.test.ts purchasing-flow.test.ts fw2-bills-ht-duplicate --maxWorkers=3 --hookTimeout=180000` | 36 | 0 | 0 | Exit 0 |
| w3red | `npm.cmd --prefix web test -- views/dialog/__tests__ api/__tests__/client.test.ts comptabilite/__tests__/connections.test.ts -t "transport deadlines\|contains focus\|retains ambiguous" --testTimeout=3000 --maxWorkers=3` | 0 | 5 | 38 | Exit 1 |
| w3web | `npm.cmd --prefix web test -- livraison.test.tsx inventaire.test.tsx comptabilite.test.tsx --maxWorkers=3` | 96 | 0 | 0 | Exit 0 |
| w3focus | `npm.cmd --prefix web test -- views/dialog/__tests__ api/__tests__/ comptabilite/__tests__/connections.test.ts --maxWorkers=3 --testTimeout=30000` | 53 | 0 | 0 | Exit 0 |
| build | `npm.cmd --prefix web run build` | — | — | — | Exit 0 |
| w3type | `npm.cmd --prefix web run typecheck` | — | — | — | Exit 0 |
| w3lint | `npm.cmd --prefix web run lint` | — | — | — | Exit 0 |
| keyboard | `Push-Location web; & .\node_modules\.bin\playwright.cmd test audit-dialog.spec.ts --workers=2 --timeout=90000; Pop-Location` | 8 | 0 | 0 | Exit 0 |
| project | `npm.cmd --prefix api test -- accounting-flow.test.ts --maxWorkers=1 --hookTimeout=180000` | 10 | 0 | 0 | Exit 0 |
| previous | `npm.cmd --prefix db test -- supplier-invoices.test.ts --maxWorkers=1 --hookTimeout=180000` | 25 | 0 | 0 | Exit 0 |
| ux | `npm.cmd --prefix web test -- fournisseurs.test.tsx pointage.test.tsx --maxWorkers=2 --testTimeout=30000` | 74 | 0 | 0 | Exit 0 |
| build2 | `npm.cmd --prefix web run build` | — | — | — | Exit 0 |
| pin | `npm.cmd --prefix web test -- paie.test.tsx marches.test.tsx views/dialog/__tests__/focus -t "PIN accepted\|transfer reissue\|after the deadline\|contains focus\|separate PIN" --maxWorkers=2 --testTimeout=60000` | 5 | 0 | 105 | Exit 0 |
| headDb | `$env:TEST_DB_CACHE='off'; npm.cmd --prefix test-reports/audit/base/db test -- chantiers-rules.test.ts --maxWorkers=1 --hookTimeout=240000 --testTimeout=180000` | 37 | 1 | 0 | Exit 1 |
| checks | `npm.cmd run typecheck` | — | — | — | Exit 0 |
| lint | `npm.cmd --prefix web run lint` | — | — | — | Exit 0 |
| release | `& { Push-Location web; & .\node_modules\.bin\playwright.cmd test -c playwright.real-api.config.ts --project=release-* --timeout=180000; Pop-Location }` | 12 | 4 | 36 | Exit 1 |
| headApi | `npm.cmd --prefix test-reports/audit/base/api test -- clone-company.test.ts --maxWorkers=1 --hookTimeout=240000 --testTimeout=180000` | 1 | 4 | 0 | Exit 1 |
| reconcile | `node -e "const c=new (require('./db/node_modules/pg').Client)(process.env.TEST_DATABASE_URL.replace(/postgres$/, 'audit_baseline'));c.connect().then(()=>c.query(require('node:fs').readFileSync('docs/audit/reconciliation.sql','utf8'))).then(x=>console.log(x.map(q=>[q.command,q.rowCount]))).catch(e=>{console.log(e.message,e.position);process.exitCode=1}).finally(()=>c.end())"` | — | — | — | Exit 0 |
| finalBuild | `npm.cmd --prefix web run build` | — | — | — | Exit 0 |
| clone | `npm.cmd --prefix api test -- clone-company.test.ts --maxWorkers=1 --hookTimeout=240000 --testTimeout=180000` | 1 | 4 | 0 | Exit 1 |
| mixed | `$env:TEST_DB_CACHE='off'; npm.cmd --prefix db test -- delivery-note-invoices.test.ts run-close.test.ts production.test.ts --maxWorkers=1 --hookTimeout=240000 --testTimeout=180000` | 65 | 0 | 0 | Exit 0 |
| replay | `npm.cmd --prefix api test -- purchasing-writes.test.ts --maxWorkers=1 --hookTimeout=240000 --testTimeout=180000` | 13 | 1 | 0 | Exit 1 |
| headWebInstall | `npm.cmd --prefix test-reports/audit/base/web ci --offline --no-audit --no-fund` | — | — | — | Exit 0 |
| headBuild | `npm.cmd --prefix test-reports/audit/base/web run build` | — | — | — | Exit 0 |
| rechecks | `npm.cmd run typecheck` | — | — | — | Exit 0 |
| releaseAgain | `& { Push-Location web; & .\node_modules\.bin\playwright.cmd test -c playwright.real-api.config.ts --project=release-* --timeout=180000 --trace=retain-on-failure; Pop-Location }` | 12 | 4 | 36 | Exit 1 |
| replayFinal | `npm.cmd --prefix api test -- purchasing-writes.test.ts --maxWorkers=1 --hookTimeout=300000 --testTimeout=180000` | 14 | 0 | 0 | Exit 0 |
| postfocus | `npm.cmd --prefix web test -- factures.new.test.tsx configuration.test.tsx accueil.test.tsx contracts.test.tsx documents.test.tsx pointage/ inventaire.test.tsx achats.test.tsx livraison.test.tsx parse.test.ts --maxWorkers=2 --testTimeout=70000` | 509 | 0 | 0 | Exit 0 |
| keyboardFinal | `& { Push-Location web; & .\node_modules\.bin\playwright.cmd test audit-dialog.spec.ts --workers=2 --timeout=90000; Pop-Location }` | 8 | 0 | 0 | Exit 0 |
| pinFinal | `npm.cmd --prefix web test -- paie.test.tsx marches.test.tsx terms-gate.test.tsx credit-hold.test.tsx factures.fw1.test.tsx views/dialog/__tests__ -t "PIN accepted\|transfer reissue\|after the deadline\|PIN\|empty dialog closes\|contains focus\|separate PIN" --maxWorkers=2 --testTimeout=90000` | 17 | 0 | 144 | Exit 0 |
| releaseFlow | `& { Push-Location web; & .\node_modules\.bin\playwright.cmd test -c playwright.real-api.config.ts --project=release-fr-1280 --timeout=180000 --trace=retain-on-failure; Pop-Location }` | 3 | 1 | 9 | Exit 1 |
| lastWeb | `npm.cmd --prefix web test -- bill-printed-totals supplier-allocation inventaire.test.tsx pointage/ owner-transfer.test.tsx views/list/__tests__/list.test.tsx --maxWorkers=2 --testTimeout=180000` | 206 | 1 | 0 | Exit 1 |
| headBrowser | `& { Push-Location test-reports/audit/base/web; & .\node_modules\.bin\playwright.cmd test -c playwright.real-api.config.ts --project=release-fr-1280 --project=release-fr-375 --timeout=180000; Pop-Location }` | 6 | 2 | 18 | Exit 1 |
| lastBuild | `npm.cmd --prefix web run build` | — | — | — | Exit 0 |
| poRetry | `npm.cmd --prefix web test -- achats.test.tsx bill-printed-totals inventaire.test.tsx --maxWorkers=1 --testTimeout=90000` | 154 | 0 | 0 | Exit 0 |
| finalTypes | `npm.cmd run typecheck` | — | — | — | Exit 0 |
| finalLint | `npm.cmd --prefix web run lint` | — | — | — | Exit 0 |
| embedded | `$env:TEST_DATABASE_URL=$null; $env:TEST_DB_CACHE_DIR="$dir\lite"; npm.cmd --prefix db test -- drive-rights.test.ts chantiers-rules.test.ts ai-marches.test.ts ledger-carry-in-payroll.test.ts payroll-occasional.test.ts imports.test.ts --maxWorkers=1 --hookTimeout=360000 --testTimeout=360000` | 119 | 0 | 1 | Exit 0 |
| flow2 | `& { Push-Location web; & .\node_modules\.bin\playwright.cmd test -c playwright.real-api.config.ts --project=release-fr-1280 --timeout=180000 --trace=retain-on-failure; Pop-Location }` | 3 | 1 | 9 | Exit 1 |
| cartonReturns | `while (!(Select-String -Path "$dir/results.txt" -Pattern "^poRetry ")) { Start-Sleep -Seconds 12 }; npm.cmd --prefix db test -- delivery-note-invoices.test.ts delivery-returns.test.ts invoice-policy.concurrent --maxWorkers=1 --hookTimeout=300000 --testTimeout=180000` | 35 | 0 | 0 | Exit 0 |
| dbTypesDone | `npm.cmd --prefix db run typecheck` | — | — | — | Exit 0 |
| webFinal | `npm.cmd --prefix web test -- --maxWorkers=4 --testTimeout=60000 --hookTimeout=90000` | 3795 | 17 | 0 | Exit 1 |
| flow3 | `& { Push-Location web; & .\node_modules\.bin\playwright.cmd test -c playwright.real-api.config.ts --project=release-fr-1280 --timeout=180000 --trace=retain-on-failure; Pop-Location }` | 4 | 1 | 8 | Exit 1 |
| embeddedApi | `npm.cmd --prefix api test -- setup-ops.test.ts --maxWorkers=1 --hookTimeout=360000 --testTimeout=300000` | 30 | 1 | 0 | Exit 1 |
| webRecovered | `npm.cmd --prefix web test -- src/views/list/__tests__/list.test.tsx src/views/dialog/__tests__/focus.test.tsx terms-gate.test.tsx accueil.test.tsx bill-printed-totals.test.ts configuration.test.tsx documents.test.tsx paie.test.tsx contracts.test.tsx marches.test.tsx owner-transfer.test.tsx credit-hold.test.tsx factures.fw1.test.tsx factures.new.test.tsx --maxWorkers=1 --testTimeout=120000 --hookTimeout=120000` | 418 | 2 | 0 | Exit 1 |
| headRoles | `npm.cmd --prefix test-reports/audit/base/api test -- setup-ops.test.ts --maxWorkers=1 --hookTimeout=360000 --testTimeout=300000` | 26 | 5 | 0 | Exit 1 |
| releaseFollow | `& { Push-Location web; & .\node_modules\.bin\playwright.cmd test -c playwright.real-api.config.ts --project=release-* --timeout=180000 --trace=retain-on-failure; Pop-Location }` | 52 | 0 | 0 | Exit 0 |
| browserType | `npm.cmd --prefix web run typecheck` | — | — | — | Exit 0 |
| browserLint | `npm.cmd --prefix web run lint` | — | — | — | Exit 0 |
| headNative | `npm.cmd --prefix test-reports/audit/base/db test -- drive-rights.test.ts ai-marches.test.ts ledger-carry-in-payroll.test.ts payroll-occasional.test.ts --maxWorkers=1 --hookTimeout=360000 --testTimeout=300000` | 51 | 7 | 7 | Exit 1 |
| icuCases | `$env:TEST_DATABASE_URL=$env:TEST_DATABASE_URL.Replace(':55691/',':55692/'); npm.cmd --prefix db test -- drive-rights.test.ts chantiers-rules.test.ts ai-marches.test.ts ledger-carry-in-payroll.test.ts payroll-occasional.test.ts checks-bulk.test.ts --maxWorkers=1 --hookTimeout=360000 --testTimeout=360000` | 107 | 4 | 0 | Exit 1 |
| icuUpgrades | `$env:TEST_DATABASE_URL=$env:TEST_DATABASE_URL.Replace(':55691/',':55692/'); npm.cmd --prefix db test -- imports.test.ts ras-checkpoint-upgrade.test.ts --maxWorkers=1 --hookTimeout=600000 --testTimeout=600000` | 20 | 0 | 0 | Exit 0 |
| icuRoles | `$env:TEST_DATABASE_URL=$env:TEST_DATABASE_URL.Replace(':55691/',':55692/'); npm.cmd --prefix api test -- setup-ops.test.ts --maxWorkers=1 --hookTimeout=360000 --testTimeout=300000` | 28 | 3 | 0 | Exit 1 |
| upgradeRetry | `$env:TEST_DATABASE_URL=$env:TEST_DATABASE_URL.Replace(':55691/',':55692/'); npm.cmd --prefix db test -- cgi-preview-upgrade.test.ts -t "d1718f3d1827c3487ca099237c48a9d861a1ed32\|cd1721f26513878960ada7a31df24107a5a3c4f4" --maxWorkers=1 --hookTimeout=360000 --testTimeout=300000` | — | — | — | Exit 255 |
| settlementA | `$env:TEST_DATABASE_URL=$env:TEST_DATABASE_URL.Replace(':55691/',':55692/'); npm.cmd --prefix db test -- cgi-preview-upgrade.test.ts -t d1718f3d1827c3487ca099237c48a9d861a1ed32 --maxWorkers=1 --hookTimeout=360000 --testTimeout=300000` | 1 | 0 | 12 | Exit 0 |
| dbFinal | `npm.cmd --prefix db test -- --maxWorkers=4 --hookTimeout=180000 --testTimeout=120000` | 4011 | 17 | 45 | Exit 1 |
| settlementB | `$env:TEST_DATABASE_URL=$env:TEST_DATABASE_URL.Replace(':55691/',':55692/'); npm.cmd --prefix db test -- cgi-preview-upgrade.test.ts -t cd1721f26513878960ada7a31df24107a5a3c4f4 --maxWorkers=1 --hookTimeout=360000 --testTimeout=300000` | 1 | 0 | 12 | Exit 0 |
| icuLedgerMain | `$env:TEST_DATABASE_URL=$env:TEST_DATABASE_URL.Replace(':55691/',':55692/'); npm.cmd --prefix test-reports/audit/base/db test -- ledger-carry-in-payroll.test.ts --maxWorkers=1 --hookTimeout=360000 --testTimeout=300000` | 10 | 1 | 0 | Exit 1 |
| resumeDb | `$env:TEST_DATABASE_URL=$env:TEST_DATABASE_URL.Replace(':55691/',':55692/'); npm.cmd --prefix db test -- tenancy.test.ts audit-privacy.test.ts order-cancel-drafts.test.ts fefo-fallback.test.ts stock-count.concurrent.test.ts ai-rh-drive-wall.test.ts ledger-cash-differences.test.ts migrate.test.ts chantiers-rules.test.ts ledger-carry-in-payroll.test.ts --maxWorkers=1 --hookTimeout=360000 --testTimeout=360000` | 101 | 1 | 0 | Exit 1 |
| resumeApi | `$env:TEST_DATABASE_URL=$env:TEST_DATABASE_URL.Replace(':55691/',':55692/'); npm.cmd --prefix api test -- admin-demo-ai.test.ts onboarding-guide.test.ts admin-wall.test.ts --maxWorkers=1 --hookTimeout=360000 --testTimeout=300000` | 64 | 0 | 0 | Exit 0 |
| headCloneRefs | `npm.cmd --prefix test-reports/audit/base/api test -- clone-company-user-refs.test.ts --maxWorkers=1 --hookTimeout=300000 --testTimeout=240000` | 2 | 1 | 0 | Exit 1 |
| webIsolation | `npm.cmd --prefix web test -- src/views/list/__tests__/list.test.tsx src/apps/accueil/__tests__/accueil.test.tsx --maxWorkers=1 --testTimeout=120000` | 63 | 0 | 0 | Exit 0 |
| matrixEmbedded | `$env:TEST_DATABASE_URL=$null; $env:TEST_DB_CACHE_DIR="$dir\lite"; npm.cmd --prefix api test -- setup-ops.test.ts -t "role comptable_lecture" --maxWorkers=1 --hookTimeout=300000 --testTimeout=240000` | 1 | 0 | 30 | Exit 0 |
| timingRecovery | `$env:TEST_DATABASE_URL=$env:TEST_DATABASE_URL.Replace(':55691/',':55692/'); npm.cmd --prefix db test -- projects-site-visibility.test.ts money-a3b.test.ts rep-scope-once.test.ts ledger-carry-in-payroll.test.ts --maxWorkers=1 --hookTimeout=300000 --testTimeout=180000` | 53 | 1 | 0 | Exit 1 |
| seedCompare | `$env:TEST_DATABASE_URL=$env:TEST_DATABASE_URL.Replace(':55691/',':55692/'); npm.cmd --prefix api test -- seed-trades.test.ts --maxWorkers=1 --hookTimeout=240000 --testTimeout=180000` | 10 | 0 | 0 | Exit 0 |
| scopeWeb | `npm.cmd --prefix web test -- pointage/ inventaire.test.tsx achats.test.tsx bill-printed-totals supplier-allocation comptabilite/__tests__/connections.test.ts fournisseurs.test.tsx livraison.test.tsx src/api/__tests__/client.test.ts views/dialog/__tests__/ parse.test.ts --maxWorkers=2 --hookTimeout=120000 --testTimeout=90000` | 400 | 0 | 0 | Exit 0 |
| scopeDb | `$env:TEST_DATABASE_URL=$env:TEST_DATABASE_URL.Replace(':55691/',':55692/'); npm.cmd --prefix db test -- purchasing.test.ts delivery-note-invoices.test.ts delivery-returns.test.ts invoice-policy.concurrent attendance.concurrent attendance-rules.test.ts run-close.test.ts supplier-invoices.test.ts production.test.ts po-remaining-returns.test.ts --maxWorkers=2 --hookTimeout=300000 --testTimeout=180000` | 176 | 0 | 0 | Exit 0 |
| scopeApi | `$env:TEST_DATABASE_URL=$env:TEST_DATABASE_URL.Replace(':55691/',':55692/'); npm.cmd --prefix api test -- accounting-flow.test.ts attendance-flow.test.ts inbox-reader-worker.test.ts purchasing-writes.test.ts sales-flow.test.ts invoicing-flow.test.ts release-purchases.test.ts purchasing-flow.test.ts fw2-bills-ht-duplicate --maxWorkers=2 --hookTimeout=300000 --testTimeout=180000` | 82 | 0 | 0 | Exit 0 |
| headArf | `npm.cmd --prefix test-reports/audit/base/api test -- clone-arf-prior-entry.test.ts --maxWorkers=1 --hookTimeout=300000 --testTimeout=180000` | 0 | 1 | 0 | Exit 1 |
| apiFinal | `npm.cmd --prefix api test -- --maxWorkers=3 --hookTimeout=180000 --testTimeout=120000` | 3747 | 12 | 66 | Exit 1 |
| rolesNative | `$env:TEST_DATABASE_URL=$env:TEST_DATABASE_URL.Replace(':55691/',':55692/'); npm.cmd --prefix api test -- setup-ops.test.ts -t "role ventes\|role checker\|role comptable_lecture\|every read op runs" --maxWorkers=1 --hookTimeout=300000 --testTimeout=180000` | 4 | 0 | 27 | Exit 0 |
| ledgerIsolated | `$env:TEST_DATABASE_URL=$env:TEST_DATABASE_URL.Replace(':55691/',':55692/'); npm.cmd --prefix db test -- ledger-carry-in-payroll.test.ts --maxWorkers=1 --hookTimeout=360000 --testTimeout=300000` | 10 | 1 | 0 | Exit 1 |
| guardIsolated | `$env:TEST_DATABASE_URL=$env:TEST_DATABASE_URL.Replace(':55691/',':55692/'); npm.cmd --prefix api test -- setup-ops.test.ts --maxWorkers=1 --hookTimeout=360000 --testTimeout=300000` | 30 | 1 | 0 | Exit 1 |
| contractsFinal | `npm.cmd --prefix contract test -- --maxWorkers=4` | 479 | 0 | 0 | Exit 0 |
| dbAll | `npm.cmd --prefix db test -- --maxWorkers=5 --hookTimeout=180000 --testTimeout=120000` | — | — | — | Interrupted · no exit recorded |
| apiAll | `npm.cmd --prefix api test -- --maxWorkers=4 --hookTimeout=180000 --testTimeout=120000` | — | — | — | Interrupted · no exit recorded |
| Git whitespace | `git -c core.safecrlf=false diff --check` | — | — | — | Exit 0 |
| Git inspection | `git status --short --branch --untracked-files=all` | — | — | — | Exit 0 |
| Git change counts | `git -c core.safecrlf=false diff --shortstat` | — | — | — | Exit 0 |

### Independent money review on PR #572

The following checks used PostgreSQL 16.16 on the isolated ICU fr-MA server. Runs ending in Before reproduced the review findings on the original implementation. The five database failures covered the forgotten start, the exact cutoff, a shift crossing the cutoff and both office decisions. The recent overlap already split correctly. A second attendance save from a legacy client returned 409 `stale`. The corrected runs passed the database and API tests below, including the site-to-payroll flow. These checks overlap earlier runs.

| Test suite | Command executed | Passed | Failed | Skipped | Status |
| --- | --- | --- | --- | --- | --- |
| review572DbBefore | `npm.cmd --prefix db test -- run-close.test.ts production.test.ts -t "limits open work\|sends a late 12:00" --maxWorkers=2 --hookTimeout=180000 --testTimeout=90000 --reporter=verbose` | 1 | 5 | 57 | Exit 1 |
| review572ApiBefore | `npm.cmd --prefix api test -- attendance-flow.test.ts -t "lets a legacy site phone" --maxWorkers=1 --hookTimeout=180000 --testTimeout=90000 --reporter=verbose` | 0 | 1 | 10 | Exit 1 |
| review572DbType | `npm.cmd --prefix db run typecheck` | — | — | — | Exit 0 |
| review572Db | `npm.cmd --prefix db test -- test/run-close.test.ts test/production.test.ts test/attendance.concurrent.test.ts --maxWorkers=2 --hookTimeout=360000 --testTimeout=180000 --reporter=verbose` | 60 | 0 | 0 | Exit 0 |
| review572Upgrade | `& .\db\node_modules\.bin\tsx.cmd test-reports/audit/review572-upgrade.mts` | — | — | — | Exit 0 |
| review572Api | `npm.cmd --prefix api test -- test/attendance-flow.test.ts test/release-building-sites.test.ts test/cross-module/chain-03-chantier-mo-payroll.test.ts --maxWorkers=1 --hookTimeout=360000 --testTimeout=180000 --reporter=verbose` | 37 | 0 | 0 | Exit 0 |
| review572ApiType | `npm.cmd --prefix api run typecheck` | — | — | — | Exit 0 |

The local upgrade harness loaded the migrations from commit `747171b5` using `createTestDb`, checked that the ledger ended at 1502, then called the repository migrator twice. It applied 1503 and 1504 on the first run and zero migrations on the second. No shared records were accessed.

### Diagnostic sequence

The first receipt allocation run failed seven cases on the original function. The same eight cases passed after 1496. The first wave also reproduced quantity precision, carton and overlap failures. The third-wave checks captured five failures before focus containment, transport deadlines and successful event cleanup were implemented.

Early runs identified a missing supplier photo in a fixture, the existing per-document VAT rule, a preference writer return-type change, a reused production worker and an inbox fixture that expected automatic drafting where approval was required. I fixed the fixtures and separated boolean persistence reporting from the existing void preference writer. The new receipt retry check initially assumed a tax-inclusive basis. It now checks the company basis and VAT separately. The isolated API rerun verifies one two-unit movement, 2,000 in stock cost and 400 VAT for the HT fixture.

After an initial host interruption, the private PostgreSQL server completed recovery. The original interrupted runs yielded no reliable totals. The frontend suite exposed conflicts with PIN focus and with a search input that prevents the default Escape action. Those paths were corrected and rechecked. Section 7 distinguishes the outstanding failures from these intermediate runs.

The original release flow also failed on main before the invoice was posted. Browser traces showed that the customer search could choose the quick-create option, the quote already had an initial line, invoice confirmation required a second dialog and two payment buttons shared a label. The corrected test uses the existing customer, checks that the selection survives blur, verifies the confirmation amount, targets the form payment action and uses the current VAT rate label. All money, permission and reconciliation assertions remain in place.

The releaseFollow run passed 52 of 52 real-API scenarios in French and Arabic at widths of 1280 and 375 pixels. It includes a 6,000 DH invoice with a 2,500 DH payment, a 3,600 DH supplier bill with a 1,600 DH payment, open balances of 3,500 and 2,000 DH, VAT of 1,000 and 600 DH, a valid accountant workbook and read-only roles. The keyboardFinal run passed eight checks including desktop, tablet and phone. These are browser viewports on this Windows machine. No physical phone was tested.

The host paused mid-run. The dbFinal and apiFinal entries count tests that missed suite setup as skipped. The resumeDb and resumeApi entries cover those files in addition to the other named suites. The upgradeRetry filter was misinterpreted by the Windows shell. The two commit-specific reruns settlementA and settlementB each executed the intended upgrade and passed.

## 5. Database Migration Report

| Order | Forward migration | Behaviour on existing data |
| --- | --- | --- |
| 1 | [`db/migrations/1496_receipt_allocations.sql`](../../db/migrations/1496_receipt_allocations.sql) | Replaces confirmation logic for future supplier bills. No financial rewrite. |
| 2 | [`db/migrations/1497_known_work_overlap.sql`](../../db/migrations/1497_known_work_overlap.sql) | Updates hourly and daily overlap coverage. Frozen run records stay unchanged. |
| 3 | [`db/migrations/1498_purchase_quantity_and_supplier.sql`](../../db/migrations/1498_purchase_quantity_and_supplier.sql) | Checks relationships and normalizes new or edited quantities. Existing inconsistent drafts may need manual repair. |
| 4 | [`db/migrations/1499_delivery_invoice_allocation.sql`](../../db/migrations/1499_delivery_invoice_allocation.sql) | Adds nullable delivery offset and prior amount on invoice lines. Validation falls back to legacy pricing for rows without an offset. |
| 5 | [`db/migrations/1500_attendance_revision.sql`](../../db/migrations/1500_attendance_revision.sql) | Adds revision starting at one, updates the existing guard and read function and introduces revision-aware save and signature overloads. |
| 6 | [`db/migrations/1501_production_event_sequence.sql`](../../db/migrations/1501_production_event_sequence.sql) | Serializes production taps and validates both neighbours for future events. |
| 7 | [`db/migrations/1502_purchase_replacement_balance.sql`](../../db/migrations/1502_purchase_replacement_balance.sql) | Replaces purchase balance readers and posting checks with net receipts. |
| 8 | [`db/migrations/1503_bound_open_work_overlap.sql`](../../db/migrations/1503_bound_open_work_overlap.sql) | Adds the 12-hour boundary to both labour calculations. Frozen totals and actual end times are unchanged. |
| 9 | [`db/migrations/1504_review_late_finish.sql`](../../db/migrations/1504_review_late_finish.sql) | Routes a competing earlier finish to review on future submissions. Existing event history is unchanged. |

The full chain ran on fresh private PostgreSQL databases. The migration test passed on rerun, including the role checks, and the two older settlement upgrades passed with zero files applied on the second migration invocation. The repository runner records a checksum and executes each migration transactionally. Apply in filename order after a private backup and rehearsal. For the full patch, start at 1495. A database already at 1502 needs only 1503 and 1504. Check lock duration on the two altered tables, coordinate database, API and client roll-out, and refresh long-running clients. Test active offline drafts, per-company visibility, posting, returns and duplicate retries before broadening access. New internal helpers revoke public execution. The new attendance entry points grant app_user execution and keep the existing actor and permission checks.

On failure, stop at the failing migration and verify the migration ledger. A failing transaction rolls back as a unit. Preserve successful checksums. Restore service with a reviewed forward migration or a coordinated restore to a verified backup in a separate environment. Reconcile any later writes before a cutover. Never drop used allocation columns, reset revisions, edit a recorded migration or reverse posted records as part of a code rollback.

## 6. Performance Results

One observation per size on the isolated PostgreSQL cluster, before and after 1496. The test timer wraps supplier confirmation including the test transaction. All rows match one receipt. The original test failed valuation after timing, so these figures compare processing time only. One observation per size cannot establish percentiles or production capacity.

| Invoice lines | Before, ms | After, ms | Elapsed reduction |
| --- | --- | --- | --- |
| 10 | 55.4 | 34.6 | 37.5% |
| 50 | 224.2 | 62.9 | 71.9% |
| 100 | 520.9 | 116.2 | 77.7% |
| 200 | 1043.1 | 213.7 | 79.5% |

Elapsed time for 200 lines fell by 79.5%. The optimized path performs a single conversion per current item line and one prior-quantity aggregation per receipt. Timings were taken before the concurrent broad runs. Do a repeatable contention benchmark on representative hardware before setting a production target.

## 7. Remaining Risks

**The user confirmed the per-invoice VAT policy on 12 December 2026.** An order of 30,000 TTC at 20% yields 5,000 VAT on a combined invoice. The current rule rounds each separate invoice independently. Three invoices of 10,000 TTC yield 1,667 each, or 5,001 VAT in aggregate. Both paths bill exactly 30,000 TTC. The resulting one-centime difference is expected under the approved policy in 0735 and 0736. Reconcile each invoice by rate, then sum the posted figures for reporting. No compensating price change or historical adjustment was applied. There are no open business decisions for the 26 findings.

**Historical exposure remains unquantified.** Only synthetic databases were used. The [reconciliation report](reconciliation.md) describes case identification, evidence and proposed approval steps. No correction was run.

**Database validation.** In the C-locale run, accent-sensitive matching and ordering failed for site lots, Drive tags, bulk searches, payroll names and tender data. These files passed on the ICU fr-MA server, including the repeat of the interrupted site test. Rehearse with the target collation. The 300 ms project and allocation limits and the one-second representative limit passed with less simultaneous work. A migration test encountered concurrent use of the PostgreSQL template and passed on rerun. Import, RAS and settlement upgrade timeouts all passed on rerun with their original assertions.

**Ledger activation.** The occasional-payroll carry-in case encountered `ledger_cli_required` on PostgreSQL. It persisted when run alone. The same case failed at line 308 on the original main revision in the ICU cluster. It passed on the embedded engine. Diagnose the native activation threshold on a clean runner before release. The accounting guard remains intact.

**Frontend validation.** The full frontend run reported 17 failures among 3,812 tests. After the focus and input changes, 418 of 420 tests in the rerun passed. The two remaining files, list selection and the recovery notice, then passed all 63 checks together without changing their assertions or per-test time limits. This gives passing reruns for every affected file. There was no second green full frontend run.

**Operational boundaries.** Storage failure leaves edits in the active page only. Proof references are retained, with no extra image copy in the queue. Test storage eviction, real offline devices, interrupted uploads and conflicts during an upgrade before rollout. An older browser that omits the revision can still replace a newer draft. Retire legacy clients once offline edits have synchronized. Revision-aware clients reject stale saves. The stock preview does not reserve inventory. Unresolved mutation identifiers are retained for retries. A completely lost browser process can still require checking the server before restarting a multi-step operation.

**API and host limitations.** The broad API run returned 3,747 passes, 12 failures and 66 skips. The three files interrupted at setup passed all 64 tests on rerun. The accent-sensitive seed suite passed all 10 tests with ICU, and the corrected receipt fixture passed all 14 purchasing-write tests. Three role checks and the read-only plan check reported errors on `drive_folders.list` under load. The read-only response included SQLSTATE 57014. Main also failed on the same operation. All four checks passed in the targeted native rerun. The final full guard suite then passed 30 of 31 tests, with the checker role still failing on `drive_folders.list`. Treat this intermittent failure as unresolved and verify the role matrix on the staging runner. The remaining two skipped cases outside the interrupted files were not counted as passing.

**Company copy.** Six failures in the three copy suites reproduced on the original main checkout. Windows refused `fsync` with EPERM, including in the certificate and copied-user cases. In the concurrent copy test neither operator succeeded. Run the copy checks again on the deployment filesystem. No filesystem or accounting protections were relaxed.

**Release environment.** Docker was unavailable. The native PostgreSQL 16.16 and embedded runs used synthetic data. The web build passed its 250 kB first-load budget at 245.9 kB. Validate the production Node version, storage, database locale, migrations, accounting controls and session behaviour in staging. Full-suite results include the initial failures. Verification after the last corrections covered the affected files. Section 4 lists each rerun.

## 8. Final Release Recommendation

**READY WITH CONDITIONS**

Proceed only to a controlled staging rehearsal after review. Before production approval, rerun the complete suites on a supported runner with the target collation, resolve or obtain explicit release-owner acceptance for the pre-existing copy, Drive and ledger failures, rehearse migrations with the release client and API, and have accounting review any historical exceptions. The focused regression suite and all 60 browser checks passed. No external release action was taken.
