-- 0113: day workers' faces as files of kind 'face' (REVIEW STOP: personal data, faces).
--
-- Until now the site's "Ajouter un journalier" uploaded the face as kind 'catalog' (readable by every
-- member of the company). The web now uploads it as kind 'face' (0106: readable only by the person,
-- employees.view / users.manage and the company's shop / site phone). So the site roll call keeps its
-- faces, app._face_file_visible is restated from its 0106 body with two more branches:
--
-- 1. The site roll call. A member with attendance.draft or attendance.approve reads the face of a
--    worker that his roll-call grid shows him on a site he may see (app.can_see_site), i.e. the rule
--    of the roster / proposals / days of app.attendance_sheet_get (0080, 0105):
--      - an employee, ACTIVE only (as the roster): a day labourer / tâcheron (the roster offers them on every
--        visible site), or any kind with a roll-call row (attendance_days) on a visible site;
--      - a proposal: still 'propose' on a visible site, or with a roll-call row on a visible site.
-- 2. The proposer reads the face of his own pending proposal (even once he is off the site).
--
-- A proposal's face counts in (1) and (2) only when it is the proposer's own upload (or a file of
-- another kind: legacy 'catalog' faces). So a site chief cannot name someone else's face file in a
-- proposal and then read it. app.propose_worker_once checks the same at the door (rewritten in place,
-- rule of 0080: its own current body, the one face reference replaced, count checked): a face given as
-- an existing file of this company must be kind 'face' uploaded by the caller, or a legacy
-- 'catalog' / 'material' photo; a document / drive file or another person's face -> invalid_event.
-- A reference to no file of this company is kept as before (it shows nothing to anyone).
--
-- Unchanged: self, employees.view, users.manage, the active shop / site phone of the same company;
-- never another company (files_select keeps its company wall, unchanged since 0106); a member with
-- catalogue rights only -> 404. Existing faces stay what they were (nothing is moved).

-- ---------------------------------------------------------------------------------------------
-- 1. The one rule for a face file (0106 body + the roll-call branches)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._face_file_visible(p_file uuid) RETURNS boolean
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
                          AND e.face_photo_path = 'file:' || p_file::text)
            -- 0113 (2): the proposer, his own pending proposal, his own upload.
            OR EXISTS (SELECT 1 FROM public.worker_proposals w
                         JOIN public.files f ON f.company_id = w.company_id AND f.id = p_file
                        WHERE w.company_id = app.current_company_id() AND w.face_photo_path = 'file:' || p_file::text
                          AND w.status = 'propose' AND w.proposed_by = app.current_user_id()
                          AND f.created_by = w.proposed_by)
            -- 0113 (1): the site roll call (what app.attendance_sheet_get shows on a visible site).
            OR ((app.has_permission('attendance.draft') OR app.has_permission('attendance.approve'))
                AND (EXISTS (SELECT 1 FROM public.employees e
                              WHERE e.company_id = app.current_company_id() AND e.face_photo_path = 'file:' || p_file::text
                                -- active only, both branches (the roster of 0105 shows active employees only)
                                AND e.active
                                AND ((e.worker_kind IN ('journalier', 'tacheron')
                                      AND EXISTS (SELECT 1 FROM public.chantiers s
                                                   WHERE s.company_id = e.company_id AND app.can_see_site(s.project_id)))
                                     OR EXISTS (SELECT 1 FROM public.attendance_days d
                                                 WHERE d.company_id = e.company_id AND d.employee_id = e.id
                                                   AND app.can_see_site(d.project_id))))
                     OR EXISTS (SELECT 1 FROM public.worker_proposals w
                                  JOIN public.files f ON f.company_id = w.company_id AND f.id = p_file
                                 WHERE w.company_id = app.current_company_id() AND w.face_photo_path = 'file:' || p_file::text
                                   AND (f.kind <> 'face' OR f.created_by = w.proposed_by)
                                   AND ((w.status = 'propose' AND app.can_see_site(w.project_id))
                                        OR EXISTS (SELECT 1 FROM public.attendance_days d
                                                    WHERE d.company_id = w.company_id AND d.proposal_id = w.id
                                                      AND app.can_see_site(d.project_id)))))))
  $$;
ALTER FUNCTION app._face_file_visible(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._face_file_visible(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._face_file_visible(uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. workers.propose: the face reference checked at the door
-- ---------------------------------------------------------------------------------------------

-- The value of a proposal's face: app._photo_ref (format, required), then, when it names a file of
-- this company: kind 'face' uploaded by the caller, or a legacy 'catalog' / 'material' photo.
CREATE FUNCTION app._worker_face_ref(p_value text) RETURNS text
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v text := app._photo_ref(p_value, true);
    f public.files%ROWTYPE;
  BEGIN
    SELECT * INTO f FROM public.files x WHERE x.company_id = app.current_company_id() AND x.id = substr(v, 6)::uuid;
    IF FOUND AND NOT (f.kind IN ('catalog', 'material') OR (f.kind = 'face' AND f.created_by = app.current_user_id())) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN v;
  END
  $$;
ALTER FUNCTION app._worker_face_ref(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._worker_face_ref(text) FROM PUBLIC;

-- Rewrite in place (rule of 0080): propose_worker_once's own current body (0105, 8 arguments), the
-- one face reference replaced. Runs after the replay check (a replay returns the first answer).
DO $$
DECLARE
  fn regprocedure := to_regprocedure('app.propose_worker_once(uuid,uuid,text,text,text,uuid,text,text)');
  def text;
  n integer;
  pat constant text := 'app\._photo_ref\(p_face_photo, true\)';
BEGIN
  IF fn IS NULL THEN
    RAISE EXCEPTION '0113: propose_worker_once (8 arguments) not found';
  END IF;
  def := pg_get_functiondef(fn);
  SELECT count(*) INTO n FROM regexp_matches(def, pat, 'g');
  IF n <> 1 THEN
    RAISE EXCEPTION '0113: propose_worker_once has % face references, expected exactly 1', n;
  END IF;
  EXECUTE regexp_replace(def, pat, 'app._worker_face_ref(p_face_photo)');
END
$$;
