-- W4-4: the ledger side of occasional payments (1030): confirm (number, signed rate, posting) and reverse.
--
-- POSTING (one entry per confirmed payment, no name: label "Paiement occasionnel OCC-YYYY-NNNN"):
--   Dr occasional_pay  gross     NEW rule key, default 61351 "Rémunérations du personnel occasionnel" (CGNC, class 6135
--                                "Rémunérations du personnel extérieur à l'entreprise"; db/data/cgnc.csv). Allowed class
--                                6135 only: art. 58-II-C pay is salary-type income, never fees (6136 Honoraires belong to
--                                independents, art. 45 bis, not this flow; Fable W4-4 review). [Verify]
--   Cr payroll_ir      withheld  the existing key (0960), 44525 "Etat, PTS et PSN": the IR withheld, owed to the DGI.
--   Cr bank            net       the existing key, 5141 (virement only, 1030). Bank payments post directly and are matched
--                                to statements later (payroll spec §4.5). Cheque and cash are refused (1030).
--   Journal BQ (a bank payment), origin auto, source type occasional_payment, events post / reverse, dated the payment
--   date, late = refuse (a locked month refuses; never slides). A rate of 0 % leaves the 44525 line out.
--   Ledger off or paused: nothing posts; the lines wait in ledger_occasional_payment_events (by rule key, no person, the
--   0959 pattern) and the replay (activation / resume) writes them: _ledger_pending_events and _ledger_event_post are
--   restated with the occasional_payment branch.
--
-- CONFIRM (app.payroll_occasional_confirm_once, payroll.pay; PIN at the API like supplier_payments.record): the draft row
-- FOR UPDATE; the SIGNED legal row of the payment date (parameter_missing / rate_unverified), the amounts computed again
-- from it (a draft made with an unsigned row of the same date gives the same figures: legal rows are immutable); the
-- ledger month open (period_locked / year_closed, live or paused, the 0960 rule); the number OCC-YYYY-NNNN (gap-free
-- counter occasional_payment, year of the payment date); the event row, the entry when live; status valide.
-- REVERSE (app.payroll_occasional_reverse_once, owner only; PIN at the API): a reason; the month of the payment open; the
-- mirror entry (app._ledger_reverse_entry), the number stays used, status annule. A payment confirmed before the books
-- start (carried in as before_start) reverses with the same skip (0960 rule).
--
-- AI WALL: an occasional payment is one person's pay. Its entry is hidden whole from AI channels and connectors, like a
-- pay run (0971): app._ledger_ai_hidden_entries restated (+ source occasional_payment, its reversals, and year-close
-- entries carrying a line on the occasional_pay account or on any non-bank account such an entry used). The bank line
-- of a hidden entry would show in the "bank vs typed balance" information row of the checks: that row is left out for
-- an AI caller of a company that has occasional payments (app._ledger_checks_treasury restated).
--
-- Restated (copied from the migration APPLIED LAST that defines each; one change each, said at the function):
--   app._ledger_pending_events(uuid)            0960_payroll_post.sql:318  + the occasional_payment events
--   app._ledger_event_post(text, uuid, text)    0960_payroll_post.sql:374  + the occasional_payment branch
--   app._ledger_ai_hidden_entries(uuid)         0971_ledger_ai_payroll_wall.sql:42  + occasional_payment
--   app._ledger_checks_treasury(date)           0305_ledger_post_treasury.sql:538  bank_vs_typed hidden from AI (above)
--   ledger_account_rules_key_check              0974_payroll_cimr_exempt_insurance.sql:68  + occasional_pay (keeps payroll_insurance)
-- A later migration that restates any of them must keep these branches (app._ledger_occasional_wired() makes confirm
-- and reverse refuse with invalid_event / ledger_upgrade_pending if the replay loses its branch).

