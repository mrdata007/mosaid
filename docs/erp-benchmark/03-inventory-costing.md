# ERP benchmark 03: inventory, lots and costing

Scope: Mosaid (branch copy of main at 54fc34f1d) against Tryton (`stock`, `stock_lot_sled`, `stock_shipment_cost`, `account_stock_landed_cost`) and iDempiere (`MStorageOnHand`, `MCostDetail`, `MInventory`, `MInvoiceLine` landed cost allocation). Clean room: only rules and patterns are described, no code was copied.

Method: reading only. Nothing was run against a database, so every CONFIRMED below means "I read the code path that allows it", not "I reproduced it". SQL functions are cited at their latest definition. PR #894 (services never move stock) is left out.

## 1. What Mosaid does today

Paths are relative to the repo; `db/migrations/` is shortened to `mig/`.

**Ledger of movements**
- `stock_movements` is append-only (trigger, `mig/0006_stock.sql:90-108`). `stock_levels` and `item_costs` are derived and written only by SECURITY DEFINER functions; `app_user` gets SELECT only.
- Quantities cannot go negative in the database: `CHECK (qty_base >= 0)` on `stock_levels`, plus checks on `item_costs` (`mig/0006_stock.sql`, table definitions).
- One posting core, `app._post_stock_movement` (`mig/0407_stock_post_active_location.sql:15`): locks the item cost row (line 87), then the level row (line 88), refuses `insufficient_stock` (line 110), refuses inactive stores.
- A single lock order across multi-line posts (company, then `item_costs` by item id): `mig/0756_stable_stock_lock_order.sql`, `mig/0901_multi_line_stock_lock_order.sql:25`. Counts and supplier returns use a no-wait variant (`mig/0592_supplier_returns.sql:341-345`).

**Valuation**
- Weighted average cost (CMUP) per item across all stores; emptying an item takes the whole remaining value (`app._outbound_value`, `mig/0006_stock.sql`).
- Cost basis HT or TTC per company, with a controlled switch (`mig/0728_cost_basis_switch.sql`).
- Bill price differences against a receipt revalue only the quantity still on hand and record the unposted rest (`mig/1496_receipt_allocations.sql:343-396`, `app._post_revaluation` in `mig/0026_supplier_invoices.sql:170`).
- Reversal is value-exact and refused if it would leave a negative value (`app._reverse_stock_movement`, `mig/0728_cost_basis_switch.sql:1086`).

**Lots and expiry**
- `batches` with optional `expiry_date` (`mig/0005_catalog.sql:67-72`).
- FEFO: `app.suggest_batches` skips expired lots (`mig/0027_block1_review_fixes.sql:96-120`). Deliveries and fabrication use it; transfer and scrap fall back to it server side (`app._fefo_pick`, `mig/0755_fefo_fallback_transfer_scrap.sql:19`; scrap may take expired lots).
- A second receipt or count with a different expiry for the same lot is refused (`mig/1498_purchase_quantity_and_supplier.sql:570-589`, `mig/1240_batch_expiry_conflict.sql`).
- Lot list with expired / 30-day filters (`mig/0665_lots_days_left.sql`) and a home tile.

**Documents**
- Counts: expected quantity frozen at start; if stock moved, nothing posts and lines are flagged stale (`mig/1320_pin_reduction.sql:941`, stale check at 1000-1009). Reason required for a difference; PIN on large value.
- Customer returns go back into the lots that were delivered (`mig/0800_delivery_return_invoiced_dn.sql:104-142`); supplier returns are capped by what the receipt line received (`mig/0592_supplier_returns.sql:329-337`).
- Fabrication output value = confirmed materials + labour (`app.close_production_run`).

**Books**
- No entry per movement by default: `ledger_settings.stock_posting` is `'monthly'` (`mig/0300_ledger_core.sql:122`; `per_move` is an option). At month lock, each stock account is brought to the summed value of movements up to month end (`app._ledger_post_stock_month`, `mig/0308_ledger_periods.sql:142-227`). This fits periodic stock and is kept as is below.

