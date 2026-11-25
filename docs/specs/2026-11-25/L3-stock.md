# L3 — Stock: count sheets, supplier returns, stock settings (migrations 0590–0599)

Read against `origin/main` on 2026-11-25. Fixes BUG-012, 041, 042, 043.

## Goal
The stock keeper counts a store, posts the differences with a reason, sends goods back to a supplier from a validated receipt, and sets stock minimum and lot tracking, with stock quantity and value staying exact.

## What exists today (build on it)
- One engine: `app.post_stock_movement` (last restated 0407). Lock order: company row (share) → `item_costs` → `stock_levels`. Positive adjustment valued at current average cost (last purchase price if no stock); outbound at `_outbound_value`; `insufficient_stock` if short.
- `stock.count` op → `app.count_stock_once` (0236): ONE line, right `stock.post`, no PIN, no document, no reason. No screen uses it.
- Movement type `supplier_return` exists, but only a supplier credit note with `return_qty` posts it (0099/0320), at bill confirmation.
- `items.min_qty_base` and `items.tracks_batches` exist; only `app.save_item` (`catalog.edit`) writes them.
- `batches.list`, `batches.suggest` (FEFO) exist. Menu leaf "Ajustements" is replica-only.

## A. Inventory count sheet
1. **Start** (`stock.post`): pick one location (not a site, active), scope = all items with stock there / chosen items. The sheet stores each line's expected quantity at that moment. One open sheet per location.
2. **Count**: type counted quantity per line (per lot for lot-tracked items). Add a line for an item or lot found but not expected. Uncounted lines are left alone and shown as "non comptés".
3. **Reason** per line with a difference: comptage, casse, perte, vol, péremption, erreur de saisie, autre (+ free note, required for "autre").
4. **Validate** (`stock.correct` + PIN): all or nothing. If the live level of any counted line is no longer the expected one (stock moved since the start), nothing is posted and those lines are flagged "le stock a bougé, recompter". "Rafraîchir" re-reads the expected quantity and clears the count of that line.
5. Posting writes one `adjustment` movement per line with a difference (source `stock_count_line`), through the engine. Zero difference: no movement. The sheet becomes read-only with number, who, when.
6. A posted sheet is never edited. A wrong line is corrected by a new sheet.

## B. Supplier return from a receipt
1. On a validated receipt: button "Retourner au fournisseur". Also "Nouveau" on the new list "Retours fournisseurs" (pick a receipt first).
2. Lines come from the receipt. Quantity ≤ received − already returned. Lot = the receipt line's lot by default; if that lot is short, the FEFO suggestion is proposed and the keeper picks.
3. **Post** (same right as posting a receipt, see 0561; no PIN): one `supplier_return` movement per line out of the chosen location, through the engine. Number from its own counter.
4. **Cancel** a posted return: reversal movements, refused once a confirmed credit note is linked.
5. **No double exit**: `supplier_invoice_lines.supplier_return_line_id` (new). A credit note line linked to a posted return posts NO second movement at confirmation. The "already returned" cap counts both posted returns and credit-note returns.

## C. Stock settings and lots
- New narrow op to set stock minimum and lot tracking: right `stock.post` OR `catalog.edit`. No price, name or code can change through it.
- Lot tracking can be switched only while the item has zero stock everywhere (otherwise unlotted stock would be stuck). Clear message.
- New read-only screen "Lots": item, lot, expiry, quantity, location; filters expired / expires within 30 days; sorted by expiry (FEFO order).

## D. Nouveau buttons
- `/a/inventaire/stock` form: "Nouveau" goes to the product form when the person holds `catalog.edit`, else hidden (today it opens a dead form).
- Ajustements (count sheets), Retours fournisseurs: working "Nouveau". Customer returns keep being born on a delivery note: show that hint instead of a button.

## Data model
- **0590** `stock_counts` (number, location_id, status draft/posted/cancelled, started_by/at, posted_by/at, note), `stock_count_lines` (count_id, item_id, batch_id, expected_qty_base, counted_qty_base, reason, note, movement_id; unique per count+item+batch). Unique open sheet per location. RLS company + stock read rights; writes by functions only; posted rows immutable.
- **0591** functions `app.stock_count_start_once`, `_save_lines`, `_refresh_line`, `_post_once`, `_cancel`.
- **0592** `supplier_returns`, `supplier_return_lines` (receipt_line_id, item_id, batch_id, qty_base, movement_id), functions create / update / `post_once` / `cancel_once`, the link column on `supplier_invoice_lines`.
- **0593** restated bill confirmation: skip the movement when the line is linked. **Only after #48 (VAT 0331) is merged**, from the then-latest body.
- **0594** `app.set_item_stock_settings(item, min, tracks_batches)`.

