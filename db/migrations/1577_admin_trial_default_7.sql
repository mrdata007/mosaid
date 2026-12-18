-- 1577: an admin / staff / CLI trial without a number of days is now 7 days (Ali, 2026-12-18). The free trial is
-- 7 days everywhere (site, pricing, sign-up, the app; contract PRICING_TERMS.trialDays; the column default of a NEW
-- company has been Casablanca-today + 7 since 1560, re-asserted by 1574). The admin path still started a 30-day trial
-- when no number of days was given: app.admin_set_plan (0060, its only definition until now), reached by
--   - the admin console "Prolonger l'essai" (staff.set_plan_pinned 1494 -> staff.set_plan_once 1392 -> this),
--   - the server CLI `npm run set-plan -- --state trial` without --trial-days (api/src/cli/set-plan.ts).
--
-- What changes: ONE line of 0060's body, the default of p_trial_days when NULL: coalesce(p_trial_days, 30) ->
-- coalesce(p_trial_days, 7). Header comment updated to match.
-- What does NOT change: an explicit number of days (1..365, still refused outside it; 30 for a pilot still works),
-- active / locked (no days, old end kept), the one company_plan_events row per change, the 30 read-only days after a
-- trial ends (app._plan_access), the column default (+7), and every existing company's trial_ends_on (no UPDATE, no
-- backfill: only a FUTURE call without days ends at today + 7).
-- No table change. CREATE OR REPLACE keeps owner and rights; restated anyway (same as 0060).

-- Admin only (the migration login; never granted to app_user). Moves the plan and writes one event.
-- trial: ends Casablanca-today + p_trial_days (default 7; 1..365). active / locked: p_trial_days must
-- be NULL and the old end date is kept (history). Unknown state -> invalid_input (enum cast).
CREATE OR REPLACE FUNCTION app.admin_set_plan(p_company_id uuid, p_state text, p_trial_days integer, p_note text) RETURNS date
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
      v_end := app._casablanca_day(now()) + coalesce(p_trial_days, 7);
    END IF;
    UPDATE public.companies SET plan_state = v_to, trial_ends_on = v_end WHERE id = p_company_id;
    INSERT INTO public.company_plan_events (company_id, from_state, to_state, trial_ends_on, note)
    VALUES (p_company_id, v_from, v_to, v_end, nullif(btrim(p_note), ''));
    RETURN v_end;
  END
  $$;

ALTER FUNCTION app.admin_set_plan(uuid, text, integer, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.admin_set_plan(uuid, text, integer, text) FROM PUBLIC;
