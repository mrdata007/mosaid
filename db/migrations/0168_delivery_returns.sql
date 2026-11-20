-- 0168: bon de retour — goods back BEFORE the invoice (plan 2026-11-18-plan-wholesale.md §2 G-10, §4
-- "0093_delivery_returns" (this number replaces 0093), §6, §8; slice G6). REVIEW STOP: stock and the
-- invoiceable quantity. Ali decision 2 (every sale is invoiced): a BR is used while a delivery note is
-- not (fully) invoiced yet; after the invoice the credit note (0029 / 0031 / 0035, return_to) stays the
-- only path.
--
-- 1. Tables (company wall by composite foreign keys; RLS read = own company + sales.view, as the
--    delivery notes; no direct write; audited):
--      delivery_returns       the POSTED delivery note it comes from, the note's customer, status
--                             draft | posted | cancelled (app.delivery_status), reason refus | erreur |
--                             abime | perime | autre, optional note, return_date (default today),
--                             location_id = where 'stock' lines go (default: the note's own location;
--                             never a 'damaged' location), number + year at POST (series
--                             'delivery_return', year of the return date). Drafts are unnumbered.
--                             Printed BR-YYYY-NNNN by app._dr_display_number (its own function: the
--                             shared app._doc_prefix is NOT restated, lead ruling); search by number
--                             through app._dr_number_matches ('BR-2026-0003', '2026-3', '3').
--      delivery_return_lines  delivery note line, qty in THAT line's unit, qty_base, return_to
--                             'stock' | 'damaged', batch_id (null = spread over the batches the note
--                             line took, in the order they left). Lines change only while draft.
-- 2. Writes:
--      create_delivery_return (+ _once 'delivery_return_create') / update_delivery_return
--        (sales.manage, draft only, lines fully replaced)
--      post_delivery_return -> number (+ _once 'delivery_return_post'; sales.post; PIN in the API)
--      cancel_delivery_return (+ _once 'delivery_return_cancel'; sales.manage, like
--        app.cancel_draft_invoice): a DRAFT only. A posted BR is NOT reversed in v1 (invalid_transition).
-- 3. Post refuses: note not posted (invalid_transition); date in the future / before the note
--    (invalid_date); per note line returned + this > delivered (over_returned); per order line
--    returned + this + live credit notes > delivered (over_returned); per order line gross quantity on
--    live invoices > delivered - returned after this BR (return_invoiced: "use a credit note"); a note
--    line without an order line on a live invoice (return_invoiced); 'damaged' line without an active
--    damaged location (invalid_event).
--    Stock: 'customer_return' movement per line (per batch for tracked items), source
--    'delivery_return_line' (added to app._system_source_types, 0022 body + one name; no later
--    migration restates it). VALUE = the credit-note rule of 0029 / 0035, which lives in
--    app._post_stock_movement (0023) for every 'customer_return': the item's CMUP at the return, else
--    its last purchase price, else 0. That is the cost the delivery left at as long as no receipt /
--    revaluation moved the CMUP in between (the credit note makes the same approximation; the ledger
--    keeps no per-delivery cost). Stock lines go back to the BR's location (default the note's).
-- 4. app.order_line_invoicing (0077 body restated, the latest: no later migration restates it):
--    delivered = posted notes - posted returns; basis = delivered for 'delivery' / closed order, else
--    ordered - posted returns (10 delivered, 3 returned -> 7 invoiceable under both policies).
--    app._order_line_delivered (0028) is unchanged: it stays the gross delivered quantity, so a
--    returned quantity is not delivered a second time on the same order line (over_delivered).
--    Also restated (0077 bodies, the latest): app.create_invoice_from_delivery_notes (net of returns;
--    fully returned lines skipped; nothing left -> empty_document), app.delivery_notes_to_invoice
--    (a fully returned line has nothing left to invoice).
-- 5. No double count: BEFORE INSERT trigger on invoice_lines (credit line with return_to on an order
--    line with posted returns): returned + credited-with-return + this > delivered -> over_credit.
-- 6. A posted note with a posted return cannot be cancelled (document_linked, trigger on the note).
-- 7. Read app.delivery_note_line_returns(ids) for deliveries.get / delivery_returns.get.
-- 8. Chatter type 'delivery_return' (0087) is NOT wired into app.chatter_require (lead ruling: not
--    restated here); every BR row is audited.
-- New error codes: over_returned (400), return_invoiced (409). New client_events kinds:
-- delivery_return_create, delivery_return_post, delivery_return_cancel. No new permission.

