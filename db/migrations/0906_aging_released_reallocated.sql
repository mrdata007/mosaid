-- 0906 (issue #127, MONEY - Fable review): historical receivables / payables aging counted a payment twice after a
-- manual release and a new allocation of the same money.
--
-- An allocation counts from max(payment date, document date) (0035 fix 1: dated back, whatever day it was made)
-- until its release day (released_on; a manual release of a CGI 2026 allocation stores the Casablanca day of the
-- release, 0328 app.tg_cgi_release_day). So a payment allocated to A, released today and allocated to B today was,
-- on any as-of day before today, on A (not yet released) AND on B (dated back): total open too low and
-- unallocated below zero (repro: 50 000 advance, 50 000 on FA, released, 40 000 on FA -> as of an earlier day
-- totalOpen 30 000 / unallocated -40 000 instead of 70 000 / 0).
--
-- Rule (0906): capacity freed by a release can be used again only from the release day. An allocation does not
-- count on p_as_of while another allocation of the SAME payment or on the SAME document, released before it was
-- made (released_at <= its created_at), was itself still live that day (released_on > p_as_of, its payment and its
-- document already dated). So a released + re-allocated payment is on A until the release day and on B from the
-- release day on (or from max(payment, B date) if later): never on both, no gap. The document side is the same
-- double count seen from the invoice (a second payment on an invoice freed by a release made it "paid twice" on
-- earlier days). Unchanged: an allocation that never followed a release (still dated back as before); a release
-- without released_on (pre-CGI manual release, "allocated by mistake": absent from every day, as before);
-- today's figures (released_on <= today). Bounce / cancel releases (released_on = bounce day) hold later
-- allocations on the same document the same way.
--
-- Accepted limits (lead decision, review of PR #187), never a double count:
--   * Over-hold: a held allocation waits for the release day even when the payment had other free money that day
--     (payment 100, 30 on A released in March, 40 on B dated February allocated in April -> end of February shows B
--     open and 70 unallocated instead of 40 on B and 30 unallocated). Net open - unallocated is unchanged and
--     unallocated is never negative; only the split between "open" and "on account" differs on those days.
--   * Chains across payments and documents (A released, re-allocated, released again, ...) are checked one level
--     deep, so an allocation may be held to a later release day than strictly needed.
--
-- Restated verbatim from 0328_locked_payment_settlement.sql (the highest definition of both; their helpers are
-- not redefined later); the ONLY change is the `rel` and `held` CTEs and one `a.id NOT IN held` per function,
-- marked "0906":
--   app._document_open_rows(text, uuid[], date)  (0328:731) -> app.document_open, invoices / bills lists,
--                                                 app._credit_rows (customers.exposure, at today: unchanged),
--                                                 supplier due plans (0167)
--   app._aging(text, date)                        (0328:800) -> app.receivables_aging / app.payables_aging
-- app._document_open (current open amount: live allocations only) and app.customer_statement (open PR #173) are
-- not touched: neither dates allocations.
--
-- Bodies are not checked at CREATE time (this file's transaction only): the CGI upgrade tests (cgi-arf-history,
-- cgnc-chart, ras-checkpoint-upgrade, cgi-no-rewrite) apply every file >= 0400 BEFORE 0328, which adds
-- payment_allocations.fiscal_evidence, and 0328 then restates both functions. Applied in order (every real
-- database) both bodies are valid; app.receivables_aging / app.document_open still plan them at the first call.
SET LOCAL check_function_bodies = off;

CREATE OR REPLACE FUNCTION app._document_open_rows(p_direction text, p_ids uuid[], p_as_of date)
  RETURNS TABLE (document_id uuid, partner_id uuid, due_date date, total_centimes bigint, credited_centimes bigint,
                 paid_centimes bigint, pending_centimes bigint, open_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH co AS (SELECT app.current_company_id() AS id),
    docs AS MATERIALIZED (
      SELECT i.id, i.customer_id AS partner, i.ttc_centimes AS ttc, coalesce(i.due_date, i.invoice_date) AS due
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind IN ('invoice', 'opening') AND i.status = 'posted'
         AND i.invoice_date <= p_as_of AND (p_ids IS NULL OR i.id IN (SELECT unnest(p_ids)))
      UNION ALL
      SELECT s.id, s.supplier_id, s.total_centimes, coalesce(s.due_date, s.invoice_date)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind IN ('invoice', 'opening') AND s.status = 'confirmed'
         AND s.invoice_date <= p_as_of AND (p_ids IS NULL OR s.id IN (SELECT unnest(p_ids)))
    ),
    credits AS (
      SELECT i.corrects_invoice_id AS doc, sum(i.ttc_centimes) AS amt
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind = 'credit_note' AND i.status = 'posted'
         AND i.invoice_date <= p_as_of AND i.corrects_invoice_id IS NOT NULL
       GROUP BY 1
      UNION ALL
      SELECT s.corrects_id, sum(s.total_centimes)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind = 'credit_note' AND s.status = 'confirmed'
         AND s.corrects_id IS NOT NULL AND s.invoice_date <= p_as_of
       GROUP BY 1
    ),
    -- 0906 (#127): allocations released AFTER p_as_of (so still live that day) whose payment and document were dated...
    rel AS MATERIALIZED (
      SELECT b.company_id, b.id, b.payment_id, coalesce(b.invoice_id, b.supplier_invoice_id) AS doc, b.released_at
        FROM public.payment_allocations b
        CROSS JOIN co
        JOIN public.payments q ON q.company_id = b.company_id AND q.id = b.payment_id
        LEFT JOIN public.invoices i ON i.company_id = b.company_id AND i.id = b.invoice_id
        LEFT JOIN public.supplier_invoices s ON s.company_id = b.company_id AND s.id = b.supplier_invoice_id
       WHERE b.company_id = co.id AND b.direction = p_direction AND b.released_on > p_as_of
         AND q.paid_on <= p_as_of AND coalesce(i.invoice_date, s.invoice_date) <= p_as_of
    ),
    -- ...and the allocations made after one of them was released, on the same payment or the same document: they wait
    -- for its release day (the money or the document was still taken that day).
    held AS MATERIALIZED (
      SELECT a.id FROM rel r JOIN public.payment_allocations a ON a.company_id = r.company_id AND a.payment_id = r.payment_id
       WHERE a.id <> r.id AND a.created_at >= r.released_at
      UNION
      SELECT a.id FROM rel r JOIN public.payment_allocations a ON a.company_id = r.company_id AND a.invoice_id = r.doc
       WHERE a.id <> r.id AND a.created_at >= r.released_at
      UNION
      SELECT a.id FROM rel r JOIN public.payment_allocations a ON a.company_id = r.company_id AND a.supplier_invoice_id = r.doc
       WHERE a.id <> r.id AND a.created_at >= r.released_at
    ),
    -- Allocations live on p_as_of, on the documents above only.
    al AS MATERIALIZED (
      SELECT d.id AS doc, a.payment_id, coalesce((a.fiscal_evidence->>'gross')::bigint,a.amount_centimes) AS amount_centimes, a.amount_centimes AS net
        FROM public.payment_allocations a
        CROSS JOIN co
        JOIN docs d ON d.id = coalesce(a.invoice_id, a.supplier_invoice_id)
       WHERE a.company_id = co.id AND (a.released_at IS NULL OR a.released_on > p_as_of)
         AND a.id NOT IN (SELECT h.id FROM held h)  -- 0906 (#127)
    ),
    -- The status of each of those payments on p_as_of: its latest history row that day.
    st AS (
      SELECT DISTINCT ON (x.payment_id) x.payment_id, x.status
        FROM public.payment_status_history x, co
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
    )
    SELECT d.id, d.partner, d.due, d.ttc,
           coalesce(c.amt, 0)::bigint,
           coalesce(s.paid, 0)::bigint,
           coalesce(s.pending, 0)::bigint,
           (d.ttc - coalesce(c.amt, 0) - coalesce(s.paid, 0))::bigint
      FROM docs d
      LEFT JOIN credits c ON c.doc = d.id
      LEFT JOIN sums s ON s.doc = d.id
  $$;
CREATE OR REPLACE FUNCTION app._aging(p_direction text, p_as_of date)
  RETURNS TABLE (partner_id uuid, total_open_centimes bigint, not_due_centimes bigint, d1_30_centimes bigint,
                 d31_60_centimes bigint, d61_90_centimes bigint, d90_plus_centimes bigint,
                 pending_instruments_centimes bigint, unallocated_centimes bigint, credit_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH co AS (SELECT app.current_company_id() AS id),
    docs AS (
      SELECT i.id, i.customer_id AS partner, i.ttc_centimes AS ttc, coalesce(i.due_date, i.invoice_date) AS due
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind IN ('invoice', 'opening') AND i.status = 'posted'
         AND i.invoice_date <= p_as_of
      UNION ALL
      SELECT s.id, s.supplier_id, s.total_centimes, coalesce(s.due_date, s.invoice_date)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind IN ('invoice', 'opening') AND s.status = 'confirmed'
         AND s.invoice_date <= p_as_of
    ),
    credits AS (
      SELECT i.corrects_invoice_id AS doc, sum(i.ttc_centimes) AS amt
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind = 'credit_note' AND i.status = 'posted'
         AND i.invoice_date <= p_as_of
       GROUP BY 1
      UNION ALL
      SELECT s.corrects_id, sum(s.total_centimes)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind = 'credit_note' AND s.status = 'confirmed'
         AND s.corrects_id IS NOT NULL AND s.invoice_date <= p_as_of
       GROUP BY 1
    ),
    -- Payments dated on or before p_as_of, with their status THAT day (fix 2).
    pays AS (
      SELECT p.id, p.amount_centimes, coalesce(p.customer_id, p.supplier_id) AS partner, h.status
        FROM public.payments p
        CROSS JOIN co
        CROSS JOIN LATERAL (
          SELECT x.status FROM public.payment_status_history x
           WHERE x.company_id = p.company_id AND x.payment_id = p.id AND x.on_day <= p_as_of
           ORDER BY x.on_day DESC, x.seq DESC LIMIT 1) h
       WHERE p.company_id = co.id AND p.direction = p_direction AND p.paid_on <= p_as_of
         AND h.status NOT IN ('bounced', 'cancelled')
    ),
    -- 0906 (#127): allocations released AFTER p_as_of (so still live that day) whose payment and document were dated...
    rel AS MATERIALIZED (
      SELECT b.company_id, b.id, b.payment_id, coalesce(b.invoice_id, b.supplier_invoice_id) AS doc, b.released_at
        FROM public.payment_allocations b
        CROSS JOIN co
        JOIN public.payments q ON q.company_id = b.company_id AND q.id = b.payment_id
        LEFT JOIN public.invoices i ON i.company_id = b.company_id AND i.id = b.invoice_id
        LEFT JOIN public.supplier_invoices s ON s.company_id = b.company_id AND s.id = b.supplier_invoice_id
       WHERE b.company_id = co.id AND b.direction = p_direction AND b.released_on > p_as_of
         AND q.paid_on <= p_as_of AND coalesce(i.invoice_date, s.invoice_date) <= p_as_of
    ),
    -- ...and the allocations made after one of them was released, on the same payment or the same document: they wait
    -- for its release day (the money or the document was still taken that day).
    held AS MATERIALIZED (
      SELECT a.id FROM rel r JOIN public.payment_allocations a ON a.company_id = r.company_id AND a.payment_id = r.payment_id
       WHERE a.id <> r.id AND a.created_at >= r.released_at
      UNION
      SELECT a.id FROM rel r JOIN public.payment_allocations a ON a.company_id = r.company_id AND a.invoice_id = r.doc
       WHERE a.id <> r.id AND a.created_at >= r.released_at
      UNION
      SELECT a.id FROM rel r JOIN public.payment_allocations a ON a.company_id = r.company_id AND a.supplier_invoice_id = r.doc
       WHERE a.id <> r.id AND a.created_at >= r.released_at
    ),
    -- Allocations live that day, on a document already dated (fix 1: from max(payment, document date)).
    allocs AS (
      SELECT d.id AS doc, a.payment_id, a.amount_centimes, coalesce((a.fiscal_evidence->>'gross')::bigint,a.amount_centimes) AS gross, p.status, p.partner
        FROM public.payment_allocations a
        JOIN pays p ON p.id = a.payment_id
        JOIN docs d ON d.id = coalesce(a.invoice_id, a.supplier_invoice_id)
       WHERE (a.released_at IS NULL OR a.released_on > p_as_of)
         AND a.id NOT IN (SELECT h.id FROM held h)  -- 0906 (#127)
    ),
    open_docs AS (
      SELECT d.partner, d.due,
             d.ttc - coalesce((SELECT c.amt FROM credits c WHERE c.doc = d.id), 0)
                   - coalesce((SELECT sum(a.gross) FROM allocs a WHERE a.doc = d.id), 0) AS open
        FROM docs d
    ),
    lines AS (
      SELECT o.partner, greatest(o.open, 0) AS total,
             CASE WHEN p_as_of - o.due <= 0 THEN greatest(o.open, 0) ELSE 0 END AS nd,
             CASE WHEN p_as_of - o.due BETWEEN 1 AND 30 THEN greatest(o.open, 0) ELSE 0 END AS b1,
             CASE WHEN p_as_of - o.due BETWEEN 31 AND 60 THEN greatest(o.open, 0) ELSE 0 END AS b2,
             CASE WHEN p_as_of - o.due BETWEEN 61 AND 90 THEN greatest(o.open, 0) ELSE 0 END AS b3,
             CASE WHEN p_as_of - o.due > 90 THEN greatest(o.open, 0) ELSE 0 END AS b4,
             0::bigint AS pending, 0::bigint AS unalloc, greatest(-o.open, 0) AS credit
        FROM open_docs o
      UNION ALL
      SELECT a.partner, 0, 0, 0, 0, 0, 0, a.amount_centimes, 0, 0
        FROM allocs a WHERE a.status IN ('recorded', 'deposited')
      UNION ALL
      SELECT p.partner, 0, 0, 0, 0, 0, 0, 0,
             p.amount_centimes - coalesce((SELECT sum(a.amount_centimes) FROM allocs a WHERE a.payment_id = p.id), 0), 0
        FROM pays p
      UNION ALL
      SELECT s.supplier_id, 0, 0, 0, 0, 0, 0, 0, s.total_centimes, 0
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind = 'credit_note' AND s.status = 'confirmed'
         AND s.corrects_id IS NULL AND s.invoice_date <= p_as_of
    )
    SELECT l.partner, sum(l.total)::bigint, sum(l.nd)::bigint, sum(l.b1)::bigint, sum(l.b2)::bigint, sum(l.b3)::bigint,
           sum(l.b4)::bigint, sum(l.pending)::bigint, sum(l.unalloc)::bigint, sum(l.credit)::bigint
      FROM lines l
     GROUP BY l.partner
    HAVING sum(l.total) <> 0 OR sum(l.pending) <> 0 OR sum(l.unalloc) <> 0 OR sum(l.credit) <> 0
     ORDER BY l.partner
  $$;

ALTER FUNCTION app._document_open_rows(text, uuid[], date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._document_open_rows(text, uuid[], date) FROM PUBLIC;
ALTER FUNCTION app._aging(text, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._aging(text, date) FROM PUBLIC;
