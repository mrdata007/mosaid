-- 1521: Mosaid IA usage bar (owner's decision 2026-12-14). app.text_chat_status also returns the share of the
-- month's AI allowance already used, as a whole percent, a level and the reset day, so every member sees the
-- wall coming. Percent only: no money, no tokens, no cost ever leaves this function.
--   used_percent  integer 0-100 = floor(committed * 100 / limit) where committed = app._ai_committed (spent this
--                 month + runs in flight, the figure the reserve checks) and limit = app._ai_limit. Capped at 100.
--                 A limit of 0, or a budget that cannot take one more text turn (budget_blocked), reads 100.
--   usage_level   'exhausted' when budget_blocked or used_percent = 100; 'near' at >= 80; 'ok' below.
--   resets_on     the first day of next month, Casablanca time (the month of app._ai_month_start), as text
--                 'YYYY-MM-DD' built here (to_char), so no server or driver timezone can shift the day.
-- Only app.text_chat_status changes (its result columns grow, so DROP + CREATE); same body for enabled /
-- allowed / budget_blocked, same owner, SECURITY DEFINER, search_path, grants. How the budget is counted and
-- enforced (_ai_committed, _ai_limit, _ai_worst_case, _ai_budget_reserve, text_chat_begin / finish) is untouched.

DROP FUNCTION IF EXISTS app.text_chat_status(text);

-- Any member (shop phone too: sees allowed = false). Flags and a percent only, no amounts.
CREATE FUNCTION app.text_chat_status(p_model text)
  RETURNS TABLE (enabled boolean, allowed boolean, budget_blocked boolean, used_percent integer, usage_level text, resets_on text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    u uuid := app.current_user_id();
    d uuid := app.current_device_id();
    v_limit bigint;
    v_committed bigint;
    v_blocked boolean;
    v_pct integer;
  BEGIN
    PERFORM app.require_member();
    c := app.current_company_id();
    IF p_model IS NULL OR length(p_model) NOT BETWEEN 1 AND 100 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM app._ai_price(p_model, 0);
    v_limit := app._ai_limit(c);
    v_committed := app._ai_committed(c);
    v_blocked := v_committed + app._ai_worst_case('text_chat', p_model) > v_limit;
    v_pct := CASE
      WHEN v_blocked OR coalesce(v_limit, 0) <= 0 THEN 100
      ELSE least(100, greatest(0, (v_committed * 100) / v_limit))::integer
    END;
    RETURN QUERY
      SELECT x.text_chat,
             app._voice_chat_allowed()
               AND NOT EXISTS (SELECT 1 FROM public.users xu WHERE xu.id = u AND xu.is_shop_account)
               AND NOT EXISTS (SELECT 1 FROM public.enrolled_devices xd WHERE xd.id = d AND xd.kind IN ('shop', 'connector')),
             v_blocked,
             v_pct,
             CASE WHEN v_blocked OR v_pct >= 100 THEN 'exhausted' WHEN v_pct >= 80 THEN 'near' ELSE 'ok' END,
             to_char(date_trunc('month', now() AT TIME ZONE 'Africa/Casablanca') + interval '1 month', 'YYYY-MM-DD')
        FROM public.companies x WHERE x.id = c;
  END
  $$;
ALTER FUNCTION app.text_chat_status(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.text_chat_status(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.text_chat_status(text) TO app_user;