CREATE FUNCTION app._dr_display_number(p_year integer, p_number integer) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN p_year IS NULL OR p_number IS NULL THEN NULL
                ELSE 'BR-' || p_year::text || '-' || lpad(p_number::text, greatest(4, length(p_number::text)), '0') END
  $$;

CREATE FUNCTION app._dr_number_matches(p_year integer, p_number integer, p_text text) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t text := upper(btrim(coalesce(p_text, '')));
    m text[];
  BEGIN
    IF p_number IS NULL OR p_year IS NULL THEN
      RETURN false;
    END IF;
    IF t ~ '^[0-9]{1,9}$' THEN
      RETURN t::integer = p_number;
    END IF;
    m := regexp_match(t, '^(?:(BR)-)?([0-9]{4})-([0-9]{1,9})$');
    IF m IS NULL THEN
      RETURN false;
    END IF;
    RETURN m[2]::integer = p_year AND m[3]::integer = p_number;
  END
  $$;

CREATE OR REPLACE FUNCTION app._system_source_types() RETURNS text[]
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT ARRAY['material_usage', 'production_run', 'stock_correction', 'transfer',
                 'receipt_line', 'delivery_note_line', 'invoice_line', 'supplier_invoice_line',
                 'delivery_return_line']::text[]
  $$;

CREATE TABLE public.delivery_returns (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies (id),
  number           integer CHECK (number >= 1),
  year             integer,
  delivery_note_id uuid NOT NULL,
  customer_id      uuid NOT NULL,
  status           app.delivery_status NOT NULL DEFAULT 'draft',
  reason           text NOT NULL CHECK (reason IN ('refus', 'erreur', 'abime', 'perime', 'autre')),
  note             text CHECK (note IS NULL OR (note = btrim(note) AND note <> '' AND length(note) <= 500)),
  return_date      date NOT NULL,
  location_id      uuid NOT NULL,
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  posted_by        uuid,
  posted_at        timestamptz,
  cancelled_by     uuid,
  cancelled_at     timestamptz,
  UNIQUE (company_id, id),
  UNIQUE (company_id, year, number),
  CHECK ((number IS NULL) = (year IS NULL)),
  CHECK ((number IS NULL) = (posted_by IS NULL AND posted_at IS NULL)),
  CHECK (status <> 'draft' OR number IS NULL),
  CHECK (status <> 'posted' OR number IS NOT NULL),
  CHECK ((status = 'cancelled') = (cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL)),
  FOREIGN KEY (company_id, delivery_note_id) REFERENCES public.delivery_notes (company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, location_id) REFERENCES public.locations (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, posted_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, cancelled_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX delivery_returns_note_idx ON public.delivery_returns (company_id, delivery_note_id);

CREATE TABLE public.delivery_return_lines (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id            uuid NOT NULL REFERENCES public.companies (id),
  delivery_return_id    uuid NOT NULL,
  position              integer NOT NULL CHECK (position >= 1),
  delivery_note_line_id uuid NOT NULL,
  item_id               uuid NOT NULL,
  unit_id               uuid NOT NULL,
  qty                   numeric(14,3) NOT NULL CHECK (qty > 0),
  qty_base              numeric(14,3) NOT NULL CHECK (qty_base > 0),
  return_to             text NOT NULL CHECK (return_to IN ('stock', 'damaged')),
  batch_id              uuid,
  UNIQUE (company_id, id),
  UNIQUE (delivery_return_id, position),
  FOREIGN KEY (company_id, delivery_return_id) REFERENCES public.delivery_returns (company_id, id),
  FOREIGN KEY (company_id, delivery_note_line_id) REFERENCES public.delivery_note_lines (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, unit_id) REFERENCES public.units (company_id, id),
  FOREIGN KEY (company_id, item_id, batch_id) REFERENCES public.batches (company_id, item_id, id)
);
CREATE INDEX delivery_return_lines_note_line_idx ON public.delivery_return_lines (company_id, delivery_note_line_id);

CREATE TRIGGER delivery_returns_immutable BEFORE UPDATE OR DELETE ON public.delivery_returns
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('header', 'draft');
CREATE TRIGGER delivery_return_lines_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.delivery_return_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('lines', 'delivery_returns', 'delivery_return_id', 'draft');

DO $$
DECLARE
  tb text;
BEGIN
  FOREACH tb IN ARRAY ARRAY['delivery_returns', 'delivery_return_lines'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_owner', tb);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tb);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', tb);
    EXECUTE format('GRANT SELECT ON public.%I TO app_user', tb);
    EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.audit_row()', tb);
  END LOOP;
END $$;

CREATE POLICY delivery_returns_select ON public.delivery_returns FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('sales.view')));
CREATE POLICY delivery_return_lines_select ON public.delivery_return_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('sales.view')));

