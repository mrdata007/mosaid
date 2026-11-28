-- 0735 W3-A4 (spec specs/w3a-money-2026-11-27.md Addendum A; accountant rule 4.3, 2026-11-27):
-- VAT rounded once per rate on new quotes, sales orders and invoices (EN 16931 rule BR-CO-17).
--
-- Rule (new documents only):
--   - HT mode (prices_include_vat = false): each line HT is rounded once (0716). Per rate:
--       base = sum(line HT), target VAT = round(base x rate / 10000).
--     The difference against sum(round(line HT x rate / 10000)) is allocated one centime at a time
--     to the lines of that rate with the largest HT (ties by position). Line TTC = HT + VAT.
--   - TTC mode (prices_include_vat = true): line TTC totals stay fixed. Per rate:
--       S = sum(line TTC), target VAT = round(S x rate / (10000 + rate)), base = S - target VAT.
--     The difference is allocated one centime at a time to the lines of that rate with the largest
--     TTC (ties by position), moving line HT = TTC - VAT by the same centime.
--   - Consequence: invoice_vat_totals, invoice_ubl_source subtotals, the ledger builder, the VAT
--     screen and the PDF sum stored line VAT per rate and automatically get the per-rate figure.
--
-- Frozen history:
--   - New column vat_rounding ('line' | 'rate'), NOT NULL DEFAULT 'line' on quotes, sales_orders
--     and invoices. Every existing row and every draft created before 0735 stays 'line' for ever.
--   - Documents created from scratch after 0735 receive vat_rounding = 'rate' explicitly from the
--     create functions (not from a column default).
--   - Conversions inherit their source's vat_rounding (lead decision): an order made from a quote
--     takes the quote's vat_rounding; an invoice made from an order or from delivery notes takes
--     the order's vat_rounding (mixing 'line' and 'rate' orders on one delivery invoice is refused
--     with invalid_event, matching prices_include_vat).
--   - Excluded: supplier bills (typed from paper), décompte invoices (0133 period VAT per rate;
--     _create_invoice_from_decompte leaves the default 'line'), opening balances.
--   - Credit notes copy vat_rounding from the invoice they correct (0737).
--
-- Every restated function below is copied from its latest definition (checked across all
-- migrations):
--   - app.tg_line_discount (0716:107)
--   - app._create_quote (0028:547)
--   - app._write_quote_lines (0716:162)
--   - app._insert_sales_order (0716:209)
--   - app.create_invoice (0077:146)
--   - app._write_invoice_lines (0717:146)
--   - app.create_invoice_from_delivery_notes (0717:27)
--   - app.invoice_ubl_source (0718:17)

-- ---------------------------------------------------------------------------------------------
-- 1. Columns and grants
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.quotes
  ADD COLUMN vat_rounding text NOT NULL DEFAULT 'line'
  CONSTRAINT quotes_vat_rounding_check CHECK (vat_rounding IN ('line', 'rate'));
GRANT SELECT (vat_rounding) ON public.quotes TO app_user;

ALTER TABLE public.sales_orders
  ADD COLUMN vat_rounding text NOT NULL DEFAULT 'line'
  CONSTRAINT sales_orders_vat_rounding_check CHECK (vat_rounding IN ('line', 'rate'));

ALTER TABLE public.invoices
  ADD COLUMN vat_rounding text NOT NULL DEFAULT 'line'
  CONSTRAINT invoices_vat_rounding_check CHECK (vat_rounding IN ('line', 'rate'));

-- ---------------------------------------------------------------------------------------------
-- 2. Per-rate VAT allocation helpers (internal, not granted)
-- ---------------------------------------------------------------------------------------------

