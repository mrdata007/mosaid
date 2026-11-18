-- 0077: invoice policy per item (Ali 2026-11-18: "like Odoo, per product") + one over-invoice rule
-- for create, update and post (Fable verdict A3b ruling 1, Brief A3b-fix in
-- docs/superpowers/plans/2026-11-18-web-next-ops-audit.md). REVIEW STOP: money.
--
-- 1. public.items.invoice_policy text NOT NULL DEFAULT 'order', CHECK ('order' | 'delivery'):
--      'order'    "Quantités commandées": an order line may be invoiced up to the ORDERED quantity,
--                 delivered or not (Odoo 17's default: addons/sale/models/product_template.py,
--                 _compute_invoice_policy sets 'order'). Existing items get 'order' too.
--      'delivery' "Quantités livrées": up to the quantity DELIVERED on posted delivery notes.
--    A service line (no item) is always invoiced up to the ordered quantity.
--    Audited: the audit_row trigger on items fires only on an UPDATE that changes invoice_policy
--    (old and new row, who, device). Item creation and other item edits stay unlogged (items hold
--    no amount; an insert line would also show as "created" in the item's chatter, 0045).
--    Written by app.save_item (catalog.edit) only.
-- 2. app.order_line_invoicing(line_ids): THE per-order-line figures, base unit (qty_base, else qty
--    for a line without an item): ordered; delivered (posted notes; NULL for a service line);
--    invoiced = lines of invoices that are not cancelled (drafts included) minus lines of POSTED
--    credit notes (a draft credit note does not lower it); basis = delivered for an item with
--    policy 'delivery', else ordered; to_invoice = max(basis - invoiced, 0). A CLOSED order
--    (orders.close: "the undelivered rest is closed") uses delivered for every item line whatever
--    the policy: its rest will never be delivered, and posting an invoice that delivers goods on a
--    closed order is refused anyway (_post_delivery_note: invalid_transition). Invoker, own company
--    only. Read by orders.list / orders.get / orders.aggregate / orders.calendar (api) and by:
-- 3. app._invoice_over_order(invoice_id): locks the order lines the invoice names (FOR UPDATE, id
--    order) and THEN sums, so two drafts on the same line made at the same moment wait for each
--    other and the second one sees the first; any of those lines invoiced above its basis ->
--    over_invoiced. Called at the end of app.create_invoice (so create_invoice_once too),
--    app.create_invoice_from_delivery_notes (so its _once too), app.update_invoice_draft (when lines
--    are given) and app.post_invoice (before goods are delivered with the invoice: a delivery note
--    may have been cancelled after the draft was made). Bodies otherwise unchanged (0029 / 0035 / 0076).
-- 4. app.save_item: key invoice_policy ('order' | 'delivery'; anything else, null included ->
--    invalid_event); a new item without it -> 'order'.
-- 5. REVOKE app.update_invoice (no ceiling) from app_user: no op calls it since 0076.
-- 6. (Verdict 0077) app.post_invoice never moves stock for a line that names an order line: only a
--    counter-sale item line (no delivery note line, no order line) is delivered with the invoice.
--    "Invoice before delivery" (policy 'order') bills without touching stock; goods leave by a note.
-- 7. (Verdict 0077) app._delivery_note_linked: cancelling a posted note is also refused when a
--    'delivery' (or closed-order) item line would keep posted invoices minus credits above delivered;
--    the note's order lines are locked first (same lock order as the ceiling).
-- 8. (Verdict 0077) app.delivery_notes_to_invoice(ids): the "à facturer" rule of deliveries.list/get.
--
-- Error codes: over_invoiced, invalid_event, and those of the functions called.

-- ---------------------------------------------------------------------------------------------
-- 1. The column, audited
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.items ADD COLUMN invoice_policy text NOT NULL DEFAULT 'order'
  CONSTRAINT items_invoice_policy_check CHECK (invoice_policy IN ('order', 'delivery'));

CREATE TRIGGER audit_row AFTER UPDATE OF invoice_policy ON public.items
  FOR EACH ROW WHEN (OLD.invoice_policy IS DISTINCT FROM NEW.invoice_policy) EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- 2. Per order line: ordered / delivered / invoiced / basis / to_invoice
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.order_line_invoicing(p_line_ids uuid[])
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
             CASE WHEN ol.item_id IS NOT NULL THEN coalesce(dl.q, 0) END AS delivered,
             coalesce(il.q, 0) AS invoiced,
             CASE WHEN ol.item_id IS NOT NULL AND (ol.invoice_policy = 'delivery' OR ol.closed) THEN coalesce(dl.q, 0)
                  ELSE ol.ordered END AS basis
        FROM ol
        LEFT JOIN dl ON dl.id = ol.id
        LEFT JOIN il ON il.id = ol.id
    )
    SELECT f.id, f.sales_order_id, f.invoice_policy, f.ordered, f.delivered, f.invoiced, f.basis,
           greatest(f.basis - f.invoiced, 0)
      FROM f
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. The ceiling
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._invoice_over_order(p_invoice_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_lines uuid[];
  BEGIN
    SELECT coalesce(array_agg(DISTINCT l.sales_order_line_id), '{}') INTO v_lines
      FROM public.invoice_lines l
     WHERE l.company_id = v_company AND l.invoice_id = p_invoice_id AND l.sales_order_line_id IS NOT NULL;
    IF cardinality(v_lines) = 0 THEN
      RETURN;
    END IF;
    -- Lock first, sum after (a new statement, so a new snapshot under READ COMMITTED). FOR NO KEY
    -- UPDATE: two callers still wait for each other, but the KEY SHARE that every invoice_lines /
    -- delivery_note_lines insert takes on its order line (foreign key) does not wait on it, so two
    -- drafts that inserted their lines first cannot deadlock here (FOR UPDATE would: 40P01).
    PERFORM 1 FROM public.sales_order_lines ol
     WHERE ol.company_id = v_company AND ol.id = ANY (v_lines)
     ORDER BY ol.id FOR NO KEY UPDATE;
    IF EXISTS (SELECT 1 FROM app.order_line_invoicing(v_lines) f WHERE f.invoiced > f.basis) THEN
      RAISE EXCEPTION 'over_invoiced';
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. create_invoice (0029 body + the ceiling)
-- ---------------------------------------------------------------------------------------------

-- sales.manage. A draft invoice. Order: of the company (not_found), same customer
-- (partner_mismatch), not cancelled (invalid_transition); its project is used when none is given;
-- its prices_include_vat is used (else the company's). Project open. Due date before the invoice
-- date -> invalid_date. The date may be left NULL (the posting day is then used).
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
    PERFORM app._invoice_over_order(v_id);
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. create_invoice_from_delivery_notes (0029 body + the ceiling)
-- ---------------------------------------------------------------------------------------------

-- sales.manage. One draft invoice for posted delivery notes of one customer: one line per note line,
-- priced from its order line (quantity in the order line's unit). Empty list -> invalid_event; a
-- note of another company -> not_found; not posted -> invalid_transition; another customer ->
-- partner_mismatch; a line without an order line -> price_required; a line already on a live
-- invoice -> document_linked; orders with different price modes -> invalid_event.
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
    PERFORM app._invoice_over_order(v_id);
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. update_invoice_draft (0076: same contract; the ceiling is now the shared helper)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.update_invoice_draft(p_invoice_id uuid, p_header jsonb, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('sales.manage');
    PERFORM app.update_invoice(p_invoice_id, p_header, p_lines);
    IF p_lines IS NULL THEN
      RETURN;
    END IF;
    PERFORM app._invoice_over_order(p_invoice_id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. post_invoice (0035 body + the ceiling before the stock part)
-- ---------------------------------------------------------------------------------------------

-- sales.post. Body of 0035 + app._invoice_over_order (0077) before the stock part.
CREATE OR REPLACE FUNCTION app.post_invoice(p_invoice_id uuid, p_deliver_location_id uuid DEFAULT NULL) RETURNS integer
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
    PERFORM app._require_invoicing_live();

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

    -- 0077: the order lines' ceiling (by item invoice policy), lines locked.
    PERFORM app._invoice_over_order(i.id);

    -- Stock: lines already delivered must still be on posted notes and on no other live invoice;
    -- item lines not delivered yet need a location. 0077 (Verdict 0077, FIX FIRST 1): only a counter
    -- sale line (item, no delivery note line AND no order line) is delivered with the invoice; a line
    -- that names an order line never moves stock here (order goods leave by a delivery note only).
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
                AND x.sales_order_line_id IS NULL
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
       SET status = 'posted', number = v_number, year = v_year,
           display_number = app._company_display_number('invoice', v_year, v_number), invoice_date = v_date, due_date = v_due,
           delivery_date = coalesce(v_delivery, delivery_date), seller_legal = v_seller, buyer_legal = v_buyer,
           posted_by = app.current_user_id(), posted_at = now()
     WHERE id = i.id;
    RETURN v_number;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. save_item (0061 body + invoice_policy)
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
  BEGIN
    PERFORM app.require_permission('catalog.edit');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p, ARRAY['id', 'code', 'name', 'photo_path', 'base_unit_id', 'min_qty_base', 'tracks_batches', 'active',
                                    'sale_price_centimes', 'sale_vat_rate_bp', 'invoice_policy']);
    -- 0077: invoice policy, 'order' | 'delivery' (null or anything else -> invalid_event).
    IF p ? 'invoice_policy' THEN
      v_policy := CASE WHEN jsonb_typeof(p -> 'invoice_policy') = 'string' THEN p ->> 'invoice_policy' END;
      IF v_policy IS NULL OR v_policy NOT IN ('order', 'delivery') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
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
        INSERT INTO public.items (company_id, code, name, photo_path, base_unit_id, min_qty_base, tracks_batches, active, invoice_policy)
          VALUES (v_company, v_code, coalesce(app._j_text(p, 'name'), v_code),
                  -- no photo sent -> the web placeholder (PHOTO_PLACEHOLDER_WEB); a sent one must be file:<uuid>
                  CASE WHEN p ? 'photo_path' THEN app._j_photo(p, 'photo_path', true) ELSE 'placeholder:web' END,
                  v_unit, v_min, coalesce(app._j_bool(p, 'tracks_batches'), false), coalesce(app._j_bool(p, 'active'), true),
                  coalesce(v_policy, 'order'))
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
          invoice_policy = coalesce(v_policy, i.invoice_policy)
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

-- ---------------------------------------------------------------------------------------------
-- 9. Cancelling a posted delivery note (Verdict 0077, point 2): app._delivery_note_linked (0029
--    body: a line on a live invoice) OR the cancel would leave an item order line whose basis is
--    the delivered quantity ('delivery' item, or any item of a CLOSED order) with POSTED invoices
--    minus POSTED credit notes above what stays delivered -> document_linked
--    (app.cancel_delivery_note, 0028, its only caller). Drafts are caught at post.
--    Now plpgsql VOLATILE: the note's order lines are locked FOR NO KEY UPDATE (id order, as
--    app._invoice_over_order) BEFORE summing, so a cancel and a post_invoice on the same order line
--    run one after the other and the second sees the first (no posted invoice above delivered).
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._delivery_note_linked(p_delivery_note_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM 1 FROM public.sales_order_lines ol
     WHERE ol.company_id = app.current_company_id()
       AND ol.id IN (SELECT x.sales_order_line_id FROM public.delivery_note_lines x
                      WHERE x.company_id = app.current_company_id() AND x.delivery_note_id = p_delivery_note_id)
     ORDER BY ol.id FOR NO KEY UPDATE;
    RETURN EXISTS (SELECT 1 FROM public.delivery_note_lines dl
                    WHERE dl.company_id = app.current_company_id() AND dl.delivery_note_id = p_delivery_note_id
                      AND app._dn_line_invoiced(dl.id))
        OR EXISTS (
             SELECT 1
               FROM (SELECT dl.sales_order_line_id AS ol, sum(dl.qty_base) AS q
                       FROM public.delivery_note_lines dl
                       JOIN public.delivery_notes d ON d.company_id = dl.company_id AND d.id = dl.delivery_note_id
                      WHERE dl.company_id = app.current_company_id() AND dl.delivery_note_id = p_delivery_note_id
                        AND d.status = 'posted' AND dl.sales_order_line_id IS NOT NULL
                      GROUP BY dl.sales_order_line_id) n
               JOIN app.order_line_invoicing(ARRAY(SELECT x.sales_order_line_id FROM public.delivery_note_lines x
                                                    WHERE x.company_id = app.current_company_id()
                                                      AND x.delivery_note_id = p_delivery_note_id
                                                      AND x.sales_order_line_id IS NOT NULL)) f ON f.order_line_id = n.ol
               JOIN public.sales_orders o ON o.company_id = app.current_company_id() AND o.id = f.sales_order_id
              WHERE f.delivered IS NOT NULL AND (f.invoice_policy = 'delivery' OR o.status = 'closed')
                AND (SELECT coalesce(sum(CASE WHEN i.kind = 'invoice' THEN 1 ELSE -1 END * coalesce(il.qty_base, il.qty)), 0)
                       FROM public.invoice_lines il
                       JOIN public.invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
                      WHERE il.company_id = app.current_company_id() AND il.sales_order_line_id = n.ol
                        AND i.status = 'posted' AND i.kind IN ('invoice', 'credit_note'))
                    > f.delivered - n.q);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 10. Delivery notes "à facturer" (Verdict 0077, point 3), for deliveries.list / deliveries.get:
--     of the ids given, the notes that are posted, have no line on a live invoice, and have at
--     least one line without an order line or whose order line still has to_invoice > 0
--     (app.order_line_invoicing). Invoker, own company only.
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.delivery_notes_to_invoice(p_ids uuid[]) RETURNS SETOF uuid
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
    ),
    f AS (
      SELECT * FROM app.order_line_invoicing(ARRAY(SELECT DISTINCT nl.sales_order_line_id FROM nl WHERE nl.sales_order_line_id IS NOT NULL))
    )
    SELECT DISTINCT nl.delivery_note_id
      FROM nl LEFT JOIN f ON f.order_line_id = nl.sales_order_line_id
     WHERE nl.sales_order_line_id IS NULL OR f.to_invoice > 0
  $$;

-- ---------------------------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app._invoice_over_order(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['app.order_line_invoicing(uuid[])', 'app.delivery_notes_to_invoice(uuid[])'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

-- 5. No op calls it since 0076 (invoices.update -> app.update_invoice_draft, a definer that still calls it).
REVOKE EXECUTE ON FUNCTION app.update_invoice(uuid, jsonb, jsonb) FROM app_user;
