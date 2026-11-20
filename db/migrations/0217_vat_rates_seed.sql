-- 0217: every company starts with the Moroccan VAT rates, and admins can manage them (2026-11-20, real-tenders test S1).
--
-- Until now no rate was ever seeded (0024) and no op called app.set_vat_rate: a new company could not save a
-- price line or a tender line (invalid_rate, 0028 / 0061).
--
-- 1. Seed: an AFTER INSERT trigger on public.companies adds the five rates of the Code général des impôts
--    (art. 99 and 100 rates; 0 % for the exempt operations of art. 91 / 92) to every new company:
--      2000 'TVA 20 %', 1400 'TVA 14 %', 1000 'TVA 10 %', 700 'TVA 7 %', 0 'Exonéré (0 %)'.
--    A trigger, not a line in the creation function: every path that creates a company (CLI create-company
--    through app.admin_create_company_with_seats, the admin dashboard, any later one) gets them, and no
--    creation function is restated here. ON CONFLICT DO NOTHING: never touches a rate already there.
-- 2. Back-fill: every existing company with no rate at all gets the same five. A company that already has
--    rates (filled by hand or by seed-demo) is left as it is.
-- 3. app.set_vat_rate restated from 0024: + the label at most 60 characters with no control character
--    (invalid_event). Everything else unchanged: company.edit; adds a rate or changes its label / active flag;
--    rate outside 0..10000 -> invalid_amount. There is still no way to delete a rate (a used rate stays on its
--    lines; inactive only hides it from new lines). The API op vat.save_rate (company.edit, PIN step-up) wraps it.

CREATE FUNCTION app._seed_vat_rates(p_company uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    INSERT INTO public.vat_rates (company_id, rate_bp, label, active)
    SELECT p_company, r.rate_bp, r.label, true
      FROM (VALUES (2000, 'TVA 20 %'), (1400, 'TVA 14 %'), (1000, 'TVA 10 %'), (700, 'TVA 7 %'), (0, 'Exonéré (0 %)'))
             AS r (rate_bp, label)
    ON CONFLICT (company_id, rate_bp) DO NOTHING
  $$;

CREATE FUNCTION app._seed_vat_rates_on_company() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._seed_vat_rates(NEW.id);
    RETURN NULL;
  END
  $$;

CREATE TRIGGER seed_vat_rates AFTER INSERT ON public.companies
  FOR EACH ROW EXECUTE FUNCTION app._seed_vat_rates_on_company();

-- Back-fill: companies with no rate at all.
SELECT app._seed_vat_rates(c.id)
  FROM public.companies c
 WHERE NOT EXISTS (SELECT 1 FROM public.vat_rates v WHERE v.company_id = c.id);

-- 0024's body; + the label check.
CREATE OR REPLACE FUNCTION app.set_vat_rate(p_rate_bp integer, p_label text, p_active boolean DEFAULT true) RETURNS uuid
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
    IF p_label IS NOT NULL AND (length(btrim(p_label)) > 60 OR p_label ~ '[[:cntrl:]]') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.vat_rates AS r (company_id, rate_bp, label, active)
    VALUES (app.current_company_id(), p_rate_bp, nullif(btrim(p_label), ''), p_active)
    ON CONFLICT (company_id, rate_bp) DO UPDATE SET label = excluded.label, active = excluded.active
    RETURNING r.id INTO v_id;
    RETURN v_id;
  END
  $$;

ALTER FUNCTION app._seed_vat_rates(uuid) OWNER TO app_owner;
ALTER FUNCTION app._seed_vat_rates_on_company() OWNER TO app_owner;
ALTER FUNCTION app.set_vat_rate(integer, text, boolean) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._seed_vat_rates(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._seed_vat_rates_on_company() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_vat_rate(integer, text, boolean) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.set_vat_rate(integer, text, boolean) TO app_user;
