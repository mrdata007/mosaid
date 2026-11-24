-- 0560_customer_statement_opening_ref.sql
-- Show the original invoice number (opening_ref) on imported customer opening invoices in Relevé client
-- (app.customer_statement). Lump opening balances (opening_ref IS NULL) continue returning number = NULL.

CREATE OR REPLACE FUNCTION app.customer_statement(p_customer_id uuid, p_from date, p_to date) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_name text;
    v_opening bigint;
    v_lines jsonb;
    v_closing bigint;
  BEGIN
    PERFORM app.require_permission('payments.view');
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT c.name INTO v_name FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    WITH mv AS (
      SELECT i.invoice_date AS on_day, CASE WHEN i.kind = 'credit_note' THEN 2 ELSE 1 END AS ord, i.kind::text AS kind,
             i.id AS document_id, coalesce(i.display_number, i.opening_ref) AS number, NULL::app.payment_method AS method, NULL::text AS instrument_number,
             NULL::app.payment_status AS payment_status, i.due_date,
             CASE WHEN i.kind = 'credit_note' THEN 0 ELSE i.ttc_centimes END AS debit,
             CASE WHEN i.kind = 'credit_note' THEN i.ttc_centimes ELSE 0 END AS credit,
             coalesce(i.year, 0) AS y, coalesce(i.number, 0) AS n, i.created_at AS at
        FROM public.invoices i
       WHERE i.company_id = v_company AND i.customer_id = p_customer_id AND i.status = 'posted'
         AND i.kind IN ('invoice', 'opening', 'credit_note') AND i.invoice_date <= p_to
      UNION ALL
      SELECT x.paid_on, 3, 'payment', x.id, x.year::text || '-' || lpad(x.number::text, 4, '0'), x.method, x.instrument_number,
             x.status, x.due_date, 0, x.amount_centimes, x.year, x.number, x.created_at
        FROM public.payments x
       WHERE x.company_id = v_company AND x.direction = 'in' AND x.customer_id = p_customer_id AND x.paid_on <= p_to
      UNION ALL
      SELECT h.on_day, 4, CASE WHEN h.status = 'bounced' THEN 'payment_bounced' ELSE 'payment_cancelled' END, x.id,
             x.year::text || '-' || lpad(x.number::text, 4, '0'), x.method, x.instrument_number, x.status, x.due_date,
             x.amount_centimes, 0, x.year, x.number, h.changed_at
        FROM public.payments x
        CROSS JOIN LATERAL (
          SELECT y.on_day, y.status, y.changed_at FROM public.payment_status_history y
           WHERE y.company_id = x.company_id AND y.payment_id = x.id AND y.status IN ('bounced', 'cancelled')
           ORDER BY y.on_day, y.seq LIMIT 1) h
       WHERE x.company_id = v_company AND x.direction = 'in' AND x.customer_id = p_customer_id AND h.on_day <= p_to
    ),
    opening AS (SELECT coalesce(sum(m.debit - m.credit), 0)::bigint AS v FROM mv m WHERE m.on_day < p_from),
    period AS (
      SELECT m.*, (SELECT o.v FROM opening o)
                  + sum(m.debit - m.credit) OVER (ORDER BY m.on_day, m.ord, m.y, m.n, m.at, m.document_id
                                                  ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS balance
        FROM mv m WHERE m.on_day >= p_from
    )
    SELECT (SELECT o.v FROM opening o),
           coalesce(jsonb_agg(jsonb_build_object(
             'date', p.on_day, 'kind', p.kind, 'documentId', p.document_id, 'number', p.number, 'method', p.method,
             'instrumentNumber', p.instrument_number, 'paymentStatus', p.payment_status, 'dueDate', p.due_date,
             'debitCentimes', p.debit, 'creditCentimes', p.credit, 'balanceCentimes', p.balance::bigint)
             ORDER BY p.on_day, p.ord, p.y, p.n, p.at, p.document_id), '[]'::jsonb)
      INTO v_opening, v_lines
      FROM period p;
    v_closing := v_opening + coalesce((SELECT sum((e ->> 'debitCentimes')::bigint - (e ->> 'creditCentimes')::bigint)
                                         FROM jsonb_array_elements(v_lines) e), 0);
    RETURN jsonb_build_object('customerId', p_customer_id, 'customerName', v_name, 'from', p_from, 'to', p_to,
                              'openingCentimes', v_opening, 'closingCentimes', v_closing, 'lines', v_lines);
  END
  $$;

ALTER FUNCTION app.customer_statement(uuid, date, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.customer_statement(uuid, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.customer_statement(uuid, date, date) TO app_user;
