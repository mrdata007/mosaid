-- 0198: "photo à prendre" — the neutral silhouette of an employee without a face photo (Excel imports,
-- plan docs/superpowers/plans/2026-11-19-excel-imports.md §3 T5, Ali's answer to §10 Q2, 2026-11-19).
-- REVIEW STOP: personal data (faces), login (face tiles).
--
-- The database refuses an employee without a face (app.save_employee, 0080: 'file:<uuid>' required on
-- create) and an Excel file carries none. Ali: imported employees get ONE neutral grey silhouette, a real
-- image file, shown as "photo à prendre" until someone takes the picture. Nothing in the face rules
-- changes: the silhouette is a files row of kind 'face' (0106) like any face.
--
-- 1. public.face_placeholders: the company's silhouette file (one row per company, made on first use).
--    The bytes are the API's (api/src/files/silhouette.ts: a 96 x 96 grey PNG drawn in code), stored
--    like every face under <FILES_DIR>/<company_id>/<file_id>; the API writes them there the first
--    time the file is served (GET /v1/files/:id, matched by its sha256). Size and sha256 below = that
--    PNG (api/test/photo-placeholder.test.ts keeps them equal).
-- 2. "Use the silhouette": workers.save / employees.save (app.save_employee) on CREATE with
--    face_photo_path = 'placeholder:face' (contract PHOTO_PLACEHOLDER_FACE) -> the company's silhouette
--    file (made then if missing). No bytes from the client. On an UPDATE, 'placeholder:face' or the
--    silhouette's own 'file:<id>' -> invalid_event (a real photo is never put back to the silhouette).
--    app.save_employee is rewritten IN PLACE (rule of 0080: its own current body, the two face
--    references replaced, counts checked). Everything else in it is unchanged (employees.edit first).
-- 3. "Photo à prendre" = employees.face_photo_path names the company's silhouette. Derived, never
--    stored: saving a real face through the normal form (workers.save facePhotoPath file:<new>) clears
--    it at once.
-- 4. Never a login face, never a picked face:
--      auth._face_file_of (0155) skips the silhouette: a person whose only face is the silhouette has
--      no tile on the shared device, cannot begin / finish a face login, auth.face_on_device is false;
--      app.set_member_face (0106) refuses it for a person (invalid_event);
--      app._worker_face_ref (0113) refuses it for a site proposal (invalid_event).
-- 5. Reads:
--      app.workers_list()             0106 body + photoMissing (employees.view, as the list).
--      app.employees_missing_photo()  employees.edit (who may add the photo: Ali). ACTIVE employees on
--                                     the silhouette of the caller's company: { count, rows[id,
--                                     displayName, workerKind, trade] }, 500 rows at most (count = all).
-- Nothing here touches the construction pack (Employés is a general app).

-- ---------------------------------------------------------------------------------------------
-- 1. The company's silhouette
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.face_placeholders (
  company_id uuid PRIMARY KEY REFERENCES public.companies (id),
  file_id    uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, file_id),
  FOREIGN KEY (company_id, file_id) REFERENCES public.files (company_id, id)
);
ALTER TABLE public.face_placeholders OWNER TO app_owner;
ALTER TABLE public.face_placeholders ENABLE ROW LEVEL SECURITY;
CREATE POLICY face_placeholders_select ON public.face_placeholders FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
GRANT SELECT ON public.face_placeholders TO app_user;

-- The PNG of api/src/files/silhouette.ts (size, sha256).
CREATE FUNCTION app._face_placeholder_png(OUT bytes integer, OUT sha256 text)
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT 253, '73e8e245bf1279d8b6a3e42e7289a1ef8265876df568a53d5942180d2abaf003'
  $$;

-- True when the file is a company's silhouette.
CREATE FUNCTION app._is_face_placeholder(p_company uuid, p_file uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.face_placeholders ph WHERE ph.company_id = p_company AND ph.file_id = p_file)
  $$;

-- The caller's company's silhouette file id; made on first use (serialised per company). Internal:
-- only app.save_employee calls it, after its employees.edit check.
CREATE FUNCTION app._face_placeholder_file() RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_file uuid;
    png record;
  BEGIN
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    SELECT ph.file_id INTO v_file FROM public.face_placeholders ph WHERE ph.company_id = v_company;
    IF v_file IS NOT NULL THEN
      RETURN v_file;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('face_placeholder:' || v_company::text));
    SELECT ph.file_id INTO v_file FROM public.face_placeholders ph WHERE ph.company_id = v_company;
    IF v_file IS NOT NULL THEN
      RETURN v_file;
    END IF;
    SELECT * INTO png FROM app._face_placeholder_png();
    v_file := gen_random_uuid();
    INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by)
      VALUES (v_file, v_company, 'face', 'image/png', png.bytes, png.sha256, app.current_user_id());
    INSERT INTO public.face_placeholders (company_id, file_id) VALUES (v_company, v_file);
    RETURN v_file;
  END
  $$;

