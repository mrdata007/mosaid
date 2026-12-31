-- 1639: the owner's own rules for the nightly warnings ("prévenez-moi au-dessus de ... DH").
-- REVIEW STOP: money-adjacent warnings, a new tenant table, three restated functions.
--
-- Fourth step of "make mosaid do what agent F does". The owner gives a limit in dirhams to any of four rules:
--   B1_bill     a supplier's bill confirmed above the limit;
--   B2_expense  an expense confirmed above the limit;
--   B3_payment  a payment to a supplier recorded above the limit (cancelled or bounced ones left out);
--   B4_till     a cash box that holds more than the limit at the end of the day: once a month per cash box, so that a box left
--               full does not ring every morning.
-- "Above" is strictly above. The night of the finance agent (0709) finds them, with the same list, decisions, mutes, caps (10 a
-- night per rule) and read-time visibility as the built-in rules. Nothing is blocked, changed or sent: a warning only. No AI.
-- They need the finance agent switched on, like the others. No limit = the rule is off.
--
-- Restated with only the parts marked 1639 added: app._finance_audit_view (0706), app._finance_alert_project (1450),
-- finance.run_alerts (0709). Rollback: a new migration that restates the three from their previous bodies and drops the rest.

INSERT INTO public.finance_rule_permissions (key, kind, required_codes, manage_codes) VALUES
  ('B1_bill',    'rule', ARRAY['purchases.view'],         ARRAY['purchases.manage']),
  ('B2_expense', 'rule', ARRAY['expenses.view'],          ARRAY['expenses.confirm']),
  ('B3_payment', 'rule', ARRAY['supplier_payments.view'], ARRAY['supplier_payments.record']),
  ('B4_till',    'rule', ARRAY['cash.view'],              ARRAY['cash.manage']);

CREATE TABLE public.finance_own_rules (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies (id) ON DELETE CASCADE,
  rule           text NOT NULL REFERENCES public.finance_rule_permissions (key) CHECK (rule IN ('B1_bill', 'B2_expense', 'B3_payment', 'B4_till')),
  limit_centimes bigint NOT NULL CHECK (limit_centimes BETWEEN 100 AND 1000000000000),
  set_by         uuid NOT NULL REFERENCES public.users (id),
  set_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, rule)
);
ALTER TABLE public.finance_own_rules OWNER TO app_owner;
ALTER TABLE public.finance_own_rules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.finance_own_rules FROM PUBLIC, app_user, app_auth, app_staff;
CREATE POLICY finance_own_rules_no_direct ON public.finance_own_rules FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND false);

