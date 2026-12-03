-- 1137 (Issue #268, hardening of #183 / 1135): a Drive document whose type is an identity paper ('cin', 'cni',
-- 'carte_sejour', 'passeport', any case; lead decision) never reaches an AI channel, wherever it is filed: not only in the RH tree (app.drive_level, 0950) or when linked
-- to an RH record (1135). A CIN filed in Ventes with no link, or linked to a project, was visible to an Owner talking
-- to Mosaid (voice / text chat) or through a connector.
--
-- app.drive_doc_visible(folder, linked type, linked id) does not receive the document type, so this file adds the
-- 4-argument form app.drive_doc_visible(folder, linked type, linked id, doc type): the 1135 body (restated from
-- db/migrations/1135_ai_rh_drive_wall.sql, its highest definition; helpers app.drive_level 0950,
-- app._chatter_visible 0046, app._payroll_ai_channel 0950 unchanged since) plus the identity-paper rule (best effort: doc_type is a free-text code). The 3-argument form
-- is left as 1135 installed it for its other callers (_drive_doc_for_write / _drive_doc_for_manage write gates and
-- app.project_journal: no model-facing op reaches them; api/test/ai-rh-drive-scan.test.ts fails if one ever does).
-- Switched to the 4-argument form:
--   - drive_documents_select (restated from 0101, its highest definition): every read under row security, so the
--     documents tools, projects.get / tenders.get counts and drive_document_versions_select (an EXISTS on
--     drive_documents under row security);
--   - app.drive_can_read (restated from 0101, its highest definition; SECURITY DEFINER, reached by the chatter
--     guard of model-facing ops);
--   - app.drive_open_file (restated from 0064, its only definition; SECURITY DEFINER, file download).
-- Owner / grants restated as 0064 (OWNER app_owner, no PUBLIC, app_user may execute).

CREATE FUNCTION app.drive_doc_visible(p_folder uuid, p_linked_type app.chatter_record_type, p_linked_id uuid, p_doc_type text)
  RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF app.drive_level(p_folder) NOT IN ('read', 'write') THEN
      RETURN false;
    END IF;
    -- 1137 (#268): an identity paper (CIN, CNI, residence card, passport) never reaches an AI channel, in any folder,
    -- linked or not. Best effort: doc_type is a free-text code, a paper saved under another type is not caught here.
    IF lower(p_doc_type) IN ('cin', 'cni', 'carte_sejour', 'passeport') AND app._payroll_ai_channel() THEN
      RETURN false;
    END IF;
    IF p_linked_type IS NULL THEN
      RETURN true;
    END IF;
    -- 1135 (#183): a document linked to an RH record never reaches an AI channel, in any folder.
    IF p_linked_type IN ('employee', 'attendance_sheet') AND app._payroll_ai_channel() THEN
      RETURN false;
    END IF;
    -- A document is never linked to a document (link refuses it): no recursion through chatter_require.
    IF p_linked_type = 'drive_document' THEN
      RETURN false;
    END IF;
    RETURN app._chatter_visible(p_linked_type, p_linked_id);
  END
  $$;

ALTER FUNCTION app.drive_doc_visible(uuid, app.chatter_record_type, uuid, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_doc_visible(uuid, app.chatter_record_type, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_doc_visible(uuid, app.chatter_record_type, uuid, text) TO app_user;

DROP POLICY drive_documents_select ON public.drive_documents;
CREATE POLICY drive_documents_select ON public.drive_documents FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND purged_at IS NULL
         AND app.drive_doc_visible(folder_id, linked_type, linked_id, doc_type));

-- 0101 body (0064 + the tombstone rule), the document type passed on.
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
    RETURN app.drive_doc_visible(d.folder_id, d.linked_type, d.linked_id, d.doc_type);
  END
  $$;

ALTER FUNCTION app.drive_can_read(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_can_read(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_can_read(uuid) TO app_user;

-- 0064 body, the document type passed on.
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
     WHERE v.company_id = c AND v.file_id = p_file AND app.drive_doc_visible(d.folder_id, d.linked_type, d.linked_id, d.doc_type)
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
