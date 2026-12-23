# 02. Document lifecycle and state machines (sales, purchasing, invoicing)

Scope: quotes, sales orders, deliveries, returns, invoices, credit notes, purchase orders, receipts, supplier bills.
Compared with Tryton (`sale`, `purchase`, `account_invoice`) and iDempiere (`MOrder`, `MInvoice`, `MInOut`, `DocumentEngine`).
Analysis only, from reading code. Nothing was run. PR #894 (services never move stock, draft delivery lines) is not in this copy.
Migration paths below are under `db/migrations/`. Each function is cited at its latest definition.

## 1. What Mosaid does today

The rules live in PostgreSQL. The API calls one `app.*` function per action, and each function locks the document
(`FOR UPDATE`), checks its status, then writes.

### Sales

| Document | States and moves | Main functions |
|---|---|---|
| Quote | draft -> sent -> accepted / refused; draft or sent -> cancelled; `expired` exists but nothing sets it | trigger `0051_quote_transitions.sql:9-20`; `update_quote` `1403_calc_quote_bridge.sql:676`; `accept_quote` `0028_sales_documents.sql:799`; `confirm_quote` `0049_quote_confirm_cancel.sql:61` |
| Sales order | open -> closed or cancelled; separate `locked` flag. No edit after creation | `0059_order_lock.sql:59-160`; `_insert_sales_order` `0735_vat_rounding_per_rate.sql:376` |
| Delivery note | draft -> posted -> cancelled (stock reversed) | `_create_delivery_note` `0745_delivery_source_store.sql:11`; `_post_delivery_note` `0756_stable_stock_lock_order.sql:10`; `cancel_delivery_note` `0901_multi_line_stock_lock_order.sql:801` |
| Delivery return | draft -> posted / cancelled; refused once the note line is invoiced | `post_delivery_return` `0901_multi_line_stock_lock_order.sql:656` |
| Invoice | draft -> posted (final), or draft -> cancelled. A posted invoice is corrected only by credit note | `post_invoice` `1570_deposit_invoices.sql:881`; `update_invoice` `0031_block3_review_fixes.sql:31`; `cancel_draft_invoice` `0677_credit_note_cancel_lock_order.sql:16` |
| Credit note | draft -> posted / cancelled; drafts cannot be edited | `create_credit_note` `1571_deposit_tryout_fixes.sql:22`; `post_credit_note` `1570_deposit_invoices.sql:1469` |
| Customer refund | money given back against a credit note or overpayment | `1601_customer_refunds.sql:276` |

### Purchasing

| Document | States and moves | Main functions |
|---|---|---|
| Purchase order | draft -> sent -> closed; draft or sent -> cancelled | `0025_purchasing.sql:373-473` |
| Receipt | draft -> posted -> cancelled | `update_receipt_draft` `1498_purchase_quantity_and_supplier.sql:372`; `_post_receipt` `1498:461`; `post_receipt_once` `0732_receipt_over_confirm.sql:91`; `cancel_receipt` `0901:851` |
| Supplier bill | proposed or needs_check -> confirmed or rejected. Confirmed is final | `update_supplier_invoice` `1435_calc_service_bill_edits.sql:3`; `confirm_supplier_invoice` `1496_receipt_allocations.sql:2`; `reject_supplier_invoice` `0026_supplier_invoices.sql:531` |

### Protections already in place

- **Immutability by trigger**, for every database role: quotes, orders, delivery notes (`0028_sales_documents.sql:449-461`),
  invoices (`0029_invoices.sql:235-238`), purchase orders (`0025_purchasing.sql:260-263`).
- **Replay safety**: `client_events` with a request hash and an advisory lock (`0047_money_events.sql:29-62`).
  The same event id gives the same result; the same id with other content is refused.
- **Ceilings under row locks**: over-delivery (`0756:10-100`), over-invoicing by the item's invoice policy
  (`0077_invoice_policy.sql:111`, `0780_credit_note_return_order_invoicing.sql:17`), over-credit per line and per VAT rate
  (`1570:1469`), over-receipt needs an explicit yes (`0732:91`), over-billing of a receipt line (`1496`).
