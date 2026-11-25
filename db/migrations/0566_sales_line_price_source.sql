-- Track whether a sales line should follow a new proposal when its quantity or customer changes.
CREATE TYPE app.sales_price_source AS ENUM ('manual', 'catalog', 'rule');
ALTER TYPE app.sales_price_source OWNER TO app_owner;
ALTER TABLE public.quote_lines
  ADD COLUMN price_source app.sales_price_source NOT NULL DEFAULT 'catalog';
ALTER TABLE public.sales_order_lines
  ADD COLUMN price_source app.sales_price_source NOT NULL DEFAULT 'catalog';

CREATE FUNCTION app._sales_line_pricing(p_customer uuid, p_incl boolean, p_line app.sales_line,
  OUT list_price_centimes bigint, OUT discount_bp integer, OUT price_rule_id uuid, OUT price_source app.sales_price_source)
  LANGUAGE plpgsql STABLE STRICT SET search_path = app, public, pg_temp AS $$
  DECLARE
    input_list bigint := app._j_bigint(p_line.extra, 'list_price_centimes');
    input_discount integer := app._j_int(p_line.extra, 'discount_bp');
    input_rule uuid := app._j_uuid(p_line.extra, 'price_rule_id');
  BEGIN
    price_source := coalesce(app._j_text(p_line.extra, 'price_source'), 'catalog')::app.sales_price_source;
    IF price_source = 'manual' THEN
      input_rule := NULL;
      IF input_discount IS NULL AND input_list IS NULL THEN input_list := p_line.unit_price_centimes; END IF;
    END IF;
    SELECT f.list_price_centimes, f.discount_bp, CASE WHEN price_source <> 'manual' THEN f.price_rule_id END
      INTO list_price_centimes, discount_bp, price_rule_id
      FROM app._line_price_fields(p_customer, p_incl, p_line.item_id, p_line.unit_id, p_line.qty,
                                  p_line.unit_price_centimes, input_discount, input_list, input_rule) f;
  END $$;
ALTER FUNCTION app._sales_line_pricing(uuid, boolean, app.sales_line) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._sales_line_pricing(uuid, boolean, app.sales_line) FROM PUBLIC;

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
    v_lines := ARRAY(SELECT x FROM app._sales_lines(p_lines, p_include_vat,
                                                    ARRAY['list_price_centimes', 'discount_bp', 'price_rule_id', 'price_source']) x);
    SELECT q.customer_id,
           q.limit_customer_id IS NOT DISTINCT FROM q.customer_id AND q.limit_prices_include_vat IS NOT DISTINCT FROM p_include_vat
      INTO v_customer, v_same_basis
      FROM public.quotes q WHERE q.company_id = v_company AND q.id = p_quote_id;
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

CREATE OR REPLACE FUNCTION app.tg_order_line_from_quote() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NEW.quote_line_id IS NOT NULL THEN
      SELECT l.list_price_centimes, l.discount_bp, l.price_rule_id, l.price_source
        INTO NEW.list_price_centimes, NEW.discount_bp, NEW.price_rule_id, NEW.price_source
        FROM public.quote_lines l WHERE l.company_id = NEW.company_id AND l.id = NEW.quote_line_id;
    END IF;
    RETURN NEW;
  END
  $$;

CREATE OR REPLACE FUNCTION app._insert_sales_order(
  p_customer_id uuid,
  p_quote_id uuid,
  p_project_id uuid,
  p_include_vat boolean,
  p_lines app.sales_line[],
  p_quote_line_ids uuid[]
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_date date := app.today();
    v_year integer;
    v_number integer;
    v_id uuid;
  BEGIN
    IF coalesce(cardinality(p_lines), 0) = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    v_year := extract(year FROM v_date)::integer;
    v_number := app.next_document_number(v_company, 'sales_order', v_year);
    INSERT INTO public.sales_orders (company_id, number, year, customer_id, quote_id, project_id, order_date, prices_include_vat,
                                     ht_centimes, vat_centimes, ttc_centimes, created_by)
    SELECT v_company, v_number, v_year, p_customer_id, p_quote_id, p_project_id, v_date, p_include_vat,
           sum(u.ht_centimes), sum(u.vat_centimes), sum(u.ttc_centimes), app.current_user_id()
      FROM unnest(p_lines) u
    RETURNING id INTO v_id;
    INSERT INTO public.sales_order_lines (company_id, sales_order_id, position, item_id, description, unit_id, qty, qty_base,
                                          unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes, quote_line_id,
                                          list_price_centimes, discount_bp, price_rule_id, price_source)
    SELECT v_company, v_id, u.position, u.item_id, u.description, u.unit_id, u.qty, u.qty_base,
           u.unit_price_centimes, u.vat_rate_bp, u.ht_centimes, u.vat_centimes, u.ttc_centimes, p_quote_line_ids[u.position],
           f.list_price_centimes, f.discount_bp, f.price_rule_id, f.price_source
      FROM unnest(p_lines) u
      -- The BEFORE INSERT trigger copies the saved quote pricing in full on conversion.
      CROSS JOIN LATERAL app._sales_line_pricing(p_customer_id, p_include_vat,
                               CASE WHEN p_quote_line_ids[u.position] IS NULL THEN u END) f;
    RETURN v_id;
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
    v_lines := ARRAY(SELECT x FROM app._sales_lines(p_lines, v_incl, ARRAY['list_price_centimes', 'discount_bp', 'price_rule_id', 'price_source']) x);
    RETURN app._insert_sales_order(p_customer_id, NULL, p_project_id, v_incl, v_lines, '{}');
  END
  $$;

CREATE OR REPLACE FUNCTION app.rep_quote(p_quote uuid) RETURNS json
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('sales.own');
    RETURN (
      SELECT json_build_object(
               'id', q.id, 'displayNumber', app._doc_display_number('quote', q.year, q.number), 'status', q.status,
               'customerId', q.customer_id, 'customerName', c.name, 'quoteDate', q.quote_date, 'pricesIncludeVat', q.prices_include_vat,
               'htCentimes', q.ht_centimes, 'vatCentimes', q.vat_centimes, 'ttcCentimes', q.ttc_centimes,
               'source', q.source, 'createdAt', q.created_at, 'deviceAt', q.device_at,
               'submittedAt', q.submitted_at, 'submittedDeviceAt', q.submitted_device_at,
               'lines', coalesce((
                 SELECT json_agg(json_build_object(
                          'position', l.position, 'itemId', l.item_id, 'description', l.description, 'unitId', l.unit_id,
                          'qty', l.qty::text, 'unitPriceCentimes', l.unit_price_centimes, 'vatRateBp', l.vat_rate_bp,
                          'ttcCentimes', l.ttc_centimes, 'listPriceCentimes', l.list_price_centimes, 'discountBp', l.discount_bp,
                          'priceSource', l.price_source)
                        ORDER BY l.position)
                   FROM public.quote_lines l WHERE l.company_id = q.company_id AND l.quote_id = q.id), '[]'::json))
        FROM public.quotes q
        JOIN public.customers c ON c.company_id = q.company_id AND c.id = q.customer_id
       WHERE q.company_id = app.current_company_id() AND q.id = p_quote AND q.customer_id = ANY (app._rep_customer_ids()));
  END
  $$;
