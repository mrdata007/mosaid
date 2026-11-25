-- Preserve the origin and saved figures of prices a quote edit leaves alone.
CREATE OR REPLACE FUNCTION app._priced_sales_lines(p_customer uuid, p_incl boolean, p_lines jsonb) RETURNS SETOF app.sales_line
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
                         'price_rule_id', proposal.rule_id, 'price_source', coalesce(raw_line->>'price_source', 'catalog'));
      END IF;
      inputs := array_append(inputs, raw_line);
    END LOOP;
    RETURN QUERY SELECT * FROM app._sales_lines(to_jsonb(inputs), p_incl,
                                    ARRAY['list_price_centimes','discount_bp','price_rule_id','price_source']);
  END
  $$;

-- Bind edited lines to this locked draft before replacing them. Older clients identify
-- lines by their item, price and position. New clients send an id for existing rows and null for additions.
CREATE FUNCTION app._quote_edit_lines(p_quote uuid, p_customer uuid, p_incl boolean, p_lines jsonb)
  RETURNS SETOF app.sales_line LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
  DECLARE
    raw_line jsonb;
    saved public.quote_lines%ROWTYPE;
    line app.sales_line;
    pos integer := 0;
    seen uuid[] := '{}';
    referenced uuid[];
    net bigint;
    list_price bigint;
    discount integer;
    source text;
    same_amounts boolean;
    same_basis boolean;
    keep_price boolean;
  BEGIN
    PERFORM app._json_array(p_lines);
    referenced := ARRAY(SELECT app._j_uuid(value, 'quote_line_id') FROM jsonb_array_elements(p_lines)
                         WHERE value->>'quote_line_id' IS NOT NULL);
    FOR raw_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
      pos := pos + 1;
      IF raw_line ? 'quote_line_id' THEN
        SELECT * INTO saved FROM public.quote_lines l WHERE l.company_id = app.current_company_id()
          AND l.quote_id = p_quote AND l.id = app._j_uuid(raw_line, 'quote_line_id');
        IF NOT FOUND AND raw_line->>'quote_line_id' IS NOT NULL THEN RAISE EXCEPTION 'not_found'; END IF;
        raw_line := raw_line - 'quote_line_id';
      ELSE
        SELECT * INTO saved FROM public.quote_lines l WHERE l.company_id = app.current_company_id()
          AND l.quote_id = p_quote AND l.item_id IS NOT DISTINCT FROM app._j_uuid(raw_line, 'item_id')
          AND l.id <> ALL(seen) AND l.id <> ALL(referenced)
          ORDER BY (l.unit_price_centimes = app._j_bigint(raw_line, 'unit_price_centimes')) DESC NULLS LAST,
                   (l.description = app._j_text(raw_line, 'description')) DESC NULLS LAST,
                   (l.position = pos) DESC, l.position
          LIMIT 1;
      END IF;

      keep_price := false;
      IF saved.id IS NOT NULL THEN
        IF saved.id = ANY(seen) THEN RAISE EXCEPTION 'invalid_event'; END IF;
        seen := array_append(seen, saved.id);
        net := app._j_bigint(raw_line, 'unit_price_centimes');
        list_price := app._j_bigint(raw_line, 'list_price_centimes');
        discount := app._j_int(raw_line, 'discount_bp');
        source := app._j_text(raw_line, 'price_source');
        same_amounts := (net IS NULL OR net = saved.unit_price_centimes)
          AND (list_price IS NULL OR list_price = coalesce(saved.list_price_centimes, saved.unit_price_centimes))
          AND (NOT raw_line ? 'discount_bp' OR coalesce(discount, 0) = coalesce(saved.discount_bp, 0));
        same_basis := saved.item_id IS NOT DISTINCT FROM app._j_uuid(raw_line, 'item_id')
          AND saved.unit_id IS NOT DISTINCT FROM coalesce(app._j_uuid(raw_line, 'unit_id'),
              (SELECT i.base_unit_id FROM public.items i WHERE i.company_id = saved.company_id AND i.id = saved.item_id))
          AND saved.qty = app._j_num(raw_line, 'qty');
        IF source IS NULL THEN
          source := CASE WHEN same_amounts OR app._j_uuid(raw_line, 'price_rule_id') IS NOT NULL
                         THEN saved.price_source::text ELSE 'manual' END;
        END IF;
        keep_price := same_amounts AND source = saved.price_source::text
          AND (same_basis OR source = 'manual')
          AND (raw_line->>'price_rule_id' IS NULL OR app._j_uuid(raw_line, 'price_rule_id') IS NOT DISTINCT FROM saved.price_rule_id);
        IF keep_price THEN
          raw_line := raw_line || jsonb_build_object('unit_price_centimes', saved.unit_price_centimes,
            'list_price_centimes', saved.list_price_centimes, 'discount_bp', saved.discount_bp, 'price_rule_id', saved.price_rule_id);
        ELSIF net IS NULL AND source = 'manual' THEN
          list_price := coalesce(list_price, saved.list_price_centimes, saved.unit_price_centimes);
          IF NOT raw_line ? 'discount_bp' THEN discount := saved.discount_bp; END IF;
          raw_line := raw_line || jsonb_build_object('unit_price_centimes', app._discounted(list_price, discount),
            'list_price_centimes', list_price, 'discount_bp', discount);
        END IF;
        raw_line := raw_line || jsonb_build_object('price_source', source);
      END IF;

      SELECT * INTO STRICT line FROM app._priced_sales_lines(p_customer, p_incl, jsonb_build_array(raw_line));
      line.position := pos;
      IF saved.id IS NOT NULL THEN line.extra := line.extra || jsonb_build_object('quote_line_id', saved.id); END IF;
      IF keep_price THEN line.extra := line.extra || '{"kept_price":true}'::jsonb; END IF;
      RETURN NEXT line;
    END LOOP;
  END $$;
