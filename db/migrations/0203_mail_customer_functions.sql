-- 0203: automatic e-mails, part 3 (design docs/superpowers/specs/2026-11-20-email-notifications-design.md
-- §2 and §5): what the send-notifications job reads for customers and owners, the once-only claim of an
-- outbox row, and the unsubscribe step. REVIEW STOP: money read outside a session, personal data, consent.
--
-- Every function is SECURITY DEFINER (owner app_owner), takes the company EXPLICITLY and filters on it.
-- EXECUTE: app_mailer only (the job), except auth.mail_unsubscribe (app_auth: the public unsubscribe page;
-- in the auth schema like auth.submit_demo_request, because app_auth has no use of the app schema).
--
-- Money is never computed again here. The open amounts come from app.document_open (0074), run AS THE
-- COMPANY'S OWNER: app._mail_act_as_owner sets app.user_id / app.company_id for the transaction (exactly
-- what a session does) and app._mail_act_end clears them. So a reminder shows the same figures as the
-- Comptabilité screens.
--
-- 1. app.mail_companies(): companies whose master switch is on: legal name (else the company's name),
--    reply-to (the legal details' e-mail), daily cap, the six switches.
-- 2. app.mail_day(at): the Casablanca day (app._casablanca_day) as iso text, ISO weekday, day of month.
-- 3. app.mail_c1_due(company, week, as_of): one row per customer with an e-mail, not opted out, and at
--    least one invoice open and overdue; invoices = [{number, due, openCentimes, overdueDays}] oldest due
--    first; level = 1 + C1 e-mails sent to that customer since its oldest overdue invoice fell due (4 =
--    max reached: the job records skipped_max); no row when the last C1 was sent fewer than 7 days ago.
-- 4. app.mail_c2_due(company, as_of): sent quotes (not accepted / refused / expired) of customers with an
--    e-mail, not opted out: step d7 from 7 days after the quote date; step exp from 3 days before
--    valid_until to valid_until; none when that (quote, step) was already sent.
-- 5. app.mail_c3_due(company, 'YYYY-MM', as_of): customers with something owed or an invoice / payment in
--    the month: invoices (open or dated in the month), payments received in the month (not bounced or
--    cancelled), balance = open - credit.
-- 6. app.mail_i1_data(company, as_of): the owner summary's figures (top 10 overdue customers, customers
--    owing with no e-mail, opted out and owing, sent yesterday by kind, failed / unknown / queued).
--    app.mail_owners(company): owners with a VERIFIED e-mail (auth.credentials) and the summary on.
-- 7. app.mail_claim(company, kind, recipient_kind, recipient, period_key, status): re-checks at the last
--    moment (master switch on; a member's own switch; a reminder's customer still owes), then takes the outbox row
--    (status sending | queued | preview | skipped_max). A new row is made; an existing row is taken back
--    only when queued, preview, or failed with fewer than 3 attempts (a preview only over a preview: a
--    dry run never hides a real failure). Anything else -> NULL. A customer with no e-mail or opted out
--    NOW -> a skipped_optout row and NULL. app.mail_finish(id, sent | failed | unknown, error) closes a
--    sending row. app.mail_sent_today(company, day): e-mails that left (or may have) that day: the cap.
-- 8. auth.mail_unsubscribe(kind, company, id): customer -> email_optout_at (once); member -> both digests
--    off. An id of another company or unknown: nothing changes, no error (the page says the same).
--
-- Error codes: invalid_input, not_found (no active owner).

-- ---------------------------------------------------------------------------------------------
-- 0. Acting as the company's owner (reads only)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._mail_act_as_owner(p_company uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_owner uuid;
  BEGIN
    SELECT m.user_id INTO v_owner
      FROM public.memberships m
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
      JOIN public.users u ON u.id = m.user_id
     WHERE m.company_id = p_company AND m.active AND r.active AND r.is_owner AND u.active AND NOT u.is_shop_account
     ORDER BY m.created_at, m.user_id
     LIMIT 1;
    IF v_owner IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM set_config('app.user_id', v_owner::text, true);
    PERFORM set_config('app.company_id', p_company::text, true);
    PERFORM set_config('app.device_id', '', true);
    RETURN v_owner;
  END
  $$;

CREATE FUNCTION app._mail_act_end() RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM set_config('app.user_id', '', true);
    PERFORM set_config('app.company_id', '', true);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 1. Companies and the day
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.mail_companies()
  RETURNS TABLE (company_id uuid, legal_name text, reply_to text, daily_cap integer,
                 c1_on boolean, c2_on boolean, c3_on boolean, i1_on boolean, m1_on boolean, m2_on boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT s.company_id, coalesce(nullif(btrim(d.legal_name), ''), c.name), nullif(btrim(d.email), ''), s.daily_cap,
           s.c1_on, s.c2_on, s.c3_on, s.i1_on, s.m1_on, s.m2_on
      FROM public.mail_settings s
      JOIN public.companies c ON c.id = s.company_id
      LEFT JOIN public.company_legal_details d ON d.company_id = s.company_id
     WHERE s.master_on
     ORDER BY s.company_id
  $$;

CREATE FUNCTION app.mail_day(p_at timestamptz DEFAULT now()) RETURNS TABLE (iso text, weekday integer, dom integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT to_char(d, 'YYYY-MM-DD'), extract(isodow FROM d)::int, extract(day FROM d)::int
      FROM (SELECT app._casablanca_day(p_at) AS d) x
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. C1 payment reminders
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.mail_c1_due(p_company uuid, p_week text, p_as_of date)
  RETURNS TABLE (customer_id uuid, customer_name text, address text, level integer, invoices jsonb)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  BEGIN
    IF p_as_of IS NULL OR p_week IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM app._mail_act_as_owner(p_company);
    RETURN QUERY
      WITH o AS MATERIALIZED (
        SELECT d.document_id, d.partner_id, d.due_date, d.open_centimes, d.overdue_days
          FROM app.document_open('in', NULL, p_as_of) d
         WHERE d.open_centimes > 0 AND d.overdue_days > 0
      ),
      lines AS (
        SELECT o.partner_id,
               min(o.due_date) AS oldest_due,
               jsonb_agg(jsonb_build_object('number', coalesce(i.display_number, 'Solde antérieur'), 'due', to_char(o.due_date, 'YYYY-MM-DD'),
                                            'openCentimes', o.open_centimes::text, 'overdueDays', o.overdue_days)
                         ORDER BY o.due_date, coalesce(i.display_number, ''), o.document_id) AS invoices
          FROM o
          JOIN public.invoices i ON i.company_id = p_company AND i.id = o.document_id
         GROUP BY o.partner_id
      ),
      sent AS (
        SELECT x.recipient_id, x.sent_at
          FROM public.mail_outbox x
         WHERE x.company_id = p_company AND x.kind = 'c1_reminder' AND x.status = 'sent'
      )
      SELECT c.id, c.name, c.email,
             (1 + (SELECT count(*) FROM sent s WHERE s.recipient_id = c.id AND app._casablanca_day(s.sent_at) >= l.oldest_due))::int,
             l.invoices
        FROM lines l
        JOIN public.customers c ON c.company_id = p_company AND c.id = l.partner_id
       WHERE c.email IS NOT NULL AND c.email_optout_at IS NULL AND c.active
         AND NOT EXISTS (SELECT 1 FROM sent s WHERE s.recipient_id = c.id AND p_as_of - app._casablanca_day(s.sent_at) < 7)
       ORDER BY c.name, c.id;
    PERFORM app._mail_act_end();
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. C2 quote follow-ups (no money computation: the quote's own TTC)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.mail_c2_due(p_company uuid, p_as_of date)
  RETURNS TABLE (customer_id uuid, customer_name text, address text, quote_id uuid, step text, quote_number text,
                 quote_date date, valid_until date, total_ttc_centimes bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH steps AS (
      SELECT q.id, q.customer_id, 'd7'::text AS step FROM public.quotes q
       WHERE q.company_id = p_company AND q.status = 'sent' AND p_as_of >= q.quote_date + 7
      UNION ALL
      SELECT q.id, q.customer_id, 'exp' FROM public.quotes q
       WHERE q.company_id = p_company AND q.status = 'sent' AND q.valid_until IS NOT NULL
         AND p_as_of BETWEEN q.valid_until - 3 AND q.valid_until
    )
    SELECT c.id, c.name, c.email, q.id, s.step, app._doc_display_number('quote', q.year, q.number), q.quote_date, q.valid_until, q.ttc_centimes
      FROM steps s
      JOIN public.quotes q ON q.company_id = p_company AND q.id = s.id
      JOIN public.customers c ON c.company_id = p_company AND c.id = s.customer_id
     WHERE c.email IS NOT NULL AND c.email_optout_at IS NULL AND c.active
       AND NOT EXISTS (SELECT 1 FROM public.mail_outbox x
                        WHERE x.company_id = p_company AND x.kind = 'c2_quote' AND x.recipient_id = c.id
                          AND x.period_key = q.id::text || ':' || s.step AND x.status = 'sent')
     ORDER BY c.name, q.quote_date, s.step
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. C3 monthly statements
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.mail_c3_due(p_company uuid, p_month text, p_as_of date)
  RETURNS TABLE (customer_id uuid, customer_name text, address text, invoices jsonb, payments jsonb, balance_centimes bigint)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_from date;
  BEGIN
    IF p_month IS NULL OR p_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' OR p_as_of IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    v_from := to_date(p_month || '-01', 'YYYY-MM-DD');
    PERFORM app._mail_act_as_owner(p_company);
    RETURN QUERY
      WITH o AS MATERIALIZED (
        SELECT d.document_id, d.partner_id, d.due_date, d.total_centimes, d.open_centimes, d.credit_centimes
          FROM app.document_open('in', NULL, p_as_of) d
      ),
      inv AS (
        SELECT o.partner_id,
               jsonb_agg(jsonb_build_object('number', coalesce(i.display_number, 'Solde antérieur'),
                                            'date', to_char(coalesce(i.invoice_date, o.due_date), 'YYYY-MM-DD'),
                                            'due', to_char(o.due_date, 'YYYY-MM-DD'),
                                            'totalCentimes', o.total_centimes::text, 'openCentimes', o.open_centimes::text)
                         ORDER BY coalesce(i.invoice_date, o.due_date), o.document_id)
                 FILTER (WHERE o.open_centimes > 0 OR (i.invoice_date >= v_from AND i.invoice_date < v_from + interval '1 month')) AS invoices,
               sum(o.open_centimes - o.credit_centimes)::bigint AS balance,
               bool_or(i.invoice_date >= v_from AND i.invoice_date < v_from + interval '1 month') AS in_month
          FROM o
          JOIN public.invoices i ON i.company_id = p_company AND i.id = o.document_id
         GROUP BY o.partner_id
      ),
      pay AS (
        SELECT p.customer_id,
               jsonb_agg(jsonb_build_object('date', to_char(p.paid_on, 'YYYY-MM-DD'), 'amountCentimes', p.amount_centimes::text)
                         ORDER BY p.paid_on, p.id) AS payments
          FROM public.payments p
         WHERE p.company_id = p_company AND p.direction = 'in' AND p.status NOT IN ('bounced', 'cancelled')
           AND p.paid_on >= v_from AND p.paid_on < v_from + interval '1 month' AND p.paid_on <= p_as_of
         GROUP BY p.customer_id
      )
      SELECT c.id, c.name, c.email, coalesce(inv.invoices, '[]'::jsonb), coalesce(pay.payments, '[]'::jsonb), coalesce(inv.balance, 0)::bigint
        FROM public.customers c
        LEFT JOIN inv ON inv.partner_id = c.id
        LEFT JOIN pay ON pay.customer_id = c.id
       WHERE c.company_id = p_company AND c.email IS NOT NULL AND c.email_optout_at IS NULL AND c.active
         AND (coalesce(inv.balance, 0) > 0 OR coalesce(inv.in_month, false) OR pay.payments IS NOT NULL)
       ORDER BY c.name, c.id;
    PERFORM app._mail_act_end();
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. I1 owner summary
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.mail_i1_data(p_company uuid, p_as_of date) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v jsonb;
  BEGIN
    IF p_as_of IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM app._mail_act_as_owner(p_company);
    WITH o AS MATERIALIZED (
      SELECT d.partner_id, sum(d.open_centimes)::bigint AS open, max(d.overdue_days) AS days
        FROM app.document_open('in', NULL, p_as_of) d
       WHERE d.open_centimes > 0 AND d.overdue_days > 0
       GROUP BY d.partner_id
    ),
    oc AS (
      SELECT o.*, c.name, c.email, c.email_optout_at FROM o JOIN public.customers c ON c.company_id = p_company AND c.id = o.partner_id
    ),
    x AS (
      SELECT * FROM public.mail_outbox WHERE company_id = p_company
    )
    SELECT jsonb_build_object(
      'overdue', coalesce((SELECT jsonb_agg(jsonb_build_object('customer', t.name, 'openCentimes', t.open::text, 'maxDays', t.days) ORDER BY t.open DESC, t.name)
                             FROM (SELECT * FROM oc ORDER BY open DESC, name LIMIT 10) t), '[]'::jsonb),
      'noEmailOwing', (SELECT count(*) FROM oc WHERE email IS NULL),
      'optedOutOwing', jsonb_build_object('count', (SELECT count(*) FROM oc WHERE email_optout_at IS NOT NULL),
                                          'openCentimes', (SELECT coalesce(sum(open), 0) FROM oc WHERE email_optout_at IS NOT NULL)::text),
      'maxReached', (SELECT count(DISTINCT recipient_id) FROM x WHERE kind = 'c1_reminder' AND status = 'skipped_max' AND updated_at > now() - interval '7 days'),
      'sentYesterday', coalesce((SELECT jsonb_object_agg(kind, n) FROM (SELECT kind, count(*) AS n FROM x
                                  WHERE status = 'sent' AND app._casablanca_day(sent_at) = p_as_of - 1 GROUP BY kind) s), '{}'::jsonb),
      'failed', (SELECT count(*) FROM x WHERE status = 'failed' AND updated_at > now() - interval '7 days'),
      'unknown', (SELECT count(*) FROM x WHERE status = 'unknown' AND updated_at > now() - interval '30 days'),
      'queued', (SELECT count(*) FROM x WHERE status = 'queued'))
      INTO v;
    PERFORM app._mail_act_end();
    RETURN v;
  END
  $$;

CREATE FUNCTION app.mail_owners(p_company uuid) RETURNS TABLE (user_id uuid, name text, address text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT m.user_id, u.display_name, cr.email
      FROM public.memberships m
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
      JOIN public.users u ON u.id = m.user_id
      JOIN auth.credentials cr ON cr.user_id = m.user_id
      JOIN public.mail_member_prefs p ON p.company_id = m.company_id AND p.user_id = m.user_id
     WHERE m.company_id = p_company AND m.active AND r.active AND r.is_owner AND u.active
       AND p.owner_summary AND cr.email IS NOT NULL AND cr.email_verified_at IS NOT NULL
     ORDER BY m.user_id
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. The outbox: claim, finish, today's count
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.mail_claim(p_company uuid, p_kind text, p_recipient_kind text, p_recipient uuid, p_period_key text, p_status text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_id uuid;
    v_owes boolean;
  BEGIN
    IF p_status NOT IN ('sending', 'queued', 'preview', 'skipped_max') OR p_recipient_kind NOT IN ('customer', 'member')
       OR p_company IS NULL OR p_recipient IS NULL OR p_period_key IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- The company switched off since the run began: nothing (QA 4).
    IF NOT EXISTS (SELECT 1 FROM public.mail_settings s WHERE s.company_id = p_company AND s.master_on) THEN
      RETURN NULL;
    END IF;
    IF p_recipient_kind = 'customer' AND NOT EXISTS (
         SELECT 1 FROM public.customers c
          WHERE c.company_id = p_company AND c.id = p_recipient AND c.email IS NOT NULL AND c.email_optout_at IS NULL AND c.active) THEN
      INSERT INTO public.mail_outbox (company_id, kind, recipient_kind, recipient_id, period_key, status)
      VALUES (p_company, p_kind, p_recipient_kind, p_recipient, p_period_key, 'skipped_optout')
      ON CONFLICT (company_id, kind, recipient_id, period_key) DO UPDATE
        SET status = 'skipped_optout', updated_at = now()
        WHERE public.mail_outbox.status IN ('queued', 'preview', 'failed');
      RETURN NULL;
    END IF;
    -- A member: still active, a verified e-mail, and THEIR switch for this e-mail still on (QA 4).
    IF p_recipient_kind = 'member' AND NOT EXISTS (
         SELECT 1 FROM public.memberships m
           JOIN auth.credentials cr ON cr.user_id = m.user_id
           JOIN public.mail_member_prefs pr ON pr.company_id = m.company_id AND pr.user_id = m.user_id
          WHERE m.company_id = p_company AND m.user_id = p_recipient AND m.active
            AND cr.email IS NOT NULL AND cr.email_verified_at IS NOT NULL
            AND CASE WHEN p_kind = 'i1_owner' THEN pr.owner_summary ELSE pr.marches_digest END) THEN
      RETURN NULL;
    END IF;
    -- A payment reminder: the customer must still owe an overdue amount NOW (QA 2). Read with
    -- app.document_open as the owner, on the customer's own posted documents only; no row is written.
    IF p_kind = 'c1_reminder' AND p_recipient_kind = 'customer' AND p_status <> 'skipped_max' THEN
      PERFORM app._mail_act_as_owner(p_company);
      SELECT EXISTS (
        SELECT 1 FROM app.document_open('in',
                        ARRAY(SELECT i.id FROM public.invoices i WHERE i.company_id = p_company AND i.customer_id = p_recipient),
                        app._casablanca_day(now())) d
         WHERE d.open_centimes > 0 AND d.overdue_days > 0)
        INTO v_owes;
      PERFORM app._mail_act_end();
      IF NOT v_owes THEN
        RETURN NULL;
      END IF;
    END IF;
    INSERT INTO public.mail_outbox AS x (company_id, kind, recipient_kind, recipient_id, period_key, status, attempts)
    VALUES (p_company, p_kind, p_recipient_kind, p_recipient, p_period_key, p_status, CASE WHEN p_status = 'sending' THEN 1 ELSE 0 END)
    ON CONFLICT (company_id, kind, recipient_id, period_key) DO UPDATE
      SET status = p_status,
          attempts = x.attempts + CASE WHEN p_status = 'sending' THEN 1 ELSE 0 END,
          error_code = CASE WHEN p_status = 'sending' THEN NULL ELSE x.error_code END,
          updated_at = now()
      WHERE (p_status = 'preview' AND x.status = 'preview')
         OR (p_status <> 'preview' AND (x.status IN ('queued', 'preview') OR (x.status = 'failed' AND x.attempts < 3)))
    RETURNING x.id INTO v_id;
    RETURN v_id;
  END
  $$;

CREATE FUNCTION app.mail_finish(p_id uuid, p_status text, p_error text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_status NOT IN ('sent', 'failed', 'unknown') OR (p_error IS NOT NULL AND length(p_error) > 80) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE public.mail_outbox
       SET status = p_status, error_code = p_error, updated_at = now(),
           sent_at = CASE WHEN p_status = 'sent' THEN now() ELSE sent_at END
     WHERE id = p_id AND status = 'sending';
  END
  $$;

CREATE FUNCTION app.mail_sent_today(p_company uuid, p_day date) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT count(*)::int FROM public.mail_outbox
     WHERE company_id = p_company AND status IN ('sending', 'sent', 'unknown')
       AND app._casablanca_day(coalesce(sent_at, updated_at)) = p_day
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Unsubscribe (the public page, as app_auth)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION auth.mail_unsubscribe(p_kind text, p_company uuid, p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_kind = 'customer' THEN
      UPDATE public.customers SET email_optout_at = now()
       WHERE company_id = p_company AND id = p_id AND email_optout_at IS NULL;
    ELSIF p_kind = 'member' THEN
      UPDATE public.mail_member_prefs SET marches_digest = false, owner_summary = false
       WHERE company_id = p_company AND user_id = p_id AND (marches_digest OR owner_summary);
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._mail_act_as_owner(uuid) OWNER TO app_owner;
ALTER FUNCTION app._mail_act_end() OWNER TO app_owner;
ALTER FUNCTION app.mail_companies() OWNER TO app_owner;
ALTER FUNCTION app.mail_day(timestamptz) OWNER TO app_owner;
ALTER FUNCTION app.mail_c1_due(uuid, text, date) OWNER TO app_owner;
ALTER FUNCTION app.mail_c2_due(uuid, date) OWNER TO app_owner;
ALTER FUNCTION app.mail_c3_due(uuid, text, date) OWNER TO app_owner;
ALTER FUNCTION app.mail_i1_data(uuid, date) OWNER TO app_owner;
ALTER FUNCTION app.mail_owners(uuid) OWNER TO app_owner;
ALTER FUNCTION app.mail_claim(uuid, text, text, uuid, text, text) OWNER TO app_owner;
ALTER FUNCTION app.mail_finish(uuid, text, text) OWNER TO app_owner;
ALTER FUNCTION app.mail_sent_today(uuid, date) OWNER TO app_owner;
ALTER FUNCTION auth.mail_unsubscribe(text, uuid, uuid) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._mail_act_as_owner(uuid), app._mail_act_end(), app.mail_companies(), app.mail_day(timestamptz),
  app.mail_c1_due(uuid, text, date), app.mail_c2_due(uuid, date), app.mail_c3_due(uuid, text, date), app.mail_i1_data(uuid, date),
  app.mail_owners(uuid), app.mail_claim(uuid, text, text, uuid, text, text), app.mail_finish(uuid, text, text),
  app.mail_sent_today(uuid, date), auth.mail_unsubscribe(text, uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.mail_companies(), app.mail_day(timestamptz), app.mail_c1_due(uuid, text, date), app.mail_c2_due(uuid, date),
  app.mail_c3_due(uuid, text, date), app.mail_i1_data(uuid, date), app.mail_owners(uuid), app.mail_claim(uuid, text, text, uuid, text, text),
  app.mail_finish(uuid, text, text), app.mail_sent_today(uuid, date) TO app_mailer;
GRANT EXECUTE ON FUNCTION auth.mail_unsubscribe(text, uuid, uuid) TO app_auth;
