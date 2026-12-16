-- CGI 2026 arts. 110, 111: electronic filing base date only. No holiday
-- adjustments (art. 163), no assertion of lateness, no CNSS calendar.
CREATE OR REPLACE FUNCTION app.money_tax_social() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    d date := app.today();
    s public.finance_agent_settings%ROWTYPE;
    ls public.ledger_settings%ROWTYPE;
    period record;
    section jsonb;
    vat jsonb;
    evidence jsonb;
    filed jsonb;
    estimate numeric;
    runs jsonb;
  BEGIN
    PERFORM app.require_member();
    PERFORM app.require_permission('cash.view');
    PERFORM app.require_permission('payments.view');
    PERFORM app.require_permission('supplier_payments.view');
    PERFORM app.require_permission('vat.view');
    -- Includes the company switch, AI/connector, shop account and device checks.
    IF (app.money_director_access()->>'cash')::boolean IS NOT TRUE THEN
      RETURN '{"state":"off"}'::jsonb;
    END IF;
    -- The statutory totals cannot be partitioned by site or stock location.
    IF app.stock_site_scoped() OR cardinality(app.hidden_stock_locations()) > 0
       OR NOT ('sites_all' = ANY(app.project_access())) THEN
      RETURN '{"state":"restricted"}'::jsonb;
    END IF;
    SELECT * INTO ls FROM public.ledger_settings l WHERE l.company_id = c;
    SELECT * INTO s FROM public.finance_agent_settings a WHERE a.company_id = c;
    IF ls.live THEN
      IF NOT app.has_permission('ledger.view') THEN RETURN '{"state":"restricted"}'::jsonb; END IF;
      s.company_id := c;
      s.vat_regime := ls.vat_regime;
      s.vat_period := ls.vat_period;
      s.vat_confirmed_at := coalesce(ls.live_at, now());
    END IF;
    IF s.vat_confirmed_at IS NOT NULL THEN
      SELECT * INTO period FROM app._finance_vat_target_period(d, s.vat_period, NULL);
      section := finance._compute_vat_section(c, d, s);
      -- Keep 0708's vetoes. Only the same source and period may explain the
      -- estimate. Empty summaries (including synthetic zero rows) prove nothing.
      IF (section->>'computed')::boolean THEN
        WITH source AS (
          SELECT v.side, v.vat_rate_bp AS rate, v.vat_centimes AS amount
            FROM app.ledger_vat_return(period.year, period.period_no, s.vat_period) v
           WHERE section->>'source' = 'ledger_vat_return'
          UNION ALL
          SELECT v.side, v.vat_rate_bp, v.vat_centimes
            FROM app.vat_summary_range(period.period_start, period.period_end) v
           WHERE section->>'source' = 'vat_summary_range'
          UNION ALL
          SELECT v.side, NULL, v.vat_centimes
            FROM app.vat_settled_summary_range(period.period_start, period.period_end) v
           WHERE section->>'source' = 'vat_settled_summary_range'
        ), proof AS (
          SELECT side, rate, sum(amount) AS amount FROM source
           WHERE side IN ('collected','deductible')
           GROUP BY side, rate HAVING sum(amount) <> 0
        )
        SELECT jsonb_agg(jsonb_build_object('side',side,'rateBp',rate,'centimes',amount::text) ORDER BY side, rate),
               sum(CASE WHEN side = 'collected' THEN amount ELSE -amount END)
          INTO evidence, estimate FROM proof;
        IF estimate IS DISTINCT FROM
           (section->>'collectedCentimes')::numeric - (section->>'deductibleCentimes')::numeric THEN
          estimate := NULL;
          evidence := NULL;
        END IF;
      END IF;
      -- 0311 is a declaration, not a payment. Neither 1186 nor 1192 links
      -- tax cheques to a return. Do not infer a paid or outstanding VAT total.
      IF ls.live THEN
        SELECT jsonb_build_object('id',v.id,'due',v.due_centimes::text,'credit',v.credit_centimes::text)
          INTO filed FROM public.vat_returns v
         WHERE v.company_id = c AND v.period_start = period.period_start AND v.period_end = period.period_end
           AND v.period_kind = s.vat_period AND v.regime = s.vat_regime;
      END IF;
      vat := jsonb_build_object('start',period.period_start,'end',period.period_end,'baseDate',period.deadline,
        'period',s.vat_period,'regime',s.vat_regime,'estimate',estimate::text,
        'rows',coalesce(evidence,'[]'::jsonb),'declaration',filed);
    END IF;

    IF app.has_permission('payroll.view') AND app.payroll_enabled() AND app.company_module_enabled('paie') THEN
      -- Aggregate before joining. A ledger mirror, issued paper or remittance
      -- without a run key cannot establish another payment for this run.
      WITH posted AS (
        SELECT r.id, make_date(r.year,r.month,1) AS month,
          (SELECT sum(coalesce((x->>'credit')::bigint,0) - coalesce((x->>'debit')::bigint,0))
           FROM public.ledger_pay_run_events e CROSS JOIN LATERAL jsonb_array_elements(e.lines) x
           WHERE e.company_id = c AND e.run_id = r.id AND e.event = 'post'
             AND x->>'key' = 'payroll_cnss' AND (x->>'credit' IS NOT NULL OR x->>'debit' IS NOT NULL)) AS amount
          FROM public.pay_runs r
         WHERE r.company_id = c AND r.status = 'valide' AND make_date(r.year,r.month,1) <= d
      ), proof AS (
        SELECT r.*, p.transfers, p.paid, coalesce(p.paper,false) OR EXISTS (
          SELECT 1 FROM public.issued_instruments i WHERE i.company_id = c AND i.state = 'given'
            AND i.non_supplier_category = 'cnss' AND i.outcome = 'cashed' AND i.outcome_on BETWEEN r.month AND d
        ) AS uncertain
        FROM posted r CROSS JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object('id',p.id,'date',p.paid_on,'centimes',p.amount_centimes::text)
                           ORDER BY p.paid_on,p.id) FILTER (WHERE p.method = 'virement') AS transfers,
                 sum(p.amount_centimes) FILTER (WHERE p.method = 'virement') AS paid,
                 bool_or(p.method = 'cheque') AS paper
            FROM public.pay_run_payments p WHERE p.company_id = c AND p.run_id = r.id
              AND p.kind = 'cnss' AND p.paid_on <= d
        ) p
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'month',month,'contribution',amount::text,
        'transfers',coalesce(transfers,'[]'::jsonb),'checkCheques',uncertain,
        'remaining',CASE WHEN NOT uncertain AND amount >= coalesce(paid,0) THEN (amount-coalesce(paid,0))::text END)
        ORDER BY month DESC,id),'[]'::jsonb) INTO runs FROM proof;
    END IF;
    RETURN jsonb_build_object('state','ready','today',d,'vat',vat,'cnss',runs);
  END
  $$;
ALTER FUNCTION app.money_tax_social() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.money_tax_social() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.money_tax_social() TO app_user;