- **Fixed lock order** (document, order lines, counters, `item_costs`) to avoid deadlocks (`0756`, `0901`).
- **Number given only at posting**, with a date guard against back-dating (`0029_invoices.sql:96-112`).
- **Optimistic checks, in a few places only**: quote confirm by the assistant (`1541_quote_confirm_once.sql:3-56`),
  text checks (`expectedRev`), attendance, calculator versions, supplier-bill check by content hash (`0328_locked_payment_settlement.sql:197`).

## 2. Where Tryton is stronger

- **Stale writes are refused generically.** A client sends the last-modified stamp of what it read; a write or delete on a
  record changed since then fails with a concurrency error (`trytond/model/modelsql.py`, `__check_timestamp`).
  Every model gets this without code of its own.
- **One declared transition table per model.** Allowed moves are a set of pairs, so the life of a document is readable in
  one place. Mosaid has this for quotes only (`0051`); elsewhere it is spread across function bodies.
- **Way back before commitment.** A quotation or a cancelled sale can return to draft and be edited.
- **Delivery and invoicing problems are a visible state.** If a generated shipment or invoice is cancelled, the sale shows
  an exception and the user chooses, document by document, to recreate it or to give it up.
- **"Refund" in one step**: create the credit note, post it, reconcile it with the invoice and mark the invoice cancelled.
- **A company switch decides whether posted customer invoices may be cancelled at all.** Cancelling makes a reversing
  entry; it never deletes one.

## 3. Where iDempiere is stronger

- **A shared document engine** (`DocumentEngine.java`): one vocabulary of states and actions, one place that says which
  actions are valid for a given state, and hooks before and after each action.
- **Reversal is a first-class action.** `MInvoice.voidIt` cancels a draft in place; for a completed invoice it creates a
  reversing document, linked both ways, undoing matches and allocations. If the period is closed it dates the reversal in
  an open period instead. This exists for supplier invoices too.
- **Closing an order short** sets the ordered quantity to the delivered quantity and keeps the lost quantity for reporting
  (`MOrder.closeIt`).
- **Re-activating** a completed order for correction, with rules per document type.
- **Credit control inside the order's prepare step.**
- Optimistic locking exists on the `Updated` column, but it is **off by default** (system property).

Not worth copying for small companies: configurable document types per flow, approval hierarchies, pick and ship
confirmation documents, the match tables. They add screens and settings for little gain.

## 4. Edge cases Mosaid currently misses

### E1. A draft is confirmed with content the person never saw. CONFIRMED
Amina opens draft invoice (1 000 DH) to check it. Youssef (or the assistant, which writes drafts) changes a line to
10 000 DH and saves. Amina clicks **Confirmer**. The invoice posts at 10 000 DH, takes a legal number and cannot be edited.
The only fix is a credit note.
- `app.post_invoice` takes only id, delivery store and exemptions (`1570:881`; `api/src/registry/sales.ts:561`).
  It re-reads and locks the current rows (`1570:913`), so the totals are consistent, but not the ones Amina saw.
- `text_rev` protects this only while a text check is required: the customer's first invoice (`1570:1036`).
- Same shape for: supplier bill confirm (`api/src/registry/money.ts:121`; only a bill that needs a check has a content hash),
  purchase order send (`0025:400`; `purchasing.ts:470`), quote send (`sales.ts:177`), receipt post (`0732:91`).
- Quote confirm already has the protection, but the web does not use it: `web/src/apps/ventes/devis.form.ts:485`
  calls `quotes.confirm` with no `expectedRevision` (optional in `contract/src/ops/sales.ts:466`).

### E2. Two people edit the same draft; the first save is silently lost. CONFIRMED
Both open the draft. A changes the price and saves. B, whose screen still shows the old lines, adds a line and saves.
The line-replacing update deletes A's lines and writes B's. No message.
- No expected version in: `update_invoice` (`0031:31`), `update_quote` (`1403:676`), `update_purchase_order`
  (`0025:373`), `update_receipt_draft` (`1498:372`), `update_supplier_invoice` (`1435:3`).
