-- 0746: W3-D (GA-07) — Multi-line internal transfers (atomic, replay-safe).
--
-- Keeps single-line app.transfer_stock / app.transfer_stock_once untouched.
-- Adds public.stock_transfers + public.stock_transfer_lines: one header + N lines posted in one
-- transaction via app.transfer_stock_batch_once(event, from, to, lines, note). Each line calls
-- app._transfer_stock, giving each line its own movement_transfer_id in public.stock_movements so
-- every ledger invariant, CMUP valuation, site-wall trigger, and two-leg transfer_id rule holds.
-- Deadlock-free: locks item_costs in deterministic item_id order before moving stock.
-- Site-stock privacy (0170): RLS hides any transfer touching a hidden site store.

CREATE TABLE public.stock_transfers (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies (id),
  from_location_id uuid NOT NULL,
  to_location_id   uuid NOT NULL,
  note             text,
  occurred_at      timestamptz NOT NULL DEFAULT now(),
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (from_location_id <> to_location_id),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, from_location_id) REFERENCES public.locations (company_id, id),
  FOREIGN KEY (company_id, to_location_id) REFERENCES public.locations (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES app.company_record_actors (company_id, user_id)
);
CREATE INDEX stock_transfers_company_idx ON public.stock_transfers (company_id, occurred_at DESC, id);

CREATE TABLE public.stock_transfer_lines (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           uuid NOT NULL REFERENCES public.companies (id),
  transfer_id          uuid NOT NULL,
  position             integer NOT NULL CHECK (position > 0),
  item_id              uuid NOT NULL,
  batch_id             uuid,
  qty_base             numeric(14,3) NOT NULL CHECK (qty_base > 0),
  movement_transfer_id uuid NOT NULL,
  UNIQUE (transfer_id, position),
  UNIQUE (movement_transfer_id),
  FOREIGN KEY (company_id, transfer_id) REFERENCES public.stock_transfers (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, item_id, batch_id) REFERENCES public.batches (company_id, item_id, id)
);
CREATE INDEX stock_transfer_lines_transfer_idx ON public.stock_transfer_lines (company_id, transfer_id, position);
CREATE INDEX stock_transfer_lines_movement_idx ON public.stock_transfer_lines (company_id, movement_transfer_id);

ALTER TABLE public.stock_transfers OWNER TO app_owner;
ALTER TABLE public.stock_transfer_lines OWNER TO app_owner;

ALTER TABLE public.stock_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_transfer_lines ENABLE ROW LEVEL SECURITY;

CREATE POLICY stock_transfers_select ON public.stock_transfers FOR SELECT TO app_user
  USING (
    company_id = (SELECT app.current_company_id())
    AND (SELECT app.has_permission('stock.view_movements'))
    AND NOT (from_location_id = ANY ((SELECT app.hidden_stock_locations())::uuid[]))
    AND NOT (to_location_id = ANY ((SELECT app.hidden_stock_locations())::uuid[]))
  );

CREATE POLICY stock_transfer_lines_select ON public.stock_transfer_lines FOR SELECT TO app_user
  USING (
    company_id = (SELECT app.current_company_id())
    AND (SELECT app.has_permission('stock.view_movements'))
    AND EXISTS (
      SELECT 1 FROM public.stock_transfers t
       WHERE t.company_id = stock_transfer_lines.company_id
         AND t.id = stock_transfer_lines.transfer_id
    )
  );

