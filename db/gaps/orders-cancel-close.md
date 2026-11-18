# Gaps: sales order cancel / close (verdict V4 §4, Brief A)

`orders.cancel` = `app.cancel_sales_order`, `orders.close` = `app.close_sales_order` (0028, 0029), no
migration. Today's database rules, pinned by `api/test/orders-v4.test.ts`:

- **A closed order ("Verrouiller") blocks deliveries only.** A new delivery note on it is refused
  (`invalid_transition`), and so is posting a draft note made before the close. **Invoicing is NOT
  blocked**: `invoices.create_from_deliveries` on its posted notes, posting that invoice, and
  `invoices.create` with `salesOrderId` all still work (0029 refuses only a *cancelled* order). So
  "Verrouiller" means "no more deliveries", not "frozen". If the screen must say "verrouillé" in the Odoo
  sense (nothing more), the database rule changes first (migration, own review).
- **Cancel with only a draft delivery note is allowed, and the draft is left behind** as a draft. It can
  no longer be posted (`invalid_transition`: no stock leaves for a cancelled order) and can be cancelled by
  hand (`deliveries.cancel`). Not cleaned up automatically: a follow-up rule may cancel it with the order.
- **document_linked counts header links only**: a posted delivery note or a draft / posted invoice whose
  `sales_order_id` is the order. A document tied to the order's lines but not its header would not block
  the cancel (the app always fills the header, so not reachable from the API today).
- **Who / when of a cancel** is not stored on the order (audit trail only). "Annulé le … par …" on the
  form or PDF = later migration.
- **orders.aggregate** keeps cancelled orders in its totals when no status filter is chosen (see
  `list-activity-states.md`).
