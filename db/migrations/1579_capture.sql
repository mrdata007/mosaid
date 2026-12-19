-- 1579: Capture (Ali, 2026-12-19; docs/launch/CAPTURE_ARCHITECTURE.md, Slice 1A).
-- REVIEW STOP: AI path (paid calls), company data, money (expense proposals), stock (suggestions only).
--
-- An employee photographs or uploads a business paper, picks what it is, and Mosaid IA extracts editable fields.
-- NOTHING is booked, posted, issued, or moved in stock until a person presses "Approuver"; nothing is ever
-- approved automatically. Built directly on the Boite de reception (0115..1567): same encrypted files (kind inbox,
-- 5 MB max, JPEG / PNG / WebP / PDF), same RH gatekeeper (1222: all 3 locks untouched), same reading queue,
-- budget reservation, plan quota and AI data wall (0200, 0422, 1131, 1560), same ai_usage / ai_proposals rows.
-- No function from 0115..1567 is restated here.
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

-- Filters: 'to_validate' (needs_check / proposed pending review), 'waiting_hr' (hr_gate = 'unknown'),
-- 'done' (done / rejected / failed / not_read / drafted), 'all'. Newest first.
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
      SELECT s.j FROM (
        SELECT app._capture_json(i, false) AS j, i.received_at, i.id, i.status AS item_status, i.hr_gate
          FROM public.inbox_items i
         WHERE i.company_id = app.current_company_id() AND i.capture_mode IS NOT NULL AND i.binned_at IS NULL
           AND app._inbox_access(i.company_id, i.sender_user_id, i.class, i.hr_gate) <> 'none'
      ) s
      WHERE p_filter = 'all'
         OR (p_filter = 'to_validate' AND s.hr_gate = 'clear' AND s.item_status IN ('needs_check', 'proposed')
             AND s.j ->> 'review' = 'waiting')
         OR (p_filter = 'waiting_hr' AND s.hr_gate = 'unknown' AND s.item_status NOT IN ('done', 'rejected', 'drafted'))
         OR (p_filter = 'done' AND s.item_status IN ('done', 'rejected', 'failed', 'not_read', 'drafted'))
      ORDER BY s.received_at DESC, s.id DESC
      LIMIT p_limit OFFSET p_offset;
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
      PERFORM app.require_permission('expenses.draft');
      PERFORM app._json_keys(p_fields, ARRAY['total_centimes', 'vat_centimes', 'vat_rate_bp', 'expense_date',
                                             'supplier_id', 'paid_from', 'category_id', 'cash_register_id', 'project_id']);
      v_total := app._capture_num(p_fields, 'total_centimes', 9999999999999);
      IF v_total IS NULL OR v_total <= 0 OR v_total <> trunc(v_total) THEN
        RAISE EXCEPTION 'invalid_amount';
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

-- ---------------------------------------------------------------------------------------------
-- 7. Worker (schema intake, app_auth ONLY — NEVER app_user or PUBLIC)
-- ---------------------------------------------------------------------------------------------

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
GRANT EXECUTE ON FUNCTION intake.capture_context(uuid), intake.apply_capture(uuid, text, jsonb, text, integer, integer, bigint) TO app_auth;