## 2. Where Tryton is stronger

- **Expiry is a product policy.** Each product says whether an expiry date is not used, optional or required; a required date blocks entry without it. A removal date (shelf life) is kept apart from the expiry date and reduces forecast stock ahead of time.
- **Expired goods are blocked on every sensitive move** (to or from supplier, customer, production, packing output), not only on picking suggestions. A dedicated group may override, and still gets a warning.
- **Lot dates are editable but protected**: a change is refused only when it would rewrite a closed stock period.
- **Stock period close**: after closing a date, no move may be created or altered on or before it, and closing is refused while reserved moves are still open in it.
- **Landed cost is a document** (draft, posted, cancelled) linking supplier invoice lines to incoming shipments, filtered by product or category, spread by value or weight, with rounding remainders redistributed. It stores the factors used, so cancel undoes exactly what post did.
- **Moves have states** (draft, reserved, done, cancelled) with database constraints (quantity not negative, source differs from destination) and no edits to done moves.

## 3. Where iDempiere is stronger

- **Landed cost allocation bases**: quantity, weight, volume, cost or line, against a whole receipt or one line, with a zero-base refusal and a rounding pass.
- **Cost detail history**: every cost effect is a row tied to its source document; a later price correction is applied as a delta on that row, so a unit cost can be explained document by document.
- **Material policy per product**: FIFO or LIFO by receipt date, or by lot guarantee date (FEFO), with a minimum guarantee date filter on picking.
- **Period control on stock documents**: physical inventory checks that the accounting period of its movement date is open and whether back-dating is allowed.
- **Row locks on request** (`FOR UPDATE` with timeout) when reading stock to allocate.

## 4. Edge cases Mosaid currently misses

### E1. Ticking or unticking "lot tracking" on a product that has stock strands the stock. CONFIRMED

`app.set_item_stock_settings` refuses this change when any stock level is non-zero (`mig/0594_stock_settings_and_lots.sql:44-49`). `app.save_item` does not: it guards a base unit change (`mig/0575_item_number_rollover.sql:105-108`) but writes `tracks_batches` unconditionally (line 119). Two user paths reach it:
- the product form, Inventory tab (`web/src/apps/ventes/produits.form.ts:144, 297, 398`, then `items.save`, `api/src/registry/catalog.ts:80-88`);
- the Excel product import with a lot-tracking column on existing items (`api/src/imports/targets/items.ts:356`).

Scenario: a shop has 40 cartons of jam without lots. The owner ticks "lot tracking". The screen still shows 40. A delivery asks FEFO for lots, finds none (the 40 have `batch_id` NULL) and says insufficient stock. A transfer, a scrap and a count of those 40 also fail on the batch rule (`app._check_item_batch`, `mig/0011_review_fixes.sql:499`). Unticking has the mirror effect on lotted stock. If new receipts arrive after the tick, one half of the stock stays stuck whichever way the box is set. It can be undone by toggling back and emptying each half, but nothing tells the user that.

Searched: every definition of `save_item` and `set_item_stock_settings`, triggers on `public.items` (only `audit_row` on `invoice_policy`), `db/test` for a toggle guard (tests cover only `set_item_stock_settings`).

### E2. Import freight, customs and transit never reach item cost. CONFIRMED (absent)

Searched migrations, contract, api and web for landed cost, customs, freight, transit and "frais d'approche": the only hits are estimating templates in the calculation module. No supplier-bill or receipt function spreads a charge over items.

Scenario: the company buys 100 000 DH of goods in China and pays 30 000 DH of freight, duty and transit. The CMUP is 100 000; the 30 000 sits in expenses. Item margins look about 30 points of cost better than they are, prices are set too low, and the monthly stock entry and year-end stock value are understated (CGNC includes purchase accessory costs in the cost of goods in stock). The only workaround, `stock.revalue`, has no screen (no caller of `stockRevalue` in `web/src`), and needs hand allocation item by item.

