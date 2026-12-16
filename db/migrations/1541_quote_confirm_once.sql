-- Confirmation binds the visible customer, source quote and every line to
-- the proposal. Clients that omit both new fields retain the 0049 behavior.
CREATE OR REPLACE FUNCTION app.quote_confirm_revision(p_quote uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp
AS $$
BEGIN
  PERFORM app.require_permission('sales.view');
  RETURN (
    SELECT encode(sha256(convert_to(jsonb_build_array(
      q.id, q.customer_id, c.name, q.status, q.year, q.number, q.quote_date, q.valid_until,
      q.project_id, q.prices_include_vat, q.ht_centimes, q.vat_centimes, q.ttc_centimes,
      q.salesperson_user_id, q.source, q.submitted_at,
      (SELECT jsonb_agg(jsonb_build_array(l.id, l.position, l.item_id, l.description, l.unit_id,
         l.qty, l.qty_base, l.unit_price_centimes, l.vat_rate_bp, l.ht_centimes, l.vat_centimes,
         l.ttc_centimes, l.list_price_centimes, l.discount_bp, l.price_rule_id, l.price_source)
         ORDER BY l.position)
       FROM public.quote_lines l WHERE l.company_id=q.company_id AND l.quote_id=q.id)
    )::text, 'UTF8')), 'hex')
    FROM public.quotes q JOIN public.customers c ON c.company_id=q.company_id AND c.id=q.customer_id
    WHERE q.company_id=app.current_company_id() AND q.id=p_quote
  );
END
$$;

CREATE OR REPLACE FUNCTION app.confirm_quote_once(p_event uuid, p_quote uuid, p_expected text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp
AS $$
DECLARE
  h text;
  v uuid;
  q public.quotes%ROWTYPE;
BEGIN
  PERFORM app.require_permission('sales.manage');
  IF p_event IS NULL AND p_expected IS NULL THEN
    RETURN app.confirm_quote(p_quote);
  END IF;
  PERFORM app.require_permission('sales.view');
  IF p_event IS NULL OR p_expected IS NULL OR p_expected !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  h := md5(jsonb_build_array(app.current_user_id(), p_quote, p_expected)::text);
  v := app._event_begin(p_event, 'quote_confirm', h);
  IF v IS NOT NULL THEN RETURN v; END IF;

  SELECT * INTO q FROM public.quotes x
    WHERE x.company_id=app.current_company_id() AND x.id=p_quote FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  PERFORM 1 FROM public.customers c WHERE c.company_id=q.company_id AND c.id=q.customer_id FOR SHARE;
  IF q.project_id IS NOT NULL OR q.status NOT IN ('draft','sent')
     OR app.quote_confirm_revision(p_quote) IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION 'value_changed';
  END IF;
  v := app.confirm_quote(p_quote);
  RETURN app._event_end(p_event, 'quote_confirm', h, v);
END
$$;

ALTER FUNCTION app.quote_confirm_revision(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.quote_confirm_revision(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.quote_confirm_revision(uuid) TO app_user;
ALTER FUNCTION app.confirm_quote_once(uuid,uuid,text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.confirm_quote_once(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.confirm_quote_once(uuid,uuid,text) TO app_user;