-- The face of app.save_employee: 'placeholder:face' -> the silhouette (create only); the silhouette's
-- own file on an update -> invalid_event; anything else -> app._j_photo as before (required).
CREATE FUNCTION app._employee_face_ref(p jsonb, p_create boolean) RETURNS text
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v text := btrim(coalesce(app._j_text(p, 'face_photo_path'), ''));
    r text;
  BEGIN
    IF v = 'placeholder:face' THEN
      IF NOT p_create THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      RETURN 'file:' || app._face_placeholder_file()::text;
    END IF;
    r := app._j_photo(p, 'face_photo_path', true);
    IF NOT p_create AND app._is_face_placeholder(app.current_company_id(), substr(r, 6)::uuid) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN r;
  END
  $$;

ALTER FUNCTION app._face_placeholder_png() OWNER TO app_owner;
ALTER FUNCTION app._is_face_placeholder(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._face_placeholder_file() OWNER TO app_owner;
ALTER FUNCTION app._employee_face_ref(jsonb, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._face_placeholder_png() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._is_face_placeholder(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._face_placeholder_file() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._employee_face_ref(jsonb, boolean) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 2. app.save_employee: the two face references (rewrite in place, rule of 0080)
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  fn regprocedure := to_regprocedure('app.save_employee(jsonb)');
  def text;
  n integer;
  pat constant text := 'app\._j_photo\(p, ''face_photo_path'', true\)';
BEGIN
  IF fn IS NULL THEN
    RAISE EXCEPTION '0198: save_employee(jsonb) not found';
  END IF;
  def := pg_get_functiondef(fn);
  SELECT count(*) INTO n FROM regexp_matches(def, pat, 'g');
  IF n <> 2 THEN
    RAISE EXCEPTION '0198: save_employee has % face references, expected exactly 2', n;
  END IF;
  -- The first is the INSERT (new employee), the second the UPDATE.
  IF strpos(def, 'INSERT INTO public.employees') > strpos(def, 'UPDATE public.employees x SET') THEN
    RAISE EXCEPTION '0198: save_employee: INSERT expected before UPDATE';
  END IF;
  def := regexp_replace(def, pat, 'app._employee_face_ref(p, true)');
  def := regexp_replace(def, pat, 'app._employee_face_ref(p, false)');
  SELECT count(*) INTO n FROM regexp_matches(def, 'app\._employee_face_ref\(p, (true|false)\)', 'g');
  IF n <> 2 THEN
    RAISE EXCEPTION '0198: save_employee rewrite left % new face references, expected 2', n;
  END IF;
  EXECUTE def;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. Never a login face, never a picked face
-- ---------------------------------------------------------------------------------------------

-- 0155 body + the silhouette left out.
CREATE OR REPLACE FUNCTION auth._face_file_of(p_user uuid, p_company uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT f.id
      FROM (SELECT u.face_photo_path AS p, 1 AS rank FROM public.users u WHERE u.id = p_user
            UNION ALL
            SELECT e.face_photo_path, 2 FROM public.employees e
             WHERE e.company_id = p_company AND e.user_id = p_user AND e.active) c
      JOIN public.files f ON f.company_id = p_company AND f.kind = 'face'
                         AND c.p ~ '^file:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                         AND f.id = substr(c.p, 6)::uuid
     WHERE NOT EXISTS (SELECT 1 FROM public.face_placeholders ph WHERE ph.company_id = p_company AND ph.file_id = f.id)
     ORDER BY c.rank
     LIMIT 1
  $$;

-- 0106 body + the silhouette refused.
CREATE OR REPLACE FUNCTION app.set_member_face(p_user_id uuid, p_face_photo_path text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
    v_path text := btrim(p_face_photo_path);
  BEGIN
    IF v_path IS NULL OR v_path !~* '^file:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_path := lower(v_path);
    PERFORM app._guard_person(v_company, p_user_id);
    PERFORM app._refuse_other_company(v_company, p_user_id);
    IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user_id AND u.is_shop_account) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.files f
                    WHERE f.company_id = v_company AND f.id = substr(v_path, 6)::uuid AND f.kind = 'face')
       OR app._is_face_placeholder(v_company, substr(v_path, 6)::uuid) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.users u SET face_photo_path = v_path WHERE u.id = p_user_id AND u.face_photo_path IS DISTINCT FROM v_path;
    IF FOUND THEN
      PERFORM auth._event_by(v_company, p_user_id, NULL, 'face_changed', NULL);
    END IF;
  END
  $$;

-- 0113 body + the silhouette refused.
CREATE OR REPLACE FUNCTION app._worker_face_ref(p_value text) RETURNS text
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v text := app._photo_ref(p_value, true);
    f public.files%ROWTYPE;
  BEGIN
    SELECT * INTO f FROM public.files x WHERE x.company_id = app.current_company_id() AND x.id = substr(v, 6)::uuid;
    IF FOUND AND (NOT (f.kind IN ('catalog', 'material') OR (f.kind = 'face' AND f.created_by = app.current_user_id()))
                  OR app._is_face_placeholder(f.company_id, f.id)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN v;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Reads
-- ---------------------------------------------------------------------------------------------

-- 0106's body + photoMissing.
CREATE OR REPLACE FUNCTION app.workers_list() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_wages boolean;
    v_placeholder text;
  BEGIN
    PERFORM app.require_permission('employees.view');
    v_wages := app.has_permission('wages.view');
    SELECT 'file:' || ph.file_id::text INTO v_placeholder FROM public.face_placeholders ph WHERE ph.company_id = app.current_company_id();
    RETURN coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', e.id, 'displayName', e.display_name, 'facePhotoPath', e.face_photo_path, 'active', e.active,
               'workerKind', e.worker_kind, 'trade', e.trade, 'idNumber', e.id_number, 'cnssNumber', e.cnss_number,
               'cnssState', e.cnss_state, 'hiredOn', e.hired_on, 'leftOn', e.left_on, 'idDocumentId', e.id_document_id,
               'identityStatus', coalesce((SELECT t.status::text FROM public.text_checks t
                                            WHERE t.company_id = e.company_id AND t.subject_type = 'worker_identity' AND t.subject_id = e.id
                                            ORDER BY t.subject_rev DESC LIMIT 1), 'none'),
               'payBasis', CASE WHEN v_wages THEN e.pay_basis END,
               'dayRateCentimes', CASE WHEN v_wages THEN e.day_rate_centimes END,
               'siteId', CASE WHEN s.seen THEN s.project_id END,
               'siteName', CASE WHEN s.seen THEN s.name END,
               'siteLastDay', CASE WHEN s.seen THEN s.work_date END,
               'photoMissing', coalesce(e.face_photo_path = v_placeholder, false))
               ORDER BY e.active DESC, lower(e.display_name), e.id)
        FROM public.employees e
        LEFT JOIN LATERAL (
          SELECT d.project_id, p.name, d.work_date, app.can_see_site(d.project_id) AS seen
            FROM public.attendance_days d
            JOIN public.projects p ON p.company_id = d.company_id AND p.id = d.project_id
           WHERE d.company_id = e.company_id AND d.employee_id = e.id
             AND d.entry <> 'reversal' AND d.state <> 'absent'
             AND NOT EXISTS (SELECT 1 FROM public.attendance_days r
                              WHERE r.company_id = d.company_id AND r.reverses_day_id = d.id)
           ORDER BY d.work_date DESC, d.created_at DESC, d.id
           LIMIT 1) s ON true
       WHERE e.company_id = app.current_company_id()), '[]'::jsonb);
  END
  $$;

