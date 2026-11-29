-- 0773 (Block B5):
--   (a) app.invoice_missing_checks(uuid): reports which of company_legal, customer, and first-invoice
--       checks are missing (and their current statuses) before posting a draft invoice.
--       app.request_customer_check(uuid): opens (or returns waiting/approved) text check for a customer's
--       current legal_rev when missing.
--       app.post_invoice(uuid, uuid): restated from 0736_post_invoice_per_rate.sql:13-206 so check_required
--       names all missing check subjects in USING DETAIL (comma-separated).
--   (b) app.text_checks_page(...): restated from 0662_text_checks_subject_label.sql:44-102 so waiting checks
--       put company_legal first, first-invoice ('invoice') second, and the rest after by requested_at.

CREATE FUNCTION app.invoice_missing_checks(p_invoice_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    v_company_rev integer;
    v_customer_rev integer;
    v_company_ok boolean := false;
    v_customer_ok boolean := false;
    v_needs_first boolean := false;
    v_invoice_ok boolean := true;
    v_company_status text := 'none';
    v_customer_status text := 'none';
    v_invoice_status text := 'none';
  BEGIN
    PERFORM app.require_permission('sales.view');
    v_company := app.current_company_id();
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF i.kind <> 'invoice' OR i.status <> 'draft' THEN
      RETURN jsonb_build_object(
        'companyLegal', false,
        'companyLegalStatus', 'approved',
        'customer', false,
        'customerStatus', 'approved',
        'firstInvoice', false,
        'firstInvoiceStatus', 'approved',
        'companyId', v_company,
        'customerId', i.customer_id
      );
    END IF;

    SELECT d.legal_rev INTO v_company_rev FROM public.company_legal_details d WHERE d.company_id = v_company;
    IF v_company_rev IS NOT NULL AND v_company_rev >= 1 THEN
      v_company_ok := app._text_approved('company_legal', v_company, v_company_rev);
      SELECT coalesce((
        SELECT c.status::text FROM public.text_checks c
         WHERE c.company_id = v_company AND c.subject_type = 'company_legal'
           AND c.subject_id = v_company AND c.subject_rev = v_company_rev
         ORDER BY c.requested_at DESC, c.id DESC
         LIMIT 1
      ), 'none') INTO v_company_status;
    END IF;

    SELECT c.legal_rev INTO v_customer_rev FROM public.customers c WHERE c.company_id = v_company AND c.id = i.customer_id;
    IF v_customer_rev IS NOT NULL THEN
      v_customer_ok := app._text_approved('customer', i.customer_id, v_customer_rev);
      SELECT coalesce((
        SELECT k.status::text FROM public.text_checks k
         WHERE k.company_id = v_company AND k.subject_type = 'customer'
           AND k.subject_id = i.customer_id AND k.subject_rev = v_customer_rev
         ORDER BY k.requested_at DESC, k.id DESC
         LIMIT 1
      ), 'none') INTO v_customer_status;
    END IF;

    v_needs_first := NOT EXISTS (
      SELECT 1 FROM public.invoices x
       WHERE x.company_id = v_company AND x.customer_id = i.customer_id
         AND x.kind = 'invoice' AND x.status = 'posted'
    );
    IF v_needs_first THEN
      v_invoice_ok := app._text_approved('invoice', i.id, i.text_rev);
      SELECT coalesce((
        SELECT k.status::text FROM public.text_checks k
         WHERE k.company_id = v_company AND k.subject_type = 'invoice'
           AND k.subject_id = i.id AND k.subject_rev = i.text_rev
         ORDER BY k.requested_at DESC, k.id DESC
         LIMIT 1
      ), 'none') INTO v_invoice_status;
    END IF;

    RETURN jsonb_build_object(
      'companyLegal', NOT v_company_ok,
      'companyLegalStatus', v_company_status,
      'customer', NOT v_customer_ok,
      'customerStatus', v_customer_status,
      'firstInvoice', v_needs_first AND NOT v_invoice_ok,
      'firstInvoiceStatus', v_invoice_status,
      'companyId', v_company,
      'customerId', i.customer_id
    );
  END
  $$;

-- Opens (or returns existing waiting/approved) text check for a customer's current legal_rev.
CREATE FUNCTION app.request_customer_check(p_customer_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_row jsonb;
    v_rev integer;
    v_id uuid;
    v_status app.check_status;
  BEGIN
    IF NOT (app.has_permission('sales.manage') OR app.has_permission('partners.edit')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    v_company := app.current_company_id();
    SELECT to_jsonb(c), c.legal_rev INTO v_row, v_rev
      FROM public.customers c
     WHERE c.company_id = v_company AND c.id = p_customer_id
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT k.id, k.status INTO v_id, v_status
      FROM public.text_checks k
     WHERE k.company_id = v_company AND k.subject_type = 'customer'
       AND k.subject_id = p_customer_id AND k.subject_rev = v_rev;
    IF v_id IS NOT NULL THEN
      IF v_status IN ('waiting', 'approved') THEN
        RETURN v_id;
      END IF;
      RAISE EXCEPTION 'already_decided';
    END IF;
    RETURN app._open_text_check('customer', p_customer_id, v_rev, app._partner_snapshot(v_row));
  END
  $$;

CREATE OR REPLACE FUNCTION app.post_invoice(p_invoice_id uuid, p_deliver_location_id uuid DEFAULT NULL) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    l public.invoice_lines%ROWTYPE;
    a record;
    v_dec_rates jsonb;
    v_line_vat bigint;
    v_n integer;
    v_date date;
    v_due date;
    v_seller jsonb;
    v_buyer jsonb;
    v_rev integer;
    v_missing_checks text[] := '{}';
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
    SELECT app._decompte_compute(d.id, 'buyer') -> 'period' -> 'rates' INTO v_dec_rates
      FROM public.decomptes d WHERE d.company_id = v_company AND d.invoice_id = i.id;
    SELECT count(*) INTO v_n FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;

    IF i.vat_rounding = 'rate' AND v_dec_rates IS NULL THEN
      -- 0736: per-rate VAT rounding. Each line keeps its primary amount (HT or TTC) and a VAT
      -- allocation within 1 centime of its own rounded VAT; per rate, line VATs sum to the rule.
      FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id ORDER BY x.position LOOP
        SELECT * INTO a FROM app._line_amounts(l.qty, l.unit_price_centimes, l.vat_rate_bp, i.prices_include_vat,
                                               l.list_price_centimes, l.discount_bp);
        IF l.ht_centimes + l.vat_centimes IS DISTINCT FROM l.ttc_centimes
           OR abs(l.vat_centimes - a.vat) > 1
           OR (NOT i.prices_include_vat AND l.ht_centimes IS DISTINCT FROM a.ht)
           OR (i.prices_include_vat AND l.ttc_centimes IS DISTINCT FROM a.ttc) THEN
          RAISE EXCEPTION 'totals_mismatch';
        END IF;
      END LOOP;
      IF EXISTS (
           SELECT 1
             FROM (SELECT x.vat_rate_bp,
                          sum(x.ht_centimes)::bigint AS ht,
                          sum(x.vat_centimes)::bigint AS vat,
                          sum(x.ttc_centimes)::bigint AS ttc
                     FROM public.invoice_lines x
                    WHERE x.company_id = v_company AND x.invoice_id = i.id
                    GROUP BY x.vat_rate_bp) r
            WHERE r.vat IS DISTINCT FROM (
              CASE WHEN i.prices_include_vat
                   THEN round(r.ttc::numeric * r.vat_rate_bp / (10000 + r.vat_rate_bp))::bigint
                   ELSE round(r.ht::numeric * r.vat_rate_bp / 10000)::bigint END)) THEN
        RAISE EXCEPTION 'totals_mismatch';
      END IF;
    ELSE
      FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id ORDER BY x.position LOOP
        -- 0717: a discounted line is checked on the 0716 rule (its own list price / discount; NULL = the old rule).
        SELECT * INTO a FROM app._line_amounts(l.qty, l.unit_price_centimes, l.vat_rate_bp, i.prices_include_vat,
                                               l.list_price_centimes, l.discount_bp);
        -- MP3 (0133): a line of an invoice made from a décompte carries the décompte's period VAT of its
        -- rate (VAT on the running total), which may differ by a centime from round(HT x rate).
        v_line_vat := a.vat;
        IF v_dec_rates IS NOT NULL THEN
          v_line_vat := coalesce((SELECT (e ->> 'vat')::bigint FROM jsonb_array_elements(v_dec_rates) e
                                   WHERE (e ->> 'rate_bp')::int = l.vat_rate_bp), a.vat);
        END IF;
        IF (a.ht, v_line_vat, a.ht + v_line_vat) IS DISTINCT FROM (l.ht_centimes, l.vat_centimes, l.ttc_centimes)
           OR (v_dec_rates IS NULL AND a.ttc IS DISTINCT FROM l.ttc_centimes) THEN
          RAISE EXCEPTION 'totals_mismatch';
        END IF;
      END LOOP;
    END IF;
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

    -- 0773: collect all missing checks (company_legal, customer, first invoice) and report them in DETAIL.
    SELECT d.legal_rev INTO v_rev FROM public.company_legal_details d WHERE d.company_id = v_company;
    IF v_rev IS NULL OR v_rev < 1 OR NOT app._text_approved('company_legal', v_company, v_rev) THEN
      v_missing_checks := array_append(v_missing_checks, 'company_legal');
    END IF;
    SELECT c.legal_rev INTO v_rev FROM public.customers c WHERE c.company_id = v_company AND c.id = i.customer_id;
    IF v_rev IS NULL OR NOT app._text_approved('customer', i.customer_id, v_rev) THEN
      v_missing_checks := array_append(v_missing_checks, 'customer');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.invoices x
                    WHERE x.company_id = v_company AND x.customer_id = i.customer_id AND x.kind = 'invoice'
                      AND x.status = 'posted') THEN
      IF NOT app._text_approved('invoice', i.id, i.text_rev) THEN
        v_missing_checks := array_append(v_missing_checks, 'invoice');
      END IF;
    END IF;
    IF cardinality(v_missing_checks) > 0 THEN
      RAISE EXCEPTION 'check_required' USING DETAIL = array_to_string(v_missing_checks, ',');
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

CREATE OR REPLACE FUNCTION app.text_checks_page(
  p_status text, p_types text[], p_requester uuid, p_age text, p_decision text, p_decider uuid,
  p_from date, p_to date, p_search text, p_sort text, p_offset integer, p_limit integer
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  answer jsonb;
BEGIN
  PERFORM app.require_permission('text.check');
  IF p_status NOT IN ('waiting','decided') OR p_sort NOT IN ('asc','desc')
     OR p_offset < 0 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 80 OR length(p_search) > 100 THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  WITH matches AS MATERIALIZED (
    SELECT (f.k).id, (f.k).subject_type, (f.k).requested_by, (f.k).decided_by, f.partner_name,
           CASE WHEN p_status = 'waiting' THEN
             CASE (f.k).subject_type
               WHEN 'company_legal' THEN 0
               WHEN 'invoice' THEN 1
               ELSE 2
             END
           ELSE 0 END AS prio,
           CASE WHEN p_status = 'waiting' THEN (f.k).requested_at ELSE (f.k).decided_at END AS sort_at
      FROM app._text_checks_filtered(p_status,p_types,p_requester,p_age,p_decision,p_decider,p_from,p_to,p_search) f
  ), slice AS (
    SELECT * FROM matches ORDER BY prio ASC, CASE WHEN p_sort = 'asc' THEN sort_at END ASC,
      CASE WHEN p_sort = 'desc' THEN sort_at END DESC, id LIMIT p_limit OFFSET p_offset
  ), page_rows AS (
    SELECT m.prio, m.sort_at, m.id, jsonb_build_object(
      'id', k.id, 'subjectType', k.subject_type, 'subjectId', k.subject_id, 'subjectRev', k.subject_rev,
      'status', k.status, 'requestedAt', k.requested_at, 'requestedBy', k.requested_by, 'requestedByName', u.display_name,
      'decidedAt', k.decided_at, 'decidedBy', k.decided_by, 'decidedByName', d.display_name, 'note', k.note,
      'batchSize', b.asked, 'partnerName', m.partner_name,
      'subjectLabel', app._text_check_subject_label(k),
      'selfApproved', k.decided_by IS NOT NULL AND (k.decided_by = k.requested_by OR (k.subject_type = 'supplier_invoice' AND EXISTS (
        SELECT 1 FROM public.supplier_invoices si WHERE si.company_id=k.company_id AND si.id=k.subject_id AND si.proposed_by=k.decided_by))),
      'bill', CASE WHEN k.subject_type = 'supplier_invoice' THEN app._text_check_page_bill(k.snapshot) END
    ) AS row
    FROM slice m JOIN public.text_checks k ON k.id = m.id
    LEFT JOIN public.memberships um ON um.company_id = k.company_id AND um.user_id = k.requested_by
    LEFT JOIN public.users u ON u.id = um.user_id
    LEFT JOIN public.memberships dm ON dm.company_id = k.company_id AND dm.user_id = k.decided_by
    LEFT JOIN public.users d ON d.id = dm.user_id
    LEFT JOIN public.text_check_batches b ON b.company_id = k.company_id AND b.id = k.batch_id
  ), types AS (
    SELECT subject_type AS type, count(*) AS count FROM matches GROUP BY subject_type
  ), requesters AS (
    SELECT requested_by AS id, count(*) AS count FROM matches GROUP BY requested_by
  ), deciders AS (
    SELECT decided_by AS id, count(*) AS count FROM matches WHERE decided_by IS NOT NULL GROUP BY decided_by
  )
  SELECT jsonb_build_object('total', (SELECT count(*) FROM matches),
    'rows', coalesce((SELECT jsonb_agg(row ORDER BY prio ASC, CASE WHEN p_sort='asc' THEN sort_at END ASC,
      CASE WHEN p_sort='desc' THEN sort_at END DESC, id) FROM page_rows), '[]'::jsonb),
    'facets', jsonb_build_object(
      'types', coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.type) FROM types t), '[]'::jsonb),
      'requesters', coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', u.display_name, 'count', t.count)
         ORDER BY u.display_name, t.id) FROM requesters t LEFT JOIN public.memberships m ON m.company_id = app.current_company_id() AND m.user_id = t.id
         LEFT JOIN public.users u ON u.id = m.user_id), '[]'::jsonb),
      'deciders', coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', u.display_name, 'count', t.count)
         ORDER BY u.display_name, t.id) FROM deciders t LEFT JOIN public.memberships m ON m.company_id = app.current_company_id() AND m.user_id = t.id
         LEFT JOIN public.users u ON u.id = m.user_id), '[]'::jsonb)))
    INTO answer;
  RETURN answer;
END
$$;

ALTER FUNCTION app.invoice_missing_checks(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.invoice_missing_checks(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.invoice_missing_checks(uuid) TO app_user;

ALTER FUNCTION app.request_customer_check(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.request_customer_check(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.request_customer_check(uuid) TO app_user;

ALTER FUNCTION app.post_invoice(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.post_invoice(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_invoice(uuid, uuid) TO app_user;

ALTER FUNCTION app.text_checks_page(text,text[],uuid,text,text,uuid,date,date,text,text,integer,integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.text_checks_page(text,text[],uuid,text,text,uuid,date,date,text,text,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.text_checks_page(text,text[],uuid,text,text,uuid,date,date,text,text,integer,integer) TO app_user;
