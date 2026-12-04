-- 1340 (Issue #281): a manufactured item's cost / value never reaches an AI model, enforced in the database.
-- A produced item enters stock at materials + labour, so its stock value, unit cost (CMUP), catalogue cost and the
-- value of its movements give a run's labour back (output value - materials; / minutes = an hourly rate; on a
-- single-worker run, that worker's wage). Lead rule 2026-12-02: aggregate labour is pay data, the AI never sees it.
-- Before this file only the MCP tool host (api/src/mcp/tools-read.ts hideMfgCosts / hideRunValue) dropped those
-- fields; the voice and text chat hosts and any future model route got them from SQL. The tool-host filter stays as
-- a second layer.
--
-- app.ai_cost_hidden_items(): the items whose cost / value is blanked on an AI channel (app._payroll_ai_channel, 0950:
-- app.ai_channel = '1' or a connector device) = app.produced_item_ids() (0224: every item that EVER had a production
-- output, plus the items products point at now). Empty on the web / phone session (no marker, no connector device),
-- so a human with stock_value.view / costs.view sees every cost as before.
-- The ops items.get, stock.items, stock.moves and runs.get (inline SQL in api/src/registry/inventory.ts, not database
-- functions) read it once per call and leave valueCentimes / unitCostCentimes / costCentimes null for those items
-- (runs.get: the usage value of a produced component; its output value and labour are already blank there, 1136).
--
-- Purchased (never produced) items keep their cost / value on the AI channel: a purchase price is not pay data
-- (decision for #281, same line as the tool host since 0224).
--
-- Helpers used, unchanged since their only definitions: app._payroll_ai_channel (0950), app.produced_item_ids (0224).
-- No existing function is restated. SECURITY INVOKER: both helpers are already callable by app_user.

CREATE FUNCTION app.ai_cost_hidden_items() RETURNS SETOF uuid
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT x FROM app.produced_item_ids() x WHERE app._payroll_ai_channel() AND x IS NOT NULL
  $$;

ALTER FUNCTION app.ai_cost_hidden_items() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.ai_cost_hidden_items() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ai_cost_hidden_items() TO app_user;
