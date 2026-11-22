-- 0318. A filed return is the opening balance for the next period. A relevé contains
-- movements rounded to centimes, so it cannot also identify every allocation counted.
-- Keep the live allocation IDs, their order of recognition and their actual shares
-- alongside each declaration, including allocations whose every share rounded to zero.
-- The checkpoint and the reported figures come from the same query snapshot.
CREATE TABLE app.vat_deduction_checkpoints (
  company_id uuid NOT NULL,
  period_end date NOT NULL,
  return_id uuid NOT NULL,
  allocations jsonb NOT NULL CHECK (jsonb_typeof(allocations) = 'array'),
  PRIMARY KEY (company_id, period_end),
  FOREIGN KEY (company_id, return_id) REFERENCES public.vat_returns(company_id, id)
);
ALTER TABLE app.vat_deduction_checkpoints OWNER TO app_owner;
REVOKE ALL ON app.vat_deduction_checkpoints FROM PUBLIC, app_user;
ALTER TABLE app.vat_deduction_checkpoints ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER vat_deduction_checkpoints_immutable BEFORE UPDATE OR DELETE ON app.vat_deduction_checkpoints
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only();
CREATE TRIGGER vat_deduction_checkpoints_no_truncate BEFORE TRUNCATE ON app.vat_deduction_checkpoints
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_append_only();

-- Transaction timestamps can tie (file then allocate in the same transaction), or
-- start before a filing even though the event was written later. The original audit
-- captures the order of both statements. Status history backfilled before the audit
-- was available still has its recorded timestamp as a fallback.
CREATE FUNCTION app._ledger_vat_event_before_filing(p_company uuid, p_table text, p_id uuid,
    p_field text, p_value text, p_at timestamptz, p_filed_at timestamptz, p_filed_audit bigint)
  RETURNS boolean LANGUAGE sql STABLE
  SET search_path = pg_catalog
  AS $$
    SELECT coalesce((
      SELECT e.id < p_filed_audit FROM public.audit_log e
       WHERE e.company_id = p_company AND e.table_name = p_table AND e.row_id = p_id::text
         AND CASE WHEN p_field IS NULL THEN e.action = 'insert'
                  ELSE e.new_row->>p_field IS NOT NULL
                   AND e.new_row->>p_field IS DISTINCT FROM e.old_row->>p_field
                   AND (p_value IS NULL OR e.new_row->>p_field = p_value) END
       ORDER BY (e.at = p_at) DESC, e.id LIMIT 1
    ), p_at <= p_filed_at)
  $$;
ALTER FUNCTION app._ledger_vat_event_before_filing(uuid,text,uuid,text,text,timestamptz,timestamptz,bigint) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_vat_event_before_filing(uuid,text,uuid,text,text,timestamptz,timestamptz,bigint) FROM PUBLIC, app_user;

