-- 1616 VAT return with many supplier bills, day of an undone settlement (REVIEW STOP: money).
--
-- 1. app._ledger_vat_historical_state: the cash already paid to a supplier in the day and in the month comes from one
--    running total for the whole company, and the VAT accounts of the bills and credit notes from one read, instead of
--    a search per payment and per line. Same figures, same rights.
-- 2. app.ledger_vat_review: the figures and the deductions of a period not declared yet come from one calculation.
--
-- 3. A settlement undone at a date before its own entry: the entry that undoes it takes the day of that entry, so the
--    books balance at every date. app._cgi_ledger_lines, tg_cgi_post_allocation, _ledger_pending_events and
--    _cgi_credit_loss_events read the same day; the settlements already undone get it here.
-- 4. app.bill_withheld_excess_min: the least that was withheld in excess when the payments had different rates.
--
-- Patched in place: _ledger_vat_historical_state and the four of point 3. Restated: ledger_vat_review, ledger_vat_return, and
-- _ledger_vat_deduction_items (its last query is now app._ledger_vat_item_rows).
-- Guarded on 0332 as in 1050, 1613, 1614 and 1615, and on 0324 and 0331, whose functions it reads, for the upgrade tests that apply the later migrations first.
DO $migration$
BEGIN
  IF (SELECT count(*) FROM public.schema_migrations WHERE version IN ('0324', '0331', '0332')) < 3 THEN RETURN; END IF;
  EXECUTE $ddl$
