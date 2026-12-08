-- 1486 (instrument follow-up, GCE gap rows 22, 27, 28, 30, 37): read-only helpers.
--   app.instruments_portfolio_filtered(p, f): app.instruments_portfolio(p) plus the day of the live slip
--     (deposited_on), the company bank account (the slip's, or the issued paper's), and the portfolio
--     filters: bank name (contains), bank account, amount min / max (centimes), issue / due / deposit day ranges.
--   app.instruments_totals(p, f): count and total (centimes) of the same rows, one line per status
--     (the five statuses always present). The status filter of p is ignored: the totals show every status.
--   app.issued_followup(p_as_of): issued cheques and LCN in circulation (given, not yet cashed or
--     rejected), those due within 3 days, those cashed this month. NULL without supplier_payments.view.
-- Nothing here writes: no payment or issued-paper state is ever changed.

CREATE FUNCTION app.instruments_portfolio_filtered(p jsonb, f jsonb)
  RETURNS TABLE (payment_id uuid, direction text, method app.payment_method, year integer, number integer,
                 instrument_number text, bank_name text, drawer_name text, amount_centimes bigint, paid_on date,
                 due_date date, agreed_due_date date, status app.payment_status, status_changed_on date,
                 partner_id uuid, partner_name text, days_late integer, bank_deposit_id uuid,
                 bank_deposit_status text, bank_deposit_number text,
                 reject_reason_code text, reject_reason text, deposited_on date, bank_account_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    v_bank text;
    v_account uuid;
    v_min bigint;
    v_max bigint;
    v_issue_from date; v_issue_to date;
    v_due_from date; v_due_to date;
    v_dep_from date; v_dep_to date;
  BEGIN
    PERFORM app.require_member();
    IF f IS NULL THEN f := '{}'::jsonb; END IF;
    IF jsonb_typeof(f) <> 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(f) k
                   WHERE k NOT IN ('bank_name', 'bank_account_id', 'min_centimes', 'max_centimes',
                                   'issue_from', 'issue_to', 'due_from', 'due_to', 'deposit_from', 'deposit_to')) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      v_bank := nullif(btrim(f ->> 'bank_name'), '');
      v_account := (f ->> 'bank_account_id')::uuid;
      v_min := (f ->> 'min_centimes')::bigint;
      v_max := (f ->> 'max_centimes')::bigint;
      v_issue_from := (f ->> 'issue_from')::date; v_issue_to := (f ->> 'issue_to')::date;
      v_due_from := (f ->> 'due_from')::date; v_due_to := (f ->> 'due_to')::date;
      v_dep_from := (f ->> 'deposit_from')::date; v_dep_to := (f ->> 'deposit_to')::date;
    EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow OR invalid_datetime_format
                 OR invalid_parameter_value OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'invalid_event';
    END;
    RETURN QUERY
      SELECT x.payment_id, x.direction, x.method, x.year, x.number, x.instrument_number, x.bank_name, x.drawer_name,
             x.amount_centimes, x.paid_on, x.due_date, x.agreed_due_date, x.status, x.status_changed_on,
             x.partner_id, x.partner_name, x.days_late, x.bank_deposit_id, x.bank_deposit_status, x.bank_deposit_number,
             x.reject_reason_code, x.reject_reason,
             bd.deposited_on, coalesce(bd.bank_account_id, ii.bank_account_id)
        FROM app.instruments_portfolio(p) x
        LEFT JOIN public.bank_deposits bd ON bd.company_id = app.current_company_id() AND bd.id = x.bank_deposit_id
        LEFT JOIN public.issued_instruments ii ON ii.company_id = app.current_company_id() AND ii.payment_id = x.payment_id
       WHERE (v_bank IS NULL OR position(lower(v_bank) IN lower(coalesce(x.bank_name, ''))) > 0)
         AND (v_account IS NULL OR coalesce(bd.bank_account_id, ii.bank_account_id) = v_account)
         AND (v_min IS NULL OR x.amount_centimes >= v_min)
         AND (v_max IS NULL OR x.amount_centimes <= v_max)
         AND (v_issue_from IS NULL OR x.paid_on >= v_issue_from)
         AND (v_issue_to IS NULL OR x.paid_on <= v_issue_to)
         AND (v_due_from IS NULL OR x.due_date >= v_due_from)
         AND (v_due_to IS NULL OR x.due_date <= v_due_to)
         AND (v_dep_from IS NULL OR bd.deposited_on >= v_dep_from)
         AND (v_dep_to IS NULL OR bd.deposited_on <= v_dep_to)
       ORDER BY x.due_date, x.year, x.number;
  END
  $$;