-- ---------------------------------------------------------------------------------------------
-- 1. The rule key (account numbers are data)
-- ---------------------------------------------------------------------------------------------
-- Same guard as 0730 / 0960: only once 0329 is installed (0329 restates the CHECK without later keys).
DO $key$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '0329') THEN RETURN; END IF;
  INSERT INTO public.ledger_rule_defaults (key, code, allowed_prefixes) VALUES ('occasional_pay', '61351', '{6135}')
  ON CONFLICT (key) DO NOTHING;

  -- Restated from 0974_payroll_cimr_exempt_insurance.sql:68 (applied last; keeps payroll_insurance; + the key occasional_pay).
  ALTER TABLE public.ledger_account_rules
    DROP CONSTRAINT ledger_account_rules_key_check,
    ADD CONSTRAINT ledger_account_rules_key_check CHECK (key IN (
      'customers', 'customer_notes', 'customer_holdbacks', 'suppliers', 'supplier_notes', 'supplier_accruals',
      'customer_advances', 'supplier_advances',
      'vat_collected', 'vat_deductible', 'vat_deductible_assets', 'vat_due', 'vat_credit', 'vat_withheld', 'vat_on_advances',
      'vat_withholding_payable', 'vat_lost_charge',
      'bank', 'cash', 'cheques_in_hand', 'cheques_deposited', 'notes_deposited', 'cheques_issued',
      'sales_goods', 'sales_finished', 'sales_no_item', 'sales_discount_goods', 'sales_discount_other',
      'purchase_discount_goods', 'purchase_discount_materials', 'purchase_goods', 'purchase_raw', 'purchase_consumable',
      'purchase_packaging', 'purchase_no_item',
      'stock_goods', 'stock_raw', 'stock_consumable', 'stock_packaging', 'stock_finished',
      'var_goods', 'var_raw', 'var_consumable', 'var_packaging', 'var_finished',
      'stock_correction_prior_years',
      'expense_default', 'contract_penalties', 'holdback_other', 'cash_shortage', 'cash_surplus',
      'opening_balance', 'result_profit', 'result_loss',
      'payroll_wages', 'payroll_bonuses', 'payroll_allowances', 'payroll_social_employer', 'payroll_family_allowances', 'payroll_tfp',
      'payroll_retirement_employer', 'payroll_net', 'payroll_cnss', 'payroll_retirement', 'payroll_ir', 'payroll_advances',
      'payroll_insurance',
      'occasional_pay'));

  -- Existing companies (new ones are seeded from ledger_rule_defaults by the 0302 company trigger).
  INSERT INTO public.ledger_account_rules (company_id, key, account_id, from_seed)
  SELECT a.company_id, d.key, a.id, true
    FROM public.ledger_rule_defaults d
    JOIN public.ledger_accounts a ON a.code = d.code AND a.active AND NOT a.is_group
   WHERE d.key = 'occasional_pay'
  ON CONFLICT DO NOTHING;
END
$key$;

-- ---------------------------------------------------------------------------------------------
-- 2. ledger_occasional_payment_events: the entry of a confirmed (or reversed) payment, ledger side (0959 pattern)
-- ---------------------------------------------------------------------------------------------
-- One row per payment and event: the date, the label (number, no name) and the lines BY RULE KEY; accounts resolved when
-- the entry is written. Append-only. RLS on with a ledger.view policy, NO grant to app_user: only the ledger's definer
-- functions (posting, replay, checks) read it.
CREATE TABLE public.ledger_occasional_payment_events (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  payment_id uuid NOT NULL,
  event text NOT NULL CHECK (event IN ('post', 'reverse')),
  event_date date NOT NULL,
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 200),
  lines jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) >= 1),
  total_centimes bigint NOT NULL CHECK (total_centimes >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, payment_id, event),
  UNIQUE (payment_id, event)
);
ALTER TABLE public.ledger_occasional_payment_events OWNER TO app_owner;
ALTER TABLE public.ledger_occasional_payment_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY ledger_occasional_payment_events_select ON public.ledger_occasional_payment_events FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
REVOKE ALL ON public.ledger_occasional_payment_events FROM PUBLIC, app_user;
CREATE TRIGGER ledger_occasional_payment_events_immutable BEFORE UPDATE OR DELETE ON public.ledger_occasional_payment_events
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_immutable();
CREATE TRIGGER ledger_occasional_payment_events_no_truncate BEFORE TRUNCATE ON public.ledger_occasional_payment_events
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_ledger_immutable();