DO $patch$
DECLARE r record; body text; n integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('app._ledger_vat_historical_state(uuid,date,timestamptz,uuid[])',1,
     $o$    frozen_bill_class AS MATERIALIZED ($o$,
     $n$    -- 1616: what app._ledger_vat_cash_over gives, for every cash payment and expense at once. A row to value
    -- (amt 0) comes just before the cash movement of the same moment, so its totals stop before itself.
    cash_rows AS MATERIALIZED (
      SELECT p.supplier_id, p.id, p.paid_on AS day, p.created_at AS ts, p.amount_centimes AS amt, NULL::bigint AS own
        FROM public.payments p JOIN pay x ON x.payment_id = p.id
       WHERE p_known_at IS NULL AND p.company_id = p_company AND p.direction = 'out' AND p.method::text = 'cash'
         AND p.supplier_id IS NOT NULL AND x.eff <= p_as_of AND (x.ended IS NULL OR x.ended > p_as_of)
      UNION ALL
      SELECT e.supplier_id, e.id, e.expense_date, coalesce(e.decided_at, e.proposed_at), e.total_centimes, NULL
        FROM public.expenses e
       WHERE p_known_at IS NULL AND e.company_id = p_company AND e.paid_from = 'cash' AND e.supplier_id IS NOT NULL
         AND e.expense_date <= p_as_of
         AND (e.status::text = 'confirmed'
              OR (e.status::text = 'cancelled' AND e.cancelled_at IS NOT NULL AND app._casablanca_day(e.cancelled_at) > p_as_of))
      UNION ALL
      SELECT DISTINCT b.supplier_id, a.pid, a.paid_on, a.pts, 0::bigint, a.pamt
        FROM al a JOIN bill b ON b.id = a.doc
       WHERE p_known_at IS NULL AND a.method = 'cash' AND b.supplier_id IS NOT NULL
      UNION ALL
      SELECT e.supplier_id, e.id, e.expense_date, coalesce(e.decided_at, e.proposed_at), 0, e.total_centimes
        FROM public.expenses e
       WHERE p_known_at IS NULL AND e.company_id = p_company AND e.paid_from = 'cash' AND e.supplier_id IS NOT NULL
         AND e.status::text IN ('confirmed', 'cancelled') AND e.expense_date >= v_b AND e.expense_date <= p_as_of
    ),
    cash_limits AS MATERIALIZED (
      SELECT q.day, s.cash_deduction_mode::text AS mode, s.cash_deduction_day_limit_centimes AS day_limit,
             s.cash_deduction_month_limit_centimes AS month_limit
        FROM (SELECT DISTINCT day FROM cash_rows WHERE own IS NOT NULL) q CROSS JOIN LATERAL app._ledger_vat_cfg(p_company, q.day) s
    ),
    cash_over AS MATERIALIZED (
      SELECT q.supplier_id, q.id,
             CASE WHEN l.mode = 'off' THEN 0 WHEN l.mode = 'all' AND v.excess > 0 THEN q.own ELSE v.excess END AS excess
        FROM (SELECT c.*, sum(c.amt) OVER (PARTITION BY c.supplier_id, c.day ORDER BY c.ts, c.id, c.own NULLS LAST
                                           ROWS UNBOUNDED PRECEDING) AS daily,
                     sum(c.amt) OVER (PARTITION BY c.supplier_id, date_trunc('month', c.day::timestamp)
                                      ORDER BY c.day, c.ts, c.id, c.own NULLS LAST ROWS UNBOUNDED PRECEDING) AS monthly
                FROM cash_rows c) q
        JOIN cash_limits l ON l.day = q.day
        CROSS JOIN LATERAL (SELECT least(q.own, greatest(0, q.daily + q.own - l.day_limit,
                                                         q.monthly + q.own - l.month_limit))::bigint AS excess) v
       WHERE q.own IS NOT NULL
    ),
    docs AS MATERIALIZED (
      SELECT bill.id AS sid, bill.id AS bid FROM bill WHERE bill.kind = 'invoice'
      UNION ALL
      SELECT cn.cid, cn.bid FROM cn
    ),
    -- 1616: what app._ledger_posted_bill_vat_slices gives, for every bill and credit note at once.
    slices AS MATERIALIZED (
      SELECT q.*, sum(q.base) OVER w AS all_base, sum(q.vat) OVER w AS all_vat
        FROM (
          SELECT m.sid, s.vat_account_id AS account_id, s.vat_rate_bp AS rate, a.code LIKE '2%' AS assets,
                 sum(s.amount_centimes)::bigint AS base, sum(s.vat_centimes)::bigint AS vat
            FROM docs m
            JOIN public.ledger_source_line_postings s ON s.company_id = p_company AND s.source_type = 'supplier_invoice' AND s.source_id = m.sid
            JOIN public.ledger_accounts a ON a.company_id = p_company AND a.id = s.account_id
           WHERE m.sid = m.bid AND s.vat_centimes > 0
           GROUP BY 1, 2, 3, 4
          UNION ALL
          SELECT c.sid, s.vat_account_id, c.rate, a.code LIKE '2%', sum(c.vat - c.total)::bigint, sum(-c.vat)::bigint
            FROM (SELECT m.sid, m.bid, x.vat_rate_bp AS rate, x.vat_centimes AS vat, x.line_total_centimes AS total,
                         app._ledger_vat_credit_original(m.bid, x.id) AS original
                    FROM docs m JOIN public.supplier_invoice_lines x ON x.company_id = p_company AND x.supplier_invoice_id = m.sid
                   WHERE m.sid <> m.bid AND x.vat_centimes > 0) c
            JOIN public.ledger_source_line_postings s ON s.company_id = p_company AND s.source_type = 'supplier_invoice'
                                                     AND s.source_id = c.bid AND s.source_line_id = c.original
            JOIN public.ledger_accounts a ON a.company_id = p_company AND a.id = s.account_id
           GROUP BY 1, 2, 3, 4
        ) q WINDOW w AS (PARTITION BY q.sid, q.account_id, q.rate)
    ),
    frozen_bill_class AS MATERIALIZED ($n$),
    ('app._ledger_vat_historical_state(uuid,date,timestamptz,uuid[])',1,
     $o$        FROM (SELECT bill.id AS sid, bill.id AS bid FROM bill WHERE bill.kind = 'invoice'
              UNION ALL
              SELECT cn.cid, cn.bid FROM cn) m
$o$,
     $n$        FROM docs m
$n$),
    ('app._ledger_vat_historical_state(uuid,date,timestamptz,uuid[])',1,
     $o$        LEFT JOIN LATERAL (
          SELECT x.* FROM app._ledger_posted_bill_vat_slices(p_company,m.bid,
            CASE WHEN coalesce(f.filed_assets,d.assets) IS NULL THEN m.sid END,l.account_id,l.vat_rate_bp,
            CASE WHEN l.debit_centimes>0 THEN l.vat_base_centimes ELSE -l.vat_base_centimes END,
            l.debit_centimes-l.credit_centimes) x
        ) h ON true
$o$,
     $n$        LEFT JOIN slices h ON h.sid=m.sid AND h.account_id=l.account_id AND h.rate=l.vat_rate_bp
          AND coalesce(f.filed_assets,d.assets) IS NULL
          AND h.all_base=CASE WHEN l.debit_centimes>0 THEN l.vat_base_centimes ELSE -l.vat_base_centimes END
          AND h.all_vat=l.debit_centimes-l.credit_centimes
$n$),
    ('app._ledger_vat_historical_state(uuid,date,timestamptz,uuid[])',1,
     $o$                  ELSE app._ledger_vat_cash_over(p_company, f.supplier_id, a.paid_on, a.pts, a.pid, a.pamt, p_as_of) END AS over
$o$,
     $n$                  ELSE coalesce(o.excess, 0) END AS over
$n$),
    ('app._ledger_vat_historical_state(uuid,date,timestamptz,uuid[])',1,
     $o$        LEFT JOIN legacy_over h ON h.id = a.pid
$o$,
     $n$        LEFT JOIN legacy_over h ON h.id = a.pid
        LEFT JOIN cash_over o ON o.id = a.pid AND o.supplier_id = f.supplier_id
$n$),
    ('app._ledger_vat_historical_state(uuid,date,timestamptz,uuid[])',1,
     $o$                  THEN app._ledger_vat_cash_over(p_company, x.supplier_id, x.expense_date, x.ts, x.id, x.total, p_as_of) ELSE 0::bigint END AS over,
$o$,
     $n$                  THEN coalesce(o.excess, 0) ELSE 0::bigint END AS over,
$n$),
    ('app._ledger_vat_historical_state(uuid,date,timestamptz,uuid[])',1,
     $o$        LEFT JOIN public.suppliers sp ON sp.company_id = p_company AND sp.id = x.supplier_id
       WHERE x.id IN$o$,
     $n$        LEFT JOIN public.suppliers sp ON sp.company_id = p_company AND sp.id = x.supplier_id
        LEFT JOIN cash_over o ON o.id = x.id AND o.supplier_id = x.supplier_id
       WHERE x.id IN$n$),
    ('app._cgi_ledger_lines(uuid,text)',1,
     $o$ELSE a.released_on END;$o$,
     $n$ELSE greatest(a.released_on,(facts->>'applied_on')::date) END;  -- 1616$n$),
    ('app._ledger_pending_events(uuid)',1,
     $o$('release',a.released_on,1,a.released_at)$o$,
     $n$('release',greatest(a.released_on,CASE WHEN a.released_on IS NOT NULL THEN (a.fiscal_evidence->>'applied_on')::date END),1,a.released_at)$n$),
    ('app._cgi_credit_loss_events(uuid,uuid)',1,
     $o$('release:credit',a.released_on,a.released_at)$o$,
     $n$('release:credit',greatest(a.released_on,CASE WHEN a.released_on IS NOT NULL THEN (a.fiscal_evidence->>'applied_on')::date END),a.released_at)$n$),
    ('app.tg_cgi_post_allocation()',1,
     $o$(f->>'applied_on')::date ELSE NEW.released_on END,false);$o$,
     $n$(f->>'applied_on')::date ELSE greatest(NEW.released_on,(f->>'applied_on')::date) END,false);$n$)
  ) x(fn,times,old,new) LOOP
    body:=pg_get_functiondef(r.fn::regprocedure);
    n:=(length(body)-length(replace(body,r.old,'')))/length(r.old);
    IF n<>r.times THEN RAISE EXCEPTION '1616: the text to replace in % is there % times, not %',r.fn,n,r.times; END IF;
    EXECUTE replace(body,r.old,r.new);
  END LOOP;
