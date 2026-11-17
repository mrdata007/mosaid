-- 0029: invoices and credit notes — gap-free dated numbering, immutability, required mentions,
-- Checker gate, UBL-ready fields (Plan 3 Task 10, design D3, D5, D6, spec §5.3). The plan calls this
-- file 0028; it is 0029 because 0027_block1_review_fixes came first (db/README.md).
--
-- 1. invoice_mention_rules: global, read-only (RLS on, no policy, no grant: read through
--    app.invoice_missing_mentions). A PROVISIONAL list, every row verified = false
--    [Verify each with the accountant / CGI before the pilot — nothing here is a confirmed legal
--    fact]. scope says where the field is read: seller (company_legal_details), buyer (customer),
--    buyer_company (customer, only when it is a company), invoice (the invoice itself; invoices only,
--    not credit notes). key = '<seller|buyer|document>.<field>'.
-- 2. document_date_guards(company, doc_type, last_date) (D5): posting does ONE
--    INSERT .. ON CONFLICT DO UPDATE .. WHERE last_date <= new date RETURNING; no row back ->
--    backdated. The row lock is held to commit, so two postings of one series cannot cross: numbers
--    follow the date order [Verify: that date order is what the law asks]. Series 'sales_invoice'
--    and 'sales_credit_note' (each its own guard and counter). The YEAR of the number is the year
--    of the INVOICE DATE, never of "now". Readable under numbering.view; audited.
-- 3. invoices (kind invoice | credit_note | opening) + invoice_lines (the sales line shape of 0028 +
--    delivery_note_line_id, sales_order_line_id, corrects_line_id, return_to, vat_exemption_note
--    [Verify wording]). draft -> posted, or draft -> cancelled. A draft has no number and may have
--    no date (the posting day is then used). POSTED INVOICES AND THEIR LINES: NO UPDATE, NO DELETE,
--    FOR ANY ROLE (app.tg_posted_immutable, no allowed column). Paid amounts are never stored here
--    (Task 12 derives them). Policies sales.view; audit on invoices, invoice_lines,
--    document_date_guards.
-- 4. Posting an invoice (sales.post), checks in this order: draft (already_decided); has lines
--    (empty_document); stored line and header amounts = recomputed with app._line_amounts
--    (totals_mismatch); every rate active (invalid_rate); date not in the future (invalid_date);
--    project open (project_closed); required mentions (missing_mentions); Checker gate D6
--    (check_required): company legal details approved at their current revision, the customer's
--    too, and for the customer's FIRST invoice the invoice's own text at its current text_rev;
--    stock: an item line not linked to a delivery-note line needs p_deliver_location_id
--    (delivery_required) — a delivery note is then created and posted in the same transaction
--    (after the number, so the lock order holds); date guard (backdated); legal snapshots
--    (seller_legal / buyer_legal, frozen on the row); number (series 'sales_invoice', year of the
--    invoice date). Due date: typed, else invoice date + customer payment terms [Verify: legal
--    terms]. Anything failing rolls the whole posting back: no number, no guard move.
-- 5. Text revision: app.update_invoice bumps text_rev when a line description, rate or exemption
--    note changes (a waiting invoice check becomes superseded). app.request_invoice_check opens the
--    check of the current revision (snapshot = the text to approve).
-- 6. Credit notes: app.create_credit_note(invoice, lines {invoice_line_id, qty, return_to}). More
--    than invoiced minus already credited (posted and draft credit notes) -> over_credit. Crediting
--    all that remains of a line takes its REMAINING AMOUNTS (no rounding drift); a part is split by
--    app._line_amounts. app.post_credit_note: own series and guard; seller / buyer mentions; company
--    and customer approved; over_credit re-checked against posted credit notes under the invoice row
--    lock; return_to -> customer_return into the default warehouse ('stock') or the damaged location,
--    project per D2, source 'invoice_line' (the credit note line).
-- 7. Customer opening balance (sales.post): kind opening, posted, no number, no line, VAT 0, one per
--    customer (already_decided). Outside numbering, mentions and the TVA summary.
-- 8. Restated from 0028: app._delivery_note_linked (a note on a live invoice cannot be cancelled or
--    invoiced again), app._sales_order_linked (+ invoices), app._order_line_invoiced (posted invoice
--    lines minus posted credit note lines, base unit for item lines).
--
-- UBL-ready (spec §5.3) — where each piece lives: document type -> kind; id -> year + number; issue /
-- due / delivery dates -> invoice_date, due_date, delivery_date; currency -> currency ('MAD' only);
-- seller and buyer party -> seller_legal / buyer_legal; credit-note reference -> corrects_invoice_id;
-- line id, description, quantity, unit code (units.ubl_code), unit price, line amount without VAT ->
-- invoice_lines; tax category, rate, exemption reason -> vat_rate_bp, vat_exemption_note; tax
-- subtotals -> view invoice_vat_totals; monetary totals -> header; payment means -> Task 12. The UBL
-- profile, required fields and signature are [Verify] (e-invoicing decree).
--
-- Lock order: invoice row -> corrected invoice / delivery notes -> project (share) -> date guard ->
-- counters -> item_costs -> stock_levels.

-- ---------------------------------------------------------------------------------------------
-- 1. Mention rules (provisional) [Verify]
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.invoice_mention_rules (
  key      text PRIMARY KEY CHECK (key ~ '^(seller|buyer|document)\.[a-z_]+$'),
  scope    text NOT NULL CHECK (scope IN ('seller', 'buyer', 'buyer_company', 'invoice')),
  required boolean NOT NULL,
  verified boolean NOT NULL DEFAULT false,
  note     text
);
ALTER TABLE public.invoice_mention_rules OWNER TO app_owner;
ALTER TABLE public.invoice_mention_rules ENABLE ROW LEVEL SECURITY;

INSERT INTO public.invoice_mention_rules (key, scope, required, note) VALUES
  ('seller.legal_name',       'seller',        true, 'provisional [Verify: CGI]'),
  ('seller.legal_form',       'seller',        true, 'provisional [Verify: CGI]'),
  ('seller.capital_text',     'seller',        true, 'provisional [Verify: CGI]'),
  ('seller.address',          'seller',        true, 'provisional [Verify: CGI]'),
  ('seller.ice',              'seller',        true, 'provisional [Verify: CGI]'),
  ('seller.tax_id',           'seller',        true, 'provisional [Verify: CGI]'),
  ('seller.trade_register',   'seller',        true, 'provisional [Verify: CGI]'),
  ('seller.professional_tax', 'seller',        true, 'provisional [Verify: CGI]'),
  ('seller.cnss_number',      'seller',        true, 'provisional [Verify: CGI]'),
  ('buyer.legal_name',        'buyer',         true, 'provisional [Verify: CGI]'),
  ('buyer.address',           'buyer',         true, 'provisional [Verify: CGI]'),
  ('buyer.ice',               'buyer_company', true, 'provisional, business customers only [Verify: CGI]'),
  ('document.due_date',       'invoice',       true, 'provisional, invoices only [Verify: CGI / payment terms law]');

