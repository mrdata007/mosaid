-- Compare the same unit price that the single-round line calculation (0716) uses.
-- Older lines without a list price or discount still use their stored unit price.
CREATE FUNCTION app._limit_net(p_net bigint, p_list bigint, p_discount integer)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT CASE WHEN p_list IS NOT NULL AND p_discount > 0
    THEN p_list::numeric * (10000 - p_discount) / 10000 ELSE p_net::numeric END
$$;

ALTER FUNCTION app._limit_net(bigint, bigint, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._limit_net(bigint, bigint, integer) FROM PUBLIC;

-- Pricing basis and role limit from 0567.

CREATE FUNCTION app._check_line_limit(p_customer uuid, p_incl boolean, p_item uuid, p_unit uuid, p_qty numeric, p_net bigint,
  p_list bigint, p_discount integer)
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
    -- A discounted line is judged on its exact net against the exact proposal; a plain line (catalogue or
    -- typed price, no discount) against the rounded proposal it can actually be sold at.
    IF app._limit_net(p_net, p_list, p_discount) * 10000 <
       (CASE WHEN p_list IS NOT NULL AND p_discount > 0
             THEN app._limit_net(proposal.price_centimes, proposal.list_price_centimes, proposal.discount_bp)
             ELSE proposal.price_centimes::numeric END) * (10000 - max_discount) THEN
      RAISE EXCEPTION 'discount_over_limit';
    END IF;
  END $$;

ALTER FUNCTION app._check_line_limit(uuid, boolean, uuid, uuid, numeric, bigint, bigint, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._check_line_limit(uuid, boolean, uuid, uuid, numeric, bigint, bigint, integer) FROM PUBLIC;

-- Preserve the signature used for legacy flat unit prices.
CREATE OR REPLACE FUNCTION app._check_line_limit(p_customer uuid, p_incl boolean, p_item uuid, p_unit uuid, p_qty numeric, p_net bigint)
RETURNS void LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT app._check_line_limit(p_customer, p_incl, p_item, p_unit, p_qty, p_net, NULL, NULL)
$$;

ALTER FUNCTION app._check_line_limit(uuid, boolean, uuid, uuid, numeric, bigint) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._check_line_limit(uuid, boolean, uuid, uuid, numeric, bigint) FROM PUBLIC;

-- Latest quote writer and VAT allocation from 0735.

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
    pricing record;
  BEGIN
    SELECT q.customer_id,
           q.limit_customer_id IS NOT DISTINCT FROM q.customer_id AND q.limit_prices_include_vat IS NOT DISTINCT FROM p_include_vat
      INTO v_customer, v_same_basis
      FROM public.quotes q WHERE q.company_id = v_company AND q.id = p_quote_id;
    v_lines := ARRAY(SELECT x FROM app._quote_edit_lines(p_quote_id, v_customer, p_include_vat, p_lines) x);
    FOREACH ln IN ARRAY v_lines LOOP
      CONTINUE WHEN ln.item_id IS NULL;
      SELECT * INTO STRICT pricing FROM app._sales_line_pricing(v_customer, p_include_vat, ln);
      -- 0620 resolves each saved ID at most once. A manual price may be kept while changing
      -- quantity or unit, so the original commercial basis must also match.
      CONTINUE WHEN v_same_basis AND ln.extra ? 'kept_price' AND EXISTS (SELECT 1 FROM public.quote_lines l
                             WHERE l.company_id = v_company AND l.quote_id = p_quote_id
                               AND l.id = app._j_uuid(ln.extra, 'quote_line_id') AND l.item_id = ln.item_id
                               AND l.unit_id IS NOT DISTINCT FROM ln.unit_id AND l.qty = ln.qty
                               AND l.unit_price_centimes = ln.unit_price_centimes
                               AND l.list_price_centimes IS NOT DISTINCT FROM pricing.list_price_centimes
                               AND l.discount_bp IS NOT DISTINCT FROM pricing.discount_bp
                               AND l.price_rule_id IS NOT DISTINCT FROM pricing.price_rule_id AND l.price_source = pricing.price_source);
      PERFORM app._check_line_limit(v_customer, p_include_vat, ln.item_id, ln.unit_id, ln.qty,
                                    ln.unit_price_centimes, pricing.list_price_centimes, pricing.discount_bp);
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
    -- 0735: allocate per-rate VAT (no-op on 'line' drafts) and update header totals from stored lines.
    PERFORM app._doc_vat_allocate('quote', p_quote_id);
    UPDATE public.quotes q
       SET limit_customer_id = v_customer, limit_prices_include_vat = p_include_vat
     WHERE q.id = p_quote_id;
  END
  $$;

ALTER FUNCTION app._write_quote_lines(uuid, boolean, jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._write_quote_lines(uuid, boolean, jsonb) FROM PUBLIC;

-- Restated from 0089.

CREATE OR REPLACE FUNCTION app.tg_order_line_limit() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_customer uuid;
    v_incl boolean;
  BEGIN
    -- a line made from a quote line was checked on the quote
    IF NEW.item_id IS NULL OR NEW.quote_line_id IS NOT NULL THEN
      RETURN NEW;
    END IF;
    SELECT o.customer_id, o.prices_include_vat INTO v_customer, v_incl
      FROM public.sales_orders o WHERE o.company_id = NEW.company_id AND o.id = NEW.sales_order_id;
    PERFORM app._check_line_limit(v_customer, v_incl, NEW.item_id, NEW.unit_id, NEW.qty,
                                  NEW.unit_price_centimes, NEW.list_price_centimes, NEW.discount_bp);
    RETURN NEW;
  END
  $$;

ALTER FUNCTION app.tg_order_line_limit() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_order_line_limit() FROM PUBLIC;

-- Restated from 0089.

CREATE OR REPLACE FUNCTION app.tg_invoice_line_limit() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_kind app.receivable_kind;
    v_customer uuid;
    v_incl boolean;
    v_order_price numeric;
  BEGIN
    IF NEW.item_id IS NULL THEN
      RETURN NEW;
    END IF;
    SELECT i.kind, i.customer_id, i.prices_include_vat INTO v_kind, v_customer, v_incl
      FROM public.invoices i WHERE i.company_id = NEW.company_id AND i.id = NEW.invoice_id;
    IF v_kind IS DISTINCT FROM 'invoice' THEN
      RETURN NEW;
    END IF;
    -- At or above the net of the order line it names (directly or through its delivery note line), in the
    -- same unit: that price was checked on the order (a later price rise must not block invoicing it).
    SELECT app._limit_net(ol.unit_price_centimes, ol.list_price_centimes, ol.discount_bp) INTO v_order_price
      FROM public.sales_order_lines ol
     WHERE ol.company_id = NEW.company_id AND ol.item_id = NEW.item_id AND ol.unit_id IS NOT DISTINCT FROM NEW.unit_id
       AND ol.id = coalesce(NEW.sales_order_line_id,
                            (SELECT dl.sales_order_line_id FROM public.delivery_note_lines dl
                              WHERE dl.company_id = NEW.company_id AND dl.id = NEW.delivery_note_line_id));
    IF v_order_price IS NOT NULL AND app._limit_net(NEW.unit_price_centimes, NEW.list_price_centimes, NEW.discount_bp) >= v_order_price THEN
      RETURN NEW;
    END IF;
    PERFORM app._check_line_limit(v_customer, v_incl, NEW.item_id, NEW.unit_id, NEW.qty,
                                  NEW.unit_price_centimes, NEW.list_price_centimes, NEW.discount_bp);
    RETURN NEW;
  END
  $$;

ALTER FUNCTION app.tg_invoice_line_limit() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_invoice_line_limit() FROM PUBLIC;

DROP TRIGGER line_limit ON public.invoice_lines;
CREATE TRIGGER line_limit BEFORE INSERT OR UPDATE OF item_id, unit_id, qty, unit_price_centimes, list_price_centimes, discount_bp
  ON public.invoice_lines FOR EACH ROW EXECUTE FUNCTION app.tg_invoice_line_limit();