### E3. A wrong or missing lot expiry can never be corrected. CONFIRMED

No function updates `batches`, and no op edits a lot (only `batches.list` and `batches.suggest`). Receipt does not require an expiry for a lot-tracked item. A later receipt or count that supplies the right date is refused (`mig/1498_...:583-589`), including when the stored value is empty. A count of an existing lot refuses any expiry (`mig/1240_batch_expiry_conflict.sql:276-277`).

Scenario: a storekeeper types 2072 for 2027, or leaves the date empty. FEFO sends that lot out last and it is never blocked as expired. There is no way to fix it in the app.

(The database does grant `UPDATE (batch_number, expiry_date)` to `app_user`, `mig/0005_catalog.sql:118`, but no code path uses it.)

### E4. Expired stock counts as available, so no reorder alert. CONFIRMED

`app.low_stock_items` (only definition, `mig/0006_stock.sql:440-455`) and the "usable" quantity in `stock.items` (`api/src/registry/inventory.ts:151-157`) exclude only damaged stores. FEFO excludes expired lots.

Scenario: minimum 20, on hand 30, all expired yesterday. The list shows 30 usable, no reorder line appears, and the delivery fails with "insufficient stock" (`app._post_delivery_note`, `mig/0756_...`), with no mention of expiry. Fabrication does say `expired_only`.

### E5. Stock is dated when posted, not by document date. CONFIRMED, partly by design

`app._post_receipt` passes `now()` as the movement time, not `receipt_date` (`mig/1498_...:593`); deliveries do the same. The month entry selects by that time (`mig/0308_ledger_periods.sql:192`).

Scenario: goods received 29 December, entered 4 January, are absent from 31 December stock value. Posting at "now" protects the CMUP sequence, so do not back-date the cost calculation; the gap is that nothing warns the user. The ledger checks list "received not billed", but I found no "posted after month end" check.

### E6. Smaller points

- **Site count overwrites** (SUSPECTED): `app.site_stock_count_once` (`mig/1320_...:898`) applies counted minus current level with no expected quantity. A consumption recorded between counting on site and submitting is cancelled by the adjustment. The warehouse count is protected against this; the site count is not.
- **No lot choice on a delivery note** (CONFIRMED): posting always takes FEFO; a customer who requires a given lot cannot be served from the delivery screen.
- **Direct table grants** (CONFIRMED, latent): `app_user` may UPDATE `items.tracks_batches` and `base_unit_id` directly (`mig/0005_catalog.sql:115`), bypassing function guards. No API path does it today.

## 5. Recommended native implementation

### P0: data integrity

| Id | What | Target files | Effort | How to test |
|----|------|--------------|--------|-------------|
| P0-1 (E1) | A `BEFORE UPDATE OF tracks_batches` trigger on `items`: when the value changes, lock the item cost row and refuse (`invalid_transition`) if any level is non-zero. A trigger covers `save_item`, the import, the settings op and direct updates. Keep the check in `set_item_stock_settings`. Show a clear message on the product form and in the import report. Before shipping, run a read-only query for already stranded rows (levels above zero with no lot on a tracked item, or with a lot on an untracked one) and fix them with a paired out and in adjustment. | new `db/migrations/NNNN_item_tracking_guard.sql`; `web/src/apps/ventes/produits.form.ts`; `api/src/imports/targets/items.ts` | S | db test: item with stock, `app.save_item` flipping the flag both ways is refused; empty item succeeds; import test with a lot column on a stocked item reports the line. Check the existing tests that flip the flag as admin still pass. |

### P1: high-value workflow gaps