CREATE FUNCTION app._dn_line_returned(p_dn_line_id uuid) RETURNS numeric
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(sum(rl.qty_base), 0)
      FROM public.delivery_return_lines rl
      JOIN public.delivery_returns r ON r.company_id = rl.company_id AND r.id = rl.delivery_return_id
     WHERE rl.company_id = app.current_company_id() AND rl.delivery_note_line_id = p_dn_line_id AND r.status = 'posted'
  $$;

CREATE FUNCTION app._order_line_returned(p_order_line_id uuid) RETURNS numeric
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(sum(rl.qty_base), 0)
      FROM public.delivery_return_lines rl
      JOIN public.delivery_returns r ON r.company_id = rl.company_id AND r.id = rl.delivery_return_id
      JOIN public.delivery_note_lines dl ON dl.company_id = rl.company_id AND dl.id = rl.delivery_note_line_id
     WHERE rl.company_id = app.current_company_id() AND dl.sales_order_line_id = p_order_line_id AND r.status = 'posted'
  $$;

CREATE FUNCTION app._order_line_on_documents(p_order_line_id uuid, p_kind app.receivable_kind, p_with_return boolean) RETURNS numeric
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(sum(coalesce(l.qty_base, l.qty)), 0)
      FROM public.invoice_lines l
      JOIN public.invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
     WHERE l.company_id = app.current_company_id() AND l.sales_order_line_id = p_order_line_id
       AND i.kind = p_kind AND i.status IN ('draft', 'posted')
       AND (NOT p_with_return OR l.return_to IS NOT NULL)
  $$;

