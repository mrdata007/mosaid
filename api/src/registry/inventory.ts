// Inventaire + Fabrication reads (Plan 4b Block 3). Fixed SELECTs only, no writes, no new rule:
// quantities from stock_levels, the ledger from stock_movements (stock.view_movements, checked in a
// CTE referenced in FROM), values only through item_costs / stock_movement_values (their own
// permission filters), minutes and labour only through app.run_step_minutes (costs.view, called only
// when the caller holds it). ListQuery values are compared inside one statement ($1 … $10, as in
// purchasing.ts); $11 = locationId (0104: app.require_stock_location, an exact id).
import {
  batchesList,
  batchesSuggest,
  itemsGet,
  productsGet,
  runsGet,
  runsList,
  stockByLocation,
  stockItems,
  stockMoves,
  stockOnHand,
  stockOpenings,
  stockReorder,
  transfersGet,
  transfersList,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { pageOf, str, strOrNull } from '../rows.js';

const col = (rows: Record<string, unknown>[], name: string): unknown => rows[0]?.[name] ?? null;
type LQ = {
  filters: readonly string[];
  groupBy: string | null;
  search: { field: string; text: string } | null;
  sort: { field: string; dir: string };
  offset: number;
  limit: number;
  groupKey: { value: string | null } | null;
};
const listParams = (i: LQ) => [
  i.filters, i.groupBy, i.search?.field ?? null, i.search?.text ?? null, i.sort.field, i.sort.dir, i.offset, i.limit,
  i.groupKey !== null, i.groupKey?.value ?? null,
];

// Item value / unit cost for a row `i` of public.items, written the same in stock.items and items.get
// (sql stays a literal: no template substitution in the registry).
// value: item_costs total, stock_value.view (else null, not 0).
// unit cost: the CMUP rounded to the centime (round() on numeric: half away from zero), null when
// nothing is in stock. costs.view AND stock_value.view, both written in the CASE (the item_costs policy
// is not relied on). Decision V6: a unit cost without stock_value.view would give the total value away
// (qtyBase is shown to every member), so costs.view alone is not enough.
// sale price: item_sale_prices (0061) read through app.item_sale_price_now (the company's current
// mode), sale_prices.view in the CASE (and the table's policy); null without it. The shop account can
// never hold sale_prices.view (draft_only roles: shop-safe codes only).
const STOCK_READ_PERMS = [
  'stock.view_movements',
  'stock.post',
  'stock.correct',
  'catalog.edit',
  'sales.view',
  'sales.own',
  'purchases.view',
  'production.manage',
  'production.confirm',
  'sites.manage',
  'site_requests.draft',
] as const;

// 0410 (lead ruling on X1-005): the worker role (production.draft) reads stock QUANTITIES again on
// stock.on_hand, stock.items and batches.list (value and unit cost stay behind stock_value.view /
// costs.view in the CASEs, as before). items.get, stock.reorder and batches.suggest keep STOCK_READ_PERMS.
// The SQL checks the worker through app.require_any_permission_or_worker (0410): production.draft is a
// read marker there, so an AI connector reads what the same person reads on the phone.
const STOCK_QTY_READ_PERMS = [...STOCK_READ_PERMS, 'production.draft'] as const;

// runs.list / runs.get: production.draft (the worker) reads runs again; labour stays behind costs.view
// and the output value behind costs.view AND stock_value.view (CASEs in runs.get).
const RUNS_READ_PERMS = ['production.manage', 'production.confirm', 'costs.view', 'production.draft'] as const;

export const INVENTORY_ENTRIES = [
  registerOp(stockOnHand, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_any_permission_or_worker(ARRAY['stock.view_movements', 'stock.post', 'stock.correct', 'catalog.edit', 'sales.view', 'sales.own', 'purchases.view', 'production.manage', 'production.confirm', 'sites.manage', 'site_requests.draft']) AS ok),
          lf AS MATERIALIZED (SELECT app.require_stock_location($11::uuid) AS ok FROM g),
          -- RLS can estimate only a handful of levels even when a depot contains thousands.
          -- Read visible dimensions once, then join their keys to the filtered levels.
          products AS MATERIALIZED (
            SELECT i.id, i.code, i.name, i.base_unit_id FROM public.items i WHERE i.company_id = app.current_company_id()
              AND ($3::text IS DISTINCT FROM 'item' OR strpos(lower(i.name), lower($4::text)) > 0 OR strpos(lower(i.code), lower($4::text)) > 0)
          ),
          lots AS MATERIALIZED (SELECT b.id, b.batch_number, b.expiry_date FROM public.batches b WHERE b.company_id = app.current_company_id()),
          places AS MATERIALIZED (SELECT loc.id, loc.name, loc.kind FROM public.locations loc WHERE loc.company_id = app.current_company_id()),
          units AS MATERIALIZED (SELECT u.id, u.code FROM public.units u WHERE u.company_id = app.current_company_id()),
          base AS (
            SELECT l.item_id, i.code AS item_code, i.name AS item_name, u.code AS unit_code, l.location_id,
                   loc.name AS location_name, loc.kind::text AS location_kind, l.batch_id, b.batch_number, b.expiry_date, l.qty_base
              FROM lf, public.stock_levels l
              JOIN products i ON i.id = l.item_id
              JOIN units u ON u.id = i.base_unit_id
              JOIN places loc ON loc.id = l.location_id
              LEFT JOIN lots b ON b.id = l.batch_id
             WHERE l.company_id = app.current_company_id()
               AND ($11::uuid IS NULL OR l.location_id = $11::uuid)
               AND (NOT ($1::text[] && ARRAY['warehouse', 'vehicle', 'damaged', 'site']) OR loc.kind::text = ANY ($1::text[]))
               AND (NOT ('in_stock' = ANY ($1::text[])) OR l.qty_base > 0)
               AND ($3::text IS NULL
                    OR $3::text = 'item'
                    OR ($3::text = 'location' AND strpos(lower(loc.name), lower($4::text)) > 0)
                    OR ($3::text = 'batch' AND strpos(lower(coalesce(b.batch_number, '')), lower($4::text)) > 0))
               AND (NOT $9::boolean OR ($2::text IS NOT NULL AND (CASE $2::text WHEN 'item' THEN l.item_id::text
                    ELSE l.location_id::text END) IS NOT DISTINCT FROM $10::text))
          ),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'item' AND $6::text = 'asc' THEN lower(b.item_code) END ASC,
                     CASE WHEN $5::text = 'item' AND $6::text = 'desc' THEN lower(b.item_code) END DESC,
                     CASE WHEN $5::text = 'location' AND $6::text = 'asc' THEN lower(b.location_name) END ASC,
                     CASE WHEN $5::text = 'location' AND $6::text = 'desc' THEN lower(b.location_name) END DESC,
                     CASE WHEN $5::text = 'qty' AND $6::text = 'asc' THEN b.qty_base END ASC,
                     CASE WHEN $5::text = 'qty' AND $6::text = 'desc' THEN b.qty_base END DESC,
                     CASE WHEN $5::text = 'expiry' AND $6::text = 'asc' THEN b.expiry_date END ASC NULLS LAST,
                     CASE WHEN $5::text = 'expiry' AND $6::text = 'desc' THEN b.expiry_date END DESC NULLS LAST,
                     lower(b.item_code), lower(b.location_name), b.batch_number, b.location_id, b.batch_id) AS rn
              FROM base b
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM base) AS totals,
                 (SELECT json_agg(json_build_object('itemId', r.item_id, 'itemCode', r.item_code, 'itemName', r.item_name,
                                                    'unitCode', r.unit_code, 'locationId', r.location_id, 'locationName', r.location_name,
                                                    'locationKind', r.location_kind, 'batchId', r.batch_id, 'batchNumber', r.batch_number,
                                                    'expiryDate', r.expiry_date, 'qtyBase', r.qty_base::text) ORDER BY r.rn)
                    FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT CASE $2::text WHEN 'item' THEN b.item_id::text ELSE b.location_id::text END AS key,
                                 CASE $2::text WHEN 'item' THEN b.item_code || ' ' || b.item_name ELSE b.location_name END AS label,
                                 count(*)::int AS n
                            FROM base b WHERE $2::text IS NOT NULL GROUP BY 1, 2) x) AS groups
            FROM g, lf`,
    params: (i) => [...listParams(i), i.locationId ?? null],
    guard: { anyOf: STOCK_QTY_READ_PERMS },
    map: pageOf,
  }),

  // belowMin = the item is in app.low_stock_items() (the database's reorder rule). The value is the
  // item_costs total: that table's policy shows it with stock_value.view only, never to a site-scoped caller (app.can_see_stock_value, 0170), and the CASE keeps it
  // null (not 0) for everyone else. unitCostCentimes: see the note above INVENTORY_ENTRIES.
  registerOp(stockItems, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_any_permission_or_worker(ARRAY['stock.view_movements', 'stock.post', 'stock.correct', 'catalog.edit', 'sales.view', 'sales.own', 'purchases.view', 'production.manage', 'production.confirm', 'sites.manage', 'site_requests.draft']) AS ok),
          low AS MATERIALIZED (SELECT s.item_id FROM app.low_stock_items() s),
          -- 1340 (#281): produced items' value / unit cost blank on an AI channel (empty set elsewhere)
          hid AS MATERIALIZED (SELECT x AS item_id FROM app.ai_cost_hidden_items() x),
          -- 0721: the typed text folded and cut in words ONCE per call (never per row)
          sq AS MATERIALIZED (SELECT app.search_fold($4::text) AS t, app.search_patterns($4::text) AS p),
          quantities AS MATERIALIZED (
            SELECT l.item_id, sum(l.qty_base) AS qty,
                   sum(l.qty_base) FILTER (WHERE l.location_id IN (
                     SELECT loc.id FROM public.locations loc WHERE loc.company_id = app.current_company_id() AND loc.kind <> 'damaged'
                   )) AS usable
              FROM public.stock_levels l WHERE l.company_id = app.current_company_id() GROUP BY l.item_id
          ),
          base AS (
            SELECT i.id, i.code, i.name, i.photo_path, i.base_unit_id, u.code AS unit_code, i.active, i.tracks_batches, i.min_qty_base, i.invoice_policy,
                   coalesce(q.qty, 0)::numeric(14,3) AS qty, coalesce(q.usable, 0)::numeric(14,3) AS usable,
                   low.item_id IS NOT NULL AS below_min,
                   CASE WHEN (SELECT app.can_see_stock_value()) AND NOT EXISTS (SELECT 1 FROM hid WHERE hid.item_id = i.id)
                        THEN coalesce(ic.total_value_centimes, 0) END AS value,
                   CASE WHEN (SELECT app.has_permission('costs.view')) AND (SELECT app.can_see_stock_value())
                         AND NOT EXISTS (SELECT 1 FROM hid WHERE hid.item_id = i.id)
                        THEN round(ic.total_value_centimes / nullif(ic.total_qty_base, 0))::bigint END AS unit_cost
              FROM public.items i
              LEFT JOIN quantities q ON q.item_id = i.id
              LEFT JOIN low ON low.item_id = i.id
              LEFT JOIN public.item_costs ic ON ic.company_id = i.company_id AND ic.item_id = i.id
              JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
             WHERE i.company_id = app.current_company_id()
               AND (NOT ($1::text[] && ARRAY['active', 'archived'])
                    OR ('active' = ANY ($1::text[]) AND i.active) OR ('archived' = ANY ($1::text[]) AND NOT i.active))
               AND (NOT ('below_min' = ANY ($1::text[])) OR low.item_id IS NOT NULL)
               AND (NOT ('tracks_batches' = ANY ($1::text[])) OR i.tracks_batches)
               -- 0721 GA-05 / GA-06: accents and case ignored, 'all' = every word in the code or name, or a barcode
               AND ($3::text IS NULL
                    OR ($3::text = 'all' AND ((i.search_code || ' ' || i.search_name) LIKE ALL ((SELECT sq.p FROM sq)::text[])
                         OR i.id IN (SELECT bc.item_id FROM public.item_barcodes bc
                                      WHERE bc.company_id = app.current_company_id() AND lower(bc.code) = lower($4::text))))
                    OR ($3::text = 'name' AND strpos(i.search_name, (SELECT sq.t FROM sq)) > 0)
                    OR ($3::text = 'code' AND strpos(i.search_code, (SELECT sq.t FROM sq)) > 0))
               AND (NOT $9::boolean OR ($2::text = 'unit' AND i.base_unit_id::text IS NOT DISTINCT FROM $10::text))
          ),
          -- BTP-006: "en stock" and the quantity sort read the usable stock (the scrap place, Rebut, left out)
          kept AS (SELECT * FROM base b WHERE NOT ('in_stock' = ANY ($1::text[])) OR b.usable > 0),
          ranked AS (
            SELECT k.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'code' AND $6::text = 'asc' THEN lower(k.code) END ASC,
                     CASE WHEN $5::text = 'code' AND $6::text = 'desc' THEN lower(k.code) END DESC,
                     CASE WHEN $5::text = 'name' AND $6::text = 'asc' THEN lower(k.name) END ASC,
                     CASE WHEN $5::text = 'name' AND $6::text = 'desc' THEN lower(k.name) END DESC,
                     CASE WHEN $5::text = 'qty' AND $6::text = 'asc' THEN k.usable END ASC,
                     CASE WHEN $5::text = 'qty' AND $6::text = 'desc' THEN k.usable END DESC,
                     CASE WHEN $5::text = 'value' AND $6::text = 'asc' THEN k.value END ASC,
                     CASE WHEN $5::text = 'value' AND $6::text = 'desc' THEN k.value END DESC,
                     lower(k.code), k.id) AS rn
              FROM kept k
          ),
          page AS MATERIALIZED (SELECT * FROM ranked WHERE rn > $7::int AND rn <= $7::int + $8::int)
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM kept) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM kept) AS totals,
                 (SELECT json_agg(json_build_object('id', r.id, 'code', r.code, 'name', r.name, 'photoPath', r.photo_path,
                                                    'unitId', r.base_unit_id, 'unitCode', r.unit_code, 'active', r.active,
                                                    'tracksBatches', r.tracks_batches, 'minQtyBase', r.min_qty_base::text,
                                                    'qtyBase', r.qty::text, 'usableQtyBase', r.usable::text, 'belowMin', r.below_min,
                                                    'valueCentimes', r.value, 'unitCostCentimes', r.unit_cost,
                                                    'salePriceCentimes', CASE WHEN (SELECT app.has_permission('sale_prices.view'))
                                                      THEN app.item_sale_price_now(sp.price_centimes, sp.vat_rate_bp, sp.price_includes_vat) END,
                                                    'saleVatRateBp', CASE WHEN (SELECT app.has_permission('sale_prices.view'))
                                                      THEN coalesce(sp.vat_rate_bp, v.rate_bp) END,
                                                    'invoicePolicy', r.invoice_policy) ORDER BY r.rn)
                    FROM page r
                    LEFT JOIN public.item_sale_prices sp ON sp.company_id = app.current_company_id() AND sp.item_id = r.id
                    LEFT JOIN public.item_default_sale_vat v ON v.company_id = app.current_company_id() AND v.item_id = r.id) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT k.base_unit_id::text AS key, k.unit_code AS label, count(*)::int AS n
                            FROM kept k WHERE $2::text = 'unit' GROUP BY 1, 2) x) AS groups
            FROM g`,
    params: listParams,
    guard: { anyOf: STOCK_QTY_READ_PERMS },
    map: pageOf,
  }),

  // One item (product form): the stock.items row + the smart-button counts in ONE statement (set-based,
  // no call per count). movesIn / movesOut need stock.view_movements (the table's policy too), qtySold
  // needs sales.view (sales_order_lines' policy too): null, not 0, without the code. Unknown id and
  // another company's id -> null (the company wall is the WHERE + RLS).
  registerOp(itemsGet, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_any_permission(ARRAY['stock.view_movements', 'stock.post', 'stock.correct', 'catalog.edit', 'sales.view', 'sales.own', 'purchases.view', 'production.manage', 'production.confirm', 'sites.manage', 'site_requests.draft']) AS ok),
          i AS MATERIALIZED (
            SELECT i.* FROM public.items i WHERE i.company_id = app.current_company_id() AND i.id = $1
          ),
          mv AS MATERIALIZED (SELECT app.has_permission('stock.view_movements') AS ok),
          sv AS MATERIALIZED (SELECT app.has_permission('sales.view') AS ok),
          -- 1340 (#281): a produced item's value, unit cost and catalogue cost blank on an AI channel
          hid AS MATERIALIZED (SELECT EXISTS (SELECT 1 FROM app.ai_cost_hidden_items() x WHERE x = $1) AS ok),
          moves AS (
            SELECT count(*) FILTER (WHERE m.qty_base > 0)::int AS n_in, count(*) FILTER (WHERE m.qty_base < 0)::int AS n_out
              FROM public.stock_movements m JOIN i ON m.company_id = i.company_id AND m.item_id = i.id
          ),
          sold AS (
            SELECT coalesce(sum(l.qty_base), 0::numeric(14,3)) AS q
              FROM public.sales_order_lines l
              JOIN i ON l.company_id = i.company_id AND l.item_id = i.id
              JOIN public.sales_orders o ON o.company_id = l.company_id AND o.id = l.sales_order_id
             WHERE o.status <> 'cancelled'
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                    'id', i.id, 'code', i.code, 'name', i.name, 'photoPath', i.photo_path, 'unitId', i.base_unit_id,
                    'unitCode', u.code, 'active', i.active, 'tracksBatches', i.tracks_batches,
                    -- 1606 (app._batch_setting_held): stock that does not fit the batch setting
                    'batchMismatch', CASE WHEN EXISTS (SELECT 1 FROM public.stock_levels l
                                                        WHERE l.company_id = i.company_id AND l.item_id = i.id AND l.qty_base <> 0
                                                          AND (l.batch_id IS NOT NULL) <> i.tracks_batches) THEN true END,
                    'minQtyBase', i.min_qty_base::text,
                    'qtyBase', coalesce((SELECT sum(l.qty_base) FROM public.stock_levels l
                                          WHERE l.company_id = i.company_id AND l.item_id = i.id), 0)::numeric(14,3)::text,
                    'usableQtyBase', coalesce((SELECT sum(l.qty_base) FROM public.stock_levels l
                                                JOIN public.locations loc ON loc.company_id = l.company_id AND loc.id = l.location_id
                                               WHERE l.company_id = i.company_id AND l.item_id = i.id AND loc.kind <> 'damaged'), 0)::numeric(14,3)::text,
                    'belowMin', EXISTS (SELECT 1 FROM app.low_stock_items() s WHERE s.item_id = i.id),
                    'valueCentimes', CASE WHEN (SELECT app.can_see_stock_value()) AND NOT (SELECT ok FROM hid)
                        THEN coalesce((SELECT ic.total_value_centimes FROM public.item_costs ic
                                        WHERE ic.company_id = i.company_id AND ic.item_id = i.id), 0) END,
                    'unitCostCentimes', CASE WHEN (SELECT app.has_permission('costs.view')) AND (SELECT app.can_see_stock_value())
                                              AND NOT (SELECT ok FROM hid)
                        THEN (SELECT round(ic.total_value_centimes / nullif(ic.total_qty_base, 0))::bigint FROM public.item_costs ic
                               WHERE ic.company_id = i.company_id AND ic.item_id = i.id) END,
                    'salePriceCentimes', CASE WHEN (SELECT app.has_permission('sale_prices.view'))
                        THEN (SELECT app.item_sale_price_now(sp.price_centimes, sp.vat_rate_bp, sp.price_includes_vat)
                                FROM public.item_sale_prices sp WHERE sp.company_id = i.company_id AND sp.item_id = i.id) END,
                    'saleVatRateBp', CASE WHEN (SELECT app.has_permission('sale_prices.view'))
                        THEN coalesce((SELECT sp.vat_rate_bp FROM public.item_sale_prices sp
                               WHERE sp.company_id = i.company_id AND sp.item_id = i.id),
                             (SELECT v.rate_bp FROM public.item_default_sale_vat v
                               WHERE v.company_id = i.company_id AND v.item_id = i.id)) END,
                    'invoicePolicy', i.invoice_policy,
                    -- BUG-002: the catalogue cost (item_catalog_costs: RLS shows it with costs.view only, else NULL), category, type
                    'costCentimes', CASE WHEN NOT (SELECT ok FROM hid)
                        THEN (SELECT cc.cost_centimes FROM public.item_catalog_costs cc
                               WHERE cc.company_id = i.company_id AND cc.item_id = i.id) END,
                    'category', i.category, 'itemType', i.item_type,
                    'movesIn', CASE WHEN (SELECT ok FROM mv) THEN (SELECT n_in FROM moves) END,
                    'movesOut', CASE WHEN (SELECT ok FROM mv) THEN (SELECT n_out FROM moves) END,
                    'qtySold', CASE WHEN (SELECT ok FROM sv) THEN (SELECT q::text FROM sold) END)
                    FROM i JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id) AS item
            FROM g`,
    params: (i) => [i.itemId],
    guard: { anyOf: STOCK_READ_PERMS },
    map: (rows) => {
      // sent only when true: a page opened before the update refuses a key it does not know
      const item = col(rows, 'item') as Record<string, unknown> | null;
      if (item?.batchMismatch === null) delete item.batchMismatch;
      return item as never;
    },
  }),

  registerOp(stockByLocation, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_any_permission_or_worker(ARRAY['stock.view_movements', 'stock.post', 'stock.correct', 'catalog.edit', 'sales.view', 'sales.own', 'purchases.view', 'production.manage', 'production.confirm', 'sites.manage', 'site_requests.draft']) AS ok),
          sv AS MATERIALIZED (SELECT app.can_see_stock_value() AS ok),
          cv AS MATERIALIZED (SELECT app.has_permission('costs.view') AS ok),
          agg AS (
            SELECT l.item_id, l.location_id, loc.name AS location_name, loc.kind::text AS location_kind,
                   loc.is_default, loc.active, sum(l.qty_base)::numeric(14,3) AS qty_base
              FROM public.stock_levels l
              JOIN public.locations loc ON loc.company_id = l.company_id AND loc.id = l.location_id
             WHERE l.company_id = app.current_company_id()
               AND l.item_id = ANY ($1::uuid[])
             GROUP BY l.item_id, l.location_id, loc.name, loc.kind, loc.is_default, loc.active
            HAVING sum(l.qty_base) <> 0
          )
          SELECT g.ok IS NULL AS checked,
                 coalesce((SELECT json_agg(json_build_object(
                            'itemId', a.item_id, 'locationId', a.location_id, 'locationName', a.location_name,
                            'locationKind', a.location_kind, 'isDefault', a.is_default, 'active', a.active,
                            'qtyBase', a.qty_base::text,
                            'valueCentimes', CASE WHEN (SELECT ok FROM sv)
                                THEN coalesce((SELECT round(a.qty_base * ic.total_value_centimes / nullif(ic.total_qty_base, 0))::bigint
                                                 FROM public.item_costs ic
                                                WHERE ic.company_id = app.current_company_id() AND ic.item_id = a.item_id), 0) END,
                            'unitCostCentimes', CASE WHEN (SELECT ok FROM cv) AND (SELECT ok FROM sv)
                                THEN (SELECT round(ic.total_value_centimes / nullif(ic.total_qty_base, 0))::bigint
                                        FROM public.item_costs ic
                                       WHERE ic.company_id = app.current_company_id() AND ic.item_id = a.item_id) END)
                            ORDER BY a.item_id, a.is_default DESC, (a.location_kind = 'damaged') ASC, lower(a.location_name), a.location_id)
                    FROM agg a), '[]'::json) AS rows
            FROM g`,
    params: (i) => [i.itemIds],
    guard: { anyOf: STOCK_QTY_READ_PERMS },
    map: (rows) => (col(rows, 'rows') ?? []) as never,
  }),

  registerOp(stockReorder, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_any_permission(ARRAY['stock.view_movements', 'stock.post', 'stock.correct', 'catalog.edit', 'sales.view', 'sales.own', 'purchases.view', 'production.manage', 'production.confirm', 'sites.manage', 'site_requests.draft']) AS ok),
          co AS MATERIALIZED (SELECT app.current_company_id() AS id),
          low AS MATERIALIZED (SELECT s.item_id, s.qty_base, s.min_qty_base FROM app.low_stock_items() s),
          oo AS MATERIALIZED (SELECT o.item_id, o.on_order_qty_base FROM app.po_open_on_order() o)
          SELECT g.ok IS NULL AS checked,
                 coalesce((SELECT json_agg(json_build_object(
                            'itemId', s.item_id::text, 'code', i.code, 'name', i.name, 'unitCode', u.code,
                            'qtyBase', s.qty_base::text, 'minQtyBase', s.min_qty_base::text,
                            'onOrderQtyBase', coalesce(oo.on_order_qty_base, 0)::numeric(14,3)::text,
                            'suggestedQtyBase', greatest(s.min_qty_base - (s.qty_base + coalesce(oo.on_order_qty_base, 0)), 0)::numeric(14,3)::text) ORDER BY i.code, i.id)
                    FROM low s
                    CROSS JOIN co
                    JOIN public.items i ON i.company_id = co.id AND i.id = s.item_id AND i.active AND i.min_qty_base IS NOT NULL
                    JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
                    LEFT JOIN oo ON oo.item_id = s.item_id), '[]'::json) AS rows
            FROM g`,
    params: () => [],
    guard: { anyOf: STOCK_READ_PERMS },
    map: (rows) => (col(rows, 'rows') ?? []) as never,
  }),

  // The ledger: stock.view_movements (the table's policy says the same; the CTE turns "no rows" into
  // forbidden_role). Values from stock_movement_values, which filters by permission itself.
  registerOp(stockMoves, {
    sql: `WITH g AS (SELECT app.require_permission('stock.view_movements') AS ok),
          lf AS (SELECT app.require_stock_location($11::uuid) AS ok FROM g),
          -- 1340 (#281): a produced item's movement values blank on an AI channel (empty set elsewhere)
          hid AS MATERIALIZED (SELECT x AS item_id FROM app.ai_cost_hidden_items() x),
          movements AS (
            SELECT m.id, m.seq, m.occurred_at, m.movement_type::text AS type, m.item_id, i.code AS item_code, i.name AS item_name,
                   u.code AS unit_code, m.location_id,
                   coalesce(loc.name, app.shown_transfer_location_name(m.transfer_id, m.location_id)) AS location_name,
                   m.batch_id, b.batch_number, m.qty_base,
                   m.source_type, m.source_id, m.transfer_id, m.project_id, m.reverses_id, coalesce(m.reason, e.reason) AS reason,
                   -- On a receipt drill-down keep the form's costs.view boundary. The general
                   -- ledger retains the explicit purchase-price rule for receipts in 0171.
                   CASE WHEN ($12::uuid IS NULL OR (SELECT app.has_permission('costs.view')))
                         AND NOT EXISTS (SELECT 1 FROM hid WHERE hid.item_id = m.item_id) THEN v.value_centimes END AS value_centimes,
                   e.movement_id AS destruction_id,
                   CASE WHEN NOT app.has_permission('purchases.view') THEN NULL
                        WHEN m.source_type = 'site_direct'
                        THEN (SELECT rl.receipt_id FROM public.receipt_lines rl
                               WHERE rl.company_id = m.company_id AND rl.stock_movement_id = m.source_id)
                        WHEN m.source_type IN ('receipt', 'receipt_line')
                        THEN (SELECT rl.receipt_id FROM public.receipt_lines rl
                               WHERE rl.company_id = m.company_id AND (rl.stock_movement_id = m.id OR rl.id = m.source_id) LIMIT 1)
                   END AS receipt_id,
                   CASE WHEN m.source_type = 'delivery_note_line' AND app.has_permission('sales.view')
                        THEN (SELECT dl.delivery_note_id FROM public.delivery_note_lines dl
                               WHERE dl.company_id = m.company_id AND dl.id = m.source_id)
                   END AS delivery_note_id
              FROM g, lf, public.stock_movements m
              JOIN public.items i ON i.company_id = m.company_id AND i.id = m.item_id
              JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
              LEFT JOIN public.locations loc ON loc.company_id = m.company_id AND loc.id = m.location_id
              LEFT JOIN public.batches b ON b.company_id = m.company_id AND b.id = m.batch_id
              LEFT JOIN public.stock_movement_values v ON v.id = m.id
              LEFT JOIN public.stock_destruction_evidence e ON e.company_id = m.company_id AND e.movement_id = m.id
             WHERE m.company_id = app.current_company_id()
               AND ($11::uuid IS NULL OR m.location_id = $11::uuid)
               AND (NOT ($1::text[] && ARRAY['receipts', 'deliveries', 'production', 'transfers', 'corrections'])
                    OR ('receipts' = ANY ($1::text[]) AND m.movement_type::text IN ('opening', 'receipt', 'supplier_return'))
                    OR ('deliveries' = ANY ($1::text[]) AND m.movement_type::text IN ('delivery', 'customer_return'))
                    OR ('production' = ANY ($1::text[]) AND m.movement_type::text IN ('issue_production', 'return_production', 'production_output'))
                    OR ('transfers' = ANY ($1::text[]) AND m.movement_type::text IN ('transfer_out', 'transfer_in', 'to_damaged'))
                    OR ('corrections' = ANY ($1::text[]) AND m.movement_type::text IN ('adjustment', 'revaluation', 'reversal')))
               AND (NOT ('incoming' = ANY ($1::text[])) OR m.qty_base > 0)
               AND (NOT ('outgoing' = ANY ($1::text[])) OR m.qty_base < 0)
               AND ($3::text IS NULL
                    OR ($3::text = 'item' AND (strpos(lower(i.name), lower($4::text)) > 0 OR strpos(lower(i.code), lower($4::text)) > 0))
                    OR ($3::text = 'location' AND strpos(lower(coalesce(loc.name, app.shown_transfer_location_name(m.transfer_id, m.location_id), '')), lower($4::text)) > 0)
                    OR ($3::text = 'batch' AND strpos(lower(coalesce(b.batch_number, '')), lower($4::text)) > 0)
                    OR ($3::text = 'reason' AND strpos(lower(coalesce(m.reason, e.reason, '')), lower($4::text)) > 0))
               AND (NOT $9::boolean OR ($2::text IS NOT NULL AND (CASE $2::text WHEN 'item' THEN m.item_id::text
                    WHEN 'location' THEN m.location_id::text ELSE m.movement_type::text END) IS NOT DISTINCT FROM $10::text))
          ),
          base AS (
            SELECT * FROM movements
             WHERE ($12::uuid IS NULL OR receipt_id = $12::uuid)
               AND ($13::uuid IS NULL OR delivery_note_id = $13::uuid)
          ),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'date' AND $6::text = 'asc' THEN b.occurred_at END ASC,
                     CASE WHEN $5::text = 'date' AND $6::text = 'asc' THEN b.seq END ASC,
                     CASE WHEN $5::text = 'date' AND $6::text = 'desc' THEN b.occurred_at END DESC,
                     CASE WHEN $5::text = 'date' AND $6::text = 'desc' THEN b.seq END DESC,
                     CASE WHEN $5::text = 'item' AND $6::text = 'asc' THEN lower(b.item_code) END ASC,
                     CASE WHEN $5::text = 'item' AND $6::text = 'desc' THEN lower(b.item_code) END DESC,
                     CASE WHEN $5::text = 'qty' AND $6::text = 'asc' THEN b.qty_base END ASC,
                     CASE WHEN $5::text = 'qty' AND $6::text = 'desc' THEN b.qty_base END DESC,
                     CASE WHEN $5::text = 'type' AND $6::text = 'asc' THEN b.type END ASC,
                     CASE WHEN $5::text = 'type' AND $6::text = 'desc' THEN b.type END DESC,
                     b.seq DESC) AS rn
              FROM base b
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM base) AS totals,
                 (SELECT json_agg(jsonb_build_object('id', r.id, 'occurredAt', r.occurred_at, 'type', r.type, 'itemId', r.item_id,
                                                    'itemCode', r.item_code, 'itemName', r.item_name, 'unitCode', r.unit_code,
                                                    'locationId', r.location_id, 'locationName', r.location_name, 'batchId', r.batch_id,
                                                    'batchNumber', r.batch_number, 'qtyBase', r.qty_base::text, 'sourceType', r.source_type,
                                                    'sourceId', r.source_id, 'transferId', r.transfer_id, 'projectId', r.project_id,
                                                    'reversesId', r.reverses_id, 'reason', r.reason, 'valueCentimes', r.value_centimes,
                                                    'receiptId', r.receipt_id)
                                    || CASE WHEN r.delivery_note_id IS NULL THEN '{}'::jsonb
                                            ELSE jsonb_build_object('deliveryNoteId', r.delivery_note_id) END
                                    || CASE WHEN r.destruction_id IS NULL THEN '{}'::jsonb
                                            ELSE jsonb_build_object('destructionId', r.destruction_id) END
                                  ORDER BY r.rn)
                    FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT CASE $2::text WHEN 'item' THEN b.item_id::text WHEN 'location' THEN b.location_id::text ELSE b.type END AS key,
                                 CASE $2::text WHEN 'item' THEN b.item_code || ' ' || b.item_name WHEN 'location' THEN b.location_name
                                      ELSE b.type END AS label,
                                 count(*)::int AS n
                            FROM base b WHERE $2::text IS NOT NULL GROUP BY 1, 2) x) AS groups
            FROM g, lf`,
    params: (i) => [...listParams(i), i.locationId ?? null,
      i.picking?.kind === 'receipt' ? i.picking.id : null, i.picking?.kind === 'delivery' ? i.picking.id : null],
    guard: { permission: 'stock.view_movements' },
    map: pageOf,
  }),

  // Openings already in the ledger, one grouped read (the stock-opening imports): stock.view_movements
  // as stock.moves (the CTE turns "no rows" into forbidden_role), RLS and the site-store wall in force.
  // The id = the row stock.moves lists first for the pair (date desc, seq desc).
  registerOp(stockOpenings, {
    sql: `WITH g AS (SELECT app.require_permission('stock.view_movements') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_agg(json_build_object('itemId', o.item_id, 'locationId', o.location_id, 'id', o.id,
                                                    'qtyBase', o.qty_base::text) ORDER BY o.item_id, o.location_id)
                    FROM (SELECT m.item_id, m.location_id,
                                 (array_agg(m.id ORDER BY m.occurred_at DESC, m.seq DESC))[1] AS id,
                                 sum(m.qty_base) AS qty_base
                            FROM public.stock_movements m
                           WHERE m.company_id = app.current_company_id()
                             AND m.movement_type = 'opening' AND m.qty_base > 0 AND m.location_id IS NOT NULL
                           GROUP BY m.item_id, m.location_id) o) AS openings
            FROM g`,
    params: () => [],
    guard: { permission: 'stock.view_movements' },
    map: (rows) => (col(rows, 'openings') ?? []) as never,
  }),

  // Transfer legs share transfer_id. Multi-line transfers (0746) appear as one header row in stock_transfers.
  // A documented destruction is a single outgoing movement.
  registerOp(transfersList, {
    sql: `WITH g AS (SELECT app.require_permission('stock.view_movements') AS ok),
          single_base AS (
            SELECT coalesce(o.transfer_id, e.movement_id) AS id, o.seq, o.occurred_at,
                   (o.movement_type = 'to_damaged' OR e.movement_id IS NOT NULL) AS to_damaged, o.item_id,
                   i.code AS item_code, i.name AS item_name, u.code AS unit_code,
                   o.location_id AS from_id,
                   coalesce(lf.name, app.shown_transfer_location_name(o.transfer_id, o.location_id), '') AS from_name,
                   n.location_id AS to_id,
                   coalesce(lt.name, app.shown_transfer_location_name(n.transfer_id, n.location_id), '') AS to_name,
                   o.batch_id, b.batch_number, coalesce(n.qty_base, -o.qty_base) AS qty_base,
                   coalesce(o.reason, e.reason) AS reason,
                   NULL::int AS line_count,
                   NULL::text AS note
              FROM g, public.stock_movements o
              LEFT JOIN public.stock_movements n ON n.company_id = o.company_id AND n.transfer_id = o.transfer_id AND n.qty_base > 0
              JOIN public.items i ON i.company_id = o.company_id AND i.id = o.item_id
              LEFT JOIN public.stock_destruction_evidence e ON e.company_id = o.company_id AND e.movement_id = o.id
              JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
              LEFT JOIN public.locations lf ON lf.company_id = o.company_id AND lf.id = o.location_id
              LEFT JOIN public.locations lt ON lt.company_id = n.company_id AND lt.id = n.location_id
              LEFT JOIN public.batches b ON b.company_id = o.company_id AND b.id = o.batch_id
             WHERE o.company_id = app.current_company_id()
               AND (n.id IS NOT NULL OR e.movement_id IS NOT NULL) AND o.qty_base < 0
               AND NOT EXISTS (SELECT 1 FROM public.stock_transfer_lines stl
                                WHERE stl.company_id = o.company_id AND stl.movement_transfer_id = o.transfer_id)
               AND (NOT ($1::text[] && ARRAY['internal', 'to_damaged'])
                    OR ('internal' = ANY ($1::text[]) AND o.movement_type = 'transfer_out')
                    OR ('to_damaged' = ANY ($1::text[]) AND (o.movement_type = 'to_damaged' OR e.movement_id IS NOT NULL)))
               AND ($3::text IS NULL
                    OR ($3::text = 'item' AND (strpos(lower(i.name), lower($4::text)) > 0 OR strpos(lower(i.code), lower($4::text)) > 0))
                    OR ($3::text = 'location' AND (strpos(lower(coalesce(lf.name, app.shown_transfer_location_name(o.transfer_id, o.location_id), '')), lower($4::text)) > 0 OR strpos(lower(coalesce(lt.name, app.shown_transfer_location_name(n.transfer_id, n.location_id), '')), lower($4::text)) > 0)))
               AND (NOT $9::boolean OR ($2::text IS NOT NULL AND (CASE $2::text WHEN 'item' THEN o.item_id::text
                    WHEN 'from_location' THEN o.location_id::text ELSE n.location_id::text END) IS NOT DISTINCT FROM $10::text))
          ),
          batch_base AS (
            SELECT st.id,
                   coalesce((SELECT max(m.seq) FROM public.stock_transfer_lines sl
                               JOIN public.stock_movements m ON m.company_id = sl.company_id AND m.transfer_id = sl.movement_transfer_id
                              WHERE sl.company_id = st.company_id AND sl.transfer_id = st.id), 0) AS seq,
                   st.occurred_at,
                   false AS to_damaged,
                   fl.item_id,
                   fi.code AS item_code,
                   fi.name AS item_name,
                   CASE WHEN agg.cnt = 1 THEN fu.code ELSE NULL END AS unit_code,
                   st.from_location_id AS from_id,
                   coalesce(lf.name, '') AS from_name,
                   st.to_location_id AS to_id,
                   coalesce(lt.name, '') AS to_name,
                   CASE WHEN agg.cnt = 1 THEN fl.batch_id ELSE NULL END AS batch_id,
                   CASE WHEN agg.cnt = 1 THEN fb.batch_number ELSE NULL END AS batch_number,
                   CASE WHEN agg.cnt = 1 THEN fl.qty_base ELSE NULL END AS qty_base,
                   NULL::text AS reason,
                   agg.cnt AS line_count,
                   st.note
              FROM g, public.stock_transfers st
              JOIN (SELECT sl.transfer_id, count(*)::int AS cnt
                      FROM public.stock_transfer_lines sl
                     WHERE sl.company_id = app.current_company_id()
                     GROUP BY sl.transfer_id) agg ON agg.transfer_id = st.id
              JOIN public.stock_transfer_lines fl ON fl.company_id = st.company_id AND fl.transfer_id = st.id AND fl.position = 1
              JOIN public.items fi ON fi.company_id = fl.company_id AND fi.id = fl.item_id
              JOIN public.units fu ON fu.company_id = fi.company_id AND fu.id = fi.base_unit_id
              LEFT JOIN public.batches fb ON fb.company_id = fl.company_id AND fb.id = fl.batch_id
              LEFT JOIN public.locations lf ON lf.company_id = st.company_id AND lf.id = st.from_location_id
              LEFT JOIN public.locations lt ON lt.company_id = st.company_id AND lt.id = st.to_location_id
             WHERE st.company_id = app.current_company_id()
               AND (NOT ($1::text[] && ARRAY['internal', 'to_damaged']) OR 'internal' = ANY ($1::text[]))
               AND ($3::text IS NULL
                    OR ($3::text = 'item' AND EXISTS (
                          SELECT 1 FROM public.stock_transfer_lines sl
                            JOIN public.items si ON si.company_id = sl.company_id AND si.id = sl.item_id
                           WHERE sl.company_id = st.company_id AND sl.transfer_id = st.id
                             AND (strpos(lower(si.name), lower($4::text)) > 0 OR strpos(lower(si.code), lower($4::text)) > 0)))
                    OR ($3::text = 'location' AND (strpos(lower(coalesce(lf.name, '')), lower($4::text)) > 0 OR strpos(lower(coalesce(lt.name, '')), lower($4::text)) > 0)))
               AND (NOT $9::boolean OR ($2::text IS NOT NULL AND (CASE $2::text WHEN 'item' THEN fl.item_id::text
                    WHEN 'from_location' THEN st.from_location_id::text ELSE st.to_location_id::text END) IS NOT DISTINCT FROM $10::text))
          ),
          base AS (
            SELECT * FROM single_base
            UNION ALL
            SELECT * FROM batch_base
          ),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'date' AND $6::text = 'asc' THEN b.occurred_at END ASC,
                     CASE WHEN $5::text = 'date' AND $6::text = 'asc' THEN b.seq END ASC,
                     CASE WHEN $5::text = 'date' AND $6::text = 'desc' THEN b.occurred_at END DESC,
                     CASE WHEN $5::text = 'date' AND $6::text = 'desc' THEN b.seq END DESC,
                     CASE WHEN $5::text = 'item' AND $6::text = 'asc' THEN lower(b.item_code) END ASC,
                     CASE WHEN $5::text = 'item' AND $6::text = 'desc' THEN lower(b.item_code) END DESC,
                     CASE WHEN $5::text = 'qty' AND $6::text = 'asc' THEN b.qty_base END ASC,
                     CASE WHEN $5::text = 'qty' AND $6::text = 'desc' THEN b.qty_base END DESC,
                     b.seq DESC, b.id) AS rn
              FROM base b
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM base) AS totals,
                 (SELECT json_agg(jsonb_build_object('id', r.id, 'occurredAt', r.occurred_at, 'toDamaged', r.to_damaged, 'itemId', r.item_id,
                                                     'itemCode', r.item_code, 'itemName', r.item_name, 'unitCode', r.unit_code,
                                                     'fromLocationId', r.from_id, 'fromLocationName', r.from_name, 'toLocationId', r.to_id,
                                                     'toLocationName', r.to_name, 'batchId', r.batch_id, 'batchNumber', r.batch_number,
                                                     'qtyBase', r.qty_base::text, 'reason', r.reason)
                                  || CASE WHEN r.line_count IS NULL THEN '{}'::jsonb
                                          ELSE jsonb_build_object('lineCount', r.line_count, 'note', r.note) END
                                  ORDER BY r.rn)
                    FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT CASE $2::text WHEN 'item' THEN b.item_id::text WHEN 'from_location' THEN b.from_id::text ELSE b.to_id::text END AS key,
                                 CASE $2::text WHEN 'item' THEN b.item_code || ' ' || b.item_name WHEN 'from_location' THEN b.from_name
                                      ELSE b.to_name END AS label,
                                 count(*)::int AS n
                            FROM base b WHERE $2::text IS NOT NULL GROUP BY 1, 2) x) AS groups
            FROM g`,
    params: listParams,
    guard: { permission: 'stock.view_movements' },
    map: pageOf,
  }),

  // Open the transfers.list row by batch transfer id, single movement transfer id, or destruction movement id.
  registerOp(transfersGet, {
    sql: `WITH g AS (SELECT app.require_permission('stock.view_movements') AS ok),
          batch_doc AS (
            SELECT jsonb_build_object(
                     'id', st.id, 'occurredAt', st.occurred_at, 'toDamaged', false,
                     'itemId', fl.item_id, 'itemCode', fi.code, 'itemName', fi.name,
                     'unitCode', CASE WHEN agg.cnt = 1 THEN fu.code ELSE NULL END,
                     'fromLocationId', st.from_location_id, 'fromLocationName', coalesce(lf.name, ''),
                     'toLocationId', st.to_location_id, 'toLocationName', coalesce(lt.name, ''),
                     'batchId', CASE WHEN agg.cnt = 1 THEN fl.batch_id ELSE NULL END,
                     'batchNumber', CASE WHEN agg.cnt = 1 THEN fb.batch_number ELSE NULL END,
                     'qtyBase', CASE WHEN agg.cnt = 1 THEN fl.qty_base::text ELSE NULL END, 'reason', NULL,
                     'lineCount', agg.cnt, 'note', st.note,
                     'lines', coalesce((
                       SELECT jsonb_agg(jsonb_build_object(
                                'position', sl.position, 'itemId', sl.item_id, 'itemCode', si.code, 'itemName', si.name,
                                'unitCode', su.code, 'batchId', sl.batch_id, 'batchNumber', sb.batch_number,
                                'qtyBase', sl.qty_base::text) ORDER BY sl.position)
                         FROM public.stock_transfer_lines sl
                         JOIN public.items si ON si.company_id = sl.company_id AND si.id = sl.item_id
                         JOIN public.units su ON su.company_id = si.company_id AND su.id = si.base_unit_id
                         LEFT JOIN public.batches sb ON sb.company_id = sl.company_id AND sb.id = sl.batch_id
                        WHERE sl.company_id = st.company_id AND sl.transfer_id = st.id), '[]'::jsonb)) AS doc
              FROM public.stock_transfers st
              JOIN (SELECT sl.transfer_id, count(*)::int AS cnt
                      FROM public.stock_transfer_lines sl
                     WHERE sl.company_id = app.current_company_id()
                     GROUP BY sl.transfer_id) agg ON agg.transfer_id = st.id
              JOIN public.stock_transfer_lines fl ON fl.company_id = st.company_id AND fl.transfer_id = st.id AND fl.position = 1
              JOIN public.items fi ON fi.company_id = fl.company_id AND fi.id = fl.item_id
              JOIN public.units fu ON fu.company_id = fi.company_id AND fu.id = fi.base_unit_id
              LEFT JOIN public.batches fb ON fb.company_id = fl.company_id AND fb.id = fl.batch_id
              LEFT JOIN public.locations lf ON lf.company_id = st.company_id AND lf.id = st.from_location_id
              LEFT JOIN public.locations lt ON lt.company_id = st.company_id AND lt.id = st.to_location_id
             WHERE st.company_id = app.current_company_id()
               AND (st.id = $1 OR EXISTS (
                      SELECT 1 FROM public.stock_transfer_lines sl
                       WHERE sl.company_id = st.company_id AND sl.transfer_id = st.id AND sl.movement_transfer_id = $1))
             LIMIT 1
          ),
          legacy_doc AS (
            SELECT jsonb_build_object('id', coalesce(o.transfer_id, e.movement_id), 'occurredAt', o.occurred_at,
                                      'toDamaged', (o.movement_type = 'to_damaged' OR e.movement_id IS NOT NULL),
                                      'itemId', o.item_id, 'itemCode', i.code, 'itemName', i.name, 'unitCode', u.code,
                                      'fromLocationId', o.location_id,
                                      'fromLocationName', coalesce(lf.name, app.shown_transfer_location_name(o.transfer_id, o.location_id), ''),
                                      'toLocationId', n.location_id,
                                      'toLocationName', coalesce(lt.name, app.shown_transfer_location_name(n.transfer_id, n.location_id), ''),
                                      'batchId', o.batch_id, 'batchNumber', b.batch_number,
                                      'qtyBase', coalesce(n.qty_base, -o.qty_base)::text, 'reason', coalesce(o.reason, e.reason))
                   || CASE WHEN e.movement_id IS NULL THEN '{}'::jsonb
                           ELSE jsonb_build_object('pv', jsonb_build_object(
                             'number', e.pv_number, 'date', to_char(e.pv_date, 'YYYY-MM-DD'),
                             'scanFileId', e.scan_file_id)) END AS doc
              FROM public.stock_movements o
              LEFT JOIN public.stock_movements n ON n.company_id = o.company_id AND n.transfer_id = o.transfer_id AND n.qty_base > 0
              LEFT JOIN public.stock_destruction_evidence e ON e.company_id = o.company_id AND e.movement_id = o.id
              JOIN public.items i ON i.company_id = o.company_id AND i.id = o.item_id
              JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
              LEFT JOIN public.locations lf ON lf.company_id = o.company_id AND lf.id = o.location_id
              LEFT JOIN public.locations lt ON lt.company_id = n.company_id AND lt.id = n.location_id
              LEFT JOIN public.batches b ON b.company_id = o.company_id AND b.id = o.batch_id
             WHERE o.company_id = app.current_company_id() AND o.qty_base < 0
               AND ((o.transfer_id = $1 AND n.id IS NOT NULL) OR e.movement_id = $1)
               AND NOT EXISTS (SELECT 1 FROM public.stock_transfer_lines stl
                                WHERE stl.company_id = o.company_id AND stl.movement_transfer_id = o.transfer_id)
             LIMIT 1
          )
          SELECT g.ok IS NULL AS checked,
                 coalesce((SELECT doc FROM batch_doc), (SELECT doc FROM legacy_doc)) AS transfer
            FROM g`,
    params: (i) => [i.transferId],
    guard: { permission: 'stock.view_movements' },
    map: (rows) => col(rows, 'transfer') as never,
  }),

  registerOp(batchesList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_any_permission_or_worker(ARRAY['stock.view_movements', 'stock.post', 'stock.correct', 'catalog.edit', 'sales.view', 'sales.own', 'purchases.view', 'production.manage', 'production.confirm', 'sites.manage', 'site_requests.draft']) AS ok),
          base AS (
            SELECT b.id, b.item_id, i.code AS item_code, i.name AS item_name, u.code AS unit_code, b.batch_number, b.expiry_date, b.created_at,
                   coalesce((SELECT sum(l.qty_base) FROM public.stock_levels l
                              WHERE l.company_id = b.company_id AND l.batch_id = b.id), 0)::numeric(14,3) AS qty
              FROM public.batches b
              JOIN public.items i ON i.company_id = b.company_id AND i.id = b.item_id
              JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
             WHERE b.company_id = app.current_company_id()
               AND (NOT ('expired' = ANY ($1::text[])) OR b.expiry_date < app.today())
               AND (NOT ('no_expiry' = ANY ($1::text[])) OR b.expiry_date IS NULL)
               AND ($3::text IS NULL
                    OR ($3::text = 'item' AND (strpos(lower(i.name), lower($4::text)) > 0 OR strpos(lower(i.code), lower($4::text)) > 0))
                    OR ($3::text = 'batch' AND strpos(lower(b.batch_number), lower($4::text)) > 0))
               AND (NOT $9::boolean OR ($2::text = 'item' AND b.item_id::text IS NOT DISTINCT FROM $10::text))
          ),
          kept AS (SELECT * FROM base b WHERE NOT ('in_stock' = ANY ($1::text[])) OR b.qty > 0),
          ranked AS (
            SELECT k.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'expiry' AND $6::text = 'asc' THEN k.expiry_date END ASC NULLS LAST,
                     CASE WHEN $5::text = 'expiry' AND $6::text = 'desc' THEN k.expiry_date END DESC NULLS LAST,
                     CASE WHEN $5::text = 'item' AND $6::text = 'asc' THEN lower(k.item_code) END ASC,
                     CASE WHEN $5::text = 'item' AND $6::text = 'desc' THEN lower(k.item_code) END DESC,
                     CASE WHEN $5::text = 'batch' AND $6::text = 'asc' THEN k.batch_number END ASC,
                     CASE WHEN $5::text = 'batch' AND $6::text = 'desc' THEN k.batch_number END DESC,
                     CASE WHEN $5::text = 'qty' AND $6::text = 'asc' THEN k.qty END ASC,
                     CASE WHEN $5::text = 'qty' AND $6::text = 'desc' THEN k.qty END DESC,
                     k.expiry_date ASC NULLS LAST, k.batch_number, k.id) AS rn
              FROM kept k
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM kept) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM kept) AS totals,
                 (SELECT json_agg(json_build_object('id', r.id, 'itemId', r.item_id, 'itemCode', r.item_code, 'itemName', r.item_name,
                                                    'unitCode', r.unit_code, 'batchNumber', r.batch_number, 'expiryDate', r.expiry_date,
                                                    'qtyBase', r.qty::text, 'createdAt', r.created_at) ORDER BY r.rn)
                    FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT k.item_id::text AS key, k.item_code || ' ' || k.item_name AS label, count(*)::int AS n
                            FROM kept k WHERE $2::text = 'item' GROUP BY 1, 2) x) AS groups
            FROM g`,
    params: listParams,
    guard: { anyOf: STOCK_QTY_READ_PERMS },
    map: pageOf,
  }),

  registerOp(batchesSuggest, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_any_permission(ARRAY['stock.view_movements', 'stock.post', 'stock.correct', 'catalog.edit', 'sales.view', 'sales.own', 'purchases.view', 'production.manage', 'production.confirm', 'sites.manage', 'site_requests.draft']) AS ok)
          SELECT g.ok IS NULL AS checked,
                 coalesce((SELECT json_agg(json_build_object(
                            'batchId', s.batch_id::text, 'batchNumber', b.batch_number,
                            'expiryDate', b.expiry_date::text, 'qtyBase', s.qty_base::text) ORDER BY s.n)
                    FROM app.suggest_batches($1::uuid, $2::uuid, $3::numeric) WITH ORDINALITY AS s (batch_id, qty_base, n)
                    JOIN public.batches b ON b.company_id = app.current_company_id() AND b.id = s.batch_id), '[]'::json) AS rows
            FROM g`,
    params: (i) => [i.itemId, i.locationId, i.qtyBase],
    guard: { anyOf: STOCK_READ_PERMS },
    map: (rows) => (col(rows, 'rows') ?? []) as never,
  }),

  registerOp(runsList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_any_permission_or_worker(ARRAY['production.manage', 'production.confirm', 'costs.view']) AS ok),
          base AS (
            SELECT r.id, r.number, r.year, r.status::text AS status, r.product_id, p.name AS product_name, r.quantity, r.output_qty,
                   r.is_abnormal, r.needs_check, r.project_id, pj.name AS project_name, un.code AS unit_code, r.cost_declared, r.created_at, r.closed_at
              FROM public.production_runs r
              JOIN public.products p ON p.company_id = r.company_id AND p.id = r.product_id
              LEFT JOIN public.projects pj ON pj.company_id = r.company_id AND pj.id = r.project_id
              LEFT JOIN public.items it ON it.company_id = p.company_id AND it.id = p.stock_item_id
              LEFT JOIN public.units un ON un.company_id = it.company_id AND un.id = it.base_unit_id
             WHERE r.company_id = app.current_company_id()
               AND (NOT ($1::text[] && ARRAY['open', 'closed', 'cancelled']) OR r.status::text = ANY ($1::text[]))
               AND (NOT ('abnormal' = ANY ($1::text[])) OR r.is_abnormal)
               AND (NOT ('needs_check' = ANY ($1::text[])) OR r.needs_check)
               AND ($3::text IS NULL
                    OR ($3::text = 'product' AND strpos(lower(p.name), lower($4::text)) > 0)
                    OR ($3::text = 'number' AND r.number::text = $4::text)
                    OR ($3::text = 'project' AND r.project_id::text = $4::text))
               AND (NOT $9::boolean OR ($2::text IS NOT NULL AND (CASE $2::text WHEN 'product' THEN r.product_id::text
                    ELSE r.status::text END) IS NOT DISTINCT FROM $10::text))
          ),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'date' AND $6::text = 'asc' THEN b.created_at END ASC,
                     CASE WHEN $5::text = 'date' AND $6::text = 'desc' THEN b.created_at END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN b.year END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN b.number END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN b.year END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN b.number END DESC,
                     CASE WHEN $5::text = 'product' AND $6::text = 'asc' THEN lower(b.product_name) END ASC,
                     CASE WHEN $5::text = 'product' AND $6::text = 'desc' THEN lower(b.product_name) END DESC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'asc' THEN b.status END ASC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'desc' THEN b.status END DESC,
                     b.created_at DESC, b.id) AS rn
              FROM base b
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM base) AS totals,
                 (SELECT json_agg(json_build_object('id', r.id, 'number', r.number, 'year', r.year, 'status', r.status, 'productId', r.product_id,
                                                    'productName', r.product_name, 'quantity', r.quantity::text, 'outputQty', r.output_qty::text,
                                                    'isAbnormal', r.is_abnormal, 'needsCheck', r.needs_check, 'projectId', r.project_id,
                                                    'projectName', r.project_name, 'unitCode', r.unit_code, 'costDeclared', r.cost_declared,
                                                    'createdAt', r.created_at, 'closedAt', r.closed_at) ORDER BY r.rn)
                    FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT CASE $2::text WHEN 'product' THEN b.product_id::text ELSE b.status END AS key,
                                 CASE $2::text WHEN 'product' THEN b.product_name ELSE b.status END AS label,
                                 count(*)::int AS n
                            FROM base b WHERE $2::text IS NOT NULL GROUP BY 1, 2) x) AS groups
            FROM g`,
    params: listParams,
    guard: { anyOf: RUNS_READ_PERMS },
    map: pageOf,
  }),

  // Runs and usage lines are gated on production.manage / production.confirm / costs.view / production.draft.
  // Labour: app.run_step_minutes raises without costs.view, so it is reached only inside CASE WHEN
  // has_permission('costs.view') (a correlated sub-select, evaluated only for that branch); everyone
  // else gets null. The output value holds labour too: costs.view AND stock_value.view.
  // #268 (1136): on an AI channel (app._payroll_ai_channel(): voice, text chat, connector) costs.view counts as
  // absent (labour, output value null; app.run_step_minutes refuses there) and the per-employee work lines are empty.
  registerOp(runsGet, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_any_permission_or_worker(ARRAY['production.manage', 'production.confirm', 'costs.view']) AS ok),
          r AS (
            SELECT r.*, p.name AS product_name, pj.name AS project_name, un.code AS unit_code,
                   (SELECT lo.name FROM public.locations lo WHERE lo.company_id = r.company_id AND lo.id = r.location_id) AS location_name,
                   (SELECT app.has_permission('costs.view') AND NOT app._payroll_ai_channel()) AS cv,
                   (SELECT app._payroll_ai_channel()) AS ai,
                   (SELECT app.has_permission('stock_value.view')) AS sv
              FROM public.production_runs r
              JOIN public.products p ON p.company_id = r.company_id AND p.id = r.product_id
              LEFT JOIN public.projects pj ON pj.company_id = r.company_id AND pj.id = r.project_id
              LEFT JOIN public.items it ON it.company_id = p.company_id AND it.id = p.stock_item_id
              LEFT JOIN public.units un ON un.company_id = it.company_id AND un.id = it.base_unit_id
             WHERE r.company_id = app.current_company_id() AND r.id = $1
          ),
          tm AS (
            SELECT m.step_id, m.employee_id, m.minutes FROM r CROSS JOIN LATERAL app.run_step_times(r.id) m
          ),
          hid AS MATERIALIZED (SELECT x AS item_id FROM app.ai_cost_hidden_items() x),
          lw AS (
            SELECT CASE WHEN r.cv THEN (
                     SELECT json_agg(json_build_object('stepId', m.step_id, 'employeeId', m.employee_id, 'labour', m.labour_centimes))
                       FROM app.run_step_minutes(r.id) m) END AS lab
              FROM r
          ),
          lab AS (
            SELECT (x ->> 'stepId')::uuid AS step_id, (x ->> 'employeeId')::uuid AS employee_id, (x ->> 'labour')::bigint AS labour
              FROM lw, json_array_elements(lw.lab) x
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                    'id', r.id, 'number', r.number, 'year', r.year, 'status', r.status, 'productId', r.product_id,
                    'productName', r.product_name, 'quantity', r.quantity::text, 'outputQty', r.output_qty::text,
                    'isAbnormal', r.is_abnormal, 'needsCheck', r.needs_check, 'projectId', r.project_id,
                    'projectName', r.project_name, 'unitCode', r.unit_code, 'costDeclared', r.cost_declared,
                    'createdAt', r.created_at, 'closedAt', r.closed_at, 'abnormalReason', r.abnormal_reason,
                    'locationId', r.location_id, 'locationName', r.location_name, 'cancelReason', r.cancel_reason,
                    'canReplan', app.run_can_replan(r.id), 'splitFromId', r.split_from_id, 'splitReason', r.split_reason,
                    'splitChildren', coalesce((
                      SELECT json_agg(json_build_object('id', c.id, 'number', c.number, 'year', c.year, 'quantity', c.quantity::text, 'status', c.status)
                                      ORDER BY c.year, c.number)
                        FROM public.production_runs c WHERE c.company_id = r.company_id AND c.split_from_id = r.id), '[]'::json),
                    'outputValueCentimes', CASE WHEN r.cv AND r.sv THEN
                      (SELECT v.value_centimes FROM public.stock_movement_values v WHERE v.id = r.output_movement_id) END,
                    'minutes', (SELECT coalesce(sum(tm.minutes), 0) FROM tm),
                    'labourCentimes', CASE WHEN r.cv THEN (SELECT coalesce(sum(lab.labour), 0) FROM lab) END,
                    'steps', coalesce((
                      SELECT json_agg(json_build_object(
                               'stepId', s.id, 'position', s.position, 'name', s.name, 'photoPath', s.photo_path, 'active', s.active,
                               'minutes', (SELECT coalesce(sum(tm.minutes), 0) FROM tm WHERE tm.step_id = s.id),
                               'labourCentimes', CASE WHEN r.cv THEN (SELECT coalesce(sum(lab.labour), 0) FROM lab WHERE lab.step_id = s.id) END)
                             ORDER BY s.position)
                        FROM public.product_steps s
                       WHERE s.company_id = r.company_id AND s.product_id = r.product_id
                         -- W2-E (FAB-06): an inactive step only when this run has minutes on it
                         AND (s.active OR EXISTS (SELECT 1 FROM tm WHERE tm.step_id = s.id AND tm.minutes > 0))), '[]'::json),
                    'work', coalesce((
                      SELECT json_agg(json_build_object('stepId', tm.step_id, 'employeeId', tm.employee_id, 'minutes', tm.minutes,
                                                        'labourCentimes', CASE WHEN r.cv THEN coalesce(lab.labour, 0) END)
                                      ORDER BY ps.position NULLS LAST, tm.step_id, tm.employee_id)
                        FROM tm
                        LEFT JOIN lab ON lab.step_id = tm.step_id AND lab.employee_id = tm.employee_id
                        -- W2-E (FAB-08): in step order, not by step id
                        LEFT JOIN public.product_steps ps ON ps.company_id = r.company_id AND ps.id = tm.step_id
                       -- #268: per-employee lines never on an AI channel (the database refuses the labour there too)
                       WHERE NOT r.ai), '[]'::json),
                    'usages', coalesce((
                      SELECT json_agg(json_build_object(
                               'id', u.id, 'itemId', u.item_id, 'itemCode', i.code, 'itemName', i.name, 'unitCode', un.code,
                               'locationId', u.location_id, 'batchId', u.batch_id, 'direction', u.direction,
                               'proposedQtyBase', u.proposed_qty_base::text, 'qtyBase', u.qty_base::text, 'status', u.status,
                               'source', u.source, 'checkReason', u.check_reason, 'employeeId', u.employee_id, 'createdAt', u.created_at,
                               'decidedAt', u.decided_at, 'stockMovementId', u.stock_movement_id,
                               -- 1340 (#281): a produced component's usage value blank on an AI channel
                               'valueCentimes', CASE WHEN NOT EXISTS (SELECT 1 FROM hid WHERE hid.item_id = u.item_id)
                                 THEN (SELECT v.value_centimes FROM public.stock_movement_values v WHERE v.id = u.stock_movement_id) END)
                             ORDER BY u.created_at, u.id)
                        FROM public.material_usages u
                        JOIN public.items i ON i.company_id = u.company_id AND i.id = u.item_id
                        JOIN public.units un ON un.company_id = i.company_id AND un.id = i.base_unit_id
                       WHERE u.company_id = r.company_id AND u.run_id = r.id), '[]'::json))
                    FROM r) AS run
            FROM g`,
    params: (i) => [i.runId],
    guard: { anyOf: RUNS_READ_PERMS },
    map: (rows) => col(rows, 'run') as never,
  }),

  registerOp(productsGet, {
    sql: `SELECT (SELECT json_build_object(
                    'id', p.id, 'name', p.name, 'photoPath', p.photo_path, 'active', p.active,
                    'stockItem', (SELECT json_build_object('id', i.id, 'code', i.code, 'name', i.name, 'tracksBatches', i.tracks_batches)
                                    FROM public.items i WHERE i.company_id = p.company_id AND i.id = p.stock_item_id),
                    'runs', (SELECT json_build_object('open', count(*) FILTER (WHERE r.status = 'open'),
                                                      'closed', count(*) FILTER (WHERE r.status = 'closed'),
                                                      'cancelled', count(*) FILTER (WHERE r.status = 'cancelled'))
                               FROM public.production_runs r WHERE r.company_id = p.company_id AND r.product_id = p.id),
                    'steps', coalesce((
                      SELECT json_agg(json_build_object('id', s.id, 'position', s.position, 'name', s.name, 'photoPath', s.photo_path,
                                                        'active', s.active) ORDER BY s.position)
                        FROM public.product_steps s WHERE s.company_id = p.company_id AND s.product_id = p.id), '[]'::json))
                    FROM public.products p
                   WHERE p.company_id = app.current_company_id() AND p.id = $1) AS product`,
    params: (i) => [i.productId],
    guard: 'member_no_shop',
    map: (rows) => col(rows, 'product') as never,
  }),
];
