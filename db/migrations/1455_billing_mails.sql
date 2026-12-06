-- 1455: the billing e-mails, the plan page's real prices, and the owner's RISMA invoices (flows 1 and 9 of the
-- 2026-12-06 review; Ali's payment rules of 2026-12-05).
--
-- 1. app.billing_mail_log: one row per (company, kind, anchor date) = at most ONE e-mail per company per event. The row is
--    taken BEFORE the send (claim), closed after it (finish). A refused send (provider 4xx / 5xx) is retried by a later
--    run, 3 attempts in all; no answer from the provider = 'unknown', never retried (it may have left).
--      kind            anchor        sent when (Casablanca day D, one catch-up day when a run was missed)
--      trial_7d        trial_ends_on D = trial_ends_on - 7 (or -6); a trial made less than 8 days before its end gets none
--      trial_1d        trial_ends_on D = trial_ends_on - 1
--      trial_readonly  trial_ends_on D = trial_ends_on (or +1): the trial just ended, read-only for 30 days
--      renewal_10      paid_until    D = paid_until - 10 (or -9)
--      renewal_3       paid_until    D = paid_until - 3 (or -2)
--      overdue_3       paid_until    D = paid_until + 3 (or +4): payment overdue, still inside the grace
--      grace_end       grace_until   D = grace_until - 1 (or grace_until): last warning before read-only
--    A paid company that has reached read-only gets no e-mail: there is no template for it yet (see the PR).
-- 2. app.billing_mail_due(day): what is due (no log row yet), for the job. Left out: test companies (app.test_companies),
--    companies that are not on the plan state / access the e-mail speaks about (checked again inside the claim), companies without a verified owner
--    e-mail. These are SERVICE e-mails from RISMA to the owner (not the company's own customer mail): they do NOT
--    depend on mail_settings.master_on. Amounts are those of the plan choice (company_subscriptions): HT, VAT 20 % (app._platform_vat_bp) and TTC.
--    app.billing_mail_claim / app.billing_mail_finish: the outbox steps. All three: app_mailer only.
-- 3. The owner's views: app.plan_offers() (the price grid with the TTC prices: the plan page), app.subscription_invoices()
--    (the list of RISMA invoices) and app.subscription_invoice(id) (the data of one invoice for the PDF). Owner only.
--    Nothing here restates an older function: every definition below is new.

-- ---------------------------------------------------------------------------------------------
-- 1. The log
-- ---------------------------------------------------------------------------------------------

CREATE TABLE app.billing_mail_log (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  kind       text NOT NULL CHECK (kind IN ('trial_7d', 'trial_1d', 'trial_readonly', 'renewal_10', 'renewal_3', 'overdue_3', 'grace_end')),
  anchor     date NOT NULL,
  state      text NOT NULL CHECK (state IN ('claimed', 'sent', 'failed', 'unknown')),
  attempts   integer NOT NULL DEFAULT 1 CHECK (attempts BETWEEN 1 AND 3),
  error      text CHECK (error IS NULL OR error ~ '^[a-z0-9_:]{1,40}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (company_id, kind, anchor)
);
ALTER TABLE app.billing_mail_log OWNER TO app_owner;
REVOKE ALL ON TABLE app.billing_mail_log FROM PUBLIC, app_user, app_auth, app_staff, app_mailer;
-- Row security on and forced; only the owner role (the definer functions below) has a policy, like public.demo_requests (0190).
ALTER TABLE app.billing_mail_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.billing_mail_log FORCE ROW LEVEL SECURITY;
CREATE POLICY billing_mail_log_owner ON app.billing_mail_log FOR ALL TO app_owner USING (true) WITH CHECK (true);

-- ---------------------------------------------------------------------------------------------
-- 2. What is due
-- ---------------------------------------------------------------------------------------------

-- Every e-mail that would be due on p_day for p_company (NULL = all companies), log rows not looked at yet.
CREATE FUNCTION app._billing_mail_candidates(p_day date, p_company uuid) RETURNS TABLE (
    company_id uuid, kind text, anchor date, company_name text, owner_name text, owner_email text, lang text,
    plan_label text, trial_ends_on date, paid_until date, grace_until date,
    ht_centimes bigint, vat_centimes bigint, ttc_centimes bigint, payment_ref text,
    rib text, holder text, bank text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH base AS (
      SELECT c.id, c.name, c.plan_state, c.trial_ends_on AS tend, c.paid_until, c.grace_until, c.created_at,
             app._plan_access(c.plan_state, c.trial_ends_on, p_day, c.grace_until) AS access
        FROM public.companies c
       WHERE (p_company IS NULL OR c.id = p_company)
         AND NOT EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = c.id)
    ), ev AS (
      SELECT b.id AS cid, k.kind, k.anchor
        FROM base b
        CROSS JOIN LATERAL (VALUES
          ('trial_7d', b.tend, b.plan_state = 'trial' AND b.access = 'full' AND b.tend - p_day IN (6, 7)
                               AND b.tend - app._casablanca_day(b.created_at) > 7),
          ('trial_1d', b.tend, b.plan_state = 'trial' AND b.access = 'full' AND b.tend - p_day = 1),
          ('trial_readonly', b.tend, b.plan_state = 'trial' AND b.access = 'read_only' AND p_day - b.tend IN (0, 1)),
          ('renewal_10', b.paid_until, b.plan_state = 'active' AND b.access = 'full' AND b.paid_until - p_day IN (9, 10)),
          ('renewal_3', b.paid_until, b.plan_state = 'active' AND b.access = 'full' AND b.paid_until - p_day IN (2, 3)),
          ('overdue_3', b.paid_until, b.plan_state = 'active' AND b.access = 'full' AND p_day - b.paid_until IN (3, 4)),
          ('grace_end', b.grace_until, b.plan_state = 'active' AND b.access = 'full' AND b.paid_until IS NOT NULL
                                       AND p_day - b.paid_until > 4 AND b.grace_until - p_day IN (0, 1))
        ) AS k (kind, anchor, due)
       WHERE k.due AND k.anchor IS NOT NULL
    ), owner AS (
      SELECT DISTINCT ON (m.company_id) m.company_id AS cid, u.display_name AS name, cr.email, coalesce(u.preferred_language, 'fr') AS lang
        FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        JOIN public.users u ON u.id = m.user_id
        JOIN auth.credentials cr ON cr.user_id = m.user_id
       WHERE m.active AND r.active AND r.is_owner AND u.active AND NOT u.is_shop_account
         AND cr.email IS NOT NULL AND cr.email_verified_at IS NOT NULL
       ORDER BY m.company_id, m.user_id
    )
    SELECT b.id, ev.kind, ev.anchor, b.name, o.name, o.email, o.lang,
           t.label_fr, b.tend, b.paid_until, b.grace_until,
           s.amount_ht_centimes, app._vat_centimes(s.amount_ht_centimes, app._platform_vat_bp()),
           s.amount_ht_centimes + app._vat_centimes(s.amount_ht_centimes, app._platform_vat_bp()),
           s.payment_ref, pa.rib, pa.account_holder, pa.bank_name
      FROM ev
      JOIN base b ON b.id = ev.cid
      JOIN owner o ON o.cid = ev.cid
      LEFT JOIN app.company_subscriptions s ON s.company_id = ev.cid
      LEFT JOIN public.plan_tiers t ON t.code = s.plan_tier
      LEFT JOIN app.platform_payment_account pa ON true
     -- the paid e-mails state an amount and a reference: no plan choice recorded, no e-mail
     WHERE ev.kind LIKE 'trial\_%' OR s.company_id IS NOT NULL
  $$;
ALTER FUNCTION app._billing_mail_candidates(date, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._billing_mail_candidates(date, uuid) FROM PUBLIC;

-- The job's list: the candidates with no log row, or a failed one with attempts left.
CREATE FUNCTION app.billing_mail_due(p_day date DEFAULT NULL) RETURNS TABLE (
    company_id uuid, kind text, anchor date, company_name text, owner_name text, owner_email text, lang text,
    plan_label text, trial_ends_on date, paid_until date, grace_until date,
    ht_centimes bigint, vat_centimes bigint, ttc_centimes bigint, payment_ref text,
    rib text, holder text, bank text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT x.*
      FROM app._billing_mail_candidates(coalesce(p_day, app._casablanca_day(now())), NULL) x
     WHERE NOT EXISTS (SELECT 1 FROM app.billing_mail_log l
                        WHERE l.company_id = x.company_id AND l.kind = x.kind AND l.anchor = x.anchor
                          AND NOT (l.state = 'failed' AND l.attempts < 3))
     ORDER BY x.company_id, x.kind
  $$;

-- Takes the row BEFORE the send. True = this run may send it. The company is checked again in this transaction
-- (switch, plan state, test company, e-mail). A row already sent, claimed, unknown, or failed three times: false.
CREATE FUNCTION app.billing_mail_claim(p_company uuid, p_kind text, p_anchor date, p_day date DEFAULT NULL) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_day date := coalesce(p_day, app._casablanca_day(now()));
    v_hit boolean;
  BEGIN
    IF p_company IS NULL OR p_kind IS NULL OR p_anchor IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM 1 FROM public.companies c WHERE c.id = p_company FOR UPDATE;
    SELECT true INTO v_hit FROM app._billing_mail_candidates(v_day, p_company) x WHERE x.kind = p_kind AND x.anchor = p_anchor;
    IF v_hit IS NOT TRUE THEN
      RETURN false;
    END IF;
    INSERT INTO app.billing_mail_log AS l (company_id, kind, anchor, state) VALUES (p_company, p_kind, p_anchor, 'claimed')
    ON CONFLICT (company_id, kind, anchor) DO UPDATE
       SET state = 'claimed', attempts = l.attempts + 1, error = NULL, updated_at = clock_timestamp()
     WHERE l.state = 'failed' AND l.attempts < 3;
    RETURN FOUND;
  END
  $$;

-- Closes a claimed row: sent, failed (a refusal: retried later) or unknown (no answer: never retried).
CREATE FUNCTION app.billing_mail_finish(p_company uuid, p_kind text, p_anchor date, p_state text, p_error text DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_state IS NULL OR p_state NOT IN ('sent', 'failed', 'unknown') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE app.billing_mail_log
       SET state = p_state, error = CASE WHEN p_state = 'sent' THEN NULL ELSE left(p_error, 40) END, updated_at = clock_timestamp()
     WHERE company_id = p_company AND kind = p_kind AND anchor = p_anchor AND state = 'claimed';
  END
  $$;

-- Rows claimed more than a day ago and never closed: the job prints the count so an operator can see them.
CREATE FUNCTION app.billing_mail_stuck() RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT count(*)::integer FROM app.billing_mail_log WHERE state = 'claimed' AND updated_at < now() - interval '1 day'
  $$;
ALTER FUNCTION app.billing_mail_stuck() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.billing_mail_stuck() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_mail_stuck() TO app_mailer;

ALTER FUNCTION app.billing_mail_due(date) OWNER TO app_owner;
ALTER FUNCTION app.billing_mail_claim(uuid, text, date, date) OWNER TO app_owner;
ALTER FUNCTION app.billing_mail_finish(uuid, text, date, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.billing_mail_due(date) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.billing_mail_claim(uuid, text, date, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.billing_mail_finish(uuid, text, date, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_mail_due(date) TO app_mailer;
GRANT EXECUTE ON FUNCTION app.billing_mail_claim(uuid, text, date, date) TO app_mailer;
GRANT EXECUTE ON FUNCTION app.billing_mail_finish(uuid, text, date, text, text) TO app_mailer;

-- ---------------------------------------------------------------------------------------------
-- 3. The owner's views
-- ---------------------------------------------------------------------------------------------

-- The price grid for the plan page: what a company pays per quarter and per year (HT from public.plan_tiers, VAT 20 %,
-- TTC), the monthly list price, and what each plan includes. Any signed-in member (these are the public prices).
CREATE FUNCTION app.plan_offers() RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT jsonb_build_object(
             'vatBp', app._platform_vat_bp(),
             'tiers', coalesce(jsonb_agg(jsonb_build_object(
                'tier', t.code,
                'label', t.label_fr,
                'monthlyHtCentimes', t.price_month_dh::bigint * 100,
                'quarterlyHtCentimes', app._subscription_price_centimes(t.code, 'quarterly'),
                'quarterlyTtcCentimes', app._subscription_price_centimes(t.code, 'quarterly')
                                        + app._vat_centimes(app._subscription_price_centimes(t.code, 'quarterly'), app._platform_vat_bp()),
                'yearlyHtCentimes', app._subscription_price_centimes(t.code, 'yearly'),
                'yearlyTtcCentimes', app._subscription_price_centimes(t.code, 'yearly')
                                     + app._vat_centimes(app._subscription_price_centimes(t.code, 'yearly'), app._platform_vat_bp()),
                'maxLogins', t.max_logins,
                'monthlyAiDocs', t.monthly_ai_docs) ORDER BY t.sort_order), '[]'::jsonb))
      FROM public.plan_tiers t
     WHERE app.current_company_id() IS NOT NULL
  $$;
ALTER FUNCTION app.plan_offers() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.plan_offers() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.plan_offers() TO app_user;

-- The RISMA invoices of the caller's company, newest first (at most 24). Owner only: an empty list for everyone else.
CREATE FUNCTION app.subscription_invoices() RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', p.id, 'invoiceNumber', p.invoice_number, 'invoiceDate', p.invoice_date, 'planLabel', p.plan_label,
             'periodStart', p.period_start, 'periodEnd', p.period_end, 'ttcCentimes', p.ttc_centimes)
           ORDER BY p.received_on DESC, p.recorded_at DESC, p.id), '[]'::jsonb)
      FROM (SELECT * FROM app.subscription_payments y
             WHERE y.company_id = app.current_company_id() AND app.is_owner()
             ORDER BY y.received_on DESC, y.recorded_at DESC, y.id LIMIT 24) p
     WHERE app.is_owner()
  $$;
ALTER FUNCTION app.subscription_invoices() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.subscription_invoices() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.subscription_invoices() TO app_user;

-- The data of one invoice of the caller's company, as stored when the payment was recorded (the same shape as
-- staff.payment_invoice, 1392). Owner only: anyone else gets forbidden_role; null when the payment is not this company's.
CREATE FUNCTION app.subscription_invoice(p_payment uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  DECLARE
    v jsonb;
  BEGIN
    IF app.current_company_id() IS NULL OR NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    SELECT jsonb_build_object(
             'paymentId', p.id, 'invoiceNumber', p.invoice_number, 'invoiceDate', p.invoice_date, 'receivedOn', p.received_on,
             'reference', p.reference, 'planTier', p.plan_tier, 'planLabel', p.plan_label, 'period', p.period,
             'periodStart', p.period_start, 'periodEnd', p.period_end,
             'listHtCentimes', p.list_ht_centimes, 'discountReason', p.discount_reason,
             'htCentimes', p.ht_centimes, 'vatBp', p.vat_bp, 'vatCentimes', p.vat_centimes, 'ttcCentimes', p.ttc_centimes,
             'buyer', p.buyer, 'seller', p.seller)
      INTO v
      FROM app.subscription_payments p
     WHERE p.id = p_payment AND p.company_id = app.current_company_id();
    RETURN v;
  END
  $$;
ALTER FUNCTION app.subscription_invoice(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.subscription_invoice(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.subscription_invoice(uuid) TO app_user;