-- ---------------------------------------------------------------------------------------------
-- 2. Date guards (D5)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.document_date_guards (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  doc_type   text NOT NULL CHECK (doc_type ~ '^[a-z_]+$'),
  last_date  date NOT NULL,
  PRIMARY KEY (company_id, doc_type)
);
ALTER TABLE public.document_date_guards OWNER TO app_owner;
ALTER TABLE public.document_date_guards ENABLE ROW LEVEL SECURITY;
CREATE POLICY document_date_guards_select ON public.document_date_guards FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('numbering.view')));
GRANT SELECT ON public.document_date_guards TO app_user;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.document_date_guards
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('doc_type');

-- Internal. Moves the series' guard to p_date, or raises backdated when p_date is before it. The
-- guard row stays locked to the end of the transaction.
CREATE FUNCTION app._date_guard(p_doc_type text, p_date date) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_ok integer;
  BEGIN
    INSERT INTO public.document_date_guards AS g (company_id, doc_type, last_date)
    VALUES (app.current_company_id(), p_doc_type, p_date)
    ON CONFLICT (company_id, doc_type) DO UPDATE
      SET last_date = excluded.last_date
      WHERE g.last_date <= excluded.last_date
    RETURNING 1 INTO v_ok;
    IF v_ok IS NULL THEN
      RAISE EXCEPTION 'backdated';
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TYPE app.receivable_kind AS ENUM ('invoice', 'credit_note', 'opening');
CREATE TYPE app.invoice_status AS ENUM ('draft', 'posted', 'cancelled');
ALTER TYPE app.receivable_kind OWNER TO app_owner;
ALTER TYPE app.invoice_status OWNER TO app_owner;

CREATE TABLE public.invoices (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  kind                app.receivable_kind NOT NULL,
  number              integer CHECK (number >= 1),
  year                integer,
  status              app.invoice_status NOT NULL DEFAULT 'draft',
  customer_id         uuid NOT NULL,
  project_id          uuid,
  sales_order_id      uuid,
  corrects_invoice_id uuid,
  invoice_date        date,
  due_date            date,
  delivery_date       date,
  currency            text NOT NULL DEFAULT 'MAD' CHECK (currency = 'MAD'),
  prices_include_vat  boolean NOT NULL,
  ht_centimes         bigint NOT NULL DEFAULT 0 CHECK (ht_centimes >= 0),
  vat_centimes        bigint NOT NULL DEFAULT 0 CHECK (vat_centimes >= 0),
  ttc_centimes        bigint NOT NULL DEFAULT 0 CHECK (ttc_centimes >= 0),
  payment_terms_text  text CHECK (payment_terms_text IS NULL OR btrim(payment_terms_text) <> ''),
  seller_legal        jsonb,
  buyer_legal         jsonb,
  text_rev            integer NOT NULL DEFAULT 1 CHECK (text_rev >= 1),
  created_by          uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  posted_by           uuid,
  posted_at           timestamptz,
  cancelled_by        uuid,
  cancelled_at        timestamptz,
  UNIQUE (company_id, id),
  UNIQUE (company_id, kind, year, number),
  CHECK (ht_centimes + vat_centimes = ttc_centimes),
  CHECK ((number IS NULL) = (year IS NULL)),
  CHECK ((posted_by IS NULL) = (posted_at IS NULL)),
  CHECK ((status = 'posted') = (posted_by IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL)),
  CHECK ((kind = 'credit_note') = (corrects_invoice_id IS NOT NULL)),
  CHECK (due_date IS NULL OR invoice_date IS NULL OR due_date >= invoice_date),
  CHECK (CASE WHEN kind = 'opening'
              THEN status = 'posted' AND number IS NULL AND vat_centimes = 0 AND ttc_centimes > 0 AND invoice_date IS NOT NULL
              ELSE (status = 'posted') = (number IS NOT NULL)
                   AND (status <> 'posted' OR (invoice_date IS NOT NULL AND seller_legal IS NOT NULL AND buyer_legal IS NOT NULL))
         END),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, sales_order_id) REFERENCES public.sales_orders (company_id, id),
  FOREIGN KEY (company_id, corrects_invoice_id) REFERENCES public.invoices (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, posted_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, cancelled_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE UNIQUE INDEX invoices_opening_uq ON public.invoices (company_id, customer_id) WHERE kind = 'opening';
CREATE INDEX invoices_customer_idx ON public.invoices (company_id, customer_id, kind, status);
CREATE INDEX invoices_corrects_idx ON public.invoices (company_id, corrects_invoice_id) WHERE corrects_invoice_id IS NOT NULL;

CREATE TABLE public.invoice_lines (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id            uuid NOT NULL REFERENCES public.companies (id),
  invoice_id            uuid NOT NULL,
  position              integer NOT NULL CHECK (position >= 1),
  item_id               uuid,
  description           text NOT NULL CHECK (btrim(description) <> ''),
  unit_id               uuid,
  qty                   numeric(14,3) NOT NULL CHECK (qty > 0),
  qty_base              numeric(14,3) CHECK (qty_base > 0),
  unit_price_centimes   bigint NOT NULL CHECK (unit_price_centimes >= 0),
  vat_rate_bp           integer NOT NULL CHECK (vat_rate_bp BETWEEN 0 AND 10000),
  ht_centimes           bigint NOT NULL CHECK (ht_centimes >= 0),
  vat_centimes          bigint NOT NULL CHECK (vat_centimes >= 0),
  ttc_centimes          bigint NOT NULL CHECK (ttc_centimes >= 0),
  delivery_note_line_id uuid,
  sales_order_line_id   uuid,
  corrects_line_id      uuid,
  return_to             text CHECK (return_to IN ('stock', 'damaged')),
  vat_exemption_note    text CHECK (vat_exemption_note IS NULL OR btrim(vat_exemption_note) <> ''),
  CHECK (ht_centimes + vat_centimes = ttc_centimes),
  CHECK ((item_id IS NULL) = (qty_base IS NULL)),
  CHECK (return_to IS NULL OR (item_id IS NOT NULL AND corrects_line_id IS NOT NULL)),
  UNIQUE (company_id, id),
  UNIQUE (invoice_id, position),
  FOREIGN KEY (company_id, invoice_id) REFERENCES public.invoices (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, unit_id) REFERENCES public.units (company_id, id),
  FOREIGN KEY (company_id, delivery_note_line_id) REFERENCES public.delivery_note_lines (company_id, id),
  FOREIGN KEY (company_id, sales_order_line_id) REFERENCES public.sales_order_lines (company_id, id),
  FOREIGN KEY (company_id, corrects_line_id) REFERENCES public.invoice_lines (company_id, id)
);
CREATE INDEX invoice_lines_dn_line_idx ON public.invoice_lines (company_id, delivery_note_line_id) WHERE delivery_note_line_id IS NOT NULL;
CREATE INDEX invoice_lines_order_line_idx ON public.invoice_lines (company_id, sales_order_line_id) WHERE sales_order_line_id IS NOT NULL;
CREATE INDEX invoice_lines_corrects_idx ON public.invoice_lines (company_id, corrects_line_id) WHERE corrects_line_id IS NOT NULL;

ALTER TABLE public.invoices OWNER TO app_owner;
ALTER TABLE public.invoice_lines OWNER TO app_owner;

-- Posted (or cancelled): nothing changes, for every role. Drafts only.
CREATE TRIGGER invoices_immutable BEFORE UPDATE OR DELETE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('header', 'draft');
CREATE TRIGGER invoice_lines_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.invoice_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('lines', 'invoices', 'invoice_id', 'draft');

ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoice_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY invoices_select ON public.invoices FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('sales.view')));
CREATE POLICY invoice_lines_select ON public.invoice_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('sales.view')));
GRANT SELECT ON public.invoices, public.invoice_lines TO app_user;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.invoice_lines
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- Tax subtotals per invoice and rate (UBL TaxSubtotal). Runs as the caller: invoice_lines RLS applies.
CREATE VIEW public.invoice_vat_totals WITH (security_invoker = true) AS
  SELECT l.invoice_id, l.vat_rate_bp, sum(l.ht_centimes)::bigint AS ht_centimes, sum(l.vat_centimes)::bigint AS vat_centimes
    FROM public.invoice_lines l
   GROUP BY l.invoice_id, l.vat_rate_bp;
