-- CNSS e-BDS, file exchange mode (Damancom EDI): the month's préétabli and what the BDS file is built from.
-- Spec: docs/superpowers/specs/2026-12-01-cnss-ebds-edi.md, read from the official "Cahier des charges relatif à la
-- réalisation des déclarations des salaires en Mode Echange de Fichiers" (CNSS, version 2, February 2006).
--
-- The BDS repeats every line of the préétabli the CNSS gives the company (AFFEBDS_<affiliate>_<period>.txt: A00 nature,
-- A01 header, one A02 per insured person, A03 recap) and adds what the posted payslips say. So the préétabli is kept as
-- the CNSS wrote it, line by line (260 characters each, one character per byte of the file: the API and the web read it
-- as latin1), and the file itself is written by the API (contract planBds) from app.payroll_cnss_month.
--
-- DATA (the payroll table rules of 0952 / 1030: owner app_owner, RLS ENABLED and FORCED, nothing granted to app_user,
-- one policy TO app_owner with the company, a payroll right, the company switch and NO AI channel; every function
-- starts with app._payroll_guard; never updated, never deleted; row audit masked; audit rows behind payroll.view):
--   * cnss_preetablis: one row per uploaded file (company, month, affiliation number, transfer id, A00 / A01 / A03 as
--     received, file name, sha256, who and when). A newer upload of the same month is the one the BDS uses; older
--     ones stay (history).
--   * cnss_preetabli_lines: its A02 lines, in file order, with the 9-digit CNSS number they carry (the match key).
--   * pay_declarations (architecture §3.2): one row per BDS file handed out (kind cnss_bds, sha256 of the bytes, who,
--     when). The stored préétabli sha256 is the hash of the ORIGINAL file bytes (the upload route computes it).
--
-- RIGHTS (reused, no new permission code): import payroll.prepare; read and record a download payroll.view.
--
-- MATCHING: an employee is the préétabli person whose number equals app._cnss_insured_of(employees.cnss_number) (digits
-- only, left-padded to 9: the same rule as contract cnssInsuredOf).
--
-- New functions only (nothing restated): app._cnss_insured_of, app._cnss_affiliate_of,
-- app.payroll_cnss_preetabli_import_once, app.payroll_cnss_month, app.payroll_cnss_bds_record.

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.cnss_preetablis (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  year smallint NOT NULL CHECK (year BETWEEN 2000 AND 2200),
  month smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  affiliate text NOT NULL CHECK (affiliate ~ '^[0-9]{7}$'),
  transfer_id text NOT NULL CHECK (transfer_id ~ '^[0-9]{14}$'),
  file_name text NOT NULL CHECK (file_name = btrim(file_name) AND char_length(file_name) BETWEEN 1 AND 200),
  a00 text NOT NULL CHECK (char_length(a00) = 260 AND left(a00, 3) = 'A00' AND substr(a00, 4, 14) = transfer_id),
  a01 text NOT NULL CHECK (char_length(a01) = 260 AND left(a01, 3) = 'A01' AND substr(a01, 4, 7) = affiliate
                           AND substr(a01, 11, 6) = lpad(year::text, 4, '0') || lpad(month::text, 2, '0')),
  a03 text NOT NULL CHECK (char_length(a03) = 260 AND left(a03, 3) = 'A03'),
  persons integer NOT NULL CHECK (persons >= 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by uuid NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, uploaded_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX cnss_preetablis_month ON public.cnss_preetablis (company_id, year, month, uploaded_at DESC);
ALTER TABLE public.cnss_preetablis OWNER TO app_owner;
ALTER TABLE public.cnss_preetablis ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cnss_preetablis FORCE ROW LEVEL SECURITY;
CREATE POLICY cnss_preetablis_company ON public.cnss_preetablis FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.view'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.prepare'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()));
REVOKE ALL ON public.cnss_preetablis FROM PUBLIC, app_user;
CREATE TRIGGER cnss_preetablis_immutable BEFORE UPDATE OR DELETE ON public.cnss_preetablis
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER cnss_preetablis_no_truncate BEFORE TRUNCATE ON public.cnss_preetablis
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.cnss_preetablis
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('a03');

