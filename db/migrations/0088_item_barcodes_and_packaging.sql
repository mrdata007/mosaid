-- 0088: barcodes and packaging labels (plan 2026-11-18-plan-wholesale.md §4, slice G1; Odoo reference
-- replica/odoo-catalogue/inventaire.md I-86..I-104: in Odoo a carton is a unit with a quantity; here it is
-- the item's unit conversion we already have, decision G-4: no second "conditionnement" table).
--
-- 1. public.item_unit_conversions gains label (null, "Carton de 12"), for_sale / for_purchase (default
--    true: the web lists only for_sale units on a sales line, only for_purchase units on a purchase
--    line; the writers do not refuse the other units, nothing existing changes).
--    public.items gains weight_grams (null, >= 0; a truck's load total later, shown only).
-- 2. public.item_barcodes: (company, item, unit null = the base unit, code). A code is unique in the
--    company (code_taken otherwise); several codes per item and per unit allowed. Code = 1..64
--    printable ASCII characters without spaces (what a keyboard scanner types), else invalid_event.
--    A barcode on a packaging names one of the item's conversions (foreign key). Every member reads
--    them (the shop phone scans too); no direct write; audited.
-- 3. app.save_item (0077 body) takes three more keys, catalog.edit like the rest:
--      weight_grams  integer >= 0 or null
--      packagings    the item's whole list of conversions [{unit_id, factor_to_base, label?, for_sale?,
--                    for_purchase?}]: a unit in the list is added or updated, a unit left out is removed
--                    (its barcodes with it). The base unit, a unit twice, a factor <= 0 or above
--                    1 000 000 000 -> invalid_event; another company's unit -> not_found. Changing the
--                    factor of a unit, or removing it, while a document line (quote, order, delivery,
--                    invoice, purchase order, receipt, supplier invoice, site request) uses that item
--                    in that unit -> document_linked (the base quantities already stored would lie).
--      barcodes      the item's whole list of codes [{code, unit_id?}] (unit absent / null = base unit;
--                    a unit must be the base unit or one of its packagings, else no_conversion). Codes
--                    left out are removed. Same code twice in the list -> invalid_event.
-- 4. app.find_item_by_code(code) -> (item_id, unit_id, factor_to_base): the unit is the item's base unit
--    (factor 1) for a code without a unit. SECURITY INVOKER: RLS keeps it inside the company; an unknown
--    code, another company's, or the code of an archived item (active = false) -> not_found.
-- 5. app._item_unit_in_use(item, unit): the in-use rule of point 3, one place (0089 adds price rules).

-- ---------------------------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.item_unit_conversions
  ADD COLUMN label text CONSTRAINT item_unit_conversions_label_check CHECK (label IS NULL OR (btrim(label) <> '' AND length(label) <= 80)),
  ADD COLUMN for_sale boolean NOT NULL DEFAULT true,
  ADD COLUMN for_purchase boolean NOT NULL DEFAULT true;

ALTER TABLE public.items
  ADD COLUMN weight_grams integer CONSTRAINT items_weight_grams_check CHECK (weight_grams IS NULL OR weight_grams >= 0);

-- Conversions are audited from now on (a factor or a label change is visible in the trail).
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.item_unit_conversions
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('item_id', 'unit_id');

