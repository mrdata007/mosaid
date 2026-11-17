-- 0014: role management for the CEO (Plan 2b Task 3).
--
-- Who: owners only, hard-wired to app.is_owner() (D5) — not a grantable permission, so nobody can
-- tick rights for himself or move himself into a stronger role. Every function below is
-- SECURITY DEFINER, starts with the owner check (forbidden_role), and works only inside
-- app.current_company_id(): a role or member of another company -> not_found.
--
-- Guardrails are triggers, so they hold for every write path (these functions, direct writes as
-- app_owner, later plans):
--   company_roles    : the owner role stays is_owner, active, not draft_only, undeletable
--                      (owner_role_locked); no second owner role; draft_only only with shop-safe
--                      codes, and not removable while a shop account uses the role (draft_only_role)
--   role_permissions : no rows on the owner role (owner_role_locked); a draft_only role holds only
--                      shop_safe codes (draft_only_role)
--   memberships      : the target role must be active (role_inactive); a users.is_shop_account
--                      member needs a draft_only role (draft_only_role)
--   users            : a user with a non-draft role cannot become a shop account (draft_only_role)
-- Last active owner: unchanged rule (0013), reached through set_member_role. Fix: the BEFORE DELETE
-- trigger on memberships returned NULL for non-owner rows, which silently cancelled the delete; it
-- now returns OLD (only the last owner is guarded).
-- Audit: company_roles (row id = id) and role_permissions (row id = role_id:permission_code).

-- ---------------------------------------------------------------------------------------------
-- 1. Guard triggers
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.tg_company_roles_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      IF OLD.is_owner THEN
        RAISE EXCEPTION 'owner_role_locked';
      END IF;
      RETURN OLD;
    END IF;

    IF TG_OP = 'UPDATE' THEN
      IF OLD.is_owner AND (NOT NEW.is_owner OR NOT NEW.active OR NEW.draft_only OR NEW.company_id <> OLD.company_id) THEN
        RAISE EXCEPTION 'owner_role_locked';
      END IF;
      IF NOT OLD.is_owner AND NEW.is_owner THEN
        RAISE EXCEPTION 'owner_role_locked';
      END IF;
      IF NEW.company_id <> OLD.company_id THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      -- Leaving draft_only while a shared shop phone uses the role.
      IF OLD.draft_only AND NOT NEW.draft_only AND EXISTS (
        SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
         WHERE m.company_id = NEW.company_id AND m.role_id = NEW.id AND u.is_shop_account
      ) THEN
        RAISE EXCEPTION 'draft_only_role';
      END IF;
    END IF;

    -- Becoming (or created as) draft_only while holding a code that is not shop-safe.
    IF NEW.draft_only AND (TG_OP = 'INSERT' OR NOT OLD.draft_only) AND EXISTS (
      SELECT 1 FROM public.role_permissions rp JOIN public.permissions p ON p.code = rp.permission_code
       WHERE rp.company_id = NEW.company_id AND rp.role_id = NEW.id AND NOT p.shop_safe
    ) THEN
      RAISE EXCEPTION 'draft_only_role';
    END IF;
    RETURN NEW;
  END
  $$;

CREATE TRIGGER company_roles_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.company_roles
  FOR EACH ROW EXECUTE FUNCTION app.tg_company_roles_guard();

CREATE FUNCTION app.tg_role_permissions_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r record;
  BEGIN
    SELECT cr.is_owner, cr.draft_only INTO r
      FROM public.company_roles cr
     WHERE cr.company_id = NEW.company_id AND cr.id = NEW.role_id;
    IF NOT FOUND THEN
      RETURN NEW; -- the composite foreign key reports it
    END IF;
    IF r.is_owner THEN
      RAISE EXCEPTION 'owner_role_locked';
    END IF;
    IF r.draft_only AND NOT EXISTS (
      SELECT 1 FROM public.permissions p WHERE p.code = NEW.permission_code AND p.shop_safe
    ) THEN
      RAISE EXCEPTION 'draft_only_role';
    END IF;
    RETURN NEW;
  END
  $$;

