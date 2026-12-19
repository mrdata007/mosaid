-- 1579: Capture (Ali, 2026-12-19; plan docs/launch/capture-whatsapp-2026-12-19/PLAN.md, slice 1).
-- REVIEW STOP: AI path (paid calls), company data, money (expense proposals), stock (suggestions only).
--
-- A person photographs or uploads a paper, picks what it is, and Mosaid IA reads it. NOTHING is booked, posted or moved
-- in stock until a person presses "Approuver"; nothing is ever approved by itself. Built on the Boîte de réception
-- (0115 ... 1567): same encrypted files (kind inbox, 5 MB, JPEG / PNG / WebP / PDF), same RH gatekeeper before any AI
-- (1222), same reading queue, budget reservation, plan quota and AI data wall (0200, 0422, 1131), same ai_usage /
-- ai_proposals rows. No function of those migrations is restated here.
--
-- 1. companies.capture_on (default OFF). app.set_company_capture(on): owner only (payroll wall), like inbox_public
--    (1221). app.capture_status(): on, is_owner, can_submit, can_process.
-- 2. inbox_items.capture_mode: NULL = a normal inbox item; else 'invoice' (facture / BL: the existing reader and the
--    existing draft bill / receipt path, unchanged), 'receipt' (ticket, carburant), 'handwritten' (hand-written list,
--    bon, note, count sheet, simple invoice), 'stock_photo' (shelf, pallet, store). Set once, at upload, by
--    app.capture_upload_once; never changed after (trigger).
-- 3. public.capture_results: one row per read 'receipt' / 'handwritten' / 'stock_photo' item: the normalised reading
--    (checked by the API against the contract, checked again here for shape and size), how many fields were read with
--    a confidence under 0.8, status pending -> approved | rejected, what the person approved (edited fields), the
--    target and the expense proposal made. RLS on with a company policy and NO app_user privilege: read and written
--    by the definer functions below only (ai_drafts pattern, 1310). Frozen once decided; deleted only by the inbox
--    purge (cascade from inbox_items, app.inbox_purge = on).
-- 4. app.capture_upload_once(event, file ids, note, mode) (inbox.submit, switch on): rate limit 30 captures an hour a
--    person and 300 a day a company (quota_exceeded; the file caps of 0115 also apply), then the existing
--    app.inbox_upload_once (replay-safe on its event), then the mode. A replay with another mode -> invalid_event.
-- 5. Who sees a capture: app._inbox_access = 'full' (inbox.view + RH wall + AI channel wall, 1222) and, per mode,
--    receipt -> expenses.view or expenses.draft; stock_photo -> stock.view_movements; handwritten -> inbox.view.
--    The sender without that right sees his own item's status only (no reading), as in the inbox.
--    app.capture_list(filter, limit, offset), app.capture_get(id).
-- 6. app.capture_approve_once(event, id, target, fields) (inbox.process; replay-safe, client event 'capture_approve'):
--      receipt     -> 'expense': app.propose_expense (expenses.draft, 0034) with the person's fields and page 1 as the
--                     photo: an expense PROPOSAL, confirmed later in Finance with expenses.confirm + PIN. No cash moves.
--      handwritten -> 'note' (approved lines kept) or 'stock_suggestion' (stock.view_movements);
--      stock_photo -> 'stock_suggestion' (stock.view_movements).
--    A stock suggestion is a stored row only: no stock movement, no count line, no stock level change.
--    The item becomes 'done' (decided_by / decided_at). app.capture_reject(id) (inbox.process): the existing
--    app.inbox_reject + the result 'rejected'.
-- 7. Worker (schema intake, app_auth only): intake.capture_mode(item) (while reading) and intake.apply_capture(item,
--    mode, payload, model, in, out, cost): context set to the item's sender from the row (intake._as_sender), one
--    ai_proposals row (kind inbox_read, as 0115), the result row, the item -> needs_check 'capture_review'. A second
--    reading after "Relancer" replaces a still-pending result.
--
-- Error codes: capture_off (new), quota_exceeded, invalid_event, invalid_input, invalid_amount, not_found, not_ready,
-- already_decided, forbidden_role (+ those of app.inbox_upload_once, app.inbox_reject, app.propose_expense).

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
-- 2. inbox_items.capture_mode
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.inbox_items ADD COLUMN capture_mode text
  CHECK (capture_mode IS NULL OR capture_mode IN ('invoice', 'receipt', 'handwritten', 'stock_photo'));
CREATE INDEX inbox_items_capture_idx ON public.inbox_items (company_id, received_at DESC) WHERE capture_mode IS NOT NULL;

