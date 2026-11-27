-- 0716 GA-09 (Gemini trade swarm, Grossiste Atlas 2026-11-26; spec specs/w3a-money-2026-11-27.md section 3):
-- a discounted sales line is rounded ONCE, on the line total.
--
-- Before: a line stored the net unit price round(list x (1 - r)) (0089 app._discounted, enforced by
-- app.tg_line_discount) and its total was round(qty x net) (0028 app._line_amounts). 4 x 4,20 at 6 % =
-- 4 x 3,95 = 15,80 instead of 15,79; 1 000 units drifted by 2,00 DH.
--
-- Now (one rule, accountant working rule 2026-11-27: "discounts rounded once per line"):
--   line amount = round(qty x list price x (10000 - discount_bp) / 10000)  when the line has discount_bp > 0
--                                                                           and a list price;
--               = round(qty x unit price)                                  otherwise (unchanged).
--   HT or TTC as the document's prices_include_vat; the VAT split after it is the 0028 split, unchanged.
--   The net unit price round(list x (1 - r)) stays stored (price lists, discount limits, history) and the
--   0089 net rule still refuses any other net: on a discounted line it is information only.
--
-- 1. app._line_amounts: a new 6-input overload (list price, discount). Without a discount it IS the 4-input
--    function (called by it), so every non-discount caller is untouched.
-- 2. Quote and order lines, purchase-order precedent (0099 app.tg_po_line_amounts): app.tg_line_discount
--    (restated from 0089, its only definition) sets ht / vat / ttc from the overload after its checks when
--    discount_bp > 0, reading prices_include_vat on the parent quote or order. The two line_discount
--    triggers fire also on qty and vat_rate_bp. One place: every writer (quote -> order copy included)
--    obeys the rule. Names: line_copy_quote < line_discount < line_limit < *_immutable < vat_2026.
-- 3. Headers from what is stored:
--    app._write_quote_lines (restated from 0568, its latest) sums the STORED lines after the insert;
--    app._insert_sales_order (restated from 0566, its latest): an order header cannot be updated after its
--    insert (0059 sales_orders_immutable: status and locked only), so the line amounts are computed first
--    with the same overload and the same list price / discount the lines get (the quote line's for a
--    converted line, as line_copy_quote copies them; app._sales_line_pricing otherwise, as the line insert
--    does), and the header is checked against the stored lines after the insert (totals_mismatch).
--    Checked: these two are the only writers of quotes / sales_orders totals and of quote_lines /
--    sales_order_lines rows (grep INSERT INTO / UPDATE on the four tables); no writer updates a line.
-- 4. public.invoice_lines gets list_price_centimes and discount_bp (nullable, no backfill: every existing
--    invoice line keeps NULL, so every posted invoice and every credit note later written against it keeps
--    round(qty x net) for ever). Read by app_user through the table-level SELECT grant of 0029.
--    The invoice writers use them in 0717.
--
-- Existing quotes and orders: stored amounts stay until a line is written again (then the new rule).

-- ---------------------------------------------------------------------------------------------
-- 1. The one rule
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._line_amounts(
  p_qty numeric,
  p_unit_price_centimes bigint,
  p_vat_rate_bp integer,
  p_include_vat boolean,
  p_list_price_centimes bigint,
  p_discount_bp integer,
  OUT ht bigint,
  OUT vat bigint,
  OUT ttc bigint
)
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    a record;
    v_base bigint;
  BEGIN
    IF coalesce(p_discount_bp, 0) = 0 OR p_list_price_centimes IS NULL THEN
      SELECT * INTO a FROM app._line_amounts(p_qty, p_unit_price_centimes, p_vat_rate_bp, p_include_vat);
      ht := a.ht;
      vat := a.vat;
      ttc := a.ttc;
      RETURN;
    END IF;
    -- The checks of the 4-input function (0028), then the discount's own.
    IF p_qty IS NULL OR p_qty <= 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    IF p_unit_price_centimes IS NULL OR p_unit_price_centimes < 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_vat_rate_bp IS NULL OR p_vat_rate_bp < 0 OR p_vat_rate_bp > 10000 THEN
      RAISE EXCEPTION 'invalid_rate';
    END IF;
    IF p_include_vat IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_list_price_centimes < 0 OR p_list_price_centimes > 1000000000000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_discount_bp < 0 OR p_discount_bp > 10000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- One rounding, at the end (PostgreSQL round(numeric): half away from zero, as the 4-input function).
    v_base := round(p_qty * p_list_price_centimes * (10000 - p_discount_bp) / 10000)::bigint;
    IF p_include_vat THEN
      ttc := v_base;
      vat := round(ttc::numeric * p_vat_rate_bp / (10000 + p_vat_rate_bp))::bigint;
      ht := ttc - vat;
    ELSE
      ht := v_base;
      vat := round(ht::numeric * p_vat_rate_bp / 10000)::bigint;
      ttc := ht + vat;
    END IF;
  END
  $$;
