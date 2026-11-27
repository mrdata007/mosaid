-- 0665: W2-C near-expiry (trade swarm EPI-005, 2026-11-26). REVIEW: stock read only.
--
-- app.stock_lots_list (0594 body, the latest; no later migration restates it):
--   * each row gains 'daysLeft' = expiry date - app.today() (Africa/Casablanca), null without an expiry:
--     the web says "Expire dans N j" (orange within 30 days, red within 7, "Expiré" red after) from the
--     server's day count, never from the browser's clock.
--   * the 'expired' and 'expiring' filters leave out the scrap place (locations.kind 'damaged', Rebut):
--     scrapped goods are already out of the sellable stock (BTP-006), so they no longer raise the
--     Accueil near-expiry tile. The plain list still shows every place holding the lot.
-- Signature, rights (stock.view_movements), grants and every other column are unchanged.

CREATE OR REPLACE FUNCTION app.stock_lots_list(p_filters text[], p_group_by text, p_search_field text, p_search text,
                                    p_sort text, p_dir text, p_offset integer, p_limit integer,
                                    p_has_group boolean, p_group_value text)
  RETURNS TABLE (total integer, totals json, list json, groups json)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_today date := app.today();
  BEGIN
    PERFORM app.require_permission('stock.view_movements');
    RETURN QUERY
    WITH base AS (
      SELECT l.batch_id, l.item_id, i.code AS item_code, i.name AS item_name, u.code AS unit_code,
             b.batch_number, b.expiry_date, l.location_id, lo.name AS location_name, l.qty_base
        FROM public.stock_levels l
        JOIN public.batches b ON b.company_id = l.company_id AND b.id = l.batch_id
        JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
        JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
        JOIN public.locations lo ON lo.company_id = l.company_id AND lo.id = l.location_id
       WHERE l.company_id = app.current_company_id() AND l.batch_id IS NOT NULL AND l.qty_base > 0
         AND NOT (l.location_id = ANY (app.hidden_stock_locations()))
         -- 0665: the expiry filters watch sellable stock: a lot already in the scrap place (Rebut) is left out
         AND (NOT ('expired' = ANY (coalesce(p_filters, '{}'))) OR (b.expiry_date < v_today AND lo.kind <> 'damaged'))
         AND (NOT ('expiring' = ANY (coalesce(p_filters, '{}'))) OR (b.expiry_date BETWEEN v_today AND v_today + 30 AND lo.kind <> 'damaged'))
         AND (p_search_field IS NULL
              OR (p_search_field = 'item' AND (strpos(lower(i.name), lower(p_search)) > 0 OR strpos(lower(i.code), lower(p_search)) > 0))
              OR (p_search_field = 'batch' AND strpos(lower(b.batch_number), lower(p_search)) > 0)
              OR (p_search_field = 'location' AND strpos(lower(lo.name), lower(p_search)) > 0))
         AND (NOT p_has_group
              OR (p_group_by = 'item' AND l.item_id::text IS NOT DISTINCT FROM p_group_value)
              OR (p_group_by = 'location' AND l.location_id::text IS NOT DISTINCT FROM p_group_value))
    ),
    ranked AS (
      SELECT b.*, row_number() OVER (ORDER BY
               CASE WHEN p_sort = 'expiry' AND p_dir = 'asc' THEN b.expiry_date END ASC NULLS LAST,
               CASE WHEN p_sort = 'expiry' AND p_dir = 'desc' THEN b.expiry_date END DESC NULLS LAST,
               CASE WHEN p_sort = 'item' AND p_dir = 'asc' THEN lower(b.item_name) END ASC,
               CASE WHEN p_sort = 'item' AND p_dir = 'desc' THEN lower(b.item_name) END DESC,
               CASE WHEN p_sort = 'batch' AND p_dir = 'asc' THEN b.batch_number END ASC,
               CASE WHEN p_sort = 'batch' AND p_dir = 'desc' THEN b.batch_number END DESC,
               CASE WHEN p_sort = 'location' AND p_dir = 'asc' THEN lower(b.location_name) END ASC,
               CASE WHEN p_sort = 'location' AND p_dir = 'desc' THEN lower(b.location_name) END DESC,
               CASE WHEN p_sort = 'qty' AND p_dir = 'asc' THEN b.qty_base END ASC,
               CASE WHEN p_sort = 'qty' AND p_dir = 'desc' THEN b.qty_base END DESC,
               b.expiry_date ASC NULLS LAST, b.batch_number, b.location_name, b.batch_id, b.location_id) AS rn
        FROM base b
    )
    SELECT (SELECT count(*)::int FROM base),
           (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM base),
           (SELECT json_agg(json_build_object(
                     'id', r.batch_id::text || ':' || r.location_id::text,
                     'batchId', r.batch_id, 'itemId', r.item_id, 'itemCode', r.item_code, 'itemName', r.item_name,
                     'unitCode', r.unit_code, 'batchNumber', r.batch_number, 'expiryDate', r.expiry_date,
                     'expired', r.expiry_date < v_today,
                     'daysLeft', r.expiry_date - v_today,
                     'locationId', r.location_id, 'locationName', r.location_name, 'qtyBase', r.qty_base::text) ORDER BY r.rn)
              FROM ranked r WHERE r.rn > p_offset AND r.rn <= p_offset + p_limit),
           (SELECT json_agg(json_build_object('key', g.key, 'label', g.label, 'count', g.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                            ORDER BY g.label, g.key)
              FROM (SELECT CASE p_group_by WHEN 'item' THEN b.item_id::text ELSE b.location_id::text END AS key,
                           CASE p_group_by WHEN 'item' THEN b.item_code || ' ' || b.item_name ELSE b.location_name END AS label,
                           count(*)::int AS n
                      FROM base b WHERE p_group_by IS NOT NULL AND NOT p_has_group GROUP BY 1, 2) g);
  END
  $$;