CREATE OR REPLACE FUNCTION app._finance_audit_view(p_table text, p_row jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_acting text := nullif(current_setting('app.finance_acting_for', true), '');
    v_out jsonb;
  BEGIN
    IF p_row IS NULL THEN
      RETURN NULL;
    END IF;
    v_out := CASE p_table
      WHEN 'finance_agent_settings' THEN jsonb_build_object(
        'company_id', p_row -> 'company_id',
        'enabled', p_row -> 'enabled',
        'enabled_by', p_row -> 'enabled_by',
        'enabled_at', p_row -> 'enabled_at',
        'notice_version', p_row -> 'notice_version',
        'letter_weekday', p_row -> 'letter_weekday',
        'vat_regime', p_row -> 'vat_regime',
        'vat_period', p_row -> 'vat_period',
        'vat_deadline_day', p_row -> 'vat_deadline_day',
        'vat_confirmed_at', p_row -> 'vat_confirmed_at',
        'vat_confirmed_by', p_row -> 'vat_confirmed_by',
        'paused_at', p_row -> 'paused_at',
        'paused_reason', p_row -> 'paused_reason'
      )
      WHEN 'finance_agent_runs' THEN jsonb_build_object(
        'id', p_row -> 'id',
        'company_id', p_row -> 'company_id',
        'kind', p_row -> 'kind',
        'period_key', p_row -> 'period_key',
        'attempts', p_row -> 'attempts',
        'status', p_row -> 'status',
        'error_code', p_row -> 'error_code',
        'acting_for', p_row -> 'acting_for'
      )
      WHEN 'finance_letters' THEN jsonb_build_object(
        'id', p_row -> 'id',
        'company_id', p_row -> 'company_id',
        'run_id', p_row -> 'run_id',
        'week_start', p_row -> 'week_start',
        'week_end', p_row -> 'week_end'
      )
      WHEN 'finance_alerts' THEN jsonb_build_object(
        'id', p_row -> 'id',
        'company_id', p_row -> 'company_id',
        'rule', p_row -> 'rule',
        'dedupe_key', p_row -> 'dedupe_key',
        'subject_type', p_row -> 'subject_type',
        'severity', p_row -> 'severity',
        'status', p_row -> 'status',
        'decided_by', p_row -> 'decided_by',
        'decided_at', p_row -> 'decided_at',
        'reason', p_row -> 'reason',
        'detected_day', p_row -> 'detected_day'
      )
      WHEN 'finance_mutes' THEN jsonb_build_object(
        'id', p_row -> 'id',
        'company_id', p_row -> 'company_id',
        'rule', p_row -> 'rule',
        'supplier_id', p_row -> 'supplier_id',
        'item_id', p_row -> 'item_id',
        'muted_by', p_row -> 'muted_by',
        'muted_at', p_row -> 'muted_at',
        'reason', p_row -> 'reason',
        'lifted_by', p_row -> 'lifted_by',
        'lifted_at', p_row -> 'lifted_at'
      )
      WHEN 'finance_own_rules' THEN jsonb_build_object(
        'id', p_row -> 'id',
        'company_id', p_row -> 'company_id',
        'rule', p_row -> 'rule',
        'limit_centimes', p_row -> 'limit_centimes',
        'set_by', p_row -> 'set_by'
      )
      ELSE jsonb_build_object('id', p_row -> 'id', 'company_id', p_row -> 'company_id')
    END;
    IF v_acting IS NOT NULL THEN
      v_out := v_out || jsonb_build_object('actor', 'agent', 'acting_for', v_acting);
    END IF;
    RETURN v_out;
  END
  $function$;

CREATE TRIGGER finance_audit AFTER INSERT OR UPDATE OR DELETE ON public.finance_own_rules FOR EACH ROW EXECUTE FUNCTION app.tg_finance_audit();

-- The four rules with their limit, null when off. Owner only.
CREATE FUNCTION app.finance_own_rules(p_server_mode text DEFAULT 'off') RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
  BEGIN
    IF NOT app._finance_company_allowed(v_company, p_server_mode, false) THEN
      RAISE EXCEPTION 'finance_agent_off';
    END IF;
    RETURN (SELECT jsonb_agg(jsonb_build_object('rule', k.key, 'limitCentimes', r.limit_centimes) ORDER BY k.key)
              FROM public.finance_rule_permissions k
              LEFT JOIN public.finance_own_rules r ON r.company_id = v_company AND r.rule = k.key
             WHERE k.key IN ('B1_bill', 'B2_expense', 'B3_payment', 'B4_till'));
  END
  $$;

-- One rule: its limit, or null to switch it off. Saying the same thing again changes nothing. Owner only.
CREATE FUNCTION app.finance_own_rule_save(p_rule text, p_limit bigint, p_server_mode text DEFAULT 'off') RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
  BEGIN
    IF NOT app._finance_company_allowed(v_company, p_server_mode, false) THEN
      RAISE EXCEPTION 'finance_agent_off';
    END IF;
    IF p_rule IS NULL OR p_rule NOT IN ('B1_bill', 'B2_expense', 'B3_payment', 'B4_till')
       OR (p_limit IS NOT NULL AND p_limit NOT BETWEEN 100 AND 1000000000000) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_limit IS NULL THEN
      DELETE FROM public.finance_own_rules WHERE company_id = v_company AND rule = p_rule;
      RETURN;
    END IF;
    INSERT INTO public.finance_own_rules AS o (company_id, rule, limit_centimes, set_by) VALUES (v_company, p_rule, p_limit, app.current_user_id())
    ON CONFLICT (company_id, rule) DO UPDATE SET limit_centimes = EXCLUDED.limit_centimes, set_by = EXCLUDED.set_by, set_at = now()
     WHERE o.limit_centimes <> EXCLUDED.limit_centimes;
  END
  $$;

CREATE FUNCTION finance._run_own_rules(p_company uuid, p_day date, p_enabled_at timestamptz) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = finance, app, public, pg_temp
  AS $$
  DECLARE
    r          record;
    v_res      text;
    v_created  integer := 0;
    v_reopened integer := 0;
    v_capped   integer := 0;
  BEGIN
    FOR r IN
      SELECT o.rule, o.limit_centimes, 'bill:' || s.id AS dedupe, 'supplier_invoice' AS subject, s.id AS subject_id,
             ARRAY[s.proposed_by, s.decided_by] AS actors, NULL::uuid AS project_id, s.supplier_id, s.total_centimes AS amount,
             s.supplier_ref AS doc_ref, NULL::text AS register_name
        FROM public.finance_own_rules o
        JOIN public.supplier_invoices s ON s.company_id = o.company_id
       WHERE o.company_id = p_company AND o.rule = 'B1_bill' AND s.kind = 'invoice' AND s.status = 'confirmed'
         AND s.total_centimes > o.limit_centimes AND s.decided_at > p_enabled_at AND app._casablanca_day(s.decided_at) = p_day
         AND NOT app._finance_is_imported(p_company, 'supplier_bill', s.id)
      UNION ALL
      SELECT o.rule, o.limit_centimes, 'expense:' || e.id, 'expense', e.id,
             ARRAY[e.proposed_by, e.decided_by], e.project_id, e.supplier_id, e.total_centimes,
             e.number::text || '/' || e.year::text, NULL
        FROM public.finance_own_rules o
        JOIN public.expenses e ON e.company_id = o.company_id
       WHERE o.company_id = p_company AND o.rule = 'B2_expense' AND e.status = 'confirmed'
         AND e.total_centimes > o.limit_centimes AND e.decided_at > p_enabled_at AND app._casablanca_day(e.decided_at) = p_day
         AND NOT app._finance_is_imported(p_company, NULL, e.id)
      UNION ALL
      SELECT o.rule, o.limit_centimes, 'pay:' || p.id, 'payment', p.id,
             ARRAY[p.created_by], NULL, p.supplier_id, p.amount_centimes,
             p.number::text || '/' || p.year::text, NULL
        FROM public.finance_own_rules o
        JOIN public.payments p ON p.company_id = o.company_id
       WHERE o.company_id = p_company AND o.rule = 'B3_payment' AND p.direction = 'out' AND p.status NOT IN ('cancelled', 'bounced')
         AND p.amount_centimes > o.limit_centimes AND p.created_at > p_enabled_at AND app._casablanca_day(p.created_at) = p_day
         AND NOT app._finance_is_imported(p_company, NULL, p.id)
      UNION ALL
      -- the cash box at the end of the day; its last movement stands for it. Once a month per box.
      SELECT o.rule, o.limit_centimes, 'till:' || c.id || ':' || to_char(p_day, 'YYYY-MM'), 'cash_movement', b.last_id,
             '{}'::uuid[], NULL, NULL, b.balance, NULL, c.name
        FROM public.finance_own_rules o
        JOIN public.cash_registers c ON c.company_id = o.company_id AND c.active
        CROSS JOIN LATERAL (
          SELECT sum(m.amount_centimes)::bigint AS balance, (array_agg(m.id ORDER BY m.occurred_on DESC, m.seq DESC))[1] AS last_id
            FROM public.cash_movements m WHERE m.company_id = c.company_id AND m.register_id = c.id AND m.occurred_on <= p_day
        ) b
       WHERE o.company_id = p_company AND o.rule = 'B4_till' AND b.balance > o.limit_centimes
         AND NOT EXISTS (SELECT 1 FROM public.finance_alerts a
                          WHERE a.company_id = p_company AND a.rule = 'B4_till' AND a.dedupe_key = 'till:' || c.id || ':' || to_char(p_day, 'YYYY-MM'))
       ORDER BY rule, amount DESC, dedupe
    LOOP
      v_res := finance._record_alert(
        p_company, p_day, r.rule, r.dedupe, r.subject, ARRAY[r.subject_id],
        (SELECT coalesce(array_agg(DISTINCT x), '{}') FROM unnest(r.actors) x WHERE x IS NOT NULL),
        NULL, r.project_id, r.supplier_id, NULL,
        jsonb_strip_nulls(jsonb_build_object('amount_centimes', r.amount, 'limit_centimes', r.limit_centimes,
                                             'doc_ref', r.doc_ref, 'register_name', r.register_name)),
        'warning');
      IF v_res = 'created' THEN v_created := v_created + 1;
      ELSIF v_res = 'reopened' THEN v_reopened := v_reopened + 1;
      ELSIF v_res = 'capped' THEN v_capped := v_capped + 1; END IF;
    END LOOP;
    RETURN jsonb_build_object('created', v_created, 'reopened', v_reopened, 'capped', v_capped);
  END
  $$;

CREATE OR REPLACE FUNCTION app._finance_alert_project(a finance_alerts)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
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
    ELSIF a.rule IN ('B1_bill', 'B2_expense', 'B3_payment', 'B4_till') THEN
      -- 1639: the owner's own rules
      v_amount := (a.facts ->> 'amount_centimes')::bigint;
      v_metrics := jsonb_strip_nulls(jsonb_build_object(
        'amountCentimes', (a.facts ->> 'amount_centimes')::bigint,
        'limitCentimes', (a.facts ->> 'limit_centimes')::bigint,
        'docRef', a.facts ->> 'doc_ref',
        'registerName', a.facts ->> 'register_name'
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
  $function$;

CREATE OR REPLACE FUNCTION finance.run_alerts(p_company uuid, p_day date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'finance', 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_day    date := coalesce(p_day, app.today() - 1);
    v_key    text := 'day:' || to_char(v_day, 'YYYY-MM-DD');
    v_actor  uuid;
    v_s      public.finance_agent_settings%ROWTYPE;
    v_run    public.finance_agent_runs%ROWTYPE;
    v_counts jsonb;
    v_own    jsonb;
  BEGIN
    v_actor := finance._as_owner(p_company);
    IF v_actor IS NULL THEN
      RETURN jsonb_build_object('status', 'paused');
    END IF;
    SELECT * INTO v_s FROM public.finance_agent_settings s WHERE s.company_id = p_company;

    SELECT * INTO v_run FROM public.finance_agent_runs r
     WHERE r.company_id = p_company AND r.kind = 'alerts' AND r.period_key = v_key FOR UPDATE;
    IF FOUND THEN
      IF v_run.status = 'ok' THEN
        RETURN jsonb_build_object('status', 'already_done', 'runId', v_run.id);
      END IF;
      IF v_run.attempts >= 2 THEN
        RETURN jsonb_build_object('status', 'max_attempts', 'runId', v_run.id);
      END IF;
      UPDATE public.finance_agent_runs
         SET attempts = v_run.attempts + 1, status = 'running', started_at = now(), finished_at = NULL, error_code = NULL, acting_for = v_actor
       WHERE id = v_run.id
      RETURNING * INTO v_run;
    ELSE
      INSERT INTO public.finance_agent_runs (company_id, kind, period_key, attempts, status, acting_for)
      VALUES (p_company, 'alerts', v_key, 1, 'running', v_actor)
      RETURNING * INTO v_run;
    END IF;

    BEGIN
      v_counts := finance._run_alert_rules(p_company, v_day, v_s.enabled_at);
      v_own := finance._run_own_rules(p_company, v_day, v_s.enabled_at);
      v_counts := (SELECT jsonb_object_agg(k.key, k.value::integer + coalesce((v_own ->> k.key)::integer, 0)) FROM jsonb_each_text(v_counts) k);
      UPDATE public.finance_agent_runs SET status = 'ok', finished_at = now(), error_code = NULL WHERE id = v_run.id;
      RETURN jsonb_build_object('status', 'ok', 'runId', v_run.id, 'periodKey', v_key) || v_counts;
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.finance_agent_runs
         SET status = 'failed', finished_at = now(), error_code = left(regexp_replace(lower(SQLSTATE), '[^a-z0-9_]', '_', 'g'), 60)
       WHERE id = v_run.id;
      RETURN jsonb_build_object('status', 'failed', 'runId', v_run.id, 'errorCode', SQLSTATE);
    END;
  END
  $function$;

DO $grants$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app.finance_own_rules(text)', 'app.finance_own_rule_save(text,bigint,text)', 'finance._run_own_rules(uuid,date,timestamptz)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  GRANT EXECUTE ON FUNCTION app.finance_own_rules(text) TO app_user;
  GRANT EXECUTE ON FUNCTION app.finance_own_rule_save(text, bigint, text) TO app_user;
END $grants$;
