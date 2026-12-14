-- 1518: the mandatory setup fee (« Frais de mise en service »), owner's billing terms of 2026-12-13/14.
-- MUST BE MERGED AFTER 1508-1517 (other open PRs reserve those numbers; none of them touches subscriptions).
--
-- Terms: payment by bank transfer only, in advance, quarterly or yearly only (monthly was already refused by 1392). One-time setup
-- fee per tier, DH HT: Atelier 990, Pro 1 990, Marchés 3 990 (public.plan_tiers.setup_fee_dh). It covers opening the company,
-- importing its data and one training session.
--
-- THE RULE (in the database, not only in the screens):
--   * the fee is added ONCE, to the FIRST paid period of a company: it is due only while the company has no subscription payment
--     at all AND is still a trial company (plan_state = 'trial'). Never during the trial itself: it is charged on the first invoice.
--   * 0 when that first period is yearly (waived with the annual plan).
--   * never again: renewals and plan changes come after a payment exists, so the fee is 0.
--   * existing subscribers who already paid are never charged (they have payments). A company made 'active' by staff without a
--     payment (a pilot, a free account) is not charged either, never a surprise: not while it is 'active', and not after staff
--     put it back on trial (a plan event to 'active' marks it for good). The order does not matter: a pilot activated AFTER its
--     plan choice drops the fee already quoted (what is due is the quote, capped by the rule as it stands now).
--   * a plan choice recorded BEFORE this migration keeps the amount it was quoted (setup 0, the column default): nobody gets a
--     larger transfer to make than the one already announced. Re-recording the choice applies the new terms.
-- Where it lives:
--   app._subscription_setup_due_centimes(company, tier, period)   the fee a NEW plan choice carries (snapshot, like the amount)
--   app.company_subscriptions.setup_ht_centimes                   that snapshot; set back to 0 by the first payment
--   app._subscription_due_ht(company)                             what the next transfer must cover, HT (amount + setup if no payment)
--   staff.record_payment_once                                     the payment-equality check uses it; the payment stores the fee
-- A payment row: ht_centimes / vat_centimes / ttc_centimes stay the INVOICE totals (VAT 20 % computed once on the total HT, to the
-- centime, as before); setup_ht_centimes is the fee inside them; list_ht_centimes is the list price of the whole invoice
-- (subscription list price + fee), so the discount rule of 1392 (ht <= list, reason iff ht < list) is unchanged. The invoice PDF
-- prints the fee as its own line « Frais de mise en service ». MRR leaves the fee out.
-- Additive only: three columns with defaults (existing rows read 0), one check, and functions restated from their latest bodies
-- (1392, 1455, 1457, 1492) with only the fee added. Old 'monthly' rows stay readable but can never get a new period, payment or invoice (1b); nothing is
-- migrated or deleted. The file can be replayed by hand (guarded additions, CREATE OR REPLACE, a drift check).
-- Review C of #646: a legacy monthly company is never ASKED for a monthly amount either (owner page, billing e-mails, staff
-- renewals and reads): everywhere it sees « le paiement mensuel a pris fin » and its next payment, quarterly or yearly, with the
-- amounts of app._subscription_option (grid price + THE fee rule), the very figures record_plan_choice_once snapshots and
-- record_payment_once then requires. billing_mail_due and renewals_list gain columns (dropped and created again, same rights).

-- ---------------------------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------------------------

-- Safe to run again by hand (review B of #646): every addition is guarded, every function is CREATE OR REPLACE, and the drift
-- check below refuses a database where a same-named column or constraint exists with another shape.
ALTER TABLE public.plan_tiers ADD COLUMN IF NOT EXISTS setup_fee_dh integer NOT NULL DEFAULT 0 CHECK (setup_fee_dh >= 0);
-- only a tier still at the column default: a replay never overwrites a fee changed since
UPDATE public.plan_tiers SET setup_fee_dh = 990  WHERE code = 'atelier' AND setup_fee_dh = 0;
UPDATE public.plan_tiers SET setup_fee_dh = 1990 WHERE code = 'pro' AND setup_fee_dh = 0;
UPDATE public.plan_tiers SET setup_fee_dh = 3990 WHERE code = 'marches' AND setup_fee_dh = 0;

ALTER TABLE app.company_subscriptions ADD COLUMN IF NOT EXISTS setup_ht_centimes bigint NOT NULL DEFAULT 0 CHECK (setup_ht_centimes >= 0);

-- a column with a constant default is not an UPDATE: the frozen-payment trigger is not involved, existing payments read 0
ALTER TABLE app.subscription_payments ADD COLUMN IF NOT EXISTS setup_ht_centimes bigint NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                  WHERE conname = 'subscription_payments_setup' AND conrelid = 'app.subscription_payments'::regclass) THEN
    ALTER TABLE app.subscription_payments ADD CONSTRAINT subscription_payments_setup CHECK (
      setup_ht_centimes >= 0 AND setup_ht_centimes <= ht_centimes AND setup_ht_centimes <= list_ht_centimes);
  END IF;
END
$$;

