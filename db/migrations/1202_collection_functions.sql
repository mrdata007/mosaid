-- 1202: W5-3b Debt collection functions (plpgsql)
-- (docs/superpowers/specs/2026-12-03-w5-architecture.md §3.1, §3.3, §3.5).
-- REVIEW STOP: MONEY - Fable review. Zero ledger postings; zero AI calls.
-- Every open amount is recomputed live through app.document_open('in', ...) (0074) /
-- app._document_open_rows('in', ...); paid and in_payment invoices are always excluded.
--
-- Functions for app_user (all dates forced to server app.today(); caller cannot forge asOf):
--   app.collection_queue()                                              [collection.view]
--   app.collection_prepare(p_customer_id uuid, p_invoice_ids uuid[] DEFAULT NULL) [collection.view]
--   app.collection_log(p_customer_id uuid, p_channel text, p_invoice_ids uuid[], p_outbox_id uuid DEFAULT NULL) [collection.send]
--   app.collection_pause(p_scope text, p_ref_id uuid, p_reason text, p_until_on date DEFAULT NULL) [collection.send]
--   app.collection_resume(p_pause_id uuid)                              [collection.send]
--   app.customer_late_status(p_customer_id uuid)                        [sales.view — never leaks invoice list]
--   app.collection_manual_email_claim(p_customer_id uuid, p_invoice_ids uuid[] DEFAULT NULL) [collection.send]
--   app.collection_manual_email_finish(p_outbox_id uuid, p_customer_id uuid, p_invoice_ids uuid[], p_status text, p_error text DEFAULT NULL) [collection.send]
--
-- Functions for app_mailer (automatic mode; p_as_of allowed only for scheduler/worker):
--   app.collection_due(p_as_of date DEFAULT NULL)
--   app.collection_auto_claim(p_company uuid, p_customer_id uuid, p_as_of date, p_invoice_ids uuid[], p_status text)
--   app.collection_auto_finish(p_company uuid, p_outbox_id uuid, p_customer_id uuid, p_language text, p_invoices jsonb, p_status text, p_error text DEFAULT NULL)
--   app.collection_invoice_pdf_source(p_company uuid, p_customer_id uuid, p_invoice_id uuid)

-- ---------------------------------------------------------------------------------------------
-- 1. Helpers: step calculation + unallocated customer credit (same source as app._aging 0906)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._collection_step_for(p_steps integer[], p_days_late integer) RETURNS integer
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce((SELECT max(s) FROM unnest(p_steps) AS s WHERE s <= p_days_late), 0)
  $$;

