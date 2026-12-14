-- The close screen and unlock_period_once must consult the same VAT declaration rule.
-- Keep the two-argument helper private. The ledger reader supplies only a period id.
CREATE OR REPLACE FUNCTION app._ledger_period_declared(p_period_id uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('ledger.view');
    RETURN app._ledger_period_declared(app.current_company_id(), p_period_id);
  END
  $$;

ALTER FUNCTION app._ledger_period_declared(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_period_declared(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._ledger_period_declared(uuid) TO app_user;

-- A nil settlement has no journal entry. Ensure the fiscal calendar at the same
-- transaction boundary as the return, including filings through the original op.
CREATE OR REPLACE FUNCTION app.tg_vat_return_calendar() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._ledger_ensure_period(NEW.company_id, NEW.period_end);
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_vat_return_calendar() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_vat_return_calendar() FROM PUBLIC, app_user;
CREATE OR REPLACE TRIGGER vat_return_calendar BEFORE INSERT ON public.vat_returns
  FOR EACH ROW WHEN (NEW.entry_id IS NULL) EXECUTE FUNCTION app.tg_vat_return_calendar();

-- Read the two reports on one snapshot. The revision covers every line and deduction,
-- including warnings and invoice references. Sorting makes the digest independent of scan order.
CREATE OR REPLACE FUNCTION app.ledger_vat_review(p_year integer, p_period integer, p_kind text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_figures jsonb;
    v_deductions jsonb;
    v_revision text;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    IF p_kind IS NULL OR p_kind NOT IN ('monthly', 'quarterly') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT coalesce(jsonb_agg(to_jsonb(x) || jsonb_build_object(
             'base_centimes', x.base_centimes::text, 'vat_centimes', x.vat_centimes::text)
             ORDER BY to_jsonb(x)), '[]'::jsonb)
      INTO v_figures FROM app.ledger_vat_return(p_year, p_period, p_kind) x;
    SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.order_no), '[]'::jsonb)
      INTO v_deductions FROM app.ledger_vat_deductions(p_year, p_period, p_kind) x;
    v_revision := encode(sha256(convert_to(jsonb_build_array(app.current_company_id(), p_year,
                    p_period, p_kind, v_figures, v_deductions)::text, 'UTF8')), 'hex');
    -- A period overlapping an old filing of another frequency is still a live preview.
    RETURN jsonb_build_object('figures', v_figures, 'deductions', v_deductions, 'revision', v_revision,
      'filed', jsonb_array_length(v_figures) > 0 AND EXISTS (
        SELECT 1 FROM public.vat_returns r WHERE r.company_id = app.current_company_id()
          AND r.year = p_year AND r.period_no = p_period AND r.period_kind = p_kind
      ));
  END
  $$;
ALTER FUNCTION app.ledger_vat_review(integer, integer, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.ledger_vat_review(integer, integer, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.ledger_vat_review(integer, integer, text) TO app_user;

-- A revision is a precondition on the existing filing operation. Keep its event identity
-- and lock order so a lost response can be retried even after the period has been closed.
CREATE OR REPLACE FUNCTION app.declare_reviewed_vat_return_once(
  p_event uuid, p_year integer, p_period integer, p_kind text, p_revision text
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  SET plan_cache_mode = force_custom_plan
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_id uuid;
    v_kind text;
  BEGIN
    PERFORM app.require_permission('periods.close');
    PERFORM app.require_permission('ledger.view');
    IF p_revision IS NULL OR p_revision !~ '^[0-9a-f]{64}$' OR p_kind IS NULL
       OR p_kind NOT IN ('monthly', 'quarterly') OR p_year IS NULL OR p_period IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_id := app._event_begin(p_event, 'ledger_vat_declare', md5(jsonb_build_array(p_year, p_period)::text));
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('ledger_vat_declare:' || v_company::text, 41));
    SELECT s.vat_period INTO v_kind FROM public.ledger_settings s
     WHERE s.company_id = v_company AND s.live FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'ledger_not_live';
    END IF;
    IF v_kind IS DISTINCT FROM p_kind OR
       (app.ledger_vat_review(p_year, p_period, p_kind) ->> 'revision') IS DISTINCT FROM p_revision THEN
      RAISE EXCEPTION 'vat_review_changed';
    END IF;

    v_id := app.declare_vat_return_once(p_event, p_year, p_period);
    -- Payments do not take the declaration lock. At READ COMMITTED another transaction
    -- could commit after the first check. The same reads now use the actual frozen rows.
    -- Any difference rolls back the filing, settlement, checkpoint and event together.
    IF (app.ledger_vat_review(p_year, p_period, p_kind) ->> 'revision') IS DISTINCT FROM p_revision THEN
      RAISE EXCEPTION 'vat_review_changed';
    END IF;
    RETURN v_id;
  END
  $$;
ALTER FUNCTION app.declare_reviewed_vat_return_once(uuid, integer, integer, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.declare_reviewed_vat_return_once(uuid, integer, integer, text, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.declare_reviewed_vat_return_once(uuid, integer, integer, text, text) TO app_user;
