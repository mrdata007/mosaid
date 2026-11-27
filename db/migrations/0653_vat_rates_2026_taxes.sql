-- 0653: Comptabilité -> Configuration -> Taxes follows the VAT 2026 allow list {0 %, 10 %, 20 %}.
--
-- Trade swarm 2026-11-26 (BTP-002, EPI-007): "Nouveau" in Taxes saved 7 %, 14 % and 13 % in 2026 without a
-- word, and "creating" a rate already in the list silently renamed that row (app.set_vat_rate is one upsert
-- on (company, rate)). New companies were seeded with 7 % and 14 % active.
--
-- 1. app.create_vat_rate(rate, label) (company.edit), the "Nouveau" of the Taxes screen: label checks as
--    0217; from 2026-01-01 (app.today()) a rate outside 0 / 1000 / 2000 -> 'vat_rate_retired'; a rate already
--    in the company's list -> 'vat_rate_exists' (nothing renamed: the screen sends to "Modifier"). Adds the
--    rate active.
-- 2. app.set_vat_rate restated from 0217 ("Modifier": a rate's name and Active box): unchanged, plus from
--    2026-01-01 a rate outside the allow list cannot be saved ACTIVE -> 'vat_rate_retired'. Turning a retired
--    rate off, or renaming it while it stays off, is still allowed (the row stays for 2025 history: a used
--    rate is never deleted). Checked after the label checks (an invalid name still says invalid_event).
-- 2b. app.save_vat_rate(rate, label, active, create) (review of PR #61): the one function the API op vat.save_rate
--    calls (every write op is one app.* call): create true -> app.create_vat_rate (active), false ->
--    app.set_vat_rate; create NULL -> invalid_event. Security invoker: the two functions check company.edit.
--    (0653 edited in place before merge.)
-- 3. app._seed_vat_rates restated from 0217: new companies get 20 %, 10 %, 0 % active and 14 % / 7 % INACTIVE
--    (kept for documents dated before 2026, hidden from new lines). Existing ordinary companies are not
--    changed (their 7 % / 14 % stay as their accountant left them; the line triggers of 0650-0652 refuse
--    them on anything dated from 2026 anyway).
-- 4. Test companies (app.test_companies, the swarm copies): every rate outside the allow list is made
--    inactive, now (back-fill) and when a company is registered as a test company (AFTER INSERT trigger on
--    app.test_companies). clone-company copies vat_rates with triggers off after registering the company, so
--    it calls app._vat_2026_test_company_rates itself after the copy (api/src/cli/clone-company.ts).

-- 1. "Nouveau".
CREATE FUNCTION app.create_vat_rate(p_rate_bp integer, p_label text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('company.edit');
    IF p_rate_bp IS NULL OR p_rate_bp < 0 OR p_rate_bp > 10000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_label IS NOT NULL AND (length(btrim(p_label)) > 60 OR p_label ~ '[[:cntrl:]]') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF app.today() >= DATE '2026-01-01' AND NOT app.vat_2026_rate_ok(p_rate_bp) THEN
      RAISE EXCEPTION 'vat_rate_retired';
    END IF;
    INSERT INTO public.vat_rates (company_id, rate_bp, label, active)
    VALUES (v_company, p_rate_bp, nullif(btrim(p_label), ''), true)
    ON CONFLICT (company_id, rate_bp) DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'vat_rate_exists';
    END IF;
    RETURN v_id;
  END
  $$;
ALTER FUNCTION app.create_vat_rate(integer, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.create_vat_rate(integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_vat_rate(integer, text) TO app_user;

-- 2. "Modifier": 0217's body; + a retired rate cannot be saved active from 2026.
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
    IF p_active AND app.today() >= DATE '2026-01-01' AND NOT app.vat_2026_rate_ok(p_rate_bp) THEN
      RAISE EXCEPTION 'vat_rate_retired';
    END IF;
    INSERT INTO public.vat_rates AS r (company_id, rate_bp, label, active)
    VALUES (app.current_company_id(), p_rate_bp, nullif(btrim(p_label), ''), p_active)
    ON CONFLICT (company_id, rate_bp) DO UPDATE SET label = excluded.label, active = excluded.active
    RETURNING r.id INTO v_id;
    RETURN v_id;
  END
  $$;

-- 2b. The op's one entry point: "Nouveau" (create) or "Modifier".
CREATE FUNCTION app.save_vat_rate(p_rate_bp integer, p_label text, p_active boolean, p_create boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_create IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_create THEN
      RETURN app.create_vat_rate(p_rate_bp, p_label);
    END IF;
    RETURN app.set_vat_rate(p_rate_bp, p_label, p_active);
  END
  $$;
ALTER FUNCTION app.save_vat_rate(integer, text, boolean, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.save_vat_rate(integer, text, boolean, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.save_vat_rate(integer, text, boolean, boolean) TO app_user;

-- 3. The seed of a new company: 14 % and 7 % inactive.
CREATE OR REPLACE FUNCTION app._seed_vat_rates(p_company uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    INSERT INTO public.vat_rates (company_id, rate_bp, label, active)
    SELECT p_company, r.rate_bp, r.label, r.active
      FROM (VALUES (2000, 'TVA 20 %', true), (1400, 'TVA 14 %', false), (1000, 'TVA 10 %', true),
                   (700, 'TVA 7 %', false), (0, 'Exonéré (0 %)', true))
             AS r (rate_bp, label, active)
    ON CONFLICT (company_id, rate_bp) DO NOTHING
  $$;

-- 4. Test companies: every rate outside the allow list inactive.
CREATE FUNCTION app._vat_2026_test_company_rates(p_company uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    UPDATE public.vat_rates r SET active = false
     WHERE r.company_id = p_company AND r.active AND NOT app.vat_2026_rate_ok(r.rate_bp)
       AND EXISTS (SELECT 1 FROM app.test_companies t WHERE t.company_id = p_company)
  $$;
ALTER FUNCTION app._vat_2026_test_company_rates(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._vat_2026_test_company_rates(uuid) FROM PUBLIC;

CREATE FUNCTION app.tg_test_company_vat_2026() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._vat_2026_test_company_rates(NEW.company_id);
    RETURN NULL;
  END
  $$;
ALTER FUNCTION app.tg_test_company_vat_2026() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_test_company_vat_2026() FROM PUBLIC;

CREATE TRIGGER vat_2026 AFTER INSERT ON app.test_companies
  FOR EACH ROW EXECUTE FUNCTION app.tg_test_company_vat_2026();

-- Back-fill: the test companies already registered.
SELECT app._vat_2026_test_company_rates(t.company_id) FROM app.test_companies t;
