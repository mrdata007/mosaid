-- 1241 (WIRING_AUDIT P1-2, MONEY): switching the books on carries in the payroll balances.
--
-- Before: app._ledger_carry_in carried customers, suppliers, stock, cash and cheques, then marked every event before the
-- books start 'before_start', payroll included. A company that ran payroll in Mosaid before switching its ledger on lost
-- what it still owed or was owed at the start: unpaid net wages (4432), CNSS/AMO (4441), CIMR (4443), the employees'
-- health insurance share (4445), IR (44525) and open salary advances (3431). Paying a pre-start wage or declaration
-- after the start then pushed the account to the wrong sign.
--
-- Now (lead decision: carry in, never refuse the activation):
--   * app._ledger_payroll_event_lines(company, start): new helper, the stored lines of the payroll events still pending
--     before the start (ledger_pay_run_events, ledger_payroll_settlement_events, ledger_occasional_payment_events: the
--     lines BY RULE KEY each payroll operation wrote when it happened, no employee id).
--   * app._ledger_carry_in, restated from 0329_settlement_journals_and_vat.sql:390: one more opening entry
--     'carry_in:payroll' (journal AN, at the start, against the opening_balance account through app._ledger_carry_post
--     like every other carry-in block). Account mapping = the live one: each key resolved by app._ledger_rule(company,
--     key), as app._ledger_lines_pay_run (0960_payroll_post.sql:208), app._ledger_from_pay_run
--     (1165_ledger_per_bank_account.sql:2353) and app._ledger_lines_occasional_payment (1165) do; defaults
--     0960_payroll_post.sql:58-62 and 0974_payroll_cimr_exempt_insurance.sql:64. A company without payroll events gets
--     exactly the entries it got before.
--   * app._ledger_ai_hidden_entries, restated from 1166_ledger_per_bank_reports.sql:66: the payroll carry-in entry (and
--     its correction below) is pay data: hidden whole from an AI caller, like a pay_run entry.
--   * app._ledger_checks_activation, restated from 0324_sales_vat_exemptions.sql:647: the opening_account (8900) row
--     leaves out the AI-hidden entries (the payroll carry-in's counter-line sits on 8900).
--   * app.ledger_activate, restated from 0730_cost_basis_switch_ledger_and_projects.sql:146: carry_in_totals leaves out
--     the AI-hidden entries for an AI caller (a person still sees the payroll lines in the dry run).
--   * app._ledger_checks_payroll, restated from 1035_payroll_c8_shared_hooks.sql:821: payroll_net_due and
--     payroll_advances_open count the carried-in balance in their expected figure (else they would show it as a diff).
--   * app._ledger_payroll_carry_reverse + two AFTER INSERT triggers: a run (or occasional payment) posted before the
--     start, carried in, then reversed after the activation still skips 'before_start' (unchanged, 1035 / 1165); its
--     carried balances are taken back by one correction entry 'carry_in:payroll_reverse' (journal OD, dated the day of
--     the reversal, never before the start), against the same opening_balance account. Without it the carried 4432 /
--     4441 / 44525 of a cancelled run would stay owed forever.
-- For a person, ledger_activate's dry run lists every carry-in line by account (carry_in_totals), the payroll ones included.

-- ---------------------------------------------------------------------------------------------
-- 1. The stored lines of the payroll events pending before the start
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app._ledger_payroll_event_lines(p_company uuid, p_start date) RETURNS TABLE (lines jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH ev AS MATERIALIZED (
      SELECT p.source_type, p.source_id, p.source_event
        FROM app._ledger_pending_events(p_company) p
       WHERE p.event_date < p_start AND p.source_type IN ('pay_run', 'occasional_payment')
    )
    SELECT x.lines FROM ev
      JOIN public.ledger_pay_run_events x
        ON x.company_id = p_company AND ev.source_type = 'pay_run' AND x.run_id = ev.source_id AND x.event = ev.source_event
    UNION ALL
    SELECT x.lines FROM ev
      JOIN public.ledger_payroll_settlement_events x
        ON x.company_id = p_company AND ev.source_type = 'pay_run' AND x.source_id = ev.source_id AND x.source_event = ev.source_event
    UNION ALL
    SELECT x.lines FROM ev
      JOIN public.ledger_occasional_payment_events x
        ON x.company_id = p_company AND ev.source_type = 'occasional_payment' AND x.payment_id = ev.source_id AND x.event = ev.source_event
  $$;
ALTER FUNCTION app._ledger_payroll_event_lines(uuid, date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_payroll_event_lines(uuid, date) FROM PUBLIC, app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Carry-in
-- ---------------------------------------------------------------------------------------------
-- Restated from 0329_settlement_journals_and_vat.sql:390; only the payroll block is new.
CREATE OR REPLACE FUNCTION app._ledger_carry_in(p_company uuid, p_start date) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_n     integer := 0;
    v_lines jsonb;
    v_id    uuid;
    b       record;
    v_acc   uuid;
    v_amt   bigint;
  BEGIN
    -- Customers and suppliers: the pure builders over the events before the start, partner-account lines only, netted.
    FOR b IN SELECT * FROM (VALUES ('customer', 'carry_in:customers', 'Report des soldes clients'),
                                   ('supplier', 'carry_in:suppliers', 'Report des soldes fournisseurs')) AS q (kind, event, label) LOOP
      WITH ev AS MATERIALIZED (
        SELECT p.source_type, p.source_id, p.source_event
          FROM app._ledger_pending_events(p_company) p
         WHERE p.event_date < p_start AND p.source_type IN ('invoice', 'invoice_holdback', 'supplier_invoice', 'payment', 'vat_withholding', 'fiscal_allocation')
      ), net AS (
        SELECT x.account_id, x.customer_id, x.supplier_id,
               sum(coalesce(x.debit, 0)) - sum(coalesce(x.credit, 0)) AS net
          FROM ev
          CROSS JOIN LATERAL app._ledger_event_lines(ev.source_type, ev.source_id, ev.source_event) j
          CROSS JOIN LATERAL jsonb_to_recordset(coalesce(j -> 'lines', '[]'::jsonb))
                 AS x (account_id uuid, debit bigint, credit bigint, customer_id uuid, supplier_id uuid)
          JOIN public.ledger_accounts a ON a.company_id = p_company AND a.id = x.account_id AND a.partner_kind = b.kind
         GROUP BY x.account_id, x.customer_id, x.supplier_id
        HAVING sum(coalesce(x.debit, 0)) - sum(coalesce(x.credit, 0)) <> 0
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object('account_id', n.account_id, 'debit', greatest(n.net, 0), 'credit', greatest(-n.net, 0),
                                                   'customer_id', n.customer_id, 'supplier_id', n.supplier_id, 'label', b.label)), '[]'::jsonb)
        INTO v_lines FROM net n;
      v_id := app._ledger_carry_post(p_company, p_start, b.event, b.label, v_lines);
      IF v_id IS NOT NULL THEN v_n := v_n + 1; END IF;
    END LOOP;

    -- Stock: the stored value of every movement before the start, per frozen nature, per stock account (the stock check at start - 1).
    SELECT coalesce(jsonb_agg(jsonb_build_object('account_id', s.account_id, 'debit', greatest(s.net, 0), 'credit', greatest(-s.net, 0),
                                                 'label', 'Report du stock')), '[]'::jsonb)
      INTO v_lines
      FROM (
        SELECT k.account_id, sum(k.net)::bigint AS net
          FROM (SELECT (app._ledger_rule(p_company, app._ledger_nature_key('stock_', v.nature))).account_id AS account_id, v.net
                  FROM (SELECT n.nature, sum(m.value_centimes)::bigint AS net
                          FROM public.stock_movements m
                          JOIN public.ledger_item_natures n ON n.company_id = m.company_id AND n.item_id = m.item_id
                         WHERE m.company_id = p_company AND app._casablanca_day(m.occurred_at) < p_start
                         GROUP BY n.nature) v) k
         GROUP BY k.account_id
        HAVING sum(k.net) <> 0
      ) s;
    v_id := app._ledger_carry_post(p_company, p_start, 'carry_in:stock', 'Report du stock', v_lines);
    IF v_id IS NOT NULL THEN v_n := v_n + 1; END IF;

    -- Cash: per box, the sum of its movements before the start.
    SELECT coalesce(jsonb_agg(jsonb_build_object('account_id', (app._ledger_rule(p_company, 'cash', 'cash_register', c.register_id)).account_id,
                                                 'debit', greatest(c.net, 0), 'credit', greatest(-c.net, 0),
                                                 'cash_register_id', c.register_id, 'label', 'Report de caisse')), '[]'::jsonb)
      INTO v_lines
      FROM (SELECT m.register_id, sum(m.amount_centimes)::bigint AS net
              FROM public.cash_movements m
             WHERE m.company_id = p_company AND m.occurred_on < p_start
             GROUP BY m.register_id
            HAVING sum(m.amount_centimes) <> 0) c;
    v_id := app._ledger_carry_post(p_company, p_start, 'carry_in:cash', 'Report de caisse', v_lines);
    IF v_id IS NOT NULL THEN v_n := v_n + 1; END IF;

    -- Cheques and LCN on their own (non partner) accounts: payments whose last status on start - 1 sits there.
    v_lines := '[]'::jsonb;
    FOR b IN
      SELECT * FROM (VALUES
        ('cheques_in_hand',   'in',  'cheque', ARRAY['recorded']::text[],               1),
        ('cheques_deposited', 'in',  'cheque', ARRAY['deposited']::text[],              1),
        ('notes_deposited',   'in',  'lcn',    ARRAY['deposited']::text[],              1),
        ('cheques_issued',    'out', 'cheque', ARRAY['recorded', 'deposited']::text[], -1)
      ) AS q (key, direction, method, statuses, sign)
    LOOP
      v_acc := (app._ledger_rule(p_company, b.key)).account_id;
      IF EXISTS (SELECT 1 FROM public.ledger_accounts a WHERE a.company_id = p_company AND a.id = v_acc AND a.partner_kind IS NOT NULL) THEN
        CONTINUE;   -- a partner account: its balance came with the partner lines
      END IF;
      IF b.key = 'cheques_issued' AND EXISTS (SELECT 1 FROM public.ledger_account_rules r WHERE r.company_id = p_company AND r.key = 'bank' AND r.account_id = v_acc) THEN
        CONTINUE;   -- pointed to the bank: nothing sits on its own account
      END IF;
      SELECT coalesce(sum(p.amount_centimes), 0)::bigint INTO v_amt
        FROM (SELECT DISTINCT ON (hh.payment_id) hh.payment_id, hh.status
                FROM public.payment_status_history hh
               WHERE hh.company_id = p_company AND hh.on_day < p_start
               ORDER BY hh.payment_id, hh.seq DESC) lst
        JOIN public.payments p ON p.company_id = p_company AND p.id = lst.payment_id
       WHERE p.direction = b.direction AND p.method::text = b.method AND lst.status::text = ANY (b.statuses);
      IF v_amt <> 0 THEN
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_acc,
          CASE WHEN b.sign > 0 THEN 'debit' ELSE 'credit' END, v_amt, 'label', 'Report des chèques et effets'));
      END IF;
    END LOOP;
    v_id := app._ledger_carry_post(p_company, p_start, 'carry_in:instruments', 'Report des chèques et effets', v_lines);
    IF v_id IS NOT NULL THEN v_n := v_n + 1; END IF;

    -- Payroll (1241): the payroll events before the start (pay runs and their reversals, their wage / CNSS / IR / CIMR
    -- payments, salary advances, occasional payments), from the lines each one stored BY RULE KEY when it happened,
    -- resolved with app._ledger_rule as the live posting does; only the lines on balance accounts (classes 1 to 4: 3431,
    -- 4432, 4441, 4443, 4445, 44525 by default), netted per account. Bank and cash lines stay out (the cash block above
    -- carries the boxes; the bank has no carry-in), expense lines too (the result before the start). Its own entry, which
    -- the AI wall hides whole.
    SELECT coalesce(jsonb_agg(jsonb_build_object('account_id', n.account_id, 'debit', greatest(n.net, 0), 'credit', greatest(-n.net, 0),
                                                 'label', 'Report des soldes de paie') ORDER BY a.code), '[]'::jsonb)
      INTO v_lines
      FROM (SELECT k.account_id, sum(k.net)::bigint AS net
              FROM (SELECT (app._ledger_rule(p_company, l.key)).account_id AS account_id,
                           coalesce(l.debit, 0) - coalesce(l.credit, 0) AS net
                      FROM app._ledger_payroll_event_lines(p_company, p_start) s
                      CROSS JOIN LATERAL jsonb_to_recordset(s.lines) AS l (key text, debit bigint, credit bigint, cash_register_id uuid)
                     WHERE l.key NOT IN ('bank', 'cash') AND l.cash_register_id IS NULL) k
             GROUP BY k.account_id) n
      JOIN public.ledger_accounts a ON a.company_id = p_company AND a.id = n.account_id
     WHERE n.net <> 0 AND left(a.code, 1) IN ('1', '2', '3', '4');
    v_id := app._ledger_carry_post(p_company, p_start, 'carry_in:payroll', 'Report des soldes de paie', v_lines);
    IF v_id IS NOT NULL THEN v_n := v_n + 1; END IF;

    -- Everything before the start is now handled: a row per event, so events_posted does not count it.
    INSERT INTO public.ledger_source_events (company_id, source_type, source_id, source_event, entry_id, reason)
    SELECT p_company, p.source_type, p.source_id, p.source_event, NULL, 'before_start'
      FROM app._ledger_pending_events(p_company) p
     WHERE p.event_date < p_start
    ON CONFLICT (company_id, source_type, source_id, source_event) DO NOTHING;
    RETURN v_n;
  END
  $$;