CREATE TRIGGER role_permissions_guard
  BEFORE INSERT OR UPDATE ON public.role_permissions
  FOR EACH ROW EXECUTE FUNCTION app.tg_role_permissions_guard();

CREATE FUNCTION app.tg_memberships_role_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r record;
  BEGIN
    IF TG_OP = 'UPDATE' AND NEW.role_id IS NOT DISTINCT FROM OLD.role_id AND NEW.user_id = OLD.user_id THEN
      RETURN NEW;
    END IF;
    SELECT cr.active, cr.draft_only INTO r
      FROM public.company_roles cr
     WHERE cr.company_id = NEW.company_id AND cr.id = NEW.role_id;
    IF NOT FOUND THEN
      RETURN NEW; -- the composite foreign key reports it
    END IF;
    IF NOT r.active THEN
      RAISE EXCEPTION 'role_inactive';
    END IF;
    IF NOT r.draft_only AND EXISTS (SELECT 1 FROM public.users u WHERE u.id = NEW.user_id AND u.is_shop_account) THEN
      RAISE EXCEPTION 'draft_only_role';
    END IF;
    RETURN NEW;
  END
  $$;

CREATE TRIGGER memberships_role_guard
  BEFORE INSERT OR UPDATE OF role_id, user_id ON public.memberships
  FOR EACH ROW EXECUTE FUNCTION app.tg_memberships_role_guard();

CREATE FUNCTION app.tg_users_shop_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NEW.is_shop_account AND NOT OLD.is_shop_account AND EXISTS (
      SELECT 1 FROM public.memberships m
        JOIN public.company_roles cr ON cr.company_id = m.company_id AND cr.id = m.role_id
       WHERE m.user_id = NEW.id AND NOT cr.draft_only
    ) THEN
      RAISE EXCEPTION 'draft_only_role';
    END IF;
    RETURN NEW;
  END
  $$;

CREATE TRIGGER users_shop_guard
  BEFORE UPDATE OF is_shop_account ON public.users
  FOR EACH ROW EXECUTE FUNCTION app.tg_users_shop_guard();

