-- Operational bank matching (1180) and ledger reconciliation (1189) have
-- different semantics for free cheques. Never present a posted-link delay
-- as a second payment to match. No labels, RIBs, counterparties or payroll.
CREATE OR REPLACE FUNCTION app.money_bank_gaps(p_bucket text, p_page integer, p_revision text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    d date := app.today();
    hidden uuid[];
    report jsonb;
    result jsonb;
  BEGIN
    -- Reuse the existing tenant, device, AI/connector and rollout gate.
    PERFORM app.require_member();
    PERFORM app.require_permission('bank.view');
    PERFORM app.require_permission('ledger.view');
    PERFORM app.require_permission('cash.view');
    PERFORM app.require_permission('payments.view');
    PERFORM app.require_permission('supplier_payments.view');
    IF (app.money_director_access()->>'cash')::boolean IS NOT TRUE THEN
      RETURN '{"state":"off"}'::jsonb;
    END IF;
    hidden := app.hidden_stock_locations();
    -- A statement is company-wide. There is no reliable project on an unmatched line.
    IF app.stock_site_scoped() OR cardinality(hidden) > 0 THEN
      RETURN '{"state":"restricted"}'::jsonb;
    END IF;
    IF p_bucket NOT IN ('credit','debit','unallocated','incoming','outgoing')
       OR p_page IS NULL OR p_page < 1 OR (p_page > 1 AND p_revision IS NULL)
       OR (p_bucket IS NULL AND (p_page <> 1 OR p_revision IS NOT NULL)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    report := app.ledger_bank_reconciliation(d);
    WITH banks AS MATERIALIZED (
      SELECT (a->>'bankAccountId')::uuid AS id, a->>'bankLabel' AS label,
             (a->>'latestStatementId')::uuid AS latest, a
        FROM jsonb_array_elements(report->'accounts') a
       WHERE a->>'bankAccountId' IS NOT NULL
    ), lines AS MATERIALIZED (
      SELECT b.id AS bank, b.label, l.id, l.line_no, l.booked_on, l.amount_centimes,
             s.period_end, app._bank_line_remaining(c, l.id) AS remaining
        FROM banks b JOIN public.bank_statements s ON s.company_id = c AND s.account_id = b.id
        JOIN public.bank_statement_lines l ON l.company_id = c AND l.statement_id = s.id
       WHERE s.status IN ('balanced','reconciled') AND s.period_end <= d AND NOT l.personal
    ), accounts AS (
      SELECT b.id, b.label, jsonb_build_object(
        'id', b.id, 'label', b.label, 'active', (a->>'active')::boolean,
        'lastReconciled', (SELECT max(r.period_end) FROM public.bank_statements r
                            WHERE r.company_id = c AND r.account_id = b.id AND r.status = 'reconciled' AND r.period_end <= d),
        'ledgerGap', (a->>'unreconciledStatementLinesCount')::bigint <> g.n
                     OR (a->>'unreconciledStatementNetCentimes')::numeric <> g.net,
        'statement', CASE WHEN s.id IS NOT NULL THEN jsonb_build_object(
          'id', s.id, 'from', s.period_start, 'to', s.period_end, 'stale', s.period_end < d - 7,
          'status', s.status, 'closing', a->>'statementBalanceCentimes') END
      ) AS data FROM banks b
      LEFT JOIN public.bank_statements s ON s.company_id = c AND s.account_id = b.id AND s.id = b.latest
      CROSS JOIN LATERAL (
        SELECT count(*) AS n, coalesce(sum(sign(l.amount_centimes::numeric) * l.remaining),0) AS net
          FROM lines l WHERE l.bank = b.id AND l.remaining > 0
      ) g
    ), payments AS MATERIALIZED (
      -- One row per payment, including the individual members of a deposit.
      -- 1180 excludes bounce matches. 1538 allocates the net, never the fiscal gross.
      SELECT p.id, p.direction, p.status, p.paid_on, p.amount_centimes AS amount, b.label,
             p.year::text || '/' || lpad(p.number::text, greatest(4, length(p.number::text)), '0') AS ref,
             p.amount_centimes - coalesce((SELECT sum(m.amount_centimes) FROM public.bank_matches m
               WHERE m.company_id = c AND m.payment_id = p.id AND m.undone_at IS NULL AND m.action <> 'bounce'),0) AS unmatched,
             CASE WHEN p.direction = 'in' AND p.status = 'cleared' AND p.status_changed_on <= d
               AND app.has_permission('sales.view') THEN p.amount_centimes - coalesce((
                 SELECT sum(x.amount_centimes) FROM public.payment_allocations x
                  WHERE x.company_id = c AND x.payment_id = p.id AND x.released_at IS NULL),0) END AS unallocated
        FROM public.payments p
        LEFT JOIN banks b ON b.id = coalesce(p.bank_account_id, (
          SELECT bd.bank_account_id FROM public.bank_deposit_lines dl
            JOIN public.bank_deposits bd ON bd.company_id = c AND bd.id = dl.bank_deposit_id
           WHERE dl.company_id = c AND dl.payment_id = p.id AND NOT dl.released AND bd.status = 'done'
           ORDER BY bd.deposited_on DESC, bd.id LIMIT 1), (
          -- Direct cheque clearance can assign the bank without a deposit slip (1165).
          SELECT s.account_id FROM public.bank_matches m
            JOIN public.bank_statement_lines l ON l.company_id = c AND l.id = m.line_id
            JOIN public.bank_statements s ON s.company_id = c AND s.id = l.statement_id
           WHERE m.company_id = c AND m.payment_id = p.id AND m.action = 'clear' AND m.undone_at IS NULL
             AND s.status IN ('balanced','reconciled') AND s.period_end <= d
           ORDER BY m.confirmed_at DESC, m.id DESC LIMIT 1))
       WHERE p.company_id = c AND p.method <> 'cash' AND p.paid_on <= d
         AND p.status NOT IN ('cancelled','bounced')
         AND app._finance_payment_visible(c,d,p.id,hidden)
    ), proof AS MATERIALIZED (
      SELECT CASE WHEN amount_centimes > 0 THEN 'credit' ELSE 'debit' END AS bucket, id,
             booked_on AS day, label, line_no::text AS ref, period_end,
             abs(amount_centimes::numeric) AS original, remaining, NULL::text AS status
        FROM lines WHERE remaining > 0
      UNION ALL
      SELECT x.bucket, p.id, p.paid_on, p.label, p.ref, NULL, p.amount, x.remaining, p.status::text
        FROM payments p CROSS JOIN LATERAL (VALUES
          (CASE WHEN p.direction = 'in' THEN 'incoming' ELSE 'outgoing' END, p.unmatched),
          ('unallocated', p.unallocated)
        ) x(bucket,remaining) WHERE x.remaining > 0
    ), totals AS (
      SELECT bucket, count(*) AS n, sum(remaining)::text AS amount,
             encode(sha256(convert_to(jsonb_build_array(c,app.current_user_id(),d,bucket,
               jsonb_agg(jsonb_build_array(id,day,label,ref,period_end,original,remaining,status)
                         ORDER BY day,id))::text,'UTF8')), 'hex') AS revision
        FROM proof GROUP BY bucket
    ), selected AS (
      SELECT * FROM proof WHERE bucket = p_bucket ORDER BY day, id LIMIT 25 OFFSET (p_page::bigint-1)*25
    )
    SELECT CASE WHEN p_revision IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM totals WHERE bucket = p_bucket AND revision = p_revision
    ) THEN '{"state":"changed"}'::jsonb ELSE jsonb_build_object(
      'state','ready', 'today',d, 'ledgerLive', (report->>'live')::boolean,
      'sales', app.has_permission('sales.view'),
      'accounts', coalesce((SELECT jsonb_agg(data ORDER BY label,id) FROM accounts),'[]'::jsonb),
      'totals', coalesce((SELECT jsonb_agg(jsonb_build_object('bucket',bucket,'count',n,'centimes',amount,'revision',revision)
         ORDER BY array_position(ARRAY['credit','debit','unallocated','incoming','outgoing'],bucket)) FROM totals),'[]'::jsonb),
      'rows', coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'day',day,'bank',label,'reference',ref,
         'statementEnd',period_end,'original',original::text,'centimes',remaining::text,'status',status)
         ORDER BY day,id) FROM selected),'[]'::jsonb)
    ) END INTO result;
    RETURN result;
  END
  $$;
ALTER FUNCTION app.money_bank_gaps(text, integer, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.money_bank_gaps(text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.money_bank_gaps(text, integer, text) TO app_user;
