-- 0401: Encrypt face photos (files kind 'face') at rest with the company's file key (X5-001).
-- REVIEW STOP: personal data (faces), file encryption at rest.
--
-- Previously files kind 'face' was constrained to enc = 'none' (0106 files_face_plain).
-- New face uploads now use AES-256-GCM ('aesgcm-v1') via company_file_keys, mirroring Drive (0064)
-- and Inbox (0115). Legacy unencrypted face rows and the company silhouette placeholder (0198,
-- enc = 'none') remain valid and readable.

-- ---------------------------------------------------------------------------------------------
-- 1. Allow enc = 'aesgcm-v1' on kind 'face' (preserving legacy / placeholder enc = 'none')
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.files DROP CONSTRAINT files_face_plain;
ALTER TABLE public.files ADD CONSTRAINT files_face_enc
  CHECK (kind <> 'face' OR (mime IN ('image/jpeg', 'image/png', 'image/webp') AND enc IN ('none', 'aesgcm-v1')));

-- ---------------------------------------------------------------------------------------------
-- 2. Face file key, registration, and open (mirroring inbox_upload_key / register_inbox_file / inbox_open_file)
-- ---------------------------------------------------------------------------------------------

-- The company's data key for a face upload (any active member; inserts the server's candidate when none).
CREATE FUNCTION app.face_upload_key(p_candidate_id uuid, p_candidate_wrapped text)
  RETURNS TABLE (key_id uuid, wrapped_key text, company_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid;
  BEGIN
    PERFORM app.require_member();
    c := app.current_company_id();
    IF p_candidate_id IS NULL OR p_candidate_wrapped IS NULL
       OR p_candidate_wrapped !~ '^[A-Za-z0-9_-]{1,32}:[A-Za-z0-9+/]{40,200}={0,2}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.company_file_keys (id, company_id, wrapped_key) VALUES (p_candidate_id, c, p_candidate_wrapped)
      ON CONFLICT (company_id) WHERE retired_at IS NULL DO NOTHING;
    RETURN QUERY SELECT k.id, k.wrapped_key, k.company_id FROM public.company_file_keys k WHERE k.company_id = c AND k.retired_at IS NULL;
  END
  $$;

-- One encrypted face photo. Same daily caps as non-drive files (register_file 0064), idempotent on retry.
CREATE FUNCTION app.register_face_file(p_id uuid, p_mime text, p_bytes integer, p_sha256 text, p_key_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    f public.files%ROWTYPE;
    v_n integer;
    v_total bigint;
    v_un integer;
    v_utotal bigint;
  BEGIN
    PERFORM app.require_member();
    v_company := app.current_company_id();
    IF p_id IS NULL OR p_mime IS NULL OR p_mime NOT IN ('image/jpeg', 'image/png', 'image/webp')
       OR p_bytes IS NULL OR p_bytes < 1 OR p_bytes > 5242880 OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$'
       OR p_key_id IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.company_file_keys k WHERE k.company_id = v_company AND k.id = p_key_id AND k.retired_at IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO f FROM public.files x WHERE x.id = p_id;
    IF NOT FOUND THEN
      PERFORM pg_advisory_xact_lock(hashtext('files_quota'), hashtext(v_company::text));
      SELECT count(*)::integer, coalesce(sum(x.bytes), 0)::bigint INTO v_n, v_total
        FROM public.files x
       WHERE x.company_id = v_company AND x.created_at > now() - interval '24 hours' AND x.kind <> 'drive';
      IF v_n >= 500 OR v_total + p_bytes > 1073741824 THEN
        RAISE EXCEPTION 'quota_exceeded';
      END IF;
      SELECT count(*)::integer, coalesce(sum(x.bytes), 0)::bigint INTO v_un, v_utotal
        FROM public.files x
       WHERE x.company_id = v_company AND x.created_by = app.current_user_id()
         AND x.created_at > now() - interval '24 hours' AND x.kind <> 'drive';
      IF v_un >= 100 OR v_utotal + p_bytes > 209715200 THEN
        RAISE EXCEPTION 'quota_exceeded';
      END IF;
      INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by, enc, key_id)
        VALUES (p_id, v_company, 'face', p_mime, p_bytes, p_sha256, app.current_user_id(), 'aesgcm-v1', p_key_id)
        ON CONFLICT (id) DO NOTHING;
      IF FOUND THEN
        RETURN p_id;
      END IF;
      SELECT * INTO f FROM public.files x WHERE x.id = p_id;
    END IF;
    IF f.company_id <> v_company OR f.created_by <> app.current_user_id() OR f.kind <> 'face'
       OR f.mime <> p_mime OR f.bytes <> p_bytes OR f.sha256 <> p_sha256
       OR f.enc <> 'aesgcm-v1' OR f.key_id IS DISTINCT FROM p_key_id THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN p_id;
  END
  $$;

-- The wrapped key of an encrypted face file the caller may see (app._face_file_visible), else not_found.
CREATE FUNCTION app.face_open_file(p_file uuid) RETURNS TABLE (key_id uuid, wrapped_key text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    f public.files%ROWTYPE;
  BEGIN
    PERFORM app.require_member();
    c := app.current_company_id();
    SELECT * INTO f FROM public.files x
     WHERE x.company_id = c AND x.id = p_file AND x.kind = 'face' AND x.enc = 'aesgcm-v1';
    IF NOT FOUND OR NOT app._face_file_visible(p_file) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY SELECT k.id, k.wrapped_key FROM public.company_file_keys k WHERE k.company_id = c AND k.id = f.key_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. app.worker_check_photo: return key_id & wrapped_key when the face photo is encrypted
-- ---------------------------------------------------------------------------------------------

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

-- ---------------------------------------------------------------------------------------------
-- 4. Ownership and permissions
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.face_upload_key(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.register_face_file(uuid, text, integer, text, uuid) OWNER TO app_owner;
ALTER FUNCTION app.face_open_file(uuid) OWNER TO app_owner;
ALTER FUNCTION app.worker_check_photo(uuid, text) OWNER TO app_owner;

REVOKE ALL ON FUNCTION app.face_upload_key(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.register_face_file(uuid, text, integer, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.face_open_file(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.worker_check_photo(uuid, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.face_upload_key(uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.register_face_file(uuid, text, integer, text, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.face_open_file(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.worker_check_photo(uuid, text) TO app_user;
