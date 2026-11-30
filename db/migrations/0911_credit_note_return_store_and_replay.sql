-- 0911: MONEY (stock on a money document) - issues #151 and #153.
--
-- #151 app._credit_return_location (source: 0776_credit_note_return_location.sql:7-44, the only definition)
--   chose the store a credit note's "Retour en stock" goes back to from the delivery movements alone. A store
--   whose delivery had already come back (by a delivery-note return / bon de retour, or by an earlier credit
--   note) still looked "delivered": the goods went back there again (phantom stock in that store, the other
--   store short). Now, per store, what is still out = deliveries (minus their reversals) of the line's
--   delivery-note lines / counter-sale line, minus the BL returns of those note lines (minus a cancelled
--   return's reversal; counted against the store the delivery note left from, wherever the return landed), minus the customer returns already posted by credit notes of the same original lines
--   (minus a cancelled credit note's reversal). Same pool as app._credit_delivered_batches (0666), widened for
--   credit notes to every original invoice line on the same note lines / the same order line (two order
--   invoices on one order line share the delivered goods). Only stores with something still out qualify;
--   among them the most recent delivery wins, as before. Signature, LANGUAGE, callers unchanged:
--   app.post_credit_note is NOT restated (open PR #178 restates it in 0901).
--
-- #153 credit_notes.create ran app.set_credit_return_batches(app.create_credit_note_once(E, inv, lines, date),
--   batches): the replay fingerprint (0047) covered (invoice, lines, date) but not the batch lines, so a replay
--   of E with other lots got the first id back and then re-wrote invoice_lines.return_batch_id on the draft.
--   New app.create_credit_note_once(E, inv, lines, date, batches): one event covers the create AND the lots.
--   Fingerprint = md5 of (invoice, lines, date, batches); without lots (null or []) it stays exactly the 0047
--   formula, so events recorded before this migration still replay. A replay returns the first id and writes
--   nothing; a replay with different content (lots included) -> invalid_event (the 0047 rule). The 4-argument
--   function (0047) stays as it is; the registry now calls the 5-argument one.

CREATE OR REPLACE FUNCTION app._credit_return_location(
  p_company uuid,
  p_corrects_line_id uuid,
  p_sales_order_line_id uuid,
  p_item_id uuid,
  p_batch_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH il AS (
      SELECT x.id, x.delivery_note_line_id, x.sales_order_line_id
        FROM public.invoice_lines x
       WHERE x.company_id = p_company AND x.id = p_corrects_line_id
    ),
    dnl AS (
      SELECT dl.id
        FROM public.delivery_note_lines dl
       WHERE dl.company_id = p_company
         AND (dl.id IN (SELECT il.delivery_note_line_id FROM il WHERE il.delivery_note_line_id IS NOT NULL)
              OR (NOT EXISTS (SELECT 1 FROM il WHERE il.delivery_note_line_id IS NOT NULL)
                  AND dl.sales_order_line_id = coalesce((SELECT il.sales_order_line_id FROM il), p_sales_order_line_id)))
    ),
    -- #151: the original invoice lines sharing those deliveries: the line itself, the lines on the same note
    -- lines, or (no note line) the order-level lines of the same order line
    orig AS (
      SELECT o.id
        FROM public.invoice_lines o
       WHERE o.company_id = p_company AND o.corrects_line_id IS NULL
         AND (o.id IN (SELECT il.id FROM il)
              OR o.delivery_note_line_id IN (SELECT id FROM dnl)
              OR (NOT EXISTS (SELECT 1 FROM il WHERE il.delivery_note_line_id IS NOT NULL)
                  AND o.delivery_note_line_id IS NULL
                  AND o.sales_order_line_id = coalesce((SELECT il.sales_order_line_id FROM il), p_sales_order_line_id)))
    ),
    mv AS (
      -- out: deliveries (minus their reversals) of the note lines / the counter-sale line
      SELECT m.location_id, m.qty_base, m.seq, true AS is_out
        FROM public.stock_movements m
       WHERE m.company_id = p_company AND m.item_id = p_item_id
         AND m.movement_type IN ('delivery', 'reversal')
         AND (p_batch_id IS NULL OR m.batch_id = p_batch_id)
         AND ((m.source_type = 'delivery_note_line' AND m.source_id IN (SELECT id FROM dnl))
              OR (m.source_type = 'invoice_line' AND m.source_id IN (SELECT id FROM il)))
      UNION ALL
      -- #151: back by a delivery-note return (bon de retour) of those note lines, minus a cancelled return.
      -- Counted against the store its DELIVERY NOTE left from (lead decision, Fable review of #192), not the
      -- store it landed in: a return into the damaged store, or into another store, still closes that delivery.
      SELECT d.location_id, m.qty_base, m.seq, false
        FROM public.stock_movements m
        JOIN public.delivery_return_lines rl ON rl.company_id = m.company_id AND rl.id = m.source_id
        JOIN public.delivery_note_lines dl ON dl.company_id = rl.company_id AND dl.id = rl.delivery_note_line_id
        JOIN public.delivery_notes d ON d.company_id = dl.company_id AND d.id = dl.delivery_note_id
       WHERE m.company_id = p_company AND m.item_id = p_item_id
         AND m.movement_type IN ('customer_return', 'reversal')
         AND (p_batch_id IS NULL OR m.batch_id = p_batch_id)
         AND m.source_type = 'delivery_return_line'
         AND dl.id IN (SELECT id FROM dnl)
      UNION ALL
      -- #151: back by an earlier credit note of those original lines, minus a cancelled credit note
      SELECT m.location_id, m.qty_base, m.seq, false
        FROM public.stock_movements m
       WHERE m.company_id = p_company AND m.item_id = p_item_id
         AND m.movement_type IN ('customer_return', 'reversal')
         AND (p_batch_id IS NULL OR m.batch_id = p_batch_id)
         AND m.source_type = 'invoice_line'
         AND m.source_id IN (SELECT cl.id FROM public.invoice_lines cl
                              WHERE cl.company_id = p_company AND cl.corrects_line_id IN (SELECT id FROM orig))
    )
    SELECT mv.location_id
      FROM mv
      JOIN public.locations loc ON loc.company_id = p_company AND loc.id = mv.location_id
     WHERE loc.active
       AND loc.kind <> 'damaged'
     GROUP BY mv.location_id
    HAVING -sum(mv.qty_base) > 0 AND bool_or(mv.is_out)
     ORDER BY max(mv.seq) FILTER (WHERE mv.is_out) DESC, mv.location_id
     LIMIT 1
  $$;

ALTER FUNCTION app._credit_return_location(uuid, uuid, uuid, uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._credit_return_location(uuid, uuid, uuid, uuid, uuid) FROM PUBLIC;

-- #153: create + lots under one client event. Body follows app.create_credit_note_once (0047:106-123, the only
-- definition); added: the batch lines in the fingerprint and app.set_credit_return_batches (0666:121-165, the
-- only definition) inside the event, so a replay never reaches it.
CREATE FUNCTION app.create_credit_note_once(p_event uuid, p_invoice_id uuid, p_lines jsonb, p_date date, p_batches jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    IF p_batches IS NULL OR jsonb_typeof(p_batches) = 'null' OR p_batches = '[]'::jsonb THEN
      -- no lots: the 0047 fingerprint, unchanged (earlier events replay the same)
      h := md5(jsonb_build_array(p_invoice_id, p_lines, p_date)::text);
    ELSE
      h := md5(jsonb_build_array(p_invoice_id, p_lines, p_date, p_batches)::text);
    END IF;
    v := app._event_begin(p_event, 'credit_note', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.create_credit_note(p_invoice_id, p_lines, p_date);
    PERFORM app.set_credit_return_batches(v, p_batches);
    RETURN app._event_end(p_event, 'credit_note', h, v);
  END
  $$;

ALTER FUNCTION app.create_credit_note_once(uuid, uuid, jsonb, date, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.create_credit_note_once(uuid, uuid, jsonb, date, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_credit_note_once(uuid, uuid, jsonb, date, jsonb) TO app_user;
