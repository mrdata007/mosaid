-- 0410: loosen X1-005 (0402) where it was too strict (lead ruling 2026-11-21, product calls handed
-- over by Ali). 0402 is not edited; this migration replaces two of its pieces and adds the sliding
-- PIN window (3).
--
-- 1. locations_select back to the 0230 rule: a chantier store is hidden only by
--    app.hidden_stock_locations() (0170 / 0171 / 0230: site-scoped callers, other sites' stores).
--    Office roles (rh, driver, worker, ...) read every company location again, as before 0402.
-- 2. app.list_employee_faces(): the worker role (production.draft) on a personal login reads the
--    poste "Qui êtes-vous" picker again. The faces carry no money (id, name, photo path only).
--
-- Kept from 0402: app.has_any_permission / require_any_permission, post_stock_movement_once,
-- project_tasks_select (a worker sees only its own assigned tasks), and the chatter_members,
-- ai_budget_state and ai_connector_settings gates.
--
-- The API side of the ruling (no migration needed): runs.list / runs.get and stock.on_hand,
-- stock.items, batches.list accept production.draft again (quantities only; value, unit cost,
-- labour and wages stay behind stock_value.view / costs.view / wages.view); items.list shows
-- qtyBase to production.draft. items.get, stock.reorder and batches.suggest stay closed to it.

ALTER POLICY locations_select ON public.locations
  USING (company_id = (SELECT app.current_company_id())
         AND NOT (id = ANY ((SELECT app.hidden_stock_locations())::uuid[])));

CREATE OR REPLACE FUNCTION app.list_employee_faces() RETURNS TABLE (id uuid, display_name text, face_photo_path text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account)
       AND NOT app.has_any_permission(ARRAY['employees.view', 'production.manage', 'attendance.draft', 'production.draft']) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN QUERY
      SELECT e.id, e.display_name, e.face_photo_path
        FROM public.employees e
       WHERE e.company_id = app.current_company_id() AND e.active
       ORDER BY e.display_name, e.id;
  END
  $$;

-- 3. Sliding PIN window (Ali 2026-11-21: "not on every action, not too often"). The API's
--    STEP_UP_MS is 60 minutes; a step-up op that passes the PIN gate calls this inside its own
--    transaction (kept only if the op commits), so the window restarts at each protected action.
--    Renews only a live, non-shared, non-shop session whose PIN is still inside the same 60 minutes
--    (a stale PIN is never revived; logout = revoked_at, a new device = a new session).
CREATE FUNCTION auth.renew_step_up(p_token_hash text) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    UPDATE auth.sessions s
       SET pin_verified_at = now()
     WHERE s.token_hash = p_token_hash
       AND s.revoked_at IS NULL
       AND s.expires_at > now()
       AND NOT s.shared
       AND s.pin_verified_at IS NOT NULL
       AND s.pin_verified_at >= now() - interval '60 minutes'
       AND EXISTS (SELECT 1 FROM auth.session_context(p_token_hash) c WHERE NOT c.is_shop)
  $$;
ALTER FUNCTION auth.renew_step_up(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.renew_step_up(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.renew_step_up(text) TO app_auth;
