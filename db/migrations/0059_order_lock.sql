-- 0059: order lock "as Odoo" (plan 4b verdict, Brief L: docs/superpowers/plans/2026-11-18-plan-4b-verdict-lock-and-trial.md).
--
-- 1. sales_orders.locked (yes / no BESIDE the status, not a status) and the company setting
--    companies.lock_confirmed_orders ("Verrouiller les ventes confirmées", default off as Odoo).
--    The setting is readable by members (column grant, like invoicing_live); only
--    app.set_company_lock_confirmed_orders writes it (company.edit).
-- 2. sales_orders_immutable recreated: after insert only `status` and `locked` may change (every role,
--    app_owner included).
-- 3. BEFORE INSERT trigger: NEW.locked := the company's setting. One place covers every way an order
--    is born (quotes.confirm, quotes.accept, app.create_sales_order); a client value never arrives.
--    Turning the setting on later does NOT lock existing orders (as Odoo).
-- 4. app.lock_sales_order / app.unlock_sales_order (sales.manage): lock = open AND unlocked ->
--    locked; unlock = locked -> unlocked. Otherwise invalid_transition; another company's id ->
--    not_found. They touch one column (no delivery note changes); the audit_row trigger logs who /
--    when (one audit line each).
-- 5. app.cancel_sales_order / app.close_sales_order: the 0058 bodies + one rule: a locked order ->
--    invalid_transition (checked after not_found, before document_linked; nothing changes).
--    Deliveries and invoicing on a locked order go on (no change to those functions).
-- 6. app.set_company_lock_confirmed_orders(boolean): company.edit, modelled on
--    app.set_company_prices_include_vat (NULL -> invalid_event).

-- ---------------------------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.sales_orders ADD COLUMN locked boolean NOT NULL DEFAULT false;
ALTER TABLE public.companies ADD COLUMN lock_confirmed_orders boolean NOT NULL DEFAULT false;
GRANT SELECT (lock_confirmed_orders) ON public.companies TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Immutability: status and locked only
-- ---------------------------------------------------------------------------------------------

DROP TRIGGER sales_orders_immutable ON public.sales_orders;
CREATE TRIGGER sales_orders_immutable BEFORE UPDATE OR DELETE ON public.sales_orders
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('header', '', 'status', 'locked');

-- ---------------------------------------------------------------------------------------------
-- 3. Born locked when the company says so
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.tg_sales_order_born_locked() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    NEW.locked := coalesce((SELECT c.lock_confirmed_orders FROM public.companies c WHERE c.id = NEW.company_id), false);
    RETURN NEW;
  END
  $$;

CREATE TRIGGER sales_orders_born_locked BEFORE INSERT ON public.sales_orders
  FOR EACH ROW EXECUTE FUNCTION app.tg_sales_order_born_locked();

-- ---------------------------------------------------------------------------------------------
-- 4. Lock / unlock
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.lock_sales_order(p_order_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status app.sales_order_status;
    v_locked boolean;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    SELECT o.status, o.locked INTO v_status, v_locked FROM public.sales_orders o
     WHERE o.company_id = app.current_company_id() AND o.id = p_order_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'open' OR v_locked THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    UPDATE public.sales_orders SET locked = true WHERE id = p_order_id;
  END
  $$;

CREATE FUNCTION app.unlock_sales_order(p_order_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status app.sales_order_status;
    v_locked boolean;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    SELECT o.status, o.locked INTO v_status, v_locked FROM public.sales_orders o
     WHERE o.company_id = app.current_company_id() AND o.id = p_order_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT v_locked THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    UPDATE public.sales_orders SET locked = false WHERE id = p_order_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Cancel / close refuse a locked order (0058 bodies + the locked rule)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.close_sales_order(p_order_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.sales_order_status;
    v_locked boolean;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    PERFORM 1 FROM public.delivery_notes d
     WHERE d.company_id = v_company AND d.sales_order_id = p_order_id AND d.status = 'draft'
     ORDER BY d.id FOR UPDATE;
    SELECT o.status, o.locked INTO v_status, v_locked FROM public.sales_orders o
     WHERE o.company_id = v_company AND o.id = p_order_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'open' OR v_locked THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    PERFORM app._cancel_order_draft_notes(p_order_id, 'commande clôturée');
    UPDATE public.sales_orders SET status = 'closed' WHERE id = p_order_id;
  END
  $$;

CREATE OR REPLACE FUNCTION app.cancel_sales_order(p_order_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.sales_order_status;
    v_locked boolean;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    PERFORM 1 FROM public.delivery_notes d
     WHERE d.company_id = v_company AND d.sales_order_id = p_order_id AND d.status = 'draft'
     ORDER BY d.id FOR UPDATE;
    SELECT o.status, o.locked INTO v_status, v_locked FROM public.sales_orders o
     WHERE o.company_id = v_company AND o.id = p_order_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'open' OR v_locked THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF app._sales_order_linked(p_order_id) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    PERFORM app._cancel_order_draft_notes(p_order_id, 'commande annulée');
    UPDATE public.sales_orders SET status = 'cancelled' WHERE id = p_order_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. The setting
-- ---------------------------------------------------------------------------------------------

-- company.edit. NULL -> invalid_event. Orders already made keep their lock state.
CREATE FUNCTION app.set_company_lock_confirmed_orders(p_value boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('company.edit');
    IF p_value IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.companies SET lock_confirmed_orders = p_value
     WHERE id = app.current_company_id() AND lock_confirmed_orders IS DISTINCT FROM p_value;
  END
  $$;

ALTER FUNCTION app.tg_sales_order_born_locked() OWNER TO app_owner;
ALTER FUNCTION app.lock_sales_order(uuid) OWNER TO app_owner;
ALTER FUNCTION app.unlock_sales_order(uuid) OWNER TO app_owner;
ALTER FUNCTION app.set_company_lock_confirmed_orders(boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_sales_order_born_locked() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.lock_sales_order(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.unlock_sales_order(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_company_lock_confirmed_orders(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lock_sales_order(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.unlock_sales_order(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_company_lock_confirmed_orders(boolean) TO app_user;
