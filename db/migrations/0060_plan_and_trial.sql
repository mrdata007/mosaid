-- 0060: the 30-day free trial (plan 4b verdict, Brief T: docs/superpowers/plans/2026-11-18-plan-4b-verdict-lock-and-trial.md).
-- REVIEW STOP: an access rule.
--
-- 1. companies.plan_state ('trial' | 'active' | 'locked') and companies.trial_ends_on: a CASABLANCA
--    calendar day, last day included (a date, never a timestamp). Existing companies become 'active'
--    (nobody working today is cut off); a new company starts a trial ending Casablanca-today + 30.
--    CHECK: a trial always has its end date. Neither column is granted to app_user (read through
--    app.plan_status; written only by the admin script through app.admin_set_plan).
-- 2. "Expired" is NOT stored: app._plan_access(state, end, today) computes access:
--      active -> full; locked -> blocked;
--      trial: today <= end -> full; today <= end + 30 -> read_only; after -> blocked.
--    app.plan_status() (definer, STABLE, the caller's company): state, access, is_owner, and for an
--    owner only trial_ends_on / days_left (end - today, while in trial; 30 on day one, 0 on the last).
-- 3. company_plan_events: one row per change, written by app.admin_set_plan (the admin login only,
--    not granted to app_user: `npm run set-plan`). No app role reads or writes it.
-- 4. Nothing is ever deleted automatically. The API applies access (api/src/executor.ts runOp).
--
-- Casablanca day: app._casablanca_day(ts) = (ts AT TIME ZONE 'Africa/Casablanca')::date. Note the
-- tz database moved Morocco to UTC+0 on 2026-09-20; the zone name keeps any later change right.

CREATE TYPE app.plan_state AS ENUM ('trial', 'active', 'locked');
ALTER TYPE app.plan_state OWNER TO app_owner;

CREATE FUNCTION app._casablanca_day(p_at timestamptz) RETURNS date
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT (p_at AT TIME ZONE 'Africa/Casablanca')::date $$;

-- Pure: the one rule from (state, last trial day, today) to access.
CREATE FUNCTION app._plan_access(p_state app.plan_state, p_trial_ends_on date, p_today date) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE
             WHEN p_state = 'active' THEN 'full'
             WHEN p_state = 'trial' AND p_trial_ends_on IS NOT NULL AND p_today <= p_trial_ends_on THEN 'full'
             WHEN p_state = 'trial' AND p_trial_ends_on IS NOT NULL AND p_today <= p_trial_ends_on + 30 THEN 'read_only'
             ELSE 'blocked'
           END
  $$;

-- Existing rows -> active (the ADD COLUMN default), then new rows -> trial.
ALTER TABLE public.companies ADD COLUMN plan_state app.plan_state NOT NULL DEFAULT 'active';
ALTER TABLE public.companies ADD COLUMN trial_ends_on date;
ALTER TABLE public.companies ALTER COLUMN plan_state SET DEFAULT 'trial';
ALTER TABLE public.companies ALTER COLUMN trial_ends_on SET DEFAULT (app._casablanca_day(now()) + 30);
ALTER TABLE public.companies ADD CONSTRAINT companies_trial_has_end CHECK (plan_state <> 'trial' OR trial_ends_on IS NOT NULL);

CREATE TABLE public.company_plan_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES public.companies (id),
  at            timestamptz NOT NULL DEFAULT now(),
  from_state    app.plan_state NOT NULL,
  to_state      app.plan_state NOT NULL,
  trial_ends_on date,
  note          text CHECK (note IS NULL OR length(note) <= 500)
);
ALTER TABLE public.company_plan_events OWNER TO app_owner;
ALTER TABLE public.company_plan_events ENABLE ROW LEVEL SECURITY;
-- No grant to app_user: this policy only keeps the RLS meta-test rule (every tenant table has one).
CREATE POLICY company_plan_events_select ON public.company_plan_events FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.is_owner()));

-- The caller's company. Any member (shop phone included); dates for the owner only.
CREATE FUNCTION app.plan_status()
  RETURNS TABLE (state text, access text, is_owner boolean, trial_ends_on date, days_left integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_state app.plan_state;
    v_end date;
    v_today date := app._casablanca_day(now());
    v_owner boolean;
  BEGIN
    PERFORM app.require_member();
    SELECT c.plan_state, c.trial_ends_on INTO v_state, v_end FROM public.companies c WHERE c.id = app.current_company_id();
    IF v_state IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    v_owner := app.is_owner();
    RETURN QUERY SELECT v_state::text,
                        app._plan_access(v_state, v_end, v_today),
                        v_owner,
                        CASE WHEN v_owner THEN v_end END,
                        CASE WHEN v_owner AND v_state = 'trial' THEN (v_end - v_today) END;
  END
  $$;

-- Admin only (the migration login; never granted to app_user). Moves the plan and writes one event.
-- trial: ends Casablanca-today + p_trial_days (default 30; 1..365). active / locked: p_trial_days must
-- be NULL and the old end date is kept (history). Unknown state -> invalid_input (enum cast).
CREATE FUNCTION app.admin_set_plan(p_company_id uuid, p_state text, p_trial_days integer, p_note text) RETURNS date
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_from app.plan_state;
    v_to app.plan_state;
    v_end date;
  BEGIN
    IF p_state IS NULL OR p_state NOT IN ('trial', 'active', 'locked') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    v_to := p_state::app.plan_state;
    IF v_to <> 'trial' AND p_trial_days IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_trial_days IS NOT NULL AND (p_trial_days < 1 OR p_trial_days > 365) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT c.plan_state, c.trial_ends_on INTO v_from, v_end FROM public.companies c WHERE c.id = p_company_id FOR UPDATE;
    IF v_from IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_to = 'trial' THEN
      v_end := app._casablanca_day(now()) + coalesce(p_trial_days, 30);
    END IF;
    UPDATE public.companies SET plan_state = v_to, trial_ends_on = v_end WHERE id = p_company_id;
    INSERT INTO public.company_plan_events (company_id, from_state, to_state, trial_ends_on, note)
    VALUES (p_company_id, v_from, v_to, v_end, nullif(btrim(p_note), ''));
    RETURN v_end;
  END
  $$;

ALTER FUNCTION app._casablanca_day(timestamptz) OWNER TO app_owner;
ALTER FUNCTION app._plan_access(app.plan_state, date, date) OWNER TO app_owner;
ALTER FUNCTION app.plan_status() OWNER TO app_owner;
ALTER FUNCTION app.admin_set_plan(uuid, text, integer, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._casablanca_day(timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._plan_access(app.plan_state, date, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.plan_status() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.admin_set_plan(uuid, text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.plan_status() TO app_user;
