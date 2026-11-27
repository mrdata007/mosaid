-- 0727 (W3-A2, GA-01 phase 1, spec specs/w3a-money-2026-11-27.md section 1 + addendum; money, REVIEW STOP):
-- new companies value their stock WITHOUT the recoverable VAT, and the owner can say so himself.
--
-- Cause (swarm GA-01): companies.cost_basis defaults to 'ttc' (0016:31), so a VAT payer's receipts carried the
-- VAT into the movement value, the CMUP, the stock value and the cost of sales (9,33 instead of 8,31).
-- Meaning fixed by the ledger plan D3 and the accountant (docs/reviews/reponses-comptable-2026-11-27.md, 1.1):
--   'ht'  = the company recovers the VAT on its purchases: stock and costs exclude it (CGNC: acquisition cost
--           without the recoverable tax).
--   'ttc' = the company is outside VAT (auto-entrepreneur, exempt activity without a right to deduct): the VAT
--           is part of its cost.
--
-- 1. Column default 'ht': one line that covers every creation path, present and future
--    (app.admin_create_company_with_seats, create-company --link, seed-trades, the back office). Rows that
--    exist are NOT touched: a company that already has movements keeps the basis they were valued on (the
--    ttc -> ht switch is a separate tool, 0728-0730, phase 2). The live pilot (Mon Atelier) was verified 'ht' on
--    live on 2026-11-27 (switched by the lead with Ali's yes): nothing to migrate for it.
--    Staff can still create an outside-VAT company on 'ttc' (create-company --outside-vat).
-- 2. app.set_company_cost_basis_once(event, basis): the owner's answer to "Votre société récupère-t-elle la TVA
--    sur ses achats ?" (Comptabilité > Paramètres, PIN in the contract). OWNER only (app.require_owner, as the
--    other owner switches), then the same lock order and rule as app.set_company_cost_basis (0017): company
--    row FOR UPDATE first, then: a ledger was ever switched on (a ledger_activations row: live OR paused) ->
--    ledger_live_basis (bills were or will be posted on the current basis; changing it under the books is a staff
--    job); then look for a movement -> basis_locked. app._post_stock_movement (0407) takes a
--    share lock on the same row before it reads the basis, so a first movement and the answer never cross.
--    Inside the client-event wrapper (kind 'cost_basis_set', result = the company id; a replay returns the
--    same id and changes nothing). The old costs.edit app.set_company_cost_basis stays as it is (tests use it).
-- 3. app.company_cost_basis_status() (any member, read only): what the screen needs in one call:
--    costBasis and locked (one stock movement exists) for every member; vatOnSales (ttc only: one posted invoice
--    with VAT > 0, the same test as app.ledger_activate's basis_conflict, 0314:479; false on 'ht' where it does not
--    matter), ledgerLive (the ledger was switched on: live or paused, the same test as the refusal above) and
--    vatProrataBp only for the owner or a holder of ledger.view / vat.view (others get false / false / 10000, the
--    neutral values: these are accounting facts). vatProrataBp: ledger settings, 10000 without a row; the screen warns
--    below 100 %, prorata into cost is later, 0731 reserved).
--
-- Not changed here, on purpose: app._post_stock_movement, app.confirm_supplier_invoice, the ledger builders,
-- app.vat_summary_range (the VAT screen labels the purchase side under 'ttc' itself: no SQL, spec decision 5).

-- ---------------------------------------------------------------------------------------------
-- 1. New companies: 'ht'
-- ---------------------------------------------------------------------------------------------

-- A default change rewrites no row and fires no trigger.
ALTER TABLE public.companies ALTER COLUMN cost_basis SET DEFAULT 'ht';

-- ---------------------------------------------------------------------------------------------
-- 2. The owner's answer, replay-safe
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.set_company_cost_basis_once(p_event uuid, p_basis app.cost_basis) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_owner();
    v_company := app.current_company_id();
    IF p_basis IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array(p_basis::text)::text);
    v := app._event_begin(p_event, 'cost_basis_set', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    -- Lock order of 0017: the company row first, then the movement test (see the header).
    PERFORM 1 FROM public.companies c WHERE c.id = v_company FOR UPDATE;
    -- A ledger switched on once (live or paused) books on the current basis: never change it under the books.
    IF EXISTS (SELECT 1 FROM public.ledger_activations a WHERE a.company_id = v_company)
       OR coalesce((SELECT s.live FROM public.ledger_settings s WHERE s.company_id = v_company), false) THEN
      RAISE EXCEPTION 'ledger_live_basis';
    END IF;
    IF EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = v_company) THEN
      RAISE EXCEPTION 'basis_locked';
    END IF;
    UPDATE public.companies SET cost_basis = p_basis WHERE id = v_company AND cost_basis IS DISTINCT FROM p_basis;
    RETURN app._event_end(p_event, 'cost_basis_set', h, v_company);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Status for the screen
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.company_cost_basis_status() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_basis app.cost_basis;
    v_sees boolean;
  BEGIN
    PERFORM app.require_member();
    v_company := app.current_company_id();
    v_sees := app.is_owner() OR app.has_permission('ledger.view') OR app.has_permission('vat.view');
    SELECT c.cost_basis INTO v_basis FROM public.companies c WHERE c.id = v_company;
    RETURN jsonb_build_object(
      'costBasis', v_basis::text,
      'locked', EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = v_company),
      'vatOnSales', v_sees AND v_basis = 'ttc' AND EXISTS (SELECT 1 FROM public.invoices i
                                                            WHERE i.company_id = v_company AND i.status = 'posted' AND i.vat_centimes > 0),
      'ledgerLive', v_sees AND (EXISTS (SELECT 1 FROM public.ledger_activations a WHERE a.company_id = v_company)
                                OR coalesce((SELECT s.live FROM public.ledger_settings s WHERE s.company_id = v_company), false)),
      'vatProrataBp', CASE WHEN v_sees
                           THEN coalesce((SELECT s.vat_prorata_bp FROM public.ledger_settings s WHERE s.company_id = v_company), 10000)
                           ELSE 10000 END);
  END
  $$;

ALTER FUNCTION app.set_company_cost_basis_once(uuid, app.cost_basis) OWNER TO app_owner;
ALTER FUNCTION app.company_cost_basis_status() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_company_cost_basis_once(uuid, app.cost_basis) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.company_cost_basis_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_company_cost_basis_once(uuid, app.cost_basis) TO app_user;
GRANT EXECUTE ON FUNCTION app.company_cost_basis_status() TO app_user;
