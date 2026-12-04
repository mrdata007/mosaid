-- Only explicit identity semantics impose a type. The broader RH privacy wall also covers ordinary documents.
CREATE FUNCTION app._is_drive_identity_type(p_type text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(lower(p_type) IN ('cin', 'cni', 'carte_sejour', 'passeport'), false)
  $$;
ALTER FUNCTION app._is_drive_identity_type(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._is_drive_identity_type(text) FROM PUBLIC;

-- Preserve retained worker-identity references without casting old JSON into UUIDs.
CREATE INDEX text_checks_worker_identity_drive_idx ON public.text_checks (company_id, (snapshot->>'id_document_id'))
  WHERE subject_type = 'worker_identity' AND snapshot->>'id_document_id' IS NOT NULL;

CREATE FUNCTION app._drive_identity_reference(p_company uuid, p_document uuid, p_history boolean) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.employees e WHERE e.company_id = p_company AND e.id_document_id = p_document)
        OR EXISTS (SELECT 1 FROM public.worker_proposals w WHERE w.company_id = p_company AND w.id_document_id = p_document)
        OR (p_history AND EXISTS (
          SELECT 1 FROM public.text_checks t WHERE t.company_id = p_company AND t.subject_type = 'worker_identity'
            AND t.snapshot->>'id_document_id' = p_document::text))
  $$;
ALTER FUNCTION app._drive_identity_reference(uuid, uuid, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._drive_identity_reference(uuid, uuid, boolean) FROM PUBLIC;

-- A dedicated identity folder follows the path used by app._id_documents_folder, including its descendants.
CREATE FUNCTION app._in_drive_identity_folder(p_company uuid, p_folder uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH RECURSIVE parents AS (
      SELECT f.id, f.parent_id, f.name FROM public.drive_folders f
       WHERE f.company_id = p_company AND f.id = p_folder
      UNION
      SELECT f.id, f.parent_id, f.name
        FROM parents p JOIN public.drive_folders f ON f.company_id = p_company AND f.id = p.parent_id
    )
    SELECT EXISTS (
      SELECT 1 FROM parents p JOIN public.drive_folders r ON r.company_id = p_company AND r.id = p.parent_id
       WHERE r.system_key = 'rh' AND lower(p.name) = lower('Pièces d''identité'))
  $$;
ALTER FUNCTION app._in_drive_identity_folder(uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._in_drive_identity_folder(uuid, uuid) FROM PUBLIC;

-- Folder metadata for human upload forms, even when a folder rule hides its ancestors.
CREATE FUNCTION app.drive_identity_type_required(p_folder uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF app._payroll_ai_channel() OR app.drive_level(p_folder) <> 'write' THEN
      RETURN false;
    END IF;
    RETURN app._in_drive_identity_folder(app.current_company_id(), p_folder);
  END
  $$;
ALTER FUNCTION app.drive_identity_type_required(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_identity_type_required(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_identity_type_required(uuid) TO app_user;

CREATE FUNCTION app.tg_drive_identity_type() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'UPDATE' AND NEW.folder_id IS NOT DISTINCT FROM OLD.folder_id
                        AND NEW.doc_type IS NOT DISTINCT FROM OLD.doc_type THEN
      RETURN NEW;
    END IF;
    IF NOT app._is_drive_identity_type(NEW.doc_type)
       AND (app._in_drive_identity_folder(NEW.company_id, NEW.folder_id)
            OR (TG_OP = 'UPDATE' AND NEW.doc_type IS DISTINCT FROM OLD.doc_type
                 AND app._drive_identity_reference(NEW.company_id, NEW.id, false))) THEN
      RAISE EXCEPTION 'identity_document_type_required';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_drive_identity_type() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_drive_identity_type() FROM PUBLIC;
CREATE TRIGGER drive_identity_type BEFORE INSERT OR UPDATE OF folder_id, doc_type ON public.drive_documents
  FOR EACH ROW EXECUTE FUNCTION app.tg_drive_identity_type();

-- Restated from 1137_ai_cin_drive_wall.sql:60; only explicit identity references are added.
CREATE OR REPLACE FUNCTION app.drive_can_read(p_document uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
  BEGIN
    SELECT * INTO d FROM public.drive_documents x WHERE x.company_id = app.current_company_id() AND x.id = p_document;
    IF NOT FOUND OR d.purged_at IS NOT NULL THEN
      RETURN false;
    END IF;
    IF app._payroll_ai_channel() AND app._drive_identity_reference(d.company_id, d.id, true) THEN
      RETURN false;
    END IF;
    RETURN app.drive_doc_visible(d.folder_id, d.linked_type, d.linked_id, d.doc_type);
  END
  $$;
ALTER FUNCTION app.drive_can_read(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_can_read(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_can_read(uuid) TO app_user;

-- Restated from 1137_ai_cin_drive_wall.sql:55; only row-specific AI visibility is new.
DROP POLICY drive_documents_select ON public.drive_documents;
CREATE POLICY drive_documents_select ON public.drive_documents FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND purged_at IS NULL
         AND CASE WHEN (SELECT app._payroll_ai_channel()) THEN app.drive_can_read(id)
                  ELSE app.drive_doc_visible(folder_id, linked_type, linked_id, doc_type) END);

-- Restated from 1137_ai_cin_drive_wall.sql:80; only the document-specific visibility check changes.
CREATE OR REPLACE FUNCTION app.drive_open_file(p_file uuid)
  RETURNS TABLE (key_id uuid, wrapped_key text, document_id uuid, version_no integer, name text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    f public.files%ROWTYPE;
    v_doc uuid;
    v_ver integer;
    v_name text;
  BEGIN
    PERFORM app.require_member();
    c := app.current_company_id();
    SELECT * INTO f FROM public.files x WHERE x.company_id = c AND x.id = p_file AND x.kind = 'drive';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT v.document_id, v.version_no, d.name INTO v_doc, v_ver, v_name
      FROM public.drive_document_versions v
      JOIN public.drive_documents d ON d.company_id = v.company_id AND d.id = v.document_id
     WHERE v.company_id = c AND v.file_id = p_file AND app.drive_can_read(d.id)
     ORDER BY v.created_at DESC, v.version_no DESC
     LIMIT 1;
    IF v_doc IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.drive_events (company_id, user_id, action, document_id, version_no)
    VALUES (c, app.current_user_id(), 'download', v_doc, v_ver);
    RETURN QUERY SELECT k.id, k.wrapped_key, v_doc, v_ver, v_name
                   FROM public.company_file_keys k WHERE k.company_id = c AND k.id = f.key_id;
  END
  $$;
ALTER FUNCTION app.drive_open_file(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_open_file(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_open_file(uuid) TO app_user;

-- Restated from 0401_face_files_encrypted.sql:121; only the AI-channel refusal is new.
CREATE OR REPLACE FUNCTION app.worker_check_photo(p_check uuid, p_which text)
  RETURNS TABLE (file_id uuid, company_id uuid, mime text, bytes integer, enc text, key_id uuid, wrapped_key text, name text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    t public.text_checks%ROWTYPE;
    d public.drive_documents%ROWTYPE;
    v_doc uuid;
    v_ver integer;
    v_file uuid;
    v_face text;
    f public.files%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('text.check');
    IF p_which IS NULL OR p_which NOT IN ('id', 'face') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF app._payroll_ai_channel() THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO t FROM public.text_checks x
     WHERE x.company_id = c AND x.id = p_check AND x.subject_type = 'worker_identity' AND x.status = 'waiting';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_which = 'face' THEN
      SELECT e.face_photo_path INTO v_face FROM public.employees e WHERE e.company_id = c AND e.id = t.subject_id;
      IF v_face IS NULL OR v_face !~* '^file:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      SELECT * INTO f FROM public.files x WHERE x.company_id = c AND x.id = substr(v_face, 6)::uuid AND x.kind <> 'drive';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      RETURN QUERY SELECT x.id, c, x.mime, x.bytes, x.enc, k.id, k.wrapped_key, 'visage'::text
                     FROM public.files x
                     LEFT JOIN public.company_file_keys k ON k.company_id = c AND k.id = x.key_id
                    WHERE x.company_id = c AND x.id = f.id;
      RETURN;
    END IF;
    BEGIN
      v_doc := (t.snapshot ->> 'id_document_id')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      v_doc := NULL;
    END;
    SELECT * INTO d FROM public.drive_documents x WHERE x.company_id = c AND x.id = v_doc;
    IF NOT FOUND OR d.purged_at IS NOT NULL OR NOT app._in_rh_tree(d.folder_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT v.version_no, v.file_id INTO v_ver, v_file FROM public.drive_document_versions v
     WHERE v.company_id = c AND v.document_id = d.id AND v.version_no = d.current_version;
    SELECT * INTO f FROM public.files x WHERE x.company_id = c AND x.id = v_file AND x.kind = 'drive';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.drive_events (company_id, user_id, action, document_id, folder_id, version_no, detail)
    VALUES (c, app.current_user_id(), 'download', d.id, d.folder_id, v_ver, jsonb_build_object('via', 'check', 'check_id', t.id));
    RETURN QUERY SELECT f.id, c, f.mime, f.bytes, f.enc, k.id, k.wrapped_key, d.name
                   FROM public.company_file_keys k WHERE k.company_id = c AND k.id = f.key_id;
  END
  $$;
ALTER FUNCTION app.worker_check_photo(uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.worker_check_photo(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_check_photo(uuid, text) TO app_user;

-- Restated from 0080_site_attendance.sql:224; only identity type validation for new attachments is new.
-- Includes the 0198_photo_placeholder.sql:140 patch and the 0565_small_dead_ends.sql:33 rename/grants.
CREATE OR REPLACE FUNCTION app._save_employee_details(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_user uuid;
    v_rate bigint;
    v_doc uuid;
    v_folder uuid;
    v_doc_type text;
    v_kind text;
    v_basis text;
    v_before jsonb;
    v_after jsonb;
    e public.employees%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('employees.edit');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p, ARRAY['id', 'display_name', 'face_photo_path', 'user_id', 'active',
                                    'worker_kind', 'trade', 'pay_basis', 'day_rate_centimes', 'id_number', 'cnss_number',
                                    'hired_on', 'left_on', 'id_document_id']);
    IF p ? 'day_rate_centimes' THEN
      PERFORM app.require_permission('wages.edit');
      v_rate := app._j_bigint(p, 'day_rate_centimes');
      IF v_rate IS NOT NULL AND (v_rate < 0 OR v_rate > 10000000) THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
    END IF;
    v_id := app._j_uuid(p, 'id');
    v_user := app._j_uuid(p, 'user_id');
    IF v_user IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.company_id = v_company AND m.user_id = v_user) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p ? 'active' AND app._j_bool(p, 'active') IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_kind := app._j_text(p, 'worker_kind');
    v_basis := app._j_text(p, 'pay_basis');
    IF (p ? 'worker_kind' AND coalesce(v_kind, '') NOT IN ('permanent', 'journalier', 'tacheron'))
       OR (v_basis IS NOT NULL AND v_basis NOT IN ('mois', 'jour', 'heure', 'tache'))
       OR length(coalesce(app._j_text(p, 'trade'), '')) > 60 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_doc := app._j_uuid(p, 'id_document_id');
    IF v_doc IS NOT NULL THEN
      SELECT d.folder_id, d.doc_type INTO v_folder, v_doc_type FROM public.drive_documents d
       WHERE d.company_id = v_company AND d.id = v_doc AND d.trashed_at IS NULL
       FOR UPDATE;
      IF v_folder IS NULL OR NOT app._in_rh_tree(v_folder) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF NOT app._is_drive_identity_type(v_doc_type)
         AND NOT EXISTS (SELECT 1 FROM public.employees existing_employee
                          WHERE existing_employee.company_id = v_company AND existing_employee.id = v_id
                            AND existing_employee.id_document_id = v_doc) THEN
        RAISE EXCEPTION 'identity_document_type_required';
      END IF;
    END IF;
    BEGIN
      IF v_id IS NULL THEN
        INSERT INTO public.employees (company_id, display_name, face_photo_path, user_id, active,
                                      worker_kind, trade, pay_basis, day_rate_centimes, id_number, cnss_number, cnss_state,
                                      hired_on, left_on, id_document_id)
          VALUES (v_company, app._j_required_text(p, 'display_name', 80), app._employee_face_ref(p, true), v_user,
                  coalesce(app._j_bool(p, 'active'), true),
                  coalesce(v_kind, 'permanent'), coalesce(app._j_text(p, 'trade'), ''), v_basis, v_rate,
                  app._id_ref(app._j_text(p, 'id_number')), app._id_ref(app._j_text(p, 'cnss_number')),
                  CASE WHEN app._id_ref(app._j_text(p, 'cnss_number')) IS NULL THEN 'a_immatriculer' ELSE 'immatricule' END,
                  app._j_date(p, 'hired_on'), app._j_date(p, 'left_on'), v_doc)
          RETURNING * INTO e;
        v_id := e.id;
        v_before := NULL;
      ELSE
        SELECT * INTO e FROM public.employees x WHERE x.company_id = v_company AND x.id = v_id FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        v_before := jsonb_build_array(e.display_name, e.id_number, e.cnss_number, e.id_document_id);
        UPDATE public.employees x SET
          display_name      = CASE WHEN p ? 'display_name' THEN app._j_required_text(p, 'display_name', 80) ELSE x.display_name END,
          face_photo_path   = CASE WHEN p ? 'face_photo_path' THEN app._employee_face_ref(p, false) ELSE x.face_photo_path END,
          user_id           = CASE WHEN p ? 'user_id' THEN v_user ELSE x.user_id END,
          active            = CASE WHEN p ? 'active' THEN app._j_bool(p, 'active') ELSE x.active END,
          worker_kind       = CASE WHEN p ? 'worker_kind' THEN v_kind ELSE x.worker_kind END,
          trade             = CASE WHEN p ? 'trade' THEN coalesce(app._j_text(p, 'trade'), '') ELSE x.trade END,
          pay_basis         = CASE WHEN p ? 'pay_basis' THEN v_basis ELSE x.pay_basis END,
          day_rate_centimes = CASE WHEN p ? 'day_rate_centimes' THEN v_rate ELSE x.day_rate_centimes END,
          id_number         = CASE WHEN p ? 'id_number' THEN app._id_ref(app._j_text(p, 'id_number')) ELSE x.id_number END,
          cnss_number       = CASE WHEN p ? 'cnss_number' THEN app._id_ref(app._j_text(p, 'cnss_number')) ELSE x.cnss_number END,
          cnss_state        = CASE WHEN (CASE WHEN p ? 'cnss_number' THEN app._id_ref(app._j_text(p, 'cnss_number')) ELSE x.cnss_number END) IS NULL
                                   THEN 'a_immatriculer' ELSE 'immatricule' END,
          hired_on          = CASE WHEN p ? 'hired_on' THEN app._j_date(p, 'hired_on') ELSE x.hired_on END,
          left_on           = CASE WHEN p ? 'left_on' THEN app._j_date(p, 'left_on') ELSE x.left_on END,
          id_document_id    = CASE WHEN p ? 'id_document_id' THEN v_doc ELSE x.id_document_id END
         WHERE x.company_id = v_company AND x.id = v_id
        RETURNING * INTO e;
      END IF;
    EXCEPTION
      WHEN unique_violation THEN RAISE EXCEPTION 'duplicate_id_number';
      WHEN check_violation THEN RAISE EXCEPTION 'invalid_event';
    END;
    v_after := jsonb_build_array(e.display_name, e.id_number, e.cnss_number, e.id_document_id);
    IF (e.id_number IS NOT NULL OR e.cnss_number IS NOT NULL) AND v_after IS DISTINCT FROM v_before THEN
      PERFORM app._open_worker_identity_check(v_id);
    END IF;
    RETURN v_id;
  END
  $$;
ALTER FUNCTION app._save_employee_details(jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._save_employee_details(jsonb) FROM PUBLIC, app_user;

-- Restated from 0064_drive.sql:974; only type validation for newly uploaded identity versions is added.
CREATE OR REPLACE FUNCTION app.drive_new_version_once(p_event uuid, p_document uuid, p_file uuid, p_note text) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    d public.drive_documents%ROWTYPE;
    f public.files%ROWTYPE;
    v_no integer;
    v_note text := btrim(coalesce(p_note, ''));
  BEGIN
    PERFORM app.require_permission('drive.upload');
    h := md5(jsonb_build_array(p_document, p_file, p_note)::text);
    v := app._event_begin(p_event, 'drive_version', h);
    IF v IS NOT NULL THEN
      RETURN (SELECT x.version_no FROM public.drive_document_versions x WHERE x.document_id = p_document AND x.file_id = p_file
               ORDER BY x.version_no LIMIT 1);
    END IF;
    IF length(v_note) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    d := app._drive_doc_for_write(p_document);
    IF NOT app._is_drive_identity_type(d.doc_type)
       AND (app._in_drive_identity_folder(d.company_id, d.folder_id)
            OR app._drive_identity_reference(d.company_id, d.id, true)) THEN
      RAISE EXCEPTION 'identity_document_type_required';
    END IF;
    f := app._drive_fresh_file(p_file);
    v_no := d.current_version + 1;
    INSERT INTO public.drive_document_versions (company_id, document_id, version_no, file_id, bytes, sha256, note, created_by)
    VALUES (d.company_id, d.id, v_no, f.id, f.bytes, f.sha256, v_note, app.current_user_id());
    UPDATE public.drive_documents SET current_version = v_no, updated_at = now() WHERE id = d.id;
    PERFORM app._drive_log('new_version', d.id, d.folder_id, v_no, NULL);
    PERFORM app._event_end(p_event, 'drive_version', h, d.id);
    RETURN v_no;
  END
  $$;
ALTER FUNCTION app.drive_new_version_once(uuid, uuid, uuid, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_new_version_once(uuid, uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_new_version_once(uuid, uuid, uuid, text) TO app_user;
