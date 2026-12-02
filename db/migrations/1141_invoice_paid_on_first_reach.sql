-- GitHub #103 follow-up (Fable money review of 1140): the public payment clock must not move when a
-- released retenue de garantie is paid.
--
-- app._invoice_paid_on (0134) returned max(p.paid_on) over every live allocation of the invoice once the
-- allocations plus credit notes covered TTC - holdbacks. Paying a released retenue later (a new allocation on
-- the same invoice) moved "paid on" to that later day and restarted the moratory interest on the décompte net
-- (app._payment_delay / app.public_payments read it).
-- Fable's probe: base 8 640 000, due 2026-03-20, net paid 2026-04-19 -> 30 days, 25 304; retenue released
-- 2026-05-01, 500 000 paid 2026-06-10 -> was 06-10 / 82 days / 69 617; rest 2026-06-20 -> was 06-20 / 92 / 78 138.
--
-- Fix: paid on = the first payment day on which the cumulative live allocations (summed per paid_on, in day
-- order) plus the posted credit notes reach TTC - holdbacks (all holdbacks, as before: the décompte net).
-- Payments after that day never move it. Same inputs as 0134 otherwise (live allocations only: released_at
-- IS NULL, payment not bounced / cancelled; posted credit notes count in full; posted invoice only).
--
-- app._invoice_paid_on restated from 0134_payment_clocks.sql, its only definition (not in the 0329/0331
-- deferred set). Callers app._payment_delay / app.payment_delay / app.public_payments (0134, not redefined
-- later) are unchanged.

CREATE OR REPLACE FUNCTION app._invoice_paid_on(p_invoice uuid) RETURNS date
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH i AS (
      SELECT x.id, x.ttc_centimes FROM public.invoices x WHERE x.id = p_invoice AND x.status = 'posted'
    ),
    days AS (
      SELECT p.paid_on, sum(al.amount_centimes)::bigint AS amt
        FROM public.payment_allocations al
        JOIN public.payments p ON p.id = al.payment_id
       WHERE al.invoice_id = p_invoice AND al.released_at IS NULL AND p.status NOT IN ('bounced', 'cancelled')
       GROUP BY p.paid_on
    ),
    run AS (
      SELECT d.paid_on, (sum(d.amt) OVER (ORDER BY d.paid_on))::bigint AS cum FROM days d
    ),
    cr AS (
      SELECT coalesce(sum(x.ttc_centimes), 0)::bigint AS amt FROM public.invoices x
       WHERE x.corrects_invoice_id = p_invoice AND x.kind = 'credit_note' AND x.status = 'posted'
    ),
    hb AS (
      SELECT coalesce(sum(h.amount_centimes), 0)::bigint AS amt FROM public.invoice_holdbacks h WHERE h.invoice_id = p_invoice
    )
    SELECT (SELECT min(run.paid_on) FROM run WHERE run.cum > 0 AND run.cum + cr.amt >= i.ttc_centimes - hb.amt)
      FROM i, cr, hb
  $$;

ALTER FUNCTION app._invoice_paid_on(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._invoice_paid_on(uuid) FROM PUBLIC;