- Searched: `expected`, `revision`, `version`, `updated_at`, `If-Match`, `etag` in `contract/src/ops`, `api/src`.
  The row locks prevent two writes at the same instant, not a write based on an old read.
- The audit log records both writes, so the loss can be traced afterwards, not prevented.

### E3. A confirmed supplier bill cannot be undone. CONFIRMED
A buyer confirms a bill under the wrong supplier or with a wrong amount. There is no cancel or reverse function:
`reject_supplier_invoice` accepts only proposed or needs_check (`0026:531`). Searched for void, cancel, reverse and
unconfirm functions on `supplier_invoices`; the `cancelled` value added by `0035_plan3_final_fixes.sql:64` is used by
expenses. The way out is to type a supplier credit note that the supplier never issued, with an invented reference,
which then sits in the VAT and accounting records. Customer invoices are rightly final; a supplier bill is only our own
recording of someone else's document.

### E4. An expired quote is accepted at old prices. CONFIRMED
A quote valid until March is confirmed in December. `accept_quote` (`0028:799`) and `confirm_quote` (`0049:61`) never
read `valid_until`, and the web confirm action shows no warning. `expired` is never set (`0028_sales_documents.sql:27`
says so), so the "expired" filter in `web/src/apps/ventes/devis.analysis.ts:16` stays empty.

### E5. A delivery line not tied to its order line escapes the ceiling. CONFIRMED in the function, not reachable from the web dialog
An order has two lines of the same item. An API or agent caller creates a delivery for the order without
`salesOrderLineId`. `_insert_delivery_lines` ties the line automatically only when exactly one order line matches
(`0028:965-1026`), otherwise it stays unlinked. The over-delivery check counts linked lines only (`0756`), so the order
can be shipped twice and still show as not delivered. The web dialog always sends the id
(`web/src/apps/ventes/livraison.logic.ts`). PR #894 touches draft delivery lines: re-check after it merges.

### Looked at and judged deliberate (not reported as bugs)
- A returned quantity cannot be delivered again on the same order line (`0168_delivery_returns.sql:43-44`). A customer
  replacement therefore needs a new order. Purchasing does reopen it (`0907` tests). Worth a product decision.
- A purchase order with receipts can be cancelled (`0025:455`); receipts stay and the goods stay billable
  (`contract/src/ops/purchasing.ts:48-51`). The status "Annulé" on a partly received order can still confuse.
- A price-only credit note reopens the order line for invoicing (`0780` header; tested in `p1d-money-accountant.test.ts`).
- An invoiced delivery note stays "invoiced" after a full credit note; re-billing goes through the order line.

## 5. Recommended native implementation

### P0 (data integrity)

**P0-1. Expected revision on every draft edit and every commit (E1, E2). Effort M.**
- Design: copy the pattern of `app.quote_confirm_revision` (`1541`). One `STABLE` function per document returning a hash
  of header plus lines. No new column and no trigger. `*.get` returns it as `revision`; `*.update`, post, send and confirm
  accept `expectedRevision`. Compare **after** the `FOR UPDATE`, in the same function; mismatch -> existing error
  `value_changed`. The screen reloads the document and says it changed, so the user reads it again before acting.
- Also hash the lines the database recalculates (deposit deductions), so the user sees them before confirming.
- Rollout: optional at first so installed PWA copies keep working; web and assistant always send it; make it required later.
- Order: invoices (update, post), supplier bills (update, confirm), purchase orders, quotes, receipts.
- Targets: new migration restating the wrappers (`*_once` where they exist; add the value to the event hash only when
  present, as `0911` does for lots, so old replays still match); `contract/src/ops/{sales,money,purchasing}.ts`;
  `api/src/registry/{sales,money,purchasing}.ts`; `web/src/apps/{ventes,achats,comptabilite}` forms.
