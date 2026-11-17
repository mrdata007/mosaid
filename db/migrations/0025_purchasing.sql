-- 0025: buying — purchase orders and receipts (Plan 3 Task 7, design D2, D3).
--
-- Purchase order  draft -> sent (numbered, series 'purchase_order', year of the order date) ->
--                 closed / cancelled (a draft may be cancelled too, it keeps no number). Posts nothing.
-- Receipt         draft -> posted (numbered, series 'receipt', year of the RECEIPT DATE) -> cancelled
--                 (a draft may be cancelled too). Posting writes one `receipt` movement per line through
--                 app._post_stock_movement: the TTC line total and the VAT part AS PRINTED (never
--                 recomputed); the ledger value follows the company basis. source_type 'receipt_line'
--                 (a system type, 0022), source_id = the line. Never a project (D2: stock is not a job
--                 cost until used or delivered). Cancelling mirrors every movement
--                 (app._reverse_stock_movement); refused when a confirmed supplier invoice is matched
--                 to the receipt (document_linked; the link is added by 0026).
--
-- Drafting (purchases.draft, shop-safe): the shop phone sends items and quantities, NEVER a price
-- (a price key -> invalid_event). It never fails on content: an unknown supplier / item / unit / PO
-- line or a bad quantity is stored as NULL with needs_check and the first reason. Idempotent on
-- client_event_id; returns only the id; the drafting role cannot read it back (purchases.view).
-- An unknown ai_proposal_id is NOT content (it is the system's own link) -> not_found, as in 0011.
-- A line without a unit takes the item's base unit. The receipt takes the default warehouse and
-- today's date; a manager changes them with app.update_receipt_draft (purchases.manage), which
-- validates strictly and clears needs_check (a person has now looked at it).
--
-- Posting (purchases.post) checks: draft (already_decided), supplier and location set (invalid_event),
-- date not in the future (invalid_date), at least one line (empty_document), each line an item
-- (invalid_event), a quantity > 0 (invalid_quantity) and a conversion (no_conversion), a price of
-- its own or from its PO line pro rata (price_required: round(PO total x qty_base / PO qty_base),
-- same for the VAT), a batch number when the item tracks batches (batch_required; the batch row is
-- found or created from number + expiry), no batch on an item that does not (invalid_event). The PO,
-- when given, must be sent or closed (invalid_transition).
--
-- app.tg_posted_immutable(): generic BEFORE trigger for this and later documents.
--   header mode  TG_ARGV = ('header', '<draft statuses, comma separated>', <allowed columns>...)
--                once the stored status is not a draft status: DELETE -> immutable_row; UPDATE may
--                change only the allowed columns and never back to a draft status.
--   lines mode   TG_ARGV = ('lines', '<header table>', '<fk column>', '<draft statuses>', <allowed>...)
--                when the header is not in a draft status: INSERT / DELETE -> immutable_row; UPDATE
--                may change only the allowed columns.
--   Fires for every role, app_owner included. Posting functions update the lines BEFORE flipping
--   the header status.
--
-- Lock order: document row -> number counter -> item_costs -> stock_levels.

-- ---------------------------------------------------------------------------------------------
-- 1. Permissions and templates
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES
  ('purchases.draft',  '{}', true),
  ('purchases.view',   '{purchase_prices.view,partners.view}', false),
  ('purchases.manage', '{purchases.view}', false),
  ('purchases.post',   '{purchases.manage,stock.post}', false);

-- Buying sits on admin (it shows purchase prices, which office does not see) [Ali question 2].
INSERT INTO public.template_role_permissions (template_key, permission_code) VALUES
  ('admin',     'purchases.draft'),
  ('admin',     'purchases.view'),
  ('admin',     'purchases.manage'),
  ('admin',     'purchases.post'),
  ('office',    'purchases.draft'),
  ('warehouse', 'purchases.draft');

-- ---------------------------------------------------------------------------------------------
-- 2. Generic posted-document guard
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.tg_posted_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_mode text := TG_ARGV[0];
    v_drafts text[];
    v_allowed text[] := '{}';
    v_status text;
    v_new_status text;
    v_fk_old uuid;
    v_fk_new uuid;
    i integer;
  BEGIN
    IF v_mode = 'header' THEN
      v_drafts := string_to_array(TG_ARGV[1], ',');
      FOR i IN 2 .. TG_NARGS - 1 LOOP
        v_allowed := v_allowed || TG_ARGV[i];
      END LOOP;
      v_status := to_jsonb(OLD) ->> 'status';
      IF v_status = ANY (v_drafts) THEN
        RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
      END IF;
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'immutable_row';
      END IF;
      v_new_status := to_jsonb(NEW) ->> 'status';
      IF v_new_status = ANY (v_drafts) OR (to_jsonb(NEW) - v_allowed) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed) THEN
        RAISE EXCEPTION 'immutable_row';
      END IF;
      RETURN NEW;
    END IF;

    IF v_mode = 'lines' THEN
      v_drafts := string_to_array(TG_ARGV[3], ',');
      FOR i IN 4 .. TG_NARGS - 1 LOOP
        v_allowed := v_allowed || TG_ARGV[i];
      END LOOP;
      IF TG_OP IN ('UPDATE', 'DELETE') THEN
        v_fk_old := (to_jsonb(OLD) ->> TG_ARGV[2])::uuid;
        EXECUTE format('SELECT status::text FROM public.%I WHERE id = $1', TG_ARGV[1]) INTO v_status USING v_fk_old;
        IF NOT (v_status = ANY (v_drafts)) AND (
             TG_OP = 'DELETE'
             OR (to_jsonb(NEW) - v_allowed) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed)) THEN
          RAISE EXCEPTION 'immutable_row';
        END IF;
      END IF;
      IF TG_OP IN ('INSERT', 'UPDATE') THEN
        v_fk_new := (to_jsonb(NEW) ->> TG_ARGV[2])::uuid;
        IF TG_OP = 'INSERT' OR v_fk_new IS DISTINCT FROM v_fk_old THEN
          EXECUTE format('SELECT status::text FROM public.%I WHERE id = $1', TG_ARGV[1]) INTO v_status USING v_fk_new;
          IF NOT (v_status = ANY (v_drafts)) THEN
            RAISE EXCEPTION 'immutable_row';
          END IF;
        END IF;
      END IF;
      RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END IF;

    RAISE EXCEPTION 'tg_posted_immutable: bad mode %', v_mode;
  END
  $$;