-- ---------------------------------------------------------------------------------------------
-- 3. Ledger side: the builder and the poster of an occasional_payment event (no payroll table read)
-- ---------------------------------------------------------------------------------------------
-- Same shape as app._ledger_lines_pay_run (0960); journal BQ.
CREATE FUNCTION app._ledger_lines_occasional_payment(p_payment uuid, p_event text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  e public.ledger_occasional_payment_events;
  v_lines jsonb;
BEGIN
  SELECT * INTO e FROM public.ledger_occasional_payment_events x WHERE x.payment_id = p_payment AND x.event = p_event;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('account_id', (app._ledger_rule(e.company_id, l.key)).account_id,
                                      'debit', l.debit, 'credit', l.credit, 'label', e.label) ORDER BY el.n)
    INTO v_lines
    FROM jsonb_array_elements(e.lines) WITH ORDINALITY AS el (elem, n),
         LATERAL jsonb_to_record(el.elem) AS l (key text, debit bigint, credit bigint);
  RETURN jsonb_build_object('journal', 'BQ', 'date', e.event_date, 'doc_date', e.event_date, 'origin', 'auto', 'late', 'refuse',
                            'label', e.label, 'lines', v_lines);
END $$;

-- Same steps as app._ledger_from_pay_run (0960): post through app._ledger_post; reverse = the mirror of the post's entry
-- after the same checks a posting has; the post left no entry: a skip row; no post row at all: the stored mirror lines.
CREATE FUNCTION app._ledger_from_occasional_payment(p_payment uuid, p_event text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  e public.ledger_occasional_payment_events;
  v jsonb;
  v_set public.ledger_settings;
  v_orig uuid;
  v_found boolean;
  v_pstatus text;
  v_ystatus text;
BEGIN
  IF p_event NOT IN ('post', 'reverse') THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  SELECT * INTO e FROM public.ledger_occasional_payment_events x WHERE x.payment_id = p_payment AND x.event = p_event;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF p_event = 'post' THEN
    v := app._ledger_lines_occasional_payment(p_payment, 'post');
    RETURN app._ledger_post(e.company_id, v ->> 'journal', (v ->> 'date')::date, (v ->> 'doc_date')::date, v ->> 'origin',
                            'occasional_payment', p_payment, 'post', v ->> 'label', v -> 'lines', v ->> 'late');
  END IF;
  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = e.company_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ledger_source_events ev WHERE ev.company_id = e.company_id AND ev.source_type = 'occasional_payment'
                AND ev.source_id = p_payment AND ev.source_event = 'reverse') THEN
    RETURN (SELECT ev.entry_id FROM public.ledger_source_events ev WHERE ev.company_id = e.company_id
               AND ev.source_type = 'occasional_payment' AND ev.source_id = p_payment AND ev.source_event = 'reverse');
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
   WHERE ev.company_id = e.company_id AND ev.source_type = 'occasional_payment' AND ev.source_id = p_payment AND ev.source_event = 'post';
  IF v_orig IS NOT NULL THEN
    RETURN app._ledger_reverse_entry(e.company_id, v_orig, 'occasional_payment', p_payment, 'reverse', e.label, false);
  END IF;
  IF coalesce(v_found, false) THEN
    PERFORM app._ledger_skip(e.company_id, 'occasional_payment', p_payment, 'reverse', 'zero');
    RETURN NULL;
  END IF;
  v := app._ledger_lines_occasional_payment(p_payment, 'reverse');
  RETURN app._ledger_post(e.company_id, v ->> 'journal', (v ->> 'date')::date, (v ->> 'doc_date')::date, v ->> 'origin',
                          'occasional_payment', p_payment, 'reverse', v ->> 'label', v -> 'lines', v ->> 'late');
