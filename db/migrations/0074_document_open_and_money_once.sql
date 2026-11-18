-- 0074: per-document open amount + replay-safe money writes for V5 "À facturer" and Comptabilité
-- (Plan 4b step A3; audit docs/superpowers/plans/2026-11-18-web-next-ops-audit.md C-2, C-5, C-6,
-- V5-11). REVIEW STOP: money. No rule of an existing function is changed; app._aging (0035) is NOT
-- touched (the aging suite stays as it is).
--
-- 1. app._document_open_rows(direction, ids, as_of) (internal, not granted): one row per open-able
--    document (customer invoices / openings 'posted'; supplier invoices / openings 'confirmed';
--    dated on or before p_as_of), built from the SAME CTEs as app._aging (0035): credit notes dated
--    on or before p_as_of; allocations of payments dated on or before p_as_of whose status THAT day
--    (payment_status_history) is not bounced / cancelled, not released by then (released_at NULL or
--    released_on > p_as_of). The CTE text is copied from _aging, not rewritten; a test proves that,
--    per partner, sum(greatest(open, 0)) = aging total_open, sum(greatest(-open, 0)) = aging credit
--    and sum(pending) = aging pending_instruments on a fixture with a credit note, a bounced cheque
--    and a partial allocation.
--      open      = total - credited - paid      (may be negative: a credit note on a paid document)
--      paid      = live allocations that day (cleared AND pending instruments)
--      pending   = the part of paid on cheques / LCN not cleared yet ('recorded', 'deposited')
--    p_ids NULL = every document of the direction; an empty array = no row (the lists pass their
--    page's ids, never NULL). With ids, only payments allocated to those documents are read (the
--    others cannot change their figures).
-- 2. app.document_open(direction, ids, as_of) (granted, STABLE, SECURITY DEFINER): the rows of (1)
--    plus the derived figures the screens show:
--      open_centimes   = greatest(open, 0)          ("Montant dû")
--      credit_centimes = greatest(-open, 0)         (we owe the customer / the supplier owes us)
--      state  open <= 0 and pending > 0 -> 'in_payment' (En paiement: covered, a cheque still at the bank)
--             open <= 0                 -> 'paid'
--             open > 0 and credited + paid > 0 -> 'partial'
--             else                      -> 'not_paid'
--      overdue_days = p_as_of - due date (document date when no due date), only when open > 0 and
--             that is > 0; else NULL. Same day count as the aging buckets.
--    Permission: 'in' needs payments.view AND sales.view; 'out' needs supplier_payments.view AND
--    purchases.view. A caller without them gets NO ROWS (not an error), like the RLS on payment rows:
--    the list reads (invoices.list, bills.list) stay open to sales.view / purchases.view and show the
--    payment fields as null. Bad direction -> invalid_event; NULL as_of -> invalid_date.
-- 3. Replay-safe wrappers (0047 pattern: the original function's permission first, then
--    app._event_begin -> same event + same content = the first result; another kind or other
--    content -> invalid_event; then the original function, then app._event_end):
--      app.create_invoice_once                      kind 'invoice_create'           sales.manage
--      app.create_invoice_from_delivery_notes_once  kind 'invoice_from_deliveries'  sales.manage
--                                                   (the note ids are hashed sorted: the same set in
--                                                   another order is the same content)
--      app.allocate_payment_once(direction)         kind 'payment_allocate'   payments.record ('in') /
--                                                   supplier_payments.record ('out'); a payment of the
--                                                   other direction -> not_found. Result = allocation id.
--      app.release_allocation_once(direction)       kind 'allocation_release' same permissions; an
--                                                   allocation of the other direction -> not_found.
--                                                   Result = the allocation id. A second release
--                                                   with ANOTHER event -> already_decided (0033).
--    payments.set_status: app.set_payment_status_once (0055) already passes every status through
--    (deposited, cleared, bounced, cancelled; a cash cancel posts the cash reversal in 0035's
--    set_payment_status). Only the contract enum widens; nothing here.
--
-- client_events kinds: no CHECK list any more (Fable fix; Drive's 0064 drops it too). The kinds
-- each wrapper writes are documented in db/README.md, "client_events kinds". A3 adds the four
-- above and 'bill_propose' (0075).

ALTER TABLE public.client_events DROP CONSTRAINT IF EXISTS client_events_kind_check;

-- ---------------------------------------------------------------------------------------------
-- 1. Per-document open amount (internal). CTEs docs / credits / pays / allocs copied from
--    app._aging (0035); docs and credits also filtered on p_ids.
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._document_open_rows(p_direction text, p_ids uuid[], p_as_of date)
  RETURNS TABLE (document_id uuid, partner_id uuid, due_date date, total_centimes bigint, credited_centimes bigint,
                 paid_centimes bigint, pending_centimes bigint, open_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH co AS (SELECT app.current_company_id() AS id),
    docs AS (
      SELECT i.id, i.customer_id AS partner, i.ttc_centimes AS ttc, coalesce(i.due_date, i.invoice_date) AS due
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind IN ('invoice', 'opening') AND i.status = 'posted'
         AND i.invoice_date <= p_as_of AND (p_ids IS NULL OR i.id = ANY (p_ids))
      UNION ALL
      SELECT s.id, s.supplier_id, s.total_centimes, coalesce(s.due_date, s.invoice_date)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind IN ('invoice', 'opening') AND s.status = 'confirmed'
         AND s.invoice_date <= p_as_of AND (p_ids IS NULL OR s.id = ANY (p_ids))
    ),
    credits AS (
      SELECT i.corrects_invoice_id AS doc, sum(i.ttc_centimes) AS amt
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind = 'credit_note' AND i.status = 'posted'
         AND i.invoice_date <= p_as_of
       GROUP BY 1
      UNION ALL
      SELECT s.corrects_id, sum(s.total_centimes)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind = 'credit_note' AND s.status = 'confirmed'
         AND s.corrects_id IS NOT NULL AND s.invoice_date <= p_as_of
       GROUP BY 1
    ),
    pays AS (
      SELECT p.id, p.amount_centimes, coalesce(p.customer_id, p.supplier_id) AS partner, h.status
        FROM public.payments p
        CROSS JOIN co
        CROSS JOIN LATERAL (
          SELECT x.status FROM public.payment_status_history x
           WHERE x.company_id = p.company_id AND x.payment_id = p.id AND x.on_day <= p_as_of
           ORDER BY x.on_day DESC, x.seq DESC LIMIT 1) h
       WHERE p.company_id = co.id AND p.direction = p_direction AND p.paid_on <= p_as_of
         AND h.status NOT IN ('bounced', 'cancelled')
         AND (p_ids IS NULL OR EXISTS (
               SELECT 1 FROM public.payment_allocations a
                WHERE a.company_id = p.company_id AND a.payment_id = p.id
                  AND coalesce(a.invoice_id, a.supplier_invoice_id) = ANY (p_ids)))
    ),
    allocs AS (
      SELECT d.id AS doc, a.payment_id, a.amount_centimes, p.status, p.partner
        FROM public.payment_allocations a
        JOIN pays p ON p.id = a.payment_id
        JOIN docs d ON d.id = coalesce(a.invoice_id, a.supplier_invoice_id)
       WHERE a.released_at IS NULL OR a.released_on > p_as_of
    )
    SELECT d.id, d.partner, d.due, d.ttc,
           coalesce((SELECT c.amt FROM credits c WHERE c.doc = d.id), 0)::bigint,
           coalesce((SELECT sum(a.amount_centimes) FROM allocs a WHERE a.doc = d.id), 0)::bigint,
           coalesce((SELECT sum(a.amount_centimes) FROM allocs a WHERE a.doc = d.id AND a.status IN ('recorded', 'deposited')), 0)::bigint,
           (d.ttc - coalesce((SELECT c.amt FROM credits c WHERE c.doc = d.id), 0)
                  - coalesce((SELECT sum(a.amount_centimes) FROM allocs a WHERE a.doc = d.id), 0))::bigint
      FROM docs d
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. The read the API calls. See the header (2).
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.document_open(p_direction text, p_ids uuid[], p_as_of date)
  RETURNS TABLE (document_id uuid, partner_id uuid, due_date date, total_centimes bigint, credited_centimes bigint,
                 paid_centimes bigint, pending_centimes bigint, open_centimes bigint, credit_centimes bigint,
                 state text, overdue_days integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    IF p_direction IS NULL OR p_direction NOT IN ('in', 'out') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_as_of IS NULL THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF p_ids IS NOT NULL AND cardinality(p_ids) = 0 THEN
      RETURN;
    END IF;
    IF (p_direction = 'in' AND NOT (app.has_permission('payments.view') AND app.has_permission('sales.view')))
       OR (p_direction = 'out' AND NOT (app.has_permission('supplier_payments.view') AND app.has_permission('purchases.view'))) THEN
      RETURN;
    END IF;
    RETURN QUERY
      SELECT r.document_id, r.partner_id, r.due_date, r.total_centimes, r.credited_centimes, r.paid_centimes, r.pending_centimes,
             greatest(r.open_centimes, 0)::bigint,
             greatest(-r.open_centimes, 0)::bigint,
             CASE WHEN r.open_centimes <= 0 AND r.pending_centimes > 0 THEN 'in_payment'
                  WHEN r.open_centimes <= 0 THEN 'paid'
                  WHEN r.credited_centimes + r.paid_centimes > 0 THEN 'partial'
                  ELSE 'not_paid' END,
             CASE WHEN r.open_centimes > 0 AND p_as_of - r.due_date > 0 THEN p_as_of - r.due_date END
        FROM app._document_open_rows(p_direction, p_ids, p_as_of) r;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Replay-safe wrappers. See the header (3).
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.create_invoice_once(p_event uuid, p_customer_id uuid, p_lines jsonb, p_invoice_date date, p_due_date date,
                                        p_sales_order_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    h := md5(jsonb_build_array(p_customer_id, p_lines, p_invoice_date, p_due_date, p_sales_order_id)::text);
    v := app._event_begin(p_event, 'invoice_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.create_invoice(p_customer_id, p_lines, p_invoice_date, p_due_date, p_sales_order_id);
    RETURN app._event_end(p_event, 'invoice_create', h, v);
  END
  $$;

CREATE FUNCTION app.create_invoice_from_delivery_notes_once(p_event uuid, p_delivery_note_ids uuid[], p_invoice_date date) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    h := md5(jsonb_build_array(
           (SELECT coalesce(jsonb_agg(x ORDER BY x), '[]'::jsonb) FROM unnest(p_delivery_note_ids) AS x),
           p_invoice_date)::text);
    v := app._event_begin(p_event, 'invoice_from_deliveries', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.create_invoice_from_delivery_notes(p_delivery_note_ids, p_invoice_date);
    RETURN app._event_end(p_event, 'invoice_from_deliveries', h, v);
  END
  $$;

-- The permission of p_direction first (as set_payment_status_once, 0055).
CREATE FUNCTION app._require_record(p_direction text) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_direction = 'in' THEN
      PERFORM app.require_permission('payments.record');
    ELSIF p_direction = 'out' THEN
      PERFORM app.require_permission('supplier_payments.record');
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END
  $$;

CREATE FUNCTION app.allocate_payment_once(p_event uuid, p_direction text, p_payment_id uuid, p_document_id uuid, p_amount_centimes bigint)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    d text;
  BEGIN
    PERFORM app._require_record(p_direction);
    h := md5(jsonb_build_array(p_direction, p_payment_id, p_document_id, p_amount_centimes)::text);
    v := app._event_begin(p_event, 'payment_allocate', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT x.direction INTO d FROM public.payments x WHERE x.company_id = app.current_company_id() AND x.id = p_payment_id;
    IF d IS DISTINCT FROM p_direction THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v := app.allocate_payment(p_payment_id, p_document_id, p_amount_centimes);
    RETURN app._event_end(p_event, 'payment_allocate', h, v);
  END
  $$;

CREATE FUNCTION app.release_allocation_once(p_event uuid, p_direction text, p_allocation_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    d text;
  BEGIN
    PERFORM app._require_record(p_direction);
    h := md5(jsonb_build_array(p_direction, p_allocation_id)::text);
    v := app._event_begin(p_event, 'allocation_release', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT x.direction INTO d FROM public.payment_allocations x WHERE x.company_id = app.current_company_id() AND x.id = p_allocation_id;
    IF d IS DISTINCT FROM p_direction THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app.release_allocation(p_allocation_id);
    RETURN app._event_end(p_event, 'allocation_release', h, p_allocation_id);
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._document_open_rows(text,uuid[],date)',
    'app._require_record(text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.document_open(text,uuid[],date)',
    'app.create_invoice_once(uuid,uuid,jsonb,date,date,uuid)',
    'app.create_invoice_from_delivery_notes_once(uuid,uuid[],date)',
    'app.allocate_payment_once(uuid,text,uuid,uuid,bigint)',
    'app.release_allocation_once(uuid,text,uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
