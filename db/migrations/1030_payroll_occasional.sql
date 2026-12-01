-- W4-4: occasional outside workers (lead decision 2026-12-01, impacts doc C14: "a separate 'occasionnels 30 %' flow only
-- for outside individuals"). A private person who is NOT staff is paid for a one-off service; the payer withholds IR at a
-- flat rate on the gross, with no deduction, and pays it to the DGI.
--
-- LAW (read 2026-12-01 in the official text: Code général des impôts 2026, DGI, the PDF already cited by 0951):
--   * art. 58-II-C (p. 96): "Les rémunérations et les indemnités, occasionnelles ou non, ... versées par des entreprises
--     ou organismes à des personnes ne faisant pas partie de leur personnel salarié, sont passibles de la retenue à la
--     source aux taux prévus, selon le cas, aux 1° ou 2° de l'article 73-II-G ... appliquée sur le montant brut ... sans
--     aucune déduction." The 1° rate "ne dispense pas de la déclaration prévue à l'article 82" (not liberatory).
--   * art. 73-II-G-1° (p. 123): "30 % : pour les rémunérations, les indemnités occasionnelles ou non prévues à l'article
--     58-II-C ..., si elles sont versées à des personnes ne faisant pas partie du personnel permanent de l'employeur autre
--     que celui visé au 2° ci-après" (2° = doctors in clinics and teachers: NOT this flow).
--   The rate is the dated legal row payroll.occasional_withholding (2026 only, like every 0951 row: no carry-over into
--   2027 before the LF 2027 is read). Unsigned, like the 0951 rows: a draft can be made, confirming needs the
--   accountant's signature (app.legal_parameter_verified -> rate_unverified).
--
-- DATA (the payroll table rules of 0952: owner app_owner, RLS ENABLED and FORCED, no grant to app_user, the only policy
-- TO app_owner with the company, the payroll right, the company switch and NO AI channel or connector; every function
-- starts with app._payroll_guard; row audit masked; audit rows behind payroll.view):
--   * occasional_payees: name, CIN (unique in the company), address, the sealed RIB (0954 envelope, API side; the
--     database never sees the plain RIB; only the last four digits are read back).
--   * occasional_payments: date, gross, description, method, the rate used and the two amounts, status
--     brouillon -> valide (confirm, 1031) -> annule (reverse, 1031), or brouillon -> annule (discard). Never deleted.
--
-- SCOPE (Fable W4-4 review): art. 58-II-C covers salary-type income paid to people who are not staff. NOT this flow:
-- fees to independents / registered professionals / auto-entrepreneurs (art. 45 bis and their own regimes), doctors
-- in clinics and teachers (73-II-G-2°), artists' cachets (73-II-G-4°). The screen says so.
--
-- RIGHTS (reused, no new permission code): read payroll.view; payees, drafts, discard, RIB payroll.prepare;
-- confirm payroll.pay (1031); reverse: owner (1031).
--
-- ARITHMETIC (golden, the same as contract occasionalWithholding): withholding = round(gross * rate_bp / 10000) with
-- numeric round() = half away from zero, to the centime; net = gross - withholding. Integer centimes.
--
-- New functions only (nothing restated here): app._payroll_occasional_rate, app._payroll_occasional_amounts,
-- app.payroll_occasional_rate, app.payroll_occasional_payees_list, app.payroll_occasional_payee_save_once,
-- app.payroll_occasional_payee_rib_set_once, app.payroll_occasional_create_once, app.payroll_occasional_discard_once,
-- app.payroll_occasional_list, app.payroll_occasional_get, app.payroll_occasional_year.
-- The RIB key: app.payroll_rib_key (0954, payroll.prepare) is reused as is by the API.

-- ---------------------------------------------------------------------------------------------
-- 1. The legal row (official source, unsigned)
-- ---------------------------------------------------------------------------------------------
INSERT INTO public.legal_parameters (code, valid_from, valid_to, value, source_url, source_date)
VALUES ('payroll.occasional_withholding', DATE '2026-01-01', DATE '2026-12-31',
        '{"rate_bp":3000,"base":"gross_without_deduction","liberatory":false,"articles":"CGI art. 58-II-C, art. 73-II-G-1°","source_status":"confirmed"}'::jsonb,
        'https://www.finances.gov.ma/Publication/dgi/2025/CGI-2026-FR.pdf', DATE '2026-01-05');

-- ---------------------------------------------------------------------------------------------
-- 2. Payees
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.occasional_payees (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  full_name text NOT NULL CHECK (full_name = btrim(full_name) AND char_length(full_name) BETWEEN 1 AND 120),
  -- CIN or carte de séjour, capitals, no space (the contract normalises it).
  cin text NOT NULL CHECK (cin ~ '^[A-Z]{1,2}[0-9]{3,8}$'),
  address text NOT NULL CHECK (address = btrim(address) AND char_length(address) BETWEEN 1 AND 300),
  rib_key_id uuid,
  rib_enc bytea CHECK (
    octet_length(rib_enc) BETWEEN 44 AND 552 AND substring(rib_enc FROM 1 FOR 8) = decode('4d53445256310000', 'hex')
  ),
  rib_last4 text CHECK (rib_last4 ~ '^[0-9]{4}$'),
  rib_changed_at timestamptz,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, cin),
  FOREIGN KEY (company_id, rib_key_id) REFERENCES public.company_file_keys (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id),
  CHECK (num_nonnulls(rib_key_id, rib_enc, rib_last4, rib_changed_at) IN (0, 4))
);
ALTER TABLE public.occasional_payees OWNER TO app_owner;
ALTER TABLE public.occasional_payees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.occasional_payees FORCE ROW LEVEL SECURITY;
CREATE POLICY occasional_payees_company ON public.occasional_payees FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.view'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.prepare'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()));
REVOKE ALL ON public.occasional_payees FROM PUBLIC, app_user;
CREATE TRIGGER occasional_payees_no_delete BEFORE DELETE ON public.occasional_payees
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER occasional_payees_no_truncate BEFORE TRUNCATE ON public.occasional_payees
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.occasional_payees
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('cin', 'address', 'rib_enc', 'rib_last4');