ALTER FUNCTION app.instruments_portfolio_filtered(jsonb, jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.instruments_portfolio_filtered(jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.instruments_portfolio_filtered(jsonb, jsonb) TO app_user;

CREATE FUNCTION app.instruments_totals(p jsonb, f jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    v_p jsonb;
  BEGIN
    PERFORM app.require_member();
    IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN RAISE EXCEPTION 'invalid_event'; END IF;
    v_p := p - 'statuses';
    RETURN jsonb_build_object('rows', (
      SELECT jsonb_agg(jsonb_build_object('status', s.status, 'count', coalesce(t.n, 0), 'totalCentimes', coalesce(t.total, 0))
                       ORDER BY s.ord)
        FROM (SELECT e::text AS status, row_number() OVER () AS ord FROM unnest(enum_range(NULL::app.payment_status)) e) s
        LEFT JOIN (SELECT r.status::text AS status, count(*)::int AS n, sum(r.amount_centimes)::bigint AS total
                     FROM app.instruments_portfolio_filtered(v_p, f) r GROUP BY r.status) t ON t.status = s.status));
  END
  $$;

ALTER FUNCTION app.instruments_totals(jsonb, jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.instruments_totals(jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.instruments_totals(jsonb, jsonb) TO app_user;

CREATE FUNCTION app.issued_followup(p_as_of date DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_as_of date := coalesce(p_as_of, app.today());
    v_month_start date := date_trunc('month', coalesce(p_as_of, app.today()))::date;
    v_soon_end date := coalesce(p_as_of, app.today()) + 3;
  BEGIN
    PERFORM app.require_member();
    IF app._payroll_ai_channel()
       OR EXISTS (SELECT 1 FROM public.enrolled_devices d WHERE d.id = app.current_device_id() AND d.kind = 'shop')
       OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF NOT app.has_permission('supplier_payments.view') THEN
      RETURN NULL;
    END IF;
    RETURN (
      WITH i AS (
        SELECT ii.id, ii.kind, ii.state, ii.outcome, ii.outcome_on, ii.due_date, ii.amount_centimes, ii.payee_name,
               l.number AS leaf_number
          FROM public.issued_instruments ii
          LEFT JOIN public.instrument_leaves l ON (l.company_id, l.id) = (ii.company_id, ii.leaf_id)
         WHERE ii.company_id = c AND app._cheque_payroll_allowed(ii.non_supplier_category, false)
      ),
      circ AS (SELECT * FROM i WHERE state = 'given' AND outcome IS NULL),
      soon AS (SELECT * FROM circ WHERE due_date BETWEEN v_as_of AND v_soon_end)
      SELECT jsonb_build_object(
        'asOf', v_as_of,
        'inCirculation', jsonb_build_object('count', (SELECT count(*) FROM circ)::int,
                                            'totalCentimes', (SELECT coalesce(sum(amount_centimes), 0) FROM circ)::bigint),
        'dueSoon', jsonb_build_object(
          'count', (SELECT count(*) FROM soon)::int,
          'totalCentimes', (SELECT coalesce(sum(amount_centimes), 0) FROM soon)::bigint,
          'items', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                      'id', s.id, 'kind', s.kind, 'instrumentNumber', s.leaf_number, 'payeeName', s.payee_name,
                      'dueDate', s.due_date, 'amountCentimes', s.amount_centimes,
                      'daysUntilDue', (s.due_date - v_as_of)::int) ORDER BY s.due_date, s.id), '[]'::jsonb) FROM soon s)),
        'cashedThisMonth', jsonb_build_object(
          'count', (SELECT count(*) FROM i WHERE outcome = 'cashed' AND outcome_on >= v_month_start
                       AND outcome_on < (v_month_start + interval '1 month')::date)::int,
          'totalCentimes', (SELECT coalesce(sum(amount_centimes), 0) FROM i WHERE outcome = 'cashed' AND outcome_on >= v_month_start
                       AND outcome_on < (v_month_start + interval '1 month')::date)::bigint)));
  END
  $$;

ALTER FUNCTION app.issued_followup(date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.issued_followup(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.issued_followup(date) TO app_user;
