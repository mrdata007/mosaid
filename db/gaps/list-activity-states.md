# Gaps: list activity states and shared list filters (0057)

Verdict W12-W14 §5. Built: (a) `activityState` on quotes.list / orders.list rows, (b) filters + search on
quotes.calendar, (c) search on quotes.aggregate / orders.aggregate. Deferred:

- **`app.record_activity_states` types not served** (-> `invalid_event`): `payment` (its See code depends on
  the row's direction: payments.view for 'in', supplier_payments.view for 'out'), `product`, `item`,
  `production_run` (no See code: any member). Add them with the list op that needs a clock column.
- **customers.list**: done (verdict V4 Brief A) — `activityState` required on its rows, one call per page
  (api test customers-v4); customers.get gives it too.
- **Other lists have no `activityState` yet** (deliveries, invoices, purchase orders, ...): the function
  already serves their types; each list op needs the same `page` / `st` CTEs as quotes.list.
- **Empty page = no call**: when a page has no row, Postgres never runs the function (the LEFT JOIN has no
  outer row). The list's own `app.require_permission('sales.view')` still runs first.
- **Kanban column progress bar counts** (per-group activity counts): not here, with (d).
- **(d) `quotes.activities`** (everyone's planned activities of a list's records): later, before the Block 2
  review stop (verdict §5 (d)).
- **Contract**: done — `activityState` is now required in `QuoteListRow` / `OrderListRow` (web wiring, 2026-11-18).
- **Web calendar test**: done — updated in the wiring task.
- **Aggregate default kept**: with no status filter, quotes.aggregate / margin_analysis leave cancelled
  quotes out (0049); quotes.list / quotes.calendar show every status. Same function, flag
  `p_hide_cancelled`. **orders.aggregate: same rule since 0058** (verdict V4 addendum A3):
  `app._order_list_match` has `p_hide_cancelled`; with no status filter a cancelled order is out of the
  aggregate's count / HT / TTC / left to invoice; orders.list (and its footer) and orders.calendar still show
  every status, so with no status filter the aggregate differs from the list footer by the cancelled rows
  (pinned in api tests orders-v4 and list-filters-shared). The web helper that sent `['open', 'closed']`
  can go.