-- ---------------------------------------------------------------------------------------------
-- 3. Payments
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.occasional_payments (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  payee_id uuid NOT NULL,
  paid_on date NOT NULL CHECK (paid_on >= DATE '2000-01-01'),
  description text NOT NULL CHECK (description = btrim(description) AND char_length(description) BETWEEN 1 AND 300),
  -- Virement only in v1 (Fable W4-4 review): a cheque must go through the cheque register (0991) or bank matching
  -- could book it twice; cash is a control account (app._ledger_is_control) and needs the cash-movement writer.
  method text NOT NULL CHECK (method = 'virement'),
  gross_centimes bigint NOT NULL CHECK (gross_centimes BETWEEN 1 AND 100000000),
  rate_bp integer NOT NULL CHECK (rate_bp BETWEEN 0 AND 10000),
  withholding_centimes bigint NOT NULL CHECK (withholding_centimes >= 0),
  net_centimes bigint NOT NULL CHECK (net_centimes >= 0),
  -- The legal row used (code payroll.occasional_withholding, this valid_from).
  rate_valid_from date NOT NULL,
  status text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon', 'valide', 'annule')),
  number text CHECK (number ~ '^OCC-[0-9]{4}-[0-9]{4,}$'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  confirmed_by uuid,
  confirmed_at timestamptz,
  ledger_entry_id uuid,
  cancelled_by uuid,
  cancelled_at timestamptz,
  cancel_reason text CHECK (cancel_reason IS NULL OR (cancel_reason = btrim(cancel_reason) AND char_length(cancel_reason) BETWEEN 1 AND 300)),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, payee_id) REFERENCES public.occasional_payees (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, confirmed_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, cancelled_by) REFERENCES public.memberships (company_id, user_id),
  -- The golden arithmetic, held by the row itself.
  CHECK (withholding_centimes = round(gross_centimes::numeric * rate_bp / 10000)::bigint),
  CHECK (net_centimes = gross_centimes - withholding_centimes),
  -- Confirmed together: number, who, when; a numbered payment was confirmed (valide, or annule by a reversal).
  CHECK ((confirmed_at IS NULL) = (confirmed_by IS NULL) AND (confirmed_at IS NULL) = (number IS NULL)),
  CHECK (status <> 'valide' OR (confirmed_at IS NOT NULL AND cancelled_at IS NULL)),
  CHECK (status <> 'brouillon' OR (confirmed_at IS NULL AND cancelled_at IS NULL)),
  CHECK (ledger_entry_id IS NULL OR confirmed_at IS NOT NULL),
  -- Cancelled together; a reversal (of a confirmed payment) carries its reason, a discarded draft none.
  CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL)),
  CHECK (status <> 'annule' OR cancelled_at IS NOT NULL),
  CHECK ((cancel_reason IS NOT NULL) = (status = 'annule' AND confirmed_at IS NOT NULL))
);
CREATE UNIQUE INDEX occasional_payments_number_uq ON public.occasional_payments (company_id, number) WHERE number IS NOT NULL;
CREATE INDEX occasional_payments_year ON public.occasional_payments (company_id, paid_on);
ALTER TABLE public.occasional_payments OWNER TO app_owner;
ALTER TABLE public.occasional_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.occasional_payments FORCE ROW LEVEL SECURITY;
-- Written by payroll.prepare (draft, discard) and payroll.pay (confirm); the owner (reverse) holds every right.
CREATE POLICY occasional_payments_company ON public.occasional_payments FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.view'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()))
  WITH CHECK (company_id = (SELECT app.current_company_id())
         AND ((SELECT app.has_permission('payroll.prepare')) OR (SELECT app.has_permission('payroll.pay')))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()));
