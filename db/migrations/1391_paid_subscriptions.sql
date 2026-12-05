-- 1391: paid subscriptions, part 2 (ships AFTER the release; Ali's rules of 2026-12-05).
--
-- 1. A subscription record per company (plan tier, period monthly / quarterly / yearly, amount HT from the price
--    grid, payment reference MOS-<4 hex of the company id>-<YYMM>, status). Kept in schema app: no app role reads or
--    writes it; only the staff.* functions below (role admin) and app.subscription_status (the owner's own view).
-- 2. « Paiement reçu »: amount received (TTC), date, reference. It extends companies.paid_until by the period
--    (the access rule is in 1390), sets the company 'active' and its plan tier to the chosen one, writes one payment
--    row, and issues the RISMA invoice for it (numbered FAC-<year>-<nnnn>, no gap: the counter is in the same
--    transaction; VAT 20 % computed to the centime from the HT amount). The journal (staff._audit) gets the reason.
-- 3. « Prolonger la grâce » (admin): pushes grace_until later.
-- 4. Reads: staff.subscription_get (any staff), staff.payment_invoice (admin: the data of one invoice for the PDF),
--    app.subscription_status (the owner's banner: dates, phase, what to pay and with which reference).
--
-- Period rule: yearly = 12 months covered for 10 months of price (price_year_dh, 0420); quarterly = 3 x the monthly
-- price; monthly = the monthly price. A payment starts the day after the old paid_until when the old period (with its
-- grace) had not ended on the day the money is received, else on the day it is received. paid_until = start + N
-- months - 1 day (the last day paid, inclusive).

-- ---------------------------------------------------------------------------------------------
-- Constants and pure helpers
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._platform_vat_bp() RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$ SELECT 2000 $$;
CREATE FUNCTION app._subscription_grace_days() RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$ SELECT 10 $$;

CREATE FUNCTION app._subscription_months(p_period text) RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE p_period WHEN 'monthly' THEN 1 WHEN 'quarterly' THEN 3 WHEN 'yearly' THEN 12 END
$$;

-- Amount HT in centimes from the price grid (plan_tiers, 0420). NULL for an unknown tier or period.
CREATE FUNCTION app._subscription_price_centimes(p_tier text, p_period text) RETURNS bigint
  LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
    SELECT CASE p_period
             WHEN 'monthly' THEN t.price_month_dh::bigint * 100
             WHEN 'quarterly' THEN t.price_month_dh::bigint * 300
             WHEN 'yearly' THEN t.price_year_dh::bigint * 100
           END
      FROM public.plan_tiers t WHERE t.code = p_tier
  $$;

-- VAT of an HT amount in centimes, rounded half up (HT is positive).
CREATE FUNCTION app._vat_centimes(p_ht bigint, p_bp integer) RETURNS bigint LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT (p_ht * p_bp + 5000) / 10000
$$;

-- The last day of a period that starts on p_start (inclusive).
CREATE FUNCTION app._subscription_period_end(p_start date, p_period text) RETURNS date LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT (p_start + make_interval(months => CASE p_period WHEN 'monthly' THEN 1 WHEN 'quarterly' THEN 3 WHEN 'yearly' THEN 12 END))::date - 1
$$;

-- Where a paid company stands: none (no subscription), pending (a plan is chosen, nothing paid yet), paid,
-- grace (paid_until passed, full access), read_only, blocked (also a company staff suspended). Uses the one access function.
CREATE FUNCTION app._subscription_phase(p_state app.plan_state, p_trial_ends_on date, p_today date, p_paid_until date, p_grace_until date, p_has_choice boolean) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
    SELECT CASE
             WHEN p_state = 'active' AND p_paid_until IS NOT NULL THEN
               CASE WHEN p_today <= p_paid_until THEN 'paid'
                    ELSE CASE app._plan_access(p_state, p_trial_ends_on, p_today, p_grace_until)
                           WHEN 'full' THEN 'grace' WHEN 'read_only' THEN 'read_only' ELSE 'blocked' END
               END
             WHEN p_state = 'locked' THEN 'blocked'
             WHEN p_has_choice THEN 'pending'
             ELSE 'none'
           END
  $$;

ALTER FUNCTION app._platform_vat_bp() OWNER TO app_owner;
ALTER FUNCTION app._subscription_grace_days() OWNER TO app_owner;
ALTER FUNCTION app._subscription_months(text) OWNER TO app_owner;
ALTER FUNCTION app._subscription_price_centimes(text, text) OWNER TO app_owner;
ALTER FUNCTION app._vat_centimes(bigint, integer) OWNER TO app_owner;
ALTER FUNCTION app._subscription_period_end(date, text) OWNER TO app_owner;
ALTER FUNCTION app._subscription_phase(app.plan_state, date, date, date, date, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._platform_vat_bp() FROM PUBLIC;
REVOKE ALL ON FUNCTION app._subscription_grace_days() FROM PUBLIC;
REVOKE ALL ON FUNCTION app._subscription_months(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._subscription_price_centimes(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._vat_centimes(bigint, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._subscription_period_end(date, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._subscription_phase(app.plan_state, date, date, date, date, boolean) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- Tables (schema app, no app role has a privilege on them)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE app.company_subscriptions (
  company_id         uuid PRIMARY KEY REFERENCES public.companies (id),
  plan_tier          text NOT NULL REFERENCES public.plan_tiers (code),
  period             text NOT NULL CHECK (period IN ('monthly', 'quarterly', 'yearly')),
  amount_ht_centimes bigint NOT NULL CHECK (amount_ht_centimes > 0),
  -- the reference the client writes on the transfer; the next period's reference once a payment is recorded
  payment_ref        text NOT NULL UNIQUE CHECK (payment_ref ~ '^MOS-[0-9a-f]{4}-[0-9]{4}$'),
  status             text NOT NULL CHECK (status IN ('pending', 'active')),
  chosen_at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  chosen_by          uuid
);

CREATE TABLE app.subscription_payments (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES public.companies (id),
  recorded_at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  recorded_by        uuid NOT NULL,
  received_on        date NOT NULL,
  reference          text NOT NULL CHECK (reference ~ '^[A-Za-z0-9][A-Za-z0-9 ._/-]{2,39}$'),
  plan_tier          text NOT NULL REFERENCES public.plan_tiers (code),
  plan_label         text NOT NULL,
  period             text NOT NULL CHECK (period IN ('monthly', 'quarterly', 'yearly')),
  period_start       date NOT NULL,
  period_end         date NOT NULL CHECK (period_end >= period_start),
  ht_centimes        bigint NOT NULL CHECK (ht_centimes > 0),
  vat_bp             integer NOT NULL CHECK (vat_bp BETWEEN 0 AND 10000),
  vat_centimes       bigint NOT NULL CHECK (vat_centimes >= 0),
  ttc_centimes       bigint NOT NULL,
  -- the RISMA invoice of this payment (numbered without gap, issued the day the payment is recorded)
  invoice_number     text NOT NULL UNIQUE,
  invoice_date       date NOT NULL,
  -- the client's identity as it was when the invoice was issued (company_legal_details keys the PDF reads)
  buyer              jsonb NOT NULL,
  CHECK (ttc_centimes = ht_centimes + vat_centimes),
  UNIQUE (company_id, reference, received_on)
);
CREATE INDEX subscription_payments_company_idx ON app.subscription_payments (company_id, received_on DESC, recorded_at DESC);

-- One counter per invoice year: the next number is taken in the transaction of the payment (rolled back with it).
CREATE TABLE app.platform_invoice_counters (
  year        integer PRIMARY KEY CHECK (year BETWEEN 2020 AND 2200),
  last_number integer NOT NULL CHECK (last_number > 0)
);

ALTER TABLE app.company_subscriptions OWNER TO app_owner;
ALTER TABLE app.subscription_payments OWNER TO app_owner;
ALTER TABLE app.platform_invoice_counters OWNER TO app_owner;
REVOKE ALL ON TABLE app.company_subscriptions FROM PUBLIC, app_user, app_auth, app_staff;
REVOKE ALL ON TABLE app.subscription_payments FROM PUBLIC, app_user, app_auth, app_staff;
REVOKE ALL ON TABLE app.platform_invoice_counters FROM PUBLIC, app_user, app_auth, app_staff;

-- A payment (and its invoice) is never edited or removed: a mistake is corrected by a new, explained entry.
CREATE FUNCTION app._subscription_payments_frozen() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
  BEGIN
    RAISE EXCEPTION 'subscription_payment_is_final';
  END
  $$;
ALTER FUNCTION app._subscription_payments_frozen() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._subscription_payments_frozen() FROM PUBLIC;
CREATE TRIGGER subscription_payments_frozen BEFORE UPDATE OR DELETE ON app.subscription_payments
  FOR EACH ROW EXECUTE FUNCTION app._subscription_payments_frozen();

-- The payment reference of a company for a month (YYMM). The company keeps the reference it already has for
-- that month; else MOS-<4 hex taken from its id>-<YYMM>, sliding along the id when another company has the same.
CREATE FUNCTION app._subscription_ref(p_company uuid, p_yymm text) RETURNS text
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
  DECLARE
    h text := replace(p_company::text, '-', '');
    cand text;
    i integer;
  BEGIN
    IF p_yymm !~ '^[0-9]{4}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT s.payment_ref INTO cand FROM app.company_subscriptions s WHERE s.company_id = p_company AND right(s.payment_ref, 4) = p_yymm;
    IF FOUND THEN
      RETURN cand;
    END IF;
    FOR i IN 0..28 LOOP
      cand := 'MOS-' || substr(h, i + 1, 4) || '-' || p_yymm;
      IF NOT EXISTS (SELECT 1 FROM app.company_subscriptions s WHERE s.payment_ref = cand AND s.company_id <> p_company) THEN
        RETURN cand;
      END IF;
    END LOOP;
    RAISE EXCEPTION 'invalid_input';
  END
  $$;
ALTER FUNCTION app._subscription_ref(uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._subscription_ref(uuid, text) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- Staff writes (role admin; one transaction; replay-safe; journaled with the written reason)
-- ---------------------------------------------------------------------------------------------

-- Record the plan a company chose: tier + period. Amount HT from the grid, the payment reference for this month.
-- The company's plan tier changes only when the payment is recorded.
CREATE FUNCTION staff.record_plan_choice_once(p_token_hash text, p_event uuid, p_company uuid, p_tier text, p_period text, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'tier', p_tier, 'period', p_period, 'reason', p_reason)::text);
    r jsonb;
    c public.companies;
    s app.company_subscriptions;
    v_had boolean;
    v_ht bigint;
    v_vat bigint;
    v_ref text;
    v_before jsonb;
    today date := app._casablanca_day(now());
  BEGIN
    r := staff._event_begin(p_event, 'record_plan_choice', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_tier IS NULL OR p_period IS NULL OR p_period NOT IN ('monthly', 'quarterly', 'yearly')
       OR NOT EXISTS (SELECT 1 FROM public.plan_tiers t WHERE t.code = p_tier) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF c.plan_state = 'locked' THEN
      RAISE EXCEPTION 'company_locked';
    END IF;
    v_ht := app._subscription_price_centimes(p_tier, p_period);
    v_vat := app._vat_centimes(v_ht, app._platform_vat_bp());
    SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = p_company FOR UPDATE;
    v_had := FOUND;
    IF v_had THEN
      v_before := jsonb_build_object('planTier', s.plan_tier, 'period', s.period, 'amountHtCentimes', s.amount_ht_centimes, 'paymentRef', s.payment_ref);
    END IF;
    v_ref := app._subscription_ref(p_company, to_char(today, 'YYMM'));
    INSERT INTO app.company_subscriptions (company_id, plan_tier, period, amount_ht_centimes, payment_ref, status, chosen_by)
    VALUES (p_company, p_tier, p_period, v_ht, v_ref, 'pending', v)
    ON CONFLICT (company_id) DO UPDATE
       SET plan_tier = excluded.plan_tier, period = excluded.period, amount_ht_centimes = excluded.amount_ht_centimes,
           payment_ref = excluded.payment_ref, chosen_at = clock_timestamp(), chosen_by = excluded.chosen_by;
    r := jsonb_build_object('companyId', p_company, 'planTier', p_tier, 'period', p_period, 'amountHtCentimes', v_ht,
                            'vatCentimes', v_vat, 'amountTtcCentimes', v_ht + v_vat, 'paymentRef', v_ref);
    PERFORM staff._audit('staff', v, 'company.record_plan_choice', p_company, NULL, p_reason, v_before, r, p_event);
    RETURN staff._event_done(p_event, 'record_plan_choice', h, v, r);
  END
  $$;
ALTER FUNCTION staff.record_plan_choice_once(text, uuid, uuid, text, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.record_plan_choice_once(text, uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.record_plan_choice_once(text, uuid, uuid, text, text, text) TO app_staff;

-- « Paiement reçu ». The amount must be the amount TTC of the chosen plan and period (else amount_mismatch: record the
-- right plan choice first). p_reference NULL = the reference given to the client.
CREATE FUNCTION staff.record_payment_once(p_token_hash text, p_event uuid, p_company uuid, p_received_on date, p_amount_ttc_centimes bigint,
                                          p_reference text, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'on', p_received_on, 'amount', p_amount_ttc_centimes, 'ref', p_reference, 'reason', p_reason)::text);
    r jsonb;
    c public.companies;
    s app.company_subscriptions;
    t public.plan_tiers;
    today date := app._casablanca_day(now());
    v_ref text := nullif(btrim(p_reference), '');
    v_ht bigint;
    v_vat bigint;
    v_start date;
    v_end date;
    v_grace date;
    v_year integer := extract(year FROM app._casablanca_day(now()))::integer;
    v_n integer;
    v_number text;
    v_buyer jsonb;
    v_id uuid;
    v_before jsonb;
    v_note text;
  BEGIN
    r := staff._event_begin(p_event, 'record_payment', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_received_on IS NULL OR p_amount_ttc_centimes IS NULL OR p_amount_ttc_centimes <= 0
       OR p_received_on > today OR p_received_on < today - 366
       OR (v_ref IS NOT NULL AND v_ref !~ '^[A-Za-z0-9][A-Za-z0-9 ._/-]{2,39}$') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF c.plan_state = 'locked' THEN
      RAISE EXCEPTION 'company_locked';
    END IF;
    SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = p_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'no_plan_choice';
    END IF;
    SELECT * INTO t FROM public.plan_tiers x WHERE x.code = s.plan_tier;
    v_ht := s.amount_ht_centimes;
    v_vat := app._vat_centimes(v_ht, app._platform_vat_bp());
    IF p_amount_ttc_centimes <> v_ht + v_vat THEN
      RAISE EXCEPTION 'amount_mismatch';
    END IF;
    v_ref := coalesce(v_ref, s.payment_ref);
    IF EXISTS (SELECT 1 FROM app.subscription_payments p WHERE p.company_id = p_company AND p.reference = v_ref AND p.received_on = p_received_on) THEN
      RAISE EXCEPTION 'duplicate_payment';
    END IF;

    -- the new period: right after the old one while it (with its grace) had not ended on the day the money arrived
    IF c.paid_until IS NOT NULL AND c.grace_until >= p_received_on THEN
      v_start := c.paid_until + 1;
    ELSE
      v_start := p_received_on;
    END IF;
    v_end := app._subscription_period_end(v_start, s.period);
    v_grace := v_end + app._subscription_grace_days();

    -- the invoice number: next one of the year, in this transaction (no gap)
    INSERT INTO app.platform_invoice_counters (year, last_number) VALUES (v_year, 1)
    ON CONFLICT (year) DO UPDATE SET last_number = app.platform_invoice_counters.last_number + 1
    RETURNING last_number INTO v_n;
    v_number := 'FAC-' || v_year::text || '-' || lpad(v_n::text, 4, '0');

    SELECT jsonb_strip_nulls(jsonb_build_object(
             'legal_name', nullif(btrim(d.legal_name), ''), 'legal_form', nullif(btrim(d.legal_form), ''),
             'capital_text', nullif(btrim(d.capital_text), ''), 'ice', nullif(btrim(d.ice), ''), 'tax_id', nullif(btrim(d.tax_id), ''),
             'trade_register', nullif(btrim(d.trade_register), ''), 'address', nullif(btrim(d.address), ''), 'city', nullif(btrim(d.city), ''),
             'phone', nullif(btrim(d.phone), ''), 'email', nullif(btrim(d.email), '')))
      INTO v_buyer FROM public.company_legal_details d WHERE d.company_id = p_company;
    v_buyer := coalesce(v_buyer, '{}'::jsonb) || jsonb_build_object('company_name', c.name);

    v_before := jsonb_build_object('planState', c.plan_state::text, 'planTier', c.plan_tier, 'paidUntil', c.paid_until, 'graceUntil', c.grace_until);
    v_note := left('Paiement ' || v_number, 500);
    IF c.plan_state = 'trial' THEN
      PERFORM app.admin_set_plan(p_company, 'active', NULL, v_note);
    END IF;
    IF c.plan_tier <> s.plan_tier THEN
      PERFORM app.admin_set_plan_tier(p_company, s.plan_tier, v_note, v);
    END IF;
    UPDATE public.companies SET paid_until = v_end, grace_until = v_grace WHERE id = p_company;

    INSERT INTO app.subscription_payments (company_id, recorded_by, received_on, reference, plan_tier, plan_label, period, period_start, period_end,
                                           ht_centimes, vat_bp, vat_centimes, ttc_centimes, invoice_number, invoice_date, buyer)
    VALUES (p_company, v, p_received_on, v_ref, s.plan_tier, t.label_fr, s.period, v_start, v_end,
            v_ht, app._platform_vat_bp(), v_vat, v_ht + v_vat, v_number, today, v_buyer)
    RETURNING id INTO v_id;

    UPDATE app.company_subscriptions
       SET status = 'active', payment_ref = app._subscription_ref(p_company, to_char(v_end + 1, 'YYMM'))
     WHERE company_id = p_company;

    r := jsonb_build_object('companyId', p_company, 'paymentId', v_id, 'invoiceNumber', v_number, 'planTier', s.plan_tier, 'period', s.period,
                            'periodStart', v_start, 'paidUntil', v_end, 'graceUntil', v_grace,
                            'htCentimes', v_ht, 'vatCentimes', v_vat, 'ttcCentimes', v_ht + v_vat, 'reference', v_ref,
                            'nextPaymentRef', (SELECT x.payment_ref FROM app.company_subscriptions x WHERE x.company_id = p_company));
    PERFORM staff._audit('staff', v, 'company.record_payment', p_company, v_number, p_reason, v_before,
                         jsonb_build_object('planState', 'active', 'planTier', s.plan_tier, 'paidUntil', v_end, 'graceUntil', v_grace,
                                            'paymentId', v_id, 'invoiceNumber', v_number, 'ttcCentimes', v_ht + v_vat, 'reference', v_ref,
                                            'receivedOn', p_received_on), p_event);
    RETURN staff._event_done(p_event, 'record_payment', h, v, r);
  END
  $$;
ALTER FUNCTION staff.record_payment_once(text, uuid, uuid, date, bigint, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.record_payment_once(text, uuid, uuid, date, bigint, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.record_payment_once(text, uuid, uuid, date, bigint, text, text) TO app_staff;

-- « Prolonger la grâce »: the last day of full access moves p_days later (counted from today when the grace has
-- ended). Only for a paid company; the grace never goes beyond 60 days after paid_until.
CREATE FUNCTION staff.extend_grace_once(p_token_hash text, p_event uuid, p_company uuid, p_days integer, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'days', p_days, 'reason', p_reason)::text);
    r jsonb;
    c public.companies;
    today date := app._casablanca_day(now());
    v_new date;
  BEGIN
    r := staff._event_begin(p_event, 'extend_grace', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_days IS NULL OR p_days < 1 OR p_days > 30 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF c.plan_state <> 'active' OR c.paid_until IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    v_new := greatest(c.grace_until, today) + p_days;
    IF v_new > c.paid_until + 60 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE public.companies SET grace_until = v_new WHERE id = p_company;
    r := jsonb_build_object('companyId', p_company, 'paidUntil', c.paid_until, 'graceUntil', v_new);
    PERFORM staff._audit('staff', v, 'company.extend_grace', p_company, NULL, p_reason,
                         jsonb_build_object('graceUntil', c.grace_until), jsonb_build_object('graceUntil', v_new), p_event);
    RETURN staff._event_done(p_event, 'extend_grace', h, v, r);
  END
  $$;
ALTER FUNCTION staff.extend_grace_once(text, uuid, uuid, integer, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.extend_grace_once(text, uuid, uuid, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.extend_grace_once(text, uuid, uuid, integer, text) TO app_staff;

-- ---------------------------------------------------------------------------------------------
-- Staff reads
-- ---------------------------------------------------------------------------------------------

-- One company's subscription: dates, phase, the plan chosen, the payments (newest first). No client identity.
CREATE FUNCTION staff.subscription_get(p_token_hash text, p_company uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    c public.companies;
    s app.company_subscriptions;
    t public.plan_tiers;
    v_has boolean;
    today date := app._casablanca_day(now());
    v_vat bigint;
  BEGIN
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = p_company;
    v_has := FOUND;
    IF v_has THEN
      SELECT * INTO t FROM public.plan_tiers x WHERE x.code = s.plan_tier;
      v_vat := app._vat_centimes(s.amount_ht_centimes, app._platform_vat_bp());
    END IF;
    RETURN jsonb_build_object(
      'companyId', c.id,
      'planState', c.plan_state::text,
      'access', app._plan_access(c.plan_state, c.trial_ends_on, today, c.grace_until),
      'paidUntil', c.paid_until,
      'graceUntil', c.grace_until,
      'billing', staff._billing(c.plan_state, c.paid_until, today),
      'phase', app._subscription_phase(c.plan_state, c.trial_ends_on, today, c.paid_until, c.grace_until, v_has),
      'subscription', CASE WHEN v_has THEN jsonb_build_object(
          'planTier', s.plan_tier, 'planLabel', t.label_fr, 'period', s.period, 'status', s.status,
          'amountHtCentimes', s.amount_ht_centimes, 'vatBp', app._platform_vat_bp(), 'vatCentimes', v_vat,
          'amountTtcCentimes', s.amount_ht_centimes + v_vat, 'paymentRef', s.payment_ref, 'chosenAt', s.chosen_at) END,
      'payments', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'id', p.id, 'receivedOn', p.received_on, 'reference', p.reference, 'planTier', p.plan_tier, 'planLabel', p.plan_label,
                 'period', p.period, 'periodStart', p.period_start, 'periodEnd', p.period_end,
                 'htCentimes', p.ht_centimes, 'vatCentimes', p.vat_centimes, 'ttcCentimes', p.ttc_centimes,
                 'invoiceNumber', p.invoice_number, 'invoiceDate', p.invoice_date, 'recordedAt', p.recorded_at)
               ORDER BY p.received_on DESC, p.recorded_at DESC, p.id)
          FROM (SELECT * FROM app.subscription_payments y WHERE y.company_id = p_company
                 ORDER BY y.received_on DESC, y.recorded_at DESC, y.id LIMIT 100) p), '[]'::jsonb)
    );
  END
  $$;
ALTER FUNCTION staff.subscription_get(text, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.subscription_get(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.subscription_get(text, uuid) TO app_staff;

-- The data of one RISMA invoice (admin): everything the PDF prints, as stored when the payment was recorded.
CREATE FUNCTION staff.payment_invoice(p_token_hash text, p_company uuid, p_payment uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    p app.subscription_payments;
  BEGIN
    SELECT * INTO p FROM app.subscription_payments x WHERE x.id = p_payment AND x.company_id = p_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN jsonb_build_object(
      'paymentId', p.id, 'invoiceNumber', p.invoice_number, 'invoiceDate', p.invoice_date, 'receivedOn', p.received_on,
      'reference', p.reference, 'planTier', p.plan_tier, 'planLabel', p.plan_label, 'period', p.period,
      'periodStart', p.period_start, 'periodEnd', p.period_end,
      'htCentimes', p.ht_centimes, 'vatBp', p.vat_bp, 'vatCentimes', p.vat_centimes, 'ttcCentimes', p.ttc_centimes,
      'buyer', p.buyer);
  END
  $$;
ALTER FUNCTION staff.payment_invoice(text, uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.payment_invoice(text, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.payment_invoice(text, uuid, uuid) TO app_staff;

-- ---------------------------------------------------------------------------------------------
-- The owner's own view (the banner and the transfer box). Owner only; null for everyone else, and for a company
-- with no plan choice recorded.
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.subscription_status() RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT jsonb_build_object(
             'phase', app._subscription_phase(c.plan_state, c.trial_ends_on, app._casablanca_day(now()), c.paid_until, c.grace_until, true),
             'paidUntil', c.paid_until,
             'graceUntil', c.grace_until,
             'daysToPaidUntil', CASE WHEN c.plan_state = 'active' AND c.paid_until IS NOT NULL THEN c.paid_until - app._casablanca_day(now()) END,
             'planTier', s.plan_tier,
             'period', s.period,
             'paymentRef', s.payment_ref,
             'amountHtCentimes', s.amount_ht_centimes,
             'amountTtcCentimes', s.amount_ht_centimes + app._vat_centimes(s.amount_ht_centimes, app._platform_vat_bp()))
      FROM public.companies c
      JOIN app.company_subscriptions s ON s.company_id = c.id
     WHERE c.id = app.current_company_id() AND app.is_owner()
  $$;
ALTER FUNCTION app.subscription_status() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.subscription_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.subscription_status() TO app_user;