END $patch$;

-- The rows of the deductions table, from the items of a period: a declared return's own, or the calculation's.
CREATE FUNCTION app._ledger_vat_item_rows(p_company uuid, p_items jsonb)
 RETURNS TABLE(order_no integer, status text, missing text, kind text, invoice_no text, invoice_no_internal boolean, description text, ht_centimes bigint, vat_centimes bigint, lost_centimes bigint, ttc_centimes bigint, supplier_if text, supplier_ice text, supplier_name text, vat_rate_bp integer, payment_mode text, payment_date date, invoice_date date, flag text)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  BEGIN
    RETURN QUERY
      SELECT (row_number() OVER (ORDER BY y.eff, y.doc, y.rate))::integer,
             CASE WHEN y.excluded IS NULL THEN 'deducted' ELSE 'excluded' END,
             y.excluded, y.kind,
             CASE WHEN y.kind = 'expense' THEN coalesce(ox.supplier_doc_ref, e.year::text || '/' || e.number::text) ELSE sv.supplier_ref END,
             (y.kind = 'expense' AND ox.supplier_doc_ref IS NULL),
             CASE WHEN y.kind = 'expense' THEN coalesce(ec.name, 'Dépense')
                  ELSE coalesce((SELECT l.description FROM public.supplier_invoice_lines l
                                  WHERE l.company_id = p_company AND l.supplier_invoice_id = sv.id AND l.description IS NOT NULL
                                  ORDER BY l.position LIMIT 1), 'Facture fournisseur') END,
             y.base, y.vat - y.lost, y.lost, y.base + y.vat,
             sp.tax_id, sp.ice, sp.name, y.rate,
             CASE WHEN y.kind = 'expense' THEN CASE WHEN e.paid_from = 'cash' THEN '1' ELSE '4' END
                  ELSE app._ledger_vat_mode_code(pm.method::text) END,
             y.eff,
             CASE WHEN y.kind = 'expense' THEN e.expense_date ELSE sv.invoice_date END,
             nullif(concat_ws(',', y.flag, CASE WHEN y.kind = 'bill' AND y.pay IS NULL THEN 'credit_note' END,  -- 1615
                              CASE WHEN y.kind IN ('bill', 'old_bill') AND EXISTS (
                                     SELECT 1 FROM public.supplier_invoice_lines vl
                                      WHERE vl.company_id = p_company AND vl.supplier_invoice_id = sv.id AND vl.vat_unverified)
                                   THEN 'vat_unverified' END), '')
        FROM jsonb_to_recordset(p_items) AS y (kind text, doc uuid, pay uuid, eff date, rate integer, assets boolean, base bigint, vat bigint,
                                                lost bigint, excluded text, flag text)
        LEFT JOIN public.supplier_invoices sv ON y.kind IN ('bill', 'old_bill') AND sv.company_id = p_company AND sv.id = y.doc
        LEFT JOIN public.expenses e ON y.kind = 'expense' AND e.company_id = p_company AND e.id = y.doc
        LEFT JOIN public.ledger_document_options ox ON ox.company_id = p_company AND ox.target_type = 'expense' AND ox.target_id = e.id
        LEFT JOIN public.expense_categories ec ON ec.company_id = p_company AND ec.id = e.category_id
        LEFT JOIN public.suppliers sp ON sp.company_id = p_company AND sp.id = coalesce(sv.supplier_id, e.supplier_id)
        LEFT JOIN public.payments pm ON pm.company_id = p_company AND pm.id = y.pay
       ORDER BY 1;
  END
  $function$;

