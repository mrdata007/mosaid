-- 1527. Thirteen rolling weeks. Read only; no forecast snapshots or ledger writes.
-- 1191 includes both endpoints. Ask for today + 90, then recompute balances
-- from authorized lines only. Never expose its unfiltered totals or raw JSON numbers.
CREATE OR REPLACE FUNCTION app.money_cash_thirteen_weeks() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    d date := app.today();
    hidden uuid[];
    forecast jsonb;
    portfolio boolean;
    wages boolean;
    tax boolean;
    bank_day date;
    manual_bank boolean;
    start_amount numeric;
    result jsonb;
  BEGIN
    PERFORM app.require_member();
    IF app._payroll_ai_channel()
       OR EXISTS (SELECT 1 FROM public.enrolled_devices e WHERE e.id = app.current_device_id() AND e.kind = 'shop')
       OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    PERFORM app.require_permission('cash.view');
    PERFORM app.require_permission('payments.view');
    PERFORM app.require_permission('supplier_payments.view');
    IF NOT EXISTS (SELECT 1 FROM public.companies co WHERE co.id = c AND co.weekly_money_brief) THEN
      RETURN '{"state":"off"}'::jsonb;
    END IF;
    IF NOT app.cash_forecast_enabled() THEN RETURN '{"state":"disabled"}'::jsonb; END IF;

    hidden := app.hidden_stock_locations();
    portfolio := app.company_plan_tier() IN ('pro','marches');
    wages := app.has_permission('payroll.view') AND app.payroll_enabled() AND app.company_module_enabled('paie');
    forecast := app.cash_forecast(90);
    tax := app.has_permission('vat.view') AND (forecast->>'vatIncluded')::boolean;
    bank_day := (forecast #>> '{start,bankAsOf}')::date;
    manual_bank := EXISTS (SELECT 1 FROM public.bank_balance_entries be WHERE be.company_id = c AND be.as_of = bank_day);
    IF bank_day BETWEEN d - 7 AND d THEN
      start_amount := (forecast #>> '{start,bankCentimes}')::numeric + (forecast #>> '{start,cashCentimes}')::numeric;
    END IF;

    WITH raw AS (
      SELECT x->>'kind' AS kind, x->>'refType' AS src, (x->>'refId')::uuid AS id,
             x->>'direction' AS direction, (x->>'amountCentimes')::bigint AS amount,
             (x->>'date')::date AS original, x->>'docRef' AS ref, x->>'label' AS label,
             x->>'category' AS category, (x->>'prudentDate')::date AS prudent,
             x->>'certainty' AS certainty, (x->>'agreedDate')::date AS agreed
        FROM jsonb_array_elements(forecast->'lines') x
    ), scoped AS MATERIALIZED (
      SELECT r.*,
             -- 1191 substitutes document/payment dates for missing terms. Keep those outside the projection.
             CASE r.src WHEN 'invoice' THEN i.due_date WHEN 'supplier_invoice' THEN b.due_date
               WHEN 'payment_in' THEN p.due_date WHEN 'payment_out' THEN p.due_date
               WHEN 'issued_instrument' THEN ins.due_date ELSE r.original END AS due,
             CASE r.src WHEN 'invoice' THEN coalesce(i.display_number, i.opening_ref)
               WHEN 'supplier_invoice' THEN coalesce(b.supplier_ref, b.opening_ref)
               ELSE r.ref END AS reference,
             CASE r.src
               WHEN 'invoice' THEN app.has_permission('sales.view')
                 AND app._weekly_document_visible(c, i.id, NULL, hidden)
                 AND NOT EXISTS (
                   SELECT 1 FROM public.invoices cr WHERE cr.company_id = c AND cr.corrects_invoice_id = i.id
                     AND cr.kind = 'credit_note' AND cr.status = 'posted' AND cr.invoice_date <= d
                     AND NOT app._weekly_document_visible(c, cr.id, NULL, hidden))
               WHEN 'supplier_invoice' THEN app.has_permission('purchases.view')
                 AND app._weekly_document_visible(c, NULL, b.id, hidden)
                 AND NOT EXISTS (
                   SELECT 1 FROM public.supplier_invoices cr WHERE cr.company_id = c AND cr.corrects_id = b.id
                     AND cr.kind = 'credit_note' AND cr.status = 'confirmed' AND cr.invoice_date <= d
                     AND NOT app._weekly_document_visible(c, NULL, cr.id, hidden))
               WHEN 'payment_in' THEN portfolio AND p.id IS NOT NULL AND app._weekly_payment_visible(c, p.id, hidden)
               WHEN 'payment_out' THEN portfolio AND p.id IS NOT NULL AND app._weekly_payment_visible(c, p.id, hidden)
               WHEN 'issued_instrument' THEN portfolio AND ins.id IS NOT NULL
                 AND (e.project_id IS NULL OR app.can_see_project(e.project_id))
                 AND NOT EXISTS (
                   SELECT 1 FROM public.issued_instrument_allocations a
                    WHERE a.company_id = c AND a.issued_instrument_id = ins.id AND NOT a.released
                      AND NOT app._weekly_document_visible(c, NULL, a.document_id, hidden))
               WHEN 'pay_run' THEN wages AND (portfolio OR r.kind <> 'payroll_other')
               WHEN 'vat' THEN tax
               WHEN 'cash_recurring_item' THEN true
               ELSE false END AS visible,
             (r.src IN ('pay_run','vat') OR coalesce(r.category = 'tax', false)
               OR coalesce(ins.non_supplier_category IN ('tva','impots_taxes','impot_societes'), false)) AS estimate,
             -- 1191 groups anonymous payroll papers by (prudent, agreed) and substitutes
             -- issue_date before taking min(date). Never assign the entire group to today
             -- if a missing or overdue term can have been rolled into that group.
             (wages AND portfolio AND r.kind = 'payroll_other' AND r.prudent = d AND EXISTS (
               SELECT 1 FROM public.issued_instruments pi
               JOIN public.cheque_non_supplier_categories k ON k.code = pi.non_supplier_category AND k.is_payroll
                WHERE pi.company_id = c AND (pi.due_date IS NULL OR pi.due_date < d)
                  AND (pi.state IN ('prepared','printed')
                       OR (pi.state = 'given' AND pi.payment_id IS NULL AND pi.outcome IS NULL))
                  AND (CASE WHEN coalesce(pi.due_date, pi.issue_date) <= d + 90
                            THEN greatest(coalesce(pi.due_date, pi.issue_date), d) END) IS NOT DISTINCT FROM r.agreed
             )) AS ambiguous
        FROM raw r
        LEFT JOIN public.invoices i ON r.src = 'invoice' AND i.company_id = c AND i.id = r.id
        LEFT JOIN public.supplier_invoices b ON r.src = 'supplier_invoice' AND b.company_id = c AND b.id = r.id
        LEFT JOIN public.payments p ON r.src IN ('payment_in','payment_out') AND p.company_id = c AND p.id = r.id
        LEFT JOIN public.issued_instruments ins ON r.src = 'issued_instrument' AND ins.company_id = c AND ins.id = r.id
        LEFT JOIN public.expenses e ON e.company_id = c AND e.id = ins.expense_id
    ), lines AS MATERIALIZED (
      SELECT CASE WHEN due >= d AND certainty IN ('expected','committed') THEN prudent END AS on_day, due, direction, amount,
             jsonb_build_object('kind', kind, 'id', id, 'due', due, 'label', label, 'reference', reference,
               'direction', direction, 'centimes', amount::text, 'estimate', estimate) AS proof
        FROM scoped WHERE visible AND NOT ambiguous
    ), coverage AS (
      -- A restricted list can show the authorized movements, never an overall balance.
      -- Check account dates too: 0565 uses the oldest closing when combining accounts.
      SELECT CASE WHEN NOT app.has_permission('sales.view') OR NOT app.has_permission('purchases.view')
                         OR NOT portfolio OR cardinality(hidden) > 0
                         OR NOT ('sites_all' = ANY(app.project_access()))
                         OR NOT app.has_permission('vat.view')
                         OR (app.payroll_enabled() AND NOT wages)
                         OR EXISTS (SELECT 1 FROM scoped WHERE visible IS NOT TRUE)
                       THEN 'partial'
                  WHEN EXISTS (SELECT 1 FROM scoped WHERE visible AND ambiguous) THEN 'paper'
                  WHEN start_amount IS NULL OR (NOT manual_bank AND EXISTS (
                    SELECT 1 FROM jsonb_array_elements(pos.accounts) a WHERE (a->>'asOf')::date > d
                  )) THEN 'bank'
                  WHEN NOT EXISTS (SELECT 1 FROM lines WHERE on_day IS NOT NULL) THEN 'empty'
                  ELSE 'ready' END AS basis, pos.accounts
        FROM app.cash_position_detail() pos
    ), opening AS (
      -- Same selection as 0565: the manual total wins on equal dates.
      SELECT 'cash' AS kind, cr.name AS label, d AS as_of, sum(m.amount_centimes)::text AS amount
        FROM public.cash_movements m
        JOIN public.cash_registers cr ON cr.company_id = c AND cr.id = m.register_id
       WHERE m.company_id = c GROUP BY cr.id, cr.name
      UNION ALL
      SELECT 'bank', NULL, bank_day, forecast #>> '{start,bankCentimes}'
       WHERE manual_bank
      UNION ALL
      SELECT 'bank', a->>'name', (a->>'asOf')::date, a->>'closingCentimes'
        FROM coverage, jsonb_array_elements(accounts) a
       WHERE NOT manual_bank
    ), daily AS (
      SELECT n / 7 AS week, d + n AS day,
             sum(l.amount) FILTER (WHERE direction = 'in') AS receipts,
             sum(l.amount) FILTER (WHERE direction = 'out') AS expenses,
             coalesce(jsonb_agg(proof ORDER BY direction, proof->>'kind', proof->>'id')
               FILTER (WHERE proof IS NOT NULL), '[]'::jsonb) AS rows
        FROM generate_series(0,90) n LEFT JOIN lines l ON l.on_day = d + n GROUP BY n
    ), balances AS (
      SELECT daily.*,
             CASE WHEN basis = 'ready' THEN start_amount + sum(coalesce(receipts,0) - coalesce(expenses,0)) OVER w END AS projected,
             CASE WHEN basis = 'ready' THEN start_amount - sum(coalesce(expenses,0)) OVER w END AS without_in
        FROM daily CROSS JOIN coverage WINDOW w AS (ORDER BY day)
    ), weeks AS (
      SELECT week, jsonb_build_object('from', min(day), 'to', max(day),
        'in', sum(receipts)::text, 'out', sum(expenses)::text,
        'with', (max(projected) FILTER (WHERE day = d + week * 7 + 6))::text,
        'without', (max(without_in) FILTER (WHERE day = d + week * 7 + 6))::text,
        'days', jsonb_agg(jsonb_build_object('day', day, 'with', projected::text,
          'without', without_in::text, 'rows', rows) ORDER BY day)) AS data
        FROM balances GROUP BY week
    )
    SELECT jsonb_build_object('state', 'ready', 'basis', basis, 'bankDay', bank_day,
      'payroll', wages, 'vat', tax,
      'opening', CASE WHEN basis = 'ready' THEN jsonb_build_object('centimes', start_amount::text,
         'rows', (SELECT jsonb_agg(jsonb_build_object('kind', kind, 'label', label, 'date', as_of,
                  'centimes', amount) ORDER BY kind, label) FROM opening)) END,
      'firstWith', (SELECT min(day) FROM balances WHERE projected < 0),
      'firstWithout', (SELECT min(day) FROM balances WHERE without_in < 0),
      'excluded', coalesce((SELECT jsonb_agg(proof ORDER BY due, direction, proof->>'id')
                            FROM lines WHERE on_day IS NULL), '[]'::jsonb),
      'weeks', (SELECT jsonb_agg(data ORDER BY week) FROM weeks)) INTO result FROM coverage;
    RETURN result;
  END
  $$;
ALTER FUNCTION app.money_cash_thirteen_weeks() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.money_cash_thirteen_weeks() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.money_cash_thirteen_weeks() TO app_user;