END $$;

ALTER FUNCTION app._ledger_lines_occasional_payment(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app._ledger_from_occasional_payment(uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_lines_occasional_payment(uuid, text), app._ledger_from_occasional_payment(uuid, text)
  FROM PUBLIC, app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. Replay: occasional_payment events are sources like any other (restated from 0960, see the header)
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
        -- W4-4 (1031): a confirmed occasional payment and its reversal (lines kept in ledger_occasional_payment_events).
        SELECT 'occasional_payment', op.payment_id, op.event, op.event_date, CASE op.event WHEN 'post' THEN 0 ELSE 1 END, op.created_at, 0
          FROM public.ledger_occasional_payment_events op WHERE op.company_id = p_company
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
    ELSIF p_type = 'occasional_payment' THEN
      PERFORM app._ledger_from_occasional_payment(p_id, p_event);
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

-- True when the replay knows occasional payments (both functions carry the occasional_payment branch of this file).
CREATE FUNCTION app._ledger_occasional_wired() RETURNS boolean
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
BEGIN
  RETURN position('''occasional_payment''' IN pg_get_functiondef('app._ledger_pending_events(uuid)'::regprocedure)) > 0
     AND position('''occasional_payment''' IN pg_get_functiondef('app._ledger_event_post(text,uuid,text)'::regprocedure)) > 0;
END $$;
ALTER FUNCTION app._ledger_occasional_wired() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_occasional_wired() FROM PUBLIC, app_user;

-- ---------------------------------------------------------------------------------------------
-- 5. Confirm (payroll.pay; PIN at the API)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.payroll_occasional_confirm_once(p_event uuid, p_payment uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'occasional_payment_confirm';
  h text;
  v uuid;
  p public.occasional_payments;
  v_rate public.legal_parameters;
  v_bp integer;
  a record;
  v_set public.ledger_settings;
  v_pstatus text;
  v_ystatus text;
  v_year integer;
  v_no integer;
  v_number text;
  v_label text;
  v_lines jsonb;
  v_entry uuid;
BEGIN
  PERFORM app._payroll_guard('payroll.pay');
  IF NOT app._ledger_occasional_wired() THEN
    RAISE EXCEPTION 'invalid_event' USING DETAIL = 'ledger_upgrade_pending';
  END IF;
  IF p_payment IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_payment)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  SELECT * INTO p FROM public.occasional_payments x WHERE x.company_id = c AND x.id = p_payment FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF p.status IN ('valide', 'annule') THEN
    RAISE EXCEPTION 'already_decided';
  END IF;

  -- The signed legal row of the payment date, and the amounts from it.
  v_rate := app._payroll_occasional_rate(p.paid_on, true);
  v_bp := (v_rate.value ->> 'rate_bp')::integer;
  SELECT x.withholding, x.net INTO a FROM app._payroll_occasional_amounts(p.gross_centimes, v_bp) x;

  -- The three accounts exist now (rule_missing), live or not: a ledger resumed later never meets a missing rule.
  PERFORM app._ledger_rule(c, 'occasional_pay');
  PERFORM app._ledger_rule(c, 'payroll_ir');
  PERFORM app._ledger_rule(c, 'bank');

  -- The ledger month: never before the books start, never a locked month or a closed year (live or paused).
  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = c FOR SHARE;
  IF v_set.books_start IS NOT NULL AND p.paid_on < v_set.books_start THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT fp.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods fp JOIN public.fiscal_years y ON y.company_id = fp.company_id AND y.id = fp.fiscal_year_id
   WHERE fp.company_id = c AND p.paid_on BETWEEN fp.start_date AND fp.end_date;
  IF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS NOT NULL AND v_pstatus <> 'open' THEN
    RAISE EXCEPTION 'period_locked';
  END IF;

  v_year := extract(year FROM p.paid_on)::integer;
  v_no := app.next_document_number(c, 'occasional_payment', v_year);
  v_number := 'OCC-' || v_year::text || '-' || lpad(v_no::text, greatest(4, length(v_no::text)), '0');
  v_label := 'Paiement occasionnel ' || v_number;
  -- Debits first, then credits; a zero withholding leaves its line out.
  v_lines := jsonb_build_array(jsonb_build_object('key', 'occasional_pay', 'debit', p.gross_centimes, 'credit', 0));
  IF a.withholding > 0 THEN
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('key', 'payroll_ir', 'debit', 0, 'credit', a.withholding));
  END IF;
  IF a.net > 0 THEN
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('key', 'bank', 'debit', 0, 'credit', a.net));
  END IF;
  INSERT INTO public.ledger_occasional_payment_events (company_id, payment_id, event, event_date, label, lines, total_centimes)
  VALUES (c, p_payment, 'post', p.paid_on, v_label, v_lines, p.gross_centimes);
  IF coalesce(v_set.live, false) THEN
    v_entry := app._ledger_from_occasional_payment(p_payment, 'post');
  END IF;

  UPDATE public.occasional_payments x
     SET status = 'valide', rate_bp = v_bp, withholding_centimes = a.withholding, net_centimes = a.net,
         rate_valid_from = v_rate.valid_from, number = v_number, confirmed_by = app.current_user_id(), confirmed_at = now(),
         ledger_entry_id = v_entry, updated_at = now()
   WHERE x.company_id = c AND x.id = p_payment;
  RETURN app._event_end(p_event, k, h, p_payment);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Reverse a confirmed payment (owner only; PIN at the API)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.payroll_occasional_reverse_once(p_event uuid, p_payment uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'occasional_payment_reverse';
  h text;
  v uuid;
  v_reason text := btrim(p_reason);
  v_status text;
  v_set public.ledger_settings;
  v_post public.ledger_occasional_payment_events;
  v_pstatus text;
  v_ystatus text;
  v_before boolean;
BEGIN
  PERFORM app._payroll_guard('payroll.pay');
  IF NOT app.is_owner() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  IF NOT app._ledger_occasional_wired() THEN
    RAISE EXCEPTION 'invalid_event' USING DETAIL = 'ledger_upgrade_pending';
  END IF;
  IF p_payment IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF v_reason IS NULL OR v_reason = '' THEN
    RAISE EXCEPTION 'reason_required';
  END IF;
  IF char_length(v_reason) > 300 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_payment, v_reason)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  SELECT x.status INTO v_status FROM public.occasional_payments x WHERE x.company_id = c AND x.id = p_payment FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  ELSIF v_status = 'annule' THEN
    RAISE EXCEPTION 'already_decided';
  ELSIF v_status <> 'valide' THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  SELECT * INTO v_post FROM public.ledger_occasional_payment_events x
   WHERE x.company_id = c AND x.payment_id = p_payment AND x.event = 'post';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;

  -- The 0960 rule: a post carried in before the books start reverses with the same skip; else the month must be open.
  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = c FOR SHARE;
  v_before := v_set.books_start IS NOT NULL AND v_post.event_date < v_set.books_start
              AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                               WHERE ev.company_id = c AND ev.source_type = 'occasional_payment' AND ev.source_id = p_payment
                                 AND ev.source_event = 'post' AND ev.entry_id IS NOT NULL);
  IF v_set.books_start IS NOT NULL AND v_post.event_date < v_set.books_start AND NOT v_before THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT fp.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods fp JOIN public.fiscal_years y ON y.company_id = fp.company_id AND y.id = fp.fiscal_year_id
   WHERE fp.company_id = c AND v_post.event_date BETWEEN fp.start_date AND fp.end_date;
  IF v_before THEN
    NULL;
  ELSIF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS NOT NULL AND v_pstatus <> 'open' THEN
    RAISE EXCEPTION 'period_locked';
  END IF;

  INSERT INTO public.ledger_occasional_payment_events (company_id, payment_id, event, event_date, label, lines, total_centimes)
  VALUES (c, p_payment, 'reverse', v_post.event_date, left('Annulation ' || v_post.label, 200),
          (SELECT jsonb_agg(jsonb_build_object('key', x ->> 'key', 'debit', (x ->> 'credit')::bigint, 'credit', (x ->> 'debit')::bigint) ORDER BY n)
             FROM jsonb_array_elements(v_post.lines) WITH ORDINALITY AS l (x, n)),
          v_post.total_centimes);
  IF v_before THEN
    PERFORM app._ledger_skip(c, 'occasional_payment', p_payment, 'reverse', 'before_start');
  ELSIF coalesce(v_set.live, false) THEN
    PERFORM app._ledger_from_occasional_payment(p_payment, 'reverse');
  END IF;
  UPDATE public.occasional_payments x
     SET status = 'annule', cancelled_by = app.current_user_id(), cancelled_at = now(), cancel_reason = v_reason, updated_at = now()
   WHERE x.company_id = c AND x.id = p_payment;
  RETURN app._event_end(p_event, k, h, p_payment);