-- Pure in-memory allocator for app._insert_sales_order (sales_orders and sales_order_lines are
-- write-once after insert, so allocation runs before inserting). Identical rule to _doc_vat_allocate.
CREATE FUNCTION app._vat_allocate_sales_lines(p_include_vat boolean, p_lines app.sales_line[]) RETURNS app.sales_line[]
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH src AS (
      SELECT u.*,
             CASE WHEN p_include_vat
                  THEN round(u.ttc_centimes::numeric * u.vat_rate_bp / (10000 + u.vat_rate_bp))::bigint
                  ELSE round(u.ht_centimes::numeric * u.vat_rate_bp / 10000)::bigint END AS init_vat,
             CASE WHEN p_include_vat THEN u.ttc_centimes ELSE u.ht_centimes END AS primary_amt
        FROM unnest(p_lines) u
    ),
    ranked AS (
      SELECT s.*,
             row_number() OVER (PARTITION BY s.vat_rate_bp ORDER BY s.primary_amt DESC, s.position ASC) AS rn,
             sum(s.primary_amt) OVER (PARTITION BY s.vat_rate_bp) AS rate_primary,
             sum(s.init_vat) OVER (PARTITION BY s.vat_rate_bp) AS rate_init_vat
        FROM src s
    ),
    adj AS (
      SELECT r.*,
             (CASE WHEN p_include_vat
                   THEN round(r.rate_primary::numeric * r.vat_rate_bp / (10000 + r.vat_rate_bp))::bigint
                   ELSE round(r.rate_primary::numeric * r.vat_rate_bp / 10000)::bigint END
              - r.rate_init_vat) AS diff
        FROM ranked r
    ),
    final AS (
      SELECT a.position, a.item_id, a.description, a.unit_id, a.qty, a.qty_base, a.unit_price_centimes, a.vat_rate_bp,
             a.init_vat + CASE WHEN a.diff <> 0 AND a.rn <= abs(a.diff) THEN sign(a.diff)::bigint ELSE 0::bigint END AS new_vat,
             a.ht_centimes, a.ttc_centimes, a.extra
        FROM adj a
    )
    SELECT coalesce(array_agg(
      ROW(f.position, f.item_id, f.description, f.unit_id, f.qty, f.qty_base, f.unit_price_centimes, f.vat_rate_bp,
          CASE WHEN p_include_vat THEN f.ttc_centimes - f.new_vat ELSE f.ht_centimes END,
          f.new_vat,
          CASE WHEN p_include_vat THEN f.ttc_centimes ELSE f.ht_centimes + f.new_vat END,
          f.extra)::app.sales_line
      ORDER BY f.position), '{}'::app.sales_line[])
      FROM final f
  $$;
ALTER FUNCTION app._vat_allocate_sales_lines(boolean, app.sales_line[]) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._vat_allocate_sales_lines(boolean, app.sales_line[]) FROM PUBLIC;