GRANT SELECT ON public.stock_transfers TO app_user;
GRANT SELECT ON public.stock_transfer_lines TO app_user;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.stock_transfers
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.stock_transfer_lines
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- stock.post. Posts 1..200 transfer lines from p_from_location_id to p_to_location_id in one transaction.
-- Lines: [{ item_id, batch_id?, qty_base }]. Destination cannot be the damaged store (use stock.scrap).
-- Replay-safe on p_event: same id + same content -> same transfer_id; other content -> invalid_event.
CREATE FUNCTION app.transfer_stock_batch_once(
  p_event uuid,
  p_from_location_id uuid,
  p_to_location_id uuid,
  p_lines jsonb,
  p_note text DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_note text := nullif(btrim(p_note), '');
    v_norm jsonb;
    v_hash text;
    v_existing uuid;
    v_from_kind app.location_kind;
    v_from_project uuid;
    v_to_kind app.location_kind;
    v_to_project uuid;
    v_doc_id uuid;
    v_mov_tid uuid;
    v_item uuid;
    v_line record;
  BEGIN
    PERFORM app.require_permission('stock.post');
    IF p_event IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array'
       OR jsonb_array_length(p_lines) = 0 OR jsonb_array_length(p_lines) > 200 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    -- Parse and normalize every line once for deterministic idempotency hashing.
    BEGIN
      SELECT jsonb_agg(
               jsonb_build_object(
                 'item_id', (elem->>'item_id')::uuid,
                 'batch_id', nullif(elem->>'batch_id', '')::uuid,
                 'qty_base', ((elem->>'qty_base')::numeric)::numeric(14,3)
               ) ORDER BY ord
             )
        INTO v_norm
        FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS t(elem, ord);
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'invalid_event';
    END;

    IF v_norm IS NULL OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_norm) x
       WHERE (x->>'item_id') IS NULL
          OR (x->>'qty_base') IS NULL
          OR (x->>'qty_base')::numeric <= 0
    ) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;

    v_hash := md5(jsonb_build_array(p_from_location_id, p_to_location_id, v_note, v_norm)::text);
    v_existing := app._event_begin(p_event, 'stock_transfer_batch', v_hash);
    IF v_existing IS NOT NULL THEN
      RETURN v_existing;
    END IF;

    IF p_from_location_id IS NULL OR p_to_location_id IS NULL OR p_from_location_id = p_to_location_id THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;

    SELECT l.kind, l.project_id INTO v_from_kind, v_from_project
      FROM public.locations l
     WHERE l.company_id = v_company AND l.id = p_from_location_id AND l.active;
    IF v_from_kind IS NULL THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF v_from_kind = 'site' AND NOT app.can_see_site(v_from_project) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    SELECT l.kind, l.project_id INTO v_to_kind, v_to_project
      FROM public.locations l
     WHERE l.company_id = v_company AND l.id = p_to_location_id AND l.active;
    IF v_to_kind IS NULL OR v_to_kind = 'damaged' THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF v_to_kind = 'site' AND NOT app.can_see_site(v_to_project) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    -- Lock item_costs in deterministic item_id order to prevent deadlocks across concurrent batches.
    FOR v_item IN
      SELECT DISTINCT (x->>'item_id')::uuid AS id
        FROM jsonb_array_elements(v_norm) x
       ORDER BY 1
    LOOP
      IF NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = v_item) THEN
        RAISE EXCEPTION 'invalid_movement';
      END IF;
      PERFORM app._lock_item_costs(v_company, v_item);
    END LOOP;

    INSERT INTO public.stock_transfers (company_id, from_location_id, to_location_id, note, created_by)
    VALUES (v_company, p_from_location_id, p_to_location_id, v_note, app.current_user_id())
    RETURNING id INTO v_doc_id;

    FOR v_line IN
      SELECT ord::integer AS pos,
             (x->>'item_id')::uuid AS item_id,
             nullif(x->>'batch_id', '')::uuid AS batch_id,
             (x->>'qty_base')::numeric(14,3) AS qty_base
        FROM jsonb_array_elements(v_norm) WITH ORDINALITY AS t(x, ord)
       ORDER BY ord
    LOOP
      PERFORM app._require_batch_if_tracked(v_line.item_id, v_line.batch_id);
      v_mov_tid := app._transfer_stock(
        v_line.item_id, p_from_location_id, p_to_location_id, v_line.batch_id, v_line.qty_base, NULL
      );
      INSERT INTO public.stock_transfer_lines (
        company_id, transfer_id, position, item_id, batch_id, qty_base, movement_transfer_id
      ) VALUES (
        v_company, v_doc_id, v_line.pos, v_line.item_id, v_line.batch_id, v_line.qty_base, v_mov_tid
      );
    END LOOP;

    RETURN app._event_end(p_event, 'stock_transfer_batch', v_hash, v_doc_id);
  END
  $$;

ALTER FUNCTION app.transfer_stock_batch_once(uuid, uuid, uuid, jsonb, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.transfer_stock_batch_once(uuid, uuid, uuid, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.transfer_stock_batch_once(uuid, uuid, uuid, jsonb, text) TO app_user;
