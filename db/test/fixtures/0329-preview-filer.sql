CREATE OR REPLACE FUNCTION app.declare_vat_return_once(p_event uuid, p_year integer, p_period integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  SET plan_cache_mode = force_custom_plan   -- the checks it runs must be planned for this company and date, never from a cached generic plan
  AS $$
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    s         public.ledger_settings;
    v_kind    text;
    v_start   date;
    v_end     date;
    v_decl    date;
    v_req     date;
    v_id      uuid := gen_random_uuid();
    v_entry   uuid;
    v_lines   jsonb := '[]'::jsonb;
    v_ras     jsonb;
    v_fig     jsonb;
    v_ded     jsonb;
    v_checkpoint jsonb;
    r         record;
    v_coll    bigint;
    v_dedt    bigint;
    v_code    text;
    v_lost    bigint;
    v_wh      bigint;
    v_used    bigint;
    v_due     bigint;
    v_credit  bigint;
    v_acc     uuid;
    v_lostacc uuid;
    v_posted_loss bigint;
  BEGIN
    PERFORM app.require_permission('periods.close');
    v_company := app.current_company_id();
    IF p_year IS NULL OR p_period IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array(p_year, p_period)::text);
    v := app._event_begin(p_event, 'ledger_vat_declare', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('ledger_vat_declare:' || v_company::text, 41));
    SELECT * INTO s FROM public.ledger_settings x WHERE x.company_id = v_company FOR SHARE;
    IF NOT FOUND OR NOT s.live THEN
      RAISE EXCEPTION 'ledger_not_live';
    END IF;
    v_kind := s.vat_period;
    v_start := app._ledger_vat_pstart(v_kind, p_year, p_period);
    v_end := app._ledger_vat_pend(v_kind, p_year, p_period);
    IF v_end < s.books_start THEN
      RAISE EXCEPTION 'invalid_transition';   -- before the first declarable period
    END IF;
    IF v_end > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    -- The settlement belongs to the last day of the period: that month must be open (even when there is nothing to post).
    IF EXISTS (SELECT 1 FROM public.fiscal_periods fp
                WHERE fp.company_id = v_company AND fp.start_date <= v_end AND fp.end_date >= v_end AND fp.status = 'locked') THEN
      RAISE EXCEPTION 'period_locked';
    END IF;
    v_decl := app._ledger_vat_declared_through(v_company);
    v_req := CASE WHEN v_decl IS NOT NULL THEN v_decl + 1
                  WHEN v_kind = 'quarterly' THEN date_trunc('quarter', s.books_start::timestamp)::date
                  ELSE date_trunc('month', s.books_start::timestamp)::date END;
    IF v_start <> v_req THEN
      RAISE EXCEPTION 'invalid_transition';   -- in order, once
    END IF;
    -- An irreversible tax step: refused while a blocking ledger check differs on the last day of the period (the month lock reads the
    -- same state). The view stays readable. Verdict final batch F1.
    v_code := app._ledger_mismatch_detail(v_end);
    IF v_code IS NOT NULL THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL = v_code;
    END IF;

    -- The figures and the relevé rows of the period, computed once (one cumulative pass).
    SELECT c.o_fig, c.o_ded, c.o_checkpoint INTO v_fig, v_ded, v_checkpoint
      FROM app._ledger_vat_compute_filing(v_company, p_year, p_period, v_kind, true) c;
    SELECT coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'collected'), 0), coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'deductible'), 0),
           coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'lost'), 0), coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'withheld'), 0),
           coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'credit_used'), 0), coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'due'), 0),
           coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'credit'), 0)
      INTO v_coll, v_dedt, v_lost, v_wh, v_used, v_due, v_credit
      FROM jsonb_to_recordset(coalesce(v_fig, '[]'::jsonb)) AS x (side text, line text, vat_centimes bigint)
     WHERE x.side = 'total';

    -- Lines and relevé are read in two statements: refuse when a concurrent change made them disagree (security read L1 / verdict S2).
    -- Relevé net VAT (before the prorata) = deducted + VAT lost to the prorata.
    IF coalesce((SELECT sum(x.vat - x.lost) FROM jsonb_to_recordset(v_ded) AS x (vat bigint, lost bigint, excluded text) WHERE x.excluded IS NULL), 0)
       IS DISTINCT FROM
       coalesce((SELECT sum(x.vat_centimes) FROM jsonb_to_recordset(coalesce(v_fig, '[]'::jsonb)) AS x (side text, line text, vat_centimes bigint)
                  WHERE x.side = 'deductible' OR (x.side = 'lost' AND x.line LIKE 'prorata:%')), 0) THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL = 'vat_releve';
    END IF;
    -- Independently reconcile per-account cash flows with the frozen fiscal figure.
    v_ras := app._ras_settlement(v_company,s.books_start,v_start,v_end);
    IF (SELECT coalesce(sum(x.credit-x.debit),0) FROM jsonb_to_recordset(v_ras) x(credit bigint,debit bigint)) <> v_wh THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL='ras_settlement';
    END IF;
    v_lines := v_ras;
    v_lostacc := (app._ledger_rule(v_company, 'vat_lost_charge')).account_id;
    FOR r IN SELECT x.side, x.line, x.vat_rate_bp AS rate, x.vat_centimes AS vat
               FROM jsonb_to_recordset(coalesce(v_fig, '[]'::jsonb)) AS x (side text, line text, vat_rate_bp integer, vat_centimes bigint)
              WHERE x.side IN ('collected', 'deductible', 'lost') AND x.vat_centimes <> 0 LOOP
      -- Settlement ODs already transferred the native cash loss. Only the remaining
      -- fiscal loss is posted here. The relevé and filed figures retain their full amounts.
      IF r.side='lost' AND r.line LIKE 'cash:%' THEN
        SELECT coalesce(sum(d.lost),0) INTO v_posted_loss
        FROM jsonb_to_recordset(v_ded) d(kind text,doc uuid,pay uuid,rate int,assets boolean,lost bigint,excluded text)
        WHERE d.kind='bill' AND d.excluded IS NULL AND d.rate=r.rate AND d.assets=(r.line='cash:assets')
          AND EXISTS(SELECT 1 FROM public.payment_allocations a JOIN public.ledger_entries e
            ON (e.company_id,e.source_id)=(a.company_id,a.id) AND e.source_type='fiscal_allocation' AND e.source_event='record'
            JOIN public.ledger_lines l ON (l.company_id,l.entry_id)=(e.company_id,e.id)
            WHERE a.company_id=v_company AND a.supplier_invoice_id=d.doc AND a.payment_id=d.pay
              AND l.vat_rate_bp=d.rate AND l.credit_centimes>0);
        r.vat:=r.vat-v_posted_loss;
        IF r.vat=0 THEN CONTINUE; END IF;
      END IF;
      IF r.side = 'collected' THEN
        v_acc := (CASE WHEN r.line = 'advance' THEN app._ledger_rule(v_company, 'vat_on_advances')
                       ELSE app._ledger_rule(v_company, 'vat_collected', NULL, NULL, r.rate) END).account_id;
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_acc, 'debit', greatest(r.vat, 0), 'credit', greatest(-r.vat, 0),
                                                                    'label', 'TVA facturée déclarée'));
      ELSE
        v_acc := (app._ledger_rule(v_company,
                    CASE WHEN r.line LIKE '%assets' THEN 'vat_deductible_assets' ELSE 'vat_deductible' END, NULL, NULL, r.rate)).account_id;
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_acc, 'credit', greatest(r.vat, 0), 'debit', greatest(-r.vat, 0),
                                                                    'label', 'TVA déductible déclarée'));
        IF r.side = 'lost' THEN
          v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_lostacc, 'debit', greatest(r.vat, 0), 'credit', greatest(-r.vat, 0),
                                                                      'label', 'TVA non déductible (plafond espèces / prorata)'));
        END IF;
      END IF;
    END LOOP;
    IF v_used > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', (app._ledger_rule(v_company, 'vat_credit')).account_id,
                                                                  'credit', v_used, 'label', 'Crédit de TVA utilisé'));
    END IF;
    IF v_credit > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', (app._ledger_rule(v_company, 'vat_credit')).account_id,
                                                                  'debit', v_credit, 'label', 'Crédit de TVA à reporter'));
    END IF;
    IF v_due > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', (app._ledger_rule(v_company, 'vat_due')).account_id,
                                                                  'credit', v_due, 'label', 'TVA due'));
    END IF;
    v_entry := app._ledger_post(v_company, 'OD', v_end, v_end, 'vat', 'vat_return', v_id, 'declare',
                                'Déclaration de TVA ' || p_year::text || ' période ' || p_period::text, v_lines, 'refuse');

    INSERT INTO public.vat_returns (id, company_id, year, period_no, period_kind, period_start, period_end, regime, lines, deductions,
                                    collected_centimes, deductible_centimes, withheld_centimes, lost_centimes, credit_used_centimes,
                                    due_centimes, credit_centimes, entry_id, declared_by, ras_settlement)
    VALUES (v_id, v_company, p_year, p_period, v_kind, v_start, v_end, (app._ledger_vat_cfg(v_company, v_end)).vat_regime,
            coalesce((SELECT jsonb_agg(e) FROM jsonb_array_elements(coalesce(v_fig, '[]'::jsonb)) e WHERE e ->> 'side' <> 'total'), '[]'::jsonb),
            v_ded, v_coll, v_dedt, v_wh, v_lost, v_used, v_due, v_credit, v_entry, app.current_user_id(), v_ras);
    INSERT INTO app.vat_deduction_checkpoints (company_id, period_end, return_id, allocations)
    VALUES (v_company, v_end, v_id, v_checkpoint);
    -- If the settlement itself turned a check red, nothing is recorded. Only the checks the settlement can move are read again (the
    -- two core rows, this area, the period rows): the full set ran green just before, under the same advisory lock (speed fix B).
    v_code := app._ledger_mismatch_detail_vat(v_end);
    IF v_code IS NOT NULL THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL = v_code;
    END IF;
    RETURN app._event_end(p_event, 'ledger_vat_declare', h, v_id);
  END
  $$;
