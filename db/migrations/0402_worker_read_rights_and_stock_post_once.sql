-- 0402: Restrict worker read rights (X1-005) and add replay-safe app.post_stock_movement_once (R2-T05-002).
--
-- 1. Permission helpers for multi-permission read gates:
--      app.has_any_permission(text[]) -> boolean
--      app.require_any_permission(text[]) -> void (raises forbidden_role)
-- 2. app.post_stock_movement_once(p_event, ...): replay-safe wrapper around app.post_stock_movement
--    using client_events ('stock_post'). When p_event IS NULL, delegates directly to
--    app.post_stock_movement so existing callers without clientEventId remain compatible.
-- 3. project_tasks_select RLS: a caller without project/office/site-member visibility (e.g. worker
--    assigned to one task on a project) only reads tasks assigned to them, never other tasks on the
--    same project. Uses SECURITY DEFINER set-returning helpers to avoid RLS recursion with
--    project_task_assignees_select and keep the single-lookup performance of 0250.
-- 4. locations_select RLS: hide chantier site stores (kind = 'site') from callers who hold neither
--    sites.view_all nor stock.view_movements and cannot see the site (e.g. worker, driver).
-- 5. Function read gates:
--      app.chatter_members(text): requires chatter.post or users.manage.
--      app.ai_budget_state(): requires tenders.view.
--      app.ai_connector_settings(): owner only.
--      app.list_employee_faces(): shared shop accounts (is_shop_account) OR employees.view /
--        production.manage / attendance.draft (personal worker logins cannot enumerate all faces).

-- ---------------------------------------------------------------------------------------------
-- 1. Multi-permission helpers
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.has_any_permission(p_codes text[]) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.current_company_id() IS NOT NULL
       AND (app.is_owner()
            OR EXISTS (SELECT 1 FROM unnest(coalesce(p_codes, '{}'::text[])) AS c WHERE app.has_permission(c)))
  $$;
