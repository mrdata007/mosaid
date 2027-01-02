-- Payroll opens on the decision of Mosaid's owner, WITHOUT an accountant's signature (Boss, 2027-01-02:
-- "launch payroll", "no need for the accountant to sign"). REVIEW STOP: money, legal rates.
--
-- The gates stay as they are (a rate with no evidence still blocks: a 2028 row, or a corrected one, is not opened by
-- this migration). What changes is the evidence they accept: a row of legal_parameter_signoffs now says what it is.
--   * accountant: a registered accountant signed this exact rate (the only meaning until today, and the default);
--   * owner_decision: the owner of Mosaid opened the rate. No accountant checked it, and the row says so.
-- Both can exist for one rate, so a later real signature is recorded beside the decision and wins over it.
ALTER TABLE public.legal_parameter_signoffs
  ADD COLUMN kind text NOT NULL DEFAULT 'accountant' CHECK (kind IN ('accountant', 'owner_decision'));
ALTER TABLE public.legal_parameter_signoffs DROP CONSTRAINT legal_parameter_signoffs_pkey;
ALTER TABLE public.legal_parameter_signoffs ADD PRIMARY KEY (code, valid_from, kind);

-- Restated from 0951: the accountant's signature first, else the owner's decision.
CREATE OR REPLACE FUNCTION app.legal_parameter(p_code text, p_on date) RETURNS public.legal_parameters
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_parameter public.legal_parameters%ROWTYPE;
  BEGIN
    SELECT * INTO v_parameter
      FROM public.legal_parameters
      WHERE code = p_code AND daterange(valid_from, valid_to, '[]') @> p_on;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'parameter_missing';
    END IF;
    IF v_parameter.verified_at IS NULL THEN
      SELECT s.verified_by, s.verified_at, s.verified_doc
        INTO v_parameter.verified_by, v_parameter.verified_at, v_parameter.verified_doc
        FROM public.legal_parameter_signoffs s
        WHERE s.code = p_code AND s.valid_from = v_parameter.valid_from
        ORDER BY (s.kind = 'accountant') DESC
        LIMIT 1;
    END IF;
    RETURN v_parameter;
  END
  $$;

-- Restated from 0951: this function records an accountant's signature only, whatever the owner decided.
CREATE OR REPLACE FUNCTION app.admin_verify_legal_parameter(
  p_code text, p_valid_from date, p_verified_by text, p_verified_at timestamptz, p_verified_doc text
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_by text;
    v_at timestamptz;
    v_doc text;
  BEGIN
    SELECT verified_by, verified_at, verified_doc INTO v_by, v_at, v_doc
      FROM public.legal_parameters WHERE code = p_code AND valid_from = p_valid_from;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'parameter_missing';
    END IF;
    IF v_at IS NULL THEN
      INSERT INTO public.legal_parameter_signoffs (code, valid_from, kind, verified_by, verified_at, verified_doc)
        VALUES (p_code, p_valid_from, 'accountant', p_verified_by, p_verified_at, p_verified_doc)
        ON CONFLICT (code, valid_from, kind) DO NOTHING;
      IF FOUND THEN
        RETURN;
      END IF;
      SELECT verified_by, verified_at, verified_doc INTO STRICT v_by, v_at, v_doc
        FROM public.legal_parameter_signoffs
       WHERE code = p_code AND valid_from = p_valid_from AND kind = 'accountant';
    END IF;
    IF (v_by, v_at, v_doc) IS DISTINCT FROM (p_verified_by, p_verified_at, p_verified_doc) THEN
      RAISE EXCEPTION 'parameter_already_verified';
    END IF;
  END
  $$;

-- The decision itself: every payroll rate of 2026 and 2027, and nothing else (the Arabic words on cheques stay closed).
INSERT INTO public.legal_parameter_signoffs (code, valid_from, kind, verified_by, verified_at, verified_doc)
SELECT p.code, p.valid_from, 'owner_decision', 'Propriétaire de Mosaid (pas un expert-comptable)',
       TIMESTAMPTZ '2027-01-02 08:13:45+00',
       'Décision du propriétaire de Mosaid du 02/01/2027 : ouvrir la paie sans signature d''un expert-comptable. Taux non contrôlés par un expert-comptable.'
  FROM public.legal_parameters p
 WHERE p.code LIKE 'payroll.%' AND p.valid_from IN (DATE '2026-01-01', DATE '2027-01-01') AND p.verified_at IS NULL;
