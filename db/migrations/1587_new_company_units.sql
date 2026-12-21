-- 1587: New-customer test fixes S1 & S2.
--
-- S1: Every new company starts with the standard Moroccan units of measure
--     (pièce, kg, m, m², m³, ml, h, jour, lot, forfait), matching the trigger pattern of
--     0217_vat_rates_seed.sql so every company-creation path gets them without restating
--     any creation function. ON CONFLICT DO NOTHING: idempotent, never touches existing units.
--     NOTE: Existing companies with zero units are NOT backfilled here (#866 handles backfill).
--     ubl_code is left NULL (same as app.save_unit; [Verify: e-invoicing decree]).
--
-- S2: app.is_sole_checker() (STABLE SECURITY DEFINER): true iff the caller is the owner,
--     holds text.check, and NO other active non-shop member with an active role holds text.check.
--     This is evaluated live (disabling the other checker turns it true immediately; adding one
--     turns it false for pending records) and is used for UI gating only (SelfApproveNotice).
--     Server-side app.decide_text_check already lets owners self-approve when
--     app._owner_may_self_approve() returns true (0076:114, 0231), so this neither weakens nor
--     strengthens server-side four-eyes. SECURITY DEFINER ensures RLS never hides another checker
--     from the caller when computing the UI hint.

CREATE FUNCTION app._seed_default_units(p_company uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    INSERT INTO public.units (company_id, code)
    SELECT p_company, u.code
      FROM (VALUES
        ('pièce'),
        ('kg'),
        ('m'),
        ('m²'),
        ('m³'),
        ('ml'),
        ('h'),
        ('jour'),
        ('lot'),
        ('forfait')
      ) AS u (code)
    ON CONFLICT (company_id, code) DO NOTHING
  $$;

CREATE FUNCTION app._seed_default_units_on_company() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._seed_default_units(NEW.id);
    RETURN NULL;
  END
  $$;

CREATE TRIGGER seed_default_units AFTER INSERT ON public.companies
  FOR EACH ROW EXECUTE FUNCTION app._seed_default_units_on_company();

CREATE FUNCTION app.is_sole_checker() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.is_owner()
       AND app.has_permission('text.check')
       AND NOT EXISTS (
         SELECT 1
           FROM public.memberships m
           JOIN public.users u ON u.id = m.user_id
           JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
           JOIN public.role_permissions rp ON rp.company_id = m.company_id AND rp.role_id = r.id
          WHERE m.company_id = app.current_company_id()
            AND m.active
            AND u.active
            AND NOT u.is_shop_account
            AND r.active
            AND m.user_id IS DISTINCT FROM app.current_user_id()
            AND rp.permission_code = 'text.check'
       )
  $$;

ALTER FUNCTION app._seed_default_units(uuid) OWNER TO app_owner;
ALTER FUNCTION app._seed_default_units_on_company() OWNER TO app_owner;
ALTER FUNCTION app.is_sole_checker() OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._seed_default_units(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._seed_default_units_on_company() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.is_sole_checker() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.is_sole_checker() TO app_user;
