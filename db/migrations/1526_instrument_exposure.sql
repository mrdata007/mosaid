-- Customer portfolio only. Totals, selected page and invoice scenarios share one snapshot.
-- The bounced total is historical face value, never an amount still owed.
CREATE OR REPLACE FUNCTION app.money_instrument_exposure(p_bucket text DEFAULT NULL, p_page integer DEFAULT 1)
  RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    d date := app.today();
    hidden uuid[];
    result jsonb;
  BEGIN
    PERFORM app.require_member();
    IF app._payroll_ai_channel()
       OR EXISTS (SELECT 1 FROM public.enrolled_devices e WHERE e.id = app.current_device_id() AND e.kind = 'shop')
       OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account)
       OR NOT (app.is_owner() OR (app.has_permission('cash.view') AND app.has_permission('supplier_payments.view')))
       OR NOT app.has_permission('payments.view') OR NOT app.has_permission('sales.view') THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.companies co
                    WHERE co.id = c AND co.weekly_money_brief AND co.plan_tier IN ('pro','marches')) THEN
      RETURN '{"state":"off"}'::jsonb;
    END IF;
    IF p_bucket NOT IN ('pending','bounced') OR p_page IS NULL OR p_page < 1 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    hidden := app.hidden_stock_locations();

    WITH papers AS MATERIALIZED (
      SELECT p.id, p.method, p.status, p.status_changed_on, p.instrument_number, p.due_date,
             p.amount_centimes, p.customer_id, cu.name,
             CASE WHEN p.status = 'bounced' THEN 'bounced' ELSE 'pending' END AS bucket
        FROM public.payments p
        JOIN public.customers cu ON cu.company_id = c AND cu.id = p.customer_id
       WHERE p.company_id = c AND p.direction = 'in' AND p.method IN ('cheque','lcn')
         AND p.paid_on <= d AND p.status IN ('recorded','deposited','bounced')
         -- Cover released allocations too. A bounce releases them before we read the proof.
         AND NOT EXISTS (
           SELECT 1 FROM public.payment_allocations a
            WHERE a.company_id = c AND a.payment_id = p.id
              AND (NOT app._weekly_document_visible(c, a.invoice_id, NULL, hidden)
                OR EXISTS (
                  SELECT 1 FROM public.invoices cr
                   WHERE cr.company_id = c AND cr.corrects_invoice_id = a.invoice_id
                     AND cr.kind = 'credit_note' AND cr.status = 'posted' AND cr.invoice_date <= d
                     AND NOT app._weekly_document_visible(c, cr.id, NULL, hidden)
                ))
         )
    ), totals AS (
      SELECT count(*) FILTER (WHERE bucket = 'pending') AS pending,
             count(*) FILTER (WHERE bucket = 'bounced') AS bounced,
             sum(amount_centimes) FILTER (WHERE bucket = 'pending') AS pending_amount,
             sum(amount_centimes) FILTER (WHERE bucket = 'bounced') AS bounced_amount
        FROM papers
    ), choice AS (
      SELECT *, CASE WHEN pending = 0 THEN 'bounced' WHEN bounced = 0 THEN 'pending'
                     ELSE coalesce(p_bucket, 'pending') END AS bucket
        FROM totals
    ), summary AS (
      SELECT *, greatest(1, least(p_page, ((CASE WHEN bucket = 'pending' THEN pending ELSE bounced END) + 49) / 50)) AS page
        FROM choice
    ), selected AS MATERIALIZED (
      SELECT p.* FROM papers p JOIN summary s USING (bucket)
       ORDER BY CASE WHEN p.bucket = 'pending' THEN p.due_date END NULLS LAST, p.status_changed_on DESC, p.id
       LIMIT 50 OFFSET (SELECT (page - 1) * 50 FROM summary)
    ), allocations AS MATERIALIZED (
      -- Manual releases before a bounce must not appear as reopenings. 1320 sets released_at
      -- to the same transaction timestamp as the status history (0035), even for a backdated bounce.
      SELECT a.payment_id, a.invoice_id, sum(a.amount_centimes) AS net,
             sum(coalesce((a.fiscal_evidence->>'gross')::bigint, a.amount_centimes)) AS gross
        FROM selected p
        JOIN public.payment_allocations a ON a.company_id = c AND a.payment_id = p.id AND a.direction = 'in'
       WHERE (p.bucket = 'pending' AND a.released_at IS NULL)
          OR (p.bucket = 'bounced' AND a.released_on = p.status_changed_on AND EXISTS (
                SELECT 1 FROM public.payment_status_history h
                 WHERE h.company_id = c AND h.payment_id = p.id AND h.status = 'bounced'
                   AND h.on_day = a.released_on AND h.changed_at = a.released_at))
       GROUP BY a.payment_id, a.invoice_id
    ), balances AS (
      -- Remove only this paper's gross effect. A linked credit can leave an excess, so
      -- adding the allocation to an already clamped open balance would overstate the scenario.
      SELECT a.*, coalesce(i.display_number, i.opening_ref, '') AS ref, o.open_centimes,
             greatest(0, o.open_centimes::numeric - o.credit_centimes + a.gross) AS without_paper
        FROM app.document_open('in', ARRAY(SELECT DISTINCT invoice_id FROM allocations), d) o
        JOIN allocations a ON a.invoice_id = o.document_id
        JOIN public.invoices i ON i.company_id = c AND i.id = o.document_id
    ), proof AS (
      SELECT b.payment_id, sum(b.net) AS allocated, sum(b.without_paper) AS scenario,
             jsonb_agg(jsonb_build_object('id', b.invoice_id, 'reference', b.ref,
               'appliedCentimes', b.net::text, 'openCentimes', b.open_centimes::text,
               'ifUnpaidCentimes', CASE WHEN p.bucket = 'pending' THEN b.without_paper::text END
             ) ORDER BY b.ref, b.invoice_id) AS docs
        FROM balances b JOIN selected p ON p.id = b.payment_id GROUP BY b.payment_id
    )
    SELECT CASE WHEN s.pending + s.bounced = 0 THEN jsonb_build_object('state','empty','today',d)
      ELSE jsonb_build_object('state','ready','today',d,'bucket',s.bucket,'page',s.page,
        'pendingCount',s.pending,'pendingCentimes',s.pending_amount::text,
        'bouncedCount',s.bounced,'bouncedCentimes',s.bounced_amount::text,
        'items', (
          SELECT jsonb_agg(jsonb_build_object(
            'id', p.id, 'method', p.method, 'status', p.status, 'reference', p.instrument_number,
            'party', p.name, 'dueDate', p.due_date, 'changedOn', p.status_changed_on,
            'amountCentimes', p.amount_centimes::text,
            'unallocatedCentimes', CASE WHEN p.bucket = 'pending' THEN (p.amount_centimes - coalesce(b.allocated,0))::text END,
            'ifUnpaidCentimes', CASE WHEN p.bucket = 'pending' THEN b.scenario::text END,
            'invoices', coalesce(b.docs,'[]'::jsonb),
            'hasReplacement', p.bucket = 'bounced' AND EXISTS (
              SELECT 1 FROM public.bounced_settlements x
              JOIN public.payments r ON r.company_id = c AND r.id = x.settled_by_payment_id
               WHERE x.company_id = c AND x.bounced_payment_id = p.id
                 AND r.status NOT IN ('bounced','cancelled') AND app._weekly_payment_visible(c,r.id,hidden)
            )
          ) ORDER BY CASE WHEN p.bucket = 'pending' THEN p.due_date END NULLS LAST, p.status_changed_on DESC, p.id)
          FROM selected p LEFT JOIN proof b ON b.payment_id = p.id
        ))
      END INTO result FROM summary s;
    RETURN result;
  END
  $$;
ALTER FUNCTION app.money_instrument_exposure(text, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.money_instrument_exposure(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.money_instrument_exposure(text, integer) TO app_user;