-- drift check: the three columns have the type, default and NOT NULL this file writes, and the named check is a CHECK on the
-- payments that bounds the fee by the invoice (a same-named object of another shape stops the migration)
DO $$
BEGIN
  IF (SELECT count(*) FROM information_schema.columns
       WHERE (table_schema, table_name, column_name, data_type) IN (('public', 'plan_tiers', 'setup_fee_dh', 'integer'),
                                                                    ('app', 'company_subscriptions', 'setup_ht_centimes', 'bigint'),
                                                                    ('app', 'subscription_payments', 'setup_ht_centimes', 'bigint'))
         AND is_nullable = 'NO' AND column_default = '0') <> 3 THEN
    RAISE EXCEPTION '1518 drift: a setup fee column exists with another type, default or nullability';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                  WHERE conname = 'subscription_payments_setup' AND conrelid = 'app.subscription_payments'::regclass AND contype = 'c'
                    AND pg_catalog.pg_get_constraintdef(oid) LIKE '%setup_ht_centimes <= ht_centimes%'
                    AND pg_catalog.pg_get_constraintdef(oid) LIKE '%setup_ht_centimes <= list_ht_centimes%') THEN
    RAISE EXCEPTION '1518 drift: subscription_payments_setup is not the check this migration writes';
  END IF;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- 1b. The old monthly formula is closed for any NEW period (review B of #646). Old monthly rows and their invoices stay as
--     they are and readable; no new monthly payment (so no new invoice, no new period) and no new monthly plan choice can be
--     written, whatever the route. Staff move such a company to quarterly or yearly at its next renewal (« Choisir la
--     formule »): it already paid, so no setup fee.
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._subscription_no_new_monthly() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $$
  BEGIN
    IF NEW.period = 'monthly' AND (TG_OP = 'INSERT' OR OLD.period IS DISTINCT FROM 'monthly') THEN
      RAISE EXCEPTION 'monthly_closed';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app._subscription_no_new_monthly() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._subscription_no_new_monthly() FROM PUBLIC;

DROP TRIGGER IF EXISTS subscription_payments_no_monthly ON app.subscription_payments;
CREATE TRIGGER subscription_payments_no_monthly BEFORE INSERT ON app.subscription_payments
  FOR EACH ROW EXECUTE FUNCTION app._subscription_no_new_monthly();
DROP TRIGGER IF EXISTS company_subscriptions_no_monthly ON app.company_subscriptions;
CREATE TRIGGER company_subscriptions_no_monthly BEFORE INSERT OR UPDATE OF period ON app.company_subscriptions
  FOR EACH ROW EXECUTE FUNCTION app._subscription_no_new_monthly();

-- ---------------------------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------------------------

-- THE rule: the fee a plan choice (tier, period) carries for this company, in centimes HT, as of now. Every amount (the
-- snapshot, the payment-equality check, the invoice lines, the reads, the e-mails) goes through it.
-- Review B of #646: a pilot, i.e. a company staff ever made 'active' by hand (a plan event to 'active' with no payment: the
-- payment path only moves a company to 'active' together with a payment), is never charged, even if put back on trial since.
CREATE OR REPLACE FUNCTION app._subscription_setup_due_centimes(p_company uuid, p_tier text, p_period text) RETURNS bigint
  LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT CASE
             WHEN p_period IS DISTINCT FROM 'quarterly' THEN 0::bigint
             WHEN EXISTS (SELECT 1 FROM app.subscription_payments p WHERE p.company_id = p_company) THEN 0::bigint
             WHEN NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = p_company AND c.plan_state = 'trial') THEN 0::bigint
             WHEN EXISTS (SELECT 1 FROM public.company_plan_events e WHERE e.company_id = p_company AND e.to_state = 'active') THEN 0::bigint
             ELSE coalesce((SELECT t.setup_fee_dh::bigint * 100 FROM public.plan_tiers t WHERE t.code = p_tier), 0::bigint)
           END
  $$;

-- The fee still due on the company's next transfer: the snapshot taken with the plan choice, but never more than the rule
-- gives NOW (a pilot activated after its choice, a payment since: 0; a choice quoted before 1518 keeps its 0). NULL: no choice.
CREATE OR REPLACE FUNCTION app._subscription_due_setup(p_company uuid) RETURNS bigint
  LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT least(s.setup_ht_centimes, app._subscription_setup_due_centimes(s.company_id, s.plan_tier, s.period))
      FROM app.company_subscriptions s WHERE s.company_id = p_company
  $$;

-- What the next transfer covers, HT: the plan's amount (after any discount) + the fee still due. NULL: no plan choice, or an
-- old monthly choice (review C: it can take no payment, so nothing is due under it; see _subscription_next_options).
CREATE OR REPLACE FUNCTION app._subscription_due_ht(p_company uuid) RETURNS bigint
  LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT s.amount_ht_centimes + app._subscription_due_setup(p_company)
      FROM app.company_subscriptions s WHERE s.company_id = p_company AND s.period IN ('quarterly', 'yearly')
  $$;

-- Review C of #646. What a plan choice (tier, period) recorded NOW, at the grid price, makes this company transfer: the grid
-- price + the fee by THE rule, VAT 20 % on the total. record_plan_choice_once snapshots exactly these two figures and
-- record_payment_once requires exactly this TTC, so a figure shown from here is always a figure staff can record.
CREATE OR REPLACE FUNCTION app._subscription_option(p_company uuid, p_tier text, p_period text) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT jsonb_build_object('period', p_period, 'amountHtCentimes', x.price, 'setupHtCentimes', x.setup,
                              'vatCentimes', app._vat_centimes(x.price + x.setup, app._platform_vat_bp()),
                              'amountTtcCentimes', x.price + x.setup + app._vat_centimes(x.price + x.setup, app._platform_vat_bp()))
      FROM (SELECT app._subscription_price_centimes(p_tier, p_period) AS price,
                   app._subscription_setup_due_centimes(p_company, p_tier, p_period) AS setup) x
  $$;