-- The model columns describe the cumulative entitlement curve at filing. The r_* money
-- columns are the amounts actually carried. They can differ for older returns. A real
-- source change contributes only its delta. Removing an allocation reverses its actual
-- filed share, including when another allocation of the same payment remains active.
CREATE FUNCTION app._ledger_vat_ded_state(p_company uuid, p_as_of date, p_known_at timestamptz DEFAULT NULL,
                                    p_omit uuid[] DEFAULT '{}'::uuid[])
  RETURNS TABLE (r_kind text, r_doc uuid, r_pay uuid, r_eff date, r_rate integer, r_assets boolean, r_base bigint, r_vat bigint,
                 r_lost bigint, r_prorata integer, r_excluded text, r_flag text,
                 aid uuid, first_end date, model_base bigint, model_vat bigint, model_lost bigint, bill_basis jsonb, cash_excess bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  SET enable_nestloop = off   -- the planner sees the CTEs as one row and picks a nested loop over thousands of rows (15 s); hash joins read each table once
  SET plan_cache_mode = force_custom_plan   -- never a cached generic plan for these (date and company change every call)
  SET jit = off               -- with nested loops off the cost estimate is huge and JIT compiles for seconds (3 s of a 4 s run)
  AS $$
  #variable_conflict use_column
  DECLARE
    v_b       date;
    v_filed_audit bigint;
    v_acc_all uuid[];
    v_acc_ass uuid[];
  BEGIN
    SELECT s.books_start INTO v_b FROM public.ledger_settings s WHERE s.company_id = p_company;
    IF v_b IS NULL OR p_as_of < v_b THEN
      RETURN;
    END IF;
    SELECT coalesce(array_agg(DISTINCT r.account_id), '{}') INTO v_acc_all FROM public.ledger_account_rules r
     WHERE r.company_id = p_company AND r.key IN ('vat_deductible', 'vat_deductible_assets');
    SELECT coalesce(array_agg(DISTINCT r.account_id), '{}') INTO v_acc_ass FROM public.ledger_account_rules r
     WHERE r.company_id = p_company AND r.key = 'vat_deductible_assets';

    IF p_known_at IS NOT NULL THEN
      SELECT e.id INTO v_filed_audit
        FROM public.vat_returns r JOIN public.audit_log e
          ON e.company_id = r.company_id AND e.table_name = 'vat_returns' AND e.row_id = r.id::text AND e.action = 'insert'
       WHERE r.company_id = p_company AND r.period_end = p_as_of;
    END IF;

    RETURN QUERY
    WITH cfg AS MATERIALIZED (SELECT * FROM app._ledger_vat_cfgs(p_company)),
    -- p_known_at is used only to bootstrap returns filed before this migration.
    -- A backdated allocation, clearance, cancellation or credit entered after filing
    -- belongs to a later draft, even if its business date precedes period_end.
    pay AS MATERIALIZED (
      SELECT x.* FROM app._ledger_vat_pays(p_company) x WHERE p_known_at IS NULL
      UNION ALL
      SELECT p.id, CASE WHEN p.method IN ('cheque', 'lcn') AND c.instrument_vat_date = 'recorded'
                        THEN p.paid_on ELSE h.cleared END, h.ended
        FROM public.payments p
        LEFT JOIN cfg c ON p.paid_on >= c.f AND p.paid_on < c.t
        LEFT JOIN (
          SELECT sh.payment_id, min(sh.on_day) FILTER (WHERE sh.status = 'cleared') AS cleared,
                 min(sh.on_day) FILTER (WHERE sh.status IN ('bounced','cancelled')) AS ended
            FROM public.payment_status_history sh
           WHERE sh.company_id = p_company AND p_known_at IS NOT NULL
             AND app._ledger_vat_event_before_filing(p_company, 'payments', sh.payment_id, 'status', sh.status::text,
                     sh.changed_at, p_known_at, v_filed_audit)
           GROUP BY sh.payment_id
        ) h ON h.payment_id = p.id
       WHERE p.company_id = p_company AND p_known_at IS NOT NULL
         AND app._ledger_vat_event_before_filing(p_company, 'payments', p.id, NULL, NULL,
                     p.created_at, p_known_at, v_filed_audit)
    ),
    -- Bills: by the allocations of cleared payments (same rule as sales); cash above the ceiling loses its VAT share.
    al AS MATERIALIZED (
      SELECT a.id AS aid, a.supplier_invoice_id AS doc, a.amount_centimes AS amt, a.payment_id AS pid, x.eff, p.method::text AS method,
             p.paid_on, p.amount_centimes AS pamt, p.created_at AS pts
        FROM public.payment_allocations a
        JOIN public.payments p ON p.company_id = a.company_id AND p.id = a.payment_id
        JOIN pay x ON x.payment_id = a.payment_id
       WHERE a.company_id = p_company AND a.supplier_invoice_id IS NOT NULL
         AND a.id <> ALL (p_omit)
         AND (p_known_at IS NULL OR app._ledger_vat_event_before_filing(p_company, 'payment_allocations', a.id, NULL, NULL,
                     a.created_at, p_known_at, v_filed_audit))
         AND x.eff IS NOT NULL AND x.eff >= v_b AND x.eff <= p_as_of
         AND (x.ended IS NULL OR x.ended > p_as_of)
         AND (a.released_at IS NULL OR (p_known_at IS NOT NULL AND NOT app._ledger_vat_event_before_filing(p_company, 'payment_allocations', a.id, 'released_at', NULL,
                     a.released_at, p_known_at, v_filed_audit))
              OR (coalesce(a.released_on, app._casablanca_day(a.released_at)) > p_as_of
                  AND coalesce(a.released_on, app._casablanca_day(a.released_at)) > x.eff))
    ),
    previous AS MATERIALIZED (
      SELECT x.*
        FROM (SELECT h.allocations FROM app.vat_deduction_checkpoints h
               WHERE h.company_id = p_company AND h.period_end <= p_as_of
               ORDER BY h.period_end DESC LIMIT 1) h
        CROSS JOIN LATERAL jsonb_to_recordset(h.allocations) AS x
          (aid uuid, first_end date, rate integer, assets boolean, base bigint, vat bigint, lost bigint,
           model_base bigint, model_vat bigint, model_lost bigint, bill_basis jsonb, cash_excess bigint)
    ),
    rk AS MATERIALIZED (SELECT aid, min(first_end) AS rk FROM previous GROUP BY aid),
    -- Reconstruct the ceiling as it was known to a legacy filing. Include loose cash
    -- and expenses for the supplier, exactly as _ledger_vat_cash_over does on live reads.
    legacy_cash AS (
      SELECT p.supplier_id, p.id, p.paid_on AS day, p.created_at AS ts, p.amount_centimes AS amt
        FROM public.payments p JOIN pay x ON x.payment_id = p.id
       WHERE p_known_at IS NOT NULL AND p.company_id = p_company AND p.direction = 'out'
         AND p.method = 'cash' AND x.eff <= p_as_of AND (x.ended IS NULL OR x.ended > p_as_of)
      UNION ALL
      SELECT e.supplier_id, e.id, e.expense_date, coalesce(e.decided_at,e.proposed_at), e.total_centimes
        FROM public.expenses e
       WHERE e.company_id = p_company AND e.paid_from = 'cash' AND e.expense_date <= p_as_of
         AND p_known_at IS NOT NULL
         AND app._ledger_vat_event_before_filing(p_company, 'expenses', e.id, 'status', 'confirmed',
                     coalesce(e.decided_at,e.proposed_at), p_known_at, v_filed_audit)
         AND (e.status = 'confirmed' OR (e.status = 'cancelled'
              AND (NOT app._ledger_vat_event_before_filing(p_company, 'expenses', e.id, 'status', 'cancelled',
                     e.cancelled_at, p_known_at, v_filed_audit) OR app._casablanca_day(e.cancelled_at) > p_as_of)))
    ),
    legacy_cash_running AS (
      SELECT e.*,
             sum(amt) OVER (PARTITION BY supplier_id, day ORDER BY ts, id ROWS UNBOUNDED PRECEDING) AS daily,
             sum(amt) OVER (PARTITION BY supplier_id, date_trunc('month', day::timestamp)
                            ORDER BY day, ts, id ROWS UNBOUNDED PRECEDING) AS monthly
        FROM legacy_cash e WHERE supplier_id IS NOT NULL
    ),
    legacy_over AS (
      SELECT e.id, CASE WHEN s.cash_deduction_mode = 'off' THEN 0
                        WHEN s.cash_deduction_mode = 'all' AND v.excess > 0 THEN e.amt
                        ELSE v.excess END AS excess
        FROM legacy_cash_running e
        CROSS JOIN LATERAL app._ledger_vat_cfg(p_company, e.day) s
        CROSS JOIN LATERAL (SELECT least(e.amt, greatest(0, e.daily - s.cash_deduction_day_limit_centimes,
                                         e.monthly - s.cash_deduction_month_limit_centimes))::bigint AS excess) v
    ),
    bill AS MATERIALIZED (
      SELECT s.id, s.kind::text AS kind, s.supplier_id, s.supplier_ref, s.invoice_date AS idate, s.total_centimes AS total
        FROM public.supplier_invoices s
       WHERE s.company_id = p_company AND s.status::text = 'confirmed' AND s.kind::text IN ('invoice', 'opening')
         AND (p_known_at IS NULL OR app._ledger_vat_event_before_filing(p_company, 'supplier_invoices', s.id, 'status', 'confirmed',
                     s.decided_at, p_known_at, v_filed_audit))
         AND s.invoice_date <= p_as_of AND s.id IN (SELECT al.doc FROM al)
    ),
    cn AS MATERIALIZED (
      SELECT c.id AS cid, c.corrects_id AS bid, c.total_centimes AS total
        FROM public.supplier_invoices c
        JOIN bill ON bill.id = c.corrects_id AND bill.kind = 'invoice'
       WHERE c.company_id = p_company AND c.kind::text = 'credit_note' AND c.status::text = 'confirmed' AND c.invoice_date <= p_as_of
         AND (p_known_at IS NULL OR app._ledger_vat_event_before_filing(p_company, 'supplier_invoices', c.id, 'status', 'confirmed',
                     c.decided_at, p_known_at, v_filed_audit))
    ),
    bl AS (
      SELECT m.bid, l.vat_rate_bp AS rate, (l.account_id = ANY (v_acc_ass)) AS assets,
             sum(l.debit_centimes - l.credit_centimes)::bigint AS v,
             sum(CASE WHEN l.debit_centimes > 0 THEN 1 ELSE -1 END * coalesce(l.vat_base_centimes, 0))::bigint AS b
        FROM (SELECT bill.id AS sid, bill.id AS bid FROM bill WHERE bill.kind = 'invoice'
              UNION ALL
              SELECT cn.cid, cn.bid FROM cn) m
        JOIN public.ledger_entries e ON e.company_id = p_company AND e.origin = 'auto' AND e.source_type = 'supplier_invoice'
                                    AND e.source_event = 'confirm' AND e.source_id = m.sid
        JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
       WHERE l.account_id = ANY (v_acc_all) AND l.vat_rate_bp IS NOT NULL
       GROUP BY m.bid, l.vat_rate_bp, (l.account_id = ANY (v_acc_ass))
    ),
    barr AS (
      SELECT y.bid, array_agg(y.rate ORDER BY y.rate, y.assets) AS rates, array_agg(y.assets ORDER BY y.rate, y.assets) AS assets,
             array_agg(y.v ORDER BY y.rate, y.assets) AS vats, array_agg(y.b ORDER BY y.rate, y.assets) AS bases
        FROM bl y GROUP BY y.bid
    ),
    cnt AS (SELECT cn.bid, sum(cn.total)::bigint AS total FROM cn GROUP BY cn.bid),
    bfin0 AS (
      SELECT d.id, d.kind, d.supplier_id, d.idate,
             CASE WHEN d.kind = 'opening' THEN CASE WHEN ov.id IS NOT NULL THEN ARRAY[ov.vat_rate_bp] ELSE ARRAY[0] END ELSE r.rates END AS rates,
             CASE WHEN d.kind = 'opening' THEN ARRAY[false] ELSE r.assets END AS assets,
             CASE WHEN d.kind = 'opening' THEN CASE WHEN ov.id IS NOT NULL THEN ARRAY[least(ov.vat_centimes, d.total)] ELSE ARRAY[0::bigint] END
                  ELSE r.vats END AS vats,
             CASE WHEN d.kind = 'opening' THEN CASE WHEN ov.id IS NOT NULL THEN ARRAY[d.total - least(ov.vat_centimes, d.total)] ELSE ARRAY[d.total] END
                  ELSE r.bases END AS bases,
             CASE WHEN d.kind = 'opening' THEN d.total ELSE d.total - coalesce(t.total, 0) END AS t,
             CASE WHEN d.kind = 'opening' AND ov.id IS NULL THEN 'opening_vat_unconfirmed' END AS flag,
             -- What a supplier document lacks for the Simpl-TVA relevé (NULL = complete): same text as _ledger_vat_missing.
             nullif(array_to_string(ARRAY[
               CASE WHEN sp.id IS NULL OR btrim(coalesce(CASE WHEN hs.id IS NULL THEN sp.ice ELSE hs.new_row->>'ice' END, '')) = '' THEN 'ICE manquant' END,
               CASE WHEN sp.id IS NULL OR btrim(coalesce(CASE WHEN hs.id IS NULL THEN sp.tax_id ELSE hs.new_row->>'tax_id' END, '')) = '' THEN 'IF manquant' END,
               CASE WHEN d.kind <> 'opening' AND btrim(coalesce(d.supplier_ref, '')) = '' THEN 'N° de facture manquant' END], ', '), '') AS miss
        FROM bill d
        LEFT JOIN barr r ON r.bid = d.id
        LEFT JOIN cnt t ON t.bid = d.id
        LEFT JOIN public.ledger_opening_vat ov ON ov.company_id = p_company AND ov.supplier_invoice_id = d.id AND d.kind = 'opening'
                                         AND (p_known_at IS NULL OR app._ledger_vat_event_before_filing(p_company, 'ledger_opening_vat', ov.id, NULL, NULL,
                     ov.created_at, p_known_at, v_filed_audit))
        LEFT JOIN public.suppliers sp ON sp.company_id = p_company AND sp.id = d.supplier_id
        LEFT JOIN LATERAL (
          SELECT e.id, e.new_row FROM public.audit_log e
           WHERE p_known_at IS NOT NULL AND e.company_id = p_company AND e.table_name = 'suppliers'
             AND e.row_id = d.supplier_id::text AND e.id < v_filed_audit ORDER BY e.id DESC LIMIT 1
        ) hs ON true
    ),
    bfin AS MATERIALIZED (
      SELECT f.*, jsonb_build_array(f.t, f.rates, f.assets, f.bases, f.vats) AS bill_basis, array_length(f.rates, 1) AS n, (SELECT coalesce(sum(x), 0) FROM unnest(f.vats) x)::bigint AS v
        FROM bfin0 f WHERE f.rates IS NOT NULL AND f.t > 0
    ),
    l1 AS (
      SELECT f.id AS doc, f.kind, f.idate, f.t, f.v, f.n, f.rates, f.assets, f.vats, f.bases, f.flag, f.miss, f.bill_basis,
             a.aid, a.amt, a.pid, a.eff, a.pts, a.pamt, coalesce(k.rk, 'infinity'::date) AS rk,
             (sum(a.amt) OVER w)::bigint AS cum_a,
             CASE WHEN a.method <> 'cash' THEN 0::bigint
                  WHEN p_known_at IS NOT NULL THEN coalesce(h.excess, 0)
                  ELSE app._ledger_vat_cash_over(p_company, f.supplier_id, a.paid_on, a.pts, a.pid, a.pamt, p_as_of) END AS over
        FROM al a JOIN bfin f ON f.id = a.doc
        LEFT JOIN rk k ON k.aid = a.aid
        LEFT JOIN legacy_over h ON h.id = a.pid
      WINDOW w AS (PARTITION BY f.id ORDER BY coalesce(k.rk, 'infinity'::date), a.eff, a.pts, a.aid ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
    ),
    l2 AS (
      SELECT q.*, CASE WHEN q.cum_a >= q.t THEN q.v ELSE least(q.v, greatest(0, round(q.cum_a::numeric * q.v / q.t)::bigint)) END AS s_cum FROM l1 q
    ),
    l3 AS (
      SELECT q.*, q.s_cum - coalesce(lag(q.s_cum) OVER w, 0) AS share
        FROM l2 q
      WINDOW w AS (PARTITION BY q.doc ORDER BY q.rk, q.eff, q.pts, q.aid)
    ),
    l4 AS (
      SELECT q.*, CASE WHEN q.over > 0 THEN round(q.share::numeric * q.over / q.pamt)::bigint ELSE 0::bigint END AS lost_i FROM l3 q
    ),
    -- Per-rate increments along the entitlement curve; the first unfiled allocation
    -- follows all surviving filed allocations regardless of its payment date.
    l6 AS (
      SELECT q.*, app._ledger_vat_split_mono(q.s_cum, q.vats) AS sc FROM l4 q
    ),
    l7 AS (
      SELECT q.*, coalesce(lag(q.sc) OVER w, array_fill(0::bigint, ARRAY[q.n])) AS sp
        FROM l6 q
      WINDOW w AS (PARTITION BY q.doc ORDER BY q.rk, q.eff, q.pts, q.aid)
    ),
    -- 0317: split cash loss over each payment's own gross VAT, never the bill-wide weights.
    l8 AS (
      SELECT q.*, CASE WHEN q.lost_i = 0 THEN array_fill(0::bigint, ARRAY[q.n])
                       ELSE app._ledger_vat_split_mono(q.lost_i, (SELECT array_agg(u.a - u.b ORDER BY u.o) FROM unnest(q.sc, q.sp) WITH ORDINALITY AS u (a, b, o)))
                  END AS lc
        FROM l7 q
    ),
    model AS (
      SELECT l.doc, l.pid, l.aid, l.eff, l.rk, l.idate, l.pts, l.kind, l.miss, l.flag, l.pamt, l.over, l.bill_basis,
             gs.i, l.rates[gs.i] AS rate, l.assets[gs.i] AS assets, l.bases[gs.i] AS max_base, l.vats[gs.i] AS max_vat,
             b.cum_base, l.sc[gs.i] AS cum_vat,
             b.cum_base - CASE WHEN l.cum_a - l.amt >= l.t THEN l.bases[gs.i]
               ELSE least(l.bases[gs.i], greatest(0, round(l.bases[gs.i]::numeric * (l.cum_a - l.amt) / l.t)::bigint)) END AS mb,
             l.sc[gs.i] - l.sp[gs.i] AS mv, l.lc[gs.i] AS ml
        FROM l8 l CROSS JOIN LATERAL generate_series(1, l.n) AS gs(i)
        CROSS JOIN LATERAL (SELECT CASE WHEN l.cum_a >= l.t THEN l.bases[gs.i]
             ELSE least(l.bases[gs.i], greatest(0, round(l.bases[gs.i]::numeric * l.cum_a / l.t)::bigint)) END AS cum_base) b
    ),
    -- Releasing a neighbour changes the position on the cumulative curve, not
    -- the surviving payment. Revalue a filed share only when the bill itself
    -- changes (for example a credit note), or its own cash ceiling changes.
    retained AS (
      SELECT m.*, p.lost AS filed_lost, p.model_lost AS prior_ml, p.vat AS prior_vat,
             p.bill_basis AS prior_basis, p.cash_excess AS prior_over,
             CASE WHEN p.bill_basis = m.bill_basis THEN p.base
                  WHEN p.base IS NULL OR p.base = p.model_base THEN m.mb
                  WHEN m.mb = p.model_base THEN p.base
                  ELSE greatest(0, least(m.max_base, p.base + (m.mb - p.model_base))) END AS kept_base,
             CASE WHEN p.bill_basis = m.bill_basis THEN p.vat
                  WHEN p.vat IS NULL OR p.vat = p.model_vat THEN m.mv
                  WHEN m.mv = p.model_vat THEN p.vat
                  ELSE greatest(0, least(m.max_vat, p.vat + (m.mv - p.model_vat))) END AS kept_vat
        FROM model m LEFT JOIN previous p ON (p.aid,p.rate,p.assets) = (m.aid,m.rate,m.assets)
    ),
    residual AS (
      SELECT q.*,
             coalesce(sum(kept_base) FILTER (WHERE rk <> 'infinity') OVER bucket,0)::bigint AS filed_base,
             coalesce(sum(kept_vat) FILTER (WHERE rk <> 'infinity') OVER bucket,0)::bigint AS filed_vat,
             coalesce(sum(kept_base - mb) FILTER (WHERE rk <> 'infinity') OVER bucket,0) AS base_diff,
             coalesce(sum(kept_vat - mv) FILTER (WHERE rk <> 'infinity') OVER bucket,0) AS vat_diff,
             row_number() OVER (PARTITION BY doc,rate,assets,(rk = 'infinity') ORDER BY rk,eff,pts,aid) AS seq
        FROM retained q WINDOW bucket AS (PARTITION BY doc,rate,assets)
    ),
    -- Where an older filing differs from the model, a new allocation only takes
    -- entitlement beyond the surviving filed base/gross, bucket by bucket.
    shares AS MATERIALIZED (
      SELECT q.*,
             CASE WHEN rk <> 'infinity' THEN kept_base WHEN base_diff = 0 THEN mb
                  ELSE greatest(0,cum_base - filed_base) -
                       CASE WHEN seq = 1 THEN 0 ELSE greatest(0,cum_base - mb - filed_base) END END AS b,
             CASE WHEN rk <> 'infinity' THEN kept_vat WHEN vat_diff = 0 THEN mv
                  ELSE greatest(0,cum_vat - filed_vat) -
                       CASE WHEN seq = 1 THEN 0 ELSE greatest(0,cum_vat - mv - filed_vat) END END AS v
        FROM residual q
    ),
    -- Any change from model gross needs the cash-loss split over this allocation's actual gross.
    corrected_loss AS (
      SELECT aid, app._ledger_vat_split_mono(round(sum(v) * max(over) / max(pamt))::bigint,
                       array_agg(v ORDER BY i)) AS losses
        FROM shares WHERE over > 0 GROUP BY aid HAVING bool_or(v <> mv)
    ),
    brow AS (
      SELECT CASE WHEN s.kind = 'opening' THEN 'old_bill' ELSE 'bill' END AS r_kind, s.doc AS r_doc, s.pid AS r_pay,
             s.eff AS r_eff, s.rate AS r_rate, s.assets AS r_assets, s.b AS r_base, s.v AS r_vat,
             CASE WHEN s.filed_lost IS NULL THEN loss.amount
                  WHEN s.over = s.prior_over AND (s.bill_basis = s.prior_basis
                    OR (s.v = s.prior_vat AND loss.amount = s.prior_ml)) THEN s.filed_lost
                  WHEN s.over = 0 THEN 0 WHEN s.over = s.pamt THEN s.v
                  ELSE greatest(0, least(s.v, s.filed_lost + (loss.amount - s.prior_ml))) END AS r_lost,
             c.vat_prorata_bp AS r_prorata, s.miss AS r_excluded, s.flag AS r_flag,
             s.aid, nullif(s.rk, 'infinity'::date) AS first_end, s.mb AS model_base, s.mv AS model_vat, loss.amount AS model_lost,
             s.bill_basis, s.over AS cash_excess,
             1 AS g, s.idate AS k1, s.doc AS k2, s.eff AS k3, s.pts AS k4, s.aid AS k5, s.i::bigint AS k6, 0 AS k7
        FROM shares s LEFT JOIN corrected_loss cl ON cl.aid = s.aid
        CROSS JOIN LATERAL (SELECT coalesce(cl.losses[s.i], s.ml) AS amount) loss
        LEFT JOIN cfg c ON s.eff >= c.f AND s.eff < c.t
    ),
    -- Expenses: paid on the spot, so deducted on their own date; a cancelled one nets to zero from its cancel day.
    ex AS MATERIALIZED (
      SELECT e.id, e.supplier_id, e.expense_date, e.paid_from, e.total_centimes AS total, coalesce(e.decided_at, e.proposed_at) AS ts,
             CASE WHEN e.status::text = 'cancelled' THEN app._casablanca_day(e.cancelled_at) END AS cancel_day
        FROM public.expenses e
       WHERE p_known_at IS NULL AND e.company_id = p_company AND e.status::text IN ('confirmed', 'cancelled')
         AND e.expense_date >= v_b AND e.expense_date <= p_as_of
    ),
    el AS MATERIALIZED (
      SELECT x.id, l.vat_rate_bp AS rate, (l.account_id = ANY (v_acc_ass)) AS assets,
             sum(l.debit_centimes - l.credit_centimes)::bigint AS v,
             sum(CASE WHEN l.debit_centimes > 0 THEN 1 ELSE -1 END * coalesce(l.vat_base_centimes, 0))::bigint AS b
        FROM ex x
        JOIN public.ledger_entries e ON e.company_id = p_company AND e.origin = 'auto' AND e.source_type = 'expense' AND e.source_id = x.id
                                    AND ((e.source_event = 'confirm') OR (e.source_event = 'cancel' AND x.cancel_day <= p_as_of))
        JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
       WHERE l.account_id = ANY (v_acc_all) AND l.vat_rate_bp IS NOT NULL
       GROUP BY x.id, l.vat_rate_bp, (l.account_id = ANY (v_acc_ass))
      HAVING sum(l.debit_centimes - l.credit_centimes) <> 0
    ),
    exo AS MATERIALIZED (
      SELECT x.id, x.expense_date, x.total,
             CASE WHEN x.paid_from = 'cash' AND x.supplier_id IS NOT NULL AND x.total > 0
                  THEN app._ledger_vat_cash_over(p_company, x.supplier_id, x.expense_date, x.ts, x.id, x.total, p_as_of) ELSE 0::bigint END AS over,
             nullif(array_to_string(ARRAY[
               CASE WHEN sp.id IS NULL OR btrim(coalesce(sp.ice, '')) = '' THEN 'ICE manquant' END,
               CASE WHEN sp.id IS NULL OR btrim(coalesce(sp.tax_id, '')) = '' THEN 'IF manquant' END], ', '), '') AS miss
        FROM ex x
        LEFT JOIN public.suppliers sp ON sp.company_id = p_company AND sp.id = x.supplier_id
       WHERE x.id IN (SELECT el.id FROM el)
    ),
    erow AS (
      SELECT 'expense'::text AS r_kind, o.id AS r_doc, NULL::uuid AS r_pay, o.expense_date AS r_eff, g.rate AS r_rate, g.assets AS r_assets,
             g.b AS r_base, g.v AS r_vat,
             CASE WHEN o.over > 0 THEN round(g.v::numeric * o.over / o.total)::bigint ELSE 0::bigint END AS r_lost,
             c.vat_prorata_bp AS r_prorata, o.miss AS r_excluded, NULL::text AS r_flag,
             NULL::uuid AS aid, NULL::date AS first_end, NULL::bigint AS model_base, NULL::bigint AS model_vat, NULL::bigint AS model_lost,
             NULL::jsonb AS bill_basis, NULL::bigint AS cash_excess,
             2 AS g, o.expense_date AS k1, o.id AS k2, NULL::date AS k3, NULL::timestamptz AS k4, NULL::uuid AS k5, g.rate::bigint AS k6,
             CASE WHEN g.assets THEN 1 ELSE 0 END AS k7
        FROM el g
        JOIN exo o ON o.id = g.id
        LEFT JOIN cfg c ON o.expense_date >= c.f AND o.expense_date < c.t
    )
    SELECT z.r_kind, z.r_doc, z.r_pay, z.r_eff, z.r_rate, z.r_assets, z.r_base, z.r_vat, z.r_lost, z.r_prorata, z.r_excluded, z.r_flag,
           z.aid, z.first_end, z.model_base, z.model_vat, z.model_lost, z.bill_basis, z.cash_excess
      FROM (SELECT * FROM brow UNION ALL SELECT * FROM erow) z
     ORDER BY z.g, z.k1, z.k2, z.k3, z.k4, z.k5, z.k6, z.k7;
  END
  $$;

ALTER FUNCTION app._ledger_vat_ded_state(uuid,date,timestamptz,uuid[]) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_vat_ded_state(uuid,date,timestamptz,uuid[]) FROM PUBLIC, app_user;

CREATE OR REPLACE FUNCTION app._ledger_vat_ded_rows(p_company uuid, p_as_of date)
  RETURNS TABLE (r_kind text, r_doc uuid, r_pay uuid, r_eff date, r_rate integer, r_assets boolean, r_base bigint, r_vat bigint,
                 r_lost bigint, r_prorata integer, r_excluded text, r_flag text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT r_kind, r_doc, r_pay, r_eff, r_rate, r_assets, r_base, r_vat, r_lost, r_prorata, r_excluded, r_flag
      FROM app._ledger_vat_ded_state(p_company,p_as_of)
  $$;

-- Bootstrap exactly one checkpoint per company with pre-checkpoint filings.
-- A source allocation can have all three rounded amounts zero and still belong to the
-- latest filing's cohort. Derive cohort membership from the model, not the relevé.
WITH latest AS MATERIALIZED (
  SELECT DISTINCT ON (r.company_id)
         r.company_id, r.period_end, r.id AS return_id, r.declared_at
    FROM public.vat_returns r
   ORDER BY r.company_id, r.period_end DESC, r.id DESC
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

CREATE FUNCTION app._ledger_vat_compute_filing(p_company uuid, p_year integer, p_period integer, p_kind text,
                                               p_filing boolean, OUT o_fig jsonb, OUT o_ded jsonb, OUT o_checkpoint jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s        public.ledger_settings;
    v_start  date;
    v_end    date;
    v_prev   date;
    v_prevj  jsonb;
    v_dpre   jsonb;
    v_dend   jsonb;
    v_old    jsonb;
    v_rows   jsonb;
    v_coll   bigint;
    v_ded    bigint;
    v_lost   bigint;
    v_wh     bigint;
    v_avail  bigint;
    v_base   bigint;
    v_used   bigint;
    v_credit_acc uuid;
  BEGIN
    SELECT * INTO s FROM public.ledger_settings x WHERE x.company_id = p_company;
    v_start := app._ledger_vat_pstart(p_kind, p_year, p_period);
    v_end := app._ledger_vat_pend(p_kind, p_year, p_period);
    IF v_end < s.books_start THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    v_prev := (SELECT max(r.period_end) FROM public.vat_returns r WHERE r.company_id = p_company AND r.period_end < v_start);
    -- What came before: the frozen lines of the declared returns, or, when undeclared periods lie between (a view of a later
    -- period, which cannot be declared yet), the cumulative figure of the day before the period (what those periods would hold).
    IF v_prev IS NULL OR v_prev < v_start - 1 THEN
      IF v_start - 1 >= s.books_start THEN
        v_dpre := app._ledger_vat_ded_json(p_company, v_start - 1);
        SELECT coalesce(jsonb_agg(jsonb_build_object('side', c.side, 'line', c.line, 'vat_rate_bp', c.vat_rate_bp,
                                                     'base_centimes', c.base_centimes, 'vat_centimes', c.vat_centimes)), '[]'::jsonb)
          INTO v_prevj FROM app._ledger_vat_cum(p_company, v_start - 1, v_dpre) c;
      ELSE
        v_dpre := '[]'::jsonb;
        v_prevj := '[]'::jsonb;
      END IF;
    ELSE
      SELECT coalesce(jsonb_agg(jsonb_build_object('side', x.side, 'line', x.line, 'vat_rate_bp', x.vat_rate_bp,
                                                   'base_centimes', x.base_centimes, 'vat_centimes', x.vat_centimes)), '[]'::jsonb)
        INTO v_prevj
        FROM public.vat_returns r
        CROSS JOIN LATERAL jsonb_to_recordset(r.lines) AS x (side text, line text, vat_rate_bp integer, base_centimes bigint, vat_centimes bigint, flag text)
       WHERE r.company_id = p_company AND r.period_end < v_start;
    END IF;

    IF p_filing THEN
      SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'r_kind', x.r_kind, 'r_doc', x.r_doc, 'r_pay', x.r_pay, 'r_eff', x.r_eff,
                 'r_rate', x.r_rate, 'r_assets', x.r_assets, 'r_base', x.r_base, 'r_vat', x.r_vat,
                 'r_lost', x.r_lost, 'r_prorata', x.r_prorata, 'r_excluded', x.r_excluded, 'r_flag', x.r_flag)), '[]'::jsonb),
             coalesce(jsonb_agg(jsonb_build_object(
                 'aid', x.aid, 'first_end', coalesce(x.first_end, v_end), 'rate', x.r_rate,
                 'assets', x.r_assets, 'base', x.r_base, 'vat', x.r_vat, 'lost', x.r_lost,
                 'model_base', x.model_base, 'model_vat', x.model_vat, 'model_lost', x.model_lost,
                 'bill_basis', x.bill_basis, 'cash_excess', x.cash_excess))
                 FILTER (WHERE x.aid IS NOT NULL), '[]'::jsonb)
        INTO v_dend, o_checkpoint
        FROM app._ledger_vat_ded_state(p_company, v_end) x;
    ELSE
      v_dend := app._ledger_vat_ded_json(p_company, v_end);
    END IF;
    o_ded := app._ledger_vat_ded_period(p_company, v_start, v_end, v_dend, v_dpre);

    -- Items paid more than 12 months before the end of the period and counted only now: flag on their (rate, class) row.
    SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('rate', x.rate, 'line', CASE WHEN x.assets THEN 'assets' ELSE 'charges' END)), '[]'::jsonb)
      INTO v_old FROM jsonb_to_recordset(o_ded) AS x (rate integer, assets boolean, excluded text, flag text)
     WHERE x.excluded IS NULL AND x.flag LIKE '%over_12_months%';

    SELECT coalesce(jsonb_agg(jsonb_build_object('side', z.side, 'line', z.line, 'vat_rate_bp', z.rate, 'base_centimes', z.base,
                                                 'vat_centimes', z.vat, 'flag', z.flag) ORDER BY z.side, z.line, z.rate), '[]'::jsonb)
      INTO v_rows
      FROM (
        SELECT coalesce(c.side, p.side) AS side, coalesce(c.line, p.line) AS line, coalesce(c.vat_rate_bp, p.vat_rate_bp) AS rate,
               (coalesce(c.base_centimes, 0) - coalesce(p.b, 0))::bigint AS base, (coalesce(c.vat_centimes, 0) - coalesce(p.v, 0))::bigint AS vat,
               CASE WHEN coalesce(c.line, p.line) = 'exempt:art91_without_deduction'
                         AND (app._ledger_vat_cfg(p_company, v_end)).vat_prorata_bp = 10000
                    THEN concat_ws(',', c.flag, 'art91_prorata_100')
                    WHEN coalesce(c.side, p.side) = 'deductible'
                         AND EXISTS (SELECT 1 FROM jsonb_to_recordset(v_old) AS o (rate integer, line text)
                                      WHERE o.rate = coalesce(c.vat_rate_bp, p.vat_rate_bp) AND o.line = coalesce(c.line, p.line))
                    THEN concat_ws(',', c.flag, 'over_12_months')
                    ELSE c.flag END AS flag
          FROM (SELECT y.side, y.line, y.vat_rate_bp, sum(y.base_centimes)::bigint AS base_centimes, sum(y.vat_centimes)::bigint AS vat_centimes,
                       nullif(string_agg(DISTINCT y.flag, ','), '') AS flag
                  FROM app._ledger_vat_cum(p_company, v_end, v_dend) y GROUP BY y.side, y.line, y.vat_rate_bp) c
          FULL JOIN (SELECT x.side, x.line, x.vat_rate_bp, sum(x.base_centimes)::bigint AS b, sum(x.vat_centimes)::bigint AS v
                       FROM jsonb_to_recordset(v_prevj) AS x (side text, line text, vat_rate_bp integer, base_centimes bigint, vat_centimes bigint)
                      WHERE x.side <> 'flag'
                      GROUP BY x.side, x.line, x.vat_rate_bp) p
            ON c.side = p.side AND c.line = p.line AND c.vat_rate_bp = p.vat_rate_bp
      ) z
     WHERE z.base <> 0 OR z.vat <> 0;

    SELECT coalesce(sum(x.vat_centimes) FILTER (WHERE x.side = 'collected'), 0), coalesce(sum(x.vat_centimes) FILTER (WHERE x.side = 'deductible'), 0),
           coalesce(sum(x.vat_centimes) FILTER (WHERE x.side = 'lost'), 0), coalesce(sum(x.vat_centimes) FILTER (WHERE x.side = 'withheld'), 0)
      INTO v_coll, v_ded, v_lost, v_wh
      FROM jsonb_to_recordset(v_rows) AS x (side text, vat_centimes bigint);
    v_credit_acc := (app._ledger_rule(p_company, 'vat_credit')).account_id;
    SELECT greatest(coalesce(sum(l.debit_centimes - l.credit_centimes), 0), 0) INTO v_avail
      FROM public.ledger_lines l WHERE l.company_id = p_company AND l.account_id = v_credit_acc AND l.entry_date <= v_end;
    v_base := v_coll - v_ded - v_wh;
    v_used := least(v_avail, greatest(v_base, 0));
    o_fig := v_rows || (SELECT jsonb_agg(jsonb_build_object('side', t.side, 'line', t.line, 'vat_rate_bp', 0, 'base_centimes', 0::bigint,
                                                            'vat_centimes', t.amt, 'flag', NULL::text) ORDER BY t.ord)
                          FROM (VALUES (1, 'total', 'collected', v_coll), (2, 'total', 'deductible', v_ded), (3, 'total', 'lost', v_lost),
                                       (4, 'total', 'withheld', v_wh), (5, 'total', 'credit_used', v_used),
                                       (6, 'total', 'due', greatest(v_base - v_used, 0)), (7, 'total', 'credit', greatest(-v_base, 0)))
                               AS t (ord, side, line, amt));
  END
  $$;