ALTER FUNCTION app.tg_posted_immutable() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_posted_immutable() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 3. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TYPE app.po_status AS ENUM ('draft', 'sent', 'closed', 'cancelled');
CREATE TYPE app.receipt_status AS ENUM ('draft', 'posted', 'cancelled');
ALTER TYPE app.po_status OWNER TO app_owner;
ALTER TYPE app.receipt_status OWNER TO app_owner;

-- receipt_lines.batch_id points at (company_id, item_id, batch id).
CREATE TABLE public.purchase_orders (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES public.companies (id),
  number        integer CHECK (number >= 1),
  year          integer,
  supplier_id   uuid NOT NULL,
  status        app.po_status NOT NULL DEFAULT 'draft',
  order_date    date,
  expected_date date,
  note          text,
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, year, number),
  CHECK ((number IS NULL) = (year IS NULL)),
  CHECK ((number IS NULL) = (order_date IS NULL)),
  CHECK (status <> 'draft' OR number IS NULL),
  CHECK (status NOT IN ('sent', 'closed') OR number IS NOT NULL),
  FOREIGN KEY (company_id, supplier_id) REFERENCES public.suppliers (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);

CREATE TABLE public.purchase_order_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  purchase_order_id   uuid NOT NULL,
  position            integer NOT NULL CHECK (position >= 1),
  item_id             uuid NOT NULL,
  unit_id             uuid NOT NULL,
  qty                 numeric(14,3) NOT NULL CHECK (qty > 0),
  qty_base            numeric(14,3) NOT NULL CHECK (qty_base > 0),
  line_total_centimes bigint NOT NULL CHECK (line_total_centimes >= 0),
  vat_centimes        bigint NOT NULL CHECK (vat_centimes >= 0),
  CHECK (vat_centimes <= line_total_centimes),
  UNIQUE (company_id, id),
  UNIQUE (purchase_order_id, position),
  FOREIGN KEY (company_id, purchase_order_id) REFERENCES public.purchase_orders (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, unit_id) REFERENCES public.units (company_id, id)
);

CREATE TABLE public.receipts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL REFERENCES public.companies (id),
  number            integer CHECK (number >= 1),
  year              integer,
  supplier_id       uuid,
  purchase_order_id uuid,
  status            app.receipt_status NOT NULL DEFAULT 'draft',
  receipt_date      date NOT NULL,
  supplier_ref      text,
  location_id       uuid,
  photo_path        text,
  ai_proposal_id    uuid,
  client_event_id   uuid,
  needs_check       boolean NOT NULL DEFAULT false,
  check_reason      text,
  drafted_by        uuid NOT NULL,
  drafted_at        timestamptz NOT NULL DEFAULT now(),
  posted_by         uuid,
  posted_at         timestamptz,
  cancel_reason     text,
  cancelled_by      uuid,
  cancelled_at      timestamptz,
  UNIQUE (company_id, id),
  UNIQUE (company_id, client_event_id),
  UNIQUE (company_id, year, number),
  CHECK (needs_check = (check_reason IS NOT NULL)),
  CHECK ((number IS NULL) = (year IS NULL)),
  CHECK ((number IS NULL) = (posted_by IS NULL AND posted_at IS NULL)),
  CHECK (status <> 'draft' OR number IS NULL),
  CHECK (status <> 'posted' OR (number IS NOT NULL AND supplier_id IS NOT NULL AND location_id IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL AND cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL)),
  CHECK (cancel_reason IS NULL OR btrim(cancel_reason) <> ''),
  FOREIGN KEY (company_id, supplier_id) REFERENCES public.suppliers (company_id, id),
  FOREIGN KEY (company_id, purchase_order_id) REFERENCES public.purchase_orders (company_id, id),
  FOREIGN KEY (company_id, location_id) REFERENCES public.locations (company_id, id),
  FOREIGN KEY (company_id, ai_proposal_id) REFERENCES public.ai_proposals (company_id, id),
  FOREIGN KEY (company_id, drafted_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, posted_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, cancelled_by) REFERENCES public.memberships (company_id, user_id)
);