-- The next payment of a company on an old monthly choice: [quarterly, yearly] of its tier. NULL for any other company.
CREATE OR REPLACE FUNCTION app._subscription_next_options(p_company uuid) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT jsonb_build_array(app._subscription_option(s.company_id, s.plan_tier, 'quarterly'),
                             app._subscription_option(s.company_id, s.plan_tier, 'yearly'))
      FROM app.company_subscriptions s WHERE s.company_id = p_company AND s.period NOT IN ('quarterly', 'yearly')
  $$;

-- The reference a plan choice recorded now gets (record_plan_choice_once uses it): the month the NEXT payment covers; a company
-- already paid ahead gets the month after its paid period.
CREATE OR REPLACE FUNCTION app._subscription_next_ref(p_company uuid) RETURNS text
  LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT app._subscription_ref(c.id, pg_catalog.to_char(
             CASE WHEN c.paid_until IS NOT NULL AND c.paid_until >= app._casablanca_day(pg_catalog.now()) THEN c.paid_until + 1
                  ELSE app._casablanca_day(pg_catalog.now()) END, 'YYMM'))
      FROM public.companies c WHERE c.id = p_company
  $$;

ALTER FUNCTION app._subscription_setup_due_centimes(uuid, text, text) OWNER TO app_owner;
ALTER FUNCTION app._subscription_due_setup(uuid) OWNER TO app_owner;
ALTER FUNCTION app._subscription_due_ht(uuid) OWNER TO app_owner;
ALTER FUNCTION app._subscription_option(uuid, text, text) OWNER TO app_owner;
ALTER FUNCTION app._subscription_next_options(uuid) OWNER TO app_owner;
ALTER FUNCTION app._subscription_next_ref(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._subscription_setup_due_centimes(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._subscription_due_setup(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._subscription_due_ht(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._subscription_option(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._subscription_next_options(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._subscription_next_ref(uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 3. Plan choice (restated from 1392): the fee is snapshotted with the amount; the answer's VAT and TTC cover both
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION staff.record_plan_choice_once(p_token_hash text, p_event uuid, p_company uuid, p_tier text, p_period text,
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
    v_setup bigint;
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
    -- 1518: the setup fee of a first quarterly period (never discounted: the discount is on the subscription only)
    v_setup := app._subscription_setup_due_centimes(p_company, p_tier, p_period);
    v_vat := app._vat_centimes(v_ht + v_setup, app._platform_vat_bp());
    SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = p_company FOR UPDATE;
    v_had := FOUND;
    IF v_had THEN
      v_before := jsonb_build_object('planTier', s.plan_tier, 'period', s.period, 'amountHtCentimes', s.amount_ht_centimes,
                                     'listHtCentimes', s.list_ht_centimes, 'discountReason', s.discount_reason, 'paymentRef', s.payment_ref,
                                     'setupHtCentimes', s.setup_ht_centimes);
    END IF;
    -- the reference is for the month the NEXT payment will cover: a company already paid ahead gets the month after
    v_ref := app._subscription_next_ref(p_company); -- review C: the same reference the owner and the e-mails of an old monthly row show
    INSERT INTO app.company_subscriptions (company_id, plan_tier, period, amount_ht_centimes, list_ht_centimes, discount_reason, payment_ref, status, chosen_by,
                                           setup_ht_centimes)
    VALUES (p_company, p_tier, p_period, v_ht, v_list, v_why, v_ref, 'pending', v, v_setup)
    ON CONFLICT (company_id) DO UPDATE
       SET plan_tier = excluded.plan_tier, period = excluded.period, amount_ht_centimes = excluded.amount_ht_centimes,
           list_ht_centimes = excluded.list_ht_centimes, discount_reason = excluded.discount_reason,
           payment_ref = excluded.payment_ref, chosen_at = clock_timestamp(), chosen_by = excluded.chosen_by,
           setup_ht_centimes = excluded.setup_ht_centimes;
    r := jsonb_build_object('companyId', p_company, 'planTier', p_tier, 'period', p_period, 'amountHtCentimes', v_ht, 'listHtCentimes', v_list,
                            'discountReason', v_why, 'setupHtCentimes', v_setup, 'vatCentimes', v_vat,
                            'amountTtcCentimes', v_ht + v_setup + v_vat, 'paymentRef', v_ref);
    PERFORM staff._audit('staff', v, 'company.record_plan_choice', p_company, NULL, p_reason, v_before, r, p_event);
    RETURN staff._event_done(p_event, 'record_plan_choice', h, v, r);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. « Paiement reçu » (restated from 1392): the amount must be the plan + the fee still due; the fee is stored on the payment,
--    then the snapshot goes back to 0 (renewals never carry it)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION staff.record_payment_once(p_token_hash text, p_event uuid, p_company uuid, p_received_on date, p_amount_ttc_centimes bigint,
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
    v_setup bigint;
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
    -- review B of #646: an old monthly choice never makes a new period; staff record a quarterly or yearly choice first
    IF s.period NOT IN ('quarterly', 'yearly') THEN
      RAISE EXCEPTION 'monthly_closed';
    END IF;
    SELECT * INTO t FROM public.plan_tiers x WHERE x.code = s.plan_tier;
    -- 1518: the fee only on the first payment of the company (never once a payment exists, whatever the snapshot says)
    v_setup := app._subscription_due_setup(p_company);
    v_ht := s.amount_ht_centimes + v_setup;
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
                                           invoice_number, invoice_date, buyer, seller, setup_ht_centimes)
    VALUES (p_company, v, p_received_on, v_ref, s.plan_tier, t.label_fr, s.period, v_start, v_end,
            s.list_ht_centimes + v_setup, s.discount_reason, v_ht, app._platform_vat_bp(), v_vat, v_ht + v_vat,
            v_number, today, v_buyer, p_seller, v_setup)
    RETURNING id INTO v_id;

    UPDATE app.company_subscriptions
       SET status = 'active', payment_ref = app._subscription_ref(p_company, to_char(v_end + 1, 'YYMM')), setup_ht_centimes = 0
     WHERE company_id = p_company;

    r := jsonb_build_object('companyId', p_company, 'paymentId', v_id, 'invoiceNumber', v_number, 'planTier', s.plan_tier, 'period', s.period,
                            'periodStart', v_start, 'paidUntil', v_end, 'graceUntil', v_grace,
                            'htCentimes', v_ht, 'setupHtCentimes', v_setup, 'vatCentimes', v_vat, 'ttcCentimes', v_ht + v_vat, 'reference', v_ref,
                            'nextPaymentRef', (SELECT x.payment_ref FROM app.company_subscriptions x WHERE x.company_id = p_company));
    PERFORM staff._audit('staff', v, 'company.record_payment', p_company, v_number, p_reason, v_before,
                         jsonb_build_object('planState', 'active', 'planTier', s.plan_tier, 'paidUntil', v_end, 'graceUntil', v_grace,
                                            'paymentId', v_id, 'invoiceNumber', v_number, 'ttcCentimes', v_ht + v_vat, 'reference', v_ref,
                                            'receivedOn', p_received_on, 'discountReason', s.discount_reason, 'setupHtCentimes', v_setup), p_event);
    RETURN staff._event_done(p_event, 'record_payment', h, v, r);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. « Activer par virement » (restated from 1492): the default amount is the plan + the fee still due
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION staff.activate_virement_once(p_token_hash text, p_event uuid, p_company uuid, p_tier text, p_period text, p_received_on date,
                                                        p_amount_ttc_centimes bigint, p_reference text, p_seller jsonb, p_note text)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'tier', p_tier, 'period', p_period, 'on', p_received_on,
                                               'amount', p_amount_ttc_centimes, 'ref', p_reference,
                                               'seller', p_seller, 'note', p_note)::text);
    r jsonb;
    pay jsonb;
    c public.companies;
    s app.company_subscriptions;
    v_note text := nullif(btrim(coalesce(p_note, '')), '');
    v_reason text;
    v_due bigint;
    v_ttc bigint;
    v_choice uuid := md5(p_event::text || ':choice')::uuid;
    v_pay uuid := md5(p_event::text || ':pay')::uuid;
  BEGIN
    r := staff._event_begin(p_event, 'activate_virement', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_tier IS NULL OR p_period IS NULL OR p_period NOT IN ('quarterly', 'yearly') OR p_received_on IS NULL
       OR length(coalesce(v_note, '')) > 300 OR v_note ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_reason := 'Activation par virement' || coalesce(' : ' || v_note, '');
    SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = p_company FOR UPDATE;
    IF NOT FOUND OR s.plan_tier <> p_tier OR s.period <> p_period THEN
      PERFORM staff.record_plan_choice_once(p_token_hash, v_choice, p_company, p_tier, p_period, NULL, NULL, v_reason);
      SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = p_company;
    END IF;
    v_due := app._subscription_due_ht(p_company);
    v_ttc := v_due + app._vat_centimes(v_due, app._platform_vat_bp());
    pay := staff.record_payment_once(p_token_hash, v_pay, p_company, p_received_on, coalesce(p_amount_ttc_centimes, v_ttc), p_reference, p_seller, v_reason);
    IF pay->>'planTier' IS DISTINCT FROM p_tier OR pay->>'period' IS DISTINCT FROM p_period THEN
      RAISE EXCEPTION 'invalid_input'; -- the payment must be for the plan asked for: all rolled back
    END IF;
    r := pay;
    -- one summary line for the whole activation (each reused step journals itself too)
    PERFORM staff._audit('staff', v, 'company.activate_virement', p_company, pay->>'invoiceNumber', v_reason, NULL,
                         jsonb_build_object('planTier', p_tier, 'period', p_period, 'paidUntil', pay->>'paidUntil', 'invoiceNumber', pay->>'invoiceNumber',
                                            'reference', pay->>'reference', 'ttcCentimes', (pay->>'ttcCentimes')::bigint), p_event);
    RETURN staff._event_done(p_event, 'activate_virement', h, v, r);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Staff reads (restated from 1392 / 1492): the fee beside the amount, VAT and TTC of what is due, the fee per tier in the grid,
--    setupDue = a first quarterly payment of this company would carry the fee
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
    v_setup bigint;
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
      v_setup := app._subscription_due_setup(p_company);
      v_vat := app._vat_centimes(s.amount_ht_centimes + v_setup, app._platform_vat_bp());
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
      'setupDue', app._subscription_setup_due_centimes(p_company, 'atelier', 'quarterly') > 0,
      'priceGrid', (SELECT jsonb_agg(jsonb_build_object('planTier', g.code, 'quarterlyHtCentimes', app._subscription_price_centimes(g.code, 'quarterly'),
                                                         'yearlyHtCentimes', app._subscription_price_centimes(g.code, 'yearly'),
                                                         'setupHtCentimes', g.setup_fee_dh::bigint * 100) ORDER BY g.sort_order)
                      FROM public.plan_tiers g),
      'subscription', CASE WHEN v_has THEN jsonb_build_object(
          'planTier', s.plan_tier, 'planLabel', t.label_fr, 'period', s.period, 'status', s.status,
          'listHtCentimes', s.list_ht_centimes, 'discountReason', s.discount_reason,
          'amountHtCentimes', s.amount_ht_centimes, 'setupHtCentimes', v_setup, 'vatBp', app._platform_vat_bp(), 'vatCentimes', v_vat,
          'amountTtcCentimes', s.amount_ht_centimes + v_setup + v_vat, 'paymentRef', s.payment_ref, 'chosenAt', s.chosen_at,
          -- review C: an old monthly row takes no payment; its next payment is one of these
          'monthlyClosed', s.period NOT IN ('quarterly', 'yearly'), 'nextOptions', app._subscription_next_options(p_company)) END,
      'payments', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'id', p.id, 'receivedOn', p.received_on, 'reference', p.reference, 'planTier', p.plan_tier, 'planLabel', p.plan_label,
                 'period', p.period, 'periodStart', p.period_start, 'periodEnd', p.period_end,
                 'listHtCentimes', p.list_ht_centimes, 'discountReason', p.discount_reason, 'setupHtCentimes', p.setup_ht_centimes,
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
      'listHtCentimes', p.list_ht_centimes, 'discountReason', p.discount_reason, 'setupHtCentimes', p.setup_ht_centimes,
      'htCentimes', p.ht_centimes, 'vatBp', p.vat_bp, 'vatCentimes', p.vat_centimes, 'ttcCentimes', p.ttc_centimes,
      'buyer', p.buyer, 'seller', p.seller);
  END
  $$;

-- Review C: two more columns (an old monthly row: monthly_closed, its amount is the quarter of its tier and yearly_ttc_centimes
-- the year, both by app._subscription_option). A new result shape cannot be CREATE OR REPLACEd: dropped and created again with the
-- rights of 1492 (nothing else calls it; the API names its columns).
DROP FUNCTION IF EXISTS staff.renewals_list(text, integer);
CREATE FUNCTION staff.renewals_list(p_token_hash text, p_days integer)
  RETURNS TABLE (id uuid, name text, kind text, due_on date, days_left integer, grace_until date, status text, plan_tier text, city text,
                 owner_name text, owner_email_masked text, period text, amount_ttc_centimes bigint, last_payment_on date, total bigint,
                 monthly_closed boolean, yearly_ttc_centimes bigint)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    n integer := coalesce(p_days, 14);
    today date := app._casablanca_day(now());
  BEGIN
    IF n < 1 OR n > 90 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      WITH due AS (
        SELECT c.id, c.name,
               CASE WHEN c.plan_state = 'active' THEN 'paid' ELSE 'trial' END AS kind,
               CASE WHEN c.plan_state = 'active' THEN c.paid_until ELSE c.trial_ends_on END AS due_on,
               c.grace_until, c.plan_tier, c.plan_state, c.trial_ends_on
          FROM public.companies c
         WHERE NOT EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = c.id)
           AND ((c.plan_state = 'active' AND c.paid_until IS NOT NULL AND c.paid_until <= today + n)
             OR (c.plan_state = 'trial' AND c.trial_ends_on IS NOT NULL AND c.trial_ends_on <= today + n AND c.trial_ends_on >= today - 90))
      )
      SELECT x.id, x.name, x.kind, x.due_on, (x.due_on - today)::integer, x.grace_until,
             staff._tenant_status(staff._company_status(x.plan_state, x.trial_ends_on, x.grace_until)),
             x.plan_tier, nullif(btrim(d.city), ''), (SELECT o.owner_name FROM staff._tenant_owner(x.id) o),
             staff._mask_email((SELECT o.owner_email FROM staff._tenant_owner(x.id) o)),
             s.period,
             CASE WHEN s.company_id IS NULL THEN NULL
                  WHEN s.period NOT IN ('quarterly', 'yearly') THEN (app._subscription_next_options(x.id)->0->>'amountTtcCentimes')::bigint
                  ELSE app._subscription_due_ht(x.id) + app._vat_centimes(app._subscription_due_ht(x.id), app._platform_vat_bp()) END,
             (SELECT max(p.received_on) FROM app.subscription_payments p WHERE p.company_id = x.id),
             count(*) OVER (),
             coalesce(s.period NOT IN ('quarterly', 'yearly'), false),
             (app._subscription_next_options(x.id)->1->>'amountTtcCentimes')::bigint
        FROM due x
        LEFT JOIN public.company_legal_details d ON d.company_id = x.id
        LEFT JOIN app.company_subscriptions s ON s.company_id = x.id
       WHERE x.plan_state <> 'locked'
       ORDER BY x.due_on, lower(x.name), x.id
       LIMIT 200;
  END
  $$;
ALTER FUNCTION staff.renewals_list(text, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.renewals_list(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.renewals_list(text, integer) TO app_staff;

CREATE OR REPLACE FUNCTION staff.tenant_overview(p_token_hash text, p_company uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    c public.companies;
    t public.plan_tiers;
    d public.company_legal_details;
    o record;
    s app.company_subscriptions;
    today date := app._casablanca_day(now());
    v_tstatus text;
    v_setup bigint;
  BEGIN
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO t FROM public.plan_tiers x WHERE x.code = c.plan_tier;
    SELECT * INTO d FROM public.company_legal_details x WHERE x.company_id = c.id;
    SELECT * INTO o FROM staff._tenant_owner(c.id);
    SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = c.id;
    v_setup := coalesce(app._subscription_due_setup(c.id), 0);
    v_tstatus := staff._tenant_status(staff._company_status(c.plan_state, c.trial_ends_on, c.grace_until));
    RETURN jsonb_build_object(
      'id', c.id,
      'name', c.name,
      'status', v_tstatus,
      'planState', c.plan_state::text,
      'access', app._plan_access(c.plan_state, c.trial_ends_on, today, c.grace_until),
      'planTier', c.plan_tier,
      'planLabel', t.label_fr,
      'city', nullif(btrim(d.city), ''),
      'hasIce', nullif(btrim(d.ice), '') IS NOT NULL,
      'ownerName', o.owner_name,
      'ownerEmailMasked', staff._mask_email(o.owner_email),
      'createdAt', c.created_at,
      'lastActivityDay', (SELECT app._casablanca_day(max(x.created_at)) FROM auth.sessions x WHERE x.company_id = c.id),
      'testCompany', EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = c.id),
      'trialEndsOn', c.trial_ends_on,
      'paidUntil', c.paid_until,
      'graceUntil', c.grace_until,
      'billing', staff._billing(c.plan_state, c.paid_until, today),
      'seats', jsonb_build_object(
        'maxLogins', t.max_logins,
        'activeLogins', app._plan_active_logins(c.id),
        'activeUsers', (SELECT count(*)::integer FROM public.memberships m JOIN public.users u ON u.id = m.user_id
                         WHERE m.company_id = c.id AND m.active AND u.active),
        'totalUsers', (SELECT count(*)::integer FROM public.memberships m WHERE m.company_id = c.id),
        'byRole', coalesce((
          SELECT jsonb_agg(jsonb_build_object('role', z.name, 'owner', z.is_owner, 'active', z.n) ORDER BY z.is_owner DESC, z.name)
            FROM (SELECT r.name, r.is_owner, count(*)::integer AS n
                    FROM public.memberships m
                    JOIN public.users u ON u.id = m.user_id
                    JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
                   WHERE m.company_id = c.id AND m.active AND u.active
                   GROUP BY r.name, r.is_owner) z), '[]'::jsonb)),
      'modules', jsonb_build_object(
        'sectors', coalesce((SELECT jsonb_agg(x.sector ORDER BY x.sector) FROM public.company_sectors x WHERE x.company_id = c.id), '[]'::jsonb),
        'industries', coalesce((SELECT jsonb_agg(i.industry ORDER BY i.is_primary DESC, i.industry)
                                  FROM public.company_industries i WHERE i.company_id = c.id), '[]'::jsonb),
        'constructionPack', c.construction_pack,
        'extraAiDocs', app._plan_extra_ai_packs(c.id) * t.extra_pack_docs,
        'monthlyAiDocs', t.monthly_ai_docs,
        'usedAiDocs', app._plan_used_ai_docs(c.id),
        'aiSwitchesOn', (SELECT count(*)::integer FROM public.ai_doc_switches a WHERE a.company_id = c.id AND a.enabled),
        'aiSwitchesTotal', (SELECT count(*)::integer FROM public.ai_doc_switches a WHERE a.company_id = c.id)),
      'subscription', CASE WHEN s.company_id IS NULL THEN NULL ELSE jsonb_build_object(
        'planTier', s.plan_tier, 'period', s.period, 'status', s.status, 'paymentRef', s.payment_ref,
        'amountHtCentimes', s.amount_ht_centimes,
        'setupHtCentimes', v_setup,
        'amountTtcCentimes', s.amount_ht_centimes + v_setup + app._vat_centimes(s.amount_ht_centimes + v_setup, app._platform_vat_bp()),
        'monthlyClosed', s.period NOT IN ('quarterly', 'yearly'), 'nextOptions', app._subscription_next_options(c.id)) END,
      'setupDue', app._subscription_setup_due_centimes(c.id, 'atelier', 'quarterly') > 0,
      'priceGrid', coalesce((
        SELECT jsonb_agg(jsonb_build_object('planTier', g.code, 'label', g.label_fr,
                                            'quarterlyHtCentimes', app._subscription_price_centimes(g.code, 'quarterly'),
                                            'yearlyHtCentimes', app._subscription_price_centimes(g.code, 'yearly'),
                                            'setupHtCentimes', g.setup_fee_dh::bigint * 100) ORDER BY g.sort_order)
          FROM public.plan_tiers g), '[]'::jsonb),
      'vatBp', app._platform_vat_bp(),
      'graceDays', app._subscription_grace_days(),
      'payments', coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', p.id, 'receivedOn', p.received_on, 'reference', p.reference, 'planTier', p.plan_tier,
                                            'period', p.period, 'periodStart', p.period_start, 'periodEnd', p.period_end,
                                            'ttcCentimes', p.ttc_centimes, 'invoiceNumber', p.invoice_number)
                         ORDER BY p.received_on DESC, p.recorded_at DESC)
          FROM (SELECT * FROM app.subscription_payments y WHERE y.company_id = c.id ORDER BY y.received_on DESC, y.recorded_at DESC LIMIT 20) p),
        '[]'::jsonb),
      'planEvents', coalesce((
        SELECT jsonb_agg(jsonb_build_object('at', e.at, 'fromState', e.from_state::text, 'toState', e.to_state::text, 'note', e.note)
                         ORDER BY e.at DESC, e.id)
          FROM (SELECT * FROM public.company_plan_events y WHERE y.company_id = c.id ORDER BY y.at DESC, y.id LIMIT 10) e), '[]'::jsonb)
    );
  END
  $$;

-- MRR (restated from 1492): the setup fee is one-off, never monthly revenue.
CREATE OR REPLACE FUNCTION staff._mrr_at(p_day date) RETURNS TABLE (mrr bigint, payers integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    SELECT coalesce(sum(round(x.ht::numeric / x.months)), 0)::bigint, count(*)::integer
      FROM (SELECT DISTINCT ON (p.company_id) p.company_id, p.ht_centimes - p.setup_ht_centimes AS ht,
                   CASE p.period WHEN 'monthly' THEN 1 WHEN 'quarterly' THEN 3 ELSE 12 END AS months
              FROM app.subscription_payments p
              JOIN public.companies c ON c.id = p.company_id
             WHERE p.period_start <= p_day AND p.received_on <= p_day
               AND c.plan_state <> 'locked'
               AND CASE WHEN p_day >= app._casablanca_day(now())
                        THEN c.plan_state = 'active' AND c.paid_until IS NOT NULL AND c.paid_until + app._subscription_grace_days() >= p_day
                        ELSE p.period_end + app._subscription_grace_days() >= p_day END
               AND NOT EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = p.company_id)
             ORDER BY p.company_id, p.period_start DESC, p.received_on DESC, p.recorded_at DESC) x
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. The owner's views (restated from 1391 / 1455): what to transfer includes the fee still due; the plan page gets the fee per
--    tier and whether this company's first quarterly invoice carries it
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.subscription_status() RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT jsonb_build_object(
             'phase', app._subscription_phase(c.plan_state, c.trial_ends_on, app._casablanca_day(now()), c.paid_until, c.grace_until, true),
             'paidUntil', c.paid_until,
             'graceUntil', c.grace_until,
             'daysToPaidUntil', CASE WHEN c.plan_state = 'active' AND c.paid_until IS NOT NULL THEN c.paid_until - app._casablanca_day(now()) END,
             'planTier', s.plan_tier,
             'period', s.period,
             -- review C: an old monthly row asks for nothing (null amounts); the owner sees that monthly payment has ended and
             -- his next payment, quarterly or yearly (nextOptions), with the reference a new choice gets
             'monthlyClosed', s.period NOT IN ('quarterly', 'yearly'),
             'nextOptions', app._subscription_next_options(c.id),
             'paymentRef', CASE WHEN s.period IN ('quarterly', 'yearly') THEN s.payment_ref ELSE app._subscription_next_ref(c.id) END,
             'amountHtCentimes', CASE WHEN s.period IN ('quarterly', 'yearly') THEN s.amount_ht_centimes END,
             'setupHtCentimes', CASE WHEN s.period IN ('quarterly', 'yearly') THEN app._subscription_due_setup(c.id) END,
             'amountTtcCentimes', app._subscription_due_ht(c.id) + app._vat_centimes(app._subscription_due_ht(c.id), app._platform_vat_bp()))
      FROM public.companies c
      JOIN app.company_subscriptions s ON s.company_id = c.id
     WHERE c.id = app.current_company_id() AND app.is_owner()
  $$;

CREATE OR REPLACE FUNCTION app.plan_offers() RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT jsonb_build_object(
             'vatBp', app._platform_vat_bp(),
             'setupDue', app._subscription_setup_due_centimes(app.current_company_id(), 'atelier', 'quarterly') > 0,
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
                'setupHtCentimes', t.setup_fee_dh::bigint * 100,
                'setupTtcCentimes', t.setup_fee_dh::bigint * 100 + app._vat_centimes(t.setup_fee_dh::bigint * 100, app._platform_vat_bp()),
                'maxLogins', t.max_logins,
                'monthlyAiDocs', t.monthly_ai_docs) ORDER BY t.sort_order), '[]'::jsonb))
      FROM public.plan_tiers t
     WHERE app.current_company_id() IS NOT NULL
  $$;

