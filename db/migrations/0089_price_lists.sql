-- 0089: price lists, quantity prices, customer exceptions, line discount (plan
-- 2026-11-18-plan-wholesale.md §2 G-2 / G-3 / G-4, §4 "0089_price_lists", slice G2; Odoo reference
-- replica/odoo-catalogue/ventes.md V-40..V-49, inventaire.md I-99 / I-100).
-- REVIEW STOP (money: a line's net price and the discount limit decide the totals).
--
-- 1. Permission pricelists.manage (requires sale_prices.view; not shop-safe): write price lists, their
--    rules, customer prices, a customer's list, the discount limits. Templates admin + ventes. Existing
--    companies: owners only until the CEO ticks it (rule of 0012). Reads need sale_prices.view (never
--    the shop phone). Template: admin only (Verdict G1/G2 F2), not ventes.
-- 2. Tables (company wall by composite foreign keys, RLS read = own company + sale_prices.view, no
--    direct write, audited):
--      price_lists           name, active, is_default (one per company, active), prices_include_vat
--                            COPIED from the company at creation (as 0061), valid_from / valid_to.
--      price_list_rules      list, item (null = every item), unit (null = the base unit; only with an
--                            item), min_qty (in the rule's unit; base unit when no unit), EITHER
--                            fixed_price_centimes (per the rule's unit, else per base unit) OR
--                            discount_bp (off the item's sale price, 0061), valid_from / valid_to,
--                            position. Never deleted (a line may name it): "delete" sets deleted_at.
--                            One live rule per list + item + unit + min_qty + period (duplicate_rule).
--      customer_item_prices  the customer's own price for an item (unit null = base unit), with VAT or
--                            not as the company at write, valid_to null. Beats every list.
--      customers.price_list_id  the customer's list (null = the company's default list).
--      discount_limits       the highest extra discount (bp) a ROLE or ONE PERSON may give under the
--                            proposed price. Person row > role row > 0. The owner role has no limit.
-- 3. ONE price function, app._price_resolve (internal) — used by prices.for_line (app.price_for), by the
--    discount limit check of every quote / order line writer, and by the list preview:
--      a. customer exception (unit of the line first, then base unit x factor; valid_to not passed)
--      b. the customer's list (active, valid on the date) else the company's default list (same):
--         first live rule whose item is the line's item or null, unit is the line's unit or null,
--         valid on the date, min_qty reached; order: item rule > every-item rule, unit rule > no
--         unit, highest min_qty, position. No formula chain.
--         fixed  -> price = fixed (x factor when the rule has no unit), list price = price, no discount
--         discount -> list price = item sale price x factor, price = round(list x (10000 - d) / 10000),
--                     discount_bp = d (Odoo V-47: Prix unitaire 100, Rem.% 10). Only for an item with a
--                     sale price.
--      c. the item's sale price x factor (0061)
--      d. nothing: price null (the server never fills a price; price_required stays).
--    Every amount is answered in the asked mode (the company's current mode for prices.for_line, the
--    document's own mode for the line check): a stored price in the other mode is converted with the
--    item's sale VAT rate exactly as app.item_sale_price_now does; a rule or exception that would need
--    a conversion for an item without a sale price (no rate) is skipped. Factor = the line unit's
--    conversion (G-4: a carton price is the base price x 12 unless a rule names the carton);
--    multiply, round to the centime, then convert.
-- 4. Lines: quote_lines and sales_order_lines gain list_price_centimes, discount_bp (0..10000),
--    price_rule_id (display and history; unit_price_centimes stays the ONLY number the money functions
--    read, G-2). BEFORE INSERT OR UPDATE trigger: discount without a list price -> invalid_event; with a
--    list price the net must be round(list x (10000 - coalesce(discount, 0)) / 10000) else invalid_event;
--    an order line made from a quote line copies the three from it. app._write_quote_lines,
--    app._insert_sales_order and app.create_sales_order are restated. The SERVER fills the three
--    (security review): list price and rule = the proposal's; discount = the client's discount_bp when
--    round(list x (10000 - d) / 10000) gives the net sent, else the proposal's when the net is the
--    proposed price, else the three stay null (a typed price). A client list price or rule id is
--    accepted and ignored. No invoice function is restated.
-- 5. Discount limit (Ali 2026-11-18 decision 5: per role, per person, default 0 % until set). A line with
--    an item whose net is under the proposed price (3) by more than the writer's limit ->
--    discount_over_limit, nothing written. Checked on EVERY sales line writer (security review, Verdict
--    G1/G2 F1 / F4):
--      quote lines   in app._write_quote_lines (create / update / from an estimate), a line identical to
--                    a stored line of the same quote (item, unit, qty, net) is not judged again;
--      order lines   BEFORE INSERT trigger (direct orders; a line from a quote line was judged on it);
--      invoice lines BEFORE INSERT / UPDATE trigger, kind 'invoice' only (never a credit note); a line
--                    at or above the net of the order line it names (directly or through its delivery
--                    note line) in the same unit was judged on the order and is not re-judged (invoices
--                    from delivery notes copy that price).
--    No proposal (no sale price, no rule) = no check. A free-text line (no item) is never checked: there
--    is no proposal to compare with (intended). No signed-in member (admin login, migrations, imports) =
--    no check. The owner has no limit. Set with app.set_discount_limit (pricelists.manage; never the
--    owner role or an owner, never your own role or yourself unless you are the owner).

-- ---------------------------------------------------------------------------------------------
-- 1. Permission
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES ('pricelists.manage', '{sale_prices.view}', false);

-- Verdict G1/G2 F2: admin template only (who writes prices also writes the proposal the limit uses).
INSERT INTO public.template_role_permissions (template_key, permission_code) VALUES
  ('admin', 'pricelists.manage');

-- ---------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.price_lists (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES public.companies (id),
  name               text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 80),
  active             boolean NOT NULL DEFAULT true,
  is_default         boolean NOT NULL DEFAULT false,
  prices_include_vat boolean NOT NULL,
  valid_from         date,
  valid_to           date,
  created_by         uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  CHECK (NOT is_default OR active),
  CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_from <= valid_to),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE UNIQUE INDEX price_lists_one_default ON public.price_lists (company_id) WHERE is_default;

CREATE TABLE public.price_list_rules (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           uuid NOT NULL REFERENCES public.companies (id),
  price_list_id        uuid NOT NULL,
  item_id              uuid,
  unit_id              uuid,
  min_qty              numeric(14,3) NOT NULL DEFAULT 0 CHECK (min_qty >= 0),
  fixed_price_centimes bigint CHECK (fixed_price_centimes BETWEEN 0 AND 1000000000000),
  discount_bp          integer CHECK (discount_bp BETWEEN 0 AND 10000),
  valid_from           date,
  valid_to             date,
  position             integer NOT NULL DEFAULT 1 CHECK (position >= 1),
  created_by           uuid NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  deleted_by           uuid,
  deleted_at           timestamptz,
  UNIQUE (company_id, id),
  CHECK ((fixed_price_centimes IS NULL) <> (discount_bp IS NULL)),
  CHECK (unit_id IS NULL OR item_id IS NOT NULL),
  -- Verdict F3: "every item = 5 DH" is never a rule (a discount on every item is)
  CHECK (fixed_price_centimes IS NULL OR item_id IS NOT NULL),
  CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_from <= valid_to),
  CHECK ((deleted_at IS NULL) = (deleted_by IS NULL)),
  FOREIGN KEY (company_id, price_list_id) REFERENCES public.price_lists (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, unit_id) REFERENCES public.units (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, deleted_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX price_list_rules_list_idx ON public.price_list_rules (company_id, price_list_id) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX price_list_rules_one ON public.price_list_rules (
  price_list_id,
  coalesce(item_id, '00000000-0000-0000-0000-000000000000'::uuid),
  coalesce(unit_id, '00000000-0000-0000-0000-000000000000'::uuid),
  min_qty,
  coalesce(valid_from, '-infinity'::date),
  coalesce(valid_to, 'infinity'::date)
) WHERE deleted_at IS NULL;

CREATE TABLE public.customer_item_prices (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES public.companies (id),
  customer_id        uuid NOT NULL,
  item_id            uuid NOT NULL,
  unit_id            uuid,
  price_centimes     bigint NOT NULL CHECK (price_centimes BETWEEN 0 AND 1000000000000),
  price_includes_vat boolean NOT NULL,
  valid_to           date,
  updated_by         uuid NOT NULL,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, unit_id) REFERENCES public.units (company_id, id),
  FOREIGN KEY (company_id, updated_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE UNIQUE INDEX customer_item_prices_one ON public.customer_item_prices (
  customer_id, item_id, coalesce(unit_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX customer_item_prices_company_idx ON public.customer_item_prices (company_id, customer_id);

ALTER TABLE public.customers ADD COLUMN price_list_id uuid;
ALTER TABLE public.customers ADD CONSTRAINT customers_price_list_fk
  FOREIGN KEY (company_id, price_list_id) REFERENCES public.price_lists (company_id, id);

CREATE TABLE public.discount_limits (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  role_id         uuid,
  user_id         uuid,
  max_discount_bp integer NOT NULL CHECK (max_discount_bp BETWEEN 0 AND 10000),
  updated_by      uuid NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((role_id IS NULL) <> (user_id IS NULL)),
  FOREIGN KEY (company_id, role_id) REFERENCES public.company_roles (company_id, id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, updated_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE UNIQUE INDEX discount_limits_role_uq ON public.discount_limits (company_id, role_id) WHERE role_id IS NOT NULL;
CREATE UNIQUE INDEX discount_limits_user_uq ON public.discount_limits (company_id, user_id) WHERE user_id IS NOT NULL;

DO $$
DECLARE
  tb text;
BEGIN
  FOREACH tb IN ARRAY ARRAY['price_lists', 'price_list_rules', 'customer_item_prices', 'discount_limits'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_owner', tb);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tb);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', tb);
    EXECUTE format('GRANT SELECT ON public.%I TO app_user', tb);
    EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.audit_row()', tb);
  END LOOP;
END $$;

CREATE POLICY price_lists_select ON public.price_lists FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('sale_prices.view')));
CREATE POLICY price_list_rules_select ON public.price_list_rules FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('sale_prices.view')));
CREATE POLICY customer_item_prices_select ON public.customer_item_prices FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('sale_prices.view')));
-- The limits are read by who sets them; everyone reads their own through app.my_max_discount_bp().
CREATE POLICY discount_limits_select ON public.discount_limits FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('pricelists.manage')));

-- ---------------------------------------------------------------------------------------------
-- 3. Lines: three display columns, the net rule
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.quote_lines
  ADD COLUMN list_price_centimes bigint CONSTRAINT quote_lines_list_price_check CHECK (list_price_centimes BETWEEN 0 AND 1000000000000),
  ADD COLUMN discount_bp integer CONSTRAINT quote_lines_discount_bp_check CHECK (discount_bp BETWEEN 0 AND 10000),
  ADD COLUMN price_rule_id uuid,
  ADD CONSTRAINT quote_lines_price_rule_fk FOREIGN KEY (company_id, price_rule_id) REFERENCES public.price_list_rules (company_id, id);
ALTER TABLE public.sales_order_lines
  ADD COLUMN list_price_centimes bigint CONSTRAINT sales_order_lines_list_price_check CHECK (list_price_centimes BETWEEN 0 AND 1000000000000),
  ADD COLUMN discount_bp integer CONSTRAINT sales_order_lines_discount_bp_check CHECK (discount_bp BETWEEN 0 AND 10000),
  ADD COLUMN price_rule_id uuid,
  ADD CONSTRAINT sales_order_lines_price_rule_fk FOREIGN KEY (company_id, price_rule_id) REFERENCES public.price_list_rules (company_id, id);

-- The net of a list price after a discount: one formula (the line trigger, the price function).
CREATE FUNCTION app._discounted(p_list_centimes bigint, p_discount_bp integer) RETURNS bigint
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT round(p_list_centimes::numeric * (10000 - coalesce(p_discount_bp, 0)) / 10000)::bigint
  $$;
ALTER FUNCTION app._discounted(bigint, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._discounted(bigint, integer) FROM PUBLIC;

CREATE FUNCTION app.tg_line_discount() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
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
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_line_discount() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_line_discount() FROM PUBLIC;

-- An order line made from a quote line takes the quote line's three (fires before line_discount:
-- triggers of one event run in name order).
CREATE FUNCTION app.tg_order_line_from_quote() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NEW.quote_line_id IS NOT NULL THEN
      SELECT l.list_price_centimes, l.discount_bp, l.price_rule_id
        INTO NEW.list_price_centimes, NEW.discount_bp, NEW.price_rule_id
        FROM public.quote_lines l WHERE l.company_id = NEW.company_id AND l.id = NEW.quote_line_id;
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_order_line_from_quote() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_order_line_from_quote() FROM PUBLIC;

CREATE TRIGGER line_copy_quote BEFORE INSERT ON public.sales_order_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_order_line_from_quote();
CREATE TRIGGER line_discount BEFORE INSERT OR UPDATE OF unit_price_centimes, list_price_centimes, discount_bp ON public.quote_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_line_discount();
CREATE TRIGGER line_discount BEFORE INSERT OR UPDATE OF unit_price_centimes, list_price_centimes, discount_bp ON public.sales_order_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_line_discount();

-- ---------------------------------------------------------------------------------------------
-- 4. The price function
-- ---------------------------------------------------------------------------------------------

-- A price stored with VAT or not, in the other mode (same formulas as app.item_sale_price_now). Null
-- when a conversion is needed and the rate is unknown.
CREATE FUNCTION app._price_in_mode(p_price bigint, p_rate_bp integer, p_from_incl boolean, p_to_incl boolean) RETURNS bigint
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE
             WHEN p_price IS NULL THEN NULL
             WHEN p_from_incl = p_to_incl THEN p_price
             WHEN p_rate_bp IS NULL THEN NULL
             WHEN p_from_incl THEN p_price - round(p_price::numeric * p_rate_bp / (10000 + p_rate_bp))::bigint
             ELSE p_price + round(p_price::numeric * p_rate_bp / 10000)::bigint
           END
  $$;
ALTER FUNCTION app._price_in_mode(bigint, integer, boolean, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._price_in_mode(bigint, integer, boolean, boolean) FROM PUBLIC;

CREATE TYPE app.price_answer AS (
  price_centimes      bigint,   -- the proposed net unit price of the line's unit; null = no proposal
  list_price_centimes bigint,   -- before the rule's discount (= price when there is none)
  discount_bp         integer,  -- the rule's discount, else null
  source              text,     -- 'customer' | 'rule' | 'item' | null
  rule_id             uuid,     -- the price_list_rules row used
  price_list_id       uuid,     -- the list that was looked at (customer's or default), else null
  customer_price_id   uuid,     -- the customer_item_prices row used
  vat_rate_bp         integer,  -- the item's sale VAT rate (0061), else null
  vat_mode_skipped    boolean   -- a customer price or fixed rule matched but was stored in the other VAT
                                -- mode and the item has no sale VAT rate to convert it: skipped, flagged
);
ALTER TYPE app.price_answer OWNER TO app_owner;

-- Internal (no permission check; callers check theirs). p_customer null = no customer exception and
-- no customer list. p_list not null = that list only (preview), used whatever its dates or state.
CREATE FUNCTION app._price_resolve(p_customer uuid, p_list uuid, p_item uuid, p_unit uuid, p_qty numeric, p_on date, p_incl boolean)
  RETURNS app.price_answer
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_base_unit uuid;
    v_unit uuid;
    v_factor numeric;
    v_qty_base numeric;
    sp public.item_sale_prices%ROWTYPE;
    v_list uuid;
    v_list_incl boolean;
    c public.customer_item_prices%ROWTYPE;
    r public.price_list_rules%ROWTYPE;
    a app.price_answer;
  BEGIN
    SELECT i.base_unit_id INTO v_base_unit FROM public.items i WHERE i.company_id = v_company AND i.id = p_item;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_unit := coalesce(p_unit, v_base_unit);
    IF v_unit = v_base_unit THEN
      v_factor := 1;
    ELSE
      SELECT cv.factor_to_base INTO v_factor FROM public.item_unit_conversions cv
       WHERE cv.company_id = v_company AND cv.item_id = p_item AND cv.unit_id = v_unit;
      IF v_factor IS NULL THEN
        RAISE EXCEPTION 'no_conversion';
      END IF;
    END IF;
    IF p_qty IS NULL OR p_qty <= 0 OR p_qty >= 100000000000 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    v_qty_base := round(p_qty * v_factor, 3);
    p_on := coalesce(p_on, app.today());

    SELECT * INTO sp FROM public.item_sale_prices s WHERE s.company_id = v_company AND s.item_id = p_item;
    a.vat_rate_bp := sp.vat_rate_bp;
    a.vat_mode_skipped := false;

    -- a. The customer's own price.
    IF p_customer IS NOT NULL AND sp.vat_rate_bp IS NULL THEN
      a.vat_mode_skipped := EXISTS (
        SELECT 1 FROM public.customer_item_prices x
         WHERE x.company_id = v_company AND x.customer_id = p_customer AND x.item_id = p_item
           AND (x.unit_id = v_unit OR x.unit_id IS NULL) AND (x.valid_to IS NULL OR x.valid_to >= p_on)
           AND x.price_includes_vat <> p_incl);
    END IF;
    IF p_customer IS NOT NULL THEN
      SELECT x.* INTO c FROM public.customer_item_prices x
       WHERE x.company_id = v_company AND x.customer_id = p_customer AND x.item_id = p_item
         AND (x.unit_id = v_unit OR x.unit_id IS NULL)
         AND (x.valid_to IS NULL OR x.valid_to >= p_on)
         AND (x.price_includes_vat = p_incl OR sp.vat_rate_bp IS NOT NULL)
       ORDER BY (x.unit_id IS NOT NULL) DESC
       LIMIT 1;
      IF FOUND THEN
        a.price_centimes := app._price_in_mode(
          round(c.price_centimes * CASE WHEN c.unit_id IS NULL THEN v_factor ELSE 1 END)::bigint,
          sp.vat_rate_bp, c.price_includes_vat, p_incl);
        a.list_price_centimes := a.price_centimes;
        a.source := 'customer';
        a.customer_price_id := c.id;
        RETURN a;
      END IF;
    END IF;

    -- b. The list.
    IF p_list IS NOT NULL THEN
      SELECT l.id, l.prices_include_vat INTO v_list, v_list_incl FROM public.price_lists l
       WHERE l.company_id = v_company AND l.id = p_list;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    ELSE
      IF p_customer IS NOT NULL THEN
        SELECT l.id, l.prices_include_vat INTO v_list, v_list_incl
          FROM public.customers cu
          JOIN public.price_lists l ON l.company_id = cu.company_id AND l.id = cu.price_list_id
         WHERE cu.company_id = v_company AND cu.id = p_customer AND l.active
           AND (l.valid_from IS NULL OR l.valid_from <= p_on) AND (l.valid_to IS NULL OR l.valid_to >= p_on);
      END IF;
      IF v_list IS NULL THEN
        SELECT l.id, l.prices_include_vat INTO v_list, v_list_incl FROM public.price_lists l
         WHERE l.company_id = v_company AND l.is_default AND l.active
           AND (l.valid_from IS NULL OR l.valid_from <= p_on) AND (l.valid_to IS NULL OR l.valid_to >= p_on);
      END IF;
    END IF;
    a.price_list_id := v_list;

    IF v_list IS NOT NULL AND sp.vat_rate_bp IS NULL AND v_list_incl <> p_incl THEN
      a.vat_mode_skipped := a.vat_mode_skipped OR EXISTS (
        SELECT 1 FROM public.price_list_rules x
         WHERE x.company_id = v_company AND x.price_list_id = v_list AND x.deleted_at IS NULL
           AND x.fixed_price_centimes IS NOT NULL
           AND (x.item_id = p_item OR x.item_id IS NULL) AND (x.unit_id = v_unit OR x.unit_id IS NULL)
           AND (x.valid_from IS NULL OR x.valid_from <= p_on) AND (x.valid_to IS NULL OR x.valid_to >= p_on)
           AND x.min_qty <= CASE WHEN x.unit_id IS NULL THEN v_qty_base ELSE p_qty END);
    END IF;
    IF v_list IS NOT NULL THEN
      SELECT x.* INTO r FROM public.price_list_rules x
       WHERE x.company_id = v_company AND x.price_list_id = v_list AND x.deleted_at IS NULL
         AND (x.item_id = p_item OR x.item_id IS NULL)
         AND (x.unit_id = v_unit OR x.unit_id IS NULL)
         AND (x.valid_from IS NULL OR x.valid_from <= p_on) AND (x.valid_to IS NULL OR x.valid_to >= p_on)
         AND x.min_qty <= CASE WHEN x.unit_id IS NULL THEN v_qty_base ELSE p_qty END
         AND (x.discount_bp IS NULL OR sp.price_centimes IS NOT NULL)
         AND (x.fixed_price_centimes IS NULL OR v_list_incl = p_incl OR sp.vat_rate_bp IS NOT NULL)
       ORDER BY (x.item_id IS NOT NULL) DESC, (x.unit_id IS NOT NULL) DESC, x.min_qty DESC, x.position, x.id
       LIMIT 1;
      IF FOUND THEN
        a.source := 'rule';
        a.rule_id := r.id;
        IF r.fixed_price_centimes IS NOT NULL THEN
          a.price_centimes := app._price_in_mode(
            round(r.fixed_price_centimes * CASE WHEN r.unit_id IS NULL THEN v_factor ELSE 1 END)::bigint,
            sp.vat_rate_bp, v_list_incl, p_incl);
          a.list_price_centimes := a.price_centimes;
        ELSE
          a.list_price_centimes := app._price_in_mode(round(sp.price_centimes * v_factor)::bigint,
                                                      sp.vat_rate_bp, sp.price_includes_vat, p_incl);
          a.discount_bp := r.discount_bp;
          a.price_centimes := app._discounted(a.list_price_centimes, r.discount_bp);
        END IF;
        RETURN a;
      END IF;
    END IF;

    -- c. The item's sale price.
    IF sp.price_centimes IS NOT NULL THEN
      a.price_centimes := app._price_in_mode(round(sp.price_centimes * v_factor)::bigint,
                                             sp.vat_rate_bp, sp.price_includes_vat, p_incl);
      a.list_price_centimes := a.price_centimes;
      a.source := 'item';
    END IF;
    RETURN a;
  END
  $$;
ALTER FUNCTION app._price_resolve(uuid, uuid, uuid, uuid, numeric, date, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._price_resolve(uuid, uuid, uuid, uuid, numeric, date, boolean) FROM PUBLIC;

-- sale_prices.view. The proposed price of one line, in the company's CURRENT mode. Unknown or other
-- company's customer / item -> not_found; a unit the item has no conversion for -> no_conversion.
CREATE FUNCTION app.price_for(p_customer uuid, p_item uuid, p_unit uuid, p_qty numeric, p_on date DEFAULT NULL)
  RETURNS app.price_answer
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('sale_prices.view');
    IF p_customer IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.customers c WHERE c.company_id = app.current_company_id() AND c.id = p_customer) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN app._price_resolve(p_customer, NULL, p_item, p_unit, p_qty, p_on, app.company_prices_include_vat());
  END
  $$;
ALTER FUNCTION app.price_for(uuid, uuid, uuid, numeric, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.price_for(uuid, uuid, uuid, numeric, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.price_for(uuid, uuid, uuid, numeric, date) TO app_user;

-- sale_prices.view. Every live rule of a list with the price it gives its own item today, in the
-- company's current mode (null for a rule on every item, or a discount on an item without a sale price).
CREATE FUNCTION app.price_list_preview(p_list uuid)
  RETURNS TABLE (rule_id uuid, item_id uuid, unit_id uuid, min_qty numeric, fixed_price_centimes bigint, discount_bp integer,
                 valid_from date, valid_to date, item_price_centimes bigint, price_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_incl boolean;
    v_list_incl boolean;
  BEGIN
    PERFORM app.require_permission('sale_prices.view');
    v_company := app.current_company_id();
    SELECT l.prices_include_vat INTO v_list_incl FROM public.price_lists l WHERE l.company_id = v_company AND l.id = p_list;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_incl := app.company_prices_include_vat();
    RETURN QUERY
      SELECT x.id, x.item_id, x.unit_id, x.min_qty, x.fixed_price_centimes, x.discount_bp, x.valid_from, x.valid_to,
             app._price_in_mode(round(sp.price_centimes * f.factor)::bigint, sp.vat_rate_bp, sp.price_includes_vat, v_incl),
             CASE
               WHEN x.item_id IS NULL THEN NULL
               WHEN x.fixed_price_centimes IS NOT NULL
                 THEN app._price_in_mode(x.fixed_price_centimes, sp.vat_rate_bp, v_list_incl, v_incl)
               ELSE app._discounted(app._price_in_mode(round(sp.price_centimes * f.factor)::bigint, sp.vat_rate_bp,
                                                       sp.price_includes_vat, v_incl), x.discount_bp)
             END
        FROM public.price_list_rules x
        LEFT JOIN public.item_sale_prices sp ON sp.company_id = x.company_id AND sp.item_id = x.item_id
        LEFT JOIN LATERAL (
          SELECT coalesce((SELECT cv.factor_to_base FROM public.item_unit_conversions cv
                            WHERE cv.company_id = x.company_id AND cv.item_id = x.item_id AND cv.unit_id = x.unit_id), 1) AS factor
        ) f ON true
       WHERE x.company_id = v_company AND x.price_list_id = p_list AND x.deleted_at IS NULL
       ORDER BY (x.item_id IS NOT NULL) DESC, x.item_id, x.unit_id NULLS FIRST, x.min_qty, x.position, x.id;
  END
  $$;
ALTER FUNCTION app.price_list_preview(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.price_list_preview(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.price_list_preview(uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 5. Discount limits
-- ---------------------------------------------------------------------------------------------

-- Any member. The caller's limit in bp: owner 10000; else the person row, else the role row, else 0.
CREATE FUNCTION app.my_max_discount_bp() RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN app.is_owner() THEN 10000
                ELSE coalesce(
                  (SELECT d.max_discount_bp FROM public.discount_limits d
                    WHERE d.company_id = app.current_company_id() AND d.user_id = app.current_user_id()),
                  (SELECT d.max_discount_bp FROM public.discount_limits d
                     JOIN public.memberships m ON m.company_id = d.company_id AND m.role_id = d.role_id
                    WHERE d.company_id = app.current_company_id() AND m.user_id = app.current_user_id()),
                  0)
           END
  $$;
ALTER FUNCTION app.my_max_discount_bp() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.my_max_discount_bp() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_max_discount_bp() TO app_user;

-- pricelists.manage. Exactly one of role / user. p_bp null removes the row (back to the role's limit,
-- or 0). The owner role or an owner -> owner_role_locked; your own role or yourself (not the owner) ->
-- forbidden_role; unknown role / person -> not_found; bp outside 0..10000 -> invalid_amount.
CREATE FUNCTION app.set_discount_limit(p_role_id uuid, p_user_id uuid, p_bp integer) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_owner_role boolean;
    v_role uuid;
  BEGIN
    PERFORM app.require_permission('pricelists.manage');
    v_company := app.current_company_id();
    IF (p_role_id IS NULL) = (p_user_id IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_bp IS NOT NULL AND (p_bp < 0 OR p_bp > 10000) THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_role_id IS NOT NULL THEN
      SELECT r.is_owner, r.id INTO v_owner_role, v_role FROM public.company_roles r
       WHERE r.company_id = v_company AND r.id = p_role_id FOR UPDATE;
    ELSE
      SELECT r.is_owner, r.id INTO v_owner_role, v_role FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
       WHERE m.company_id = v_company AND m.user_id = p_user_id FOR UPDATE OF m;
    END IF;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_owner_role THEN
      RAISE EXCEPTION 'owner_role_locked';
    END IF;
    IF NOT app.is_owner() AND (
         p_user_id = app.current_user_id()
         OR (p_role_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.memberships m
                                               WHERE m.company_id = v_company AND m.user_id = app.current_user_id() AND m.role_id = p_role_id))) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;

    IF p_bp IS NULL THEN
      DELETE FROM public.discount_limits d
       WHERE d.company_id = v_company AND (d.role_id = p_role_id OR d.user_id = p_user_id);
      RETURN;
    END IF;
    UPDATE public.discount_limits d SET max_discount_bp = p_bp, updated_by = app.current_user_id(), updated_at = now()
     WHERE d.company_id = v_company AND (d.role_id = p_role_id OR d.user_id = p_user_id)
       AND d.max_discount_bp <> p_bp;
    IF NOT EXISTS (SELECT 1 FROM public.discount_limits d WHERE d.company_id = v_company AND (d.role_id = p_role_id OR d.user_id = p_user_id)) THEN
      INSERT INTO public.discount_limits (company_id, role_id, user_id, max_discount_bp, updated_by)
      VALUES (v_company, p_role_id, p_user_id, p_bp, app.current_user_id());
    END IF;
  END
  $$;
ALTER FUNCTION app.set_discount_limit(uuid, uuid, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_discount_limit(uuid, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_discount_limit(uuid, uuid, integer) TO app_user;

-- Internal: refuse one line with an item whose net is under the proposed price by more than the
-- writer's limit (discount_over_limit). p_incl = the document's mode. No member signed in = no check.
CREATE FUNCTION app._check_line_limit(p_customer uuid, p_incl boolean, p_item uuid, p_unit uuid, p_qty numeric, p_net bigint)
  RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_limit integer;
    v_price bigint;
  BEGIN
    IF p_item IS NULL OR app.current_user_id() IS NULL THEN
      RETURN;
    END IF;
    v_limit := app.my_max_discount_bp();
    IF v_limit >= 10000 THEN
      RETURN;
    END IF;
    v_price := (app._price_resolve(p_customer, NULL, p_item, p_unit, p_qty, app.today(), p_incl)).price_centimes;
    IF v_price IS NOT NULL AND p_net::numeric * 10000 < v_price::numeric * (10000 - v_limit) THEN
      RAISE EXCEPTION 'discount_over_limit';
    END IF;
  END
  $$;
ALTER FUNCTION app._check_line_limit(uuid, boolean, uuid, uuid, numeric, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._check_line_limit(uuid, boolean, uuid, uuid, numeric, bigint) FROM PUBLIC;

-- Internal: the three display fields of a quote / order line, from the price function (see 4 above).
-- p_discount = the client's discount_bp (a hint only; outside 0..10000 -> invalid_event).
CREATE FUNCTION app._line_price_fields(p_customer uuid, p_incl boolean, p_item uuid, p_unit uuid, p_qty numeric, p_net bigint,
                                       p_discount integer,
                                       OUT list_price_centimes bigint, OUT discount_bp integer, OUT price_rule_id uuid)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    a app.price_answer;
  BEGIN
    IF p_discount IS NOT NULL AND (p_discount < 0 OR p_discount > 10000) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_item IS NULL THEN
      RETURN;
    END IF;
    a := app._price_resolve(p_customer, NULL, p_item, p_unit, p_qty, app.today(), p_incl);
    IF a.list_price_centimes IS NULL THEN
      RETURN;
    END IF;
    IF p_discount IS NOT NULL AND app._discounted(a.list_price_centimes, p_discount) = p_net THEN
      list_price_centimes := a.list_price_centimes;
      discount_bp := p_discount;
      price_rule_id := a.rule_id;
    ELSIF p_net = a.price_centimes THEN
      list_price_centimes := a.list_price_centimes;
      discount_bp := a.discount_bp;
      price_rule_id := a.rule_id;
    END IF;
  END
  $$;
ALTER FUNCTION app._line_price_fields(uuid, boolean, uuid, uuid, numeric, bigint, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._line_price_fields(uuid, boolean, uuid, uuid, numeric, bigint, integer) FROM PUBLIC;

-- The limit on order and invoice lines (triggers run inside the writer's own transaction). Quote lines:
-- app._write_quote_lines, their only writer, checks them (it must skip unchanged lines, Verdict F4).
CREATE FUNCTION app.tg_order_line_limit() RETURNS trigger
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
    PERFORM app._check_line_limit(v_customer, v_incl, NEW.item_id, NEW.unit_id, NEW.qty, NEW.unit_price_centimes);
    RETURN NEW;
  END
  $$;
CREATE FUNCTION app.tg_invoice_line_limit() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_kind app.receivable_kind;
    v_customer uuid;
    v_incl boolean;
    v_order_price bigint;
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
    SELECT ol.unit_price_centimes INTO v_order_price
      FROM public.sales_order_lines ol
     WHERE ol.company_id = NEW.company_id AND ol.unit_id IS NOT DISTINCT FROM NEW.unit_id
       AND ol.id = coalesce(NEW.sales_order_line_id,
                            (SELECT dl.sales_order_line_id FROM public.delivery_note_lines dl
                              WHERE dl.company_id = NEW.company_id AND dl.id = NEW.delivery_note_line_id));
    IF v_order_price IS NOT NULL AND NEW.unit_price_centimes >= v_order_price THEN
      RETURN NEW;
    END IF;
    PERFORM app._check_line_limit(v_customer, v_incl, NEW.item_id, NEW.unit_id, NEW.qty, NEW.unit_price_centimes);
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_order_line_limit() OWNER TO app_owner;
ALTER FUNCTION app.tg_invoice_line_limit() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_order_line_limit() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_invoice_line_limit() FROM PUBLIC;

CREATE TRIGGER line_limit BEFORE INSERT ON public.sales_order_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_order_line_limit();
CREATE TRIGGER line_limit BEFORE INSERT OR UPDATE OF item_id, unit_id, qty, unit_price_centimes ON public.invoice_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_invoice_line_limit();

-- The basis the stored quote lines were judged on (customer, VAT mode); internal, not granted to
-- app_user (the quotes SELECT grant is column-level, 0028).
ALTER TABLE public.quotes
  ADD COLUMN limit_customer_id uuid,
  ADD COLUMN limit_prices_include_vat boolean;

-- sales_order_lines have NO update path: 0028 tg_written_once refuses every UPDATE / DELETE and no app.*
-- function updates them (db/test/price-lists.test.ts checks both). A later migration that adds one
-- must run app._check_line_limit on the changed lines (the line_limit trigger fires on INSERT only).

-- ---------------------------------------------------------------------------------------------
-- 6. The line writers (0028 bodies + the three keys + the limit)
-- ---------------------------------------------------------------------------------------------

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
    -- list_price_centimes / price_rule_id are accepted and ignored (the server recomputes them);
    -- discount_bp is a hint (header 4).
    v_lines := ARRAY(SELECT x FROM app._sales_lines(p_lines, p_include_vat,
                                                    ARRAY['list_price_centimes', 'discount_bp', 'price_rule_id']) x);
    -- v_same_basis: the stored lines were judged for this same customer and VAT mode (the quote's
    -- limit_customer_id / limit_prices_include_vat, set below at every write).
    SELECT q.customer_id,
           q.limit_customer_id IS NOT DISTINCT FROM q.customer_id AND q.limit_prices_include_vat IS NOT DISTINCT FROM p_include_vat
      INTO v_customer, v_same_basis
      FROM public.quotes q WHERE q.company_id = v_company AND q.id = p_quote_id;
    -- The limit (header 5): a line identical to a stored line of this quote (item, unit, qty, net) is not
    -- judged again (Verdict F4) — only while the customer and the VAT mode are the ones it was judged
    -- for; if either changed, every line is judged against the new proposal.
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
                                    list_price_centimes, discount_bp, price_rule_id)
    SELECT v_company, p_quote_id, u.position, u.item_id, u.description, u.unit_id, u.qty, u.qty_base,
           u.unit_price_centimes, u.vat_rate_bp, u.ht_centimes, u.vat_centimes, u.ttc_centimes,
           f.list_price_centimes, f.discount_bp, f.price_rule_id
      FROM unnest(v_lines) u
      CROSS JOIN LATERAL app._line_price_fields(v_customer, p_include_vat, u.item_id, u.unit_id, u.qty, u.unit_price_centimes,
                                                app._j_int(u.extra, 'discount_bp')) f;
    UPDATE public.quotes q
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc,
           limit_customer_id = v_customer, limit_prices_include_vat = p_include_vat
      FROM (SELECT coalesce(sum(u.ht_centimes), 0)::bigint AS ht, coalesce(sum(u.vat_centimes), 0)::bigint AS vat,
                   coalesce(sum(u.ttc_centimes), 0)::bigint AS ttc
              FROM unnest(v_lines) u) s
     WHERE q.id = p_quote_id;
  END
  $$;

-- Order lines from a quote get the three from the quote line (trigger); a direct order reads them
-- from the line's extra keys.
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
                                          list_price_centimes, discount_bp, price_rule_id)
    SELECT v_company, v_id, u.position, u.item_id, u.description, u.unit_id, u.qty, u.qty_base,
           u.unit_price_centimes, u.vat_rate_bp, u.ht_centimes, u.vat_centimes, u.ttc_centimes, p_quote_line_ids[u.position],
           -- a line from a quote line gets the quote line's three (trigger line_copy_quote)
           f.list_price_centimes, f.discount_bp, f.price_rule_id
      FROM unnest(p_lines) u
      CROSS JOIN LATERAL app._line_price_fields(p_customer_id, p_include_vat,
                                                CASE WHEN p_quote_line_ids[u.position] IS NULL THEN u.item_id END,
                                                u.unit_id, u.qty, u.unit_price_centimes, app._j_int(u.extra, 'discount_bp')) f;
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
    v_lines := ARRAY(SELECT x FROM app._sales_lines(p_lines, v_incl, ARRAY['list_price_centimes', 'discount_bp', 'price_rule_id']) x);
    RETURN app._insert_sales_order(p_customer_id, NULL, p_project_id, v_incl, v_lines, '{}');
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Writes (pricelists.manage)
-- ---------------------------------------------------------------------------------------------

-- Keys: id, name, active, is_default, valid_from, valid_to. Create needs a name. is_default true makes
-- it the company's only default (the old one loses it) and needs active; archiving (active false)
-- clears is_default. valid_from after valid_to -> invalid_date.
CREATE FUNCTION app.save_price_list(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    l public.price_lists%ROWTYPE;
    v_name text;
    v_active boolean;
    v_default boolean;
    v_from date;
    v_to date;
  BEGIN
    PERFORM app.require_permission('pricelists.manage');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p, ARRAY['id', 'name', 'active', 'is_default', 'valid_from', 'valid_to']);
    v_id := app._j_uuid(p, 'id');
    IF (p ? 'active' AND app._j_bool(p, 'active') IS NULL) OR (p ? 'is_default' AND app._j_bool(p, 'is_default') IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_id IS NULL THEN
      v_name := app._j_required_text(p, 'name', 80);
      v_active := coalesce(app._j_bool(p, 'active'), true);
      v_default := coalesce(app._j_bool(p, 'is_default'), false);
      v_from := app._j_date(p, 'valid_from');
      v_to := app._j_date(p, 'valid_to');
    ELSE
      SELECT * INTO l FROM public.price_lists x WHERE x.company_id = v_company AND x.id = v_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      v_name := CASE WHEN p ? 'name' THEN app._j_required_text(p, 'name', 80) ELSE l.name END;
      v_active := coalesce(app._j_bool(p, 'active'), l.active);
      v_default := CASE WHEN p ? 'is_default' THEN app._j_bool(p, 'is_default')
                        WHEN NOT v_active THEN false ELSE l.is_default END;
      v_from := CASE WHEN p ? 'valid_from' THEN app._j_date(p, 'valid_from') ELSE l.valid_from END;
      v_to := CASE WHEN p ? 'valid_to' THEN app._j_date(p, 'valid_to') ELSE l.valid_to END;
    END IF;
    IF v_default AND NOT v_active THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_from IS NOT NULL AND v_to IS NOT NULL AND v_from > v_to THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF v_default THEN
      UPDATE public.price_lists x SET is_default = false
       WHERE x.company_id = v_company AND x.is_default AND x.id IS DISTINCT FROM v_id;
    END IF;
    IF v_id IS NULL THEN
      INSERT INTO public.price_lists (company_id, name, active, is_default, prices_include_vat, valid_from, valid_to, created_by)
      VALUES (v_company, v_name, v_active, v_default, app.company_prices_include_vat(), v_from, v_to, app.current_user_id())
      RETURNING id INTO v_id;
    ELSE
      UPDATE public.price_lists x SET name = v_name, active = v_active, is_default = v_default, valid_from = v_from, valid_to = v_to
       WHERE x.id = v_id
         AND (x.name, x.active, x.is_default, x.valid_from, x.valid_to) IS DISTINCT FROM (v_name, v_active, v_default, v_from, v_to);
    END IF;
    RETURN v_id;
  END
  $$;
ALTER FUNCTION app.save_price_list(jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.save_price_list(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.save_price_list(jsonb) TO app_user;

-- Keys: id, price_list_id (create only; a different one on update -> invalid_event), item_id, unit_id,
-- min_qty, fixed_price_centimes, discount_bp, valid_from, valid_to, position. On update a key left out
-- is unchanged; fixed_price_centimes / discount_bp: if either is sent, both are taken from the call.
-- Exactly one of the two -> else invalid_event. A unit without an item -> invalid_event; the base unit is
-- stored as null; another unit must be a packaging of the item (no_conversion). Amount outside
-- 0..1 000 000 000 000 -> invalid_amount; discount outside 0..10000 -> invalid_amount; min_qty < 0 ->
-- invalid_quantity; dates reversed -> invalid_date; same list + item + unit + min_qty + period as a live
-- rule -> duplicate_rule. A deleted rule -> not_found.
CREATE FUNCTION app.save_price_list_rule(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    r public.price_list_rules%ROWTYPE;
    v_list uuid;
    v_item uuid;
    v_unit uuid;
    v_min numeric;
    v_fixed bigint;
    v_disc integer;
    v_from date;
    v_to date;
    v_pos integer;
    v_base uuid;
  BEGIN
    PERFORM app.require_permission('pricelists.manage');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p, ARRAY['id', 'price_list_id', 'item_id', 'unit_id', 'min_qty', 'fixed_price_centimes', 'discount_bp',
                                    'valid_from', 'valid_to', 'position']);
    v_id := app._j_uuid(p, 'id');
    IF v_id IS NULL THEN
      v_list := app._j_uuid(p, 'price_list_id');
      IF v_list IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      PERFORM 1 FROM public.price_lists l WHERE l.company_id = v_company AND l.id = v_list FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      r.item_id := NULL; r.unit_id := NULL; r.min_qty := 0; r.position := 1;
    ELSE
      SELECT * INTO r FROM public.price_list_rules x WHERE x.company_id = v_company AND x.id = v_id AND x.deleted_at IS NULL FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      v_list := r.price_list_id;
      IF p ? 'price_list_id' AND app._j_uuid(p, 'price_list_id') IS DISTINCT FROM v_list THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    v_item := CASE WHEN p ? 'item_id' THEN app._j_uuid(p, 'item_id') ELSE r.item_id END;
    v_unit := CASE WHEN p ? 'unit_id' THEN app._j_uuid(p, 'unit_id') ELSE r.unit_id END;
    v_min := CASE WHEN p ? 'min_qty' THEN coalesce(app._j_num(p, 'min_qty'), 0) ELSE r.min_qty END;
    IF p ? 'fixed_price_centimes' OR p ? 'discount_bp' OR v_id IS NULL THEN
      v_fixed := app._j_bigint(p, 'fixed_price_centimes');
      v_disc := app._j_int(p, 'discount_bp');
    ELSE
      v_fixed := r.fixed_price_centimes;
      v_disc := r.discount_bp;
    END IF;
    v_from := CASE WHEN p ? 'valid_from' THEN app._j_date(p, 'valid_from') ELSE r.valid_from END;
    v_to := CASE WHEN p ? 'valid_to' THEN app._j_date(p, 'valid_to') ELSE r.valid_to END;
    v_pos := CASE WHEN p ? 'position' THEN coalesce(app._j_int(p, 'position'), 1) ELSE r.position END;

    IF (v_fixed IS NULL) = (v_disc IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_fixed IS NOT NULL AND (v_fixed < 0 OR v_fixed > 1000000000000) THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF v_disc IS NOT NULL AND (v_disc < 0 OR v_disc > 10000) THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF v_min < 0 OR v_min >= 100000000000 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    IF v_pos < 1 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_from IS NOT NULL AND v_to IS NOT NULL AND v_from > v_to THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF (v_unit IS NOT NULL OR v_fixed IS NOT NULL) AND v_item IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_item IS NOT NULL THEN
      SELECT i.base_unit_id INTO v_base FROM public.items i WHERE i.company_id = v_company AND i.id = v_item;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_unit = v_base THEN
        v_unit := NULL;
      END IF;
      IF v_unit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.item_unit_conversions c
                                             WHERE c.company_id = v_company AND c.item_id = v_item AND c.unit_id = v_unit) THEN
        RAISE EXCEPTION 'no_conversion';
      END IF;
    END IF;

    BEGIN
      IF v_id IS NULL THEN
        INSERT INTO public.price_list_rules (company_id, price_list_id, item_id, unit_id, min_qty, fixed_price_centimes, discount_bp,
                                             valid_from, valid_to, position, created_by)
        VALUES (v_company, v_list, v_item, v_unit, v_min::numeric(14,3), v_fixed, v_disc, v_from, v_to, v_pos, app.current_user_id())
        RETURNING id INTO v_id;
      ELSE
        UPDATE public.price_list_rules x
           SET item_id = v_item, unit_id = v_unit, min_qty = v_min::numeric(14,3), fixed_price_centimes = v_fixed,
               discount_bp = v_disc, valid_from = v_from, valid_to = v_to, position = v_pos
         WHERE x.id = v_id
           AND (x.item_id, x.unit_id, x.min_qty, x.fixed_price_centimes, x.discount_bp, x.valid_from, x.valid_to, x.position)
               IS DISTINCT FROM (v_item, v_unit, v_min::numeric(14,3), v_fixed, v_disc, v_from, v_to, v_pos);
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'duplicate_rule';
    END;
    RETURN v_id;
  END
  $$;
ALTER FUNCTION app.save_price_list_rule(jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.save_price_list_rule(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.save_price_list_rule(jsonb) TO app_user;

-- A rule is never removed (a line may name it): deleted_at / deleted_by. Already deleted -> not_found.
CREATE FUNCTION app.delete_price_list_rule(p_rule_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('pricelists.manage');
    UPDATE public.price_list_rules x SET deleted_at = now(), deleted_by = app.current_user_id()
     WHERE x.company_id = app.current_company_id() AND x.id = p_rule_id AND x.deleted_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;
ALTER FUNCTION app.delete_price_list_rule(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.delete_price_list_rule(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.delete_price_list_rule(uuid) TO app_user;

-- Keys: id, customer_id + item_id (create only), unit_id, price_centimes, valid_to. The price is typed
-- in the company's current mode (copied as price_includes_vat at each write, as 0061). Same customer +
-- item + unit as another row -> duplicate_rule. Unit: as save_price_list_rule.
CREATE FUNCTION app.save_customer_price(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    x public.customer_item_prices%ROWTYPE;
    v_customer uuid;
    v_item uuid;
    v_unit uuid;
    v_price bigint;
    v_to date;
    v_base uuid;
  BEGIN
    PERFORM app.require_permission('pricelists.manage');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p, ARRAY['id', 'customer_id', 'item_id', 'unit_id', 'price_centimes', 'valid_to']);
    v_id := app._j_uuid(p, 'id');
    IF v_id IS NULL THEN
      v_customer := app._j_uuid(p, 'customer_id');
      v_item := app._j_uuid(p, 'item_id');
      IF v_customer IS NULL OR v_item IS NULL OR NOT p ? 'price_centimes' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = v_customer) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      v_unit := app._j_uuid(p, 'unit_id');
      v_price := app._j_bigint(p, 'price_centimes');
      v_to := app._j_date(p, 'valid_to');
    ELSE
      SELECT * INTO x FROM public.customer_item_prices y WHERE y.company_id = v_company AND y.id = v_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF (p ? 'customer_id' AND app._j_uuid(p, 'customer_id') IS DISTINCT FROM x.customer_id)
         OR (p ? 'item_id' AND app._j_uuid(p, 'item_id') IS DISTINCT FROM x.item_id) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_customer := x.customer_id;
      v_item := x.item_id;
      v_unit := CASE WHEN p ? 'unit_id' THEN app._j_uuid(p, 'unit_id') ELSE x.unit_id END;
      v_price := CASE WHEN p ? 'price_centimes' THEN app._j_bigint(p, 'price_centimes') ELSE x.price_centimes END;
      v_to := CASE WHEN p ? 'valid_to' THEN app._j_date(p, 'valid_to') ELSE x.valid_to END;
    END IF;
    IF v_price IS NULL OR v_price < 0 OR v_price > 1000000000000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    SELECT i.base_unit_id INTO v_base FROM public.items i WHERE i.company_id = v_company AND i.id = v_item;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_unit = v_base THEN
      v_unit := NULL;
    END IF;
    IF v_unit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.item_unit_conversions c
                                           WHERE c.company_id = v_company AND c.item_id = v_item AND c.unit_id = v_unit) THEN
      RAISE EXCEPTION 'no_conversion';
    END IF;
    BEGIN
      IF v_id IS NULL THEN
        INSERT INTO public.customer_item_prices (company_id, customer_id, item_id, unit_id, price_centimes, price_includes_vat, valid_to, updated_by)
        VALUES (v_company, v_customer, v_item, v_unit, v_price, app.company_prices_include_vat(), v_to, app.current_user_id())
        RETURNING id INTO v_id;
      ELSE
        UPDATE public.customer_item_prices y
           SET unit_id = v_unit, price_centimes = v_price, price_includes_vat = app.company_prices_include_vat(), valid_to = v_to,
               updated_by = app.current_user_id(), updated_at = now()
         WHERE y.id = v_id
           AND (y.unit_id, y.price_centimes, y.price_includes_vat, y.valid_to)
               IS DISTINCT FROM (v_unit, v_price, app.company_prices_include_vat(), v_to);
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'duplicate_rule';
    END;
    RETURN v_id;
  END
  $$;
ALTER FUNCTION app.save_customer_price(jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.save_customer_price(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.save_customer_price(jsonb) TO app_user;

CREATE FUNCTION app.delete_customer_price(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('pricelists.manage');
    DELETE FROM public.customer_item_prices x WHERE x.company_id = app.current_company_id() AND x.id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;
ALTER FUNCTION app.delete_customer_price(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.delete_customer_price(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.delete_customer_price(uuid) TO app_user;

-- The customer's list (null = the default list). Unknown customer or list -> not_found.
CREATE FUNCTION app.set_customer_price_list(p_customer_id uuid, p_list_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('pricelists.manage');
    v_company := app.current_company_id();
    IF p_list_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.price_lists l WHERE l.company_id = v_company AND l.id = p_list_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.customers c SET price_list_id = p_list_id
     WHERE c.company_id = v_company AND c.id = p_customer_id AND c.price_list_id IS DISTINCT FROM p_list_id;
  END
  $$;
ALTER FUNCTION app.set_customer_price_list(uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_customer_price_list(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_customer_price_list(uuid, uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 8. In use (0088 rule + price rules and customer prices on that unit)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._item_unit_in_use(p_item_id uuid, p_unit_id uuid) RETURNS boolean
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
        OR EXISTS (SELECT 1 FROM public.price_list_rules r WHERE r.item_id = p_item_id AND r.unit_id = p_unit_id AND r.deleted_at IS NULL)
        OR EXISTS (SELECT 1 FROM public.customer_item_prices x WHERE x.item_id = p_item_id AND x.unit_id = p_unit_id)
  $$;

-- pricelists.manage. Archive: active false, not the default any more. Unknown -> not_found.
CREATE FUNCTION app.archive_price_list(p_list_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('pricelists.manage');
    PERFORM 1 FROM public.price_lists l WHERE l.company_id = app.current_company_id() AND l.id = p_list_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.price_lists l SET active = false, is_default = false
     WHERE l.id = p_list_id AND (l.active OR l.is_default);
  END
  $$;
ALTER FUNCTION app.archive_price_list(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.archive_price_list(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.archive_price_list(uuid) TO app_user;

-- pricelists.manage. Every active role but the owner role (its limit row, null = not set = 0) and every
-- active member of those roles (own row, null = the role's; effective = person > role > 0).
CREATE FUNCTION app.discount_limits_overview()
  RETURNS TABLE (kind text, role_id uuid, user_id uuid, name text, max_discount_bp integer, effective_bp integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('pricelists.manage');
    v_company := app.current_company_id();
    RETURN QUERY
      SELECT 'role'::text, r.id, NULL::uuid, r.name, d.max_discount_bp, coalesce(d.max_discount_bp, 0)
        FROM public.company_roles r
        LEFT JOIN public.discount_limits d ON d.company_id = r.company_id AND d.role_id = r.id
       WHERE r.company_id = v_company AND r.active AND NOT r.is_owner
      UNION ALL
      SELECT 'person'::text, m.role_id, m.user_id, u.display_name, dp.max_discount_bp,
             coalesce(dp.max_discount_bp, dr.max_discount_bp, 0)
        FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        JOIN public.users u ON u.id = m.user_id
        LEFT JOIN public.discount_limits dp ON dp.company_id = m.company_id AND dp.user_id = m.user_id
        LEFT JOIN public.discount_limits dr ON dr.company_id = m.company_id AND dr.role_id = m.role_id
       WHERE m.company_id = v_company AND m.active AND r.active AND NOT r.is_owner AND NOT u.is_shop_account
       ORDER BY 1 DESC, 4, 2, 3;
  END
  $$;
ALTER FUNCTION app.discount_limits_overview() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.discount_limits_overview() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.discount_limits_overview() TO app_user;
