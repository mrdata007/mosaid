-- C1: payroll permissions, opt-in and the transaction boundary shared by payroll and HR files.
-- Opt-in affects only the caller's company. Existing role grants are deliberately left intact.
ALTER TABLE public.companies ADD COLUMN payroll_enabled boolean NOT NULL DEFAULT false;
GRANT SELECT (payroll_enabled) ON public.companies TO app_user;

INSERT INTO public.permissions (code, requires, shop_safe, connector_safe) VALUES
  ('payroll.view',    '{wages.view}', false, false),
  ('payroll.prepare', '{payroll.view,employees.edit,wages.edit}', false, false),
  ('payroll.check',   '{payroll.view}', false, false),
  ('payroll.post',    '{payroll.view}', false, false),
  ('payroll.pay',     '{payroll.view}', false, false),
  ('payroll.declare', '{payroll.view}', false, false);

-- app.create_template_roles (0771) applies these defaults when it creates a new rh role.
-- In existing companies only owners receive payroll rights. They grant rights to their existing rh role manually.
INSERT INTO public.template_role_permissions (template_key, permission_code) VALUES
  ('rh', 'payroll.view'), ('rh', 'payroll.prepare'), ('rh', 'payroll.declare'), ('rh', 'payroll.pay');

CREATE FUNCTION app._payroll_ai_channel() RETURNS boolean
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
BEGIN
  RETURN coalesce(nullif(current_setting('app.ai_channel', true), ''), '0') <> '0' OR app.is_connector();
END $$;

-- Independent of the switch: a connector or model-backed session may never read RH files.
CREATE FUNCTION app._payroll_wall() RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
BEGIN
  IF app._payroll_ai_channel() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
END $$;

CREATE FUNCTION app.payroll_enabled() RETURNS boolean
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT coalesce((SELECT c.payroll_enabled FROM public.companies c WHERE c.id = app.current_company_id()), false)
$$;

CREATE FUNCTION app.require_payroll_enabled() RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._payroll_wall();
  IF NOT app.payroll_enabled() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
END $$;