ALTER FUNCTION app._quote_edit_lines(uuid, uuid, boolean, jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._quote_edit_lines(uuid, uuid, boolean, jsonb) FROM PUBLIC;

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
    -- Only _quote_edit_lines can add this marker after validating the caller's input.
    IF p_line.extra ? 'kept_price' THEN
      list_price_centimes := input_list;
      discount_bp := input_discount;
      price_rule_id := input_rule;
      RETURN;
    END IF;
    IF price_source = 'manual' THEN
      input_rule := NULL;
      IF input_discount IS NULL AND input_list IS NULL THEN input_list := p_line.unit_price_centimes; END IF;
    END IF;
    SELECT f.list_price_centimes, f.discount_bp, CASE WHEN price_source <> 'manual' THEN f.price_rule_id END
      INTO list_price_centimes, discount_bp, price_rule_id
      FROM app._line_price_fields(p_customer, p_incl, p_line.item_id, p_line.unit_id, p_line.qty,
                                  p_line.unit_price_centimes, input_discount, input_list, input_rule) f;
    -- A stale rule id cannot establish a new attribution. It cannot undo a saved or explicit source either.
    IF p_line.extra->>'price_source' IS NULL AND price_rule_id IS NULL THEN price_source := 'manual'; END IF;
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
    v_lines := ARRAY(SELECT x FROM app._quote_edit_lines(p_quote_id, v_customer, p_include_vat, p_lines) x);
    FOREACH ln IN ARRAY v_lines LOOP
      CONTINUE WHEN ln.item_id IS NULL;
      CONTINUE WHEN v_same_basis AND EXISTS (SELECT 1 FROM public.quote_lines l
                             WHERE l.company_id = v_company AND l.quote_id = p_quote_id AND l.item_id = ln.item_id
                               AND l.unit_id IS NOT DISTINCT FROM ln.unit_id AND l.qty = ln.qty
                               AND l.unit_price_centimes = ln.unit_price_centimes);
      PERFORM app._check_line_limit(v_customer, p_include_vat, ln.item_id, ln.unit_id, ln.qty, ln.unit_price_centimes);
    END LOOP;
    DELETE FROM public.quote_lines WHERE company_id = v_company AND quote_id = p_quote_id;
    INSERT INTO public.quote_lines (id, company_id, quote_id, position, item_id, description, unit_id, qty, qty_base,
                                    unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                    list_price_centimes, discount_bp, price_rule_id, price_source)
    SELECT coalesce(app._j_uuid(u.extra, 'quote_line_id'), gen_random_uuid()), v_company, p_quote_id, u.position, u.item_id, u.description, u.unit_id, u.qty, u.qty_base,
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
                          'quoteLineId', l.id, 'position', l.position, 'itemId', l.item_id, 'description', l.description, 'unitId', l.unit_id,
                          'qty', l.qty::text, 'unitPriceCentimes', l.unit_price_centimes, 'vatRateBp', l.vat_rate_bp,
                          'ttcCentimes', l.ttc_centimes, 'listPriceCentimes', l.list_price_centimes, 'discountBp', l.discount_bp,
                          'priceRuleId', l.price_rule_id, 'priceSource', l.price_source)
                        ORDER BY l.position)
                   FROM public.quote_lines l WHERE l.company_id = q.company_id AND l.quote_id = q.id), '[]'::json))
        FROM public.quotes q
        JOIN public.customers c ON c.company_id = q.company_id AND c.id = q.customer_id
       WHERE q.company_id = app.current_company_id() AND q.id = p_quote AND q.customer_id = ANY (app._rep_customer_ids()));
  END
  $$;
