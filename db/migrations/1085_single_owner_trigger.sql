-- 1085: database-level single-owner membership rule (defence in depth beyond 0930).
-- 0930 refused is_owner = true in app.create_member, app.create_shop_account and app.set_member_role,
-- leaving direct writes to public.memberships (and any future SQL path) unchecked.
-- These AFTER INSERT / AFTER UPDATE statement triggers (with transition table) guarantee at most
-- one owner membership row per company after every statement completes, active and backed by an
-- active non-shop user. Single-statement atomic swaps (old owner -> demoted role, new owner ->
-- owner role) satisfy both this rule and the 0013/0014 last_owner rule regardless of row scan order.

CREATE FUNCTION app.tg_memberships_single_owner() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_cid uuid;
    v_bad record;
  BEGIN
    FOR v_cid IN
      SELECT DISTINCT n.company_id
        FROM new_rows n
        JOIN public.company_roles r ON r.company_id = n.company_id AND r.id = n.role_id
       WHERE r.is_owner
       ORDER BY n.company_id
    LOOP
      -- Lock order matches app.assert_company_has_owner (0013): serialize concurrent owner changes per company.
      PERFORM 1 FROM public.companies WHERE id = v_cid FOR UPDATE;
      IF (
        SELECT count(*)
          FROM public.memberships m
          JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
         WHERE m.company_id = v_cid AND r.is_owner
      ) > 1 THEN
        RAISE EXCEPTION 'owner_role_not_assignable';
      END IF;
      SELECT m.active, u.is_shop_account, u.active AS user_active
        INTO v_bad
        FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        JOIN public.users u ON u.id = m.user_id
       WHERE m.company_id = v_cid
         AND r.is_owner
         AND (NOT m.active OR u.is_shop_account OR NOT u.active)
       LIMIT 1;
      IF FOUND THEN
        IF v_bad.is_shop_account THEN
          RAISE EXCEPTION 'draft_only_role';
        END IF;
        RAISE EXCEPTION 'last_owner';
      END IF;
    END LOOP;
    RETURN NULL;
  END
  $$;

ALTER FUNCTION app.tg_memberships_single_owner() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_memberships_single_owner() FROM PUBLIC;

-- Statement-level triggers with transition table run after the entire SQL statement completes,
-- so single-statement atomic swaps succeed regardless of row order while multi-row / concurrent
-- second-owner attempts fail with owner_role_not_assignable.
CREATE TRIGGER memberships_single_owner_ins
  AFTER INSERT ON public.memberships
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_memberships_single_owner();

CREATE TRIGGER memberships_single_owner_upd
  AFTER UPDATE ON public.memberships
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_memberships_single_owner();