END $$;

ALTER FUNCTION app.payroll_occasional_confirm_once(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.payroll_occasional_reverse_once(uuid, uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_occasional_confirm_once(uuid, uuid), app.payroll_occasional_reverse_once(uuid, uuid, text)
  FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_occasional_confirm_once(uuid, uuid), app.payroll_occasional_reverse_once(uuid, uuid, text)
  TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 7. AI wall: restated from 0971_ledger_ai_payroll_wall.sql:42 (one change: + occasional_payment, see the header)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app._ledger_ai_hidden_entries(p_company uuid) RETURNS uuid[]
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    -- Only the caller's own company: the argument is checked, never trusted (a definer function granted to app_user).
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
                                                 UNION
                                                 -- An occasional payment's lines but the bank (its year-end balance is
                                                 -- every payment of the company; hiding it would hide the bank).
                                                 SELECT pl.account_id FROM public.ledger_entries pe
                                                   JOIN public.ledger_lines pl ON pl.company_id = pe.company_id AND pl.entry_id = pe.id
                                                  WHERE pe.company_id = c AND pe.source_type = 'occasional_payment'
                                                    AND pl.account_id NOT IN (SELECT b.account_id FROM public.ledger_account_rules b
                                                                               WHERE b.company_id = c AND b.key = 'bank')))
        ) h), '{}'::uuid[]);
  END
  $$;