-- ---------------------------------------------------------------------------------------------
-- 2. Barcodes
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.item_barcodes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  item_id    uuid NOT NULL,
  unit_id    uuid,
  code       text NOT NULL CHECK (code ~ '^[!-~]{1,64}$'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, unit_id) REFERENCES public.units (company_id, id),
  -- a packaging barcode names one of the item's conversions (unit null = base unit: not checked)
  FOREIGN KEY (item_id, unit_id) REFERENCES public.item_unit_conversions (item_id, unit_id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX item_barcodes_item_idx ON public.item_barcodes (company_id, item_id);
ALTER TABLE public.item_barcodes OWNER TO app_owner;
ALTER TABLE public.item_barcodes ENABLE ROW LEVEL SECURITY;
CREATE POLICY item_barcodes_select ON public.item_barcodes FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
REVOKE ALL ON public.item_barcodes FROM PUBLIC;
GRANT SELECT ON public.item_barcodes TO app_user;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.item_barcodes
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- 3. In use (internal)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._item_unit_in_use(p_item_id uuid, p_unit_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.quote_lines l WHERE l.item_id = p_item_id AND l.unit_id = p_unit_id)
        OR EXISTS (SELECT 1 FROM public.sales_order_lines l WHERE l.item_id = p_item_id AND l.unit_id = p_unit_id)
        OR EXISTS (SELECT 1 FROM public.delivery_note_lines l WHERE l.item_id = p_item_id AND l.unit_id = p_unit_id)
        OR EXISTS (SELECT 1 FROM public.invoice_lines l WHERE l.item_id = p_item_id AND l.unit_id = p_unit_id)
        OR EXISTS (SELECT 1 FROM public.purchase_order_lines l WHERE l.item_id = p_item_id AND l.unit_id = p_unit_id)
        OR EXISTS (SELECT 1 FROM public.receipt_lines l WHERE l.item_id = p_item_id AND l.unit_id = p_unit_id)
        OR EXISTS (SELECT 1 FROM public.supplier_invoice_lines l WHERE l.item_id = p_item_id AND l.unit_id = p_unit_id)
        OR EXISTS (SELECT 1 FROM public.site_request_lines l WHERE l.item_id = p_item_id AND l.unit_id = p_unit_id)
  $$;
ALTER FUNCTION app._item_unit_in_use(uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._item_unit_in_use(uuid, uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 4. Packagings and barcodes of one item (internal: only app.save_item calls them, after its own
--    checks; the item row is already locked by the caller)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._save_item_packagings(p_item_id uuid, p jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_base uuid;
    e jsonb;
    v_unit uuid;
    v_factor numeric;
    v_label text;
    v_sale boolean;
    v_purchase boolean;
    v_units uuid[] := '{}';
    v_old public.item_unit_conversions%ROWTYPE;
  BEGIN
    PERFORM app._json_array(p);
    SELECT i.base_unit_id INTO v_base FROM public.items i WHERE i.company_id = v_company AND i.id = p_item_id;
    FOR e IN SELECT x FROM jsonb_array_elements(p) AS x LOOP
      PERFORM app._json_keys(e, ARRAY['unit_id', 'factor_to_base', 'label', 'for_sale', 'for_purchase']);
      v_unit := app._j_uuid(e, 'unit_id');
      v_factor := app._j_num(e, 'factor_to_base');
      v_label := app._j_text(e, 'label');
      v_sale := app._j_bool(e, 'for_sale');
      v_purchase := app._j_bool(e, 'for_purchase');
      IF v_unit IS NULL OR v_unit = v_base OR v_unit = ANY (v_units) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF v_factor IS NULL OR v_factor <= 0 OR v_factor > 1000000000 OR v_factor::numeric(18,6) <= 0 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF v_label IS NOT NULL AND length(v_label) > 80 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF (e ? 'for_sale' AND v_sale IS NULL) OR (e ? 'for_purchase' AND v_purchase IS NULL) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.units u WHERE u.company_id = v_company AND u.id = v_unit) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      v_units := v_units || v_unit;

      SELECT * INTO v_old FROM public.item_unit_conversions c
       WHERE c.company_id = v_company AND c.item_id = p_item_id AND c.unit_id = v_unit FOR UPDATE;
      IF FOUND THEN
        IF v_old.factor_to_base <> v_factor::numeric(18,6) AND app._item_unit_in_use(p_item_id, v_unit) THEN
          RAISE EXCEPTION 'document_linked';
        END IF;
        UPDATE public.item_unit_conversions c
           SET factor_to_base = v_factor::numeric(18,6), label = v_label,
               for_sale = coalesce(v_sale, c.for_sale), for_purchase = coalesce(v_purchase, c.for_purchase)
         WHERE c.company_id = v_company AND c.item_id = p_item_id AND c.unit_id = v_unit
           AND (c.factor_to_base, c.label, c.for_sale, c.for_purchase)
               IS DISTINCT FROM (v_factor::numeric(18,6), v_label, coalesce(v_sale, c.for_sale), coalesce(v_purchase, c.for_purchase));
      ELSE
        INSERT INTO public.item_unit_conversions (company_id, item_id, unit_id, factor_to_base, label, for_sale, for_purchase)
        VALUES (v_company, p_item_id, v_unit, v_factor::numeric(18,6), v_label, coalesce(v_sale, true), coalesce(v_purchase, true));
      END IF;
    END LOOP;

    -- Units left out: removed with their barcodes, unless a document line uses them.
    IF EXISTS (SELECT 1 FROM public.item_unit_conversions c
                WHERE c.company_id = v_company AND c.item_id = p_item_id AND NOT (c.unit_id = ANY (v_units))
                  AND app._item_unit_in_use(p_item_id, c.unit_id)) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    DELETE FROM public.item_barcodes b
     WHERE b.company_id = v_company AND b.item_id = p_item_id AND b.unit_id IS NOT NULL AND NOT (b.unit_id = ANY (v_units));
    DELETE FROM public.item_unit_conversions c
     WHERE c.company_id = v_company AND c.item_id = p_item_id AND NOT (c.unit_id = ANY (v_units));
  END
  $$;
ALTER FUNCTION app._save_item_packagings(uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._save_item_packagings(uuid, jsonb) FROM PUBLIC;

CREATE FUNCTION app._save_item_barcodes(p_item_id uuid, p jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_base uuid;
    e jsonb;
    v_code text;
    v_unit uuid;
    v_codes text[] := '{}';
    v_units uuid[] := '{}';
  BEGIN
    PERFORM app._json_array(p);
    SELECT i.base_unit_id INTO v_base FROM public.items i WHERE i.company_id = v_company AND i.id = p_item_id;
    FOR e IN SELECT x FROM jsonb_array_elements(p) AS x LOOP
      PERFORM app._json_keys(e, ARRAY['code', 'unit_id']);
      v_code := app._j_text(e, 'code');
      v_unit := app._j_uuid(e, 'unit_id');
      IF v_code IS NULL OR v_code !~ '^[!-~]{1,64}$' OR v_code = ANY (v_codes) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF v_unit = v_base THEN
        v_unit := NULL;
      END IF;
      IF v_unit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.item_unit_conversions c
                                             WHERE c.company_id = v_company AND c.item_id = p_item_id AND c.unit_id = v_unit) THEN
        RAISE EXCEPTION 'no_conversion';
      END IF;
      v_codes := v_codes || v_code;
      v_units := v_units || v_unit;
    END LOOP;

    -- Codes left out (or moved to another unit) go first, then the new ones.
    DELETE FROM public.item_barcodes b
     WHERE b.company_id = v_company AND b.item_id = p_item_id
       AND NOT EXISTS (SELECT 1 FROM unnest(v_codes, v_units) AS n(code, unit_id)
                        WHERE n.code = b.code AND n.unit_id IS NOT DISTINCT FROM b.unit_id);
    BEGIN
      INSERT INTO public.item_barcodes (company_id, item_id, unit_id, code, created_by)
      SELECT v_company, p_item_id, n.unit_id, n.code, app.current_user_id()
        FROM unnest(v_codes, v_units) AS n(code, unit_id)
       WHERE NOT EXISTS (SELECT 1 FROM public.item_barcodes b
                          WHERE b.company_id = v_company AND b.item_id = p_item_id AND b.code = n.code);
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;
  END
  $$;
ALTER FUNCTION app._save_item_barcodes(uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._save_item_barcodes(uuid, jsonb) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 5. Lookup by code
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.find_item_by_code(p_code text)
  RETURNS TABLE (item_id uuid, unit_id uuid, factor_to_base numeric)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RETURN QUERY
      SELECT b.item_id, coalesce(b.unit_id, i.base_unit_id),
             CASE WHEN b.unit_id IS NULL THEN 1::numeric ELSE c.factor_to_base END
        FROM public.item_barcodes b
        JOIN public.items i ON i.company_id = b.company_id AND i.id = b.item_id
        LEFT JOIN public.item_unit_conversions c ON c.item_id = b.item_id AND c.unit_id = b.unit_id
       WHERE b.company_id = app.current_company_id() AND b.code = btrim(p_code) AND i.active;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;
ALTER FUNCTION app.find_item_by_code(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.find_item_by_code(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.find_item_by_code(text) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 6. app.save_item (0077 body + weight_grams, packagings, barcodes)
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
    v_policy text;
    v_weight integer;
  BEGIN
    PERFORM app.require_permission('catalog.edit');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p, ARRAY['id', 'code', 'name', 'photo_path', 'base_unit_id', 'min_qty_base', 'tracks_batches', 'active',
                                    'sale_price_centimes', 'sale_vat_rate_bp', 'invoice_policy',
                                    'weight_grams', 'packagings', 'barcodes']);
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
          SELECT 'IT-' || lpad((coalesce(max(substring(i.code FROM '^IT-([0-9]{1,9})$')::integer), 0) + 1)::text, 4, '0')
            INTO v_code FROM public.items i WHERE i.company_id = v_company;
        ELSIF length(v_code) > 40 THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        INSERT INTO public.items (company_id, code, name, photo_path, base_unit_id, min_qty_base, tracks_batches, active, invoice_policy,
                                  weight_grams)
          VALUES (v_company, v_code, coalesce(app._j_text(p, 'name'), v_code),
                  -- no photo sent -> the web placeholder (PHOTO_PLACEHOLDER_WEB); a sent one must be file:<uuid>
                  CASE WHEN p ? 'photo_path' THEN app._j_photo(p, 'photo_path', true) ELSE 'placeholder:web' END,
                  v_unit, v_min, coalesce(app._j_bool(p, 'tracks_batches'), false), coalesce(app._j_bool(p, 'active'), true),
                  coalesce(v_policy, 'order'), v_weight)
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
          weight_grams   = CASE WHEN p ? 'weight_grams' THEN v_weight ELSE i.weight_grams END
         WHERE i.company_id = v_company AND i.id = v_id;
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;

    IF v_price THEN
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
