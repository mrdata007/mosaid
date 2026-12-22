-- 1596 (MONEY - Fable review): one count of the cheques and LCN we issued.
--
-- Comptabilité > Fournisseurs > Chèques et effets émis contradicted itself: the header (app.issued_followup) and the
-- list (app.issued_list) read only the papers written in Mosaid (issued_instruments), while the box « Chèques en
-- circulation » (app.cheques_alerts) also counts the supplier payments recorded by cheque. Four such payments gave
-- « 4 chèques émis non encaissés » in the box, zero in the header, and none of the four in the list.
--
-- The three now read the same rows, app._issued_rows(): one row per issued cheque / LCN.
--   * every paper written in Mosaid, whatever its state, with its outcome derived as in 1490;
--   * every supplier payment by cheque / LCN that has no paper here (its number is the one typed on the payment).
--     Never a received cheque handed on to the supplier (1485): that paper is the customer's, not ours.
--
-- A cheque both written in Mosaid and recorded as a payment is ONE row, the paper. Two ways to know it:
--   * payment_id: a paper made for a supplier records its payment at the handover (app.instrument_give);
--   * the same cheque typed twice: « Préparer un chèque » takes a free payee and never a supplier, so its paper has no
--     payment and no accounting entry, and the owner records the supplier payment himself. Same kind, same number
--     (digits only, leading zeros ignored), same amount and, for an LCN, same due date = that paper. The bank account
--     only breaks a tie (the payment form fills in the default account), it never splits the two.
--     - a paper stands for one payment at most (a payment recorded twice stays visible), a payment for one paper at most;
--     - several papers on one number and amount (the books of two banks): a paper first takes a payment of its own bank
--       account, then the nth paper left goes with the nth payment left. Two cheques and their two payments are two
--       cheques, whatever account the payments carry;
--     - a debit typed on both sides is one debit: the debited payment goes with the paper marked cashed, and the other
--       cheque stays out until its own debit. Known limit, two banks: the account of the payment wins. Left on the default
--       account and debited, it is the cheque of that bank, even when only the other bank's paper is marked cashed;
--     - only a paper handed over, and only while neither side is rejected or cancelled: a dead record never hides a
--       cheque that is still out;
--     - never a paper with a category (loyer, CNSS, TVA...) or an expense: it has its own accounting entry.
--     When the bank debits such a payment (cleared), its paper shows as cashed too, like a linked one.
--
-- Reads only: nothing is written, no payment, paper, status or ledger amount changes. Same rights as before
-- (supplier_payments.view, payroll categories, AI channel and shop devices refused); no table, policy or grant changes.
--
-- Restated functions (APPLIED LAST sources):
--   * app.issued_followup(date)  <- 1490_fix_issued_followup_outcome.sql:7          (the first CTE reads the shared rows)
--   * app.issued_list()          <- 1186_cheque_non_supplier_categories.sql:330     (idem, plus the payment rows)
--   * app.cheques_alerts(date)   <- 1187_cheque_alerts.sql:22                       (the three outgoing reads)