ALTER FUNCTION app._ledger_carry_in(uuid, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ledger_carry_in(uuid, date) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 3. AI wall
-- ---------------------------------------------------------------------------------------------
-- Restated from 1166_ledger_per_bank_reports.sql:66; one change: + the payroll carry-in entries (and anything reversing them).
CREATE OR REPLACE FUNCTION app._ledger_ai_hidden_entries(p_company uuid) RETURNS uuid[]
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
  BEGIN
    IF NOT app._payroll_ai_channel() OR c IS NULL OR p_company IS DISTINCT FROM c THEN
      RETURN '{}'::uuid[];
    END IF;
    RETURN coalesce((
      SELECT array_agg(DISTINCT h.id)
        FROM (
          SELECT e.id FROM public.ledger_entries e
           WHERE e.company_id = c AND e.source_type IN ('pay_run', 'occasional_payment')
          UNION ALL
          SELECT r.id FROM public.ledger_entries o
            JOIN public.ledger_entries r ON r.company_id = o.company_id AND r.reverses_id = o.id
           WHERE o.company_id = c AND o.source_type IN ('pay_run', 'occasional_payment')
          UNION ALL
          -- 1241: the payroll carry-in and its correction after a carried run is reversed, and anything reversing them.
          SELECT e.id FROM public.ledger_entries e
            LEFT JOIN public.ledger_entries o ON o.company_id = e.company_id AND o.id = e.reverses_id
           WHERE e.company_id = c
             AND ((e.source_type = 'ledger_carry_in' AND e.source_event IN ('carry_in:payroll', 'carry_in:payroll_reverse'))
                  OR (o.source_type = 'ledger_carry_in' AND o.source_event IN ('carry_in:payroll', 'carry_in:payroll_reverse')))
          UNION ALL
          SELECT e.id FROM public.ledger_entries e
            LEFT JOIN public.ledger_entries o ON o.company_id = e.company_id AND o.id = e.reverses_id
           WHERE e.company_id = c
             AND (e.origin IN ('closing', 'carry_forward') OR e.source_type = 'year_close' OR o.source_type = 'year_close')
             AND EXISTS (SELECT 1 FROM public.ledger_lines l
                          WHERE l.company_id = e.company_id AND l.entry_id = e.id
                            AND l.account_id IN (SELECT k.account_id FROM public.ledger_account_rules k
                                                  WHERE k.company_id = c AND (k.key LIKE 'payroll\_%' OR k.key = 'occasional_pay')
                                                 UNION
                                                 SELECT pl.account_id FROM public.ledger_entries pe
                                                   JOIN public.ledger_lines pl ON pl.company_id = pe.company_id AND pl.entry_id = pe.id
                                                  WHERE pe.company_id = c AND pe.source_type = 'pay_run'
                                                    AND pl.account_id NOT IN (
                                                      SELECT b.account_id FROM public.ledger_account_rules b
                                                       WHERE b.company_id = c AND b.key IN ('bank', 'cash')
                                                      UNION
                                                      SELECT a.id FROM public.ledger_accounts a
                                                       WHERE a.company_id = c AND a.code LIKE '5141%' AND a.code <> '51419'
                                                    )
                                                 UNION
                                                 SELECT pl.account_id FROM public.ledger_entries pe
                                                   JOIN public.ledger_lines pl ON pl.company_id = pe.company_id AND pl.entry_id = pe.id
                                                  WHERE pe.company_id = c AND pe.source_type = 'occasional_payment'
                                                    AND pl.account_id NOT IN (
                                                      SELECT b.account_id FROM public.ledger_account_rules b
                                                       WHERE b.company_id = c AND b.key = 'bank'
                                                      UNION
                                                      SELECT a.id FROM public.ledger_accounts a
                                                       WHERE a.company_id = c AND a.code LIKE '5141%' AND a.code <> '51419'
                                                    )))
        ) h), '{}'::uuid[]);
  END
  $$;
ALTER FUNCTION app._ledger_ai_hidden_entries(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_ai_hidden_entries(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._ledger_ai_hidden_entries(uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. Payroll checks
-- ---------------------------------------------------------------------------------------------
-- Restated from 1035_payroll_c8_shared_hooks.sql:821; one change: + the carried-in payroll balance in the expected figures.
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
      -- 1241: what the carry-in brought in (and its correction after a carried run was reversed).
      SELECT v_exp + coalesce(sum(l.credit_centimes - l.debit_centimes), 0) INTO v_exp
        FROM public.ledger_lines l
        JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
       WHERE l.company_id = v_company AND e.source_type = 'ledger_carry_in'
         AND e.source_event IN ('carry_in:payroll', 'carry_in:payroll_reverse') AND (p_as_of IS NULL OR l.entry_date <= p_as_of)
         AND l.account_id IN (SELECT r.account_id FROM public.ledger_account_rules r WHERE r.company_id = v_company AND r.key = 'payroll_net');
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
      -- 1241: what the carry-in brought in (and its correction after a carried run was reversed).
      SELECT v_exp + coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_exp
        FROM public.ledger_lines l
        JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
       WHERE l.company_id = v_company AND e.source_type = 'ledger_carry_in'
         AND e.source_event IN ('carry_in:payroll', 'carry_in:payroll_reverse') AND (p_as_of IS NULL OR l.entry_date <= p_as_of)
         AND l.account_id IN (SELECT r.account_id FROM public.ledger_account_rules r WHERE r.company_id = v_company AND r.key = 'payroll_advances');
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

-- ---------------------------------------------------------------------------------------------
-- 5. A carried-in run (or occasional payment) reversed after the activation
-- ---------------------------------------------------------------------------------------------
-- The reversal still writes its stored mirror row and skips 'before_start' (payroll_run_reverse_once 1035,
-- payroll_occasional_reverse_once 1165: unchanged). When the post it reverses was carried in by 1241 (its post row is a
-- before_start skip and the company has a 'carry_in:payroll' entry), the mirror's balance-account lines are posted, the
-- same filter and mapping as the carry-in, against the opening_balance account: journal OD, the day of the reversal (never
-- before the start), source ledger_carry_in / the run / 'carry_in:payroll_reverse' (hidden from AI with the carry-in).
-- A reversal written before the activation is in the carry-in itself (books_start still empty here): nothing to do.
CREATE FUNCTION app._ledger_payroll_carry_reverse() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_type  text := CASE TG_TABLE_NAME WHEN 'ledger_pay_run_events' THEN 'pay_run' ELSE 'occasional_payment' END;
    v_id    uuid := coalesce(to_jsonb(NEW) ->> 'run_id', to_jsonb(NEW) ->> 'payment_id')::uuid;
    v_set   public.ledger_settings;
    v_lines jsonb;
    v_net   bigint;
    v_open  uuid;
    v_day   date;
  BEGIN
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = NEW.company_id;
    IF NOT FOUND OR v_set.books_start IS NULL OR NEW.event_date >= v_set.books_start THEN
      RETURN NULL;
    END IF;
    -- "A carry_in:payroll entry exists" stands for "this run was carried in by 1241": a reversible run is unpaid
    -- (payments_exist refuses otherwise), so its post always leaves a non-zero 4432 line in the carry-in.
    IF NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                    WHERE ev.company_id = NEW.company_id AND ev.source_type = v_type AND ev.source_id = v_id
                      AND ev.source_event = 'post' AND ev.reason = 'before_start' AND ev.entry_id IS NULL)
       OR NOT EXISTS (SELECT 1 FROM public.ledger_entries e
                       WHERE e.company_id = NEW.company_id AND e.source_type = 'ledger_carry_in'
                         AND e.source_id = NEW.company_id AND e.source_event = 'carry_in:payroll') THEN
      RETURN NULL;
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('account_id', n.account_id, 'debit', greatest(n.net, 0), 'credit', greatest(-n.net, 0),
                                                 'label', 'Report de paie annulé') ORDER BY a.code), '[]'::jsonb)
      INTO v_lines
      FROM (SELECT k.account_id, sum(k.net)::bigint AS net
              FROM (SELECT (app._ledger_rule(NEW.company_id, l.key)).account_id AS account_id,
                           coalesce(l.debit, 0) - coalesce(l.credit, 0) AS net
                      FROM jsonb_to_recordset(NEW.lines) AS l (key text, debit bigint, credit bigint, cash_register_id uuid)
                     WHERE l.key NOT IN ('bank', 'cash') AND l.cash_register_id IS NULL) k
             GROUP BY k.account_id) n
      JOIN public.ledger_accounts a ON a.company_id = NEW.company_id AND a.id = n.account_id
     WHERE n.net <> 0 AND left(a.code, 1) IN ('1', '2', '3', '4');
    IF jsonb_array_length(v_lines) = 0 THEN
      RETURN NULL;
    END IF;
    SELECT coalesce(sum(coalesce(x.debit, 0) - coalesce(x.credit, 0)), 0) INTO v_net
      FROM jsonb_to_recordset(v_lines) AS x (debit bigint, credit bigint);
    v_open := (app._ledger_rule(NEW.company_id, 'opening_balance')).account_id;
    IF v_net > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_open, 'credit', v_net, 'label', 'Report de paie annulé'));
    ELSIF v_net < 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_open, 'debit', -v_net, 'label', 'Report de paie annulé'));
    END IF;
    -- 'slide': a locked month moves the correction to the first open day, so it never blocks a reversal that main allows.
    v_day := greatest(v_set.books_start, app.today());
    PERFORM app._ledger_post(NEW.company_id, 'OD', v_day, v_day, 'auto', 'ledger_carry_in', v_id, 'carry_in:payroll_reverse',
                             left('Report de paie annulé : ' || NEW.label, 200), v_lines, 'slide');
    RETURN NULL;
  END
  $$;
