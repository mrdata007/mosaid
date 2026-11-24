-- L2, référentiel V1 point 12: preserve the PV for each voluntary stock destruction.
-- Ordinary scrap is still a reversible transfer to the damaged location.

ALTER TABLE public.files DROP CONSTRAINT files_kind_check;
ALTER TABLE public.files ADD CONSTRAINT files_kind_check
  CHECK (kind IN ('catalog', 'material', 'document', 'drive', 'face', 'inbox', 'stock_destruction'));
ALTER TABLE public.files DROP CONSTRAINT files_check;
ALTER TABLE public.files ADD CONSTRAINT files_check
  CHECK (mime <> 'application/pdf' OR kind IN ('document', 'drive', 'inbox', 'stock_destruction'));
ALTER TABLE public.files ADD CONSTRAINT files_stock_destruction_plain
  CHECK (kind <> 'stock_destruction' OR enc = 'none');

CREATE TABLE public.stock_destruction_evidence (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  movement_id uuid PRIMARY KEY REFERENCES public.stock_movements (id),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
  pv_number text NOT NULL CHECK (char_length(btrim(pv_number)) BETWEEN 1 AND 200),
  pv_date date NOT NULL CHECK (pv_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  scan_file_id uuid NOT NULL,
  FOREIGN KEY (company_id, scan_file_id) REFERENCES public.files (company_id, id)
);
CREATE INDEX stock_destruction_evidence_scan_idx ON public.stock_destruction_evidence(company_id, scan_file_id);
ALTER TABLE public.stock_destruction_evidence OWNER TO app_owner;
ALTER TABLE public.stock_destruction_evidence ENABLE ROW LEVEL SECURITY;

-- A caller can read the proof only where they can read the stock movement itself (including site scope).
CREATE POLICY stock_destruction_evidence_select ON public.stock_destruction_evidence FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND EXISTS (SELECT 1 FROM public.stock_movements m
                      WHERE m.company_id = stock_destruction_evidence.company_id
                        AND m.id = stock_destruction_evidence.movement_id));
GRANT SELECT ON public.stock_destruction_evidence TO app_user;
CREATE TRIGGER stock_destruction_evidence_immutable BEFORE UPDATE OR DELETE ON public.stock_destruction_evidence
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER stock_destruction_evidence_no_truncate BEFORE TRUNCATE ON public.stock_destruction_evidence
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();

-- An unattached scan belongs to the uploader. After attachment the movement's visibility applies,
-- including after a reassignment to a different site. Read linked rows as owner to distinguish
-- an unattached scan from a scan attached to a movement hidden by RLS.
CREATE FUNCTION app._stock_destruction_scan_access(p_file uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.files f
       WHERE f.id = p_file AND f.company_id = app.current_company_id() AND f.kind = 'stock_destruction'
         AND (
           (f.created_by = app.current_user_id() AND app.has_permission('stock.post')
            AND NOT EXISTS (SELECT 1 FROM public.stock_destruction_evidence e
                             WHERE e.company_id = f.company_id AND e.scan_file_id = f.id))
           OR (app.has_permission('stock.view_movements')
               AND EXISTS (SELECT 1 FROM public.stock_destruction_evidence e
                            JOIN public.stock_movements m ON m.company_id = e.company_id AND m.id = e.movement_id
                           WHERE e.company_id = f.company_id AND e.scan_file_id = f.id
                             AND app.can_see_stock_location(m.location_id)))
         )
    )
  $$;
