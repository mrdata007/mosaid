-- 0080: pointage (site roll call), slice C2a of docs/superpowers/plans/2026-11-18-plan-construction.md §4.
-- REVIEW STOP: personal data (faces, ID card photos, CIN, CNSS numbers), wages (day rate, gross),
-- writes from a site phone.
--
-- Ali's decisions (2026-11-18): roll call by the site chief (face + PIN on a site phone); the chief
-- may add a day labourer on the spot (face photo + ID card photo), the office validates; Mosaid
-- COUNTS DAYS and computes no contribution, no IR, files nothing (decision C-7). No timesheet line,
-- no cost figure changes here (that is C8, 0086). No face recognition.
--
-- 1. Permissions (owners hold every code; existing companies: owners only until the CEO ticks them,
--    rule of 0012; templates of NEW companies below):
--      attendance.draft    fill the roll call, sign it (with the PIN, never from a shop account),
--                          propose a new worker. Shop-safe: a site phone (draft-only role, member
--                          of the site) may hold it; it then drafts, never signs and never
--                          proposes a worker (a shop account -> forbidden_role: an ID card photo
--                          is taken by a named person, the chief's own face + PIN login).
--      attendance.approve  validate / reject signed sheets, correct a validated day, accept /
--                          refuse proposed workers, month list, "sans n° CNSS", CSV export.
--                          Requires employees.view (names, CIN, CNSS) and sites.view_all (every
--                          site's sheets).
--    Templates: admin both; chef_chantier attendance.draft. Checker: nothing new (text.check
--    already decides the new Checker subject 'worker_identity'; no day rate, no wages.view).
-- 2. employees gains worker_kind ('permanent' | 'journalier' | 'tacheron'), trade, pay_basis
--    ('mois' | 'jour' | 'heure' | 'tache'), day_rate_centimes (NOT granted to app_user: read through
--    the view employee_day_rates, wages.view; written only by app.save_employee with wages.edit),
--    id_number (CIN, unique per company -> duplicate_id_number), cnss_number, cnss_state (derived:
--    'immatricule' <=> a number), hired_on, left_on, id_document_id (a Drive document of the RH tree),
--    identity_rev (Checker revision). app_user gets SELECT on the new columns except the day rate
--    (rows still need employees.view, 0013) and no INSERT / UPDATE on any of them.
--    app.save_employee is restated ONCE, adding keys only (old keys behave exactly as in 0041):
--    worker_kind, trade, pay_basis, id_number, cnss_number, hired_on, left_on, id_document_id
--    (employees.edit, as before) and day_rate_centimes (wages.edit too, else forbidden_role and
--    nothing is saved). When the employee carries a CIN or a CNSS number and a new row or a change of
--    display_name / id_number / cnss_number / id_document_id happens, identity_rev + 1 and a Checker
--    text check 'worker_identity' opens with that snapshot (name, CIN, CNSS, ID document).
-- 3. ID card photos: Drive files (kind 'drive', always encrypted, 0064), never kind 'document'. The
--    site chief has no drive.upload: app.drive_upload_key and app.register_file (the 7-argument form)
--    are rewritten IN PLACE (their own body, one call replaced, count checked) so that
--    attendance.draft may store an encrypted drive file too. Such a file is unreadable by anyone until
--    a document version points to it (0064 rule). app.propose_worker_once files it as a document in
--    RH / "Pièces d'identité" (made on first use), doc_type 'cin', LOCKED (no rename / version /
--    move by Drive users), owner = the proposer, who cannot read it back (no drive.view; the RH tree
--    is closed without employees.view, verdict D1 F2). Readable by: owner, and drive.view holders with
--    employees.view under the RH folder rules (templates: admin, rh, finance, checker). A refused
--    proposal sends its ID document to the bin at once (bytes purge = the Drive purge, not built).
-- 4. Tables (all: company wall + THE SITE ROW RULE of 0079, app.can_see_site(project): owner,
--    sites.view_all, or a member of that chantier; app_user SELECT only, writes = definer functions):
--      worker_proposals  a new face from a site: name (typed / spoken), trade, face photo, ID
--                        document, proposed by; 'propose' -> 'accepte' (an employee) | 'refuse'
--      attendance_sheets one per project and day: 'brouillon' -> 'signe' (PIN step-up, never a shop
--                        account) -> 'valide' | 'rejete' (-> 'brouillon' again when re-saved);
--                        head-count fixed at signature; device time and server time both kept
--      attendance_days   one row per worker on a sheet: 'present' | 'demi' | 'absent', minutes and
--                        overtime minutes (optional), lot, note. A worker is an employee, or a
--                        proposal not yet accepted (linked to the employee on accept).
--    A worker cannot be counted more than one full day on one date ACROSS ALL SITES: present = 2,
--    demi = 1, absent = 0; the sum over live rows (not reversed, not reversals) of an employee and a
--    date stays <= 2 (two half-days on two sites pass) -> worker_busy. Serialised per employee and
--    date (advisory lock).
--    A validated sheet never changes, for every role: a correction is a NEW row that reverses one day
--    ('reversal', counts -1 of what it reverses) and, if needed, a new 'correction' row (counts +1),
--    both written on the validated sheet by app.correct_attendance_day_once (attendance.approve).
-- 5. Reads (definer, permission first, then the row rule; nothing of a site you may not see):
--      app.attendance_sheet_get(project, date)  sheet + days + roster (active employees: name, face,
--                                                trade, kind, no_cnss flag; pending proposals of the
--                                                site). attendance.draft or attendance.approve. No
--                                                CIN, no CNSS number, no rate: what a site phone sees.
--      app.attendance_sheets_list(...)           sheets of visible sites
--      app.worker_proposals_list(...)            proposals of visible sites (ID document id only with
--                                                employees.view)
--      app.attendance_month(year, month, project) per worker: full days, half-days, overtime, worked
--                                                minutes, sites; VALIDATED sheets only. Gross =
--                                                day rate x (days + half-days / 2), only with
--                                                wages.view and pay basis 'jour' (else NULL, never 0).
--                                                No contribution, no overtime value (no rule).
--      app.workers_without_cnss(year, month)     workers with validated days and no CNSS number
--      app.attendance_export_csv(year, month)    the month list as CSV (';', French decimals, cells
--                                                starting with = + - @ are quoted with a leading ')
--      app.workers_list()                        office list of workers (employees.view; day rate only
--                                                with wages.view)
--      app.worker_identity_check_get(check)      the Checker's read of one 'worker_identity' check
-- 6. Writes: app.attendance_sheet_save_once, app.attendance_sheet_sign_once,
--    app.attendance_sheet_validate, app.attendance_sheet_reject, app.correct_attendance_day_once,
--    app.propose_worker_once, app.accept_worker_proposal, app.reject_worker_proposal.
--    New client_events kinds (db/README.md): attendance_sheet_save, attendance_sheet_sign,
--    worker_propose, attendance_day_correct.
-- 7. Chatter for 'attendance_sheet' (0078) is NOT wired here: app.chatter_require is restated by
--    PJ1 (0066); wiring it from the 0064 body would drop PJ1's version (verdict C1, ruling 5).
-- 8. Fix pass (Verdict C2a): app.decide_text_check restated from the 0076 body with a guard on
--    'worker_identity' (the asker or the proposer of the worker -> forbidden_role; owner passes
--    under app._owner_may_self_approve(), flagged selfApproved); accept / reject of a proposal by
--    its proposer -> forbidden_role (owner passes, flagged selfDecided); the roster of
--    attendance_sheet_get without employees.view = journalier / tacheron + workers already on the
--    site; on the attendance upload path (no drive.upload) only jpeg / png / webp are stored.
-- New error codes: worker_busy, proposal_pending, duplicate_id_number.

-- ---------------------------------------------------------------------------------------------
-- 1. Permissions
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES
  ('attendance.draft', '{}', true),
  ('attendance.approve', '{employees.view,sites.view_all}', false);

INSERT INTO public.template_role_permissions (template_key, permission_code)
SELECT 'admin', c FROM unnest(ARRAY['attendance.draft', 'attendance.approve']) AS c
UNION ALL
SELECT 'chef_chantier', 'attendance.draft';

-- ---------------------------------------------------------------------------------------------
-- 2. Employees: worker fields
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.employees
  ADD COLUMN worker_kind       text NOT NULL DEFAULT 'permanent' CHECK (worker_kind IN ('permanent', 'journalier', 'tacheron')),
  ADD COLUMN trade             text NOT NULL DEFAULT '' CHECK (length(trade) <= 60),
  ADD COLUMN pay_basis         text CHECK (pay_basis IN ('mois', 'jour', 'heure', 'tache')),
  ADD COLUMN day_rate_centimes bigint CHECK (day_rate_centimes BETWEEN 0 AND 10000000),
  ADD COLUMN id_number         text CHECK (id_number ~ '^[A-Z0-9]{4,20}$'),
  ADD COLUMN cnss_number       text CHECK (cnss_number ~ '^[A-Z0-9]{4,20}$'),
  ADD COLUMN cnss_state        text NOT NULL DEFAULT 'a_immatriculer' CHECK (cnss_state IN ('a_immatriculer', 'immatricule')),
  ADD COLUMN hired_on          date,
  ADD COLUMN left_on           date,
  ADD COLUMN id_document_id    uuid,
  ADD COLUMN identity_rev      integer NOT NULL DEFAULT 0 CHECK (identity_rev >= 0),
  ADD CONSTRAINT employees_cnss_state CHECK ((cnss_state = 'immatricule') = (cnss_number IS NOT NULL)),
  ADD CONSTRAINT employees_left_after_hired CHECK (left_on IS NULL OR hired_on IS NULL OR left_on >= hired_on),
  ADD CONSTRAINT employees_id_document_fk FOREIGN KEY (company_id, id_document_id) REFERENCES public.drive_documents (company_id, id);
CREATE UNIQUE INDEX employees_id_number_uq ON public.employees (company_id, id_number) WHERE id_number IS NOT NULL;
CREATE UNIQUE INDEX employees_id_document_uq ON public.employees (company_id, id_document_id) WHERE id_document_id IS NOT NULL;

-- Rows still need employees.view (policy of 0013). The day rate is not granted (wages.view view below).
GRANT SELECT (worker_kind, trade, pay_basis, id_number, cnss_number, cnss_state, hired_on, left_on, id_document_id, identity_rev)
  ON public.employees TO app_user;

-- Day rates for wages.view (the view owner reads; it filters company and permission itself).
CREATE VIEW public.employee_day_rates WITH (security_barrier = true) AS
  SELECT e.company_id, e.id, e.pay_basis, e.day_rate_centimes
    FROM public.employees e
   WHERE e.company_id = (SELECT app.current_company_id())
     AND (SELECT app.has_permission('wages.view'));
ALTER VIEW public.employee_day_rates OWNER TO app_owner;
GRANT SELECT ON public.employee_day_rates TO app_user;

-- Checker subject 'worker_identity' (same drop / re-add as 0075: exactly one CHECK on subject_type).
DO $$
DECLARE
  r record;
  v_dropped integer := 0;
BEGIN
  FOR r IN SELECT c.conname FROM pg_constraint c
            WHERE c.conrelid = 'public.text_checks'::regclass AND c.contype = 'c'
              AND pg_get_constraintdef(c.oid) LIKE '%subject_type%' LOOP
    EXECUTE format('ALTER TABLE public.text_checks DROP CONSTRAINT %I', r.conname);
    v_dropped := v_dropped + 1;
  END LOOP;
  IF v_dropped <> 1 THEN
    RAISE EXCEPTION '0080: expected one subject_type CHECK on text_checks, found %', v_dropped;
  END IF;
END
$$;
ALTER TABLE public.text_checks ADD CONSTRAINT text_checks_subject_type_check
  CHECK (subject_type IN ('company_legal', 'customer', 'supplier', 'invoice', 'supplier_invoice', 'worker_identity'));

-- Internal: the folder is inside the RH system tree.
CREATE FUNCTION app._in_rh_tree(p_folder uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH RECURSIVE up (id, parent_id, system_key, depth) AS (
      SELECT f.id, f.parent_id, f.system_key, 0 FROM public.drive_folders f
       WHERE f.company_id = app.current_company_id() AND f.id = p_folder
      UNION ALL
      SELECT f.id, f.parent_id, f.system_key, u.depth + 1
        FROM public.drive_folders f JOIN up u ON f.company_id = app.current_company_id() AND f.id = u.parent_id
       WHERE u.depth < 64
    )
    SELECT EXISTS (SELECT 1 FROM up WHERE up.parent_id IS NULL AND up.system_key = 'rh')
  $$;
ALTER FUNCTION app._in_rh_tree(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._in_rh_tree(uuid) FROM PUBLIC;

-- Internal: CIN / CNSS number as stored (upper case, no space, no dash); NULL / blank -> NULL; any
-- other shape -> invalid_event. A format only (letters and digits, 4..20): no rule of law in code.
CREATE FUNCTION app._id_ref(p text) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v text := upper(regexp_replace(coalesce(p, ''), '[\s\-./]', '', 'g'));
  BEGIN
    IF v = '' THEN
      RETURN NULL;
    END IF;
    IF v !~ '^[A-Z0-9]{4,20}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN v;
  END
  $$;
ALTER FUNCTION app._id_ref(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._id_ref(text) FROM PUBLIC;

-- Internal: opens a 'worker_identity' check of the employee's CURRENT identity (identity_rev + 1).
CREATE FUNCTION app._open_worker_identity_check(p_employee uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    e public.employees%ROWTYPE;
  BEGIN
    UPDATE public.employees x SET identity_rev = x.identity_rev + 1
     WHERE x.company_id = app.current_company_id() AND x.id = p_employee
    RETURNING * INTO e;
    RETURN app._open_text_check('worker_identity', e.id, e.identity_rev,
      jsonb_build_object('display_name', e.display_name, 'id_number', e.id_number, 'cnss_number', e.cnss_number,
                         'id_document_id', e.id_document_id));
  END
  $$;
ALTER FUNCTION app._open_worker_identity_check(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._open_worker_identity_check(uuid) FROM PUBLIC;

-- 0041's body with the keys of the header (2). Old keys unchanged.
CREATE OR REPLACE FUNCTION app.save_employee(p jsonb) RETURNS uuid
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
      SELECT d.folder_id INTO v_folder FROM public.drive_documents d
       WHERE d.company_id = v_company AND d.id = v_doc AND d.trashed_at IS NULL;
      IF v_folder IS NULL OR NOT app._in_rh_tree(v_folder) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    BEGIN
      IF v_id IS NULL THEN
        INSERT INTO public.employees (company_id, display_name, face_photo_path, user_id, active,
                                      worker_kind, trade, pay_basis, day_rate_centimes, id_number, cnss_number, cnss_state,
                                      hired_on, left_on, id_document_id)
          VALUES (v_company, app._j_required_text(p, 'display_name', 80), app._j_photo(p, 'face_photo_path', true), v_user,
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
          face_photo_path   = CASE WHEN p ? 'face_photo_path' THEN app._j_photo(p, 'face_photo_path', true) ELSE x.face_photo_path END,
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

-- ---------------------------------------------------------------------------------------------
-- 3. Encrypted drive files for attendance.draft (ID card photos taken on a site phone)
-- ---------------------------------------------------------------------------------------------

-- drive.upload, or attendance.draft on a personal login (never a shop account; the file stays
-- unreadable until a version points to it). On the attendance path only images pass (jpeg / png /
-- webp: an ID card photo); p_mime NULL = the key fetch before the bytes are read (no type yet).
-- A holder of drive.upload keeps every Drive type.
CREATE FUNCTION app._require_drive_file_upload(p_mime text) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF app.current_company_id() IS NOT NULL AND NOT app.has_permission('drive.upload') AND app.has_permission('attendance.draft')
       AND NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account) THEN
      IF p_mime IS NOT NULL AND p_mime NOT IN ('image/jpeg', 'image/png', 'image/webp') THEN
        RAISE EXCEPTION 'forbidden_role';
      END IF;
      RETURN;
    END IF;
    PERFORM app.require_permission('drive.upload');
  END
  $$;
ALTER FUNCTION app._require_drive_file_upload(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._require_drive_file_upload(text) FROM PUBLIC;

-- Rewrite in place (rule of 0013's guard rewrite): the function's own current body, exactly one
-- call replaced; CREATE OR REPLACE keeps owner and grants. register_file passes its p_mime.
DO $$
DECLARE
  f record;
  fn regprocedure;
  def text;
  n integer;
BEGIN
  FOR f IN
    SELECT * FROM (VALUES
      ('app.drive_upload_key(uuid,text)', 'app._require_drive_file_upload(NULL)'),
      ('app.register_file(uuid,text,text,integer,text,text,uuid)', 'app._require_drive_file_upload(p_mime)')
    ) AS v (sig, repl)
  LOOP
    fn := to_regprocedure(f.sig);
    IF fn IS NULL THEN
      RAISE EXCEPTION '0080: function % not found', f.sig;
    END IF;
    def := pg_get_functiondef(fn);
    SELECT count(*) INTO n FROM regexp_matches(def, 'app\.require_permission\(''drive\.upload''\)', 'g');
    IF n <> 1 THEN
      RAISE EXCEPTION '0080: % has % drive.upload checks, expected exactly 1', f.sig, n;
    END IF;
    EXECUTE regexp_replace(def, 'app\.require_permission\(''drive\.upload''\)', f.repl);
  END LOOP;
END
$$;

-- Internal: RH / "Pièces d'identité" (made on first use, with its folder_create log line).
CREATE FUNCTION app._id_documents_folder() RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_rh uuid;
    v uuid;
  BEGIN
    SELECT f.id INTO v_rh FROM public.drive_folders f WHERE f.company_id = c AND f.system_key = 'rh';
    IF v_rh IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.drive_folders (company_id, parent_id, name, position, created_by)
    VALUES (c, v_rh, 'Pièces d''identité', 10, app.current_user_id())
    ON CONFLICT (company_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name)) WHERE NOT archived
    DO NOTHING
    RETURNING id INTO v;
    IF v IS NOT NULL THEN
      INSERT INTO public.drive_events (company_id, user_id, action, folder_id, detail)
      VALUES (c, app.current_user_id(), 'folder_create', v, jsonb_build_object('name', 'Pièces d''identité', 'by', 'pointage'));
      RETURN v;
    END IF;
    SELECT f.id INTO v FROM public.drive_folders f
     WHERE f.company_id = c AND f.parent_id = v_rh AND lower(f.name) = lower('Pièces d''identité') AND NOT f.archived;
    RETURN v;
  END
  $$;
ALTER FUNCTION app._id_documents_folder() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._id_documents_folder() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 4. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.worker_proposals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  project_id      uuid NOT NULL,
  display_name    text NOT NULL CHECK (display_name = btrim(display_name) AND length(display_name) BETWEEN 1 AND 80),
  trade           text NOT NULL DEFAULT '' CHECK (length(trade) <= 60),
  face_photo_path text NOT NULL CHECK (face_photo_path ~ '^file:[0-9a-f-]{36}$'),
  id_document_id  uuid NOT NULL,
  note            text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  status          text NOT NULL DEFAULT 'propose' CHECK (status IN ('propose', 'accepte', 'refuse')),
  proposed_by     uuid NOT NULL,
  proposed_at     timestamptz NOT NULL DEFAULT now(),
  decided_by      uuid,
  decided_at      timestamptz,
  decision_note   text CHECK (decision_note IS NULL OR (btrim(decision_note) <> '' AND length(decision_note) <= 1000)),
  employee_id     uuid,
  client_event_id uuid NOT NULL,
  UNIQUE (company_id, id),
  UNIQUE (company_id, client_event_id),
  UNIQUE (company_id, id_document_id),
  CHECK ((status = 'propose') = (decided_at IS NULL) AND (decided_at IS NULL) = (decided_by IS NULL)),
  CHECK ((status = 'accepte') = (employee_id IS NOT NULL)),
  CHECK (status <> 'refuse' OR decision_note IS NOT NULL),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.chantiers (company_id, project_id),
  FOREIGN KEY (company_id, id_document_id) REFERENCES public.drive_documents (company_id, id),
  FOREIGN KEY (company_id, employee_id) REFERENCES public.employees (company_id, id),
  FOREIGN KEY (company_id, proposed_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, decided_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX worker_proposals_project_idx ON public.worker_proposals (company_id, project_id, status);
ALTER TABLE public.worker_proposals OWNER TO app_owner;

CREATE TABLE public.attendance_sheets (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies (id),
  project_id       uuid NOT NULL,
  work_date        date NOT NULL,
  status           text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon', 'signe', 'valide', 'rejete')),
  device_at        timestamptz,
  proof_photo_path text CHECK (proof_photo_path ~ '^file:[0-9a-f-]{36}$'),
  head_count       integer CHECK (head_count >= 0),
  signed_by        uuid,
  signed_at        timestamptz,
  validated_by     uuid,
  validated_at     timestamptz,
  rejected_by      uuid,
  rejected_at      timestamptz,
  reject_note      text CHECK (reject_note IS NULL OR (btrim(reject_note) <> '' AND length(reject_note) <= 1000)),
  client_event_id  uuid NOT NULL,
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid NOT NULL,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, id, project_id, work_date),
  UNIQUE (company_id, project_id, work_date),
  CHECK ((status IN ('signe', 'valide')) = (signed_at IS NOT NULL) AND (signed_at IS NULL) = (signed_by IS NULL)),
  CHECK ((signed_at IS NULL) = (head_count IS NULL)),
  CHECK ((status = 'valide') = (validated_at IS NOT NULL) AND (validated_at IS NULL) = (validated_by IS NULL)),
  CHECK ((status = 'rejete') = (rejected_at IS NOT NULL) AND (rejected_at IS NULL) = (rejected_by IS NULL)
         AND (rejected_at IS NULL) = (reject_note IS NULL)),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.chantiers (company_id, project_id),
  FOREIGN KEY (company_id, signed_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, validated_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, rejected_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, updated_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX attendance_sheets_date_idx ON public.attendance_sheets (company_id, work_date, status);
ALTER TABLE public.attendance_sheets OWNER TO app_owner;

CREATE TABLE public.attendance_days (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies (id),
  sheet_id         uuid NOT NULL,
  project_id       uuid NOT NULL,
  work_date        date NOT NULL,
  employee_id      uuid,
  proposal_id      uuid,
  state            text NOT NULL CHECK (state IN ('present', 'demi', 'absent')),
  minutes          integer CHECK (minutes BETWEEN 0 AND 1440),
  overtime_minutes integer NOT NULL DEFAULT 0 CHECK (overtime_minutes BETWEEN 0 AND 1440),
  lot_id           uuid,
  note             text NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  entry            text NOT NULL DEFAULT 'roll_call' CHECK (entry IN ('roll_call', 'reversal', 'correction')),
  reverses_day_id  uuid UNIQUE,
  reason           text CHECK (reason IS NULL OR (btrim(reason) <> '' AND length(reason) <= 500)),
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  CHECK (employee_id IS NOT NULL OR proposal_id IS NOT NULL),
  CHECK ((entry = 'reversal') = (reverses_day_id IS NOT NULL)),
  CHECK ((entry = 'roll_call') = (reason IS NULL)),
  CHECK (entry = 'roll_call' OR employee_id IS NOT NULL),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, sheet_id, project_id, work_date) REFERENCES public.attendance_sheets (company_id, id, project_id, work_date),
  FOREIGN KEY (company_id, employee_id) REFERENCES public.employees (company_id, id),
  FOREIGN KEY (company_id, proposal_id) REFERENCES public.worker_proposals (company_id, id),
  FOREIGN KEY (company_id, project_id, lot_id) REFERENCES public.project_lots (company_id, project_id, id),
  FOREIGN KEY (company_id, reverses_day_id) REFERENCES public.attendance_days (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE UNIQUE INDEX attendance_days_employee_uq ON public.attendance_days (sheet_id, employee_id)
  WHERE entry = 'roll_call' AND employee_id IS NOT NULL;
CREATE UNIQUE INDEX attendance_days_proposal_uq ON public.attendance_days (sheet_id, proposal_id)
  WHERE entry = 'roll_call' AND proposal_id IS NOT NULL;
CREATE INDEX attendance_days_worker_idx ON public.attendance_days (company_id, employee_id, work_date);
CREATE INDEX attendance_days_sheet_idx ON public.attendance_days (company_id, sheet_id);
ALTER TABLE public.attendance_days OWNER TO app_owner;

-- ---------------------------------------------------------------------------------------------
-- 5. Guards (every role, app_owner included)
-- ---------------------------------------------------------------------------------------------

-- Sheets: never deleted; identity never changes; 'valide' never changes; transitions
-- brouillon -> brouillon | signe, signe -> valide | rejete, rejete -> brouillon.
CREATE FUNCTION app.tg_attendance_sheet_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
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
    RETURN NEW;
  END
  $$;
CREATE TRIGGER attendance_sheets_guard BEFORE UPDATE OR DELETE ON public.attendance_sheets
  FOR EACH ROW EXECUTE FUNCTION app.tg_attendance_sheet_guard();
ALTER FUNCTION app.tg_attendance_sheet_guard() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_attendance_sheet_guard() FROM PUBLIC;

-- Days: a roll-call row is written and deleted only while its sheet is 'brouillon'; reversal /
-- correction rows only on a 'valide' sheet, never deleted. The one update allowed: linking a
-- proposal's row to the employee made from it (employee_id NULL -> the proposal's employee).
-- On every live row (not absent, not a reversal): the across-sites rule (header 4) -> worker_busy.
CREATE FUNCTION app.tg_attendance_day_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status text;
    v_used integer;
  BEGIN
    SELECT s.status INTO v_status FROM public.attendance_sheets s
     WHERE s.company_id = coalesce(NEW.company_id, OLD.company_id) AND s.id = coalesce(NEW.sheet_id, OLD.sheet_id);
    IF TG_OP = 'DELETE' THEN
      IF OLD.entry <> 'roll_call' OR v_status IS DISTINCT FROM 'brouillon' THEN
        RAISE EXCEPTION 'immutable_row';
      END IF;
      RETURN OLD;
    END IF;
    IF TG_OP = 'INSERT' THEN
      IF (NEW.entry = 'roll_call' AND v_status IS DISTINCT FROM 'brouillon')
         OR (NEW.entry <> 'roll_call' AND v_status IS DISTINCT FROM 'valide') THEN
        RAISE EXCEPTION 'immutable_row';
      END IF;
    ELSE
      IF OLD.employee_id IS NOT NULL OR OLD.proposal_id IS NULL OR NEW.employee_id IS NULL
         OR (OLD.id, OLD.company_id, OLD.sheet_id, OLD.project_id, OLD.work_date, OLD.proposal_id, OLD.state, OLD.minutes,
             OLD.overtime_minutes, OLD.lot_id, OLD.note, OLD.entry, OLD.reverses_day_id, OLD.reason, OLD.created_by, OLD.created_at)
            IS DISTINCT FROM
            (NEW.id, NEW.company_id, NEW.sheet_id, NEW.project_id, NEW.work_date, NEW.proposal_id, NEW.state, NEW.minutes,
             NEW.overtime_minutes, NEW.lot_id, NEW.note, NEW.entry, NEW.reverses_day_id, NEW.reason, NEW.created_by, NEW.created_at)
         OR NOT EXISTS (SELECT 1 FROM public.worker_proposals w
                         WHERE w.company_id = NEW.company_id AND w.id = NEW.proposal_id AND w.employee_id = NEW.employee_id) THEN
        RAISE EXCEPTION 'immutable_row';
      END IF;
    END IF;
    IF NEW.employee_id IS NOT NULL AND NEW.state <> 'absent' AND NEW.entry <> 'reversal' THEN
      PERFORM pg_advisory_xact_lock(hashtextextended(NEW.company_id::text || ':' || NEW.employee_id::text || ':' || NEW.work_date::text, 80));
      SELECT coalesce(sum(CASE d.state WHEN 'present' THEN 2 WHEN 'demi' THEN 1 ELSE 0 END), 0)::integer INTO v_used
        FROM public.attendance_days d
       WHERE d.company_id = NEW.company_id AND d.employee_id = NEW.employee_id AND d.work_date = NEW.work_date
         AND d.id <> NEW.id AND d.entry <> 'reversal'
         AND NOT EXISTS (SELECT 1 FROM public.attendance_days r WHERE r.company_id = d.company_id AND r.reverses_day_id = d.id);
      IF (v_used + (CASE NEW.state WHEN 'present' THEN 2 ELSE 1 END)) > 2 THEN
        RAISE EXCEPTION 'worker_busy';
      END IF;
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER attendance_days_rules BEFORE INSERT OR UPDATE OR DELETE ON public.attendance_days
  FOR EACH ROW EXECUTE FUNCTION app.tg_attendance_day_rules();
ALTER FUNCTION app.tg_attendance_day_rules() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_attendance_day_rules() FROM PUBLIC;

-- Proposals: never deleted; written once, then only the decision, once, from 'propose'.
CREATE FUNCTION app.tg_worker_proposal_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' OR OLD.status <> 'propose'
       OR (OLD.id, OLD.company_id, OLD.project_id, OLD.display_name, OLD.trade, OLD.face_photo_path, OLD.id_document_id, OLD.note,
           OLD.proposed_by, OLD.proposed_at, OLD.client_event_id)
          IS DISTINCT FROM
          (NEW.id, NEW.company_id, NEW.project_id, NEW.display_name, NEW.trade, NEW.face_photo_path, NEW.id_document_id, NEW.note,
           NEW.proposed_by, NEW.proposed_at, NEW.client_event_id) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER worker_proposals_guard BEFORE UPDATE OR DELETE ON public.worker_proposals
  FOR EACH ROW EXECUTE FUNCTION app.tg_worker_proposal_guard();
ALTER FUNCTION app.tg_worker_proposal_guard() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_worker_proposal_guard() FROM PUBLIC;

-- Audit (AUDITED_TABLES in db/test/audit.test.ts): who changed which sheet, day and proposal.
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.attendance_sheets
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.attendance_days
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.worker_proposals
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- Row security: the site row rule of 0079.
ALTER TABLE public.worker_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_sheets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_days ENABLE ROW LEVEL SECURITY;
CREATE POLICY worker_proposals_select ON public.worker_proposals FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND app.can_see_site(project_id));
CREATE POLICY attendance_sheets_select ON public.attendance_sheets FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND app.can_see_site(project_id));
CREATE POLICY attendance_days_select ON public.attendance_days FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND app.can_see_site(project_id));
GRANT SELECT ON public.worker_proposals, public.attendance_sheets, public.attendance_days TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 6. Proposals (a new face from the site)
-- ---------------------------------------------------------------------------------------------

-- attendance.draft + the row rule; open site. p_id_file: an encrypted drive file the caller has
-- just uploaded (POST /v1/files?kind=drive), a photo (jpeg / png / webp), used by no document yet.
-- Files it as a locked document of RH / Pièces d'identité. Returns the proposal id.
CREATE FUNCTION app.propose_worker_once(p_event uuid, p_project uuid, p_name text, p_trade text, p_face_photo text,
                                        p_id_file uuid, p_note text) RETURNS uuid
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
  BEGIN
    PERFORM app.require_permission('attendance.draft');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_project, p_name, p_trade, p_face_photo, p_id_file, p_note)::text);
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
    RETURN app._event_end(p_event, 'worker_propose', h, v);
  END
  $$;

-- Internal: the proposal row locked, visible and still 'propose'.
CREATE FUNCTION app._open_worker_proposal(p_proposal uuid) RETURNS public.worker_proposals
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    w public.worker_proposals;
  BEGIN
    SELECT * INTO w FROM public.worker_proposals x WHERE x.company_id = app.current_company_id() AND x.id = p_proposal FOR UPDATE;
    IF NOT FOUND OR NOT app.can_see_site(w.project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF w.status <> 'propose' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    RETURN w;
  END
  $$;
ALTER FUNCTION app._open_worker_proposal(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._open_worker_proposal(uuid) FROM PUBLIC;

-- attendance.approve + employees.edit (app.save_employee). The office types what the ID card says:
-- p = { display_name (default: the proposal's), id_number (required), cnss_number, trade,
-- worker_kind (default journalier), pay_basis (default jour), hired_on (default: the proposal's day),
-- day_rate_centimes (wages.edit) }. Makes the employee (face + ID document of the proposal), opens
-- the Checker's 'worker_identity' check, links the proposal's rows on sheets to the employee (the
-- across-sites rule applies). Returns the employee id.
CREATE FUNCTION app.accept_worker_proposal(p_proposal uuid, p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    w public.worker_proposals;
    v_emp uuid;
    v_save jsonb;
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
    IF app._id_ref(app._j_text(p, 'id_number')) IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_save := jsonb_build_object(
      'display_name', coalesce(app._j_text(p, 'display_name'), w.display_name),
      'face_photo_path', w.face_photo_path,
      'worker_kind', coalesce(app._j_text(p, 'worker_kind'), 'journalier'),
      'trade', coalesce(app._j_text(p, 'trade'), w.trade),
      'pay_basis', coalesce(app._j_text(p, 'pay_basis'), 'jour'),
      'id_number', app._j_text(p, 'id_number'),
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

-- attendance.approve. propose -> refuse with a reason; the ID document goes to the bin at once.
-- Its rows on sheets stay (trail) and never count.
CREATE FUNCTION app.reject_worker_proposal(p_proposal uuid, p_note text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    w public.worker_proposals;
    v_folder uuid;
  BEGIN
    PERFORM app.require_permission('attendance.approve');
    w := app._open_worker_proposal(p_proposal);
    -- Verdict C2a: the proposer never decides his own proposal (the owner may, flagged selfDecided).
    IF w.proposed_by = app.current_user_id() AND NOT (app.is_owner() AND app._owner_may_self_approve()) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_note IS NULL OR btrim(p_note) = '' OR length(btrim(p_note)) > 1000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.worker_proposals x
       SET status = 'refuse', decision_note = btrim(p_note), decided_by = app.current_user_id(), decided_at = now()
     WHERE x.id = w.id;
    UPDATE public.drive_documents d SET trashed_at = now(), trashed_by = app.current_user_id(), updated_at = now()
     WHERE d.company_id = w.company_id AND d.id = w.id_document_id AND d.trashed_at IS NULL
    RETURNING d.folder_id INTO v_folder;
    IF v_folder IS NOT NULL THEN
      PERFORM app._drive_log('trash', w.id_document_id, v_folder, NULL, jsonb_build_object('by', 'pointage'));
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Sheets
-- ---------------------------------------------------------------------------------------------

-- attendance.draft + the row rule; open site; the day is today or one of the 7 days before
-- (Casablanca) -> else invalid_date. Creates the sheet of (project, day) or replaces the rows of
-- its draft (a 'rejete' sheet becomes 'brouillon' again); signed / validated -> invalid_transition.
-- p_days: [{ employee_id | proposal_id, state, minutes, overtime_minutes, lot_id, note }] (0..300).
-- An inactive / unknown employee or lot -> not_found; a refused proposal -> invalid_transition (an
-- accepted one counts as its employee). Returns the sheet id.
CREATE FUNCTION app.attendance_sheet_save_once(p_event uuid, p_project uuid, p_work_date date, p_device_at timestamptz,
                                               p_proof_photo text, p_days jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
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
    h := md5(jsonb_build_array(p_project, p_work_date, p_device_at, p_proof_photo, p_days)::text);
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

-- Internal: the sheet row locked and visible (else not_found).
CREATE FUNCTION app._attendance_sheet_for_update(p_sheet uuid) RETURNS public.attendance_sheets
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s public.attendance_sheets;
  BEGIN
    SELECT * INTO s FROM public.attendance_sheets x WHERE x.company_id = app.current_company_id() AND x.id = p_sheet FOR UPDATE;
    IF NOT FOUND OR NOT app.can_see_site(s.project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN s;
  END
  $$;
ALTER FUNCTION app._attendance_sheet_for_update(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._attendance_sheet_for_update(uuid) FROM PUBLIC;

-- attendance.draft + the row rule; open site; 'brouillon' -> 'signe' (else invalid_transition).
-- The API asks a fresh PIN (step-up); the database refuses a shop account (forbidden_role), so a
-- shared site phone never signs. Head-count = rows present or half-day. Returns the sheet id.
CREATE FUNCTION app.attendance_sheet_sign_once(p_event uuid, p_sheet uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    h text;
    v uuid;
    s public.attendance_sheets;
  BEGIN
    PERFORM app.require_permission('attendance.draft');
    h := md5(jsonb_build_array(p_sheet)::text);
    v := app._event_begin(p_event, 'attendance_sheet_sign', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    s := app._attendance_sheet_for_update(p_sheet);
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

-- attendance.approve + the row rule; 'signe' -> 'valide' (else invalid_transition). The signer
-- cannot validate his own sheet (forbidden_role; the owner may). A row of a proposal still waiting
-- -> proposal_pending (accept or refuse the worker first).
CREATE FUNCTION app.attendance_sheet_validate(p_sheet uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s public.attendance_sheets;
  BEGIN
    PERFORM app.require_permission('attendance.approve');
    s := app._attendance_sheet_for_update(p_sheet);
    IF s.status <> 'signe' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF s.signed_by = app.current_user_id() AND NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF EXISTS (SELECT 1 FROM public.attendance_days d
                 JOIN public.worker_proposals w ON w.company_id = d.company_id AND w.id = d.proposal_id
                WHERE d.company_id = s.company_id AND d.sheet_id = s.id AND w.status = 'propose') THEN
      RAISE EXCEPTION 'proposal_pending';
    END IF;
    UPDATE public.attendance_sheets x
       SET status = 'valide', validated_by = app.current_user_id(), validated_at = now(), updated_by = app.current_user_id(), updated_at = now()
     WHERE x.id = s.id;
  END
  $$;

-- attendance.approve + the row rule; 'signe' -> 'rejete' with a reason (blank -> invalid_event).
-- The site saves it again (back to 'brouillon') and signs again.
CREATE FUNCTION app.attendance_sheet_reject(p_sheet uuid, p_note text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s public.attendance_sheets;
  BEGIN
    PERFORM app.require_permission('attendance.approve');
    s := app._attendance_sheet_for_update(p_sheet);
    IF s.status <> 'signe' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF p_note IS NULL OR btrim(p_note) = '' OR length(btrim(p_note)) > 1000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.attendance_sheets x
       SET status = 'rejete', rejected_by = app.current_user_id(), rejected_at = now(), reject_note = btrim(p_note),
           signed_by = NULL, signed_at = NULL, head_count = NULL, updated_by = app.current_user_id(), updated_at = now()
     WHERE x.id = s.id;
  END
  $$;

-- attendance.approve + the row rule. Corrects ONE day of a validated sheet: a 'reversal' row
-- (counts minus the day) and, when p_state is given, a 'correction' row with the right values
-- (the across-sites rule applies). The day must be a live roll-call / correction row of an employee
-- on a 'valide' sheet (else invalid_transition; already reversed -> already_reversed). A reason is
-- required. Returns the reversal row id.
CREATE FUNCTION app.correct_attendance_day_once(p_event uuid, p_day uuid, p_state text, p_minutes integer,
                                                p_overtime_minutes integer, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    d public.attendance_days;
    s public.attendance_sheets;
  BEGIN
    PERFORM app.require_permission('attendance.approve');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_day, p_state, p_minutes, p_overtime_minutes, p_reason)::text);
    v := app._event_begin(p_event, 'attendance_day_correct', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO d FROM public.attendance_days x WHERE x.company_id = c AND x.id = p_day;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    s := app._attendance_sheet_for_update(d.sheet_id);
    IF s.status <> 'valide' OR d.entry = 'reversal' OR d.employee_id IS NULL THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF EXISTS (SELECT 1 FROM public.attendance_days r WHERE r.company_id = c AND r.reverses_day_id = d.id) THEN
      RAISE EXCEPTION 'already_reversed';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' OR length(btrim(p_reason)) > 500
       OR (p_state IS NOT NULL AND p_state NOT IN ('present', 'demi', 'absent'))
       OR (p_state IS NULL AND (p_minutes IS NOT NULL OR p_overtime_minutes IS NOT NULL)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      INSERT INTO public.attendance_days (company_id, sheet_id, project_id, work_date, employee_id, proposal_id, state, minutes,
                                          overtime_minutes, lot_id, note, entry, reverses_day_id, reason, created_by)
      VALUES (c, d.sheet_id, d.project_id, d.work_date, d.employee_id, d.proposal_id, d.state, d.minutes, d.overtime_minutes, d.lot_id,
              '', 'reversal', d.id, btrim(p_reason), app.current_user_id())
      RETURNING id INTO v;
      IF p_state IS NOT NULL THEN
        INSERT INTO public.attendance_days (company_id, sheet_id, project_id, work_date, employee_id, proposal_id, state, minutes,
                                            overtime_minutes, lot_id, note, entry, reason, created_by)
        VALUES (c, d.sheet_id, d.project_id, d.work_date, d.employee_id, d.proposal_id, p_state, p_minutes,
                coalesce(p_overtime_minutes, 0), d.lot_id, '', 'correction', btrim(p_reason), app.current_user_id());
      END IF;
    EXCEPTION
      WHEN check_violation THEN RAISE EXCEPTION 'invalid_event';
      WHEN unique_violation THEN RAISE EXCEPTION 'already_reversed';
    END;
    RETURN app._event_end(p_event, 'attendance_day_correct', h, v);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Reads
-- ---------------------------------------------------------------------------------------------

-- Internal: attendance.draft or attendance.approve (else forbidden_role).
CREATE FUNCTION app._require_attendance_read() RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF app.current_company_id() IS NOT NULL AND app.has_permission('attendance.approve') THEN
      RETURN;
    END IF;
    PERFORM app.require_permission('attendance.draft');
  END
  $$;
ALTER FUNCTION app._require_attendance_read() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._require_attendance_read() FROM PUBLIC;

-- Internal: the rows of one sheet as camelCase json (names from the employee or the proposal).
CREATE FUNCTION app._attendance_day_rows(p_sheet uuid) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', d.id, 'employeeId', d.employee_id, 'proposalId', d.proposal_id,
             'displayName', coalesce(e.display_name, w.display_name), 'facePhotoPath', coalesce(e.face_photo_path, w.face_photo_path),
             'proposalStatus', w.status, 'state', d.state, 'minutes', d.minutes, 'overtimeMinutes', d.overtime_minutes,
             'lotId', d.lot_id, 'note', d.note, 'entry', d.entry, 'reversesDayId', d.reverses_day_id, 'reason', d.reason,
             'reversed', EXISTS (SELECT 1 FROM public.attendance_days r WHERE r.company_id = d.company_id AND r.reverses_day_id = d.id),
             'createdAt', d.created_at)
             ORDER BY d.entry = 'roll_call' DESC, lower(coalesce(e.display_name, w.display_name)), d.created_at, d.id), '[]'::jsonb)
      FROM public.attendance_days d
      LEFT JOIN public.employees e ON e.company_id = d.company_id AND e.id = d.employee_id
      LEFT JOIN public.worker_proposals w ON w.company_id = d.company_id AND w.id = d.proposal_id
     WHERE d.company_id = app.current_company_id() AND d.sheet_id = p_sheet
  $$;
ALTER FUNCTION app._attendance_day_rows(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._attendance_day_rows(uuid) FROM PUBLIC;

-- attendance.draft or attendance.approve; NULL when the site is not visible. What the site phone
-- sees: no CIN, no CNSS number, no rate; noCnss is a flag only.
CREATE FUNCTION app.attendance_sheet_get(p_project uuid, p_work_date date) RETURNS jsonb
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
                 'signedAt', s.signed_at, 'validatedBy', s.validated_by,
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

-- attendance.draft or attendance.approve: sheets of the sites the caller may see, newest day first.
-- Filters (NULL = all): one site, statuses, a day range. At most p_limit (1..200) rows.
CREATE FUNCTION app.attendance_sheets_list(p_project uuid, p_statuses text[], p_from date, p_to date, p_limit integer) RETURNS jsonb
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
                       'signedAt', s.signed_at, 'validatedAt', s.validated_at, 'rejectNote', s.reject_note, 'updatedAt', s.updated_at) AS j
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

-- attendance.draft or attendance.approve: proposals of the visible sites, newest first. The ID
-- document id only with employees.view (the site phone never gets it).
CREATE FUNCTION app.worker_proposals_list(p_project uuid, p_statuses text[]) RETURNS jsonb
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
               'facePhotoPath', w.face_photo_path, 'idDocumentId', CASE WHEN v_ids THEN w.id_document_id END, 'note', w.note,
               'status', w.status, 'proposedBy', w.proposed_by,
               'proposedByName', (SELECT u.display_name FROM public.users u WHERE u.id = w.proposed_by),
               'proposedAt', w.proposed_at, 'decidedAt', w.decided_at, 'decisionNote', w.decision_note, 'employeeId', w.employee_id,
               'selfDecided', w.decided_by IS NOT NULL AND w.decided_by = w.proposed_by)
               ORDER BY w.proposed_at DESC, w.id)
        FROM public.worker_proposals w
        JOIN public.projects p ON p.company_id = w.company_id AND p.id = w.project_id
       WHERE w.company_id = app.current_company_id() AND app.can_see_site(w.project_id)
         AND (p_project IS NULL OR w.project_id = p_project)
         AND (p_statuses IS NULL OR cardinality(p_statuses) = 0 OR w.status = ANY (p_statuses))), '[]'::jsonb);
  END
  $$;

-- Internal: the counted rows of validated sheets in [p_from, p_to] (a reversal counts minus one).
CREATE FUNCTION app._attendance_counted(p_from date, p_to date, p_project uuid)
  RETURNS TABLE (employee_id uuid, project_id uuid, sign integer, state text, minutes integer, overtime_minutes integer)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT d.employee_id, d.project_id, CASE WHEN d.entry = 'reversal' THEN -1 ELSE 1 END, d.state, d.minutes, d.overtime_minutes
      FROM public.attendance_days d
      JOIN public.attendance_sheets s ON s.company_id = d.company_id AND s.id = d.sheet_id
     WHERE d.company_id = app.current_company_id() AND s.status = 'valide' AND d.employee_id IS NOT NULL
       AND d.work_date BETWEEN p_from AND p_to AND (p_project IS NULL OR d.project_id = p_project)
  $$;
ALTER FUNCTION app._attendance_counted(date, date, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._attendance_counted(date, date, uuid) FROM PUBLIC;

-- attendance.approve. The month list (header 5). Bad month -> invalid_event.
CREATE FUNCTION app.attendance_month(p_year integer, p_month integer, p_project uuid DEFAULT NULL)
  RETURNS TABLE (employee_id uuid, display_name text, worker_kind text, trade text, id_number text, cnss_number text,
                 identity_status text, full_days integer, half_days integer, overtime_minutes integer, worked_minutes integer,
                 sites jsonb, pay_basis text, gross_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_from date;
    v_wages boolean;
  BEGIN
    PERFORM app.require_permission('attendance.approve');
    IF p_year IS NULL OR p_month IS NULL OR p_year < 2000 OR p_year > 2100 OR p_month < 1 OR p_month > 12 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_from := make_date(p_year, p_month, 1);
    v_wages := app.has_permission('wages.view');
    RETURN QUERY
      WITH k AS (SELECT * FROM app._attendance_counted(v_from, (v_from + interval '1 month' - interval '1 day')::date, p_project)),
      per_site AS (
        SELECT k.employee_id, k.project_id,
               sum(k.sign) FILTER (WHERE k.state = 'present')::integer AS f,
               sum(k.sign) FILTER (WHERE k.state = 'demi')::integer AS hf
          FROM k GROUP BY k.employee_id, k.project_id
      ),
      per_worker AS (
        SELECT k.employee_id,
               coalesce(sum(k.sign) FILTER (WHERE k.state = 'present'), 0)::integer AS f,
               coalesce(sum(k.sign) FILTER (WHERE k.state = 'demi'), 0)::integer AS hf,
               coalesce(sum(k.sign * k.overtime_minutes), 0)::integer AS ot,
               coalesce(sum(k.sign * k.minutes), 0)::integer AS wm
          FROM k GROUP BY k.employee_id
      )
      SELECT e.id, e.display_name, e.worker_kind, e.trade, e.id_number, e.cnss_number,
             coalesce((SELECT t.status::text FROM public.text_checks t
                        WHERE t.company_id = e.company_id AND t.subject_type = 'worker_identity' AND t.subject_id = e.id
                        ORDER BY t.subject_rev DESC LIMIT 1), 'none'),
             w.f, w.hf, w.ot, w.wm,
             coalesce((SELECT jsonb_agg(jsonb_build_object('projectId', ps.project_id, 'name', p.name,
                                                           'fullDays', coalesce(ps.f, 0), 'halfDays', coalesce(ps.hf, 0))
                                        ORDER BY p.name, ps.project_id)
                         FROM per_site ps JOIN public.projects p ON p.company_id = e.company_id AND p.id = ps.project_id
                        WHERE ps.employee_id = e.id AND (coalesce(ps.f, 0) <> 0 OR coalesce(ps.hf, 0) <> 0)), '[]'::jsonb),
             CASE WHEN v_wages THEN e.pay_basis END,
             CASE WHEN v_wages AND e.pay_basis = 'jour' AND e.day_rate_centimes IS NOT NULL
                  THEN round(e.day_rate_centimes * (w.f + w.hf / 2.0))::bigint END
        FROM per_worker w
        JOIN public.employees e ON e.company_id = app.current_company_id() AND e.id = w.employee_id
       WHERE w.f <> 0 OR w.hf <> 0 OR w.ot <> 0
       ORDER BY lower(e.display_name), e.id;
  END
  $$;

-- attendance.approve. Workers with counted days in the month and no CNSS number (the red list).
CREATE FUNCTION app.workers_without_cnss(p_year integer, p_month integer)
  RETURNS TABLE (employee_id uuid, display_name text, worker_kind text, id_number text, full_days integer, half_days integer, sites jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT m.employee_id, m.display_name, m.worker_kind, m.id_number, m.full_days, m.half_days, m.sites
      FROM app.attendance_month(p_year, p_month, NULL) m
     WHERE m.cnss_number IS NULL AND (m.full_days <> 0 OR m.half_days <> 0)
  $$;

-- Internal: one CSV cell (quoted; a cell starting with = + - @ gets a leading ' against formulas).
CREATE FUNCTION app._csv_cell(p text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT '"' || replace(CASE WHEN coalesce(p, '') ~ '^[=+\-@]' THEN '''' || p ELSE coalesce(p, '') END, '"', '""') || '"'
  $$;
ALTER FUNCTION app._csv_cell(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._csv_cell(text) FROM PUBLIC;

-- attendance.approve. The month list as CSV for the accountant (header line + one line per worker).
-- Gross column empty without wages.view. Days, never contributions.
CREATE FUNCTION app.attendance_export_csv(p_year integer, p_month integer) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT concat_ws(E'\r\n',
             'Nom;CIN;N° CNSS;Type;Métier;Jours;Demi-journées;Heures sup. (min);Chantiers;Identité vérifiée;Brut (DH)',
             (SELECT string_agg(concat_ws(';',
                       app._csv_cell(m.display_name), app._csv_cell(m.id_number), app._csv_cell(m.cnss_number),
                       app._csv_cell(m.worker_kind), app._csv_cell(m.trade), m.full_days::text, m.half_days::text,
                       m.overtime_minutes::text,
                       app._csv_cell((SELECT string_agg(format('%s (%s j, %s dj)', x ->> 'name', x ->> 'fullDays', x ->> 'halfDays'), ', ')
                                        FROM jsonb_array_elements(m.sites) x)),
                       app._csv_cell(CASE m.identity_status WHEN 'approved' THEN 'oui' ELSE 'non' END),
                       coalesce(replace(to_char(m.gross_centimes / 100.0, 'FM9999999990.00'), '.', ','), '')), E'\r\n')
                FROM app.attendance_month(p_year, p_month, NULL) m)) || E'\r\n'
  $$;

-- employees.view. Workers for the office (E-10 group "Chantier"): kind, trade, CIN, CNSS, dates,
-- ID document, identity check status; pay basis and day rate only with wages.view.
CREATE FUNCTION app.workers_list() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_wages boolean;
  BEGIN
    PERFORM app.require_permission('employees.view');
    v_wages := app.has_permission('wages.view');
    RETURN coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', e.id, 'displayName', e.display_name, 'facePhotoPath', e.face_photo_path, 'active', e.active,
               'workerKind', e.worker_kind, 'trade', e.trade, 'idNumber', e.id_number, 'cnssNumber', e.cnss_number,
               'cnssState', e.cnss_state, 'hiredOn', e.hired_on, 'leftOn', e.left_on, 'idDocumentId', e.id_document_id,
               'identityStatus', coalesce((SELECT t.status::text FROM public.text_checks t
                                            WHERE t.company_id = e.company_id AND t.subject_type = 'worker_identity' AND t.subject_id = e.id
                                            ORDER BY t.subject_rev DESC LIMIT 1), 'none'),
               'payBasis', CASE WHEN v_wages THEN e.pay_basis END,
               'dayRateCentimes', CASE WHEN v_wages THEN e.day_rate_centimes END)
               ORDER BY e.active DESC, lower(e.display_name), e.id)
        FROM public.employees e WHERE e.company_id = app.current_company_id()), '[]'::jsonb);
  END
  $$;

-- text.check. One 'worker_identity' check for the Checker: the snapshot asked, the employee as it is
-- now (name, CIN, CNSS, face, ID document), contentChanged, selfApproved. Any other subject, another
-- company's id or an unknown id -> NULL. No rate, no pay.
CREATE FUNCTION app.worker_identity_check_get(p_check uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t public.text_checks%ROWTYPE;
    e public.employees%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('text.check');
    SELECT * INTO t FROM public.text_checks x
     WHERE x.company_id = app.current_company_id() AND x.id = p_check AND x.subject_type = 'worker_identity';
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    SELECT * INTO e FROM public.employees x WHERE x.company_id = t.company_id AND x.id = t.subject_id;
    RETURN jsonb_build_object(
      'id', t.id, 'employeeId', t.subject_id, 'subjectRev', t.subject_rev, 'status', t.status,
      'asked', jsonb_build_object('displayName', t.snapshot ->> 'display_name', 'idNumber', t.snapshot ->> 'id_number',
                                  'cnssNumber', t.snapshot ->> 'cnss_number', 'idDocumentId', t.snapshot ->> 'id_document_id'),
      'current', jsonb_build_object('displayName', e.display_name, 'idNumber', e.id_number, 'cnssNumber', e.cnss_number,
                                    'idDocumentId', e.id_document_id, 'facePhotoPath', e.face_photo_path),
      'contentChanged', jsonb_build_object('display_name', e.display_name, 'id_number', e.id_number, 'cnss_number', e.cnss_number,
                                           'id_document_id', e.id_document_id) IS DISTINCT FROM t.snapshot,
      'requestedBy', t.requested_by, 'requestedByName', (SELECT u.display_name FROM public.users u WHERE u.id = t.requested_by),
      'requestedAt', t.requested_at, 'decidedBy', t.decided_by,
      'decidedByName', (SELECT u.display_name FROM public.users u WHERE u.id = t.decided_by), 'decidedAt', t.decided_at,
      'selfApproved', t.decided_by IS NOT NULL
                      AND (t.decided_by = t.requested_by
                           OR EXISTS (SELECT 1 FROM public.worker_proposals w
                                       WHERE w.company_id = t.company_id AND w.employee_id = t.subject_id AND w.proposed_by = t.decided_by)));
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8b. Self-approval guard on worker_identity (Verdict C2a, fix 1)
-- ---------------------------------------------------------------------------------------------

-- text.check. 0076's body plus one branch: on a 'worker_identity' check, a caller who asked the
-- check or proposed the worker (worker_proposals.proposed_by for that employee) -> forbidden_role,
-- except the owner under app._owner_may_self_approve() (then flagged selfApproved by
-- app.worker_identity_check_get). The 'supplier_invoice' branch and the other subjects unchanged.
CREATE OR REPLACE FUNCTION app.decide_text_check(p_check_id uuid, p_approve boolean, p_note text DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status app.check_status;
    v_type text;
    v_subject uuid;
    v_requested_by uuid;
    v_me uuid;
  BEGIN
    PERFORM app.require_permission('text.check');
    SELECT c.status, c.subject_type, c.subject_id, c.requested_by INTO v_status, v_type, v_subject, v_requested_by
      FROM public.text_checks c
     WHERE c.company_id = app.current_company_id() AND c.id = p_check_id
       FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'waiting' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_approve IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_me := app.current_user_id();
    IF v_type = 'supplier_invoice'
       AND (v_requested_by = v_me
            OR EXISTS (SELECT 1 FROM public.supplier_invoices s
                        WHERE s.company_id = app.current_company_id() AND s.id = v_subject AND s.proposed_by = v_me))
       AND NOT (app.is_owner() AND app._owner_may_self_approve()) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF v_type = 'worker_identity'
       AND (v_requested_by = v_me
            OR EXISTS (SELECT 1 FROM public.worker_proposals w
                        WHERE w.company_id = app.current_company_id() AND w.employee_id = v_subject AND w.proposed_by = v_me))
       AND NOT (app.is_owner() AND app._owner_may_self_approve()) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    UPDATE public.text_checks
       SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END::app.check_status,
           decided_by = v_me, decided_at = now(), note = nullif(btrim(p_note), '')
     WHERE id = p_check_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.propose_worker_once(uuid, uuid, text, text, text, uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.accept_worker_proposal(uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.reject_worker_proposal(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.attendance_sheet_save_once(uuid, uuid, date, timestamptz, text, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.attendance_sheet_sign_once(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.attendance_sheet_validate(uuid) OWNER TO app_owner;
ALTER FUNCTION app.attendance_sheet_reject(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.correct_attendance_day_once(uuid, uuid, text, integer, integer, text) OWNER TO app_owner;
ALTER FUNCTION app.attendance_sheet_get(uuid, date) OWNER TO app_owner;
ALTER FUNCTION app.attendance_sheets_list(uuid, text[], date, date, integer) OWNER TO app_owner;
ALTER FUNCTION app.worker_proposals_list(uuid, text[]) OWNER TO app_owner;
ALTER FUNCTION app.attendance_month(integer, integer, uuid) OWNER TO app_owner;
ALTER FUNCTION app.workers_without_cnss(integer, integer) OWNER TO app_owner;
ALTER FUNCTION app.attendance_export_csv(integer, integer) OWNER TO app_owner;
ALTER FUNCTION app.workers_list() OWNER TO app_owner;
ALTER FUNCTION app.worker_identity_check_get(uuid) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.propose_worker_once(uuid, uuid, text, text, text, uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.accept_worker_proposal(uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.reject_worker_proposal(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.attendance_sheet_save_once(uuid, uuid, date, timestamptz, text, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.attendance_sheet_sign_once(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.attendance_sheet_validate(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.attendance_sheet_reject(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.correct_attendance_day_once(uuid, uuid, text, integer, integer, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.attendance_sheet_get(uuid, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.attendance_sheets_list(uuid, text[], date, date, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.worker_proposals_list(uuid, text[]) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.attendance_month(integer, integer, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.workers_without_cnss(integer, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.attendance_export_csv(integer, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.workers_list() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.worker_identity_check_get(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.propose_worker_once(uuid, uuid, text, text, text, uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.accept_worker_proposal(uuid, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.reject_worker_proposal(uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.attendance_sheet_save_once(uuid, uuid, date, timestamptz, text, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.attendance_sheet_sign_once(uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.attendance_sheet_validate(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.attendance_sheet_reject(uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.correct_attendance_day_once(uuid, uuid, text, integer, integer, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.attendance_sheet_get(uuid, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.attendance_sheets_list(uuid, text[], date, date, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.worker_proposals_list(uuid, text[]) TO app_user;
GRANT EXECUTE ON FUNCTION app.attendance_month(integer, integer, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.workers_without_cnss(integer, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.attendance_export_csv(integer, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.workers_list() TO app_user;
GRANT EXECUTE ON FUNCTION app.worker_identity_check_get(uuid) TO app_user;