CREATE OR REPLACE FUNCTION app._ledger_vat_deduction_items(p_company uuid, p_year integer, p_period integer, p_kind text DEFAULT NULL::text)
 RETURNS TABLE(order_no integer, status text, missing text, kind text, invoice_no text, invoice_no_internal boolean, description text, ht_centimes bigint, vat_centimes bigint, lost_centimes bigint, ttc_centimes bigint, supplier_if text, supplier_ice text, supplier_name text, vat_rate_bp integer, payment_mode text, payment_date date, invoice_date date, flag text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    s       public.ledger_settings;
    v_kind  text;
    v_start date;
    v_end   date;
    v_ret   public.vat_returns;
    v_items jsonb;
  BEGIN
    SELECT * INTO s FROM public.ledger_settings x WHERE x.company_id = p_company;
    IF NOT FOUND OR NOT s.live THEN
      RETURN;
    END IF;
    v_kind := coalesce(p_kind, s.vat_period);
    IF v_kind NOT IN ('monthly', 'quarterly') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_start := app._ledger_vat_pstart(v_kind, p_year, p_period);
    v_end := app._ledger_vat_pend(v_kind, p_year, p_period);
    IF v_end < s.books_start THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT * INTO v_ret FROM public.vat_returns r
     WHERE r.company_id = p_company AND r.year = p_year AND r.period_no = p_period AND r.period_kind = v_kind;
    IF FOUND THEN
      v_items := v_ret.deductions;
    ELSE
      v_items := app._ledger_vat_ded_period(p_company, v_start, v_end);
    END IF;
    RETURN QUERY SELECT * FROM app._ledger_vat_item_rows(p_company, v_items);
  END
  $function$;

-- The rows of the return and its notes: from p_fig when the period was just calculated.
CREATE FUNCTION app._ledger_vat_return_rows(p_company uuid, p_year integer, p_period integer, p_kind text, p_fig jsonb)
 RETURNS TABLE(side text, line text, vat_rate_bp integer, base_centimes bigint, vat_centimes bigint, flag text)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  BEGIN
    IF p_fig IS NULL THEN
      RETURN QUERY SELECT f.* FROM app._ledger_vat_figures(p_company, p_year, p_period, p_kind) f;
    ELSE
      RETURN QUERY
        SELECT x.side, x.line, x.vat_rate_bp, x.base_centimes, x.vat_centimes, x.flag
          FROM jsonb_to_recordset(p_fig) AS x (side text, line text, vat_rate_bp integer, base_centimes bigint, vat_centimes bigint, flag text);
    END IF;
    RETURN QUERY
      SELECT DISTINCT 'flag'::text,'exempt:' || r.old_kind,0,0::bigint,0::bigint,'sales_exemption_history_review'::text
        FROM app.vat_sales_basis_review r JOIN public.ledger_settings s ON s.company_id=r.company_id
       WHERE r.company_id=p_company AND s.live AND r.period_end<app._ledger_vat_pstart(coalesce(p_kind,s.vat_period),p_year,p_period);
  END
  $function$;

CREATE OR REPLACE FUNCTION app.ledger_vat_return(p_year integer, p_period integer, p_kind text DEFAULT NULL::text)
 RETURNS TABLE(side text, line text, vat_rate_bp integer, base_centimes bigint, vat_centimes bigint, flag text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  BEGIN
    PERFORM app.require_permission('ledger.view');
    RETURN QUERY SELECT * FROM app._ledger_vat_return_rows(app.current_company_id(), p_year, p_period, p_kind, NULL);
  END
  $function$;

CREATE OR REPLACE FUNCTION app.ledger_vat_review(p_year integer, p_period integer, p_kind text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_company uuid := app.current_company_id();
    v_filed boolean;
    v_fig jsonb;
    v_ded jsonb;
    v_figures jsonb;
    v_deductions jsonb;
    v_revision text;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    IF p_kind IS NULL OR p_kind NOT IN ('monthly', 'quarterly') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_filed := EXISTS (SELECT 1 FROM public.vat_returns r WHERE r.company_id = v_company
      AND r.year = p_year AND r.period_no = p_period AND r.period_kind = p_kind);
    -- Not declared: one calculation gives the figures and the deductions.
    IF NOT v_filed AND EXISTS (SELECT 1 FROM public.ledger_settings s WHERE s.company_id = v_company AND s.live) THEN
      SELECT c.o_fig, c.o_ded INTO v_fig, v_ded FROM app._ledger_vat_compute(v_company, p_year, p_period, p_kind) c;
    END IF;
    SELECT coalesce(jsonb_agg(to_jsonb(x) || jsonb_build_object(
             'base_centimes', x.base_centimes::text, 'vat_centimes', x.vat_centimes::text)
             ORDER BY to_jsonb(x)), '[]'::jsonb)
      INTO v_figures FROM app._ledger_vat_return_rows(v_company, p_year, p_period, p_kind, v_fig) x;
    IF v_ded IS NULL THEN
      SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.order_no), '[]'::jsonb)
        INTO v_deductions FROM app._ledger_vat_deduction_items(v_company, p_year, p_period, p_kind) x;
    ELSE
      SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.order_no), '[]'::jsonb)
        INTO v_deductions FROM app._ledger_vat_item_rows(v_company, v_ded) x;
    END IF;
    v_revision := encode(sha256(convert_to(jsonb_build_array(v_company, p_year,
                    p_period, p_kind, v_figures, v_deductions)::text, 'UTF8')), 'hex');
    -- A period overlapping an old filing of another frequency is still a live preview.
    RETURN jsonb_build_object('figures', v_figures, 'deductions', v_deductions, 'revision', v_revision,
      'filed', jsonb_array_length(v_figures) > 0 AND v_filed);
  END
  $function$;

