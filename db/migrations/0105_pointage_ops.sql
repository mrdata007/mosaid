-- 0105: Pointage server follow-ups (gaps file web/replica-spec/M-PT-00-pointage.gaps.md, CW2).
-- REVIEW STOP: personal data (the CIN typed on the site).
--
-- 1. The CIN typed on the site (workers.propose idNumber). Until now the web put it in the note's
--    first line ("CIN : ..."), which every reader of the proposal (the site phone included), the
--    audit log and the event hash saw in clear. Now:
--      - stored apart in public.worker_proposal_ids (one row per proposal, NO grant to app_user,
--        RLS forced; only the definer functions below read it);
--      - shape checked loosely: what app._id_ref keeps (letters and digits, 4..20, spaces / dashes
--        / dots / slashes dropped, upper case) AND 1 or 2 letters then digits (Moroccan CIN:
--        'BK123456', 'A12345'); anything else -> invalid_event. No rule of law in code;
--      - shown ONLY to whoever may see the worker's RH folder: app.drive_level of the folder of the
--        proposal's ID card document (RH / Pièces d'identité) <> 'none'. So it follows the RH rules
--        as they stand: today (0068 body) the RH tree without a rule needs drive.view +
--        employees.view; once the RH-folder fix (0101) lands it needs employees.edit, with no
--        change here. The site chief and the site phone never get it back;
--      - audit: its own trigger writes the audit_log row with id_number masked ('[masqué]'); the
--        event hash is an md5 over the request (with the ID file's random uuid), never the CIN alone;
--        errors carry codes only.
--    app.propose_worker_once gains p_id_number (DEFAULT NULL: the 7-argument calls keep working;
--    the old 7-argument function is dropped so the call is not ambiguous). Without a CIN the
--    request hash is the 0080 one (replays of earlier events still match).
--    app.accept_worker_proposal restated from the 0080 body with ONE change: id_number omitted ->
--    the site's CIN, when the caller may see it (else invalid_event as before).
--    app.worker_proposals_list restated from the 0080 body + 'idNumber' (employees.view AND the RH
--    rule above: workers.proposals is shop-safe, a site phone never gets it), the note only with
--    employees.view (older web builds put "CIN : ..." in it), + 'proposedAtLocal'.
-- 1b. Times as Casablanca text: app.attendance_sheet_get / app.attendance_sheets_list restated from
--    0080 + 'signedAtLocal' (app.casablanca_local of 0068, 'YYYY-MM-DDTHH:MM', as tenders'
--    submittedAtLocal). Every other time key is still ISO UTC (see the report in STATUS.md).
-- 2. app.attendance_my_sites(): attendance.draft (shop-safe; the site phone), no sites.view needed.
--    The sites the caller may take attendance for: chantiers he may see (app.can_see_site: owner,
--    sites.view_all or member) that are open (project not closed / cancelled, site not archived),
--    by name. [{ projectId, name }].
-- 3. Refused worker: keep or delete the site's CIN (Ali 2026-11-18: "leave them the freedom of
--    choice, either they keep or delete it but we tell them if they choose to delete it it will be
--    forever"). app.reject_worker_proposal_once(event, proposal, note, delete_id): the 0080
--    refusal (unchanged; it already sends the ID card document to the bin) and, when delete_id, the
--    CIN row HARD-deleted in the same transaction (needs employees.view + the RH rule, else
--    forbidden_role and nothing is refused). Event NULL = no replay protection (older callers).
--    app.delete_proposal_id_number(proposal): the same later, on a REFUSED proposal only
--    (attendance.approve + employees.view + RH rule; never by its proposer, the owner may);
--    no CIN left -> nothing happens (a repeat is harmless). The audit row of a delete says
--    'CIN supprimé' and carries no number. No way back.
-- Not here: duplicate check of a site CIN against employees at proposal time (it would tell the
-- site that a CIN exists).

-- ---------------------------------------------------------------------------------------------
-- 1. The site's CIN
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.worker_proposal_ids (
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  proposal_id uuid NOT NULL,
  id_number   text NOT NULL CHECK (id_number ~ '^[A-Z]{1,2}[0-9]{2,18}$' AND length(id_number) BETWEEN 4 AND 20),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, proposal_id),
  FOREIGN KEY (company_id, proposal_id) REFERENCES public.worker_proposals (company_id, id)
);
ALTER TABLE public.worker_proposal_ids OWNER TO app_owner;
ALTER TABLE public.worker_proposal_ids ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.worker_proposal_ids FORCE ROW LEVEL SECURITY;
CREATE POLICY worker_proposal_ids_company ON public.worker_proposal_ids FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id())) WITH CHECK (company_id = (SELECT app.current_company_id()));
REVOKE ALL ON public.worker_proposal_ids FROM PUBLIC;

