-- 1320: PIN reduction (Ali / lead 2026-12-04; reviews/pin-final-2026-12-04.md, section 3 and 4.3).
--
-- Daily work no longer asks the PIN. A few money / stock ops ask it only ABOVE a fixed amount (AMOUNT), the opening
-- balances only the first time per person and week (ONCE), and three KEEP ops only in the risky direction (WHEN). The
-- decision is taken HERE, inside the function that writes, in the same transaction (no gap between "checked" and
-- "done", every path covered: screen, batch, import, bank statement confirm, cheque outcome). Model: app._cheque_pin
-- (0993) and the payroll re-issue check (1260): the API binds the caller's own session hash (app.pin_session_hash,
-- api/src/executor.ts setUserContext) and the gate re-reads that session in auth.sessions. A database 'pin_required'
-- is already a 401 (api/src/errors.ts) and the web client already asks the PIN on any 401 pin_required and retries.
--
-- Objects:
--   app.pin_threshold(family)   the fixed thresholds, in centimes, in ONE function (strictly above = PIN). Not a company
--                               setting on purpose (a setting would be an attack door: raise it, then steal under it).
--   app._pin_ai()               the AI channel (app.ai_channel) or a connector device: every gate refuses it, at any amount.
--   app._pin_session_ok(fresh)  the bound session: same company / user / device, not shared, not revoked, not expired, a
--                               PIN once typed on it; fresh = typed or renewed in the last 60 minutes. Missing or empty
--                               hash = false (fails closed).
--   app._pin_operator()         the operator's own tools only: app.pin_operator = 'on' AND the LOGIN (session_user) is a
--                               superuser or BYPASSRLS (erp_migrator: seed CLI, the test harness). The API's login
--                               (erp_api: NOBYPASSRLS, not superuser) can never use it, whatever it sets; such a login can
--                               already write every table directly, so it opens nothing new.
--   public.pin_free_totals      the amounts passed WITHOUT a fresh PIN, per company / person / family / Casablanca day
--                               (closes the "20 payments of 9 999" trick). Written only by the gate.
--   public.pin_grants           the ONCE grant (company, person, family 'opening', time). Written only by the gate.
--   app.pin_gate()              fresh -> renew the window and pass; else pin_required.
--   app.pin_gate_amount(f, c)   fresh -> pass (the window renewed only when above the threshold; nothing counted);
--                               not fresh -> pin_required when |c| or the day's PIN-free total + |c| is above the
--                               threshold, else |c| is added to the day's total (rolled back with the transaction).
--   app.pin_gate_once(f)        fresh -> (re)store the grant, renew, pass; not fresh -> pass while the person's grant is
--                               younger than 7 days (on a personal, non-shared session), else pin_required.
--   app._pin_stock_value(i, q)  the value at cost a stock movement of q would book (app._post_stock_movement's rule).
--
-- Placement (lead brief): after the replay check (a replayed clientEventId never asks nor counts twice), before the
-- first write, with the row locked when the amount is read from a row, in the lowest function every public path of the
-- op goes through. Restated functions (each from its LATEST definition, verbatim, only the gate added):
--   app.post_cash_movement <- 1165_ledger_per_bank_account.sql:1112
--   app.count_cash <- 0032_cash.sql:286
--   app.record_supplier_payment_once <- 1165_ledger_per_bank_account.sql:989
--   app.set_payment_status <- 1185_cheque_rejection_reasons.sql:142
--   app.confirm_expense <- 1165_ledger_per_bank_account.sql:1245
--   app.salary_advance_give_once <- 1165_ledger_per_bank_account.sql:2031
--   app.post_credit_note_once <- 0055_remaining_ops.sql:30
--   app.scrap_stock_once <- 1158_scrap_stock_location_visibility.sql:11
--   app.scrap_stock_once <- 0323_stock_destruction_pv.sql:146
--   app.count_stock_once <- 0594_stock_settings_and_lots.sql:66
--   app.site_stock_count_once <- 0079_chantiers.sql:1118
--   app.stock_count_post_once <- 0741_first_count_functions.sql:487
--   app.set_customer_credit <- 0165_customer_credit.sql:308
--   app.set_customer_credit_hold <- 0186_credit_hold.sql:34
--   app.cancel_delivery_note_once <- 0102_stock_prod_ops.sql:152
--   app.cancel_receipt_once <- 0052_purchase_events.sql:135
--   app.set_opening_vat_once <- 1050_vat_reallocation_release_date.sql:512
--   app.add_customer_open_item_once <- 0199_opening_balance.sql:35
--   app.add_supplier_open_item_once <- 0199_opening_balance.sql:56

-- ---- thresholds -----------------------------------------------------------------------------------------------------
CREATE FUNCTION app.pin_threshold(p_family text) RETURNS bigint
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v bigint;
  BEGIN
    v := CASE p_family
      WHEN 'supplier_payment' THEN 1000000          -- 10 000 DH: supplier_payments.record, supplier cancel / bounce
      WHEN 'cash_move' THEN 1000000                 -- 10 000 DH: cash.move
      WHEN 'expense' THEN 200000                    --  2 000 DH: expenses.confirm (TTC)
      WHEN 'staff_advance' THEN 200000              --  2 000 DH: payroll.advance_give
      WHEN 'cash_count' THEN 200000                 --  2 000 DH: cash.count (absolute difference)
      WHEN 'scrap' THEN 200000                      --  2 000 DH: stock.scrap (value at cost)
      WHEN 'credit_note' THEN 500000                --  5 000 DH: credit_notes.post (TTC)
      WHEN 'customer_payment_undo' THEN 500000      --  5 000 DH: payments.set_status cancelled / bounced
      WHEN 'stock_adjust' THEN 500000               --  5 000 DH: stock_counts.post, stock.count, site_stock.count
      WHEN 'customer_credit' THEN 5000000           -- 50 000 DH: customers.set_credit (a raise above it; no counter)
    END;
    IF v IS NULL THEN
      RAISE EXCEPTION 'pin_family_unknown';
    END IF;
    RETURN v;
  END $$;

-- ---- state written only by the gates --------------------------------------------------------------------------------
CREATE TABLE public.pin_free_totals (
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  user_id        uuid NOT NULL,
  family         text NOT NULL CHECK (family IN ('supplier_payment', 'cash_move', 'expense', 'staff_advance', 'cash_count',
                                                 'scrap', 'credit_note', 'customer_payment_undo', 'stock_adjust')),
  day            date NOT NULL,
  total_centimes bigint NOT NULL CHECK (total_centimes >= 0),
  PRIMARY KEY (company_id, user_id, family, day),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);
CREATE TABLE public.pin_grants (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  user_id    uuid NOT NULL,
  family     text NOT NULL CHECK (family IN ('opening')),
  granted_at timestamptz NOT NULL,
  PRIMARY KEY (company_id, user_id, family),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);
ALTER TABLE public.pin_free_totals OWNER TO app_owner;
ALTER TABLE public.pin_grants OWNER TO app_owner;
ALTER TABLE public.pin_free_totals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pin_free_totals FORCE ROW LEVEL SECURITY;
ALTER TABLE public.pin_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pin_grants FORCE ROW LEVEL SECURITY;
-- The gates (definer functions) only, on the caller's own company and person; app_user has no privilege at all.
CREATE POLICY pin_free_totals_gate ON public.pin_free_totals FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND user_id = (SELECT app.current_user_id()))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND user_id = (SELECT app.current_user_id()));
CREATE POLICY pin_grants_gate ON public.pin_grants FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND user_id = (SELECT app.current_user_id()))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND user_id = (SELECT app.current_user_id()));
REVOKE ALL ON public.pin_free_totals, public.pin_grants FROM PUBLIC, app_user;

-- ---- who is asking ----------------------------------------------------------------------------------------------------
CREATE FUNCTION app._pin_ai() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(nullif(current_setting('app.ai_channel', true), ''), '0') <> '0' OR app.is_connector()
  $$;

