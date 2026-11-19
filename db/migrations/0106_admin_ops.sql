-- 0106: server ops of the admin screens (Contacts / Employés / Paramètres, W12 gaps files P-00 / E-00).
-- REVIEW STOP: personal data (faces), legal identity of the company, phone codes.
--
-- 1. Company legal details (P-21). company_legal_details gains trade_register_city (the court city of
--    the RC: "RC 12345 Casablanca"). app.set_company_legal_details (0024) is restated with that one
--    key added (same rules: a real change bumps legal_rev and opens the Checker's company_legal
--    check; audit trigger of 0024 unchanged). New:
--      app.company_legal_get()             company.edit (owner / admin template). Every field, the
--                                          capital as centimes when it is in the server's own format,
--                                          legal_rev and the Checker state of that revision.
--      app.company_set_legal_details(p)    company.edit. Moroccan shapes checked HERE (the contract
--                                          checks them too, for the field message):
--        ice 15 digits (invalid_ice, app.is_valid_ice), tax_id (IF) 6..10 digits, trade_register (RC)
--        1..10 digits with its city (a call that sets an RC without a city -> invalid_event),
--        cnss_number 7..10 digits, professional_tax (patente / TP) 5..12 digits, bank_account (RIB)
--        24 digits, legal_form one of the forms of Moroccan law below, capital_centimes an integer
--        0..10^15 (invalid_amount) written as text "100 000 DH" / "100 000,50 DH" into capital_text
--        (no *_centimes column: the row is printed on every document and readable by every member),
--        email / phone / names / address with a length and a plain shape. Spaces in the numbers are
--        removed. [Verify with the accountant: exact lengths of IF / CNSS / TP.]
--    No client event: the write is replay-safe by nature (the same values again = the same revision,
--    nothing written).
-- 2. people.rename / people.set_face: app.rename_member(user, name), app.set_member_face(user, path).
--    Owner or users.manage within the 0039 limits (never on an owner, never on a stronger account),
--    never a person who is also in another company (users rows are global: other_company, as 0041's
--    PIN reset). The face must be a file of kind 'face' of the company (invalid_event otherwise); a
--    shop account has no face (invalid_event). Same value again = nothing written. auth.events kinds
--    member_renamed, face_changed.
-- 3. files kind 'face' (images only, 5 MB, never encrypted; counted with the photos). Readable ONLY by
--    the person whose face it is (users.face_photo_path, or an employee linked to him) and by roles
--    that see staff records: employees.view or users.manage (the owner holds both), and by the
--    company's shop / site phone account (its picker shows the workers' faces). A member with
--    catalogue rights only, the uploader himself without those codes, another company: 404. app._face_file_visible
--    (definer) is the one rule, used by files_select (restated: the 0064 policy + the face branch).
--    app.register_file (7 arguments) is rewritten in place (its own current body, the kind list
--    replaced once, count checked; rule of 0080). The file route serves a face with no-store.
--    Existing faces stay what they were (kind catalog): nothing is moved.
-- 4. workers.list: siteId / siteName / siteLastDay = the chantier of the worker's latest roll-call
--    row (present or half day, not reversed), only when the caller may see that site
--    (app.can_see_site), else the three are null. app.workers_list restated (0080 body + 3 keys).
-- 5. Phone codes: auth.enrolments gains cancelled_at / cancelled_by.
--      app.list_enrolments()       owner / users.manage. Codes still usable (not used, not expired,
--                                  not cancelled): who for, label, by whom, when, until when,
--                                  manageable. NEVER the code or its hash.
--      app.cancel_enrolment(id)    owner / users.manage covering the person (forbidden_role). Another
--                                  company's or an unknown id -> not_found; already used ->
--                                  invalid_transition; already cancelled or expired -> nothing
--                                  (replay-safe). Sets expires_at to now: auth.redeem_enrolment
--                                  (unchanged) refuses it. auth.events kind enrolment_cancelled.
-- Nothing here touches devices.kind or connectors (0098, MCP branch).

-- ---------------------------------------------------------------------------------------------
-- 1. Company legal details
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.company_legal_details ADD COLUMN trade_register_city text;

