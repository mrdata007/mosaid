-- W5-2c: VAT, Payroll net, CNSS and IR lines in cash forecast (spec 2026-12-03-w5-architecture.md §2.1, §2.4).
-- Zero ledger postings. Read-only.
-- Restated from 1191_cash_forecast_core.sql:
--   * app._cash_forecast_tax_payroll_lines(uuid, date, date): adds VAT estimate (via finance._compute_vat_section,
--     0708 + app._finance_vat_target_period / app._finance_vat_deadline, 0706; skipped once declared through periodEnd
--     via app._ledger_vat_declared_through, 0311) and unpaid payroll totals (net wages, CNSS due 10th of next month,
--     IR due end of next month) from pay_runs / ledger_pay_run_events / pay_run_payments (0956, 0959, 1001),
--     occasional_payments (1030, status = 'valide', withholding_centimes — same source as 1110 app._dts_ir_due),
--     and payroll_ir_remittances (1110, principal_centimes, status = 'valide', combined with pay_run_payments via
--     greatest() per (year, month) to avoid double-subtraction when both exist).
--   * #300 (1186) salary / CNSS / IR cheques already cashed (issued_instruments outcome = 'cashed') reduce the
--     open net / CNSS / IR parts oldest first, minus the cheque payments already recorded in Paie (no double count).
--   * #300 uncashed 'tva' cheques issued after the VAT period end (up to its deadline) lower the VAT estimate.
-- Privacy & AI wall:
--   * Raises forbidden_role on app._payroll_ai_channel() unconditionally (defense in depth with app.cash_forecast).
--   * Without payroll.view (or when payroll is off), payroll tables are NOT queried, payroll is excluded from
--     both lines AND running balances (zero inference by subtraction), and payrollExcludedBanner = true when
--     caller lacks payroll.view.
--   * With payroll.view, emits ONE total line per kind per due date (never employee names or individual pay).

CREATE OR REPLACE FUNCTION app._cash_forecast_tax_payroll_lines(p_company uuid, p_today date, p_until date) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  v_lines jsonb := '[]'::jsonb;
  v_has_payroll_perm boolean;
  v_can_payroll boolean;
  v_vat_included boolean := false;
  v_s public.finance_agent_settings%ROWTYPE;
  v_ls public.ledger_settings%ROWTYPE;
  v_vat jsonb;
  v_vat_deadline date;
  v_vat_due bigint;
  v_vat_period_start date;
  v_vat_period_end date;
  v_vat_declared_through date;
  v_payroll_lines jsonb := '[]'::jsonb;
