-- 1481: Trial companies receive the same monthly Mosaid IA budget as the Atelier plan (UX-03).
--   - Test / cloned companies (app.test_companies): stay capped at coalesce(b.monthly_limit_micro_usd, 0)
--     so test copies never burn real API budget unless staff sets an explicit public.ai_budgets row.
--   - Real trial companies (c.plan_state = 'trial', not in app.test_companies): default monthly cap is
--     read live from public.plan_tiers WHERE code = 'atelier' (currently 5 000 000 micro-USD = 5 USD/mo)
--     plus any extra AI packs; explicit staff public.ai_budgets overrides still take precedence.
--   - Paid / active (and locked) companies: unchanged — their own plan_tier's monthly_ai_budget_micro_usd
--     (or explicit public.ai_budgets override) + extra AI packs.
-- Restates app._ai_limit from 0550_test_companies.sql (last definition). Every AI budget consumer
-- (app._ai_budget_reserve, app.ai_budget_state, app.text_chat_status, app.voice_chat_status,
-- app.plan_summary, app.ai_usage_summary, intake.read_reserve, staff.*) reads live from app._ai_limit.

CREATE OR REPLACE FUNCTION app._ai_limit(p_company uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE
      WHEN EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = p_company)
        THEN coalesce(b.monthly_limit_micro_usd, 0)
      WHEN c.plan_state = 'trial'
        THEN coalesce(
               b.monthly_limit_micro_usd,
               (SELECT a.monthly_ai_budget_micro_usd FROM public.plan_tiers a WHERE a.code = 'atelier')
             ) + app._plan_extra_ai_packs(p_company)::bigint * t.extra_pack_budget_micro_usd
      ELSE coalesce(b.monthly_limit_micro_usd, t.monthly_ai_budget_micro_usd)
        + app._plan_extra_ai_packs(p_company)::bigint * t.extra_pack_budget_micro_usd
    END
    FROM public.companies c
    JOIN public.plan_tiers t ON t.code = c.plan_tier
    LEFT JOIN public.ai_budgets b ON b.company_id = c.id
    WHERE c.id = p_company
  $$;

ALTER FUNCTION app._ai_limit(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ai_limit(uuid) FROM PUBLIC;