CREATE OR REPLACE FUNCTION app.subscription_invoice(p_payment uuid) RETURNS jsonb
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
             'listHtCentimes', p.list_ht_centimes, 'discountReason', p.discount_reason, 'setupHtCentimes', p.setup_ht_centimes,
             'htCentimes', p.ht_centimes, 'vatBp', p.vat_bp, 'vatCentimes', p.vat_centimes, 'ttcCentimes', p.ttc_centimes,
             'buyer', p.buyer, 'seller', p.seller)
      INTO v
      FROM app.subscription_payments p
     WHERE p.id = p_payment AND p.company_id = app.current_company_id();
    RETURN v;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. E-mails (restated from 1457): the amount of a billing e-mail and of the plan-choice e-mail is what the transfer must cover
-- ---------------------------------------------------------------------------------------------

-- Review C: an old monthly row is never asked for its monthly amount. Its e-mails carry the quarter of its tier as THE amount
-- (period 'quarterly', fee by the rule), the year beside it (yearly_*), monthly_closed = true and the reference a new choice
-- gets: both figures are what staff can record. New columns = a new result shape: both functions dropped and created again with
-- the rights of 1455 (billing_mail_claim calls the candidates by name at run time).
DROP FUNCTION IF EXISTS app.billing_mail_due(date);
DROP FUNCTION IF EXISTS app._billing_mail_candidates(date, uuid);
CREATE FUNCTION app._billing_mail_candidates(p_day date, p_company uuid) RETURNS TABLE (
    company_id uuid, kind text, anchor date, company_name text, owner_name text, owner_email text, lang text,
    plan_label text, trial_ends_on date, paid_until date, grace_until date,
    ht_centimes bigint, vat_centimes bigint, ttc_centimes bigint, payment_ref text,
    rib text, holder text, bank text,
    period text, monthly_closed boolean, yearly_ht_centimes bigint, yearly_vat_centimes bigint, yearly_ttc_centimes bigint)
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
          ('trial_lock_7d', b.tend, b.plan_state = 'trial' AND b.access = 'read_only' AND p_day - b.tend IN (23, 24)),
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
           dh.ht, dh.vat, dh.ttc,
           CASE WHEN nx.opts IS NULL THEN s.payment_ref ELSE app._subscription_next_ref(s.company_id) END,
           pa.rib, pa.account_holder, pa.bank_name,
           CASE WHEN nx.opts IS NULL THEN s.period ELSE nx.opts->0->>'period' END,
           nx.opts IS NOT NULL,
           (nx.opts->1->>'amountHtCentimes')::bigint + (nx.opts->1->>'setupHtCentimes')::bigint,
           (nx.opts->1->>'vatCentimes')::bigint,
           (nx.opts->1->>'amountTtcCentimes')::bigint
      FROM ev
      JOIN base b ON b.id = ev.cid
      JOIN owner o ON o.cid = ev.cid
      LEFT JOIN app.company_subscriptions s ON s.company_id = ev.cid
      LEFT JOIN LATERAL (SELECT app._subscription_next_options(s.company_id) AS opts) nx ON true
      LEFT JOIN LATERAL (SELECT CASE WHEN nx.opts IS NULL THEN app._subscription_due_ht(s.company_id)
                                     ELSE (nx.opts->0->>'amountHtCentimes')::bigint + (nx.opts->0->>'setupHtCentimes')::bigint END AS ht) h ON true
      LEFT JOIN LATERAL (SELECT h.ht, app._vat_centimes(h.ht, app._platform_vat_bp()) AS vat,
                                h.ht + app._vat_centimes(h.ht, app._platform_vat_bp()) AS ttc) dh ON true
      LEFT JOIN public.plan_tiers t ON t.code = s.plan_tier
      LEFT JOIN app.platform_payment_account pa ON true
     -- the paid e-mails state an amount and a reference: no plan choice recorded, no e-mail
     WHERE ev.kind LIKE 'trial\_%' OR s.company_id IS NOT NULL
  $$;
