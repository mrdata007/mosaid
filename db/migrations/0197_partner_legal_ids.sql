-- 0197: RC and patente on customers / suppliers; the four Moroccan legal ids (ICE, IF, RC, patente / TP)
-- checked by ONE rule each, the same for partners and for the company's own details (Ali, Q4 of the
-- Excel imports plan, 2026-11-19: "Add RC now (check ICE/IF/Patente too)").
--
-- Before this file: company_legal_details had all four (ice, tax_id, trade_register +
-- trade_register_city since 0106, professional_tax), checked by app.company_set_legal_details (0106:
-- spaces removed, then ICE 15 digits, IF 6..10, RC 1..10, TP 5..12 digits). customers / suppliers had
-- ice (app.is_valid_ice) and tax_id (free text, no rule); no RC, no patente.
--
-- 1. customers and suppliers gain trade_register (RC number), trade_register_city (its court city, as
--    the company's own; optional on a partner, the form warns) and professional_tax (patente / TP).
--    Legal columns: a change bumps legal_rev and opens the Checker's check (snapshot gains the three).
--    Existing rows are not touched (no backfill, no CHECK constraint: an old free-text IF stays as it
--    is and is only checked when somebody changes it).
-- 2. The one home of the rule (the TypeScript twin is contract/src/legal-ids.ts; api/test/legal-ids
--    keeps the numbers equal):
--      app.legal_id_norm(t)          spaces (also U+00A0 / U+202F), dots and dashes removed; '' -> NULL.
--      app.legal_id_bounds()         {"tax_id":[6,10], "trade_register":[1,10], "professional_tax":[5,12]}
--                                    [Verify with the accountant: tighten here and in legal-ids.ts].
--      app.is_valid_legal_id(k, v)   v (normalised) digits only, length within the bounds of k; k =
--                                    'ice' -> app.is_valid_ice (0024, UNCHANGED: exactly 15 digits).
--    Refused: ICE -> invalid_ice, the others -> invalid_event (as every other field). A value of digits
--    of unusual length is accepted here; the form shows a soft French warning (legal-ids.ts).
-- 3. Restated from their latest bodies (0024 for the four _partner_* functions, 0106 for
--    app.company_set_legal_details), with only the changes said here:
--      _partner_fields    keys + trade_register, trade_register_city, professional_tax; the four ids
--                         normalised and checked (ICE was checked raw before: '001 234 567 000 089'
--                         is now stored as 15 digits); trade_register_city <= 60 chars, no control chars.
--      _partner_snapshot  + the three keys.
--      _partner_create    inserts the three columns.
--      _partner_update    the three are legal keys and are written.
--      company_set_legal_details  IF / RC / TP: dots and dashes removed too (spaces only before) and the
--                         bounds read from app.legal_id_bounds() (the same numbers as 0106: nothing
--                         accepted before is refused now). ICE: dots / dashes removed too.
--    app.create_customer / update_customer / create_supplier / update_supplier (0024) are unchanged:
--    they call the functions above.

-- ---------------------------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.customers
  ADD COLUMN trade_register      text,
  ADD COLUMN trade_register_city text,
  ADD COLUMN professional_tax    text;
ALTER TABLE public.suppliers
  ADD COLUMN trade_register      text,
  ADD COLUMN trade_register_city text,
  ADD COLUMN professional_tax    text;

-- ---------------------------------------------------------------------------------------------
-- 2. The rule
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.legal_id_norm(p text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT nullif(regexp_replace(translate(p, '.-' || chr(160) || chr(8239), ''), '\s', '', 'g'), '')
  $$;

-- The bounds (digits, inclusive) of IF / RC / patente. ICE is not here: app.is_valid_ice.
CREATE FUNCTION app.legal_id_bounds() RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT '{"tax_id": [6, 10], "trade_register": [1, 10], "professional_tax": [5, 12]}'::jsonb
  $$;

-- p_value already normalised (app.legal_id_norm). NULL value -> NULL. Unknown kind -> false.
CREATE FUNCTION app.is_valid_legal_id(p_kind text, p_value text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE
             WHEN p_value IS NULL THEN NULL
             WHEN p_kind = 'ice' THEN app.is_valid_ice(p_value)
             WHEN NOT (app.legal_id_bounds() ? p_kind) THEN false
             ELSE p_value ~ '^[0-9]+$'
                  AND length(p_value) BETWEEN (app.legal_id_bounds() -> p_kind ->> 0)::int
                                          AND (app.legal_id_bounds() -> p_kind ->> 1)::int
           END
  $$;

ALTER FUNCTION app.legal_id_norm(text) OWNER TO app_owner;
ALTER FUNCTION app.legal_id_bounds() OWNER TO app_owner;
ALTER FUNCTION app.is_valid_legal_id(text, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.legal_id_norm(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.legal_id_bounds() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.is_valid_legal_id(text, text) FROM PUBLIC;
-- Pure functions, no data: callable by the API role (the import's checks, the bounds test).
GRANT EXECUTE ON FUNCTION app.legal_id_norm(text) TO app_user;
GRANT EXECUTE ON FUNCTION app.legal_id_bounds() TO app_user;
GRANT EXECUTE ON FUNCTION app.is_valid_legal_id(text, text) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. Partners (0024 bodies + RC / patente)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._partner_fields(p_fields jsonb, p_full boolean) RETURNS jsonb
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
      ARRAY['legal_name', 'ice', 'tax_id', 'trade_register', 'trade_register_city', 'professional_tax',
            'address', 'city', 'phone', 'is_company', 'payment_terms_days']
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
        -- 0197: the four legal ids, one rule (app.is_valid_legal_id); stored as digits.
        IF k IN ('ice', 'tax_id', 'trade_register', 'professional_tax') AND t IS NOT NULL THEN
          t := app.legal_id_norm(t);
          IF t IS NULL OR NOT app.is_valid_legal_id(k, t) THEN
            IF k = 'ice' THEN
              RAISE EXCEPTION 'invalid_ice';
            END IF;
            RAISE EXCEPTION 'invalid_event';
          END IF;
        END IF;
        IF k = 'trade_register_city' AND t IS NOT NULL AND (length(t) > 60 OR t ~ '[\x01-\x1f]') THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        v := v || jsonb_build_object(k, t);
      END IF;
    END LOOP;
    RETURN v;
  END
  $$;

CREATE OR REPLACE FUNCTION app._partner_snapshot(p_row jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object(
      'legal_name', p_row -> 'legal_name', 'ice', p_row -> 'ice', 'tax_id', p_row -> 'tax_id',
      'trade_register', p_row -> 'trade_register', 'trade_register_city', p_row -> 'trade_register_city',
      'professional_tax', p_row -> 'professional_tax',
      'address', p_row -> 'address', 'city', p_row -> 'city', 'is_company', p_row -> 'is_company')
  $$;

CREATE OR REPLACE FUNCTION app._partner_create(p_type text, p_name text, p_photo_path text, p_legal jsonb) RETURNS uuid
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
        'INSERT INTO public.%I (company_id, name, photo_path, legal_name, ice, tax_id, trade_register,
                                trade_register_city, professional_tax, address, city, phone,
                                is_company, payment_terms_days, legal_rev, created_by)
         VALUES ($1, $2, $3, $4 ->> ''legal_name'', $4 ->> ''ice'', $4 ->> ''tax_id'', $4 ->> ''trade_register'',
                 $4 ->> ''trade_register_city'', $4 ->> ''professional_tax'', $4 ->> ''address'',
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

CREATE OR REPLACE FUNCTION app._partner_update(p_type text, p_id uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    legal constant text[] := ARRAY['legal_name', 'ice', 'tax_id', 'trade_register', 'trade_register_city',
                                   'professional_tax', 'address', 'city', 'is_company'];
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
                trade_register = $3 ->> ''trade_register'', trade_register_city = $3 ->> ''trade_register_city'',
                professional_tax = $3 ->> ''professional_tax'',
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

-- ---------------------------------------------------------------------------------------------
-- 4. Company legal details (0106 body; the four ids through the shared rule)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.company_set_legal_details(p jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    keys constant text[] := ARRAY['legal_name', 'legal_form', 'capital_centimes', 'ice', 'tax_id', 'trade_register',
                                  'trade_register_city', 'professional_tax', 'cnss_number', 'address', 'city', 'phone',
                                  'email', 'bank_name', 'bank_account'];
    -- 0197: the four legal ids (app.is_valid_legal_id, spaces / dots / dashes removed)
    legal_ids constant text[] := ARRAY['ice', 'tax_id', 'trade_register', 'professional_tax'];
    -- other numbers, digits only, spaces removed first: key -> pattern (0106)
    digits constant jsonb := jsonb_build_object('cnss_number', '^[0-9]{7,10}$', 'bank_account', '^[0-9]{24}$');
    -- free text: key -> max length
    texts constant jsonb := jsonb_build_object(
      'legal_name', 200, 'trade_register_city', 60, 'address', 300, 'city', 80, 'bank_name', 100);
    v_out jsonb := '{}'::jsonb;
    v text;
    v_cap bigint;
    k text;
  BEGIN
    PERFORM app.require_permission('company.edit');
    PERFORM app._json_keys(p, keys);
    FOR k IN SELECT jsonb_object_keys(p) LOOP
      IF k = 'capital_centimes' THEN
        IF jsonb_typeof(p -> k) = 'null' THEN
          v_out := v_out || jsonb_build_object('capital_text', NULL);
        ELSE
          v_cap := app._j_bigint(p, k);
          IF v_cap < 0 OR v_cap > 1000000000000000 THEN
            RAISE EXCEPTION 'invalid_amount';
          END IF;
          v_out := v_out || jsonb_build_object('capital_text', app._capital_text(v_cap));
        END IF;
        CONTINUE;
      END IF;
      v := app._j_text(p, k);
      IF v IS NOT NULL THEN
        IF k = ANY (legal_ids) THEN
          v := app.legal_id_norm(v);
          IF v IS NULL OR NOT app.is_valid_legal_id(k, v) THEN
            IF k = 'ice' THEN
              RAISE EXCEPTION 'invalid_ice';
            END IF;
            RAISE EXCEPTION 'invalid_event';
          END IF;
        ELSIF digits ? k THEN
          v := regexp_replace(v, '\s', '', 'g');
          IF v !~ (digits ->> k) THEN
            RAISE EXCEPTION 'invalid_event';
          END IF;
        ELSIF texts ? k THEN
          IF length(v) > (texts ->> k)::integer OR v ~ '[\x01-\x1f]' THEN
            RAISE EXCEPTION 'invalid_event';
          END IF;
        ELSIF k = 'legal_form' THEN
          IF NOT (v = ANY (app._legal_forms())) THEN
            RAISE EXCEPTION 'invalid_event';
          END IF;
        ELSIF k = 'phone' THEN
          v := regexp_replace(v, '[\s.-]', '', 'g');
          IF v !~ '^\+?[0-9]{9,15}$' THEN
            RAISE EXCEPTION 'invalid_event';
          END IF;
        ELSIF k = 'email' THEN
          IF length(v) > 120 OR v !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
            RAISE EXCEPTION 'invalid_event';
          END IF;
        END IF;
      END IF;
      v_out := v_out || jsonb_build_object(k, v);
    END LOOP;
    -- An RC is always printed with its city.
    IF (p ? 'trade_register' OR p ? 'trade_register_city')
       AND (CASE WHEN p ? 'trade_register' THEN v_out ->> 'trade_register'
                 ELSE (SELECT d.trade_register FROM public.company_legal_details d WHERE d.company_id = app.current_company_id()) END) IS NOT NULL
       AND (CASE WHEN p ? 'trade_register_city' THEN v_out ->> 'trade_register_city'
                 ELSE (SELECT d.trade_register_city FROM public.company_legal_details d WHERE d.company_id = app.current_company_id()) END) IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN app.set_company_legal_details(v_out);
  END
  $$;