ALTER VIEW public.invoice_vat_totals OWNER TO app_owner;
GRANT SELECT ON public.invoice_vat_totals TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. Internal helpers
-- ---------------------------------------------------------------------------------------------

-- What is printed for the seller: every column of company_legal_details + its revision ('{}' when
-- the company has none).
CREATE FUNCTION app._seller_legal() RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(
      (SELECT to_jsonb(d) - 'company_id' - 'updated_by' - 'updated_at'
         FROM public.company_legal_details d WHERE d.company_id = app.current_company_id()),
      '{}'::jsonb)
  $$;

CREATE FUNCTION app._buyer_legal(p_customer_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object('name', c.name, 'legal_name', c.legal_name, 'ice', c.ice, 'tax_id', c.tax_id,
                              'address', c.address, 'city', c.city, 'is_company', c.is_company, 'legal_rev', c.legal_rev)
      FROM public.customers c WHERE c.company_id = app.current_company_id() AND c.id = p_customer_id
  $$;

-- The required mentions missing from (seller, buyer, document) for a document of kind p_kind,
-- sorted. Reads invoice_mention_rules — the one home of the list.
CREATE FUNCTION app._missing_mentions(p_kind app.receivable_kind, p_seller jsonb, p_buyer jsonb, p_doc jsonb) RETURNS text[]
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(r.key ORDER BY r.key), '{}')
      FROM public.invoice_mention_rules r
     WHERE r.required
       AND CASE r.scope
             WHEN 'seller' THEN nullif(btrim(p_seller ->> split_part(r.key, '.', 2)), '') IS NULL
             WHEN 'buyer' THEN nullif(btrim(p_buyer ->> split_part(r.key, '.', 2)), '') IS NULL
             WHEN 'buyer_company' THEN coalesce((p_buyer ->> 'is_company')::boolean, true)
                                       AND nullif(btrim(p_buyer ->> split_part(r.key, '.', 2)), '') IS NULL
             WHEN 'invoice' THEN p_kind = 'invoice' AND nullif(btrim(p_doc ->> split_part(r.key, '.', 2)), '') IS NULL
             ELSE true
           END
  $$;

-- Due date when posting: typed, else invoice date + the customer's payment terms (NULL when none).
CREATE FUNCTION app._resolved_due(p_due date, p_date date, p_customer_id uuid) RETURNS date
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(p_due,
             p_date + (SELECT c.payment_terms_days FROM public.customers c
                        WHERE c.company_id = app.current_company_id() AND c.id = p_customer_id))
  $$;

-- The text the Checker approves for an invoice (and what bumps text_rev).
CREATE FUNCTION app._invoice_text(p_invoice_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object('position', l.position, 'description', l.description,
                                                 'vat_rate_bp', l.vat_rate_bp, 'vat_exemption_note', l.vat_exemption_note)
                              ORDER BY l.position), '[]'::jsonb)
      FROM public.invoice_lines l WHERE l.company_id = app.current_company_id() AND l.invoice_id = p_invoice_id
  $$;

-- Company and customer legal details approved at their current revision? (check_required otherwise)
CREATE FUNCTION app._require_legal_approved(p_customer_id uuid) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_rev integer;
  BEGIN
    SELECT d.legal_rev INTO v_rev FROM public.company_legal_details d WHERE d.company_id = v_company;
    IF v_rev IS NULL OR v_rev < 1 OR NOT app._text_approved('company_legal', v_company, v_rev) THEN
      RAISE EXCEPTION 'check_required';
    END IF;
    SELECT c.legal_rev INTO v_rev FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer_id;
    IF NOT app._text_approved('customer', p_customer_id, v_rev) THEN
      RAISE EXCEPTION 'check_required';
    END IF;
  END
  $$;

