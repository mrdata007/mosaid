-- Payroll C8 (3/4): ledger replay and posting/reversal/checks for advances and pay run payments.
--
-- Restated functions (from highest existing migration, changes noted at each function):
--   * app._ledger_from_pay_run     (0960_payroll_post.sql:233)          + pay / advance settlement events
--   * app._ledger_pending_events   (0960_payroll_post.sql:318)          + ledger_payroll_settlement_events
--   * app._ledger_event_post       (0960_payroll_post.sql:374)          unchanged routing via pay_run
--   * app.payroll_run_post_once    (0960_payroll_post.sql:427)          lift advances_unsupported; recover advances once
--   * app.payroll_run_reverse_once (0960_payroll_post.sql:578)          refuse if payments_exist; restore advances
--   * app._ledger_checks_payroll   (0971_ledger_ai_payroll_wall.sql:223) keep AI wall check; net_due minus wages paid;
--                                                                       + payroll_advances_open (3431)

-- ---------------------------------------------------------------------------------------------
-- 1. Ledger builder/poster for pay_run events (runs, reversals, payments, advances)
-- ---------------------------------------------------------------------------------------------
-- Restated from 0960_payroll_post.sql:233 (+ 'pay' and 'advance' settlement branches reading ledger_payroll_settlement_events).
CREATE OR REPLACE FUNCTION app._ledger_from_pay_run(p_run uuid, p_event text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  e public.ledger_pay_run_events;
  se public.ledger_payroll_settlement_events;
  v jsonb;
  v_lines jsonb;
  v_set public.ledger_settings;
  v_orig uuid;
  v_found boolean;
  v_pstatus text;
  v_ystatus text;
BEGIN
  IF p_event NOT IN ('post', 'reverse', 'pay', 'advance') THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;

  IF p_event IN ('pay', 'advance') THEN
    SELECT * INTO se FROM public.ledger_payroll_settlement_events x
     WHERE x.source_id = p_run AND x.source_event = p_event;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT ev.entry_id, true INTO v_orig, v_found FROM public.ledger_source_events ev
     WHERE ev.company_id = se.company_id AND ev.source_type = 'pay_run'
       AND ev.source_id = p_run AND ev.source_event = p_event;
    IF coalesce(v_found, false) THEN
      RETURN v_orig;
    END IF;
    SELECT jsonb_agg(
      CASE WHEN l.cash_register_id IS NOT NULL THEN
        jsonb_build_object(
          'account_id', (app._ledger_rule(se.company_id, l.key, 'cash_register', l.cash_register_id)).account_id,
          'debit', l.debit, 'credit', l.credit, 'cash_register_id', l.cash_register_id, 'label', se.label
        )
      ELSE
        jsonb_build_object(
          'account_id', (app._ledger_rule(se.company_id, l.key)).account_id,
          'debit', l.debit, 'credit', l.credit, 'label', se.label
        )
      END ORDER BY el.n)
      INTO v_lines
      FROM jsonb_array_elements(se.lines) WITH ORDINALITY AS el (elem, n),
           LATERAL jsonb_to_record(el.elem) AS l (key text, debit bigint, credit bigint, cash_register_id uuid);
    RETURN app._ledger_post(se.company_id, se.journal_code, se.event_date, se.event_date, 'auto',
                            'pay_run', p_run, p_event, se.label, v_lines, 'refuse');
  END IF;

  SELECT * INTO e FROM public.ledger_pay_run_events x WHERE x.run_id = p_run AND x.event = p_event;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF p_event = 'post' THEN
    v := app._ledger_lines_pay_run(p_run, 'post');
    RETURN app._ledger_post(e.company_id, v ->> 'journal', (v ->> 'date')::date, (v ->> 'doc_date')::date, v ->> 'origin',
                            'pay_run', p_run, 'post', v ->> 'label', v -> 'lines', v ->> 'late');
  END IF;
  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = e.company_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  -- The same source event again: the first answer stands.
  IF EXISTS (SELECT 1 FROM public.ledger_source_events ev WHERE ev.company_id = e.company_id AND ev.source_type = 'pay_run'
                AND ev.source_id = p_run AND ev.source_event = 'reverse') THEN
    RETURN (SELECT ev.entry_id FROM public.ledger_source_events ev WHERE ev.company_id = e.company_id AND ev.source_type = 'pay_run'
               AND ev.source_id = p_run AND ev.source_event = 'reverse');
  END IF;
  IF v_set.books_start IS NOT NULL AND e.event_date < v_set.books_start THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT p.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods p JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
   WHERE p.company_id = e.company_id AND e.event_date BETWEEN p.start_date AND p.end_date
     FOR SHARE OF p;
  IF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS DISTINCT FROM 'open' AND v_pstatus IS NOT NULL THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT ev.entry_id, true INTO v_orig, v_found FROM public.ledger_source_events ev
   WHERE ev.company_id = e.company_id AND ev.source_type = 'pay_run' AND ev.source_id = p_run AND ev.source_event = 'post';
  IF v_orig IS NOT NULL THEN
    RETURN app._ledger_reverse_entry(e.company_id, v_orig, 'pay_run', p_run, 'reverse', e.label, false);
  END IF;
  IF coalesce(v_found, false) THEN
    -- The post wrote no entry (zero lines): nothing to mirror.
    PERFORM app._ledger_skip(e.company_id, 'pay_run', p_run, 'reverse', 'zero');
    RETURN NULL;
  END IF;
  -- No post row at all (cannot happen in a replay, which posts the post first): post the stored mirror lines.
  v := app._ledger_lines_pay_run(p_run, 'reverse');
  RETURN app._ledger_post(e.company_id, v ->> 'journal', (v ->> 'date')::date, (v ->> 'doc_date')::date, v ->> 'origin',
                          'pay_run', p_run, 'reverse', v ->> 'label', v -> 'lines', v ->> 'late');
END $$;
ALTER FUNCTION app._ledger_from_pay_run(uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_from_pay_run(uuid, text) FROM PUBLIC, app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Replay: include pay_run payments and advances (restated from 0960_payroll_post.sql:318)
-- ---------------------------------------------------------------------------------------------
DO $replay$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '0329') THEN RETURN; END IF;
  EXECUTE $ddl$
CREATE OR REPLACE FUNCTION app._ledger_pending_events(p_company uuid)
  RETURNS TABLE (source_type text, source_id uuid, source_event text, event_date date, rnk integer, ord1 timestamptz, ord2 bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT x.source_type, x.source_id, x.source_event, x.event_date, x.rnk, x.ord1, x.ord2
      FROM (
        SELECT 'invoice'::text AS source_type, i.id AS source_id, 'post'::text AS source_event, i.invoice_date AS event_date,
               0 AS rnk, i.posted_at AS ord1, 0::bigint AS ord2
          FROM public.invoices i WHERE i.company_id = p_company AND i.status = 'posted'
        UNION ALL
        SELECT 'invoice_holdback', h.id, 'release', h.released_on, 0, h.created_at, 0
          FROM public.invoice_holdbacks h
         WHERE h.company_id = p_company AND h.kind = 'retenue_garantie' AND h.released_on IS NOT NULL
        UNION ALL
        SELECT 'supplier_invoice', s.id, 'confirm', s.invoice_date, 0, s.decided_at, 0
          FROM public.supplier_invoices s WHERE s.company_id = p_company AND s.status::text = 'confirmed'
        UNION ALL
        SELECT 'expense', e.id, 'confirm', e.expense_date, 0, e.decided_at, 0
          FROM public.expenses e WHERE e.company_id = p_company AND e.status::text IN ('confirmed', 'cancelled')
        UNION ALL
        SELECT 'expense', e.id, 'cancel', app._casablanca_day(e.cancelled_at), 1, e.cancelled_at, 0
          FROM public.expenses e WHERE e.company_id = p_company AND e.status::text = 'cancelled'
        UNION ALL
        SELECT 'payment', h.payment_id, 'status:' || h.seq::text, h.on_day, 0, h.changed_at, h.seq
          FROM public.payment_status_history h WHERE h.company_id = p_company
        UNION ALL
        SELECT 'cash_movement', m.id, 'move', m.occurred_on, 0, m.created_at, m.seq
          FROM public.cash_movements m WHERE m.company_id = p_company
        UNION ALL
        SELECT 'stock_movement', m.id, 'move', app._casablanca_day(m.occurred_at),
               CASE WHEN m.movement_type::text = 'reversal' THEN 1 ELSE 0 END, m.created_at, 0
          FROM public.stock_movements m WHERE m.company_id = p_company
        UNION ALL
        SELECT 'vat_withholding', w.id, 'record', w.withheld_on, 0, w.created_at, 0
          FROM public.ledger_vat_withholdings w WHERE w.company_id = p_company
        UNION ALL
        SELECT 'vat_withholding', w.id, 'cancel', w.cancelled_on, 1, w.cancelled_at, 0
          FROM public.ledger_vat_withholdings w WHERE w.company_id = p_company AND w.cancelled_at IS NOT NULL
        UNION ALL
        SELECT 'fiscal_allocation', a.id, z.event, z.day, z.rank, z.ts, 0
          FROM public.payment_allocations a JOIN public.payments p ON (p.company_id,p.id)=(a.company_id,a.payment_id)
          CROSS JOIN LATERAL (VALUES ('record',(a.fiscal_evidence->>'applied_on')::date,0,a.created_at),('release',a.released_on,1,a.released_at)) z(event,day,rank,ts)
         WHERE a.company_id=p_company AND a.direction='out' AND z.day IS NOT NULL
           AND ((a.fiscal_evidence->>'ras')::bigint>0 OR (a.fiscal_evidence->>'lost')::bigint>0)
        UNION ALL
        -- C6 (0960): a posted pay run and its reversal (aggregated lines kept in ledger_pay_run_events).
        SELECT 'pay_run', pr.run_id, pr.event, pr.event_date, CASE pr.event WHEN 'post' THEN 0 ELSE 1 END, pr.created_at, 0
          FROM public.ledger_pay_run_events pr WHERE pr.company_id = p_company
        UNION ALL
        -- C8 (1002): pay run payments and mid-month salary advances (lines kept in ledger_payroll_settlement_events).
        SELECT 'pay_run', pe.source_id, pe.source_event, pe.event_date, 2, pe.created_at, 0
          FROM public.ledger_payroll_settlement_events pe WHERE pe.company_id = p_company
      ) x
     WHERE NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                        WHERE ev.company_id = p_company AND ev.source_type = x.source_type AND ev.source_id = x.source_id
                          AND ev.source_event = x.source_event)
  $$
  $ddl$;
  EXECUTE $ddl$
CREATE OR REPLACE FUNCTION app._ledger_event_post(p_type text, p_id uuid, p_event text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_type='fiscal_allocation' THEN
      PERFORM app._cgi_post_allocation(p_id,p_event);
    ELSIF p_type = 'invoice' THEN
      PERFORM app._ledger_from_invoice(p_id);
    ELSIF p_type = 'invoice_holdback' THEN
      PERFORM app._ledger_from_holdback_release(p_id);
    ELSIF p_type = 'supplier_invoice' THEN
      PERFORM app._ledger_from_supplier_invoice(p_id);
    ELSIF p_type = 'expense' THEN
      PERFORM app._ledger_from_expense(p_id, p_event);
    ELSIF p_type = 'payment' THEN
      PERFORM app._ledger_from_payment_status(substr(p_event, 8)::bigint);
    ELSIF p_type = 'cash_movement' THEN
      PERFORM app._ledger_from_cash_movement(p_id);
    ELSIF p_type = 'stock_movement' THEN
      PERFORM app._ledger_from_stock_movement(p_id);
    ELSIF p_type = 'vat_withholding' THEN
      PERFORM app._ledger_from_vat_withholding(p_id, p_event);
    ELSIF p_type = 'pay_run' THEN
      PERFORM app._ledger_from_pay_run(p_id, p_event);
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END
  $$
  $ddl$;
  EXECUTE 'ALTER FUNCTION app._ledger_pending_events(uuid) OWNER TO app_owner';
  EXECUTE 'ALTER FUNCTION app._ledger_event_post(text, uuid, text) OWNER TO app_owner';
  EXECUTE 'REVOKE EXECUTE ON FUNCTION app._ledger_pending_events(uuid) FROM PUBLIC';
  EXECUTE 'REVOKE EXECUTE ON FUNCTION app._ledger_event_post(text, uuid, text) FROM PUBLIC';
END
$replay$;

-- ---------------------------------------------------------------------------------------------
-- 3. Post a pay run (restated from 0960_payroll_post.sql:427): support advance recovery once
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.payroll_run_post_once(p_event uuid, p_run uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'pay_run_post';
  h text;
  v uuid;
  r public.pay_runs%ROWTYPE;
  v_set public.ledger_settings;
  v_date date;
  v_run_no integer;
  v_no integer;
  v_slip uuid;
  v_lines jsonb;
  v_bad text;
  v_entry uuid;
  v_label text;
  v_pstatus text;
  v_ystatus text;
  pe record;
  adv record;
  v_sa public.salary_advances%ROWTYPE;
  t jsonb;
BEGIN
  PERFORM app._payroll_guard('payroll.post');
  IF NOT app._ledger_pay_run_wired() THEN
    RAISE EXCEPTION 'invalid_event' USING DETAIL = 'ledger_upgrade_pending';
  END IF;
  IF p_run IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_run)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;

  -- 1. The month's run lock.
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF r.status IN ('valide', 'annule') THEN
    RAISE EXCEPTION 'already_decided';
  ELSIF r.status <> 'verifie' THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;

  -- 2. Under the lock: freshness, non-blocking warnings, non-empty, valid advances under lock, valid rubrics.
  IF NOT app._payroll_run_fresh(p_run) THEN
    RAISE EXCEPTION 'stale';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(app._payroll_run_warnings(p_run, true)) w WHERE (w ->> 'blocking')::boolean) THEN
    RAISE EXCEPTION 'run_blocked';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.pay_run_employees pe2
                  WHERE pe2.company_id = c AND pe2.run_id = p_run AND pe2.excluded_reason IS NULL) THEN
    RAISE EXCEPTION 'run_empty';
  END IF;

  -- C8: every advance reference taken back must match an active salary_advance of that employee with sufficient
  -- remaining balance (locked FOR UPDATE in id order BEFORE document numbering so a refusal uses zero counters).
  FOR adv IN
    SELECT pe2.employee_id, a ->> 'ref' AS ref
      FROM public.pay_run_employees pe2
      CROSS JOIN LATERAL jsonb_array_elements(coalesce(pe2.inputs -> 'advances', '[]'::jsonb)) a
     WHERE pe2.company_id = c AND pe2.run_id = p_run AND pe2.excluded_reason IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.salary_advances x
          WHERE x.company_id = c AND x.employee_id = pe2.employee_id
            AND (x.display_number = a ->> 'ref' OR x.id::text = a ->> 'ref')
       )
     LIMIT 1
  LOOP
    RAISE EXCEPTION 'not_found' USING DETAIL = adv.ref;
  END LOOP;

  FOR adv IN
    SELECT sa_id, sum(amt)::bigint AS req_centimes
      FROM (
        SELECT adv_row.id AS sa_id, (a ->> 'amount_centimes')::bigint AS amt
          FROM public.pay_run_employees pe2
          CROSS JOIN LATERAL jsonb_array_elements(coalesce(pe2.inputs -> 'advances', '[]'::jsonb)) a
          JOIN public.salary_advances adv_row
            ON adv_row.company_id = c AND adv_row.employee_id = pe2.employee_id
           AND (adv_row.display_number = a ->> 'ref' OR adv_row.id::text = a ->> 'ref')
         WHERE pe2.company_id = c AND pe2.run_id = p_run AND pe2.excluded_reason IS NULL
      ) q
     GROUP BY sa_id
     ORDER BY sa_id
  LOOP
    SELECT * INTO v_sa FROM public.salary_advances x WHERE x.company_id = c AND x.id = adv.sa_id FOR UPDATE;
    IF v_sa.status <> 'active' OR (v_sa.amount_centimes - v_sa.recovered_centimes) < adv.req_centimes THEN
      RAISE EXCEPTION 'advance_exceeded' USING DETAIL = v_sa.display_number;
    END IF;
  END LOOP;

  -- Every line of the preview names a rubric of the company (labels and ledger key come from it).
  SELECT l ->> 'rubric' INTO v_bad
    FROM public.pay_run_employees pe2
    CROSS JOIN LATERAL jsonb_array_elements(pe2.result -> 'lines') l
   WHERE pe2.company_id = c AND pe2.run_id = p_run AND pe2.excluded_reason IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.pay_rubrics rb WHERE rb.company_id = c AND rb.code = l ->> 'rubric')
   LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'rule_missing' USING DETAIL = v_bad;
  END IF;

  -- The entry date; a month before the books start is closed to postings (live or paused).
  v_date := (make_date(r.year, r.month, 1) + interval '1 month' - interval '1 day')::date;
  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = c FOR SHARE;
  IF v_set.books_start IS NOT NULL AND v_date < v_set.books_start THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT p.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods p JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
   WHERE p.company_id = c AND v_date BETWEEN p.start_date AND p.end_date;
  IF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS NOT NULL AND v_pstatus <> 'open' THEN
    RAISE EXCEPTION 'period_locked';
  END IF;

  -- 3-4. Numbers, payslips from the stored preview, and one-time advance recovery rows.
  v_run_no := app.next_document_number(c, 'pay_run', r.year);
  FOR pe IN SELECT y.employee_id, y.inputs, y.source, y.result, y.params_snapshot
              FROM public.pay_run_employees y
              JOIN public.employees e ON e.company_id = y.company_id AND e.id = y.employee_id
             WHERE y.company_id = c AND y.run_id = p_run AND y.excluded_reason IS NULL
             ORDER BY lower(e.display_name), y.employee_id LOOP
    t := pe.result -> 'totals';
    v_no := app.next_document_number(c, 'payslip', r.year);
    INSERT INTO public.payslips (company_id, run_id, employee_id, year, month, number, display_number, pay_basis, pay_method,
                                 dependents, days_declared, totals, gross_centimes, cnss_base_centimes, net_taxable_centimes,
                                 ir_centimes, net_centimes, net_to_pay_centimes, employer_total_centimes, ir_annual_base_centimes,
                                 ir_annual_before_family_centimes, ir_annual_centimes, choices, params_snapshot)
    VALUES (c, p_run, pe.employee_id, r.year, r.month, v_no,
            'BP-' || r.year::text || '-' || lpad(v_no::text, greatest(4, length(v_no::text)), '0'),
            pe.inputs ->> 'pay_basis', pe.source -> 'profile' -> 'facts' ->> 'pay_method',
            coalesce((pe.inputs ->> 'dependents')::int, 0), (t ->> 'days_declared')::numeric::int, t,
            (t ->> 'gross_centimes')::bigint, (t ->> 'cnss_base_centimes')::bigint, (t ->> 'net_taxable_centimes')::bigint,
            (t ->> 'ir_centimes')::bigint, (t ->> 'net_centimes')::bigint, (t ->> 'net_to_pay_centimes')::bigint,
            (t ->> 'employer_total_centimes')::bigint, (t ->> 'ir_annual_base_centimes')::numeric,
            (t ->> 'ir_annual_before_family_centimes')::numeric, (t ->> 'ir_annual_centimes')::numeric,
            coalesce(pe.params_snapshot -> 'choices', '{}'::jsonb), pe.params_snapshot)
    RETURNING id INTO v_slip;
    INSERT INTO public.payslip_lines (company_id, payslip_id, position, rubric_code, kind, label_fr, label_ar, ledger_key, quantity,
                                      unit, base_centimes, rate_bp, gain_centimes, deduction_centimes, employer_centimes, ref)
    SELECT c, v_slip, (l ->> 'position')::smallint, l ->> 'rubric', l ->> 'kind', rb.label_fr, rb.label_ar, rb.ledger_key,
           (l ->> 'quantity')::numeric, l ->> 'unit', (l ->> 'base_centimes')::bigint, (l ->> 'rate_bp')::numeric,
           (l ->> 'gain_centimes')::bigint, (l ->> 'deduction_centimes')::bigint, (l ->> 'employer_centimes')::bigint, l ->> 'ref'
      FROM jsonb_array_elements(pe.result -> 'lines') l
      JOIN public.pay_rubrics rb ON rb.company_id = c AND rb.code = l ->> 'rubric';

    IF jsonb_array_length(coalesce(pe.inputs -> 'advances', '[]'::jsonb)) > 0 THEN
      INSERT INTO public.salary_advance_recoveries (
        company_id, advance_id, run_id, payslip_id, employee_id, amount_centimes
      )
      SELECT c, x.id, p_run, v_slip, pe.employee_id, sum((a ->> 'amount_centimes')::bigint)::bigint
        FROM jsonb_array_elements(pe.inputs -> 'advances') a
        JOIN public.salary_advances x
          ON x.company_id = c AND x.employee_id = pe.employee_id
         AND (x.display_number = a ->> 'ref' OR x.id::text = a ->> 'ref')
       GROUP BY x.id;

      UPDATE public.salary_advances x
         SET recovered_centimes = x.recovered_centimes + rec.amt,
             status = CASE WHEN x.recovered_centimes + rec.amt >= x.amount_centimes THEN 'recovered' ELSE 'active' END,
             updated_at = now()
        FROM (
          SELECT sr.advance_id, sr.amount_centimes AS amt
            FROM public.salary_advance_recoveries sr
           WHERE sr.company_id = c AND sr.payslip_id = v_slip AND sr.reversed_at IS NULL
        ) rec
       WHERE x.company_id = c AND x.id = rec.advance_id;
    END IF;
  END LOOP;

  -- 5. The aggregated entry: kept on the ledger side, written now when the ledger is live (else at the replay).
  v_lines := app._payroll_run_ledger_lines(p_run);
  v_label := 'Paie ' || lpad(r.month::text, 2, '0') || '/' || r.year::text || ' PAIE-' || r.year::text || '-'
             || lpad(v_run_no::text, greatest(4, length(v_run_no::text)), '0');
  INSERT INTO public.ledger_pay_run_events (company_id, run_id, event, event_date, label, lines, total_centimes)
  VALUES (c, p_run, 'post', v_date, v_label, v_lines,
          (SELECT coalesce(sum((x ->> 'debit')::bigint), 0) FROM jsonb_array_elements(v_lines) x));
  IF coalesce(v_set.live, false) THEN
    v_entry := app._ledger_from_pay_run(p_run, 'post');
  END IF;

  UPDATE public.pay_runs x
     SET status = 'valide', number = 'PAIE-' || r.year::text || '-' || lpad(v_run_no::text, greatest(4, length(v_run_no::text)), '0'),
         posted_by = app.current_user_id(), posted_at = now(), ledger_entry_id = v_entry, updated_at = now()
   WHERE x.company_id = c AND x.id = p_run;
  RETURN app._event_end(p_event, k, h, p_run);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Reverse a posted run (restated from 0960_payroll_post.sql:578): refuse payments, restore advances
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.payroll_run_reverse_once(p_event uuid, p_run uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'pay_run_reverse';
  h text;
  v uuid;
  r public.pay_runs%ROWTYPE;
  v_reason text := btrim(p_reason);
  v_set public.ledger_settings;
  v_post public.ledger_pay_run_events;
  v_pstatus text;
  v_ystatus text;
  v_before boolean;
BEGIN
  PERFORM app._payroll_guard('payroll.post');
  IF NOT app.is_owner() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  IF NOT app._ledger_pay_run_wired() THEN
    RAISE EXCEPTION 'invalid_event' USING DETAIL = 'ledger_upgrade_pending';
  END IF;
  IF p_run IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF v_reason IS NULL OR v_reason = '' THEN
    RAISE EXCEPTION 'reason_required';
  END IF;
  IF char_length(v_reason) > 300 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_run, v_reason)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF r.status = 'annule' THEN
    RAISE EXCEPTION 'already_decided';
  ELSIF r.status <> 'valide' THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pay_run_payments p WHERE p.company_id = c AND p.run_id = p_run) THEN
    RAISE EXCEPTION 'payments_exist';
  END IF;
  SELECT * INTO v_post FROM public.ledger_pay_run_events x WHERE x.company_id = c AND x.run_id = p_run AND x.event = 'post';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;

  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = c FOR SHARE;
  v_before := v_set.books_start IS NOT NULL AND v_post.event_date < v_set.books_start
              AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                               WHERE ev.company_id = c AND ev.source_type = 'pay_run' AND ev.source_id = p_run
                                 AND ev.source_event = 'post' AND ev.entry_id IS NOT NULL);
  IF v_set.books_start IS NOT NULL AND v_post.event_date < v_set.books_start AND NOT v_before THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT p.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods p JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
   WHERE p.company_id = c AND v_post.event_date BETWEEN p.start_date AND p.end_date;
  IF v_before THEN
    NULL;
  ELSIF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS NOT NULL AND v_pstatus <> 'open' THEN
    RAISE EXCEPTION 'period_locked';
  END IF;

  -- Restore recovered advances under lock (order: pay_runs -> salary_advances -> ledger).
  PERFORM 1 FROM public.salary_advances sa
   WHERE sa.company_id = c
     AND sa.id IN (SELECT sr.advance_id FROM public.salary_advance_recoveries sr
                    WHERE sr.company_id = c AND sr.run_id = p_run AND sr.reversed_at IS NULL)
   ORDER BY sa.id FOR UPDATE;
  UPDATE public.salary_advances sa
     SET recovered_centimes = sa.recovered_centimes - rec.amt,
         status = CASE WHEN sa.recovered_centimes - rec.amt >= sa.amount_centimes THEN 'recovered' ELSE 'active' END,
         updated_at = now()
    FROM (
      SELECT sr.advance_id, sum(sr.amount_centimes)::bigint AS amt
        FROM public.salary_advance_recoveries sr
       WHERE sr.company_id = c AND sr.run_id = p_run AND sr.reversed_at IS NULL
       GROUP BY sr.advance_id
    ) rec
   WHERE sa.company_id = c AND sa.id = rec.advance_id;
  UPDATE public.salary_advance_recoveries sr
     SET reversed_at = now()
   WHERE sr.company_id = c AND sr.run_id = p_run AND sr.reversed_at IS NULL;

  UPDATE public.payslips p SET status = 'annule', cancelled_at = now()
   WHERE p.company_id = c AND p.run_id = p_run AND p.status = 'valide';
  INSERT INTO public.ledger_pay_run_events (company_id, run_id, event, event_date, label, lines, total_centimes)
  VALUES (c, p_run, 'reverse', v_post.event_date, left('Annulation ' || v_post.label, 200),
          (SELECT jsonb_agg(jsonb_build_object('key', x ->> 'key', 'debit', (x ->> 'credit')::bigint, 'credit', (x ->> 'debit')::bigint) ORDER BY n)
             FROM jsonb_array_elements(v_post.lines) WITH ORDINALITY AS l (x, n)),
          v_post.total_centimes);
  IF v_before THEN
    PERFORM app._ledger_skip(c, 'pay_run', p_run, 'reverse', 'before_start');
  ELSIF coalesce(v_set.live, false) THEN
    PERFORM app._ledger_from_pay_run(p_run, 'reverse');
  END IF;
  UPDATE public.pay_runs x
     SET status = 'annule', reversed_by = app.current_user_id(), reversed_at = now(), reverse_reason = v_reason, updated_at = now()
   WHERE x.company_id = c AND x.id = p_run;
  RETURN app._event_end(p_event, k, h, p_run);
