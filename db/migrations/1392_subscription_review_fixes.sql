-- 1392: paid subscriptions, review fixes (Fable's review of PR #380 and the lead's / Ali's decisions of 2026-12-05).
--   A. Moving a trial to 'active' by hand is admin only (it means "free for ever": 0207 only asked admin to leave 'active').
--   B. Discount: list price kept beside the price charged, with its reason (printed on the invoice); the seller identity
--      is frozen on each payment (F3); no TRUNCATE of the payments; references never shared between companies.
--   C. Plan choice: quarterly or yearly only; an agreed price below the grid needs a reason.
--   D. « Paiement reçu »: F1 no double entry, F2 bounded received date and no already-ended period, F3 no payment while the
--      seller identity (name, ICE, IF, RC) is incomplete, the trial's free days are kept (period starts at the trial end),
--      no payment on a test company.
--   E. « Corriger la date payé jusqu'au » (admin, reason, journaled). No credit note exists yet.
--   F. Reads restated: list price / discount, price grid, buyer ICE flag, seller of an invoice.

-- ---------------------------------------------------------------------------------------------
-- A. Restated from 0207 (set_plan_once): + trial -> active needs admin
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION staff.set_plan_once(p_token_hash text, p_event uuid, p_company uuid, p_state text, p_trial_days integer, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'state', p_state, 'trialDays', p_trial_days, 'reason', p_reason)::text);
    r jsonb;
    c public.companies;
    v_end date;
  BEGIN
    r := staff._event_begin(p_event, 'set_plan', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_state IS NULL OR p_state NOT IN ('trial', 'active', 'locked') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_state = 'locked' OR c.plan_state = 'locked' OR (c.plan_state = 'active' AND p_state <> 'active')
       OR (c.plan_state = 'trial' AND p_state = 'active') THEN
      PERFORM staff._require(p_token_hash, 'admin');
    END IF;
    -- the note is cut to its 500-character column; a reason that long is refused by staff._audit anyway
    v_end := app.admin_set_plan(p_company, p_state, p_trial_days, left(coalesce(staff._clean_reason(p_reason), ''), 500));
    PERFORM staff._audit('staff', v, 'company.set_plan', p_company, NULL, p_reason,
                         jsonb_build_object('planState', c.plan_state::text, 'trialEndsOn', c.trial_ends_on),
                         jsonb_build_object('planState', p_state, 'trialEndsOn', v_end), p_event);
    r := jsonb_build_object('companyId', p_company, 'planState', p_state, 'trialEndsOn', v_end);
    RETURN staff._event_done(p_event, 'set_plan', h, v, r);
  END
  $$;


-- ---------------------------------------------------------------------------------------------
-- B. Columns: discount (list price kept beside the price charged), the seller frozen on the payment
-- ---------------------------------------------------------------------------------------------

ALTER TABLE app.company_subscriptions ADD COLUMN list_ht_centimes bigint;
ALTER TABLE app.company_subscriptions ADD COLUMN discount_reason text;
UPDATE app.company_subscriptions SET list_ht_centimes = amount_ht_centimes;
ALTER TABLE app.company_subscriptions ALTER COLUMN list_ht_centimes SET NOT NULL;
ALTER TABLE app.company_subscriptions ADD CONSTRAINT company_subscriptions_discount CHECK (
  amount_ht_centimes <= list_ht_centimes
  AND ((discount_reason IS NULL) = (amount_ht_centimes = list_ht_centimes))
  AND (discount_reason IS NULL OR length(btrim(discount_reason)) BETWEEN 3 AND 120));

ALTER TABLE app.subscription_payments ADD COLUMN list_ht_centimes bigint;
ALTER TABLE app.subscription_payments ADD COLUMN discount_reason text;
ALTER TABLE app.subscription_payments ADD COLUMN seller jsonb;
ALTER TABLE app.subscription_payments DISABLE TRIGGER subscription_payments_frozen;
UPDATE app.subscription_payments SET list_ht_centimes = ht_centimes, seller = '{}'::jsonb;
ALTER TABLE app.subscription_payments ENABLE TRIGGER subscription_payments_frozen;
ALTER TABLE app.subscription_payments ALTER COLUMN list_ht_centimes SET NOT NULL;
ALTER TABLE app.subscription_payments ALTER COLUMN seller SET NOT NULL;
ALTER TABLE app.subscription_payments ADD CONSTRAINT subscription_payments_discount CHECK (
  ht_centimes <= list_ht_centimes
  AND ((discount_reason IS NULL) = (ht_centimes = list_ht_centimes))
  AND (discount_reason IS NULL OR length(btrim(discount_reason)) BETWEEN 3 AND 120));
ALTER TABLE app.subscription_payments ADD CONSTRAINT subscription_payments_seller_object CHECK (jsonb_typeof(seller) = 'object');

-- no TRUNCATE either
CREATE TRIGGER subscription_payments_no_truncate BEFORE TRUNCATE ON app.subscription_payments
  FOR EACH STATEMENT EXECUTE FUNCTION app._subscription_payments_frozen();

-- A reference already used by one company (current or on a payment) is never handed to another.
CREATE OR REPLACE FUNCTION app._subscription_ref(p_company uuid, p_yymm text) RETURNS text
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
      IF NOT EXISTS (SELECT 1 FROM app.company_subscriptions s WHERE s.payment_ref = cand AND s.company_id <> p_company)
         AND NOT EXISTS (SELECT 1 FROM app.subscription_payments p WHERE p.reference = cand AND p.company_id <> p_company) THEN
        RETURN cand;
      END IF;
    END LOOP;
    RAISE EXCEPTION 'invalid_input';
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- C. Plan choice: quarterly or yearly only (the approved rule); an agreed price below the grid needs a reason
-- ---------------------------------------------------------------------------------------------

DROP FUNCTION staff.record_plan_choice_once(text, uuid, uuid, text, text, text);
CREATE FUNCTION staff.record_plan_choice_once(p_token_hash text, p_event uuid, p_company uuid, p_tier text, p_period text,
                                              p_amount_ht_centimes bigint, p_discount_reason text, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'tier', p_tier, 'period', p_period, 'ht', p_amount_ht_centimes,
                                               'discount', p_discount_reason, 'reason', p_reason)::text);
    r jsonb;
    c public.companies;
    s app.company_subscriptions;
    v_had boolean;
    v_list bigint;
    v_ht bigint;
    v_vat bigint;
    v_ref text;
    v_why text := nullif(btrim(p_discount_reason), '');
    v_before jsonb;
    today date := app._casablanca_day(now());
  BEGIN
    r := staff._event_begin(p_event, 'record_plan_choice', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_tier IS NULL OR p_period IS NULL OR p_period NOT IN ('quarterly', 'yearly')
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
    v_list := app._subscription_price_centimes(p_tier, p_period);
    v_ht := coalesce(p_amount_ht_centimes, v_list);
    IF v_ht <= 0 OR v_ht > v_list THEN
      RAISE EXCEPTION 'invalid_input'; -- a discount only: never above the grid
    END IF;
    IF v_ht < v_list THEN
      IF v_why IS NULL OR length(v_why) NOT BETWEEN 3 AND 120 OR v_why ~ '[[:cntrl:]]' THEN
        RAISE EXCEPTION 'invalid_input'; -- the reason of a discount is printed on the invoice
      END IF;
    ELSE
      v_why := NULL;
    END IF;
    v_vat := app._vat_centimes(v_ht, app._platform_vat_bp());
    SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = p_company FOR UPDATE;
    v_had := FOUND;
    IF v_had THEN
      v_before := jsonb_build_object('planTier', s.plan_tier, 'period', s.period, 'amountHtCentimes', s.amount_ht_centimes,
                                     'listHtCentimes', s.list_ht_centimes, 'discountReason', s.discount_reason, 'paymentRef', s.payment_ref);
    END IF;
    -- the reference is for the month the NEXT payment will cover: a company already paid ahead gets the month after
    v_ref := app._subscription_ref(p_company, to_char(CASE WHEN c.paid_until IS NOT NULL AND c.paid_until >= today THEN c.paid_until + 1 ELSE today END, 'YYMM'));
    INSERT INTO app.company_subscriptions (company_id, plan_tier, period, amount_ht_centimes, list_ht_centimes, discount_reason, payment_ref, status, chosen_by)
    VALUES (p_company, p_tier, p_period, v_ht, v_list, v_why, v_ref, 'pending', v)
    ON CONFLICT (company_id) DO UPDATE
       SET plan_tier = excluded.plan_tier, period = excluded.period, amount_ht_centimes = excluded.amount_ht_centimes,
           list_ht_centimes = excluded.list_ht_centimes, discount_reason = excluded.discount_reason,
           payment_ref = excluded.payment_ref, chosen_at = clock_timestamp(), chosen_by = excluded.chosen_by;
    r := jsonb_build_object('companyId', p_company, 'planTier', p_tier, 'period', p_period, 'amountHtCentimes', v_ht, 'listHtCentimes', v_list,
                            'discountReason', v_why, 'vatCentimes', v_vat, 'amountTtcCentimes', v_ht + v_vat, 'paymentRef', v_ref);
    PERFORM staff._audit('staff', v, 'company.record_plan_choice', p_company, NULL, p_reason, v_before, r, p_event);
    RETURN staff._event_done(p_event, 'record_plan_choice', h, v, r);
  END
  $$;
ALTER FUNCTION staff.record_plan_choice_once(text, uuid, uuid, text, text, bigint, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.record_plan_choice_once(text, uuid, uuid, text, text, bigint, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.record_plan_choice_once(text, uuid, uuid, text, text, bigint, text, text) TO app_staff;

-- ---------------------------------------------------------------------------------------------
-- D. « Paiement reçu »
--   F1 the same transfer is never recorded twice: a payment the same day for the same company needs an explicit
--      and different reference (an empty reference is refused as soon as ANY payment of that day exists)
--   F2 the received date is at most 31 days back, and the period it opens must not already be over
--   F3 the seller identity is frozen on the payment; no payment while RC / ICE / IF are missing
--   a trial company that pays starts its period at the END of the trial (it keeps the free days)
--   no payment on a test company (it would use a real invoice number of RISMA's legal series)
-- ---------------------------------------------------------------------------------------------

DROP FUNCTION staff.record_payment_once(text, uuid, uuid, date, bigint, text, text);
CREATE FUNCTION staff.record_payment_once(p_token_hash text, p_event uuid, p_company uuid, p_received_on date, p_amount_ttc_centimes bigint,
                                          p_reference text, p_seller jsonb, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'on', p_received_on, 'amount', p_amount_ttc_centimes, 'ref', p_reference,
                                               'seller', p_seller, 'reason', p_reason)::text);
    r jsonb;
    c public.companies;
    s app.company_subscriptions;
    t public.plan_tiers;
    today date := app._casablanca_day(now());
    v_given text := nullif(btrim(p_reference), '');
    v_ref text;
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
       OR p_received_on > today OR p_received_on < today - 31
       OR (v_given IS NOT NULL AND v_given !~ '^[A-Za-z0-9][A-Za-z0-9 ._/-]{2,39}$') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- F3: the seller must be a complete identity (name, ICE, IF, RC)
    IF p_seller IS NULL OR jsonb_typeof(p_seller) <> 'object'
       OR nullif(btrim(p_seller->>'legal_name'), '') IS NULL OR nullif(btrim(p_seller->>'ice'), '') IS NULL
       OR nullif(btrim(p_seller->>'tax_id'), '') IS NULL OR nullif(btrim(p_seller->>'trade_register'), '') IS NULL THEN
      RAISE EXCEPTION 'seller_identity_incomplete';
    END IF;
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF c.plan_state = 'locked' THEN
      RAISE EXCEPTION 'company_locked';
    END IF;
    IF EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = p_company) THEN
      RAISE EXCEPTION 'test_company';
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
    v_ref := coalesce(v_given, s.payment_ref);
    -- F1: any payment already recorded for this company on this day blocks an entry without its own reference
    IF EXISTS (SELECT 1 FROM app.subscription_payments p
                WHERE p.company_id = p_company AND p.received_on = p_received_on
                  AND (v_given IS NULL OR p.reference = v_ref)) THEN
      RAISE EXCEPTION 'duplicate_payment';
    END IF;

    -- the new period: right after the old one while it (with its grace) had not ended on the day the money arrived;
    -- a trial still running: from the day its free period ends; else from the day received
    IF c.paid_until IS NOT NULL AND c.grace_until >= p_received_on THEN
      v_start := c.paid_until + 1;
    ELSIF c.plan_state = 'trial' AND c.trial_ends_on IS NOT NULL AND c.trial_ends_on > p_received_on THEN
      v_start := c.trial_ends_on;
    ELSE
      v_start := p_received_on;
    END IF;
    v_end := app._subscription_period_end(v_start, s.period);
    IF v_end < today THEN
      RAISE EXCEPTION 'invalid_input'; -- F2: never a period that is already over
    END IF;
    v_grace := v_end + app._subscription_grace_days();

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
                                           list_ht_centimes, discount_reason, ht_centimes, vat_bp, vat_centimes, ttc_centimes,
                                           invoice_number, invoice_date, buyer, seller)
    VALUES (p_company, v, p_received_on, v_ref, s.plan_tier, t.label_fr, s.period, v_start, v_end,
            s.list_ht_centimes, s.discount_reason, v_ht, app._platform_vat_bp(), v_vat, v_ht + v_vat,
            v_number, today, v_buyer, p_seller)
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
                                            'receivedOn', p_received_on, 'discountReason', s.discount_reason), p_event);
    RETURN staff._event_done(p_event, 'record_payment', h, v, r);
  END
  $$;
