-- 0905: SECURITY (#150) - stock money follows app.can_see_stock_value() (stock_value.view AND NOT site-scoped,
-- 0171), not stock_value.view alone, in the three SECURITY DEFINER stock-count reads (they bypass the
-- item_costs / stock_movement_values RLS). A site-scoped caller reads quantities only.
-- Sources: app.first_count_progress from 0777 (highest), app.stock_count_sheet and
-- app.stock_count_lines_page from 0741 (highest). Only the stock_value.view check lines changed.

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
    IF app.can_see_stock_value() THEN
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

CREATE OR REPLACE FUNCTION app.stock_count_sheet(p_count_id uuid, p_with_lines boolean) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    s public.stock_counts;
    v_value boolean;
    v_costs boolean;
    v_lines jsonb;
    v_summary jsonb;
  BEGIN
    PERFORM app.require_permission('stock.view_movements');
    c := app.current_company_id();
    v_value := app.can_see_stock_value();
    v_costs := app.has_permission('costs.view');
    SELECT * INTO s FROM public.stock_counts x WHERE x.company_id = c AND x.id = p_count_id;
    IF NOT FOUND OR NOT app.can_see_stock_location(s.location_id) THEN
      RETURN NULL;
    END IF;
    SELECT jsonb_build_object(
             'total', count(*)::int,
             'counted', count(*) FILTER (WHERE r.counted)::int,
             'differences', count(*) FILTER (WHERE r.differs)::int,
             'left', count(*) FILTER (WHERE NOT r.counted)::int,
             'missingReason', count(*) FILTER (WHERE r.missing_reason)::int,
             'firstCount', count(*) FILTER (WHERE r.first_count)::int,
             'flagged', count(*) FILTER (WHERE r.first_count AND r.flagged)::int,
             -- counted lines the validation looks at: still to check (S1), and opened at 0 DH (no cost at all)
             'flaggedCounted', count(*) FILTER (WHERE r.counted AND r.first_count AND r.flagged)::int,
             'zeroCostCounted', count(*) FILTER (WHERE r.counted AND r.no_cost)::int),
           CASE WHEN coalesce(p_with_lines, true) THEN coalesce(jsonb_agg(r.j ORDER BY r.pos), '[]'::jsonb) ELSE '[]'::jsonb END
      INTO v_summary, v_lines
      FROM app._stock_count_line_rows(c, s.id, s.status, v_value, v_costs) r;
    RETURN (
      SELECT jsonb_build_object(
               'id', s.id, 'number', s.number, 'year', s.year, 'displayNumber', app._sc_display_number(s.year, s.number),
               'status', s.status, 'locationId', s.location_id, 'locationName', lo.name, 'scope', s.scope, 'note', s.note,
               'area', s.area,
               'costBasis', (SELECT co.cost_basis::text FROM public.companies co WHERE co.id = s.company_id),
               'startedAt', s.started_at, 'startedByName', (SELECT u.display_name FROM public.users u WHERE u.id = s.started_by),
               'postedAt', s.posted_at, 'postedByName', (SELECT u.display_name FROM public.users u WHERE u.id = s.posted_by),
               'cancelledAt', s.cancelled_at,
               'summary', v_summary,
               'lines', v_lines)
        FROM public.locations lo WHERE lo.company_id = s.company_id AND lo.id = s.location_id);
  END
  $$;

CREATE OR REPLACE FUNCTION app.stock_count_lines_page(p_count_id uuid, p_search text, p_filter text, p_offset integer, p_limit integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    s public.stock_counts;
    v_search text := nullif(btrim(coalesce(p_search, '')), '');
    v_filter text := coalesce(p_filter, 'all');
  BEGIN
    PERFORM app.require_permission('stock.view_movements');
    c := app.current_company_id();
    IF v_filter NOT IN ('all', 'todo', 'counted', 'differences', 'flagged')
       OR p_offset IS NULL OR p_offset < 0 OR p_limit IS NULL OR p_limit < 1 OR p_limit > 200
       OR length(v_search) > 100 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO s FROM public.stock_counts x WHERE x.company_id = c AND x.id = p_count_id;
    IF NOT FOUND OR NOT app.can_see_stock_location(s.location_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN (
      WITH hits AS (
        SELECT r.* FROM app._stock_count_line_rows(c, s.id, s.status, app.can_see_stock_value(), app.has_permission('costs.view')) r
         WHERE (v_filter = 'all'
                OR (v_filter = 'todo' AND NOT r.counted)
                OR (v_filter = 'counted' AND r.counted)
                OR (v_filter = 'differences' AND r.differs)
                OR (v_filter = 'flagged' AND r.first_count AND r.flagged))
           AND (v_search IS NULL
                OR r.search_text LIKE ALL (app.search_patterns(v_search))
                OR EXISTS (SELECT 1 FROM public.item_barcodes bc
                            WHERE bc.company_id = c AND bc.item_id = r.item_id AND lower(bc.code) = lower(v_search)))
      )
      SELECT jsonb_build_object(
               'total', (SELECT count(*)::int FROM hits),
               'rows', coalesce((SELECT jsonb_agg(p.j ORDER BY p.pos)
                                   FROM (SELECT h.j, h.pos FROM hits h ORDER BY h.pos OFFSET p_offset LIMIT p_limit) p), '[]'::jsonb)));
  END
  $$;

ALTER FUNCTION app.first_count_progress() OWNER TO app_owner;
ALTER FUNCTION app.stock_count_sheet(uuid, boolean) OWNER TO app_owner;
ALTER FUNCTION app.stock_count_lines_page(uuid, text, text, integer, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.first_count_progress() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.stock_count_sheet(uuid, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.stock_count_lines_page(uuid, text, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.first_count_progress() TO app_user;
GRANT EXECUTE ON FUNCTION app.stock_count_sheet(uuid, boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app.stock_count_lines_page(uuid, text, text, integer, integer) TO app_user;
