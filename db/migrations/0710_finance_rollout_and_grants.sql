-- 0710: Finance agent V1 staff rollout helper & worker status (spec §2.5, §6; audit SHOULD 3).
--
-- app.admin_set_finance_rollout(p_company, p_in_list, p_model_allowed, p_note):
--   Admin login only (never granted to app_user / app_auth). Refuses non-seed test companies
--   (origin <> 'seed') whenever p_model_allowed = true.
-- finance.worker_status(): summary for the worker CLI --status (app_auth only).

CREATE FUNCTION app.admin_set_finance_rollout(
  p_company_id uuid,
  p_in_list boolean,
  p_model_allowed boolean DEFAULT false,
  p_note text DEFAULT NULL
) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_origin text;
  BEGIN
    IF p_company_id IS NULL OR p_in_list IS NULL OR p_model_allowed IS NULL
       OR (p_note IS NOT NULL AND length(p_note) > 500) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = p_company_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_in_list THEN
      SELECT t.origin INTO v_origin FROM app.test_companies t WHERE t.company_id = p_company_id;
      -- SHOULD 3: refuse non-seed test companies (clone or unknown) whenever a model flag is on.
      IF p_model_allowed AND v_origin IS NOT NULL AND v_origin <> 'seed' THEN
        RAISE EXCEPTION 'forbidden_role';
      END IF;
      INSERT INTO app.finance_agent_rollout (company_id, model_allowed, note, added_at)
      VALUES (p_company_id, p_model_allowed, nullif(btrim(p_note), ''), now())
      ON CONFLICT (company_id) DO UPDATE
        SET model_allowed = EXCLUDED.model_allowed,
            note = coalesce(EXCLUDED.note, app.finance_agent_rollout.note),
            added_at = now();
    ELSE
      DELETE FROM app.finance_agent_rollout WHERE company_id = p_company_id;
    END IF;
  END
  $$;

CREATE FUNCTION finance.worker_status(p_server_mode text DEFAULT 'off') RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = finance, app, public, pg_temp
  AS $$
    SELECT jsonb_build_object(
      'tzOk', finance.tz_ok(),
      'today', app.today(),
      'enabledCompanies', (SELECT count(*)::integer FROM public.finance_agent_settings s WHERE s.enabled AND s.paused_at IS NULL),
      'pausedCompanies', (SELECT count(*)::integer FROM public.finance_agent_settings s WHERE s.enabled AND s.paused_at IS NOT NULL),
      'dueLetters', (SELECT count(*)::integer FROM finance.next_runs('letter', p_server_mode, 200)),
      'dueAlerts', (SELECT count(*)::integer FROM finance.next_runs('alerts', p_server_mode, 200))
    )
  $$;

ALTER FUNCTION app.admin_set_finance_rollout(uuid, boolean, boolean, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.admin_set_finance_rollout(uuid, boolean, boolean, text) FROM PUBLIC;

ALTER FUNCTION finance.worker_status(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION finance.worker_status(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finance.worker_status(text) TO app_auth;
