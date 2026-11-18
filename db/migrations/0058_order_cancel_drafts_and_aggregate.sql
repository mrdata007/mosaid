-- 0058: verdict V4 addendum A2 + A3 (docs/superpowers/plans/2026-11-18-plan-4b-verdict-v4.md).
--
-- A2. app.cancel_sales_order and app.close_sales_order now cancel, in the same transaction, every
--     DRAFT delivery note of the caller's company whose sales_order_id is the order. Same effect and
--     same audit line as app.cancel_delivery_note on a draft (deliveries.cancel): one UPDATE of the
--     note (status 'cancelled', cancel_reason, cancelled_by, cancelled_at) -> one audit_log row per
--     note (trigger audit_row, 0028). No stock to mirror (a draft never moved stock), no number.
--     Posted notes are never touched. Cancel still refuses (document_linked) when a posted note or
--     an invoice is on the order: then nothing changes (the drafts beside it stay drafts). Close keeps
--     the posted notes (still invoiceable, A1). Reasons stored: 'commande annulée' / 'commande
--     clôturée'. Permission unchanged (sales.manage only, no sales.post: the order op owns its drafts).
--     Lock order = app._post_delivery_note's (document row -> its order): the drafts are locked
--     first (ordered by id), then the order; a draft made between the two is caught by the UPDATE.
--     Rules otherwise as 0028 (not_found, invalid_transition, document_linked; 0029 linked rule).
--
-- A3. app._order_list_match gets p_hide_cancelled (last parameter), exactly like
--     app._quote_list_match (0057): with no status filter ('open' / 'closed' / 'cancelled') a
--     cancelled order is left out when true. orders.aggregate passes true; orders.list and
--     orders.calendar pass false (they keep showing every status). The 9-argument form is dropped
--     (the API is the only caller and moves with this migration).

CREATE OR REPLACE FUNCTION app.close_sales_order(p_order_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.sales_order_status;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    PERFORM 1 FROM public.delivery_notes d
     WHERE d.company_id = v_company AND d.sales_order_id = p_order_id AND d.status = 'draft'
     ORDER BY d.id FOR UPDATE;
    SELECT o.status INTO v_status FROM public.sales_orders o
     WHERE o.company_id = v_company AND o.id = p_order_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'open' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    PERFORM app._cancel_order_draft_notes(p_order_id, 'commande clôturée');
    UPDATE public.sales_orders SET status = 'closed' WHERE id = p_order_id;
  END
  $$;

CREATE OR REPLACE FUNCTION app.cancel_sales_order(p_order_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.sales_order_status;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    PERFORM 1 FROM public.delivery_notes d
     WHERE d.company_id = v_company AND d.sales_order_id = p_order_id AND d.status = 'draft'
     ORDER BY d.id FOR UPDATE;
    SELECT o.status INTO v_status FROM public.sales_orders o
     WHERE o.company_id = v_company AND o.id = p_order_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'open' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF app._sales_order_linked(p_order_id) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    PERFORM app._cancel_order_draft_notes(p_order_id, 'commande annulée');
    UPDATE public.sales_orders SET status = 'cancelled' WHERE id = p_order_id;
  END
  $$;

-- Internal (no grant): the draft notes of an order -> cancelled, as app.cancel_delivery_note does for
-- a draft. Runs inside the two definer functions above (caller's company only).
CREATE FUNCTION app._cancel_order_draft_notes(p_order_id uuid, p_reason text) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
    UPDATE public.delivery_notes
       SET status = 'cancelled', cancel_reason = p_reason, cancelled_by = app.current_user_id(), cancelled_at = now()
     WHERE company_id = app.current_company_id() AND sales_order_id = p_order_id AND status = 'draft'
  $$;

DROP FUNCTION app._order_list_match(text, uuid, integer, integer, text, boolean, text[], text, text);

CREATE FUNCTION app._order_list_match(p_status text, p_created_by uuid, p_year integer, p_number integer, p_customer_name text,
                                      p_any_left boolean, p_filters text[], p_search_field text, p_search_text text,
                                      p_hide_cancelled boolean)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(
             (NOT ('mine' = ANY (p_filters)) OR p_created_by = app.current_user_id())
         AND (CASE WHEN p_filters && ARRAY['open', 'closed', 'cancelled']
                   THEN p_status = ANY (p_filters)
                   ELSE NOT (coalesce(p_hide_cancelled, false) AND p_status = 'cancelled') END)
         AND (NOT ('to_invoice' = ANY (p_filters)) OR p_any_left IS NULL OR (p_status <> 'cancelled' AND p_any_left))
         AND (p_search_field IS NULL
              OR (p_search_field = 'customer' AND strpos(lower(p_customer_name), lower(p_search_text)) > 0)
              OR (p_search_field = 'number' AND app._doc_number_matches('sales_order', p_year, p_number, p_search_text))),
           false)
  $$;

ALTER FUNCTION app._cancel_order_draft_notes(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app._order_list_match(text, uuid, integer, integer, text, boolean, text[], text, text, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._cancel_order_draft_notes(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._order_list_match(text, uuid, integer, integer, text, boolean, text[], text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._order_list_match(text, uuid, integer, integer, text, boolean, text[], text, text, boolean) TO app_user;