CREATE TABLE public.cnss_preetabli_lines (
  company_id uuid NOT NULL,
  preetabli_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= 1),
  cnss_number text NOT NULL CHECK (cnss_number ~ '^[0-9]{9}$'),
  line text NOT NULL CHECK (char_length(line) = 260 AND left(line, 3) = 'A02' AND substr(line, 17, 9) = cnss_number),
  PRIMARY KEY (company_id, preetabli_id, position),
  UNIQUE (company_id, preetabli_id, cnss_number),
  FOREIGN KEY (company_id, preetabli_id) REFERENCES public.cnss_preetablis (company_id, id)
);
ALTER TABLE public.cnss_preetabli_lines OWNER TO app_owner;
ALTER TABLE public.cnss_preetabli_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cnss_preetabli_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY cnss_preetabli_lines_company ON public.cnss_preetabli_lines FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.view'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.prepare'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()));
REVOKE ALL ON public.cnss_preetabli_lines FROM PUBLIC, app_user;
CREATE TRIGGER cnss_preetabli_lines_immutable BEFORE UPDATE OR DELETE ON public.cnss_preetabli_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER cnss_preetabli_lines_no_truncate BEFORE TRUNCATE ON public.cnss_preetabli_lines
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.cnss_preetabli_lines
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('cnss_number', 'line');

INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES
  ('cnss_preetablis', 'payroll.view'), ('cnss_preetabli_lines', 'payroll.view');

