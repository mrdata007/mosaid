-- Adopt the shared margin-on-sale helper, preserving the latest quote and tender writers.

-- Restated from 0028_sales_documents.sql.
CREATE OR REPLACE FUNCTION app.create_quote_from_estimate(
  p_customer_id uuid,
  p_product_id uuid,
  p_qty numeric,
  p_margin_bp integer,
  p_vat_rate_bp integer,
  p_project_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_item uuid;
    v_name text;
    v_incl boolean;
    est app.cost_estimate;
    v_ht numeric;
    v_price bigint;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    PERFORM app.require_permission('costs.view');
    v_company := app.current_company_id();
    PERFORM app._check_customer_project(p_customer_id, p_project_id);
    SELECT p.stock_item_id, p.name INTO v_item, v_name FROM public.products p WHERE p.company_id = v_company AND p.id = p_product_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_item IS NULL THEN
      RAISE EXCEPTION 'no_stock_item';
    END IF;
    IF p_margin_bp IS NULL OR p_margin_bp < 0 OR p_margin_bp > 9999 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_qty IS NULL OR p_qty <= 0 OR p_qty >= 100000000000 OR p_qty::numeric(14,3) <= 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    IF p_vat_rate_bp IS NULL OR NOT app._rate_active(p_vat_rate_bp) THEN
      RAISE EXCEPTION 'invalid_rate';
    END IF;
    est := app.estimate_product_cost(p_product_id, p_qty::numeric(14,3));
    IF coalesce(est.n_runs, 0) = 0 OR est.total_centimes IS NULL THEN
      RAISE EXCEPTION 'no_estimate';
    END IF;

    v_ht := app._price_from_cost(est.total_centimes, p_margin_bp);
    SELECT c.prices_include_vat INTO v_incl FROM public.companies c WHERE c.id = v_company;
    IF v_incl THEN
      v_price := round(v_ht * (10000 + p_vat_rate_bp) / 10000 / p_qty::numeric(14,3))::bigint;
    ELSE
      v_price := round(v_ht / p_qty::numeric(14,3))::bigint;
    END IF;
    v_id := app._create_quote(p_customer_id,
      jsonb_build_array(jsonb_build_object(
        'item_id', v_item, 'description', v_name, 'qty', p_qty::numeric(14,3),
        'unit_price_centimes', v_price, 'vat_rate_bp', p_vat_rate_bp)),
      p_project_id, NULL);
    UPDATE public.quotes SET estimate_cost_centimes = est.total_centimes, margin_bp = p_margin_bp WHERE id = v_id;
    RETURN v_id;
  END
  $$;

-- Restated from 0068_tenders.sql.
CREATE OR REPLACE FUNCTION app.tender_line_price_from_estimate(p_id uuid, p_margin_bp integer) RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_tender uuid;
    t public.tenders%ROWTYPE;
    r public.tender_price_lines%ROWTYPE;
    est app.cost_estimate;
    v_ht numeric;
    v_price bigint;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    PERFORM app.require_permission('costs.view');
    -- Owner only (Verdict MP1 ruling 2), whatever codes a custom role holds.
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    c := app.current_company_id();
    SELECT x.tender_id INTO v_tender FROM public.tender_price_lines x WHERE x.company_id = c AND x.id = p_id;
    IF v_tender IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    t := app._tender_locked(v_tender);
    PERFORM app._tender_require_open(t.stage);
    SELECT * INTO r FROM public.tender_price_lines x WHERE x.id = p_id FOR UPDATE;
    IF p_margin_bp IS NULL OR p_margin_bp < 0 OR p_margin_bp > 9999 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF r.kind <> 'prix' OR r.product_id IS NULL OR r.quantity IS NULL OR r.vat_rate_bp IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    est := app.estimate_product_cost(r.product_id, r.quantity);
    IF coalesce(est.n_runs, 0) = 0 OR est.total_centimes IS NULL THEN
      RAISE EXCEPTION 'no_estimate';
    END IF;
    v_ht := app._price_from_cost(est.total_centimes, p_margin_bp);
    -- Bids are HT only (F1): the unit price is HT.
    v_price := round(v_ht / r.quantity)::bigint;
    r := app._tender_line_apply(r, jsonb_build_object('unit_price_centimes', v_price, 'estimated_cost_centimes', est.total_centimes),
                                t.prices_include_vat);
    PERFORM app._tender_line_write(r, false);
    RETURN v_price;
  END
  $$;