ALTER FUNCTION app._billing_mail_candidates(date, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._billing_mail_candidates(date, uuid) FROM PUBLIC;

-- The job's list (restated from 1455 with the new columns): the candidates with no log row, or a failed one with attempts left.
CREATE FUNCTION app.billing_mail_due(p_day date DEFAULT NULL) RETURNS TABLE (
    company_id uuid, kind text, anchor date, company_name text, owner_name text, owner_email text, lang text,
    plan_label text, trial_ends_on date, paid_until date, grace_until date,
    ht_centimes bigint, vat_centimes bigint, ttc_centimes bigint, payment_ref text,
    rib text, holder text, bank text,
    period text, monthly_closed boolean, yearly_ht_centimes bigint, yearly_vat_centimes bigint, yearly_ttc_centimes bigint)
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
ALTER FUNCTION app.billing_mail_due(date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.billing_mail_due(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_mail_due(date) TO app_mailer;

CREATE OR REPLACE FUNCTION app._lifecycle_on_plan_choice() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_owner uuid;
    v_lang text;
    v_ht bigint;
    v_vat bigint;
    pa app.platform_payment_account;
  BEGIN
    BEGIN
      v_owner := app._lifecycle_owner(NEW.company_id);
      IF v_owner IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.chosen_at IS DISTINCT FROM OLD.chosen_at) THEN
        v_lang := app._lifecycle_lang(v_owner);
        -- 1518: the transfer covers the plan and the setup fee still due, by the one rule (0 once paid, 0 for a pilot)
        v_ht := NEW.amount_ht_centimes
                + least(NEW.setup_ht_centimes, app._subscription_setup_due_centimes(NEW.company_id, NEW.plan_tier, NEW.period));
        v_vat := app._vat_centimes(v_ht, app._platform_vat_bp());
        SELECT * INTO pa FROM app.platform_payment_account x LIMIT 1;
        PERFORM app._lifecycle_enqueue(NEW.company_id, v_owner, 'plan_chosen_transfer',
          'plan_chosen_transfer:' || NEW.company_id::text || ':' || extract(epoch FROM NEW.chosen_at)::text,
          jsonb_strip_nulls(jsonb_build_object(
            'NOM', (SELECT u.display_name FROM public.users u WHERE u.id = v_owner),
            'ENTREPRISE', (SELECT c.name FROM public.companies c WHERE c.id = NEW.company_id),
            'PLAN', (SELECT t.label_fr FROM public.plan_tiers t WHERE t.code = NEW.plan_tier),
            'PERIODE', CASE NEW.period
                         WHEN 'yearly' THEN CASE WHEN v_lang = 'ar' THEN 'سنوية (12 شهرًا)' ELSE 'Annuelle (12 mois)' END
                         WHEN 'quarterly' THEN CASE WHEN v_lang = 'ar' THEN 'فصلية (3 أشهر)' ELSE 'Trimestrielle (3 mois)' END
                         ELSE CASE WHEN v_lang = 'ar' THEN 'شهرية' ELSE 'Mensuelle' END END,
            'MONTANT_TTC', app._lifecycle_mad(v_ht + v_vat),
            'MONTANT_HT', app._lifecycle_mad(v_ht),
            'MONTANT_TVA', app._lifecycle_mad(v_vat),
            'PAYMENT_REF', NEW.payment_ref,
            'BENEFICIAIRE', coalesce(pa.account_holder, 'RISMA Technologies SASU'),
            'RIB', CASE WHEN pa.rib IS NOT NULL THEN
                     CASE WHEN pa.rib ~ '^[0-9]{24}$' THEN substr(pa.rib, 1, 3) || ' ' || substr(pa.rib, 4, 3) || ' ' || substr(pa.rib, 7, 16) || ' ' || substr(pa.rib, 23)
                          ELSE pa.rib END END,
            'BANQUE', CASE WHEN pa.rib IS NOT NULL THEN pa.bank_name END)));
      END IF;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
    RETURN NULL;
  END
  $$;