-- Draft lines may hold what the phone sent even when it is not usable yet (NULL item / unit /
-- qty_base); posting refuses such lines. qty is what was typed, qty_base the converted quantity.
CREATE TABLE public.receipt_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  receipt_id          uuid NOT NULL,
  position            integer NOT NULL CHECK (position >= 1),
  item_id             uuid,
  description         text,
  unit_id             uuid,
  qty                 numeric(14,3),
  qty_base            numeric(14,3) CHECK (qty_base > 0),
  batch_number        text CHECK (batch_number IS NULL OR btrim(batch_number) <> ''),
  expiry_date         date,
  batch_id            uuid,
  line_total_centimes bigint CHECK (line_total_centimes >= 0),
  vat_centimes        bigint CHECK (vat_centimes >= 0),
  po_line_id          uuid,
  stock_movement_id   uuid REFERENCES public.stock_movements (id),
  CHECK ((line_total_centimes IS NULL) = (vat_centimes IS NULL)),
  CHECK (vat_centimes <= line_total_centimes),
  UNIQUE (company_id, id),
  UNIQUE (receipt_id, position),
  FOREIGN KEY (company_id, receipt_id) REFERENCES public.receipts (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, unit_id) REFERENCES public.units (company_id, id),
  FOREIGN KEY (company_id, item_id, batch_id) REFERENCES public.batches (company_id, item_id, id),
  FOREIGN KEY (company_id, po_line_id) REFERENCES public.purchase_order_lines (company_id, id)
);
CREATE INDEX receipt_lines_po_line_idx ON public.receipt_lines (company_id, po_line_id) WHERE po_line_id IS NOT NULL;

ALTER TABLE public.purchase_orders OWNER TO app_owner;
ALTER TABLE public.purchase_order_lines OWNER TO app_owner;
ALTER TABLE public.receipts OWNER TO app_owner;
ALTER TABLE public.receipt_lines OWNER TO app_owner;

CREATE TRIGGER purchase_orders_immutable BEFORE UPDATE OR DELETE ON public.purchase_orders
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('header', 'draft', 'status');
CREATE TRIGGER purchase_order_lines_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.purchase_order_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('lines', 'purchase_orders', 'purchase_order_id', 'draft');
CREATE TRIGGER receipts_immutable BEFORE UPDATE OR DELETE ON public.receipts
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('header', 'draft', 'status', 'cancel_reason', 'cancelled_by', 'cancelled_at');
CREATE TRIGGER receipt_lines_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.receipt_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('lines', 'receipts', 'receipt_id', 'draft');

ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.receipt_lines ENABLE ROW LEVEL SECURITY;

CREATE POLICY purchase_orders_select ON public.purchase_orders FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('purchases.view')));
CREATE POLICY purchase_order_lines_select ON public.purchase_order_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('purchases.view')));
CREATE POLICY receipts_select ON public.receipts FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('purchases.view')));
CREATE POLICY receipt_lines_select ON public.receipt_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('purchases.view')));
GRANT SELECT ON public.purchase_orders, public.purchase_order_lines, public.receipts, public.receipt_lines TO app_user;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.purchase_orders
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.purchase_order_lines
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.receipts
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.receipt_lines
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- 4. Purchase orders
-- ---------------------------------------------------------------------------------------------

