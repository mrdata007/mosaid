-- 0186: manual credit hold on a customer (Ali 2026-11-20, "Yes sure" to the G3-G6 open point; typical use: after a
-- bounced cheque). The 0165 credit check stays WARN ONLY; this is a separate, manual switch.
--
-- 1. customers.credit_hold (+ reason, when, who). Written ONLY by app.set_customer_credit_hold (credit.manage; the
--    owner holds every code). A reason is required to put on AND to lift; the audit trail (customers is audited)
--    keeps every change with its reason.
-- 2. While on hold:
--    - confirming is refused: every sales order is born by an INSERT inside the confirm flow (0028 / 0089), so a
--      BEFORE INSERT trigger on sales_orders raises credit_hold (409);
--    - delivering is refused: posting a delivery note (draft -> posted) raises credit_hold. A draft BL can still be
--      prepared; cancelling stays allowed.
--    - still allowed: quotes (new, edit, send, the rep's submit), invoicing what was already delivered, payments,
--      credit notes, bons de retour.
--    The triggers take the customer row FOR SHARE, so a hold being set at the same moment waits for, or is seen by,
--    the confirm / post (no race past a fresh hold).
-- 3. Reads: app.customer_credit_hold(customer) -> on hold, reason, since (Casablanca text), by (name).
--    sales.view or payments.view; a rep with sales.own only for a customer of his scope (app._rep_customer_ok).
--    app.rep_credit_holds() (sales.own; Ali 2026-11-20 "yes"): the held customers of the rep's scope only (status +
--    reason + since), read-only, one call for Mes clients / Ma commande. Another rep's customer never shows.
-- 4. Replay-safe wrapper app.set_customer_credit_hold_once (client_events kind 'customer_credit_hold').

ALTER TABLE public.customers
  ADD COLUMN credit_hold        boolean NOT NULL DEFAULT false,
  ADD COLUMN credit_hold_reason text CHECK (credit_hold_reason IS NULL OR (btrim(credit_hold_reason) <> '' AND length(credit_hold_reason) <= 500)),
  ADD COLUMN credit_hold_at     timestamptz,
  ADD COLUMN credit_hold_by     uuid;

-- ---------------------------------------------------------------------------------------------
-- 1. Write (credit.manage, PIN in the contract)
-- ---------------------------------------------------------------------------------------------