ALTER FUNCTION app._line_amounts(numeric, bigint, integer, boolean, bigint, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._line_amounts(numeric, bigint, integer, boolean, bigint, integer) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 2. Quote and order lines: the trigger applies the rule (0089 body + the amounts)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.tg_line_discount() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_incl boolean;
    a record;
  BEGIN
    IF NEW.discount_bp IS NOT NULL AND (NEW.discount_bp < 0 OR NEW.discount_bp > 10000) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NEW.list_price_centimes IS NOT NULL AND (NEW.list_price_centimes < 0 OR NEW.list_price_centimes > 1000000000000) THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF NEW.discount_bp IS NOT NULL AND NEW.list_price_centimes IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NEW.list_price_centimes IS NOT NULL
       AND NEW.unit_price_centimes IS DISTINCT FROM app._discounted(NEW.list_price_centimes, NEW.discount_bp) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NEW.price_rule_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.price_list_rules r WHERE r.company_id = NEW.company_id AND r.id = NEW.price_rule_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- 0716 GA-09: a discounted line is totalled on qty x list x (1 - r), rounded once.
    IF coalesce(NEW.discount_bp, 0) > 0 THEN
      IF TG_TABLE_NAME = 'quote_lines' THEN
        SELECT q.prices_include_vat INTO v_incl FROM public.quotes q WHERE q.company_id = NEW.company_id AND q.id = NEW.quote_id;
      ELSE
        SELECT o.prices_include_vat INTO v_incl FROM public.sales_orders o WHERE o.company_id = NEW.company_id AND o.id = NEW.sales_order_id;
      END IF;
      SELECT * INTO a FROM app._line_amounts(NEW.qty, NEW.unit_price_centimes, NEW.vat_rate_bp, v_incl,
                                             NEW.list_price_centimes, NEW.discount_bp);
      NEW.ht_centimes := a.ht;
      NEW.vat_centimes := a.vat;
      NEW.ttc_centimes := a.ttc;
    END IF;
    RETURN NEW;
  END
  $$;

DROP TRIGGER line_discount ON public.quote_lines;
DROP TRIGGER line_discount ON public.sales_order_lines;
CREATE TRIGGER line_discount BEFORE INSERT OR UPDATE OF qty, unit_price_centimes, list_price_centimes, discount_bp, vat_rate_bp
  ON public.quote_lines FOR EACH ROW EXECUTE FUNCTION app.tg_line_discount();
CREATE TRIGGER line_discount BEFORE INSERT OR UPDATE OF qty, unit_price_centimes, list_price_centimes, discount_bp, vat_rate_bp
  ON public.sales_order_lines FOR EACH ROW EXECUTE FUNCTION app.tg_line_discount();

-- ---------------------------------------------------------------------------------------------
-- 3. Headers summed from what the lines store
-- ---------------------------------------------------------------------------------------------

-- Restated from 0568 (latest). Changed: the header is the sum of the STORED lines (the trigger may have
-- re-totalled a discounted line), not of the parsed ones.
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
      FROM (SELECT coalesce(sum(l.ht_centimes), 0)::bigint AS ht, coalesce(sum(l.vat_centimes), 0)::bigint AS vat,
                   coalesce(sum(l.ttc_centimes), 0)::bigint AS ttc
              FROM public.quote_lines l WHERE l.company_id = v_company AND l.quote_id = p_quote_id) s
     WHERE q.id = p_quote_id;
  END
  $$;

-- Restated from 0566 (latest). Changed: each line's amounts are computed BEFORE the header insert with the
-- 0716 overload and the list price / discount the line will get (the header cannot be updated afterwards,
-- 0059); after the line insert the header must equal the sum of the stored lines (the trigger is the rule;
-- this is the proof both agree).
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
    v_priced app.sales_line[] := '{}';
    ln app.sales_line;
    v_list bigint;
    v_discount integer;
    a record;
  BEGIN
    IF coalesce(cardinality(p_lines), 0) = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    -- 0716: the amounts each line will store (same inputs as the line insert and its triggers below).
    FOREACH ln IN ARRAY p_lines LOOP
      v_list := NULL;
      v_discount := NULL;
      IF p_quote_line_ids[ln.position] IS NOT NULL THEN
        SELECT l.list_price_centimes, l.discount_bp INTO v_list, v_discount
          FROM public.quote_lines l WHERE l.company_id = v_company AND l.id = p_quote_line_ids[ln.position];
      ELSE
        SELECT f.list_price_centimes, f.discount_bp INTO v_list, v_discount
          FROM app._sales_line_pricing(p_customer_id, p_include_vat, ln) f;
      END IF;
      SELECT * INTO a FROM app._line_amounts(ln.qty, ln.unit_price_centimes, ln.vat_rate_bp, p_include_vat, v_list, v_discount);
      ln.ht_centimes := a.ht;
      ln.vat_centimes := a.vat;
      ln.ttc_centimes := a.ttc;
      v_priced := v_priced || ln;
    END LOOP;
    v_year := extract(year FROM v_date)::integer;
    v_number := app.next_document_number(v_company, 'sales_order', v_year);
    INSERT INTO public.sales_orders (company_id, number, year, customer_id, quote_id, project_id, order_date, prices_include_vat,
                                     ht_centimes, vat_centimes, ttc_centimes, created_by)
    SELECT v_company, v_number, v_year, p_customer_id, p_quote_id, p_project_id, v_date, p_include_vat,
           sum(u.ht_centimes), sum(u.vat_centimes), sum(u.ttc_centimes), app.current_user_id()
      FROM unnest(v_priced) u
    RETURNING id INTO v_id;
    INSERT INTO public.sales_order_lines (company_id, sales_order_id, position, item_id, description, unit_id, qty, qty_base,
                                          unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes, quote_line_id,
                                          list_price_centimes, discount_bp, price_rule_id, price_source)
    SELECT v_company, v_id, u.position, u.item_id, u.description, u.unit_id, u.qty, u.qty_base,
           u.unit_price_centimes, u.vat_rate_bp, u.ht_centimes, u.vat_centimes, u.ttc_centimes, p_quote_line_ids[u.position],
           f.list_price_centimes, f.discount_bp, f.price_rule_id, f.price_source
      FROM unnest(v_priced) u
      -- The BEFORE INSERT trigger copies the saved quote pricing in full on conversion.
      CROSS JOIN LATERAL app._sales_line_pricing(p_customer_id, p_include_vat,
                               CASE WHEN p_quote_line_ids[u.position] IS NULL THEN u END) f;
    IF EXISTS (
         SELECT 1
           FROM public.sales_orders o,
                (SELECT sum(l.ht_centimes)::bigint AS ht, sum(l.vat_centimes)::bigint AS vat, sum(l.ttc_centimes)::bigint AS ttc
                   FROM public.sales_order_lines l WHERE l.company_id = v_company AND l.sales_order_id = v_id) s
          WHERE o.id = v_id AND (o.ht_centimes, o.vat_centimes, o.ttc_centimes) IS DISTINCT FROM (s.ht, s.vat, s.ttc)) THEN
      RAISE EXCEPTION 'totals_mismatch';
    END IF;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Invoice lines carry the discount (no backfill)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.invoice_lines
  ADD COLUMN list_price_centimes bigint CONSTRAINT invoice_lines_list_price_check CHECK (list_price_centimes BETWEEN 0 AND 1000000000000),
  ADD COLUMN discount_bp integer CONSTRAINT invoice_lines_discount_bp_check CHECK (discount_bp BETWEEN 0 AND 10000),
  ADD CONSTRAINT invoice_lines_discount_list_check CHECK (discount_bp IS NULL OR list_price_centimes IS NOT NULL);