CREATE FUNCTION app._pin_session_ok(p_fresh boolean) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM auth.sessions s
       WHERE s.token_hash = nullif(current_setting('app.pin_session_hash', true), '')
         AND (s.company_id, s.user_id, s.device_id) = (app.current_company_id(), app.current_user_id(), app.current_device_id())
         AND NOT s.shared AND s.revoked_at IS NULL AND s.expires_at > now() AND s.pin_verified_at IS NOT NULL
         AND (NOT p_fresh OR greatest(s.pin_verified_at, s.step_up_renewed_at) >= now() - interval '60 minutes'))
  $$;

CREATE FUNCTION app._pin_operator() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(current_setting('app.pin_operator', true), '') = 'on'
       AND EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = session_user AND (r.rolsuper OR r.rolbypassrls))
  $$;

-- ---- the gates --------------------------------------------------------------------------------------------------------
CREATE FUNCTION app.pin_gate() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF app._pin_ai() THEN
      RAISE EXCEPTION 'pin_required';
    END IF;
    IF app._pin_operator() THEN
      RETURN;
    END IF;
    IF NOT app._pin_session_ok(true) THEN
      RAISE EXCEPTION 'pin_required';
    END IF;
    PERFORM auth.renew_step_up(current_setting('app.pin_session_hash', true));
  END $$;

CREATE FUNCTION app.pin_gate_amount(p_family text, p_centimes bigint) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    lim bigint := app.pin_threshold(p_family);
    a bigint := abs(coalesce(p_centimes, 0));
    t bigint;
  BEGIN
    IF p_family = 'customer_credit' THEN
      RAISE EXCEPTION 'pin_family_unknown';   -- no counter for the credit limit: app.pin_gate()
    END IF;
    IF app._pin_ai() THEN
      RAISE EXCEPTION 'pin_required';
    END IF;
    IF app._pin_operator() THEN
      RETURN;
    END IF;
    IF app._pin_session_ok(true) THEN
      -- A fresh PIN: nothing counted; the window renewed only when the PIN was really needed.
      IF a > lim THEN
        PERFORM auth.renew_step_up(current_setting('app.pin_session_hash', true));
      END IF;
      RETURN;
    END IF;
    IF a > lim THEN
      RAISE EXCEPTION 'pin_required';
    END IF;
    -- The row lock of the upsert serializes two calls of the same person: both cannot pass under the ceiling.
    INSERT INTO public.pin_free_totals AS f (company_id, user_id, family, day, total_centimes)
    VALUES (app.current_company_id(), app.current_user_id(), p_family, app.today(), a)
    ON CONFLICT (company_id, user_id, family, day) DO UPDATE SET total_centimes = f.total_centimes + EXCLUDED.total_centimes
    RETURNING f.total_centimes INTO t;
    IF t > lim THEN
      RAISE EXCEPTION 'pin_required';   -- the transaction rolls back: the 401 adds nothing to the total
    END IF;
  END $$;