-- Payments withheld at different rates: what was withheld beyond the whole VAT the bill still has is in excess whatever
-- the rate. The exact figure, when there is one, is app.bill_withheld_excess; then this gives 0.
CREATE FUNCTION app.bill_withheld_excess_min(p_bill uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $function$
  WITH bill AS (
    SELECT b.company_id,b.id,coalesce(b.vat_centimes,0)-sum(coalesce(c.vat_centimes,0)) AS vat
      FROM public.supplier_invoices b JOIN public.supplier_invoices c ON (c.company_id,c.corrects_id)=(b.company_id,b.id) AND c.kind='credit_note' AND c.status='confirmed'
     WHERE b.company_id=app.current_company_id() AND b.id=p_bill AND b.kind='invoice' AND b.status='confirmed' AND app.has_permission('supplier_payments.view')
     GROUP BY 1,2
  )
  SELECT coalesce((SELECT greatest(0,sum((a.fiscal_evidence->>'ras')::bigint)-b.vat)::bigint
      FROM bill b JOIN public.payment_allocations a ON (a.company_id,a.supplier_invoice_id)=(b.company_id,b.id)
     WHERE a.released_at IS NULL AND (a.fiscal_evidence->>'ras')::bigint>0
     GROUP BY b.vat HAVING min((a.fiscal_evidence->>'ras_bp')::integer)<max((a.fiscal_evidence->>'ras_bp')::integer)),0)
$function$;

DO $own$
DECLARE sig regprocedure;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'app._ledger_vat_item_rows(uuid,jsonb)'::regprocedure,
    'app._ledger_vat_return_rows(uuid,integer,integer,text,jsonb)'::regprocedure,
    'app.bill_withheld_excess_min(uuid)'::regprocedure
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner',sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,app_user',sig);
  END LOOP;