-- ---------------------------------------------------------------------------------------------
-- 2. Number rules (pure, the same as contract cnssInsuredOf / cnssAffiliateOf)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app._cnss_insured_of(p text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  SELECT CASE WHEN s ~ '^[0-9]{1,9}$' THEN lpad(s, 9, '0') END
    FROM (SELECT regexp_replace(coalesce(p, ''), '[[:space:]./-]', '', 'g') AS s) x
$$;
CREATE FUNCTION app._cnss_affiliate_of(p text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  SELECT CASE WHEN s ~ '^[0-9]{1,7}$' THEN lpad(s, 7, '0') END
    FROM (SELECT regexp_replace(coalesce(p, ''), '[[:space:]./-]', '', 'g') AS s) x
$$;
ALTER FUNCTION app._cnss_insured_of(text) OWNER TO app_owner;
ALTER FUNCTION app._cnss_affiliate_of(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cnss_insured_of(text), app._cnss_affiliate_of(text) FROM PUBLIC, app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. Import (payroll.prepare)
-- ---------------------------------------------------------------------------------------------
-- p_lines: every line of the file, each exactly 260 characters (the web cuts and pads with contract parsePreetabli; the
-- rules are checked again here). Refusals, in this order:
--   cnss_preetabli_invalid (DETAIL 'line N'): not A00, A01, A02 ..., A03; a line not 260 characters of tab / U+0020 ..
--     U+00FF; a number field not digits; an A02 / A03 of another affiliate or period than A01; A02 not ascending by
--     number (or twice the same); A03 count or totals (children, AF due, AF to deduct, net AF, sum of numbers) not the
--     sums of the A02 lines.
--   cnss_preetabli_other_month: A01's period is not the month asked for.
--   cnss_company_number_missing: the company has no CNSS number (Paramètres, legal details).
--   cnss_preetabli_other_affiliate: A01's affiliation number is not the company's.
CREATE FUNCTION app.payroll_cnss_preetabli_import_once(
  p_event uuid, p_year integer, p_month integer, p_file_name text, p_sha256 text, p_lines text[]
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'cnss_preetabli_import';
  h text;
  v uuid;
  v_name text := btrim(p_file_name);
  n integer := coalesce(array_length(p_lines, 1), 0);
  v_a00 text;
  v_a01 text;
  v_a03 text;
  v_aff text;
  v_per text;
  v_company text;
  l text;
  v_prev text := '';
  s_children bigint := 0;
  s_pay bigint := 0;
  s_deduct bigint := 0;
  s_net bigint := 0;
  s_numbers numeric := 0;
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF p_event IS NULL OR p_year IS NULL OR p_year < 2000 OR p_year > 2100 OR p_month IS NULL OR p_month < 1 OR p_month > 12
     OR v_name IS NULL OR v_name = '' OR char_length(v_name) > 200 OR n < 3 OR n > 3000 OR array_ndims(p_lines) <> 1
     OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  FOR i IN 1 .. n LOOP
    l := p_lines[i];
    IF l IS NULL OR char_length(l) <> 260 OR l !~ '^[\t -ÿ]*$' THEN
      RAISE EXCEPTION 'cnss_preetabli_invalid' USING DETAIL = 'line ' || i;
    END IF;
  END LOOP;
  v_a00 := p_lines[1];
  v_a01 := p_lines[2];
  v_a03 := p_lines[n];
  IF left(v_a00, 3) <> 'A00' OR substr(v_a00, 18, 2) <> 'A0' OR substr(v_a00, 4, 14) !~ '^[0-9]{14}$' THEN
    RAISE EXCEPTION 'cnss_preetabli_invalid' USING DETAIL = 'line 1';
  END IF;
  IF left(v_a01, 3) <> 'A01' OR substr(v_a01, 4, 7) !~ '^[0-9]{7}$' OR substr(v_a01, 11, 6) !~ '^[0-9]{4}(0[1-9]|1[0-2])$'
     OR substr(v_a01, 243, 2) !~ '^[0-9]{2}$' OR substr(v_a01, 245, 8) !~ '^[0-9]{8}$' OR substr(v_a01, 253, 8) !~ '^[0-9]{8}$' THEN
    RAISE EXCEPTION 'cnss_preetabli_invalid' USING DETAIL = 'line 2';
  END IF;
  v_aff := substr(v_a01, 4, 7);
  v_per := substr(v_a01, 11, 6);
  FOR i IN 3 .. n - 1 LOOP
    l := p_lines[i];
    IF left(l, 3) <> 'A02' OR substr(l, 4, 7) <> v_aff OR substr(l, 11, 6) <> v_per OR substr(l, 17, 9) !~ '^[0-9]{9}$'
       OR substr(l, 86, 20) !~ '^[0-9]{20}$' OR substr(l, 17, 9) <= v_prev THEN
      RAISE EXCEPTION 'cnss_preetabli_invalid' USING DETAIL = 'line ' || i;
    END IF;
    v_prev := substr(l, 17, 9);
    s_children := s_children + substr(l, 86, 2)::bigint;
    s_pay := s_pay + substr(l, 88, 6)::bigint;
    s_deduct := s_deduct + substr(l, 94, 6)::bigint;
    s_net := s_net + substr(l, 100, 6)::bigint;
    s_numbers := s_numbers + substr(l, 17, 9)::numeric;
  END LOOP;
  IF left(v_a03, 3) <> 'A03' OR substr(v_a03, 4, 7) <> v_aff OR substr(v_a03, 11, 6) <> v_per OR substr(v_a03, 17, 63) !~ '^[0-9]{63}$'
     OR substr(v_a03, 17, 6)::bigint <> n - 3 OR substr(v_a03, 23, 6)::bigint <> s_children OR substr(v_a03, 29, 12)::bigint <> s_pay
     OR substr(v_a03, 41, 12)::bigint <> s_deduct OR substr(v_a03, 53, 12)::bigint <> s_net OR substr(v_a03, 65, 15)::numeric <> s_numbers THEN
    RAISE EXCEPTION 'cnss_preetabli_invalid' USING DETAIL = 'line ' || n;
  END IF;
  IF v_per <> lpad(p_year::text, 4, '0') || lpad(p_month::text, 2, '0') THEN
    RAISE EXCEPTION 'cnss_preetabli_other_month';
  END IF;
  SELECT d.cnss_number INTO v_company FROM public.company_legal_details d WHERE d.company_id = c;
  IF v_company IS NULL OR btrim(v_company) = '' THEN
    RAISE EXCEPTION 'cnss_company_number_missing';
  END IF;
  IF app._cnss_affiliate_of(v_company) IS DISTINCT FROM v_aff THEN
    RAISE EXCEPTION 'cnss_preetabli_other_affiliate';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_year, p_month, v_name, p_sha256, to_jsonb(p_lines))::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  INSERT INTO public.cnss_preetablis (company_id, year, month, affiliate, transfer_id, file_name, a00, a01, a03, persons, sha256,
                                      uploaded_by)
  VALUES (c, p_year, p_month, v_aff, substr(v_a00, 4, 14), v_name, v_a00, v_a01, v_a03, n - 3,
          p_sha256, app.current_user_id())
  RETURNING id INTO v;
  INSERT INTO public.cnss_preetabli_lines (company_id, preetabli_id, position, cnss_number, line)
  SELECT c, v, x.pos::integer - 2, substr(x.line, 17, 9), x.line
    FROM unnest(p_lines) WITH ORDINALITY AS x(line, pos)
   WHERE x.pos BETWEEN 3 AND n - 1;
  RETURN app._event_end(p_event, k, h, v);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 4. The month (payroll.view): what the BDS is built from
-- ---------------------------------------------------------------------------------------------
-- people: every employee with a posted payslip of the month (payslip valide, run valide), plus every employee whose
-- CNSS number is on the month's latest préétabli (paid or not: one who left is declared SO). Per person: the number of
-- posted payslips, whether all of them are under the CNSS (1011 C23: 'cnss_subject': 0 when not), declared days, the
-- real CNSS gross (totals.cnss_gross_centimes, never capped) and the capped base (cnss_base_centimes), summed.
-- posted: the same sums over the payslips of the people under the CNSS, counted on their own (the file's totals must
-- equal them). runs: posted (valide) and still open (brouillon, verifie). ceiling: payroll.cnss_capped of the month.
CREATE FUNCTION app.payroll_cnss_month(p_year integer, p_month integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  v_pre public.cnss_preetablis;
  v_found boolean;
  v_lines jsonb;
  v_people jsonb;
  v_posted jsonb;
  v_runs record;
  v_ceiling bigint;
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  IF p_year IS NULL OR p_year < 2000 OR p_year > 2100 OR p_month IS NULL OR p_month < 1 OR p_month > 12 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  SELECT * INTO v_pre FROM public.cnss_preetablis x
   WHERE x.company_id = c AND x.year = p_year AND x.month = p_month
   ORDER BY x.uploaded_at DESC, x.id DESC LIMIT 1;
  v_found := FOUND;
  IF v_found THEN
    SELECT jsonb_build_array(v_pre.a00, v_pre.a01)
           || coalesce((SELECT jsonb_agg(l.line ORDER BY l.position) FROM public.cnss_preetabli_lines l
                         WHERE l.company_id = c AND l.preetabli_id = v_pre.id), '[]'::jsonb)
           || jsonb_build_array(v_pre.a03)
      INTO v_lines;
  END IF;

  WITH slips AS (
    SELECT p.employee_id, count(*)::integer AS n,
           bool_and(coalesce((p.totals ->> 'cnss_subject')::numeric, 1) <> 0) AS subject,
           sum(p.days_declared)::bigint AS days,
           sum((p.totals ->> 'cnss_gross_centimes')::bigint)::bigint AS real,
           sum(p.cnss_base_centimes)::bigint AS capped
      FROM public.payslips p
      JOIN public.pay_runs r ON r.company_id = p.company_id AND r.id = p.run_id
     WHERE p.company_id = c AND p.year = p_year AND p.month = p_month AND p.status = 'valide' AND r.status = 'valide'
     GROUP BY p.employee_id),
  pre AS (
    SELECT l.cnss_number FROM public.cnss_preetabli_lines l
     WHERE v_found AND l.company_id = c AND l.preetabli_id = v_pre.id)
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'employee_id', e.id, 'name', e.display_name, 'cnss_number', e.cnss_number, 'left_on', e.left_on,
           'payslips', coalesce(s.n, 0), 'subject', coalesce(s.subject, true), 'days', coalesce(s.days, 0),
           'real_centimes', coalesce(s.real, 0), 'capped_centimes', coalesce(s.capped, 0))
           ORDER BY lower(e.display_name), e.id), '[]'::jsonb)
    INTO v_people
    FROM public.employees e
    LEFT JOIN slips s ON s.employee_id = e.id
   WHERE e.company_id = c
     AND (s.employee_id IS NOT NULL OR app._cnss_insured_of(e.cnss_number) IN (SELECT pre.cnss_number FROM pre));

  SELECT jsonb_build_object('payslips', count(*), 'days', coalesce(sum(p.days_declared), 0),
                            'real_centimes', coalesce(sum((p.totals ->> 'cnss_gross_centimes')::bigint), 0),
                            'capped_centimes', coalesce(sum(p.cnss_base_centimes), 0))
    INTO v_posted
    FROM public.payslips p
    JOIN public.pay_runs r ON r.company_id = p.company_id AND r.id = p.run_id
   WHERE p.company_id = c AND p.year = p_year AND p.month = p_month AND p.status = 'valide' AND r.status = 'valide'
     AND coalesce((p.totals ->> 'cnss_subject')::numeric, 1) <> 0;

  SELECT count(*) FILTER (WHERE r.status = 'valide')::integer AS posted,
         count(*) FILTER (WHERE r.status IN ('brouillon', 'verifie'))::integer AS open
    INTO v_runs
    FROM public.pay_runs r
   WHERE r.company_id = c AND r.year = p_year AND r.month = p_month;

  SELECT (x.value ->> 'monthly_ceiling_centimes')::bigint INTO v_ceiling
    FROM public.legal_parameters x
   WHERE x.code = 'payroll.cnss_capped' AND daterange(x.valid_from, x.valid_to, '[]') @> make_date(p_year, p_month, 1);

  RETURN jsonb_build_object(
    'year', p_year, 'month', p_month,
    'company_affiliate', (SELECT d.cnss_number FROM public.company_legal_details d WHERE d.company_id = c),
    'preetabli', CASE WHEN v_found THEN jsonb_build_object(
      'id', v_pre.id, 'file_name', v_pre.file_name, 'uploaded_at', v_pre.uploaded_at, 'transfer_id', v_pre.transfer_id,
      'due_date', substr(v_pre.a01, 253, 8), 'lines', v_lines) END,
    'people', v_people,
    'posted_runs', v_runs.posted, 'open_runs', v_runs.open,
    'posted', v_posted,
    'ceiling_centimes', v_ceiling);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 4b. Declarations handed out (architecture §3.2 pay_declarations; C9 adds its kinds to the CHECK)
-- ---------------------------------------------------------------------------------------------
-- One row per BDS file the API wrote for the caller (POST /v1/payroll/cnss/bds): the sha256 and size of the bytes, the
-- préétabli used, who and when. Same payroll table rules; written with payroll.view (the right that downloads).
CREATE TABLE public.pay_declarations (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('cnss_bds')),
  year smallint NOT NULL CHECK (year BETWEEN 2000 AND 2200),
  month smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  preetabli_id uuid,
  file_name text NOT NULL CHECK (file_name ~ '^DS_[0-9]{7}_[0-9]{6}\.txt$'),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  bytes integer NOT NULL CHECK (bytes >= 1),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, preetabli_id) REFERENCES public.cnss_preetablis (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id),
  CHECK (kind <> 'cnss_bds' OR preetabli_id IS NOT NULL)
);
CREATE INDEX pay_declarations_month ON public.pay_declarations (company_id, kind, year, month, created_at DESC);
ALTER TABLE public.pay_declarations OWNER TO app_owner;
ALTER TABLE public.pay_declarations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_declarations FORCE ROW LEVEL SECURITY;
CREATE POLICY pay_declarations_company ON public.pay_declarations FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.view'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.view'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()));
REVOKE ALL ON public.pay_declarations FROM PUBLIC, app_user;
CREATE TRIGGER pay_declarations_immutable BEFORE UPDATE OR DELETE ON public.pay_declarations
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER pay_declarations_no_truncate BEFORE TRUNCATE ON public.pay_declarations
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.pay_declarations
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('sha256');
INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES ('pay_declarations', 'payroll.view');

