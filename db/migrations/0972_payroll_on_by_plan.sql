-- Payroll follows the plan (Ali, 2026-12-01): on for the Pro and Marchés plans, off for Atelier. The owner of a Pro /
-- Marchés company can still switch it off (and back on).
--
-- MODEL (the old switch is not reused with a new meaning):
--   * public.plan_tiers.payroll boolean: the plan includes payroll. Data, like the AI budget of a plan (0422): pro and
--     marches true, atelier false.
--   * public.companies.payroll_opt_out boolean DEFAULT false: the owner switched payroll off. Written only by
--     app.set_payroll_enabled. A plan change never touches it, so an owner's "off" survives Pro <-> Marchés.
--   * Effective rule, computed live at every call (no stored copy that a later plan change could leave stale):
--       app.payroll_enabled() = app.payroll_in_plan() AND NOT companies.payroll_opt_out
--     A new company (default plan 'pro', 0420) and a company whose plan changes (app.admin_set_plan_tier, any UPDATE
--     of plan_tier) follow the rule with no extra step. Every reader keeps calling app.payroll_enabled(): the row
--     policies of the pay tables, app.require_payroll_enabled(), app._payroll_guard, me.permissions.
--   * companies.payroll_enabled (0950), the old opt-in switch, is retired: no function reads it any more. It is kept,
--     not dropped (no destructive change), and its value is ignored.
--   * app.set_payroll_enabled(true) on a plan without payroll (Atelier) raises plan_upgrade_required (403). Off is
--     always accepted from the owner (it only records the owner's choice).
--
-- Unchanged: the payroll AI wall (app._payroll_wall, app._payroll_ai_channel, 0950; the ledger wall, 0971), the
-- permissions and role grants, the PIN rules, the signed legal rates, and what plan_state = 'locked' blocks (the API
-- plan gate, before any of this runs).
--
-- Standard rubrics: pay_rubrics has FORCE ROW LEVEL SECURITY with a payroll.prepare term, so it cannot be filled from a
-- trigger on companies (no user there). They are seeded (idempotent, a rubric already there is never touched):
--   * now, for every company where payroll is on (migration login, BYPASSRLS), as 0952 did for the opted-in ones;
--   * when the owner switches payroll back on (app.set_payroll_enabled, as before);
--   * when payroll.prepare opens a month (app.payroll_run_open_once): a new company or one that moves to Pro has them
--     before its first pay run is computed or posted.
--
-- Restated (copied from the migration applied last that defines each; changes marked):
--   app.payroll_enabled()               0950:34   reads the plan and the opt-out instead of companies.payroll_enabled
--   app.set_payroll_enabled(boolean)    0952:184  plan_upgrade_required; writes payroll_opt_out
--   app.payroll_run_open_once(...)      0957:579  + PERFORM app._payroll_seed_rubrics() before the run is created
-- New: app.payroll_in_plan().
-- Not restated: app.require_payroll_enabled() (0950:39) and app._payroll_guard (0952:16) call app.payroll_enabled().

-- ---------------------------------------------------------------------------------------------
-- 1. Data
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.plan_tiers ADD COLUMN payroll boolean NOT NULL DEFAULT false;
UPDATE public.plan_tiers SET payroll = (code IN ('pro', 'marches'));

ALTER TABLE public.companies ADD COLUMN payroll_opt_out boolean NOT NULL DEFAULT false;
GRANT SELECT (payroll_opt_out) ON public.companies TO app_user;

COMMENT ON COLUMN public.plan_tiers.payroll IS 'The plan includes payroll (0972).';
COMMENT ON COLUMN public.companies.payroll_opt_out IS
  'The owner switched payroll off (0972). Payroll is on when the plan includes it and this is false.';
COMMENT ON COLUMN public.companies.payroll_enabled IS
  'Retired by 0972: no longer read. Payroll follows plan_tiers.payroll and payroll_opt_out.';

-- ---------------------------------------------------------------------------------------------
-- 2. The rule
-- ---------------------------------------------------------------------------------------------
-- The caller's company plan includes payroll (false without a company). app.company_plan_tier() (0420) reads the plan.
CREATE FUNCTION app.payroll_in_plan() RETURNS boolean
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT coalesce((SELECT t.payroll FROM public.plan_tiers t WHERE t.code = app.company_plan_tier()), false)
$$;
ALTER FUNCTION app.payroll_in_plan() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_in_plan() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payroll_in_plan() TO app_user;

-- Restated from 0950_payroll_permissions.sql:34. Changed: the plan and the owner's opt-out decide (was: the
-- companies.payroll_enabled switch).
CREATE OR REPLACE FUNCTION app.payroll_enabled() RETURNS boolean
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT app.payroll_in_plan()
     AND coalesce((SELECT NOT c.payroll_opt_out FROM public.companies c WHERE c.id = app.current_company_id()), false)
