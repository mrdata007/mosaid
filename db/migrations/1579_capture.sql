-- 1579: Capture (Ali, 2026-12-19; docs/launch/CAPTURE_ARCHITECTURE.md, Slice 1A).
-- REVIEW STOP: AI path (paid calls), company data, money (expense proposals), stock (suggestions only).
--
-- An employee photographs or uploads a business paper, picks what it is, and Mosaid IA extracts editable fields.
-- NOTHING is booked, posted, issued, or moved in stock until a person presses "Approuver"; nothing is ever
-- approved automatically. Built directly on the Boite de reception (0115..1567): same encrypted files (kind inbox,
-- 5 MB max, JPEG / PNG / WebP / PDF), same RH gatekeeper (1222: all 3 locks untouched), same reading queue,
-- budget reservation, plan quota and AI data wall (0200, 0422, 1131, 1560), same ai_usage / ai_proposals rows.
-- Restates app.inbox_confirm_not_hr (1222) and intake.apply_reading (0115) strictly for capture_mode IS NOT NULL.
--
-- Error codes: capture_off (new), quota_exceeded, invalid_event, invalid_input, invalid_amount, not_found,
-- not_ready, already_decided, invalid_transition, immutable_row, forbidden_role
-- (+ those of app.inbox_upload_once, app.inbox_reject, app.propose_expense).

-- ---------------------------------------------------------------------------------------------
-- 1. Company switch
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.companies ADD COLUMN capture_on boolean NOT NULL DEFAULT false;

CREATE FUNCTION app.set_company_capture(p_on boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app._payroll_wall();
    v_company := app.require_owner();
    IF p_on IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE public.companies SET capture_on = p_on WHERE id = v_company AND capture_on IS DISTINCT FROM p_on;
    RETURN p_on;
  END
  $$;

CREATE FUNCTION app.capture_status()
  RETURNS TABLE ("on" boolean, is_owner boolean, can_submit boolean, can_process boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    RETURN QUERY
      SELECT c.capture_on, app.is_owner(), app.has_permission('inbox.submit'), app.has_permission('inbox.process')
        FROM public.companies c
       WHERE c.id = app.current_company_id();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_member';
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. inbox_items.capture_mode (set once, immutable afterward)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.inbox_items ADD COLUMN capture_mode text
  CHECK (capture_mode IS NULL OR capture_mode IN ('invoice', 'receipt', 'handwritten', 'stock_photo'));
CREATE INDEX inbox_items_capture_idx ON public.inbox_items (company_id, received_at DESC) WHERE capture_mode IS NOT NULL;

CREATE FUNCTION app.tg_inbox_capture_mode_once() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NEW.capture_mode IS DISTINCT FROM OLD.capture_mode
       AND (OLD.capture_mode IS NOT NULL OR OLD.status NOT IN ('received', 'needs_check')) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER inbox_items_capture_mode_once BEFORE UPDATE OF capture_mode ON public.inbox_items
  FOR EACH ROW EXECUTE FUNCTION app.tg_inbox_capture_mode_once();

-- ---------------------------------------------------------------------------------------------
-- 3. public.capture_results (RLS enabled, NO app_user grant, frozen once decided)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.capture_results (
  company_id        uuid NOT NULL REFERENCES public.companies (id),
  item_id           uuid NOT NULL,
  mode              text NOT NULL CHECK (mode IN ('receipt', 'handwritten', 'stock_photo')),
  reading           jsonb NOT NULL CHECK (jsonb_typeof(reading) = 'object' AND octet_length(reading::text) <= 200000),
  low_count         integer NOT NULL DEFAULT 0 CHECK (low_count BETWEEN 0 AND 10000),
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  target            text CHECK (target IN ('expense', 'note', 'stock_suggestion')),
  approved          jsonb CHECK (approved IS NULL OR (jsonb_typeof(approved) = 'object' AND octet_length(approved::text) <= 100000)),
  linked_expense_id uuid,
  decided_by        uuid,
  decided_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, item_id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.inbox_items (company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, linked_expense_id) REFERENCES public.expenses (company_id, id),
  FOREIGN KEY (company_id, decided_by) REFERENCES public.memberships (company_id, user_id),
  CHECK ((status = 'pending') = (decided_at IS NULL) AND (decided_at IS NULL) = (decided_by IS NULL)),
  CHECK ((status = 'approved') = (target IS NOT NULL AND approved IS NOT NULL)),
  CHECK ((coalesce(target, '') = 'expense') = (linked_expense_id IS NOT NULL)),
  CHECK (target IS NULL
         OR (mode = 'receipt' AND target = 'expense')
         OR (mode = 'stock_photo' AND target = 'stock_suggestion')
         OR (mode = 'handwritten' AND target IN ('note', 'stock_suggestion')))
);
CREATE INDEX capture_results_status_idx ON public.capture_results (company_id, status, created_at DESC);
ALTER TABLE public.capture_results OWNER TO app_owner;
ALTER TABLE public.capture_results ENABLE ROW LEVEL SECURITY;
-- No grant to app_user: all access goes through SECURITY DEFINER functions below.
CREATE POLICY capture_results_select ON public.capture_results FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));

CREATE FUNCTION app.tg_capture_results_frozen() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      IF coalesce(current_setting('app.inbox_purge', true), '') = 'on' THEN
        RETURN OLD;
      END IF;
      RAISE EXCEPTION 'immutable_row';
    END IF;
    IF OLD.status <> 'pending' OR NEW.company_id <> OLD.company_id OR NEW.item_id <> OLD.item_id OR NEW.mode <> OLD.mode THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER capture_results_frozen BEFORE UPDATE OR DELETE ON public.capture_results
  FOR EACH ROW EXECUTE FUNCTION app.tg_capture_results_frozen();

