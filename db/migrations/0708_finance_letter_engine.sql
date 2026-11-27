-- 0708: Finance agent V1 weekly letter engine & scheduled identity check (spec §5, §6, §8, §11;
-- audit B1, SHOULD 4, SHOULD 5, SHOULD 6, builder fixes #4, #5; accountant-side answers).
--
-- 1. finance._as_owner(p_company): reads enabled_by from finance_agent_settings itself (never a user id
--    parameter from the worker), sets app.company_id / app.user_id / app.finance_acting_for locally,
--    and re-checks active owner + active membership + enabled + plan access = 'full'. Otherwise pauses
--    the agent so any current owner sees "Agent en pause : réactivez-le" and may re-enable.
-- 2. finance._compute_vat_section(p_company, p_as_of, p_settings): implements every §5 "Non calculé"
--    trigger + ledger-live path via app.ledger_vat_return + non-live path via app.vat_settled_summary_range
--    (encaissement) or app.vat_summary_range (débit), plus filing deadline and source label.
-- 3. finance._compute_letter_sections(p_company, p_week_start, p_week_end, p_settings): cash in/out,
--    cash position with bank balance date & >7d stale flag, top 5 late customers ("et N autres"), bills
--    due in 14 days, VAT section, <4 weeks data check.
-- 4. finance.run_letter(p_company, p_week_end_override) & app.finance_letter_generate_now(p_server_mode).

-- ---------------------------------------------------------------------------------------------
-- 1. Scheduled identity check (pattern of intake._as_sender)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION finance._as_owner(p_company uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = finance, app, public, pg_temp
  AS $$
  DECLARE
    v_s      public.finance_agent_settings%ROWTYPE;
    v_c      public.companies%ROWTYPE;
    v_access text;
    v_reason text;
  BEGIN
    SELECT * INTO v_s FROM public.finance_agent_settings s WHERE s.company_id = p_company FOR UPDATE;
    IF NOT FOUND OR NOT v_s.enabled OR v_s.enabled_by IS NULL OR v_s.paused_at IS NOT NULL THEN
      RETURN NULL;
    END IF;
    SELECT * INTO v_c FROM public.companies c WHERE c.id = p_company;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    v_access := app._plan_access(v_c.plan_state, v_c.trial_ends_on, app.today());
    IF v_access <> 'full' THEN
      v_reason := CASE WHEN v_access = 'read_only' THEN 'plan_read_only' ELSE 'plan_blocked' END;
    ELSIF NOT EXISTS (
      SELECT 1
        FROM public.memberships m
        JOIN public.users u ON u.id = m.user_id
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
       WHERE m.company_id = p_company AND m.user_id = v_s.enabled_by
         AND m.active AND u.active AND NOT u.is_shop_account AND r.active AND r.is_owner
    ) THEN
      v_reason := 'owner_lost_rights';
    END IF;

    PERFORM set_config('app.company_id', p_company::text, true),
            set_config('app.user_id', v_s.enabled_by::text, true),
            set_config('app.device_id', '', true),
            set_config('app.finance_acting_for', v_s.enabled_by::text, true);

    IF v_reason IS NOT NULL THEN
      UPDATE public.finance_agent_settings
         SET paused_at = coalesce(paused_at, now()),
             paused_reason = v_reason,
             updated_at = now()
       WHERE company_id = p_company;
      RETURN NULL;
    END IF;

    RETURN v_s.enabled_by;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. VAT section ("TVA de la période (estimation)") with wide "Non calculé" rules
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION finance._compute_vat_section(p_company uuid, p_as_of date, p_s public.finance_agent_settings) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = finance, app, public, pg_temp
  AS $$
  DECLARE
    v_ls            public.ledger_settings%ROWTYPE;
    v_cost_basis    text;
    v_per           record;
    v_has_sales_vat boolean;
    v_retired       boolean;
    v_pending_docs  integer;
    v_pending_instr boolean;
    v_cash_over     boolean;
    v_collected     bigint := 0;
    v_deductible    bigint := 0;
    v_period_kind   text;
    v_regime        text;
    v_meta          jsonb;
  BEGIN
    IF NOT app.has_permission('vat.view') THEN
      RETURN jsonb_build_object('computed', false, 'reason', 'vat_permission_required', 'source', 'none');
    END IF;

    SELECT * INTO v_ls FROM public.ledger_settings l WHERE l.company_id = p_company;
    SELECT c.cost_basis::text INTO v_cost_basis FROM public.companies c WHERE c.id = p_company;

    v_period_kind := CASE WHEN coalesce(v_ls.live, false) THEN v_ls.vat_period ELSE p_s.vat_period END;
    v_regime := CASE WHEN coalesce(v_ls.live, false) THEN v_ls.vat_regime ELSE p_s.vat_regime END;

    -- S-2: period switch and legal deadline use ONLY the legal deadline; vat_deadline_day populates reminderDate separately.
    SELECT * INTO v_per FROM app._finance_vat_target_period(p_as_of, v_period_kind, p_s.vat_deadline_day);
    v_meta := jsonb_strip_nulls(jsonb_build_object(
      'periodStart', v_per.period_start,
      'periodEnd', v_per.period_end,
      'deadline', v_per.deadline,
      'reminderDate', v_per.reminder_date,
      'regime', v_regime,
      'periodKind', v_period_kind
    ));

    -- Trigger 1: regime / period not confirmed by the owner in agent settings (unless ledger is live).
    IF p_s.vat_confirmed_at IS NULL THEN
      RETURN jsonb_build_object('computed', false, 'reason', 'vat_not_confirmed', 'source', 'none') || v_meta;
    END IF;

    -- Trigger 2: cost_basis = 'ttc' with VAT on sales (GA-01).
    SELECT EXISTS (
      SELECT 1 FROM public.invoices i
       WHERE i.company_id = p_company AND i.status = 'posted' AND i.kind IN ('invoice', 'credit_note')
         AND i.vat_centimes > 0
         AND i.invoice_date BETWEEN v_per.period_start AND v_per.period_end
    ) INTO v_has_sales_vat;
    IF v_cost_basis = 'ttc' AND v_has_sales_vat THEN
      RETURN jsonb_build_object('computed', false, 'reason', 'cost_basis_ttc_with_vat', 'source', 'none') || v_meta;
    END IF;

    -- Trigger 3: prorata < 100 % without a live ledger.
    IF NOT coalesce(v_ls.live, false) AND coalesce(v_ls.vat_prorata_bp, 10000) < 10000 THEN
      RETURN jsonb_build_object('computed', false, 'reason', 'prorata_without_ledger', 'source', 'none') || v_meta;
    END IF;

    -- Trigger 4: any line at retired rates 700 / 1400 bp dated >= 2026-01-01 in the period.
    SELECT (
      EXISTS (
        SELECT 1 FROM public.invoice_lines l JOIN public.invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
         WHERE l.company_id = p_company AND i.status = 'posted' AND i.kind IN ('invoice', 'credit_note')
           AND i.invoice_date BETWEEN v_per.period_start AND v_per.period_end
           AND app.vat_rate_retired(l.vat_rate_bp, i.invoice_date)
      ) OR EXISTS (
        SELECT 1 FROM public.supplier_invoice_lines l JOIN public.supplier_invoices s ON s.company_id = l.company_id AND s.id = l.supplier_invoice_id
         WHERE l.company_id = p_company AND s.status = 'confirmed' AND s.kind IN ('invoice', 'credit_note')
           AND s.invoice_date BETWEEN v_per.period_start AND v_per.period_end
           AND app.vat_rate_retired(l.vat_rate_bp, s.invoice_date)
      ) OR EXISTS (
        SELECT 1 FROM public.expenses e
         WHERE e.company_id = p_company AND e.status = 'confirmed'
           AND e.expense_date BETWEEN v_per.period_start AND v_per.period_end
           AND app.vat_rate_retired(e.vat_rate_bp, e.expense_date)
      )
    ) INTO v_retired;
    IF v_retired THEN
      RETURN jsonb_build_object('computed', false, 'reason', 'retired_vat_rate', 'source', 'none') || v_meta;
    END IF;

    -- Trigger 5: any expense or bill of the period still proposed / needs_check (builder fix #4: include count).
    SELECT (
      (SELECT count(*)::integer FROM public.supplier_invoices s
        WHERE s.company_id = p_company AND s.status IN ('proposed', 'needs_check')
          AND coalesce(s.invoice_date, app._casablanca_day(s.proposed_at)) BETWEEN v_per.period_start AND v_per.period_end)
      +
      (SELECT count(*)::integer FROM public.expenses e
        WHERE e.company_id = p_company AND e.status IN ('proposed', 'needs_check')
          AND coalesce(e.expense_date, app._casablanca_day(e.proposed_at)) BETWEEN v_per.period_start AND v_per.period_end)
    ) INTO v_pending_docs;
    IF v_pending_docs > 0 THEN
      RETURN jsonb_build_object('computed', false, 'reason', 'pending_documents', 'pendingCount', v_pending_docs, 'source', 'none') || v_meta;
    END IF;

    -- Ledger-live path (builder fix #5: check enabled_by has ledger.view; store source = ledger_vat_return).
    IF coalesce(v_ls.live, false) AND app.has_permission('ledger.view') THEN
      SELECT coalesce(sum(r.vat_centimes) FILTER (WHERE r.side = 'collected'), 0)::bigint,
             coalesce(sum(r.vat_centimes) FILTER (WHERE r.side = 'deductible'), 0)::bigint
        INTO v_collected, v_deductible
        FROM app.ledger_vat_return(v_per.year, v_per.period_no, v_period_kind) r
       WHERE r.side IN ('collected', 'deductible');
      RETURN jsonb_build_object(
        'computed', true,
        'source', 'ledger_vat_return',
        'collectedCentimes', v_collected,
        'deductibleCentimes', v_deductible
      ) || v_meta;
    END IF;

    -- Trigger 6 (non-live ledger only): cheques / LCN pending in the period.
    SELECT EXISTS (
      SELECT 1 FROM public.payments p
       WHERE p.company_id = p_company AND p.method IN ('cheque', 'lcn')
         AND p.status IN ('recorded', 'deposited')
         AND p.paid_on BETWEEN v_per.period_start AND v_per.period_end
    ) INTO v_pending_instr;
    IF v_pending_instr THEN
      RETURN jsonb_build_object('computed', false, 'reason', 'pending_instruments', 'source', 'none') || v_meta;
    END IF;

    -- Trigger 7 (non-live ledger only): cash payments / expenses over the CGI art. 106-II limits in the period.
    SELECT (
      EXISTS (
        SELECT 1 FROM public.payments p
         WHERE p.company_id = p_company AND p.direction = 'out' AND p.method = 'cash'
           AND p.status = 'cleared' AND p.paid_on BETWEEN v_per.period_start AND v_per.period_end
           AND app._ledger_vat_cash_over(p.company_id, p.supplier_id, p.paid_on, p.created_at, p.id, p.amount_centimes, v_per.period_end) > 0
      ) OR EXISTS (
        SELECT 1 FROM public.expenses e
         WHERE e.company_id = p_company AND e.paid_from = 'cash' AND e.supplier_id IS NOT NULL
           AND e.status = 'confirmed' AND e.expense_date BETWEEN v_per.period_start AND v_per.period_end
           AND app._ledger_vat_cash_over(e.company_id, e.supplier_id, e.expense_date, coalesce(e.decided_at, e.proposed_at), e.id, e.total_centimes, v_per.period_end) > 0
      )
    ) INTO v_cash_over;
    IF v_cash_over THEN
      RETURN jsonb_build_object('computed', false, 'reason', 'cash_limit_without_ledger', 'source', 'none') || v_meta;
    END IF;

    -- Non-live calculation: exact match with app.vat_settled_summary_range or app.vat_summary_range (spec acceptance #2).
    IF v_regime = 'encaissement' THEN
      SELECT coalesce(sum(s.vat_centimes) FILTER (WHERE s.side = 'collected'), 0)::bigint,
             coalesce(sum(s.vat_centimes) FILTER (WHERE s.side = 'deductible'), 0)::bigint
        INTO v_collected, v_deductible
        FROM app.vat_settled_summary_range(v_per.period_start, v_per.period_end) s;
      RETURN jsonb_build_object(
        'computed', true,
        'source', 'vat_settled_summary_range',
        'collectedCentimes', v_collected,
        'deductibleCentimes', v_deductible
      ) || v_meta;
    ELSE
      SELECT coalesce(sum(s.vat_centimes) FILTER (WHERE s.side = 'collected'), 0)::bigint,
             coalesce(sum(s.vat_centimes) FILTER (WHERE s.side = 'deductible'), 0)::bigint
        INTO v_collected, v_deductible
        FROM app.vat_summary_range(v_per.period_start, v_per.period_end) s;
      RETURN jsonb_build_object(
        'computed', true,
        'source', 'vat_summary_range',
        'collectedCentimes', v_collected,
        'deductibleCentimes', v_deductible
      ) || v_meta;
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Weekly letter sections builder (closed week [week_start, week_end], arrêtée au week_end)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION finance._compute_letter_sections(
  p_company uuid,
  p_week_start date,
  p_week_end date,
  p_s public.finance_agent_settings
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = finance, app, public, pg_temp
  AS $$
  DECLARE
    v_earliest      date;
    v_not_enough    boolean;
    v_in_cash       bigint := 0;
    v_in_bank       bigint := 0;
    v_out_sup_cash  bigint := 0;
    v_out_sup_bank  bigint := 0;
    v_out_exp_cash  bigint := 0;
    v_out_exp_bank  bigint := 0;
    v_pos           record;
    v_bank_stale    boolean := false;
    v_late_total    integer := 0;
    v_late_sum      bigint := 0;
    v_late_top      jsonb := '[]'::jsonb;
    v_due_count     integer := 0;
    v_due_sum       bigint := 0;
    v_due_top       jsonb := '[]'::jsonb;
    v_vat           jsonb;
  BEGIN
    -- New company check: < 4 weeks (28 days) of activity (earliest posted invoice / confirmed bill / payment / expense).
    SELECT least(
             (SELECT min(i.invoice_date) FROM public.invoices i WHERE i.company_id = p_company AND i.status = 'posted'),
             (SELECT min(b.invoice_date) FROM public.supplier_invoices b WHERE b.company_id = p_company AND b.status = 'confirmed'),
             (SELECT min(p.paid_on) FROM public.payments p WHERE p.company_id = p_company AND p.status <> 'cancelled'),
             (SELECT min(e.expense_date) FROM public.expenses e WHERE e.company_id = p_company AND e.status = 'confirmed')
           )
      INTO v_earliest;
    v_not_enough := (v_earliest IS NULL OR (p_week_end - v_earliest) < 28);

    -- Cash in / out during the closed week [p_week_start, p_week_end]
    SELECT coalesce(sum(p.amount_centimes) FILTER (WHERE p.direction = 'in' AND p.method = 'cash'), 0)::bigint,
           coalesce(sum(p.amount_centimes) FILTER (WHERE p.direction = 'in' AND p.method <> 'cash'), 0)::bigint,
           coalesce(sum(p.amount_centimes) FILTER (WHERE p.direction = 'out' AND p.method = 'cash'), 0)::bigint,
           coalesce(sum(p.amount_centimes) FILTER (WHERE p.direction = 'out' AND p.method <> 'cash'), 0)::bigint
      INTO v_in_cash, v_in_bank, v_out_sup_cash, v_out_sup_bank
      FROM public.payments p
     WHERE p.company_id = p_company
       AND p.status = 'cleared'
       AND p.paid_on BETWEEN p_week_start AND p_week_end;

    SELECT coalesce(sum(e.total_centimes) FILTER (WHERE e.paid_from = 'cash'), 0)::bigint,
           coalesce(sum(e.total_centimes) FILTER (WHERE e.paid_from = 'bank'), 0)::bigint
      INTO v_out_exp_cash, v_out_exp_bank
      FROM public.expenses e
     WHERE e.company_id = p_company
       AND e.status = 'confirmed'
       AND e.expense_date BETWEEN p_week_start AND p_week_end;

    -- Cash position AS OF p_week_end ("arrêtée au dimanche", mirrors 0565 cash_position_detail scoped to <= p_week_end)
    WITH manual AS (
      SELECT e.amount_centimes, e.as_of
        FROM public.bank_balance_entries e
       WHERE e.company_id = p_company AND e.as_of <= p_week_end
       ORDER BY e.as_of DESC, e.entered_at DESC, e.id DESC
       LIMIT 1
    ), closings AS (
      SELECT a.id, s.period_end, s.closing_centimes
        FROM public.bank_accounts a
        LEFT JOIN LATERAL (
          SELECT b.period_end, b.closing_centimes
            FROM public.bank_statements b
           WHERE b.company_id = a.company_id AND b.account_id = a.id
             AND b.status IN ('balanced', 'reconciled')
             AND b.period_end <= p_week_end
           ORDER BY b.period_end DESC, b.created_at DESC, b.id DESC
           LIMIT 1
        ) s ON true
       WHERE a.company_id = p_company AND a.active
    ), coverage AS (
      SELECT count(*) > 0 AND count(*) = count(closing_centimes) AS complete,
             min(period_end) AS oldest,
             sum(closing_centimes)::bigint AS total
        FROM closings
    )
    SELECT (SELECT coalesce(sum(m.amount_centimes), 0)::bigint
              FROM public.cash_movements m
             WHERE m.company_id = p_company AND m.occurred_on <= p_week_end) AS cash_centimes,
           CASE WHEN v.complete AND (m.as_of IS NULL OR v.oldest > m.as_of) THEN v.total ELSE m.amount_centimes END AS bank_centimes,
           CASE WHEN v.complete AND (m.as_of IS NULL OR v.oldest > m.as_of) THEN v.oldest ELSE m.as_of END AS bank_as_of
      INTO v_pos
      FROM coverage v LEFT JOIN manual m ON true;
    v_bank_stale := (v_pos.bank_as_of IS NOT NULL AND (p_week_end - v_pos.bank_as_of) > 7);

    -- Late customers as of p_week_end (using app.document_open('in', NULL, p_week_end))
    WITH overdue_docs AS (
      SELECT o.document_id, o.partner_id, o.open_centimes, o.overdue_days, i.project_id
        FROM app.document_open('in', NULL, p_week_end) o
        JOIN public.invoices i ON i.company_id = p_company AND i.id = o.document_id
       WHERE o.open_centimes > 0 AND o.overdue_days > 0
    ),
    by_cust AS (
      SELECT d.partner_id AS customer_id,
             c.name AS customer_name,
             sum(d.open_centimes)::bigint AS open_centimes,
             max(d.overdue_days)::integer AS max_overdue_days,
             count(*)::integer AS doc_count,
             -- If all overdue docs of this customer belong to a single project, carry it for read-time project check
             CASE WHEN count(DISTINCT d.project_id) = 1 THEN min(d.project_id::text)::uuid END AS project_id
        FROM overdue_docs d
        LEFT JOIN public.customers c ON c.company_id = p_company AND c.id = d.partner_id
       GROUP BY d.partner_id, c.name
    ),
    ranked AS (
      SELECT *, row_number() OVER (ORDER BY open_centimes DESC, max_overdue_days DESC, customer_id) AS rn
        FROM by_cust
    )
    SELECT count(*)::integer,
           coalesce(sum(r.open_centimes), 0)::bigint,
           coalesce(jsonb_agg(jsonb_build_object(
             'customerId', r.customer_id,
             'customerName', r.customer_name,
             'openCentimes', r.open_centimes,
             'overdueDays', r.max_overdue_days,
             'invoiceCount', r.doc_count,
             'projectId', r.project_id
           ) ORDER BY r.rn) FILTER (WHERE r.rn <= 5), '[]'::jsonb)
      INTO v_late_total, v_late_sum, v_late_top
      FROM ranked r;

    -- Supplier bills due within 14 days after p_week_end (or already overdue)
    WITH due_bills AS (
      SELECT o.document_id, o.partner_id, s.name AS supplier_name, b.supplier_ref, o.due_date, o.open_centimes
        FROM app.document_open('out', NULL, p_week_end) o
        JOIN public.supplier_invoices b ON b.company_id = p_company AND b.id = o.document_id
        LEFT JOIN public.suppliers s ON s.company_id = p_company AND s.id = o.partner_id
       WHERE o.open_centimes > 0
         AND o.due_date IS NOT NULL
         AND o.due_date <= p_week_end + 14
    ),
    ranked_due AS (
      SELECT *, row_number() OVER (ORDER BY due_date ASC, open_centimes DESC, document_id) AS rn
        FROM due_bills
    )
    SELECT count(*)::integer,
           coalesce(sum(r.open_centimes), 0)::bigint,
           coalesce(jsonb_agg(jsonb_build_object(
             'billId', r.document_id,
             'supplierId', r.partner_id,
             'supplierName', r.supplier_name,
             'supplierRef', r.supplier_ref,
             'dueDate', r.due_date,
             'openCentimes', r.open_centimes
           ) ORDER BY r.rn) FILTER (WHERE r.rn <= 5), '[]'::jsonb)
      INTO v_due_count, v_due_sum, v_due_top
      FROM ranked_due r;

    -- VAT estimate section
    v_vat := finance._compute_vat_section(p_company, p_week_end, p_s);

    RETURN jsonb_build_object(
      'not_enough_data', v_not_enough,
      'cash_flow', jsonb_build_object(
        'inTotalCentimes', v_in_cash + v_in_bank,
        'inCashCentimes', v_in_cash,
        'inBankCentimes', v_in_bank,
        'outTotalCentimes', v_out_sup_cash + v_out_sup_bank + v_out_exp_cash + v_out_exp_bank,
        'outSuppliersCashCentimes', v_out_sup_cash,
        'outSuppliersBankCentimes', v_out_sup_bank,
        'outExpensesCashCentimes', v_out_exp_cash,
        'outExpensesBankCentimes', v_out_exp_bank
      ),
      'cash_position', jsonb_build_object(
        'cashCentimes', coalesce(v_pos.cash_centimes, 0),
        'bankCentimes', v_pos.bank_centimes,
        'bankAsOf', v_pos.bank_as_of,
        'bankStale', v_bank_stale
      ),
      'late_customers', jsonb_build_object(
        'totalCount', coalesce(v_late_total, 0),
        'totalCentimes', coalesce(v_late_sum, 0),
        'moreCount', greatest(coalesce(v_late_total, 0) - 5, 0),
        'top', v_late_top
      ),
      'bills_due', jsonb_build_object(
        'count', coalesce(v_due_count, 0),
        'totalCentimes', coalesce(v_due_sum, 0),
        'moreCount', greatest(coalesce(v_due_count, 0) - 5, 0),
        'top', v_due_top
      ),
      'vat', v_vat
    );
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Run letter (scheduled worker & owner generate_now)
-- ---------------------------------------------------------------------------------------------

-- Last completed Monday-Sunday week before p_today (e.g. on Mon 2026-11-30 or Tue 2026-12-01 -> 2026-11-23..2026-11-29).
CREATE FUNCTION finance._last_closed_week(p_today date) RETURNS TABLE (week_start date, week_end date, period_key text)
  LANGUAGE sql IMMUTABLE
  SET search_path = finance, app, public, pg_temp
  AS $$
    SELECT (date_trunc('week', p_today::timestamp)::date - 7) AS week_start,
           (date_trunc('week', p_today::timestamp)::date - 1) AS week_end,
           'week:' || to_char(date_trunc('week', p_today::timestamp)::date - 1, 'YYYY-MM-DD') AS period_key
  $$;

CREATE FUNCTION finance.run_letter(p_company uuid, p_week_end date DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = finance, app, public, pg_temp
  AS $$
  DECLARE
    v_today      date := app.today();
    v_week_start date;
    v_week_end   date;
    v_key        text;
    v_actor      uuid;
    v_s          public.finance_agent_settings%ROWTYPE;
    v_run        public.finance_agent_runs%ROWTYPE;
    v_sections   jsonb;
    v_letter_id  uuid;
  BEGIN
    IF p_week_end IS NULL THEN
      SELECT w.week_start, w.week_end, w.period_key INTO v_week_start, v_week_end, v_key
        FROM finance._last_closed_week(v_today) w;
    ELSE
      v_week_end := p_week_end;
      v_week_start := p_week_end - 6;
      v_key := 'week:' || to_char(v_week_end, 'YYYY-MM-DD');
    END IF;

    v_actor := finance._as_owner(p_company);
    IF v_actor IS NULL THEN
      RETURN jsonb_build_object('status', 'paused');
    END IF;

    SELECT * INTO v_s FROM public.finance_agent_settings s WHERE s.company_id = p_company;

    SELECT * INTO v_run FROM public.finance_agent_runs r
     WHERE r.company_id = p_company AND r.kind = 'letter' AND r.period_key = v_key FOR UPDATE;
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
      VALUES (p_company, 'letter', v_key, 1, 'running', v_actor)
      RETURNING * INTO v_run;
    END IF;

    BEGIN
      v_sections := finance._compute_letter_sections(p_company, v_week_start, v_week_end, v_s);
      INSERT INTO public.finance_letters (company_id, run_id, week_start, week_end, sections)
      VALUES (p_company, v_run.id, v_week_start, v_week_end, v_sections)
      RETURNING id INTO v_letter_id;

      UPDATE public.finance_agent_runs
         SET status = 'ok', finished_at = now(), error_code = NULL
       WHERE id = v_run.id;
      RETURN jsonb_build_object('status', 'ok', 'runId', v_run.id, 'letterId', v_letter_id, 'periodKey', v_key);
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.finance_agent_runs
         SET status = 'failed', finished_at = now(), error_code = left(regexp_replace(lower(SQLSTATE), '[^a-z0-9_]', '_', 'g'), 60)
       WHERE id = v_run.id;
      RETURN jsonb_build_object('status', 'failed', 'runId', v_run.id, 'errorCode', SQLSTATE);
    END;
  END
  $$;

-- Owner on-demand letter generation: at most once per Casablanca day, own period key 'manual:YYYY-MM-DD'.
CREATE FUNCTION app.finance_letter_generate_now(p_server_mode text DEFAULT 'on') RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = finance, app, public, pg_temp
  AS $$
  DECLARE
    v_company    uuid := app.require_owner();
    v_user       uuid := app.current_user_id();
    v_today      date := app.today();
    v_key        text := 'manual:' || to_char(v_today, 'YYYY-MM-DD');
    v_s          public.finance_agent_settings%ROWTYPE;
    v_w          record;
    v_run_id     uuid;
    v_sections   jsonb;
    v_letter_id  uuid;
  BEGIN
    IF NOT app._finance_company_allowed(v_company, p_server_mode, false) THEN
      RAISE EXCEPTION 'finance_agent_off';
    END IF;
    SELECT * INTO v_s FROM public.finance_agent_settings s WHERE s.company_id = v_company FOR UPDATE;
    IF NOT FOUND OR NOT v_s.enabled THEN
      RAISE EXCEPTION 'finance_agent_off';
    END IF;
    IF EXISTS (SELECT 1 FROM public.finance_agent_runs r
                WHERE r.company_id = v_company AND r.kind = 'letter' AND r.period_key = v_key) THEN
      RAISE EXCEPTION 'quota_exceeded';
    END IF;
    SELECT * INTO v_w FROM finance._last_closed_week(v_today);
    INSERT INTO public.finance_agent_runs (company_id, kind, period_key, attempts, status, acting_for)
    VALUES (v_company, 'letter', v_key, 1, 'running', v_user)
    RETURNING id INTO v_run_id;

    v_sections := finance._compute_letter_sections(v_company, v_w.week_start, v_w.week_end, v_s);
    INSERT INTO public.finance_letters (company_id, run_id, week_start, week_end, sections)
    VALUES (v_company, v_run_id, v_w.week_start, v_w.week_end, v_sections)
    RETURNING id INTO v_letter_id;

    UPDATE public.finance_agent_runs SET status = 'ok', finished_at = now() WHERE id = v_run_id;
    RETURN v_letter_id;
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'finance._as_owner(uuid)',
    'finance._compute_vat_section(uuid,date,public.finance_agent_settings)',
    'finance._compute_letter_sections(uuid,date,date,public.finance_agent_settings)',
    'finance._last_closed_week(date)',
    'finance.run_letter(uuid,date)',
    'app.finance_letter_generate_now(text)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  GRANT EXECUTE ON FUNCTION finance.run_letter(uuid, date) TO app_auth;
  GRANT EXECUTE ON FUNCTION app.finance_letter_generate_now(text) TO app_user;
END $$;