ALTER FUNCTION app._ledger_vat_compute_filing(uuid, integer, integer, text, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_compute_filing(uuid, integer, integer, text, boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app._ledger_vat_compute(p_company uuid, p_year integer, p_period integer, p_kind text, OUT o_fig jsonb, OUT o_ded jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT c.o_fig, c.o_ded FROM app._ledger_vat_compute_filing(p_company, p_year, p_period, p_kind, false) c
  $$;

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

    -- The figures, relevé rows and deduction checkpoint share one cumulative pass.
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
    -- Settlement entry.
    v_lostacc := (app._ledger_rule(v_company, 'vat_lost_charge')).account_id;
    FOR r IN SELECT x.side, x.line, x.vat_rate_bp AS rate, x.vat_centimes AS vat
               FROM jsonb_to_recordset(coalesce(v_fig, '[]'::jsonb)) AS x (side text, line text, vat_rate_bp integer, vat_centimes bigint)
              WHERE x.side IN ('collected', 'withheld', 'deductible', 'lost') AND x.vat_centimes <> 0 LOOP
      IF r.side = 'collected' THEN
        v_acc := (CASE WHEN r.line = 'advance' THEN app._ledger_rule(v_company, 'vat_on_advances')
                       ELSE app._ledger_rule(v_company, 'vat_collected', NULL, NULL, r.rate) END).account_id;
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_acc, 'debit', greatest(r.vat, 0), 'credit', greatest(-r.vat, 0),
                                                                    'label', 'TVA facturée déclarée'));
      ELSIF r.side = 'withheld' THEN
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'account_id', (app._ledger_rule(v_company, 'vat_withheld')).account_id, 'credit', greatest(r.vat, 0), 'debit', greatest(-r.vat, 0),
          'label', 'TVA retenue à la source'));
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
                                    due_centimes, credit_centimes, entry_id, declared_by)
    VALUES (v_id, v_company, p_year, p_period, v_kind, v_start, v_end, (app._ledger_vat_cfg(v_company, v_end)).vat_regime,
            coalesce((SELECT jsonb_agg(e) FROM jsonb_array_elements(coalesce(v_fig, '[]'::jsonb)) e WHERE e ->> 'side' <> 'total'), '[]'::jsonb),
            v_ded, v_coll, v_dedt, v_wh, v_lost, v_used, v_due, v_credit, v_entry, app.current_user_id());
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
