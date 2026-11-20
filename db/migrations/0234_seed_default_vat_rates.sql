-- 0234: seed default Moroccan VAT rates (20 / 14 / 10 / 7 / 0 %) for brand-new companies
-- (T24-001, T23-002).
--
-- 1. app.seed_default_vat_rates(p_company_id): idempotent helper (ON CONFLICT (company_id, rate_bp)
--    DO NOTHING) inserting the five standard Moroccan VAT rates active by default. Owner app_owner,
--    EXECUTE revoked from PUBLIC, granted to nobody (called by admin / definer onboarding paths).
-- 2. app.admin_create_company_with_seats restated from 0194_email_and_reset.sql (body identical
--    except calling PERFORM app.seed_default_vat_rates(v_company) right after create_template_roles).
--    Covers both the two-person create-company CLI and staff.create_company_once (0209).

CREATE FUNCTION app.seed_default_vat_rates(p_company_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    INSERT INTO public.vat_rates (company_id, rate_bp, label, active)
    VALUES
      (p_company_id, 2000, 'TVA 20 %', true),
      (p_company_id, 1400, 'TVA 14 %', true),
      (p_company_id, 1000, 'TVA 10 %', true),
      (p_company_id,  700, 'TVA 7 %', true),
      (p_company_id,    0, 'Exonéré 0 %', true)
    ON CONFLICT (company_id, rate_bp) DO NOTHING;
  END
  $$;

CREATE OR REPLACE FUNCTION app.admin_create_company_with_seats(
    p_name text, p_owner_name text, p_owner_phone text,
    p_admin_name text, p_admin_phone text, p_admin_pw_hash text, p_days integer)
  RETURNS TABLE (company_id uuid, owner_user_id uuid, admin_user_id uuid, admin_login text,
                 expires_at timestamptz, trial_ends_on date)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_name text := btrim(p_name);
    v_owner_name text := btrim(p_owner_name);
    v_admin_name text := btrim(p_admin_name);
    v_company uuid;
    v_trial date;
    v_owner_role uuid;
    v_admin_role uuid;
    v_owner uuid;
    v_admin uuid;
    v_login text;
    v_until timestamptz;
  BEGIN
    IF v_name IS NULL OR v_name = '' OR length(v_name) > 120
       OR v_owner_name IS NULL OR v_owner_name = '' OR length(v_owner_name) > 80
       OR v_admin_name IS NULL OR v_admin_name = '' OR length(v_admin_name) > 80
       OR v_name ~ '[[:cntrl:]]' OR v_owner_name ~ '[[:cntrl:]]' OR v_admin_name ~ '[[:cntrl:]]'
       OR p_days IS NULL OR p_days < 1 OR p_days > 7 OR NOT auth._pw_hash_ok(p_admin_pw_hash) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_owner_phone IS NULL OR p_owner_phone !~ '^\+[1-9][0-9]{7,14}$'
       OR p_admin_phone IS NULL OR p_admin_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
      RAISE EXCEPTION 'invalid_phone';
    END IF;
    IF p_owner_phone = p_admin_phone THEN
      RAISE EXCEPTION 'same_phone';
    END IF;
    IF EXISTS (SELECT 1 FROM auth.credentials c WHERE c.phone_e164 IN (p_owner_phone, p_admin_phone)) THEN
      RAISE EXCEPTION 'phone_taken';
    END IF;

    -- 0060: the column defaults start the 30-day trial.
    INSERT INTO public.companies (name) VALUES (v_name) RETURNING id, companies.trial_ends_on INTO v_company, v_trial;
    PERFORM app.create_template_roles(v_company);
    PERFORM app.seed_default_vat_rates(v_company);
    SELECT r.id INTO v_owner_role FROM public.company_roles r WHERE r.company_id = v_company AND r.is_owner;
    SELECT r.id INTO v_admin_role FROM public.company_roles r WHERE r.company_id = v_company AND r.template_key = 'admin';
    IF v_owner_role IS NULL OR v_admin_role IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    INSERT INTO public.users (display_name) VALUES (v_owner_name) RETURNING id INTO v_owner;
    INSERT INTO public.memberships (company_id, user_id, role_id) VALUES (v_company, v_owner, v_owner_role);
    INSERT INTO public.users (display_name) VALUES (v_admin_name) RETURNING id INTO v_admin;
    INSERT INTO public.memberships (company_id, user_id, role_id) VALUES (v_company, v_admin, v_admin_role);
    BEGIN
      INSERT INTO auth.credentials (user_id, phone_e164) VALUES (v_owner, p_owner_phone);
      INSERT INTO auth.credentials (user_id, phone_e164) VALUES (v_admin, p_admin_phone);
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'phone_taken';
    END;
    INSERT INTO auth.events (company_id, user_id, kind, by_user_id, role_id)
      VALUES (v_company, v_owner, 'member_created', NULL, v_owner_role),
             (v_company, v_admin, 'member_created', NULL, v_admin_role);

    -- The admin's access sheet: the 0193 core (event credentials_issued by NULL = Mosaid staff).
    SELECT x.phone_e164, x.expires_at INTO v_login, v_until
      FROM app._issue_credentials(v_company, v_admin, p_admin_pw_hash, p_days, NULL) x;

    RETURN QUERY SELECT v_company, v_owner, v_admin, v_login, v_until, v_trial;
  END
  $$;

ALTER FUNCTION app.seed_default_vat_rates(uuid) OWNER TO app_owner;
ALTER FUNCTION app.admin_create_company_with_seats(text, text, text, text, text, text, integer) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.seed_default_vat_rates(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.admin_create_company_with_seats(text, text, text, text, text, text, integer) FROM PUBLIC;