CREATE FUNCTION app.payroll_cnss_bds_record(
  p_year integer, p_month integer, p_preetabli uuid, p_file_name text, p_sha256 text, p_bytes integer
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  v uuid;
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  IF p_year IS NULL OR p_year < 2000 OR p_year > 2100 OR p_month IS NULL OR p_month < 1 OR p_month > 12 OR p_preetabli IS NULL
     OR p_file_name IS NULL OR p_file_name !~ '^DS_[0-9]{7}_[0-9]{6}\.txt$' OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$'
     OR p_bytes IS NULL OR p_bytes < 1 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cnss_preetablis x
                  WHERE x.company_id = c AND x.id = p_preetabli AND x.year = p_year AND x.month = p_month) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  INSERT INTO public.pay_declarations (company_id, kind, year, month, preetabli_id, file_name, sha256, bytes, created_by)
  VALUES (c, 'cnss_bds', p_year, p_month, p_preetabli, p_file_name, p_sha256, p_bytes, app.current_user_id())
  RETURNING id INTO v;
  RETURN v;
END $$;
ALTER FUNCTION app.payroll_cnss_bds_record(integer, integer, uuid, text, text, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_cnss_bds_record(integer, integer, uuid, text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payroll_cnss_bds_record(integer, integer, uuid, text, text, integer) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 5. Owners and grants
-- ---------------------------------------------------------------------------------------------
ALTER FUNCTION app.payroll_cnss_preetabli_import_once(uuid, integer, integer, text, text, text[]) OWNER TO app_owner;
ALTER FUNCTION app.payroll_cnss_month(integer, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_cnss_preetabli_import_once(uuid, integer, integer, text, text, text[]),
  app.payroll_cnss_month(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payroll_cnss_preetabli_import_once(uuid, integer, integer, text, text, text[]),
  app.payroll_cnss_month(integer, integer) TO app_user;