REVOKE ALL ON public.occasional_payments FROM PUBLIC, app_user;
CREATE TRIGGER occasional_payments_no_delete BEFORE DELETE ON public.occasional_payments
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER occasional_payments_no_truncate BEFORE TRUNCATE ON public.occasional_payments
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.occasional_payments
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('gross_centimes', 'withholding_centimes', 'net_centimes', 'description');

-- History of these rows (masked) needs payroll.view on top of audit.view; the 0959 wall hides them from AI channels.
INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES
  ('occasional_payees', 'payroll.view'), ('occasional_payments', 'payroll.view');

-- ---------------------------------------------------------------------------------------------
-- 4. The rate and the golden arithmetic
-- ---------------------------------------------------------------------------------------------
-- The legal row for a payment date: parameter_missing when none; with p_signed, rate_unverified when not signed.
-- A rate outside 0..10000 basis points (or not a whole number) is parameter_invalid: never guessed.
CREATE FUNCTION app._payroll_occasional_rate(p_on date, p_signed boolean) RETURNS public.legal_parameters
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  v public.legal_parameters;
  v_bp numeric;
BEGIN
  IF p_on IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_signed THEN
    v := app.legal_parameter_verified('payroll.occasional_withholding', p_on);
  ELSE
    v := app.legal_parameter('payroll.occasional_withholding', p_on);
  END IF;
  IF jsonb_typeof(v.value -> 'rate_bp') IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION 'parameter_invalid';
  END IF;
  v_bp := (v.value ->> 'rate_bp')::numeric;
  IF v_bp <> trunc(v_bp) OR v_bp < 0 OR v_bp > 10000 THEN
    RAISE EXCEPTION 'parameter_invalid';
  END IF;
  RETURN v;
END $$;

-- (withholding, net) of a gross at a rate: round() of numeric is half away from zero.
CREATE FUNCTION app._payroll_occasional_amounts(p_gross bigint, p_rate_bp integer, OUT withholding bigint, OUT net bigint)
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
BEGIN
  IF p_gross IS NULL OR p_gross <= 0 OR p_rate_bp IS NULL OR p_rate_bp < 0 OR p_rate_bp > 10000 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  withholding := round(p_gross::numeric * p_rate_bp / 10000)::bigint;
  net := p_gross - withholding;
END $$;

ALTER FUNCTION app._payroll_occasional_rate(date, boolean) OWNER TO app_owner;
ALTER FUNCTION app._payroll_occasional_amounts(bigint, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_occasional_rate(date, boolean), app._payroll_occasional_amounts(bigint, integer)
  FROM PUBLIC, app_user;

-- The screen's preview of the rate for a date (payroll.view): the row, its source, signed or not.
CREATE FUNCTION app.payroll_occasional_rate(p_on date) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  v public.legal_parameters;
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  v := app._payroll_occasional_rate(p_on, false);
  RETURN jsonb_build_object('code', v.code, 'rate_bp', (v.value ->> 'rate_bp')::integer, 'valid_from', v.valid_from,
                            'valid_to', v.valid_to, 'source_url', v.source_url, 'source_date', v.source_date,
                            'verified', v.verified_at IS NOT NULL);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Payees: list, save, RIB
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.payroll_occasional_payees_list() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('id', p.id, 'full_name', p.full_name, 'cin', p.cin, 'address', p.address,
                                        'rib_last4', p.rib_last4, 'rib_changed_at', p.rib_changed_at, 'created_at', p.created_at)
                     ORDER BY lower(p.full_name), p.id)
      FROM public.occasional_payees p WHERE p.company_id = app.current_company_id()), '[]'::jsonb);
