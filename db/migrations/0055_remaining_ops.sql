-- 0055: the server ops left open by the money / Achats / Inventaire reviews (Plan 4b, REVIEW STOP:
-- money). Same wrapper pattern as 0047 / 0052 / 0054 where the op moves money or stock: the original
-- function's permission first, then app._event_begin (same event + same content -> the first result;
-- another kind or other content -> invalid_event), then the original function, then app._event_end.
-- No rule of an original function is changed.
--   app.post_credit_note_once     app.post_credit_note (sales.post; 0035): draft credit note -> posted,
--                                 numbered, stock returns posted. Result = the credit note id.
--   app.set_payment_status_once   app.set_payment_status (0035): payments.record for a payment in,
--                                 supplier_payments.record for a payment out (p_direction, checked
--                                 against the payment: another direction -> not_found). bounced /
--                                 cancelled release the allocations (the invoice is owed again).
--                                 Result = the payment id.
-- Not wrapped (move neither money nor stock; one way, a second call answers already_decided /
-- invalid_transition): app.reject_supplier_invoice (0026), app.close_purchase_order (0025).
--
-- app.purge_client_events(keep_days): deletes client_events rows older than keep_days (at least 30)
-- in EVERY company. For the admin login only (erp_migrator, BYPASSRLS; api/src/cli/purge-events.ts):
-- SECURITY INVOKER, not granted to app_user (client_events stays without any app_user privilege). A
-- replay after the purge of its event would be written again, so the floor is far above any phone
-- retry window.

ALTER TABLE public.client_events DROP CONSTRAINT client_events_kind_check;
ALTER TABLE public.client_events ADD CONSTRAINT client_events_kind_check CHECK (kind IN (
  'customer_payment', 'supplier_payment', 'credit_note', 'bill_confirm',
  'po_create', 'po_update', 'po_send', 'po_cancel', 'receipt_update', 'receipt_post', 'receipt_cancel',
  'stock_transfer', 'stock_scrap', 'stock_revalue', 'stock_reverse',
  'credit_note_post', 'payment_status'));
CREATE INDEX client_events_created_idx ON public.client_events (created_at);

CREATE FUNCTION app.post_credit_note_once(p_event uuid, p_credit_note_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.post');
    h := md5(jsonb_build_array(p_credit_note_id)::text);
    v := app._event_begin(p_event, 'credit_note_post', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app.post_credit_note(p_credit_note_id);
    RETURN app._event_end(p_event, 'credit_note_post', h, p_credit_note_id);
  END
  $$;

CREATE FUNCTION app.set_payment_status_once(p_event uuid, p_payment_id uuid, p_direction text, p_status app.payment_status, p_on date)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    d text;
  BEGIN
    IF p_direction = 'in' THEN
      PERFORM app.require_permission('payments.record');
    ELSIF p_direction = 'out' THEN
      PERFORM app.require_permission('supplier_payments.record');
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array(p_payment_id, p_direction, p_status, p_on)::text);
    v := app._event_begin(p_event, 'payment_status', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT x.direction INTO d FROM public.payments x WHERE x.company_id = app.current_company_id() AND x.id = p_payment_id;
    IF d IS DISTINCT FROM p_direction THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app.set_payment_status(p_payment_id, p_status, p_on);
    RETURN app._event_end(p_event, 'payment_status', h, p_payment_id);
  END
  $$;

CREATE FUNCTION app.purge_client_events(p_keep_days integer) RETURNS bigint
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    n bigint;
  BEGIN
    IF p_keep_days IS NULL OR p_keep_days < 30 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    DELETE FROM public.client_events WHERE created_at < now() - make_interval(days => p_keep_days);
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
  END
  $$;
REVOKE EXECUTE ON FUNCTION app.purge_client_events(integer) FROM PUBLIC;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.post_credit_note_once(uuid,uuid)',
    'app.set_payment_status_once(uuid,uuid,text,app.payment_status,date)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