-- ---------------------------------------------------------------------------------------------
-- 1. The shared rows
-- ---------------------------------------------------------------------------------------------
-- Internal: the callers check the right (and refuse the AI channel) before they read it.
-- payment_id = the payment of the row: linked, recognised as the same cheque, or the row itself when paper_id is null.
-- bank_account_id = the paper's; null without a paper (the per account split of the box counts papers only, as in 1187).
CREATE FUNCTION app._issued_rows() RETURNS TABLE (
  paper_id uuid, payment_id uuid, kind text, number text, payee_name text, bank_account_id uuid, amount_centimes bigint,
  issue_date date, due_date date, state text, outcome text, outcome_on date, recorded_at timestamptz
)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, app, public, pg_temp
  -- As in 1182: PostgreSQL 16 sees the CTEs as one row and picks a nested loop, every paper against every payment (7 s for
  -- 1 000 papers and 3 000 supplier cheques). Hash joins read each table once. JIT off: the cost estimate is then huge.
  SET enable_nestloop = off
  SET jit = off
  AS $$
  WITH paper AS (
    SELECT i.*, l.number AS leaf_number
      FROM public.issued_instruments i
      LEFT JOIN public.instrument_leaves l ON (l.company_id, l.id) = (i.company_id, i.leaf_id)
     WHERE i.company_id = (SELECT app.current_company_id()) AND app._cheque_payroll_allowed(i.non_supplier_category, false)
  ),
  loose AS (
    -- supplier payments by cheque / LCN that no paper carries through payment_id
    SELECT p.*, nullif(ltrim(regexp_replace(p.instrument_number, '[^0-9]', '', 'g'), '0'), '') AS digits
      FROM public.payments p
     WHERE p.company_id = (SELECT app.current_company_id()) AND p.direction = 'out' AND p.method IN ('cheque', 'lcn')
       AND NOT EXISTS (SELECT 1 FROM public.issued_instruments x WHERE x.company_id = p.company_id AND x.payment_id = p.id)
       AND NOT EXISTS (SELECT 1 FROM public.received_instrument_endorsements e
                        WHERE e.company_id = p.company_id AND e.supplier_payment_id = p.id)
  ),
  twin AS (
    -- every paper and payment that can be the same cheque
    SELECT i.id AS paper_id, i.prepared_at, i.outcome IS NOT NULL AS cashed,
           p.id AS payment_id, p.created_at, p.status = 'cleared' AS debited,
           p.bank_account_id IS NOT DISTINCT FROM i.bank_account_id AS same_account,
           bool_or(i.outcome IS NOT NULL) OVER (PARTITION BY p.id) AS one_cashed
      FROM paper i
      JOIN loose p ON p.method::text = i.kind AND p.amount_centimes = i.amount_centimes AND p.digits = ltrim(i.leaf_number, '0')
     WHERE i.state = 'given' AND i.payment_id IS NULL AND i.non_supplier_category IS NULL AND i.expense_id IS NULL
       AND (i.outcome IS NULL OR i.outcome = 'cashed') AND p.status IN ('recorded', 'deposited', 'cleared')
       AND (i.kind = 'cheque' OR p.due_date = i.due_date)
  ),
  own AS (
    -- first a payment of the paper's own bank account: a debited one, unless another paper is the one marked cashed.
    -- Two papers of one account on one payment (two series): the paper that says the same as the payment has it
    SELECT DISTINCT ON (payment_id) paper_id, payment_id
      FROM (SELECT DISTINCT ON (paper_id) paper_id, payment_id, prepared_at, cashed = debited AS agrees
              FROM twin
             WHERE same_account
             ORDER BY paper_id, (debited = (cashed OR NOT one_cashed)) DESC, created_at, payment_id) x
     ORDER BY payment_id, agrees DESC, prepared_at, paper_id
  ),
  same AS (
    SELECT paper_id, payment_id FROM own
    UNION ALL
    -- then the nth paper left with the nth payment left, cashed and debited first
    SELECT paper_id, payment_id
      FROM (SELECT t.paper_id, t.payment_id,
                   row_number() OVER (PARTITION BY t.payment_id ORDER BY t.cashed DESC, t.prepared_at, t.paper_id) AS nth_paper,
                   row_number() OVER (PARTITION BY t.paper_id ORDER BY t.debited DESC, t.created_at, t.payment_id) AS nth_payment
              FROM twin t
             WHERE NOT EXISTS (SELECT 1 FROM own o WHERE o.paper_id = t.paper_id)
               AND NOT EXISTS (SELECT 1 FROM own o WHERE o.payment_id = t.payment_id)) x
     WHERE nth_paper = nth_payment
  )
  SELECT i.id, p.id, i.kind, i.leaf_number, i.payee_name, i.bank_account_id, i.amount_centimes, i.issue_date, i.due_date, i.state,
         coalesce(i.outcome,
           CASE p.status WHEN 'cleared' THEN 'cashed' WHEN 'bounced' THEN 'rejected' WHEN 'cancelled' THEN 'cancelled' END),
         CASE
           WHEN coalesce(i.outcome,
             CASE p.status WHEN 'cleared' THEN 'cashed' WHEN 'bounced' THEN 'rejected' WHEN 'cancelled' THEN 'cancelled' END) = 'cashed'
           THEN coalesce(bl.effective_debit_date, i.outcome_on, CASE WHEN p.status IN ('cleared', 'bounced', 'cancelled') THEN p.status_changed_on END)
           ELSE coalesce(i.outcome_on, CASE WHEN p.status IN ('cleared', 'bounced', 'cancelled') THEN p.status_changed_on END)
         END,
         i.prepared_at
    FROM paper i
    LEFT JOIN same s ON s.paper_id = i.id
    -- the company as a value: a hash join would otherwise read the rows of every company
    LEFT JOIN public.payments p ON p.company_id = (SELECT app.current_company_id()) AND p.id = coalesce(i.payment_id, s.payment_id)
    LEFT JOIN public.issued_instrument_bank_links bl
      ON bl.company_id = (SELECT app.current_company_id()) AND bl.issued_instrument_id = i.id AND bl.unlinked_at IS NULL
  UNION ALL
  SELECT NULL, p.id, p.method::text, p.instrument_number, su.name, NULL, p.amount_centimes, p.paid_on, p.due_date, 'given',
         CASE p.status WHEN 'cleared' THEN 'cashed' WHEN 'bounced' THEN 'rejected' WHEN 'cancelled' THEN 'cancelled' END,
         CASE WHEN p.status IN ('cleared', 'bounced', 'cancelled') THEN p.status_changed_on END,
         p.created_at
    FROM loose p
    JOIN public.suppliers su ON su.company_id = (SELECT app.current_company_id()) AND su.id = p.supplier_id
   WHERE NOT EXISTS (SELECT 1 FROM same s WHERE s.payment_id = p.id)
  $$;

