-- Freeze the reported allocations and settle their historical RAS accounts in one filing.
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

-- A site that filed under 0325 may be missing a checkpoint. Reconstruct its last signed
-- filing with the 0318 bootstrap, including audit visibility for concurrent allocations.
WITH last_filing AS MATERIALIZED (
  SELECT DISTINCT ON (r.company_id)
         r.company_id, r.period_end, r.id AS return_id, r.declared_at
    FROM public.vat_returns r
   ORDER BY r.company_id, r.period_end DESC, r.id DESC
),
latest AS MATERIALIZED (
  SELECT f.* FROM last_filing f WHERE NOT EXISTS (
    SELECT 1 FROM app.vat_deduction_checkpoints c WHERE c.company_id=f.company_id AND c.return_id=f.return_id)
),
archived AS MATERIALIZED (
  SELECT r.company_id, d.kind, d.doc, d.pay, d.rate, d.assets,
         count(*) FILTER (WHERE d.excluded IS NULL) AS included_rows,
         count(DISTINCT r.id) FILTER (WHERE d.excluded IS NOT NULL) AS excluded_filings,
         coalesce(sum(d.base) FILTER (WHERE d.excluded IS NULL), 0) AS included_base,
         coalesce(sum(d.vat) FILTER (WHERE d.excluded IS NULL), 0) AS included_vat,
         coalesce(sum(d.lost) FILTER (WHERE d.excluded IS NULL), 0) AS included_lost,
         coalesce(sum(d.base) FILTER (WHERE d.excluded IS NOT NULL), 0) AS excluded_base,
         coalesce(sum(d.vat) FILTER (WHERE d.excluded IS NOT NULL), 0) AS excluded_vat,
         coalesce(sum(d.lost) FILTER (WHERE d.excluded IS NOT NULL), 0) AS excluded_lost
    FROM latest f
    JOIN public.vat_returns r ON r.company_id = f.company_id AND r.period_end <= f.period_end
    CROSS JOIN LATERAL jsonb_to_recordset(r.deductions) AS d
      (kind text, doc uuid, pay uuid, rate integer, assets boolean, excluded text, base bigint, vat bigint, lost bigint)
   WHERE d.kind IN ('bill', 'old_bill') AND d.pay IS NOT NULL
   GROUP BY r.company_id, d.kind, d.doc, d.pay, d.rate, d.assets
),
initial_state AS MATERIALIZED (
  SELECT f.company_id, f.period_end, s.*
    FROM latest f CROSS JOIN LATERAL app._ledger_vat_ded_state(f.company_id, f.period_end, f.declared_at) s
),
-- PostgreSQL can commit a source transaction after another session filed the return,
-- even if its audit sequence is earlier. Legacy returns did store the cumulative
-- base and gross: both are monotone in the total allocated principal, independent
-- of the cash-loss rule or per-rate order. Allocations to the same bill serialize
-- on its row. Choose the latest visible prefix consistent with both archived sums.
bill_archives AS (
  SELECT company_id, doc, sum(included_base) AS base, sum(included_vat) AS gross, sum(excluded_vat) AS excluded_gross
    FROM archived GROUP BY company_id, doc
),
source_allocations AS (
  SELECT DISTINCT s.company_id, s.r_doc AS doc, s.aid, s.bill_basis, s.r_excluded IS NOT NULL AS was_excluded,
         a.amount_centimes, a.created_at, e.id AS arrival
    FROM initial_state s JOIN public.payment_allocations a ON a.company_id = s.company_id AND a.id = s.aid
    LEFT JOIN public.audit_log e ON e.company_id = a.company_id AND e.table_name = 'payment_allocations'
                                AND e.row_id = a.id::text AND e.action = 'insert'
),
prefixes AS (
  SELECT s.*, row_number() OVER w AS seq, sum(s.amount_centimes) OVER w AS principal
    FROM source_allocations s
  WINDOW w AS (PARTITION BY company_id, doc ORDER BY arrival NULLS FIRST, created_at, aid ROWS UNBOUNDED PRECEDING)
),
prefix_figures AS (
  SELECT p.company_id, p.doc, p.aid, p.seq,
         -- The old relevé skipped excluded zero-VAT rows even when their base was positive.
         CASE WHEN NOT p.was_excluded THEN coalesce(h.base, 0) END AS filed_base,
         coalesce(CASE WHEN p.was_excluded THEN h.excluded_gross ELSE h.gross END, 0) AS filed_gross,
         (SELECT sum(CASE WHEN p.principal >= s.ttc THEN x.base::bigint
                     ELSE least(x.base::bigint, greatest(0, round(x.base::numeric * p.principal / s.ttc))) END)
            FROM jsonb_array_elements_text(p.bill_basis->3) x(base)) AS base,
         CASE WHEN p.principal >= s.ttc THEN s.vat
              ELSE least(s.vat, greatest(0, round(s.vat * p.principal / s.ttc))) END AS gross
    FROM prefixes p LEFT JOIN bill_archives h USING (company_id, doc)
    CROSS JOIN LATERAL (SELECT (p.bill_basis->>0)::bigint AS ttc,
                        (SELECT sum(x.vat::bigint) FROM jsonb_array_elements_text(p.bill_basis->4) x(vat)) AS vat) s
),
cutoffs AS (
  SELECT company_id, doc, coalesce(max(seq) FILTER (WHERE (filed_base IS NULL OR base = filed_base) AND gross = filed_gross),
                     CASE WHEN coalesce(max(filed_base), 0) = 0 AND max(filed_gross) = 0 THEN 0 END) AS last_seen
    FROM prefix_figures GROUP BY company_id, doc
),
unseen AS (
  SELECT p.company_id, array_agg(p.aid) AS aids
    FROM prefix_figures p JOIN cutoffs c USING (company_id, doc)
   WHERE p.seq > c.last_seen GROUP BY p.company_id
),
filing_state AS (
  SELECT s.* FROM initial_state s WHERE NOT EXISTS (SELECT 1 FROM unseen u WHERE u.company_id = s.company_id)
  UNION ALL
  SELECT f.company_id, f.period_end, s.*
    FROM latest f JOIN unseen u USING (company_id)
    CROSS JOIN LATERAL app._ledger_vat_ded_state(f.company_id, f.period_end, f.declared_at, u.aids) s
),
members AS MATERIALIZED (
  SELECT s.company_id, s.period_end, s.aid, s.r_kind AS kind, s.r_doc AS doc, s.r_pay AS pay,
         s.r_rate AS rate, s.r_assets AS assets, (s.r_excluded IS NOT NULL) AS is_excluded,
         a.amount_centimes AS principal, s.bill_basis, s.cash_excess, s.model_base, s.model_vat, s.model_lost,
         h.included_base, h.included_vat, h.included_lost, h.excluded_base, h.excluded_vat, h.excluded_lost,
         CASE
           WHEN s.r_excluded IS NULL AND h.included_rows > 0 THEN 'included'
           WHEN s.r_excluded IS NULL THEN 'zero'
           WHEN h.excluded_filings = 1 AND h.included_rows = 0 THEN 'excluded'
           ELSE 'model'
         END AS channel
    FROM filing_state s
    JOIN public.payment_allocations a ON a.company_id = s.company_id AND a.id = s.aid
    LEFT JOIN archived h ON h.company_id = s.company_id AND h.kind = s.r_kind AND h.doc = s.r_doc
      AND h.pay = s.r_pay AND h.rate = s.r_rate AND h.assets = s.r_assets
),
-- Included rows have a signed cumulative archive. Excluded rows recorded only
-- positive gross increments, so reconstruct their base and gross from the known
-- allocation principal. Retain an archived cash loss when its base and gross
-- agree; this also carries the 0316 per-rate split across later identification.
measures AS (
  SELECT m.*, v.measure, v.model,
         CASE WHEN m.channel = 'included' THEN v.included
              WHEN m.channel = 'zero' THEN 0
              WHEN m.channel = 'excluded' AND v.measure = 'lost'
                   AND m.excluded_base = sum(m.model_base) OVER bucket
                   AND m.excluded_vat = sum(m.model_vat) OVER bucket THEN v.excluded
              ELSE sum(v.model) OVER bucket END AS filed,
         sum(v.model) OVER bucket AS model_total,
         sum(abs(v.model::numeric)) OVER bucket AS model_weight
    FROM members m
    CROSS JOIN LATERAL (VALUES
      ('base', m.model_base, m.included_base, m.excluded_base),
      ('vat', m.model_vat, m.included_vat, m.excluded_vat),
      ('lost', m.model_lost, m.included_lost, m.excluded_lost)
    ) v(measure, model, included, excluded)
  WINDOW bucket AS (PARTITION BY m.company_id, m.kind, m.doc, m.pay, m.rate, m.assets, m.is_excluded, v.measure)
),
weights AS (
  SELECT m.*, CASE WHEN m.model_weight = 0 THEN m.principal::numeric ELSE abs(m.model::numeric) END AS weight
    FROM measures m
),
running AS (
  SELECT w.*, sum(w.weight) OVER bucket AS total_weight, sum(w.weight) OVER ordered AS cumulative_weight
    FROM weights w
  WINDOW bucket AS (PARTITION BY w.company_id, w.kind, w.doc, w.pay, w.rate, w.assets, w.is_excluded, w.measure),
         ordered AS (bucket ORDER BY w.aid ROWS UNBOUNDED PRECEDING)
),
reconciled AS (
  -- Preserve exact model amounts where possible. Otherwise differences of cumulative
  -- quotas (stable by allocation id) telescope to the signed filed bucket total.
  SELECT r.company_id, r.period_end, r.aid, r.doc, r.pay, r.rate, r.assets, r.bill_basis, r.cash_excess, r.measure, r.model,
         CASE WHEN r.filed = r.model_total THEN r.model
              ELSE (round(r.filed * r.cumulative_weight / r.total_weight)
                    - round(r.filed * (r.cumulative_weight - r.weight) / r.total_weight))::bigint END AS filed
    FROM running r
),
allocations AS (
  SELECT r.company_id, r.aid, r.doc, r.pay, r.period_end, r.rate, r.assets, r.bill_basis, r.cash_excess,
         max(r.filed) FILTER (WHERE r.measure = 'base') AS base,
         max(r.filed) FILTER (WHERE r.measure = 'vat') AS vat,
         max(r.filed) FILTER (WHERE r.measure = 'lost') AS lost,
         max(r.model) FILTER (WHERE r.measure = 'base') AS model_base,
         max(r.model) FILTER (WHERE r.measure = 'vat') AS model_vat,
         max(r.model) FILTER (WHERE r.measure = 'lost') AS model_lost
    FROM reconciled r
   GROUP BY r.company_id, r.aid, r.doc, r.pay, r.period_end, r.rate, r.assets, r.bill_basis, r.cash_excess
),
bounds AS (
  SELECT a.*, sum(vat) OVER bucket AS total_vat, sum(lost) OVER bucket AS total_lost,
         bool_or(lost < 0 OR lost > vat) OVER bucket AS out_of_bounds,
         sum(vat) OVER (bucket ORDER BY aid ROWS UNBOUNDED PRECEDING) AS cumulative_vat,
         row_number() OVER (PARTITION BY company_id, aid ORDER BY rate, assets) AS pos
    FROM allocations a WINDOW bucket AS (PARTITION BY company_id, doc, pay, rate, assets)
),
bounded AS (
  -- Old filings aggregate multiple allocations of one payment. Keep their exact
  -- bucket total, and distribute a valid total loss within each allocation's VAT.
  -- Historical buckets whose own loss exceeds gross retain the actual signed amounts.
  SELECT a.*, CASE WHEN out_of_bounds AND total_vat > 0 AND total_lost BETWEEN 0 AND total_vat THEN
         (round(total_lost * cumulative_vat / total_vat) - round(total_lost * (cumulative_vat - vat) / total_vat))::bigint
         ELSE lost END AS filed_loss
    FROM bounds a
),
legacy_cash_loss AS (
  SELECT a.company_id, a.aid,
         app._ledger_vat_split_mono(round(sum(a.vat) * max(a.cash_excess) / max(p.amount_centimes))::bigint,
                                    array_agg(a.vat ORDER BY a.rate, a.assets)) AS losses
    FROM bounded a JOIN public.payments p ON p.company_id = a.company_id AND p.id = a.pay
   WHERE a.cash_excess > 0 GROUP BY a.company_id, a.aid HAVING bool_or(a.vat <> a.model_vat)
),
payload AS (
  SELECT a.company_id,
         jsonb_agg(jsonb_build_object(
           'aid', a.aid, 'first_end', a.period_end, 'rate', a.rate, 'assets', a.assets,
           'base', a.base, 'vat', a.vat, 'lost', a.filed_loss,
           'model_base', a.model_base, 'model_vat', a.model_vat, 'model_lost', coalesce(l.losses[a.pos], a.model_lost),
           'bill_basis', a.bill_basis, 'cash_excess', a.cash_excess)
           ORDER BY a.aid, a.rate, a.assets) AS allocations
    FROM bounded a LEFT JOIN legacy_cash_loss l USING (company_id, aid)
   GROUP BY a.company_id
)
INSERT INTO app.vat_deduction_checkpoints (company_id, period_end, return_id, allocations)
SELECT f.company_id, f.period_end, f.return_id, coalesce(p.allocations, '[]'::jsonb)
  FROM latest f
  LEFT JOIN payload p ON p.company_id = f.company_id;