ALTER FUNCTION app._ledger_ai_hidden_entries(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_ai_hidden_entries(uuid) FROM PUBLIC;
-- app_user runs it inside the two row policies below (a policy runs with the reader's rights).
GRANT EXECUTE ON FUNCTION app._ledger_ai_hidden_entries(uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 8. Treasury checks: restated from 0305_ledger_post_treasury.sql:538 (one change: bank_vs_typed, see the header)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app._ledger_checks_treasury(p_as_of date DEFAULT NULL)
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
    v_act     bigint;
    r         record;
    b         record;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live THEN
      RETURN;
    END IF;
    v_start := coalesce(v_set.books_start, date '0001-01-01');

    -- Cash boxes.
    FOR r IN SELECT x.id, x.name FROM public.cash_registers x WHERE x.company_id = v_company ORDER BY x.created_at, x.id LOOP
      SELECT coalesce(sum(m.amount_centimes), 0) INTO v_exp
        FROM public.cash_movements m
       WHERE m.company_id = v_company AND m.register_id = r.id AND (p_as_of IS NULL OR greatest(m.occurred_on, v_start) <= p_as_of);
      SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
        FROM public.ledger_lines l
       WHERE l.company_id = v_company AND l.cash_register_id = r.id AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)));
      RETURN QUERY SELECT ('cash:' || r.id::text)::text, ('Caisse ' || r.name || ' : écritures = mouvements')::text, v_exp, v_act, v_act - v_exp, true;
    END LOOP;

    -- Instruments: (code, label, rule key, direction, method, statuses, sign of the balance).
    FOR b IN
      SELECT * FROM (VALUES
        ('cheques_in_hand',   'Chèques en portefeuille',        'cheques_in_hand', 'in',  'cheque', ARRAY['recorded']::text[],               1),
        ('cheques_deposited', 'Chèques à l''encaissement',      'cheques_deposited', 'in', 'cheque', ARRAY['deposited']::text[],             1),
        ('notes',             'Effets à recevoir en portefeuille', 'customer_notes', 'in', 'lcn',   ARRAY['recorded']::text[],               1),
        ('notes_deposited',   'Effets à l''encaissement',       'notes_deposited', 'in',  'lcn',    ARRAY['deposited']::text[],              1),
        ('cheques_issued',    'Chèques émis non débités',       'cheques_issued',  'out', 'cheque', ARRAY['recorded', 'deposited']::text[], -1),
        ('notes_issued',      'Effets à payer',                 'supplier_notes',  'out', 'lcn',    ARRAY['recorded', 'deposited']::text[], -1)
      ) AS q (code, label, key, direction, method, statuses, sign)
    LOOP
      -- Key pointed to the bank account: the money is in the bank at once, nothing sits on its own account.
      IF b.key = 'cheques_issued' AND EXISTS (
           SELECT 1 FROM public.ledger_account_rules x
             JOIN public.ledger_account_rules y ON y.company_id = x.company_id AND y.account_id = x.account_id AND y.key = 'bank'
            WHERE x.company_id = v_company AND x.key = 'cheques_issued') THEN
        CONTINUE;
      END IF;
      SELECT coalesce(sum(p.amount_centimes), 0) INTO v_exp
        FROM (SELECT DISTINCT ON (hh.payment_id) hh.payment_id, hh.status
                FROM public.payment_status_history hh
               WHERE hh.company_id = v_company AND (p_as_of IS NULL OR hh.on_day <= p_as_of)
               ORDER BY hh.payment_id, hh.seq DESC) lst
        JOIN public.payments p ON p.company_id = v_company AND p.id = lst.payment_id
       WHERE p.direction = b.direction AND p.method::text = b.method AND lst.status::text = ANY (b.statuses);
      SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) * b.sign INTO v_act
        FROM public.ledger_lines l
       WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)))
         AND l.account_id IN (SELECT x.account_id FROM public.ledger_account_rules x WHERE x.company_id = v_company AND x.key = b.key);
      RETURN QUERY SELECT b.code::text, b.label::text, v_exp, v_act, v_act - v_exp, true;
    END LOOP;

    -- Information: the bank in the books vs the last bank balance typed by hand (nothing when none was typed).
    SELECT e.as_of, e.amount_centimes INTO r
      FROM public.bank_balance_entries e
     WHERE e.company_id = v_company AND e.as_of <= coalesce(p_as_of, app.today())
     ORDER BY e.as_of DESC, e.entered_at DESC LIMIT 1;
    -- W4-4 (1031): for an AI caller the books leave the hidden occasional payments out, so this row's difference would
    -- be their net pay: no row for an AI caller of a company that has any.
    IF FOUND AND NOT (app._payroll_ai_channel()
                      AND EXISTS (SELECT 1 FROM public.ledger_occasional_payment_events oe WHERE oe.company_id = v_company)) THEN
      SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
        FROM public.ledger_lines l
       WHERE l.company_id = v_company AND l.entry_date <= r.as_of
         AND l.account_id IN (SELECT x.account_id FROM public.ledger_account_rules x WHERE x.company_id = v_company AND x.key = 'bank');
      RETURN QUERY SELECT 'bank_vs_typed'::text, 'Banque : écritures vs solde saisi (information)'::text,
                          r.amount_centimes::bigint, v_act, v_act - r.amount_centimes::bigint, false;
    END IF;
  END
  $$;
ALTER FUNCTION app._ledger_checks_treasury(date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ledger_checks_treasury(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._ledger_checks_treasury(date) TO app_user;