-- Fix (lead's decision): a BEFORE DELETE trigger that returns NULL cancels the delete. Same rule
-- as 0013; the only change is RETURN OLD for every DELETE (the last owner still raises).
CREATE OR REPLACE FUNCTION app.tg_memberships_keep_owner() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    was_owner boolean;
    is_owner_now boolean;
  BEGIN
    SELECT EXISTS (
      SELECT 1 FROM public.company_roles r
       WHERE r.company_id = OLD.company_id AND r.id = OLD.role_id AND r.is_owner AND r.active
    ) INTO was_owner;
    IF was_owner AND OLD.active THEN
      IF TG_OP = 'DELETE' THEN
        PERFORM app.assert_company_has_owner(OLD.company_id, OLD.user_id);
        RETURN OLD;
      END IF;
      SELECT EXISTS (
        SELECT 1 FROM public.company_roles r
         WHERE r.company_id = NEW.company_id AND r.id = NEW.role_id AND r.is_owner AND r.active
      ) INTO is_owner_now;
      IF NOT is_owner_now OR NOT NEW.active OR NEW.company_id <> OLD.company_id THEN
        PERFORM app.assert_company_has_owner(OLD.company_id, NULL);
      END IF;
    END IF;
    IF TG_OP = 'DELETE' THEN
      RETURN OLD; -- BEFORE DELETE: NULL would silently cancel the delete
    END IF;
    RETURN NULL; -- AFTER UPDATE: value ignored
  END
  $$;

ALTER FUNCTION app.tg_company_roles_guard() OWNER TO app_owner;
ALTER FUNCTION app.tg_role_permissions_guard() OWNER TO app_owner;
ALTER FUNCTION app.tg_memberships_role_guard() OWNER TO app_owner;
ALTER FUNCTION app.tg_users_shop_guard() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_company_roles_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_role_permissions_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_memberships_role_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_users_shop_guard() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 2. Owner-only role API
-- ---------------------------------------------------------------------------------------------

-- not_member without a company context; forbidden_role unless the caller is an active owner.
CREATE FUNCTION app.require_owner() RETURNS uuid
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN v_company;
  END
  $$;

-- New role, optionally a copy of another role of the same company (its permissions and its
-- draft_only flag). The owner role cannot be copied: is_owner means "everything".
CREATE FUNCTION app.create_role(p_name text, p_copy_from uuid DEFAULT NULL, p_draft_only boolean DEFAULT false)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
    v_name text := btrim(p_name);
    v_draft boolean := coalesce(p_draft_only, false);
    src record;
    v_id uuid;
  BEGIN
    IF p_copy_from IS NOT NULL THEN
      SELECT r.id, r.is_owner, r.draft_only INTO src
        FROM public.company_roles r WHERE r.company_id = v_company AND r.id = p_copy_from;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF src.is_owner THEN
        RAISE EXCEPTION 'owner_role_locked';
      END IF;
      v_draft := v_draft OR src.draft_only;
    END IF;
    IF EXISTS (SELECT 1 FROM public.company_roles r WHERE r.company_id = v_company AND lower(r.name) = lower(v_name)) THEN
      RAISE EXCEPTION 'role_name_taken';
    END IF;
    BEGIN
      INSERT INTO public.company_roles (company_id, name, draft_only)
        VALUES (v_company, v_name, v_draft)
        RETURNING id INTO v_id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'role_name_taken';
    END;
    IF p_copy_from IS NOT NULL THEN
      INSERT INTO public.role_permissions (company_id, role_id, permission_code)
        SELECT v_company, v_id, rp.permission_code
          FROM public.role_permissions rp
         WHERE rp.company_id = v_company AND rp.role_id = p_copy_from;
    END IF;
    RETURN v_id;
  END
  $$;

CREATE FUNCTION app.rename_role(p_role_id uuid, p_name text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
    v_name text := btrim(p_name);
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.company_roles r WHERE r.company_id = v_company AND r.id = p_role_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.company_roles r
       WHERE r.company_id = v_company AND r.id <> p_role_id AND lower(r.name) = lower(v_name)
    ) THEN
      RAISE EXCEPTION 'role_name_taken';
    END IF;
    BEGIN
      UPDATE public.company_roles SET name = v_name WHERE company_id = v_company AND id = p_role_id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'role_name_taken';
    END;
  END
  $$;

-- Replaces the whole set. Every code in `requires` is added (transitively), so the CEO can never
-- grant e.g. costs.view without the wage and price data it shows. Only the differences are
-- written, so the audit trail shows exactly what was ticked and unticked. Returns the final
-- set, sorted (byte order).
CREATE FUNCTION app.set_role_permissions(p_role_id uuid, p_codes text[]) RETURNS text[]
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
    v_is_owner boolean;
    v_final text[];
  BEGIN
    SELECT r.is_owner INTO v_is_owner FROM public.company_roles r WHERE r.company_id = v_company AND r.id = p_role_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_is_owner THEN
      RAISE EXCEPTION 'owner_role_locked';
    END IF;
    IF EXISTS (
      SELECT 1 FROM unnest(coalesce(p_codes, '{}'::text[])) AS c (code)
       WHERE c.code IS NULL OR NOT EXISTS (SELECT 1 FROM public.permissions p WHERE p.code = c.code)
    ) THEN
      RAISE EXCEPTION 'unknown_permission';
    END IF;

    WITH RECURSIVE closure (code) AS (
      SELECT c FROM unnest(coalesce(p_codes, '{}'::text[])) AS c
      UNION
      SELECT req FROM closure cl JOIN public.permissions p ON p.code = cl.code, unnest(p.requires) AS req
    )
    SELECT coalesce(array_agg(code ORDER BY code COLLATE "C"), '{}') INTO v_final FROM closure;

    DELETE FROM public.role_permissions rp
     WHERE rp.company_id = v_company AND rp.role_id = p_role_id AND rp.permission_code <> ALL (v_final);
    INSERT INTO public.role_permissions (company_id, role_id, permission_code)
      SELECT v_company, p_role_id, c FROM unnest(v_final) AS c
      ON CONFLICT (role_id, permission_code) DO NOTHING;
    RETURN v_final;
  END
  $$;

-- An inactive role grants nothing. A role with active members cannot be deactivated
-- (role_in_use): move them first. The owner role is never deactivated (owner_role_locked).
CREATE FUNCTION app.set_role_active(p_role_id uuid, p_active boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
    v_is_owner boolean;
  BEGIN
    SELECT r.is_owner INTO v_is_owner FROM public.company_roles r
     WHERE r.company_id = v_company AND r.id = p_role_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_active IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_is_owner AND NOT p_active THEN
      RAISE EXCEPTION 'owner_role_locked';
    END IF;
    IF NOT p_active AND EXISTS (
      SELECT 1 FROM public.memberships m WHERE m.company_id = v_company AND m.role_id = p_role_id AND m.active
    ) THEN
      RAISE EXCEPTION 'role_in_use';
    END IF;
    UPDATE public.company_roles SET active = p_active WHERE company_id = v_company AND id = p_role_id;
  END
  $$;

-- Moves a member of the current company to a role of the current company. The triggers decide
-- last_owner, role_inactive and draft_only_role.
CREATE FUNCTION app.set_member_role(p_user_id uuid, p_role_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.company_roles r WHERE r.company_id = v_company AND r.id = p_role_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.memberships SET role_id = p_role_id WHERE company_id = v_company AND user_id = p_user_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;

-- For the role screen. permissions: every catalogue code for the owner role (is_owner means
-- everything), else its rows; members: active memberships.
CREATE FUNCTION app.list_roles()
  RETURNS TABLE (id uuid, name text, template_key text, is_owner boolean, draft_only boolean, active boolean,
                 permissions text[], members integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
  BEGIN
    RETURN QUERY
      SELECT r.id, r.name, r.template_key, r.is_owner, r.draft_only, r.active,
             CASE WHEN r.is_owner THEN
               (SELECT coalesce(array_agg(p.code ORDER BY p.code COLLATE "C"), '{}') FROM public.permissions p)
             ELSE
               (SELECT coalesce(array_agg(rp.permission_code ORDER BY rp.permission_code COLLATE "C"), '{}')
                  FROM public.role_permissions rp WHERE rp.company_id = r.company_id AND rp.role_id = r.id)
             END,
             (SELECT count(*)::integer FROM public.memberships m
               WHERE m.company_id = r.company_id AND m.role_id = r.id AND m.active)
        FROM public.company_roles r
       WHERE r.company_id = v_company
       ORDER BY r.is_owner DESC, r.created_at, r.name;
  END
  $$;

ALTER FUNCTION app.require_owner() OWNER TO app_owner;
ALTER FUNCTION app.create_role(text, uuid, boolean) OWNER TO app_owner;
ALTER FUNCTION app.rename_role(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.set_role_permissions(uuid, text[]) OWNER TO app_owner;
ALTER FUNCTION app.set_role_active(uuid, boolean) OWNER TO app_owner;
ALTER FUNCTION app.set_member_role(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.list_roles() OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.require_owner() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.create_role(text, uuid, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.rename_role(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_role_permissions(uuid, text[]) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_role_active(uuid, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_member_role(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.list_roles() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.require_owner() TO app_user;
GRANT EXECUTE ON FUNCTION app.create_role(text, uuid, boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app.rename_role(uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_role_permissions(uuid, text[]) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_role_active(uuid, boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_member_role(uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.list_roles() TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. Audit (same list as AUDITED_TABLES in test/audit.test.ts)
-- ---------------------------------------------------------------------------------------------

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.company_roles
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.role_permissions
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('role_id', 'permission_code');