- Test: database test per document: read revision, change a line, commit with the old value -> `value_changed`, status
  still draft, no number consumed. Replay of a successful event still returns the first result.

### P1 (workflow gaps)

**P1-1. Cancel a wrongly confirmed supplier bill (E3). Effort M/L.**
- `app.cancel_supplier_invoice_once(event, id, reason)`, PIN. Allowed only with no payment allocation, no credit note,
  no supplier return link, and VAT period not declared. Reverse the stock revaluations and the receipt the bill itself
  created with compensating movements (never delete), post the reversing journal entry, release the matched receipt
  lines, keep the row as `cancelled` with reason and author. Refuse with a named reason otherwise (then use a credit note).
- The unique index on supplier reference covers only `confirmed` rows (`0026:106`), so the bill can be re-entered.
- Targets: new migration (status guard trigger, ledger, stock); `contract/src/ops/money.ts`; `api/src/registry/money.ts`;
  `web/src/apps/comptabilite/bills.dialogs.tsx`.
- Test: confirm, cancel, compare stock, `item_costs`, ledger balance and VAT return with the state before; re-enter the
  same reference.

**P1-2. Quote expiry (E4). Effort S.**
- In `confirm_quote_once` / `accept_quote`: if `valid_until < app.today()`, refuse with `quote_expired` unless the caller
  passes an explicit yes (same shape as over-receipt confirmation). Compute "expired" on read
  (`status = 'sent' and valid_until < today`) instead of adding a nightly job.
- Targets: new migration; `api/src/registry/sales.ts`; `web/src/apps/ventes/devis.form.ts`, `devis.analysis.ts`.
- Test: quote dated yesterday: refused without yes, accepted with yes; appears under the "expired" filter.

**P1-3. "Refaire" a sent quote or confirmed order. Effort S.**
- Orders cannot be edited and sent quotes cannot return to draft. The web already has "Dupliquer". Add only the missing
  half: a link from the copy to its source and, when the copy is confirmed, cancel the source in the same transaction
  (allowed only when nothing is delivered or invoiced, the existing `_sales_order_linked` rule). Gives Tryton's way back
  without changing a sent document.
- Test: redo a confirmed order: old one cancelled, new one linked; refused once a delivery is posted.

**P1-4. Require the order line on order deliveries (E5). Effort S.**
- In `_insert_delivery_lines`: when the note has an order and the item is on it but no single line matches, refuse
  (`invalid_event`). Items not on the order stay allowed only if that is intended.
- Test: two lines of one item, create without line id -> refused.

### P2 (later)

- **One transition table per document** as a `BEFORE UPDATE OF status` trigger, like `0051`, for orders, delivery notes,
  invoices, purchase orders, receipts, bills. Cheap safety net against a future function that forgets a check. Effort S each.
- **Replacement after a customer return** (deliver again on the same order), if the product wants it. Effort M.
- **Label for a cancelled purchase order that has receipts**: offer "Verrouiller" (close) instead of "Annuler" once
  something is received (`web/src/apps/achats/commandes.form.ts:239`). Effort S.
- **Event id on the one-way actions** that lack it (invoice post, quote send, order cancel/close), so a lost answer
  returns success instead of "already decided". No money risk today. Effort S.

### Where Mosaid is already stronger here (keep)

- Rules and immutability are enforced in the database for every role, not only in application code.
- Posted customer invoices cannot be cancelled or re-opened: right for Moroccan legal numbering. Do not copy
  iDempiere's re-activate or Tryton's posted-invoice cancel for sales.
- Gapless number only at posting, date guard, legal mentions and first-invoice check before posting.
- Replay-safe writes with a request hash, which matters on poor mobile connections.
- Concurrent partial deliveries, invoices, credit notes and receipts are checked under explicit row locks.
- PIN thresholds on money actions, and the assistant proposes while a person confirms.

### Not checked
- Nothing was executed; edge cases come from reading SQL and TypeScript.
- Supplier returns, deposit and marchés (décompte) flows were only skimmed.
- Accounting reversal rules and stock valuation are covered by the other audit files.
