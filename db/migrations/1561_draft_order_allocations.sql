-- Inventory 59 and 78. Only open quantities on orders are allocated. No stock
-- movement, lot, accounting, or posted quantity is created by an allocation.
-- Both headers already have RLS, draft immutability and an audit_row trigger.
ALTER TABLE public.receipts
  ADD COLUMN IF NOT EXISTS allocation_released boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS allocation_version integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reallocated_at timestamptz;
ALTER TABLE public.delivery_notes
  ADD COLUMN IF NOT EXISTS allocation_released boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS allocation_version integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reallocated_at timestamptz;

CREATE INDEX IF NOT EXISTS receipts_draft_allocation_idx ON public.receipts (company_id, purchase_order_id)
  WHERE status = 'draft' AND NOT allocation_released;
CREATE INDEX IF NOT EXISTS deliveries_draft_allocation_idx ON public.delivery_notes (company_id, sales_order_id)
  WHERE status = 'draft' AND NOT allocation_released;

-- Recompute from live draft lines. Earlier drafts take priority, including
-- when a line has been split across lots. Re-enter at the back on reacquisition.
-- Use the same net received / actually delivered base quantities as posting.
CREATE OR REPLACE FUNCTION app.draft_order_allocations(p_kind text, p_order uuid)
RETURNS TABLE (document_id uuid, line_id uuid, order_line_id uuid, requested numeric, allocated numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp
AS $$
DECLARE
  c uuid := app.current_company_id();
BEGIN
  IF p_kind = 'receipt' THEN
    PERFORM app.require_permission('purchases.view');
  ELSIF p_kind = 'delivery' THEN
    PERFORM app.require_permission('sales.view');
  ELSE
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF p_order IS NULL THEN RETURN; END IF;
  RETURN QUERY
  WITH demand AS (
    SELECT r.id AS doc, l.id AS line, l.po_line_id AS origin, l.qty_base AS qty, l.position AS pos,
           coalesce(r.reallocated_at, r.drafted_at) AS since,
           pl.qty_base - app._po_received_base(pl.id, NULL) AS remaining
      FROM public.receipts r
      JOIN public.receipt_lines l ON l.company_id = r.company_id AND l.receipt_id = r.id
      JOIN public.purchase_order_lines pl ON pl.company_id = r.company_id AND pl.id = l.po_line_id
        AND pl.purchase_order_id = r.purchase_order_id AND pl.item_id = l.item_id
      JOIN public.purchase_orders po ON po.company_id = r.company_id AND po.id = r.purchase_order_id
     WHERE p_kind = 'receipt' AND r.company_id = c AND r.purchase_order_id = p_order
       AND r.status = 'draft' AND NOT r.allocation_released AND po.status = 'sent' AND l.qty_base > 0
    UNION ALL
    SELECT d.id, l.id, l.sales_order_line_id, l.qty_base, l.position,
           coalesce(d.reallocated_at, d.created_at), sl.qty_base - app._order_line_delivered(sl.id)
      FROM public.delivery_notes d
      JOIN public.delivery_note_lines l ON l.company_id = d.company_id AND l.delivery_note_id = d.id
      JOIN public.sales_order_lines sl ON sl.company_id = d.company_id AND sl.id = l.sales_order_line_id
        AND sl.sales_order_id = d.sales_order_id AND sl.item_id = l.item_id
      JOIN public.sales_orders so ON so.company_id = d.company_id AND so.id = d.sales_order_id
     WHERE p_kind = 'delivery' AND d.company_id = c AND d.sales_order_id = p_order
       AND d.status = 'draft' AND NOT d.allocation_released AND so.status = 'open' AND l.qty_base > 0
  )
  SELECT doc, line, origin, qty, least(qty, greatest(remaining - coalesce(
           sum(qty) OVER (PARTITION BY origin ORDER BY since, doc, pos, line
                           ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0), 0))
    FROM demand;
END
$$;
ALTER FUNCTION app.draft_order_allocations(text,uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.draft_order_allocations(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.draft_order_allocations(text,uuid) TO app_user;

-- A released draft must be explicitly reallocated before posting. Enforce
-- this at the header transition, including direct and legacy posting paths.
-- Cancelling a draft remains a separate, permitted operation.
CREATE OR REPLACE FUNCTION app.tg_draft_allocation() RETURNS trigger
LANGUAGE plpgsql SET search_path = app, public, pg_temp
AS $$
BEGIN
  IF OLD.status = 'draft' AND NEW.status = 'posted' AND OLD.allocation_released THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  IF TG_TABLE_NAME = 'receipts' THEN
    -- update_receipt_draft (also called by its event wrapper) writes the
    -- purchase_order_id column after replacing lines even for the same PO.
    -- Bump once per edit, including on a released draft. Only an actual
    -- change of order can reset release status and queue position.
    IF OLD.status = 'draft' AND NEW.status = 'draft' THEN
      NEW.allocation_version := OLD.allocation_version + 1;
    END IF;
    IF OLD.purchase_order_id IS DISTINCT FROM NEW.purchase_order_id THEN
      NEW.allocation_released := false;
      NEW.reallocated_at := clock_timestamp();
    END IF;
  END IF;
  RETURN NEW;
END
$$;
ALTER FUNCTION app.tg_draft_allocation() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_draft_allocation() FROM PUBLIC, app_user;
CREATE OR REPLACE TRIGGER draft_receipt_allocation BEFORE UPDATE OF status, purchase_order_id ON public.receipts
  FOR EACH ROW EXECUTE FUNCTION app.tg_draft_allocation();
CREATE OR REPLACE TRIGGER draft_delivery_allocation BEFORE UPDATE OF status ON public.delivery_notes
  FOR EACH ROW EXECUTE FUNCTION app.tg_draft_allocation();

-- One event for one selection. The selection is all-or-nothing. Lock draft
-- headers and then orders, in stable order, matching the posting paths.
CREATE OR REPLACE FUNCTION app.set_draft_allocation_once(
  p_event uuid, p_kind text, p_ids uuid[], p_versions integer[], p_allocate boolean
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp
AS $$
DECLARE
  c uuid := app.current_company_id();
  h text;
  v uuid;
  n integer;
  doc record;
  complete boolean;
BEGIN
  IF p_kind = 'receipt' THEN
    PERFORM app.require_permission('purchases.view');
    PERFORM app.require_permission('purchases.manage');
  ELSIF p_kind = 'delivery' THEN
    PERFORM app.require_permission('sales.view');
    PERFORM app.require_permission('sales.manage');
  ELSE
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF p_allocate IS NULL OR p_ids IS NULL OR p_versions IS NULL
     OR cardinality(p_ids) NOT BETWEEN 1 AND 80 OR cardinality(p_versions) <> cardinality(p_ids)
     OR array_ndims(p_ids) <> 1 OR array_ndims(p_versions) <> 1
     OR array_lower(p_ids,1) <> 1 OR array_lower(p_versions,1) <> 1
     OR cardinality(p_ids) <> (SELECT count(DISTINCT x) FROM unnest(p_ids) AS x)
     OR EXISTS (SELECT 1 FROM unnest(p_versions) AS x WHERE x IS NULL OR x < 0) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(app.current_user_id(), p_kind, p_ids,
              p_versions, p_allocate)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, 'draft_order_allocation', h);
  IF v IS NOT NULL THEN RETURN v; END IF;

  IF p_kind = 'receipt' THEN
    PERFORM 1 FROM public.receipts r WHERE r.company_id = c AND r.id = ANY(p_ids)
      ORDER BY r.id FOR UPDATE;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> cardinality(p_ids) THEN RAISE EXCEPTION 'not_found'; END IF;
    PERFORM 1 FROM public.purchase_orders o WHERE o.company_id = c AND o.id IN (
      SELECT r.purchase_order_id FROM public.receipts r WHERE r.company_id = c AND r.id = ANY(p_ids)
    ) ORDER BY o.id FOR UPDATE;
    UPDATE public.receipts r SET allocation_released = NOT p_allocate,
           allocation_version = r.allocation_version + 1,
           reallocated_at = CASE WHEN p_allocate THEN clock_timestamp() ELSE r.reallocated_at END
      FROM public.purchase_orders o
     WHERE r.company_id = c AND r.id = ANY(p_ids) AND r.status = 'draft'
       AND r.purchase_order_id = o.id AND o.company_id = c AND o.status = 'sent'
       AND r.allocation_version = p_versions[array_position(p_ids,r.id)] AND r.allocation_released = p_allocate
       AND EXISTS (SELECT 1 FROM public.receipt_lines l JOIN public.purchase_order_lines pl
         ON pl.company_id = c AND pl.id = l.po_line_id AND pl.purchase_order_id = o.id AND pl.item_id = l.item_id
         WHERE l.company_id = c AND l.receipt_id = r.id AND l.qty_base > 0);
  ELSE
    PERFORM 1 FROM public.delivery_notes d WHERE d.company_id = c AND d.id = ANY(p_ids)
      ORDER BY d.id FOR UPDATE;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> cardinality(p_ids) THEN RAISE EXCEPTION 'not_found'; END IF;
    PERFORM 1 FROM public.sales_orders o WHERE o.company_id = c AND o.id IN (
      SELECT d.sales_order_id FROM public.delivery_notes d WHERE d.company_id = c AND d.id = ANY(p_ids)
    ) ORDER BY o.id FOR UPDATE;
    UPDATE public.delivery_notes d SET allocation_released = NOT p_allocate,
           allocation_version = d.allocation_version + 1,
           reallocated_at = CASE WHEN p_allocate THEN clock_timestamp() ELSE d.reallocated_at END
      FROM public.sales_orders o
     WHERE d.company_id = c AND d.id = ANY(p_ids) AND d.status = 'draft'
       AND d.sales_order_id = o.id AND o.company_id = c AND o.status = 'open'
       AND d.allocation_version = p_versions[array_position(p_ids,d.id)] AND d.allocation_released = p_allocate
       AND EXISTS (SELECT 1 FROM public.delivery_note_lines l JOIN public.sales_order_lines sl
         ON sl.company_id = c AND sl.id = l.sales_order_line_id AND sl.sales_order_id = o.id AND sl.item_id = l.item_id
         WHERE l.company_id = c AND l.delivery_note_id = d.id AND l.qty_base > 0);
  END IF;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> cardinality(p_ids) THEN RAISE EXCEPTION 'value_changed'; END IF;
  IF p_allocate THEN
    FOR doc IN
      SELECT DISTINCT r.purchase_order_id AS order_id FROM public.receipts r
       WHERE p_kind = 'receipt' AND r.company_id = c AND r.id = ANY(p_ids)
      UNION
      SELECT DISTINCT d.sales_order_id FROM public.delivery_notes d
       WHERE p_kind = 'delivery' AND d.company_id = c AND d.id = ANY(p_ids)
    LOOP
      SELECT bool_and(a.allocated = a.requested) INTO complete
        FROM app.draft_order_allocations(p_kind, doc.order_id) a WHERE a.document_id = ANY(p_ids);
      IF complete IS NOT TRUE THEN RAISE EXCEPTION 'value_changed'; END IF;
    END LOOP;
  END IF;
  RETURN app._event_end(p_event, 'draft_order_allocation', h, p_ids[1]);
END
$$;
ALTER FUNCTION app.set_draft_allocation_once(uuid,text,uuid[],integer[],boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_draft_allocation_once(uuid,text,uuid[],integer[],boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_draft_allocation_once(uuid,text,uuid[],integer[],boolean) TO app_user;