CREATE FUNCTION app.set_payroll_enabled(p_on boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._payroll_wall();
  IF NOT app.is_owner() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  IF p_on IS NULL THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  UPDATE public.companies SET payroll_enabled = p_on
   WHERE id = app.current_company_id() AND payroll_enabled IS DISTINCT FROM p_on;
  RETURN p_on;
END $$;

ALTER FUNCTION app._payroll_ai_channel() OWNER TO app_owner;
ALTER FUNCTION app._payroll_wall() OWNER TO app_owner;
ALTER FUNCTION app.payroll_enabled() OWNER TO app_owner;
ALTER FUNCTION app.require_payroll_enabled() OWNER TO app_owner;
ALTER FUNCTION app.set_payroll_enabled(boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_ai_channel(), app._payroll_wall(), app.payroll_enabled(),
  app.require_payroll_enabled(), app.set_payroll_enabled(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._payroll_ai_channel(), app._payroll_wall(), app.payroll_enabled(),
  app.require_payroll_enabled(), app.set_payroll_enabled(boolean) TO app_user;

-- Restated from 0903_connector_rh_drive_wall.sql, including its connector rule.
CREATE OR REPLACE FUNCTION app.drive_level(p_folder uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_role uuid;
    v_owner boolean;
    v_rule_folder uuid;
    v_level text;
    v_root_key text;
    v_ai boolean := app._payroll_ai_channel();
  BEGIN
    IF c IS NULL OR p_folder IS NULL THEN
      RETURN 'none';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder) THEN
      RETURN 'none';
    END IF;
    SELECT r.id, r.is_owner INTO v_role, v_owner
      FROM public.memberships m
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
     WHERE m.company_id = c AND m.user_id = app.current_user_id() AND r.active;
    IF v_role IS NULL THEN
      RETURN 'none';
    END IF;
    IF v_owner AND NOT v_ai THEN
      RETURN 'write';
    END IF;
    IF NOT app.has_permission('drive.view') THEN
      RETURN 'none';
    END IF;
    -- The system root of the folder (depth bound: moves refuse cycles).
    WITH RECURSIVE up2 (id, parent_id, system_key, depth) AS (
      SELECT f.id, f.parent_id, f.system_key, 0 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder
      UNION ALL
      SELECT f.id, f.parent_id, f.system_key, u.depth + 1
        FROM public.drive_folders f JOIN up2 u ON f.company_id = c AND f.id = u.parent_id
       WHERE u.depth < 64
    )
    SELECT up2.system_key INTO v_root_key FROM up2 WHERE up2.parent_id IS NULL;
    -- Reject unresolved ancestry too: a depth limit must never disclose a nested RH file.
    IF v_ai AND (NOT FOUND OR v_root_key = 'rh') THEN
      RETURN 'none';
    END IF;
    IF v_owner AND NOT app.is_connector() THEN
      RETURN 'write';
    END IF;
    -- The nearest folder with a rule: the folder itself, then its parents (depth bound: moves refuse cycles).
    WITH RECURSIVE up (id, parent_id, depth) AS (
      SELECT f.id, f.parent_id, 0 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder
      UNION ALL
      SELECT f.id, f.parent_id, u.depth + 1
        FROM public.drive_folders f JOIN up u ON f.company_id = c AND f.id = u.parent_id
       WHERE u.depth < 64
    )
    SELECT u.id INTO v_rule_folder
      FROM up u
     WHERE EXISTS (SELECT 1 FROM public.drive_folder_access a WHERE a.company_id = c AND a.folder_id = u.id)
     ORDER BY u.depth
     LIMIT 1;
    IF v_rule_folder IS NULL THEN
      v_level := 'write';
      -- Verdict D1 F2 + Ali decision 16 (0101): the RH system root without any rule is closed to whoever
      -- lacks employees.edit (owner, admin, rh; the Checker and finance are out);
      -- 0068: the marches root likewise to whoever lacks tenders.view.
      IF (v_root_key = 'rh' AND NOT app.has_permission('employees.edit'))
         OR (v_root_key = 'marches' AND NOT app.has_permission('tenders.view')) THEN
        RETURN 'none';
      END IF;
    ELSE
      SELECT a.level INTO v_level FROM public.drive_folder_access a
       WHERE a.company_id = c AND a.folder_id = v_rule_folder AND a.role_id = v_role;
      v_level := coalesce(v_level, 'none');
    END IF;
    IF v_level = 'write' AND NOT app.has_permission('drive.upload') THEN
      v_level := 'read';
    END IF;
    RETURN v_level;
  END
  $$;

ALTER FUNCTION app.drive_level(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_level(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_level(uuid) TO app_user;

-- From 0268_bank_statements.sql (unchanged bank.view guard and return shape). The creation
-- of payroll.view makes the prior dormant personal-label branch reachable for the first time.
CREATE OR REPLACE FUNCTION app.bank_lines(p_statement uuid) RETURNS TABLE
  (id uuid, line_no integer, booked_on date, label text, amount_centimes bigint, printed_centimes bigint, accountant_review boolean, keyword_flag boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  v_payroll boolean;
BEGIN
  -- Raw statement text and running balances can contain individual pay even without a personal flag.
  PERFORM app._payroll_wall();
  PERFORM app.require_permission('bank.view');
  v_payroll := app.payroll_enabled() AND app.has_permission('payroll.view');
  RETURN QUERY SELECT l.id,l.line_no,l.booked_on,
    CASE WHEN l.personal AND NOT v_payroll THEN 'Virement — masqué' ELSE l.label END,
    l.amount_centimes,l.printed_centimes,l.accountant_review,l.keyword_flag FROM public.bank_statement_lines l
    WHERE l.company_id = app.current_company_id() AND l.statement_id=p_statement ORDER BY l.line_no;
END $$;

ALTER FUNCTION app.bank_lines(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.bank_lines(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.bank_lines(uuid) TO app_user;
