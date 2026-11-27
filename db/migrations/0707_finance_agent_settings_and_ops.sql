-- 0707: Finance agent V1 user-facing read and write functions (spec §5, §8, §9; audit B3, SHOULD 1,
-- builder fixes #1, #6, #7).
--
-- Writes (one app.* call per op):
--   app.set_company_finance_agent(p_on, p_notice, p_server_mode, p_model_on)
--   app.finance_agent_settings_save(p_weekday, p_vat_regime, p_vat_period, p_confirm_vat, p_deadline_day)
--   app.finance_alert_decide_once(p_event, p_alert_id, p_status, p_reason)
--   app.finance_alert_mute_once(p_event, p_rule, p_supplier_id, p_item_id, p_reason)
--   app.finance_alert_unmute_once(p_event, p_mute_id)
--   app.finance_letter_mark_shared(p_letter_id, p_channel)
-- Reads (never return raw facts / sections; build per-reader projection at read time):
--   app.finance_agent_status(p_server_mode)
--   app.finance_alerts_count(p_server_mode)
--   app.finance_alerts_list(p_server_mode, p_rule, p_status, p_limit, p_offset)
--   app.finance_alert_get(p_server_mode, p_alert_id)
--   app.finance_letters_latest(p_server_mode)
--   app.finance_letters_list(p_server_mode, p_limit, p_offset)
--   app.finance_letter_get(p_server_mode, p_letter_id)

-- ---------------------------------------------------------------------------------------------
-- 1. Server-mode availability gate (off | test | on)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._finance_company_allowed(p_company uuid, p_server_mode text, p_model_on boolean DEFAULT false) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE coalesce(p_server_mode, 'off')
             WHEN 'off' THEN false
             WHEN 'test' THEN EXISTS (
               SELECT 1 FROM app.test_companies t
                JOIN app.finance_agent_rollout r ON r.company_id = t.company_id
               WHERE t.company_id = p_company
                 AND (NOT coalesce(p_model_on, false) OR t.origin = 'seed')
             )
             WHEN 'on' THEN (
               NOT coalesce(p_model_on, false)
               OR NOT EXISTS (SELECT 1 FROM app.test_companies t WHERE t.company_id = p_company AND t.origin <> 'seed')
             )
             ELSE false
           END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Company switch and settings
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.set_company_finance_agent(
  p_on boolean,
  p_notice text DEFAULT NULL,
  p_server_mode text DEFAULT 'on',
  p_model_on boolean DEFAULT false
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
    v_old     public.finance_agent_settings%ROWTYPE;
    v_ls      public.ledger_settings%ROWTYPE;
  BEGIN
    IF p_on IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_on THEN
      IF NOT app._finance_company_allowed(v_company, p_server_mode, p_model_on) THEN
        RAISE EXCEPTION 'finance_agent_off';
      END IF;
      IF p_notice IS NULL OR p_notice !~ '^[a-z0-9._-]{1,32}$' THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      SELECT * INTO v_old FROM public.finance_agent_settings s WHERE s.company_id = v_company FOR UPDATE;
      SELECT * INTO v_ls FROM public.ledger_settings l WHERE l.company_id = v_company;
      IF v_old.company_id IS NULL THEN
        INSERT INTO public.finance_agent_settings (
          company_id, enabled, enabled_by, enabled_at, notice_version,
          vat_regime, vat_period, paused_at, paused_reason, updated_at
        ) VALUES (
          v_company, true, app.current_user_id(), now(), p_notice,
          coalesce(v_ls.vat_regime, 'encaissement'), coalesce(v_ls.vat_period, 'monthly'),
          NULL, NULL, now()
        );
      ELSE
        -- Re-enabling after a pause keeps enabled_at; turning on from OFF resets enabled_at to now() so old history never floods alerts.
        UPDATE public.finance_agent_settings
           SET enabled = true,
               enabled_by = app.current_user_id(),
               enabled_at = CASE WHEN v_old.enabled THEN coalesce(v_old.enabled_at, now()) ELSE now() END,
               notice_version = p_notice,
               paused_at = NULL,
               paused_reason = NULL,
               updated_at = now()
         WHERE company_id = v_company;
      END IF;
    ELSE
      -- Turning OFF needs no PIN and works regardless of server mode.
      UPDATE public.finance_agent_settings
         SET enabled = false, paused_at = NULL, paused_reason = NULL, updated_at = now()
       WHERE company_id = v_company AND (enabled OR paused_at IS NOT NULL);
    END IF;
  END
  $$;

CREATE FUNCTION app.finance_agent_settings_save(
  p_weekday smallint,
  p_vat_regime text,
  p_vat_period text,
  p_confirm_vat boolean DEFAULT false,
  p_deadline_day smallint DEFAULT NULL,
  p_server_mode text DEFAULT 'on'
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
    v_old     public.finance_agent_settings%ROWTYPE;
    v_user    uuid := app.current_user_id();
  BEGIN
    IF NOT app._finance_company_allowed(v_company, p_server_mode, false) THEN
      RAISE EXCEPTION 'finance_agent_off';
    END IF;
    IF p_weekday IS NULL OR p_weekday NOT BETWEEN 1 AND 7
       OR p_vat_regime IS NULL OR p_vat_regime NOT IN ('encaissement', 'debit')
       OR p_vat_period IS NULL OR p_vat_period NOT IN ('monthly', 'quarterly')
       OR p_confirm_vat IS NULL
       OR (p_deadline_day IS NOT NULL AND p_deadline_day NOT BETWEEN 1 AND 31) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO v_old FROM public.finance_agent_settings s WHERE s.company_id = v_company FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO public.finance_agent_settings (
        company_id, enabled, letter_weekday, vat_regime, vat_period, vat_deadline_day,
        vat_confirmed_at, vat_confirmed_by, updated_at
      ) VALUES (
        v_company, false, p_weekday, p_vat_regime, p_vat_period, p_deadline_day,
        CASE WHEN p_confirm_vat THEN now() END,
        CASE WHEN p_confirm_vat THEN v_user END,
        now()
      );
    ELSE
      UPDATE public.finance_agent_settings
         SET letter_weekday = p_weekday,
             vat_regime = p_vat_regime,
             vat_period = p_vat_period,
             vat_deadline_day = p_deadline_day,
             vat_confirmed_at = CASE
               WHEN p_confirm_vat THEN now()
               WHEN p_vat_regime <> v_old.vat_regime OR p_vat_period <> v_old.vat_period THEN NULL
               ELSE v_old.vat_confirmed_at
             END,
             vat_confirmed_by = CASE
               WHEN p_confirm_vat THEN v_user
               WHEN p_vat_regime <> v_old.vat_regime OR p_vat_period <> v_old.vat_period THEN NULL
               ELSE v_old.vat_confirmed_by
             END,
             updated_at = now()
       WHERE company_id = v_company;
    END IF;
  END
  $$;

-- Status for any member. Returns no company data when server flag is off or company is not allowed.
CREATE FUNCTION app.finance_agent_status(p_server_mode text DEFAULT 'off') RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_owner   boolean;
    v_avail   boolean;
    v_s       public.finance_agent_settings%ROWTYPE;
    v_runs    jsonb;
    v_mutes   jsonb;
  BEGIN
    PERFORM app.require_member();
    v_owner := app.is_owner();
    v_avail := app._finance_company_allowed(v_company, p_server_mode, false);
    IF NOT v_avail THEN
      RETURN jsonb_build_object(
        'available', false,
        'enabled', false,
        'isOwner', v_owner,
        'paused', false,
        'pausedReason', NULL,
        'letterWeekday', 1,
        'vatRegime', NULL,
        'vatPeriod', NULL,
        'vatDeadlineDay', NULL,
        'vatConfirmedAt', NULL,
        'runs', '[]'::jsonb,
        'mutes', '[]'::jsonb
      );
    END IF;
    SELECT * INTO v_s FROM public.finance_agent_settings s WHERE s.company_id = v_company;
    IF v_owner THEN
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'id', r.id, 'kind', r.kind, 'periodKey', r.period_key, 'attempts', r.attempts,
               'status', r.status, 'startedAt', r.started_at, 'finishedAt', r.finished_at, 'errorCode', r.error_code
             ) ORDER BY r.started_at DESC), '[]'::jsonb)
        INTO v_runs
        FROM (SELECT * FROM public.finance_agent_runs x WHERE x.company_id = v_company ORDER BY x.started_at DESC LIMIT 20) r;

      -- Builder fix #6: active mutes visible in Réglages with who and when, so the owner can lift them.
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'id', m.id, 'rule', m.rule, 'supplierId', m.supplier_id, 'supplierName', sup.name,
               'itemId', m.item_id, 'itemName', it.name,
               'mutedBy', m.muted_by, 'mutedByName', coalesce(u.display_name, 'Historique'),
               'mutedAt', m.muted_at, 'reason', m.reason
             ) ORDER BY m.muted_at DESC), '[]'::jsonb)
        INTO v_mutes
        FROM public.finance_mutes m
        LEFT JOIN public.suppliers sup ON sup.company_id = m.company_id AND sup.id = m.supplier_id
        LEFT JOIN public.items it ON it.company_id = m.company_id AND it.id = m.item_id
        LEFT JOIN public.users u ON u.id = m.muted_by
       WHERE m.company_id = v_company AND m.lifted_at IS NULL;
    ELSE
      v_runs := '[]'::jsonb;
      v_mutes := '[]'::jsonb;
    END IF;

    RETURN jsonb_build_object(
      'available', true,
      'enabled', coalesce(v_s.enabled, false),
      'isOwner', v_owner,
      'paused', (v_s.paused_at IS NOT NULL),
      'pausedReason', CASE WHEN v_owner THEN v_s.paused_reason END,
      'letterWeekday', coalesce(v_s.letter_weekday, 1),
      'vatRegime', CASE WHEN v_owner THEN coalesce(v_s.vat_regime, 'encaissement') END,
      'vatPeriod', CASE WHEN v_owner THEN coalesce(v_s.vat_period, 'monthly') END,
      'vatDeadlineDay', CASE WHEN v_owner THEN v_s.vat_deadline_day END,
      'vatConfirmedAt', CASE WHEN v_owner THEN v_s.vat_confirmed_at END,
      'runs', v_runs,
      'mutes', v_mutes
    );
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Alert projection (never returns raw facts; strips money/value info when caller lacks rights)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._finance_alert_project(a public.finance_alerts) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_can_val  boolean := app._finance_can_see_stock_value();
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

