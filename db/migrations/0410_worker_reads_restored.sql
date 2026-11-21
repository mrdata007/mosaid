-- 0410: loosen X1-005 (0402) where it was too strict (lead ruling 2026-11-21, product calls handed
-- over by Ali). 0402 is not edited; this migration replaces two of its pieces, adds the worker read
-- helpers and the sliding PIN window.
--
-- 1. locations_select back to the 0230 rule: a chantier store is hidden only by
--    app.hidden_stock_locations() (0170 / 0171 / 0230: site-scoped callers, other sites' stores).
--    Office roles (rh, driver, worker, ...) read every company location again, as before 0402.
-- 2. Worker read helpers. The worker template holds one code, production.draft; it is the marker
--    "works on the shop floor" for READS ONLY (runs, stock quantities, the faces picker):
--      app.holds_worker_marker() -> boolean: the caller's active role holds production.draft. Unlike
--        app.has_permission it does NOT drop the code on an AI connector device: production.draft is
--        not connector_safe because it WRITES; as a read marker the connector reads what the same
--        person reads on the phone (as every member did before 0402). Never use it to allow a write.
--      app.has_any_permission_or_worker(text[]) -> boolean, app.require_any_permission_or_worker(text[])
--        -> void (raises forbidden_role): has_any_permission(codes) OR the marker.
-- 3. app.list_employee_faces(): the worker on a personal login reads the poste "Qui êtes-vous"
--    picker again. The faces carry no money (id, name, photo path only).
-- 4. auth.sessions.step_up_renewed_at + auth.renew_step_up / auth.step_up_renewed_at: the sliding
--    PIN window for business ops (below); account-security keeps a fresh 5-minute PIN.
--
-- Kept from 0402: app.has_any_permission / require_any_permission, post_stock_movement_once,
-- project_tasks_select (a worker sees only its own assigned tasks), and the chatter_members,
-- ai_budget_state and ai_connector_settings gates.
--
-- API side (registry SQL): runs.list / runs.get, stock.on_hand, stock.items and batches.list gate on
-- app.require_any_permission_or_worker; items.list qtyBase on app.has_any_permission_or_worker.
-- Quantities only: value, unit cost, labour and wages stay behind stock_value.view / costs.view /
-- wages.view. items.get, stock.reorder and batches.suggest stay closed to the worker.

ALTER POLICY locations_select ON public.locations
  USING (company_id = (SELECT app.current_company_id())
         AND NOT (id = ANY ((SELECT app.hidden_stock_locations())::uuid[])));

CREATE FUNCTION app.holds_worker_marker() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1
        FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        JOIN public.role_permissions rp ON rp.company_id = r.company_id AND rp.role_id = r.id
       WHERE m.company_id = app.current_company_id()
         AND m.user_id = app.current_user_id()
         AND m.active
         AND r.active
         AND rp.permission_code = 'production.draft'
    )
  $$;
ALTER FUNCTION app.holds_worker_marker() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.holds_worker_marker() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.holds_worker_marker() TO app_user;

CREATE FUNCTION app.has_any_permission_or_worker(p_codes text[]) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.has_any_permission(p_codes) OR app.holds_worker_marker()
  $$;
ALTER FUNCTION app.has_any_permission_or_worker(text[]) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.has_any_permission_or_worker(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.has_any_permission_or_worker(text[]) TO app_user;

CREATE FUNCTION app.require_any_permission_or_worker(p_codes text[]) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    IF NOT app.has_any_permission_or_worker(p_codes) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
  END
  $$;
ALTER FUNCTION app.require_any_permission_or_worker(text[]) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.require_any_permission_or_worker(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.require_any_permission_or_worker(text[]) TO app_user;

CREATE OR REPLACE FUNCTION app.list_employee_faces() RETURNS TABLE (id uuid, display_name text, face_photo_path text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account)
       AND NOT app.has_any_permission_or_worker(ARRAY['employees.view', 'production.manage', 'attendance.draft']) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN QUERY
      SELECT e.id, e.display_name, e.face_photo_path
        FROM public.employees e
       WHERE e.company_id = app.current_company_id() AND e.active
       ORDER BY e.display_name, e.id;
  END
  $$;


-- 4. Sliding PIN window for BUSINESS step-up ops (Ali 2026-11-21: "not on every action, not too
--    often"). The API's STEP_UP_MS is 60 minutes; a business step-up op that passes the PIN gate calls
--    auth.renew_step_up inside its own transaction (kept only if the op commits), so the window
--    restarts at each protected action. The renewal goes to its OWN column, step_up_renewed_at:
--    pin_verified_at stays the moment the PIN was really typed (login or /v1/auth/step-up). The
--    account-security routes and ops check pin_verified_at against their own 5-minute window
--    (ACCOUNT_STEP_UP_MS), so a business op never lets a password / PIN / e-mail / device change pass
--    without the PIN typed again.
--    Renews only a live, non-shared, non-shop session still inside its 60 minutes (a stale PIN is
--    never revived; logout = revoked_at, a new device = a new session).
--    auth.step_up_renewed_at(hash): read by the API's session check next to auth.session_context.
ALTER TABLE auth.sessions ADD COLUMN step_up_renewed_at timestamptz;

CREATE FUNCTION auth.renew_step_up(p_token_hash text) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    UPDATE auth.sessions s
       SET step_up_renewed_at = now()
     WHERE s.token_hash = p_token_hash
       AND s.revoked_at IS NULL
       AND s.expires_at > now()
       AND NOT s.shared
       AND s.pin_verified_at IS NOT NULL
       AND greatest(s.pin_verified_at, coalesce(s.step_up_renewed_at, s.pin_verified_at)) >= now() - interval '60 minutes'
       AND EXISTS (SELECT 1 FROM auth.session_context(p_token_hash) c WHERE NOT c.is_shop)
  $$;
ALTER FUNCTION auth.renew_step_up(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.renew_step_up(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.renew_step_up(text) TO app_auth;

CREATE FUNCTION auth.step_up_renewed_at(p_token_hash text) RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT s.step_up_renewed_at FROM auth.sessions s
     WHERE s.token_hash = p_token_hash AND s.revoked_at IS NULL AND s.pin_verified_at IS NOT NULL
  $$;
ALTER FUNCTION auth.step_up_renewed_at(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.step_up_renewed_at(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.step_up_renewed_at(text) TO app_auth;
