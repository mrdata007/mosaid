-- 1622 Follow-up fixes: cheques, VAT deductions, workshop, lock order; four readers read less. (REVIEW STOP: money; stock).
--
-- 1. app._payment_day: the day from which the next step of a payment may be recorded. A paper back to recorded / deposited after an
--    undone clearing goes back to the day of its history, whenever it was undone. No row is rewritten.
-- 2. app._ledger_vat_ded_declared: a deduction already declared keeps the base it was declared with when only its rounding differs
--    (same VAT, less than 1 DH, nothing else new on the bill): the next period does not take it up again.
-- 3. app._document_open_rows_for, app._ledger_pending_events: app._payment_status_live written set-wise, same rows.
--    The first keeps its speed whatever number of rows the planner expects (a function in SQL is planned without its values).
-- 4. app._collection_on_account, app._aging, app._credit_rows: sums made once per document and payment, same amounts.
-- 5. app.issued_unlink_bank_line_once: a paper that came back unpaid answers instrument_bounced, as app.bank_undo_once.
-- 6. app.propose_material_usage: never the damaged store nor a site store, as app.add_material_usage (1617). Sent without a store,
--    the line is on the default store, as before.
-- 7. app.set_item_stock_settings: company, cost row, then item, the order of the stock movements.
--
-- Patched in place, from: set_payment_status 1320, bank_proposals 1601, bank_line_choices, issued_unlink_bank_line_once, _aging,
-- _collection_on_account, _document_open_rows_for, _ledger_pending_events, propose_material_usage 1621,
-- issued_bank_line_candidates 0998, _ledger_vat_ded_period and _ledger_vat_compute_filing 1620, _credit_rows 1604,
-- set_item_stock_settings 1606. The VAT part is guarded as 1620.

CREATE FUNCTION app._payment_day(p public.payments)
RETURNS date LANGUAGE sql STABLE SET search_path = pg_catalog, app, public AS $$
  SELECT CASE WHEN p.status IN ('recorded', 'deposited') AND p.status_changed_on > p.paid_on
              THEN least(p.status_changed_on, (SELECT h.on_day FROM app._payment_status_live h
                                                WHERE h.company_id = p.company_id AND h.payment_id = p.id ORDER BY h.seq DESC LIMIT 1))
              ELSE p.status_changed_on END
$$;
ALTER FUNCTION app._payment_day(public.payments) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payment_day(public.payments) FROM PUBLIC, app_user;

