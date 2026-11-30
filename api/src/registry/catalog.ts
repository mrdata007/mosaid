// Catalogue: reads open to every member (RLS: own company), writes through app.save_* (catalog.edit).
import {
  itemsList,
  itemsSave,
  locationsList,
  locationsSave,
  productsList,
  productsSave,
  productsSaveSteps,
  productsSaveWithSteps,
  unitsList,
  unitsSave,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { bool, idOf, int, jsonOf, snakeKeys, str, strArray, strOrNull } from '../rows.js';

export const CATALOG_ENTRIES = [
  registerOp(unitsList, {
    sql: `SELECT u.id::text AS id, u.code, u.icon FROM public.units u WHERE u.company_id = app.current_company_id() ORDER BY u.code`,
    params: () => [],
    guard: 'member',
    map: (rows) => rows.map((r) => ({ id: str(r.id), code: str(r.code), icon: strOrNull(r.icon) })),
  }),
  registerOp(unitsSave, {
    sql: `SELECT app.save_unit($1::jsonb)::text AS id`,
    params: (i) => [jsonOf(i)],
    guard: { permission: 'catalog.edit' },
    map: idOf,
  }),
  registerOp(itemsList, {
    sql: `WITH usable AS MATERIALIZED (
            SELECT l.item_id, sum(l.qty_base) AS qty
              FROM public.stock_levels l
             WHERE l.company_id = app.current_company_id()
               AND (SELECT app.has_any_permission_or_worker(ARRAY['stock.view_movements', 'stock.post', 'stock.correct', 'catalog.edit', 'sales.view', 'sales.own', 'purchases.view', 'production.manage', 'production.confirm', 'sites.manage', 'site_requests.draft']))
               AND l.location_id IN (SELECT loc.id FROM public.locations loc
                                      WHERE loc.company_id = app.current_company_id() AND loc.kind <> 'damaged')
             GROUP BY l.item_id
          ), mode AS MATERIALIZED (SELECT app.company_prices_include_vat() AS incl)
          SELECT i.id::text AS id, i.code, i.name, i.photo_path, i.base_unit_id::text AS base_unit_id,
                 i.category, i.item_type, c.cost_centimes,
                 i.min_qty_base::text AS min_qty_base, i.tracks_batches, i.active, i.invoice_policy,
                 CASE WHEN (SELECT app.has_any_permission_or_worker(ARRAY['stock.view_movements', 'stock.post', 'stock.correct', 'catalog.edit', 'sales.view', 'sales.own', 'purchases.view', 'production.manage', 'production.confirm', 'sites.manage', 'site_requests.draft']))
                        -- BTP-006: the usable stock, the scrap place (Rebut) left out
                        THEN coalesce(usable.qty, 0)::text END AS qty_base,
                 -- 0061: sale price in the company's current mode, sale_prices.view (never the shop account's)
                 CASE WHEN (SELECT app.has_permission('sale_prices.view'))
                        THEN CASE WHEN sp.price_includes_vat = mode.incl OR mode.incl IS NULL THEN sp.price_centimes
                                  ELSE app.item_sale_price_now(sp.price_centimes, sp.vat_rate_bp, sp.price_includes_vat) END END AS sale_price,
                 CASE WHEN (SELECT app.has_permission('sale_prices.view'))
                      THEN coalesce(sp.vat_rate_bp, v.rate_bp) END AS sale_rate
            FROM public.items i CROSS JOIN mode
            LEFT JOIN usable ON usable.item_id = i.id
            LEFT JOIN public.item_sale_prices sp ON sp.company_id = i.company_id AND sp.item_id = i.id
            LEFT JOIN public.item_catalog_costs c ON c.company_id = i.company_id AND c.item_id = i.id
            LEFT JOIN public.item_default_sale_vat v ON v.company_id = i.company_id AND v.item_id = i.id
           WHERE i.company_id = app.current_company_id()
           ORDER BY i.code`,
    params: () => [],
    guard: 'member',
    map: (rows) =>
      rows.map((r) => ({
        id: str(r.id),
        code: str(r.code),
        name: str(r.name),
        photoPath: str(r.photo_path),
        baseUnitId: str(r.base_unit_id),
        category: strOrNull(r.category),
        itemType: strOrNull(r.item_type) as 'stockable' | 'service' | 'consumable' | null,
        costCentimes: r.cost_centimes == null ? null : Number(r.cost_centimes),
        minQtyBase: strOrNull(r.min_qty_base),
        tracksBatches: bool(r.tracks_batches),
        active: bool(r.active),
        qtyBase: strOrNull(r.qty_base),
        salePriceCentimes: r.sale_price === null || r.sale_price === undefined ? null : Number(r.sale_price),
        saleVatRateBp: r.sale_rate === null || r.sale_rate === undefined ? null : Number(r.sale_rate),
        invoicePolicy: str(r.invoice_policy) as 'order' | 'delivery',
      })),
  }),
  registerOp(itemsSave, {
    sql: `SELECT app.save_item($1::jsonb)::text AS id`,
    // 0088: the nested packagings / barcodes objects get snake_case keys too.
    params: (i) =>
      [
        JSON.stringify({
          ...snakeKeys({ ...i, packagings: undefined, barcodes: undefined }),
          ...(i.packagings ? { packagings: i.packagings.map((x) => snakeKeys(x)) } : {}),
          ...(i.barcodes ? { barcodes: i.barcodes.map((x) => snakeKeys(x)) } : {}),
        }),
      ],
    guard: { permission: 'catalog.edit' },
    map: idOf,
  }),
  registerOp(locationsList, {
    sql: `SELECT l.id::text AS id, l.kind::text AS kind, l.name, l.photo_path, l.is_default, l.active
            FROM public.locations l
           WHERE l.company_id = app.current_company_id()
           ORDER BY l.is_default DESC, l.name, l.id`,
    params: () => [],
    guard: 'member',
    map: (rows) =>
      rows.map((r) => ({
        id: str(r.id),
        kind: str(r.kind) as 'warehouse' | 'vehicle' | 'damaged' | 'site',
        name: str(r.name),
        photoPath: strOrNull(r.photo_path),
        isDefault: bool(r.is_default),
        active: bool(r.active),
      })),
  }),
  registerOp(locationsSave, {
    sql: `SELECT app.save_location($1::jsonb)::text AS id`,
    params: (i) => [jsonOf(i)],
    guard: { permission: 'catalog.edit' },
    map: idOf,
  }),
  registerOp(productsList, {
    sql: `SELECT p.id::text AS id, p.name, p.photo_path, p.active, p.stock_item_id::text AS stock_item_id,
                 coalesce((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'position', s.position, 'name', s.name,
                                                               'photo_path', s.photo_path, 'active', s.active) ORDER BY s.position)
                             FROM public.product_steps s
                            WHERE s.company_id = p.company_id AND s.product_id = p.id), '[]'::jsonb) AS steps
            FROM public.products p
           WHERE p.company_id = app.current_company_id()
           ORDER BY p.name, p.id`,
    params: () => [],
    guard: 'member',
    map: (rows) =>
      rows.map((r) => ({
        id: str(r.id),
        name: str(r.name),
        photoPath: str(r.photo_path),
        active: bool(r.active),
        stockItemId: strOrNull(r.stock_item_id),
        steps: (r.steps as Record<string, unknown>[]).map((s) => ({
          id: str(s.id),
          position: int(s.position),
          name: str(s.name),
          photoPath: str(s.photo_path),
          active: bool(s.active),
        })),
      })),
  }),
  registerOp(productsSave, {
    sql: `SELECT app.save_product($1::jsonb)::text AS id`,
    params: (i) => [jsonOf(i)],
    guard: { permission: 'catalog.edit' },
    map: idOf,
  }),
  registerOp(productsSaveSteps, {
    sql: `SELECT app.save_product_steps($1::uuid, $2::jsonb)::text[] AS ids`,
    params: (i) => [i.productId, JSON.stringify(i.steps.map((s) => ({ id: s.id ?? null, name: s.name, photo_path: s.photoPath })))],
    guard: { permission: 'catalog.edit' },
    map: (rows) => ({ stepIds: strArray(rows[0]?.ids) }),
  }),
  // 0102: product + steps in one transaction, replay-safe (steps null = not touched).
  registerOp(productsSaveWithSteps, {
    sql: `SELECT * FROM app.save_product_with_steps_once($1::uuid, $2::jsonb, $3::jsonb)`,
    params: (i) => [
      i.clientEventId,
      jsonOf(i.product),
      i.steps === null ? null : JSON.stringify(i.steps.map((s) => ({ id: s.id ?? null, name: s.name, photo_path: s.photoPath }))),
    ],
    guard: { permission: 'catalog.edit' },
    map: (rows) => ({ productId: str(rows[0]?.product_id), stepIds: strArray(rows[0]?.step_ids) }),
  }),
];