-- ---------------------------------------------------------------------------------------------
-- 4. Upload (with rate limits: 30/hr/user and 300/day/company)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.capture_upload_once(p_event uuid, p_file_ids uuid[], p_note text, p_mode text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    me uuid;
    v uuid;
    v_mode text;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('inbox.submit');
    c := app.current_company_id();
    me := app.current_user_id();
    IF p_event IS NULL OR p_mode IS NULL OR p_mode NOT IN ('invoice', 'receipt', 'handwritten', 'stock_photo') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT coalesce((SELECT x.capture_on FROM public.companies x WHERE x.id = c), false) THEN
      RAISE EXCEPTION 'capture_off';
    END IF;
    -- Replay of an already recorded event is not counted against rate limits.
    IF NOT EXISTS (SELECT 1 FROM public.client_events e WHERE e.company_id = c AND e.client_event_id = p_event) THEN
      PERFORM pg_advisory_xact_lock(hashtext('capture_rate'), hashtext(c::text));
      IF (SELECT count(*) FROM public.inbox_items i
           WHERE i.company_id = c AND i.capture_mode IS NOT NULL AND i.sender_user_id = me
             AND i.received_at > now() - interval '1 hour') >= 30
         OR (SELECT count(*) FROM public.inbox_items i
              WHERE i.company_id = c AND i.capture_mode IS NOT NULL AND i.received_at > now() - interval '24 hours') >= 300 THEN
        RAISE EXCEPTION 'quota_exceeded';
      END IF;
    END IF;
    v := app.inbox_upload_once(p_event, p_file_ids, p_note);
    UPDATE public.inbox_items SET capture_mode = p_mode WHERE company_id = c AND id = v AND capture_mode IS NULL;
    SELECT i.capture_mode INTO v_mode FROM public.inbox_items i WHERE i.company_id = c AND i.id = v;
    IF v_mode IS DISTINCT FROM p_mode THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN v;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Visibility & Reads
-- ---------------------------------------------------------------------------------------------

-- Caller must have inbox full access (inbox.view + RH wall + AI channel wall from 1222) AND the mode right.
CREATE FUNCTION app._capture_visible(r public.inbox_items) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF r.company_id IS DISTINCT FROM app.current_company_id() OR r.binned_at IS NOT NULL OR r.capture_mode IS NULL
       OR app._inbox_access(r.company_id, r.sender_user_id, r.class, r.hr_gate) <> 'full' THEN
      RETURN false;
    END IF;
    RETURN CASE r.capture_mode
      WHEN 'receipt' THEN app.has_permission('expenses.view') OR app.has_permission('expenses.draft')
      WHEN 'stock_photo' THEN app.has_permission('stock.view_movements')
      ELSE true
    END;
  END
  $$;

CREATE FUNCTION app._capture_json(r public.inbox_items, p_with_reading boolean) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    x public.capture_results%ROWTYPE;
    v_full boolean := app._capture_visible(r);
    v_review text;
  BEGIN
    SELECT * INTO x FROM public.capture_results cr WHERE cr.company_id = r.company_id AND cr.item_id = r.id;
    v_review := CASE
      WHEN r.status = 'rejected' THEN 'rejected'
      WHEN r.hr_gate = 'unknown' THEN 'waiting_hr'
      WHEN r.hr_gate <> 'clear' THEN 'hr_check'
      WHEN r.status IN ('received', 'reading') THEN 'reading'
      WHEN r.status IN ('not_read', 'failed') THEN 'not_read'
      WHEN x.status = 'approved' THEN 'approved'
      WHEN r.linked_id IS NOT NULL THEN 'drafted'
      WHEN r.status = 'done' THEN 'approved'
      ELSE 'waiting'
    END;
    RETURN jsonb_build_object(
      'id', r.id,
      'mode', r.capture_mode,
      'review', v_review,
      'status', r.status,
      'checkReason', r.check_reason,
      'hrGate', r.hr_gate,
      'class', r.class,
      'senderName', (SELECT u.display_name FROM public.users u WHERE u.id = r.sender_user_id),
      'mine', r.sender_user_id IS NOT DISTINCT FROM app.current_user_id(),
      'receivedAtLocal', app.casablanca_local(r.received_at),
      'note', r.note,
      'pages', (SELECT count(*)::int FROM public.inbox_item_files f WHERE f.company_id = r.company_id AND f.item_id = r.id),
      'firstFileId', (SELECT f.file_id FROM public.inbox_item_files f WHERE f.company_id = r.company_id AND f.item_id = r.id
                       ORDER BY f.page_no LIMIT 1),
      'full', v_full,
      'lowCount', CASE WHEN v_full THEN x.low_count END,
      'target', CASE WHEN v_full THEN x.target END,
      'linkedExpenseId', CASE WHEN v_full THEN x.linked_expense_id END,
      'linkedType', r.linked_type,
      'linkedId', r.linked_id,
      'decidedAtLocal', CASE WHEN coalesce(x.decided_at, r.decided_at) IS NOT NULL
                             THEN app.casablanca_local(coalesce(x.decided_at, r.decided_at)) END,
      'reading', CASE WHEN v_full AND p_with_reading THEN x.reading END,
      'approved', CASE WHEN v_full AND p_with_reading THEN x.approved END,
      'files', CASE WHEN p_with_reading THEN (
                 SELECT coalesce(jsonb_agg(jsonb_build_object('fileId', f.file_id, 'pageNo', f.page_no, 'mime', fl.mime) ORDER BY f.page_no), '[]'::jsonb)
                   FROM public.inbox_item_files f
                   JOIN public.files fl ON fl.company_id = f.company_id AND fl.id = f.file_id
                  WHERE f.company_id = r.company_id AND f.item_id = r.id) END
    );
  END
  $$;

-- Filters:
--   'waiting_hr'  : hr_gate IN ('pending', 'unknown') and not finished
--   'to_validate' : hr_gate = 'clear', open (received / reading / needs_check / proposed), not linked / approved
--   'done'        : done / rejected / failed / not_read / drafted / linked / approved
--   'all'         : every visible capture item
-- Every visible capture item lands in exactly one of waiting_hr / to_validate / done. LIMIT / OFFSET run before _capture_json.
CREATE FUNCTION app.capture_list(p_filter text, p_limit integer, p_offset integer) RETURNS SETOF jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_member();
    IF NOT (app.has_permission('inbox.submit') OR app.has_permission('inbox.view')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_filter IS NULL OR p_filter NOT IN ('to_validate', 'waiting_hr', 'done', 'all')
       OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100
       OR p_offset IS NULL OR p_offset < 0 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      SELECT app._capture_json(p, false)
        FROM (
          SELECT i.*
            FROM public.inbox_items i
           WHERE i.company_id = app.current_company_id()
             AND i.capture_mode IS NOT NULL
             AND i.binned_at IS NULL
             AND app._inbox_access(i.company_id, i.sender_user_id, i.class, i.hr_gate) <> 'none'
             AND (
               p_filter = 'all'
               OR (p_filter = 'to_validate'
                   AND i.hr_gate = 'clear'
                   AND i.status IN ('received', 'reading', 'needs_check', 'proposed')
                   AND i.linked_id IS NULL
                   AND NOT EXISTS (
                     SELECT 1 FROM public.capture_results cr
                      WHERE cr.company_id = i.company_id AND cr.item_id = i.id AND cr.status = 'approved'))
               OR (p_filter = 'waiting_hr'
                   AND i.hr_gate IN ('pending', 'unknown')
                   AND i.status NOT IN ('done', 'rejected', 'failed', 'not_read', 'drafted'))
               OR (p_filter = 'done'
                   AND (i.status IN ('done', 'rejected', 'failed', 'not_read', 'drafted')
                        OR i.linked_id IS NOT NULL
                        OR EXISTS (
                          SELECT 1 FROM public.capture_results cr
                           WHERE cr.company_id = i.company_id AND cr.item_id = i.id AND cr.status = 'approved')))
             )
           ORDER BY i.received_at DESC, i.id DESC
           LIMIT p_limit OFFSET p_offset
        ) p;
  END
  $$;

CREATE FUNCTION app.capture_get(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_member();
    IF NOT (app.has_permission('inbox.submit') OR app.has_permission('inbox.view')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    SELECT * INTO r FROM public.inbox_items i WHERE i.company_id = app.current_company_id() AND i.id = p_id;
    IF NOT FOUND OR r.capture_mode IS NULL OR r.binned_at IS NOT NULL
       OR app._inbox_access(r.company_id, r.sender_user_id, r.class, r.hr_gate) = 'none' THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN app._capture_json(r, true);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Approve & Reject
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._capture_num(p jsonb, k text, p_max numeric) RETURNS numeric
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p -> k IS NULL OR jsonb_typeof(p -> k) = 'null' THEN
      RETURN NULL;
    END IF;
    IF jsonb_typeof(p -> k) <> 'number' OR (p ->> k)::numeric < 0 OR (p ->> k)::numeric > p_max THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN (p ->> k)::numeric;
  END
  $$;

CREATE FUNCTION app._capture_int(p jsonb, k text, p_max bigint) RETURNS bigint
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v numeric;
  BEGIN
    v := app._capture_num(p, k, p_max);
    IF v IS NULL THEN
      RETURN NULL;
    END IF;
    IF v <> trunc(v) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN v::bigint;
  END
  $$;

CREATE FUNCTION app._capture_text(p jsonb, k text, p_max integer) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p -> k IS NULL OR jsonb_typeof(p -> k) = 'null' THEN
      RETURN NULL;
    END IF;
    IF jsonb_typeof(p -> k) <> 'string' OR length(p ->> k) > p_max OR (p ->> k) ~ '[\x01-\x08\x0b\x0c\x0e-\x1f]' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN nullif(btrim(p ->> k), '');
  END
  $$;

CREATE FUNCTION app._capture_uuid(p jsonb, k text) RETURNS uuid
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p -> k IS NULL OR jsonb_typeof(p -> k) = 'null' THEN
      RETURN NULL;
    END IF;
    IF jsonb_typeof(p -> k) <> 'string' OR (p ->> k) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN (p ->> k)::uuid;
  END
  $$;

-- Validates approved payload for 'note' and 'stock_suggestion'. All referenced IDs must belong to current company.
CREATE FUNCTION app._capture_approved_fields(p jsonb, p_mode text, p_target text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_item uuid;
    v_loc uuid;
    l jsonb;
    v_date text;
    v_min bigint;
    v_est bigint;
    v_max bigint;
    v_qty numeric;
  BEGIN
    v_loc := app._capture_uuid(p, 'location_id');
    IF v_loc IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.locations x WHERE x.company_id = c AND x.id = v_loc) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_mode = 'stock_photo' THEN
      PERFORM app._json_keys(p, ARRAY['location_id', 'location_hint', 'items']);
      PERFORM app._capture_text(p, 'location_hint', 200);
      IF jsonb_typeof(p -> 'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'items') NOT BETWEEN 1 AND 200 THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      FOR l IN SELECT e FROM jsonb_array_elements(p -> 'items') AS e LOOP
        IF jsonb_typeof(l) <> 'object' THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
        PERFORM app._json_keys(l, ARRAY['label', 'estimate', 'min', 'max', 'unit', 'item_id']);
        IF app._capture_text(l, 'label', 200) IS NULL THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
        PERFORM app._capture_text(l, 'unit', 40);
        v_min := app._capture_int(l, 'min', 1000000000);
        v_est := app._capture_int(l, 'estimate', 1000000000);
        v_max := app._capture_int(l, 'max', 1000000000);
        IF v_min IS NULL OR v_est IS NULL OR v_max IS NULL OR NOT (v_min <= v_est AND v_est <= v_max) THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
        v_item := app._capture_uuid(l, 'item_id');
        IF v_item IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items x WHERE x.company_id = c AND x.id = v_item) THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      END LOOP;
      RETURN p;
    END IF;
    -- handwritten ('note' or 'stock_suggestion')
    PERFORM app._json_keys(p, ARRAY['title', 'date', 'note_text', 'lines', 'location_id']);
    v_date := app._capture_text(p, 'date', 10);
    IF v_date IS NOT NULL AND v_date !~ '^\d{4}-\d{2}-\d{2}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM app._capture_text(p, 'title', 200), app._capture_text(p, 'note_text', 4000);
    IF p -> 'lines' IS NOT NULL AND jsonb_typeof(p -> 'lines') <> 'null' THEN
      IF jsonb_typeof(p -> 'lines') <> 'array' OR jsonb_array_length(p -> 'lines') > 200 THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      IF p_target = 'stock_suggestion' AND jsonb_array_length(p -> 'lines') = 0 THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      FOR l IN SELECT e FROM jsonb_array_elements(p -> 'lines') AS e LOOP
        IF jsonb_typeof(l) <> 'object' THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
        PERFORM app._json_keys(l, ARRAY['text', 'qty', 'min', 'max', 'unit', 'amount_centimes', 'item_id']);
        IF app._capture_text(l, 'text', 200) IS NULL THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
        PERFORM app._capture_text(l, 'unit', 40),
                app._capture_int(l, 'amount_centimes', 9999999999999);
        v_qty := app._capture_num(l, 'qty', 1000000000);
        v_min := app._capture_int(l, 'min', 1000000000);
        v_max := app._capture_int(l, 'max', 1000000000);
        IF (v_min IS NOT NULL OR v_max IS NOT NULL) THEN
          IF v_min IS NULL OR v_max IS NULL OR v_qty IS NULL OR NOT (v_min <= v_qty AND v_qty <= v_max) THEN
            RAISE EXCEPTION 'invalid_input';
          END IF;
        END IF;
        v_item := app._capture_uuid(l, 'item_id');
        IF v_item IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items x WHERE x.company_id = c AND x.id = v_item) THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      END LOOP;
    ELSIF p_target = 'stock_suggestion' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN p;
  END
  $$;

CREATE FUNCTION app.capture_approve_once(p_event uuid, p_id uuid, p_target text, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    r public.inbox_items%ROWTYPE;
    x public.capture_results%ROWTYPE;
    v_fields jsonb;
    v_exp uuid;
    v_file uuid;
    v_total numeric;
    v_vat numeric;
    v_date_txt text;
    v_date date;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('inbox.process');
    c := app.current_company_id();
    IF p_id IS NULL OR p_target IS NULL OR p_target NOT IN ('expense', 'note', 'stock_suggestion')
       OR p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' OR octet_length(p_fields::text) > 100000 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    h := md5(jsonb_build_array(p_id, p_target, p_fields)::text);
    v := app._event_begin(p_event, 'capture_approve', h);
    r := app._inbox_lock(p_id);
    IF v IS NOT NULL THEN
      IF NOT app._capture_visible(r) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      RETURN v;
    END IF;
    IF NOT app._capture_visible(r) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.capture_mode NOT IN ('receipt', 'handwritten', 'stock_photo') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF r.hr_gate <> 'clear' OR r.status IN ('received', 'reading') THEN
      RAISE EXCEPTION 'not_ready';
    END IF;
    SELECT * INTO x FROM public.capture_results cr WHERE cr.company_id = c AND cr.item_id = r.id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_ready';
    END IF;
    IF x.status <> 'pending' OR r.status NOT IN ('needs_check', 'proposed') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF NOT ((x.mode = 'receipt' AND p_target = 'expense')
            OR (x.mode = 'stock_photo' AND p_target = 'stock_suggestion')
            OR (x.mode = 'handwritten' AND p_target IN ('note', 'stock_suggestion'))) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    IF p_target = 'expense' THEN
      -- Expense PROPOSAL via app.propose_expense (expenses.draft); confirmed later in Finance with expenses.confirm + PIN.
      -- Explicitly reject invalid amounts / future dates instead of letting app.propose_expense blank them silently.
      PERFORM app.require_permission('expenses.draft');
      PERFORM app._json_keys(p_fields, ARRAY['total_centimes', 'vat_centimes', 'vat_rate_bp', 'expense_date',
                                             'supplier_id', 'paid_from', 'category_id', 'cash_register_id', 'project_id']);
      IF p_fields -> 'total_centimes' IS NULL OR jsonb_typeof(p_fields -> 'total_centimes') <> 'number'
         OR (p_fields ->> 'total_centimes')::numeric <= 0
         OR (p_fields ->> 'total_centimes')::numeric > 9999999999999
         OR (p_fields ->> 'total_centimes')::numeric <> trunc((p_fields ->> 'total_centimes')::numeric) THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
      v_total := (p_fields ->> 'total_centimes')::numeric;
      IF p_fields -> 'vat_centimes' IS NOT NULL AND jsonb_typeof(p_fields -> 'vat_centimes') <> 'null' THEN
        IF jsonb_typeof(p_fields -> 'vat_centimes') <> 'number'
           OR (p_fields ->> 'vat_centimes')::numeric < 0
           OR (p_fields ->> 'vat_centimes')::numeric > 9999999999999
           OR (p_fields ->> 'vat_centimes')::numeric <> trunc((p_fields ->> 'vat_centimes')::numeric) THEN
          RAISE EXCEPTION 'invalid_amount';
        END IF;
        v_vat := (p_fields ->> 'vat_centimes')::numeric;
        IF v_vat > v_total THEN
          RAISE EXCEPTION 'invalid_amount';
        END IF;
      END IF;
      PERFORM app._capture_int(p_fields, 'vat_rate_bp', 10000);
      v_date_txt := app._capture_text(p_fields, 'expense_date', 10);
      IF v_date_txt IS NOT NULL THEN
        IF v_date_txt !~ '^\d{4}-\d{2}-\d{2}$' THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
        BEGIN
          v_date := v_date_txt::date;
        EXCEPTION WHEN data_exception THEN
          RAISE EXCEPTION 'invalid_input';
        END;
        IF v_date > app.today() THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
      END IF;
      SELECT f.file_id INTO v_file FROM public.inbox_item_files f WHERE f.company_id = c AND f.item_id = r.id ORDER BY f.page_no LIMIT 1;
      v_exp := app.propose_expense(p_event, 'file:' || v_file::text, r.ai_proposal_id, p_fields);
      v_fields := p_fields;
    ELSIF p_target = 'stock_suggestion' THEN
      -- Stored suggestion row only: ZERO stock movement, ZERO count line, ZERO stock level change.
      PERFORM app.require_permission('stock.view_movements');
      v_fields := app._capture_approved_fields(p_fields, x.mode, p_target);
    ELSE
      -- Handwritten note: stored row only.
      v_fields := app._capture_approved_fields(p_fields, x.mode, p_target);
    END IF;

    UPDATE public.capture_results
       SET status = 'approved', target = p_target, approved = v_fields, linked_expense_id = v_exp,
           decided_by = app.current_user_id(), decided_at = now()
     WHERE company_id = c AND item_id = r.id;
    UPDATE public.inbox_items
       SET status = 'done', decided_by = app.current_user_id(), decided_at = now(), next_attempt_at = NULL
     WHERE company_id = c AND id = r.id;
    RETURN app._event_end(p_event, 'capture_approve', h, coalesce(v_exp, r.id));
  END
  $$;

CREATE FUNCTION app.capture_reject(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('inbox.process');
    r := app._inbox_lock(p_id);
    IF r.capture_mode IS NULL OR NOT app._capture_visible(r) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app.inbox_reject(p_id);
    UPDATE public.capture_results
       SET status = 'rejected', decided_by = app.current_user_id(), decided_at = now()
     WHERE company_id = r.company_id AND item_id = r.id AND status = 'pending';
  END
  $$;

-- Restated from 1222: human confirmation may NOT skip the local RH gatekeeper while a Capture item is still 'pending'.
-- auth.inbox_apply_hr_gate remains able to transition pending -> clear | hr | unknown after local keyword scanning.
CREATE OR REPLACE FUNCTION app.inbox_confirm_not_hr(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('inbox.process');
    r := app._inbox_lock(p_id);
    IF r.hr_gate = 'clear' THEN
      RETURN;
    END IF;
    IF r.hr_gate = 'hr' THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF r.status IN ('drafted', 'done', 'rejected', 'reading') THEN
      RAISE EXCEPTION '%', CASE WHEN r.status = 'reading' THEN 'not_ready' ELSE 'already_decided' END;
    END IF;
    IF r.capture_mode IS NOT NULL AND r.hr_gate = 'pending' THEN
      RAISE EXCEPTION 'not_ready';
    END IF;
    UPDATE public.inbox_items
       SET hr_gate = 'clear',
           hr_gate_reason = 'confirmed_not_hr',
           status = CASE WHEN status = 'needs_check' AND check_reason = 'hr_gate_unknown' THEN 'received' ELSE status END,
           check_reason = CASE WHEN status = 'needs_check' AND check_reason = 'hr_gate_unknown' THEN NULL ELSE check_reason END,
           next_attempt_at = CASE WHEN status = 'needs_check' AND check_reason = 'hr_gate_unknown' THEN now() ELSE next_attempt_at END
     WHERE id = r.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Worker (schema intake, app_auth ONLY — NEVER app_user or PUBLIC)
-- ---------------------------------------------------------------------------------------------

-- Reader-scoped job claimer (same HR / accepted / backoff / lease / plan-access rules as intake.next_jobs).
-- When only one reader is enabled (e.g. CAPTURE_READER=gemini with INBOX_READER=off), the disabled side is
-- never claimed, failed, or swept. intake.next_jobs(p_limit) stays unchanged for existing callers/tests.
CREATE FUNCTION intake.next_jobs_for(p_limit integer, p_include_inbox boolean, p_include_capture boolean)
  RETURNS TABLE (item_id uuid, company_id uuid, sender_user_id uuid, attempt integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid;
    v_inbox boolean := coalesce(p_include_inbox, false);
    v_capture boolean := coalesce(p_include_capture, false);
  BEGIN
    IF NOT v_inbox AND NOT v_capture THEN
      RETURN;
    END IF;
    FOR v IN SELECT i.id FROM public.inbox_items i
              WHERE i.ai_reserve_id IS NOT NULL
                AND (i.status <> 'reading' OR i.next_attempt_at <= now())
                AND ((v_inbox AND i.capture_mode IS NULL) OR (v_capture AND i.capture_mode IS NOT NULL))
              FOR UPDATE SKIP LOCKED LOOP
      PERFORM intake._read_dead(v);
    END LOOP;
    UPDATE public.inbox_items i SET status = 'failed', check_reason = 'too_many_attempts', next_attempt_at = NULL
     WHERE i.status = 'reading' AND i.next_attempt_at <= now() AND i.attempts >= 5
       AND ((v_inbox AND i.capture_mode IS NULL) OR (v_capture AND i.capture_mode IS NOT NULL));
    RETURN QUERY
      WITH due AS (
        SELECT i.id FROM public.inbox_items i
         WHERE i.status IN ('received', 'reading')
           AND i.next_attempt_at <= now()
           AND i.attempts < 5
           AND i.binned_at IS NULL
           AND i.hr_gate = 'clear'
           AND app._job_access_ok(i.company_id)
           AND (NOT i.external OR i.accepted_at IS NOT NULL)
           AND ((v_inbox AND i.capture_mode IS NULL) OR (v_capture AND i.capture_mode IS NOT NULL))
         ORDER BY i.next_attempt_at
         LIMIT greatest(1, least(coalesce(p_limit, 5), 50))
         FOR UPDATE SKIP LOCKED)
      UPDATE public.inbox_items i
         SET status = 'reading', attempts = i.attempts + 1, next_attempt_at = now() + interval '10 minutes'
        FROM due WHERE i.id = due.id
      RETURNING i.id, i.company_id, i.sender_user_id, i.attempts;
  END
  $$;

-- Restated from 0115: capture_mode = 'invoice' items NEVER auto-call app._inbox_make_draft; they stay in
-- needs_check ('capture_review' unless a more specific reason applies) until a human explicitly approves.
CREATE OR REPLACE FUNCTION intake.apply_reading(p_item uuid, p_payload jsonb, p_model text, p_input_tokens integer, p_output_tokens integer,
                                                p_cost_micro_usd bigint) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
    c uuid;
    f jsonb;
    conf jsonb;
    v_class text;
    v_ice text;
    v_name text;
    v_ref text;
    v_date text;
    v_due text;
    v_total bigint;
    v_vat bigint;
    v_lines jsonb;
    v_low text[] := '{}';
    v_reason text;
    v_supplier uuid;
    v_basis text;
    v_ai uuid;
    v_status text;
    x jsonb;
  BEGIN
    SELECT * INTO r FROM public.inbox_items i WHERE i.id = p_item AND i.status = 'reading' FOR UPDATE;
    IF NOT FOUND THEN
      RETURN 'stale';
    END IF;
    c := r.company_id;
    IF NOT intake._as_sender(r) THEN
      UPDATE public.inbox_items SET status = 'not_read', check_reason = 'sender_no_right', next_attempt_at = NULL WHERE id = r.id;
      RETURN 'not_read';
    END IF;
    IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' OR p_model IS NULL OR btrim(p_model) = ''
       OR p_input_tokens IS NULL OR p_input_tokens < 0 OR p_output_tokens IS NULL OR p_output_tokens < 0
       OR p_cost_micro_usd IS NULL OR p_cost_micro_usd < 0 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    INSERT INTO public.ai_proposals (company_id, kind, source_ref, model, input_tokens, output_tokens, cost_micro_usd, payload, created_by)
    VALUES (c, 'inbox_read', 'inbox:' || r.id::text, left(p_model, 100), p_input_tokens, p_output_tokens, p_cost_micro_usd,
            p_payload, r.sender_user_id)
    RETURNING id INTO v_ai;

    v_class := p_payload ->> 'class';
    IF v_class IS NULL OR v_class NOT IN ('supplier_invoice', 'delivery_slip', 'payment_proof', 'customer_order', 'other', 'unreadable') THEN
      v_class := 'unreadable';
      v_reason := 'bad_reading';
    END IF;
    f := CASE WHEN jsonb_typeof(p_payload -> 'fields') = 'object' THEN p_payload -> 'fields' ELSE '{}'::jsonb END;
    conf := CASE WHEN jsonb_typeof(p_payload -> 'confidence') = 'object' THEN p_payload -> 'confidence' ELSE '{}'::jsonb END;

    -- Each field: kept only when it has the right shape.
    v_name := CASE WHEN jsonb_typeof(f -> 'partnerName') = 'string' THEN left(btrim(f ->> 'partnerName'), 200) END;
    v_ice := CASE WHEN jsonb_typeof(f -> 'partnerIce') = 'string' AND app.is_valid_ice(regexp_replace(f ->> 'partnerIce', '\s', '', 'g'))
                  THEN regexp_replace(f ->> 'partnerIce', '\s', '', 'g') END;
    IF v_ice IS NOT NULL AND EXISTS (SELECT 1 FROM public.company_legal_details d WHERE d.company_id = c AND d.ice = v_ice) THEN
      v_ice := NULL; -- our own ICE (the buyer's block of the paper)
    END IF;
    v_ref := CASE WHEN jsonb_typeof(f -> 'reference') = 'string' THEN nullif(left(btrim(f ->> 'reference'), 60), '') END;
    v_date := CASE WHEN jsonb_typeof(f -> 'documentDate') = 'string' AND f ->> 'documentDate' ~ '^\d{4}-\d{2}-\d{2}$' THEN f ->> 'documentDate' END;
    v_due := CASE WHEN jsonb_typeof(f -> 'dueDate') = 'string' AND f ->> 'dueDate' ~ '^\d{4}-\d{2}-\d{2}$' THEN f ->> 'dueDate' END;
    BEGIN
      IF v_date IS NOT NULL AND (v_date::date > app.today() OR v_date::date < date '2000-01-01') THEN
        v_date := NULL;
        v_low := array_append(v_low, 'documentDate');
      END IF;
    EXCEPTION WHEN data_exception THEN
      v_date := NULL;
      v_low := array_append(v_low, 'documentDate');
    END;
    BEGIN
      IF v_due IS NOT NULL AND v_due::date < date '2000-01-01' THEN
        v_due := NULL;
      END IF;
    EXCEPTION WHEN data_exception THEN
      v_due := NULL;
    END;
    v_total := CASE WHEN jsonb_typeof(f -> 'totalCentimes') = 'number' AND (f ->> 'totalCentimes') ~ '^[0-9]{1,13}$' THEN (f ->> 'totalCentimes')::bigint END;
    v_vat := CASE WHEN jsonb_typeof(f -> 'vatCentimes') = 'number' AND (f ->> 'vatCentimes') ~ '^[0-9]{1,13}$' THEN (f ->> 'vatCentimes')::bigint END;
    IF v_total IS NOT NULL AND v_vat IS NOT NULL AND v_vat > v_total THEN
      v_vat := NULL;
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
             'description', CASE WHEN jsonb_typeof(l -> 'description') = 'string' THEN left(btrim(l ->> 'description'), 200) END,
             'qty', CASE WHEN jsonb_typeof(l -> 'qty') = 'number' AND (l ->> 'qty') ~ '^[0-9]{1,9}(\.[0-9]{1,3})?$' AND (l ->> 'qty')::numeric > 0
                         THEN l -> 'qty' END,
             'totalCentimes', CASE WHEN jsonb_typeof(l -> 'totalCentimes') = 'number' AND (l ->> 'totalCentimes') ~ '^[0-9]{1,13}$'
                                   THEN l -> 'totalCentimes' END)) ORDER BY n), '[]'::jsonb)
      INTO v_lines
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_payload -> 'lines') = 'array' THEN p_payload -> 'lines' ELSE '[]'::jsonb END)
           WITH ORDINALITY AS e (l, n)
     WHERE n <= 200 AND jsonb_typeof(l) = 'object';
    -- Confidence under 0.8 on the three fields that matter.
    IF jsonb_typeof(conf -> 'totalCentimes') = 'number' AND (conf ->> 'totalCentimes')::numeric < 0.8 THEN v_low := array_append(v_low, 'totalCentimes'); END IF;
    IF jsonb_typeof(conf -> 'documentDate') = 'number' AND (conf ->> 'documentDate')::numeric < 0.8 THEN v_low := array_append(v_low, 'documentDate'); END IF;
    IF jsonb_typeof(conf -> 'reference') = 'number' AND (conf ->> 'reference')::numeric < 0.8 THEN v_low := array_append(v_low, 'reference'); END IF;

    x := jsonb_strip_nulls(jsonb_build_object('partnerName', v_name, 'partnerIce', v_ice, 'reference', v_ref, 'documentDate', v_date,
                                              'dueDate', v_due, 'totalCentimes', v_total, 'vatCentimes', v_vat))
         || jsonb_build_object('lines', v_lines, 'lowConfidence', to_jsonb(ARRAY(SELECT DISTINCT u FROM unnest(v_low) AS u ORDER BY 1)));

    -- Supplier: ICE exact -> matched; else the normalised name exact -> suggested (a person ticks it).
    IF v_class IN ('supplier_invoice', 'delivery_slip') THEN
      IF v_ice IS NOT NULL THEN
        SELECT s.id INTO v_supplier FROM public.suppliers s WHERE s.company_id = c AND s.ice = v_ice;
        IF v_supplier IS NOT NULL THEN v_basis := 'ice'; END IF;
      END IF;
      IF v_supplier IS NULL AND app._norm_partner_name(v_name) IS NOT NULL THEN
        SELECT s.id INTO v_supplier FROM public.suppliers s
         WHERE s.company_id = c
           AND (app._norm_partner_name(s.legal_name) = app._norm_partner_name(v_name) OR app._norm_partner_name(s.name) = app._norm_partner_name(v_name))
         ORDER BY s.created_at LIMIT 1;
        IF v_supplier IS NOT NULL THEN v_basis := 'name'; END IF;
      END IF;
      IF v_class = 'supplier_invoice' AND v_supplier IS NOT NULL AND v_ref IS NOT NULL
         AND EXISTS (SELECT 1 FROM public.supplier_invoices s
                      WHERE s.company_id = c AND s.supplier_id = v_supplier AND lower(s.supplier_ref) = lower(v_ref)
                        AND s.status <> 'rejected') THEN
        v_reason := 'duplicate_ref';
      ELSIF v_supplier IS NULL THEN
        v_reason := 'no_supplier';
      ELSIF v_basis = 'name' THEN
        v_reason := 'partner_suggested';
      ELSIF NOT app.has_permission('purchases.draft') THEN
        v_reason := 'no_draft_right';
      END IF;
    ELSIF v_class = 'unreadable' THEN
      v_reason := coalesce(v_reason, 'unreadable');
    END IF;

    -- Spec (plan D4 checks): a field read with low confidence (or dropped) -> a person checks, no draft.
    IF v_reason IS NULL AND cardinality(v_low) > 0 AND v_class IN ('supplier_invoice', 'delivery_slip') THEN
      v_reason := 'low_confidence';
    END IF;
    -- 1579 (Capture): invoice captures never auto-draft; keep in needs_check until a human taps Approve.
    IF r.capture_mode = 'invoice' THEN
      v_reason := coalesce(v_reason, 'capture_review');
    END IF;
    v_status := CASE WHEN v_reason IS NOT NULL THEN 'needs_check'
                     WHEN v_class IN ('supplier_invoice', 'delivery_slip') THEN 'drafted'
                     ELSE 'proposed' END;
    UPDATE public.inbox_items
       SET class = v_class, extracted = x, ai_proposal_id = v_ai, next_attempt_at = NULL,
           status = CASE WHEN v_status = 'drafted' THEN 'proposed' ELSE v_status END,
           check_reason = CASE WHEN v_status = 'needs_check' THEN v_reason
                               WHEN cardinality(v_low) > 0 THEN 'low_confidence' END,
           partner_type = CASE WHEN v_supplier IS NOT NULL THEN 'supplier' END,
           partner_id = v_supplier, match_basis = v_basis
     WHERE id = r.id
     RETURNING * INTO r;
    IF v_status = 'drafted' THEN
      -- Review F6: a draft maker that refuses never sends the item back to the reader (cost).
      BEGIN
        PERFORM app._inbox_make_draft(r, v_supplier);
      EXCEPTION WHEN raise_exception THEN
        UPDATE public.inbox_items SET status = 'needs_check', check_reason = 'draft_failed' WHERE id = r.id;
        v_status := 'needs_check';
      END;
    END IF;
    RETURN v_status;
  END
  $$;

CREATE FUNCTION intake.capture_context(p_item uuid)
  RETURNS TABLE (capture_mode text, plan_tier text, throttle_state text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid;
    v_mode text;
    b record;
  BEGIN
    SELECT i.company_id, i.capture_mode INTO v_company, v_mode
      FROM public.inbox_items i
     WHERE i.id = p_item AND i.status = 'reading';
    IF NOT FOUND THEN
      RETURN;
    END IF;
    SELECT * INTO b FROM app._credit_balance(v_company);
    RETURN QUERY SELECT
      v_mode,
      b.tier::text,
      (CASE WHEN b.pct >= 100 THEN 'exhausted'
            WHEN b.pct >= 80 THEN 'warning_80'
            ELSE 'ok' END)::text;
  END
  $$;

CREATE FUNCTION intake.apply_capture(p_item uuid, p_mode text, p_payload jsonb, p_model text, p_input_tokens integer,
                                     p_output_tokens integer, p_cost_micro_usd bigint) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
    v_ai uuid;
    v_low integer;
  BEGIN
    SELECT * INTO r FROM public.inbox_items i WHERE i.id = p_item AND i.status = 'reading' FOR UPDATE;
    IF NOT FOUND THEN
      RETURN 'stale';
    END IF;
    IF NOT intake._as_sender(r) THEN
      UPDATE public.inbox_items SET status = 'not_read', check_reason = 'sender_no_right', next_attempt_at = NULL WHERE id = r.id;
      RETURN 'not_read';
    END IF;
    IF r.capture_mode IS NULL OR r.capture_mode NOT IN ('receipt', 'handwritten', 'stock_photo')
       OR p_mode IS DISTINCT FROM r.capture_mode
       OR p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' OR p_payload ->> 'mode' IS DISTINCT FROM r.capture_mode
       OR octet_length(p_payload::text) > 200000
       OR p_model IS NULL OR btrim(p_model) = '' OR p_input_tokens IS NULL OR p_input_tokens < 0
       OR p_output_tokens IS NULL OR p_output_tokens < 0 OR p_cost_micro_usd IS NULL OR p_cost_micro_usd < 0 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.ai_proposals (company_id, kind, source_ref, model, input_tokens, output_tokens, cost_micro_usd, payload, created_by)
    VALUES (r.company_id, 'inbox_read', 'inbox:' || r.id::text, left(p_model, 100), p_input_tokens, p_output_tokens, p_cost_micro_usd,
            p_payload, r.sender_user_id)
    RETURNING id INTO v_ai;
    -- Count every confidence score < 0.8 (both nested confidence maps and per-line/item confidence numbers).
    SELECT count(*)::integer INTO v_low
      FROM (
        SELECT v FROM jsonb_path_query(p_payload, 'strict $.**.confidence') AS v WHERE jsonb_typeof(v) = 'number'
        UNION ALL
        SELECT v FROM jsonb_path_query(p_payload, 'strict $.**.confidence.*') AS v WHERE jsonb_typeof(v) = 'number'
      ) q
     WHERE (q.v #>> '{}')::numeric < 0.8;
    INSERT INTO public.capture_results (company_id, item_id, mode, reading, low_count)
    VALUES (r.company_id, r.id, r.capture_mode, p_payload, least(v_low, 10000))
    ON CONFLICT (company_id, item_id) DO UPDATE
      SET reading = EXCLUDED.reading, low_count = EXCLUDED.low_count, created_at = now()
      WHERE public.capture_results.status = 'pending';
    UPDATE public.inbox_items
       SET class = 'other', extracted = NULL, ai_proposal_id = v_ai, next_attempt_at = NULL,
           status = 'needs_check', check_reason = 'capture_review',
           partner_type = NULL, partner_id = NULL, match_basis = NULL
     WHERE id = r.id;
    RETURN 'needs_check';
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- Owners and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.set_company_capture(boolean)',
    'app.capture_status()',
    'app.tg_inbox_capture_mode_once()',
    'app.tg_capture_results_frozen()',
    'app.capture_upload_once(uuid,uuid[],text,text)',
    'app._capture_visible(public.inbox_items)',
    'app._capture_json(public.inbox_items,boolean)',
    'app.capture_list(text,integer,integer)',
    'app.capture_get(uuid)',
    'app._capture_num(jsonb,text,numeric)',
    'app._capture_int(jsonb,text,bigint)',
    'app._capture_text(jsonb,text,integer)',
    'app._capture_uuid(jsonb,text)',
    'app._capture_approved_fields(jsonb,text,text)',
    'app.capture_approve_once(uuid,uuid,text,jsonb)',
    'app.capture_reject(uuid)',
    'intake.next_jobs_for(integer,boolean,boolean)',
    'intake.capture_context(uuid)',
    'intake.apply_capture(uuid,text,jsonb,text,integer,integer,bigint)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END
$$;

GRANT EXECUTE ON FUNCTION app.set_company_capture(boolean), app.capture_status(),
  app.capture_upload_once(uuid, uuid[], text, text), app.capture_list(text, integer, integer), app.capture_get(uuid),
  app.capture_approve_once(uuid, uuid, text, jsonb), app.capture_reject(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION intake.next_jobs_for(integer, boolean, boolean),
  intake.capture_context(uuid), intake.apply_capture(uuid, text, jsonb, text, integer, integer, bigint) TO app_auth;
