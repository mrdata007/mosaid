CREATE OR REPLACE FUNCTION app._quote_edit_lines(p_quote uuid, p_customer uuid, p_incl boolean, p_lines jsonb)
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
        -- Legacy edits identify the item at this position. Explicit IDs elsewhere in the edit take priority.
        SELECT * INTO saved FROM public.quote_lines l WHERE l.company_id = app.current_company_id()
          AND l.quote_id = p_quote AND l.position = pos
          AND l.item_id IS NOT DISTINCT FROM app._j_uuid(raw_line, 'item_id') AND l.id <> ALL(referenced);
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
          source := CASE WHEN same_amounts THEN saved.price_source::text ELSE 'manual' END;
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