-- Open alerts count for Accueil badge. 0 when flag is off or agent disabled.
CREATE FUNCTION app.finance_alerts_count(p_server_mode text DEFAULT 'off') RETURNS integer
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_count   integer;
  BEGIN
    PERFORM app.require_member();
    IF NOT app._finance_company_allowed(v_company, p_server_mode, false) THEN
      RETURN 0;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.finance_agent_settings s WHERE s.company_id = v_company AND s.enabled) THEN
      RETURN 0;
    END IF;
    SELECT count(*)::integer INTO v_count
      FROM public.finance_alerts a
     WHERE a.company_id = v_company
       AND a.status IN ('nouveau', 'vu')
       AND app._finance_can_see_alert(a);
    RETURN coalesce(v_count, 0);
  END
  $$;

CREATE FUNCTION app.finance_alerts_list(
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

-- Single alert by id. Hidden / unauthorized / flag-off / agent-disabled -> not_found (never leaks existence).
CREATE FUNCTION app.finance_alert_get(p_server_mode text, p_alert_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_a       public.finance_alerts%ROWTYPE;
  BEGIN
    PERFORM app.require_member();
    IF p_alert_id IS NULL
       OR NOT app._finance_company_allowed(v_company, p_server_mode, false)
       OR NOT EXISTS (SELECT 1 FROM public.finance_agent_settings s WHERE s.company_id = v_company AND s.enabled) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO v_a FROM public.finance_alerts a WHERE a.company_id = v_company AND a.id = p_alert_id;
    IF NOT FOUND OR NOT app._finance_can_see_alert(v_a) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN app._finance_alert_project(v_a);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Alert decisions and mutes
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.finance_alert_decide_once(
  p_event uuid,
  p_alert_id uuid,
  p_status text,
  p_reason text DEFAULT NULL,
  p_server_mode text DEFAULT 'on'
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_user    uuid := app.current_user_id();
    v_a       public.finance_alerts%ROWTYPE;
    v_reason  text := nullif(btrim(p_reason), '');
    v_owner   boolean;
    v_self    boolean;
    h         text;
    v         uuid;
  BEGIN
    PERFORM app.require_member();
    IF NOT app._finance_company_allowed(v_company, p_server_mode, false) THEN
      RAISE EXCEPTION 'finance_agent_off';
    END IF;
    IF p_alert_id IS NULL OR p_status IS NULL OR p_status NOT IN ('vu', 'normal', 'a_corriger')
       OR (v_reason IS NOT NULL AND length(v_reason) > 500) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    h := md5(jsonb_build_array(p_alert_id, p_status, v_reason)::text);
    v := app._event_begin(p_event, 'finance_alert_decide', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO v_a FROM public.finance_alerts a WHERE a.company_id = v_company AND a.id = p_alert_id FOR UPDATE;
    IF NOT FOUND OR NOT app._finance_can_see_alert(v_a) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_owner := app.is_owner();
    v_self := (v_user = ANY (v_a.subject_actors));
    IF p_status = 'vu' THEN
      -- S-7: "Vu" may only be set from nouveau; never overwrites normal / a_corriger or decided_by.
      IF v_a.status IN ('normal', 'a_corriger') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      IF v_a.status = 'nouveau' THEN
        UPDATE public.finance_alerts
           SET status = 'vu',
               updated_at = now()
         WHERE id = v_a.id;
      END IF;
    ELSE
      IF NOT app._finance_has_manage_perm(v_a.rule) THEN
        RAISE EXCEPTION 'forbidden_role';
      END IF;
      IF v_self AND NOT v_owner THEN
        RAISE EXCEPTION 'self_decision';
      END IF;
      -- Owner deciding on own record always requires a note; "normal" on A2 / A3 always requires a note.
      IF (v_self AND v_owner AND v_reason IS NULL)
         OR (p_status = 'normal' AND v_a.rule IN ('A2_bill', 'A2_expense', 'A3_cash_nodoc', 'A3_cash_count', 'A3_cash_limit') AND v_reason IS NULL) THEN
        RAISE EXCEPTION 'reason_required';
      END IF;
      UPDATE public.finance_alerts
         SET status = p_status,
             decided_by = v_user,
             decided_at = now(),
             reason = coalesce(v_reason, reason),
             updated_at = now()
       WHERE id = v_a.id;
    END IF;
    RETURN app._event_end(p_event, 'finance_alert_decide', h, v_a.id);
  END
  $$;

CREATE FUNCTION app.finance_alert_mute_once(
  p_event uuid,
  p_rule text,
  p_supplier_id uuid,
  p_item_id uuid,
  p_reason text,
  p_server_mode text DEFAULT 'on'
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_reason  text := nullif(btrim(p_reason), '');
    h         text;
    v         uuid;
    v_id      uuid;
  BEGIN
    PERFORM app.require_member();
    IF NOT app._finance_company_allowed(v_company, p_server_mode, false) THEN
      RAISE EXCEPTION 'finance_agent_off';
    END IF;
    IF p_rule IS NULL OR NOT EXISTS (SELECT 1 FROM public.finance_rule_permissions r WHERE r.key = p_rule AND r.kind = 'rule') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- S-1 (lead decision): muting A3 (cash limit / cash) and A6 (cash sale >= 20 000 DH) is OWNER ONLY;
    -- all other rules require that rule's own manage right.
    IF p_rule IN ('A3_cash_nodoc', 'A3_cash_count', 'A3_cash_limit', 'A6_cash_sale') THEN
      IF NOT app.is_owner() THEN
        RAISE EXCEPTION 'forbidden_role';
      END IF;
    ELSIF NOT app._finance_has_manage_perm(p_rule) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF (p_supplier_id IS NULL) = (p_item_id IS NULL) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF v_reason IS NULL OR length(v_reason) > 500 THEN
      RAISE EXCEPTION 'reason_required';
    END IF;
    IF p_supplier_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.company_id = v_company AND s.id = p_supplier_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_item_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = p_item_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    h := md5(jsonb_build_array(p_rule, p_supplier_id, p_item_id, v_reason)::text);
    v := app._event_begin(p_event, 'finance_alert_mute', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT m.id INTO v_id
      FROM public.finance_mutes m
     WHERE m.company_id = v_company AND m.rule = p_rule AND m.lifted_at IS NULL
       AND m.supplier_id IS NOT DISTINCT FROM p_supplier_id
       AND m.item_id IS NOT DISTINCT FROM p_item_id;
    IF v_id IS NULL THEN
      INSERT INTO public.finance_mutes (company_id, rule, supplier_id, item_id, muted_by, reason)
      VALUES (v_company, p_rule, p_supplier_id, p_item_id, app.current_user_id(), v_reason)
      RETURNING id INTO v_id;
    END IF;
    RETURN app._event_end(p_event, 'finance_alert_mute', h, v_id);
  END
  $$;

-- Owner lifts a mute from Réglages (builder fix #6).
CREATE FUNCTION app.finance_alert_unmute_once(p_event uuid, p_mute_id uuid, p_server_mode text DEFAULT 'on') RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
    h         text;
    v         uuid;
    v_id      uuid;
  BEGIN
    IF NOT app._finance_company_allowed(v_company, p_server_mode, false) THEN
      RAISE EXCEPTION 'finance_agent_off';
    END IF;
    IF p_mute_id IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    h := md5(p_mute_id::text);
    v := app._event_begin(p_event, 'finance_alert_unmute', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    UPDATE public.finance_mutes
       SET lifted_by = app.current_user_id(), lifted_at = now()
     WHERE company_id = v_company AND id = p_mute_id AND lifted_at IS NULL
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN app._event_end(p_event, 'finance_alert_unmute', h, v_id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Letter reads (V1: owner only + per-section permission projection + hidden-project filtering)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._finance_letter_project(l public.finance_letters) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_sec      jsonb := l.sections;
    v_out      jsonb := '{}'::jsonb;
    v_late     jsonb;
    v_filtered jsonb;
    v_dropped  boolean := false;
    v_rec      jsonb;
    v_proj     uuid;
    v_vis_sum  bigint := 0;
    v_vis_cnt  integer := 0;
  BEGIN
    -- V1 letter readers: owner only (spec §8 + Ali decision).
    IF NOT app.is_owner() THEN
      RETURN NULL;
    END IF;

    -- Cash flow section
    IF app._finance_has_rule_perms('sec_cash_flow') AND v_sec ? 'cash_flow' THEN
      v_out := v_out || jsonb_build_object('cashFlow', v_sec -> 'cash_flow');
    END IF;

    -- Cash position section
    IF app._finance_has_rule_perms('sec_cash_position') AND v_sec ? 'cash_position' THEN
      v_out := v_out || jsonb_build_object('cashPosition', v_sec -> 'cash_position');
    END IF;

    -- Late customers: re-check project visibility per row (spec §8: drop hidden projects and flag visibleForYou)
    IF app._finance_has_rule_perms('sec_late_customers') AND v_sec ? 'late_customers' THEN
      v_late := v_sec -> 'late_customers';
      v_filtered := '[]'::jsonb;
      FOR v_rec IN SELECT x FROM jsonb_array_elements(coalesce(v_late -> 'top', '[]'::jsonb)) x LOOP
        v_proj := nullif(v_rec ->> 'projectId', '')::uuid;
        IF v_proj IS NOT NULL AND NOT app.can_see_project(v_proj) THEN
          v_dropped := true;
        ELSE
          v_filtered := v_filtered || jsonb_build_array(v_rec - 'projectId');
          v_vis_sum := v_vis_sum + coalesce((v_rec ->> 'openCentimes')::bigint, 0);
          v_vis_cnt := v_vis_cnt + 1;
        END IF;
      END LOOP;
      v_out := v_out || jsonb_build_object('lateCustomers', jsonb_build_object(
        'totalCount', CASE WHEN v_dropped THEN v_vis_cnt ELSE coalesce((v_late ->> 'totalCount')::integer, 0) END,
        'totalCentimes', CASE WHEN v_dropped THEN v_vis_sum ELSE coalesce((v_late ->> 'totalCentimes')::bigint, 0) END,
        'moreCount', CASE WHEN v_dropped THEN 0 ELSE coalesce((v_late ->> 'moreCount')::integer, 0) END,
        'visibleForYou', v_dropped,
        'top', v_filtered
      ));
    END IF;

    -- Supplier bills due in 14 days
    IF app._finance_has_rule_perms('sec_bills_due') AND v_sec ? 'bills_due' THEN
      v_out := v_out || jsonb_build_object('billsDue', v_sec -> 'bills_due');
    END IF;

    -- VAT estimate section (re-check vat.view; ledger source only if reader holds ledger.view)
    IF app._finance_has_rule_perms('sec_vat') AND v_sec ? 'vat' THEN
      IF (v_sec -> 'vat' ->> 'source') = 'ledger_vat_return' AND NOT app.has_permission('ledger.view') THEN
        v_out := v_out || jsonb_build_object('vat', jsonb_build_object(
          'computed', false, 'reason', 'ledger_permission_required', 'source', 'none'
        ));
      ELSE
        v_out := v_out || jsonb_build_object('vat', v_sec -> 'vat');
      END IF;
    END IF;

    -- Open alerts count (re-computed live for this reader)
    v_out := v_out || jsonb_build_object('openAlertsCount', (
      SELECT count(*)::integer FROM public.finance_alerts a
       WHERE a.company_id = l.company_id AND a.status IN ('nouveau', 'vu') AND app._finance_can_see_alert(a)
    ));

    RETURN jsonb_build_object(
      'id', l.id,
      'weekStart', l.week_start,
      'weekEnd', l.week_end,
      'createdAt', l.created_at,
      'notEnoughData', coalesce((v_sec ->> 'not_enough_data')::boolean, false),
      'sections', v_out
    );
  END
  $$;

CREATE FUNCTION app.finance_letters_latest(p_server_mode text DEFAULT 'off') RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_l       public.finance_letters%ROWTYPE;
  BEGIN
    PERFORM app.require_member();
    IF NOT app.is_owner()
       OR NOT app._finance_company_allowed(v_company, p_server_mode, false)
       OR NOT EXISTS (SELECT 1 FROM public.finance_agent_settings s WHERE s.company_id = v_company AND s.enabled) THEN
      RETURN NULL;
    END IF;
    SELECT * INTO v_l FROM public.finance_letters l
     WHERE l.company_id = v_company
     ORDER BY l.week_end DESC, l.created_at DESC
     LIMIT 1;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    RETURN app._finance_letter_project(v_l);
  END
  $$;

CREATE FUNCTION app.finance_letters_list(p_server_mode text DEFAULT 'off', p_limit integer DEFAULT 20, p_offset integer DEFAULT 0) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_lim     integer := least(greatest(coalesce(p_limit, 20), 1), 52);
    v_off     integer := greatest(coalesce(p_offset, 0), 0);
    v_rows    jsonb;
    v_total   integer;
  BEGIN
    PERFORM app.require_member();
    IF NOT app.is_owner()
       OR NOT app._finance_company_allowed(v_company, p_server_mode, false)
       OR NOT EXISTS (SELECT 1 FROM public.finance_agent_settings s WHERE s.company_id = v_company AND s.enabled) THEN
      RETURN jsonb_build_object('rows', '[]'::jsonb, 'total', 0);
    END IF;
    SELECT count(*)::integer INTO v_total FROM public.finance_letters l WHERE l.company_id = v_company;
    SELECT coalesce(jsonb_agg(app._finance_letter_project(x)), '[]'::jsonb)
      INTO v_rows
      FROM (
        SELECT * FROM public.finance_letters l
         WHERE l.company_id = v_company
         ORDER BY l.week_end DESC, l.created_at DESC
         LIMIT v_lim OFFSET v_off
      ) x;
    RETURN jsonb_build_object('rows', v_rows, 'total', coalesce(v_total, 0));
  END
  $$;

CREATE FUNCTION app.finance_letter_get(p_server_mode text, p_letter_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_l       public.finance_letters%ROWTYPE;
  BEGIN
    PERFORM app.require_member();
    IF p_letter_id IS NULL
       OR NOT app.is_owner()
       OR NOT app._finance_company_allowed(v_company, p_server_mode, false)
       OR NOT EXISTS (SELECT 1 FROM public.finance_agent_settings s WHERE s.company_id = v_company AND s.enabled) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO v_l FROM public.finance_letters l WHERE l.company_id = v_company AND l.id = p_letter_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN app._finance_letter_project(v_l);
  END
  $$;

-- Audit only: records when a person copies or shares a letter (WhatsApp / clipboard).
CREATE FUNCTION app.finance_letter_mark_shared(p_letter_id uuid, p_channel text DEFAULT 'copy', p_server_mode text DEFAULT 'on') RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    PERFORM app.require_member();
    IF NOT app._finance_company_allowed(v_company, p_server_mode, false) THEN
      RAISE EXCEPTION 'finance_agent_off';
    END IF;
    IF p_letter_id IS NULL OR p_channel IS NULL OR p_channel NOT IN ('copy', 'share') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT app.is_owner()
       OR NOT EXISTS (SELECT 1 FROM public.finance_letters l WHERE l.company_id = v_company AND l.id = p_letter_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.audit_log (company_id, table_name, row_id, action, old_row, new_row, user_id, device_id)
    VALUES (
      v_company, 'finance_letters', p_letter_id::text, 'update', NULL,
      jsonb_build_object('id', p_letter_id, 'event', 'shared', 'channel', p_channel),
      app.current_user_id(), app.current_device_id()
    );
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._finance_company_allowed(uuid,text,boolean)',
    'app.set_company_finance_agent(boolean,text,text,boolean)',
    'app.finance_agent_settings_save(smallint,text,text,boolean,smallint,text)',
    'app.finance_agent_status(text)',
    'app._finance_alert_project(public.finance_alerts)',
    'app.finance_alerts_count(text)',
    'app.finance_alerts_list(text,text,text,integer,integer)',
    'app.finance_alert_get(text,uuid)',
    'app.finance_alert_decide_once(uuid,uuid,text,text,text)',
    'app.finance_alert_mute_once(uuid,text,uuid,uuid,text,text)',
    'app.finance_alert_unmute_once(uuid,uuid,text)',
    'app._finance_letter_project(public.finance_letters)',
    'app.finance_letters_latest(text)',
    'app.finance_letters_list(text,integer,integer)',
    'app.finance_letter_get(text,uuid)',
    'app.finance_letter_mark_shared(uuid,text,text)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.set_company_finance_agent(boolean,text,text,boolean)',
    'app.finance_agent_settings_save(smallint,text,text,boolean,smallint,text)',
    'app.finance_agent_status(text)',
    'app.finance_alerts_count(text)',
    'app.finance_alerts_list(text,text,text,integer,integer)',
    'app.finance_alert_get(text,uuid)',
    'app.finance_alert_decide_once(uuid,uuid,text,text,text)',
    'app.finance_alert_mute_once(uuid,text,uuid,uuid,text,text)',
    'app.finance_alert_unmute_once(uuid,uuid,text)',
    'app.finance_letters_latest(text)',
    'app.finance_letters_list(text,integer,integer)',
    'app.finance_letter_get(text,uuid)',
    'app.finance_letter_mark_shared(uuid,text,text)'
  ] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END $$;