-- Internal: validates p_lines (sales line keys + sales_order_line_id, vat_exemption_note) and
-- replaces the lines and totals of a draft invoice. An order line must belong to p_order_id and
-- carry the same item (invalid_event).
CREATE FUNCTION app._write_invoice_lines(p_invoice_id uuid, p_include_vat boolean, p_order_id uuid, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_lines app.sales_line[];
    u app.sales_line;
    v_ol uuid;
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
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        sales_order_line_id, vat_exemption_note)
      VALUES (v_company, p_invoice_id, u.position, u.item_id, u.description, u.unit_id, u.qty, u.qty_base,
              u.unit_price_centimes, u.vat_rate_bp, u.ht_centimes, u.vat_centimes, u.ttc_centimes,
              v_ol, app._j_text(u.extra, 'vat_exemption_note'));
    END LOOP;
    UPDATE public.invoices i
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
      FROM (SELECT coalesce(sum(x.ht_centimes), 0)::bigint AS ht, coalesce(sum(x.vat_centimes), 0)::bigint AS vat,
                   coalesce(sum(x.ttc_centimes), 0)::bigint AS ttc
              FROM unnest(v_lines) x) s
     WHERE i.id = p_invoice_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Drafts
-- ---------------------------------------------------------------------------------------------

-- sales.manage. A draft invoice. Order: of the company (not_found), same customer
-- (partner_mismatch), not cancelled (invalid_transition); its project is used when none is given;
-- its prices_include_vat is used (else the company's). Project open. Due date before the invoice
-- date -> invalid_date. The date may be left NULL (the posting day is then used).
CREATE FUNCTION app.create_invoice(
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
    END IF;
    PERFORM app._require_open_project(v_project);
    IF p_due_date IS NOT NULL AND p_invoice_date IS NOT NULL AND p_due_date < p_invoice_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    PERFORM app._json_array(p_lines);
    INSERT INTO public.invoices (company_id, kind, customer_id, project_id, sales_order_id, invoice_date, due_date,
                                 prices_include_vat, created_by)
    VALUES (v_company, 'invoice', p_customer_id, v_project, p_sales_order_id, p_invoice_date, p_due_date, v_incl,
            app.current_user_id())
    RETURNING id INTO v_id;
    PERFORM app._write_invoice_lines(v_id, v_incl, p_sales_order_id, p_lines);
    RETURN v_id;
  END
  $$;

-- sales.manage. One draft invoice for posted delivery notes of one customer: one line per note line,
-- priced from its order line (quantity in the order line's unit). Empty list -> invalid_event; a
-- note of another company -> not_found; not posted -> invalid_transition; another customer ->
-- partner_mismatch; a line without an order line -> price_required; a line already on a live
-- invoice -> document_linked; orders with different price modes -> invalid_event.
CREATE FUNCTION app.create_invoice_from_delivery_notes(p_delivery_note_ids uuid[], p_invoice_date date DEFAULT NULL) RETURNS uuid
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
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    v_n := coalesce(cardinality(p_delivery_note_ids), 0);
    IF v_n = 0 OR EXISTS (SELECT 1 FROM unnest(p_delivery_note_ids) x WHERE x IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- Lock order: the notes (share) before anything else.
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
    SELECT count(DISTINCT o.prices_include_vat), bool_and(o.prices_include_vat) INTO v_modes, v_incl
      FROM public.delivery_note_lines l
      JOIN public.sales_order_lines ol ON ol.id = l.sales_order_line_id
      JOIN public.sales_orders o ON o.id = ol.sales_order_id
     WHERE l.company_id = v_company AND l.delivery_note_id = ANY (p_delivery_note_ids);
    IF v_modes <> 1 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._require_open_project(CASE WHEN v_projects = 1 THEN v_project END);

    INSERT INTO public.invoices (company_id, kind, customer_id, project_id, sales_order_id, invoice_date, delivery_date,
                                 prices_include_vat, created_by)
    VALUES (v_company, 'invoice', v_customer, CASE WHEN v_projects = 1 THEN v_project END,
            CASE WHEN v_orders = 1 THEN v_order END, p_invoice_date, v_delivery, v_incl, app.current_user_id())
    RETURNING id INTO v_id;

    FOR r IN
      SELECT l.id AS dnl, l.item_id, l.unit_id AS dn_unit, l.qty AS dn_qty, l.qty_base AS dn_qty_base,
             ol.id AS ol, ol.description, ol.unit_id, ol.qty AS ol_qty, ol.qty_base AS ol_qty_base,
             ol.unit_price_centimes, ol.vat_rate_bp
        FROM public.delivery_note_lines l
        JOIN public.delivery_notes d ON d.id = l.delivery_note_id
        JOIN public.sales_order_lines ol ON ol.id = l.sales_order_line_id
       WHERE l.company_id = v_company AND l.delivery_note_id = ANY (p_delivery_note_ids)
       ORDER BY d.delivery_date, d.number, l.position
    LOOP
      pos := pos + 1;
      v_qty := CASE WHEN r.dn_unit = r.unit_id THEN r.dn_qty
                    ELSE round(r.dn_qty_base * r.ol_qty / r.ol_qty_base, 3) END;
      SELECT * INTO a FROM app._line_amounts(v_qty, r.unit_price_centimes, r.vat_rate_bp, v_incl);
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        delivery_note_line_id, sales_order_line_id)
      VALUES (v_company, v_id, pos, r.item_id, r.description, r.unit_id, v_qty, r.dn_qty_base,
              r.unit_price_centimes, r.vat_rate_bp, a.ht, a.vat, a.ttc, r.dnl, r.ol);
    END LOOP;
    UPDATE public.invoices i
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
      FROM (SELECT sum(l.ht_centimes)::bigint AS ht, sum(l.vat_centimes)::bigint AS vat, sum(l.ttc_centimes)::bigint AS ttc
              FROM public.invoice_lines l WHERE l.invoice_id = v_id) s
     WHERE i.id = v_id;
    RETURN v_id;
  END
  $$;

-- sales.manage. A draft invoice (kind invoice; a credit note -> invalid_event; not a draft ->
-- already_decided). Header keys: invoice_date, due_date, payment_terms_text (a key given with null
-- clears it). p_lines NULL keeps the lines; an array replaces them (not on an invoice made from
-- delivery notes -> document_linked). A changed description, rate or exemption note bumps text_rev
-- and supersedes the waiting invoice check.
CREATE FUNCTION app.update_invoice(p_invoice_id uuid, p_header jsonb, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    v_before jsonb;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF i.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF i.kind <> 'invoice' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    p_header := coalesce(p_header, '{}'::jsonb);
    PERFORM app._json_keys(p_header, ARRAY['invoice_date', 'due_date', 'payment_terms_text']);
    IF p_header ? 'invoice_date' THEN
      i.invoice_date := app._j_date(p_header, 'invoice_date');
    END IF;
    IF p_header ? 'due_date' THEN
      i.due_date := app._j_date(p_header, 'due_date');
    END IF;
    IF p_header ? 'payment_terms_text' THEN
      i.payment_terms_text := app._j_text(p_header, 'payment_terms_text');
    END IF;
    IF i.due_date IS NOT NULL AND i.invoice_date IS NOT NULL AND i.due_date < i.invoice_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;

    IF p_lines IS NOT NULL THEN
      IF EXISTS (SELECT 1 FROM public.invoice_lines l
                  WHERE l.company_id = v_company AND l.invoice_id = i.id AND l.delivery_note_line_id IS NOT NULL) THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
      v_before := app._invoice_text(i.id);
      PERFORM app._write_invoice_lines(i.id, i.prices_include_vat, i.sales_order_id, p_lines);
      IF app._invoice_text(i.id) IS DISTINCT FROM v_before THEN
        i.text_rev := i.text_rev + 1;
        UPDATE public.text_checks SET status = 'superseded'
         WHERE company_id = v_company AND subject_type = 'invoice' AND subject_id = i.id AND status = 'waiting';
      END IF;
    END IF;

    UPDATE public.invoices
       SET invoice_date = i.invoice_date, due_date = i.due_date, payment_terms_text = i.payment_terms_text, text_rev = i.text_rev
     WHERE id = i.id
       AND (invoice_date, due_date, payment_terms_text, text_rev) IS DISTINCT FROM (i.invoice_date, i.due_date, i.payment_terms_text, i.text_rev);
  END
  $$;

-- sales.manage. draft -> cancelled (invoice or credit note; it never had a number, so no gap).
-- Not a draft -> already_decided.
CREATE FUNCTION app.cancel_draft_invoice(p_invoice_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status app.invoice_status;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    SELECT x.status INTO v_status FROM public.invoices x
     WHERE x.company_id = app.current_company_id() AND x.id = p_invoice_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    UPDATE public.invoices SET status = 'cancelled', cancelled_by = app.current_user_id(), cancelled_at = now()
     WHERE id = p_invoice_id;
  END
  $$;

-- sales.view. The required mentions missing: for a draft from the live company / customer data
-- (and the due date the posting would use), for a posted document from its frozen snapshots. An
-- opening balance -> '{}'.
CREATE FUNCTION app.invoice_missing_mentions(p_invoice_id uuid) RETURNS text[]
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    i public.invoices%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('sales.view');
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = app.current_company_id() AND x.id = p_invoice_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF i.kind = 'opening' THEN
      RETURN '{}';
    END IF;
    IF i.status = 'posted' THEN
      RETURN app._missing_mentions(i.kind, i.seller_legal, i.buyer_legal, jsonb_build_object('due_date', i.due_date));
    END IF;
    RETURN app._missing_mentions(i.kind, app._seller_legal(), app._buyer_legal(i.customer_id),
      jsonb_build_object('due_date', app._resolved_due(i.due_date, coalesce(i.invoice_date, app.today()), i.customer_id)));
  END
  $$;

-- sales.manage. Opens (or returns) the text check of the draft invoice's current text_rev. A credit
-- note / opening -> invalid_event; not a draft -> already_decided; the check of this revision was
-- rejected (or superseded) -> already_decided (edit the text first).
CREATE FUNCTION app.request_invoice_check(p_invoice_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    v_id uuid;
    v_status app.check_status;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF i.kind <> 'invoice' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF i.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    SELECT c.id, c.status INTO v_id, v_status FROM public.text_checks c
     WHERE c.company_id = v_company AND c.subject_type = 'invoice' AND c.subject_id = i.id AND c.subject_rev = i.text_rev;
    IF v_id IS NOT NULL THEN
      IF v_status IN ('waiting', 'approved') THEN
        RETURN v_id;
      END IF;
      RAISE EXCEPTION 'already_decided';
    END IF;
    RETURN app._open_text_check('invoice', i.id, i.text_rev,
      jsonb_build_object('customer_id', i.customer_id, 'payment_terms_text', i.payment_terms_text, 'lines', app._invoice_text(i.id)));
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Posting an invoice
-- ---------------------------------------------------------------------------------------------

-- Is this delivery-note line on a live (draft or posted) invoice?
CREATE FUNCTION app._dn_line_invoiced(p_dn_line_id uuid, p_except_invoice uuid DEFAULT NULL) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.invoice_lines l JOIN public.invoices i ON i.id = l.invoice_id
       WHERE l.company_id = app.current_company_id() AND l.delivery_note_line_id = p_dn_line_id
         AND i.status IN ('draft', 'posted') AND i.id IS DISTINCT FROM p_except_invoice)
  $$;

-- sales.post. See the header comment (4).
CREATE FUNCTION app.post_invoice(p_invoice_id uuid, p_deliver_location_id uuid DEFAULT NULL) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    l public.invoice_lines%ROWTYPE;
    a record;
    v_n integer;
    v_date date;
    v_due date;
    v_seller jsonb;
    v_buyer jsonb;
    v_rev integer;
    v_location uuid;
    v_spot jsonb := '[]'::jsonb;
    v_spot_ids uuid[] := '{}';
    v_dn uuid;
    v_year integer;
    v_number integer;
    v_delivery date;
    k integer;
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF i.kind <> 'invoice' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF i.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;

    -- Lines and arithmetic.
    SELECT count(*) INTO v_n FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id ORDER BY x.position LOOP
      SELECT * INTO a FROM app._line_amounts(l.qty, l.unit_price_centimes, l.vat_rate_bp, i.prices_include_vat);
      IF (a.ht, a.vat, a.ttc) IS DISTINCT FROM (l.ht_centimes, l.vat_centimes, l.ttc_centimes) THEN
        RAISE EXCEPTION 'totals_mismatch';
      END IF;
    END LOOP;
    IF EXISTS (
         SELECT 1 FROM (SELECT sum(x.ht_centimes) AS ht, sum(x.vat_centimes) AS vat, sum(x.ttc_centimes) AS ttc
                          FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id) s
          WHERE (s.ht, s.vat, s.ttc) IS DISTINCT FROM (i.ht_centimes::numeric, i.vat_centimes::numeric, i.ttc_centimes::numeric)) THEN
      RAISE EXCEPTION 'totals_mismatch';
    END IF;
    IF EXISTS (SELECT 1 FROM public.invoice_lines x
                WHERE x.company_id = v_company AND x.invoice_id = i.id AND NOT app._rate_active(x.vat_rate_bp)) THEN
      RAISE EXCEPTION 'invalid_rate';
    END IF;

    -- Date, project, mentions, Checker.
    v_date := coalesce(i.invoice_date, app.today());
    IF v_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    v_due := app._resolved_due(i.due_date, v_date, i.customer_id);
    IF v_due IS NOT NULL AND v_due < v_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    PERFORM app._require_open_project(i.project_id);
    v_seller := app._seller_legal();
    v_buyer := app._buyer_legal(i.customer_id);
    IF cardinality(app._missing_mentions('invoice', v_seller, v_buyer, jsonb_build_object('due_date', v_due))) > 0 THEN
      RAISE EXCEPTION 'missing_mentions';
    END IF;
    PERFORM app._require_legal_approved(i.customer_id);
    IF NOT EXISTS (SELECT 1 FROM public.invoices x
                    WHERE x.company_id = v_company AND x.customer_id = i.customer_id AND x.kind = 'invoice'
                      AND x.status = 'posted') THEN
      IF NOT app._text_approved('invoice', i.id, i.text_rev) THEN
        RAISE EXCEPTION 'check_required';
      END IF;
    END IF;

    -- Stock: lines already delivered must still be on posted notes and on no other live invoice;
    -- item lines not delivered yet need a location.
    IF EXISTS (
         SELECT 1 FROM public.invoice_lines x
           JOIN public.delivery_note_lines dl ON dl.id = x.delivery_note_line_id
           JOIN public.delivery_notes d ON d.id = dl.delivery_note_id
          WHERE x.company_id = v_company AND x.invoice_id = i.id
            AND (d.status <> 'posted' OR app._dn_line_invoiced(dl.id, i.id))) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    FOR l IN SELECT * FROM public.invoice_lines x
              WHERE x.company_id = v_company AND x.invoice_id = i.id AND x.item_id IS NOT NULL AND x.delivery_note_line_id IS NULL
              ORDER BY x.position LOOP
      v_spot := v_spot || jsonb_build_array(jsonb_build_object(
        'item_id', l.item_id, 'description', l.description, 'unit_id', l.unit_id, 'qty', l.qty,
        'sales_order_line_id', l.sales_order_line_id));
      v_spot_ids := v_spot_ids || l.id;
    END LOOP;
    IF cardinality(v_spot_ids) > 0 THEN
      IF p_deliver_location_id IS NULL THEN
        RAISE EXCEPTION 'delivery_required';
      END IF;
      SELECT x.id INTO v_location FROM public.locations x WHERE x.company_id = v_company AND x.id = p_deliver_location_id;
      IF v_location IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;

    -- Date guard, then the number (year of the invoice date).
    PERFORM app._date_guard('sales_invoice', v_date);
    v_year := extract(year FROM v_date)::integer;
    v_number := app.next_document_number(v_company, 'sales_invoice', v_year);

    -- Goods delivered with the invoice: a delivery note, posted now (stock locks come last).
    IF cardinality(v_spot_ids) > 0 THEN
      v_dn := app._create_delivery_note(i.customer_id, v_spot, i.sales_order_id, i.project_id, v_location);
      PERFORM app._post_delivery_note(v_dn);
      FOR k IN 1 .. cardinality(v_spot_ids) LOOP
        UPDATE public.invoice_lines x
           SET delivery_note_line_id = (SELECT dl.id FROM public.delivery_note_lines dl
                                         WHERE dl.delivery_note_id = v_dn AND dl.position = k)
         WHERE x.id = v_spot_ids[k];
      END LOOP;
    END IF;
    SELECT max(d.delivery_date) INTO v_delivery
      FROM public.invoice_lines x
      JOIN public.delivery_note_lines dl ON dl.id = x.delivery_note_line_id
      JOIN public.delivery_notes d ON d.id = dl.delivery_note_id
     WHERE x.company_id = v_company AND x.invoice_id = i.id;

    UPDATE public.invoices
       SET status = 'posted', number = v_number, year = v_year, invoice_date = v_date, due_date = v_due,
           delivery_date = coalesce(v_delivery, delivery_date), seller_legal = v_seller, buyer_legal = v_buyer,
           posted_by = app.current_user_id(), posted_at = now()
     WHERE id = i.id;
    RETURN v_number;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Credit notes
-- ---------------------------------------------------------------------------------------------

-- Credited so far on an invoice line: quantity and amounts of the credit-note lines that correct it,
-- in credit notes of the given statuses.
CREATE FUNCTION app._credited(p_invoice_line_id uuid, p_statuses app.invoice_status[],
                              OUT qty numeric, OUT ht bigint, OUT vat bigint, OUT ttc bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(sum(l.qty), 0), coalesce(sum(l.ht_centimes), 0)::bigint, coalesce(sum(l.vat_centimes), 0)::bigint,
           coalesce(sum(l.ttc_centimes), 0)::bigint
      FROM public.invoice_lines l JOIN public.invoices i ON i.id = l.invoice_id
     WHERE l.company_id = app.current_company_id() AND l.corrects_line_id = p_invoice_line_id
       AND i.kind = 'credit_note' AND i.status = ANY (p_statuses)
  $$;

-- sales.manage. A draft credit note on a posted invoice. Line keys invoice_line_id, qty, return_to.
-- Invoice not posted -> invalid_transition; no line -> empty_document; a line of another invoice,
-- twice the same line, return_to not 'stock' / 'damaged', or return_to on a line without an item
-- -> invalid_event; qty <= 0 -> invalid_quantity; above what is left (posted and draft credit notes
-- counted) -> over_credit. All that is left of a line -> its remaining amounts; a part ->
-- app._line_amounts. p_date NULL -> the posting day.
CREATE FUNCTION app.create_credit_note(p_invoice_id uuid, p_lines jsonb, p_date date DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    il public.invoice_lines%ROWTYPE;
    l jsonb;
    pos integer := 0;
    v_line uuid;
    v_qty numeric;
    v_ret text;
    v_seen uuid[] := '{}';
    cr record;
    a record;
    v_ht bigint;
    v_vat bigint;
    v_ttc bigint;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF i.kind <> 'invoice' OR i.status <> 'posted' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    PERFORM app._json_array(p_lines);
    IF jsonb_array_length(p_lines) = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    INSERT INTO public.invoices (company_id, kind, customer_id, project_id, sales_order_id, corrects_invoice_id, invoice_date,
                                 prices_include_vat, created_by)
    VALUES (v_company, 'credit_note', i.customer_id, i.project_id, i.sales_order_id, i.id, p_date, i.prices_include_vat,
            app.current_user_id())
    RETURNING id INTO v_id;

    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      PERFORM app._json_keys(l, ARRAY['invoice_line_id', 'qty', 'return_to']);
      v_line := app._j_uuid(l, 'invoice_line_id');
      v_qty := app._j_num(l, 'qty');
      v_ret := app._j_text(l, 'return_to');
      SELECT * INTO il FROM public.invoice_lines x WHERE x.company_id = v_company AND x.id = v_line AND x.invoice_id = i.id;
      IF NOT FOUND OR v_line = ANY (v_seen) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_seen := v_seen || v_line;
      IF v_ret IS NOT NULL AND (v_ret NOT IN ('stock', 'damaged') OR il.item_id IS NULL) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF v_qty IS NULL OR v_qty <= 0 OR v_qty::numeric(14,3) <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_qty := v_qty::numeric(14,3);
      SELECT * INTO cr FROM app._credited(il.id, ARRAY['draft', 'posted']::app.invoice_status[]);
      IF cr.qty + v_qty > il.qty THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
      IF cr.qty + v_qty = il.qty THEN
        v_ht := il.ht_centimes - cr.ht;
        v_vat := il.vat_centimes - cr.vat;
        v_ttc := il.ttc_centimes - cr.ttc;
      ELSE
        SELECT * INTO a FROM app._line_amounts(v_qty, il.unit_price_centimes, il.vat_rate_bp, i.prices_include_vat);
        v_ht := a.ht;
        v_vat := a.vat;
        v_ttc := a.ttc;
      END IF;
      IF v_ht < 0 OR v_vat < 0 OR v_ttc < 0 THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        sales_order_line_id, corrects_line_id, return_to, vat_exemption_note)
      VALUES (v_company, v_id, pos, il.item_id, il.description, il.unit_id, v_qty,
              CASE WHEN il.item_id IS NOT NULL THEN app.to_base_qty(il.item_id, il.unit_id, v_qty) END,
              il.unit_price_centimes, il.vat_rate_bp, v_ht, v_vat, v_ttc,
              il.sales_order_line_id, il.id, v_ret, il.vat_exemption_note);
    END LOOP;
    UPDATE public.invoices x
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
      FROM (SELECT sum(l2.ht_centimes)::bigint AS ht, sum(l2.vat_centimes)::bigint AS vat, sum(l2.ttc_centimes)::bigint AS ttc
              FROM public.invoice_lines l2 WHERE l2.invoice_id = v_id) s
     WHERE x.id = v_id;
    RETURN v_id;
  END
  $$;

-- sales.post. See the header comment (6). Checks: draft (already_decided); lines (empty_document);
-- header = sum of lines (totals_mismatch); the corrected invoice locked, then per line: posted
-- credits + this one within the invoiced quantity and amounts (over_credit); date not in the future
-- nor before the invoice (invalid_date); seller / buyer mentions (missing_mentions); company and
-- customer approved (check_required); returns: a location exists (invalid_event), no batch-tracked
-- item (batch_required); date guard 'sales_credit_note' (backdated); number.
CREATE FUNCTION app.post_credit_note(p_credit_note_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    cn public.invoices%ROWTYPE;
    inv public.invoices%ROWTYPE;
    l public.invoice_lines%ROWTYPE;
    il public.invoice_lines%ROWTYPE;
    cr record;
    v_n integer;
    v_date date;
    v_seller jsonb;
    v_buyer jsonb;
    v_stock uuid;
    v_damaged uuid;
    v_loc uuid;
    v_year integer;
    v_number integer;
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    SELECT * INTO cn FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_credit_note_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF cn.kind <> 'credit_note' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF cn.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    SELECT count(*) INTO v_n FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF EXISTS (
         SELECT 1 FROM (SELECT sum(x.ht_centimes) AS ht, sum(x.vat_centimes) AS vat, sum(x.ttc_centimes) AS ttc
                          FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id) s
          WHERE (s.ht, s.vat, s.ttc) IS DISTINCT FROM (cn.ht_centimes::numeric, cn.vat_centimes::numeric, cn.ttc_centimes::numeric)) THEN
      RAISE EXCEPTION 'totals_mismatch';
    END IF;

    -- The corrected invoice, locked: credit notes on one invoice post one at a time.
    SELECT * INTO inv FROM public.invoices x WHERE x.company_id = v_company AND x.id = cn.corrects_invoice_id FOR UPDATE;
    FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id ORDER BY x.position LOOP
      SELECT * INTO il FROM public.invoice_lines x WHERE x.id = l.corrects_line_id;
      SELECT * INTO cr FROM app._credited(il.id, ARRAY['posted']::app.invoice_status[]);
      IF cr.qty + l.qty > il.qty OR cr.ht + l.ht_centimes > il.ht_centimes OR cr.vat + l.vat_centimes > il.vat_centimes
         OR cr.ttc + l.ttc_centimes > il.ttc_centimes THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
    END LOOP;

    v_date := coalesce(cn.invoice_date, app.today());
    IF v_date > app.today() OR v_date < inv.invoice_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    v_seller := app._seller_legal();
    v_buyer := app._buyer_legal(cn.customer_id);
    IF cardinality(app._missing_mentions('credit_note', v_seller, v_buyer, '{}'::jsonb)) > 0 THEN
      RAISE EXCEPTION 'missing_mentions';
    END IF;
    PERFORM app._require_legal_approved(cn.customer_id);

    IF EXISTS (SELECT 1 FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL) THEN
      SELECT x.id INTO v_stock FROM public.locations x WHERE x.company_id = v_company AND x.is_default;
      SELECT x.id INTO v_damaged FROM public.locations x WHERE x.company_id = v_company AND x.kind = 'damaged' AND x.active
       ORDER BY x.created_at LIMIT 1;
      IF EXISTS (SELECT 1 FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id
                    AND ((x.return_to = 'stock' AND v_stock IS NULL) OR (x.return_to = 'damaged' AND v_damaged IS NULL))) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF EXISTS (SELECT 1 FROM public.invoice_lines x JOIN public.items it ON it.id = x.item_id
                  WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL AND it.tracks_batches) THEN
        RAISE EXCEPTION 'batch_required';
      END IF;
    END IF;

    PERFORM app._date_guard('sales_credit_note', v_date);
    v_year := extract(year FROM v_date)::integer;
    v_number := app.next_document_number(v_company, 'sales_credit_note', v_year);

    FOR l IN SELECT * FROM public.invoice_lines x
              WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL ORDER BY x.position LOOP
      v_loc := CASE l.return_to WHEN 'stock' THEN v_stock ELSE v_damaged END;
      PERFORM app._post_stock_movement(
        l.item_id, v_loc, NULL, 'customer_return', l.qty_base, NULL, 'invoice_line', l.id,
        CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE cn.project_id END, now(), 0);
    END LOOP;

    UPDATE public.invoices
       SET status = 'posted', number = v_number, year = v_year, invoice_date = v_date,
           seller_legal = v_seller, buyer_legal = v_buyer, posted_by = app.current_user_id(), posted_at = now()
     WHERE id = cn.id;
    RETURN v_number;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Customer opening balance
-- ---------------------------------------------------------------------------------------------

-- sales.post. What the customer owed before the system started. Amount > 0 (invalid_amount); as-of
-- date set and not in the future (invalid_date); one per customer (already_decided).
CREATE FUNCTION app.set_customer_opening_balance(p_customer_id uuid, p_amount_centimes bigint, p_as_of date, p_due_date date DEFAULT NULL)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_incl boolean;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    PERFORM 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_as_of IS NULL OR p_as_of > app.today() OR (p_due_date IS NOT NULL AND p_due_date < p_as_of) THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF EXISTS (SELECT 1 FROM public.invoices x WHERE x.company_id = v_company AND x.customer_id = p_customer_id AND x.kind = 'opening') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    SELECT c.prices_include_vat INTO v_incl FROM public.companies c WHERE c.id = v_company;
    INSERT INTO public.invoices (company_id, kind, status, customer_id, invoice_date, due_date, prices_include_vat,
                                 ht_centimes, vat_centimes, ttc_centimes, created_by, posted_by, posted_at)
    VALUES (v_company, 'opening', 'posted', p_customer_id, p_as_of, p_due_date, v_incl,
            p_amount_centimes, 0, p_amount_centimes, app.current_user_id(), app.current_user_id(), now())
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Restated from 0028 (same signatures: owner and grants kept)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._delivery_note_linked(p_delivery_note_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.delivery_note_lines dl
                    WHERE dl.company_id = app.current_company_id() AND dl.delivery_note_id = p_delivery_note_id
                      AND app._dn_line_invoiced(dl.id))
  $$;

CREATE OR REPLACE FUNCTION app._sales_order_linked(p_order_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.delivery_notes d
                    WHERE d.company_id = app.current_company_id() AND d.sales_order_id = p_order_id AND d.status = 'posted')
        OR EXISTS (SELECT 1 FROM public.invoices i
                    WHERE i.company_id = app.current_company_id() AND i.sales_order_id = p_order_id
                      AND i.status IN ('draft', 'posted'))
  $$;

CREATE OR REPLACE FUNCTION app._order_line_invoiced(p_order_line_id uuid) RETURNS numeric
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(sum(CASE WHEN i.kind = 'invoice' THEN 1 ELSE -1 END * coalesce(l.qty_base, l.qty)), 0)
      FROM public.invoice_lines l JOIN public.invoices i ON i.id = l.invoice_id
     WHERE l.company_id = app.current_company_id() AND l.sales_order_line_id = p_order_line_id
       AND i.status = 'posted' AND i.kind IN ('invoice', 'credit_note')
  $$;

-- ---------------------------------------------------------------------------------------------
-- 10. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._date_guard(text, date) OWNER TO app_owner;
ALTER FUNCTION app._seller_legal() OWNER TO app_owner;
ALTER FUNCTION app._buyer_legal(uuid) OWNER TO app_owner;
ALTER FUNCTION app._missing_mentions(app.receivable_kind, jsonb, jsonb, jsonb) OWNER TO app_owner;
ALTER FUNCTION app._resolved_due(date, date, uuid) OWNER TO app_owner;
ALTER FUNCTION app._invoice_text(uuid) OWNER TO app_owner;
ALTER FUNCTION app._require_legal_approved(uuid) OWNER TO app_owner;
ALTER FUNCTION app._write_invoice_lines(uuid, boolean, uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.create_invoice(uuid, jsonb, date, date, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.create_invoice_from_delivery_notes(uuid[], date) OWNER TO app_owner;
ALTER FUNCTION app.update_invoice(uuid, jsonb, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.cancel_draft_invoice(uuid) OWNER TO app_owner;
ALTER FUNCTION app.invoice_missing_mentions(uuid) OWNER TO app_owner;
ALTER FUNCTION app.request_invoice_check(uuid) OWNER TO app_owner;
ALTER FUNCTION app._dn_line_invoiced(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.post_invoice(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._credited(uuid, app.invoice_status[]) OWNER TO app_owner;
ALTER FUNCTION app.create_credit_note(uuid, jsonb, date) OWNER TO app_owner;
ALTER FUNCTION app.post_credit_note(uuid) OWNER TO app_owner;
ALTER FUNCTION app.set_customer_opening_balance(uuid, bigint, date, date) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._date_guard(text, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._seller_legal() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._buyer_legal(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._missing_mentions(app.receivable_kind, jsonb, jsonb, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._resolved_due(date, date, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._invoice_text(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._require_legal_approved(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._write_invoice_lines(uuid, boolean, uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.create_invoice(uuid, jsonb, date, date, uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.create_invoice_from_delivery_notes(uuid[], date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.update_invoice(uuid, jsonb, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.cancel_draft_invoice(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.invoice_missing_mentions(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.request_invoice_check(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._dn_line_invoiced(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.post_invoice(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._credited(uuid, app.invoice_status[]) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.create_credit_note(uuid, jsonb, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.post_credit_note(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_customer_opening_balance(uuid, bigint, date, date) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.create_invoice(uuid, jsonb, date, date, uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.create_invoice_from_delivery_notes(uuid[], date) TO app_user;
GRANT EXECUTE ON FUNCTION app.update_invoice(uuid, jsonb, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.cancel_draft_invoice(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.invoice_missing_mentions(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.request_invoice_check(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.post_invoice(uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.create_credit_note(uuid, jsonb, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.post_credit_note(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_customer_opening_balance(uuid, bigint, date, date) TO app_user;
