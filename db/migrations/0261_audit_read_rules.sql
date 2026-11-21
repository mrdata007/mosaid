-- Existing company and audit.view checks still apply. A listed audit table also
-- requires its own permission, including for history written before this migration.
CREATE TABLE public.audit_read_rules (
  table_name text PRIMARY KEY CHECK (table_name = btrim(table_name) AND table_name <> ''),
  permission_code text NOT NULL REFERENCES public.permissions (code)
);
ALTER TABLE public.audit_read_rules OWNER TO app_owner;
ALTER TABLE public.audit_read_rules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.audit_read_rules FROM PUBLIC, app_user;

INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES
  ('employees', 'wages.view'),          -- hourly and day rates, also requires employees.view
  ('stock_movements', 'stock_value.view'), -- value and VAT for every movement type
  ('projects', 'sale_prices.view'),    -- project_sale_prices
  ('companies', 'costs.view'),         -- company_overhead_bp
  ('quotes', 'costs.view'),            -- quote_margin
  ('timesheet_lines', 'costs.view'),   -- timesheet_line_cost
  ('tender_price_lines', 'tenders.view'), -- tender costs need both this and costs.view, already required by audit.view
  ('worker_proposal_ids', 'employees.view'); -- worker_proposals_list, digits already masked in history

-- The policy computes this list once per statement, rather than doing permission lookups for
-- each audit row. Only the definer reads the rules table.
CREATE FUNCTION app._audit_hidden_tables() RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(r.table_name), '{}'::text[])
      FROM public.audit_read_rules r
      WHERE NOT app.has_permission(r.permission_code)
  $$;
ALTER FUNCTION app._audit_hidden_tables() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._audit_hidden_tables() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._audit_hidden_tables() TO app_user;

ALTER POLICY audit_log_select ON public.audit_log
  USING (
    company_id = (SELECT app.current_company_id())
    AND (SELECT app.has_permission('audit.view'))
    AND NOT (table_name = ANY ((SELECT app._audit_hidden_tables())::text[]))
  );

-- An AFTER ROW trigger for company tables with an id. Each trigger argument names a
-- private column to replace in both snapshots. Capture metadata from the unmasked row.
CREATE FUNCTION app.audit_row_masked() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_old jsonb;
    v_new jsonb;
    v_row jsonb;
    v_company uuid;
    v_id text;
    v_column text;
    i integer;
  BEGIN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
      v_old := to_jsonb(OLD);
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      v_new := to_jsonb(NEW);
    END IF;
    IF TG_OP = 'UPDATE' AND v_old = v_new THEN
      RETURN NULL;
    END IF;

    v_row := coalesce(v_new, v_old);
    v_company := (v_row ->> 'company_id')::uuid;
    v_id := v_row ->> 'id';
    IF v_company IS NULL OR v_id IS NULL OR TG_NARGS = 0 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    FOR i IN 0 .. TG_NARGS - 1 LOOP
      v_column := TG_ARGV[i];
      IF NOT (v_row ? v_column) THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      v_old := jsonb_set(v_old, ARRAY[v_column], '"[masqué]"', false);
      v_new := jsonb_set(v_new, ARRAY[v_column], '"[masqué]"', false);
    END LOOP;

    INSERT INTO public.audit_log (company_id, table_name, row_id, action, old_row, new_row, user_id, device_id)
    VALUES (v_company, TG_TABLE_NAME, v_id, lower(TG_OP), v_old, v_new, app.current_user_id(), app.current_device_id());
    RETURN NULL;
  END
  $$;
ALTER FUNCTION app.audit_row_masked() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.audit_row_masked() FROM PUBLIC;
