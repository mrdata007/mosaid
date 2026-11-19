-- 0150: Gemini rights review (feature/plan-4b-web, 2026-11-18), the confirmed High findings.
-- Triage: docs/reviews/feature-plan-4b-web-2026-11-18-gemini-rights-triage.md. Each function below is
-- the LIVE body (file named on its comment) restated with CREATE OR REPLACE (owner, grants, SECURITY
-- DEFINER and search_path kept) plus the one change named. Test: db/test/gemini-rights-highs.test.ts.
--
-- H1a app._covers_role: a non-owner users.manage holder no longer covers a role holding users.manage.
--     So he cannot reset the PIN, unlock, make a phone code for, deactivate, move or revoke the phones
--     of a peer admin, cannot create an admin, cannot give the admin role (list_assignable_roles
--     follows). The owner manages admins. [Tightens the Claude-set limits of DECISIONS 2026-11-17
--     "like Google Admin"; not yet recorded in DECISIONS.md, waits for Ali.]
-- H1b app.set_discount_limit: a non-owner sets a limit only on a person / role he covers, and never
--     above his own limit (app.my_max_discount_bp). The owner is not capped.
-- H3a app.save_employee: an identity change of a worker already checked (identity_rev > 0) opens a new
--     Checker check even when the CIN and CNSS were both cleared (the old approval was left standing).
-- H3b app.tender_requirement_save: switching a paper to / from "not applicable" is a new bid revision
--     (the approved bid no longer covers it).
-- H3c app.tender_update: a change of nature (part of the Checker snapshot) is a new bid revision.
-- H3d app.guarantee_save: a changed amount reason (in the Checker snapshot), or a replaced / removed
--     bank scan, re-opens the guarantee check. Attaching the first scan does not.
-- H4  app.save_location: an existing site store (kind 'site') is refused (forbidden_role) unless the
--     caller holds sites.manage and sees that site; before, an update without 'kind' renamed or
--     deactivated it with catalog.edit alone. (Site reads: the money-stock fix, 0141.)
-- H5  app.drive_set_folder_access: a non-owner drive.manage holder may not set the rules of a folder
--     where his own level is 'none' (RH / Marchés roots without employees.edit / tenders.view, a folder
--     closed to his role), and the new rules may not raise his own role's level there.
-- H6  app.timesheet_validate: a non-owner never validates a draft line of his own employee record.
--
-- Not changed here (see the triage): the self-approval of company_legal / customer / supplier /
-- invoice checks (Ali 2026-11-17, "Checker may approve what they entered themselves (pilot)"), the
-- bill hash without receipt_line_id / project_id (0075 header 3, and achats holds stock.post anyway),
-- the Drive Chantiers tree under the plain Drive rules (0079 header 4).


