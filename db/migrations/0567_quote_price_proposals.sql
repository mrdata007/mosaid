-- Quote price proposals and writes use the document's VAT mode. Existing SQL callers
-- of price_for and price_base_for continue to request prices in the company's current mode.
CREATE FUNCTION app._base_price_for_mode(p_item uuid, p_unit uuid, p_qty numeric, p_incl boolean) RETURNS app.price_answer
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_base_unit uuid;
    v_unit uuid;
    v_factor numeric;
    sp public.item_sale_prices%ROWTYPE;
    a app.price_answer;
  BEGIN
    v_company := app.current_company_id();
    SELECT i.base_unit_id INTO v_base_unit FROM public.items i WHERE i.company_id = v_company AND i.id = p_item;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_unit := coalesce(p_unit, v_base_unit);
    IF v_unit = v_base_unit THEN
      v_factor := 1;
    ELSE
      SELECT cv.factor_to_base INTO v_factor FROM public.item_unit_conversions cv
       WHERE cv.company_id = v_company AND cv.item_id = p_item AND cv.unit_id = v_unit;
      IF v_factor IS NULL THEN
        RAISE EXCEPTION 'no_conversion';
      END IF;
    END IF;
    IF p_qty IS NULL OR p_qty <= 0 OR p_qty >= 100000000000 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    SELECT * INTO sp FROM public.item_sale_prices s WHERE s.company_id = v_company AND s.item_id = p_item;
    a.vat_rate_bp := sp.vat_rate_bp;
    a.vat_mode_skipped := false;
    IF sp.price_centimes IS NOT NULL THEN
      a.price_centimes := app._price_in_mode(round(sp.price_centimes * v_factor)::bigint,
                                             sp.vat_rate_bp, sp.price_includes_vat, p_incl);
      a.list_price_centimes := a.price_centimes;
      a.source := 'item';
    END IF;
    RETURN a;
  END
  $$;