END $own$;
GRANT EXECUTE ON FUNCTION app.bill_withheld_excess_min(uuid) TO app_user;

-- The same date rule for the settlements already undone, in months neither declared nor locked: the entry that undoes a
-- settlement is reversed on its own day and entered again on the day of the settlement's entry.
DO $dates$
DECLARE r record; label constant text:='Règlement fiscal CGI : date de l''annulation';
BEGIN
  FOR r IN SELECT a.company_id,a.id,done.entry_date AS day,undone.id AS entry FROM public.ledger_entries done
             JOIN public.ledger_entries undone ON undone.company_id=done.company_id AND undone.source_type='fiscal_allocation'
              AND undone.source_id=done.source_id AND undone.source_event='release' AND undone.entry_date<done.entry_date
             JOIN public.payment_allocations a ON (a.company_id,a.id)=(done.company_id,done.source_id)
             JOIN public.fiscal_periods m ON m.company_id=done.company_id AND undone.entry_date BETWEEN m.start_date AND m.end_date AND m.status='open'
            WHERE done.source_type='fiscal_allocation' AND done.source_event='record'
              AND undone.entry_date>coalesce(app._ledger_vat_declared_through(done.company_id),'-infinity')
              AND NOT EXISTS (SELECT 1 FROM public.ledger_entries x WHERE x.company_id=done.company_id AND x.reverses_id=undone.id)
            ORDER BY done.company_id,undone.seq LOOP
    PERFORM app._ledger_reverse_entry(r.company_id,r.entry,'fiscal_allocation',r.id,'release:undo',label,false);
    PERFORM app._ledger_post(r.company_id,'OD',r.day,r.day,'auto','fiscal_allocation',r.id,'release:again',label,
      (SELECT jsonb_agg(jsonb_build_object('account_id',l.account_id,'debit',l.debit_centimes,'credit',l.credit_centimes,'supplier_id',l.supplier_id,
         'vat_rate_bp',l.vat_rate_bp,'label',l.label) ORDER BY l.line_no) FROM public.ledger_lines l WHERE l.company_id=r.company_id AND l.entry_id=r.entry),'slide');
  END LOOP;
END $dates$;
  $ddl$;
END $migration$;