-- Internal: strict PO lines. Keys item_id, unit_id, qty, line_total_centimes, vat_centimes, all
-- required. Item / unit of another company -> not_found; qty <= 0 -> invalid_quantity; amounts < 0
-- or VAT above the total -> invalid_amount.
CREATE FUNCTION app._insert_po_lines(p_po_id uuid, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    l jsonb;
    pos integer := 0;
    v_item uuid;
    v_unit uuid;
    v_qty numeric;
    v_qty_base numeric(14,3);
    v_total bigint;
    v_vat bigint;
  BEGIN
    PERFORM app._json_array(p_lines);
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      PERFORM app._json_keys(l, ARRAY['item_id', 'unit_id', 'qty', 'line_total_centimes', 'vat_centimes']);
      v_item := app._j_uuid(l, 'item_id');
      v_unit := app._j_uuid(l, 'unit_id');
      v_qty := app._j_num(l, 'qty');
      v_total := app._j_bigint(l, 'line_total_centimes');
      v_vat := app._j_bigint(l, 'vat_centimes');
      IF v_item IS NULL OR v_unit IS NULL OR v_qty IS NULL OR v_total IS NULL OR v_vat IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = v_item)
         OR NOT EXISTS (SELECT 1 FROM public.units u WHERE u.company_id = v_company AND u.id = v_unit) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_qty <= 0 OR v_qty >= 100000000000 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_qty_base := app.to_base_qty(v_item, v_unit, v_qty);
      IF v_qty_base <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      IF v_total < 0 OR v_vat < 0 OR v_vat > v_total THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
      INSERT INTO public.purchase_order_lines (company_id, purchase_order_id, position, item_id, unit_id, qty, qty_base,
                                               line_total_centimes, vat_centimes)
      VALUES (v_company, p_po_id, pos, v_item, v_unit, v_qty, v_qty_base, v_total, v_vat);
    END LOOP;
  END
  $$;

