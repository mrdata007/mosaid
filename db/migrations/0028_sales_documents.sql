-- 0028: sales — quotes (by hand or from the cost estimate + a margin), sales orders, delivery notes
-- (Plan 3 Task 9, design D2, D3, D4). The plan calls this file 0027; it is 0028 because
-- 0027_block1_review_fixes came first (db/README.md, "Plan 3 migration numbers").
--
-- 1. Permissions sales.view (requires sale_prices.view, partners.view), sales.manage (sales.view),
--    sales.post (sales.manage, stock.post). Templates: admin and office get all three [DECISIONS:
--    office = sales + invoices + customer payments]; checker gets sales.view.
-- 2. companies.prices_include_vat (default true [DECISIONS 2026-11-17: amounts include VAT]): what a
--    typed unit price means. Copied onto every quote / order / invoice when it is created. Read with
--    app.company_prices_include_vat() (any member), set with app.set_company_prices_include_vat()
--    (company.edit). Not granted as a column (same as cost_basis).
-- 3. units.ubl_code: the unit code of an e-invoice (UBL), filled later [Verify: e-invoicing decree];
--    writable under catalog.edit like code / icon.
-- 4. app._line_amounts: THE ONLY PLACE A SALES AMOUNT IS SPLIT (D4) [Verify with the accountant:
--    rounding per line vs on the total per rate; HT-first vs TTC-first]:
--      price with VAT inside   ttc = round(qty x price), vat = round(ttc x rate / (10000 + rate)), ht = ttc - vat
--      price without VAT       ht = round(qty x price), vat = round(ht x rate / 10000), ttc = ht + vat
--    round() on numeric = half away from zero. Header totals are sums of the rounded lines.
-- 5. Sales line shape (quote_lines, sales_order_lines; invoice_lines in 0029): position, item_id
--    NULL (a service line), description (an item line without one takes the item name), unit_id
--    (an item line without one takes the base unit), qty, qty_base (item lines only),
--    unit_price_centimes, vat_rate_bp (must be ACTIVE in the company's vat_rates -> invalid_rate),
--    ht / vat / ttc with ht + vat = ttc. Line keys: item_id, description, unit_id, qty,
--    unit_price_centimes, vat_rate_bp. A missing price -> price_required; price < 0 -> invalid_amount;
--    qty NULL / <= 0 (after rounding to 3 decimals) -> invalid_quantity.
-- 6. Quotes  draft -> sent (numbered, series 'quote', year of the quote date = the sending day) ->
--    accepted / refused ('expired' exists for a later job; nothing sets it yet). A sent quote is
--    immutable (only its status moves). Quote from the estimate (sales.manage AND costs.view):
--    HT = round(cost x 10000 / (10000 - margin)), cost = app.estimate_product_cost(product, qty)
--    .total_centimes; unit price = round(HT x (10000 + rate) / 10000 / qty) when prices include VAT,
--    round(HT / qty) otherwise; one line of the product's stock item. estimate_cost_centimes and
--    margin_bp are NOT granted (SENSITIVE_COLUMNS): read through app.quote_margin (costs.view).
--    Replacing the lines of a draft clears them (the margin asked no longer matches).
--    accept_quote: sent -> accepted and a sales order with the lines copied; a draft project on the
--    quote is accepted too (needs projects.manage) at the quote's TTC and VAT (budget frozen).
-- 7. Sales orders  open -> closed / cancelled; numbered at creation (series 'sales_order', year of
--    the order date = today). Lines are written once (no update / delete for any role); the header
--    changes only its status. Cancelling an order with a posted delivery note -> document_linked.
-- 8. Delivery notes  draft -> posted (numbered, series 'delivery_note', year of the delivery date)
--    -> cancelled. NO PRICE on a delivery note. Line keys: item_id, description, unit_id, qty,
--    sales_order_line_id (when the note has an order and the line names none, the order's only line
--    of that item is taken). Posting (sales.post): more than the order line's remaining quantity ->
--    over_delivered; batch-tracked items split FEFO (app.suggest_batches: expired batches never
--    drawn); short of stock -> insufficient_stock and NOTHING is written (one transaction);
--    `delivery` movements at CMUP, source 'delivery_note_line' (a system type, 0022), source_id =
--    the line; the project goes on the movement only for an item the company BUYS — an item that is
--    some product's stock_item_id is "made" and its cost is already on the runs (D2).
--    Cancel (sales.post): every movement mirrored (app._reverse_stock_movement); a note on an
--    invoice -> document_linked (app._delivery_note_linked, restated by 0029); a closed / cancelled
--    project -> project_closed.
-- 9. Policies sales.view on the six tables; audit on the six tables.
--
-- Lock order: document row -> its order row -> project (share) -> number counter -> item_costs ->
-- stock_levels.

-- ---------------------------------------------------------------------------------------------
-- 1. Permissions and templates
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES
  ('sales.view',   '{sale_prices.view,partners.view}', false),
  ('sales.manage', '{sales.view}', false),
  ('sales.post',   '{sales.manage,stock.post}', false);

INSERT INTO public.template_role_permissions (template_key, permission_code) VALUES
  ('admin',   'sales.view'),
  ('admin',   'sales.manage'),
  ('admin',   'sales.post'),
  ('office',  'sales.view'),
  ('office',  'sales.manage'),
  ('office',  'sales.post'),
  ('checker', 'sales.view');

-- ---------------------------------------------------------------------------------------------
-- 2. Company setting and unit code
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.companies ADD COLUMN prices_include_vat boolean NOT NULL DEFAULT true;

ALTER TABLE public.units
  ADD COLUMN ubl_code text CHECK (ubl_code IS NULL OR btrim(ubl_code) <> '');
GRANT UPDATE (ubl_code) ON public.units TO app_user;

CREATE FUNCTION app.company_prices_include_vat() RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    b boolean;
  BEGIN
    PERFORM app.require_member();
    SELECT c.prices_include_vat INTO b FROM public.companies c WHERE c.id = app.current_company_id();
    RETURN b;
  END
  $$;

-- company.edit. NULL -> invalid_event. Documents already created keep the value they copied.
CREATE FUNCTION app.set_company_prices_include_vat(p_value boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('company.edit');
    IF p_value IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.companies SET prices_include_vat = p_value
     WHERE id = app.current_company_id() AND prices_include_vat IS DISTINCT FROM p_value;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. The one place amounts are split (D4) [Verify: rounding]
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._line_amounts(
  p_qty numeric,
  p_unit_price_centimes bigint,
  p_vat_rate_bp integer,
  p_include_vat boolean,
  OUT ht bigint,
  OUT vat bigint,
  OUT ttc bigint
)
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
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
    IF p_include_vat THEN
      ttc := round(p_qty * p_unit_price_centimes)::bigint;
      vat := round(ttc::numeric * p_vat_rate_bp / (10000 + p_vat_rate_bp))::bigint;
      ht := ttc - vat;
    ELSE
      ht := round(p_qty * p_unit_price_centimes)::bigint;
      vat := round(ht::numeric * p_vat_rate_bp / 10000)::bigint;
      ttc := ht + vat;
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Sales line parsing (internal)
-- ---------------------------------------------------------------------------------------------

CREATE TYPE app.sales_line AS (
  position            integer,
  item_id             uuid,
  description         text,
  unit_id             uuid,
  qty                 numeric(14,3),
  qty_base            numeric(14,3),
  unit_price_centimes bigint,
  vat_rate_bp         integer,
  ht_centimes         bigint,
  vat_centimes        bigint,
  ttc_centimes        bigint,
  extra               jsonb
);
ALTER TYPE app.sales_line OWNER TO app_owner;

-- Is the rate active in the company's own list?
CREATE FUNCTION app._rate_active(p_rate_bp integer) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.vat_rates r
                    WHERE r.company_id = app.current_company_id() AND r.rate_bp = p_rate_bp AND r.active)
  $$;

-- Validates p_lines (strict) and returns them in order, amounts split by app._line_amounts.
-- p_extra: further keys the caller allows; their raw values come back in `extra` for the caller to
-- check. See the header comment (5) for the codes.
CREATE FUNCTION app._sales_lines(p_lines jsonb, p_include_vat boolean, p_extra text[] DEFAULT '{}')
  RETURNS SETOF app.sales_line
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    l jsonb;
    r app.sales_line;
    pos integer := 0;
    v_qty numeric;
    a record;
  BEGIN
    PERFORM app._json_array(p_lines);
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      PERFORM app._json_keys(l,
        ARRAY['item_id', 'description', 'unit_id', 'qty', 'unit_price_centimes', 'vat_rate_bp'] || coalesce(p_extra, '{}'));
      r := NULL;
      r.position := pos;
      r.item_id := app._j_uuid(l, 'item_id');
      r.unit_id := app._j_uuid(l, 'unit_id');
      r.description := app._j_text(l, 'description');
      v_qty := app._j_num(l, 'qty');
      r.unit_price_centimes := app._j_bigint(l, 'unit_price_centimes');
      r.vat_rate_bp := app._j_int(l, 'vat_rate_bp');

      IF r.item_id IS NOT NULL THEN
        SELECT coalesce(r.description, i.name), coalesce(r.unit_id, i.base_unit_id)
          INTO r.description, r.unit_id
          FROM public.items i WHERE i.company_id = v_company AND i.id = r.item_id;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      END IF;
      IF r.description IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF r.unit_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM public.units u WHERE u.company_id = v_company AND u.id = r.unit_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_qty IS NULL OR v_qty <= 0 OR v_qty >= 100000000000 OR v_qty::numeric(14,3) <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      r.qty := v_qty::numeric(14,3);
      IF r.item_id IS NOT NULL THEN
        r.qty_base := app.to_base_qty(r.item_id, r.unit_id, r.qty);
        IF r.qty_base <= 0 THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
      END IF;
      IF r.unit_price_centimes IS NULL THEN
        RAISE EXCEPTION 'price_required';
      END IF;
      IF r.unit_price_centimes < 0 THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
      IF r.vat_rate_bp IS NULL OR NOT app._rate_active(r.vat_rate_bp) THEN
        RAISE EXCEPTION 'invalid_rate';
      END IF;
      SELECT * INTO a FROM app._line_amounts(r.qty, r.unit_price_centimes, r.vat_rate_bp, p_include_vat);
      r.ht_centimes := a.ht;
      r.vat_centimes := a.vat;
      r.ttc_centimes := a.ttc;
      r.extra := coalesce(
        (SELECT jsonb_object_agg(k, l -> k) FROM jsonb_object_keys(l) AS k WHERE k = ANY (coalesce(p_extra, '{}'))),
        '{}'::jsonb);
      RETURN NEXT r;
    END LOOP;
  END
  $$;

-- An item the company makes (some product's stock item): its delivery never carries a project (D2).
CREATE FUNCTION app._is_made_item(p_item_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.products p
                    WHERE p.company_id = app.current_company_id() AND p.stock_item_id = p_item_id)
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TYPE app.quote_status AS ENUM ('draft', 'sent', 'accepted', 'refused', 'expired');
CREATE TYPE app.sales_order_status AS ENUM ('open', 'closed', 'cancelled');
CREATE TYPE app.delivery_status AS ENUM ('draft', 'posted', 'cancelled');
ALTER TYPE app.quote_status OWNER TO app_owner;
ALTER TYPE app.sales_order_status OWNER TO app_owner;
ALTER TYPE app.delivery_status OWNER TO app_owner;

CREATE TABLE public.quotes (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id             uuid NOT NULL REFERENCES public.companies (id),
  number                 integer CHECK (number >= 1),
  year                   integer,
  customer_id            uuid NOT NULL,
  project_id             uuid,
  status                 app.quote_status NOT NULL DEFAULT 'draft',
  quote_date             date,
  valid_until            date,
  prices_include_vat     boolean NOT NULL,
  ht_centimes            bigint NOT NULL DEFAULT 0 CHECK (ht_centimes >= 0),
  vat_centimes           bigint NOT NULL DEFAULT 0 CHECK (vat_centimes >= 0),
  ttc_centimes           bigint NOT NULL DEFAULT 0 CHECK (ttc_centimes >= 0),
  estimate_cost_centimes bigint CHECK (estimate_cost_centimes >= 0),
  margin_bp              integer CHECK (margin_bp BETWEEN 0 AND 9999),
  created_by             uuid NOT NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, year, number),
  CHECK (ht_centimes + vat_centimes = ttc_centimes),
  CHECK ((number IS NULL) = (year IS NULL)),
  CHECK ((number IS NULL) = (quote_date IS NULL)),
  CHECK ((status = 'draft') = (number IS NULL)),
  CHECK ((estimate_cost_centimes IS NULL) = (margin_bp IS NULL)),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);

CREATE TABLE public.quote_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  quote_id            uuid NOT NULL,
  position            integer NOT NULL CHECK (position >= 1),
  item_id             uuid,
  description         text NOT NULL CHECK (btrim(description) <> ''),
  unit_id             uuid,
  qty                 numeric(14,3) NOT NULL CHECK (qty > 0),
  qty_base            numeric(14,3) CHECK (qty_base > 0),
  unit_price_centimes bigint NOT NULL CHECK (unit_price_centimes >= 0),
  vat_rate_bp         integer NOT NULL CHECK (vat_rate_bp BETWEEN 0 AND 10000),
  ht_centimes         bigint NOT NULL CHECK (ht_centimes >= 0),
  vat_centimes        bigint NOT NULL CHECK (vat_centimes >= 0),
  ttc_centimes        bigint NOT NULL CHECK (ttc_centimes >= 0),
  CHECK (ht_centimes + vat_centimes = ttc_centimes),
  CHECK ((item_id IS NULL) = (qty_base IS NULL)),
  UNIQUE (company_id, id),
  UNIQUE (quote_id, position),
  FOREIGN KEY (company_id, quote_id) REFERENCES public.quotes (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, unit_id) REFERENCES public.units (company_id, id)
);

