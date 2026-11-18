-- 0061: V6 Produits — a product without a photo, and the item sale price (V6 API ruling, Fable
-- 2026-11-18: docs/superpowers/plans/2026-11-18-plan-new-apps.md, "V6 API ruling").
--
-- 1. app.save_item (0041 body restated):
--    * create without the key photo_path -> photo_path = 'placeholder:web' (= PHOTO_PLACEHOLDER_WEB of
--      the contract, the customers' placeholder). A photo that IS sent must be file:<uuid>
--      (app._j_photo, required): '' / null / any 'placeholder:...' text -> invalid_event, on create and on
--      update, so a client can never write a placeholder itself and can never empty a photo.
--    * two more keys, sale_price_centimes + sale_vat_rate_bp: rights catalog.edit AND sale_prices.view
--      (checked before anything is written; forbidden_role aborts the whole call, item fields included),
--      then app.set_item_sale_price in the same transaction. The only write path of a sale price.
-- 2. public.item_sale_prices: one row per item, the price PER BASE UNIT, vat_rate_bp (active in the
--    company's vat_rates at write, else invalid_rate), price_includes_vat COPIED from the company
--    setting at write (as quotes / orders / invoices), updated_by / updated_at. Audited. RLS read: own
--    company + sale_prices.view; app_user has SELECT only (no direct write).
--    sale_price_centimes null -> the row is deleted (one audit line). A price without a rate ->
--    invalid_rate; a price < 0 or above 1 000 000 000 000 (the money ops' cap) -> invalid_amount; only
--    sale_vat_rate_bp without sale_price_centimes -> invalid_event.
-- 3. app.item_sale_price_now(price, rate, includes_vat): the stored price in the company's CURRENT mode
--    (prices with or without VAT), split as app._line_amounts does for a quantity of 1:
--      stored with VAT, company now without:  price - round(price x rate / (10000 + rate))
--      stored without VAT, company now with:  price + round(price x rate / 10000)
--    Flipping the setting never rewrites a stored row; every read goes through this one function.
-- The server never fills a missing price on a document (price_required stays): the web pre-fills a line.

-- ---------------------------------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.item_sale_prices (
  company_id         uuid NOT NULL REFERENCES public.companies (id),
  item_id            uuid PRIMARY KEY,
  price_centimes     bigint NOT NULL CHECK (price_centimes BETWEEN 0 AND 1000000000000),
  vat_rate_bp        integer NOT NULL CHECK (vat_rate_bp BETWEEN 0 AND 10000),
  price_includes_vat boolean NOT NULL,
  updated_by         uuid NOT NULL,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, updated_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX item_sale_prices_company_idx ON public.item_sale_prices (company_id);
ALTER TABLE public.item_sale_prices OWNER TO app_owner;
ALTER TABLE public.item_sale_prices ENABLE ROW LEVEL SECURITY;
CREATE POLICY item_sale_prices_select ON public.item_sale_prices FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('sale_prices.view')));
REVOKE ALL ON public.item_sale_prices FROM PUBLIC;
GRANT SELECT ON public.item_sale_prices TO app_user;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.item_sale_prices
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('item_id');

-- ---------------------------------------------------------------------------------------------
-- 2. Read in the company's current mode
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.item_sale_price_now(p_price_centimes bigint, p_vat_rate_bp integer, p_includes_vat boolean) RETURNS bigint
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_now boolean;
  BEGIN
    IF p_price_centimes IS NULL THEN
      RETURN NULL;
    END IF;
    v_now := app.company_prices_include_vat();
    IF v_now IS NULL OR v_now = p_includes_vat THEN
      RETURN p_price_centimes;
    END IF;
    IF p_includes_vat THEN
      RETURN p_price_centimes - round(p_price_centimes::numeric * p_vat_rate_bp / (10000 + p_vat_rate_bp))::bigint;
    END IF;
    RETURN p_price_centimes + round(p_price_centimes::numeric * p_vat_rate_bp / 10000)::bigint;
  END
  $$;
ALTER FUNCTION app.item_sale_price_now(bigint, integer, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.item_sale_price_now(bigint, integer, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.item_sale_price_now(bigint, integer, boolean) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. Write (internal: only app.save_item calls it)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.set_item_sale_price(p_item_id uuid, p_price_centimes bigint, p_vat_rate_bp integer) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('catalog.edit');
    PERFORM app.require_permission('sale_prices.view');
    v_company := app.current_company_id();
    PERFORM 1 FROM public.items i WHERE i.company_id = v_company AND i.id = p_item_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_price_centimes IS NULL THEN
      DELETE FROM public.item_sale_prices sp WHERE sp.company_id = v_company AND sp.item_id = p_item_id;
      RETURN;
    END IF;
    IF p_price_centimes < 0 OR p_price_centimes > 1000000000000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_vat_rate_bp IS NULL OR NOT app._rate_active(p_vat_rate_bp) THEN
      RAISE EXCEPTION 'invalid_rate';
    END IF;
    INSERT INTO public.item_sale_prices AS sp (company_id, item_id, price_centimes, vat_rate_bp, price_includes_vat, updated_by, updated_at)
    VALUES (v_company, p_item_id, p_price_centimes, p_vat_rate_bp, app.company_prices_include_vat(), app.current_user_id(), now())
    ON CONFLICT (item_id) DO UPDATE
      SET price_centimes = EXCLUDED.price_centimes, vat_rate_bp = EXCLUDED.vat_rate_bp,
          price_includes_vat = EXCLUDED.price_includes_vat, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at
      WHERE sp.company_id = v_company;
  END
  $$;
ALTER FUNCTION app.set_item_sale_price(uuid, bigint, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_item_sale_price(uuid, bigint, integer) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 4. app.save_item (0041 body + placeholder on create + the sale price keys)
-- ---------------------------------------------------------------------------------------------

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
  BEGIN
    PERFORM app.require_permission('catalog.edit');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p, ARRAY['id', 'code', 'name', 'photo_path', 'base_unit_id', 'min_qty_base', 'tracks_batches', 'active',
                                    'sale_price_centimes', 'sale_vat_rate_bp']);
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
          SELECT 'IT-' || lpad((coalesce(max(substring(i.code FROM '^IT-([0-9]{1,9})$')::integer), 0) + 1)::text, 4, '0')
            INTO v_code FROM public.items i WHERE i.company_id = v_company;
        ELSIF length(v_code) > 40 THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        INSERT INTO public.items (company_id, code, name, photo_path, base_unit_id, min_qty_base, tracks_batches, active)
          VALUES (v_company, v_code, coalesce(app._j_text(p, 'name'), v_code),
                  -- no photo sent -> the web placeholder (PHOTO_PLACEHOLDER_WEB); a sent one must be file:<uuid>
                  CASE WHEN p ? 'photo_path' THEN app._j_photo(p, 'photo_path', true) ELSE 'placeholder:web' END,
                  v_unit, v_min, coalesce(app._j_bool(p, 'tracks_batches'), false), coalesce(app._j_bool(p, 'active'), true))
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
          active         = CASE WHEN p ? 'active' THEN app._j_bool(p, 'active') ELSE i.active END
         WHERE i.company_id = v_company AND i.id = v_id;
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;

    IF v_price THEN
      PERFORM app.set_item_sale_price(v_id, app._j_bigint(p, 'sale_price_centimes'), app._j_int(p, 'sale_vat_rate_bp'));
    END IF;
    RETURN v_id;
  END
  $$;