-- purchases.manage. A draft PO (no number). Supplier of another company -> not_found.
CREATE FUNCTION app.create_purchase_order(p_supplier_id uuid, p_lines jsonb, p_expected_date date DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.company_id = v_company AND s.id = p_supplier_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._json_array(p_lines);
    INSERT INTO public.purchase_orders (company_id, supplier_id, expected_date, created_by)
    VALUES (v_company, p_supplier_id, p_expected_date, app.current_user_id())
    RETURNING id INTO v_id;
    PERFORM app._insert_po_lines(v_id, p_lines);
    RETURN v_id;
  END
  $$;

-- purchases.manage. Replaces the lines and the expected date of a draft PO; not a draft ->
-- invalid_transition.
CREATE FUNCTION app.update_purchase_order(p_po_id uuid, p_lines jsonb, p_expected_date date) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.po_status;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    v_company := app.current_company_id();
    SELECT p.status INTO v_status FROM public.purchase_orders p WHERE p.company_id = v_company AND p.id = p_po_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'draft' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    PERFORM app._json_array(p_lines);
    DELETE FROM public.purchase_order_lines WHERE company_id = v_company AND purchase_order_id = p_po_id;
    PERFORM app._insert_po_lines(p_po_id, p_lines);
    UPDATE public.purchase_orders SET expected_date = p_expected_date
     WHERE id = p_po_id AND expected_date IS DISTINCT FROM p_expected_date;
  END
  $$;

-- purchases.manage. draft -> sent: order date = today, number from 'purchase_order' (year of the
-- order date). Not a draft -> already_decided; no line -> empty_document.
CREATE FUNCTION app.send_purchase_order(p_po_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.po_status;
    v_date date;
    v_year integer;
    v_number integer;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    v_company := app.current_company_id();
    SELECT p.status INTO v_status FROM public.purchase_orders p WHERE p.company_id = v_company AND p.id = p_po_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.purchase_order_lines l WHERE l.company_id = v_company AND l.purchase_order_id = p_po_id) THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    v_date := app.today();
    v_year := extract(year FROM v_date)::integer;
    v_number := app.next_document_number(v_company, 'purchase_order', v_year);
    UPDATE public.purchase_orders
       SET status = 'sent', number = v_number, year = v_year, order_date = v_date
     WHERE id = p_po_id;
    RETURN v_number;
  END
  $$;

-- purchases.manage. sent -> closed (nothing more expected). Otherwise invalid_transition.
CREATE FUNCTION app.close_purchase_order(p_po_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status app.po_status;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    SELECT p.status INTO v_status FROM public.purchase_orders p
     WHERE p.company_id = app.current_company_id() AND p.id = p_po_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'sent' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    UPDATE public.purchase_orders SET status = 'closed' WHERE id = p_po_id;
  END
  $$;

-- purchases.manage. draft / sent -> cancelled. Receipts already posted stay posted.
CREATE FUNCTION app.cancel_purchase_order(p_po_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status app.po_status;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    SELECT p.status INTO v_status FROM public.purchase_orders p
     WHERE p.company_id = app.current_company_id() AND p.id = p_po_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status NOT IN ('draft', 'sent') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    UPDATE public.purchase_orders SET status = 'cancelled' WHERE id = p_po_id;
  END
  $$;

-- purchases.view. Per PO line: ordered, received on POSTED receipts, remaining (ordered - received;
-- negative when more was received than ordered).
CREATE FUNCTION app.po_remaining(p_po_id uuid)
  RETURNS TABLE (po_line_id uuid, item_id uuid, ordered_qty_base numeric, received_qty_base numeric, remaining_qty_base numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('purchases.view');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.purchase_orders p WHERE p.company_id = v_company AND p.id = p_po_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY
      SELECT pl.id, pl.item_id, pl.qty_base::numeric, coalesce(r.qty, 0)::numeric(14,3)::numeric,
             (pl.qty_base - coalesce(r.qty, 0))::numeric(14,3)::numeric
        FROM public.purchase_order_lines pl
        LEFT JOIN LATERAL (
          SELECT sum(rl.qty_base) AS qty
            FROM public.receipt_lines rl
            JOIN public.receipts rc ON rc.id = rl.receipt_id
           WHERE rl.company_id = v_company AND rl.po_line_id = pl.id AND rc.status = 'posted'
        ) r ON true
       WHERE pl.company_id = v_company AND pl.purchase_order_id = p_po_id
       ORDER BY pl.position;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Receipts
-- ---------------------------------------------------------------------------------------------

-- Internal: inserts receipt lines from p_lines. p_strict = a manager's edit (prices allowed; any
-- problem raises), otherwise a shop draft (no price key; content problems become NULLs and the
-- first reason is returned). Keys: item_id, description, unit_id, qty, batch_number, expiry_date,
-- po_line_id (+ line_total_centimes, vat_centimes when strict). A wrong json type is always
-- invalid_event.
CREATE FUNCTION app._insert_receipt_lines(p_receipt_id uuid, p_po_id uuid, p_lines jsonb, p_strict boolean) RETURNS text
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    l jsonb;
    pos integer := 0;
    v_reason text;
    v_item uuid;
    v_unit uuid;
    v_qty numeric;
    v_qty_base numeric(14,3);
    v_po_line uuid;
    v_total bigint;
    v_vat bigint;
    v_desc text;
    v_batch text;
    v_expiry date;
    v_note text;
  BEGIN
    PERFORM app._json_array(p_lines);
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      v_note := NULL;
      PERFORM app._json_keys(l,
        ARRAY['item_id', 'description', 'unit_id', 'qty', 'batch_number', 'expiry_date', 'po_line_id']
        || CASE WHEN p_strict THEN ARRAY['line_total_centimes', 'vat_centimes'] ELSE '{}'::text[] END);
      v_item := app._j_uuid(l, 'item_id');
      v_unit := app._j_uuid(l, 'unit_id');
      v_qty := app._j_num(l, 'qty');
      v_desc := app._j_text(l, 'description');
      v_batch := app._j_text(l, 'batch_number');
      v_expiry := app._j_date(l, 'expiry_date');
      v_po_line := app._j_uuid(l, 'po_line_id');
      v_total := app._j_bigint(l, 'line_total_centimes');
      v_vat := app._j_bigint(l, 'vat_centimes');

      IF v_item IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = v_item) THEN
        IF p_strict THEN RAISE EXCEPTION 'not_found'; END IF;
        v_item := NULL;
        v_note := 'unknown_item';
      END IF;
      IF v_item IS NULL THEN
        IF p_strict THEN RAISE EXCEPTION 'invalid_event'; END IF;
        v_note := coalesce(v_note, 'unknown_item');
      END IF;
      IF v_unit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.units u WHERE u.company_id = v_company AND u.id = v_unit) THEN
        IF p_strict THEN RAISE EXCEPTION 'not_found'; END IF;
        v_unit := NULL;
        v_note := coalesce(v_note, 'unknown_unit');
      END IF;
      IF v_unit IS NULL AND v_item IS NOT NULL THEN
        SELECT i.base_unit_id INTO v_unit FROM public.items i WHERE i.company_id = v_company AND i.id = v_item;
      END IF;
      IF v_qty IS NULL OR v_qty <= 0 OR v_qty >= 100000000000 THEN
        IF p_strict THEN RAISE EXCEPTION 'invalid_quantity'; END IF;
        v_qty := NULL;
        v_note := coalesce(v_note, 'invalid_qty');
      END IF;
      v_qty_base := NULL;
      IF v_item IS NOT NULL AND v_unit IS NOT NULL AND v_qty IS NOT NULL THEN
        BEGIN
          v_qty_base := app.to_base_qty(v_item, v_unit, v_qty);
          IF v_qty_base <= 0 THEN
            v_qty_base := NULL;
            IF p_strict THEN RAISE EXCEPTION 'invalid_quantity'; END IF;
            v_note := coalesce(v_note, 'invalid_qty');
          END IF;
        EXCEPTION WHEN raise_exception THEN
          IF p_strict OR SQLERRM <> 'no_conversion' THEN RAISE; END IF;
          v_qty_base := NULL;
          v_note := coalesce(v_note, 'no_conversion');
        END;
      END IF;
      IF v_po_line IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM public.purchase_order_lines pl
            WHERE pl.company_id = v_company AND pl.id = v_po_line AND pl.purchase_order_id = p_po_id
              AND pl.item_id IS NOT DISTINCT FROM coalesce(v_item, pl.item_id)) THEN
        IF p_strict THEN RAISE EXCEPTION 'invalid_event'; END IF;
        v_po_line := NULL;
        v_note := coalesce(v_note, 'unknown_po_line');
      END IF;
      IF (v_total IS NULL) <> (v_vat IS NULL) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF v_total IS NOT NULL AND (v_total < 0 OR v_vat < 0 OR v_vat > v_total) THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;

      INSERT INTO public.receipt_lines (company_id, receipt_id, position, item_id, description, unit_id, qty, qty_base,
                                        batch_number, expiry_date, line_total_centimes, vat_centimes, po_line_id)
      VALUES (v_company, p_receipt_id, pos, v_item, v_desc, v_unit, v_qty, v_qty_base,
              v_batch, v_expiry, v_total, v_vat, v_po_line);
      v_reason := coalesce(v_reason, v_note);
    END LOOP;
    RETURN v_reason;
  END
  $$;

