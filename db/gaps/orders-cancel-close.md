# Gaps: sales order cancel / close (verdict V4 §4, Brief A)

`orders.cancel` = `app.cancel_sales_order`, `orders.close` = `app.close_sales_order` (0028, 0029), no
migration. Today's database rules, pinned by `api/test/orders-v4.test.ts`:

- **0059: "Verrouiller" is now the real lock** (`orders.lock` / `orders.unlock`, `sales_orders.locked`); `orders.close`
  ("Clôturer", no web button) is not the lock. A locked order refuses cancel / close (`invalid_transition`);
  deliveries and invoicing go on (`api/test/order-lock.test.ts`).
- **A closed order (Clôturée, formerly called "Verrouiller") blocks deliveries only.** A new delivery note on it is refused
  (`invalid_transition`); a draft note made before the close is cancelled by the close (0058). **Invoicing is NOT
  blocked**: `invoices.create_from_deliveries` on its posted notes, posting that invoice, and
  `invoices.create` with `salesOrderId` all still work (0029 refuses only a *cancelled* order). So
  "Verrouiller" means "no more deliveries", not "frozen". If the screen must say "verrouillé" in the Odoo
  sense (nothing more), the database rule changes first (migration, own review).
- **Done (0058): cancel or close cancels the order's draft delivery notes** in the same transaction (same
  columns and one audit line per note, as `deliveries.cancel`; reason "commande annulée" / "commande
  clôturée"). Posted notes are never touched; cancel with a posted note is still `document_linked` and
  then nothing changes (a draft beside it stays a draft). Left: a draft created at the very moment of the
  cancel (`app._create_delivery_note` does not lock the order) can survive as a draft; it still cannot be
  posted (order not open) and can be cancelled by hand.
- **document_linked counts header links only**: a posted delivery note or a draft / posted invoice whose
  `sales_order_id` is the order. A document tied to the order's lines but not its header would not block
  the cancel (the app always fills the header, so not reachable from the API today).
- **Who / when of a cancel** is not stored on the order (audit trail only). "Annulé le … par …" on the
  form or PDF = later migration.
- **orders.aggregate** leaves cancelled orders out of its totals when no status filter is chosen (0058,
  `p_hide_cancelled`, as quotes); orders.list / orders.calendar show every status (see
  `list-activity-states.md`).
