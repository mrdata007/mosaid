-- 0233: Backfill tenders.buyer_customer_id when creating a contract from a notice-born won tender
-- whose buyer_customer_id was NULL (T19-003 / T08-004).
-- app._contract_insert already uses COALESCE(p_fields->>'customer_id', t.buyer_customer_id) and
-- enforces that the customer belongs to app.current_company_id() (404 not_found otherwise).

CREATE OR REPLACE FUNCTION app.contract_create_from_tender_once(p_event uuid, p_tender uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    t public.tenders%ROWTYPE;
    v uuid;
    h text;
    v_lots uuid[];
    v_customer uuid;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    PERFORM app.require_permission('tenders.view');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_tender, p_fields)::text);
    v := app._event_begin(p_event, 'contract_from_tender', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._json_keys(p_fields, app._contract_create_keys());
    IF p_fields ? 'nature' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    t := app._tender_locked(p_tender);
    IF t.stage <> 'gagne' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    v_lots := ARRAY(SELECT l.id FROM public.tender_lots l WHERE l.tender_id = t.id AND l.result = 'gagne' ORDER BY l.lot_no);
    v := app._contract_insert(p_fields, t.id, t.buyer_customer_id, t.object, t.nature, t.project_id, v_lots, t.drive_folder_id);
    IF t.buyer_customer_id IS NULL THEN
      v_customer := app._j_uuid(p_fields, 'customer_id');
      IF v_customer IS NOT NULL THEN
        UPDATE public.tenders SET buyer_customer_id = v_customer WHERE id = t.id AND buyer_customer_id IS NULL;
      END IF;
    END IF;
    INSERT INTO public.contract_price_lines (company_id, contract_id, lot_id, position, kind, price_no, designation, unit, quantity,
                                             unit_price_centimes, vat_rate_bp, ht_centimes)
    SELECT c, v, x.lot_id, row_number() OVER (ORDER BY ln.lot_no NULLS FIRST, x.position, x.id)::int, x.kind, x.price_no, x.designation,
           x.unit, CASE WHEN x.kind = 'prix' THEN x.quantity END, CASE WHEN x.kind = 'prix' THEN x.unit_price_centimes END,
           CASE WHEN x.kind = 'prix' THEN x.vat_rate_bp END, CASE WHEN x.kind = 'prix' THEN x.ht_centimes END
      FROM public.tender_price_lines x
      LEFT JOIN public.tender_lots ln ON ln.id = x.lot_id
     WHERE x.tender_id = t.id
       AND ((cardinality(v_lots) = 0 AND x.lot_id IS NULL) OR x.lot_id = ANY (v_lots))
       AND (x.kind = 'section' OR x.ht_centimes IS NOT NULL);
    PERFORM app._contract_finish(v, p_fields);
    RETURN app._event_end(p_event, 'contract_from_tender', h, v);
  END
  $$;

ALTER FUNCTION app.contract_create_from_tender_once(uuid, uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.contract_create_from_tender_once(uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.contract_create_from_tender_once(uuid, uuid, jsonb) TO app_user;
