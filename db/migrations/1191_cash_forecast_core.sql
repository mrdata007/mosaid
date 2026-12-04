-- W5-2b: Core cash forecast engine (spec 2026-12-03-w5-architecture.md §2.1, §2.4-2.5).
-- Zero ledger postings. Read-only. Every amount comes from existing canonical functions:
--   * Starting balance: app.cash_position_detail() (0565), bank_as_of + stale (> 7 days or missing).
--   * Customer invoices due: app.document_open('in', NULL, p_as_of) (0074), skip state = 'in_payment';
--     already-late invoices (due_date < p_as_of) go to 'uncertain' bucket and are excluded from running balances.
--   * Cheques / LCN received not cashed: app.instruments_due(v_until) (0033) direction = 'in' -> expected on due_date.
--   * Supplier bills due: app.document_open('out', NULL, p_as_of) (0074), skip 'in_payment', minus active
--     prepared/printed issued_instruments reservations (app._instrument_reservations, 0991) -> committed.
--   * Cheques / LCN given: public.payments (direction = 'out', status IN ('recorded','deposited')) +
--     public.issued_instruments in prepared/printed (and uncashed non-supplier given with payment_id IS NULL
--     and outcome IS NULL) -> committed; prudent counts cheques TODAY (payable on sight, Code de commerce art. 267),
--     agreed uses the agreed date; LCN always uses due_date.
--   * Payroll-category papers (#300, 1186): never as cheque lines. Net / CNSS / IR are counted by the pay-run
--     lines (1192); CIMR / advances, and salary / CNSS / IR papers beyond those lines (all of them when Paie is
--     off or no run is validated) -> one anonymous 'payroll_other' line per date, for payroll.view only (lines
--     AND balances); without payroll.view they are in neither, like wages (no inference by subtraction).
--   * Recurring items: public.cash_recurring_items (1190) with day_of_month clamped to month's last day -> committed.
--   * Tax / payroll hook: app._cash_forecast_tax_payroll_lines() stub here, implemented in 1192 (W5-2c).
--   * Required permissions: payments.view + cash.view + supplier_payments.view (prevents partial-rights false green/red).
--   * DATABASE AI WALL: raises forbidden_role when app._payroll_ai_channel() is true, even for owner.

-- ---------------------------------------------------------------------------------------------
-- 1. Recurring item occurrences inside [p_from, p_to], clamping day_of_month (e.g. 31 -> 28/29 Feb)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app._cash_recurring_occurrences(p_company uuid, p_from date, p_to date)
  RETURNS TABLE (
    item_id uuid,
    label text,
    direction text,
    category text,
    amount_centimes bigint,
    occur_on date
  )
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
DECLARE
  r record;
  v_win_start date;
  v_win_end date;
  v_month date;
  v_last_month date;
  v_months_diff integer;
  v_last_day integer;
  v_day date;
BEGIN
  IF p_company IS NULL OR p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
    RETURN;
  END IF;
  FOR r IN
    SELECT i.id, i.label, i.direction, i.category, i.amount_centimes, i.frequency, i.day_of_month, i.start_on, i.end_on
      FROM public.cash_recurring_items i
     WHERE i.company_id = p_company
       AND i.active
       AND i.start_on <= p_to
       AND (i.end_on IS NULL OR i.end_on >= p_from)
     ORDER BY i.id
  LOOP
    v_win_start := greatest(p_from, r.start_on);
    v_win_end := least(p_to, coalesce(r.end_on, p_to));
    v_month := date_trunc('month', v_win_start)::date;
    v_last_month := date_trunc('month', v_win_end)::date;
    WHILE v_month <= v_last_month LOOP
      v_months_diff := (extract(year FROM v_month)::integer * 12 + extract(month FROM v_month)::integer)
                     - (extract(year FROM r.start_on)::integer * 12 + extract(month FROM r.start_on)::integer);
      IF v_months_diff >= 0 AND (
           r.frequency = 'monthly'
           OR (r.frequency = 'quarterly' AND (v_months_diff % 3) = 0)
           OR (r.frequency = 'yearly' AND (v_months_diff % 12) = 0)
         ) THEN
        v_last_day := extract(day FROM ((v_month + interval '1 month')::date - 1))::integer;
        v_day := make_date(
          extract(year FROM v_month)::integer,
          extract(month FROM v_month)::integer,
          least(r.day_of_month::integer, v_last_day)
        );
        IF v_day BETWEEN v_win_start AND v_win_end THEN
          item_id := r.id;
          label := r.label;
          direction := r.direction;
          category := r.category;
          amount_centimes := r.amount_centimes;
          occur_on := v_day;
          RETURN NEXT;
        END IF;
      END IF;
      v_month := (v_month + interval '1 month')::date;
    END LOOP;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Tax / payroll extension hook (stub in W5-2b; filled in 1192 W5-2c)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app._cash_forecast_tax_payroll_lines(p_company uuid, p_today date, p_until date) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  IF app._payroll_ai_channel() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  RETURN jsonb_build_object(
    'lines', '[]'::jsonb,
    'payrollIncluded', false,
    'payrollExcludedBanner', NOT app.has_permission('payroll.view'),
    'vatIncluded', false
  );
END $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Forecast computation (internal p_as_of entry + public app.cash_forecast(p_days))
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app._cash_forecast_at(p_days integer, p_as_of date) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  v_today date := p_as_of;
  v_until date;
  v_cash bigint := 0;
  v_bank bigint := NULL;
  v_bank_as_of date := NULL;
  v_start_total bigint := 0;
  v_stale boolean := true;
  v_extra jsonb;
  v_extra_lines jsonb;
  v_payroll_shown boolean := false;
  v_cov_net bigint := 0;
  v_cov_cnss bigint := 0;
  v_cov_ir bigint := 0;
  v_lines jsonb;
  v_days jsonb;
  v_low_prudent_date date;
  v_low_prudent_bal bigint;
  v_low_agreed_date date;
  v_low_agreed_bal bigint;
  v_committed_out bigint := 0;
  v_cheques_out_count integer := 0;
  v_cheques_out_centimes bigint := 0;
  v_uncertain_count integer := 0;
  v_uncertain_centimes bigint := 0;
  v_answer text;
BEGIN
  -- DATABASE AI WALL: unconditional refusal on AI or connector channels (even for owner).
  IF app._payroll_ai_channel() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  -- Require full cash-flow visibility (inflows, starting cash/bank, and supplier outflows) so partial rights
  -- can never produce a misleading green or red forecast.
  PERFORM app.require_permission('payments.view');
  PERFORM app.require_permission('cash.view');
  PERFORM app.require_permission('supplier_payments.view');
  IF NOT app.cash_forecast_enabled() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  IF p_days IS NULL OR p_days < 1 OR p_days > 120 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_as_of IS NULL THEN
    RAISE EXCEPTION 'invalid_date';
  END IF;

  v_until := v_today + p_days;

  SELECT p.cash_centimes, p.bank_centimes, p.bank_as_of
    INTO v_cash, v_bank, v_bank_as_of
    FROM app.cash_position_detail() p;
  v_cash := coalesce(v_cash, 0);
  v_start_total := v_cash + coalesce(v_bank, 0);
  v_stale := (v_bank_as_of IS NULL) OR ((v_today - v_bank_as_of) > 7);

  v_extra := app._cash_forecast_tax_payroll_lines(c, v_today, v_until);
  v_extra_lines := coalesce(v_extra -> 'lines', '[]'::jsonb);
  -- Who may see payroll cheques (line 5b): payroll.view (owner included) and never the AI channel, whether
  -- or not the Paie module is on (#300 lets a payroll user write salary cheques without Paie).
  v_payroll_shown := app.has_permission('payroll.view') AND NOT app._payroll_ai_channel();
  -- What the pay-run lines (1192, only with payroll on + payroll.view) already count, per kind.
  SELECT
    coalesce(sum((e ->> 'amountCentimes')::bigint) FILTER (WHERE e ->> 'kind' = 'payroll_net'), 0),
    coalesce(sum((e ->> 'amountCentimes')::bigint) FILTER (WHERE e ->> 'kind' = 'payroll_cnss'), 0),
    coalesce(sum((e ->> 'amountCentimes')::bigint) FILTER (WHERE e ->> 'kind' = 'payroll_ir'), 0)
    INTO v_cov_net, v_cov_cnss, v_cov_ir
    FROM jsonb_array_elements(v_extra_lines) e;

  WITH raw_lines AS (
    -- 1. Customer invoices due inside window (expected) and already late (uncertain)
    SELECT
      o.due_date AS line_date,
      CASE WHEN o.due_date < v_today THEN NULL::date ELSE o.due_date END AS prudent_date,
      CASE WHEN o.due_date < v_today THEN NULL::date ELSE o.due_date END AS agreed_date,
      CASE WHEN o.due_date < v_today THEN 'customer_invoice_late' ELSE 'customer_invoice' END AS kind,
      'in'::text AS direction,
      CASE WHEN o.due_date < v_today THEN 'uncertain' ELSE 'expected' END AS certainty,
      false AS estimate,
      o.open_centimes AS amount_centimes,
      coalesce(cu.name, '') AS label,
      CASE WHEN inv.number IS NOT NULL THEN concat_ws('-', 'FA', inv.year::text, lpad(inv.number::text, 4, '0')) ELSE NULL END AS doc_ref,
      NULL::text AS category,
      'invoice'::text AS ref_type,
      o.document_id AS ref_id
    FROM app.document_open('in', NULL, v_today) o
    JOIN public.invoices inv ON inv.company_id = c AND inv.id = o.document_id
    LEFT JOIN public.customers cu ON cu.company_id = c AND cu.id = o.partner_id
    WHERE o.open_centimes > 0
      AND o.state <> 'in_payment'
      AND o.due_date <= v_until

    UNION ALL

    -- 2. Cheques / LCN received, not cashed (expected on due_date)
    SELECT
      d.due_date AS line_date,
      greatest(d.due_date, v_today) AS prudent_date,
      greatest(d.due_date, v_today) AS agreed_date,
      CASE WHEN d.method = 'cheque' THEN 'cheque_in' ELSE 'lcn_in' END AS kind,
      'in'::text AS direction,
      'expected'::text AS certainty,
      false AS estimate,
      d.amount_centimes,
      coalesce(cu.name, '') AS label,
      p.instrument_number AS doc_ref,
      NULL::text AS category,
      'payment_in'::text AS ref_type,
      d.payment_id AS ref_id
    FROM app.instruments_due(v_until) d
    JOIN public.payments p ON p.company_id = c AND p.id = d.payment_id
    LEFT JOIN public.customers cu ON cu.company_id = c AND cu.id = p.customer_id
    WHERE d.direction = 'in'

    UNION ALL

    -- 3. Supplier bills due (committed), minus prepared/printed issued_instruments reservations (no double count)
    SELECT
      o.due_date AS line_date,
      greatest(o.due_date, v_today) AS prudent_date,
      greatest(o.due_date, v_today) AS agreed_date,
      'supplier_bill'::text AS kind,
      'out'::text AS direction,
      'committed'::text AS certainty,
      false AS estimate,
      greatest(o.open_centimes - coalesce(res.reserved, 0), 0)::bigint AS amount_centimes,
      coalesce(su.name, '') AS label,
      coalesce(si.supplier_ref, CASE WHEN si.number IS NOT NULL THEN concat_ws('-', 'FF', si.year::text, lpad(si.number::text, 4, '0')) ELSE NULL END) AS doc_ref,
      NULL::text AS category,
      'supplier_invoice'::text AS ref_type,
      o.document_id AS ref_id
    FROM app.document_open('out', NULL, v_today) o
    JOIN public.supplier_invoices si ON si.company_id = c AND si.id = o.document_id
    LEFT JOIN public.suppliers su ON su.company_id = c AND su.id = o.partner_id
    LEFT JOIN LATERAL (
      SELECT coalesce(sum(r.gross_centimes), 0)::bigint AS reserved
        FROM app._instrument_reservations(o.document_id) r
    ) res ON true
    WHERE o.open_centimes > 0
      AND o.state <> 'in_payment'
      AND o.due_date <= v_until
      AND greatest(o.open_centimes - coalesce(res.reserved, 0), 0) > 0

    UNION ALL

    -- 4. Cheques / LCN given via public.payments (recorded/deposited; cheques prudent = TODAY, agreed = due_date if <= v_until)
    SELECT
      coalesce(p.due_date, p.paid_on) AS line_date,
      CASE WHEN p.method = 'cheque' THEN v_today ELSE greatest(coalesce(p.due_date, p.paid_on), v_today) END AS prudent_date,
      CASE WHEN coalesce(p.due_date, p.paid_on) <= v_until THEN greatest(coalesce(p.due_date, p.paid_on), v_today) ELSE NULL::date END AS agreed_date,
      CASE WHEN p.method = 'cheque' THEN 'cheque_out' ELSE 'lcn_out' END AS kind,
      'out'::text AS direction,
      'committed'::text AS certainty,
      false AS estimate,
      p.amount_centimes,
      coalesce(su.name, '') AS label,
      p.instrument_number AS doc_ref,
      NULL::text AS category,
      'payment_out'::text AS ref_type,
      p.id AS ref_id
    FROM public.payments p
    LEFT JOIN public.suppliers su ON su.company_id = c AND su.id = p.supplier_id
    WHERE p.company_id = c
      AND p.direction = 'out'
      AND p.method IN ('cheque', 'lcn')
      AND p.status IN ('recorded', 'deposited')
      AND (p.method = 'cheque' OR coalesce(p.due_date, p.paid_on) <= v_until)

    UNION ALL

    -- 5. Issued instruments in prepared / printed (or non-supplier given with no payment row and no outcome yet)
    --    A supplier 'given' instrument has payment_id IS NOT NULL and is already counted once in (4).
    SELECT
      coalesce(i.due_date, i.issue_date) AS line_date,
      CASE WHEN i.kind = 'cheque' THEN v_today ELSE greatest(coalesce(i.due_date, i.issue_date), v_today) END AS prudent_date,
      CASE WHEN coalesce(i.due_date, i.issue_date) <= v_until THEN greatest(coalesce(i.due_date, i.issue_date), v_today) ELSE NULL::date END AS agreed_date,
      CASE WHEN i.kind = 'cheque' THEN 'cheque_out' ELSE 'lcn_out' END AS kind,
      'out'::text AS direction,
      'committed'::text AS certainty,
      false AS estimate,
      i.amount_centimes,
      i.payee_name AS label,
      l.number AS doc_ref,
      NULL::text AS category,
      'issued_instrument'::text AS ref_type,
      i.id AS ref_id
    FROM public.issued_instruments i
    LEFT JOIN public.instrument_leaves l ON l.company_id = i.company_id AND l.id = i.leaf_id
    WHERE i.company_id = c
      AND (
        i.state IN ('prepared', 'printed')
        OR (i.state = 'given' AND i.payment_id IS NULL AND i.outcome IS NULL)
      )
      AND (i.kind = 'cheque' OR coalesce(i.due_date, i.issue_date) <= v_until)
      -- #300 (1186) payroll-category papers (salaires, CNSS, IR, CIMR, avances) never appear here, for
      -- anyone: no employee name or pay on a cheque line. Net / CNSS / IR are already counted once by
      -- the pay-run lines of the 1192 hook; CIMR and advances go to the anonymous line 5b below.
      AND NOT EXISTS (
        SELECT 1 FROM public.cheque_non_supplier_categories k
         WHERE k.code = i.non_supplier_category AND k.is_payroll
      )

    UNION ALL

    -- 5b. Uncashed payroll cheques not covered by a pay-run line (#300):
    --       * CIMR / retirement and staff advances (no pay-run line exists for them): full amount;
    --       * salary / CNSS / IR papers beyond what the pay-run line of their kind still counts (all of them
    --         when Paie is off or no run is validated: the hook then has no line), newest papers first.
    --     One anonymous line per date pair: no payee, no paper number, no id. Only for payroll.view, never
    --     AI: otherwise neither a line nor in the balances, like the pay-run lines (no inference by
    --     subtraction; the "Salaires non inclus ... ni dans le solde" banner stays true).
    SELECT
      min(x.line_date) AS line_date,
      x.prudent_date,
      x.agreed_date,
      'payroll_other'::text AS kind,
      'out'::text AS direction,
      'committed'::text AS certainty,
      false AS estimate,
      sum(x.amount_centimes)::bigint AS amount_centimes,
      NULL::text AS label,
      NULL::text AS doc_ref,
      NULL::text AS category,
      'pay_run'::text AS ref_type,
      NULL::uuid AS ref_id
    FROM (
      SELECT
        coalesce(pp.due_date, pp.issue_date) AS line_date,
        CASE WHEN pp.kind = 'cheque' THEN v_today ELSE greatest(coalesce(pp.due_date, pp.issue_date), v_today) END AS prudent_date,
        CASE WHEN coalesce(pp.due_date, pp.issue_date) <= v_until THEN greatest(coalesce(pp.due_date, pp.issue_date), v_today) ELSE NULL::date END AS agreed_date,
        CASE
          WHEN pp.rule_key NOT IN ('payroll_net', 'payroll_cnss', 'payroll_ir') THEN pp.amount_centimes
          ELSE least(
            pp.amount_centimes,
            greatest(
              greatest(
                sum(pp.amount_centimes) OVER (PARTITION BY pp.rule_key)
                - CASE pp.rule_key WHEN 'payroll_net' THEN v_cov_net WHEN 'payroll_cnss' THEN v_cov_cnss ELSE v_cov_ir END,
                0
              )
              - coalesce(sum(pp.amount_centimes) OVER (
                  PARTITION BY pp.rule_key ORDER BY coalesce(pp.due_date, pp.issue_date) DESC, pp.id DESC
                  ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0),
              0
            )
          )
        END::bigint AS amount_centimes
      FROM (
        SELECT i.id, i.kind, i.issue_date, i.due_date, i.amount_centimes, k.payroll_rule_key AS rule_key
          FROM public.issued_instruments i
          JOIN public.cheque_non_supplier_categories k ON k.code = i.non_supplier_category AND k.is_payroll
         WHERE v_payroll_shown
           AND i.company_id = c
           AND (
             i.state IN ('prepared', 'printed')
             OR (i.state = 'given' AND i.payment_id IS NULL AND i.outcome IS NULL)
           )
           AND (i.kind = 'cheque' OR coalesce(i.due_date, i.issue_date) <= v_until)
      ) pp
    ) x
    GROUP BY x.prudent_date, x.agreed_date
    HAVING sum(x.amount_centimes) > 0

    UNION ALL

    -- 6. Recurring fixed items (1190)
    SELECT
      r.occur_on AS line_date,
      r.occur_on AS prudent_date,
      r.occur_on AS agreed_date,
      'recurring'::text AS kind,
      r.direction,
      'committed'::text AS certainty,
      false AS estimate,
      r.amount_centimes,
      r.label,
      NULL::text AS doc_ref,
      r.category,
      'cash_recurring_item'::text AS ref_type,
      r.item_id AS ref_id
    FROM app._cash_recurring_occurrences(c, v_today, v_until) r

    UNION ALL

    -- 7. Tax (VAT) & Payroll (net, CNSS, IR) lines from 1192 hook
    SELECT
      (e ->> 'date')::date AS line_date,
      (e ->> 'prudentDate')::date AS prudent_date,
      (e ->> 'agreedDate')::date AS agreed_date,
      e ->> 'kind' AS kind,
      e ->> 'direction' AS direction,
      e ->> 'certainty' AS certainty,
      coalesce((e ->> 'estimate')::boolean, false) AS estimate,
      (e ->> 'amountCentimes')::bigint AS amount_centimes,
      nullif(e ->> 'label', '') AS label,
      nullif(e ->> 'docRef', '') AS doc_ref,
      nullif(e ->> 'category', '') AS category,
      e ->> 'refType' AS ref_type,
      nullif(e ->> 'refId', '')::uuid AS ref_id
    FROM jsonb_array_elements(v_extra_lines) e
  ),
  day_series AS (
    SELECT gs::date AS day
      FROM generate_series(v_today, v_until, interval '1 day') gs
  ),
  daily_agg AS (
    SELECT
      ds.day,
      coalesce((SELECT sum(l.amount_centimes) FROM raw_lines l WHERE l.certainty IN ('committed', 'expected') AND l.direction = 'in'  AND l.prudent_date = ds.day), 0)::bigint AS prudent_in,
      coalesce((SELECT sum(l.amount_centimes) FROM raw_lines l WHERE l.certainty IN ('committed', 'expected') AND l.direction = 'out' AND l.prudent_date = ds.day), 0)::bigint AS prudent_out,
      coalesce((SELECT sum(l.amount_centimes) FROM raw_lines l WHERE l.certainty IN ('committed', 'expected') AND l.direction = 'in'  AND l.agreed_date = ds.day), 0)::bigint AS agreed_in,
      coalesce((SELECT sum(l.amount_centimes) FROM raw_lines l WHERE l.certainty IN ('committed', 'expected') AND l.direction = 'out' AND l.agreed_date = ds.day), 0)::bigint AS agreed_out
    FROM day_series ds
  ),
  daily_running AS (
    SELECT
      da.day,
      da.prudent_in,
      da.prudent_out,
      (v_start_total + sum(da.prudent_in - da.prudent_out) OVER (ORDER BY da.day))::bigint AS prudent_bal,
      da.agreed_in,
      da.agreed_out,
      (v_start_total + sum(da.agreed_in - da.agreed_out) OVER (ORDER BY da.day))::bigint AS agreed_bal
    FROM daily_agg da
  ),
  low_p AS (
    SELECT day, prudent_bal FROM daily_running ORDER BY prudent_bal ASC, day ASC LIMIT 1
  ),
  low_a AS (
    SELECT day, agreed_bal FROM daily_running ORDER BY agreed_bal ASC, day ASC LIMIT 1
  )
  SELECT
    coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'date', l.line_date,
        'prudentDate', l.prudent_date,
        'agreedDate', l.agreed_date,
        'kind', l.kind,
        'direction', l.direction,
        'certainty', l.certainty,
        'estimate', l.estimate,
        'amountCentimes', l.amount_centimes,
        'label', nullif(l.label, ''),
        'docRef', l.doc_ref,
        'category', l.category,
        'refType', l.ref_type,
        'refId', l.ref_id
      ) ORDER BY l.line_date ASC, CASE WHEN l.direction = 'out' THEN 0 ELSE 1 END, l.kind, l.ref_id NULLS LAST)
      FROM raw_lines l
      -- 5b already yields nothing without payroll; kept as a second guard on the listed lines.
      WHERE l.kind <> 'payroll_other' OR v_payroll_shown
    ), '[]'::jsonb),
    coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'date', r.day,
        'prudentInCentimes', r.prudent_in,
        'prudentOutCentimes', r.prudent_out,
        'prudentBalanceCentimes', r.prudent_bal,
        'agreedInCentimes', r.agreed_in,
        'agreedOutCentimes', r.agreed_out,
        'agreedBalanceCentimes', r.agreed_bal
      ) ORDER BY r.day ASC)
      FROM daily_running r
    ), '[]'::jsonb),
    (SELECT lp.day FROM low_p lp),
    (SELECT lp.prudent_bal FROM low_p lp),
    (SELECT la.day FROM low_a la),
    (SELECT la.agreed_bal FROM low_a la),
    coalesce((SELECT sum(l.amount_centimes) FROM raw_lines l WHERE l.certainty = 'committed' AND l.direction = 'out' AND l.prudent_date IS NOT NULL), 0)::bigint,
    coalesce((SELECT count(*)::integer FROM raw_lines l WHERE l.kind = 'cheque_out'), 0),
    coalesce((SELECT sum(l.amount_centimes) FROM raw_lines l WHERE l.kind = 'cheque_out'), 0)::bigint,
    coalesce((SELECT count(*)::integer FROM raw_lines l WHERE l.certainty = 'uncertain'), 0),
    coalesce((SELECT sum(l.amount_centimes) FROM raw_lines l WHERE l.certainty = 'uncertain'), 0)::bigint
  INTO
    v_lines, v_days,
    v_low_prudent_date, v_low_prudent_bal,
    v_low_agreed_date, v_low_agreed_bal,
    v_committed_out,
    v_cheques_out_count, v_cheques_out_centimes,
    v_uncertain_count, v_uncertain_centimes;

  IF v_low_prudent_bal < 0 THEN
    v_answer := 'short';
  ELSIF v_committed_out > 0 AND (v_low_prudent_bal * 10) < v_committed_out THEN
    v_answer := 'tight';
  ELSE
    v_answer := 'ok';
  END IF;

  RETURN jsonb_build_object(
    'asOf', v_today,
    'daysCount', p_days,
    'until', v_until,
    'start', jsonb_build_object(
      'cashCentimes', v_cash,
      'bankCentimes', v_bank,
      'totalCentimes', v_start_total,
      'bankAsOf', v_bank_as_of,
      'stale', v_stale
    ),
    'payrollIncluded', coalesce((v_extra ->> 'payrollIncluded')::boolean, false),
    'payrollExcludedBanner', coalesce((v_extra ->> 'payrollExcludedBanner')::boolean, NOT app.has_permission('payroll.view')),
    'vatIncluded', coalesce((v_extra ->> 'vatIncluded')::boolean, false),
    'chequesOutCount', v_cheques_out_count,
    'chequesOutCentimes', v_cheques_out_centimes,
    'uncertainCount', v_uncertain_count,
    'uncertainTotalCentimes', v_uncertain_centimes,
    'lines', v_lines,
    'days', v_days,
    'lowPoint', jsonb_build_object(
      'prudent', jsonb_build_object('date', v_low_prudent_date, 'balanceCentimes', v_low_prudent_bal),
      'agreed',  jsonb_build_object('date', v_low_agreed_date,  'balanceCentimes', v_low_agreed_bal)
    ),
    'answer', v_answer
  );
END $$;

CREATE FUNCTION app.cash_forecast(p_days integer DEFAULT 30) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  IF app._payroll_ai_channel() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  RETURN app._cash_forecast_at(p_days, app.today());
END $$;

ALTER FUNCTION app._cash_recurring_occurrences(uuid, date, date) OWNER TO app_owner;
ALTER FUNCTION app._cash_forecast_tax_payroll_lines(uuid, date, date) OWNER TO app_owner;
ALTER FUNCTION app._cash_forecast_at(integer, date) OWNER TO app_owner;
ALTER FUNCTION app.cash_forecast(integer) OWNER TO app_owner;

REVOKE ALL ON FUNCTION
  app._cash_recurring_occurrences(uuid, date, date),
  app._cash_forecast_tax_payroll_lines(uuid, date, date),
  app._cash_forecast_at(integer, date)
FROM PUBLIC, app_user;

REVOKE ALL ON FUNCTION app.cash_forecast(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cash_forecast(integer) TO app_user;
