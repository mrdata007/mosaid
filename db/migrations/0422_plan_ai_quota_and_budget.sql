-- Tie AI monthly USD budget cap to the company's plan tier (as data in public.plan_tiers, plus extra packs)
-- and enforce the monthly AI document reading quota inside intake.read_reserve (0200_inbox_reader.sql).

CREATE OR REPLACE FUNCTION app._ai_limit(p_company uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(
             (SELECT b.monthly_limit_micro_usd FROM public.ai_budgets b WHERE b.company_id = p_company),
             t.monthly_ai_budget_micro_usd
           ) + (app._plan_extra_ai_packs(p_company)::bigint * t.extra_pack_budget_micro_usd)
      FROM public.companies c
      JOIN public.plan_tiers t ON t.code = c.plan_tier
     WHERE c.id = p_company;
  $$;

ALTER FUNCTION app._ai_limit(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ai_limit(uuid) FROM PUBLIC;

-- Restates intake.read_reserve (0200_inbox_reader.sql) adding the monthly AI document quota check
-- (plan_tiers.monthly_ai_docs + current-month extra packs) before reserving USD budget.
CREATE OR REPLACE FUNCTION intake.read_reserve(p_item uuid, p_model text, p_attempt integer) RETURNS TABLE (outcome text, reserve_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r public.inbox_items%ROWTYPE;
    v uuid;
    v_quota integer;
    v_used integer;
  BEGIN
    IF p_model IS NULL OR length(p_model) NOT BETWEEN 1 AND 100 OR p_attempt IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM app._ai_price(p_model, 0);
    SELECT * INTO r FROM public.inbox_items i WHERE i.id = p_item AND i.status = 'reading' FOR UPDATE;
    IF NOT FOUND OR r.attempts <> p_attempt OR r.next_attempt_at <= now() THEN
      RETURN QUERY SELECT 'stale'::text, NULL::uuid;
      RETURN;
    END IF;
    IF NOT intake._as_sender(r) THEN
      UPDATE public.inbox_items SET status = 'not_read', check_reason = 'sender_no_right', next_attempt_at = NULL WHERE id = r.id;
      RETURN QUERY SELECT 'not_read'::text, NULL::uuid;
      RETURN;
    END IF;
    PERFORM intake._read_dead(r.id);

    -- Enforce monthly AI document quota under a per-company advisory lock.
    PERFORM pg_advisory_xact_lock(hashtextextended('ai_doc_quota:' || r.company_id::text, 0));
    SELECT t.monthly_ai_docs + (app._plan_extra_ai_packs(r.company_id) * t.extra_pack_docs)
      INTO v_quota
      FROM public.companies c
      JOIN public.plan_tiers t ON t.code = c.plan_tier
     WHERE c.id = r.company_id;
    v_used := app._plan_used_ai_docs(r.company_id);
    IF v_used >= v_quota THEN
      UPDATE public.inbox_items SET status = 'not_read', check_reason = 'ai_doc_quota', next_attempt_at = NULL WHERE id = r.id;
      RETURN QUERY SELECT 'ai_doc_quota'::text, NULL::uuid;
      RETURN;
    END IF;

    BEGIN
      PERFORM app._ai_budget_reserve('inbox_read', p_model);
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'ai_budget_exceeded' THEN
        RAISE;
      END IF;
      UPDATE public.inbox_items SET status = 'not_read', check_reason = 'ai_budget', next_attempt_at = NULL WHERE id = r.id;
      RETURN QUERY SELECT 'ai_budget'::text, NULL::uuid;
      RETURN;
    END;
    v := gen_random_uuid();
    UPDATE public.inbox_items
       SET ai_reserve_id = v, ai_reserved_at = now(), ai_reserved_model = p_model, next_attempt_at = now() + interval '10 minutes'
     WHERE id = r.id;
    RETURN QUERY SELECT 'ok'::text, v;
  END
  $$;

ALTER FUNCTION intake.read_reserve(uuid, text, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION intake.read_reserve(uuid, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intake.read_reserve(uuid, text, integer) TO app_auth;