END $$;

-- p_payee NULL = a new payee. Same CIN as another payee of the company: duplicate_id_number.
CREATE FUNCTION app.payroll_occasional_payee_save_once(p_event uuid, p_payee uuid, p_full_name text, p_cin text, p_address text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'occasional_payee_save';
  h text;
  v uuid;
  v_name text := btrim(p_full_name);
  v_cin text := upper(regexp_replace(coalesce(p_cin, ''), '[[:space:].-]', '', 'g'));
  v_address text := btrim(p_address);
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF v_name IS NULL OR v_name = '' OR v_address IS NULL OR v_address = '' OR v_cin !~ '^[A-Z]{1,2}[0-9]{3,8}$' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_payee, v_name, v_cin, v_address)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  IF EXISTS (SELECT 1 FROM public.occasional_payees x WHERE x.company_id = c AND x.cin = v_cin AND x.id IS DISTINCT FROM p_payee) THEN
    RAISE EXCEPTION 'duplicate_id_number';
  END IF;
  BEGIN
    IF p_payee IS NULL THEN
      INSERT INTO public.occasional_payees (company_id, full_name, cin, address, created_by)
      VALUES (c, v_name, v_cin, v_address, app.current_user_id())
      RETURNING id INTO v;
    ELSE
      UPDATE public.occasional_payees x
         SET full_name = v_name, cin = v_cin, address = v_address, updated_at = now()
       WHERE x.company_id = c AND x.id = p_payee
      RETURNING x.id INTO v;
      IF v IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
  EXCEPTION
    WHEN unique_violation THEN RAISE EXCEPTION 'duplicate_id_number';
    WHEN check_violation THEN RAISE EXCEPTION 'invalid_input';
  END;
  RETURN app._event_end(p_event, k, h, v);
END $$;

-- The sealed RIB (the API's envelope with the company file key, context mosaid-occasional-rib-v1). Same checks as
-- app.employee_rib_set_once (0954): the fingerprint is the retry identity, the ciphertext never is.
CREATE FUNCTION app.payroll_occasional_payee_rib_set_once(
  p_event uuid, p_payee uuid, p_key_id uuid, p_rib_enc bytea, p_last4 text, p_fingerprint text
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'occasional_payee_rib_set';
  h text;
  v uuid;
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF p_payee IS NULL OR p_key_id IS NULL OR p_rib_enc IS NULL
     OR p_last4 IS NULL OR p_last4 !~ '^[0-9]{4}$' OR p_fingerprint IS NULL OR p_fingerprint !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_payee, p_last4, p_fingerprint)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.company_file_keys fk WHERE fk.company_id = c AND fk.id = p_key_id AND fk.retired_at IS NULL) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  BEGIN
    UPDATE public.occasional_payees x
       SET rib_key_id = p_key_id, rib_enc = p_rib_enc, rib_last4 = p_last4, rib_changed_at = now(), updated_at = now()
     WHERE x.company_id = c AND x.id = p_payee
    RETURNING x.id INTO v;
  EXCEPTION
    WHEN check_violation THEN RAISE EXCEPTION 'invalid_input';
  END;
  IF v IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  RETURN app._event_end(p_event, k, h, v);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Drafts: create, discard