-- purchases.draft (shop-safe). See the header comment. Returns only the id.
CREATE FUNCTION app.draft_receipt(
  p_client_event_id uuid,
  p_supplier_id uuid,
  p_photo_path text,
  p_ai_proposal_id uuid,
  p_lines jsonb,
  p_purchase_order_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_supplier uuid;
    v_po uuid;
    v_po_supplier uuid;
    v_location uuid;
    v_reason text;
    v_line_reason text;
  BEGIN
    PERFORM app.require_permission('purchases.draft');
    v_company := app.current_company_id();
    IF p_client_event_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT r.id INTO v_id FROM public.receipts r WHERE r.company_id = v_company AND r.client_event_id = p_client_event_id;
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;
    PERFORM app._json_array(p_lines);
    IF p_ai_proposal_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.ai_proposals a WHERE a.company_id = v_company AND a.id = p_ai_proposal_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    SELECT s.id INTO v_supplier FROM public.suppliers s WHERE s.company_id = v_company AND s.id = p_supplier_id;
    IF p_purchase_order_id IS NOT NULL THEN
      SELECT p.id, p.supplier_id INTO v_po, v_po_supplier
        FROM public.purchase_orders p WHERE p.company_id = v_company AND p.id = p_purchase_order_id;
    END IF;
    IF v_supplier IS NULL AND p_supplier_id IS NULL AND v_po IS NOT NULL THEN
      v_supplier := v_po_supplier;
    END IF;
    IF v_supplier IS NULL THEN
      v_reason := 'no_supplier';
    ELSIF p_purchase_order_id IS NOT NULL AND v_po IS NULL THEN
      v_reason := 'unknown_po';
    ELSIF v_po IS NOT NULL AND v_po_supplier <> v_supplier THEN
      v_reason := 'partner_mismatch';
    END IF;
    SELECT l.id INTO v_location FROM public.locations l WHERE l.company_id = v_company AND l.is_default;

    INSERT INTO public.receipts (company_id, supplier_id, purchase_order_id, receipt_date, location_id, photo_path,
                                 ai_proposal_id, client_event_id, needs_check, check_reason, drafted_by)
    VALUES (v_company, v_supplier, v_po, app.today(), v_location, nullif(btrim(p_photo_path), ''),
            p_ai_proposal_id, p_client_event_id, v_reason IS NOT NULL, v_reason, app.current_user_id())
    ON CONFLICT (company_id, client_event_id) DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      SELECT r.id INTO v_id FROM public.receipts r WHERE r.company_id = v_company AND r.client_event_id = p_client_event_id;
      RETURN v_id;
    END IF;

    v_line_reason := app._insert_receipt_lines(v_id, v_po, p_lines, false);
    IF v_reason IS NULL AND v_line_reason IS NOT NULL THEN
      UPDATE public.receipts SET needs_check = true, check_reason = v_line_reason WHERE id = v_id;
    END IF;
    RETURN v_id;
  END
  $$;

-- purchases.manage. Header keys: supplier_id, receipt_date, location_id, supplier_ref,
-- purchase_order_id (a key given with null clears it; receipt_date cannot be null). p_lines NULL
-- keeps the lines; an array replaces them (strict, prices allowed). Not a draft -> already_decided.
-- Clears needs_check.
CREATE FUNCTION app.update_receipt_draft(p_receipt_id uuid, p_header jsonb, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    r public.receipts%ROWTYPE;
    v_date date;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    v_company := app.current_company_id();
    SELECT * INTO r FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = p_receipt_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._json_keys(coalesce(p_header, '{}'::jsonb),
      ARRAY['supplier_id', 'receipt_date', 'location_id', 'supplier_ref', 'purchase_order_id']);
    p_header := coalesce(p_header, '{}'::jsonb);

    IF p_header ? 'supplier_id' THEN
      v_id := app._j_uuid(p_header, 'supplier_id');
      IF v_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.company_id = v_company AND s.id = v_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      r.supplier_id := v_id;
    END IF;
    IF p_header ? 'receipt_date' THEN
      v_date := app._j_date(p_header, 'receipt_date');
      IF v_date IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF v_date > app.today() THEN
        RAISE EXCEPTION 'invalid_date';
      END IF;
      r.receipt_date := v_date;
    END IF;
    IF p_header ? 'location_id' THEN
      v_id := app._j_uuid(p_header, 'location_id');
      IF v_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.locations l WHERE l.company_id = v_company AND l.id = v_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      r.location_id := v_id;
    END IF;
    IF p_header ? 'supplier_ref' THEN
      r.supplier_ref := app._j_text(p_header, 'supplier_ref');
    END IF;
    IF p_header ? 'purchase_order_id' THEN
      v_id := app._j_uuid(p_header, 'purchase_order_id');
      IF v_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.purchase_orders p WHERE p.company_id = v_company AND p.id = v_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      r.purchase_order_id := v_id;
    END IF;

    IF p_lines IS NOT NULL THEN
      PERFORM app._json_array(p_lines);
      DELETE FROM public.receipt_lines WHERE company_id = v_company AND receipt_id = p_receipt_id;
      PERFORM app._insert_receipt_lines(p_receipt_id, r.purchase_order_id, p_lines, true);
    END IF;

    UPDATE public.receipts
       SET supplier_id = r.supplier_id, receipt_date = r.receipt_date, location_id = r.location_id,
           supplier_ref = r.supplier_ref, purchase_order_id = r.purchase_order_id,
           needs_check = false, check_reason = NULL
     WHERE id = p_receipt_id;
  END
  $$;

-- Internal: posts a draft receipt (the checks of the header comment). Used by app.post_receipt
-- and by app.confirm_supplier_invoice (0026) for goods received on the spot.
CREATE FUNCTION app._post_receipt(p_receipt_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    r public.receipts%ROWTYPE;
    l public.receipt_lines%ROWTYPE;
    pl public.purchase_order_lines%ROWTYPE;
    v_po_status app.po_status;
    v_tracks boolean;
    v_qty_base numeric(14,3);
    v_total bigint;
    v_vat bigint;
    v_year integer;
    v_number integer;
    v_batch uuid;
    v_move uuid;
    v_n integer := 0;
  BEGIN
    SELECT * INTO r FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = p_receipt_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.supplier_id IS NULL OR r.location_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF r.receipt_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF r.purchase_order_id IS NOT NULL THEN
      SELECT p.status INTO v_po_status FROM public.purchase_orders p WHERE p.company_id = v_company AND p.id = r.purchase_order_id;
      IF v_po_status NOT IN ('sent', 'closed') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    END IF;

    -- Pass 1: check every line, fill in its base quantity and its price.
    FOR l IN SELECT * FROM public.receipt_lines x WHERE x.company_id = v_company AND x.receipt_id = r.id ORDER BY x.position LOOP
      v_n := v_n + 1;
      IF l.item_id IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF l.qty IS NULL OR l.qty <= 0 OR l.unit_id IS NULL THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_qty_base := app.to_base_qty(l.item_id, l.unit_id, l.qty);
      IF v_qty_base <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_total := l.line_total_centimes;
      v_vat := l.vat_centimes;
      IF v_total IS NULL THEN
        IF l.po_line_id IS NULL THEN
          RAISE EXCEPTION 'price_required';
        END IF;
        SELECT * INTO pl FROM public.purchase_order_lines x WHERE x.company_id = v_company AND x.id = l.po_line_id;
        IF pl.purchase_order_id IS DISTINCT FROM r.purchase_order_id OR pl.item_id <> l.item_id THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        v_total := round(pl.line_total_centimes * v_qty_base / pl.qty_base)::bigint;
        v_vat := round(pl.vat_centimes * v_qty_base / pl.qty_base)::bigint;
      END IF;
      SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = l.item_id;
      IF v_tracks AND l.batch_number IS NULL THEN
        RAISE EXCEPTION 'batch_required';
      END IF;
      IF NOT v_tracks AND l.batch_number IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      UPDATE public.receipt_lines
         SET qty_base = v_qty_base, line_total_centimes = v_total, vat_centimes = v_vat
       WHERE id = l.id;
    END LOOP;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;

    -- Number (lock order: document row -> counter -> item_costs).
    v_year := extract(year FROM r.receipt_date)::integer;
    v_number := app.next_document_number(v_company, 'receipt', v_year);

    -- Pass 2: post.
    FOR l IN SELECT * FROM public.receipt_lines x WHERE x.company_id = v_company AND x.receipt_id = r.id ORDER BY x.position LOOP
      v_batch := NULL;
      IF l.batch_number IS NOT NULL THEN
        INSERT INTO public.batches (company_id, item_id, batch_number, expiry_date)
        VALUES (v_company, l.item_id, l.batch_number, l.expiry_date)
        ON CONFLICT (company_id, item_id, batch_number) DO NOTHING;
        SELECT b.id INTO v_batch FROM public.batches b
         WHERE b.company_id = v_company AND b.item_id = l.item_id AND b.batch_number = l.batch_number;
      END IF;
      v_move := app._post_stock_movement(
        l.item_id, r.location_id, v_batch, 'receipt', l.qty_base, l.line_total_centimes,
        'receipt_line', l.id, NULL, now(), l.vat_centimes);
      UPDATE public.receipt_lines SET batch_id = v_batch, stock_movement_id = v_move WHERE id = l.id;
    END LOOP;

    UPDATE public.receipts
       SET status = 'posted', number = v_number, year = v_year, posted_by = app.current_user_id(), posted_at = now(),
           needs_check = false, check_reason = NULL
     WHERE id = r.id;
    IF r.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = r.ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN v_number;
  END
  $$;

-- purchases.post.
CREATE FUNCTION app.post_receipt(p_receipt_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('purchases.post');
    RETURN app._post_receipt(p_receipt_id);
  END
  $$;

-- Internal: is a confirmed supplier invoice matched to this receipt? Nothing can be before 0026,
-- which restates it.
CREATE FUNCTION app._receipt_linked(p_receipt_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT false
  $$;

-- purchases.post. posted -> cancelled: every movement mirrored (source 'receipt_line', the line);
-- draft -> cancelled (nothing to mirror, no number). Blank reason -> invalid_event; cancelled ->
-- already_decided; matched to a confirmed supplier invoice -> document_linked. A mirror the stock
-- no longer allows -> insufficient_stock / reversal_not_possible (from app._reverse_stock_movement).
CREATE FUNCTION app.cancel_receipt(p_receipt_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    r public.receipts%ROWTYPE;
    l record;
  BEGIN
    PERFORM app.require_permission('purchases.post');
    v_company := app.current_company_id();
    SELECT * INTO r FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = p_receipt_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF r.status = 'cancelled' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.status = 'posted' THEN
      IF app._receipt_linked(r.id) THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
      FOR l IN
        SELECT x.id, x.stock_movement_id FROM public.receipt_lines x
         WHERE x.company_id = v_company AND x.receipt_id = r.id AND x.stock_movement_id IS NOT NULL
         ORDER BY x.position
      LOOP
        PERFORM app._reverse_stock_movement(l.stock_movement_id, p_reason, 'receipt_line', l.id);
      END LOOP;
    ELSIF r.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'rejected', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = r.ai_proposal_id AND status = 'proposed';
    END IF;
    UPDATE public.receipts
       SET status = 'cancelled', cancel_reason = btrim(p_reason), cancelled_by = app.current_user_id(), cancelled_at = now()
     WHERE id = r.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._insert_po_lines(uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.create_purchase_order(uuid, jsonb, date) OWNER TO app_owner;
ALTER FUNCTION app.update_purchase_order(uuid, jsonb, date) OWNER TO app_owner;
ALTER FUNCTION app.send_purchase_order(uuid) OWNER TO app_owner;
ALTER FUNCTION app.close_purchase_order(uuid) OWNER TO app_owner;
ALTER FUNCTION app.cancel_purchase_order(uuid) OWNER TO app_owner;
ALTER FUNCTION app.po_remaining(uuid) OWNER TO app_owner;
ALTER FUNCTION app._insert_receipt_lines(uuid, uuid, jsonb, boolean) OWNER TO app_owner;
ALTER FUNCTION app.draft_receipt(uuid, uuid, text, uuid, jsonb, uuid) OWNER TO app_owner;
ALTER FUNCTION app.update_receipt_draft(uuid, jsonb, jsonb) OWNER TO app_owner;
ALTER FUNCTION app._post_receipt(uuid) OWNER TO app_owner;
ALTER FUNCTION app.post_receipt(uuid) OWNER TO app_owner;
ALTER FUNCTION app._receipt_linked(uuid) OWNER TO app_owner;
ALTER FUNCTION app.cancel_receipt(uuid, text) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._insert_po_lines(uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.create_purchase_order(uuid, jsonb, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.update_purchase_order(uuid, jsonb, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.send_purchase_order(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.close_purchase_order(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.cancel_purchase_order(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.po_remaining(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._insert_receipt_lines(uuid, uuid, jsonb, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.draft_receipt(uuid, uuid, text, uuid, jsonb, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.update_receipt_draft(uuid, jsonb, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._post_receipt(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.post_receipt(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._receipt_linked(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.cancel_receipt(uuid, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.create_purchase_order(uuid, jsonb, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.update_purchase_order(uuid, jsonb, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.send_purchase_order(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.close_purchase_order(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.cancel_purchase_order(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.po_remaining(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.draft_receipt(uuid, uuid, text, uuid, jsonb, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.update_receipt_draft(uuid, jsonb, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.post_receipt(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.cancel_receipt(uuid, text) TO app_user;
