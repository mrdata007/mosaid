-- Global legal figures. The admin CLI supplies dated rows; this migration seeds none.
-- A singleton text range gives GiST an exact code match without an extension.
CREATE TYPE app.legal_parameter_code_range AS RANGE (subtype = text, collation = "C");
ALTER TYPE app.legal_parameter_code_range OWNER TO app_owner;

CREATE TABLE public.legal_parameters (
  code text NOT NULL CHECK (code = btrim(code) AND code <> ''),
  valid_from date NOT NULL,
  valid_to date,
  value jsonb NOT NULL,
  source_url text NOT NULL CHECK (btrim(source_url) <> ''),
  source_date date NOT NULL CHECK (isfinite(source_date)),
  verified_by text,
  verified_at timestamptz,
  verified_doc text,
  PRIMARY KEY (code, valid_from),
  CHECK (isfinite(valid_from) AND (valid_to IS NULL OR (isfinite(valid_to) AND valid_to >= valid_from))),
  CHECK (
    num_nonnulls(verified_by, verified_at, verified_doc) = 0
    OR (
      num_nonnulls(verified_by, verified_at, verified_doc) = 3
      AND btrim(verified_by) <> '' AND isfinite(verified_at) AND btrim(verified_doc) <> ''
    )
  ),
  -- Both dates are inclusive. A NULL end covers all later dates for that code.
  CONSTRAINT legal_parameters_no_overlap EXCLUDE USING gist (
    app.legal_parameter_code_range(code, code, '[]') WITH &&,
    daterange(valid_from, valid_to, '[]') WITH &&
  )
);

ALTER TABLE public.legal_parameters OWNER TO app_owner;
ALTER TABLE public.legal_parameters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.legal_parameters FROM PUBLIC, app_user;

CREATE TRIGGER legal_parameters_immutable
  BEFORE UPDATE OR DELETE ON public.legal_parameters
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER legal_parameters_no_truncate
  BEFORE TRUNCATE ON public.legal_parameters
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();

CREATE FUNCTION app.legal_parameter(p_code text, p_on date) RETURNS public.legal_parameters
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
    RETURN v_parameter;
  END
  $$;

CREATE FUNCTION app.legal_parameter_verified(p_code text, p_on date) RETURNS public.legal_parameters
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_parameter public.legal_parameters%ROWTYPE := app.legal_parameter(p_code, p_on);
  BEGIN
    IF v_parameter.verified_at IS NULL THEN
      RAISE EXCEPTION 'rate_unverified';
    END IF;
    RETURN v_parameter;
  END
  $$;

CREATE FUNCTION app.admin_set_legal_parameter(
  p_code text, p_valid_from date, p_valid_to date, p_value jsonb, p_source_url text, p_source_date date,
  p_verified_by text, p_verified_at timestamptz, p_verified_doc text
) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    INSERT INTO public.legal_parameters
      (code, valid_from, valid_to, value, source_url, source_date, verified_by, verified_at, verified_doc)
    VALUES
      (p_code, p_valid_from, p_valid_to, p_value, p_source_url, p_source_date, p_verified_by, p_verified_at, p_verified_doc)
  $$;

ALTER FUNCTION app.legal_parameter(text, date) OWNER TO app_owner;
ALTER FUNCTION app.legal_parameter_verified(text, date) OWNER TO app_owner;
ALTER FUNCTION app.admin_set_legal_parameter(text, date, date, jsonb, text, date, text, timestamptz, text) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.legal_parameter(text, date), app.legal_parameter_verified(text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.legal_parameter(text, date), app.legal_parameter_verified(text, date) TO app_user;
REVOKE EXECUTE ON FUNCTION app.admin_set_legal_parameter(text, date, date, jsonb, text, date, text, timestamptz, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.admin_set_legal_parameter(text, date, date, jsonb, text, date, text, timestamptz, text) TO CURRENT_USER;