ALTER FUNCTION app.has_any_permission(text[]) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.has_any_permission(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.has_any_permission(text[]) TO app_user;

CREATE FUNCTION app.require_any_permission(p_codes text[]) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    IF NOT app.has_any_permission(p_codes) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
  END
  $$;
ALTER FUNCTION app.require_any_permission(text[]) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.require_any_permission(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.require_any_permission(text[]) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Replay-safe stock.post wrapper (R2-T05-002)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.post_stock_movement_once(
  p_event uuid,
  p_item_id uuid,
  p_location_id uuid,
  p_batch_id uuid,
  p_type app.movement_type,
  p_qty_base numeric,
  p_total_value_centimes bigint,
  p_source_type text,
  p_source_id uuid,
  p_project_id uuid DEFAULT NULL,
  p_occurred_at timestamptz DEFAULT now(),
  p_vat_centimes bigint DEFAULT 0
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('stock.post');
    IF p_event IS NULL THEN
      RETURN app.post_stock_movement(
        p_item_id, p_location_id, p_batch_id, p_type, p_qty_base, p_total_value_centimes,
        p_source_type, p_source_id, p_project_id, p_occurred_at, p_vat_centimes);
    END IF;
    h := md5(jsonb_build_array(
      p_item_id, p_location_id, p_batch_id, p_type::text, p_qty_base::numeric(14,3),
      p_total_value_centimes, p_source_type, p_source_id, p_project_id, coalesce(p_vat_centimes, 0)
    )::text);
    v := app._event_begin(p_event, 'stock_post', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.post_stock_movement(
      p_item_id, p_location_id, p_batch_id, p_type, p_qty_base, p_total_value_centimes,
      p_source_type, p_source_id, p_project_id, p_occurred_at, p_vat_centimes);
    RETURN app._event_end(p_event, 'stock_post', h, v);
  END
  $$;
ALTER FUNCTION app.post_stock_movement_once(uuid, uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, uuid, timestamptz, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.post_stock_movement_once(uuid, uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, uuid, timestamptz, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_stock_movement_once(uuid, uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, uuid, timestamptz, bigint) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. project_tasks_select: workers see only their own assigned tasks
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.all_tasks_visible_projects() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH a AS MATERIALIZED (
      SELECT app.current_company_id() AS cid, app.current_user_id() AS me, app.project_access() AS acc
    )
    SELECT p.id
      FROM a
      JOIN public.projects p ON p.company_id = a.cid
      LEFT JOIN public.chantiers c ON c.company_id = p.company_id AND c.project_id = p.id
     WHERE CASE
             WHEN c.project_id IS NOT NULL THEN
               'sites_all' = ANY (a.acc)
               OR EXISTS (SELECT 1 FROM public.chantier_members m
                           WHERE m.company_id = p.company_id AND m.project_id = p.id AND m.user_id = a.me)
             ELSE
               'details' = ANY (a.acc)
               OR p.manager_user_id = a.me
           END
  $$;
ALTER FUNCTION app.all_tasks_visible_projects() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.all_tasks_visible_projects() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.all_tasks_visible_projects() TO app_user;

CREATE FUNCTION app.my_assigned_task_ids() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH me AS MATERIALIZED (SELECT app.current_company_id() AS cid, app._my_employee_ids() AS emps)
    SELECT a.task_id
      FROM me
      JOIN public.project_task_assignees a ON a.company_id = me.cid AND a.employee_id = ANY (me.emps)
     WHERE cardinality(me.emps) > 0
  $$;
ALTER FUNCTION app.my_assigned_task_ids() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.my_assigned_task_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_assigned_task_ids() TO app_user;

ALTER POLICY project_tasks_select ON public.project_tasks
  USING (company_id = (SELECT app.current_company_id())
         AND (project_id IN (SELECT app.all_tasks_visible_projects())
              OR (project_id IN (SELECT app.visible_projects(false))
                  AND id IN (SELECT app.my_assigned_task_ids()))));

-- ---------------------------------------------------------------------------------------------
-- 4. locations_select: hide chantier site stores from callers without sites.view_all / stock.view_movements
-- ---------------------------------------------------------------------------------------------

ALTER POLICY locations_select ON public.locations
  USING (company_id = (SELECT app.current_company_id())
         AND NOT (id = ANY ((SELECT app.hidden_stock_locations())::uuid[]))
         AND (kind <> 'site'
              OR (SELECT app.has_any_permission(ARRAY['sites.view_all', 'stock.view_movements', 'purchases.view', 'sales.view']))
              OR coalesce(app.can_see_site(project_id), false)));

-- ---------------------------------------------------------------------------------------------
-- 5. Function read gates: chatter_members, ai_budget_state, ai_connector_settings, list_employee_faces
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.chatter_members(p_q text)
  RETURNS TABLE (user_id uuid, display_name text, face_photo_path text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_any_permission(ARRAY['chatter.post', 'users.manage']);
    RETURN QUERY
      SELECT u.id, u.display_name, u.face_photo_path
        FROM public.memberships m JOIN public.users u ON u.id = m.user_id
       WHERE m.company_id = app.current_company_id() AND m.active AND u.active AND NOT u.is_shop_account
         AND (p_q IS NULL OR strpos(lower(u.display_name), lower(p_q)) > 0)
       ORDER BY lower(u.display_name), u.id
       LIMIT 20;
  END
  $$;

CREATE OR REPLACE FUNCTION app.ai_budget_state()
  RETURNS TABLE (limit_micro_usd bigint, spent_micro_usd bigint, warn boolean, blocked boolean, can_read boolean, can_advise boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_limit bigint;
    v_spent bigint;
    v_committed bigint;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    v_limit := app._ai_limit(c);
    v_spent := app._ai_spent(c);
    v_committed := app._ai_committed(c);
    RETURN QUERY SELECT CASE WHEN app.is_owner() THEN v_limit END, CASE WHEN app.is_owner() THEN v_spent END,
                        v_spent * 5 >= v_limit * 4, v_spent >= v_limit,
                        coalesce((SELECT v_committed + app._ai_worst_case('tender_read', s.model) <= v_limit
                                    FROM public.ai_doc_switches s WHERE s.company_id = c AND s.doc_type = 'marches_lecture' AND s.enabled), false),
                        coalesce((SELECT v_committed + app._ai_worst_case('tender_go', s.model) <= v_limit
                                    FROM public.ai_doc_switches s WHERE s.company_id = c AND s.doc_type = 'marches_avis' AND s.enabled), false);
  END
  $$;

CREATE OR REPLACE FUNCTION app.ai_connector_settings()
  RETURNS TABLE (connectors_allowed boolean, drafts_allowed boolean, vendors text[], consent_version text,
                 consent_by_name text, consent_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN QUERY
      SELECT c.ai_connectors_allowed, c.ai_drafts_allowed, c.ai_vendors, c.ai_consent_version, u.display_name, c.ai_consent_at
        FROM public.companies c LEFT JOIN public.users u ON u.id = c.ai_consent_by
       WHERE c.id = app.current_company_id();
  END
  $$;

CREATE OR REPLACE FUNCTION app.list_employee_faces() RETURNS TABLE (id uuid, display_name text, face_photo_path text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account)
       AND NOT app.has_any_permission(ARRAY['employees.view', 'production.manage', 'attendance.draft']) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN QUERY
      SELECT e.id, e.display_name, e.face_photo_path
        FROM public.employees e
       WHERE e.company_id = app.current_company_id() AND e.active
       ORDER BY e.display_name, e.id;
  END
  $$;
