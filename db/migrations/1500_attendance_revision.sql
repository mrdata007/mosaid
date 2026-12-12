-- Existing sheets start at 1. Increment on every transition, including
-- rejection and changes through the historical SQL signatures.
ALTER TABLE public.attendance_sheets ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0);
CREATE OR REPLACE FUNCTION app.tg_attendance_sheet_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $$
  BEGIN
    IF TG_OP = 'DELETE' OR OLD.status = 'valide'
       OR (OLD.id, OLD.company_id, OLD.project_id, OLD.work_date, OLD.client_event_id, OLD.created_by, OLD.created_at)
          IS DISTINCT FROM (NEW.id, NEW.company_id, NEW.project_id, NEW.work_date, NEW.client_event_id, NEW.created_by, NEW.created_at)
       OR (OLD.status, NEW.status) NOT IN (('brouillon', 'brouillon'), ('brouillon', 'signe'), ('signe', 'valide'),
                                           ('signe', 'rejete'), ('rejete', 'brouillon'))
       OR (OLD.status = 'signe' AND (OLD.device_at, OLD.proof_photo_path) IS DISTINCT FROM (NEW.device_at, NEW.proof_photo_path))
       OR (OLD.status = 'signe' AND NEW.status = 'valide'
           AND (OLD.head_count, OLD.signed_by, OLD.signed_at) IS DISTINCT FROM (NEW.head_count, NEW.signed_by, NEW.signed_at)) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    NEW.revision := OLD.revision + 1;
    RETURN NEW;
  END
  $$;

CREATE OR REPLACE FUNCTION app.attendance_sheet_get(p_project uuid, p_work_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $$
  DECLARE
    c uuid;
    s public.attendance_sheets;
  BEGIN
    PERFORM app._require_attendance_read();
    c := app.current_company_id();
    IF p_project IS NULL OR p_work_date IS NULL OR NOT app.can_see_site(p_project) THEN
      RETURN NULL;
    END IF;
    SELECT * INTO s FROM public.attendance_sheets x WHERE x.company_id = c AND x.project_id = p_project AND x.work_date = p_work_date;
    RETURN jsonb_build_object(
      'projectId', p_project,
      'workDate', p_work_date,
      'sheet', CASE WHEN s.id IS NULL THEN NULL ELSE jsonb_build_object(
                 'id', s.id, 'revision', s.revision, 'status', s.status, 'deviceAt', s.device_at, 'proofPhotoPath', s.proof_photo_path, 'headCount', s.head_count,
                 'signedBy', s.signed_by, 'signedByName', (SELECT u.display_name FROM public.users u WHERE u.id = s.signed_by),
                 'signedAt', s.signed_at, 'signedAtLocal', app.casablanca_local(s.signed_at), 'validatedBy', s.validated_by,
                 'validatedByName', (SELECT u.display_name FROM public.users u WHERE u.id = s.validated_by),
                 'validatedAt', s.validated_at, 'rejectedAt', s.rejected_at, 'rejectNote', s.reject_note,
                 'createdAt', s.created_at, 'updatedAt', s.updated_at) END,
      'days', CASE WHEN s.id IS NULL THEN '[]'::jsonb ELSE app._attendance_day_rows(s.id) END,
      'roster', coalesce((
        SELECT jsonb_agg(jsonb_build_object('employeeId', e.id, 'displayName', e.display_name, 'facePhotoPath', e.face_photo_path,
                                            'trade', e.trade, 'workerKind', e.worker_kind, 'noCnss', e.cnss_number IS NULL)
                         ORDER BY lower(e.display_name), e.id)
          FROM public.employees e
         WHERE e.company_id = c AND e.active
           -- Verdict C2a (Sonnet): without employees.view (the site chief, the site phone) only the
           -- day labourers / tâcherons and the workers already counted on this site; the office
           -- (employees.view) sees every active employee.
           AND (app.has_permission('employees.view') OR e.worker_kind IN ('journalier', 'tacheron')
                OR EXISTS (SELECT 1 FROM public.attendance_days d
                            WHERE d.company_id = c AND d.project_id = p_project AND d.employee_id = e.id))), '[]'::jsonb),
      'proposals', coalesce((
        SELECT jsonb_agg(jsonb_build_object('proposalId', w.id, 'displayName', w.display_name, 'facePhotoPath', w.face_photo_path,
                                            'trade', w.trade) ORDER BY w.proposed_at, w.id)
          FROM public.worker_proposals w WHERE w.company_id = c AND w.project_id = p_project AND w.status = 'propose'), '[]'::jsonb));
  END
  $$;

CREATE OR REPLACE FUNCTION app.attendance_sheet_save_once(p_event uuid, p_project uuid, p_work_date date, p_device_at timestamp with time zone, p_proof_photo text, p_days jsonb, p_expected integer)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    s public.attendance_sheets;
    d jsonb;
    v_emp uuid;
    v_prop uuid;
    v_lot uuid;
    v_state text;
    v_seen uuid[] := '{}';
    w public.worker_proposals;
  BEGIN
    PERFORM app.require_permission('attendance.draft');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_project, p_work_date, p_device_at, p_proof_photo, p_days, p_expected)::text);
    v := app._event_begin(p_event, 'attendance_sheet_save', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app._require_site(p_project);
    PERFORM app._require_open_site(p_project);
    IF p_work_date IS NULL OR p_work_date > app.today() OR p_work_date < app.today() - 7 THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    PERFORM app._json_array(p_days);
    IF jsonb_array_length(p_days) > 300 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.attendance_sheets (company_id, project_id, work_date, device_at, proof_photo_path, client_event_id, created_by, updated_by)
    VALUES (c, p_project, p_work_date, p_device_at, app._photo_ref(p_proof_photo, false), p_event, app.current_user_id(), app.current_user_id())
    ON CONFLICT (company_id, project_id, work_date) DO NOTHING;
    SELECT * INTO s FROM public.attendance_sheets x WHERE x.company_id = c AND x.project_id = p_project AND x.work_date = p_work_date FOR UPDATE;
    IF s.status IN ('signe', 'valide') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    -- A fresh insert represents revision zero to its creator only. ON CONFLICT
    -- waits for a concurrent creator, then FOR UPDATE sees the committed revision.
    IF p_expected IS DISTINCT FROM (CASE WHEN s.client_event_id = p_event THEN 0 ELSE s.revision END) THEN
      RAISE EXCEPTION 'stale';
    END IF;
    IF s.client_event_id <> p_event THEN
      UPDATE public.attendance_sheets x
         SET status = 'brouillon', device_at = p_device_at, proof_photo_path = app._photo_ref(p_proof_photo, false),
             rejected_by = NULL, rejected_at = NULL, reject_note = NULL, updated_by = app.current_user_id(), updated_at = now()
       WHERE x.id = s.id;
      DELETE FROM public.attendance_days x WHERE x.company_id = c AND x.sheet_id = s.id AND x.entry = 'roll_call';
    END IF;
    FOR d IN SELECT e FROM jsonb_array_elements(p_days) AS e LOOP
      PERFORM app._json_keys(d, ARRAY['employee_id', 'proposal_id', 'state', 'minutes', 'overtime_minutes', 'lot_id', 'note']);
      v_emp := app._j_uuid(d, 'employee_id');
      v_prop := app._j_uuid(d, 'proposal_id');
      v_lot := app._j_uuid(d, 'lot_id');
      v_state := app._j_text(d, 'state');
      IF (v_emp IS NULL) = (v_prop IS NULL) OR v_state IS NULL OR v_state NOT IN ('present', 'demi', 'absent')
         OR length(coalesce(app._j_text(d, 'note'), '')) > 300 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF v_emp IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.company_id = c AND e.id = v_emp AND e.active) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_prop IS NOT NULL THEN
        SELECT * INTO w FROM public.worker_proposals x WHERE x.company_id = c AND x.id = v_prop AND x.project_id = p_project;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        IF w.status = 'refuse' THEN
          RAISE EXCEPTION 'invalid_transition';
        END IF;
        v_emp := w.employee_id;
      END IF;
      -- The same worker twice on one sheet (an accepted proposal counts as its employee).
      IF (v_emp IS NOT NULL AND v_emp = ANY (v_seen)) OR (v_prop IS NOT NULL AND v_prop = ANY (v_seen)) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_seen := v_seen || array_remove(ARRAY[v_emp, v_prop], NULL);
      IF v_lot IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.project_lots l WHERE l.company_id = c AND l.project_id = p_project AND l.id = v_lot) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      BEGIN
        INSERT INTO public.attendance_days (company_id, sheet_id, project_id, work_date, employee_id, proposal_id, state, minutes,
                                            overtime_minutes, lot_id, note, created_by)
        VALUES (c, s.id, p_project, p_work_date, v_emp, v_prop, v_state, app._j_int(d, 'minutes'),
                coalesce(app._j_int(d, 'overtime_minutes'), 0), v_lot, coalesce(app._j_text(d, 'note'), ''), app.current_user_id());
      EXCEPTION
        WHEN unique_violation OR check_violation THEN RAISE EXCEPTION 'invalid_event';
      END;
    END LOOP;
    RETURN app._event_end(p_event, 'attendance_sheet_save', h, s.id);
  END
  $$;