-- ---------------------------------------------------------------------------------------------
-- The date is the payment's (never after today, Casablanca server date). The rate row of that date may be unsigned for
-- a draft; confirming reads it again signed (1031).
CREATE FUNCTION app.payroll_occasional_create_once(
  p_event uuid, p_payee uuid, p_paid_on date, p_gross bigint, p_description text, p_method text
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'occasional_payment_create';
  h text;
  v uuid;
  v_desc text := btrim(p_description);
  v_rate public.legal_parameters;
  v_bp integer;
  a record;
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF p_payee IS NULL OR p_paid_on IS NULL OR p_gross IS NULL OR p_gross < 1 OR p_gross > 100000000
     OR v_desc IS NULL OR v_desc = '' OR char_length(v_desc) > 300 OR p_method IS NULL OR p_method NOT IN ('virement', 'cheque') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  -- A cheque is a known method, refused in words until the cheque register (0991) carries it.
  IF p_method = 'cheque' THEN
    RAISE EXCEPTION 'occasional_cheque_unsupported';
  END IF;
  IF p_paid_on > app.today() OR p_paid_on < DATE '2000-01-01' THEN
    RAISE EXCEPTION 'invalid_date';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_payee, p_paid_on, p_gross, v_desc, p_method)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.occasional_payees x WHERE x.company_id = c AND x.id = p_payee) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  v_rate := app._payroll_occasional_rate(p_paid_on, false);
  v_bp := (v_rate.value ->> 'rate_bp')::integer;
  SELECT x.withholding, x.net INTO a FROM app._payroll_occasional_amounts(p_gross, v_bp) x;
  INSERT INTO public.occasional_payments (company_id, payee_id, paid_on, description, method, gross_centimes, rate_bp,
                                          withholding_centimes, net_centimes, rate_valid_from, created_by)
  VALUES (c, p_payee, p_paid_on, v_desc, p_method, p_gross, v_bp, a.withholding, a.net, v_rate.valid_from, app.current_user_id())
  RETURNING id INTO v;
  RETURN app._event_end(p_event, k, h, v);
END $$;

CREATE FUNCTION app.payroll_occasional_discard_once(p_event uuid, p_payment uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'occasional_payment_discard';
  h text;
  v uuid;
  v_status text;
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF p_payment IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_payment)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  SELECT x.status INTO v_status FROM public.occasional_payments x WHERE x.company_id = c AND x.id = p_payment FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  ELSIF v_status = 'annule' THEN
    RAISE EXCEPTION 'already_decided';
  ELSIF v_status <> 'brouillon' THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  UPDATE public.occasional_payments x
     SET status = 'annule', cancelled_by = app.current_user_id(), cancelled_at = now(), updated_at = now()
   WHERE x.company_id = c AND x.id = p_payment;
  RETURN app._event_end(p_event, k, h, p_payment);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Reads: the year's payments, one payment (voucher), the yearly list per payee
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app._payroll_occasional_row(p public.occasional_payments, p_name text) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  SELECT jsonb_build_object('id', p.id, 'payee_id', p.payee_id, 'payee_name', p_name, 'paid_on', p.paid_on,
                            'description', p.description, 'method', p.method, 'gross_centimes', p.gross_centimes,
                            'rate_bp', p.rate_bp, 'withholding_centimes', p.withholding_centimes, 'net_centimes', p.net_centimes,
                            'status', p.status, 'number', p.number, 'confirmed_at', p.confirmed_at, 'cancelled_at', p.cancelled_at)
$$;
ALTER FUNCTION app._payroll_occasional_row(public.occasional_payments, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_occasional_row(public.occasional_payments, text) FROM PUBLIC, app_user;

CREATE FUNCTION app.payroll_occasional_list(p_year integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  IF p_year IS NULL OR p_year < 2000 OR p_year > 2100 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(app._payroll_occasional_row(p, e.full_name) ORDER BY p.paid_on DESC, p.created_at DESC, p.id)
      FROM public.occasional_payments p
      JOIN public.occasional_payees e ON e.company_id = p.company_id AND e.id = p.payee_id
     WHERE p.company_id = app.current_company_id()
       AND p.paid_on BETWEEN make_date(p_year, 1, 1) AND make_date(p_year, 12, 31)), '[]'::jsonb);
END $$;

-- The payer's masthead printed on the voucher and the yearly list (the company's legal details, 0024).
CREATE FUNCTION app._payroll_occasional_company() RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  SELECT jsonb_build_object('name', coalesce(d.legal_name, co.name), 'ice', d.ice, 'tax_id', d.tax_id, 'rc', d.trade_register,
                            'address', d.address, 'city', d.city)
    FROM public.companies co LEFT JOIN public.company_legal_details d ON d.company_id = co.id
   WHERE co.id = app.current_company_id()
$$;
ALTER FUNCTION app._payroll_occasional_company() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_occasional_company() FROM PUBLIC, app_user;