$$;
ALTER FUNCTION app.payroll_enabled() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_enabled() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payroll_enabled() TO app_user;

-- Restated from 0952_payroll_settings_rubrics.sql:184. Changed: on is refused on a plan without payroll
-- (plan_upgrade_required); the owner's choice is stored in payroll_opt_out (was: payroll_enabled). Turning payroll on
-- still seeds the rubrics of the company.
CREATE OR REPLACE FUNCTION app.set_payroll_enabled(p_on boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._payroll_wall();
  IF NOT app.is_owner() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  IF p_on IS NULL THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF p_on AND NOT app.payroll_in_plan() THEN
    RAISE EXCEPTION 'plan_upgrade_required';
  END IF;
  UPDATE public.companies SET payroll_opt_out = NOT p_on
   WHERE id = app.current_company_id() AND payroll_opt_out IS DISTINCT FROM NOT p_on;
  IF p_on THEN
    PERFORM app._payroll_seed_rubrics();
  END IF;
  RETURN p_on;
END $$;
ALTER FUNCTION app.set_payroll_enabled(boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.set_payroll_enabled(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_payroll_enabled(boolean) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. Standard rubrics
-- ---------------------------------------------------------------------------------------------
-- Every company where payroll is on now (migration login, BYPASSRLS). Same rows as app._payroll_seed_rubrics (0969).
INSERT INTO public.pay_rubrics (company_id, code, label_fr, label_ar, kind, in_cnss_base, in_ir_base,
                                in_seniority_base, in_overtime_base, ledger_key, system, active, position)
SELECT c.id, r.code, r.label_fr, r.label_ar, r.kind, r.in_cnss_base, r.in_ir_base, r.in_seniority_base,
       r.in_overtime_base, r.ledger_key, true, r.active, r."position"
  FROM public.companies c
  JOIN public.plan_tiers t ON t.code = c.plan_tier
 CROSS JOIN app._payroll_rubric_seed() r
 WHERE t.payroll AND NOT c.payroll_opt_out
ON CONFLICT (company_id, code) DO NOTHING;

-- Restated from 0957_pay_run_functions.sql:579. Changed: the company's standard rubrics are seeded (idempotent) before
-- the run is created, for a company that got payroll from its plan without the owner switching it on.
CREATE OR REPLACE FUNCTION app.payroll_run_open_once(p_event uuid, p_year integer, p_month integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'pay_run_open';
  h text;
  v uuid;
  x record;
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF p_year IS NULL OR p_month IS NULL OR p_year NOT BETWEEN 2000 AND 2200 OR p_month NOT BETWEEN 1 AND 12 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_year, p_month)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  PERFORM app._payroll_seed_rubrics();
  BEGIN
    INSERT INTO public.pay_runs (company_id, year, month, kind, prepared_by, client_event_id)
    VALUES (c, p_year, p_month, 'principal', app.current_user_id(), p_event)
    RETURNING id INTO v;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'run_exists';
  END;
  PERFORM app._payroll_run_sync(v);
  -- The people left out are listed with their reason from the start; time is read at compute.
  FOR x IN SELECT pe.id, pe.employee_id FROM public.pay_run_employees pe WHERE pe.company_id = c AND pe.run_id = v LOOP
    UPDATE public.pay_run_employees pe SET excluded_reason = app._payroll_run_build(v, x.employee_id) ->> 'excluded_reason'
     WHERE pe.company_id = c AND pe.id = x.id;
  END LOOP;
  RETURN app._event_end(p_event, k, h, v);
END $$;
ALTER FUNCTION app.payroll_run_open_once(uuid, integer, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_run_open_once(uuid, integer, integer) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_run_open_once(uuid, integer, integer) TO app_user;