-- 0024's body, the key trade_register_city added (list, insert, update). Nothing else changed.
CREATE OR REPLACE FUNCTION app.set_company_legal_details(p_details jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    keys constant text[] := ARRAY['legal_name', 'legal_form', 'capital_text', 'ice', 'tax_id', 'trade_register',
                                  'trade_register_city', 'professional_tax', 'cnss_number', 'address', 'city', 'phone',
                                  'email', 'bank_name', 'bank_account'];
    v_company uuid;
    v_rev integer;
    v_old jsonb;
    v_new jsonb;
    k text;
  BEGIN
    PERFORM app.require_permission('company.edit');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p_details, keys);

    SELECT to_jsonb(d), d.legal_rev INTO v_old, v_rev
      FROM public.company_legal_details d WHERE d.company_id = v_company FOR UPDATE;
    IF v_old IS NULL THEN
      v_rev := 0;
      v_old := (SELECT jsonb_object_agg(x, NULL) FROM unnest(keys) AS x);
    ELSE
      v_old := (SELECT jsonb_object_agg(x, v_old -> x) FROM unnest(keys) AS x);
    END IF;

    v_new := v_old;
    FOR k IN SELECT jsonb_object_keys(p_details) LOOP
      v_new := jsonb_set(v_new, ARRAY[k], coalesce(to_jsonb(app._j_text(p_details, k)), 'null'::jsonb));
    END LOOP;
    IF v_new ->> 'ice' IS NOT NULL AND NOT app.is_valid_ice(v_new ->> 'ice') THEN
      RAISE EXCEPTION 'invalid_ice';
    END IF;
    IF v_new = v_old THEN
      RETURN v_rev;
    END IF;

    v_rev := v_rev + 1;
    INSERT INTO public.company_legal_details AS d (
      company_id, legal_name, legal_form, capital_text, ice, tax_id, trade_register, trade_register_city, professional_tax,
      cnss_number, address, city, phone, email, bank_name, bank_account, legal_rev, updated_by, updated_at
    ) VALUES (
      v_company, v_new ->> 'legal_name', v_new ->> 'legal_form', v_new ->> 'capital_text', v_new ->> 'ice',
      v_new ->> 'tax_id', v_new ->> 'trade_register', v_new ->> 'trade_register_city', v_new ->> 'professional_tax',
      v_new ->> 'cnss_number', v_new ->> 'address', v_new ->> 'city', v_new ->> 'phone', v_new ->> 'email',
      v_new ->> 'bank_name', v_new ->> 'bank_account', v_rev, app.current_user_id(), now()
    )
    ON CONFLICT (company_id) DO UPDATE SET
      legal_name = excluded.legal_name, legal_form = excluded.legal_form, capital_text = excluded.capital_text,
      ice = excluded.ice, tax_id = excluded.tax_id, trade_register = excluded.trade_register,
      trade_register_city = excluded.trade_register_city,
      professional_tax = excluded.professional_tax, cnss_number = excluded.cnss_number,
      address = excluded.address, city = excluded.city, phone = excluded.phone, email = excluded.email,
      bank_name = excluded.bank_name, bank_account = excluded.bank_account, legal_rev = excluded.legal_rev,
      updated_by = excluded.updated_by, updated_at = excluded.updated_at;

    PERFORM app._open_text_check('company_legal', v_company, v_rev, v_new);
    RETURN v_rev;
  END
  $$;

-- The legal forms of Moroccan law offered on the form (the printed text). [Verify with the accountant.]
CREATE FUNCTION app._legal_forms() RETURNS text[]
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT ARRAY['SARL', 'SARL AU', 'SA', 'SAS', 'SNC', 'SCS', 'SCA', 'GIE', 'Entreprise individuelle',
                 'Auto-entrepreneur', 'Coopérative', 'Association']
  $$;