CREATE TABLE public.sales_orders (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES public.companies (id),
  number             integer NOT NULL CHECK (number >= 1),
  year               integer NOT NULL,
  customer_id        uuid NOT NULL,
  quote_id           uuid,
  project_id         uuid,
  status             app.sales_order_status NOT NULL DEFAULT 'open',
  order_date         date NOT NULL,
  prices_include_vat boolean NOT NULL,
  ht_centimes        bigint NOT NULL CHECK (ht_centimes >= 0),
  vat_centimes       bigint NOT NULL CHECK (vat_centimes >= 0),
  ttc_centimes       bigint NOT NULL CHECK (ttc_centimes >= 0),
  created_by         uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, year, number),
  CHECK (ht_centimes + vat_centimes = ttc_centimes),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, quote_id) REFERENCES public.quotes (company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
-- One order per quote.
CREATE UNIQUE INDEX sales_orders_quote_uq ON public.sales_orders (company_id, quote_id) WHERE quote_id IS NOT NULL;

CREATE TABLE public.sales_order_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  sales_order_id      uuid NOT NULL,
  position            integer NOT NULL CHECK (position >= 1),
  item_id             uuid,
  description         text NOT NULL CHECK (btrim(description) <> ''),
  unit_id             uuid,
  qty                 numeric(14,3) NOT NULL CHECK (qty > 0),
  qty_base            numeric(14,3) CHECK (qty_base > 0),
  unit_price_centimes bigint NOT NULL CHECK (unit_price_centimes >= 0),
  vat_rate_bp         integer NOT NULL CHECK (vat_rate_bp BETWEEN 0 AND 10000),
  ht_centimes         bigint NOT NULL CHECK (ht_centimes >= 0),
  vat_centimes        bigint NOT NULL CHECK (vat_centimes >= 0),
  ttc_centimes        bigint NOT NULL CHECK (ttc_centimes >= 0),
  quote_line_id       uuid,
  CHECK (ht_centimes + vat_centimes = ttc_centimes),
  CHECK ((item_id IS NULL) = (qty_base IS NULL)),
  UNIQUE (company_id, id),
  UNIQUE (sales_order_id, position),
  FOREIGN KEY (company_id, sales_order_id) REFERENCES public.sales_orders (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, unit_id) REFERENCES public.units (company_id, id),
  FOREIGN KEY (company_id, quote_line_id) REFERENCES public.quote_lines (company_id, id)
);

