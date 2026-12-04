-- 1253 (W5-7c): Customer portal read functions + inner-function split ("one calculation, two doors").
--
-- MONEY - Fable review:
--   No calculation is duplicated or changed. We extract private inner functions taking (company_id, customer_id)
--   so internal app.* ops (after permission checks) and portal.* functions (after session verification) share
--   ONE exact SQL calculation:
--   1. app._document_open_rows (restated from APPLIED LAST: db/migrations/0906_aging_released_reallocated.sql:46)
--      -> delegates to private app._document_open_rows_for(company_id, direction, customer_id, ids, as_of).
--   2. app.document_open (restated from APPLIED LAST: db/migrations/0074_document_open_and_money_once.sql:130)
--      -> keeps all permission checks, delegates to private app._document_open_for(company_id, direction, customer_id, ids, as_of).
--   3. app.customer_statement (restated from APPLIED LAST: db/migrations/1050_vat_reallocation_release_date.sql:658)
--      -> keeps app.require_permission('payments.view'), delegates to private app._customer_statement_for(company_id, customer_id, from, to).
--
-- SECURITY:
--   Every portal.* function granted to app_portal:
--     * takes p_token_hash text (NEVER company_id or customer_id from caller);
--     * verifies session via portal._verify_session(p_token_hash) (checks AI channel, expiry, idle, active contact, non-blocked company);
--     * returns a fixed column / JSON key list;
--     * returns posted invoices and credit notes ONLY (zero drafts, zero cancelled, zero internal notes/chatter/costs/margins/staff names).

-- Keep pre-0328 CGI upgrade tests happy (same as 0906_aging_released_reallocated.sql:44).
SET LOCAL check_function_bodies = off;