CREATE OR REPLACE FUNCTION app.order_line_invoicing(p_line_ids uuid[])
  RETURNS TABLE (order_line_id uuid, sales_order_id uuid, invoice_policy text, ordered numeric, delivered numeric,
                 invoiced numeric, basis numeric, to_invoice numeric)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH co AS (SELECT app.current_company_id() AS id),
    ol AS MATERIALIZED (
      SELECT l.id, l.sales_order_id, l.item_id, coalesce(l.qty_base, l.qty) AS ordered, it.invoice_policy,
             o.status = 'closed' AS closed
        FROM public.sales_order_lines l
        JOIN co ON l.company_id = co.id
        JOIN public.sales_orders o ON o.company_id = l.company_id AND o.id = l.sales_order_id
        LEFT JOIN public.items it ON it.company_id = l.company_id AND it.id = l.item_id
       WHERE l.id = ANY (p_line_ids)
    ),
    dl AS (
      SELECT x.sales_order_line_id AS id, sum(x.qty_base) AS q
        FROM public.delivery_note_lines x
        JOIN co ON x.company_id = co.id
        JOIN public.delivery_notes d ON d.company_id = x.company_id AND d.id = x.delivery_note_id
       WHERE x.sales_order_line_id IN (SELECT ol.id FROM ol) AND d.status = 'posted'
       GROUP BY x.sales_order_line_id
    ),
    rt AS (
      SELECT x.sales_order_line_id AS id, sum(rl.qty_base) AS q
        FROM public.delivery_return_lines rl
        JOIN co ON rl.company_id = co.id
        JOIN public.delivery_returns r ON r.company_id = rl.company_id AND r.id = rl.delivery_return_id
        JOIN public.delivery_note_lines x ON x.company_id = rl.company_id AND x.id = rl.delivery_note_line_id
       WHERE x.sales_order_line_id IN (SELECT ol.id FROM ol) AND r.status = 'posted'
       GROUP BY x.sales_order_line_id
    ),
    il AS (
      SELECT x.sales_order_line_id AS id,
             sum(CASE WHEN i.kind = 'invoice' THEN 1 ELSE -1 END * coalesce(x.qty_base, x.qty)) AS q
        FROM public.invoice_lines x
        JOIN co ON x.company_id = co.id
        JOIN public.invoices i ON i.company_id = x.company_id AND i.id = x.invoice_id
       WHERE x.sales_order_line_id IN (SELECT ol.id FROM ol)
         AND ((i.kind = 'invoice' AND i.status <> 'cancelled') OR (i.kind = 'credit_note' AND i.status = 'posted'))
       GROUP BY x.sales_order_line_id
    ),
    f AS (
      SELECT ol.id, ol.sales_order_id, ol.invoice_policy, ol.ordered,
             CASE WHEN ol.item_id IS NOT NULL THEN coalesce(dl.q, 0) - coalesce(rt.q, 0) END AS delivered,
             coalesce(il.q, 0) AS invoiced,
             CASE WHEN ol.item_id IS NOT NULL AND (ol.invoice_policy = 'delivery' OR ol.closed) THEN coalesce(dl.q, 0) - coalesce(rt.q, 0)
                  ELSE ol.ordered - coalesce(rt.q, 0) END AS basis
        FROM ol
        LEFT JOIN dl ON dl.id = ol.id
        LEFT JOIN rt ON rt.id = ol.id
        LEFT JOIN il ON il.id = ol.id
    )
    SELECT f.id, f.sales_order_id, f.invoice_policy, f.ordered, f.delivered, f.invoiced, f.basis,
           greatest(f.basis - f.invoiced, 0)
      FROM f
  $$;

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
             ol.unit_price_centimes, ol.vat_rate_bp,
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
      SELECT * INTO a FROM app._line_amounts(v_qty, r.unit_price_centimes, r.vat_rate_bp, v_incl);
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        delivery_note_line_id, sales_order_line_id)
      VALUES (v_company, v_id, pos, r.item_id, r.description, r.unit_id, v_qty, v_dn_base,
              r.unit_price_centimes, r.vat_rate_bp, a.ht, a.vat, a.ttc, r.dnl, r.ol);
    END LOOP;
    IF pos = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    UPDATE public.invoices i
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
      FROM (SELECT sum(l.ht_centimes)::bigint AS ht, sum(l.vat_centimes)::bigint AS vat, sum(l.ttc_centimes)::bigint AS ttc
              FROM public.invoice_lines l WHERE l.invoice_id = v_id) s
     WHERE i.id = v_id;
    PERFORM app._invoice_over_order(v_id);
    RETURN v_id;
  END
  $$;

CREATE OR REPLACE FUNCTION app.delivery_notes_to_invoice(p_ids uuid[]) RETURNS SETOF uuid
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH co AS (SELECT app.current_company_id() AS id),
    n AS MATERIALIZED (
      SELECT d.id FROM public.delivery_notes d JOIN co ON d.company_id = co.id
       WHERE d.id = ANY (p_ids) AND d.status = 'posted'
         AND NOT EXISTS (
               SELECT 1 FROM public.delivery_note_lines dl
                 JOIN public.invoice_lines il ON il.company_id = dl.company_id AND il.delivery_note_line_id = dl.id
                 JOIN public.invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
                WHERE dl.company_id = d.company_id AND dl.delivery_note_id = d.id AND i.status <> 'cancelled')
    ),
    nl AS MATERIALIZED (
      SELECT dl.delivery_note_id, dl.sales_order_line_id
        FROM public.delivery_note_lines dl JOIN co ON dl.company_id = co.id
       WHERE dl.delivery_note_id IN (SELECT n.id FROM n)
         AND dl.qty_base > (SELECT coalesce(sum(rl.qty_base), 0)
                              FROM public.delivery_return_lines rl
                              JOIN public.delivery_returns r ON r.company_id = rl.company_id AND r.id = rl.delivery_return_id
                             WHERE rl.company_id = dl.company_id AND rl.delivery_note_line_id = dl.id AND r.status = 'posted')
    ),
    f AS (
      SELECT * FROM app.order_line_invoicing(ARRAY(SELECT DISTINCT nl.sales_order_line_id FROM nl WHERE nl.sales_order_line_id IS NOT NULL))
    )
    SELECT DISTINCT nl.delivery_note_id
      FROM nl LEFT JOIN f ON f.order_line_id = nl.sales_order_line_id
     WHERE nl.sales_order_line_id IS NULL OR f.to_invoice > 0
  $$;