-- p_on true = put on hold, false = lift. Same state with a new reason -> the reason (and since / by) is updated,
-- audited; same state and same reason -> nothing changes, the id back.
CREATE FUNCTION app.set_customer_credit_hold(p_customer uuid, p_on boolean, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_reason  text;
  BEGIN
    PERFORM app.require_permission('credit.manage');
    v_company := app.current_company_id();
    v_reason := btrim(coalesce(p_reason, ''));
    IF p_on IS NULL OR v_reason = '' OR length(v_reason) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.customers c
       SET credit_hold = p_on, credit_hold_reason = v_reason, credit_hold_at = now(), credit_hold_by = app.current_user_id()
     WHERE c.company_id = v_company AND c.id = p_customer
       AND (c.credit_hold, c.credit_hold_reason) IS DISTINCT FROM (p_on, v_reason);
    RETURN p_customer;
  END
  $$;
ALTER FUNCTION app.set_customer_credit_hold(uuid, boolean, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_customer_credit_hold(uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_customer_credit_hold(uuid, boolean, text) TO app_user;

-- Replay-safe (0047 pattern): same event + same content -> the customer id again, nothing re-run.
CREATE FUNCTION app.set_customer_credit_hold_once(p_event uuid, p_customer uuid, p_on boolean, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('credit.manage');
    h := md5(jsonb_build_array(p_customer, p_on, btrim(coalesce(p_reason, '')))::text);
    v := app._event_begin(p_event, 'customer_credit_hold', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.set_customer_credit_hold(p_customer, p_on, p_reason);
    RETURN app._event_end(p_event, 'customer_credit_hold', h, v);
  END
  $$;
ALTER FUNCTION app.set_customer_credit_hold_once(uuid, uuid, boolean, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_customer_credit_hold_once(uuid, uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_customer_credit_hold_once(uuid, uuid, boolean, text) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. The blocks (triggers: every confirm / every post goes through them)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._credit_hold_refuse(p_company uuid, p_customer uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_hold boolean;
  BEGIN
    -- FOR SHARE on the row whether held or not (QA 2026-11-20): a hold being set meanwhile waits for this
    -- confirm / post, or this one waits for the hold and sees it.
    SELECT c.credit_hold INTO v_hold FROM public.customers c
     WHERE c.company_id = p_company AND c.id = p_customer
       FOR SHARE;
    IF v_hold THEN
      RAISE EXCEPTION 'credit_hold';
    END IF;
  END
  $$;
ALTER FUNCTION app._credit_hold_refuse(uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._credit_hold_refuse(uuid, uuid) FROM PUBLIC;

CREATE FUNCTION app._credit_hold_order_trg() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._credit_hold_refuse(NEW.company_id, NEW.customer_id);
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app._credit_hold_order_trg() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._credit_hold_order_trg() FROM PUBLIC;

CREATE TRIGGER sales_orders_credit_hold
  BEFORE INSERT ON public.sales_orders
  FOR EACH ROW EXECUTE FUNCTION app._credit_hold_order_trg();

CREATE FUNCTION app._credit_hold_delivery_trg() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._credit_hold_refuse(NEW.company_id, NEW.customer_id);
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app._credit_hold_delivery_trg() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._credit_hold_delivery_trg() FROM PUBLIC;

-- Born posted or moved to posted: both refused while on hold.
CREATE TRIGGER delivery_notes_credit_hold_insert
  BEFORE INSERT ON public.delivery_notes
  FOR EACH ROW WHEN (NEW.status = 'posted')
  EXECUTE FUNCTION app._credit_hold_delivery_trg();

CREATE TRIGGER delivery_notes_credit_hold_post
  BEFORE UPDATE OF status ON public.delivery_notes
  FOR EACH ROW WHEN (NEW.status = 'posted' AND OLD.status IS DISTINCT FROM 'posted')
  EXECUTE FUNCTION app._credit_hold_delivery_trg();

-- ---------------------------------------------------------------------------------------------
-- 3. Read
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.customer_credit_hold(p_customer uuid)
  RETURNS TABLE (customer_id uuid, on_hold boolean, reason text, since text, by_name text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    IF NOT (app.has_permission('sales.view') OR app.has_permission('payments.view')
            OR (app.has_permission('sales.own') AND app._rep_customer_ok(p_customer))) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN QUERY
      SELECT c.id, c.credit_hold,
             CASE WHEN c.credit_hold THEN c.credit_hold_reason END,
             CASE WHEN c.credit_hold THEN app.casablanca_local(c.credit_hold_at) END,
             CASE WHEN c.credit_hold THEN u.display_name END
        FROM public.customers c
        LEFT JOIN public.users u ON u.id = c.credit_hold_by
       WHERE c.company_id = app.current_company_id() AND c.id = p_customer;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;
ALTER FUNCTION app.customer_credit_hold(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.customer_credit_hold(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.customer_credit_hold(uuid) TO app_user;

-- The rep's view (sales.own): held customers of his scope only. Scope 'all' -> every held customer of the company.
CREATE FUNCTION app.rep_credit_holds()
  RETURNS TABLE (customer_id uuid, reason text, since text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('sales.own');
    RETURN QUERY
      SELECT c.id, c.credit_hold_reason, app.casablanca_local(c.credit_hold_at)
        FROM public.customers c
       WHERE c.company_id = app.current_company_id() AND c.credit_hold AND app._rep_customer_ok(c.id)
       ORDER BY c.name;
  END
  $$;
ALTER FUNCTION app.rep_credit_holds() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.rep_credit_holds() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rep_credit_holds() TO app_user;