ALTER FUNCTION app._ledger_payroll_carry_reverse() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_payroll_carry_reverse() FROM PUBLIC, app_user;

CREATE TRIGGER ledger_pay_run_events_carry_reverse AFTER INSERT ON public.ledger_pay_run_events
  FOR EACH ROW WHEN (NEW.event = 'reverse') EXECUTE FUNCTION app._ledger_payroll_carry_reverse();
CREATE TRIGGER ledger_occasional_payment_events_carry_reverse AFTER INSERT ON public.ledger_occasional_payment_events
  FOR EACH ROW WHEN (NEW.event = 'reverse') EXECUTE FUNCTION app._ledger_payroll_carry_reverse();

-- ---------------------------------------------------------------------------------------------
-- 6. Activation checks: the 8900 row behind the AI wall
-- ---------------------------------------------------------------------------------------------
-- Restated from 0324_sales_vat_exemptions.sql:647; one change: the opening_account sum leaves out the entries an AI
-- caller never sees (the payroll carry-in puts its counter-line on 8900: the raw sum minus the trial balance would give
-- the pay back). A person gets '{}' from the rule: nothing changes for people.
-- Guarded like 0730 / 0960: only once 0324 is applied (its body calls app._ledger_sales_vat_history, made by 0324; the
-- pre-0324 upgrade test builds a database without 0324 and applies it last).
DO $wall$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '0324') THEN RETURN; END IF;
  EXECUTE $ddl$