CREATE TABLE public.delivery_notes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  number         integer CHECK (number >= 1),
  year           integer,
  customer_id    uuid NOT NULL,
  sales_order_id uuid,
  project_id     uuid,
  status         app.delivery_status NOT NULL DEFAULT 'draft',
  delivery_date  date NOT NULL,
  location_id    uuid NOT NULL,
  created_by     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  posted_by      uuid,
  posted_at      timestamptz,
  cancel_reason  text CHECK (cancel_reason IS NULL OR btrim(cancel_reason) <> ''),
  cancelled_by   uuid,
  cancelled_at   timestamptz,
  UNIQUE (company_id, id),
  UNIQUE (company_id, year, number),
  CHECK ((number IS NULL) = (year IS NULL)),
  CHECK ((number IS NULL) = (posted_by IS NULL AND posted_at IS NULL)),
  CHECK (status <> 'draft' OR number IS NULL),
  CHECK (status <> 'posted' OR number IS NOT NULL),
  CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL AND cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL)),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, sales_order_id) REFERENCES public.sales_orders (company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, location_id) REFERENCES public.locations (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, posted_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, cancelled_by) REFERENCES public.memberships (company_id, user_id)
);

-- No price on a delivery note.
CREATE TABLE public.delivery_note_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  delivery_note_id    uuid NOT NULL,
  position            integer NOT NULL CHECK (position >= 1),
  item_id             uuid NOT NULL,
  description         text NOT NULL CHECK (btrim(description) <> ''),
  unit_id             uuid NOT NULL,
  qty                 numeric(14,3) NOT NULL CHECK (qty > 0),
  qty_base            numeric(14,3) NOT NULL CHECK (qty_base > 0),
  sales_order_line_id uuid,
  UNIQUE (company_id, id),
  UNIQUE (delivery_note_id, position),
  FOREIGN KEY (company_id, delivery_note_id) REFERENCES public.delivery_notes (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, unit_id) REFERENCES public.units (company_id, id),
  FOREIGN KEY (company_id, sales_order_line_id) REFERENCES public.sales_order_lines (company_id, id)
);
CREATE INDEX delivery_note_lines_order_line_idx ON public.delivery_note_lines (company_id, sales_order_line_id)
  WHERE sales_order_line_id IS NOT NULL;