-- Capital as printed: "100 000 DH", "100 000,50 DH" (groups of three with a space, comma decimals).
CREATE FUNCTION app._capital_text(p_centimes bigint) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT regexp_replace((p_centimes / 100)::text, '(\d)(?=(\d{3})+$)', '\1 ', 'g')
           || CASE WHEN p_centimes % 100 = 0 THEN '' ELSE ',' || lpad((p_centimes % 100)::text, 2, '0') END
           || ' DH'
  $$;

-- The way back, only for text in that exact format (anything typed before 0106 -> NULL).
CREATE FUNCTION app._capital_centimes(p_text text) RETURNS bigint
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE
             WHEN p_text ~ '^[0-9]{1,3}( [0-9]{3}){0,4}(,[0-9]{2})? DH$' THEN
               replace(split_part(replace(p_text, ' DH', ''), ',', 1), ' ', '')::bigint * 100
               + coalesce(nullif(split_part(replace(p_text, ' DH', ''), ',', 2), '')::bigint, 0)
           END
  $$;

-- company.edit. One row: every field (null when never set), capitalCentimes (null when the stored text
-- is not the server's format), legalRev (0 = never saved) and checkStatus of that revision
-- (none / waiting / approved / rejected / superseded).
CREATE FUNCTION app.company_legal_get() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    d public.company_legal_details%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('company.edit');
    c := app.current_company_id();
    SELECT * INTO d FROM public.company_legal_details x WHERE x.company_id = c;
    RETURN jsonb_build_object(
      'legalName', d.legal_name, 'legalForm', d.legal_form, 'capitalText', d.capital_text,
      'capitalCentimes', app._capital_centimes(d.capital_text), 'ice', d.ice, 'taxId', d.tax_id,
      'tradeRegister', d.trade_register, 'tradeRegisterCity', d.trade_register_city,
      'professionalTax', d.professional_tax, 'cnssNumber', d.cnss_number, 'address', d.address, 'city', d.city,
      'phone', d.phone, 'email', d.email, 'bankName', d.bank_name, 'bankAccount', d.bank_account,
      'legalRev', coalesce(d.legal_rev, 0),
      'checkStatus', coalesce((SELECT t.status::text FROM public.text_checks t
                                WHERE t.company_id = c AND t.subject_type = 'company_legal' AND t.subject_id = c
                                  AND t.subject_rev = d.legal_rev), 'none'),
      'updatedAt', d.updated_at);
  END
  $$;

-- company.edit. Keys (snake case, each optional; null clears; absent keeps): legal_name, legal_form,
-- capital_centimes, ice, tax_id, trade_register, trade_register_city, professional_tax, cnss_number,
-- address, city, phone, email, bank_name, bank_account. Checks the shapes, then writes through
-- app.set_company_legal_details (revision + Checker check). Returns the revision.
CREATE FUNCTION app.company_set_legal_details(p jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    keys constant text[] := ARRAY['legal_name', 'legal_form', 'capital_centimes', 'ice', 'tax_id', 'trade_register',
                                  'trade_register_city', 'professional_tax', 'cnss_number', 'address', 'city', 'phone',
                                  'email', 'bank_name', 'bank_account'];
    -- digits only, spaces removed first: key -> pattern
    digits constant jsonb := jsonb_build_object(
      'ice', '^[0-9]{15}$', 'tax_id', '^[0-9]{6,10}$', 'trade_register', '^[0-9]{1,10}$',
      'cnss_number', '^[0-9]{7,10}$', 'professional_tax', '^[0-9]{5,12}$', 'bank_account', '^[0-9]{24}$');
    -- free text: key -> max length
    texts constant jsonb := jsonb_build_object(
      'legal_name', 200, 'trade_register_city', 60, 'address', 300, 'city', 80, 'bank_name', 100);
    v_out jsonb := '{}'::jsonb;
    v text;
    v_cap bigint;
    k text;
  BEGIN
    PERFORM app.require_permission('company.edit');
    PERFORM app._json_keys(p, keys);
    FOR k IN SELECT jsonb_object_keys(p) LOOP
      IF k = 'capital_centimes' THEN
        IF jsonb_typeof(p -> k) = 'null' THEN
          v_out := v_out || jsonb_build_object('capital_text', NULL);
        ELSE
          v_cap := app._j_bigint(p, k);
          IF v_cap < 0 OR v_cap > 1000000000000000 THEN
            RAISE EXCEPTION 'invalid_amount';
          END IF;
          v_out := v_out || jsonb_build_object('capital_text', app._capital_text(v_cap));
        END IF;
        CONTINUE;
      END IF;
      v := app._j_text(p, k);
      IF v IS NOT NULL THEN
        IF digits ? k THEN
          v := regexp_replace(v, '\s', '', 'g');
          IF v !~ (digits ->> k) THEN
            IF k = 'ice' THEN
              RAISE EXCEPTION 'invalid_ice';
            END IF;
            RAISE EXCEPTION 'invalid_event';
          END IF;
        ELSIF texts ? k THEN
          IF length(v) > (texts ->> k)::integer OR v ~ '[\x01-\x1f]' THEN
            RAISE EXCEPTION 'invalid_event';
          END IF;
        ELSIF k = 'legal_form' THEN
          IF NOT (v = ANY (app._legal_forms())) THEN
            RAISE EXCEPTION 'invalid_event';
          END IF;
        ELSIF k = 'phone' THEN
          v := regexp_replace(v, '[\s.-]', '', 'g');
          IF v !~ '^\+?[0-9]{9,15}$' THEN
            RAISE EXCEPTION 'invalid_event';
          END IF;
        ELSIF k = 'email' THEN
          IF length(v) > 120 OR v !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
            RAISE EXCEPTION 'invalid_event';
          END IF;
        END IF;
      END IF;
      v_out := v_out || jsonb_build_object(k, v);
    END LOOP;
    -- An RC is always printed with its city.
    IF (p ? 'trade_register' OR p ? 'trade_register_city')
       AND (CASE WHEN p ? 'trade_register' THEN v_out ->> 'trade_register'
                 ELSE (SELECT d.trade_register FROM public.company_legal_details d WHERE d.company_id = app.current_company_id()) END) IS NOT NULL
       AND (CASE WHEN p ? 'trade_register_city' THEN v_out ->> 'trade_register_city'
                 ELSE (SELECT d.trade_register_city FROM public.company_legal_details d WHERE d.company_id = app.current_company_id()) END) IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN app.set_company_legal_details(v_out);
  END
  $$;

ALTER FUNCTION app._legal_forms() OWNER TO app_owner;
ALTER FUNCTION app._capital_text(bigint) OWNER TO app_owner;
ALTER FUNCTION app._capital_centimes(text) OWNER TO app_owner;
ALTER FUNCTION app.company_legal_get() OWNER TO app_owner;
ALTER FUNCTION app.company_set_legal_details(jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._legal_forms() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._capital_text(bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._capital_centimes(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.company_legal_get() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.company_set_legal_details(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.company_legal_get() TO app_user;
GRANT EXECUTE ON FUNCTION app.company_set_legal_details(jsonb) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. auth.events kinds, enrolment cancel columns
-- ---------------------------------------------------------------------------------------------

ALTER TABLE auth.events DROP CONSTRAINT events_kind_check;
ALTER TABLE auth.events ADD CONSTRAINT events_kind_check CHECK (kind IN (
  'enrolment_created', 'device_enrolled', 'pin_set', 'locked', 'unlocked', 'device_revoked',
  'member_created', 'shop_account_created', 'member_deactivated', 'member_reactivated', 'pin_reset', 'role_assigned',
  'member_renamed', 'face_changed', 'enrolment_cancelled'));

ALTER TABLE auth.enrolments ADD COLUMN cancelled_at timestamptz;
ALTER TABLE auth.enrolments ADD COLUMN cancelled_by uuid;
ALTER TABLE auth.enrolments ADD CONSTRAINT enrolments_cancelled_check
  CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL) AND (cancelled_at IS NULL OR used_at IS NULL));
ALTER TABLE auth.enrolments ADD CONSTRAINT enrolments_cancelled_by_fkey
  FOREIGN KEY (company_id, cancelled_by) REFERENCES public.memberships (company_id, user_id);

-- ---------------------------------------------------------------------------------------------
-- 3. files kind 'face'
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.files DROP CONSTRAINT files_kind_check;
ALTER TABLE public.files ADD CONSTRAINT files_kind_check CHECK (kind IN ('catalog', 'material', 'document', 'drive', 'face'));
ALTER TABLE public.files ADD CONSTRAINT files_face_plain CHECK (kind <> 'face' OR (enc = 'none' AND mime IN ('image/jpeg', 'image/png', 'image/webp')));

-- Rewrite in place (rule of 0080): the 7-argument register_file's own current body, the kind list
-- replaced exactly once. Face files then follow the photo rules (images, 5 MB, plain, photo caps).
DO $$
DECLARE
  fn regprocedure := to_regprocedure('app.register_file(uuid,text,text,integer,text,text,uuid)');
  def text;
  n integer;
  pat constant text := 'p_kind NOT IN \(''catalog'', ''material'', ''document'', ''drive''\)';
BEGIN
  IF fn IS NULL THEN
    RAISE EXCEPTION '0106: register_file (7 arguments) not found';
  END IF;
  def := pg_get_functiondef(fn);
  SELECT count(*) INTO n FROM regexp_matches(def, pat, 'g');
  IF n <> 1 THEN
    RAISE EXCEPTION '0106: register_file has % kind lists, expected exactly 1', n;
  END IF;
  EXECUTE regexp_replace(def, pat, 'p_kind NOT IN (''catalog'', ''material'', ''document'', ''drive'', ''face'')');
END
$$;

-- The one rule for a face file: the person whose face it is (as a member: users.face_photo_path; as
-- a worker linked to his login: employees.face_photo_path), employees.view / users.manage, or the
-- company's shop / site phone account (an active shop account member of this company).
CREATE FUNCTION app._face_file_visible(p_file uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.current_company_id() IS NOT NULL
       AND (app.has_permission('employees.view')
            OR app.has_permission('users.manage')
            -- The shop / site phone of the company (shared device account): its picker shows the
            -- workers' faces so people who cannot read tap their own.
            OR EXISTS (SELECT 1 FROM public.users u
                         JOIN public.memberships m ON m.user_id = u.id AND m.company_id = app.current_company_id() AND m.active
                        WHERE u.id = app.current_user_id() AND u.is_shop_account AND u.active)
            OR EXISTS (SELECT 1 FROM public.users u
                        WHERE u.id = app.current_user_id() AND u.face_photo_path = 'file:' || p_file::text)
            OR EXISTS (SELECT 1 FROM public.employees e
                        WHERE e.company_id = app.current_company_id() AND e.user_id = app.current_user_id()
                          AND e.face_photo_path = 'file:' || p_file::text))
  $$;
ALTER FUNCTION app._face_file_visible(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._face_file_visible(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._face_file_visible(uuid) TO app_user;

-- files_select: 0064's policy + the face branch.
DROP POLICY files_select ON public.files;
CREATE POLICY files_select ON public.files FOR SELECT TO app_user
  USING (
    company_id = (SELECT app.current_company_id())
    AND (
      kind IN ('catalog', 'material')
      OR (kind = 'document' AND ((SELECT app.has_permission('purchases.view'))
                                 OR (SELECT app.has_permission('sales.view'))
                                 OR (SELECT app.has_permission('expenses.view'))))
      OR (kind = 'drive' AND EXISTS (SELECT 1 FROM public.drive_document_versions v
                                      WHERE v.company_id = files.company_id AND v.file_id = files.id))
      OR (kind = 'face' AND app._face_file_visible(id))
    )
  );

-- ---------------------------------------------------------------------------------------------
-- 4. People: rename, face
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.rename_member(p_user_id uuid, p_display_name text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
    v_name text := btrim(p_display_name);
    v_shop boolean;
  BEGIN
    IF v_name IS NULL OR v_name = '' OR v_name ~ '[\x01-\x1f]' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._guard_person(v_company, p_user_id);
    PERFORM app._refuse_other_company(v_company, p_user_id);
    SELECT u.is_shop_account INTO v_shop FROM public.users u WHERE u.id = p_user_id FOR UPDATE;
    -- Same limits as at creation (0039): 80 for a person, 60 for the shop phone's label.
    IF length(v_name) > (CASE WHEN v_shop THEN 60 ELSE 80 END) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.users u SET display_name = v_name WHERE u.id = p_user_id AND u.display_name IS DISTINCT FROM v_name;
    IF FOUND THEN
      PERFORM auth._event_by(v_company, p_user_id, NULL, 'member_renamed', NULL);
    END IF;
  END
  $$;

CREATE FUNCTION app.set_member_face(p_user_id uuid, p_face_photo_path text) RETURNS void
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
                    WHERE f.company_id = v_company AND f.id = substr(v_path, 6)::uuid AND f.kind = 'face') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.users u SET face_photo_path = v_path WHERE u.id = p_user_id AND u.face_photo_path IS DISTINCT FROM v_path;
    IF FOUND THEN
      PERFORM auth._event_by(v_company, p_user_id, NULL, 'face_changed', NULL);
    END IF;
  END
  $$;

ALTER FUNCTION app.rename_member(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.set_member_face(uuid, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.rename_member(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_member_face(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rename_member(uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_member_face(uuid, text) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 5. workers.list with the worker's current chantier
-- ---------------------------------------------------------------------------------------------

-- 0080's body + siteId / siteName / siteLastDay (latest live roll-call row present or half day, of
-- any sheet; null when none or when the caller may not see that site).
CREATE OR REPLACE FUNCTION app.workers_list() RETURNS jsonb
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
               'dayRateCentimes', CASE WHEN v_wages THEN e.day_rate_centimes END,
               'siteId', CASE WHEN s.seen THEN s.project_id END,
               'siteName', CASE WHEN s.seen THEN s.name END,
               'siteLastDay', CASE WHEN s.seen THEN s.work_date END)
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

-- ---------------------------------------------------------------------------------------------
-- 6. Phone codes: list, cancel
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.list_enrolments()
  RETURNS TABLE (id uuid, for_user_id uuid, for_name text, is_shop boolean, label text, created_by uuid,
                 created_by_name text, created_at timestamptz, expires_at timestamptz, manageable boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app._require_user_admin();
  BEGIN
    RETURN QUERY
      SELECT en.id, en.for_user_id, u.display_name, en.is_shop, en.device_label, en.created_by, b.display_name,
             en.created_at, en.expires_at, app._covers_role(v_company, m.role_id)
        FROM auth.enrolments en
        JOIN public.memberships m ON m.company_id = en.company_id AND m.user_id = en.for_user_id
        JOIN public.users u ON u.id = en.for_user_id
        LEFT JOIN public.users b ON b.id = en.created_by
       WHERE en.company_id = v_company AND en.used_at IS NULL AND en.cancelled_at IS NULL AND en.expires_at > now()
       ORDER BY en.created_at DESC, en.id;
  END
  $$;

CREATE FUNCTION app.cancel_enrolment(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
    e auth.enrolments%ROWTYPE;
    v_role uuid;
  BEGIN
    SELECT * INTO e FROM auth.enrolments x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT m.role_id INTO v_role FROM public.memberships m WHERE m.company_id = v_company AND m.user_id = e.for_user_id;
    IF NOT app._covers_role(v_company, v_role) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF e.used_at IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF e.cancelled_at IS NOT NULL OR e.expires_at <= now() THEN
      RETURN;
    END IF;
    UPDATE auth.enrolments x SET cancelled_at = now(), cancelled_by = app.current_user_id(), expires_at = now()
     WHERE x.id = e.id;
    PERFORM auth._event_by(v_company, e.for_user_id, NULL, 'enrolment_cancelled', NULL);
  END
  $$;

ALTER FUNCTION app.list_enrolments() OWNER TO app_owner;
ALTER FUNCTION app.cancel_enrolment(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.list_enrolments() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.cancel_enrolment(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_enrolments() TO app_user;
GRANT EXECUTE ON FUNCTION app.cancel_enrolment(uuid) TO app_user;