ALTER FUNCTION app._issued_rows() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._issued_rows() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 2. The header: in circulation, to be debited within 3 days, cashed this month
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.issued_followup(p_as_of date DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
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
        SELECT coalesce(r.paper_id, r.payment_id) AS id, r.kind, r.state, r.outcome, r.outcome_on, r.due_date,
               r.amount_centimes, r.payee_name, r.number AS leaf_number
          FROM app._issued_rows() r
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

-- ---------------------------------------------------------------------------------------------
-- 3. The list: the papers as before, then the payments that have none ("source": "payment")
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.issued_list() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
BEGIN
  PERFORM app._cheque_require('supplier_payments.view');
  RETURN (SELECT coalesce(jsonb_agg(
            CASE WHEN r.paper_id IS NOT NULL THEN
              app._issued_summary(i, r.number) || jsonb_build_object('outcome', r.outcome, 'outcomeOn', r.outcome_on)
            ELSE jsonb_build_object(
              'source', 'payment', 'id', r.payment_id, 'kind', r.kind, 'leafNumber', r.number, 'payeeName', r.payee_name,
              'amountCentimes', r.amount_centimes, 'issueDate', r.issue_date, 'dueDate', r.due_date, 'state', r.state,
              'outcome', r.outcome, 'outcomeOn', r.outcome_on)
            END ORDER BY r.recorded_at DESC, coalesce(r.paper_id, r.payment_id)), '[]')
            FROM app._issued_rows() r
            LEFT JOIN public.issued_instruments i ON (i.company_id, i.id) = (app.current_company_id(), r.paper_id));
END $$;

ALTER FUNCTION app.issued_list() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.issued_list() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.issued_list() TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. The box: LCN due this week, cheques in circulation against the bank balance
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.cheques_alerts(p_as_of date DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_as_of date := coalesce(p_as_of, app.today());
    v_week_end date := v_as_of + 6;
    v_can_in boolean;
    v_can_out boolean;
    v_can_cash boolean;
    v_out_lcn jsonb := NULL;
    v_in_lcn jsonb := NULL;
    v_circ jsonb := NULL;
    v_circ_count integer := 0;
    v_circ_centimes bigint := 0;
    v_bank_centimes bigint := NULL;
    v_bank_as_of date := NULL;
    v_projected bigint := NULL;
    v_level text := 'ok';
    v_accounts jsonb := '[]'::jsonb;
    v_circ_accounts jsonb := '{}'::jsonb;
  BEGIN
    PERFORM app.require_member();
    IF app._payroll_ai_channel()
       OR EXISTS (SELECT 1 FROM public.enrolled_devices d WHERE d.id = app.current_device_id() AND d.kind = 'shop')
       OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    v_can_in := app.has_permission('payments.view');
    v_can_out := app.has_permission('supplier_payments.view');
    v_can_cash := app.has_permission('cash.view');
    IF NOT v_can_in AND NOT v_can_out THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;

    IF v_can_out THEN
      WITH out_rows AS (
        SELECT coalesce(i.payment_id, i.paper_id) AS id, CASE WHEN i.payment_id IS NULL THEN 'issued' ELSE 'payment' END AS source,
               i.number AS instrument_number, coalesce(s.name, i.payee_name) AS partner_name,
               CASE WHEN i.payment_id IS NULL THEN ba.bank_name ELSE p.bank_name END AS bank_name,
               i.due_date, i.amount_centimes, (i.due_date - v_as_of)::integer AS days_until_due
          FROM app._issued_rows() i
          LEFT JOIN public.payments p ON (p.company_id, p.id) = (c, i.payment_id)
          LEFT JOIN public.suppliers s ON (s.company_id, s.id) = (c, p.supplier_id)
          LEFT JOIN public.bank_accounts ba ON (ba.company_id, ba.id) = (c, i.bank_account_id)
         WHERE i.kind = 'lcn' AND i.state = 'given' AND i.outcome IS NULL
           AND i.due_date BETWEEN v_as_of AND v_week_end
      )
      SELECT jsonb_build_object(
        'count', count(*)::int,
        'totalCentimes', coalesce(sum(r.amount_centimes), 0)::bigint,
        'items', coalesce(jsonb_agg(jsonb_build_object(
          'id', r.id,
          'source', r.source,
          'instrumentNumber', r.instrument_number,
          'partnerName', r.partner_name,
          'bankName', r.bank_name,
          'dueDate', r.due_date,
          'amountCentimes', r.amount_centimes,
          'daysUntilDue', r.days_until_due
        ) ORDER BY r.due_date, r.id), '[]'::jsonb)
      ) INTO v_out_lcn
      FROM out_rows r;
    END IF;

    IF v_can_in THEN
      WITH in_rows AS (
        SELECT p.id, 'payment'::text AS source, p.instrument_number, cu.name AS partner_name,
               p.bank_name, p.due_date, p.amount_centimes, (p.due_date - v_as_of)::integer AS days_until_due
          FROM public.payments p
          JOIN public.customers cu ON cu.company_id = p.company_id AND cu.id = p.customer_id
         WHERE p.company_id = c AND p.direction = 'in' AND p.method = 'lcn'
           AND p.status IN ('recorded', 'deposited')
           AND p.due_date BETWEEN v_as_of AND v_week_end
      )
      SELECT jsonb_build_object(
        'count', count(*)::int,
        'totalCentimes', coalesce(sum(r.amount_centimes), 0)::bigint,
        'items', coalesce(jsonb_agg(jsonb_build_object(
          'id', r.id,
          'source', r.source,
          'instrumentNumber', r.instrument_number,
          'partnerName', r.partner_name,
          'bankName', r.bank_name,
          'dueDate', r.due_date,
          'amountCentimes', r.amount_centimes,
          'daysUntilDue', r.days_until_due
        ) ORDER BY r.due_date, r.id), '[]'::jsonb)
      ) INTO v_in_lcn
      FROM in_rows r;
    END IF;

    IF v_can_out THEN
      -- Cheques in circulation: the header and the list read the same rows (1596), a cheque with a payment counts once.
      -- Read once, per bank account (none for a payment without a paper): the total is their sum.
      WITH circ_agg AS (
        SELECT i.bank_account_id, count(*) AS cnt, sum(i.amount_centimes) AS amt
          FROM app._issued_rows() i
         WHERE i.kind = 'cheque' AND i.state = 'given' AND i.outcome IS NULL
         GROUP BY i.bank_account_id
      )
      SELECT coalesce(sum(g.cnt), 0)::int, coalesce(sum(g.amt), 0)::bigint,
             coalesce(jsonb_object_agg(g.bank_account_id, jsonb_build_array(g.cnt, g.amt)) FILTER (WHERE g.bank_account_id IS NOT NULL), '{}'::jsonb)
        INTO v_circ_count, v_circ_centimes, v_circ_accounts
        FROM circ_agg g;

      IF v_can_cash THEN
        SELECT d.bank_centimes, d.bank_as_of
          INTO v_bank_centimes, v_bank_as_of
          FROM app.cash_position_detail() d;

        WITH acc_rows AS (
          SELECT a.id AS bank_account_id, a.label, a.bank_name,
                 s.closing_centimes AS balance_centimes, s.period_end AS balance_as_of,
                 coalesce((v_circ_accounts -> a.id::text ->> 0)::int, 0) AS circ_count,
                 coalesce((v_circ_accounts -> a.id::text ->> 1)::bigint, 0) AS circ_centimes
            FROM public.bank_accounts a
            LEFT JOIN LATERAL (
              SELECT b.period_end, b.closing_centimes
                FROM public.bank_statements b
               WHERE b.company_id = a.company_id AND b.account_id = a.id AND b.status IN ('balanced', 'reconciled')
               ORDER BY b.period_end DESC, b.created_at DESC, b.id DESC LIMIT 1
            ) s ON true
           WHERE a.company_id = c AND a.active
        )
        SELECT coalesce(jsonb_agg(jsonb_build_object(
          'bankAccountId', r.bank_account_id,
          'label', r.label,
          'bankName', r.bank_name,
          'balanceCentimes', r.balance_centimes,
          'balanceAsOf', r.balance_as_of,
          'inCirculationCount', r.circ_count,
          'inCirculationCentimes', r.circ_centimes,
          'projectedBalanceCentimes', CASE WHEN r.balance_centimes IS NOT NULL THEN r.balance_centimes - r.circ_centimes END,
          'threatensBalance', (r.balance_centimes IS NOT NULL AND r.circ_centimes > 0 AND r.circ_centimes > r.balance_centimes)
        ) ORDER BY lower(r.label), r.bank_account_id), '[]'::jsonb)
          INTO v_accounts
          FROM acc_rows r;
      END IF;

      IF v_bank_centimes IS NOT NULL THEN
        v_projected := v_bank_centimes - v_circ_centimes;
      END IF;

      v_level := CASE
        WHEN v_circ_centimes = 0 THEN 'ok'
        WHEN v_bank_centimes IS NULL THEN 'unknown_balance'
        WHEN v_circ_centimes > v_bank_centimes THEN 'danger'
        WHEN v_bank_centimes > 0 AND (v_bank_centimes - v_circ_centimes) * 5 < v_bank_centimes THEN 'warning'
        ELSE 'ok'
      END;

      v_circ := jsonb_build_object(
        'inCirculationCount', v_circ_count,
        'inCirculationCentimes', v_circ_centimes,
        'bankBalanceCentimes', v_bank_centimes,
        'bankBalanceAsOf', v_bank_as_of,
        'projectedBalanceCentimes', v_projected,
        'alertLevel', v_level,
        'accounts', v_accounts
      );
    END IF;

    RETURN jsonb_build_object(
      'asOf', v_as_of,
      'weekEnd', v_week_end,
      'lcnDueThisWeek', jsonb_build_object(
        'outgoing', v_out_lcn,
        'incoming', v_in_lcn
      ),
      'circulationVsBalance', v_circ
    );
  END
  $$;

ALTER FUNCTION app.cheques_alerts(date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.cheques_alerts(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cheques_alerts(date) TO app_user;