| Id | What | Target files | Effort | How to test |
|----|------|--------------|--------|-------------|
| P1-1 (E2) | **Import costs ("frais d'approche")**, one simple document: pick one or more posted receipts, enter charge lines (freight, duty, transit) or link confirmed service lines of supplier bills, spread by value (default) or by weight (`items.weight_grams` exists). Round by largest remainder so parts equal the total. Post one revaluation per item through `app._post_revaluation`, using the same on-hand limit and "unposted" record as bill price differences. Store every allocation so cancel reverses exactly. Each bill line can be allocated once. Recoverable import VAT stays out of cost on an HT basis. No new ledger code: the month entry picks up the value, and the freight expense stays in class 6, offset by stock variation. | new `db/migrations/NNNN_landed_costs.sql`; new `contract/src/ops/landed-costs.ts`; `api/src/registry/`; a screen under `web/src/apps/achats/` | L | Golden test: 2 items, 3 charges, exact centime total; partly sold item gives posted + unposted = total; cancel restores values; HT and TTC; two concurrent posts; month lock moves the stock account by the posted sum. |
| P1-2 (E3) | **Correct a lot's expiry or number** through one function (permission `stock.correct`, reason required, audited). Add an "expiry required" switch per item and enforce it in receipt, count and run close. Allow a receipt to fill an empty expiry after a confirm. Revoke the unused column grant. | new migration; `contract/src/ops/inventory.ts`; `web/src/apps/inventaire/lots.tsx` | S/M | Correct a lot and check FEFO order changes; audit row written; receipt without date on a "required" item refused. |
| P1-3 (E4) | Exclude expired lots from the reorder rule and from "usable"; show the expired quantity apart. Return `expired_only` from delivery posting as fabrication does, with a "scrap the expired lot" action. | new migration restating `app.low_stock_items` and `app._post_delivery_note`; `api/src/registry/inventory.ts`; inventory screens | S | Item with only expired stock appears in reorder; delivery gives the new code; scrap still works. |

### P2: later

- **Posting-date warning** (E5): on posting, warn when the document month differs from the current month; add a month-lock check listing such documents. Do not back-date movements. S.
- **Site count**: send the level the user saw as an expected value and refuse if it moved (E6). S.
- **Choose a lot on a delivery line** (optional field, FEFO when empty; refuse expired). M.
- **Minimum days left before delivering** to a customer, per item. S. Only if a food or pharmacy customer asks.
- **Revoke direct UPDATE** on `items` and `batches` columns that have functions, after checking seeds and tests. S.

Not recommended: stock move states and reservation engine, FIFO/LIFO cost layers, multiple costing methods per accounting schema, perpetual stock accounting (the monthly entry already does the job, and no harm was found that needs more), bin-level locators. A general stock period lock is not needed while every movement is dated "now": no one can back-date into a closed month through the document posts read here (manual entry also passes `now()`, `api/src/registry/stock.ts:10`).

### Mosaid is already stronger here

- Negative stock is impossible at database level; in iDempiere it is a warehouse setting.
- Balances are not writable by the application role, and movements are immutable for every role.
- One documented lock order for multi-item posts, idempotent `_once` operations with client event ids.
- Counts refuse to post over movements made since the count started.
- Bill price differences revalue only what is still on hand and say what was not applied.
- PIN on large write-offs and count differences, plus a stock destruction record (`mig/0323_stock_destruction_pv.sql`).
- HT/TTC cost basis switch with history, specific to local VAT situations.

## Not checked

- Nothing was executed; no test suite, no database, no screen.
- How import VAT (customs declaration) and foreign-currency supplier bills are entered. I found no currency field on supplier invoices (`mig/0026_supplier_invoices.sql`, later `ADD COLUMN currency`), but did not trace the VAT side.
- The `per_move` ledger mode, and lock order of the newest `post_credit_note` beyond seeing it calls the shared lock helper (`mig/1570_deposit_invoices.sql:1662`).
- Project cost of site stock and fabrication split runs were not reviewed in depth.
- Tryton and iDempiere were sampled on the named areas, not audited whole.