-- employees.edit. Active employees of the caller's company still on the silhouette.
CREATE FUNCTION app.employees_missing_photo() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_placeholder text;
  BEGIN
    PERFORM app.require_permission('employees.edit');
    v_company := app.current_company_id();
    SELECT 'file:' || ph.file_id::text INTO v_placeholder FROM public.face_placeholders ph WHERE ph.company_id = v_company;
    IF v_placeholder IS NULL THEN
      RETURN jsonb_build_object('count', 0, 'rows', '[]'::jsonb);
    END IF;
    RETURN jsonb_build_object(
      'count', (SELECT count(*) FROM public.employees e
                 WHERE e.company_id = v_company AND e.active AND e.face_photo_path = v_placeholder),
      'rows', coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', x.id, 'displayName', x.display_name, 'workerKind', x.worker_kind, 'trade', x.trade)
                         ORDER BY lower(x.display_name), x.id)
          FROM (SELECT e.id, e.display_name, e.worker_kind, e.trade FROM public.employees e
                 WHERE e.company_id = v_company AND e.active AND e.face_photo_path = v_placeholder
                 ORDER BY lower(e.display_name), e.id
                 LIMIT 500) x), '[]'::jsonb));
  END
  $$;
ALTER FUNCTION app.employees_missing_photo() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.employees_missing_photo() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.employees_missing_photo() TO app_user;
