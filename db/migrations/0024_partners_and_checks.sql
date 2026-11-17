-- 0024: customers, suppliers, company legal details, VAT rates and the Checker gate
-- (Plan 3 Task 6, design D6).
--
-- 1. jsonb helpers (internal): every jsonb parameter of the commercial functions has a fixed key
--    list; an unknown key or a value of the wrong type -> invalid_event (Global Constraints).
-- 2. app.is_valid_ice: THE ONE HOME OF THE ICE SHAPE. 15 digits, nothing else checked
--    [Verify with the accountant / official source: check digit, leading zeros]. Used by the write
--    functions (invalid_ice), never by a CHECK constraint, so changing the rule is one function.
-- 3. text_checks: one row per VERSION of a text subject (company_legal, customer, supplier,
--    invoice). Each subject has a revision counter; a change to its legal / text fields bumps it and
--    opens a `waiting` check (an older waiting one becomes `superseded`). Approval is per revision.
--    Who requested and who decided are both kept; self-approval is NOT blocked [Call: small pilot].
--    The snapshot is what was asked to be approved.
-- 4. company_legal_details (one row per company, every column text and nullable — which ones an
--    invoice needs is Task 10 [Verify]); every column is "legal": any change bumps legal_rev.
--    app.set_company_legal_details (company.edit). Readable by every member (it is printed on
--    every document).
-- 5. vat_rates: the company's own list (rate in basis points 0..10000). NO RATE IS SEEDED: the
--    accountant fills it [Verify]. app.set_vat_rate (company.edit). Readable by every member.
-- 6. customers / suppliers (same shape). Legal fields (bump legal_rev, open a check): legal_name,
--    ice, tax_id, address, city, is_company. Name, photo, phone, payment terms and active do not.
--    ICE unique per company and table (a firm may be both customer and supplier). SELECT
--    partners.view; written only through app.create_ / app.update_customer|supplier (partners.edit).
--    Supplier checks open and are listed but block nothing in this plan [Call].
-- 7. Permissions partners.view, partners.edit, text.check (+ template rows); audit on the five
--    tables.
--
-- Error codes used: invalid_event, invalid_ice, duplicate_partner, invalid_amount, not_found,
-- already_decided, forbidden_role.

-- ---------------------------------------------------------------------------------------------
-- 1. Permissions and templates
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES
  ('partners.view', '{}', false),
  ('partners.edit', '{partners.view}', false),
  ('text.check',    '{partners.view}', false);

INSERT INTO public.template_role_permissions (template_key, permission_code) VALUES
  ('admin',   'partners.view'),
  ('admin',   'partners.edit'),
  ('office',  'partners.view'),
  ('office',  'partners.edit'),
  ('checker', 'partners.view'),
  ('checker', 'text.check');

-- ---------------------------------------------------------------------------------------------
-- 2. jsonb helpers (internal, not granted)
-- ---------------------------------------------------------------------------------------------

-- p_obj must be a json object whose keys are all in p_allowed.
CREATE FUNCTION app._json_keys(p_obj jsonb, p_allowed text[]) RETURNS void
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_obj IS NULL OR jsonb_typeof(p_obj) <> 'object' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_obj) k WHERE NOT (k = ANY (p_allowed))) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END
  $$;

-- p must be a json array (of anything); NULL -> invalid_event.
CREATE FUNCTION app._json_array(p jsonb) RETURNS void
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p IS NULL OR jsonb_typeof(p) <> 'array' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END
  $$;

-- Typed getters: a missing key or json null -> NULL; any other type -> invalid_event.
-- Text is trimmed; a blank string -> NULL.
CREATE FUNCTION app._j_text(p jsonb, k text) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p -> k IS NULL OR jsonb_typeof(p -> k) = 'null' THEN
      RETURN NULL;
    END IF;
    IF jsonb_typeof(p -> k) <> 'string' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN nullif(btrim(p ->> k), '');
  END
  $$;

CREATE FUNCTION app._j_uuid(p jsonb, k text) RETURNS uuid
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s text;
  BEGIN
    s := app._j_text(p, k);
    IF s IS NULL THEN
      RETURN NULL;
    END IF;
    BEGIN
      RETURN s::uuid;
    EXCEPTION WHEN data_exception THEN
      RAISE EXCEPTION 'invalid_event';
    END;
  END
  $$;