-- Set once (NULL -> a mode, while the item is new), never changed or cleared.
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
-- 3. public.capture_results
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
  CHECK ((target = 'expense') IS NOT DISTINCT FROM (linked_expense_id IS NOT NULL) OR target IS NULL),
  CHECK (target IS NULL OR (mode = 'receipt' AND target = 'expense') OR (mode = 'stock_photo' AND target = 'stock_suggestion')
         OR (mode = 'handwritten' AND target IN ('note', 'stock_suggestion')))
);
CREATE INDEX capture_results_status_idx ON public.capture_results (company_id, status, created_at DESC);
ALTER TABLE public.capture_results OWNER TO app_owner;
ALTER TABLE public.capture_results ENABLE ROW LEVEL SECURITY;
-- No grant to app_user: this policy only states the company term (the functions read the table as its owner).
CREATE POLICY capture_results_select ON public.capture_results FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));

-- Frozen once decided; the mode and the item never change; deleted only by the inbox purge (0116).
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
-- 4. Upload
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
    -- Rate limit (a replay of a known event is not counted again).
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
-- 5. Reads
-- ---------------------------------------------------------------------------------------------

-- May the caller see this capture's reading (5)? Never for an item he may not see in full.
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

-- What the list and the card show. The reading only when the caller may see it.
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
      'pages', (SELECT count(*) FROM public.inbox_item_files f WHERE f.company_id = r.company_id AND f.item_id = r.id),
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
                 SELECT coalesce(jsonb_agg(jsonb_build_object('fileId', f.file_id, 'page', f.page_no, 'mime', fl.mime) ORDER BY f.page_no), '[]'::jsonb)
                   FROM public.inbox_item_files f
                   JOIN public.files fl ON fl.company_id = f.company_id AND fl.id = f.file_id
                  WHERE f.company_id = r.company_id AND f.item_id = r.id) END
    );
  END
  $$;

-- filter: 'open' (reading, RH check, waiting, not read), 'done' (approved, drafted, rejected), 'all'. Newest first.
-- inbox.submit sees his own captures (status only unless he may see the reading); inbox.view sees what 5 allows.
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
    IF p_filter IS NULL OR p_filter NOT IN ('open', 'done', 'all') OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100
       OR p_offset IS NULL OR p_offset < 0 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      SELECT j FROM (
        SELECT app._capture_json(i, false) AS j, i.received_at, i.id
          FROM public.inbox_items i
         WHERE i.company_id = app.current_company_id() AND i.capture_mode IS NOT NULL AND i.binned_at IS NULL
           AND app._inbox_access(i.company_id, i.sender_user_id, i.class, i.hr_gate) <> 'none'
      ) s
      WHERE p_filter = 'all'
         OR (p_filter = 'open' AND s.j ->> 'review' IN ('reading', 'hr_check', 'waiting', 'not_read'))
         OR (p_filter = 'done' AND s.j ->> 'review' IN ('approved', 'drafted', 'rejected'))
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
    SELECT * INTO r FROM public.inbox_items i WHERE i.company_id = app.current_company_id() AND i.id = p_id;
    IF NOT FOUND OR r.capture_mode IS NULL OR r.binned_at IS NOT NULL
       OR app._inbox_access(r.company_id, r.sender_user_id, r.class, r.hr_gate) = 'none' THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN app._capture_json(r, true);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Approve / reject
-- ---------------------------------------------------------------------------------------------

-- A number in a jsonb (or NULL when absent / null); anything else -> invalid_input.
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