CREATE FUNCTION app.tg_delivery_note_returned() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF OLD.status = 'posted' AND NEW.status = 'cancelled' AND EXISTS (
         SELECT 1 FROM public.delivery_returns r
          WHERE r.company_id = NEW.company_id AND r.delivery_note_id = NEW.id AND r.status = 'posted') THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER delivery_note_returned BEFORE UPDATE OF status ON public.delivery_notes
  FOR EACH ROW EXECUTE FUNCTION app.tg_delivery_note_returned();

CREATE FUNCTION app.tg_credit_after_return() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_ret numeric;
  BEGIN
    IF NEW.return_to IS NULL OR NEW.corrects_line_id IS NULL OR NEW.sales_order_line_id IS NULL THEN
      RETURN NEW;
    END IF;
    PERFORM 1 FROM public.sales_order_lines ol
     WHERE ol.company_id = NEW.company_id AND ol.id = NEW.sales_order_line_id FOR NO KEY UPDATE;
    v_ret := app._order_line_returned(NEW.sales_order_line_id);
    IF v_ret > 0 AND v_ret + app._order_line_on_documents(NEW.sales_order_line_id, 'credit_note', true)
                     + coalesce(NEW.qty_base, NEW.qty) > app._order_line_delivered(NEW.sales_order_line_id) THEN
      RAISE EXCEPTION 'over_credit';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER credit_after_return BEFORE INSERT ON public.invoice_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_credit_after_return();

CREATE FUNCTION app._dr_check_header(d public.delivery_notes, p_reason text, p_date date, p_location_id uuid) RETURNS uuid
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_kind app.location_kind;
  BEGIN
    IF p_reason IS NULL OR p_reason NOT IN ('refus', 'erreur', 'abime', 'perime', 'autre') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_date IS NOT NULL AND (p_date > app.today() OR p_date < d.delivery_date) THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF p_location_id IS NULL THEN
      RETURN d.location_id;
    END IF;
    SELECT l.kind INTO v_kind FROM public.locations l WHERE l.company_id = d.company_id AND l.id = p_location_id;
    IF v_kind IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_kind = 'damaged' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN p_location_id;
  END
  $$;