ALTER TABLE public.quotes OWNER TO app_owner;
ALTER TABLE public.quote_lines OWNER TO app_owner;
ALTER TABLE public.sales_orders OWNER TO app_owner;
ALTER TABLE public.sales_order_lines OWNER TO app_owner;
ALTER TABLE public.delivery_notes OWNER TO app_owner;
ALTER TABLE public.delivery_note_lines OWNER TO app_owner;

-- Immutability for every role, app_owner included.
CREATE TRIGGER quotes_immutable BEFORE UPDATE OR DELETE ON public.quotes
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('header', 'draft', 'status');
CREATE TRIGGER quote_lines_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.quote_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('lines', 'quotes', 'quote_id', 'draft');
-- An order has no draft status: from its insert on, only the status may change.
CREATE TRIGGER sales_orders_immutable BEFORE UPDATE OR DELETE ON public.sales_orders
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('header', '', 'status');
CREATE TRIGGER sales_order_lines_immutable BEFORE UPDATE OR DELETE ON public.sales_order_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_written_once();
CREATE TRIGGER delivery_notes_immutable BEFORE UPDATE OR DELETE ON public.delivery_notes
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('header', 'draft', 'status', 'cancel_reason', 'cancelled_by', 'cancelled_at');
CREATE TRIGGER delivery_note_lines_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.delivery_note_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('lines', 'delivery_notes', 'delivery_note_id', 'draft');

ALTER TABLE public.quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quote_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_note_lines ENABLE ROW LEVEL SECURITY;

CREATE POLICY quotes_select ON public.quotes FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('sales.view')));
CREATE POLICY quote_lines_select ON public.quote_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('sales.view')));
CREATE POLICY sales_orders_select ON public.sales_orders FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('sales.view')));
CREATE POLICY sales_order_lines_select ON public.sales_order_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('sales.view')));
CREATE POLICY delivery_notes_select ON public.delivery_notes FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('sales.view')));
CREATE POLICY delivery_note_lines_select ON public.delivery_note_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('sales.view')));

-- quotes: every column but the estimate cost and the margin (read through app.quote_margin).
GRANT SELECT (id, company_id, number, year, customer_id, project_id, status, quote_date, valid_until, prices_include_vat,
              ht_centimes, vat_centimes, ttc_centimes, created_by, created_at)
  ON public.quotes TO app_user;
GRANT SELECT ON public.quote_lines, public.sales_orders, public.sales_order_lines, public.delivery_notes,
  public.delivery_note_lines TO app_user;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.quotes
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.quote_lines
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.sales_orders
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.sales_order_lines
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.delivery_notes
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.delivery_note_lines
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- 6. Quotes
-- ---------------------------------------------------------------------------------------------

