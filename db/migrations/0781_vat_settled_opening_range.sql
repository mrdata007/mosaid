-- 0781 (Block D / D4): count and total of cleared payments allocated to imported opening-balance
-- invoices / supplier bills in an inclusive day range [p_from, p_to].
--
-- app.vat_settled_summary_range (0601_vat_summary_range.sql) intentionally keeps 0 VAT on
-- invoices.kind = 'opening' and supplier_invoices.kind = 'opening' (no lines, no HT/TVA split;
-- 0199_opening_balance.sql). This companion function uses the exact same clearing/release window
-- rules as 0601 so the tax report screen and exports can display a note naming the amount settled
-- on pre-Mosaid opening documents without changing vat_settled_summary_range's return shape.

CREATE FUNCTION app.vat_settled_opening_range(p_from date, p_to date)
  RETURNS TABLE (side text, payment_count integer, total_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_from date;
    v_to date;
  BEGIN
    PERFORM app.require_permission('vat.view');
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_company := app.current_company_id();
    v_from := p_from;
    v_to := p_to + 1;
    RETURN QUERY
      WITH alloc AS (
        SELECT a.direction AS dir, a.payment_id, a.amount_centimes AS amt,
               coalesce(a.invoice_id, a.supplier_invoice_id) AS doc,
               (SELECT min(h.on_day) FROM public.payment_status_history h
                 WHERE h.company_id = a.company_id AND h.payment_id = a.payment_id AND h.status = 'cleared') AS cd,
               CASE WHEN a.released_at IS NULL THEN NULL
                    ELSE coalesce(a.released_on, (a.released_at AT TIME ZONE 'Africa/Casablanca')::date)
               END AS rd
          FROM public.payment_allocations a
         WHERE a.company_id = v_company
      ),
      counted AS (
        SELECT al.dir, al.payment_id, al.amt, al.doc, al.cd, al.rd
          FROM alloc al
         WHERE al.cd IS NOT NULL AND (al.rd IS NULL OR al.rd > al.cd)
      ),
      openings AS (
        SELECT i.id, 'in'::text AS dir
          FROM public.invoices i
         WHERE i.company_id = v_company AND i.kind = 'opening' AND i.status = 'posted'
        UNION ALL
        SELECT s.id, 'out'::text AS dir
          FROM public.supplier_invoices s
         WHERE s.company_id = v_company AND s.kind = 'opening' AND s.status = 'confirmed'
      ),
      settled AS (
        SELECT CASE c.dir WHEN 'in' THEN 'collected' ELSE 'deductible' END AS side,
               c.payment_id,
               (CASE WHEN c.cd >= v_from AND c.cd < v_to THEN c.amt ELSE 0 END
                - CASE WHEN c.rd >= v_from AND c.rd < v_to THEN c.amt ELSE 0 END)::bigint AS delta,
               (c.cd >= v_from AND c.cd < v_to AND (c.rd IS NULL OR c.rd >= v_to)) AS active_new
          FROM counted c
          JOIN openings o ON o.id = c.doc AND o.dir = c.dir
         WHERE (c.cd >= v_from AND c.cd < v_to) OR (c.rd >= v_from AND c.rd < v_to)
      )
      SELECT s.side,
             count(DISTINCT s.payment_id) FILTER (WHERE s.active_new)::integer AS payment_count,
             sum(s.delta)::bigint AS total_centimes
        FROM settled s
       GROUP BY s.side
      HAVING sum(s.delta) <> 0
       ORDER BY s.side;
  END
  $$;

ALTER FUNCTION app.vat_settled_opening_range(date, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.vat_settled_opening_range(date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.vat_settled_opening_range(date, date) TO app_user;