BEGIN
  IF app._payroll_ai_channel() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;

  -- 1. VAT estimate line (one line on legal due date via finance._compute_vat_section, 0708)
  IF app.has_permission('vat.view') THEN
    SELECT * INTO v_s FROM public.finance_agent_settings s WHERE s.company_id = p_company;
    SELECT * INTO v_ls FROM public.ledger_settings l WHERE l.company_id = p_company;

    -- When the general ledger is live, VAT regime and period are already set on ledger_settings even if
    -- the separate finance agent was never configured.
    IF coalesce(v_ls.live, false) THEN
      IF v_s.company_id IS NULL THEN
        v_s.company_id := p_company;
        v_s.vat_period := v_ls.vat_period;
        v_s.vat_regime := v_ls.vat_regime;
      END IF;
      IF v_s.vat_confirmed_at IS NULL THEN
        v_s.vat_confirmed_at := coalesce(v_ls.live_at, now());
      END IF;
    END IF;

    IF v_s.company_id IS NOT NULL THEN
      v_vat := finance._compute_vat_section(p_company, p_today, v_s);
      IF coalesce((v_vat ->> 'computed')::boolean, false) THEN
        v_vat_included := true;
        v_vat_deadline := (v_vat ->> 'deadline')::date;
        v_vat_period_start := (v_vat ->> 'periodStart')::date;
        v_vat_period_end := (v_vat ->> 'periodEnd')::date;
        v_vat_declared_through := app._ledger_vat_declared_through(p_company);
        v_vat_due := greatest(
          coalesce((v_vat ->> 'collectedCentimes')::bigint, 0)
          - coalesce((v_vat ->> 'deductibleCentimes')::bigint, 0),
          0
        );
        -- #300 (1186) uncashed 'tva' cheques written for this period (issued after its end, up to the deadline)
        -- are already cheque lines: lower the estimate by them (never below 0) so the VAT is counted once.
        IF v_vat_period_end IS NOT NULL THEN
          v_vat_due := greatest(v_vat_due - coalesce((
            SELECT sum(i.amount_centimes)
              FROM public.issued_instruments i
             WHERE i.company_id = p_company
               AND i.non_supplier_category = 'tva'
               AND (i.state IN ('prepared', 'printed') OR (i.state = 'given' AND i.payment_id IS NULL AND i.outcome IS NULL))
               AND i.issue_date > v_vat_period_end
               AND (v_vat_deadline IS NULL OR i.issue_date <= v_vat_deadline)
          ), 0), 0);
        END IF;
        IF v_vat_due > 0
           AND v_vat_deadline IS NOT NULL
           AND v_vat_deadline <= p_until
           AND (v_vat_declared_through IS NULL OR v_vat_period_end IS NULL OR v_vat_declared_through < v_vat_period_end)
        THEN
          v_lines := v_lines || jsonb_build_array(jsonb_build_object(
            'date', v_vat_deadline,
            'prudentDate', greatest(v_vat_deadline, p_today),
            'agreedDate', greatest(v_vat_deadline, p_today),
            'kind', 'vat',
            'direction', 'out',
            'certainty', 'committed',
            'estimate', true,
            'amountCentimes', v_vat_due,
            'label', NULL,
            'docRef', CASE WHEN v_vat_period_start IS NOT NULL THEN to_char(v_vat_period_start, 'YYYY-MM') ELSE NULL END,
            'category', NULL,
            'refType', 'vat',
            'refId', NULL
          ));
        END IF;
      END IF;
    END IF;
  END IF;

  -- 2. Payroll net, CNSS (due 10th of next month), IR (due last day of next month):
  --    ONE total line each, unpaid part only, ONLY when caller holds payroll.view and payroll is enabled.
  v_has_payroll_perm := app.has_permission('payroll.view');
  v_can_payroll := app.payroll_enabled() AND v_has_payroll_perm AND NOT app._payroll_ai_channel();

  IF v_can_payroll THEN
    WITH posted_runs AS (
      SELECT
        r.id,
        r.year,
        r.month,
        ((make_date(r.year, r.month, 1) + interval '1 month')::date - 1) AS wages_due,
        make_date(
          extract(year FROM (make_date(r.year, r.month, 1) + interval '1 month')::date)::integer,
          extract(month FROM (make_date(r.year, r.month, 1) + interval '1 month')::date)::integer,
          10
        ) AS cnss_due,
        ((make_date(r.year, r.month, 1) + interval '2 months')::date - 1) AS ir_due
      FROM public.pay_runs r
      WHERE r.company_id = p_company AND r.status = 'valide'
    ),
    run_due AS (
      SELECT
        pr.id,
        pr.year,
        pr.month,
        pr.wages_due,
        pr.cnss_due,
        pr.ir_due,
        coalesce((
          SELECT sum(coalesce((x ->> 'credit')::bigint, 0) - coalesce((x ->> 'debit')::bigint, 0))
            FROM public.ledger_pay_run_events e
            CROSS JOIN LATERAL jsonb_array_elements(e.lines) x
           WHERE e.company_id = p_company AND e.run_id = pr.id AND e.event = 'post' AND x ->> 'key' = 'payroll_net'
        ), 0)::bigint AS due_wages,
        coalesce((
          SELECT sum(coalesce((x ->> 'credit')::bigint, 0) - coalesce((x ->> 'debit')::bigint, 0))
            FROM public.ledger_pay_run_events e
            CROSS JOIN LATERAL jsonb_array_elements(e.lines) x
           WHERE e.company_id = p_company AND e.run_id = pr.id AND e.event = 'post' AND x ->> 'key' = 'payroll_cnss'
        ), 0)::bigint AS due_cnss,
        coalesce((
          SELECT sum(coalesce((x ->> 'credit')::bigint, 0) - coalesce((x ->> 'debit')::bigint, 0))
            FROM public.ledger_pay_run_events e
            CROSS JOIN LATERAL jsonb_array_elements(e.lines) x
           WHERE e.company_id = p_company AND e.run_id = pr.id AND e.event = 'post' AND x ->> 'key' = 'payroll_ir'
        ), 0)::bigint AS due_ir,
        coalesce((SELECT sum(p.amount_centimes) FROM public.pay_run_payments p WHERE p.company_id = p_company AND p.run_id = pr.id AND p.kind = 'wages'), 0)::bigint AS paid_wages,
        coalesce((SELECT sum(p.amount_centimes) FROM public.pay_run_payments p WHERE p.company_id = p_company AND p.run_id = pr.id AND p.kind = 'cnss'), 0)::bigint AS paid_cnss,
        coalesce((SELECT sum(p.amount_centimes) FROM public.pay_run_payments p WHERE p.company_id = p_company AND p.run_id = pr.id AND p.kind = 'ir'), 0)::bigint AS paid_ir
      FROM posted_runs pr
    ),
    occ_by_period AS (
      SELECT
        extract(year FROM o.paid_on)::integer AS year,
        extract(month FROM o.paid_on)::integer AS month,
        coalesce(sum(o.withholding_centimes), 0)::bigint AS due_occ_ir
      FROM public.occasional_payments o
      WHERE o.company_id = p_company
        AND o.status = 'valide'
        AND o.withholding_centimes > 0
      GROUP BY 1, 2
    ),
    run_ir_by_period AS (
      SELECT
        rd.year,
        rd.month,
        sum(rd.due_ir)::bigint AS due_run_ir,
        sum(rd.paid_ir)::bigint AS total_paid_ir,
        CASE WHEN count(*) = 1 THEN min(rd.id::text)::uuid ELSE NULL END AS ref_id
      FROM run_due rd
      GROUP BY rd.year, rd.month
    ),
    ir_by_period AS (
      SELECT
        coalesce(r.year, o.year) AS year,
        coalesce(r.month, o.month) AS month,
        ((make_date(coalesce(r.year, o.year), coalesce(r.month, o.month), 1) + interval '2 months')::date - 1) AS due_on,
        (coalesce(r.due_run_ir, 0) + coalesce(o.due_occ_ir, 0))::bigint AS total_due_ir,
        coalesce(r.total_paid_ir, 0)::bigint AS total_paid_ir,
        coalesce((
          SELECT sum(rm.principal_centimes)
            FROM public.payroll_ir_remittances rm
           WHERE rm.company_id = p_company
             AND rm.year = coalesce(r.year, o.year)
             AND rm.month = coalesce(r.month, o.month)
             AND rm.status = 'valide'
        ), 0)::bigint AS total_remitted_ir,
        r.ref_id
      FROM run_ir_by_period r
      FULL OUTER JOIN occ_by_period o ON o.year = r.year AND o.month = r.month
    ),
    unpaid_parts AS (
      SELECT 'payroll_net'::text AS kind, rd.wages_due AS due_on, greatest(rd.due_wages - rd.paid_wages, 0)::bigint AS rem,
             rd.id AS run_id, to_char(make_date(rd.year, rd.month, 1), 'YYYY-MM') AS period_ref,
             make_date(rd.year, rd.month, 1) AS period_start
        FROM run_due rd
       WHERE greatest(rd.due_wages - rd.paid_wages, 0) > 0 AND rd.wages_due <= p_until
      UNION ALL
      SELECT 'payroll_cnss'::text, rd.cnss_due, greatest(rd.due_cnss - rd.paid_cnss, 0)::bigint,
             rd.id, to_char(make_date(rd.year, rd.month, 1), 'YYYY-MM'), make_date(rd.year, rd.month, 1)
        FROM run_due rd
       WHERE greatest(rd.due_cnss - rd.paid_cnss, 0) > 0 AND rd.cnss_due <= p_until
      UNION ALL
      SELECT 'payroll_ir'::text, ip.due_on,
             greatest(ip.total_due_ir - greatest(ip.total_paid_ir, ip.total_remitted_ir), 0)::bigint,
             ip.ref_id, to_char(make_date(ip.year, ip.month, 1), 'YYYY-MM'), make_date(ip.year, ip.month, 1)
        FROM ir_by_period ip
       WHERE greatest(ip.total_due_ir - greatest(ip.total_paid_ir, ip.total_remitted_ir), 0) > 0
         AND ip.due_on <= p_until
    ),
    -- #300 (1186): a salary / CNSS / IR cheque that the bank already cashed has left the bank balance, but
    -- nothing links it to a pay run, so pay_run_payments only knows it once someone records it in Paie.
    -- Pool per kind = cashed payroll cheques issued on or after the oldest still-open period of that kind,
    -- minus the cheque payments already recorded in Paie for those periods (so a cheque recorded in both
    -- places is subtracted once; a Paie cheque without a paper in the module only makes the pool smaller,
    -- i.e. cash looks lower, never higher). The pool then reduces the open parts oldest first.
    open_window AS (
      SELECT up.kind, min(up.period_start) AS window_start
        FROM unpaid_parts up
       GROUP BY up.kind
    ),
    cheque_pool AS (
      SELECT
        w.kind,
        greatest(
          coalesce((
            SELECT sum(i.amount_centimes)
              FROM public.issued_instruments i
             WHERE i.company_id = p_company
               AND i.state = 'given'
               AND i.outcome = 'cashed'
               AND i.non_supplier_category = CASE w.kind WHEN 'payroll_net' THEN 'salaires' WHEN 'payroll_cnss' THEN 'cnss' ELSE 'ir' END
               AND i.issue_date >= w.window_start
          ), 0)
          - coalesce((
            SELECT sum(p.amount_centimes)
              FROM public.pay_run_payments p
              JOIN public.pay_runs r ON r.company_id = p.company_id AND r.id = p.run_id
             WHERE p.company_id = p_company
               AND p.method = 'cheque'
               AND p.kind = CASE w.kind WHEN 'payroll_net' THEN 'wages' WHEN 'payroll_cnss' THEN 'cnss' ELSE 'ir' END
               -- Same basis as the papers (date) OR the run's month: a Paie cheque payment that could be one
               -- of the pooled papers (e.g. February wages paid on 3 March) always shrinks the pool.
               AND (make_date(r.year, r.month, 1) >= w.window_start OR p.paid_on >= w.window_start)
          ), 0),
          0
        )::bigint AS pool
      FROM open_window w
    ),
    after_cheques AS (
      SELECT
        up.kind,
        up.due_on,
        up.run_id,
        up.period_ref,
        (up.rem - least(
          up.rem,
          greatest(
            coalesce(cp.pool, 0)
            - coalesce(sum(up.rem) OVER (PARTITION BY up.kind ORDER BY up.period_start, up.due_on, up.run_id
                                         ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0),
            0
          )
        ))::bigint AS rem
      FROM unpaid_parts up
      LEFT JOIN cheque_pool cp ON cp.kind = up.kind
    ),
    grouped AS (
      SELECT
        up.kind,
        up.due_on,
        sum(up.rem)::bigint AS total_rem,
        CASE WHEN count(*) = 1 THEN min(up.run_id::text)::uuid ELSE NULL END AS ref_id,
        min(up.period_ref) AS period_ref
      FROM after_cheques up
      WHERE up.rem > 0
      GROUP BY up.kind, up.due_on
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'date', g.due_on,
      'prudentDate', greatest(g.due_on, p_today),
      'agreedDate', greatest(g.due_on, p_today),
      'kind', g.kind,
      'direction', 'out',
      'certainty', 'committed',
      'estimate', false,
      'amountCentimes', g.total_rem,
      'label', NULL,
      'docRef', g.period_ref,
      'category', NULL,
      'refType', 'pay_run',
      'refId', g.ref_id
    ) ORDER BY g.due_on, g.kind), '[]'::jsonb)
    INTO v_payroll_lines
    FROM grouped g;

    v_lines := v_lines || v_payroll_lines;
  END IF;

  RETURN jsonb_build_object(
    'lines', v_lines,
    'payrollIncluded', v_can_payroll,
    'payrollExcludedBanner', NOT v_has_payroll_perm,
    'vatIncluded', v_vat_included
  );
END $$;

ALTER FUNCTION app._cash_forecast_tax_payroll_lines(uuid, date, date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cash_forecast_tax_payroll_lines(uuid, date, date) FROM PUBLIC, app_user;