ALTER FUNCTION app._base_price_for_mode(uuid, uuid, numeric, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._base_price_for_mode(uuid, uuid, numeric, boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.price_base_for(p_item uuid, p_unit uuid, p_qty numeric) RETURNS app.price_answer
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
  BEGIN
    PERFORM app.require_permission('sale_prices.view');
    RETURN app._base_price_for_mode(p_item, p_unit, p_qty, app.company_prices_include_vat());
  END $$;

CREATE FUNCTION app._customer_price_for_mode(p_customer uuid, p_item uuid, p_unit uuid, p_qty numeric, p_on date, p_incl boolean)
  RETURNS app.price_answer
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('sale_prices.view');
    IF p_customer IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.customers c WHERE c.company_id = app.current_company_id() AND c.id = p_customer) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- 0166: a limited rep asks only for his own customers (another customer's price stays unknown to him).
    IF p_customer IS NOT NULL AND app._rep_limited() AND NOT app._rep_customer_ok(p_customer) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN app._price_resolve(p_customer, NULL, p_item, p_unit, p_qty, p_on, p_incl);
  END
  $$;
ALTER FUNCTION app._customer_price_for_mode(uuid, uuid, uuid, numeric, date, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._customer_price_for_mode(uuid, uuid, uuid, numeric, date, boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.price_for(p_customer uuid, p_item uuid, p_unit uuid, p_qty numeric, p_on date DEFAULT NULL)
  RETURNS app.price_answer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
    SELECT app._customer_price_for_mode(p_customer, p_item, p_unit, p_qty, p_on, app.company_prices_include_vat())
  $$;

-- Both the preview and a write with an omitted price use the same plan, customer and VAT rules.
CREATE FUNCTION app.sales_line_proposal(p_customer uuid, p_item uuid, p_unit uuid, p_qty numeric, p_on date, p_incl boolean)
  RETURNS app.price_answer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
  BEGIN
    p_incl := coalesce(p_incl, app.company_prices_include_vat());
    IF app.company_plan_tier() = 'atelier' THEN
      PERFORM app.require_permission('sale_prices.view');
      RETURN app._base_price_for_mode(p_item, p_unit, p_qty, p_incl);
    END IF;
    RETURN app._customer_price_for_mode(p_customer, p_item, p_unit, p_qty, p_on, p_incl);
  END $$;
ALTER FUNCTION app.sales_line_proposal(uuid, uuid, uuid, numeric, date, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.sales_line_proposal(uuid, uuid, uuid, numeric, date, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.sales_line_proposal(uuid, uuid, uuid, numeric, date, boolean) TO app_user;

-- Apply the discount ceiling against the same price that the seller can accept, including
-- a company on Atelier with dormant wholesale rules. A manual write still enforces the
-- ceiling even when its writer has no permission to look up sale prices.
CREATE OR REPLACE FUNCTION app._check_line_limit(p_customer uuid, p_incl boolean, p_item uuid, p_unit uuid, p_qty numeric, p_net bigint)
  RETURNS void LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
  DECLARE
    max_discount integer;
    proposal app.price_answer;
  BEGIN
    IF p_item IS NULL OR app.current_user_id() IS NULL THEN RETURN; END IF;
    max_discount := app.my_max_discount_bp();
    IF max_discount >= 10000 THEN RETURN; END IF;
    IF app.company_plan_tier() = 'atelier' THEN
      proposal := app._base_price_for_mode(p_item, p_unit, p_qty, p_incl);
    ELSE
      proposal := app._price_resolve(p_customer, NULL, p_item, p_unit, p_qty, app.today(), p_incl);
    END IF;
    IF p_net::numeric * 10000 < proposal.price_centimes::numeric * (10000 - max_discount) THEN
      RAISE EXCEPTION 'discount_over_limit';
    END IF;
  END $$;

-- Resolve after the event replay check, inside the quote/order transaction. A caller supplying
-- an amount may identify an accepted proposal; otherwise the supplied price belongs to the caller.
CREATE FUNCTION app._priced_sales_lines(p_customer uuid, p_incl boolean, p_lines jsonb) RETURNS SETOF app.sales_line
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
  DECLARE
    raw_line jsonb;
    inputs jsonb[] := '{}';
    item uuid;
    proposal app.price_answer;
  BEGIN
    PERFORM app._json_array(p_lines);
    FOR raw_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
      IF raw_line->>'unit_price_centimes' IS NULL THEN
        item := app._j_uuid(raw_line, 'item_id');
        IF item IS NULL OR raw_line->>'price_source' = 'manual' THEN RAISE EXCEPTION 'price_required'; END IF;
        proposal := app.sales_line_proposal(p_customer, item, app._j_uuid(raw_line,'unit_id'),
                                            app._j_num(raw_line,'qty'), app.today(), p_incl);
        IF proposal.price_centimes IS NULL THEN RAISE EXCEPTION 'price_required'; END IF;
        raw_line := raw_line || jsonb_build_object('unit_price_centimes', proposal.price_centimes,
                         'list_price_centimes', proposal.list_price_centimes, 'discount_bp', proposal.discount_bp,
                         'price_rule_id', proposal.rule_id, 'price_source', 'catalog');
      END IF;
      inputs := array_append(inputs, raw_line);
    END LOOP;
    RETURN QUERY SELECT * FROM app._sales_lines(to_jsonb(inputs), p_incl,
                                    ARRAY['list_price_centimes','discount_bp','price_rule_id','price_source']);
  END
  $$;
ALTER FUNCTION app._priced_sales_lines(uuid, boolean, jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._priced_sales_lines(uuid, boolean, jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app._sales_line_pricing(p_customer uuid, p_incl boolean, p_line app.sales_line,
  OUT list_price_centimes bigint, OUT discount_bp integer, OUT price_rule_id uuid, OUT price_source app.sales_price_source)
  LANGUAGE plpgsql STABLE STRICT SET search_path = app, public, pg_temp AS $$
  DECLARE
    input_list bigint := app._j_bigint(p_line.extra, 'list_price_centimes');
    input_discount integer := app._j_int(p_line.extra, 'discount_bp');
    input_rule uuid := app._j_uuid(p_line.extra, 'price_rule_id');
  BEGIN
    -- Older clients return an accepted rule id without a source. A bare amount is manual.
    price_source := coalesce(app._j_text(p_line.extra, 'price_source'),
                             CASE WHEN input_rule IS NULL THEN 'manual' ELSE 'rule' END)::app.sales_price_source;
    IF price_source = 'manual' THEN
      input_rule := NULL;
      IF input_discount IS NULL AND input_list IS NULL THEN input_list := p_line.unit_price_centimes; END IF;
    END IF;
    SELECT f.list_price_centimes, f.discount_bp, CASE WHEN price_source <> 'manual' THEN f.price_rule_id END
      INTO list_price_centimes, discount_bp, price_rule_id
      FROM app._line_price_fields(p_customer, p_incl, p_line.item_id, p_line.unit_id, p_line.qty,
                                  p_line.unit_price_centimes, input_discount, input_list, input_rule) f;
    IF price_source = 'rule' AND price_rule_id IS NULL THEN price_source := 'manual'; END IF;
  END $$;

CREATE OR REPLACE FUNCTION app._write_quote_lines(p_quote_id uuid, p_include_vat boolean, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_lines app.sales_line[];
    v_customer uuid;
    v_same_basis boolean;
    ln app.sales_line;
  BEGIN
    SELECT q.customer_id,
           q.limit_customer_id IS NOT DISTINCT FROM q.customer_id AND q.limit_prices_include_vat IS NOT DISTINCT FROM p_include_vat
      INTO v_customer, v_same_basis
      FROM public.quotes q WHERE q.company_id = v_company AND q.id = p_quote_id;
    v_lines := ARRAY(SELECT x FROM app._priced_sales_lines(v_customer, p_include_vat, p_lines) x);
    FOREACH ln IN ARRAY v_lines LOOP
      CONTINUE WHEN ln.item_id IS NULL;
      CONTINUE WHEN v_same_basis AND EXISTS (SELECT 1 FROM public.quote_lines l
                             WHERE l.company_id = v_company AND l.quote_id = p_quote_id AND l.item_id = ln.item_id
                               AND l.unit_id IS NOT DISTINCT FROM ln.unit_id AND l.qty = ln.qty
                               AND l.unit_price_centimes = ln.unit_price_centimes);
      PERFORM app._check_line_limit(v_customer, p_include_vat, ln.item_id, ln.unit_id, ln.qty, ln.unit_price_centimes);
    END LOOP;
    DELETE FROM public.quote_lines WHERE company_id = v_company AND quote_id = p_quote_id;
    INSERT INTO public.quote_lines (company_id, quote_id, position, item_id, description, unit_id, qty, qty_base,
                                    unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                    list_price_centimes, discount_bp, price_rule_id, price_source)
    SELECT v_company, p_quote_id, u.position, u.item_id, u.description, u.unit_id, u.qty, u.qty_base,
           u.unit_price_centimes, u.vat_rate_bp, u.ht_centimes, u.vat_centimes, u.ttc_centimes,
           f.list_price_centimes, f.discount_bp, f.price_rule_id, f.price_source
      FROM unnest(v_lines) u
      CROSS JOIN LATERAL app._sales_line_pricing(v_customer, p_include_vat, u) f;
    UPDATE public.quotes q
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc,
           limit_customer_id = v_customer, limit_prices_include_vat = p_include_vat
      FROM (SELECT coalesce(sum(u.ht_centimes), 0)::bigint AS ht, coalesce(sum(u.vat_centimes), 0)::bigint AS vat,
                   coalesce(sum(u.ttc_centimes), 0)::bigint AS ttc
              FROM unnest(v_lines) u) s
     WHERE q.id = p_quote_id;
  END
  $$;

CREATE OR REPLACE FUNCTION app.create_sales_order(p_customer_id uuid, p_lines jsonb, p_project_id uuid DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_incl boolean;
    v_lines app.sales_line[];
  BEGIN
    PERFORM app.require_permission('sales.manage');
    PERFORM app._check_customer_project(p_customer_id, p_project_id);
    SELECT c.prices_include_vat INTO v_incl FROM public.companies c WHERE c.id = app.current_company_id();
    v_lines := ARRAY(SELECT x FROM app._priced_sales_lines(p_customer_id, v_incl, p_lines) x);
    RETURN app._insert_sales_order(p_customer_id, NULL, p_project_id, v_incl, v_lines, '{}');
  END
  $$;
