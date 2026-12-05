-- 1450 (Issue #344, from the Fable review of PR #341): the finance alert A4_stock stores a manufactured item's loss
-- value next to its loss quantity (facts.loss_value_centimes / loss_qty_base: value / quantity = the item's unit cost).
-- A produced item's cost carries its runs' labour (pay data, lead rule 2026-12-02), and migration 1340 already blanks
-- it for every AI channel on items.get / stock.items / stock.moves / runs.get. The alert projection was the one place
-- left that still showed it, safe only because the finance agent has no model today. Wall it before any model reads alerts.
--
-- Same rule, same helper as 1340: app.ai_cost_hidden_items() (produced items on an AI channel: app.ai_channel = '1' or a
-- connector device; empty for a human web / phone session). On an AI channel, for an A4_stock alert of such an item:
--   * app._finance_alert_project: no amountCentimes, no lossValueCentimes, triggerMode 'qty', and the severity is the
--     quantity-only one (a stored 'high' would otherwise tell that the value trigger fired) = what a reader without
--     stock-value rights already gets (S-8);
--   * app._finance_can_see_alert: a value-only alert of such an item is not visible at all (its existence would give a
--     lower bound of the loss value, and with the quantity a lower bound of the unit cost);
--   * app.finance_alerts_list overflow: on an AI channel the quantity-only extra count is used for A4_stock, never the
--     value-triggered one (the overflow is not per item, so the AI channel gets the S-8 non-value count).
-- Purchased (never produced) items keep their alert value on AI, as stock.items keeps their cost (decision for #281).
-- Quantities stay: a quantity is not a cost. The human web / phone session is unchanged (the helper is false there).
--
-- Restated from their LATEST definitions (no later migration redefines any of them; verified by grep over db/migrations):
-- app._finance_can_see_alert (0706), app._finance_alert_project and app.finance_alerts_list (0707). One line changes in each.
-- CREATE OR REPLACE keeps their owner and grants. New helper below: SECURITY INVOKER, reads two functions app_user can call.

CREATE FUNCTION app._finance_ai_walled_item(p_item uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p_item IS NOT NULL AND EXISTS (SELECT 1 FROM app.ai_cost_hidden_items() x WHERE x = p_item)
  $$;

ALTER FUNCTION app._finance_ai_walled_item(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._finance_ai_walled_item(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._finance_ai_walled_item(uuid) TO app_user;

CREATE OR REPLACE FUNCTION app._finance_can_see_alert(a public.finance_alerts) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_hidden  uuid[];
    v_sid     uuid;
    v_proj    uuid;
    v_loc     uuid;
  BEGIN
    IF v_company IS NULL OR a.company_id <> v_company THEN
      RETURN false;
    END IF;
    IF NOT app._finance_has_rule_perms(a.rule) THEN
      RETURN false;
    END IF;
    -- Builder fix #1: A4 value-only trigger is invisible to readers without costs.view + stock_value.view
    IF a.rule = 'A4_stock' AND (NOT app._finance_can_see_stock_value() OR app._finance_ai_walled_item(a.item_id))
       AND coalesce((a.facts ->> 'qty_triggered')::boolean, false) IS NOT TRUE THEN
      RETURN false;
    END IF;
    v_hidden := app.hidden_stock_locations();
    IF a.location_id IS NOT NULL AND a.location_id = ANY (v_hidden) THEN
      RETURN false;
    END IF;
    IF a.project_id IS NOT NULL AND NOT app.can_see_project(a.project_id) THEN
      RETURN false;
    END IF;
    -- Re-check every subject's own project / location visibility at read time
    FOREACH v_sid IN ARRAY a.subject_ids LOOP
      IF a.subject_type IN ('invoice', 'invoice_line') THEN
        SELECT i.project_id INTO v_proj
          FROM public.invoices i
          LEFT JOIN public.invoice_lines il ON il.company_id = i.company_id AND il.invoice_id = i.id AND il.id = v_sid
         WHERE i.company_id = v_company AND (i.id = v_sid OR il.id = v_sid)
         LIMIT 1;
        IF NOT FOUND THEN
          RETURN false;
        END IF;
        IF v_proj IS NOT NULL AND NOT app.can_see_project(v_proj) THEN
          RETURN false;
        END IF;
      ELSIF a.subject_type IN ('supplier_invoice', 'supplier_invoice_line') THEN
        IF a.subject_type = 'supplier_invoice_line' THEN
          SELECT l.project_id INTO v_proj
            FROM public.supplier_invoice_lines l
           WHERE l.company_id = v_company AND l.id = v_sid;
          IF NOT FOUND THEN
            RETURN false;
          END IF;
          IF v_proj IS NOT NULL AND NOT app.can_see_project(v_proj) THEN
            RETURN false;
          END IF;
        ELSE
          IF NOT EXISTS (SELECT 1 FROM public.supplier_invoices s WHERE s.company_id = v_company AND s.id = v_sid) THEN
            RETURN false;
          END IF;
          IF EXISTS (SELECT 1 FROM public.supplier_invoice_lines l
                      WHERE l.company_id = v_company AND l.supplier_invoice_id = v_sid
                        AND l.project_id IS NOT NULL AND NOT app.can_see_project(l.project_id)) THEN
            RETURN false;
          END IF;
        END IF;
      ELSIF a.subject_type = 'expense' THEN
        SELECT e.project_id INTO v_proj FROM public.expenses e WHERE e.company_id = v_company AND e.id = v_sid;
        IF NOT FOUND THEN
          RETURN false;
        END IF;
        IF v_proj IS NOT NULL AND NOT app.can_see_project(v_proj) THEN
          RETURN false;
        END IF;
      ELSIF a.subject_type = 'stock_movement' THEN
        SELECT m.location_id, m.project_id INTO v_loc, v_proj
          FROM public.stock_movements m WHERE m.company_id = v_company AND m.id = v_sid;
        IF NOT FOUND THEN
          RETURN false;
        END IF;
        IF v_loc = ANY (v_hidden) OR (v_proj IS NOT NULL AND NOT app.can_see_project(v_proj)) THEN
          RETURN false;
        END IF;
      ELSIF a.subject_type = 'cash_movement' THEN
        IF NOT EXISTS (SELECT 1 FROM public.cash_movements m WHERE m.company_id = v_company AND m.id = v_sid) THEN
          RETURN false;
        END IF;
      ELSIF a.subject_type = 'payment' THEN
        IF NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.company_id = v_company AND p.id = v_sid) THEN
          RETURN false;
        END IF;
        IF EXISTS (SELECT 1 FROM public.payment_allocations pa
                     JOIN public.invoices i ON i.company_id = pa.company_id AND i.id = pa.invoice_id
                    WHERE pa.company_id = v_company AND pa.payment_id = v_sid AND pa.released_at IS NULL
                      AND i.project_id IS NOT NULL AND NOT app.can_see_project(i.project_id)) THEN
          RETURN false;
        END IF;
      END IF;
    END LOOP;
    RETURN true;
  END
  $$;

CREATE OR REPLACE FUNCTION app._finance_alert_project(a public.finance_alerts) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_can_val  boolean := app._finance_can_see_stock_value() AND NOT app._finance_ai_walled_item(a.item_id);
    v_can_dec  boolean;
    v_can_mute boolean;
    v_self     boolean := (app.current_user_id() = ANY (a.subject_actors));
    v_owner    boolean := app.is_owner();
    v_severity text := a.severity;
    v_amount   bigint;
    v_metrics  jsonb;
    v_links    jsonb;
    v_sup_name text;
    v_itm_name text;
    v_loc_name text;
  BEGIN
    v_can_dec := app._finance_has_manage_perm(a.rule) AND (v_owner OR NOT v_self);
    -- S-1 (lead decision): muting A3 (cash limit / cash) and A6 (cash sale) is owner-only.
    v_can_mute := CASE
      WHEN a.rule IN ('A3_cash_nodoc', 'A3_cash_count', 'A3_cash_limit', 'A6_cash_sale') THEN v_owner
      ELSE app._finance_has_manage_perm(a.rule)
    END;

    SELECT s.name INTO v_sup_name FROM public.suppliers s WHERE s.company_id = a.company_id AND s.id = a.supplier_id;
    SELECT i.name INTO v_itm_name FROM public.items i WHERE i.company_id = a.company_id AND i.id = a.item_id;
    SELECT l.name INTO v_loc_name FROM public.locations l WHERE l.company_id = a.company_id AND l.id = a.location_id;

    -- Build safe per-rule metrics (never raw facts jsonb)
    IF a.rule = 'A4_stock' THEN
      -- S-8: non-value readers must not infer val_triggered from severity = 'high'
      IF NOT v_can_val THEN
        v_severity := CASE WHEN coalesce((a.facts ->> 'pct_loss')::integer, 0) >= 25 THEN 'high' ELSE 'warning' END;
      END IF;
      v_amount := CASE WHEN v_can_val THEN (a.facts ->> 'loss_value_centimes')::bigint END;
      v_metrics := jsonb_strip_nulls(jsonb_build_object(
        'month', a.facts ->> 'month',
        'lossQtyBase', a.facts ->> 'loss_qty_base',
        'onHandBeforeBase', a.facts ->> 'on_hand_before_base',
        'pctLoss', a.facts ->> 'pct_loss',
        'unitCode', a.facts ->> 'unit_code',
        'triggerMode', CASE WHEN v_can_val THEN a.facts ->> 'trigger_mode' ELSE 'qty' END,
        'lossValueCentimes', CASE WHEN v_can_val THEN (a.facts ->> 'loss_value_centimes')::bigint END
      ));
    ELSIF a.rule IN ('A1_purchase', 'A1_sale') THEN
      v_amount := (a.facts ->> 'diff_centimes')::bigint;
      v_metrics := jsonb_strip_nulls(jsonb_build_object(
        'unitPriceCentimes', (a.facts ->> 'unit_price_centimes')::bigint,
        'medianPriceCentimes', (a.facts ->> 'median_price_centimes')::bigint,
        'pctDiff', (a.facts ->> 'pct_diff')::integer,
        'diffCentimes', (a.facts ->> 'diff_centimes')::bigint,
        'sampleCount', (a.facts ->> 'sample_count')::integer,
        'docRef', a.facts ->> 'doc_ref'
      ));
    ELSIF a.rule IN ('A2_bill', 'A2_expense') THEN
      v_amount := (a.facts ->> 'amount_centimes')::bigint;
      v_metrics := jsonb_strip_nulls(jsonb_build_object(
        'amountCentimes', (a.facts ->> 'amount_centimes')::bigint,
        'daysApart', (a.facts ->> 'days_apart')::integer,
        'matchKind', a.facts ->> 'match_kind',
        'refA', a.facts ->> 'ref_a',
        'refB', a.facts ->> 'ref_b'
      ));
    ELSIF a.rule IN ('A3_cash_nodoc', 'A3_cash_count', 'A3_cash_limit') THEN
      v_amount := (a.facts ->> 'amount_centimes')::bigint;
      v_metrics := jsonb_strip_nulls(jsonb_build_object(
        'amountCentimes', (a.facts ->> 'amount_centimes')::bigint,
        'excessCentimes', (a.facts ->> 'excess_centimes')::bigint,
        'limitCentimes', (a.facts ->> 'limit_centimes')::bigint,
        'periodKind', a.facts ->> 'period_kind',
        'occurredOn', a.facts ->> 'occurred_on',
        'cashDeductionMode', a.facts ->> 'cash_deduction_mode'
      ));
    ELSIF a.rule IN ('A5_customer', 'A5_supplier') THEN
      v_amount := (a.facts ->> 'unallocated_centimes')::bigint;
      v_metrics := jsonb_strip_nulls(jsonb_build_object(
        'unallocatedCentimes', (a.facts ->> 'unallocated_centimes')::bigint,
        'paymentAmountCentimes', (a.facts ->> 'payment_amount_centimes')::bigint,
        'openBillsCentimes', (a.facts ->> 'open_bills_centimes')::bigint,
        'excessCentimes', (a.facts ->> 'excess_centimes')::bigint,
        'paidOn', a.facts ->> 'paid_on',
        -- B-2: compute daysUnallocated at read time from paid_on (never stored in hashed facts)
        'daysUnallocated', CASE
          WHEN a.facts ? 'paid_on' THEN greatest((app.today() - (a.facts ->> 'paid_on')::date)::integer, 0)
          ELSE (a.facts ->> 'days_unallocated')::integer
        END,
        'partnerName', a.facts ->> 'partner_name',
        'docRef', a.facts ->> 'doc_ref'
      ));
    ELSIF a.rule = 'A6_cash_sale' THEN
      v_amount := (a.facts ->> 'amount_centimes')::bigint;
      v_metrics := jsonb_strip_nulls(jsonb_build_object(
        'amountCentimes', (a.facts ->> 'amount_centimes')::bigint,
        'thresholdCentimes', 2000000,
        'partnerName', a.facts ->> 'partner_name',
        'paidOn', a.facts ->> 'paid_on',
        'docRef', a.facts ->> 'doc_ref'
      ));
    ELSE
      v_metrics := '{}'::jsonb;
    END IF;

    -- Safe source links (type + id only; client builds app route)
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'type', a.subject_type,
             'id', s.id,
             'parentId', CASE a.subject_type
               WHEN 'supplier_invoice_line' THEN (SELECT l.supplier_invoice_id FROM public.supplier_invoice_lines l WHERE l.company_id = a.company_id AND l.id = s.id)
               WHEN 'invoice_line' THEN (SELECT l.invoice_id FROM public.invoice_lines l WHERE l.company_id = a.company_id AND l.id = s.id)
               ELSE s.id
             END
           )), '[]'::jsonb)
      INTO v_links
      FROM unnest(a.subject_ids) AS s (id);

    RETURN jsonb_build_object(
      'id', a.id,
      'rule', a.rule,
      'severity', v_severity,
      'status', a.status,
      'detectedDay', a.detected_day,
      'createdAt', a.created_at,
      'subjectType', a.subject_type,
      'links', v_links,
      'supplierId', a.supplier_id,
      'supplierName', v_sup_name,
      'itemId', a.item_id,
      'itemName', v_itm_name,
      'locationId', a.location_id,
      'locationName', v_loc_name,
      'amountCentimes', v_amount,
      'metrics', v_metrics,
      'decidedBy', a.decided_by,
      'decidedAt', a.decided_at,
      'reason', a.reason,
      'canDecide', v_can_dec,
      'canMute', v_can_mute,
      'isSelfActor', v_self,
      'reasonRequired', (a.rule IN ('A2_bill', 'A2_expense', 'A3_cash_nodoc', 'A3_cash_count', 'A3_cash_limit') OR (v_owner AND v_self)),
      'canRequestBillCheck', (a.subject_type IN ('supplier_invoice', 'supplier_invoice_line') AND app.has_permission('purchases.manage'))
    );
  END
  $$;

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
                 WHEN o.rule = 'A4_stock' AND (NOT app._finance_can_see_stock_value() OR app._payroll_ai_channel() OR cardinality(app.hidden_stock_locations()) > 0)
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
