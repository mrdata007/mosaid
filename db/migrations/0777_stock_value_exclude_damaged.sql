-- 0777: Block C4 — Inventaire > Aperçu stock value excludes damaged / scrap stores (display only).
-- Source definition copied from db/migrations/0741_first_count_functions.sql:770-791.
-- Returns usable stock value in valueCentimes and scrap/damaged value in damagedValueCentimes
-- (both NULL without stock_value.view). item_costs and accounting are untouched.

CREATE OR REPLACE FUNCTION app.first_count_progress() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_usable bigint;
    v_damaged bigint;
  BEGIN
    PERFORM app.require_permission('stock.view_movements');
    c := app.current_company_id();
    IF app.has_permission('stock_value.view') THEN
      SELECT coalesce(sum(ic.total_value_centimes - v.damaged_centimes), 0)::bigint,
             coalesce(sum(v.damaged_centimes), 0)::bigint
        INTO v_usable, v_damaged
        FROM public.item_costs ic
        CROSS JOIN LATERAL (
          SELECT CASE WHEN ic.total_qty_base > 0 AND coalesce(d.qty, 0) > 0
                      THEN round(least(d.qty, ic.total_qty_base) * ic.total_value_centimes / ic.total_qty_base)::bigint
                      ELSE 0::bigint END AS damaged_centimes
            FROM (SELECT sum(l.qty_base) AS qty
                    FROM public.stock_levels l
                    JOIN public.locations loc ON loc.company_id = l.company_id AND loc.id = l.location_id
                   WHERE l.company_id = c AND l.item_id = ic.item_id AND loc.kind = 'damaged') d
        ) v
       WHERE ic.company_id = c;
    END IF;
    RETURN jsonb_build_object(
      'totalItems', (SELECT count(*)::int FROM public.items i
                      WHERE i.company_id = c AND i.active AND i.item_type IS DISTINCT FROM 'service'),
      'countedItems', (SELECT count(*)::int FROM public.items i
                        WHERE i.company_id = c AND i.active AND i.item_type IS DISTINCT FROM 'service'
                          AND EXISTS (SELECT 1 FROM public.stock_count_lines l
                                        JOIN public.stock_counts s ON s.company_id = l.company_id AND s.id = l.count_id
                                       WHERE l.company_id = c AND l.item_id = i.id AND l.counted_qty_base IS NOT NULL
                                         AND s.status = 'posted')),
      'valueCentimes', v_usable,
      'damagedValueCentimes', v_damaged);
  END
  $$;

ALTER FUNCTION app.first_count_progress() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.first_count_progress() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.first_count_progress() TO app_user;
