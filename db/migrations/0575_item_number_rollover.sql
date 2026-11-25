CREATE OR REPLACE FUNCTION app.save_item(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_code text;
    v_unit uuid;
    v_min numeric;
    v_old_unit uuid;
    v_price boolean;
    v_policy text;
    v_weight integer;
    v_number text;
  BEGIN
    PERFORM app.require_permission('catalog.edit');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p, ARRAY['id', 'code', 'name', 'photo_path', 'base_unit_id', 'min_qty_base', 'tracks_batches', 'active',
                                    'sale_price_centimes', 'sale_vat_rate_bp', 'invoice_policy',
                                    'weight_grams', 'packagings', 'barcodes', 'category', 'item_type', 'cost_centimes', 'default_sale_vat_rate_bp']);
    IF p ? 'cost_centimes' THEN PERFORM app.require_permission('costs.edit'); END IF;
    IF p ? 'default_sale_vat_rate_bp' THEN
      PERFORM app.require_permission('sale_prices.view');
      IF NOT coalesce(app._rate_active(app._j_int(p, 'default_sale_vat_rate_bp')), false) THEN
        RAISE EXCEPTION 'invalid_rate';
      END IF;
    END IF;
    -- 0077: invoice policy, 'order' | 'delivery' (null or anything else -> invalid_event).
    IF p ? 'invoice_policy' THEN
      v_policy := CASE WHEN jsonb_typeof(p -> 'invoice_policy') = 'string' THEN p ->> 'invoice_policy' END;
      IF v_policy IS NULL OR v_policy NOT IN ('order', 'delivery') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    -- 0088: weight in grams, integer >= 0 or null.
    v_weight := app._j_int(p, 'weight_grams');
    IF v_weight < 0 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- Sale price keys: rights first, before anything is written.
    v_price := p ? 'sale_price_centimes';
    IF v_price OR p ? 'sale_vat_rate_bp' THEN
      PERFORM app.require_permission('sale_prices.view');
      IF NOT v_price THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    v_id := app._j_uuid(p, 'id');
    v_unit := app._j_uuid(p, 'base_unit_id');
    v_min := app._j_num(p, 'min_qty_base');
    IF v_min IS NOT NULL AND v_min < 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    IF p ? 'base_unit_id' AND v_unit IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_unit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.units u WHERE u.company_id = v_company AND u.id = v_unit) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    BEGIN
      IF v_id IS NULL THEN
        IF v_unit IS NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        v_code := app._j_text(p, 'code');
        IF v_code IS NULL THEN
          -- Serialised per company so two new items never get the same number.
          PERFORM pg_advisory_xact_lock(hashtext('item_code'), hashtext(v_company::text));
          SELECT (coalesce(max(substring(i.code FROM '^IT-([0-9]+)$')::numeric), 0) + 1)::text
            INTO v_number FROM public.items i WHERE i.company_id = v_company;
          IF length(v_number) > 37 THEN
            -- The highest supported suffix is taken. Continue after an occupied suffix
            -- whose successor is free, or at one if there are no such predecessors.
            -- Both lookups use the company's numeric-suffix index from 0574.
            WITH numbers AS NOT MATERIALIZED (
              SELECT substring(code FROM '^IT-([0-9]+)$')::numeric AS n
                FROM public.items WHERE company_id = v_company
            )
            SELECT coalesce((
              SELECT prior.n + 1 FROM numbers prior
               WHERE prior.n < repeat('9', 37)::numeric
                 AND NOT EXISTS (SELECT 1 FROM numbers used WHERE used.n = prior.n + 1)
               ORDER BY prior.n DESC NULLS LAST LIMIT 1
            ), 1)::text INTO v_number;
          END IF;
          v_code := 'IT-' || lpad(v_number, greatest(4, length(v_number)), '0');
        ELSIF length(v_code) > 40 THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        INSERT INTO public.items (company_id, code, name, photo_path, base_unit_id, min_qty_base, tracks_batches, active, invoice_policy,
                                  weight_grams, category, item_type)
          VALUES (v_company, v_code, coalesce(app._j_text(p, 'name'), v_code),
                  -- no photo sent -> the web placeholder (PHOTO_PLACEHOLDER_WEB); a sent one must be file:<uuid>
                  CASE WHEN p ? 'photo_path' THEN app._j_photo(p, 'photo_path', true) ELSE 'placeholder:web' END,
                  v_unit, v_min, coalesce(app._j_bool(p, 'tracks_batches'), false), coalesce(app._j_bool(p, 'active'), true),
                  coalesce(v_policy, 'order'), v_weight, app._j_text(p, 'category'), app._j_text(p, 'item_type'))
          RETURNING id INTO v_id;
      ELSE
        SELECT i.base_unit_id INTO v_old_unit FROM public.items i WHERE i.company_id = v_company AND i.id = v_id FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        IF v_unit IS NOT NULL AND v_unit <> v_old_unit
           AND EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = v_company AND m.item_id = v_id) THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        IF (p ? 'tracks_batches' AND app._j_bool(p, 'tracks_batches') IS NULL)
           OR (p ? 'active' AND app._j_bool(p, 'active') IS NULL) THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        UPDATE public.items i SET
          code           = CASE WHEN p ? 'code' THEN app._j_required_text(p, 'code', 40) ELSE i.code END,
          name           = CASE WHEN p ? 'name' THEN app._j_required_text(p, 'name', 120) ELSE i.name END,
          photo_path     = CASE WHEN p ? 'photo_path' THEN app._j_photo(p, 'photo_path', true) ELSE i.photo_path END,
          base_unit_id   = coalesce(v_unit, i.base_unit_id),
          min_qty_base   = CASE WHEN p ? 'min_qty_base' THEN v_min ELSE i.min_qty_base END,
          tracks_batches = CASE WHEN p ? 'tracks_batches' THEN app._j_bool(p, 'tracks_batches') ELSE i.tracks_batches END,
          active         = CASE WHEN p ? 'active' THEN app._j_bool(p, 'active') ELSE i.active END,
          invoice_policy = coalesce(v_policy, i.invoice_policy),
          category       = CASE WHEN p ? 'category' THEN app._j_text(p, 'category') ELSE i.category END,
          item_type      = CASE WHEN p ? 'item_type' THEN app._j_text(p, 'item_type') ELSE i.item_type END,
          weight_grams   = CASE WHEN p ? 'weight_grams' THEN v_weight ELSE i.weight_grams END
         WHERE i.company_id = v_company AND i.id = v_id;
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;

    IF p ? 'cost_centimes' THEN
      INSERT INTO public.item_catalog_costs (company_id, item_id, cost_centimes)
        VALUES (v_company, v_id, app._j_bigint(p, 'cost_centimes'))
        ON CONFLICT (company_id, item_id) DO UPDATE SET cost_centimes = excluded.cost_centimes;
    END IF;
    IF p ? 'default_sale_vat_rate_bp' THEN
      INSERT INTO public.item_default_sale_vat (company_id, item_id, rate_bp)
        VALUES (v_company, v_id, app._j_int(p, 'default_sale_vat_rate_bp'))
        ON CONFLICT (company_id, item_id) DO UPDATE SET rate_bp = excluded.rate_bp;
    END IF;
    IF v_price THEN
      DELETE FROM public.item_default_sale_vat WHERE company_id = v_company AND item_id = v_id;
      PERFORM app.set_item_sale_price(v_id, app._j_bigint(p, 'sale_price_centimes'), app._j_int(p, 'sale_vat_rate_bp'));
    END IF;
    IF p ? 'packagings' THEN
      PERFORM app._save_item_packagings(v_id, p -> 'packagings');
    END IF;
    IF p ? 'barcodes' THEN
      PERFORM app._save_item_barcodes(v_id, p -> 'barcodes');
    END IF;
    RETURN v_id;
  END
  $$;