-- ---------------------------------------------------------------------------------------------
-- 1. Inner-function split: document_open (sources: 0906:46 and 0074:130)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app._document_open_rows_for(
  p_company_id uuid,
  p_direction text,
  p_customer_id uuid,
  p_ids uuid[],
  p_as_of date
)
  RETURNS TABLE (
    document_id uuid,
    partner_id uuid,
    due_date date,
    total_centimes bigint,
    credited_centimes bigint,
    paid_centimes bigint,
    pending_centimes bigint,
    open_centimes bigint
  )
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH co AS (SELECT p_company_id AS id),
    docs AS MATERIALIZED (
      SELECT i.id, i.customer_id AS partner, i.ttc_centimes AS ttc, coalesce(i.due_date, i.invoice_date) AS due
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind IN ('invoice', 'opening') AND i.status = 'posted'
         AND i.invoice_date <= p_as_of
         AND (p_customer_id IS NULL OR i.customer_id = p_customer_id)
         AND (p_ids IS NULL OR i.id IN (SELECT unnest(p_ids)))
      UNION ALL
      SELECT s.id, s.supplier_id, s.total_centimes, coalesce(s.due_date, s.invoice_date)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind IN ('invoice', 'opening') AND s.status = 'confirmed'
         AND s.invoice_date <= p_as_of
         AND (p_customer_id IS NULL)
         AND (p_ids IS NULL OR s.id IN (SELECT unnest(p_ids)))
    ),
    credits AS (
      SELECT i.corrects_invoice_id AS doc, sum(i.ttc_centimes) AS amt
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind = 'credit_note' AND i.status = 'posted'
         AND i.invoice_date <= p_as_of AND i.corrects_invoice_id IS NOT NULL
         AND (p_customer_id IS NULL OR i.customer_id = p_customer_id)
       GROUP BY 1
      UNION ALL
      SELECT s.corrects_id, sum(s.total_centimes)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind = 'credit_note' AND s.status = 'confirmed'
         AND s.corrects_id IS NOT NULL AND s.invoice_date <= p_as_of
         AND (p_customer_id IS NULL)
       GROUP BY 1
    ),
    -- 0906 (#127): allocations released AFTER p_as_of (so still live that day)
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
    al AS MATERIALIZED (
      SELECT d.id AS doc, a.payment_id, coalesce((a.fiscal_evidence->>'gross')::bigint, a.amount_centimes) AS amount_centimes, a.amount_centimes AS net
        FROM public.payment_allocations a
        CROSS JOIN co
        JOIN docs d ON d.id = coalesce(a.invoice_id, a.supplier_invoice_id)
       WHERE a.company_id = co.id AND (a.released_at IS NULL OR a.released_on > p_as_of)
         AND a.id NOT IN (SELECT h.id FROM held h)
    ),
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
ALTER FUNCTION app._document_open_rows_for(uuid, text, uuid, uuid[], date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._document_open_rows_for(uuid, text, uuid, uuid[], date) FROM PUBLIC, app_user, app_portal;

-- Restated from 0906_aging_released_reallocated.sql:46 (delegates to _document_open_rows_for).
CREATE OR REPLACE FUNCTION app._document_open_rows(p_direction text, p_ids uuid[], p_as_of date)
  RETURNS TABLE (
    document_id uuid,
    partner_id uuid,
    due_date date,
    total_centimes bigint,
    credited_centimes bigint,
    paid_centimes bigint,
    pending_centimes bigint,
    open_centimes bigint
  )
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT * FROM app._document_open_rows_for(app.current_company_id(), p_direction, NULL, p_ids, p_as_of)
  $$;
ALTER FUNCTION app._document_open_rows(text, uuid[], date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._document_open_rows(text, uuid[], date) FROM PUBLIC;

-- Private derived open-amount function shared by app.document_open and portal.* (from 0074:153-161).
CREATE FUNCTION app._document_open_for(
  p_company_id uuid,
  p_direction text,
  p_customer_id uuid,
  p_ids uuid[],
  p_as_of date
)
  RETURNS TABLE (
    document_id uuid,
    partner_id uuid,
    due_date date,
    total_centimes bigint,
    credited_centimes bigint,
    paid_centimes bigint,
    pending_centimes bigint,
    open_centimes bigint,
    credit_centimes bigint,
    state text,
    overdue_days integer
  )
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT r.document_id, r.partner_id, r.due_date, r.total_centimes, r.credited_centimes, r.paid_centimes, r.pending_centimes,
           greatest(r.open_centimes, 0)::bigint,
           greatest(-r.open_centimes, 0)::bigint,
           CASE WHEN r.open_centimes <= 0 AND r.pending_centimes > 0 THEN 'in_payment'
                WHEN r.open_centimes <= 0 THEN 'paid'
                WHEN r.credited_centimes + r.paid_centimes > 0 THEN 'partial'
                ELSE 'not_paid' END,
           CASE WHEN r.open_centimes > 0 AND p_as_of - r.due_date > 0 THEN p_as_of - r.due_date END
      FROM app._document_open_rows_for(p_company_id, p_direction, p_customer_id, p_ids, p_as_of) r
  $$;
ALTER FUNCTION app._document_open_for(uuid, text, uuid, uuid[], date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._document_open_for(uuid, text, uuid, uuid[], date) FROM PUBLIC, app_user, app_portal;

-- Restated from 0074_document_open_and_money_once.sql:130 (same permission checks, delegates to _document_open_for).
CREATE OR REPLACE FUNCTION app.document_open(p_direction text, p_ids uuid[], p_as_of date)
  RETURNS TABLE (
    document_id uuid,
    partner_id uuid,
    due_date date,
    total_centimes bigint,
    credited_centimes bigint,
    paid_centimes bigint,
    pending_centimes bigint,
    open_centimes bigint,
    credit_centimes bigint,
    state text,
    overdue_days integer
  )
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    IF p_direction IS NULL OR p_direction NOT IN ('in', 'out') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_as_of IS NULL THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF p_ids IS NOT NULL AND cardinality(p_ids) = 0 THEN
      RETURN;
    END IF;
    IF (p_direction = 'in' AND NOT (app.has_permission('payments.view') AND app.has_permission('sales.view')))
       OR (p_direction = 'out' AND NOT (app.has_permission('supplier_payments.view') AND app.has_permission('purchases.view'))) THEN
      RETURN;
    END IF;
    RETURN QUERY
      SELECT * FROM app._document_open_for(app.current_company_id(), p_direction, NULL, p_ids, p_as_of);
  END
  $$;
ALTER FUNCTION app.document_open(text, uuid[], date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.document_open(text, uuid[], date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.document_open(text, uuid[], date) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Inner-function split: customer_statement (source: 1050_vat_reallocation_release_date.sql:658)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app._customer_statement_for(
  p_company_id uuid,
  p_customer_id uuid,
  p_from date,
  p_to date
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := p_company_id;
    v_name text;
    v_opening bigint;
    v_lines jsonb;
    v_closing bigint;
  BEGIN
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT c.name INTO v_name FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    WITH ras AS (
      -- 1050 (#188): use applied_on (release day for re-allocations) so RAS never overlaps with the released one.
      SELECT x.id AS payment_id, a.id AS allocation_id, x.year, x.number, a.created_at,
             coalesce((a.fiscal_evidence ->> 'applied_on')::date, greatest(x.paid_on, i.invoice_date)) AS on_day,
             nullif(btrim(a.fiscal_evidence ->> 'certificate_ref'), '') AS certificate_ref,
             (a.fiscal_evidence ->> 'gross')::bigint - a.amount_centimes AS withheld,
             CASE WHEN a.released_at IS NOT NULL
                  THEN greatest(coalesce(a.released_on, app._casablanca_day(a.released_at)),
                                coalesce((a.fiscal_evidence ->> 'applied_on')::date, greatest(x.paid_on, i.invoice_date))) END AS released_day,
             a.released_at
        FROM public.payment_allocations a
        JOIN public.payments x ON x.company_id = a.company_id AND x.id = a.payment_id
        JOIN public.invoices i ON i.company_id = a.company_id AND i.id = a.invoice_id
       WHERE a.company_id = v_company AND x.direction = 'in' AND x.customer_id = p_customer_id
         AND a.invoice_id IS NOT NULL AND a.fiscal_evidence IS NOT NULL
         AND (a.fiscal_evidence ->> 'gross')::bigint > a.amount_centimes
    ),
    mv AS (
      SELECT i.invoice_date AS on_day, CASE WHEN i.kind = 'credit_note' THEN 2 ELSE 1 END AS ord, i.kind::text AS kind,
             i.id AS document_id, coalesce(i.display_number, i.opening_ref) AS number, NULL::app.payment_method AS method, NULL::text AS instrument_number,
             NULL::app.payment_status AS payment_status, i.due_date,
             CASE WHEN i.kind = 'credit_note' THEN 0 ELSE i.ttc_centimes END AS debit,
             CASE WHEN i.kind = 'credit_note' THEN i.ttc_centimes ELSE 0 END AS credit,
             coalesce(i.year, 0) AS y, coalesce(i.number, 0) AS n, i.created_at AS at, 0 AS sub, NULL::uuid AS tie
        FROM public.invoices i
       WHERE i.company_id = v_company AND i.customer_id = p_customer_id AND i.status = 'posted'
         AND i.kind IN ('invoice', 'opening', 'credit_note') AND i.invoice_date <= p_to
      UNION ALL
      SELECT x.paid_on, 3, 'payment', x.id, x.year::text || '-' || lpad(x.number::text, 4, '0'), x.method, x.instrument_number,
             x.status, x.due_date, 0, x.amount_centimes, x.year, x.number, x.created_at, 0, NULL::uuid
        FROM public.payments x
       WHERE x.company_id = v_company AND x.direction = 'in' AND x.customer_id = p_customer_id AND x.paid_on <= p_to
      UNION ALL
      SELECT r.on_day, 3, 'ras', r.payment_id, r.certificate_ref, NULL::app.payment_method, NULL::text,
             NULL::app.payment_status, NULL::date, 0, r.withheld, r.year, r.number, r.created_at, 1, r.allocation_id
        FROM ras r
       WHERE r.on_day <= p_to
      UNION ALL
      SELECT h.on_day, 4, CASE WHEN h.status = 'bounced' THEN 'payment_bounced' ELSE 'payment_cancelled' END, x.id,
             x.year::text || '-' || lpad(x.number::text, 4, '0'), x.method, x.instrument_number, x.status, x.due_date,
             x.amount_centimes, 0, x.year, x.number, h.changed_at, 0, NULL::uuid
        FROM public.payments x
        CROSS JOIN LATERAL (
          SELECT y.on_day, y.status, y.changed_at FROM public.payment_status_history y
           WHERE y.company_id = x.company_id AND y.payment_id = x.id AND y.status IN ('bounced', 'cancelled')
           ORDER BY y.on_day, y.seq LIMIT 1) h
       WHERE x.company_id = v_company AND x.direction = 'in' AND x.customer_id = p_customer_id AND h.on_day <= p_to
      UNION ALL
      SELECT r.released_day, 4, 'ras_reversed', r.payment_id, r.certificate_ref, NULL::app.payment_method, NULL::text,
             NULL::app.payment_status, NULL::date, r.withheld, 0, r.year, r.number, r.released_at, 1, r.allocation_id
        FROM ras r
       WHERE r.released_day <= p_to
    ),
    opening AS (SELECT coalesce(sum(m.debit - m.credit), 0)::bigint AS v FROM mv m WHERE m.on_day < p_from),
    period AS (
      SELECT m.*, (SELECT o.v FROM opening o)
                  + sum(m.debit - m.credit) OVER (ORDER BY m.on_day, m.ord, m.y, m.n, m.at, m.document_id, m.sub, m.tie
                                                  ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS balance
        FROM mv m WHERE m.on_day >= p_from
    )
    SELECT (SELECT o.v FROM opening o),
           coalesce(jsonb_agg(jsonb_build_object(
             'date', p.on_day, 'kind', p.kind, 'documentId', p.document_id, 'number', p.number, 'method', p.method,
             'instrumentNumber', p.instrument_number, 'paymentStatus', p.payment_status, 'dueDate', p.due_date,
             'debitCentimes', p.debit, 'creditCentimes', p.credit, 'balanceCentimes', p.balance::bigint)
             ORDER BY p.on_day, p.ord, p.y, p.n, p.at, p.document_id, p.sub, p.tie), '[]'::jsonb)
      INTO v_opening, v_lines
      FROM period p;
    v_closing := v_opening + coalesce((SELECT sum((e ->> 'debitCentimes')::bigint - (e ->> 'creditCentimes')::bigint)
                                         FROM jsonb_array_elements(v_lines) e), 0);
    RETURN jsonb_build_object('customerId', p_customer_id, 'customerName', v_name, 'from', p_from, 'to', p_to,
                              'openingCentimes', v_opening, 'closingCentimes', v_closing, 'lines', v_lines);
  END
  $$;
ALTER FUNCTION app._customer_statement_for(uuid, uuid, date, date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._customer_statement_for(uuid, uuid, date, date) FROM PUBLIC, app_user, app_portal;

-- Restated from 1050_vat_reallocation_release_date.sql:658 (delegates to _customer_statement_for).
CREATE OR REPLACE FUNCTION app.customer_statement(p_customer_id uuid, p_from date, p_to date) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('payments.view');
    RETURN app._customer_statement_for(app.current_company_id(), p_customer_id, p_from, p_to);
  END
  $$;
ALTER FUNCTION app.customer_statement(uuid, date, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.customer_statement(uuid, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.customer_statement(uuid, date, date) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. Portal read functions (granted ONLY to app_portal; session hash ONLY, fixed JSON keys)
-- ---------------------------------------------------------------------------------------------

-- portal.me: session profile + live summary totals (exact same open calculation as receivables_aging).
CREATE FUNCTION portal.me(p_token_hash text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  DECLARE
    v record;
    v_today date := app._casablanca_day(now());
    v_has_logo boolean := false;
    v_total_open bigint := 0;
    v_overdue bigint := 0;
    v_credit bigint := 0;
    v_open_cnt integer := 0;
    v_overdue_cnt integer := 0;
    v_inv_cnt integer := 0;
  BEGIN
    SELECT * INTO v FROM portal._verify_session(p_token_hash);

    UPDATE portal.sessions
       SET last_seen_at = now()
     WHERE id = v.session_id
       AND last_seen_at < now() - interval '1 minute';

    PERFORM set_config('portal.company_id', v.company_id::text, true);
    SELECT EXISTS (
      SELECT 1 FROM public.company_onboarding_metadata m
       WHERE m.company_id = v.company_id AND m.logo_file_id IS NOT NULL
    ) INTO v_has_logo;
    PERFORM set_config('portal.company_id', '', true);

    SELECT coalesce(sum(o.open_centimes), 0)::bigint,
           coalesce(sum(o.open_centimes) FILTER (WHERE o.overdue_days > 0), 0)::bigint,
           coalesce(sum(o.credit_centimes), 0)::bigint,
           count(*) FILTER (WHERE o.open_centimes > 0)::int,
           count(*) FILTER (WHERE o.overdue_days > 0)::int
      INTO v_total_open, v_overdue, v_credit, v_open_cnt, v_overdue_cnt
      FROM app._document_open_for(v.company_id, 'in', v.customer_id, NULL, v_today) o;

    SELECT count(*)::int INTO v_inv_cnt
      FROM public.invoices i
     WHERE i.company_id = v.company_id
       AND i.customer_id = v.customer_id
       AND i.status = 'posted'
       AND i.kind IN ('invoice', 'opening', 'credit_note');

    RETURN jsonb_build_object(
      'companyName', v.company_name,
      'portalCode', v.portal_code,
      'hasLogo', v_has_logo,
      'customerName', v.customer_name,
      'contactName', v.contact_name,
      'contactEmail', v.contact_email,
      'language', v.language,
      'totalOpenCentimes', v_total_open,
      'overdueCentimes', v_overdue,
      'creditCentimes', v_credit,
      'openInvoicesCount', v_open_cnt,
      'overdueInvoicesCount', v_overdue_cnt,
      'invoicesCount', v_inv_cnt,
      'documentsCount', 0
    );
  END
  $$;
ALTER FUNCTION portal.me(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal.me(text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION portal.me(text) TO app_portal;

-- portal.company_logo: server-only helper to locate the company logo file for the verified portal session.
CREATE FUNCTION portal.company_logo(p_token_hash text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  DECLARE
    v record;
    v_file record;
  BEGIN
    SELECT * INTO v FROM portal._verify_session(p_token_hash);
    PERFORM set_config('portal.company_id', v.company_id::text, true);
    SELECT f.id, f.mime INTO v_file
      FROM public.company_onboarding_metadata m
      JOIN public.files f ON f.company_id = m.company_id AND f.id = m.logo_file_id
     WHERE m.company_id = v.company_id
       AND f.kind = 'catalog'
       AND f.enc = 'none'
       AND f.mime IN ('image/png', 'image/jpeg', 'image/webp');
    PERFORM set_config('portal.company_id', '', true);
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    RETURN jsonb_build_object('companyId', v.company_id, 'fileId', v_file.id, 'mime', v_file.mime);
  END
  $$;
ALTER FUNCTION portal.company_logo(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal.company_logo(text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION portal.company_logo(text) TO app_portal;

-- portal.invoices_list: posted invoices, openings and credit notes ONLY for the session's customer.
CREATE FUNCTION portal.invoices_list(
  p_token_hash text,
  p_status text DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  DECLARE
    v record;
    v_today date := app._casablanca_day(now());
    v_lim integer := greatest(1, least(coalesce(p_limit, 50), 100));
    v_off integer := greatest(0, coalesce(p_offset, 0));
    v_total integer;
    v_items jsonb;
  BEGIN
    SELECT * INTO v FROM portal._verify_session(p_token_hash);
    IF p_status IS NOT NULL AND p_status NOT IN ('open', 'overdue', 'paid') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    WITH open_docs AS MATERIALIZED (
      SELECT * FROM app._document_open_for(v.company_id, 'in', v.customer_id, NULL, v_today)
    ),
    base AS (
      SELECT i.id,
             i.kind::text AS kind,
             coalesce(i.display_number, i.opening_ref) AS display_number,
             i.invoice_date,
             i.due_date,
             i.ht_centimes,
             i.vat_centimes,
             i.ttc_centimes,
             coalesce(o.open_centimes, 0)::bigint AS open_centimes,
             coalesce(o.paid_centimes, 0)::bigint AS paid_centimes,
             coalesce(o.pending_centimes, 0)::bigint AS pending_centimes,
             coalesce(o.credited_centimes, 0)::bigint AS credited_centimes,
             CASE
               WHEN i.kind = 'credit_note' THEN 'credit_note'
               WHEN o.state = 'paid' AND o.paid_centimes = 0 AND o.pending_centimes = 0 AND o.credited_centimes > 0 THEN 'credited'
               WHEN o.overdue_days > 0 THEN 'overdue'
               ELSE coalesce(o.state, 'paid')
             END AS payment_state,
             o.overdue_days,
             i.created_at
        FROM public.invoices i
        LEFT JOIN open_docs o ON o.document_id = i.id
       WHERE i.company_id = v.company_id
         AND i.customer_id = v.customer_id
         AND i.status = 'posted'
         AND i.kind IN ('invoice', 'opening', 'credit_note')
    ),
    filtered AS (
      SELECT b.* FROM base b
       WHERE p_status IS NULL
          OR (p_status = 'open' AND b.open_centimes > 0)
          OR (p_status = 'overdue' AND b.overdue_days > 0)
          OR (p_status = 'paid' AND b.open_centimes = 0)
    ),
    page AS (
      SELECT f.* FROM filtered f
       ORDER BY f.invoice_date DESC, f.created_at DESC, f.id
       LIMIT v_lim OFFSET v_off
    )
    SELECT (SELECT count(*)::int FROM filtered),
           coalesce((
             SELECT jsonb_agg(jsonb_build_object(
               'id', p.id,
               'kind', p.kind,
               'displayNumber', p.display_number,
               'invoiceDate', p.invoice_date,
               'dueDate', p.due_date,
               'htCentimes', p.ht_centimes,
               'vatCentimes', p.vat_centimes,
               'ttcCentimes', p.ttc_centimes,
               'openCentimes', p.open_centimes,
               'paidCentimes', p.paid_centimes,
               'pendingCentimes', p.pending_centimes,
               'creditedCentimes', p.credited_centimes,
               'paymentState', p.payment_state,
               'overdueDays', p.overdue_days
             ) ORDER BY p.invoice_date DESC, p.created_at DESC, p.id)
               FROM page p
           ), '[]'::jsonb)
      INTO v_total, v_items;

    RETURN jsonb_build_object('total', v_total, 'items', v_items);
  END
  $$;
ALTER FUNCTION portal.invoices_list(text, text, integer, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal.invoices_list(text, text, integer, integer) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION portal.invoices_list(text, text, integer, integer) TO app_portal;

-- portal.invoice_get: one posted invoice / opening / credit note for the session's customer.
CREATE FUNCTION portal.invoice_get(p_token_hash text, p_invoice_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  DECLARE
    v record;
    v_today date := app._casablanca_day(now());
    v_out jsonb;
  BEGIN
    SELECT * INTO v FROM portal._verify_session(p_token_hash);
    IF p_invoice_id IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    SELECT jsonb_build_object(
      'id', i.id,
      'kind', i.kind::text,
      'displayNumber', coalesce(i.display_number, i.opening_ref),
      'invoiceDate', i.invoice_date,
      'dueDate', i.due_date,
      'htCentimes', i.ht_centimes,
      'vatCentimes', i.vat_centimes,
      'ttcCentimes', i.ttc_centimes,
      'openCentimes', coalesce(o.open_centimes, 0)::bigint,
      'paidCentimes', coalesce(o.paid_centimes, 0)::bigint,
      'pendingCentimes', coalesce(o.pending_centimes, 0)::bigint,
      'creditedCentimes', coalesce(o.credited_centimes, 0)::bigint,
      'creditCentimes', coalesce(o.credit_centimes, 0)::bigint,
      'paymentState', CASE
        WHEN i.kind = 'credit_note' THEN 'credit_note'
        WHEN o.state = 'paid' AND o.paid_centimes = 0 AND o.pending_centimes = 0 AND o.credited_centimes > 0 THEN 'credited'
        WHEN o.overdue_days > 0 THEN 'overdue'
        ELSE coalesce(o.state, 'paid')
      END,
      'overdueDays', o.overdue_days,
      'paymentTermsText', i.payment_terms_text,
      'corrects', (
        SELECT jsonb_build_object('displayNumber', ci.display_number, 'invoiceDate', ci.invoice_date)
          FROM public.invoices ci
         WHERE ci.company_id = i.company_id AND ci.id = i.corrects_invoice_id AND ci.customer_id = v.customer_id
      ),
      'vatBreakdown', coalesce((
        SELECT jsonb_agg(jsonb_build_object('vatRateBp', r.vat_rate_bp, 'htCentimes', r.ht, 'vatCentimes', r.vat) ORDER BY r.vat_rate_bp)
          FROM (
            SELECT l.vat_rate_bp, sum(l.ht_centimes)::bigint AS ht, sum(l.vat_centimes)::bigint AS vat
              FROM public.invoice_lines l
             WHERE l.company_id = i.company_id AND l.invoice_id = i.id
             GROUP BY l.vat_rate_bp
          ) r
      ), '[]'::jsonb),
      'lines', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'position', l.position,
          'description', l.description,
          'qty', l.qty::text,
          'unitPriceCentimes', l.unit_price_centimes,
          'listPriceCentimes', l.list_price_centimes,
          'discountBp', l.discount_bp,
          'vatRateBp', l.vat_rate_bp,
          'htCentimes', l.ht_centimes,
          'vatCentimes', l.vat_centimes,
          'ttcCentimes', l.ttc_centimes,
          'vatOutOfScope', l.vat_out_of_scope,
          'vatExemptionArticle', l.vat_exemption_article,
          'vatExemptionNote', l.vat_exemption_note
        ) ORDER BY l.position)
          FROM public.invoice_lines l
         WHERE l.company_id = i.company_id AND l.invoice_id = i.id
      ), '[]'::jsonb),
      'payments', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'paidOn', p.paid_on,
          'method', p.method::text,
          'status', p.status::text,
          'amountCentimes', coalesce((a.fiscal_evidence->>'gross')::bigint, a.amount_centimes)
        ) ORDER BY p.paid_on, a.created_at, a.id)
          FROM public.payment_allocations a
          JOIN public.payments p ON p.company_id = a.company_id AND p.id = a.payment_id
         WHERE a.company_id = i.company_id
           AND a.invoice_id = i.id
           AND a.released_at IS NULL
           AND p.status NOT IN ('bounced', 'cancelled')
      ), '[]'::jsonb)
    ) INTO v_out
      FROM public.invoices i
      LEFT JOIN app._document_open_for(v.company_id, 'in', v.customer_id, ARRAY[i.id], v_today) o ON o.document_id = i.id
     WHERE i.company_id = v.company_id
       AND i.customer_id = v.customer_id
       AND i.id = p_invoice_id
       AND i.status = 'posted'
       AND i.kind IN ('invoice', 'opening', 'credit_note');

    IF v_out IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN v_out;
  END
  $$;
ALTER FUNCTION portal.invoice_get(text, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal.invoice_get(text, uuid) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION portal.invoice_get(text, uuid) TO app_portal;

-- portal.invoice_pdf_source: minimal posted invoice + legal snapshots for server-side PDF rendering/caching.
CREATE FUNCTION portal.invoice_pdf_source(p_token_hash text, p_invoice_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  DECLARE
    v record;
    v_out jsonb;
  BEGIN
    SELECT * INTO v FROM portal._verify_session(p_token_hash);
    IF p_invoice_id IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    SELECT jsonb_build_object(
      'companyId', v.company_id,
      'invoice', jsonb_build_object(
        'id', i.id,
        'kind', i.kind::text,
        'status', i.status::text,
        'number', i.number,
        'year', i.year,
        'displayNumber', coalesce(i.display_number, i.opening_ref),
        'invoiceDate', i.invoice_date,
        'dueDate', i.due_date,
        'customerId', i.customer_id,
        'customerName', c.name,
        'htCentimes', i.ht_centimes,
        'vatCentimes', i.vat_centimes,
        'ttcCentimes', i.ttc_centimes,
        'paymentTermsText', i.payment_terms_text,
        'corrects', (
          SELECT jsonb_build_object('displayNumber', ci.display_number, 'invoiceDate', ci.invoice_date)
            FROM public.invoices ci
           WHERE ci.company_id = i.company_id AND ci.id = i.corrects_invoice_id AND ci.customer_id = v.customer_id
        ),
        'vatBreakdown', coalesce((
          SELECT jsonb_agg(jsonb_build_object('vatRateBp', r.vat_rate_bp, 'htCentimes', r.ht, 'vatCentimes', r.vat) ORDER BY r.vat_rate_bp)
            FROM (
              SELECT l.vat_rate_bp, sum(l.ht_centimes)::bigint AS ht, sum(l.vat_centimes)::bigint AS vat
                FROM public.invoice_lines l
               WHERE l.company_id = i.company_id AND l.invoice_id = i.id
               GROUP BY l.vat_rate_bp
            ) r
        ), '[]'::jsonb),
        'lines', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'description', l.description,
            'qty', l.qty::text,
            'unitPriceCentimes', l.unit_price_centimes,
            'listPriceCentimes', l.list_price_centimes,
            'discountBp', l.discount_bp,
            'vatRateBp', l.vat_rate_bp,
            'htCentimes', l.ht_centimes,
            'vatExemptionArticle', l.vat_exemption_article,
            'vatOutOfScope', l.vat_out_of_scope,
            'vatExemptionNote', l.vat_exemption_note
          ) ORDER BY l.position)
            FROM public.invoice_lines l
           WHERE l.company_id = i.company_id AND l.invoice_id = i.id
        ), '[]'::jsonb)
      ),
      'legal', jsonb_build_object(
        'companyName', v.company_name,
        'seller', (
          SELECT jsonb_build_object(
            'legal_name', d.legal_name, 'legal_form', d.legal_form, 'capital', d.capital_text, 'ice', d.ice,
            'if', d.tax_id, 'rc', d.trade_register, 'trade_register_city', d.trade_register_city,
            'patente', d.professional_tax, 'cnss', d.cnss_number,
            'address', d.address, 'city', d.city, 'phone', d.phone, 'email', d.email
          )
            FROM public.company_legal_details d
           WHERE d.company_id = v.company_id
        ),
        'buyer', jsonb_build_object(
          'name', c.name, 'legal_name', c.legal_name, 'ice', c.ice, 'if', c.tax_id,
          'rc', CASE WHEN c.trade_register IS NOT NULL THEN concat_ws(' ', c.trade_register, c.trade_register_city) END,
          'patente', c.professional_tax, 'address', c.address, 'city', c.city, 'phone', c.phone
        ),
        'sellerSnapshot', i.seller_legal,
        'buyerSnapshot', i.buyer_legal
      )
    ) INTO v_out
      FROM public.invoices i
      JOIN public.customers c ON c.company_id = i.company_id AND c.id = i.customer_id
     WHERE i.company_id = v.company_id
       AND i.customer_id = v.customer_id
       AND i.id = p_invoice_id
       AND i.status = 'posted'
       AND i.kind IN ('invoice', 'credit_note');

    IF v_out IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN v_out;
  END
  $$;
ALTER FUNCTION portal.invoice_pdf_source(text, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal.invoice_pdf_source(text, uuid) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION portal.invoice_pdf_source(text, uuid) TO app_portal;

-- portal.statement: exact same calculation as app.customer_statement via app._customer_statement_for.
CREATE FUNCTION portal.statement(p_token_hash text, p_from date, p_to date) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  DECLARE
    v record;
    v_stmt jsonb;
  BEGIN
    SELECT * INTO v FROM portal._verify_session(p_token_hash);
    v_stmt := app._customer_statement_for(v.company_id, v.customer_id, p_from, p_to);
    RETURN jsonb_build_object(
      'customerName', v_stmt ->> 'customerName',
      'from', v_stmt ->> 'from',
      'to', v_stmt ->> 'to',
      'openingCentimes', (v_stmt ->> 'openingCentimes')::bigint,
      'closingCentimes', (v_stmt ->> 'closingCentimes')::bigint,
      'lines', v_stmt -> 'lines'
    );
  END
  $$;
ALTER FUNCTION portal.statement(text, date, date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal.statement(text, date, date) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION portal.statement(text, date, date) TO app_portal;

-- portal.payments_list: incoming payments recorded for the session's customer.
CREATE FUNCTION portal.payments_list(
  p_token_hash text,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  DECLARE
    v record;
    v_lim integer := greatest(1, least(coalesce(p_limit, 50), 100));
    v_off integer := greatest(0, coalesce(p_offset, 0));
    v_total integer;
    v_items jsonb;
  BEGIN
    SELECT * INTO v FROM portal._verify_session(p_token_hash);
    WITH base AS (
      SELECT p.id,
             p.year::text || '-' || lpad(p.number::text, 4, '0') AS number,
             p.paid_on,
             p.method::text AS method,
             p.status::text AS status,
             p.due_date,
             p.amount_centimes,
             p.instrument_number,
             p.created_at
        FROM public.payments p
       WHERE p.company_id = v.company_id
         AND p.direction = 'in'
         AND p.customer_id = v.customer_id
    ),
    page AS (
      SELECT b.* FROM base b
       ORDER BY b.paid_on DESC, b.created_at DESC, b.id
       LIMIT v_lim OFFSET v_off
    )
    SELECT (SELECT count(*)::int FROM base),
           coalesce((
             SELECT jsonb_agg(jsonb_build_object(
               'id', p.id,
               'number', p.number,
               'paidOn', p.paid_on,
               'method', p.method,
               'status', p.status,
               'dueDate', p.due_date,
               'amountCentimes', p.amount_centimes,
               'instrumentNumber', p.instrument_number
             ) ORDER BY p.paid_on DESC, p.created_at DESC, p.id)
               FROM page p
           ), '[]'::jsonb)
      INTO v_total, v_items;

    RETURN jsonb_build_object('total', v_total, 'items', v_items);
  END
  $$;
ALTER FUNCTION portal.payments_list(text, integer, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal.payments_list(text, integer, integer) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION portal.payments_list(text, integer, integer) TO app_portal;
