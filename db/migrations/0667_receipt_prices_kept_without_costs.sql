-- 0667: W2-C review S4 (lead decision 2026-11-26): receipt line amounts (lineTotalCentimes / vatCentimes) are read
-- with costs.view only (receipts.get nulls them for everyone else; the screens hide the columns). A person without
-- costs.view who edits a draft receipt therefore sends its lines with null amounts: receipts.update replaces every
-- line, so those amounts would be erased.
--
-- app._receipt_lines_keep_prices(receipt, lines) (internal, called by receipts.update before the replay-safe update):
--   with costs.view -> the lines as sent (unchanged behaviour);
--   without it      -> a line sent without amounts takes the amounts of a line already on the receipt with the same
--                      item and the same order line (each old line used once, in position order). A line sent WITH
--                      amounts by such a person keeps them (the server's other rules still apply).
-- Returns the lines (jsonb) to give app.update_receipt_draft_once. Null lines stay null.

CREATE FUNCTION app._receipt_lines_keep_prices(p_receipt_id uuid, p_lines jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_out jsonb := '[]'::jsonb;
    v_used uuid[] := '{}';
    e jsonb;
    o record;
  BEGIN
    IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR app.has_permission('costs.view') THEN
      RETURN p_lines;
    END IF;
    FOR e IN SELECT x FROM jsonb_array_elements(p_lines) AS x LOOP
      IF jsonb_typeof(e) = 'object'
         AND coalesce(jsonb_typeof(e -> 'line_total_centimes'), 'null') = 'null'
         AND coalesce(jsonb_typeof(e -> 'vat_centimes'), 'null') = 'null' THEN
        SELECT l.id, l.line_total_centimes, l.vat_centimes INTO o
          FROM public.receipt_lines l
         WHERE l.company_id = v_company AND l.receipt_id = p_receipt_id
           AND l.line_total_centimes IS NOT NULL AND l.vat_centimes IS NOT NULL
           AND l.item_id::text IS NOT DISTINCT FROM (e ->> 'item_id')
           AND l.po_line_id::text IS NOT DISTINCT FROM (e ->> 'po_line_id')
           AND NOT (l.id = ANY (v_used))
         ORDER BY l.position
         LIMIT 1;
        IF FOUND THEN
          v_used := v_used || o.id;
          e := e || jsonb_build_object('line_total_centimes', o.line_total_centimes, 'vat_centimes', o.vat_centimes);
        END IF;
      END IF;
      v_out := v_out || jsonb_build_array(e);
    END LOOP;
    RETURN v_out;
  END
  $$;

ALTER FUNCTION app._receipt_lines_keep_prices(uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._receipt_lines_keep_prices(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._receipt_lines_keep_prices(uuid, jsonb) TO app_user;