END $$;

ALTER FUNCTION app.payroll_run_post_once(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.payroll_run_reverse_once(uuid, uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_run_post_once(uuid, uuid), app.payroll_run_reverse_once(uuid, uuid, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_run_post_once(uuid, uuid), app.payroll_run_reverse_once(uuid, uuid, text) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 5. Ledger checks (restated from 0971_ledger_ai_payroll_wall.sql:223): keep AI wall check
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app._ledger_checks_payroll(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_zero    uuid[] := app._ledger_zeroing_ids(app.current_company_id(), p_as_of);
    v_set     public.ledger_settings;
    v_start   date;
    v_exp     bigint;
    v_paid    bigint;
    v_act     bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    IF app._payroll_ai_channel() THEN
      RETURN;
    END IF;
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live OR (
       NOT EXISTS (SELECT 1 FROM public.ledger_pay_run_events e WHERE e.company_id = v_company)
       AND NOT EXISTS (SELECT 1 FROM public.ledger_payroll_settlement_events se WHERE se.company_id = v_company)
    ) THEN
      RETURN;
    END IF;
    v_start := coalesce(v_set.books_start, date '0001-01-01');

    IF EXISTS (SELECT 1 FROM public.ledger_pay_run_events e WHERE e.company_id = v_company)
       OR EXISTS (SELECT 1 FROM public.ledger_payroll_settlement_events se WHERE se.company_id = v_company AND se.kind = 'wages') THEN
      SELECT coalesce(sum(coalesce((x ->> 'credit')::bigint, 0) - coalesce((x ->> 'debit')::bigint, 0)), 0) INTO v_exp
        FROM public.ledger_pay_run_events e
        CROSS JOIN LATERAL jsonb_array_elements(e.lines) x
       WHERE e.company_id = v_company AND x ->> 'key' = 'payroll_net'
         AND e.event_date >= v_start AND (p_as_of IS NULL OR e.event_date <= p_as_of);
      SELECT coalesce(sum(coalesce((x ->> 'debit')::bigint, 0) - coalesce((x ->> 'credit')::bigint, 0)), 0) INTO v_paid
        FROM public.ledger_payroll_settlement_events se
        CROSS JOIN LATERAL jsonb_array_elements(se.lines) x
       WHERE se.company_id = v_company AND x ->> 'key' = 'payroll_net'
         AND se.event_date >= v_start AND (p_as_of IS NULL OR se.event_date <= p_as_of);
      v_exp := v_exp - v_paid;
      SELECT coalesce(sum(l.credit_centimes - l.debit_centimes), 0) INTO v_act
        FROM public.ledger_lines l
       WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)))
         AND l.account_id IN (SELECT r.account_id FROM public.ledger_account_rules r WHERE r.company_id = v_company AND r.key = 'payroll_net');
      RETURN QUERY SELECT 'payroll_net_due'::text, 'Rémunérations dues : solde = paie validée non payée'::text, v_exp, v_act, v_act - v_exp, false;
    END IF;

    IF EXISTS (SELECT 1 FROM public.ledger_payroll_settlement_events se WHERE se.company_id = v_company AND se.kind = 'advance')
       OR EXISTS (SELECT 1 FROM public.ledger_pay_run_events e CROSS JOIN LATERAL jsonb_array_elements(e.lines) x
                   WHERE e.company_id = v_company AND x ->> 'key' = 'payroll_advances') THEN
      SELECT coalesce(sum(coalesce((x ->> 'debit')::bigint, 0) - coalesce((x ->> 'credit')::bigint, 0)), 0) INTO v_exp
        FROM public.ledger_payroll_settlement_events se
        CROSS JOIN LATERAL jsonb_array_elements(se.lines) x
       WHERE se.company_id = v_company AND x ->> 'key' = 'payroll_advances'
         AND se.event_date >= v_start AND (p_as_of IS NULL OR se.event_date <= p_as_of);
      SELECT coalesce(sum(coalesce((x ->> 'credit')::bigint, 0) - coalesce((x ->> 'debit')::bigint, 0)), 0) INTO v_paid
        FROM public.ledger_pay_run_events e
        CROSS JOIN LATERAL jsonb_array_elements(e.lines) x
       WHERE e.company_id = v_company AND x ->> 'key' = 'payroll_advances'
         AND e.event_date >= v_start AND (p_as_of IS NULL OR e.event_date <= p_as_of);
      v_exp := v_exp - v_paid;
      SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
        FROM public.ledger_lines l
       WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)))
         AND l.account_id IN (SELECT r.account_id FROM public.ledger_account_rules r WHERE r.company_id = v_company AND r.key = 'payroll_advances');
      RETURN QUERY SELECT 'payroll_advances_open'::text, 'Avances au personnel : solde = avances non récupérées'::text, v_exp, v_act, v_act - v_exp, false;
    END IF;
  END
  $$;
ALTER FUNCTION app._ledger_checks_payroll(date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ledger_checks_payroll(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._ledger_checks_payroll(date) TO app_user;