-- Allocates per-rate VAT onto the stored lines of a 'rate' draft quote or invoice and updates
-- its header totals from the stored lines. For a 'line' document, leaves lines untouched and
-- updates the header totals from the stored lines. Static SQL per branch (no dynamic SQL).
CREATE FUNCTION app._doc_vat_allocate(p_kind text, p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_incl boolean;
    v_rounding text;
  BEGIN
    IF p_kind = 'quote' THEN
      SELECT q.prices_include_vat, q.vat_rounding INTO v_incl, v_rounding
        FROM public.quotes q WHERE q.company_id = v_company AND q.id = p_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_rounding = 'rate' THEN
        WITH src AS (
          SELECT l.id, l.position, l.vat_rate_bp, l.ht_centimes, l.ttc_centimes,
                 CASE WHEN v_incl
                      THEN round(l.ttc_centimes::numeric * l.vat_rate_bp / (10000 + l.vat_rate_bp))::bigint
                      ELSE round(l.ht_centimes::numeric * l.vat_rate_bp / 10000)::bigint END AS init_vat,
                 CASE WHEN v_incl THEN l.ttc_centimes ELSE l.ht_centimes END AS primary_amt
            FROM public.quote_lines l
           WHERE l.company_id = v_company AND l.quote_id = p_id
        ),
        ranked AS (
          SELECT s.*,
                 row_number() OVER (PARTITION BY s.vat_rate_bp ORDER BY s.primary_amt DESC, s.position ASC) AS rn,
                 sum(s.primary_amt) OVER (PARTITION BY s.vat_rate_bp) AS rate_primary,
                 sum(s.init_vat) OVER (PARTITION BY s.vat_rate_bp) AS rate_init_vat
            FROM src s
        ),
        adj AS (
          SELECT r.id, r.ht_centimes, r.ttc_centimes, r.init_vat, r.rn,
                 (CASE WHEN v_incl
                       THEN round(r.rate_primary::numeric * r.vat_rate_bp / (10000 + r.vat_rate_bp))::bigint
                       ELSE round(r.rate_primary::numeric * r.vat_rate_bp / 10000)::bigint END
                  - r.rate_init_vat) AS diff
            FROM ranked r
        ),
        calc AS (
          SELECT a.id,
                 a.init_vat + CASE WHEN a.diff <> 0 AND a.rn <= abs(a.diff) THEN sign(a.diff)::bigint ELSE 0::bigint END AS new_vat,
                 a.ht_centimes, a.ttc_centimes
            FROM adj a
        ),
        final AS (
          SELECT c.id,
                 CASE WHEN v_incl THEN c.ttc_centimes - c.new_vat ELSE c.ht_centimes END AS new_ht,
                 c.new_vat,
                 CASE WHEN v_incl THEN c.ttc_centimes ELSE c.ht_centimes + c.new_vat END AS new_ttc
            FROM calc c
        )
        UPDATE public.quote_lines l
           SET ht_centimes = f.new_ht, vat_centimes = f.new_vat, ttc_centimes = f.new_ttc
          FROM final f
         WHERE l.id = f.id
           AND (l.ht_centimes, l.vat_centimes, l.ttc_centimes) IS DISTINCT FROM (f.new_ht, f.new_vat, f.new_ttc);
      END IF;
      UPDATE public.quotes q
         SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
        FROM (SELECT coalesce(sum(l.ht_centimes), 0)::bigint AS ht, coalesce(sum(l.vat_centimes), 0)::bigint AS vat,
                     coalesce(sum(l.ttc_centimes), 0)::bigint AS ttc
                FROM public.quote_lines l WHERE l.company_id = v_company AND l.quote_id = p_id) s
       WHERE q.id = p_id;
    ELSIF p_kind = 'invoice' THEN
      SELECT i.prices_include_vat, i.vat_rounding INTO v_incl, v_rounding
        FROM public.invoices i WHERE i.company_id = v_company AND i.id = p_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_rounding = 'rate' THEN
        WITH src AS (
          SELECT l.id, l.position, l.vat_rate_bp, l.ht_centimes, l.ttc_centimes,
                 CASE WHEN v_incl
                      THEN round(l.ttc_centimes::numeric * l.vat_rate_bp / (10000 + l.vat_rate_bp))::bigint
                      ELSE round(l.ht_centimes::numeric * l.vat_rate_bp / 10000)::bigint END AS init_vat,
                 CASE WHEN v_incl THEN l.ttc_centimes ELSE l.ht_centimes END AS primary_amt
            FROM public.invoice_lines l
           WHERE l.company_id = v_company AND l.invoice_id = p_id
        ),
        ranked AS (
          SELECT s.*,
                 row_number() OVER (PARTITION BY s.vat_rate_bp ORDER BY s.primary_amt DESC, s.position ASC) AS rn,
                 sum(s.primary_amt) OVER (PARTITION BY s.vat_rate_bp) AS rate_primary,
                 sum(s.init_vat) OVER (PARTITION BY s.vat_rate_bp) AS rate_init_vat
            FROM src s
        ),
        adj AS (
          SELECT r.id, r.ht_centimes, r.ttc_centimes, r.init_vat, r.rn,
                 (CASE WHEN v_incl
                       THEN round(r.rate_primary::numeric * r.vat_rate_bp / (10000 + r.vat_rate_bp))::bigint
                       ELSE round(r.rate_primary::numeric * r.vat_rate_bp / 10000)::bigint END
                  - r.rate_init_vat) AS diff
            FROM ranked r
        ),
        calc AS (
          SELECT a.id,
                 a.init_vat + CASE WHEN a.diff <> 0 AND a.rn <= abs(a.diff) THEN sign(a.diff)::bigint ELSE 0::bigint END AS new_vat,
                 a.ht_centimes, a.ttc_centimes
            FROM adj a
        ),
        final AS (
          SELECT c.id,
                 CASE WHEN v_incl THEN c.ttc_centimes - c.new_vat ELSE c.ht_centimes END AS new_ht,
                 c.new_vat,
                 CASE WHEN v_incl THEN c.ttc_centimes ELSE c.ht_centimes + c.new_vat END AS new_ttc
            FROM calc c
        )
        UPDATE public.invoice_lines l
           SET ht_centimes = f.new_ht, vat_centimes = f.new_vat, ttc_centimes = f.new_ttc
          FROM final f
         WHERE l.id = f.id
           AND (l.ht_centimes, l.vat_centimes, l.ttc_centimes) IS DISTINCT FROM (f.new_ht, f.new_vat, f.new_ttc);
      END IF;
      UPDATE public.invoices i
         SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
        FROM (SELECT coalesce(sum(l.ht_centimes), 0)::bigint AS ht, coalesce(sum(l.vat_centimes), 0)::bigint AS vat,
                     coalesce(sum(l.ttc_centimes), 0)::bigint AS ttc
                FROM public.invoice_lines l WHERE l.company_id = v_company AND l.invoice_id = p_id) s
       WHERE i.id = p_id;
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END
  $$;
ALTER FUNCTION app._doc_vat_allocate(text, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._doc_vat_allocate(text, uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 3. Trigger app.tg_line_discount: preserve pre-allocated VAT on 'rate' sales_order_lines
-- ---------------------------------------------------------------------------------------------

-- Restated from 0716:107 (latest). Changed: for a 'rate' sales order (write-once lines allocated
-- before insert by _insert_sales_order), keep the allocated VAT when the line's primary amount
-- matches _line_amounts, ht + vat = ttc, and |vat - a.vat| <= 1.
CREATE OR REPLACE FUNCTION app.tg_line_discount() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_incl boolean;
    v_rounding text;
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
        SELECT * INTO a FROM app._line_amounts(NEW.qty, NEW.unit_price_centimes, NEW.vat_rate_bp, v_incl,
                                               NEW.list_price_centimes, NEW.discount_bp);
        NEW.ht_centimes := a.ht;
        NEW.vat_centimes := a.vat;
        NEW.ttc_centimes := a.ttc;
      ELSE
        SELECT o.prices_include_vat, o.vat_rounding INTO v_incl, v_rounding
          FROM public.sales_orders o WHERE o.company_id = NEW.company_id AND o.id = NEW.sales_order_id;
        SELECT * INTO a FROM app._line_amounts(NEW.qty, NEW.unit_price_centimes, NEW.vat_rate_bp, v_incl,
                                               NEW.list_price_centimes, NEW.discount_bp);
        -- 0735: sales_order_lines is write-once; keep pre-allocated per-rate VAT on 'rate' orders.
        IF NOT (v_rounding = 'rate'
                AND NEW.ht_centimes + NEW.vat_centimes = NEW.ttc_centimes
                AND abs(NEW.vat_centimes - a.vat) <= 1
                AND ((NOT v_incl AND NEW.ht_centimes = a.ht) OR (v_incl AND NEW.ttc_centimes = a.ttc))) THEN
          NEW.ht_centimes := a.ht;
          NEW.vat_centimes := a.vat;
          NEW.ttc_centimes := a.ttc;
        END IF;
      END IF;
    END IF;
    RETURN NEW;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Quotes: create sets 'rate', line writer calls _doc_vat_allocate
-- ---------------------------------------------------------------------------------------------

-- Restated from 0028:547 (only definition). Changed: new quotes get vat_rounding = 'rate'.
CREATE OR REPLACE FUNCTION app._create_quote(p_customer_id uuid, p_lines jsonb, p_project_id uuid, p_valid_until date) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_incl boolean;
    v_id uuid;
  BEGIN
    PERFORM app._check_customer_project(p_customer_id, p_project_id);
    PERFORM app._json_array(p_lines);
    SELECT c.prices_include_vat INTO v_incl FROM public.companies c WHERE c.id = v_company;
    INSERT INTO public.quotes (company_id, customer_id, project_id, valid_until, prices_include_vat, vat_rounding, created_by)
    VALUES (v_company, p_customer_id, p_project_id, p_valid_until, v_incl, 'rate', app.current_user_id()) -- 0735
    RETURNING id INTO v_id;
    PERFORM app._write_quote_lines(v_id, v_incl, p_lines);
    RETURN v_id;
  END
  $$;

-- Restated from 0716:162 (latest). Changed: allocates per-rate VAT (when vat_rounding = 'rate')
-- and sums the stored lines into the header via app._doc_vat_allocate.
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
    -- 0735: allocate per-rate VAT (no-op on 'line' drafts) and update header totals from stored lines.
    PERFORM app._doc_vat_allocate('quote', p_quote_id);
    UPDATE public.quotes q
       SET limit_customer_id = v_customer, limit_prices_include_vat = p_include_vat
     WHERE q.id = p_quote_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Sales orders: inherit quote vat_rounding on conversion, else 'rate'
-- ---------------------------------------------------------------------------------------------

-- Restated from 0716:209 (latest). Changed: inherits vat_rounding from p_quote_id when converted
-- from a quote (else 'rate'); allocates per-rate VAT across v_priced only when vat_rounding = 'rate'.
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
    v_rounding text := 'rate'; -- 0735
    v_priced app.sales_line[] := '{}';
    ln app.sales_line;
    v_list bigint;
    v_discount integer;
    a record;
  BEGIN
    IF coalesce(cardinality(p_lines), 0) = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    -- 0735 (lead decision): an order converted from a quote inherits the quote's vat_rounding.
    IF p_quote_id IS NOT NULL THEN
      SELECT coalesce(q.vat_rounding, 'rate') INTO v_rounding
        FROM public.quotes q WHERE q.company_id = v_company AND q.id = p_quote_id;
      v_rounding := coalesce(v_rounding, 'rate');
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
    -- 0735: allocate per-rate VAT before writing the immutable order and lines (only for 'rate').
    IF v_rounding = 'rate' THEN
      v_priced := app._vat_allocate_sales_lines(p_include_vat, v_priced);
    END IF;
    v_year := extract(year FROM v_date)::integer;
    v_number := app.next_document_number(v_company, 'sales_order', v_year);
    INSERT INTO public.sales_orders (company_id, number, year, customer_id, quote_id, project_id, order_date, prices_include_vat,
                                     vat_rounding, ht_centimes, vat_centimes, ttc_centimes, created_by)
    SELECT v_company, v_number, v_year, p_customer_id, p_quote_id, p_project_id, v_date, p_include_vat,
           v_rounding, sum(u.ht_centimes), sum(u.vat_centimes), sum(u.ttc_centimes), app.current_user_id() -- 0735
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
-- 6. Invoices: create functions set 'rate', line writers call _doc_vat_allocate
-- ---------------------------------------------------------------------------------------------

-- Restated from 0077:146 (latest). Changed: inherits vat_rounding from p_sales_order_id when
-- created from an order, else 'rate'.
CREATE OR REPLACE FUNCTION app.create_invoice(
  p_customer_id uuid,
  p_lines jsonb,
  p_invoice_date date DEFAULT NULL,
  p_due_date date DEFAULT NULL,
  p_sales_order_id uuid DEFAULT NULL,
  p_project_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    o public.sales_orders%ROWTYPE;
    v_project uuid := p_project_id;
    v_incl boolean;
    v_rounding text := 'rate'; -- 0735
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT c.prices_include_vat INTO v_incl FROM public.companies c WHERE c.id = v_company;
    IF p_sales_order_id IS NOT NULL THEN
      SELECT * INTO o FROM public.sales_orders x WHERE x.company_id = v_company AND x.id = p_sales_order_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF o.customer_id <> p_customer_id THEN
        RAISE EXCEPTION 'partner_mismatch';
      END IF;
      IF o.status = 'cancelled' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      v_project := coalesce(v_project, o.project_id);
      v_incl := o.prices_include_vat;
      v_rounding := o.vat_rounding; -- 0735 (lead decision): inherit order's vat_rounding
    END IF;
    PERFORM app._require_open_project(v_project);
    IF p_due_date IS NOT NULL AND p_invoice_date IS NOT NULL AND p_due_date < p_invoice_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    PERFORM app._json_array(p_lines);
    INSERT INTO public.invoices (company_id, kind, customer_id, project_id, sales_order_id, invoice_date, due_date,
                                 prices_include_vat, vat_rounding, created_by)
    VALUES (v_company, 'invoice', p_customer_id, v_project, p_sales_order_id, p_invoice_date, p_due_date, v_incl,
            v_rounding, app.current_user_id()) -- 0735
    RETURNING id INTO v_id;
    PERFORM app._write_invoice_lines(v_id, v_incl, p_sales_order_id, p_lines);
    PERFORM app._invoice_over_order(v_id);
    RETURN v_id;
  END
  $$;

-- Restated from 0717:146 (latest). Changed: allocates per-rate VAT (no-op on 'line' drafts and
-- décompte invoices) and updates header totals from stored lines via app._doc_vat_allocate.
-- Covers create_invoice, update_invoice, update_invoice_draft (0077 / 0543).
CREATE OR REPLACE FUNCTION app._write_invoice_lines(p_invoice_id uuid, p_include_vat boolean, p_order_id uuid, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_lines app.sales_line[];
    u app.sales_line;
    v_ol uuid;
    v_list bigint; -- 0717
    v_discount integer; -- 0717
    a record; -- 0717
  BEGIN
    v_lines := ARRAY(SELECT x FROM app._sales_lines(p_lines, p_include_vat, ARRAY['sales_order_line_id', 'vat_exemption_note']) x);
    DELETE FROM public.invoice_lines WHERE company_id = v_company AND invoice_id = p_invoice_id;
    FOREACH u IN ARRAY v_lines LOOP
      v_ol := app._j_uuid(u.extra, 'sales_order_line_id');
      IF v_ol IS NOT NULL AND (p_order_id IS NULL OR NOT EXISTS (
           SELECT 1 FROM public.sales_order_lines ol
            WHERE ol.company_id = v_company AND ol.id = v_ol AND ol.sales_order_id = p_order_id
              AND ol.item_id IS NOT DISTINCT FROM u.item_id)) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      -- 0717: the order line's discount when the invoice keeps its price and unit; otherwise a plain price.
      v_list := NULL;
      v_discount := NULL;
      IF v_ol IS NOT NULL THEN
        SELECT ol.list_price_centimes, ol.discount_bp INTO v_list, v_discount
          FROM public.sales_order_lines ol
         WHERE ol.company_id = v_company AND ol.id = v_ol AND ol.discount_bp IS NOT NULL
           AND ol.unit_price_centimes = u.unit_price_centimes AND ol.unit_id IS NOT DISTINCT FROM u.unit_id;
        IF v_discount IS NOT NULL THEN
          SELECT * INTO a FROM app._line_amounts(u.qty, u.unit_price_centimes, u.vat_rate_bp, p_include_vat, v_list, v_discount);
          u.ht_centimes := a.ht;
          u.vat_centimes := a.vat;
          u.ttc_centimes := a.ttc;
        END IF;
      END IF;
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        sales_order_line_id, vat_exemption_note, list_price_centimes, discount_bp)
      VALUES (v_company, p_invoice_id, u.position, u.item_id, u.description, u.unit_id, u.qty, u.qty_base,
              u.unit_price_centimes, u.vat_rate_bp, u.ht_centimes, u.vat_centimes, u.ttc_centimes,
              v_ol, app._j_text(u.extra, 'vat_exemption_note'), v_list, v_discount);
    END LOOP;
    -- 0735: allocate per-rate VAT (no-op on 'line' drafts) and update header totals from stored lines.
    PERFORM app._doc_vat_allocate('invoice', p_invoice_id);
  END
  $$;

-- Restated from 0717:27 (latest). Changed: inherits vat_rounding from the source order(s)
-- (mixing 'line' and 'rate' orders raises invalid_event, as for prices_include_vat) and calls
-- app._doc_vat_allocate.
CREATE OR REPLACE FUNCTION app.create_invoice_from_delivery_notes(p_delivery_note_ids uuid[], p_invoice_date date DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_customer uuid;
    v_n integer;
    v_found integer;
    v_modes integer;
    v_incl boolean;
    v_roundings integer; -- 0735
    v_rounding text; -- 0735
    v_orders integer;
    v_order uuid;
    v_projects integer;
    v_project uuid;
    v_delivery date;
    v_id uuid;
    r record;
    a record;
    pos integer := 0;
    v_qty numeric(14,3);
    v_dn_qty numeric(14,3);
    v_dn_base numeric(14,3);
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    v_n := coalesce(cardinality(p_delivery_note_ids), 0);
    IF v_n = 0 OR EXISTS (SELECT 1 FROM unnest(p_delivery_note_ids) x WHERE x IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM 1 FROM public.delivery_notes d
     WHERE d.company_id = v_company AND d.id = ANY (p_delivery_note_ids)
     ORDER BY d.id FOR SHARE;
    SELECT count(*), count(DISTINCT d.customer_id), min(d.customer_id::text)::uuid,
           count(DISTINCT d.sales_order_id), min(d.sales_order_id::text)::uuid,
           count(DISTINCT coalesce(d.project_id::text, '-')), min(d.project_id::text)::uuid, max(d.delivery_date)
      INTO v_found, v_n, v_customer, v_orders, v_order, v_projects, v_project, v_delivery
      FROM public.delivery_notes d
     WHERE d.company_id = v_company AND d.id = ANY (p_delivery_note_ids);
    IF v_found <> (SELECT count(DISTINCT x) FROM unnest(p_delivery_note_ids) x) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF EXISTS (SELECT 1 FROM public.delivery_notes d
                WHERE d.company_id = v_company AND d.id = ANY (p_delivery_note_ids) AND d.status <> 'posted') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'partner_mismatch';
    END IF;
    IF EXISTS (SELECT 1 FROM public.delivery_note_lines l
                WHERE l.company_id = v_company AND l.delivery_note_id = ANY (p_delivery_note_ids) AND l.sales_order_line_id IS NULL) THEN
      RAISE EXCEPTION 'price_required';
    END IF;
    IF EXISTS (SELECT 1 FROM public.delivery_note_lines l
                WHERE l.company_id = v_company AND l.delivery_note_id = ANY (p_delivery_note_ids)
                  AND app._dn_line_invoiced(l.id)) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    SELECT count(DISTINCT o.prices_include_vat), bool_and(o.prices_include_vat),
           count(DISTINCT o.vat_rounding), min(o.vat_rounding)
      INTO v_modes, v_incl, v_roundings, v_rounding
      FROM public.delivery_note_lines l
      JOIN public.sales_order_lines ol ON ol.id = l.sales_order_line_id
      JOIN public.sales_orders o ON o.id = ol.sales_order_id
     WHERE l.company_id = v_company AND l.delivery_note_id = ANY (p_delivery_note_ids);
    IF v_modes <> 1 OR v_roundings <> 1 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._require_open_project(CASE WHEN v_projects = 1 THEN v_project END);

    INSERT INTO public.invoices (company_id, kind, customer_id, project_id, sales_order_id, invoice_date, delivery_date,
                                 prices_include_vat, vat_rounding, created_by)
    VALUES (v_company, 'invoice', v_customer, CASE WHEN v_projects = 1 THEN v_project END,
            CASE WHEN v_orders = 1 THEN v_order END, p_invoice_date, v_delivery, v_incl, v_rounding, app.current_user_id()) -- 0735
    RETURNING id INTO v_id;

    FOR r IN
      SELECT l.id AS dnl, l.item_id, l.unit_id AS dn_unit, l.qty AS dn_qty, l.qty_base AS dn_qty_base,
             ol.id AS ol, ol.description, ol.unit_id, ol.qty AS ol_qty, ol.qty_base AS ol_qty_base,
             ol.unit_price_centimes, ol.vat_rate_bp,
             ol.list_price_centimes, ol.discount_bp, -- 0717
             coalesce(rt.qty, 0) AS ret_qty, coalesce(rt.qty_base, 0) AS ret_base
        FROM public.delivery_note_lines l
        JOIN public.delivery_notes d ON d.id = l.delivery_note_id
        JOIN public.sales_order_lines ol ON ol.id = l.sales_order_line_id
        LEFT JOIN LATERAL (
          SELECT sum(rl.qty) AS qty, sum(rl.qty_base) AS qty_base
            FROM public.delivery_return_lines rl
            JOIN public.delivery_returns dr ON dr.company_id = rl.company_id AND dr.id = rl.delivery_return_id
           WHERE rl.company_id = l.company_id AND rl.delivery_note_line_id = l.id AND dr.status = 'posted') rt ON true
       WHERE l.company_id = v_company AND l.delivery_note_id = ANY (p_delivery_note_ids)
       ORDER BY d.delivery_date, d.number, l.position
    LOOP
      v_dn_qty := r.dn_qty - r.ret_qty;
      v_dn_base := r.dn_qty_base - r.ret_base;
      CONTINUE WHEN v_dn_base <= 0 OR v_dn_qty <= 0;
      pos := pos + 1;
      v_qty := CASE WHEN r.dn_unit = r.unit_id THEN v_dn_qty
                    ELSE round(v_dn_base * r.ol_qty / r.ol_qty_base, 3) END;
      -- 0717: the order line's discount, rounded once on this line's quantity.
      SELECT * INTO a FROM app._line_amounts(v_qty, r.unit_price_centimes, r.vat_rate_bp, v_incl, r.list_price_centimes, r.discount_bp);
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        delivery_note_line_id, sales_order_line_id, list_price_centimes, discount_bp)
      VALUES (v_company, v_id, pos, r.item_id, r.description, r.unit_id, v_qty, v_dn_base,
              r.unit_price_centimes, r.vat_rate_bp, a.ht, a.vat, a.ttc, r.dnl, r.ol, r.list_price_centimes, r.discount_bp);
    END LOOP;
    IF pos = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    -- 0735: allocate per-rate VAT and update header totals from stored lines.
    PERFORM app._doc_vat_allocate('invoice', v_id);
    PERFORM app._invoice_over_order(v_id);
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. UBL source reader: expose vatRounding for the BR-CO-17 guard / legacy warning
-- ---------------------------------------------------------------------------------------------

-- Restated from 0718:17 (latest). Changed: adds 'vatRounding' and 'pricesIncludeVat'.
CREATE OR REPLACE FUNCTION app.invoice_ubl_source(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  PERFORM app.require_permission('sales.view');
  RETURN (
    SELECT jsonb_build_object(
      'kind',i.kind,'status',i.status,'number',i.number,'year',i.year,'displayNumber',i.display_number,
      'invoiceDate',i.invoice_date,'dueDate',i.due_date,'deliveryDate',i.delivery_date,'currency',i.currency,
      'paymentTermsText',i.payment_terms_text,'sellerLegal',i.seller_legal,'buyerLegal',i.buyer_legal,
      'htCentimes',i.ht_centimes,'vatCentimes',i.vat_centimes,'ttcCentimes',i.ttc_centimes,
      'vatRounding',i.vat_rounding,'pricesIncludeVat',i.prices_include_vat, -- 0735
      'correctsInvoiceId',i.corrects_invoice_id,'correctedInvoiceDisplayNumber',original.display_number,'correctedInvoiceDate',original.invoice_date,
      'lines',coalesce((SELECT jsonb_agg(jsonb_build_object(
        'lineId',l.id,'position',l.position,'description',l.description,'qty',l.qty::text,'unitUblCode',u.ubl_code,
        'unitPriceCentimes',l.unit_price_centimes,'vatRateBp',l.vat_rate_bp,'htCentimes',l.ht_centimes,'vatCentimes',l.vat_centimes,
        'ttcCentimes',l.ttc_centimes,'vatOutOfScope',l.vat_out_of_scope,'vatExemptionCode','CGI-' || (to_jsonb(l)->>'vat_exemption_article'),
        'vatExemptionNote',CASE WHEN l.vat_rate_bp=0 THEN coalesce(to_jsonb(l)->>'vat_exemption_reference',l.vat_exemption_note) END,
        -- 0718: the line allowance of a discounted HT line, the HT unit price of a TTC document's line
        'lineDiscount',CASE WHEN NOT i.prices_include_vat AND coalesce(l.discount_bp,0)>0 AND l.list_price_centimes>0
                             AND round(l.qty*l.list_price_centimes)::bigint-l.ht_centimes>0
                            THEN jsonb_build_object('grossUnitPriceCentimes',l.list_price_centimes,
                                                    'amountCentimes',round(l.qty*l.list_price_centimes)::bigint-l.ht_centimes) END,
        'netUnitPriceHt',CASE WHEN i.prices_include_vat THEN round(l.ht_centimes::numeric/100/l.qty,4)::text END) ORDER BY l.position)
        FROM public.invoice_lines l LEFT JOIN public.units u ON u.company_id=l.company_id AND u.id=l.unit_id
        WHERE l.company_id=i.company_id AND l.invoice_id=i.id),'[]'),
      'vatTotals',coalesce((SELECT jsonb_agg(jsonb_build_object('vatRateBp',t.vat_rate_bp,'htCentimes',t.ht_centimes,'vatCentimes',t.vat_centimes) ORDER BY t.vat_rate_bp)
        FROM public.invoice_vat_totals t WHERE t.invoice_id=i.id),'[]'),
      'hasUnmappedHoldback',app.ubl_has_holdback(i.id),'rasWithholdings',app.ubl_ras_certificates(i.id))
    FROM public.invoices i LEFT JOIN public.invoices original ON original.company_id=i.company_id AND original.id=i.corrects_invoice_id
    WHERE i.company_id=app.current_company_id() AND i.id=p_id
  );
END $$;