-- Internal: customer of the company (not_found) and an open project when given (not_found /
-- project_closed).
CREATE FUNCTION app._check_customer_project(p_customer_id uuid, p_project_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.company_id = app.current_company_id() AND c.id = p_customer_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._require_open_project(p_project_id);
  END
  $$;

-- Internal: replaces the lines of a draft quote and its totals.
CREATE FUNCTION app._write_quote_lines(p_quote_id uuid, p_include_vat boolean, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_lines app.sales_line[];
  BEGIN
    v_lines := ARRAY(SELECT x FROM app._sales_lines(p_lines, p_include_vat) x);
    DELETE FROM public.quote_lines WHERE company_id = v_company AND quote_id = p_quote_id;
    INSERT INTO public.quote_lines (company_id, quote_id, position, item_id, description, unit_id, qty, qty_base,
                                    unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes)
    SELECT v_company, p_quote_id, u.position, u.item_id, u.description, u.unit_id, u.qty, u.qty_base,
           u.unit_price_centimes, u.vat_rate_bp, u.ht_centimes, u.vat_centimes, u.ttc_centimes
      FROM unnest(v_lines) u;
    UPDATE public.quotes q
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
      FROM (SELECT coalesce(sum(u.ht_centimes), 0)::bigint AS ht, coalesce(sum(u.vat_centimes), 0)::bigint AS vat,
                   coalesce(sum(u.ttc_centimes), 0)::bigint AS ttc
              FROM unnest(v_lines) u) s
     WHERE q.id = p_quote_id;
  END
  $$;

-- Internal body of app.create_quote (also used by app.create_quote_from_estimate).
CREATE FUNCTION app._create_quote(p_customer_id uuid, p_lines jsonb, p_project_id uuid, p_valid_until date) RETURNS uuid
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
    INSERT INTO public.quotes (company_id, customer_id, project_id, valid_until, prices_include_vat, created_by)
    VALUES (v_company, p_customer_id, p_project_id, p_valid_until, v_incl, app.current_user_id())
    RETURNING id INTO v_id;
    PERFORM app._write_quote_lines(v_id, v_incl, p_lines);
    RETURN v_id;
  END
  $$;

-- sales.manage. A draft quote (no number); prices mean what the company setting says now.
CREATE FUNCTION app.create_quote(p_customer_id uuid, p_lines jsonb, p_project_id uuid DEFAULT NULL, p_valid_until date DEFAULT NULL)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('sales.manage');
    RETURN app._create_quote(p_customer_id, p_lines, p_project_id, p_valid_until);
  END
  $$;

-- sales.manage. Draft only (already_decided). p_lines NULL keeps the lines; an array replaces them
-- (and clears the estimate cost and margin of a quote made from the estimate).
CREATE FUNCTION app.update_quote(p_quote_id uuid, p_lines jsonb, p_valid_until date) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    q public.quotes%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    SELECT * INTO q FROM public.quotes x WHERE x.company_id = app.current_company_id() AND x.id = p_quote_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF q.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_lines IS NOT NULL THEN
      PERFORM app._write_quote_lines(q.id, q.prices_include_vat, p_lines);
      UPDATE public.quotes SET estimate_cost_centimes = NULL, margin_bp = NULL
       WHERE id = q.id AND estimate_cost_centimes IS NOT NULL;
    END IF;
    UPDATE public.quotes SET valid_until = p_valid_until WHERE id = q.id AND valid_until IS DISTINCT FROM p_valid_until;
  END
  $$;

-- sales.manage. draft -> sent: quote date = today, number from 'quote' (year of the quote date).
-- Not a draft -> already_decided; no line -> empty_document; a rate no longer active ->
-- invalid_rate; project closed -> project_closed.
CREATE FUNCTION app.send_quote(p_quote_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    q public.quotes%ROWTYPE;
    v_date date;
    v_year integer;
    v_number integer;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    SELECT * INTO q FROM public.quotes x WHERE x.company_id = v_company AND x.id = p_quote_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF q.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.quote_lines l WHERE l.company_id = v_company AND l.quote_id = q.id) THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF EXISTS (SELECT 1 FROM public.quote_lines l WHERE l.company_id = v_company AND l.quote_id = q.id
                 AND NOT app._rate_active(l.vat_rate_bp)) THEN
      RAISE EXCEPTION 'invalid_rate';
    END IF;
    PERFORM app._require_open_project(q.project_id);
    v_date := app.today();
    v_year := extract(year FROM v_date)::integer;
    v_number := app.next_document_number(v_company, 'quote', v_year);
    UPDATE public.quotes SET status = 'sent', number = v_number, year = v_year, quote_date = v_date WHERE id = q.id;
    RETURN v_number;
  END
  $$;

-- sales.manage. sent -> refused. A draft -> invalid_transition; accepted / refused / expired ->
-- already_decided.
CREATE FUNCTION app.refuse_quote(p_quote_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status app.quote_status;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    SELECT x.status INTO v_status FROM public.quotes x
     WHERE x.company_id = app.current_company_id() AND x.id = p_quote_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status = 'draft' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF v_status <> 'sent' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    UPDATE public.quotes SET status = 'refused' WHERE id = p_quote_id;
  END
  $$;

-- sales.manage AND costs.view. See the header comment (6). Checks in this order: customer /
-- project (not_found, project_closed), product (not_found), its stock item (no_stock_item), margin
-- 0..9999 (invalid_amount), qty > 0 (invalid_quantity), rate active (invalid_rate), an estimate with
-- a total (no_estimate).
CREATE FUNCTION app.create_quote_from_estimate(
  p_customer_id uuid,
  p_product_id uuid,
  p_qty numeric,
  p_margin_bp integer,
  p_vat_rate_bp integer,
  p_project_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_item uuid;
    v_name text;
    v_incl boolean;
    est app.cost_estimate;
    v_ht numeric;
    v_price bigint;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    PERFORM app.require_permission('costs.view');
    v_company := app.current_company_id();
    PERFORM app._check_customer_project(p_customer_id, p_project_id);
    SELECT p.stock_item_id, p.name INTO v_item, v_name FROM public.products p WHERE p.company_id = v_company AND p.id = p_product_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_item IS NULL THEN
      RAISE EXCEPTION 'no_stock_item';
    END IF;
    IF p_margin_bp IS NULL OR p_margin_bp < 0 OR p_margin_bp > 9999 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_qty IS NULL OR p_qty <= 0 OR p_qty >= 100000000000 OR p_qty::numeric(14,3) <= 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    IF p_vat_rate_bp IS NULL OR NOT app._rate_active(p_vat_rate_bp) THEN
      RAISE EXCEPTION 'invalid_rate';
    END IF;
    est := app.estimate_product_cost(p_product_id, p_qty::numeric(14,3));
    IF coalesce(est.n_runs, 0) = 0 OR est.total_centimes IS NULL THEN
      RAISE EXCEPTION 'no_estimate';
    END IF;

    v_ht := round(est.total_centimes::numeric * 10000 / (10000 - p_margin_bp));
    SELECT c.prices_include_vat INTO v_incl FROM public.companies c WHERE c.id = v_company;
    IF v_incl THEN
      v_price := round(v_ht * (10000 + p_vat_rate_bp) / 10000 / p_qty::numeric(14,3))::bigint;
    ELSE
      v_price := round(v_ht / p_qty::numeric(14,3))::bigint;
    END IF;
    v_id := app._create_quote(p_customer_id,
      jsonb_build_array(jsonb_build_object(
        'item_id', v_item, 'description', v_name, 'qty', p_qty::numeric(14,3),
        'unit_price_centimes', v_price, 'vat_rate_bp', p_vat_rate_bp)),
      p_project_id, NULL);
    UPDATE public.quotes SET estimate_cost_centimes = est.total_centimes, margin_bp = p_margin_bp WHERE id = v_id;
    RETURN v_id;
  END
  $$;

-- costs.view. The estimate cost and margin a quote was made with (both NULL for a quote by hand).
CREATE FUNCTION app.quote_margin(p_quote_id uuid) RETURNS TABLE (estimate_cost_centimes bigint, margin_bp integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('costs.view');
    IF NOT EXISTS (SELECT 1 FROM public.quotes q WHERE q.company_id = app.current_company_id() AND q.id = p_quote_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY
      SELECT q.estimate_cost_centimes, q.margin_bp FROM public.quotes q
       WHERE q.company_id = app.current_company_id() AND q.id = p_quote_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Sales orders
-- ---------------------------------------------------------------------------------------------

-- Internal: inserts a numbered, open order with the given lines (already validated) and returns it.
CREATE FUNCTION app._insert_sales_order(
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
                                          unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes, quote_line_id)
    SELECT v_company, v_id, u.position, u.item_id, u.description, u.unit_id, u.qty, u.qty_base,
           u.unit_price_centimes, u.vat_rate_bp, u.ht_centimes, u.vat_centimes, u.ttc_centimes, p_quote_line_ids[u.position]
      FROM unnest(p_lines) u;
    RETURN v_id;
  END
  $$;

-- sales.manage. sent -> accepted, and the order with the quote's lines (quote_line_id kept). A draft
-- project on the quote is accepted at the quote's TTC and VAT (needs projects.manage; budget
-- frozen); an accepted project is only linked; a closed one -> project_closed. A draft ->
-- invalid_transition; accepted / refused / expired -> already_decided.
CREATE FUNCTION app.accept_quote(p_quote_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    q public.quotes%ROWTYPE;
    v_project_status app.project_status;
    v_lines app.sales_line[];
    v_ids uuid[];
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    SELECT * INTO q FROM public.quotes x WHERE x.company_id = v_company AND x.id = p_quote_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF q.status = 'draft' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF q.status <> 'sent' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF q.project_id IS NOT NULL THEN
      PERFORM app._require_open_project(q.project_id);
      SELECT p.status INTO v_project_status FROM public.projects p WHERE p.company_id = v_company AND p.id = q.project_id;
      IF v_project_status = 'draft' THEN
        PERFORM app.require_permission('projects.manage');
        PERFORM app.accept_project(q.project_id, q.ttc_centimes, q.vat_centimes);
      END IF;
    END IF;

    SELECT array_agg(ROW(l.position, l.item_id, l.description, l.unit_id, l.qty, l.qty_base, l.unit_price_centimes,
                         l.vat_rate_bp, l.ht_centimes, l.vat_centimes, l.ttc_centimes, '{}'::jsonb)::app.sales_line
                     ORDER BY l.position),
           array_agg(l.id ORDER BY l.position)
      INTO v_lines, v_ids
      FROM public.quote_lines l WHERE l.company_id = v_company AND l.quote_id = q.id;
    v_id := app._insert_sales_order(q.customer_id, q.id, q.project_id, q.prices_include_vat, v_lines, v_ids);
    UPDATE public.quotes SET status = 'accepted' WHERE id = q.id;
    RETURN v_id;
  END
  $$;

-- sales.manage. An order without a quote: numbered at once, open. No line -> empty_document.
CREATE FUNCTION app.create_sales_order(p_customer_id uuid, p_lines jsonb, p_project_id uuid DEFAULT NULL) RETURNS uuid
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
    v_lines := ARRAY(SELECT x FROM app._sales_lines(p_lines, v_incl) x);
    RETURN app._insert_sales_order(p_customer_id, NULL, p_project_id, v_incl, v_lines, '{}');
  END
  $$;

-- Internal: has the order a document that depends on it? Posted delivery notes here; 0029 adds
-- invoices.
CREATE FUNCTION app._sales_order_linked(p_order_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.delivery_notes d
                    WHERE d.company_id = app.current_company_id() AND d.sales_order_id = p_order_id AND d.status = 'posted')
  $$;

-- sales.manage. open -> closed (nothing more expected). Otherwise invalid_transition.
CREATE FUNCTION app.close_sales_order(p_order_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status app.sales_order_status;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    SELECT o.status INTO v_status FROM public.sales_orders o
     WHERE o.company_id = app.current_company_id() AND o.id = p_order_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'open' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    UPDATE public.sales_orders SET status = 'closed' WHERE id = p_order_id;
  END
  $$;

-- sales.manage. open -> cancelled; not open -> invalid_transition; a posted delivery note (or, from
-- 0029, an invoice) on it -> document_linked.
CREATE FUNCTION app.cancel_sales_order(p_order_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status app.sales_order_status;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    SELECT o.status INTO v_status FROM public.sales_orders o
     WHERE o.company_id = app.current_company_id() AND o.id = p_order_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'open' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF app._sales_order_linked(p_order_id) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    UPDATE public.sales_orders SET status = 'cancelled' WHERE id = p_order_id;
  END
  $$;

-- Internal: quantity (base unit) of an order line on POSTED delivery notes.
CREATE FUNCTION app._order_line_delivered(p_order_line_id uuid) RETURNS numeric
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(sum(l.qty_base), 0)
      FROM public.delivery_note_lines l
      JOIN public.delivery_notes d ON d.id = l.delivery_note_id
     WHERE l.company_id = app.current_company_id() AND l.sales_order_line_id = p_order_line_id AND d.status = 'posted'
  $$;

-- Internal: quantity of an order line on posted invoices (0 until 0029 restates it).
CREATE FUNCTION app._order_line_invoiced(p_order_line_id uuid) RETURNS numeric
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT 0::numeric
  $$;

-- sales.view. Per order line: ordered (base unit for an item line, the typed quantity otherwise),
-- delivered on posted notes, invoiced (base unit for an item line).
CREATE FUNCTION app.order_progress(p_order_id uuid)
  RETURNS TABLE (order_line_id uuid, ordered_qty_base numeric, delivered_qty_base numeric, invoiced_qty numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('sales.view');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.sales_orders o WHERE o.company_id = v_company AND o.id = p_order_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY
      SELECT l.id, coalesce(l.qty_base, l.qty)::numeric, app._order_line_delivered(l.id)::numeric(14,3)::numeric,
             app._order_line_invoiced(l.id)::numeric(14,3)::numeric
        FROM public.sales_order_lines l
       WHERE l.company_id = v_company AND l.sales_order_id = p_order_id
       ORDER BY l.position;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Delivery notes
-- ---------------------------------------------------------------------------------------------

-- Internal: inserts the lines of a draft delivery note. See the header comment (8) for the keys.
CREATE FUNCTION app._insert_delivery_lines(p_dn_id uuid, p_order_id uuid, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    l jsonb;
    pos integer := 0;
    v_item uuid;
    v_unit uuid;
    v_desc text;
    v_name text;
    v_qty numeric;
    v_qty_base numeric(14,3);
    v_ol uuid;
  BEGIN
    PERFORM app._json_array(p_lines);
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      PERFORM app._json_keys(l, ARRAY['item_id', 'description', 'unit_id', 'qty', 'sales_order_line_id']);
      v_item := app._j_uuid(l, 'item_id');
      v_unit := app._j_uuid(l, 'unit_id');
      v_desc := app._j_text(l, 'description');
      v_qty := app._j_num(l, 'qty');
      v_ol := app._j_uuid(l, 'sales_order_line_id');
      IF v_item IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT i.name, coalesce(v_unit, i.base_unit_id) INTO v_name, v_unit
        FROM public.items i WHERE i.company_id = v_company AND i.id = v_item;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.units u WHERE u.company_id = v_company AND u.id = v_unit) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_qty IS NULL OR v_qty <= 0 OR v_qty >= 100000000000 OR v_qty::numeric(14,3) <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_qty_base := app.to_base_qty(v_item, v_unit, v_qty::numeric(14,3));
      IF v_qty_base <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      IF v_ol IS NOT NULL THEN
        IF p_order_id IS NULL OR NOT EXISTS (
             SELECT 1 FROM public.sales_order_lines ol
              WHERE ol.company_id = v_company AND ol.id = v_ol AND ol.sales_order_id = p_order_id AND ol.item_id = v_item) THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
      ELSIF p_order_id IS NOT NULL THEN
        -- The order's only line of this item, if there is exactly one.
        SELECT min(ol.id::text)::uuid INTO v_ol
          FROM public.sales_order_lines ol
         WHERE ol.company_id = v_company AND ol.sales_order_id = p_order_id AND ol.item_id = v_item
        HAVING count(*) = 1;
      END IF;
      INSERT INTO public.delivery_note_lines (company_id, delivery_note_id, position, item_id, description, unit_id, qty, qty_base,
                                              sales_order_line_id)
      VALUES (v_company, p_dn_id, pos, v_item, coalesce(v_desc, v_name), v_unit, v_qty::numeric(14,3), v_qty_base, v_ol);
    END LOOP;
  END
  $$;

-- Internal body of app.create_delivery_note (0029 uses it for goods delivered with an invoice).
-- Order: of the company (not_found), same customer (partner_mismatch), open (invalid_transition).
-- Project: given, else the order's; must be open. Location: given (not_found), else the default
-- warehouse (none -> invalid_event). Date: today.
CREATE FUNCTION app._create_delivery_note(
  p_customer_id uuid,
  p_lines jsonb,
  p_sales_order_id uuid,
  p_project_id uuid,
  p_location_id uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    o public.sales_orders%ROWTYPE;
    v_project uuid := p_project_id;
    v_location uuid;
    v_id uuid;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_sales_order_id IS NOT NULL THEN
      SELECT * INTO o FROM public.sales_orders x WHERE x.company_id = v_company AND x.id = p_sales_order_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF o.customer_id <> p_customer_id THEN
        RAISE EXCEPTION 'partner_mismatch';
      END IF;
      IF o.status <> 'open' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      v_project := coalesce(v_project, o.project_id);
    END IF;
    PERFORM app._require_open_project(v_project);
    IF p_location_id IS NOT NULL THEN
      SELECT l.id INTO v_location FROM public.locations l WHERE l.company_id = v_company AND l.id = p_location_id;
      IF v_location IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    ELSE
      SELECT l.id INTO v_location FROM public.locations l WHERE l.company_id = v_company AND l.is_default;
      IF v_location IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    PERFORM app._json_array(p_lines);
    INSERT INTO public.delivery_notes (company_id, customer_id, sales_order_id, project_id, delivery_date, location_id, created_by)
    VALUES (v_company, p_customer_id, p_sales_order_id, v_project, app.today(), v_location, app.current_user_id())
    RETURNING id INTO v_id;
    PERFORM app._insert_delivery_lines(v_id, p_sales_order_id, p_lines);
    RETURN v_id;
  END
  $$;

-- sales.manage. A draft delivery note (no number, no stock moved).
CREATE FUNCTION app.create_delivery_note(
  p_customer_id uuid,
  p_lines jsonb,
  p_sales_order_id uuid DEFAULT NULL,
  p_project_id uuid DEFAULT NULL,
  p_location_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('sales.manage');
    RETURN app._create_delivery_note(p_customer_id, p_lines, p_sales_order_id, p_project_id, p_location_id);
  END
  $$;

-- Internal: posts a draft delivery note (see the header comment (8)). Used by
-- app.post_delivery_note and by app.post_invoice (0029).
CREATE FUNCTION app._post_delivery_note(p_delivery_note_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    d public.delivery_notes%ROWTYPE;
    l public.delivery_note_lines%ROWTYPE;
    v_order_status app.sales_order_status;
    v_tracks boolean;
    v_project uuid;
    v_posted numeric(14,3);
    v_year integer;
    v_number integer;
    b record;
  BEGIN
    SELECT * INTO d FROM public.delivery_notes x WHERE x.company_id = v_company AND x.id = p_delivery_note_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF d.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.delivery_note_lines x WHERE x.company_id = v_company AND x.delivery_note_id = d.id) THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF d.delivery_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF d.sales_order_id IS NOT NULL THEN
      -- Lock order: document row -> its order (serialises two notes on one order).
      SELECT o.status INTO v_order_status FROM public.sales_orders o
       WHERE o.company_id = v_company AND o.id = d.sales_order_id FOR UPDATE;
      IF v_order_status <> 'open' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      IF EXISTS (
           SELECT 1
             FROM (SELECT x.sales_order_line_id AS ol, sum(x.qty_base) AS q
                     FROM public.delivery_note_lines x
                    WHERE x.company_id = v_company AND x.delivery_note_id = d.id AND x.sales_order_line_id IS NOT NULL
                    GROUP BY x.sales_order_line_id) t
             JOIN public.sales_order_lines s ON s.id = t.ol
            WHERE t.q + app._order_line_delivered(t.ol) > s.qty_base) THEN
        RAISE EXCEPTION 'over_delivered';
      END IF;
    END IF;
    PERFORM app._require_open_project(d.project_id);

    v_year := extract(year FROM d.delivery_date)::integer;
    v_number := app.next_document_number(v_company, 'delivery_note', v_year);

    FOR l IN SELECT * FROM public.delivery_note_lines x WHERE x.company_id = v_company AND x.delivery_note_id = d.id ORDER BY x.position LOOP
      v_project := CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE d.project_id END;
      SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = l.item_id;
      IF v_tracks THEN
        v_posted := 0;
        FOR b IN SELECT s.batch_id, s.qty_base FROM app.suggest_batches(l.item_id, d.location_id, l.qty_base) s LOOP
          PERFORM app._post_stock_movement(
            l.item_id, d.location_id, b.batch_id, 'delivery', b.qty_base, NULL,
            'delivery_note_line', l.id, v_project, now(), 0);
          v_posted := v_posted + b.qty_base;
        END LOOP;
        IF v_posted < l.qty_base THEN
          RAISE EXCEPTION 'insufficient_stock';
        END IF;
      ELSE
        PERFORM app._post_stock_movement(
          l.item_id, d.location_id, NULL, 'delivery', l.qty_base, NULL,
          'delivery_note_line', l.id, v_project, now(), 0);
      END IF;
    END LOOP;

    UPDATE public.delivery_notes
       SET status = 'posted', number = v_number, year = v_year, posted_by = app.current_user_id(), posted_at = now()
     WHERE id = d.id;
    RETURN v_number;
  END
  $$;

-- sales.post.
CREATE FUNCTION app.post_delivery_note(p_delivery_note_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('sales.post');
    RETURN app._post_delivery_note(p_delivery_note_id);
  END
  $$;

-- Internal: is the note on an invoice? Nothing can be before 0029, which restates it.
CREATE FUNCTION app._delivery_note_linked(p_delivery_note_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT false
  $$;

-- sales.post. posted -> cancelled: every delivery movement of its lines mirrored (source
-- 'delivery_note_line', the line); draft -> cancelled (nothing to mirror, no number). Blank reason
-- -> invalid_event; cancelled -> already_decided; on an invoice -> document_linked; project closed
-- -> project_closed; a mirror the stock no longer allows -> reversal_not_possible.
CREATE FUNCTION app.cancel_delivery_note(p_delivery_note_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    d public.delivery_notes%ROWTYPE;
    m record;
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    SELECT * INTO d FROM public.delivery_notes x WHERE x.company_id = v_company AND x.id = p_delivery_note_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF d.status = 'cancelled' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF d.status = 'posted' THEN
      IF app._delivery_note_linked(d.id) THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
      PERFORM app._require_open_project(d.project_id);
      FOR m IN
        SELECT sm.id, sm.source_id
          FROM public.stock_movements sm
         WHERE sm.company_id = v_company AND sm.source_type = 'delivery_note_line' AND sm.movement_type = 'delivery'
           AND sm.source_id IN (SELECT x.id FROM public.delivery_note_lines x WHERE x.company_id = v_company AND x.delivery_note_id = d.id)
         ORDER BY sm.seq
      LOOP
        PERFORM app._reverse_stock_movement(m.id, p_reason, 'delivery_note_line', m.source_id);
      END LOOP;
    END IF;
    UPDATE public.delivery_notes
       SET status = 'cancelled', cancel_reason = btrim(p_reason), cancelled_by = app.current_user_id(), cancelled_at = now()
     WHERE id = d.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.company_prices_include_vat() OWNER TO app_owner;
ALTER FUNCTION app.set_company_prices_include_vat(boolean) OWNER TO app_owner;
ALTER FUNCTION app._line_amounts(numeric, bigint, integer, boolean) OWNER TO app_owner;
ALTER FUNCTION app._rate_active(integer) OWNER TO app_owner;
ALTER FUNCTION app._sales_lines(jsonb, boolean, text[]) OWNER TO app_owner;
ALTER FUNCTION app._is_made_item(uuid) OWNER TO app_owner;
ALTER FUNCTION app._check_customer_project(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._write_quote_lines(uuid, boolean, jsonb) OWNER TO app_owner;
ALTER FUNCTION app._create_quote(uuid, jsonb, uuid, date) OWNER TO app_owner;
ALTER FUNCTION app.create_quote(uuid, jsonb, uuid, date) OWNER TO app_owner;
ALTER FUNCTION app.update_quote(uuid, jsonb, date) OWNER TO app_owner;
ALTER FUNCTION app.send_quote(uuid) OWNER TO app_owner;
ALTER FUNCTION app.refuse_quote(uuid) OWNER TO app_owner;
ALTER FUNCTION app.create_quote_from_estimate(uuid, uuid, numeric, integer, integer, uuid) OWNER TO app_owner;
ALTER FUNCTION app.quote_margin(uuid) OWNER TO app_owner;
ALTER FUNCTION app._insert_sales_order(uuid, uuid, uuid, boolean, app.sales_line[], uuid[]) OWNER TO app_owner;
ALTER FUNCTION app.accept_quote(uuid) OWNER TO app_owner;
ALTER FUNCTION app.create_sales_order(uuid, jsonb, uuid) OWNER TO app_owner;
ALTER FUNCTION app._sales_order_linked(uuid) OWNER TO app_owner;
ALTER FUNCTION app.close_sales_order(uuid) OWNER TO app_owner;
ALTER FUNCTION app.cancel_sales_order(uuid) OWNER TO app_owner;
ALTER FUNCTION app._order_line_delivered(uuid) OWNER TO app_owner;
ALTER FUNCTION app._order_line_invoiced(uuid) OWNER TO app_owner;
ALTER FUNCTION app.order_progress(uuid) OWNER TO app_owner;
ALTER FUNCTION app._insert_delivery_lines(uuid, uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app._create_delivery_note(uuid, jsonb, uuid, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.create_delivery_note(uuid, jsonb, uuid, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._post_delivery_note(uuid) OWNER TO app_owner;
ALTER FUNCTION app.post_delivery_note(uuid) OWNER TO app_owner;
ALTER FUNCTION app._delivery_note_linked(uuid) OWNER TO app_owner;
ALTER FUNCTION app.cancel_delivery_note(uuid, text) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.company_prices_include_vat() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_company_prices_include_vat(boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._line_amounts(numeric, bigint, integer, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._rate_active(integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._sales_lines(jsonb, boolean, text[]) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._is_made_item(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._check_customer_project(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._write_quote_lines(uuid, boolean, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._create_quote(uuid, jsonb, uuid, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.create_quote(uuid, jsonb, uuid, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.update_quote(uuid, jsonb, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.send_quote(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.refuse_quote(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.create_quote_from_estimate(uuid, uuid, numeric, integer, integer, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.quote_margin(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._insert_sales_order(uuid, uuid, uuid, boolean, app.sales_line[], uuid[]) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.accept_quote(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.create_sales_order(uuid, jsonb, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._sales_order_linked(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.close_sales_order(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.cancel_sales_order(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._order_line_delivered(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._order_line_invoiced(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.order_progress(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._insert_delivery_lines(uuid, uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._create_delivery_note(uuid, jsonb, uuid, uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.create_delivery_note(uuid, jsonb, uuid, uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._post_delivery_note(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.post_delivery_note(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._delivery_note_linked(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.cancel_delivery_note(uuid, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.company_prices_include_vat() TO app_user;
GRANT EXECUTE ON FUNCTION app.set_company_prices_include_vat(boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app.create_quote(uuid, jsonb, uuid, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.update_quote(uuid, jsonb, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.send_quote(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.refuse_quote(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.create_quote_from_estimate(uuid, uuid, numeric, integer, integer, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.quote_margin(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.accept_quote(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.create_sales_order(uuid, jsonb, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.close_sales_order(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.cancel_sales_order(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.order_progress(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.create_delivery_note(uuid, jsonb, uuid, uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.post_delivery_note(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.cancel_delivery_note(uuid, text) TO app_user;
