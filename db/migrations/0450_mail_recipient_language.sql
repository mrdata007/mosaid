-- F1: language on each recipient row. Customers already have a language (0201).
-- Signed-in users save their own language. Existing accounts fall back to French.
ALTER TABLE public.users
  ADD COLUMN preferred_language text CHECK (preferred_language IN ('fr', 'ar'));

CREATE FUNCTION app.set_my_preferred_language(p_language text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF app.current_company_id() IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_language IS NULL OR p_language NOT IN ('fr', 'ar') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE public.users u
       SET preferred_language = p_language
     WHERE u.id = app.current_user_id() AND NOT u.is_shop_account
       AND u.preferred_language IS DISTINCT FROM p_language;
  END
  $$;

ALTER FUNCTION app.set_my_preferred_language(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_my_preferred_language(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_my_preferred_language(text) TO app_user;

-- The OUT shape changes, so recreate each recipient function with its previous owner and grants.
-- The C1/C2/C3/owner definitions come from 0203 and the member definition from 0406.
-- The separate M1/M2 payload functions are still supplied by 0507.

DROP FUNCTION app.mail_c1_due(uuid, text, date);
CREATE FUNCTION app.mail_c1_due(p_company uuid, p_week text, p_as_of date)
  RETURNS TABLE (customer_id uuid, customer_name text, address text, level integer, invoices jsonb, preferred_language text)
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
             l.invoices, c.preferred_language
        FROM lines l
        JOIN public.customers c ON c.company_id = p_company AND c.id = l.partner_id
       WHERE c.email IS NOT NULL AND c.email_optout_at IS NULL AND c.active
         AND NOT EXISTS (SELECT 1 FROM sent s WHERE s.recipient_id = c.id AND p_as_of - app._casablanca_day(s.sent_at) < 7)
       ORDER BY c.name, c.id;
    PERFORM app._mail_act_end();
  END
  $$;

DROP FUNCTION app.mail_c2_due(uuid, date);
CREATE FUNCTION app.mail_c2_due(p_company uuid, p_as_of date)
  RETURNS TABLE (customer_id uuid, customer_name text, address text, quote_id uuid, step text, quote_number text,
                 quote_date date, valid_until date, total_ttc_centimes bigint, preferred_language text)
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
    SELECT c.id, c.name, c.email, q.id, s.step, app._doc_display_number('quote', q.year, q.number), q.quote_date, q.valid_until, q.ttc_centimes, c.preferred_language
      FROM steps s
      JOIN public.quotes q ON q.company_id = p_company AND q.id = s.id
      JOIN public.customers c ON c.company_id = p_company AND c.id = s.customer_id
     WHERE c.email IS NOT NULL AND c.email_optout_at IS NULL AND c.active
       AND NOT EXISTS (SELECT 1 FROM public.mail_outbox x
                        WHERE x.company_id = p_company AND x.kind = 'c2_quote' AND x.recipient_id = c.id
                          AND x.period_key = q.id::text || ':' || s.step AND x.status = 'sent')
     ORDER BY c.name, q.quote_date, s.step
  $$;

DROP FUNCTION app.mail_c3_due(uuid, text, date);
CREATE FUNCTION app.mail_c3_due(p_company uuid, p_month text, p_as_of date)
  RETURNS TABLE (customer_id uuid, customer_name text, address text, invoices jsonb, payments jsonb, balance_centimes bigint, preferred_language text)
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
      SELECT c.id, c.name, c.email, coalesce(inv.invoices, '[]'::jsonb), coalesce(pay.payments, '[]'::jsonb), coalesce(inv.balance, 0)::bigint, c.preferred_language
        FROM public.customers c
        LEFT JOIN inv ON inv.partner_id = c.id
        LEFT JOIN pay ON pay.customer_id = c.id
       WHERE c.company_id = p_company AND c.email IS NOT NULL AND c.email_optout_at IS NULL AND c.active
         AND (coalesce(inv.balance, 0) > 0 OR coalesce(inv.in_month, false) OR pay.payments IS NOT NULL)
       ORDER BY c.name, c.id;
    PERFORM app._mail_act_end();
  END
  $$;

DROP FUNCTION app.mail_owners(uuid);
CREATE FUNCTION app.mail_owners(p_company uuid) RETURNS TABLE (user_id uuid, name text, address text, preferred_language text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT m.user_id, u.display_name, cr.email, u.preferred_language
      FROM public.memberships m
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
      JOIN public.users u ON u.id = m.user_id
      JOIN auth.credentials cr ON cr.user_id = m.user_id
      JOIN public.mail_member_prefs p ON p.company_id = m.company_id AND p.user_id = m.user_id
     WHERE m.company_id = p_company AND m.active AND r.active AND r.is_owner AND u.active
       AND p.owner_summary AND cr.email IS NOT NULL AND cr.email_verified_at IS NOT NULL
     ORDER BY m.user_id
  $$;

DROP FUNCTION app.mail_members(uuid);
CREATE FUNCTION app.mail_members(p_company uuid) RETURNS TABLE (user_id uuid, name text, address text, last_m1_at timestamptz, preferred_language text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r record;
  BEGIN
    IF NOT coalesce((SELECT c.construction_pack FROM public.companies c WHERE c.id = p_company), false) THEN
      RETURN;
    END IF;
    FOR r IN
      SELECT p.user_id, u.display_name, cr.email, p.last_m1_at, u.preferred_language
        FROM public.mail_member_prefs p
        JOIN public.users u ON u.id = p.user_id
        JOIN auth.credentials cr ON cr.user_id = p.user_id
       WHERE p.company_id = p_company AND p.marches_digest AND cr.email IS NOT NULL AND cr.email_verified_at IS NOT NULL
       ORDER BY p.user_id
    LOOP
      IF app._mail_act_as_member(p_company, r.user_id) AND app.has_permission('tenders.view') THEN
        user_id := r.user_id;
        name := r.display_name;
        address := r.email;
        last_m1_at := r.last_m1_at;
        preferred_language := r.preferred_language;
        RETURN NEXT;
      END IF;
    END LOOP;
    PERFORM app._mail_act_end();
  END
  $$;

ALTER FUNCTION app.mail_c1_due(uuid, text, date) OWNER TO app_owner;
ALTER FUNCTION app.mail_c2_due(uuid, date) OWNER TO app_owner;
ALTER FUNCTION app.mail_c3_due(uuid, text, date) OWNER TO app_owner;
ALTER FUNCTION app.mail_owners(uuid) OWNER TO app_owner;
ALTER FUNCTION app.mail_members(uuid) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION
  app.mail_c1_due(uuid, text, date),
  app.mail_c2_due(uuid, date),
  app.mail_c3_due(uuid, text, date),
  app.mail_owners(uuid),
  app.mail_members(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.mail_c1_due(uuid, text, date),
  app.mail_c2_due(uuid, date),
  app.mail_c3_due(uuid, text, date),
  app.mail_owners(uuid),
  app.mail_members(uuid)
  TO app_mailer;