CREATE FUNCTION app.payroll_occasional_get(p_payment uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  p public.occasional_payments;
  e public.occasional_payees;
  r public.legal_parameters;
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  SELECT * INTO p FROM public.occasional_payments x WHERE x.company_id = c AND x.id = p_payment;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT * INTO STRICT e FROM public.occasional_payees x WHERE x.company_id = c AND x.id = p.payee_id;
  SELECT * INTO STRICT r FROM public.legal_parameters x WHERE x.code = 'payroll.occasional_withholding' AND x.valid_from = p.rate_valid_from;
  RETURN app._payroll_occasional_row(p, e.full_name) || jsonb_build_object(
    'payee', jsonb_build_object('full_name', e.full_name, 'cin', e.cin, 'address', e.address, 'rib_last4', e.rib_last4),
    'company', app._payroll_occasional_company(),
    'rate', jsonb_build_object('code', r.code, 'valid_from', r.valid_from, 'source_url', r.source_url, 'source_date', r.source_date),
    'net_words_fr', app.amount_in_words(p.net_centimes),
    'created_at', p.created_at,
    'cancel_reason', p.cancel_reason);
END $$;

-- Confirmed payments (status valide) of the year by payment date, one row per payee: what the annual declaration needs;
-- with the payer's masthead for the printed list.
CREATE FUNCTION app.payroll_occasional_year(p_year integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  IF p_year IS NULL OR p_year < 2000 OR p_year > 2100 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  RETURN jsonb_build_object('company', app._payroll_occasional_company(), 'rows', coalesce((
    SELECT jsonb_agg(jsonb_build_object('payee_id', s.payee_id, 'full_name', e.full_name, 'cin', e.cin, 'address', e.address,
                                        'payments', s.n, 'gross_centimes', s.gross, 'withholding_centimes', s.withholding,
                                        'net_centimes', s.net)
                     ORDER BY lower(e.full_name), e.cin)
      FROM (SELECT p.payee_id, count(*)::integer AS n, sum(p.gross_centimes)::bigint AS gross,
                   sum(p.withholding_centimes)::bigint AS withholding, sum(p.net_centimes)::bigint AS net
              FROM public.occasional_payments p
             WHERE p.company_id = app.current_company_id() AND p.status = 'valide'
               AND p.paid_on BETWEEN make_date(p_year, 1, 1) AND make_date(p_year, 12, 31)
             GROUP BY p.payee_id) s
      JOIN public.occasional_payees e ON e.company_id = app.current_company_id() AND e.id = s.payee_id), '[]'::jsonb));
END $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Owners and grants
-- ---------------------------------------------------------------------------------------------
ALTER FUNCTION app.payroll_occasional_rate(date) OWNER TO app_owner;
ALTER FUNCTION app.payroll_occasional_payees_list() OWNER TO app_owner;
ALTER FUNCTION app.payroll_occasional_payee_save_once(uuid, uuid, text, text, text) OWNER TO app_owner;
ALTER FUNCTION app.payroll_occasional_payee_rib_set_once(uuid, uuid, uuid, bytea, text, text) OWNER TO app_owner;
ALTER FUNCTION app.payroll_occasional_create_once(uuid, uuid, date, bigint, text, text) OWNER TO app_owner;
ALTER FUNCTION app.payroll_occasional_discard_once(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.payroll_occasional_list(integer) OWNER TO app_owner;
ALTER FUNCTION app.payroll_occasional_get(uuid) OWNER TO app_owner;
ALTER FUNCTION app.payroll_occasional_year(integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_occasional_rate(date), app.payroll_occasional_payees_list(),
  app.payroll_occasional_payee_save_once(uuid, uuid, text, text, text),
  app.payroll_occasional_payee_rib_set_once(uuid, uuid, uuid, bytea, text, text),
  app.payroll_occasional_create_once(uuid, uuid, date, bigint, text, text), app.payroll_occasional_discard_once(uuid, uuid),
  app.payroll_occasional_list(integer), app.payroll_occasional_get(uuid), app.payroll_occasional_year(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payroll_occasional_rate(date), app.payroll_occasional_payees_list(),
  app.payroll_occasional_payee_save_once(uuid, uuid, text, text, text),
  app.payroll_occasional_payee_rib_set_once(uuid, uuid, uuid, bytea, text, text),
  app.payroll_occasional_create_once(uuid, uuid, date, bigint, text, text), app.payroll_occasional_discard_once(uuid, uuid),
  app.payroll_occasional_list(integer), app.payroll_occasional_get(uuid), app.payroll_occasional_year(integer) TO app_user;
