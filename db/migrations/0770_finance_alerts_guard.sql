-- 0770 (Block B1): enforce accounting-side permission on app.finance_alerts_list.
-- Restated from 0707_finance_agent_settings_and_ops.sql:413-471.
-- Before: only app.require_member() was checked, so Production / Ventes callers reached the op.
-- Now: callers must hold cash.view or ledger.view (forbidden_role otherwise).

CREATE OR REPLACE FUNCTION app.finance_alerts_list(
  p_server_mode text DEFAULT 'off',
  p_rule text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company  uuid := app.current_company_id();
    v_lim      integer := least(greatest(coalesce(p_limit, 50), 1), 100);
    v_off      integer := greatest(coalesce(p_offset, 0), 0);
    v_rows     jsonb;
    v_total    integer;
    v_overflow jsonb;
  BEGIN
    PERFORM app.require_member();
    IF NOT (app.has_permission('cash.view') OR app.has_permission('ledger.view')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF NOT app._finance_company_allowed(v_company, p_server_mode, false)
       OR NOT EXISTS (SELECT 1 FROM public.finance_agent_settings s WHERE s.company_id = v_company AND s.enabled) THEN
      RETURN jsonb_build_object('rows', '[]'::jsonb, 'total', 0, 'overflow', '[]'::jsonb);
    END IF;
    WITH vis AS (
      SELECT a.*
        FROM public.finance_alerts a
       WHERE a.company_id = v_company
         AND (p_rule IS NULL OR a.rule = p_rule)
         AND (p_status IS NULL OR a.status = p_status)
         AND app._finance_can_see_alert(a)
       ORDER BY (a.status = 'nouveau') DESC, a.detected_day DESC, a.created_at DESC, a.id
    )
    SELECT (SELECT count(*)::integer FROM vis),
           coalesce((SELECT jsonb_agg(app._finance_alert_project(v)) FROM (SELECT * FROM vis LIMIT v_lim OFFSET v_off) v), '[]'::jsonb)
      INTO v_total, v_rows;

    -- S-8: for A4_stock, readers without stock value rights or with hidden site stores see only qty_extra_count
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'rule', x.rule, 'detectedDay', x.detected_day, 'extraCount', x.vis_extra
           ) ORDER BY x.detected_day DESC, x.rule), '[]'::jsonb)
      INTO v_overflow
      FROM (
        SELECT o.rule, o.detected_day,
               CASE
                 WHEN o.rule = 'A4_stock' AND (NOT app._finance_can_see_stock_value() OR cardinality(app.hidden_stock_locations()) > 0)
                   THEN o.qty_extra_count
                 ELSE o.extra_count
               END AS vis_extra
          FROM public.finance_alert_overflow o
         WHERE o.company_id = v_company
           AND o.detected_day >= app.today() - 7
           AND (p_rule IS NULL OR o.rule = p_rule)
           AND app._finance_has_rule_perms(o.rule)
      ) x
     WHERE x.vis_extra > 0;

    RETURN jsonb_build_object('rows', v_rows, 'total', coalesce(v_total, 0), 'overflow', v_overflow);
  END
  $$;

ALTER FUNCTION app.finance_alerts_list(text, text, text, integer, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.finance_alerts_list(text, text, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.finance_alerts_list(text, text, text, integer, integer) TO app_user;
