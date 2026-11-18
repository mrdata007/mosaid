# Gaps: list activity states and shared list filters (0057)

Verdict W12-W14 §5. Built: (a) `activityState` on quotes.list / orders.list rows, (b) filters + search on
quotes.calendar, (c) search on quotes.aggregate / orders.aggregate. Deferred:

- **`app.record_activity_states` types not served** (-> `invalid_event`): `payment` (its See code depends on
  the row's direction: payments.view for 'in', supplier_payments.view for 'out'), `product`, `item`,
  `production_run` (no See code: any member). Add them with the list op that needs a clock column.
- **Other lists have no `activityState` yet** (deliveries, invoices, customers, purchase orders, ...): the
  function already serves their types; each list op needs the same `page` / `st` CTEs as quotes.list.
- **Empty page = no call**: when a page has no row, Postgres never runs the function (the LEFT JOIN has no
  outer row). The list's own `app.require_permission('sales.view')` still runs first.
- **Kanban column progress bar counts** (per-group activity counts): not here, with (d).
- **(d) `quotes.activities`** (everyone's planned activities of a list's records): later, before the Block 2
  review stop (verdict §5 (d)).
- **Contract**: `activityState` is `optional()` in `QuoteListRow` / `OrderListRow` only so the web fixtures
  (not touched by the API task) still type-check; the API always sends it. Make it required in the web
  wiring task once `web/src/apps/ventes/fixtures.ts` carries it.
- **Web test to update in the wiring task**: `web/src/views/analysis/__tests__/views.test.tsx` expects the
  calendar input `{ dateFrom, dateTo }` exactly; the parsed input now also has `filters: []`, `search: null`.
- **Aggregate default kept**: with no status filter, quotes.aggregate / margin_analysis leave cancelled
  quotes out (0049); quotes.list / quotes.calendar show every status. Same function, flag
  `p_hide_cancelled`.
