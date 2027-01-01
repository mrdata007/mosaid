-- 1636: the finance agent's warnings in the assistant's daily list and in the morning alert (Boss, 2026-12-31: "make mosaid do
-- what agent F does"; first step: the odd entries).
--
-- REVIEW STOP: what a person is told, reads made outside a session.
--
-- The nightly rules (0706-0710) find odd entries: a bill entered twice, an unusual price, cash without a paper, missing stock...
-- Until now they were only on their own screen. This adds one more line, "warnings", next to late / stock / papers (1634):
--   * a number only, never which entry;
--   * the same alerts as finance_alerts_count: still open (nouveau, vu), each one through app._finance_can_see_alert;
--   * no such line at all while the agent is off on the server or in the company, or for a person with no right to any rule;
--   * never for an AI channel, a connector or a shop account (assistant_alert_rights, `person`);
--   * in the morning alert a warning rings once: its key is the alert's id.
-- The server mode (FINANCE_AGENT) comes from the API, as for the finance agent's own operations. Without it: off.
-- Restated from their latest bodies (1634): _assistant_business, assistant_today, assistant_alert_take. They gain a parameter with
-- a default, so the API of the version before keeps working during a release.
--
-- Rollback: restore the three functions of 1634, drop _assistant_warnings_on and _assistant_warnings.

SET LOCAL lock_timeout = '5s';

-- May the caller be told of warnings at all?
CREATE FUNCTION app._assistant_warnings_on(p_mode text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT NOT app._payroll_ai_channel()
       AND EXISTS (SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
                    WHERE m.company_id = app.current_company_id() AND m.user_id = app.current_user_id()
                      AND m.active AND u.active AND NOT u.is_shop_account)
       AND app._finance_company_allowed(app.current_company_id(), p_mode, false)
       AND EXISTS (SELECT 1 FROM public.finance_agent_settings s WHERE s.company_id = app.current_company_id() AND s.enabled)
       AND EXISTS (SELECT 1 FROM public.finance_rule_permissions r WHERE r.kind = 'rule' AND app._finance_has_rule_perms(r.key))
  $$;

-- The open warnings the caller may see (ids only). Definer: the table is not open to app_user (0706).
CREATE FUNCTION app._assistant_warnings(p_mode text) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT a.id
      FROM public.finance_alerts a
     WHERE (SELECT app._assistant_warnings_on(p_mode))
       AND a.company_id = app.current_company_id() AND a.status IN ('nouveau', 'vu') AND app._finance_can_see_alert(a)
  $$;

DROP FUNCTION app.assistant_alert_take(text, timestamptz);
DROP FUNCTION app.assistant_today();
DROP FUNCTION app._assistant_business(date);

-- What needs a look, as the caller sees it (invoker: the row policies apply). `key` changes when the thing gets worse.
CREATE FUNCTION app._assistant_business(p_day date, p_mode text) RETURNS TABLE (part text, key text, who uuid)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r record;
  BEGIN
    SELECT * INTO r FROM app.assistant_alert_rights();
    IF r.late THEN
      RETURN QUERY SELECT 'late'::text, 'late:' || d.document_id, d.partner_id
                     FROM app.document_open('in', NULL, p_day) d WHERE d.open_centimes > 0 AND d.overdue_days > 0;
    END IF;
    IF r.stock THEN
      RETURN QUERY SELECT 'stock'::text, 'stock:' || s.item_id, s.item_id FROM app.low_stock_items() s;
    END IF;
    IF r.papers THEN
      RETURN QUERY SELECT 'papers'::text, CASE WHEN d.expires_on < p_day THEN 'expired:' ELSE 'soon:' END || d.id, d.id
                     FROM public.drive_documents d
                    WHERE d.company_id = app.current_company_id() AND d.trashed_at IS NULL AND d.expires_on <= p_day + 30;
    END IF;
    RETURN QUERY SELECT 'warnings'::text, 'warning:' || w, w FROM app._assistant_warnings(p_mode) w;
  END
  $$;

-- The assistant's own list ("À voir aujourd'hui"). A part the caller has no right to is null.
CREATE FUNCTION app.assistant_today(p_mode text DEFAULT 'off') RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH g AS MATERIALIZED (SELECT app.require_member() AS ok),
         r AS MATERIALIZED (SELECT x.*, app._assistant_warnings_on(p_mode) AS warnings FROM g, app.assistant_alert_rights() x),
         b AS MATERIALIZED (SELECT x.* FROM g, app._assistant_business(app.today(), p_mode) x)
    SELECT jsonb_build_object(
             'late', CASE WHEN r.late THEN (SELECT count(DISTINCT b.who) FROM b WHERE b.part = 'late') END,
             'stock', CASE WHEN r.stock THEN (SELECT count(*) FROM b WHERE b.part = 'stock') END,
             'papers', CASE WHEN r.papers THEN (SELECT count(*) FROM b WHERE b.part = 'papers') END,
             'deadlines', CASE WHEN r.marches THEN (SELECT count(*) FROM app._assistant_deadlines(app.today())) END)
           -- only when the API asked for them: the version before does not know this field
           || CASE WHEN r.warnings THEN jsonb_build_object('warnings', (SELECT count(*) FROM b WHERE b.part = 'warnings')) ELSE '{}' END
      FROM r
  $$;

-- What to say to the caller today, or null: nothing to say, or said already. Run as the person (app_user).
CREATE FUNCTION app.assistant_alert_take(p_kind text, p_now timestamptz, p_mode text DEFAULT 'off') RETURNS jsonb
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_day date := (p_now AT TIME ZONE 'Africa/Casablanca')::date;
    w record;
    v jsonb;
    v_keys text[];
    v_ids uuid[];
  BEGIN
    IF p_kind IS NULL OR p_kind NOT IN ('business', 'deadlines', 'tenders') OR p_now IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO w FROM app._assistant_alert_claim(p_kind, p_now);
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    IF p_kind = 'business' THEN
      SELECT coalesce(array_agg(b.key), '{}'),
             jsonb_build_object('late', count(DISTINCT b.who) FILTER (WHERE b.part = 'late'), 'stock', count(*) FILTER (WHERE b.part = 'stock'),
                                'papers', count(*) FILTER (WHERE b.part = 'papers'), 'warnings', count(*) FILTER (WHERE b.part = 'warnings'))
        INTO v_keys, v
        FROM app._assistant_business(v_day, p_mode) b;
      PERFORM app._assistant_alert_keep(v_keys);
      -- the same list as last time says nothing new, except on Monday
      IF cardinality(v_keys) = 0 OR (v_keys <@ w.seen AND extract(isodow FROM v_day) <> 1) THEN
        RETURN NULL;
      END IF;
      RETURN v;
    END IF;
    IF p_kind = 'deadlines' THEN
      SELECT jsonb_build_object('in2', count(*) FILTER (WHERE d.days = 2), 'in7', count(*) FILTER (WHERE d.days = 7),
                                'tenderId', CASE WHEN count(*) = 1 THEN min(d.tender_id::text) END)
        INTO v
        FROM app._assistant_deadlines(v_day) d
       WHERE d.days IN (2, 7)
      HAVING count(*) > 0;
      RETURN v;
    END IF;
    v_ids := app._assistant_new_tenders(w.since);
    RETURN CASE WHEN cardinality(v_ids) > 0 THEN jsonb_build_object('count', cardinality(v_ids),
                                                                         'noticeId', CASE WHEN cardinality(v_ids) = 1 THEN v_ids[1] END) END;
  END
  $$;

DO $grants$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['_assistant_warnings_on(text)', '_assistant_warnings(text)', '_assistant_business(date,text)', 'assistant_today(text)',
                           'assistant_alert_take(text,timestamptz,text)'] LOOP
    EXECUTE format('ALTER FUNCTION app.%s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION app.%s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION app.%s TO app_user', f);
  END LOOP;
END $grants$;