-- H1a. 0039 body + one condition: a role holding users.manage is covered by the owner only.
CREATE OR REPLACE FUNCTION app._covers_role(p_company uuid, p_role_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.is_owner() OR EXISTS (
      SELECT 1 FROM public.company_roles r
       WHERE r.company_id = p_company AND r.id = p_role_id AND NOT r.is_owner
         AND NOT EXISTS (
           SELECT 1 FROM public.role_permissions rp
            WHERE rp.company_id = r.company_id AND rp.role_id = r.id AND rp.permission_code = 'users.manage')
         AND NOT EXISTS (
           SELECT 1 FROM public.role_permissions rp
            WHERE rp.company_id = r.company_id AND rp.role_id = r.id
              AND NOT (rp.permission_code = ANY (app.my_permissions()))))
  $$;

-- H1b. 0089 body + one guard.
CREATE OR REPLACE FUNCTION app.set_discount_limit(p_role_id uuid, p_user_id uuid, p_bp integer) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_owner_role boolean;
    v_role uuid;
  BEGIN
    PERFORM app.require_permission('pricelists.manage');
    v_company := app.current_company_id();
    IF (p_role_id IS NULL) = (p_user_id IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_bp IS NOT NULL AND (p_bp < 0 OR p_bp > 10000) THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_role_id IS NOT NULL THEN
      SELECT r.is_owner, r.id INTO v_owner_role, v_role FROM public.company_roles r
       WHERE r.company_id = v_company AND r.id = p_role_id FOR UPDATE;
    ELSE
      SELECT r.is_owner, r.id INTO v_owner_role, v_role FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
       WHERE m.company_id = v_company AND m.user_id = p_user_id FOR UPDATE OF m;
    END IF;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_owner_role THEN
      RAISE EXCEPTION 'owner_role_locked';
    END IF;
    IF NOT app.is_owner() AND (
         p_user_id = app.current_user_id()
         OR (p_role_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.memberships m
                                               WHERE m.company_id = v_company AND m.user_id = app.current_user_id() AND m.role_id = p_role_id))) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    -- 0150 (H1b): a non-owner sets limits only on people / roles he covers (app._covers_role: no
    -- code he lacks, no users.manage) and never above his own limit.
    IF NOT app.is_owner() AND (NOT app._covers_role(v_company, v_role)
                               OR (p_bp IS NOT NULL AND p_bp > app.my_max_discount_bp())) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;

    IF p_bp IS NULL THEN
      DELETE FROM public.discount_limits d
       WHERE d.company_id = v_company AND (d.role_id = p_role_id OR d.user_id = p_user_id);
      RETURN;
    END IF;
    UPDATE public.discount_limits d SET max_discount_bp = p_bp, updated_by = app.current_user_id(), updated_at = now()
     WHERE d.company_id = v_company AND (d.role_id = p_role_id OR d.user_id = p_user_id)
       AND d.max_discount_bp <> p_bp;
    IF NOT EXISTS (SELECT 1 FROM public.discount_limits d WHERE d.company_id = v_company AND (d.role_id = p_role_id OR d.user_id = p_user_id)) THEN
      INSERT INTO public.discount_limits (company_id, role_id, user_id, max_discount_bp, updated_by)
      VALUES (v_company, p_role_id, p_user_id, p_bp, app.current_user_id());
    END IF;
  END
  $$;

-- H3a. 0080 body, one condition widened.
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
    -- 0150 (H3a): also when a checked identity loses its numbers (identity_rev > 0), so an old
    -- approval never stays the latest word on a changed identity.
    IF (e.id_number IS NOT NULL OR e.cnss_number IS NOT NULL OR e.identity_rev > 0) AND v_after IS DISTINCT FROM v_before THEN
      PERFORM app._open_worker_identity_check(v_id);
    END IF;
    RETURN v_id;
  END
  $$;

-- H3b. 0068 body; not_applicable joins the fields that make a new bid revision.
CREATE OR REPLACE FUNCTION app.tender_requirement_save(p_tender uuid, p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    t public.tenders%ROWTYPE;
    r public.tender_requirements%ROWTYPE;
    o public.tender_requirements%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    t := app._tender_locked(p_tender);
    PERFORM app._tender_require_open(t.stage);
    PERFORM app._json_keys(p_fields, ARRAY['lot_id', 'envelope', 'label', 'asked_from', 'doc_type', 'marked_ready', 'not_applicable']);
    IF p_id IS NULL THEN
      r.id := gen_random_uuid();
      r.asked_from := 'tous';
      r.marked_ready := false;
      r.not_applicable := false;
    ELSE
      SELECT * INTO r FROM public.tender_requirements x WHERE x.company_id = c AND x.tender_id = t.id AND x.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    o := r;
    IF p_fields ? 'lot_id' THEN
      r.lot_id := app._j_uuid(p_fields, 'lot_id');
      IF r.lot_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.tender_lots l WHERE l.tender_id = t.id AND l.id = r.lot_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    IF p_fields ? 'envelope' THEN r.envelope := app._j_text(p_fields, 'envelope'); END IF;
    IF p_fields ? 'label' THEN r.label := app._j_text(p_fields, 'label'); END IF;
    IF p_fields ? 'asked_from' THEN r.asked_from := app._j_text(p_fields, 'asked_from'); END IF;
    IF p_fields ? 'doc_type' THEN r.doc_type := app._j_text(p_fields, 'doc_type'); END IF;
    IF p_fields ? 'marked_ready' THEN r.marked_ready := app._j_bool(p_fields, 'marked_ready'); END IF;
    IF p_fields ? 'not_applicable' THEN r.not_applicable := app._j_bool(p_fields, 'not_applicable'); END IF;
    IF r.envelope IS NULL OR r.envelope NOT IN ('administratif', 'technique', 'additif', 'offre_technique', 'offre_financiere')
       OR r.label IS NULL OR length(r.label) > 300 OR r.asked_from IS NULL OR r.asked_from NOT IN ('tous', 'attributaire')
       OR (r.doc_type IS NOT NULL AND r.doc_type !~ '^[a-z][a-z0-9_]{0,39}$')
       OR r.marked_ready IS NULL OR r.not_applicable IS NULL OR (r.marked_ready AND r.doc_type IS NOT NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_id IS NULL THEN
      INSERT INTO public.tender_requirements (id, company_id, tender_id, lot_id, envelope, label, asked_from, doc_type, marked_ready,
                                              not_applicable, position)
      VALUES (r.id, c, t.id, r.lot_id, r.envelope, r.label, r.asked_from, r.doc_type, r.marked_ready, r.not_applicable,
              coalesce((SELECT max(x.position) FROM public.tender_requirements x WHERE x.tender_id = t.id), 0) + 1);
    ELSE
      UPDATE public.tender_requirements
         SET lot_id = r.lot_id, envelope = r.envelope, label = r.label, asked_from = r.asked_from, doc_type = r.doc_type,
             marked_ready = r.marked_ready, not_applicable = r.not_applicable
       WHERE id = r.id
         AND (lot_id, envelope, label, asked_from, doc_type, marked_ready, not_applicable)
             IS DISTINCT FROM (r.lot_id, r.envelope, r.label, r.asked_from, r.doc_type, r.marked_ready, r.not_applicable);
    END IF;
    IF p_id IS NULL OR (r.lot_id, r.envelope, r.label, r.asked_from, r.doc_type, r.not_applicable)
                       IS DISTINCT FROM (o.lot_id, o.envelope, o.label, o.asked_from, o.doc_type, o.not_applicable) THEN
      PERFORM app._tender_touch(t.id);
    END IF;
    RETURN r.id;
  END
  $$;

-- H3c. 0068 body; a nature change bumps bid_rev as well.
CREATE OR REPLACE FUNCTION app.tender_update(p_tender uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_nature text;
    v_changed boolean;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    v_nature := (app._tender_locked(p_tender)).nature;
    v_changed := app._tender_apply_fields(p_tender, p_fields);
    IF v_changed OR (SELECT t.nature FROM public.tenders t WHERE t.id = p_tender) IS DISTINCT FROM v_nature THEN
      PERFORM app._tender_touch(p_tender);
    END IF;
  END
  $$;

-- H3d. 0068 body; amount_reason and a replaced or removed scan re-open the check.
CREATE OR REPLACE FUNCTION app.guarantee_save(p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    g public.guarantees%ROWTYPE;
    o public.guarantees%ROWTYPE;
    t public.tenders%ROWTYPE;
    v_rule bigint;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    PERFORM app._json_keys(p_fields, ARRAY['tender_id', 'lot_id', 'form', 'bank', 'reference', 'amount_centimes', 'amount_reason',
                                           'issued_on', 'expected_release_on', 'document_id', 'status']);
    IF p_id IS NULL THEN
      g.tender_id := app._j_uuid(p_fields, 'tender_id');
      IF g.tender_id IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      t := app._tender_locked(g.tender_id);
      g.id := gen_random_uuid();
      g.company_id := c;
      g.kind := 'provisoire';
      g.form := 'caution_bancaire';
      g.status := 'a_constituer';
      g.lot_id := app._j_uuid(p_fields, 'lot_id');
      IF g.lot_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.tender_lots l WHERE l.tender_id = t.id AND l.id = g.lot_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    ELSE
      IF p_fields ? 'tender_id' OR p_fields ? 'lot_id' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT x.tender_id INTO g.tender_id FROM public.guarantees x WHERE x.company_id = c AND x.id = p_id;
      IF g.tender_id IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      t := app._tender_locked(g.tender_id);
      SELECT * INTO g FROM public.guarantees x WHERE x.id = p_id FOR UPDATE;
      IF g.status NOT IN ('a_constituer', 'active') THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
    END IF;
    IF t.stage IN ('perdu', 'annule') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    o := g;
    IF p_fields ? 'form' THEN g.form := app._j_text(p_fields, 'form'); END IF;
    IF p_fields ? 'bank' THEN g.bank := app._j_text(p_fields, 'bank'); END IF;
    IF p_fields ? 'reference' THEN g.reference := app._j_text(p_fields, 'reference'); END IF;
    IF p_fields ? 'amount_centimes' THEN g.amount_centimes := app._j_bigint(p_fields, 'amount_centimes'); END IF;
    IF p_fields ? 'amount_reason' THEN g.amount_reason := app._j_text(p_fields, 'amount_reason'); END IF;
    IF p_fields ? 'issued_on' THEN g.issued_on := app._j_date(p_fields, 'issued_on'); END IF;
    IF p_fields ? 'expected_release_on' THEN g.expected_release_on := app._j_date(p_fields, 'expected_release_on'); END IF;
    IF p_fields ? 'document_id' THEN
      g.document_id := app._j_uuid(p_fields, 'document_id');
      PERFORM app._readable_document(g.document_id);
    END IF;
    IF p_fields ? 'status' THEN
      g.status := app._j_text(p_fields, 'status');
      IF g.status IS NULL OR g.status NOT IN ('a_constituer', 'active') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    END IF;
    IF g.form IS NULL OR g.form NOT IN ('caution_bancaire', 'depot', 'retenue_sur_acomptes')
       OR length(g.bank) > 120 OR length(g.reference) > 120 OR length(g.amount_reason) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF g.amount_centimes IS NULL OR g.amount_centimes NOT BETWEEN 1 AND 100000000000000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    v_rule := app._provisoire_rule(g.tender_id, g.lot_id);
    IF (v_rule IS NULL OR g.amount_centimes <> v_rule) AND g.amount_reason IS NULL THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF g.status = 'active' AND (g.issued_on IS NULL OR (g.form = 'caution_bancaire' AND (g.bank IS NULL OR g.reference IS NULL))) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF g.issued_on > app._casablanca_day(now()) THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    BEGIN
      IF p_id IS NULL THEN
        INSERT INTO public.guarantees (id, company_id, tender_id, lot_id, kind, form, bank, reference, amount_centimes, amount_reason,
                                       issued_on, expected_release_on, status, document_id, created_by)
        VALUES (g.id, c, g.tender_id, g.lot_id, 'provisoire', g.form, g.bank, g.reference, g.amount_centimes, g.amount_reason,
                g.issued_on, g.expected_release_on, g.status, g.document_id, app.current_user_id());
      ELSE
        UPDATE public.guarantees
           SET form = g.form, bank = g.bank, reference = g.reference, amount_centimes = g.amount_centimes, amount_reason = g.amount_reason,
               issued_on = g.issued_on, expected_release_on = g.expected_release_on, status = g.status, document_id = g.document_id
         WHERE id = g.id
           AND (form, bank, reference, amount_centimes, amount_reason, issued_on, expected_release_on, status, document_id)
               IS DISTINCT FROM (g.form, g.bank, g.reference, g.amount_centimes, g.amount_reason, g.issued_on, g.expected_release_on,
                                 g.status, g.document_id);
        IF (g.form, g.bank, g.reference, g.amount_centimes, g.issued_on, g.amount_reason)
             IS DISTINCT FROM (o.form, o.bank, o.reference, o.amount_centimes, o.issued_on, o.amount_reason)
           OR (o.document_id IS NOT NULL AND g.document_id IS DISTINCT FROM o.document_id) THEN
          PERFORM app._check_touch('guarantee', g.id);
        END IF;
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'duplicate_document';
    END;
    RETURN g.id;
  END
  $$;

-- H4. 0041 body; refuses an update of a site store (kind given or not).
CREATE OR REPLACE FUNCTION app.save_location(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_kind app.location_kind;
    v_old_kind app.location_kind;
    v_old_project uuid;
  BEGIN
    PERFORM app.require_permission('catalog.edit');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p, ARRAY['id', 'kind', 'name', 'photo_path', 'is_default', 'active']);
    v_id := app._j_uuid(p, 'id');
    IF p ? 'kind' OR v_id IS NULL THEN
      IF app._j_text(p, 'kind') IS NULL OR app._j_text(p, 'kind') NOT IN ('warehouse', 'vehicle', 'damaged') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_kind := app._j_text(p, 'kind')::app.location_kind;
    END IF;
    IF (p ? 'is_default' AND app._j_bool(p, 'is_default') IS NULL) OR (p ? 'active' AND app._j_bool(p, 'active') IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      IF v_id IS NULL THEN
        INSERT INTO public.locations (company_id, kind, name, photo_path, is_default, active)
          VALUES (v_company, v_kind, app._j_required_text(p, 'name', 80), app._j_photo(p, 'photo_path', false),
                  coalesce(app._j_bool(p, 'is_default'), false), coalesce(app._j_bool(p, 'active'), true))
          RETURNING id INTO v_id;
      ELSE
        SELECT l.kind, l.project_id INTO v_old_kind, v_old_project FROM public.locations l
         WHERE l.company_id = v_company AND l.id = v_id FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        -- 0150 (H4): a site store belongs to its chantier: only sites.manage on a site he sees.
        IF v_old_kind = 'site' AND NOT (app.has_permission('sites.manage') AND app.can_see_site(v_old_project)) THEN
          RAISE EXCEPTION 'forbidden_role';
        END IF;
        UPDATE public.locations l SET
          kind       = coalesce(v_kind, l.kind),
          name       = CASE WHEN p ? 'name' THEN app._j_required_text(p, 'name', 80) ELSE l.name END,
          photo_path = CASE WHEN p ? 'photo_path' THEN app._j_photo(p, 'photo_path', false) ELSE l.photo_path END,
          is_default = CASE WHEN p ? 'is_default' THEN app._j_bool(p, 'is_default') ELSE l.is_default END,
          active     = CASE WHEN p ? 'active' THEN app._j_bool(p, 'active') ELSE l.active END
         WHERE l.company_id = v_company AND l.id = v_id;
      END IF;
    EXCEPTION WHEN unique_violation OR check_violation THEN
      RAISE EXCEPTION 'invalid_event';
    END;
    RETURN v_id;
  END
  $$;

-- H5. 0064 body + the two guards.
CREATE OR REPLACE FUNCTION app.drive_set_folder_access(p_folder uuid, p_rules jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    r jsonb;
    v_role uuid;
    v_level text;
    v_seen uuid[] := '{}';
    v_before text;
    v_after text;
  BEGIN
    PERFORM app.require_permission('drive.manage');
    c := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_rules IS NULL OR jsonb_typeof(p_rules) <> 'array' OR jsonb_array_length(p_rules) > 100 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM 1 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder FOR UPDATE;
    -- 0150 (H5): a non-owner never sets the rules of a folder he cannot open (RH / Marchés roots he
    -- lacks the code for, a folder closed to his role) ...
    IF NOT app.is_owner() THEN
      v_before := app.drive_level(p_folder);
      IF v_before = 'none' THEN
        RAISE EXCEPTION 'forbidden_role';
      END IF;
    END IF;
    DELETE FROM public.drive_folder_access a WHERE a.company_id = c AND a.folder_id = p_folder;
    FOR r IN SELECT x FROM jsonb_array_elements(p_rules) x LOOP
      IF jsonb_typeof(r) <> 'object' OR jsonb_typeof(r -> 'role_id') <> 'string' OR jsonb_typeof(r -> 'level') <> 'string' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_role := (r ->> 'role_id')::uuid;
      v_level := r ->> 'level';
      IF v_level NOT IN ('read', 'write') OR v_role = ANY (v_seen) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.company_roles x WHERE x.company_id = c AND x.id = v_role) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF EXISTS (SELECT 1 FROM public.company_roles x WHERE x.company_id = c AND x.id = v_role AND x.is_owner) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_seen := v_seen || v_role;
      INSERT INTO public.drive_folder_access (company_id, folder_id, role_id, level) VALUES (c, p_folder, v_role, v_level);
    END LOOP;
    -- ... and never leaves his own role a higher level there than before.
    IF v_before IS NOT NULL THEN
      v_after := app.drive_level(p_folder);
      IF array_position(ARRAY['none', 'read', 'write'], v_after) > array_position(ARRAY['none', 'read', 'write'], v_before) THEN
        RAISE EXCEPTION 'forbidden_role';
      END IF;
    END IF;
    PERFORM app._drive_log('rights', NULL, p_folder, NULL, jsonb_build_object('rules', p_rules));
  END
  $$;

-- H6. 0066 body + one guard.
CREATE OR REPLACE FUNCTION app.timesheet_validate(p_line_ids uuid[]) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_ids uuid[];
    v_p uuid;
    n integer;
  BEGIN
    PERFORM app.require_permission('timesheets.approve');
    c := app.current_company_id();
    v_ids := ARRAY(SELECT DISTINCT x FROM unnest(coalesce(p_line_ids, '{}')) x WHERE x IS NOT NULL);
    IF cardinality(v_ids) = 0 OR cardinality(v_ids) > 200 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF (SELECT count(*) FROM public.timesheet_lines l WHERE l.company_id = c AND l.id = ANY (v_ids)) <> cardinality(v_ids) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- 0150 (H6): the caller's own hours wait for someone else (the owner excepted).
    IF NOT app.is_owner() AND EXISTS (SELECT 1 FROM public.timesheet_lines l
                                       WHERE l.company_id = c AND l.id = ANY (v_ids) AND l.status = 'draft'
                                         AND l.employee_id = ANY (app._my_employee_ids())) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    FOR v_p IN SELECT DISTINCT l.project_id FROM public.timesheet_lines l
                WHERE l.company_id = c AND l.id = ANY (v_ids) AND l.status = 'draft' ORDER BY l.project_id LOOP
      PERFORM app._require_open_project(v_p);
    END LOOP;
    UPDATE public.timesheet_lines
       SET status = 'validated', validated_by = app.current_user_id(), validated_at = now()
     WHERE company_id = c AND id = ANY (v_ids) AND status = 'draft';
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
  END
  $$;