## API ops (new files `contract/src/ops/stock-count.ts`, `supplier-returns.ts`; `api/src/registry/stock-count.ts`, `stock-returns.ts`)
| Op | Right | PIN |
|---|---|---|
| `stock_counts.list` / `.get` | stock.view_movements | no |
| `stock_counts.start` / `.save_lines` / `.refresh_line` / `.cancel` (clientEventId on start) | stock.post | no |
| `stock_counts.post` (clientEventId) → `{ posted }` or `{ staleLines }` | stock.correct | **yes** |
| `supplier_returns.list` / `.get` / `.remaining` (per receipt) | purchases.view | no |
| `supplier_returns.create` / `.update` / `.post` / `.cancel` (clientEventId) | as `receipts.post` | no |
| `items.set_stock_settings` | stock.post or catalog.edit | no |

Value columns only with `stock_value.view`. Existing `stock.count` stays but no screen calls it.

## Screens (FR + AR, 375 + 1440)
Count sheet: desktop = table (item, lot, expected, counted, difference, reason); phone = one card per line with a large number pad field and +/- buttons, search by name or barcode text. Return: lines with max quantity shown. Lots list. All texts in `inventaire.json` FR + AR.

## Files this lane owns
`web/src/apps/inventaire/**`, `web/src/i18n/{fr,ar}/inventaire.json`, `web/e2e/inventaire*.spec.ts`, the 4 new contract/registry files above, `api/test/stock-count*.test.ts`, `api/test/supplier-returns*.test.ts`, `db/migrations/0590–0594`, `db/test/stock-count*.test.ts`, `db/test/supplier-returns*.test.ts`. The product form in `web/src/apps/ventes/` is NOT this lane's.

## Lead changes needed first
1. Empty contract/registry files wired into `contract/src/index.ts` and `api/src/registry/index.ts`; read-op and plan lists; `web/e2e/mock-api.ts`.
2. New error codes if needed (`contract/src/errors.ts`, `api/src/errors.ts`); prefer existing `stale`, `invalid_quantity`, `insufficient_stock`, `invalid_transition`.
3. `web/src/apps/record-links.ts`: kinds `stock_count`, `supplier_return`.
4. Merge #48 before 0593. Decide whether the bills screen (Comptabilité, not this lane) shows "retour déjà sorti du stock".

## Invariants to test (db, each one a test)
1. For every item/location/lot: level = sum of its movements.
2. Per item: `item_costs` quantity = sum of levels = sum of movements; value = sum of movement values.
3. No level and no item value ever below zero.
4. After a count is posted, every counted line's level equals the counted quantity exactly (3 decimals).
5. Zero difference writes no movement.
6. Same `clientEventId` twice: one set of movements, same answer. Other content: `invalid_event`.
7. A movement between start and post: nothing posted, line listed as stale.
8. Count post in parallel with a delivery and a receipt on the same items: no deadlock, invariants 1–3 hold.
9. Two sheets cannot be open on one location.
10. Returned total per receipt line (returns + credit-note returns) never exceeds received, also under two parallel posts.
11. Lot-tracked item: lot required; the return lowers exactly that lot.
12. Cancel of a return restores quantity and value to the cent.
13. Linked credit note confirms with no stock movement; unlinked behaves as today.
14. When the last unit leaves, item value is exactly 0.
15. Site and inactive locations refused. Posted documents immutable for every role.
16. Other company's ids: `not_found`. Without the right: `forbidden_role`. Post without PIN: `pin_required`.
17. FEFO: suggestion order = earliest expiry first, no-expiry last; unchanged by this lane.
18. Lot tracking switch refused while stock exists.
19. On a ledger-live test company, `ledger.checks` stock rows stay at zero difference after counts and returns.

Plus api tests per op, web unit tests, Playwright for count (375, FR + AR) and return (1440).

## Done when
A keeper counts 30 lines on a phone, validates with one PIN, levels match; a return from a receipt lowers stock once; all 19 invariants green.

## Risks
- `stock.correct` requires `stock_value.view`: whoever validates a count sees stock value. Ali decides who gets it.
- The old single-line `stock.count` lets anyone with `stock.post` adjust stock without PIN. Recommend moving it to `stock.correct` in a follow-up.
- 0593 touches the most restated money function in the repo: Fable review required.
