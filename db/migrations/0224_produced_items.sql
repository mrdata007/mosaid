-- 0224 connector: manufactured items (MCP follow-up, lead's call for Ali 2026-11-20; REVIEW STOP: personal data).
-- A manufactured item's stock value and average unit cost (CMUP) carry the labour of its runs: an item made
-- in one run gives that run's labour back. The connector hides value and unit cost on every item that has
-- EVER had a production run. app.produced_item_ids(): the items with a production_output movement (any
-- time, reversed or not) plus the items products point at now (stock_item_id can change, so both).
-- SECURITY DEFINER so a caller without stock.view_movements still gets the full list (a shorter list would
-- under-hide); it returns ids only, of the caller's company. Read by the internal op
-- connectors.produced_items (API, MCP read tools only; not a public op).

CREATE FUNCTION app.produced_item_ids() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT m.item_id FROM public.stock_movements m
     WHERE m.company_id = app.current_company_id() AND m.movement_type = 'production_output'
    UNION
    SELECT p.stock_item_id FROM public.products p
     WHERE p.company_id = app.current_company_id() AND p.stock_item_id IS NOT NULL
  $$;

ALTER FUNCTION app.produced_item_ids() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.produced_item_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.produced_item_ids() TO app_user;