ALTER FUNCTION app.attendance_sheet_save_once(uuid,uuid,date,timestamptz,text,jsonb,integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.attendance_sheet_save_once(uuid,uuid,date,timestamptz,text,jsonb,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.attendance_sheet_save_once(uuid,uuid,date,timestamptz,text,jsonb,integer) TO app_user;

CREATE OR REPLACE FUNCTION app.attendance_sheet_sign_once(p_event uuid, p_sheet uuid, p_expected integer)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $$
  DECLARE
    h text;
    v uuid;
    s public.attendance_sheets;
  BEGIN
    PERFORM app.require_permission('attendance.draft');
    h := md5(jsonb_build_array(p_sheet, p_expected)::text);
    v := app._event_begin(p_event, 'attendance_sheet_sign', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    s := app._attendance_sheet_for_update(p_sheet);
    IF p_expected IS NOT NULL AND s.revision <> p_expected THEN RAISE EXCEPTION 'stale'; END IF;
    PERFORM app._require_open_site(s.project_id);
    IF s.status <> 'brouillon' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    UPDATE public.attendance_sheets x
       SET status = 'signe', signed_by = app.current_user_id(), signed_at = now(), updated_by = app.current_user_id(), updated_at = now(),
           head_count = (SELECT count(*)::integer FROM public.attendance_days d
                          WHERE d.company_id = x.company_id AND d.sheet_id = x.id AND d.state IN ('present', 'demi'))
     WHERE x.id = s.id;
    RETURN app._event_end(p_event, 'attendance_sheet_sign', h, s.id);
  END
  $$;
ALTER FUNCTION app.attendance_sheet_sign_once(uuid,uuid,integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.attendance_sheet_sign_once(uuid,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.attendance_sheet_sign_once(uuid,uuid,integer) TO app_user;