CREATE FUNCTION app._j_date(p jsonb, k text) RETURNS date
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s text;
  BEGIN
    s := app._j_text(p, k);
    IF s IS NULL THEN
      RETURN NULL;
    END IF;
    IF s !~ '^\d{4}-\d{2}-\d{2}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      RETURN s::date;
    EXCEPTION WHEN data_exception THEN
      RAISE EXCEPTION 'invalid_event';
    END;
  END
  $$;

CREATE FUNCTION app._j_num(p jsonb, k text) RETURNS numeric
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p -> k IS NULL OR jsonb_typeof(p -> k) = 'null' THEN
      RETURN NULL;
    END IF;
    IF jsonb_typeof(p -> k) <> 'number' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN (p ->> k)::numeric;
  END
  $$;

-- A whole number that fits bigint.
CREATE FUNCTION app._j_bigint(p jsonb, k text) RETURNS bigint
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v numeric;
  BEGIN
    v := app._j_num(p, k);
    IF v IS NULL THEN
      RETURN NULL;
    END IF;
    IF v <> trunc(v) OR abs(v) > 9223372036854775807 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN v::bigint;
  END
  $$;

CREATE FUNCTION app._j_int(p jsonb, k text) RETURNS integer
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v bigint;
  BEGIN
    v := app._j_bigint(p, k);
    IF v IS NULL THEN
      RETURN NULL;
    END IF;
    IF abs(v) > 2147483647 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN v::integer;
  END
  $$;

CREATE FUNCTION app._j_bool(p jsonb, k text) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p -> k IS NULL OR jsonb_typeof(p -> k) = 'null' THEN
      RETURN NULL;
    END IF;
    IF jsonb_typeof(p -> k) <> 'boolean' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN (p ->> k)::boolean;
  END
  $$;