CREATE FUNCTION app._dr_write_lines(p_return_id uuid, p_dn_id uuid, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    l jsonb;
    pos integer := 0;
    v_dnl uuid;
    v_qty numeric;
    v_base numeric(14,3);
    v_ret text;
    v_batch uuid;
    v_key text;
    v_seen text[] := '{}';
    d public.delivery_note_lines%ROWTYPE;
    v_tracks boolean;
  BEGIN
    PERFORM app._json_array(p_lines);
    IF jsonb_array_length(p_lines) = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF jsonb_array_length(p_lines) > 200 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    DELETE FROM public.delivery_return_lines x WHERE x.company_id = v_company AND x.delivery_return_id = p_return_id;
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      PERFORM app._json_keys(l, ARRAY['delivery_note_line_id', 'qty', 'return_to', 'batch_id']);
      v_dnl := app._j_uuid(l, 'delivery_note_line_id');
      v_qty := app._j_num(l, 'qty');
      v_ret := coalesce(app._j_text(l, 'return_to'), 'stock');
      v_batch := app._j_uuid(l, 'batch_id');
      SELECT * INTO d FROM public.delivery_note_lines x
       WHERE x.company_id = v_company AND x.id = v_dnl AND x.delivery_note_id = p_dn_id;
      IF NOT FOUND OR v_ret NOT IN ('stock', 'damaged') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_key := v_dnl::text || ':' || v_ret || ':' || coalesce(v_batch::text, '-');
      IF v_key = ANY (v_seen) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_seen := v_seen || v_key;
      IF v_qty IS NULL OR v_qty <= 0 OR v_qty >= 100000000000 OR v_qty::numeric(14,3) <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_qty := v_qty::numeric(14,3);
      v_base := app.to_base_qty(d.item_id, d.unit_id, v_qty);
      IF v_base <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = d.item_id;
      IF v_batch IS NOT NULL AND (NOT v_tracks OR NOT EXISTS (
           SELECT 1 FROM public.stock_movements m
            WHERE m.company_id = v_company AND m.source_type = 'delivery_note_line' AND m.source_id = d.id
              AND m.movement_type = 'delivery' AND m.batch_id = v_batch)) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      INSERT INTO public.delivery_return_lines (company_id, delivery_return_id, position, delivery_note_line_id, item_id, unit_id,
                                                qty, qty_base, return_to, batch_id)
      VALUES (v_company, p_return_id, pos, d.id, d.item_id, d.unit_id, v_qty, v_base, v_ret, v_batch);
    END LOOP;
    IF EXISTS (SELECT 1
                 FROM (SELECT x.delivery_note_line_id AS dnl, sum(x.qty) AS q, sum(x.qty_base) AS qb
                         FROM public.delivery_return_lines x
                        WHERE x.company_id = v_company AND x.delivery_return_id = p_return_id
                        GROUP BY x.delivery_note_line_id) t
                 JOIN public.delivery_note_lines dl ON dl.company_id = v_company AND dl.id = t.dnl
                WHERE t.q > dl.qty OR t.qb > dl.qty_base) THEN
      RAISE EXCEPTION 'over_returned';
    END IF;
  END
  $$;

CREATE FUNCTION app.create_delivery_return(
  p_delivery_note_id uuid,
  p_lines jsonb,
  p_reason text,
  p_return_date date DEFAULT NULL,
  p_location_id uuid DEFAULT NULL,
  p_note text DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    d public.delivery_notes%ROWTYPE;
    v_location uuid;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    SELECT * INTO d FROM public.delivery_notes x WHERE x.company_id = v_company AND x.id = p_delivery_note_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF d.status <> 'posted' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    v_location := app._dr_check_header(d, p_reason, p_return_date, p_location_id);
    INSERT INTO public.delivery_returns (company_id, delivery_note_id, customer_id, reason, note, return_date, location_id, created_by)
    VALUES (v_company, d.id, d.customer_id, p_reason, nullif(btrim(p_note), ''), coalesce(p_return_date, app.today()), v_location,
            app.current_user_id())
    RETURNING id INTO v_id;
    PERFORM app._dr_write_lines(v_id, d.id, p_lines);
    RETURN v_id;
  END
  $$;

CREATE FUNCTION app.update_delivery_return(
  p_id uuid,
  p_lines jsonb,
  p_reason text,
  p_return_date date DEFAULT NULL,
  p_location_id uuid DEFAULT NULL,
  p_note text DEFAULT NULL
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    r public.delivery_returns%ROWTYPE;
    d public.delivery_notes%ROWTYPE;
    v_location uuid;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    SELECT * INTO r FROM public.delivery_returns x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'draft' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    SELECT * INTO d FROM public.delivery_notes x WHERE x.company_id = v_company AND x.id = r.delivery_note_id;
    v_location := app._dr_check_header(d, p_reason, p_return_date, p_location_id);
    UPDATE public.delivery_returns
       SET reason = p_reason, note = nullif(btrim(p_note), ''), return_date = coalesce(p_return_date, app.today()),
           location_id = v_location
     WHERE id = r.id;
    PERFORM app._dr_write_lines(r.id, d.id, p_lines);
  END
  $$;

CREATE FUNCTION app.post_delivery_return(p_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    r public.delivery_returns%ROWTYPE;
    d public.delivery_notes%ROWTYPE;
    l record;
    b record;
    v_damaged uuid;
    v_loc uuid;
    v_project uuid;
    v_left numeric(14,3);
    v_take numeric(14,3);
    v_avail numeric(14,3);
    v_year integer;
    v_number integer;
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    SELECT * INTO r FROM public.delivery_returns x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    SELECT * INTO d FROM public.delivery_notes x WHERE x.company_id = v_company AND x.id = r.delivery_note_id FOR NO KEY UPDATE;
    IF d.status <> 'posted' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.delivery_return_lines x WHERE x.company_id = v_company AND x.delivery_return_id = r.id) THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF r.return_date > app.today() OR r.return_date < d.delivery_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    PERFORM 1 FROM public.sales_order_lines ol
     WHERE ol.company_id = v_company
       AND ol.id IN (SELECT dl.sales_order_line_id
                       FROM public.delivery_return_lines rl
                       JOIN public.delivery_note_lines dl ON dl.company_id = rl.company_id AND dl.id = rl.delivery_note_line_id
                      WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id)
     ORDER BY ol.id FOR NO KEY UPDATE;

    IF EXISTS (SELECT 1
                 FROM (SELECT rl.delivery_note_line_id AS dnl, sum(rl.qty_base) AS q
                         FROM public.delivery_return_lines rl
                        WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id
                        GROUP BY rl.delivery_note_line_id) t
                 JOIN public.delivery_note_lines dl ON dl.company_id = v_company AND dl.id = t.dnl
                WHERE t.q + app._dn_line_returned(dl.id) > dl.qty_base) THEN
      RAISE EXCEPTION 'over_returned';
    END IF;
    FOR l IN
      SELECT dl.sales_order_line_id AS ol, sum(rl.qty_base) AS q
        FROM public.delivery_return_lines rl
        JOIN public.delivery_note_lines dl ON dl.company_id = rl.company_id AND dl.id = rl.delivery_note_line_id
       WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id AND dl.sales_order_line_id IS NOT NULL
       GROUP BY dl.sales_order_line_id
    LOOP
      IF l.q + app._order_line_returned(l.ol) + app._order_line_on_documents(l.ol, 'credit_note', false)
         > app._order_line_delivered(l.ol) THEN
        RAISE EXCEPTION 'over_returned';
      END IF;
      IF app._order_line_on_documents(l.ol, 'invoice', false) > app._order_line_delivered(l.ol) - app._order_line_returned(l.ol) - l.q THEN
        RAISE EXCEPTION 'return_invoiced';
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1
                 FROM public.delivery_return_lines rl
                 JOIN public.delivery_note_lines dl ON dl.company_id = rl.company_id AND dl.id = rl.delivery_note_line_id
                WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id AND dl.sales_order_line_id IS NULL
                  AND app._dn_line_invoiced(dl.id)) THEN
      RAISE EXCEPTION 'return_invoiced';
    END IF;

    IF EXISTS (SELECT 1 FROM public.delivery_return_lines x
                WHERE x.company_id = v_company AND x.delivery_return_id = r.id AND x.return_to = 'damaged') THEN
      SELECT x.id INTO v_damaged FROM public.locations x WHERE x.company_id = v_company AND x.kind = 'damaged' AND x.active
       ORDER BY x.created_at LIMIT 1;
      IF v_damaged IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;

    v_year := extract(year FROM r.return_date)::integer;
    v_number := app.next_document_number(v_company, 'delivery_return', v_year);

    FOR l IN
      SELECT rl.*, it.tracks_batches
        FROM public.delivery_return_lines rl
        JOIN public.items it ON it.company_id = rl.company_id AND it.id = rl.item_id
       WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id
       ORDER BY rl.position
    LOOP
      v_loc := CASE l.return_to WHEN 'stock' THEN r.location_id ELSE v_damaged END;
      v_project := CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE d.project_id END;
      IF NOT l.tracks_batches THEN
        PERFORM app._post_stock_movement(l.item_id, v_loc, NULL, 'customer_return', l.qty_base, NULL,
                                         'delivery_return_line', l.id, v_project, now(), 0);
        CONTINUE;
      END IF;
      v_left := l.qty_base;
      FOR b IN
        SELECT m.batch_id, -sum(m.qty_base) AS out_q
          FROM public.stock_movements m
         WHERE m.company_id = v_company AND m.source_type = 'delivery_note_line' AND m.source_id = l.delivery_note_line_id
           AND m.movement_type = 'delivery' AND (l.batch_id IS NULL OR m.batch_id = l.batch_id)
         GROUP BY m.batch_id
         ORDER BY min(m.seq)
      LOOP
        EXIT WHEN v_left <= 0;
        SELECT b.out_q - coalesce(sum(m.qty_base), 0) INTO v_avail
          FROM public.stock_movements m
          JOIN public.delivery_return_lines x ON x.company_id = m.company_id AND x.id = m.source_id
         WHERE m.company_id = v_company AND m.source_type = 'delivery_return_line' AND m.movement_type = 'customer_return'
           AND x.delivery_note_line_id = l.delivery_note_line_id AND m.batch_id = b.batch_id;
        v_take := least(v_left, v_avail);
        IF v_take > 0 THEN
          PERFORM app._post_stock_movement(l.item_id, v_loc, b.batch_id, 'customer_return', v_take, NULL,
                                           'delivery_return_line', l.id, v_project, now(), 0);
          v_left := v_left - v_take;
        END IF;
      END LOOP;
      IF v_left > 0 THEN
        RAISE EXCEPTION 'over_returned';
      END IF;
    END LOOP;

    UPDATE public.delivery_returns
       SET status = 'posted', number = v_number, year = v_year, posted_by = app.current_user_id(), posted_at = now()
     WHERE id = r.id;
    RETURN v_number;
  END
  $$;

CREATE FUNCTION app.cancel_delivery_return(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.delivery_status;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    SELECT x.status INTO v_status FROM public.delivery_returns x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status = 'cancelled' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF v_status <> 'draft' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    UPDATE public.delivery_returns
       SET status = 'cancelled', cancelled_by = app.current_user_id(), cancelled_at = now()
     WHERE id = p_id;
  END
  $$;

CREATE FUNCTION app.create_delivery_return_once(p_event uuid, p_delivery_note_id uuid, p_lines jsonb, p_reason text,
                                                p_return_date date, p_location_id uuid, p_note text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    IF p_event IS NULL THEN
      RETURN app.create_delivery_return(p_delivery_note_id, p_lines, p_reason, p_return_date, p_location_id, p_note);
    END IF;
    h := md5(jsonb_build_array(p_delivery_note_id, coalesce(p_lines, 'null'::jsonb), p_reason, p_return_date, p_location_id, p_note)::text);
    v := app._event_begin(p_event, 'delivery_return_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.create_delivery_return(p_delivery_note_id, p_lines, p_reason, p_return_date, p_location_id, p_note);
    RETURN app._event_end(p_event, 'delivery_return_create', h, v);
  END
  $$;

CREATE FUNCTION app.post_delivery_return_once(p_event uuid, p_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    n integer;
  BEGIN
    PERFORM app.require_permission('sales.post');
    IF p_event IS NULL THEN
      RETURN app.post_delivery_return(p_id);
    END IF;
    h := md5(jsonb_build_array(p_id)::text);
    v := app._event_begin(p_event, 'delivery_return_post', h);
    IF v IS NOT NULL THEN
      SELECT x.number INTO n FROM public.delivery_returns x WHERE x.company_id = app.current_company_id() AND x.id = v;
      RETURN n;
    END IF;
    n := app.post_delivery_return(p_id);
    PERFORM app._event_end(p_event, 'delivery_return_post', h, p_id);
    RETURN n;
  END
  $$;

CREATE FUNCTION app.cancel_delivery_return_once(p_event uuid, p_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    IF p_event IS NULL THEN
      PERFORM app.cancel_delivery_return(p_id);
      RETURN p_id;
    END IF;
    h := md5(jsonb_build_array(p_id)::text);
    v := app._event_begin(p_event, 'delivery_return_cancel', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app.cancel_delivery_return(p_id);
    RETURN app._event_end(p_event, 'delivery_return_cancel', h, p_id);
  END
  $$;

CREATE FUNCTION app.delivery_note_line_returns(p_dn_line_ids uuid[])
  RETURNS TABLE (delivery_note_line_id uuid, returned_qty numeric, returned_qty_base numeric, draft_qty numeric)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT rl.delivery_note_line_id,
           coalesce(sum(rl.qty) FILTER (WHERE r.status = 'posted'), 0),
           coalesce(sum(rl.qty_base) FILTER (WHERE r.status = 'posted'), 0),
           coalesce(sum(rl.qty) FILTER (WHERE r.status = 'draft'), 0)
      FROM public.delivery_return_lines rl
      JOIN public.delivery_returns r ON r.company_id = rl.company_id AND r.id = rl.delivery_return_id
     WHERE rl.company_id = app.current_company_id() AND rl.delivery_note_line_id = ANY (p_dn_line_ids)
     GROUP BY rl.delivery_note_line_id
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._dn_line_returned(uuid)',
    'app._order_line_returned(uuid)',
    'app._order_line_on_documents(uuid, app.receivable_kind, boolean)',
    'app.tg_delivery_note_returned()',
    'app.tg_credit_after_return()',
    'app._dr_check_header(public.delivery_notes, text, date, uuid)',
    'app._dr_write_lines(uuid, uuid, jsonb)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.create_delivery_return(uuid, jsonb, text, date, uuid, text)',
    'app.update_delivery_return(uuid, jsonb, text, date, uuid, text)',
    'app.post_delivery_return(uuid)',
    'app.cancel_delivery_return(uuid)',
    'app.create_delivery_return_once(uuid, uuid, jsonb, text, date, uuid, text)',
    'app.post_delivery_return_once(uuid, uuid)',
    'app.cancel_delivery_return_once(uuid, uuid)',
    'app.delivery_note_line_returns(uuid[])',
    'app._dr_display_number(integer, integer)',
    'app._dr_number_matches(integer, integer, text)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