ALTER FUNCTION app._collection_step_for(integer[], integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._collection_step_for(integer[], integer) FROM PUBLIC;

-- Per-customer unallocated credit on p_as_of: unallocated customer payments (excluding bounced/cancelled
-- as of p_as_of) plus any over-credit on posted invoices (greatest(-open, 0)), matching app._aging('in', p_as_of)
-- (0906_aging_released_reallocated.sql) and app._credit_rows.on_account_centimes (0169_wholesale_fixes.sql).
-- Bodies are not checked at CREATE time (this transaction only, matching 0906_aging_released_reallocated.sql:40-44):
-- the CGI upgrade tests (cgi-arf-history, cgnc-chart, ras-checkpoint-upgrade, cgi-no-rewrite) apply files >= 0400
-- BEFORE 0328, which adds payment_allocations.fiscal_evidence. Applied in order (every real database) the body is
-- valid and planned at first call.
SET LOCAL check_function_bodies = off;

CREATE FUNCTION app._collection_on_account(
  p_company   uuid,
  p_customers uuid[],
  p_as_of     date
) RETURNS TABLE (
  customer_id         uuid,
  on_account_centimes bigint
)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH docs AS (
      SELECT i.id, i.customer_id AS partner, i.ttc_centimes AS ttc
        FROM public.invoices i
       WHERE i.company_id = p_company
         AND i.kind IN ('invoice', 'opening')
         AND i.status = 'posted'
         AND i.invoice_date <= p_as_of
         AND (p_customers IS NULL OR i.customer_id = ANY (p_customers))
    ),
    credits AS (
      SELECT i.corrects_invoice_id AS doc, sum(i.ttc_centimes) AS amt
        FROM public.invoices i
       WHERE i.company_id = p_company
         AND i.kind = 'credit_note'
         AND i.status = 'posted'
         AND i.invoice_date <= p_as_of
         AND i.corrects_invoice_id IS NOT NULL
         AND (p_customers IS NULL OR i.customer_id = ANY (p_customers))
       GROUP BY 1
    ),
    pays AS (
      SELECT p.id, p.amount_centimes, p.customer_id AS partner
        FROM public.payments p
        CROSS JOIN LATERAL (
          SELECT x.status
            FROM public.payment_status_history x
           WHERE x.company_id = p.company_id AND x.payment_id = p.id AND x.on_day <= p_as_of
           ORDER BY x.on_day DESC, x.seq DESC
           LIMIT 1
        ) h
       WHERE p.company_id = p_company
         AND p.direction = 'in'
         AND p.paid_on <= p_as_of
         AND h.status NOT IN ('bounced', 'cancelled')
         AND (p_customers IS NULL OR p.customer_id = ANY (p_customers))
    ),
    rel AS MATERIALIZED (
      SELECT b.company_id, b.id, b.payment_id, b.invoice_id AS doc, b.released_at
        FROM public.payment_allocations b
        JOIN public.payments q ON q.company_id = b.company_id AND q.id = b.payment_id
        JOIN public.invoices i ON i.company_id = b.company_id AND i.id = b.invoice_id
       WHERE b.company_id = p_company
         AND b.direction = 'in'
         AND b.released_on > p_as_of
         AND q.paid_on <= p_as_of
         AND i.invoice_date <= p_as_of
         AND (p_customers IS NULL OR q.customer_id = ANY (p_customers))
    ),
    held AS MATERIALIZED (
      SELECT a.id FROM rel r JOIN public.payment_allocations a ON a.company_id = r.company_id AND a.payment_id = r.payment_id
       WHERE a.id <> r.id AND a.created_at >= r.released_at
      UNION
      SELECT a.id FROM rel r JOIN public.payment_allocations a ON a.company_id = r.company_id AND a.invoice_id = r.doc
       WHERE a.id <> r.id AND a.created_at >= r.released_at
    ),
    allocs AS (
      SELECT d.id AS doc, a.payment_id, a.amount_centimes,
             coalesce((a.fiscal_evidence ->> 'gross')::bigint, a.amount_centimes) AS gross
        FROM public.payment_allocations a
        JOIN pays p ON p.id = a.payment_id
        JOIN docs d ON d.id = a.invoice_id
       WHERE a.company_id = p_company
         AND (a.released_at IS NULL OR a.released_on > p_as_of)
         AND a.id NOT IN (SELECT h.id FROM held h)
    ),
    over_credit AS (
      SELECT d.partner AS cid,
             greatest(
               -(d.ttc - coalesce((SELECT c.amt FROM credits c WHERE c.doc = d.id), 0)
                       - coalesce((SELECT sum(a.gross) FROM allocs a WHERE a.doc = d.id), 0)),
               0
             )::bigint AS amt
        FROM docs d
    ),
    unalloc AS (
      SELECT p.partner AS cid,
             greatest(p.amount_centimes - coalesce((SELECT sum(a.amount_centimes) FROM allocs a WHERE a.payment_id = p.id), 0), 0)::bigint AS amt
        FROM pays p
    ),
    combined AS (
      SELECT cid, amt FROM over_credit WHERE amt > 0
      UNION ALL
      SELECT cid, amt FROM unalloc WHERE amt > 0
    )
    SELECT cid AS customer_id, sum(amt)::bigint AS on_account_centimes
      FROM combined
     GROUP BY cid
    HAVING sum(amt) > 0
  $$;

ALTER FUNCTION app._collection_on_account(uuid, uuid[], date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._collection_on_account(uuid, uuid[], date) FROM PUBLIC;

SET LOCAL check_function_bodies = on;

-- ---------------------------------------------------------------------------------------------
-- 2. Queue (per customer, biggest debt first)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.collection_queue()
  RETURNS TABLE (
    customer_id            uuid,
    customer_name          text,
    customer_email         text,
    email_opted_out        boolean,
    preferred_language     text,
    total_open_centimes    bigint,
    unpaused_open_centimes bigint,
    on_account_centimes    bigint,
    oldest_days_late       integer,
    invoice_count          integer,
    next_step_days         integer,
    last_reminder_at       timestamptz,
    last_reminder_local    text,
    last_reminder_channel  text,
    paused                 boolean,
    pause_id               uuid,
    pause_reason           text,
    pause_until            date,
    invoices               jsonb
  )
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid;
    v_as_of   date;
    v_steps   integer[];
  BEGIN
    PERFORM app.require_permission('collection.view');
    v_company := app.current_company_id();
    v_as_of := app.today();
    SELECT coalesce(s.steps, ARRAY[7, 30, 60]) INTO v_steps
      FROM (SELECT 1) one
      LEFT JOIN public.collection_settings s ON s.company_id = v_company;

    RETURN QUERY
      WITH overdue AS MATERIALIZED (
        SELECT d.document_id AS invoice_id,
               d.partner_id  AS cust_id,
               coalesce(i.display_number, 'Solde antérieur') AS inv_number,
               coalesce(i.invoice_date, d.due_date) AS inv_date,
               d.due_date,
               d.open_centimes,
               d.overdue_days AS days_late,
               i.kind AS inv_kind,
               app._collection_step_for(v_steps, d.overdue_days) AS step_days,
               ip.id AS inv_pause_id,
               ip.reason AS inv_pause_reason,
               ip.until_on AS inv_pause_until,
               (
                 SELECT max(cri.step_days)
                   FROM public.collection_reminder_invoices cri
                  WHERE cri.company_id = v_company AND cri.invoice_id = d.document_id
               ) AS last_step_sent
          FROM app.document_open('in', NULL, v_as_of) d
          JOIN public.invoices i
            ON i.company_id = v_company
           AND i.id = d.document_id
           AND i.status = 'posted'
           AND i.kind IN ('invoice', 'opening')
          LEFT JOIN public.collection_pauses ip
            ON ip.company_id = v_company
           AND ip.scope = 'invoice'
           AND ip.ref_id = d.document_id
           AND ip.resumed_at IS NULL
           AND (ip.until_on IS NULL OR ip.until_on >= v_as_of)
         WHERE d.state NOT IN ('paid', 'in_payment')
           AND d.open_centimes > 0
           AND d.overdue_days > 0
      ),
      grouped AS MATERIALIZED (
        SELECT o.cust_id,
               sum(o.open_centimes)::bigint AS total_open,
               coalesce(sum(o.open_centimes) FILTER (WHERE o.inv_pause_id IS NULL), 0)::bigint AS unpaused_inv_open,
               max(o.days_late)::integer AS oldest_days,
               count(*)::integer AS inv_count,
               jsonb_agg(
                 jsonb_build_object(
                   'invoiceId', o.invoice_id,
                   'number', o.inv_number,
                   'invoiceDate', to_char(o.inv_date, 'YYYY-MM-DD'),
                   'dueDate', to_char(o.due_date, 'YYYY-MM-DD'),
                   'openCentimes', o.open_centimes,
                   'daysLate', o.days_late,
                   'stepDays', o.step_days,
                   'kind', o.inv_kind,
                   'paused', (o.inv_pause_id IS NOT NULL),
                   'pauseId', o.inv_pause_id,
                   'pauseReason', o.inv_pause_reason,
                   'pauseUntil', CASE WHEN o.inv_pause_until IS NOT NULL THEN to_char(o.inv_pause_until, 'YYYY-MM-DD') END,
                   'lastStepSent', o.last_step_sent
                 )
                 ORDER BY o.due_date ASC, o.inv_number ASC, o.invoice_id ASC
               ) AS inv_list
          FROM overdue o
         GROUP BY o.cust_id
      ),
      on_acc AS (
        SELECT oa.customer_id AS cust_id, oa.on_account_centimes
          FROM app._collection_on_account(v_company, ARRAY(SELECT g.cust_id FROM grouped g), v_as_of) oa
      )
      SELECT c.id,
             c.name,
             c.email,
             (c.email_optout_at IS NOT NULL),
             coalesce(c.preferred_language, 'fr'),
             g.total_open,
             CASE WHEN cp.id IS NOT NULL THEN 0::bigint ELSE g.unpaused_inv_open END,
             coalesce(oa.on_account_centimes, 0)::bigint,
             g.oldest_days,
             g.inv_count,
             NULLIF(app._collection_step_for(v_steps, g.oldest_days), 0),
             lr.sent_at,
             CASE WHEN lr.sent_at IS NOT NULL THEN app.casablanca_local(lr.sent_at) END,
             lr.channel,
             (cp.id IS NOT NULL),
             cp.id,
             cp.reason,
             cp.until_on,
             g.inv_list
        FROM grouped g
        JOIN public.customers c
          ON c.company_id = v_company AND c.id = g.cust_id
        LEFT JOIN on_acc oa
          ON oa.cust_id = c.id
        LEFT JOIN public.collection_pauses cp
          ON cp.company_id = v_company
         AND cp.scope = 'customer'
         AND cp.ref_id = c.id
         AND cp.resumed_at IS NULL
         AND (cp.until_on IS NULL OR cp.until_on >= v_as_of)
        LEFT JOIN LATERAL (
          SELECT r.sent_at, r.channel
            FROM public.collection_reminders r
           WHERE r.company_id = v_company AND r.customer_id = c.id
           ORDER BY r.sent_at DESC, r.id DESC
           LIMIT 1
        ) lr ON true
       ORDER BY g.total_open DESC, g.oldest_days DESC, c.name ASC, c.id ASC;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Prepare (structured fields only, never a prose sentence; live recomputation via document_open)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.collection_prepare(
  p_customer_id uuid,
  p_invoice_ids uuid[] DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company      uuid;
    v_as_of        date;
    v_steps        integer[];
    v_attach_pdf   boolean;
    v_company_name text;
    v_reply_to     text;
    v_cust         public.customers%ROWTYPE;
    v_cust_paused  boolean;
    v_on_account   bigint := 0;
    v_invoices     jsonb;
    v_total        bigint;
    v_oldest       integer;
  BEGIN
    PERFORM app.require_permission('collection.view');
    v_company := app.current_company_id();
    v_as_of := app.today();

    IF p_customer_id IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO v_cust
      FROM public.customers c
     WHERE c.company_id = v_company AND c.id = p_customer_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    SELECT coalesce(nullif(btrim(d.legal_name), ''), co.name),
           nullif(btrim(d.email), '')
      INTO v_company_name, v_reply_to
      FROM public.companies co
      LEFT JOIN public.company_legal_details d ON d.company_id = co.id
     WHERE co.id = v_company;

    SELECT coalesce(s.steps, ARRAY[7, 30, 60]),
           coalesce(s.attach_pdf, true)
      INTO v_steps, v_attach_pdf
      FROM (SELECT 1) one
      LEFT JOIN public.collection_settings s ON s.company_id = v_company;

    SELECT coalesce((SELECT oa.on_account_centimes FROM app._collection_on_account(v_company, ARRAY[p_customer_id], v_as_of) oa), 0)::bigint
      INTO v_on_account;

    SELECT EXISTS (
      SELECT 1 FROM public.collection_pauses cp
       WHERE cp.company_id = v_company
         AND cp.scope = 'customer'
         AND cp.ref_id = p_customer_id
         AND cp.resumed_at IS NULL
         AND (cp.until_on IS NULL OR cp.until_on >= v_as_of)
    ) INTO v_cust_paused;

    IF v_cust_paused THEN
      v_invoices := '[]'::jsonb;
      v_total := 0;
      v_oldest := 0;
    ELSE
      WITH candidate_ids AS (
        SELECT i.id
          FROM public.invoices i
         WHERE i.company_id = v_company
           AND i.customer_id = p_customer_id
           AND i.status = 'posted'
           AND i.kind IN ('invoice', 'opening')
           AND (p_invoice_ids IS NULL OR i.id = ANY (p_invoice_ids))
      ),
      live AS (
        SELECT d.document_id AS invoice_id,
               coalesce(i.display_number, 'Solde antérieur') AS inv_number,
               coalesce(i.invoice_date, d.due_date) AS inv_date,
               d.due_date,
               d.open_centimes,
               d.overdue_days AS days_late,
               app._collection_step_for(v_steps, d.overdue_days) AS step_days,
               i.kind AS inv_kind
          FROM app.document_open('in', ARRAY(SELECT id FROM candidate_ids), v_as_of) d
          JOIN public.invoices i
            ON i.company_id = v_company AND i.id = d.document_id
         WHERE d.partner_id = p_customer_id
           AND d.state NOT IN ('paid', 'in_payment')
           AND d.open_centimes > 0
           AND d.overdue_days > 0
           AND NOT EXISTS (
                 SELECT 1 FROM public.collection_pauses ip
                  WHERE ip.company_id = v_company
                    AND ip.scope = 'invoice'
                    AND ip.ref_id = d.document_id
                    AND ip.resumed_at IS NULL
                    AND (ip.until_on IS NULL OR ip.until_on >= v_as_of)
               )
      )
      SELECT coalesce(
               jsonb_agg(
                 jsonb_build_object(
                   'invoiceId', l.invoice_id,
                   'number', l.inv_number,
                   'invoiceDate', to_char(l.inv_date, 'YYYY-MM-DD'),
                   'dueDate', to_char(l.due_date, 'YYYY-MM-DD'),
                   'openCentimes', l.open_centimes,
                   'daysLate', l.days_late,
                   'stepDays', l.step_days,
                   'kind', l.inv_kind
                 )
                 ORDER BY l.due_date ASC, l.inv_number ASC, l.invoice_id ASC
               ),
               '[]'::jsonb
             ),
             coalesce(sum(l.open_centimes), 0)::bigint,
             coalesce(max(l.days_late), 0)::integer
        INTO v_invoices, v_total, v_oldest
        FROM live l;
    END IF;

    RETURN jsonb_build_object(
      'companyName', v_company_name,
      'replyTo', v_reply_to,
      'customerId', v_cust.id,
      'customerName', v_cust.name,
      'customerEmail', v_cust.email,
      'emailOptedOut', (v_cust.email_optout_at IS NOT NULL),
      'language', coalesce(v_cust.preferred_language, 'fr'),
      'asOf', to_char(v_as_of, 'YYYY-MM-DD'),
      'attachPdf', v_attach_pdf,
      'paused', v_cust_paused,
      'onAccountCentimes', v_on_account,
      'totalOpenCentimes', v_total,
      'oldestDaysLate', v_oldest,
      'invoices', v_invoices
    );
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Log (manual share / copy / email) — recomputes open amounts in the same transaction
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.collection_log(
  p_customer_id uuid,
  p_channel     text,
  p_invoice_ids uuid[],
  p_outbox_id   uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company     uuid;
    v_user        uuid;
    v_as_of       date;
    v_steps       integer[];
    v_lang        text;
    v_total       bigint;
    v_count       integer;
    v_reminder_id uuid;
  BEGIN
    PERFORM app.require_permission('collection.send');
    v_company := app.current_company_id();
    IF NOT app._collection_enabled_for(v_company) THEN
      RAISE EXCEPTION 'not_ready';
    END IF;
    v_user := app.current_user_id();
    v_as_of := app.today();

    IF p_customer_id IS NULL OR p_channel IS NULL OR p_channel NOT IN ('email', 'share', 'copy')
       OR p_invoice_ids IS NULL OR cardinality(p_invoice_ids) = 0 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    SELECT coalesce(c.preferred_language, 'fr') INTO v_lang
      FROM public.customers c
     WHERE c.company_id = v_company AND c.id = p_customer_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.collection_pauses cp
       WHERE cp.company_id = v_company AND cp.scope = 'customer' AND cp.ref_id = p_customer_id
         AND cp.resumed_at IS NULL AND (cp.until_on IS NULL OR cp.until_on >= v_as_of)
    ) THEN
      RAISE EXCEPTION 'not_ready';
    END IF;

    SELECT coalesce(s.steps, ARRAY[7, 30, 60]) INTO v_steps
      FROM (SELECT 1) one
      LEFT JOIN public.collection_settings s ON s.company_id = v_company;

    CREATE TEMP TABLE IF NOT EXISTS pg_temp._col_log_rows (
      invoice_id    uuid,
      open_centimes bigint,
      days_late     integer,
      step_days     integer
    ) ON COMMIT DROP;
    TRUNCATE pg_temp._col_log_rows;

    INSERT INTO pg_temp._col_log_rows (invoice_id, open_centimes, days_late, step_days)
    SELECT d.document_id,
           d.open_centimes,
           d.overdue_days,
           app._collection_step_for(v_steps, d.overdue_days)
      FROM app.document_open('in', p_invoice_ids, v_as_of) d
      JOIN public.invoices i
        ON i.company_id = v_company AND i.id = d.document_id
     WHERE i.customer_id = p_customer_id
       AND i.status = 'posted'
       AND i.kind IN ('invoice', 'opening')
       AND d.state NOT IN ('paid', 'in_payment')
       AND d.open_centimes > 0
       AND d.overdue_days > 0
       AND NOT EXISTS (
             SELECT 1 FROM public.collection_pauses ip
              WHERE ip.company_id = v_company AND ip.scope = 'invoice' AND ip.ref_id = d.document_id
                AND ip.resumed_at IS NULL AND (ip.until_on IS NULL OR ip.until_on >= v_as_of)
           );

    SELECT count(*)::integer, coalesce(sum(open_centimes), 0)::bigint
      INTO v_count, v_total
      FROM pg_temp._col_log_rows;

    IF v_count = 0 OR v_total <= 0 THEN
      RAISE EXCEPTION 'not_ready';
    END IF;

    INSERT INTO public.collection_reminders (
      company_id, customer_id, channel, language, total_open_centimes, sent_by, outbox_id
    )
    VALUES (
      v_company, p_customer_id, p_channel, v_lang, v_total, v_user, p_outbox_id
    )
    RETURNING id INTO v_reminder_id;

    INSERT INTO public.collection_reminder_invoices (
      reminder_id, company_id, invoice_id, step_days, open_centimes, days_late, is_automatic
    )
    SELECT v_reminder_id, v_company, r.invoice_id, r.step_days, r.open_centimes, r.days_late, false
      FROM pg_temp._col_log_rows r;

    RETURN v_reminder_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Pause & Resume (customer or invoice)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.collection_pause(
  p_scope    text,
  p_ref_id   uuid,
  p_reason   text,
  p_until_on date DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_reason  text;
    v_id      uuid;
  BEGIN
    PERFORM app.require_permission('collection.send');
    v_company := app.current_company_id();
    v_reason := btrim(coalesce(p_reason, ''));

    IF p_scope IS NULL OR p_scope NOT IN ('customer', 'invoice') OR p_ref_id IS NULL
       OR v_reason = '' OR length(v_reason) > 500 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    IF p_until_on IS NOT NULL AND p_until_on < app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;

    IF p_scope = 'customer' THEN
      IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_ref_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    ELSE
      IF NOT EXISTS (
        SELECT 1 FROM public.invoices i
         WHERE i.company_id = v_company AND i.id = p_ref_id AND i.status = 'posted'
      ) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;

    UPDATE public.collection_pauses cp
       SET reason = v_reason,
           until_on = p_until_on
     WHERE cp.company_id = v_company
       AND cp.scope = p_scope
       AND cp.ref_id = p_ref_id
       AND cp.resumed_at IS NULL
     RETURNING cp.id INTO v_id;

    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;

    INSERT INTO public.collection_pauses (company_id, scope, ref_id, reason, until_on, created_by)
    VALUES (v_company, p_scope, p_ref_id, v_reason, p_until_on, app.current_user_id())
    RETURNING id INTO v_id;

    RETURN v_id;
  END
  $$;

CREATE FUNCTION app.collection_resume(p_pause_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('collection.send');
    v_company := app.current_company_id();
    IF p_pause_id IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.collection_pauses cp WHERE cp.company_id = v_company AND cp.id = p_pause_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.collection_pauses cp
       SET resumed_at = now(),
           resumed_by = app.current_user_id()
     WHERE cp.company_id = v_company AND cp.id = p_pause_id AND cp.resumed_at IS NULL;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Customer late status (sales.view — warns, never blocks, NEVER leaks invoice list)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.customer_late_status(
  p_customer_id uuid
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company       uuid;
    v_as_of         date;
    v_warn_days     integer;
    v_bounced       boolean := false;
    v_oldest_days   integer := 0;
    v_total_late    bigint := 0;
    v_warn          boolean := false;
    v_colour        text := 'green';
  BEGIN
    PERFORM app.require_permission('sales.view');
    v_company := app.current_company_id();
    v_as_of := app.today();

    IF p_customer_id IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    SELECT coalesce(s.warn_after_days, 7) INTO v_warn_days
      FROM (SELECT 1) one
      LEFT JOIN public.collection_settings s ON s.company_id = v_company;

    -- Built on app._credit_rows (0165) for unsettled bounced cheques/LCN and app._document_open_rows (0074)
    -- for overdue open invoices (excluding paid and in_payment).
    SELECT coalesce(r.bounced_unsettled, false)
      INTO v_bounced
      FROM app._credit_rows(ARRAY[p_customer_id], NULL) r;

    SELECT coalesce(max(v_as_of - d.due_date) FILTER (WHERE d.open_centimes > 0 AND (v_as_of - d.due_date) > 0), 0)::integer,
           coalesce(sum(d.open_centimes) FILTER (WHERE d.open_centimes > 0 AND (v_as_of - d.due_date) > 0), 0)::bigint
      INTO v_oldest_days, v_total_late
      FROM app._document_open_rows(
             'in',
             ARRAY(
               SELECT i.id FROM public.invoices i
                WHERE i.company_id = v_company
                  AND i.customer_id = p_customer_id
                  AND i.kind IN ('invoice', 'opening')
                  AND i.status = 'posted'
             ),
             v_as_of
           ) d;

    v_warn := v_bounced OR v_oldest_days >= v_warn_days;
    IF v_bounced OR v_oldest_days >= 30 THEN
      v_colour := 'red';
    ELSIF v_oldest_days >= v_warn_days THEN
      v_colour := 'orange';
    ELSE
      v_colour := 'green';
    END IF;

    -- Return ONLY colour / oldestDaysLate / totalLateCentimes / bouncedUnsettled / warn / warnAfterDays.
    -- Never return invoice IDs, numbers, or line items.
    RETURN jsonb_build_object(
      'colour', v_colour,
      'oldestDaysLate', v_oldest_days,
      'totalLateCentimes', v_total_late,
      'bouncedUnsettled', v_bounced,
      'warn', v_warn,
      'warnAfterDays', v_warn_days
    );
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Manual email send claim & finish (collection.send; respects mail_settings daily_cap & opt-out)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.collection_manual_email_claim(
  p_customer_id uuid,
  p_invoice_ids uuid[] DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company    uuid;
    v_as_of      date;
    v_cap        integer;
    v_sent_today integer;
    v_prep       jsonb;
    v_outbox_id  uuid;
    v_period     text;
    v_inv_count  integer;
  BEGIN
    PERFORM app.require_permission('collection.send');
    v_company := app.current_company_id();
    IF NOT app._collection_enabled_for(v_company) THEN
      RAISE EXCEPTION 'not_ready';
    END IF;
    v_as_of := app.today();

    v_prep := app.collection_prepare(p_customer_id, p_invoice_ids);

    IF (v_prep ->> 'paused')::boolean THEN
      RAISE EXCEPTION 'not_ready';
    END IF;
    IF (v_prep ->> 'customerEmail') IS NULL OR btrim(v_prep ->> 'customerEmail') = '' THEN
      RAISE EXCEPTION 'not_ready';
    END IF;
    IF (v_prep ->> 'emailOptedOut')::boolean THEN
      RAISE EXCEPTION 'not_ready';
    END IF;

    v_inv_count := jsonb_array_length(v_prep -> 'invoices');
    IF v_inv_count = 0 THEN
      RAISE EXCEPTION 'not_ready';
    END IF;

    -- Respect existing mail_settings daily cap (default 200).
    SELECT coalesce(ms.daily_cap, 200) INTO v_cap
      FROM (SELECT 1) one
      LEFT JOIN public.mail_settings ms ON ms.company_id = v_company;

    SELECT count(*)::integer INTO v_sent_today
      FROM public.mail_outbox x
     WHERE x.company_id = v_company
       AND x.status IN ('sending', 'sent', 'unknown')
       AND app._casablanca_day(coalesce(x.sent_at, x.updated_at)) = v_as_of;

    IF v_sent_today >= v_cap THEN
      RAISE EXCEPTION 'quota_exceeded';
    END IF;

    v_period := 'manual:' || to_char(v_as_of, 'YYYY-MM-DD') || ':' || replace(gen_random_uuid()::text, '-', '');

    INSERT INTO public.mail_outbox (
      company_id, kind, recipient_kind, recipient_id, period_key, status, attempts
    )
    VALUES (
      v_company, 'collection_reminder', 'customer', p_customer_id, v_period, 'sending', 1
    )
    RETURNING id INTO v_outbox_id;

    RETURN v_prep || jsonb_build_object('outboxId', v_outbox_id, 'companyId', v_company);
  END
  $$;

CREATE FUNCTION app.collection_manual_email_finish(
  p_outbox_id   uuid,
  p_customer_id uuid,
  p_invoice_ids uuid[],
  p_status      text,
  p_error       text DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company     uuid;
    v_reminder_id uuid;
  BEGIN
    PERFORM app.require_permission('collection.send');
    v_company := app.current_company_id();
    IF p_outbox_id IS NULL OR p_status IS NULL OR p_status NOT IN ('sent', 'failed', 'unknown')
       OR (p_error IS NOT NULL AND length(p_error) > 80) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    UPDATE public.mail_outbox o
       SET status = p_status,
           error_code = p_error,
           updated_at = now(),
           sent_at = CASE WHEN p_status = 'sent' THEN now() ELSE o.sent_at END
     WHERE o.id = p_outbox_id
       AND o.company_id = v_company
       AND o.kind = 'collection_reminder'
       AND o.status = 'sending';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    IF p_status = 'sent' THEN
      BEGIN
        v_reminder_id := app.collection_log(p_customer_id, 'email', p_invoice_ids, p_outbox_id);
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM = 'not_ready' THEN
          v_reminder_id := NULL;
        ELSE
          RAISE;
        END IF;
      END;
    END IF;
    RETURN v_reminder_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Worker functions (app_mailer only) for automatic mode
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.collection_due(p_as_of date DEFAULT NULL)
  RETURNS TABLE (
    company_id          uuid,
    legal_name          text,
    reply_to            text,
    daily_cap           integer,
    attach_pdf          boolean,
    customer_id         uuid,
    customer_name       text,
    address             text,
    preferred_language  text,
    total_open_centimes bigint,
    invoices            jsonb
  )
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_as_of date := coalesce(p_as_of, app._casablanca_day(now()));
    co      record;
  BEGIN
    FOR co IN
      SELECT cs.company_id,
             cs.steps,
             cs.attach_pdf,
             coalesce(nullif(btrim(d.legal_name), ''), c.name) AS legal_name,
             nullif(btrim(d.email), '') AS reply_to,
             coalesce(ms.daily_cap, 200) AS daily_cap
        FROM public.collection_settings cs
        JOIN public.companies c ON c.id = cs.company_id
        LEFT JOIN public.company_legal_details d ON d.company_id = cs.company_id
        LEFT JOIN public.mail_settings ms ON ms.company_id = cs.company_id
       WHERE cs.enabled AND cs.mode = 'auto_email' AND coalesce(ms.master_on, false)
       ORDER BY cs.company_id
    LOOP
      BEGIN
        PERFORM app._mail_act_as_owner(co.company_id);
      EXCEPTION WHEN OTHERS THEN
        IF SQLERRM = 'not_found' THEN
          CONTINUE;
        END IF;
        RAISE;
      END;

      RETURN QUERY
        WITH live AS MATERIALIZED (
          SELECT d.document_id AS invoice_id,
                 d.partner_id  AS cust_id,
                 coalesce(i.display_number, 'Solde antérieur') AS inv_number,
                 coalesce(i.invoice_date, d.due_date) AS inv_date,
                 d.due_date,
                 d.open_centimes,
                 d.overdue_days AS days_late,
                 app._collection_step_for(co.steps, d.overdue_days) AS step_days,
                 i.kind AS inv_kind
            FROM app.document_open('in', NULL, v_as_of) d
            JOIN public.invoices i
              ON i.company_id = co.company_id
             AND i.id = d.document_id
             AND i.status = 'posted'
             AND i.kind IN ('invoice', 'opening')
           WHERE d.state NOT IN ('paid', 'in_payment')
             AND d.open_centimes > 0
             AND d.overdue_days > 0
             AND NOT EXISTS (
                   SELECT 1 FROM public.collection_pauses ip
                    WHERE ip.company_id = co.company_id
                      AND ip.scope = 'invoice'
                      AND ip.ref_id = d.document_id
                      AND ip.resumed_at IS NULL
                      AND (ip.until_on IS NULL OR ip.until_on >= v_as_of)
                 )
        ),
        eligible AS (
          SELECT l.*
            FROM live l
           WHERE l.step_days > 0
             AND NOT EXISTS (
                   SELECT 1 FROM public.collection_reminder_invoices cri
                    WHERE cri.company_id = co.company_id
                      AND cri.invoice_id = l.invoice_id
                      AND cri.step_days = l.step_days
                      AND cri.is_automatic
                 )
        ),
        grouped AS MATERIALIZED (
          SELECT e.cust_id,
                 sum(e.open_centimes)::bigint AS total_open,
                 jsonb_agg(
                   jsonb_build_object(
                     'invoiceId', e.invoice_id,
                     'number', e.inv_number,
                     'invoiceDate', to_char(e.inv_date, 'YYYY-MM-DD'),
                     'dueDate', to_char(e.due_date, 'YYYY-MM-DD'),
                     'openCentimes', e.open_centimes,
                     'daysLate', e.days_late,
                     'stepDays', e.step_days,
                     'kind', e.inv_kind
                   )
                   ORDER BY e.due_date ASC, e.inv_number ASC, e.invoice_id ASC
                 ) AS inv_list
            FROM eligible e
           GROUP BY e.cust_id
        ),
        on_acc AS (
          SELECT oa.customer_id AS cust_id, oa.on_account_centimes
            FROM app._collection_on_account(co.company_id, ARRAY(SELECT g.cust_id FROM grouped g), v_as_of) oa
        )
        SELECT co.company_id,
               co.legal_name,
               co.reply_to,
               co.daily_cap,
               co.attach_pdf,
               c.id,
               c.name,
               c.email,
               coalesce(c.preferred_language, 'fr'),
               g.total_open,
               g.inv_list
          FROM grouped g
          JOIN public.customers c
            ON c.company_id = co.company_id AND c.id = g.cust_id
          LEFT JOIN on_acc oa
            ON oa.cust_id = c.id
         WHERE c.active
           AND c.email IS NOT NULL
           AND btrim(c.email) <> ''
           AND c.email_optout_at IS NULL
           AND coalesce(oa.on_account_centimes, 0) = 0
           AND NOT EXISTS (
                 SELECT 1 FROM public.collection_pauses cp
                  WHERE cp.company_id = co.company_id
                    AND cp.scope = 'customer'
                    AND cp.ref_id = c.id
                    AND cp.resumed_at IS NULL
                    AND (cp.until_on IS NULL OR cp.until_on >= v_as_of)
               )
         ORDER BY g.total_open DESC, c.name ASC, c.id ASC;

      PERFORM app._mail_act_end();
    END LOOP;
  END
  $$;

CREATE FUNCTION app.collection_auto_claim(
  p_company     uuid,
  p_customer_id uuid,
  p_as_of       date,
  p_invoice_ids uuid[],
  p_status      text
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_steps     integer[];
    v_lang      text;
    v_invoices  jsonb;
    v_total     bigint;
    v_period    text;
    v_outbox_id uuid;
  BEGIN
    IF p_company IS NULL OR p_customer_id IS NULL OR p_as_of IS NULL
       OR p_invoice_ids IS NULL OR cardinality(p_invoice_ids) = 0
       OR p_status IS NULL OR p_status NOT IN ('sending', 'queued', 'preview') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    SELECT cs.steps INTO v_steps
      FROM public.collection_settings cs
      LEFT JOIN public.mail_settings ms ON ms.company_id = cs.company_id
     WHERE cs.company_id = p_company
       AND cs.enabled
       AND cs.mode = 'auto_email'
       AND coalesce(ms.master_on, false);
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;

    SELECT coalesce(c.preferred_language, 'fr') INTO v_lang
      FROM public.customers c
     WHERE c.company_id = p_company AND c.id = p_customer_id
       AND c.active AND c.email IS NOT NULL AND btrim(c.email) <> '' AND c.email_optout_at IS NULL;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;

    IF EXISTS (
      SELECT 1 FROM app._collection_on_account(p_company, ARRAY[p_customer_id], p_as_of) oa
       WHERE oa.on_account_centimes > 0
    ) THEN
      RETURN NULL;
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.collection_pauses cp
       WHERE cp.company_id = p_company AND cp.scope = 'customer' AND cp.ref_id = p_customer_id
         AND cp.resumed_at IS NULL AND (cp.until_on IS NULL OR cp.until_on >= p_as_of)
    ) THEN
      RETURN NULL;
    END IF;

    PERFORM app._mail_act_as_owner(p_company);
    WITH live AS (
      SELECT d.document_id AS invoice_id,
             coalesce(i.display_number, 'Solde antérieur') AS inv_number,
             coalesce(i.invoice_date, d.due_date) AS inv_date,
             d.due_date,
             d.open_centimes,
             d.overdue_days AS days_late,
             app._collection_step_for(v_steps, d.overdue_days) AS step_days,
             i.kind AS inv_kind
        FROM app.document_open('in', p_invoice_ids, p_as_of) d
        JOIN public.invoices i
          ON i.company_id = p_company AND i.id = d.document_id
       WHERE i.customer_id = p_customer_id
         AND i.status = 'posted'
         AND i.kind IN ('invoice', 'opening')
         AND d.state NOT IN ('paid', 'in_payment')
         AND d.open_centimes > 0
         AND d.overdue_days > 0
         AND NOT EXISTS (
               SELECT 1 FROM public.collection_pauses ip
                WHERE ip.company_id = p_company AND ip.scope = 'invoice' AND ip.ref_id = d.document_id
                  AND ip.resumed_at IS NULL AND (ip.until_on IS NULL OR ip.until_on >= p_as_of)
             )
    ),
    eligible AS (
      SELECT l.*
        FROM live l
       WHERE l.step_days > 0
         AND NOT EXISTS (
               SELECT 1 FROM public.collection_reminder_invoices cri
                WHERE cri.company_id = p_company
                  AND cri.invoice_id = l.invoice_id
                  AND cri.step_days = l.step_days
                  AND cri.is_automatic
             )
    )
    SELECT coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'invoiceId', e.invoice_id,
                 'number', e.inv_number,
                 'invoiceDate', to_char(e.inv_date, 'YYYY-MM-DD'),
                 'dueDate', to_char(e.due_date, 'YYYY-MM-DD'),
                 'openCentimes', e.open_centimes,
                 'daysLate', e.days_late,
                 'stepDays', e.step_days,
                 'kind', e.inv_kind
               )
               ORDER BY e.due_date ASC, e.inv_number ASC, e.invoice_id ASC
             ),
             '[]'::jsonb
           ),
           coalesce(sum(e.open_centimes), 0)::bigint,
           'auto:' || to_char(p_as_of, 'YYYY-MM-DD') || ':' || md5(
             coalesce(string_agg(e.invoice_id::text || '@' || e.step_days::text, ',' ORDER BY e.invoice_id), '')
           )
      INTO v_invoices, v_total, v_period
      FROM eligible e;
    PERFORM app._mail_act_end();

    IF v_total <= 0 OR jsonb_array_length(v_invoices) = 0 THEN
      RETURN NULL;
    END IF;

    INSERT INTO public.mail_outbox AS x (
      company_id, kind, recipient_kind, recipient_id, period_key, status, attempts
    )
    VALUES (
      p_company, 'collection_reminder', 'customer', p_customer_id, v_period, p_status,
      CASE WHEN p_status = 'sending' THEN 1 ELSE 0 END
    )
    ON CONFLICT (company_id, kind, recipient_id, period_key) DO UPDATE
      SET status = p_status,
          attempts = x.attempts + CASE WHEN p_status = 'sending' THEN 1 ELSE 0 END,
          error_code = CASE WHEN p_status = 'sending' THEN NULL ELSE x.error_code END,
          updated_at = now()
      WHERE (p_status = 'preview' AND x.status = 'preview')
         OR (p_status <> 'preview' AND (x.status IN ('queued', 'preview') OR (x.status = 'failed' AND x.attempts < 3)))
    RETURNING x.id INTO v_outbox_id;

    IF v_outbox_id IS NULL THEN
      RETURN NULL;
    END IF;

    RETURN jsonb_build_object(
      'outboxId', v_outbox_id,
      'language', v_lang,
      'totalOpenCentimes', v_total,
      'invoices', v_invoices
    );
  END
  $$;

CREATE FUNCTION app.collection_auto_finish(
  p_company     uuid,
  p_outbox_id   uuid,
  p_customer_id uuid,
  p_language    text,
  p_invoices    jsonb,
  p_status      text,
  p_error       text DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_reminder_id uuid;
    v_total       bigint;
  BEGIN
    IF p_company IS NULL OR p_outbox_id IS NULL OR p_customer_id IS NULL
       OR p_language NOT IN ('fr', 'ar')
       OR p_status NOT IN ('sent', 'failed', 'unknown')
       OR (p_error IS NOT NULL AND length(p_error) > 80) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    UPDATE public.mail_outbox o
       SET status = p_status,
           error_code = p_error,
           updated_at = now(),
           sent_at = CASE WHEN p_status = 'sent' THEN now() ELSE o.sent_at END
     WHERE o.id = p_outbox_id
       AND o.company_id = p_company
       AND o.kind = 'collection_reminder'
       AND o.status = 'sending';
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;

    IF p_status IN ('sent', 'unknown') AND p_invoices IS NOT NULL AND jsonb_typeof(p_invoices) = 'array' AND jsonb_array_length(p_invoices) > 0 THEN
      SELECT coalesce(sum((e ->> 'openCentimes')::bigint), 0)::bigint
        INTO v_total
        FROM jsonb_array_elements(p_invoices) e;

      IF v_total > 0 THEN
        INSERT INTO public.collection_reminders (
          company_id, customer_id, channel, language, total_open_centimes, sent_by, outbox_id
        )
        VALUES (
          p_company, p_customer_id, 'email', p_language, v_total, NULL, p_outbox_id
        )
        RETURNING id INTO v_reminder_id;

        INSERT INTO public.collection_reminder_invoices (
          reminder_id, company_id, invoice_id, step_days, open_centimes, days_late, is_automatic
        )
        SELECT v_reminder_id,
               p_company,
               (e ->> 'invoiceId')::uuid,
               (e ->> 'stepDays')::integer,
               (e ->> 'openCentimes')::bigint,
               (e ->> 'daysLate')::integer,
               true
          FROM jsonb_array_elements(p_invoices) e;
      END IF;
    END IF;

    RETURN v_reminder_id;
  END
  $$;

-- Reads a single posted invoice's PDF source for app_mailer (strictly scoped to company + customer + posted).
CREATE FUNCTION app.collection_invoice_pdf_source(
  p_company     uuid,
  p_customer_id uuid,
  p_invoice_id  uuid
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_res jsonb;
  BEGIN
    IF p_company IS NULL OR p_customer_id IS NULL OR p_invoice_id IS NULL THEN
      RETURN NULL;
    END IF;
    SELECT jsonb_build_object(
             'header', jsonb_build_object(
               'number', i.number,
               'year', i.year,
               'status', i.status,
               'customerId', i.customer_id,
               'customerName', c.name,
               'htCentimes', i.ht_centimes,
               'vatCentimes', i.vat_centimes,
               'ttcCentimes', i.ttc_centimes,
               'invoiceDate', to_char(i.invoice_date, 'YYYY-MM-DD'),
               'dueDate', CASE WHEN i.due_date IS NOT NULL THEN to_char(i.due_date, 'YYYY-MM-DD') END,
               'displayNumber', i.display_number,
               'kind', i.kind,
               'paymentTermsText', i.payment_terms_text,
               'lines', coalesce((
                 SELECT jsonb_agg(
                   jsonb_build_object(
                     'description', l.description,
                     'qty', l.qty::text,
                     'unitPriceCentimes', l.unit_price_centimes,
                     'listPriceCentimes', l.list_price_centimes,
                     'discountBp', l.discount_bp,
                     'vatRateBp', l.vat_rate_bp,
                     'htCentimes', l.ht_centimes,
                     'vatExemptionArticle', l.vat_exemption_article,
                     'vatOutOfScope', coalesce(l.vat_out_of_scope, false),
                     'vatExemptionNote', l.vat_exemption_note
                   )
                   ORDER BY l.position
                 )
                 FROM public.invoice_lines l
                 WHERE l.company_id = i.company_id AND l.invoice_id = i.id
               ), '[]'::jsonb),
               'vatBreakdown', coalesce((
                 SELECT jsonb_agg(
                   jsonb_build_object(
                     'vatRateBp', vb.vat_rate_bp,
                     'htCentimes', vb.ht_centimes,
                     'vatCentimes', vb.vat_centimes
                   )
                   ORDER BY vb.vat_rate_bp
                 )
                 FROM (
                   SELECT l.vat_rate_bp, sum(l.ht_centimes)::bigint AS ht_centimes, sum(l.vat_centimes)::bigint AS vat_centimes
                     FROM public.invoice_lines l
                    WHERE l.company_id = i.company_id AND l.invoice_id = i.id
                    GROUP BY l.vat_rate_bp
                 ) vb
               ), '[]'::jsonb)
             ),
             'legal', jsonb_build_object(
               'companyName', co.name,
               'seller', CASE WHEN ld.company_id IS NOT NULL THEN jsonb_build_object(
                 'legal_name', ld.legal_name, 'legal_form', ld.legal_form, 'capital', ld.capital_text,
                 'ice', ld.ice, 'if', ld.tax_id, 'rc', ld.trade_register,
                 'trade_register_city', ld.trade_register_city, 'patente', ld.professional_tax,
                 'cnss', ld.cnss_number, 'address', ld.address, 'city', ld.city,
                 'phone', ld.phone, 'email', ld.email
               ) END,
               'buyer', jsonb_build_object(
                 'name', c.name, 'legal_name', c.legal_name, 'ice', c.ice, 'if', c.tax_id,
                 'rc', CASE WHEN c.trade_register IS NOT NULL THEN concat_ws(' ', c.trade_register, c.trade_register_city) END,
                 'patente', c.professional_tax, 'address', c.address, 'city', c.city, 'phone', c.phone
               ),
               'sellerSnapshot', i.seller_legal,
               'buyerSnapshot', i.buyer_legal
             )
           )
      INTO v_res
      FROM public.invoices i
      JOIN public.customers c ON c.company_id = i.company_id AND c.id = i.customer_id
      JOIN public.companies co ON co.id = i.company_id
      LEFT JOIN public.company_legal_details ld ON ld.company_id = i.company_id
     WHERE i.company_id = p_company
       AND i.customer_id = p_customer_id
       AND i.id = p_invoice_id
       AND i.status = 'posted'
       AND i.kind = 'invoice';
    RETURN v_res;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.collection_queue() OWNER TO app_owner;
ALTER FUNCTION app.collection_prepare(uuid, uuid[]) OWNER TO app_owner;
ALTER FUNCTION app.collection_log(uuid, text, uuid[], uuid) OWNER TO app_owner;
ALTER FUNCTION app.collection_pause(text, uuid, text, date) OWNER TO app_owner;
ALTER FUNCTION app.collection_resume(uuid) OWNER TO app_owner;
ALTER FUNCTION app.customer_late_status(uuid) OWNER TO app_owner;
ALTER FUNCTION app.collection_manual_email_claim(uuid, uuid[]) OWNER TO app_owner;
ALTER FUNCTION app.collection_manual_email_finish(uuid, uuid, uuid[], text, text) OWNER TO app_owner;
ALTER FUNCTION app.collection_due(date) OWNER TO app_owner;
ALTER FUNCTION app.collection_auto_claim(uuid, uuid, date, uuid[], text) OWNER TO app_owner;
ALTER FUNCTION app.collection_auto_finish(uuid, uuid, uuid, text, jsonb, text, text) OWNER TO app_owner;
ALTER FUNCTION app.collection_invoice_pdf_source(uuid, uuid, uuid) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION
  app.collection_queue(),
  app.collection_prepare(uuid, uuid[]),
  app.collection_log(uuid, text, uuid[], uuid),
  app.collection_pause(text, uuid, text, date),
  app.collection_resume(uuid),
  app.customer_late_status(uuid),
  app.collection_manual_email_claim(uuid, uuid[]),
  app.collection_manual_email_finish(uuid, uuid, uuid[], text, text),
  app.collection_due(date),
  app.collection_auto_claim(uuid, uuid, date, uuid[], text),
  app.collection_auto_finish(uuid, uuid, uuid, text, jsonb, text, text),
  app.collection_invoice_pdf_source(uuid, uuid, uuid)
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  app.collection_queue(),
  app.collection_prepare(uuid, uuid[]),
  app.collection_log(uuid, text, uuid[], uuid),
  app.collection_pause(text, uuid, text, date),
  app.collection_resume(uuid),
  app.customer_late_status(uuid),
  app.collection_manual_email_claim(uuid, uuid[]),
  app.collection_manual_email_finish(uuid, uuid, uuid[], text, text)
  TO app_user;

GRANT EXECUTE ON FUNCTION
  app.collection_due(date),
  app.collection_auto_claim(uuid, uuid, date, uuid[], text),
  app.collection_auto_finish(uuid, uuid, uuid, text, jsonb, text, text),
  app.collection_invoice_pdf_source(uuid, uuid, uuid)
  TO app_mailer;