-- p_cur: the rows of app._ledger_vat_ded_json up to the end of the period that starts on p_start.
-- Only the payments of a bill where nothing else has moved since it was declared: no credit note, the same allocations, and no other
-- difference on any of its rows. A new payment, a cancelled one or a credit note, however small, is always in the list.
CREATE FUNCTION app._ledger_vat_ded_declared(p_company uuid, p_start date, p_cur jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, public AS $$
BEGIN
  -- Only against frozen returns that reach the period, as app._ledger_vat_ded_period.
  IF NOT EXISTS (SELECT 1 FROM public.vat_returns r WHERE r.company_id = p_company AND r.period_end = p_start - 1) THEN
    RETURN p_cur;
  END IF;
  RETURN (
    WITH cur AS (
      SELECT e.d, e.n FROM jsonb_array_elements(p_cur) WITH ORDINALITY AS e (d, n)
    ), both_sides AS (
      -- One pass over both sides: what is declared (n null) and what is found today.
      SELECT cur.n, cur.d->>'r_doc' AS doc, cur.d->>'r_pay' AS pay, (cur.d->>'r_rate')::integer AS rate, cur.d->>'r_assets' AS assets,
             (cur.d->>'r_excluded') IS NOT NULL AS ex, (cur.d->>'r_base')::bigint AS base, (cur.d->>'r_vat')::bigint AS vat, (cur.d->>'r_lost')::bigint AS lost
        FROM cur WHERE cur.d->>'r_kind' = 'bill'
      UNION ALL
      SELECT NULL, y.d->>'doc', y.d->>'pay', (y.d->>'rate')::integer, y.d->>'assets',
             (y.d->>'excluded') IS NOT NULL, (y.d->>'base')::bigint, (y.d->>'vat')::bigint, (y.d->>'lost')::bigint
        FROM public.vat_returns r CROSS JOIN LATERAL jsonb_array_elements(r.deductions) AS y (d)
       WHERE r.company_id = p_company AND r.period_end < p_start AND y.d->>'kind' = 'bill'
    ), sums AS (
      SELECT z.doc, z.pay, z.rate, min(z.n) AS n, count(z.n) > 0 AND count(*) > count(z.n) AS paired,
             sum(CASE WHEN z.n IS NULL THEN z.base ELSE -z.base END)::bigint AS base,
             sum(CASE WHEN z.n IS NULL THEN z.vat ELSE -z.vat END) = 0 AND sum(CASE WHEN z.n IS NULL THEN z.lost ELSE -z.lost END) = 0 AS same_vat
        FROM both_sides z GROUP BY z.doc, z.pay, z.rate, z.assets, z.ex
    ), bills AS (
      SELECT s.doc FROM sums s GROUP BY s.doc
      HAVING bool_or(s.base <> 0) AND bool_and(s.base = 0 AND s.same_vat
                                               OR s.paired AND s.same_vat AND s.rate > 0 AND s.pay IS NOT NULL AND abs(s.base) <= 99)
    ), filed AS MATERIALIZED (
      SELECT (x->>'aid')::uuid AS aid
        FROM (SELECT h.allocations FROM app.vat_deduction_checkpoints h
               WHERE h.company_id = p_company AND h.period_end < p_start ORDER BY h.period_end DESC LIMIT 1) h
        CROSS JOIN LATERAL jsonb_array_elements(h.allocations) x
    ), rounding AS (
      SELECT s.n, s.base FROM sums s JOIN bills b ON b.doc = s.doc
       WHERE s.base <> 0
         AND NOT EXISTS (SELECT 1 FROM public.supplier_invoices c
                          WHERE c.company_id = p_company AND c.corrects_id = b.doc::uuid AND c.status = 'confirmed')
         AND NOT EXISTS (SELECT 1 FROM public.payment_allocations a
                          WHERE a.company_id = p_company AND a.supplier_invoice_id = b.doc::uuid
                            AND (a.released_at IS NULL) <> (a.id IN (SELECT f.aid FROM filed f WHERE f.aid IS NOT NULL)))
    )
    SELECT coalesce(jsonb_agg(CASE WHEN s.n IS NULL THEN cur.d
                                   ELSE jsonb_set(cur.d, '{r_base}', to_jsonb((cur.d->>'r_base')::bigint + s.base)) END ORDER BY cur.n), '[]'::jsonb)
      FROM cur LEFT JOIN rounding s ON s.n = cur.n);
END $$;
ALTER FUNCTION app._ledger_vat_ded_declared(uuid,date,jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_vat_ded_declared(uuid,date,jsonb) FROM PUBLIC, app_user;

SET LOCAL check_function_bodies = off;  -- as 1601
DO $patch$
DECLARE r record; body text; n int; guarded boolean;
BEGIN
  guarded := (SELECT count(*) FROM public.schema_migrations WHERE version IN ('0324', '0331', '0332')) < 3;
  FOR r IN SELECT * FROM (VALUES
    -- 1
    (false, 'app.set_payment_status(uuid,app.payment_status,date,text,text)', 1,
     $o$p_on < p.status_changed_on$o$, $n$p_on < app._payment_day(p)$n$),
    (false, 'app.bank_proposals(uuid)', 1,
     $o$p.status_changed_on <= l.booked_on$o$, $n$app._payment_day(p) <= l.booked_on$n$),
    (false, 'app.bank_line_choices(uuid)', 1,
     $o$l.booked_on BETWEEN p.status_changed_on AND p.status_changed_on + co.bank_match_window_days$o$,
     $n$l.booked_on BETWEEN app._payment_day(p) AND p.status_changed_on + co.bank_match_window_days$n$),
    (false, 'app.issued_bank_line_candidates(uuid)', 1,
     $o$THEN p.paid_on ELSE p.status_changed_on END$o$, $n$THEN p.paid_on ELSE app._payment_day(p) END$n$),
    -- 2
    (true, 'app._ledger_vat_ded_period(uuid,date,date,jsonb,jsonb)', 1,
     $o$coalesce(p_cur, app._ledger_vat_ded_json(p_company, p_end))$o$,
     $n$coalesce(p_cur, app._ledger_vat_ded_declared(p_company, p_start, app._ledger_vat_ded_json(p_company, p_end)))$n$),
    (true, 'app._ledger_vat_compute_filing(uuid,integer,integer,text,boolean)', 1,
     $o$    o_ded := app._ledger_vat_ded_period($o$,
     $n$    v_dend := app._ledger_vat_ded_declared(p_company, v_start, v_dend);  -- 1622
    o_ded := app._ledger_vat_ded_period($n$),
    -- 3
    (false, 'app._document_open_rows_for(uuid,text,uuid,uuid[],date)', 1,
     $o$    st AS (
      SELECT DISTINCT ON (x.payment_id) x.payment_id, x.status
        FROM app._payment_status_live x, co
       WHERE x.company_id = co.id AND x.on_day <= p_as_of AND x.payment_id IN (SELECT al.payment_id FROM al)
       ORDER BY x.payment_id, x.on_day DESC, x.seq DESC
    ),
    pays AS (
      SELECT p.id, st.status
        FROM public.payments p
        CROSS JOIN co
        JOIN st ON st.payment_id = p.id
       WHERE p.company_id = co.id AND p.direction = p_direction AND p.paid_on <= p_as_of
         AND st.status NOT IN ('bounced', 'cancelled')
    ),
    sums AS (
      SELECT al.doc, sum(al.amount_centimes) AS paid,
             coalesce(sum(al.net) FILTER (WHERE p.status IN ('recorded', 'deposited')), 0) AS pending
        FROM al JOIN pays p ON p.id = al.payment_id
       GROUP BY al.doc
    ),
$o$,
     $n$    -- 1622: the payments of these allocations taken as one list; their statuses that day (the rows of app._payment_status_live,
    -- each history read once) and the payments themselves are looked up in lists built once, never joined row by row, so the
    -- work follows the number of payments whatever number the planner expects.
    ids AS MATERIALIZED (SELECT ARRAY(SELECT DISTINCT al.payment_id FROM al) AS list),
    st AS MATERIALIZED (
      SELECT DISTINCT ON (x.payment_id) x.payment_id, x.status
        FROM (SELECT y.payment_id, y.status, y.on_day, y.seq, lead(y.status) OVER k AS after, lag(y.status) OVER k AS before
                FROM public.payment_status_history y, co
               WHERE y.company_id = co.id AND y.payment_id = ANY ((SELECT ids.list FROM ids)::uuid[])
              WINDOW k AS (PARTITION BY y.payment_id ORDER BY y.seq)) x
       WHERE x.on_day <= p_as_of
         AND NOT (x.status = 'cleared' AND coalesce(x.after IN ('recorded', 'deposited'), false))
         AND NOT (x.status IN ('recorded', 'deposited') AND coalesce(x.before = 'cleared', false))
       ORDER BY x.payment_id, x.on_day DESC, x.seq DESC
    ),
    sums AS (
      SELECT z.doc, sum(z.amount_centimes) AS paid, coalesce(sum(z.net) FILTER (WHERE z.waiting), 0) AS pending
        FROM (SELECT al.doc, al.amount_centimes, al.net,
                     al.payment_id IN (SELECT st.payment_id FROM st WHERE st.status NOT IN ('bounced', 'cancelled'))
                       AND al.payment_id IN (SELECT p.id FROM public.payments p, co
                                              WHERE p.company_id = co.id AND p.direction = p_direction AND p.paid_on <= p_as_of
                                                AND p.id = ANY ((SELECT ids.list FROM ids)::uuid[])) AS counts,
                     al.payment_id IN (SELECT st.payment_id FROM st WHERE st.status IN ('recorded', 'deposited')) AS waiting
                FROM al) z
       WHERE z.counts
       GROUP BY z.doc
    ),
$n$),
    (true, 'app._ledger_pending_events(uuid)', 1,
     $o$          FROM app._payment_status_live h WHERE h.company_id = p_company
        UNION ALL
$o$,
     $n$          -- 1622: the rows of app._payment_status_live, the clearings undone found first
          FROM public.payment_status_history h
         WHERE h.company_id = p_company
           AND NOT EXISTS (
             SELECT 1 FROM public.payment_status_history b
               JOIN public.payment_status_history n ON n.company_id = b.company_id AND n.payment_id = b.payment_id AND n.seq > b.seq
                AND n.status IN ('recorded', 'deposited')
              WHERE b.status = 'cleared' AND b.company_id = h.company_id AND b.payment_id = h.payment_id AND h.seq IN (b.seq, n.seq)
                AND NOT EXISTS (SELECT 1 FROM public.payment_status_history z WHERE z.company_id = b.company_id
                                 AND z.payment_id = b.payment_id AND z.seq > b.seq AND z.seq < n.seq))
        UNION ALL
$n$),
    -- 4
    (false, 'app._collection_on_account(uuid,uuid[],date)', 1,
     $o$      SELECT d.partner AS cid,
             greatest(
               -(d.ttc - coalesce((SELECT c.amt FROM credits c WHERE c.doc = d.id), 0)
                       - coalesce((SELECT sum(a.gross) FROM allocs a WHERE a.doc = d.id), 0)
                       + coalesce((SELECT sum(f.amount_centimes) FROM refunds f WHERE f.invoice_id = d.id), 0)),
               0
             )::bigint AS amt
        FROM docs d
$o$,
     $n$      -- 1622: one pass, each source read once
      SELECT (array_agg(z.partner) FILTER (WHERE z.doc))[1] AS cid, greatest(-sum(z.amt), 0)::bigint AS amt
        FROM (SELECT d.id, true AS doc, d.partner, d.ttc::numeric AS amt FROM docs d
              UNION ALL SELECT c.doc, false, NULL, -c.amt FROM credits c
              UNION ALL SELECT a.doc, false, NULL, -a.gross FROM allocs a
              UNION ALL SELECT f.invoice_id, false, NULL, f.amount_centimes FROM refunds f) z
       GROUP BY z.id HAVING bool_or(z.doc)
$n$),
    (false, 'app._collection_on_account(uuid,uuid[],date)', 1,
     $o$      SELECT p.partner AS cid,
             greatest(p.amount_centimes - coalesce((SELECT sum(a.amount_centimes) FROM allocs a WHERE a.payment_id = p.id), 0)
                        - coalesce((SELECT sum(f.amount_centimes) FROM refunds f WHERE f.payment_id = p.id), 0), 0)::bigint AS amt
        FROM pays p
$o$,
     $n$      SELECT (array_agg(z.partner) FILTER (WHERE z.pay))[1] AS cid, greatest(sum(z.amt), 0)::bigint AS amt
        FROM (SELECT p.id, true AS pay, p.partner, p.amount_centimes::numeric AS amt FROM pays p
              UNION ALL SELECT a.payment_id, false, NULL, -a.amount_centimes FROM allocs a
              UNION ALL SELECT f.payment_id, false, NULL, -f.amount_centimes FROM refunds f) z
       GROUP BY z.id HAVING bool_or(z.pay)
$n$),
    (false, 'app._aging(text,date)', 1,
     $o$      SELECT d.partner, d.due,
             d.ttc - coalesce((SELECT c.amt FROM credits c WHERE c.doc = d.id), 0)
                   - coalesce((SELECT sum(a.gross) FROM allocs a WHERE a.doc = d.id), 0)
                   + coalesce((SELECT sum(f.amount_centimes) FROM refunds f WHERE f.invoice_id = d.id), 0) AS open
        FROM docs d
$o$,
     $n$      -- 1622: one pass, each source read once
      SELECT (array_agg(z.partner) FILTER (WHERE z.doc))[1] AS partner, max(z.due) AS due, sum(z.amt) AS open
        FROM (SELECT d.id, true AS doc, d.partner, d.due, d.ttc::numeric AS amt FROM docs d
              UNION ALL SELECT c.doc, false, NULL, NULL, -c.amt FROM credits c
              UNION ALL SELECT a.doc, false, NULL, NULL, -a.gross FROM allocs a
              UNION ALL SELECT f.invoice_id, false, NULL, NULL, f.amount_centimes FROM refunds f) z
       GROUP BY z.id HAVING bool_or(z.doc)
$n$),
    (false, 'app._aging(text,date)', 1,
     $o$      SELECT p.partner, 0, 0, 0, 0, 0, 0, 0,
             p.amount_centimes - coalesce((SELECT sum(a.amount_centimes) FROM allocs a WHERE a.payment_id = p.id), 0)
                               - coalesce((SELECT sum(f.amount_centimes) FROM refunds f WHERE f.payment_id = p.id), 0), 0
        FROM pays p
$o$,
     $n$      SELECT p.partner, 0, 0, 0, 0, 0, 0, 0, p.amount_centimes, 0 FROM pays p
      UNION ALL
      SELECT a.partner, 0, 0, 0, 0, 0, 0, 0, -a.amount_centimes, 0 FROM allocs a
      UNION ALL
      SELECT p.partner, 0, 0, 0, 0, 0, 0, 0, -f.amount_centimes, 0 FROM refunds f JOIN pays p ON p.id = f.payment_id
$n$),
    (false, 'app._credit_rows(uuid[],uuid)', 1,
     $o$             EXISTS (SELECT 1 FROM public.payment_allocations a WHERE a.company_id = (SELECT co.id FROM co) AND a.payment_id = pay.id) AS was_allocated,
             EXISTS (SELECT 1 FROM public.payment_allocations a JOIN docs ON docs.document_id = a.invoice_id
                      WHERE a.company_id = (SELECT co.id FROM co) AND a.payment_id = pay.id AND docs.open_centimes > 0) AS invoice_open
        FROM pay WHERE pay.status = 'bounced'
$o$,
     $n$             x.payment_id IS NOT NULL AS was_allocated, coalesce(x.invoice_open, false) AS invoice_open
        -- 1622: the open invoices read once, not once per bounced paper
        FROM pay LEFT JOIN (SELECT a.payment_id, bool_or(a.invoice_id IN (SELECT docs.document_id FROM docs WHERE docs.open_centimes > 0)) AS invoice_open
                              FROM public.payment_allocations a
                             WHERE a.company_id = (SELECT co.id FROM co) AND a.payment_id IN (SELECT q.id FROM pay q WHERE q.status = 'bounced')
                             GROUP BY a.payment_id) x ON x.payment_id = pay.id
       WHERE pay.status = 'bounced'
$n$),
    -- 5
    (false, 'app.issued_unlink_bank_line_once(uuid,uuid,text)', 1,
     $o$        IF p.status <> 'cleared' THEN
$o$,
     $n$        IF p.status = 'bounced' THEN  -- 1622
          RAISE EXCEPTION 'instrument_bounced';
        END IF;
        IF p.status <> 'cleared' THEN
$n$),
    -- 6
    (false, 'app.propose_material_usage(uuid,uuid,uuid,uuid,numeric,app.usage_direction,app.usage_source,uuid,text,uuid,uuid)', 1,
     $o$l.company_id = v_company AND l.id = p_location_id;
    END IF;
    IF v_location IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
$o$,
     $n$l.company_id = v_company AND l.id = p_location_id;
    END IF;
    IF v_location IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- 1622: the stores a run may have, as app.add_material_usage.
    IF EXISTS (SELECT 1 FROM public.locations l
                WHERE l.company_id = v_company AND l.id = v_location AND l.kind IN ('damaged', 'site')) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
$n$),
    -- 7
    (false, 'app.set_item_stock_settings(uuid,numeric,boolean)', 1,
     $o$    v_tracks boolean;
  BEGIN
$o$, $n$    v_tracks boolean;
    v_stock boolean := false;
  BEGIN
$n$),
    (false, 'app.set_item_stock_settings(uuid,numeric,boolean)', 1,
     $o$    SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = c AND i.id = p_item_id FOR UPDATE;
$o$,
     $n$    -- 1622: the stock first, then the item, as the movements: nothing waits while the item is held.
    IF EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = c AND i.id = p_item_id AND i.tracks_batches <> p_tracks_batches) THEN
      PERFORM 1 FROM public.companies x WHERE x.id = c FOR SHARE;
      PERFORM app._lock_item_costs(c, p_item_id);
      v_stock := true;
    END IF;
    SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = c AND i.id = p_item_id FOR UPDATE;
$n$),
    (false, 'app.set_item_stock_settings(uuid,numeric,boolean)', 1,
     $o$      PERFORM 1 FROM public.companies x WHERE x.id = c FOR SHARE;
      PERFORM app._lock_item_costs(c, p_item_id);
      IF app._batch_setting_held$o$,
     $n$      IF NOT v_stock THEN  -- the setting changed since it was read: to be asked again
        RAISE EXCEPTION 'could not obtain lock on the stock of the item' USING ERRCODE = 'lock_not_available';
      END IF;
      IF app._batch_setting_held$n$)
  ) x(money, fn, times, old, new) LOOP
    CONTINUE WHEN r.money AND guarded;
    body := pg_get_functiondef(r.fn::regprocedure);
    n := (length(body) - length(replace(body, r.old, ''))) / length(r.old);
    IF n <> r.times THEN
      RAISE EXCEPTION '1622: % is not the version expected (% for %)', r.fn, n, r.times;
    END IF;
    EXECUTE replace(body, r.old, r.new);
  END LOOP;
END $patch$;
SET LOCAL check_function_bodies = on;
