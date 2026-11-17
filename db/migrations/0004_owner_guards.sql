-- 0004: review fixes after Task 3.
-- (1) companies.overhead_bp is cost data -> owner-only [Ali, 2026-11-17: costs and profit owner-only].
--     app_user loses table-wide SELECT on companies and keeps column SELECT on the harmless columns.
--     The owner reads / writes overhead through app.company_overhead_bp() / app.set_company_overhead_bp().
--     Later cost functions (estimate, Task 7) run as app_owner and read the column directly.
-- (2) A company can never lose its last active owner (active membership + active user):
--     no demote, no deactivate (membership or user), no delete. Error code: last_owner.

-- (1) overhead_bp ------------------------------------------------------------------------------

REVOKE SELECT ON public.companies FROM app_user;
REVOKE UPDATE (overhead_bp) ON public.companies FROM app_user;
GRANT SELECT (id, name, created_at) ON public.companies TO app_user;

CREATE FUNCTION app.company_overhead_bp() RETURNS integer
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    bp integer;
  BEGIN
    PERFORM app.require_role('owner');
    SELECT c.overhead_bp INTO bp FROM public.companies c WHERE c.id = app.current_company_id();
    RETURN bp;
  END
  $$;

CREATE FUNCTION app.set_company_overhead_bp(p_bp integer) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_role('owner');
    UPDATE public.companies SET overhead_bp = p_bp WHERE id = app.current_company_id();
  END
  $$;

ALTER FUNCTION app.company_overhead_bp() OWNER TO app_owner;
ALTER FUNCTION app.set_company_overhead_bp(integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.company_overhead_bp() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_company_overhead_bp(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.company_overhead_bp() TO app_user;
GRANT EXECUTE ON FUNCTION app.set_company_overhead_bp(integer) TO app_user;

-- (2) last active owner guard -----------------------------------------------------------------

-- Raises last_owner if the company has no active owner left, not counting p_except_user
-- (used by the BEFORE DELETE path, where the row is still there).
-- Locks the company row first so two owners stepping down at the same time are serialised.
CREATE FUNCTION app.assert_company_has_owner(p_company_id uuid, p_except_user uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM 1 FROM public.companies WHERE id = p_company_id FOR UPDATE;
    IF NOT EXISTS (
      SELECT 1
        FROM public.memberships m
        JOIN public.users u ON u.id = m.user_id
       WHERE m.company_id = p_company_id
         AND m.role = 'owner'
         AND m.active
         AND u.active
         AND m.user_id IS DISTINCT FROM p_except_user
    ) THEN
      RAISE EXCEPTION 'last_owner';
    END IF;
  END
  $$;

CREATE FUNCTION app.tg_memberships_keep_owner() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF OLD.role = 'owner' AND OLD.active THEN
      IF TG_OP = 'DELETE' THEN
        PERFORM app.assert_company_has_owner(OLD.company_id, OLD.user_id);
        RETURN OLD;
      ELSIF NEW.role IS DISTINCT FROM 'owner' OR NOT NEW.active OR NEW.company_id <> OLD.company_id THEN
        PERFORM app.assert_company_has_owner(OLD.company_id, NULL);
      END IF;
    END IF;
    RETURN NULL;
  END
  $$;

CREATE FUNCTION app.tg_users_keep_owner() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
  BEGIN
    IF OLD.active AND NOT NEW.active THEN
      FOR c IN
        SELECT m.company_id FROM public.memberships m
         WHERE m.user_id = NEW.id AND m.role = 'owner' AND m.active
         ORDER BY m.company_id
      LOOP
        PERFORM app.assert_company_has_owner(c, NULL);
      END LOOP;
    END IF;
    RETURN NULL;
  END
  $$;

ALTER FUNCTION app.assert_company_has_owner(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.tg_memberships_keep_owner() OWNER TO app_owner;
ALTER FUNCTION app.tg_users_keep_owner() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.assert_company_has_owner(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_memberships_keep_owner() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_users_keep_owner() FROM PUBLIC;

-- UPDATE: AFTER, so a multi-row statement is judged on the final state.
-- DELETE: BEFORE, so it runs ahead of the foreign-key checks and reports last_owner.
CREATE TRIGGER memberships_keep_owner_upd
  AFTER UPDATE OF role, active, company_id ON public.memberships
  FOR EACH ROW EXECUTE FUNCTION app.tg_memberships_keep_owner();
CREATE TRIGGER memberships_keep_owner_del
  BEFORE DELETE ON public.memberships
  FOR EACH ROW EXECUTE FUNCTION app.tg_memberships_keep_owner();
CREATE TRIGGER users_keep_owner
  AFTER UPDATE OF active ON public.users
  FOR EACH ROW EXECUTE FUNCTION app.tg_users_keep_owner();