CREATE FUNCTION app.pin_gate_once(p_family text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_family IS DISTINCT FROM 'opening' THEN
      RAISE EXCEPTION 'pin_family_unknown';
    END IF;
    IF app._pin_ai() THEN
      RAISE EXCEPTION 'pin_required';
    END IF;
    IF app._pin_operator() THEN
      RETURN;
    END IF;
    IF app._pin_session_ok(true) THEN
      INSERT INTO public.pin_grants AS g (company_id, user_id, family, granted_at)
      VALUES (app.current_company_id(), app.current_user_id(), p_family, now())
      ON CONFLICT (company_id, user_id, family) DO UPDATE SET granted_at = EXCLUDED.granted_at;
      PERFORM auth.renew_step_up(current_setting('app.pin_session_hash', true));
      RETURN;
    END IF;
    IF app._pin_session_ok(false) AND EXISTS (
         SELECT 1 FROM public.pin_grants g
          WHERE g.company_id = app.current_company_id() AND g.user_id = app.current_user_id() AND g.family = p_family
            AND g.granted_at > now() - interval '7 days') THEN
      RETURN;
    END IF;
    RAISE EXCEPTION 'pin_required';
  END $$;

-- ---- the value at cost of a stock movement (app._post_stock_movement's own rule, item costs read as they are) --------
CREATE FUNCTION app._pin_stock_value(p_item uuid, p_qty numeric) RETURNS bigint
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    a numeric := abs(coalesce(p_qty, 0));
    q numeric;
    v bigint;
  BEGIN
    IF a = 0 THEN
      RETURN 0;
    END IF;
    SELECT k.total_qty_base, k.total_value_centimes INTO q, v FROM public.item_costs k WHERE k.company_id = c AND k.item_id = p_item;
    IF p_qty < 0 THEN
      RETURN app._outbound_value(a, coalesce(q, 0), coalesce(v, 0));
    END IF;
    IF coalesce(q, 0) > 0 THEN
      RETURN round(a * v / q)::bigint;
    END IF;
    RETURN coalesce(round(a * app._last_purchase_price(c, p_item))::bigint, 0);
  END $$;

ALTER FUNCTION app.pin_threshold(text) OWNER TO app_owner;
ALTER FUNCTION app._pin_ai() OWNER TO app_owner;
ALTER FUNCTION app._pin_session_ok(boolean) OWNER TO app_owner;
ALTER FUNCTION app._pin_operator() OWNER TO app_owner;
ALTER FUNCTION app.pin_gate() OWNER TO app_owner;
ALTER FUNCTION app.pin_gate_amount(text, bigint) OWNER TO app_owner;
ALTER FUNCTION app.pin_gate_once(text) OWNER TO app_owner;
ALTER FUNCTION app._pin_stock_value(uuid, numeric) OWNER TO app_owner;
-- Called only from the gated definer functions (as app_owner): nobody else may execute them.
REVOKE ALL ON FUNCTION app.pin_threshold(text), app._pin_ai(), app._pin_session_ok(boolean), app._pin_operator(),
  app.pin_gate(), app.pin_gate_amount(text, bigint), app.pin_gate_once(text), app._pin_stock_value(uuid, numeric)
  FROM PUBLIC, app_user;

-- Restated from 1165_ledger_per_bank_account.sql:1112 (the latest definition); only the PIN gate is new: cash.move (the only caller is app.post_cash_movement_once, after its replay check).
CREATE OR REPLACE FUNCTION app.post_cash_movement(
  p_register_id uuid, p_kind text, p_amount_centimes bigint, p_occurred_on date,
  p_note text DEFAULT NULL, p_bank_account_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_bank_id uuid;
  BEGIN
    PERFORM app.require_permission('cash.manage');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.cash_registers r WHERE r.company_id = v_company AND r.id = p_register_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_kind IS NULL OR p_kind NOT IN ('opening', 'to_bank', 'from_bank') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_occurred_on IS NULL OR p_occurred_on > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF p_kind NOT IN ('to_bank', 'from_bank') AND p_bank_account_id IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_kind IN ('to_bank', 'from_bank') THEN
      v_bank_id := app._resolve_bank_account(v_company, p_bank_account_id);
    END IF;
    IF p_kind = 'opening' THEN
      -- Under the register lock (taken by _post_cash) a second opening cannot slip in; the unique
      -- index is the backstop.
      PERFORM 1 FROM public.cash_registers r WHERE r.company_id = v_company AND r.id = p_register_id FOR UPDATE;
      IF EXISTS (SELECT 1 FROM public.cash_movements m
                  WHERE m.company_id = v_company AND m.register_id = p_register_id AND m.kind = 'opening') THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
    END IF;
    -- 1320 (PIN reduction): PIN above 10 000 DH, or when the day's PIN-free total would pass it.
    PERFORM app.pin_gate_amount('cash_move', p_amount_centimes);
    RETURN app._post_cash(p_register_id, p_kind,
                          CASE WHEN p_kind = 'to_bank' THEN -p_amount_centimes ELSE p_amount_centimes END,
                          p_occurred_on, 'manual', NULL, p_note, v_bank_id);
  END
  $$;

-- Restated from 0032_cash.sql:286 (the latest definition); only the PIN gate is new: cash.count (the only caller is app.count_cash_once, after its replay check; under the register lock).
CREATE OR REPLACE FUNCTION app.count_cash(p_register_id uuid, p_counted_centimes bigint) RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_balance bigint;
    v_diff bigint;
  BEGIN
    PERFORM app.require_permission('cash.manage');
    v_company := app.current_company_id();
    PERFORM 1 FROM public.cash_registers r WHERE r.company_id = v_company AND r.id = p_register_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_counted_centimes IS NULL OR p_counted_centimes < 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    SELECT coalesce(sum(m.amount_centimes), 0) INTO v_balance
      FROM public.cash_movements m WHERE m.company_id = v_company AND m.register_id = p_register_id;
    v_diff := p_counted_centimes - v_balance;
    IF v_diff <> 0 THEN
      -- 1320 (PIN reduction): the written-off difference (plus or minus) above 2 000 DH asks the PIN.
      PERFORM app.pin_gate_amount('cash_count', v_diff);
      PERFORM app._post_cash(p_register_id, 'count_adjustment', v_diff, app.today(), 'cash_count', NULL);
    END IF;
    RETURN v_diff;
  END
  $$;

-- Restated from 1165_ledger_per_bank_account.sql:989 (the latest definition); only the PIN gate is new: supplier_payments.record (registry: record_supplier_payment_noted -> this).
CREATE OR REPLACE FUNCTION app.record_supplier_payment_once(
  p_event uuid,
  p_supplier_id uuid,
  p_method app.payment_method,
  p_amount_centimes bigint,
  p_paid_on date,
  p_instrument jsonb,
  p_cash_register_id uuid,
  p_allocations jsonb,
  p_bank_account_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v uuid;
    h text;
    v_reg uuid := p_cash_register_id;
    active_count integer;
  BEGIN
    PERFORM app.require_permission('supplier_payments.record');
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_supplier_id, p_method, p_amount_centimes, p_paid_on, coalesce(p_instrument, '{}'::jsonb), p_cash_register_id, coalesce(p_allocations, '[]'::jsonb))::text);
    IF p_bank_account_id IS NOT NULL THEN
      h := md5(jsonb_build_array(h, p_bank_account_id)::text);
    END IF;
    v := app._event_begin(p_event, 'supplier_payment', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    -- 1320 (PIN reduction): PIN above 10 000 DH, or when the day's PIN-free supplier total would pass it. The cheque
    -- handover reaches app.record_supplier_payment directly and keeps its own PIN (app._cheque_pin, every time).
    PERFORM app.pin_gate_amount('supplier_payment', p_amount_centimes);
    IF p_method = 'cash' AND v_reg IS NULL THEN
      PERFORM app._lock_cash_registers();
      SELECT count(*), (array_agg(r.id ORDER BY r.is_default DESC, r.id))[1] INTO active_count, v_reg
        FROM public.cash_registers r WHERE r.company_id = v_company AND r.active;
      IF active_count = 0 THEN
        INSERT INTO public.cash_registers (company_id, name, active, is_default, created_by)
        VALUES (v_company, 'Caisse principale', true, true, app.current_user_id()) RETURNING id INTO v_reg;
      ELSIF active_count > 1 AND NOT EXISTS (
        SELECT 1 FROM public.cash_registers WHERE company_id = v_company AND id = v_reg AND is_default
      ) THEN
        RAISE EXCEPTION 'cash_default_required';
      END IF;
    END IF;
    v := app.record_supplier_payment(p_supplier_id, p_method, p_amount_centimes, p_paid_on, coalesce(p_instrument, '{}'::jsonb),
                                     v_reg, coalesce(p_allocations, '[]'::jsonb), NULL, NULL, p_bank_account_id);
    RETURN app._event_end(p_event, 'supplier_payment', h, v);
  END
  $$;

-- Restated from 1185_cheque_rejection_reasons.sql:142 (the latest definition); only the PIN gate is new: payments.set_status / supplier_payments.set_status (cancelled / bounced only).
CREATE OR REPLACE FUNCTION app.set_payment_status(
  p_payment_id uuid,
  p_status app.payment_status,
  p_on date,
  p_reason_code text DEFAULT NULL,
  p_reason_detail text DEFAULT NULL
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    p public.payments%ROWTYPE;
    v_ok boolean;
    v_reason text;
  BEGIN
    p := app._payment_for(p_payment_id);
    IF p_status IS NULL THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    v_ok := CASE
      WHEN p.method IN ('cheque', 'lcn') AND p.status = 'recorded' THEN p_status IN ('deposited', 'cleared', 'bounced', 'cancelled')
      WHEN p.method IN ('cheque', 'lcn') AND p.status = 'deposited' THEN p_status IN ('cleared', 'bounced')
      WHEN p.method IN ('cheque', 'lcn') AND p.status = 'cleared' THEN p_status = 'bounced'
      WHEN p.method IN ('cash', 'transfer') AND p.status = 'cleared' THEN p_status = 'cancelled'
      ELSE false
    END;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF p_on IS NULL OR p_on < p.status_changed_on OR p_on > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF p_status <> 'bounced' AND (p_reason_code IS NOT NULL OR nullif(btrim(p_reason_detail), '') IS NOT NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_status = 'bounced' THEN
      v_reason := app._resolve_rejection_reason(p.method::text, p_reason_code, p_reason_detail);
    END IF;
    -- 1320 (PIN reduction): cancelling or bouncing a payment asks the PIN above its family threshold (customer 5 000 DH,
    -- supplier 10 000 DH, with the day's PIN-free total of the family); deposited / cleared stay free. Every path
    -- comes here: payments / supplier_payments.set_status, bank_statements.confirm (bounce), the cheque outcome (after
    -- app._cheque_pin). The payment row is locked by app._payment_for.
    IF p_status IN ('cancelled', 'bounced') THEN
      PERFORM app.pin_gate_amount(CASE WHEN p.direction = 'in' THEN 'customer_payment_undo' ELSE 'supplier_payment' END, p.amount_centimes);
    END IF;
    UPDATE public.payments
       SET status = p_status,
           status_changed_on = p_on,
           reject_reason_code = CASE WHEN p_status = 'bounced' THEN p_reason_code ELSE reject_reason_code END,
           reject_reason = CASE WHEN p_status = 'bounced' THEN v_reason ELSE reject_reason END
     WHERE id = p.id;
    IF p_status IN ('bounced', 'cancelled') THEN
      UPDATE public.payment_allocations
         SET released_at = now(), released_by = app.current_user_id(), released_on = p_on
       WHERE company_id = p.company_id AND payment_id = p.id AND released_at IS NULL;
    END IF;
    IF p_status = 'cancelled' AND p.method = 'cash' THEN
      PERFORM app._post_cash(p.cash_register_id, 'reversal',
                             CASE p.direction WHEN 'in' THEN -p.amount_centimes ELSE p.amount_centimes END,
                             p_on, 'payment', p.id);
    END IF;
  END
  $$;

-- Restated from 1165_ledger_per_bank_account.sql:1245 (the latest definition); only the PIN gate is new: expenses.confirm (the only caller is app.confirm_expense_once, after its replay check).
CREATE OR REPLACE FUNCTION app.confirm_expense(p_expense_id uuid, p_fields jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    e public.expenses%ROWTYPE;
    v_year integer;
    v_number integer;
  BEGIN
    PERFORM app.require_permission('expenses.confirm');
    v_company := app.current_company_id();
    SELECT * INTO e FROM public.expenses x WHERE x.company_id = v_company AND x.id = p_expense_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF e.status NOT IN ('proposed', 'needs_check') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    p_fields := coalesce(p_fields, '{}'::jsonb);
    PERFORM app._json_keys(p_fields, ARRAY['total_centimes', 'vat_centimes', 'vat_rate_bp', 'expense_date', 'category_id',
                                           'supplier_id', 'paid_from', 'cash_register_id', 'bank_account_id', 'project_id']);
    IF p_fields ? 'total_centimes' THEN e.total_centimes := app._j_bigint(p_fields, 'total_centimes'); END IF;
    IF p_fields ? 'vat_centimes' THEN e.vat_centimes := app._j_bigint(p_fields, 'vat_centimes'); END IF;
    IF p_fields ? 'vat_rate_bp' THEN e.vat_rate_bp := app._j_int(p_fields, 'vat_rate_bp'); END IF;
    IF p_fields ? 'expense_date' THEN e.expense_date := app._j_date(p_fields, 'expense_date'); END IF;
    IF p_fields ? 'category_id' THEN e.category_id := app._j_uuid(p_fields, 'category_id'); END IF;
    IF p_fields ? 'supplier_id' THEN e.supplier_id := app._j_uuid(p_fields, 'supplier_id'); END IF;
    IF p_fields ? 'paid_from' THEN e.paid_from := app._j_text(p_fields, 'paid_from'); END IF;
    IF p_fields ? 'cash_register_id' THEN e.cash_register_id := app._j_uuid(p_fields, 'cash_register_id'); END IF;
    IF p_fields ? 'bank_account_id' THEN e.bank_account_id := app._j_uuid(p_fields, 'bank_account_id'); END IF;
    IF p_fields ? 'project_id' THEN e.project_id := app._j_uuid(p_fields, 'project_id'); END IF;

    IF e.total_centimes IS NULL OR e.total_centimes <= 0 OR e.vat_centimes IS NULL OR e.vat_centimes < 0
       OR e.vat_centimes > e.total_centimes THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF e.vat_rate_bp IS NOT NULL AND e.vat_rate_bp NOT BETWEEN 0 AND 10000 THEN
      RAISE EXCEPTION 'invalid_rate';
    END IF;
    IF e.expense_date IS NULL OR e.expense_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF e.paid_from IS NULL OR e.paid_from NOT IN ('cash', 'bank')
       OR (e.paid_from = 'cash') <> (e.cash_register_id IS NOT NULL)
       OR (e.paid_from <> 'bank' AND e.bank_account_id IS NOT NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF e.paid_from = 'bank' THEN
      e.bank_account_id := app._resolve_bank_account(v_company, e.bank_account_id);
    END IF;
    IF e.category_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.expense_categories x WHERE x.company_id = v_company AND x.id = e.category_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF e.supplier_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.suppliers x WHERE x.company_id = v_company AND x.id = e.supplier_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF e.cash_register_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.cash_registers x WHERE x.company_id = v_company AND x.id = e.cash_register_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._require_open_project(e.project_id);
    -- 1320 (PIN reduction): the expense TTC (after the reviewer's corrections) above 2 000 DH asks the PIN; row locked above.
    PERFORM app.pin_gate_amount('expense', e.total_centimes);

    v_year := extract(year FROM e.expense_date)::integer;
    v_number := app.next_document_number(v_company, 'expense', v_year);
    UPDATE public.expenses
       SET status = 'confirmed', check_reason = NULL, number = v_number, year = v_year,
           total_centimes = e.total_centimes, vat_centimes = e.vat_centimes, vat_rate_bp = e.vat_rate_bp,
           expense_date = e.expense_date, category_id = e.category_id, supplier_id = e.supplier_id, paid_from = e.paid_from,
           cash_register_id = e.cash_register_id, bank_account_id = e.bank_account_id, project_id = e.project_id,
           decided_by = app.current_user_id(), decided_at = now()
     WHERE id = e.id;
    IF e.paid_from = 'cash' THEN
      PERFORM app._post_cash(e.cash_register_id, 'expense', -e.total_centimes, e.expense_date, 'expense', e.id);
    END IF;
    IF e.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = e.ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN v_number;
  END
  $$;

-- Restated from 1165_ledger_per_bank_account.sql:2031 (the latest definition); only the PIN gate is new: payroll.advance_give.
CREATE OR REPLACE FUNCTION app.salary_advance_give_once(
  p_event uuid,
  p_employee uuid,
  p_amount_centimes bigint,
  p_given_on date,
  p_method text,
  p_bank_account uuid DEFAULT NULL,
  p_cash_register uuid DEFAULT NULL,
  p_recover_mode text DEFAULT 'next',
  p_recover_centimes bigint DEFAULT NULL,
  p_note text DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'salary_advance_give';
  v_mode text := coalesce(p_recover_mode, 'next');
  v_note text := nullif(btrim(p_note), '');
  h text;
  v uuid;
  emp public.employees%ROWTYPE;
  v_bactive boolean;
  v_set public.ledger_settings;
  v_pstatus text;
  v_ystatus text;
  v_no integer;
  v_disp text;
  v_id uuid;
  v_mv uuid;
  v_target record;
  v_target_bank uuid;
  v_journal text;
  v_label text;
  v_lines jsonb;
  v_entry uuid;
BEGIN
  PERFORM app._payroll_guard('payroll.pay');
  IF p_employee IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 OR p_amount_centimes > 100000000 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  IF p_given_on IS NULL OR p_given_on > app.today() THEN
    RAISE EXCEPTION 'invalid_date';
  END IF;
  IF p_method IS NULL OR p_method NOT IN ('virement', 'especes', 'cheque') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF v_mode NOT IN ('next', 'fixed') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF v_mode = 'fixed' AND (p_recover_centimes IS NULL OR p_recover_centimes <= 0 OR p_recover_centimes > p_amount_centimes) THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  IF v_mode = 'next' AND p_recover_centimes IS NOT NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 300 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF (p_method = 'especes') <> (p_cash_register IS NOT NULL) OR (p_method = 'especes' AND p_bank_account IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;

  h := encode(sha256(convert_to(jsonb_build_array(
    p_employee, p_amount_centimes, p_given_on, p_method, p_bank_account, p_cash_register,
    v_mode, p_recover_centimes, v_note
  )::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;

  -- Lock order: employees -> bank_accounts -> ledger_settings -> counter -> cash_register -> ledger.
  SELECT * INTO emp FROM public.employees e WHERE e.company_id = c AND e.id = p_employee FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF NOT emp.active THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF p_bank_account IS NOT NULL THEN
    SELECT b.active INTO v_bactive FROM public.bank_accounts b WHERE b.company_id = c AND b.id = p_bank_account;
    IF v_bactive IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT v_bactive THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END IF;

  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = c FOR SHARE;
  IF v_set.books_start IS NOT NULL AND p_given_on < v_set.books_start THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT p.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods p JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
   WHERE p.company_id = c AND p_given_on BETWEEN p.start_date AND p.end_date;
  IF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS NOT NULL AND v_pstatus <> 'open' THEN
    RAISE EXCEPTION 'period_locked';
  END IF;

  -- 1320 (PIN reduction): an advance above 2 000 DH asks the PIN; after the payroll privacy wall (app._payroll_guard, first),
  -- the replay check and every validation, before the first write.
  PERFORM app.pin_gate_amount('staff_advance', p_amount_centimes);

  v_no := app.next_document_number(c, 'salary_advance', extract(year FROM p_given_on)::int);
  v_disp := 'AV-' || extract(year FROM p_given_on)::int::text || '-' || lpad(v_no::text, greatest(4, length(v_no::text)), '0');
  v_id := gen_random_uuid();

  IF p_method = 'especes' THEN
    v_mv := app._post_cash(p_cash_register, 'payroll_advance', -p_amount_centimes, p_given_on, 'salary_advance', v_id, v_disp);
  END IF;

  INSERT INTO public.salary_advances (
    id, company_id, employee_id, number, display_number, given_on, amount_centimes, method,
    bank_account_id, cash_register_id, cash_movement_id, recover_mode, recover_centimes, note, created_by
  ) VALUES (
    v_id, c, p_employee, v_no, v_disp, p_given_on, p_amount_centimes, p_method,
    p_bank_account, p_cash_register, v_mv, v_mode, p_recover_centimes, v_note, app.current_user_id()
  );

  IF p_method = 'especes' THEN
    v_journal := 'CS';
  ELSE
    SELECT * INTO v_target FROM app._ledger_bank_target(c, p_bank_account);
    v_target_bank := v_target.bank_account_id;
    v_journal := v_target.journal_code;
  END IF;
  v_label := 'Avance sur salaire ' || v_disp;
  v_lines := jsonb_build_array(
    jsonb_build_object('key', 'payroll_advances', 'debit', p_amount_centimes, 'credit', 0),
    CASE WHEN p_method = 'especes'
      THEN jsonb_build_object('key', 'cash', 'cash_register_id', p_cash_register, 'debit', 0, 'credit', p_amount_centimes)
      WHEN v_target_bank IS NOT NULL
      THEN jsonb_build_object('key', 'bank', 'bank_account_id', v_target_bank, 'debit', 0, 'credit', p_amount_centimes)
      ELSE jsonb_build_object('key', 'bank', 'debit', 0, 'credit', p_amount_centimes)
    END
  );
  INSERT INTO public.ledger_payroll_settlement_events (
    company_id, source_id, source_event, kind, event_date, journal_code, label, lines, total_centimes
  ) VALUES (
    c, v_id, 'advance', 'advance', p_given_on, v_journal, v_label, v_lines, p_amount_centimes
  );

  IF coalesce(v_set.live, false) THEN
    v_entry := app._ledger_from_pay_run(v_id, 'advance');
    UPDATE public.salary_advances SET ledger_entry_id = v_entry WHERE company_id = c AND id = v_id;
  END IF;

  RETURN app._event_end(p_event, k, h, v_id);
END $$;

-- Restated from 0055_remaining_ops.sql:30 (the latest definition); only the PIN gate is new: credit_notes.post (app.post_credit_note has no other caller).
CREATE OR REPLACE FUNCTION app.post_credit_note_once(p_event uuid, p_credit_note_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    t bigint;
  BEGIN
    PERFORM app.require_permission('sales.post');
    h := md5(jsonb_build_array(p_credit_note_id)::text);
    v := app._event_begin(p_event, 'credit_note_post', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    -- 1320 (PIN reduction): the credit note TTC above 5 000 DH asks the PIN. The draft row is locked first, the order
    -- app.post_credit_note uses (draft, then the corrected invoice); its header TTC is the sum of its lines (checked there).
    SELECT abs(x.ttc_centimes) INTO t FROM public.invoices x
     WHERE x.company_id = app.current_company_id() AND x.id = p_credit_note_id AND x.kind = 'credit_note' AND x.status = 'draft'
     FOR UPDATE;
    IF FOUND THEN
      PERFORM app.pin_gate_amount('credit_note', t);
    END IF;
    PERFORM app.post_credit_note(p_credit_note_id);
    RETURN app._event_end(p_event, 'credit_note_post', h, p_credit_note_id);
  END
  $$;

-- Restated from 1158_scrap_stock_location_visibility.sql:11 (the latest definition); only the PIN gate is new: stock.scrap, quarantine form (6 arguments; the 10-argument form delegates its quarantine case here).
CREATE OR REPLACE FUNCTION app.scrap_stock_once(p_event uuid, p_item_id uuid, p_from_location_id uuid, p_batch_id uuid, p_qty_base numeric,
                                                p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    v_first uuid;
    h text;
    v_damaged uuid;
    p record;
  BEGIN
    PERFORM app.require_permission('stock.post');
    h := md5(jsonb_build_array(p_item_id, p_from_location_id, p_batch_id, p_qty_base::numeric(14,3), p_reason)::text);
    v := app._event_begin(p_event, 'stock_scrap', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT l.id INTO v_damaged FROM public.locations l
     WHERE l.company_id = app.current_company_id() AND l.kind = 'damaged' AND l.active;
    IF v_damaged IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- Source store first (inactive or hidden -> invalid_movement), before any lot or level is read.
    IF p_from_location_id IS NULL OR NOT EXISTS (
         SELECT 1 FROM public.locations l
          WHERE l.company_id = app.current_company_id() AND l.id = p_from_location_id AND l.active
            AND app.can_see_stock_location(l.id)) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    -- 1320 (PIN reduction): the value at cost of what leaves the store above 2 000 DH asks the PIN.
    PERFORM app.pin_gate_amount('scrap', app._pin_stock_value(p_item_id, -abs(coalesce(p_qty_base, 0))));
    IF p_batch_id IS NULL AND EXISTS (
         SELECT 1 FROM public.items i WHERE i.company_id = app.current_company_id() AND i.id = p_item_id AND i.tracks_batches) THEN
      FOR p IN SELECT x.batch_id, x.qty_base FROM app._fefo_pick(p_item_id, p_from_location_id, p_qty_base, true) x LOOP
        v := app._transfer_stock(p_item_id, p_from_location_id, v_damaged, p.batch_id, p.qty_base, p_reason);
        v_first := coalesce(v_first, v);
      END LOOP;
      v := v_first;
    ELSE
      v := app._transfer_stock(p_item_id, p_from_location_id, v_damaged, p_batch_id, p_qty_base, p_reason);
    END IF;
    RETURN app._event_end(p_event, 'stock_scrap', h, v);
  END
  $$;

-- Restated from 0323_stock_destruction_pv.sql:146 (the latest definition); only the PIN gate is new: stock.scrap, destruction form (10 arguments, PV).
CREATE OR REPLACE FUNCTION app.scrap_stock_once(
  p_event uuid, p_item_id uuid, p_from_location_id uuid, p_batch_id uuid, p_qty_base numeric,
  p_reason text, p_kind text, p_pv_number text, p_pv_date date, p_scan_file_id uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_id uuid;
    h text;
    v_pv_number text := regexp_replace(p_pv_number, '^[[:space:]]+|[[:space:]]+$', '', 'g');
    v_reason text := regexp_replace(p_reason, '^[[:space:]]+|[[:space:]]+$', '', 'g');
    v_qty numeric(14,3) := p_qty_base;
  BEGIN
    PERFORM app.require_permission('stock.post');
    IF p_kind = 'quarantine' AND p_pv_number IS NULL AND p_pv_date IS NULL AND p_scan_file_id IS NULL THEN
      RETURN app.scrap_stock_once(p_event, p_item_id, p_from_location_id, p_batch_id, p_qty_base, p_reason);
    END IF;
    IF p_kind IS DISTINCT FROM 'destruction' OR v_pv_number IS NULL OR char_length(v_pv_number) NOT BETWEEN 1 AND 200
       OR p_pv_date IS NULL OR p_pv_date NOT BETWEEN DATE '0001-01-01' AND DATE '9999-12-31' OR p_scan_file_id IS NULL
       OR v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 1 AND 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array(p_kind, p_item_id, p_from_location_id, p_batch_id, v_qty,
                               v_reason, v_pv_number, p_pv_date, p_scan_file_id)::text);
    v_id := app._event_begin(p_event, 'stock_scrap', h);
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;
    IF NOT app._stock_destruction_scan_access(p_scan_file_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_qty IS NULL OR v_qty <= 0 OR NOT EXISTS (
      SELECT 1 FROM public.locations l WHERE l.id = p_from_location_id AND l.company_id = c AND l.active
        AND app.can_see_stock_location(l.id)
    ) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;

    PERFORM app._require_batch_if_tracked(p_item_id, p_batch_id);
    -- 1320 (PIN reduction): the value at cost of the destroyed quantity above 2 000 DH asks the PIN.
    PERFORM app.pin_gate_amount('scrap', app._pin_stock_value(p_item_id, -v_qty));
    v_id := app._post_stock_movement(p_item_id, p_from_location_id, p_batch_id, 'adjustment', -v_qty,
                                     NULL, 'stock_destruction', p_event);
    INSERT INTO public.stock_destruction_evidence (company_id, movement_id, reason, pv_number, pv_date, scan_file_id)
      VALUES (c, v_id, v_reason, v_pv_number, p_pv_date, p_scan_file_id);
    RETURN app._event_end(p_event, 'stock_scrap', h, v_id);
  END
  $$;

-- Restated from 0594_stock_settings_and_lots.sql:66 (the latest definition); only the PIN gate is new: stock.count.
CREATE OR REPLACE FUNCTION app.count_stock_once(p_event uuid, p_item_id uuid, p_location_id uuid, p_batch_id uuid, p_counted numeric) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    v_kind app.location_kind;
    v_active boolean;
    v_level numeric;
    v_diff numeric(14,3);
  BEGIN
    PERFORM app.require_permission('stock.correct');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_item_id, p_location_id, p_batch_id, p_counted::numeric(14,3))::text);
    v := app._event_begin(p_event, 'stock_count', h);
    IF v IS NOT NULL THEN
      -- A count that moved nothing is stored with the location's id (result_id is NOT NULL): NULL again.
      RETURN CASE WHEN EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = c AND m.id = v) THEN v END;
    END IF;
    IF p_counted IS NULL OR p_counted < 0 OR p_counted >= 100000000000 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = c AND i.id = p_item_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT l.kind, l.active INTO v_kind, v_active FROM public.locations l
     WHERE l.company_id = c AND l.id = p_location_id;
    IF v_kind IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_kind = 'site' OR NOT v_active THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    PERFORM app._require_batch_if_tracked(p_item_id, p_batch_id);
    PERFORM app._check_item_batch(c, p_item_id, p_batch_id);
    PERFORM 1 FROM public.companies x WHERE x.id = c FOR SHARE;
    PERFORM app._lock_item_costs(c, p_item_id);
    v_level := app._lock_level(c, p_item_id, p_location_id, p_batch_id);
    v_diff := (p_counted::numeric(14,3) - v_level)::numeric(14,3);
    IF v_diff <> 0 THEN
      -- 1320 (PIN reduction): the adjustment's value at cost above 5 000 DH asks the PIN (item costs locked above).
      PERFORM app.pin_gate_amount('stock_adjust', app._pin_stock_value(p_item_id, v_diff));
      v := app.post_stock_movement(p_item_id, p_location_id, p_batch_id, 'adjustment', v_diff, NULL, 'stock_count', NULL, NULL);
    END IF;
    PERFORM app._event_end(p_event, 'stock_count', h, coalesce(v, p_location_id));
    RETURN v;
  END
  $$;

-- Restated from 0079_chantiers.sql:1118 (the latest definition); only the PIN gate is new: site_stock.count.
CREATE OR REPLACE FUNCTION app.site_stock_count_once(p_event uuid, p_project uuid, p_item uuid, p_batch uuid, p_counted numeric) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    v_store uuid;
    v_level numeric;
    v_diff numeric(14,3);
  BEGIN
    PERFORM app.require_permission('stock.post');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_project, p_item, p_batch, p_counted::numeric(14,3))::text);
    v := app._event_begin(p_event, 'site_stock_count', h);
    IF v IS NOT NULL THEN
      -- A count that moved nothing is stored with the store's id (result_id is NOT NULL): NULL again.
      RETURN CASE WHEN EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = c AND m.id = v) THEN v END;
    END IF;
    v_store := app._site_store(p_project);
    IF p_counted IS NULL OR p_counted < 0 OR p_counted >= 100000000000 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = c AND i.id = p_item) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._check_item_batch(c, p_item, p_batch);
    PERFORM 1 FROM public.companies x WHERE x.id = c FOR SHARE;
    PERFORM app._lock_item_costs(c, p_item);
    v_level := app._lock_level(c, p_item, v_store, p_batch);
    v_diff := (p_counted::numeric(14,3) - v_level)::numeric(14,3);
    IF v_diff <> 0 THEN
      -- 1320 (PIN reduction): the adjustment's value at cost above 5 000 DH asks the PIN (item costs locked above).
      PERFORM app.pin_gate_amount('stock_adjust', app._pin_stock_value(p_item, v_diff));
      v := app.post_stock_movement(p_item, v_store, p_batch, 'adjustment', v_diff, NULL, 'site_count', NULL, p_project);
    END IF;
    PERFORM app._event_end(p_event, 'site_stock_count', h, coalesce(v, v_store));
    RETURN v;
  END
  $$;

-- Restated from 0741_first_count_functions.sql:487 (the latest definition); only the PIN gate is new: stock_counts.post.
CREATE OR REPLACE FUNCTION app.stock_count_post_once(p_event uuid, p_count_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    s public.stock_counts;
    ln public.stock_count_lines;
    v_stale uuid[];
    v_first jsonb;
    v_year integer;
    v_number integer;
    v_level numeric;
    v_diff numeric(14,3);
    v_move uuid;
    v_cost bigint;
    v_reason text;
    v_pin bigint;
  BEGIN
    PERFORM app.require_permission('stock.correct');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_count_id)::text);
    v := app._event_begin(p_event, 'stock_count_post', h);
    IF v IS NOT NULL THEN
      RETURN app._stock_count_posted_answer(v);
    END IF;
    s := app._stock_count_lock(p_count_id);
    IF s.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._stock_count_location(s.location_id);
    IF NOT EXISTS (SELECT 1 FROM public.stock_count_lines x WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL) THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    -- A difference needs a reason ('other' a note), except on a first-count line (its stock is opened: a count).
    IF EXISTS (SELECT 1 FROM public.stock_count_lines x
                WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL AND x.counted_qty_base <> x.expected_qty_base
                  AND (x.reason IS NULL OR (x.reason = 'other' AND x.note IS NULL))
                  AND EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = c AND m.item_id = x.item_id)) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    -- S1: costs still to check on counted first-count lines: only someone who may see costs validates them.
    IF NOT app.has_permission('costs.view')
       AND EXISTS (SELECT 1 FROM public.stock_count_lines x
                    WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL AND x.cost_flagged
                      AND NOT EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = c AND m.item_id = x.item_id)) THEN
      RAISE EXCEPTION 'first_count_costs_unchecked';
    END IF;
    -- N6: an opening value that cannot be stored is refused before anything moves.
    IF EXISTS (SELECT 1 FROM public.stock_count_lines x
                 JOIN public.stock_count_line_costs k ON k.company_id = x.company_id AND k.line_id = x.id
                WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL
                  AND (x.counted_qty_base - x.expected_qty_base) * k.unit_cost_centimes > 1000000000000000) THEN
      RAISE EXCEPTION 'first_count_value_too_large';
    END IF;

    -- The stock moved since the start (unlocked read): nothing posted, the lines are flagged.
    SELECT coalesce(array_agg(x.id ORDER BY x.item_id, x.batch_id NULLS FIRST), '{}') INTO v_stale
      FROM public.stock_count_lines x
     WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL
       AND app._stock_level_now(c, x.item_id, s.location_id, x.batch_id) <> x.expected_qty_base;
    IF cardinality(v_stale) > 0 THEN
      UPDATE public.stock_count_lines x SET stale = (x.id = ANY (v_stale))
       WHERE x.count_id = s.id AND x.stale IS DISTINCT FROM (x.id = ANY (v_stale));
      RETURN jsonb_build_object('staleLines', to_jsonb(v_stale));
    END IF;

    -- Number first (documents -> counters -> item_costs), then every lock, then the movements.
    v_year := extract(year FROM app.today())::integer;
    v_number := app.next_document_number(c, 'stock_count', v_year);
    PERFORM 1 FROM public.companies x WHERE x.id = c FOR SHARE;
    -- Fable #72: a cost put in under the other basis (HT/TTC switched mid-count) is never posted, whoever validates:
    -- under the company row lock the basis cannot change until the post commits.
    IF EXISTS (SELECT 1 FROM public.stock_count_lines x
                 JOIN public.stock_count_line_costs k ON k.company_id = x.company_id AND k.line_id = x.id
                WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL
                  AND k.basis <> (SELECT co.cost_basis FROM public.companies co WHERE co.id = c)
                  AND NOT EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = c AND m.item_id = x.item_id)) THEN
      RAISE EXCEPTION 'first_count_costs_basis_changed';
    END IF;
    PERFORM app._lock_stock_rows_nowait(c, s.location_id,
      ARRAY(SELECT x.item_id FROM public.stock_count_lines x WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL
             ORDER BY x.item_id, x.batch_id NULLS FIRST),
      ARRAY(SELECT x.batch_id FROM public.stock_count_lines x WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL
             ORDER BY x.item_id, x.batch_id NULLS FIRST));
    FOR ln IN SELECT * FROM public.stock_count_lines x
               WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL
               ORDER BY x.item_id, x.batch_id NULLS FIRST LOOP
      PERFORM app._lock_item_costs(c, ln.item_id);
      v_level := app._lock_level(c, ln.item_id, s.location_id, ln.batch_id);
      IF v_level <> ln.expected_qty_base THEN
        RAISE EXCEPTION 'stale';
      END IF;
    END LOOP;
    -- Under the item_costs locks no movement can land for these items: the first-count set is final. Read once,
    -- before the first opening, so every lot line of a first-count item opens (not only the first one).
    SELECT coalesce(jsonb_object_agg(f.item_id::text, true), '{}'::jsonb) INTO v_first
      FROM (SELECT DISTINCT x.item_id FROM public.stock_count_lines x
             WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = c AND m.item_id = x.item_id)) f;
    -- 1320 (PIN reduction): ONE gate for the whole count, on the total of the ABSOLUTE line differences at cost (a fake
    -- gain cannot hide a loss): a first-count opening at its entered unit cost, any other difference at the item's cost.
    -- Under the item_costs locks taken above; no difference -> no call.
    SELECT coalesce(sum(CASE WHEN v_first ? x.item_id::text
                             THEN abs(round((x.counted_qty_base - x.expected_qty_base) * coalesce(k.unit_cost_centimes, 0)))
                             ELSE app._pin_stock_value(x.item_id, (x.counted_qty_base - x.expected_qty_base)::numeric(14,3)) END), 0)::bigint
      INTO v_pin
      FROM public.stock_count_lines x
      LEFT JOIN public.stock_count_line_costs k ON k.company_id = x.company_id AND k.line_id = x.id
     WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL AND x.counted_qty_base <> x.expected_qty_base;
    IF EXISTS (SELECT 1 FROM public.stock_count_lines x
                WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL AND x.counted_qty_base <> x.expected_qty_base) THEN
      PERFORM app.pin_gate_amount('stock_adjust', v_pin);
    END IF;
    FOR ln IN SELECT * FROM public.stock_count_lines x
               WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL
               ORDER BY x.item_id, x.batch_id NULLS FIRST LOOP
      v_diff := (ln.counted_qty_base - ln.expected_qty_base)::numeric(14,3);
      v_move := NULL;
      v_reason := ln.reason;
      IF v_first ? ln.item_id::text THEN
        v_reason := coalesce(ln.reason, 'count');
        IF v_diff > 0 THEN
          SELECT k.unit_cost_centimes INTO v_cost FROM public.stock_count_line_costs k WHERE k.company_id = c AND k.line_id = ln.id;
          v_move := app._post_stock_movement(ln.item_id, s.location_id, ln.batch_id, 'opening', v_diff,
                                             round(v_diff * coalesce(v_cost, 0))::bigint,
                                             'stock_count_line', ln.id, NULL, now(), 0);
        END IF;
      ELSIF v_diff <> 0 THEN
        -- Only an item that got its first movement elsewhere between the check and the locks can come here
        -- without a reason (it was a first-count line at the check): it is a count.
        v_reason := coalesce(ln.reason, 'count');
        v_move := app._post_stock_movement(ln.item_id, s.location_id, ln.batch_id, 'adjustment', v_diff, NULL,
                                           'stock_count_line', ln.id, NULL, now(), 0);
      END IF;
      UPDATE public.stock_count_lines x SET movement_id = v_move, stale = false, reason = v_reason WHERE x.id = ln.id;
    END LOOP;
    UPDATE public.stock_count_lines x SET stale = false WHERE x.count_id = s.id AND x.stale;
    UPDATE public.stock_counts x
       SET status = 'posted', number = v_number, year = v_year, posted_by = app.current_user_id(), posted_at = now()
     WHERE x.id = s.id;
    PERFORM app._event_end(p_event, 'stock_count_post', h, s.id);
    RETURN app._stock_count_posted_answer(s.id);
  END
  $$;

-- Restated from 0165_customer_credit.sql:308 (the latest definition); only the PIN gate is new: customers.set_credit (the only caller is app.set_customer_credit_once, after its replay check).
CREATE OR REPLACE FUNCTION app.set_customer_credit(p_customer uuid, p_limit bigint, p_days integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_old bigint;
  BEGIN
    PERFORM app.require_permission('credit.manage');
    v_company := app.current_company_id();
    IF p_limit IS NOT NULL AND (p_limit < 0 OR p_limit > 1000000000000) THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_days IS NOT NULL AND (p_days < 0 OR p_days > 3650) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT c.credit_limit_centimes INTO v_old FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- 1320 (PIN reduction): RAISING the limit (NULL = no limit = infinite) to more than 50 000 DH or to "no limit" asks
    -- the PIN; lowering it, the same value, a raise up to 50 000 DH, the days setting, none -> none: free. No counter.
    IF v_old IS NOT NULL AND (p_limit IS NULL OR p_limit > v_old)
       AND (p_limit IS NULL OR p_limit > app.pin_threshold('customer_credit')) THEN
      PERFORM app.pin_gate();
    END IF;
    UPDATE public.customers c SET credit_limit_centimes = p_limit, max_overdue_days = p_days
     WHERE c.company_id = v_company AND c.id = p_customer
       AND (c.credit_limit_centimes, c.max_overdue_days) IS DISTINCT FROM (p_limit, p_days);
    RETURN p_customer;
  END
  $$;

-- Restated from 0186_credit_hold.sql:34 (the latest definition); only the PIN gate is new: customers.set_credit_hold (the only caller is app.set_customer_credit_hold_once, after its replay check).
CREATE OR REPLACE FUNCTION app.set_customer_credit_hold(p_customer uuid, p_on boolean, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_reason  text;
    v_held    boolean;
  BEGIN
    PERFORM app.require_permission('credit.manage');
    v_company := app.current_company_id();
    v_reason := btrim(coalesce(p_reason, ''));
    IF p_on IS NULL OR v_reason = '' OR length(v_reason) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT c.credit_hold INTO v_held FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- 1320 (PIN reduction): LIFTING a hold that is on asks the PIN; putting one on (or keeping it) is free.
    IF coalesce(v_held, false) AND NOT p_on THEN
      PERFORM app.pin_gate();
    END IF;
    UPDATE public.customers c
       SET credit_hold = p_on, credit_hold_reason = v_reason, credit_hold_at = now(), credit_hold_by = app.current_user_id()
     WHERE c.company_id = v_company AND c.id = p_customer
       AND (c.credit_hold, c.credit_hold_reason) IS DISTINCT FROM (p_on, v_reason);
    RETURN p_customer;
  END
  $$;

-- Restated from 0102_stock_prod_ops.sql:152 (the latest definition); only the PIN gate is new: deliveries.cancel (app.cancel_delivery_note has no other caller).
CREATE OR REPLACE FUNCTION app.cancel_delivery_note_once(p_event uuid, p_delivery_note_id uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    st app.delivery_status;
  BEGIN
    PERFORM app.require_permission('sales.post');
    IF p_event IS NULL THEN
      -- 1320 (PIN reduction): cancelling a POSTED note asks the PIN (it hides goods that left); a draft is free.
      -- The note is locked first, as app.cancel_delivery_note does.
      SELECT x.status INTO st FROM public.delivery_notes x
       WHERE x.company_id = app.current_company_id() AND x.id = p_delivery_note_id FOR UPDATE;
      IF st = 'posted' THEN
        PERFORM app.pin_gate();
      END IF;
      PERFORM app.cancel_delivery_note(p_delivery_note_id, p_reason);
      RETURN p_delivery_note_id;
    END IF;
    h := md5(jsonb_build_array(p_delivery_note_id, p_reason)::text);
    v := app._event_begin(p_event, 'delivery_cancel', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    -- 1320 (PIN reduction): cancelling a POSTED note asks the PIN (it hides goods that left); a draft is free.
    -- The note is locked first, as app.cancel_delivery_note does.
    SELECT x.status INTO st FROM public.delivery_notes x
     WHERE x.company_id = app.current_company_id() AND x.id = p_delivery_note_id FOR UPDATE;
    IF st = 'posted' THEN
      PERFORM app.pin_gate();
    END IF;
    PERFORM app.cancel_delivery_note(p_delivery_note_id, p_reason);
    RETURN app._event_end(p_event, 'delivery_cancel', h, p_delivery_note_id);
  END
  $$;

-- Restated from 0052_purchase_events.sql:135 (the latest definition); only the PIN gate is new: receipts.cancel.
CREATE OR REPLACE FUNCTION app.cancel_receipt_once(p_event uuid, p_receipt_id uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    st app.receipt_status;
  BEGIN
    PERFORM app.require_permission('purchases.post');
    h := md5(jsonb_build_array(p_receipt_id, p_reason)::text);
    v := app._event_begin(p_event, 'receipt_cancel', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    -- 1320 (PIN reduction): cancelling a POSTED receipt asks the PIN (it hides goods received); a draft is free. The receipt
    -- is locked first. site_stock.cancel_direct_receipt reaches app.cancel_receipt directly and keeps its own PIN (stepUp).
    SELECT x.status INTO st FROM public.receipts x WHERE x.company_id = app.current_company_id() AND x.id = p_receipt_id FOR UPDATE;
    IF st = 'posted' THEN
      PERFORM app.pin_gate();
    END IF;
    PERFORM app.cancel_receipt(p_receipt_id, p_reason);
    RETURN app._event_end(p_event, 'receipt_cancel', h, p_receipt_id);
  END
  $$;

-- Restated from 1050_vat_reallocation_release_date.sql:512 (the latest definition); only the PIN gate is new: ledger.opening_vat_set (ONCE).
CREATE OR REPLACE FUNCTION app.set_opening_vat_once(p_event uuid, p_kind text, p_document_id uuid, p_vat_centimes bigint, p_rate_bp integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    v_total   bigint;
    v_decl    date;
    v_id      uuid;
  BEGIN
    PERFORM app.require_permission('ledger.setup');
    v_company := app.current_company_id();
    IF p_kind IS NULL OR p_kind NOT IN ('invoice', 'supplier_invoice') OR p_document_id IS NULL OR p_rate_bp IS NULL
       OR p_rate_bp NOT BETWEEN 0 AND 10000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_vat_centimes IS NULL OR p_vat_centimes < 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    h := md5(jsonb_build_array(p_kind, p_document_id, p_vat_centimes, p_rate_bp)::text);
    v := app._event_begin(p_event, 'ledger_opening_vat', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    -- 1320 (PIN reduction): opening balances: PIN the first time, then 7 days free for this person (app.pin_gate_once).
    PERFORM app.pin_gate_once('opening');
    IF p_kind = 'invoice' THEN
      SELECT i.ttc_centimes INTO v_total FROM public.invoices i
       WHERE i.company_id = v_company AND i.id = p_document_id AND i.kind::text = 'opening' AND i.status::text = 'posted' FOR UPDATE;
    ELSE
      SELECT s.total_centimes INTO v_total FROM public.supplier_invoices s
       WHERE s.company_id = v_company AND s.id = p_document_id AND s.kind::text = 'opening' AND s.status::text = 'confirmed' FOR UPDATE;
    END IF;
    IF v_total IS NULL THEN
      IF EXISTS (SELECT 1 FROM public.invoices i WHERE i.company_id = v_company AND i.id = p_document_id AND p_kind = 'invoice')
         OR EXISTS (SELECT 1 FROM public.supplier_invoices s WHERE s.company_id = v_company AND s.id = p_document_id AND p_kind = 'supplier_invoice') THEN
        RAISE EXCEPTION 'invalid_event';   -- not an opening document
      END IF;
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_vat_centimes > v_total THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    v_decl := app._ledger_vat_declared_through(v_company);
    IF v_decl IS NOT NULL AND EXISTS (
         SELECT 1 FROM public.payment_allocations al
          CROSS JOIN LATERAL (
            SELECT app._ledger_vat_pay_eff(al.company_id, al.payment_id) AS peff,
                   app._alloc_hold_day(al.company_id, al.id, al.payment_id, al.invoice_id, al.supplier_invoice_id, al.created_at) AS hday
          ) d
          WHERE al.company_id = v_company AND (al.invoice_id = p_document_id OR al.supplier_invoice_id = p_document_id)
            AND d.peff IS NOT NULL AND greatest(d.peff, coalesce(d.hday, d.peff)) <= v_decl) THEN  -- 1050 (#188)
      RAISE EXCEPTION 'document_linked';
    END IF;
    IF p_kind = 'invoice' THEN
      INSERT INTO public.ledger_opening_vat (company_id, invoice_id, vat_centimes, vat_rate_bp, created_by)
      VALUES (v_company, p_document_id, p_vat_centimes, p_rate_bp, app.current_user_id())
      ON CONFLICT (company_id, invoice_id) DO UPDATE SET vat_centimes = EXCLUDED.vat_centimes, vat_rate_bp = EXCLUDED.vat_rate_bp
      RETURNING id INTO v_id;
    ELSE
      INSERT INTO public.ledger_opening_vat (company_id, supplier_invoice_id, vat_centimes, vat_rate_bp, created_by)
      VALUES (v_company, p_document_id, p_vat_centimes, p_rate_bp, app.current_user_id())
      ON CONFLICT (company_id, supplier_invoice_id) DO UPDATE SET vat_centimes = EXCLUDED.vat_centimes, vat_rate_bp = EXCLUDED.vat_rate_bp
      RETURNING id INTO v_id;
    END IF;
    RETURN app._event_end(p_event, 'ledger_opening_vat', h, v_id);
  END
  $$;

-- Restated from 0199_opening_balance.sql:35 (the latest definition); only the PIN gate is new: customer_open_items.add (ONCE).
CREATE OR REPLACE FUNCTION app.add_customer_open_item_once(p_event uuid, p_customer_id uuid, p_reference text, p_amount_centimes bigint,
                                                p_date date, p_due_date date)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.post');
    h := md5(jsonb_build_array(p_customer_id, p_reference, p_amount_centimes, p_date, p_due_date)::text);
    v := app._event_begin(p_event, 'customer_open_item', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    -- 1320 (PIN reduction): opening balances: PIN the first time, then 7 days free for this person (app.pin_gate_once).
    PERFORM app.pin_gate_once('opening');
    v := app.add_customer_open_item(p_customer_id, p_reference, p_amount_centimes, p_date, p_due_date);
    RETURN app._event_end(p_event, 'customer_open_item', h, v);
  END
  $$;

-- Restated from 0199_opening_balance.sql:56 (the latest definition); only the PIN gate is new: supplier_open_items.add (ONCE).
CREATE OR REPLACE FUNCTION app.add_supplier_open_item_once(p_event uuid, p_supplier_id uuid, p_reference text, p_supplier_ref text,
                                                p_amount_centimes bigint, p_date date, p_due_date date)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('purchases.post');
    h := md5(jsonb_build_array(p_supplier_id, p_reference, p_supplier_ref, p_amount_centimes, p_date, p_due_date)::text);
    v := app._event_begin(p_event, 'supplier_open_item', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    -- 1320 (PIN reduction): opening balances: PIN the first time, then 7 days free for this person (app.pin_gate_once).
    PERFORM app.pin_gate_once('opening');
    v := app.add_supplier_open_item(p_supplier_id, p_reference, p_supplier_ref, p_amount_centimes, p_date, p_due_date);
    RETURN app._event_end(p_event, 'supplier_open_item', h, v);
  END
  $$;