ALTER FUNCTION app._stock_destruction_scan_access(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._stock_destruction_scan_access(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._stock_destruction_scan_access(uuid) TO app_user;

CREATE POLICY files_stock_destruction_select ON public.files FOR SELECT TO app_user
  USING (kind = 'stock_destruction' AND company_id = (SELECT app.current_company_id())
         AND app._stock_destruction_scan_access(id));

-- Keep scans inside the existing private file store and its daily non-Drive upload limits.
CREATE FUNCTION app._register_stock_destruction_scan(p_id uuid, p_mime text, p_bytes integer, p_sha256 text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    u uuid := app.current_user_id();
    f public.files%ROWTYPE;
    v_count integer;
    v_bytes bigint;
    v_user_count integer;
    v_user_bytes bigint;
  BEGIN
    PERFORM app.require_permission('stock.post');
    IF p_id IS NULL OR p_mime IS NULL OR p_mime NOT IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')
       OR p_bytes IS NULL OR p_bytes NOT BETWEEN 1 AND 5242880
       OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('files_quota'), hashtext(c::text));
    SELECT * INTO f FROM public.files x WHERE x.id = p_id;
    IF NOT FOUND THEN
      SELECT count(*), coalesce(sum(x.bytes), 0),
             count(*) FILTER (WHERE x.created_by = u), coalesce(sum(x.bytes) FILTER (WHERE x.created_by = u), 0)
        INTO v_count, v_bytes, v_user_count, v_user_bytes
        FROM public.files x
       WHERE x.company_id = c AND x.kind <> 'drive' AND x.created_at > now() - interval '24 hours';
      IF v_count >= 500 OR v_bytes + p_bytes > 1073741824
         OR v_user_count >= 100 OR v_user_bytes + p_bytes > 209715200 THEN
        RAISE EXCEPTION 'quota_exceeded';
      END IF;
      INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by)
        VALUES (p_id, c, 'stock_destruction', p_mime, p_bytes, p_sha256, u)
        ON CONFLICT (id) DO NOTHING;
      IF FOUND THEN
        RETURN p_id;
      END IF;
      SELECT * INTO f FROM public.files x WHERE x.id = p_id;
    END IF;
    IF f.company_id IS DISTINCT FROM c OR f.created_by IS DISTINCT FROM u OR f.kind <> 'stock_destruction'
       OR f.mime <> p_mime OR f.bytes <> p_bytes OR f.sha256 <> p_sha256 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN p_id;
  END
  $$;
ALTER FUNCTION app._register_stock_destruction_scan(uuid, text, integer, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._register_stock_destruction_scan(uuid, text, integer, text) FROM PUBLIC;
-- The 0064 plain-file entry point also routes PV uploads through the stock.post guard.
CREATE OR REPLACE FUNCTION app.register_file(p_id uuid, p_kind text, p_mime text, p_bytes integer, p_sha256 text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_kind = 'stock_destruction' THEN
      RETURN app._register_stock_destruction_scan(p_id, p_mime, p_bytes, p_sha256);
    ELSIF p_kind = 'drive' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN app.register_file(p_id, p_kind, p_mime, p_bytes, p_sha256, 'none', NULL);
  END
  $$;

-- Reserve this source so a manual movement cannot impersonate or reverse a recorded destruction.
CREATE OR REPLACE FUNCTION app._system_source_types() RETURNS text[]
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT ARRAY['material_usage', 'production_run', 'stock_correction', 'transfer',
                 'receipt_line', 'delivery_note_line', 'invoice_line', 'supplier_invoice_line',
                 'delivery_return_line', 'stock_destruction']::text[]
  $$;

-- Overload keeps the six-argument operation and its original event hash intact for ordinary scrap.
CREATE FUNCTION app.scrap_stock_once(
  p_event uuid, p_item_id uuid, p_from_location_id uuid, p_batch_id uuid, p_qty_base numeric,
  p_reason text, p_kind text, p_pv_number text, p_pv_date date, p_scan_file_id uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_id uuid;
    h text;
    v_pv_number text := regexp_replace(p_pv_number, '^[[:space:]]+|[[:space:]]+$', '', 'g');
    v_reason text := regexp_replace(p_reason, '^[[:space:]]+|[[:space:]]+$', '', 'g');
    v_qty numeric(14,3) := p_qty_base;
  BEGIN
    PERFORM app.require_permission('stock.post');
    IF p_kind = 'quarantine' AND p_pv_number IS NULL AND p_pv_date IS NULL AND p_scan_file_id IS NULL THEN
      RETURN app.scrap_stock_once(p_event, p_item_id, p_from_location_id, p_batch_id, p_qty_base, p_reason);
    END IF;
    IF p_kind IS DISTINCT FROM 'destruction' OR v_pv_number IS NULL OR char_length(v_pv_number) NOT BETWEEN 1 AND 200
       OR p_pv_date IS NULL OR p_pv_date NOT BETWEEN DATE '0001-01-01' AND DATE '9999-12-31' OR p_scan_file_id IS NULL
       OR v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 1 AND 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array(p_kind, p_item_id, p_from_location_id, p_batch_id, v_qty,
                               v_reason, v_pv_number, p_pv_date, p_scan_file_id)::text);
    v_id := app._event_begin(p_event, 'stock_scrap', h);
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;
    IF NOT app._stock_destruction_scan_access(p_scan_file_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_qty IS NULL OR v_qty <= 0 OR NOT EXISTS (
      SELECT 1 FROM public.locations l WHERE l.id = p_from_location_id AND l.company_id = c AND l.active
        AND app.can_see_stock_location(l.id)
    ) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;

    PERFORM app._require_batch_if_tracked(p_item_id, p_batch_id);
    v_id := app._post_stock_movement(p_item_id, p_from_location_id, p_batch_id, 'adjustment', -v_qty,
                                     NULL, 'stock_destruction', p_event);
    INSERT INTO public.stock_destruction_evidence (company_id, movement_id, reason, pv_number, pv_date, scan_file_id)
      VALUES (c, v_id, v_reason, v_pv_number, p_pv_date, p_scan_file_id);
    RETURN app._event_end(p_event, 'stock_scrap', h, v_id);
  END
  $$;
ALTER FUNCTION app.scrap_stock_once(uuid, uuid, uuid, uuid, numeric, text, text, text, date, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.scrap_stock_once(uuid, uuid, uuid, uuid, numeric, text, text, text, date, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.scrap_stock_once(uuid, uuid, uuid, uuid, numeric, text, text, text, date, uuid) TO app_user;