-- The stock suggestion fields (stock_photo: one quantity; handwritten: lines), checked; ids of the company only.
CREATE FUNCTION app._capture_stock_fields(p jsonb, p_mode text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_item uuid;
    v_loc uuid;
    v_lines jsonb := '[]'::jsonb;
    l jsonb;
    n integer := 0;
    v_date text;
  BEGIN
    v_loc := app._capture_uuid(p, 'location_id');
    IF v_loc IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.locations x WHERE x.company_id = c AND x.id = v_loc) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_mode = 'stock_photo' THEN
      PERFORM app._json_keys(p, ARRAY['qty', 'item_id', 'location_id', 'label', 'unit']);
      IF app._capture_num(p, 'qty', 1000000000) IS NULL THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      v_item := app._capture_uuid(p, 'item_id');
      IF v_item IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items x WHERE x.company_id = c AND x.id = v_item) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      PERFORM app._capture_text(p, 'label', 200), app._capture_text(p, 'unit', 20);
      RETURN jsonb_strip_nulls(p);
    END IF;
    -- handwritten
    PERFORM app._json_keys(p, ARRAY['lines', 'date', 'name', 'location_id']);
    v_date := app._capture_text(p, 'date', 10);
    IF v_date IS NOT NULL AND v_date !~ '^\d{4}-\d{2}-\d{2}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM app._capture_text(p, 'name', 200);
    IF jsonb_typeof(p -> 'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'lines') NOT BETWEEN 1 AND 200 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    FOR l IN SELECT e FROM jsonb_array_elements(p -> 'lines') AS e LOOP
      n := n + 1;
      IF jsonb_typeof(l) <> 'object' THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      PERFORM app._json_keys(l, ARRAY['item', 'qty', 'unit', 'unit_price_centimes', 'item_id']);
      PERFORM app._capture_text(l, 'item', 200), app._capture_text(l, 'unit', 20),
              app._capture_num(l, 'qty', 1000000000), app._capture_num(l, 'unit_price_centimes', 9999999999999);
      v_item := app._capture_uuid(l, 'item_id');
      IF v_item IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items x WHERE x.company_id = c AND x.id = v_item) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END LOOP;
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
      -- A replay answers only someone who may still see the capture (the event is company-wide).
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
    IF NOT ((x.mode = 'receipt' AND p_target = 'expense') OR (x.mode = 'stock_photo' AND p_target = 'stock_suggestion')
            OR (x.mode = 'handwritten' AND p_target IN ('note', 'stock_suggestion'))) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    IF p_target = 'expense' THEN
      -- An expense PROPOSAL through the existing function (expenses.draft); the person confirms it later with the PIN.
      PERFORM app.require_permission('expenses.draft');
      PERFORM app._json_keys(p_fields, ARRAY['total_centimes', 'vat_centimes', 'expense_date', 'supplier_id', 'paid_from', 'category_id']);
      v_total := app._capture_num(p_fields, 'total_centimes', 9999999999999);
      IF v_total IS NULL OR v_total <= 0 OR v_total <> trunc(v_total) THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
      SELECT f.file_id INTO v_file FROM public.inbox_item_files f WHERE f.company_id = c AND f.item_id = r.id ORDER BY f.page_no LIMIT 1;
      v_exp := app.propose_expense(p_event, 'file:' || v_file::text, r.ai_proposal_id, p_fields);
      v_fields := p_fields;
    ELSIF p_target = 'stock_suggestion' THEN
      -- A stored suggestion only: no stock movement, no count line, no stock level change.
      PERFORM app.require_permission('stock.view_movements');
      v_fields := app._capture_stock_fields(p_fields, x.mode);
    ELSE
      v_fields := app._capture_stock_fields(p_fields, 'handwritten');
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
-- 7. Worker (app_auth only)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION intake.capture_mode(p_item uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
    SELECT i.capture_mode FROM public.inbox_items i WHERE i.id = p_item AND i.status = 'reading'
  $$;

-- The reading of a receipt / handwritten / stock_photo item. The API checked the payload against the contract; here
-- only its shape, its mode and its size (a bad one -> invalid_event: the worker marks the item not_read apply_failed).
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
    IF r.capture_mode IS NULL OR r.capture_mode NOT IN ('receipt', 'handwritten', 'stock_photo') OR p_mode IS DISTINCT FROM r.capture_mode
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
    -- Fields read with a confidence under 0.8 (every "confidence" object of the reading).
    SELECT count(*)::integer INTO v_low
      FROM jsonb_path_query(p_payload, 'strict $.**.confidence.*') AS v
     WHERE jsonb_typeof(v) = 'number' AND (v #>> '{}')::numeric < 0.8;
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
    'app._capture_text(jsonb,text,integer)',
    'app._capture_uuid(jsonb,text)',
    'app._capture_stock_fields(jsonb,text)',
    'app.capture_approve_once(uuid,uuid,text,jsonb)',
    'app.capture_reject(uuid)',
    'intake.capture_mode(uuid)',
    'intake.apply_capture(uuid,text,jsonb,text,integer,integer,bigint)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END
$$;

GRANT EXECUTE ON FUNCTION app.set_company_capture(boolean), app.capture_status(),
  app.capture_upload_once(uuid, uuid[], text, text), app.capture_list(text, integer, integer), app.capture_get(uuid),
  app.capture_approve_once(uuid, uuid, text, jsonb), app.capture_reject(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION intake.capture_mode(uuid), intake.apply_capture(uuid, text, jsonb, text, integer, integer, bigint) TO app_auth;
