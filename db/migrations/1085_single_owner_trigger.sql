-- 1085: database-level single-owner membership rule (defence in depth beyond 0930).
-- 0930 refused is_owner = true in app.create_member, app.create_shop_account and app.set_member_role,
-- leaving direct writes to public.memberships (and any future SQL path) unchecked.
-- Before installing the triggers, clean up credential-less synthetic duplicate owners in companies
-- listed in app.test_companies, and fail deployment loudly if any duplicate owner remains anywhere.
-- These AFTER INSERT / AFTER UPDATE statement triggers (with transition table) guarantee at most
-- one owner membership row per company after every statement completes, active and backed by an
-- active non-shop user. Single-statement atomic swaps (old owner -> demoted role, new owner ->
-- owner role) satisfy both this rule and the 0013/0014 last_owner rule regardless of row scan order.

DO $$
DECLARE
  v_demoted record;
  v_dup record;
BEGIN
  -- Demote credential-less synthetic duplicate owners in registered test companies only,
  -- keeping the credentialed test owner (or the newest active row if all lack credentials).
  FOR v_demoted IN
    WITH ranked AS (
      SELECT m.company_id,
             m.user_id,
             (c.user_id IS NOT NULL) AS has_cred,
             row_number() OVER (
               PARTITION BY m.company_id
               ORDER BY (c.user_id IS NOT NULL) DESC, m.active DESC, m.created_at DESC, m.user_id ASC
             ) AS rn,
             count(*) OVER (PARTITION BY m.company_id) AS n_owners
        FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        LEFT JOIN auth.credentials c ON c.user_id = m.user_id
       WHERE r.is_owner
    )
    SELECT rk.company_id,
           rk.user_id,
           (
             SELECT dr.id
               FROM public.company_roles dr
              WHERE dr.company_id = rk.company_id
                AND NOT dr.is_owner
                AND dr.active
              ORDER BY dr.draft_only ASC, (dr.template_key = 'office') DESC NULLS LAST, dr.name
              LIMIT 1
           ) AS demote_role_id
      FROM ranked rk
      JOIN app.test_companies tc ON tc.company_id = rk.company_id
     WHERE rk.n_owners > 1
       AND rk.rn > 1
       AND NOT rk.has_cred
  LOOP
    IF v_demoted.demote_role_id IS NULL THEN
      RAISE EXCEPTION 'duplicate_owner_no_demote_role: company %', v_demoted.company_id;
    END IF;
    UPDATE public.memberships
       SET role_id = v_demoted.demote_role_id
     WHERE company_id = v_demoted.company_id
       AND user_id = v_demoted.user_id;
  END LOOP;

  -- Fail loudly if any company still has >1 owner row (non-test companies or multiple credentialed owners).
  SELECT m.company_id, count(*) AS n
    INTO v_dup
    FROM public.memberships m
    JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
   WHERE r.is_owner
   GROUP BY m.company_id
  HAVING count(*) > 1
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'duplicate_owner_exists: company % has % owners', v_dup.company_id, v_dup.n;
  END IF;
END
$$;

CREATE FUNCTION app._assert_single_owner(p_company_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_bad record;
  BEGIN
    -- Lock order matches app.assert_company_has_owner (0013): serialize concurrent owner changes per company.
    -- This relies on READ COMMITTED (the API's isolation level for writes): after waiting on the company
    -- lock, the count below sees the other transaction's committed owner row. Under REPEATABLE READ or
    -- SERIALIZABLE the snapshot is taken before the wait, so two concurrent inserts could both pass.
    -- Do not run membership writes at a higher isolation level without revisiting this check.
    PERFORM 1 FROM public.companies WHERE id = p_company_id FOR UPDATE;
    IF (
      SELECT count(*)
        FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
       WHERE m.company_id = p_company_id AND r.is_owner
    ) > 1 THEN
      RAISE EXCEPTION 'owner_role_not_assignable';
    END IF;
    SELECT m.active, u.is_shop_account, u.active AS user_active
      INTO v_bad
      FROM public.memberships m
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
      JOIN public.users u ON u.id = m.user_id
     WHERE m.company_id = p_company_id
       AND r.is_owner
       AND (NOT m.active OR u.is_shop_account OR NOT u.active)
     LIMIT 1;
    IF FOUND THEN
      IF v_bad.is_shop_account THEN
        RAISE EXCEPTION 'owner_shop_account';
      END IF;
      RAISE EXCEPTION 'last_owner';
    END IF;
  END
  $$;

ALTER FUNCTION app._assert_single_owner(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._assert_single_owner(uuid) FROM PUBLIC;

CREATE FUNCTION app.tg_memberships_single_owner() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_cid uuid;
  BEGIN
    FOR v_cid IN
      SELECT DISTINCT n.company_id
        FROM new_rows n
        JOIN public.company_roles r ON r.company_id = n.company_id AND r.id = n.role_id
       WHERE r.is_owner
       ORDER BY n.company_id
    LOOP
      PERFORM app._assert_single_owner(v_cid);
    END LOOP;
    RETURN NULL;
  END
  $$;

ALTER FUNCTION app.tg_memberships_single_owner() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_memberships_single_owner() FROM PUBLIC;

-- Dedicated AFTER UPDATE trigger function referencing OLD TABLE so updates that do not alter
-- role_id or active (e.g. voice_language) skip locking public.companies and cannot deadlock.
CREATE FUNCTION app.tg_memberships_single_owner_upd() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_cid uuid;
  BEGIN
    FOR v_cid IN
      SELECT DISTINCT n.company_id
        FROM new_rows n
        JOIN public.company_roles r ON r.company_id = n.company_id AND r.id = n.role_id
        LEFT JOIN old_rows o ON o.company_id = n.company_id AND o.user_id = n.user_id
       WHERE r.is_owner
         AND (
           o.user_id IS NULL
           OR n.role_id IS DISTINCT FROM o.role_id
           OR n.active IS DISTINCT FROM o.active
         )
       ORDER BY n.company_id
    LOOP
      PERFORM app._assert_single_owner(v_cid);
    END LOOP;
    RETURN NULL;
  END
  $$;

ALTER FUNCTION app.tg_memberships_single_owner_upd() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_memberships_single_owner_upd() FROM PUBLIC;

-- Statement-level triggers with transition table run after the entire SQL statement completes,
-- so single-statement atomic swaps succeed regardless of row order while multi-row / concurrent
-- second-owner attempts fail with owner_role_not_assignable.
CREATE TRIGGER memberships_single_owner_ins
  AFTER INSERT ON public.memberships
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_memberships_single_owner();

CREATE TRIGGER memberships_single_owner_upd
  AFTER UPDATE ON public.memberships
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_memberships_single_owner_upd();