ALTER FUNCTION app._json_keys(jsonb, text[]) OWNER TO app_owner;
ALTER FUNCTION app._json_array(jsonb) OWNER TO app_owner;
ALTER FUNCTION app._j_text(jsonb, text) OWNER TO app_owner;
ALTER FUNCTION app._j_uuid(jsonb, text) OWNER TO app_owner;
ALTER FUNCTION app._j_date(jsonb, text) OWNER TO app_owner;
ALTER FUNCTION app._j_num(jsonb, text) OWNER TO app_owner;
ALTER FUNCTION app._j_bigint(jsonb, text) OWNER TO app_owner;
ALTER FUNCTION app._j_int(jsonb, text) OWNER TO app_owner;
ALTER FUNCTION app._j_bool(jsonb, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._json_keys(jsonb, text[]) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._json_array(jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._j_text(jsonb, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._j_uuid(jsonb, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._j_date(jsonb, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._j_num(jsonb, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._j_bigint(jsonb, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._j_int(jsonb, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._j_bool(jsonb, text) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 3. ICE shape — the one home [Verify]
-- ---------------------------------------------------------------------------------------------

-- 15 digits [Verify with the accountant / official source: check digit, other forms]. NULL -> NULL.
CREATE FUNCTION app.is_valid_ice(p_ice text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p_ice ~ '^[0-9]{15}$'
  $$;
ALTER FUNCTION app.is_valid_ice(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.is_valid_ice(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.is_valid_ice(text) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TYPE app.check_status AS ENUM ('waiting', 'approved', 'rejected', 'superseded');
ALTER TYPE app.check_status OWNER TO app_owner;

CREATE TABLE public.company_legal_details (
  company_id       uuid PRIMARY KEY REFERENCES public.companies (id),
  legal_name       text,
  legal_form       text,
  capital_text     text,
  ice              text,
  tax_id           text,
  trade_register   text,
  professional_tax text,
  cnss_number      text,
  address          text,
  city             text,
  phone            text,
  email            text,
  bank_name        text,
  bank_account     text,
  legal_rev        integer NOT NULL DEFAULT 0 CHECK (legal_rev >= 0),
  updated_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, updated_by) REFERENCES public.memberships (company_id, user_id)
);

CREATE TABLE public.vat_rates (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  rate_bp    integer NOT NULL CHECK (rate_bp BETWEEN 0 AND 10000),
  label      text CHECK (label IS NULL OR btrim(label) <> ''),
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, rate_bp),
  UNIQUE (company_id, id)
);

CREATE TABLE public.customers (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES public.companies (id),
  name               text NOT NULL CHECK (btrim(name) <> ''),
  photo_path         text NOT NULL CHECK (btrim(photo_path) <> ''),
  legal_name         text,
  ice                text,
  tax_id             text,
  address            text,
  city               text,
  phone              text,
  is_company         boolean NOT NULL DEFAULT true,
  payment_terms_days integer CHECK (payment_terms_days BETWEEN 0 AND 3650),
  active             boolean NOT NULL DEFAULT true,
  legal_rev          integer NOT NULL DEFAULT 1 CHECK (legal_rev >= 1),
  created_by         uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE UNIQUE INDEX customers_ice_uq ON public.customers (company_id, ice) WHERE ice IS NOT NULL;

CREATE TABLE public.suppliers (LIKE public.customers INCLUDING DEFAULTS INCLUDING CONSTRAINTS);
ALTER TABLE public.suppliers
  ADD PRIMARY KEY (id),
  ADD FOREIGN KEY (company_id) REFERENCES public.companies (id),
  ADD UNIQUE (company_id, id),
  ADD FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id);
CREATE UNIQUE INDEX suppliers_ice_uq ON public.suppliers (company_id, ice) WHERE ice IS NOT NULL;

CREATE TABLE public.text_checks (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies (id),
  subject_type text NOT NULL CHECK (subject_type IN ('company_legal', 'customer', 'supplier', 'invoice')),
  subject_id   uuid NOT NULL,
  subject_rev  integer NOT NULL CHECK (subject_rev >= 1),
  snapshot     jsonb NOT NULL,
  status       app.check_status NOT NULL DEFAULT 'waiting',
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by   uuid,
  decided_at   timestamptz,
  note         text,
  UNIQUE (company_id, subject_type, subject_id, subject_rev),
  CHECK ((status IN ('approved', 'rejected')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  FOREIGN KEY (company_id, requested_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, decided_by) REFERENCES public.memberships (company_id, user_id)
);
-- At most one waiting check per subject.
CREATE UNIQUE INDEX text_checks_one_waiting_uq ON public.text_checks (company_id, subject_type, subject_id) WHERE status = 'waiting';

ALTER TABLE public.company_legal_details OWNER TO app_owner;
ALTER TABLE public.vat_rates OWNER TO app_owner;
ALTER TABLE public.customers OWNER TO app_owner;
ALTER TABLE public.suppliers OWNER TO app_owner;
ALTER TABLE public.text_checks OWNER TO app_owner;

-- RLS: read only, no write grant (functions write as app_owner).
ALTER TABLE public.company_legal_details ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vat_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.text_checks ENABLE ROW LEVEL SECURITY;

CREATE POLICY company_legal_details_select ON public.company_legal_details FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
CREATE POLICY vat_rates_select ON public.vat_rates FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
CREATE POLICY customers_select ON public.customers FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('partners.view')));
CREATE POLICY suppliers_select ON public.suppliers FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('partners.view')));
CREATE POLICY text_checks_select ON public.text_checks FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('text.check')));

GRANT SELECT ON public.company_legal_details, public.vat_rates, public.customers, public.suppliers, public.text_checks TO app_user;

-- Audit (same list as AUDITED_TABLES in test/audit.test.ts).
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.company_legal_details
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('company_id');
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.vat_rates
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.suppliers
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.text_checks
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- 5. Text checks
-- ---------------------------------------------------------------------------------------------

-- Internal: a new revision of a subject. The waiting check of the subject (if any) becomes
-- superseded; a new waiting check is opened for p_rev with the snapshot.
CREATE FUNCTION app._open_text_check(p_subject_type text, p_subject_id uuid, p_rev integer, p_snapshot jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
  BEGIN
    v_company := app.current_company_id();
    UPDATE public.text_checks
       SET status = 'superseded'
     WHERE company_id = v_company AND subject_type = p_subject_type AND subject_id = p_subject_id AND status = 'waiting';
    INSERT INTO public.text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, requested_by)
    VALUES (v_company, p_subject_type, p_subject_id, p_rev, p_snapshot, app.current_user_id())
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- Internal: is revision p_rev of the subject approved?
CREATE FUNCTION app._text_approved(p_subject_type text, p_subject_id uuid, p_rev integer) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.text_checks c
       WHERE c.company_id = app.current_company_id()
         AND c.subject_type = p_subject_type AND c.subject_id = p_subject_id
         AND c.subject_rev = p_rev AND c.status = 'approved')
  $$;

-- text.check. Approve or reject one waiting check. Another company's -> not_found; not waiting ->
-- already_decided; NULL decision -> invalid_event.
CREATE FUNCTION app.decide_text_check(p_check_id uuid, p_approve boolean, p_note text DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status app.check_status;
  BEGIN
    PERFORM app.require_permission('text.check');
    SELECT c.status INTO v_status FROM public.text_checks c
     WHERE c.company_id = app.current_company_id() AND c.id = p_check_id
       FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'waiting' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_approve IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.text_checks
       SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END::app.check_status,
           decided_by = app.current_user_id(), decided_at = now(), note = nullif(btrim(p_note), '')
     WHERE id = p_check_id;
  END
  $$;

-- text.check. The Checker's to-do list, oldest first.
CREATE FUNCTION app.waiting_checks() RETURNS TABLE (id uuid, subject_type text, subject_id uuid, requested_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('text.check');
    RETURN QUERY
      SELECT c.id, c.subject_type, c.subject_id, c.requested_at
        FROM public.text_checks c
       WHERE c.company_id = app.current_company_id() AND c.status = 'waiting'
       ORDER BY c.requested_at, c.id;
  END
  $$;

-- partners.view. Status of the CURRENT revision of a subject: approved / waiting / rejected, or
-- none (no check ever opened). Every revision bump opens a check in the same transaction, so the
-- highest revision in text_checks is the current one. Unknown type -> invalid_event; a customer /
-- supplier / company of another company -> not_found.
CREATE FUNCTION app.text_check_status(p_subject_type text, p_subject_id uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.check_status;
  BEGIN
    PERFORM app.require_permission('partners.view');
    v_company := app.current_company_id();
    IF p_subject_type IS NULL OR p_subject_type NOT IN ('company_legal', 'customer', 'supplier', 'invoice') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF (p_subject_type = 'company_legal' AND p_subject_id IS DISTINCT FROM v_company)
       OR (p_subject_type = 'customer' AND NOT EXISTS (
             SELECT 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_subject_id))
       OR (p_subject_type = 'supplier' AND NOT EXISTS (
             SELECT 1 FROM public.suppliers s WHERE s.company_id = v_company AND s.id = p_subject_id)) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT c.status INTO v_status FROM public.text_checks c
     WHERE c.company_id = v_company AND c.subject_type = p_subject_type AND c.subject_id = p_subject_id
     ORDER BY c.subject_rev DESC
     LIMIT 1;
    RETURN coalesce(v_status::text, 'none');
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Company legal details
-- ---------------------------------------------------------------------------------------------

-- company.edit. Keys: the 14 text columns; each value a string (trimmed, blank -> NULL) or null.
-- Keys not given keep their value. A real change bumps legal_rev and opens a waiting check whose
-- snapshot is all 14 columns; no change -> the current revision, nothing written.
CREATE FUNCTION app.set_company_legal_details(p_details jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    keys constant text[] := ARRAY['legal_name', 'legal_form', 'capital_text', 'ice', 'tax_id', 'trade_register',
                                  'professional_tax', 'cnss_number', 'address', 'city', 'phone', 'email',
                                  'bank_name', 'bank_account'];
    v_company uuid;
    v_rev integer;
    v_old jsonb;
    v_new jsonb;
    k text;
  BEGIN
    PERFORM app.require_permission('company.edit');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p_details, keys);

    SELECT to_jsonb(d), d.legal_rev INTO v_old, v_rev
      FROM public.company_legal_details d WHERE d.company_id = v_company FOR UPDATE;
    IF v_old IS NULL THEN
      v_rev := 0;
      v_old := (SELECT jsonb_object_agg(x, NULL) FROM unnest(keys) AS x);
    ELSE
      v_old := (SELECT jsonb_object_agg(x, v_old -> x) FROM unnest(keys) AS x);
    END IF;

    v_new := v_old;
    FOR k IN SELECT jsonb_object_keys(p_details) LOOP
      v_new := jsonb_set(v_new, ARRAY[k], coalesce(to_jsonb(app._j_text(p_details, k)), 'null'::jsonb));
    END LOOP;
    IF v_new ->> 'ice' IS NOT NULL AND NOT app.is_valid_ice(v_new ->> 'ice') THEN
      RAISE EXCEPTION 'invalid_ice';
    END IF;
    IF v_new = v_old THEN
      RETURN v_rev;
    END IF;

    v_rev := v_rev + 1;
    INSERT INTO public.company_legal_details AS d (
      company_id, legal_name, legal_form, capital_text, ice, tax_id, trade_register, professional_tax,
      cnss_number, address, city, phone, email, bank_name, bank_account, legal_rev, updated_by, updated_at
    ) VALUES (
      v_company, v_new ->> 'legal_name', v_new ->> 'legal_form', v_new ->> 'capital_text', v_new ->> 'ice',
      v_new ->> 'tax_id', v_new ->> 'trade_register', v_new ->> 'professional_tax', v_new ->> 'cnss_number',
      v_new ->> 'address', v_new ->> 'city', v_new ->> 'phone', v_new ->> 'email', v_new ->> 'bank_name',
      v_new ->> 'bank_account', v_rev, app.current_user_id(), now()
    )
    ON CONFLICT (company_id) DO UPDATE SET
      legal_name = excluded.legal_name, legal_form = excluded.legal_form, capital_text = excluded.capital_text,
      ice = excluded.ice, tax_id = excluded.tax_id, trade_register = excluded.trade_register,
      professional_tax = excluded.professional_tax, cnss_number = excluded.cnss_number,
      address = excluded.address, city = excluded.city, phone = excluded.phone, email = excluded.email,
      bank_name = excluded.bank_name, bank_account = excluded.bank_account, legal_rev = excluded.legal_rev,
      updated_by = excluded.updated_by, updated_at = excluded.updated_at;

    PERFORM app._open_text_check('company_legal', v_company, v_rev, v_new);
    RETURN v_rev;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. VAT rates
-- ---------------------------------------------------------------------------------------------

-- company.edit. Adds the rate or updates its label / active flag. Rate NULL or outside 0..10000 ->
-- invalid_amount. No rate is ever seeded here [Verify: the rates in force come from the accountant].
CREATE FUNCTION app.set_vat_rate(p_rate_bp integer, p_label text, p_active boolean DEFAULT true) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('company.edit');
    IF p_rate_bp IS NULL OR p_rate_bp < 0 OR p_rate_bp > 10000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_active IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.vat_rates AS r (company_id, rate_bp, label, active)
    VALUES (app.current_company_id(), p_rate_bp, nullif(btrim(p_label), ''), p_active)
    ON CONFLICT (company_id, rate_bp) DO UPDATE SET label = excluded.label, active = excluded.active
    RETURNING r.id INTO v_id;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Customers and suppliers (one internal body for both tables)
-- ---------------------------------------------------------------------------------------------

-- Validates p_fields and returns it normalised (only the given keys). p_full: the update key set
-- (name, photo_path, active allowed too).
CREATE FUNCTION app._partner_fields(p_fields jsonb, p_full boolean) RETURNS jsonb
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v jsonb := '{}'::jsonb;
    k text;
    t text;
    i integer;
    b boolean;
  BEGIN
    PERFORM app._json_keys(p_fields,
      ARRAY['legal_name', 'ice', 'tax_id', 'address', 'city', 'phone', 'is_company', 'payment_terms_days']
      || CASE WHEN p_full THEN ARRAY['name', 'photo_path', 'active'] ELSE '{}'::text[] END);
    FOR k IN SELECT jsonb_object_keys(p_fields) LOOP
      IF k IN ('is_company', 'active') THEN
        b := app._j_bool(p_fields, k);
        IF b IS NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        v := v || jsonb_build_object(k, b);
      ELSIF k = 'payment_terms_days' THEN
        i := app._j_int(p_fields, k);
        IF i IS NOT NULL AND (i < 0 OR i > 3650) THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        v := v || jsonb_build_object(k, i);
      ELSE
        t := app._j_text(p_fields, k);
        IF k IN ('name', 'photo_path') AND t IS NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        IF k = 'ice' AND t IS NOT NULL AND NOT app.is_valid_ice(t) THEN
          RAISE EXCEPTION 'invalid_ice';
        END IF;
        v := v || jsonb_build_object(k, t);
      END IF;
    END LOOP;
    RETURN v;
  END
  $$;

CREATE FUNCTION app._partner_snapshot(p_row jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object(
      'legal_name', p_row -> 'legal_name', 'ice', p_row -> 'ice', 'tax_id', p_row -> 'tax_id',
      'address', p_row -> 'address', 'city', p_row -> 'city', 'is_company', p_row -> 'is_company')
  $$;

-- p_type 'customer' | 'supplier' (table = p_type || 's'; never user input).
CREATE FUNCTION app._partner_create(p_type text, p_name text, p_photo_path text, p_legal jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_table text;
    f jsonb;
    v_row jsonb;
    v_id uuid;
    v_dup boolean;
  BEGIN
    IF p_type NOT IN ('customer', 'supplier') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_table := p_type || 's';
    v_company := app.current_company_id();
    IF p_name IS NULL OR btrim(p_name) = '' OR p_photo_path IS NULL OR btrim(p_photo_path) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    f := app._partner_fields(coalesce(p_legal, '{}'::jsonb), false);
    IF f ->> 'ice' IS NOT NULL THEN
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I WHERE company_id = $1 AND ice = $2)', v_table)
        INTO v_dup USING v_company, f ->> 'ice';
      IF v_dup THEN
        RAISE EXCEPTION 'duplicate_partner';
      END IF;
    END IF;
    BEGIN
      EXECUTE format(
        'INSERT INTO public.%I (company_id, name, photo_path, legal_name, ice, tax_id, address, city, phone,
                                is_company, payment_terms_days, legal_rev, created_by)
         VALUES ($1, $2, $3, $4 ->> ''legal_name'', $4 ->> ''ice'', $4 ->> ''tax_id'', $4 ->> ''address'',
                 $4 ->> ''city'', $4 ->> ''phone'', coalesce(($4 ->> ''is_company'')::boolean, true),
                 ($4 ->> ''payment_terms_days'')::integer, 1, $5)
         RETURNING id, to_jsonb(%I.*)', v_table, v_table)
        INTO v_id, v_row USING v_company, btrim(p_name), btrim(p_photo_path), f, app.current_user_id();
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'duplicate_partner';
    END;
    PERFORM app._open_text_check(p_type, v_id, 1, app._partner_snapshot(v_row));
    RETURN v_id;
  END
  $$;

CREATE FUNCTION app._partner_update(p_type text, p_id uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    legal constant text[] := ARRAY['legal_name', 'ice', 'tax_id', 'address', 'city', 'is_company'];
    v_company uuid;
    v_table text;
    f jsonb;
    v_old jsonb;
    v_new jsonb;
    v_rev integer;
    v_dup boolean;
    v_legal_changed boolean;
  BEGIN
    IF p_type NOT IN ('customer', 'supplier') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_table := p_type || 's';
    v_company := app.current_company_id();
    EXECUTE format('SELECT to_jsonb(p) FROM public.%I p WHERE p.company_id = $1 AND p.id = $2 FOR UPDATE', v_table)
      INTO v_old USING v_company, p_id;
    IF v_old IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    f := app._partner_fields(p_fields, true);
    v_new := v_old || f;
    IF v_new = v_old THEN
      RETURN;
    END IF;
    v_legal_changed := EXISTS (SELECT 1 FROM unnest(legal) AS k WHERE v_new -> k IS DISTINCT FROM v_old -> k);
    IF v_new ->> 'ice' IS NOT NULL AND v_new -> 'ice' IS DISTINCT FROM v_old -> 'ice' THEN
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I WHERE company_id = $1 AND ice = $2 AND id <> $3)', v_table)
        INTO v_dup USING v_company, v_new ->> 'ice', p_id;
      IF v_dup THEN
        RAISE EXCEPTION 'duplicate_partner';
      END IF;
    END IF;
    v_rev := (v_old ->> 'legal_rev')::integer + CASE WHEN v_legal_changed THEN 1 ELSE 0 END;
    BEGIN
      EXECUTE format(
        'UPDATE public.%I SET name = $3 ->> ''name'', photo_path = $3 ->> ''photo_path'',
                legal_name = $3 ->> ''legal_name'', ice = $3 ->> ''ice'', tax_id = $3 ->> ''tax_id'',
                address = $3 ->> ''address'', city = $3 ->> ''city'', phone = $3 ->> ''phone'',
                is_company = ($3 ->> ''is_company'')::boolean,
                payment_terms_days = ($3 ->> ''payment_terms_days'')::integer,
                active = ($3 ->> ''active'')::boolean, legal_rev = $4
          WHERE company_id = $1 AND id = $2', v_table)
        USING v_company, p_id, v_new, v_rev;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'duplicate_partner';
    END;
    IF v_legal_changed THEN
      PERFORM app._open_text_check(p_type, p_id, v_rev, app._partner_snapshot(v_new));
    END IF;
  END
  $$;

-- partners.edit. p_legal keys: legal_name, ice, tax_id, address, city, phone, is_company,
-- payment_terms_days. Blank name / photo -> invalid_event; bad ICE -> invalid_ice; ICE already used
-- by another customer of the company -> duplicate_partner. Opens the revision-1 check.
CREATE FUNCTION app.create_customer(p_name text, p_photo_path text, p_legal jsonb DEFAULT '{}') RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('partners.edit');
    RETURN app._partner_create('customer', p_name, p_photo_path, p_legal);
  END
  $$;

-- partners.edit. p_fields: the create keys plus name, photo_path, active. One UPDATE (one audit
-- row); a legal change bumps legal_rev and opens a check.
CREATE FUNCTION app.update_customer(p_customer_id uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('partners.edit');
    PERFORM app._partner_update('customer', p_customer_id, p_fields);
  END
  $$;

CREATE FUNCTION app.create_supplier(p_name text, p_photo_path text, p_legal jsonb DEFAULT '{}') RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('partners.edit');
    RETURN app._partner_create('supplier', p_name, p_photo_path, p_legal);
  END
  $$;

CREATE FUNCTION app.update_supplier(p_supplier_id uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('partners.edit');
    PERFORM app._partner_update('supplier', p_supplier_id, p_fields);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._open_text_check(text, uuid, integer, jsonb) OWNER TO app_owner;
ALTER FUNCTION app._text_approved(text, uuid, integer) OWNER TO app_owner;
ALTER FUNCTION app._partner_fields(jsonb, boolean) OWNER TO app_owner;
ALTER FUNCTION app._partner_snapshot(jsonb) OWNER TO app_owner;
ALTER FUNCTION app._partner_create(text, text, text, jsonb) OWNER TO app_owner;
ALTER FUNCTION app._partner_update(text, uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.decide_text_check(uuid, boolean, text) OWNER TO app_owner;
ALTER FUNCTION app.waiting_checks() OWNER TO app_owner;
ALTER FUNCTION app.text_check_status(text, uuid) OWNER TO app_owner;
ALTER FUNCTION app.set_company_legal_details(jsonb) OWNER TO app_owner;
ALTER FUNCTION app.set_vat_rate(integer, text, boolean) OWNER TO app_owner;
ALTER FUNCTION app.create_customer(text, text, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.update_customer(uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.create_supplier(text, text, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.update_supplier(uuid, jsonb) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._open_text_check(text, uuid, integer, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._text_approved(text, uuid, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._partner_fields(jsonb, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._partner_snapshot(jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._partner_create(text, text, text, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._partner_update(text, uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.decide_text_check(uuid, boolean, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.waiting_checks() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.text_check_status(text, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_company_legal_details(jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_vat_rate(integer, text, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.create_customer(text, text, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.update_customer(uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.create_supplier(text, text, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.update_supplier(uuid, jsonb) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.decide_text_check(uuid, boolean, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.waiting_checks() TO app_user;
GRANT EXECUTE ON FUNCTION app.text_check_status(text, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_company_legal_details(jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_vat_rate(integer, text, boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app.create_customer(text, text, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.update_customer(uuid, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.create_supplier(text, text, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.update_supplier(uuid, jsonb) TO app_user;