-- Never changed (a new CIN = the office's accept); deleted for good by the functions of section 3.
-- Audit row with the number masked (insert) or absent (delete: 'CIN supprimé').
CREATE FUNCTION app.tg_worker_proposal_ids() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.worker_proposal_ids;
  BEGIN
    IF TG_OP = 'UPDATE' THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    INSERT INTO public.audit_log (company_id, table_name, row_id, action, old_row, new_row, user_id, device_id)
    VALUES (r.company_id, TG_TABLE_NAME, r.proposal_id::text, lower(TG_OP),
            CASE WHEN TG_OP = 'DELETE' THEN jsonb_build_object('company_id', r.company_id, 'proposal_id', r.proposal_id,
                                                                'detail', 'CIN supprimé') END,
            CASE WHEN TG_OP = 'INSERT' THEN jsonb_set(to_jsonb(r), '{id_number}', '"[masqué]"') END,
            app.current_user_id(), app.current_device_id());
    RETURN NULL;
  END
  $$;
ALTER FUNCTION app.tg_worker_proposal_ids() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_worker_proposal_ids() FROM PUBLIC;
CREATE TRIGGER worker_proposal_ids_guard BEFORE UPDATE ON public.worker_proposal_ids
  FOR EACH ROW EXECUTE FUNCTION app.tg_worker_proposal_ids();
CREATE TRIGGER audit_masked AFTER INSERT OR DELETE ON public.worker_proposal_ids
  FOR EACH ROW EXECUTE FUNCTION app.tg_worker_proposal_ids();

-- Internal: a CIN as stored (app._id_ref) and shaped like a Moroccan CIN (1-2 letters + digits);
-- NULL / blank -> NULL; anything else -> invalid_event.
CREATE FUNCTION app._cin_ref(p text) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v text := app._id_ref(p);
  BEGIN
    IF v IS NOT NULL AND v !~ '^[A-Z]{1,2}[0-9]{2,18}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN v;
  END
  $$;
ALTER FUNCTION app._cin_ref(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._cin_ref(text) FROM PUBLIC;

-- Internal: the caller may see the RH folder that holds this ID card document (the document's
-- folder while it sits in the RH tree, else the RH root). Same answer as the Drive.
CREATE FUNCTION app._rh_ids_visible(p_doc uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.drive_level(coalesce(
             (SELECT d.folder_id FROM public.drive_documents d
               WHERE d.company_id = app.current_company_id() AND d.id = p_doc AND app._in_rh_tree(d.folder_id)),
             (SELECT f.id FROM public.drive_folders f
               WHERE f.company_id = app.current_company_id() AND f.system_key = 'rh' AND f.parent_id IS NULL))) <> 'none'
  $$;
ALTER FUNCTION app._rh_ids_visible(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._rh_ids_visible(uuid) FROM PUBLIC;

-- 0080 body + p_id_number (stored apart, never in the note).
DROP FUNCTION app.propose_worker_once(uuid, uuid, text, text, text, uuid, text);
CREATE FUNCTION app.propose_worker_once(p_event uuid, p_project uuid, p_name text, p_trade text, p_face_photo text,
                                        p_id_file uuid, p_note text, p_id_number text DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    f public.files%ROWTYPE;
    v_folder uuid;
    v_doc uuid;
    v_name text;
    v_cin text;
  BEGIN
    PERFORM app.require_permission('attendance.draft');
    c := app.current_company_id();
    v_cin := app._cin_ref(p_id_number);
    -- Without a CIN: the 0080 hash (earlier events replay the same).
    IF v_cin IS NULL THEN
      h := md5(jsonb_build_array(p_project, p_name, p_trade, p_face_photo, p_id_file, p_note)::text);
    ELSE
      h := md5(jsonb_build_array(p_project, p_name, p_trade, p_face_photo, p_id_file, p_note, v_cin)::text);
    END IF;
    v := app._event_begin(p_event, 'worker_propose', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    PERFORM app._require_site(p_project);
    PERFORM app._require_open_site(p_project);
    v_name := btrim(coalesce(p_name, ''));
    IF v_name = '' OR length(v_name) > 80 OR length(coalesce(btrim(p_trade), '')) > 60 OR length(coalesce(p_note, '')) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    f := app._drive_fresh_file(p_id_file);
    IF f.mime NOT IN ('image/jpeg', 'image/png', 'image/webp') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_folder := app._id_documents_folder();
    INSERT INTO public.drive_documents (company_id, folder_id, name, owner_id, doc_type, locked)
    VALUES (c, v_folder, left(format('CIN %s %s', v_name, to_char(app.today(), 'YYYY-MM-DD')), 200), app.current_user_id(), 'cin', true)
    RETURNING id INTO v_doc;
    INSERT INTO public.drive_document_versions (company_id, document_id, version_no, file_id, bytes, sha256, created_by)
    VALUES (c, v_doc, 1, f.id, f.bytes, f.sha256, app.current_user_id());
    PERFORM app._drive_log('upload', v_doc, v_folder, 1, jsonb_build_object('by', 'pointage'));
    PERFORM app._drive_log('lock', v_doc, v_folder, NULL, jsonb_build_object('by', 'pointage'));
    INSERT INTO public.worker_proposals (company_id, project_id, display_name, trade, face_photo_path, id_document_id, note,
                                         proposed_by, client_event_id)
    VALUES (c, p_project, v_name, coalesce(btrim(p_trade), ''), app._photo_ref(p_face_photo, true), v_doc, coalesce(btrim(p_note), ''),
            app.current_user_id(), p_event)
    RETURNING id INTO v;
    IF v_cin IS NOT NULL THEN
      INSERT INTO public.worker_proposal_ids (company_id, proposal_id, id_number) VALUES (c, v, v_cin);
    END IF;
    RETURN app._event_end(p_event, 'worker_propose', h, v);
  END
  $$;
ALTER FUNCTION app.propose_worker_once(uuid, uuid, text, text, text, uuid, text, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.propose_worker_once(uuid, uuid, text, text, text, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.propose_worker_once(uuid, uuid, text, text, text, uuid, text, text) TO app_user;

-- 0080 body; one change: id_number omitted -> the site's CIN when the caller may see it.
CREATE OR REPLACE FUNCTION app.accept_worker_proposal(p_proposal uuid, p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    w public.worker_proposals;
    v_emp uuid;
    v_save jsonb;
    v_cin text;
  BEGIN
    PERFORM app.require_permission('attendance.approve');
    PERFORM app.require_permission('employees.edit');
    w := app._open_worker_proposal(p_proposal);
    -- Verdict C2a: the proposer never decides his own proposal (the owner may, flagged selfDecided).
    IF w.proposed_by = app.current_user_id() AND NOT (app.is_owner() AND app._owner_may_self_approve()) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    PERFORM app._json_keys(p, ARRAY['display_name', 'id_number', 'cnss_number', 'trade', 'worker_kind', 'pay_basis', 'hired_on',
                                    'day_rate_centimes']);
    v_cin := app._cin_ref(app._j_text(p, 'id_number'));
    IF app._id_ref(v_cin) IS NULL AND app._rh_ids_visible(w.id_document_id) THEN
      SELECT x.id_number INTO v_cin FROM public.worker_proposal_ids x WHERE x.company_id = w.company_id AND x.proposal_id = w.id;
    END IF;
    IF app._id_ref(v_cin) IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_save := jsonb_build_object(
      'display_name', coalesce(app._j_text(p, 'display_name'), w.display_name),
      'face_photo_path', w.face_photo_path,
      'worker_kind', coalesce(app._j_text(p, 'worker_kind'), 'journalier'),
      'trade', coalesce(app._j_text(p, 'trade'), w.trade),
      'pay_basis', coalesce(app._j_text(p, 'pay_basis'), 'jour'),
      'id_number', v_cin,
      'cnss_number', app._j_text(p, 'cnss_number'),
      'hired_on', coalesce(app._j_date(p, 'hired_on'), (w.proposed_at AT TIME ZONE 'Africa/Casablanca')::date),
      'id_document_id', w.id_document_id);
    IF p ? 'day_rate_centimes' THEN
      v_save := v_save || jsonb_build_object('day_rate_centimes', p -> 'day_rate_centimes');
    END IF;
    v_emp := app.save_employee(v_save);
    UPDATE public.worker_proposals x
       SET status = 'accepte', employee_id = v_emp, decided_by = app.current_user_id(), decided_at = now()
     WHERE x.id = w.id;
    UPDATE public.attendance_days d SET employee_id = v_emp
     WHERE d.company_id = w.company_id AND d.proposal_id = w.id AND d.employee_id IS NULL;
    RETURN v_emp;
  END
  $$;

-- 0080 body + 'idNumber' (the site's CIN: employees.view AND the RH rule; null for everyone else and
-- when none was typed) + 'proposedAtLocal' (Casablanca text); the note only with employees.view (the
-- office): older web builds wrote "CIN : ..." in it, and this read is shop-safe (site phones).
CREATE OR REPLACE FUNCTION app.worker_proposals_list(p_project uuid, p_statuses text[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_ids boolean;
  BEGIN
    PERFORM app._require_attendance_read();
    v_ids := app.has_permission('employees.view');
    RETURN coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', w.id, 'projectId', w.project_id, 'projectName', p.name, 'displayName', w.display_name, 'trade', w.trade,
               'facePhotoPath', w.face_photo_path, 'idDocumentId', CASE WHEN v_ids THEN w.id_document_id END,
               'idNumber', CASE WHEN v_ids AND ci.id_number IS NOT NULL AND app._rh_ids_visible(w.id_document_id) THEN ci.id_number END,
               'note', CASE WHEN v_ids THEN w.note ELSE '' END,
               'status', w.status, 'proposedBy', w.proposed_by,
               'proposedByName', (SELECT u.display_name FROM public.users u WHERE u.id = w.proposed_by),
               'proposedAt', w.proposed_at, 'proposedAtLocal', app.casablanca_local(w.proposed_at), 'decidedAt', w.decided_at, 'decisionNote', w.decision_note, 'employeeId', w.employee_id,
               'selfDecided', w.decided_by IS NOT NULL AND w.decided_by = w.proposed_by)
               ORDER BY w.proposed_at DESC, w.id)
        FROM public.worker_proposals w
        JOIN public.projects p ON p.company_id = w.company_id AND p.id = w.project_id
        LEFT JOIN public.worker_proposal_ids ci ON ci.company_id = w.company_id AND ci.proposal_id = w.id
       WHERE w.company_id = app.current_company_id() AND app.can_see_site(w.project_id)
         AND (p_project IS NULL OR w.project_id = p_project)
         AND (p_statuses IS NULL OR cardinality(p_statuses) = 0 OR w.status = ANY (p_statuses))), '[]'::jsonb);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 1b. Times as Casablanca text (app.casablanca_local of 0068, 'YYYY-MM-DDTHH:MM', as tenders'
--     submittedAtLocal): the web prints them, no ISO conversion in the browser. 0080 bodies + one key.
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.attendance_sheet_get(p_project uuid, p_work_date date) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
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
                 'id', s.id, 'status', s.status, 'deviceAt', s.device_at, 'proofPhotoPath', s.proof_photo_path, 'headCount', s.head_count,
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

CREATE OR REPLACE FUNCTION app.attendance_sheets_list(p_project uuid, p_statuses text[], p_from date, p_to date, p_limit integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._require_attendance_read();
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN coalesce((
      SELECT jsonb_agg(r.j ORDER BY r.work_date DESC, r.name, r.id)
        FROM (SELECT s.id, s.work_date, p.name,
                     jsonb_build_object(
                       'id', s.id, 'projectId', s.project_id, 'projectName', p.name, 'workDate', s.work_date, 'status', s.status,
                       'headCount', s.head_count,
                       'present', (SELECT count(*)::int FROM public.attendance_days d WHERE d.company_id = s.company_id AND d.sheet_id = s.id
                                     AND d.entry = 'roll_call' AND d.state = 'present'),
                       'halfDay', (SELECT count(*)::int FROM public.attendance_days d WHERE d.company_id = s.company_id AND d.sheet_id = s.id
                                     AND d.entry = 'roll_call' AND d.state = 'demi'),
                       'pendingProposals', (SELECT count(*)::int FROM public.attendance_days d
                                              JOIN public.worker_proposals w ON w.company_id = d.company_id AND w.id = d.proposal_id
                                             WHERE d.company_id = s.company_id AND d.sheet_id = s.id AND w.status = 'propose'),
                       'signedByName', (SELECT u.display_name FROM public.users u WHERE u.id = s.signed_by),
                       'signedAt', s.signed_at, 'signedAtLocal', app.casablanca_local(s.signed_at), 'validatedAt', s.validated_at, 'rejectNote', s.reject_note, 'updatedAt', s.updated_at) AS j
                FROM public.attendance_sheets s
                JOIN public.projects p ON p.company_id = s.company_id AND p.id = s.project_id
               WHERE s.company_id = app.current_company_id() AND app.can_see_site(s.project_id)
                 AND (p_project IS NULL OR s.project_id = p_project)
                 AND (p_statuses IS NULL OR cardinality(p_statuses) = 0 OR s.status = ANY (p_statuses))
                 AND (p_from IS NULL OR s.work_date >= p_from) AND (p_to IS NULL OR s.work_date <= p_to)
               ORDER BY s.work_date DESC, p.name, s.id
               LIMIT p_limit) r), '[]'::jsonb);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. The sites of the caller (the site phone included)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.attendance_my_sites() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('attendance.draft');
    RETURN coalesce((
      SELECT jsonb_agg(jsonb_build_object('projectId', p.id, 'name', p.name) ORDER BY lower(p.name), p.id)
        FROM public.chantiers s
        JOIN public.projects p ON p.company_id = s.company_id AND p.id = s.project_id
       WHERE s.company_id = app.current_company_id() AND NOT s.archived
         AND p.status NOT IN ('closed', 'cancelled')
         AND app.can_see_site(s.project_id)), '[]'::jsonb);
  END
  $$;
ALTER FUNCTION app.attendance_my_sites() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.attendance_my_sites() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.attendance_my_sites() TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. Refused worker: keep or delete the site's CIN (forever)
-- ---------------------------------------------------------------------------------------------

-- Internal: the caller may delete this proposal's CIN (employees.view + the RH rule).
CREATE FUNCTION app._require_cin_delete(w public.worker_proposals) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('employees.view');
    IF NOT app._rh_ids_visible(w.id_document_id) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
  END
  $$;
ALTER FUNCTION app._require_cin_delete(public.worker_proposals) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._require_cin_delete(public.worker_proposals) FROM PUBLIC;

-- attendance.approve. The 0080 refusal + optional hard delete of the CIN. Returns the proposal id.
CREATE FUNCTION app.reject_worker_proposal_once(p_event uuid, p_proposal uuid, p_note text, p_delete_id boolean DEFAULT false)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    h text;
    v uuid;
    w public.worker_proposals;
  BEGIN
    PERFORM app.require_permission('attendance.approve');
    IF p_event IS NOT NULL THEN
      h := md5(jsonb_build_array(p_proposal, p_note, coalesce(p_delete_id, false))::text);
      v := app._event_begin(p_event, 'worker_reject', h);
      IF v IS NOT NULL THEN
        RETURN v;
      END IF;
    END IF;
    PERFORM app.reject_worker_proposal(p_proposal, p_note);
    IF coalesce(p_delete_id, false) THEN
      SELECT * INTO w FROM public.worker_proposals x WHERE x.company_id = app.current_company_id() AND x.id = p_proposal;
      PERFORM app._require_cin_delete(w);
      DELETE FROM public.worker_proposal_ids x WHERE x.company_id = w.company_id AND x.proposal_id = w.id;
    END IF;
    IF p_event IS NOT NULL THEN
      RETURN app._event_end(p_event, 'worker_reject', h, p_proposal);
    END IF;
    RETURN p_proposal;
  END
  $$;
ALTER FUNCTION app.reject_worker_proposal_once(uuid, uuid, text, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.reject_worker_proposal_once(uuid, uuid, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reject_worker_proposal_once(uuid, uuid, text, boolean) TO app_user;

-- attendance.approve + employees.view + the RH rule. A REFUSED proposal's CIN deleted for good
-- (not visible -> not_found; not refused -> invalid_transition; the proposer -> forbidden_role,
-- except the owner). No CIN left -> nothing happens.
CREATE FUNCTION app.delete_proposal_id_number(p_proposal uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    w public.worker_proposals;
  BEGIN
    PERFORM app.require_permission('attendance.approve');
    SELECT * INTO w FROM public.worker_proposals x WHERE x.company_id = app.current_company_id() AND x.id = p_proposal FOR UPDATE;
    IF NOT FOUND OR NOT app.can_see_site(w.project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF w.proposed_by = app.current_user_id() AND NOT (app.is_owner() AND app._owner_may_self_approve()) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    PERFORM app._require_cin_delete(w);
    IF w.status <> 'refuse' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    DELETE FROM public.worker_proposal_ids x WHERE x.company_id = w.company_id AND x.proposal_id = w.id;
  END
  $$;
ALTER FUNCTION app.delete_proposal_id_number(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.delete_proposal_id_number(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.delete_proposal_id_number(uuid) TO app_user;