ALTER FUNCTION staff.record_payment_once(text, uuid, uuid, date, bigint, text, jsonb, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.record_payment_once(text, uuid, uuid, date, bigint, text, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.record_payment_once(text, uuid, uuid, date, bigint, text, jsonb, text) TO app_staff;

-- ---------------------------------------------------------------------------------------------
-- E. « Corriger la date payé jusqu'au » (admin, reason, journaled): corrections, free months. The grace restarts at
--    +10 days. Only for an active company. No credit note exists yet: a wrong payment is corrected by this date.
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION staff.set_paid_until_once(p_token_hash text, p_event uuid, p_company uuid, p_paid_until date, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'paidUntil', p_paid_until, 'reason', p_reason)::text);
    r jsonb;
    c public.companies;
    today date := app._casablanca_day(now());
    v_grace date;
  BEGIN
    r := staff._event_begin(p_event, 'set_paid_until', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_paid_until IS NULL OR p_paid_until < today - 60 OR p_paid_until > today + 800 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF c.plan_state = 'locked' THEN
      RAISE EXCEPTION 'company_locked';
    END IF;
    IF c.plan_state <> 'active' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    v_grace := p_paid_until + app._subscription_grace_days();
    UPDATE public.companies SET paid_until = p_paid_until, grace_until = v_grace WHERE id = p_company;
    r := jsonb_build_object('companyId', p_company, 'paidUntil', p_paid_until, 'graceUntil', v_grace);
    PERFORM staff._audit('staff', v, 'company.set_paid_until', p_company, NULL, p_reason,
                         jsonb_build_object('paidUntil', c.paid_until, 'graceUntil', c.grace_until), r, p_event);
    RETURN staff._event_done(p_event, 'set_paid_until', h, v, r);
  END
  $$;
ALTER FUNCTION staff.set_paid_until_once(text, uuid, uuid, date, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.set_paid_until_once(text, uuid, uuid, date, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.set_paid_until_once(text, uuid, uuid, date, text) TO app_staff;

-- ---------------------------------------------------------------------------------------------
-- F. Reads: list price and discount, the price grid, whether the buyer has an ICE, the seller of an invoice
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION staff.subscription_get(p_token_hash text, p_company uuid) RETURNS jsonb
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
      'buyerHasIce', EXISTS (SELECT 1 FROM public.company_legal_details d WHERE d.company_id = p_company AND nullif(btrim(d.ice), '') IS NOT NULL),
      'testCompany', EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = p_company),
      'priceGrid', (SELECT jsonb_agg(jsonb_build_object('planTier', g.code, 'quarterlyHtCentimes', app._subscription_price_centimes(g.code, 'quarterly'),
                                                         'yearlyHtCentimes', app._subscription_price_centimes(g.code, 'yearly')) ORDER BY g.sort_order)
                      FROM public.plan_tiers g),
      'subscription', CASE WHEN v_has THEN jsonb_build_object(
          'planTier', s.plan_tier, 'planLabel', t.label_fr, 'period', s.period, 'status', s.status,
          'listHtCentimes', s.list_ht_centimes, 'discountReason', s.discount_reason,
          'amountHtCentimes', s.amount_ht_centimes, 'vatBp', app._platform_vat_bp(), 'vatCentimes', v_vat,
          'amountTtcCentimes', s.amount_ht_centimes + v_vat, 'paymentRef', s.payment_ref, 'chosenAt', s.chosen_at) END,
      'payments', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'id', p.id, 'receivedOn', p.received_on, 'reference', p.reference, 'planTier', p.plan_tier, 'planLabel', p.plan_label,
                 'period', p.period, 'periodStart', p.period_start, 'periodEnd', p.period_end,
                 'listHtCentimes', p.list_ht_centimes, 'discountReason', p.discount_reason,
                 'htCentimes', p.ht_centimes, 'vatCentimes', p.vat_centimes, 'ttcCentimes', p.ttc_centimes,
                 'invoiceNumber', p.invoice_number, 'invoiceDate', p.invoice_date, 'recordedAt', p.recorded_at)
               ORDER BY p.received_on DESC, p.recorded_at DESC, p.id)
          FROM (SELECT * FROM app.subscription_payments y WHERE y.company_id = p_company
                 ORDER BY y.received_on DESC, y.recorded_at DESC, y.id LIMIT 100) p), '[]'::jsonb)
    );
  END
  $$;

CREATE OR REPLACE FUNCTION staff.payment_invoice(p_token_hash text, p_company uuid, p_payment uuid) RETURNS jsonb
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
      'listHtCentimes', p.list_ht_centimes, 'discountReason', p.discount_reason,
      'htCentimes', p.ht_centimes, 'vatBp', p.vat_bp, 'vatCentimes', p.vat_centimes, 'ttcCentimes', p.ttc_centimes,
      'buyer', p.buyer, 'seller', p.seller);
  END
  $$;
