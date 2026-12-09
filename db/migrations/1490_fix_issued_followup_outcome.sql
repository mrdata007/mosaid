-- 1490 (fix #504): app.issued_followup(p_as_of) derives effective outcome and outcome_on
-- consistently with app._issued_summary (1189_cheque_extras_with_bank_link.sql), joining
-- public.payments (where supplier cheque/LCN outcomes are stored as cleared/bounced/cancelled
-- with status_changed_on) and public.issued_instrument_bank_links (effective_debit_date).
-- Restated from 1486_instrument_followup.sql:100.

CREATE OR REPLACE FUNCTION app.issued_followup(p_as_of date DEFAULT NULL) RETURNS jsonb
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
        SELECT ii.id, ii.kind, ii.state,
               coalesce(ii.outcome,
                 CASE p.status WHEN 'cleared' THEN 'cashed' WHEN 'bounced' THEN 'rejected' WHEN 'cancelled' THEN 'cancelled' END) AS outcome,
               CASE
                 WHEN coalesce(ii.outcome,
                   CASE p.status WHEN 'cleared' THEN 'cashed' WHEN 'bounced' THEN 'rejected' WHEN 'cancelled' THEN 'cancelled' END) = 'cashed'
                 THEN coalesce(bl.effective_debit_date, ii.outcome_on, CASE WHEN p.status IN ('cleared', 'bounced', 'cancelled') THEN p.status_changed_on END)
                 ELSE coalesce(ii.outcome_on, CASE WHEN p.status IN ('cleared', 'bounced', 'cancelled') THEN p.status_changed_on END)
               END AS outcome_on,
               ii.due_date, ii.amount_centimes, ii.payee_name,
               l.number AS leaf_number
          FROM public.issued_instruments ii
          LEFT JOIN public.instrument_leaves l ON (l.company_id, l.id) = (ii.company_id, ii.leaf_id)
          LEFT JOIN public.payments p ON (p.company_id, p.id) = (ii.company_id, ii.payment_id)
          LEFT JOIN public.issued_instrument_bank_links bl
            ON (bl.company_id, bl.issued_instrument_id) = (ii.company_id, ii.id) AND bl.unlinked_at IS NULL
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