CREATE OR REPLACE FUNCTION app._ledger_checks_activation(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_set     public.ledger_settings;
    v_n       bigint;
    v_bal     bigint;
    v_open    uuid;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR v_set.books_start IS NULL THEN
      RETURN;
    END IF;
    SELECT count(*) INTO v_n FROM app._ledger_pending_events(v_company) p WHERE p_as_of IS NULL OR p.event_date <= p_as_of;
    RETURN QUERY SELECT 'events_posted'::text, 'Documents sans écriture ni raison de saut'::text, 0::bigint, v_n, v_n, true;
    v_open := (app._ledger_rule(v_company, 'opening_balance')).account_id;
    SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::bigint INTO v_bal
      FROM public.ledger_lines l WHERE l.company_id = v_company AND l.account_id = v_open AND (p_as_of IS NULL OR l.entry_date <= p_as_of)
       AND l.entry_id <> ALL (app._ledger_ai_hidden_entries(v_company));
    RETURN QUERY SELECT 'opening_account'::text, 'Bilan d''ouverture déséquilibré (compte 8900)'::text, 0::bigint, v_bal, v_bal, false;
    RETURN QUERY
      SELECT 'vat_exemption_history_ambiguous:' || h.line_id::text,
             format('Justificatif de TVA manquant sur la facture %s, ligne %s', h.invoice_id, h.line_position),
             0::bigint, h.ht_centimes, h.ht_centimes, false
        FROM app._ledger_sales_vat_history(v_company,v_set.books_start,p_as_of) h
       WHERE NOT h.out_of_scope;
  END
  $$;
  $ddl$;
  EXECUTE 'ALTER FUNCTION app._ledger_checks_activation(date) OWNER TO app_owner';
  EXECUTE 'REVOKE EXECUTE ON FUNCTION app._ledger_checks_activation(date) FROM PUBLIC';
  EXECUTE 'GRANT EXECUTE ON FUNCTION app._ledger_checks_activation(date) TO app_user';
END
$wall$;

-- ---------------------------------------------------------------------------------------------
-- 7. Activation: the carried-in totals behind the AI wall
-- ---------------------------------------------------------------------------------------------
-- Restated from 0730_cost_basis_switch_ledger_and_projects.sql:146; one change: carry_in_totals leaves out the entries an
-- AI caller never sees (the payroll carry-in), so a dry run by an AI channel or a connector lists no payroll account. A
-- person gets every line as before. The stored ledger_activations.result keeps what the caller got; no registry op
-- returns it or its audit row (ledger.ts reads the table only for EXISTS; no op reads audit_log for this table).
CREATE OR REPLACE FUNCTION app.ledger_activate(p_books_start date, p_recovers_vat boolean, p_dry_run boolean DEFAULT false) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company  uuid;
    v_set      public.ledger_settings;
    v_basis    text;
    v_t0       timestamptz := clock_timestamp();
    v_carry    integer := 0;
    v_replayed integer := 0;
    v_totals   jsonb := '[]'::jsonb;
    v_all      jsonb;
    v_bad      jsonb;
    v_ok       boolean;
    v_res      jsonb;
    v_ms       bigint;
    v_id       uuid;
  BEGIN
    PERFORM app.require_permission('periods.close');
    v_company := app.require_owner();
    IF p_books_start IS NULL OR p_recovers_vat IS NULL OR p_dry_run IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF extract(day FROM p_books_start) <> 1 OR p_books_start > app.today() OR p_books_start < DATE '2000-01-01' THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    -- First lock: the company row FOR NO KEY UPDATE (0730 / W3-A5: serializes with set_company_cost_basis_once
    -- and switch_cost_basis_to_ht without blocking FK FOR KEY SHARE checks on concurrent company inserts),
    -- then the company's ledger_settings switch row.
    PERFORM 1 FROM public.companies c WHERE c.id = v_company FOR NO KEY UPDATE;
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_set.live THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF EXISTS (SELECT 1 FROM public.ledger_activations a WHERE a.company_id = v_company) THEN
      RAISE EXCEPTION 'invalid_transition';   -- paused: switch back on with ledger_resume_once
    END IF;
    SELECT c.cost_basis::text INTO v_basis FROM public.companies c WHERE c.id = v_company;
    IF v_basis = 'ttc' AND (p_recovers_vat OR EXISTS (SELECT 1 FROM public.invoices i
                                                       WHERE i.company_id = v_company AND i.status = 'posted' AND i.vat_centimes > 0)) THEN
      RAISE EXCEPTION 'basis_conflict';
    END IF;
    -- Enforce CLI-only activation BEFORE any fiscal-year, carry-in or replay work (D6 / Finding 5).
    IF coalesce(current_setting('app.ledger_cli', true), '') <> 'on'
       AND app._ledger_requires_cli_activation(v_company, p_books_start) THEN
      RAISE EXCEPTION 'ledger_cli_required';
    END IF;

    BEGIN
      -- books start + live first: the posters and the checks read both; a dry run rolls all of this back.
      UPDATE public.ledger_settings s SET books_start = p_books_start, live = true, live_at = now(), updated_at = now()
       WHERE s.company_id = v_company;
      -- Step 2: freeze the nature of every item that has movements; the fiscal years from the start to the next one.
      PERFORM app._item_nature(x.item_id)
        FROM (SELECT DISTINCT m.item_id FROM public.stock_movements m WHERE m.company_id = v_company) x;
      PERFORM app._ledger_ensure_period(v_company, p_books_start);
      PERFORM app._ledger_ensure_period(v_company, (p_books_start + interval '1 year')::date);
      -- Steps 3 and 4.
      v_carry := app._ledger_carry_in(v_company, p_books_start);
      SELECT coalesce(jsonb_agg(jsonb_build_object('account', q.code, 'name', q.name, 'debit', q.dr, 'credit', q.cr) ORDER BY q.code), '[]'::jsonb) INTO v_totals
        FROM (SELECT a.code, a.name, sum(l.debit_centimes)::bigint AS dr, sum(l.credit_centimes)::bigint AS cr
                FROM public.ledger_lines l
                JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
                JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
               WHERE l.company_id = v_company AND e.source_type = 'ledger_carry_in'
                 AND l.entry_id <> ALL (app._ledger_ai_hidden_entries(v_company))
               GROUP BY a.code, a.name) q;
      v_replayed := app._ledger_replay(v_company, p_books_start);
      -- Step 5.
      SELECT c.p_all, c.p_bad INTO v_all, v_bad FROM app._ledger_checks_json() c;
      v_ok := jsonb_array_length(v_bad) = 0;
      v_res := jsonb_build_object('ok', v_ok, 'dry_run', p_dry_run, 'books_start', p_books_start,
                                  'carry_in_entries', v_carry, 'carry_in_totals', v_totals, 'events_replayed', v_replayed,
                                  'checks', v_all, 'diffs', v_bad);
      IF p_dry_run THEN
        RAISE EXCEPTION 'dry run' USING ERRCODE = 'P0A01';
      END IF;
    EXCEPTION WHEN SQLSTATE 'P0A01' THEN
      NULL;   -- the sub-transaction is rolled back; v_res keeps its value
    END;

    v_ms := round(extract(epoch FROM clock_timestamp() - v_t0) * 1000)::bigint;
    IF p_dry_run THEN
      -- D6: a dry run exceeding 10 s classifies the dossier as CLI-only for subsequent HTTP calls.
      IF v_ms > 10000 THEN
        UPDATE public.ledger_settings s SET cli_activation_required = true, updated_at = now()
         WHERE s.company_id = v_company;
      END IF;
      RETURN v_res || jsonb_build_object('ms', v_ms);
    END IF;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL = (SELECT string_agg(d ->> 'code', ', ') FROM jsonb_array_elements(v_bad) d);
    END IF;
    v_res := v_res || jsonb_build_object('ms', v_ms);
    INSERT INTO public.ledger_activations (company_id, books_start, recovers_vat, result, by)
    VALUES (v_company, p_books_start, p_recovers_vat, v_res, app.current_user_id())
    RETURNING id INTO v_id;
    RETURN v_res || jsonb_build_object('activation_id', v_id);
  END
  $$;
ALTER FUNCTION app.ledger_activate(date, boolean, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.ledger_activate(date, boolean, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ledger_activate(date, boolean, boolean) TO app_user;
