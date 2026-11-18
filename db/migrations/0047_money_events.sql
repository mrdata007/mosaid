-- 0047: idempotent money writes for the app (Plan 4b, REVIEW STOP: money). The existing functions
-- (record_customer_payment / record_supplier_payment 0033, create_credit_note 0031,
-- confirm_supplier_invoice 0030) take no client event id; these wrappers add one WITHOUT changing a
-- rule: same permission first, then a per-(company, event) transaction lock, then "already done ->
-- the same id" or the original function, then the event is recorded. An event id used for another
-- kind of write, or replayed with DIFFERENT content (request_hash = md5 of the arguments) ->
-- invalid_event; identical content returns the first id.
-- public.client_events: RLS enabled AND forced (policy for the definer owner, company term), no
-- privilege for app_user (like the chatter tables, rls-meta OWNER_POLICY).

CREATE TABLE public.client_events (
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  client_event_id uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('customer_payment', 'supplier_payment', 'credit_note', 'bill_confirm')),
  result_id       uuid NOT NULL,
  request_hash    text NOT NULL,
  user_id         uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, client_event_id)
);
ALTER TABLE public.client_events OWNER TO app_owner;
ALTER TABLE public.client_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_events FORCE ROW LEVEL SECURITY;
CREATE POLICY client_events_company ON public.client_events FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id())) WITH CHECK (company_id = (SELECT app.current_company_id()));
REVOKE ALL ON public.client_events FROM PUBLIC;

-- Lock the event, then return its earlier result (same kind) or NULL.
CREATE FUNCTION app._event_begin(p_event uuid, p_kind text, p_hash text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    e public.client_events;
  BEGIN
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_event IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(c::text || ':' || p_event::text, 47));
    SELECT * INTO e FROM public.client_events x WHERE x.company_id = c AND x.client_event_id = p_event;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    IF e.kind <> p_kind OR e.request_hash <> p_hash THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN e.result_id;
  END
  $$;

CREATE FUNCTION app._event_end(p_event uuid, p_kind text, p_hash text, p_result uuid) RETURNS uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    INSERT INTO public.client_events (company_id, client_event_id, kind, result_id, request_hash, user_id)
    VALUES (app.current_company_id(), p_event, p_kind, p_result, p_hash, app.current_user_id())
    RETURNING result_id
  $$;

CREATE FUNCTION app.record_customer_payment_once(p_event uuid, p_customer_id uuid, p_method app.payment_method, p_amount_centimes bigint,
                                                 p_paid_on date, p_instrument jsonb, p_cash_register_id uuid, p_allocations jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('payments.record');
    h := md5(jsonb_build_array(p_customer_id, p_method, p_amount_centimes, p_paid_on, coalesce(p_instrument, '{}'::jsonb), p_cash_register_id, coalesce(p_allocations, '[]'::jsonb))::text);
    v := app._event_begin(p_event, 'customer_payment', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.record_customer_payment(p_customer_id, p_method, p_amount_centimes, p_paid_on, coalesce(p_instrument, '{}'::jsonb),
                                     p_cash_register_id, coalesce(p_allocations, '[]'::jsonb));
    RETURN app._event_end(p_event, 'customer_payment', h, v);
  END
  $$;

CREATE FUNCTION app.record_supplier_payment_once(p_event uuid, p_supplier_id uuid, p_method app.payment_method, p_amount_centimes bigint,
                                                 p_paid_on date, p_instrument jsonb, p_cash_register_id uuid, p_allocations jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('supplier_payments.record');
    h := md5(jsonb_build_array(p_supplier_id, p_method, p_amount_centimes, p_paid_on, coalesce(p_instrument, '{}'::jsonb), p_cash_register_id, coalesce(p_allocations, '[]'::jsonb))::text);
    v := app._event_begin(p_event, 'supplier_payment', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.record_supplier_payment(p_supplier_id, p_method, p_amount_centimes, p_paid_on, coalesce(p_instrument, '{}'::jsonb),
                                     p_cash_register_id, coalesce(p_allocations, '[]'::jsonb));
    RETURN app._event_end(p_event, 'supplier_payment', h, v);
  END
  $$;

CREATE FUNCTION app.create_credit_note_once(p_event uuid, p_invoice_id uuid, p_lines jsonb, p_date date) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    h := md5(jsonb_build_array(p_invoice_id, p_lines, p_date)::text);
    v := app._event_begin(p_event, 'credit_note', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.create_credit_note(p_invoice_id, p_lines, p_date);
    RETURN app._event_end(p_event, 'credit_note', h, v);
  END
  $$;

-- Returns the bill id (confirm_supplier_invoice returns nothing useful to replay).
CREATE FUNCTION app.confirm_supplier_invoice_once(p_event uuid, p_id uuid, p_receive_location_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('purchases.post');
    h := md5(jsonb_build_array(p_id, p_receive_location_id)::text);
    v := app._event_begin(p_event, 'bill_confirm', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app.confirm_supplier_invoice(p_id, p_receive_location_id);
    RETURN app._event_end(p_event, 'bill_confirm', h, p_id);
  END
  $$;

ALTER FUNCTION app._event_begin(uuid, text, text) OWNER TO app_owner;
ALTER FUNCTION app._event_end(uuid, text, text, uuid) OWNER TO app_owner;
ALTER FUNCTION app.record_customer_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.record_supplier_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.create_credit_note_once(uuid, uuid, jsonb, date) OWNER TO app_owner;
ALTER FUNCTION app.confirm_supplier_invoice_once(uuid, uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._event_begin(uuid, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._event_end(uuid, text, text, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.record_customer_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.record_supplier_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.create_credit_note_once(uuid, uuid, jsonb, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.confirm_supplier_invoice_once(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_customer_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.record_supplier_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.create_credit_note_once(uuid, uuid, jsonb, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.confirm_supplier_invoice_once(uuid, uuid, uuid) TO app_user;
