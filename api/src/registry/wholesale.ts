// Wholesale G1 (0088: packagings, barcodes) and G2 (0089: price lists, customer prices, discount limits,
// the price of a line). Reads: G1 every member (RLS: own company); G2 sale_prices.view checked first
// (app.require_permission), pricelists.manage for the limits. Writes: one app.* call each.
import {
  barcodesList,
  customerPricesDelete,
  customerPricesList,
  customerPricesSave,
  customersSetPriceList,
  discountLimitsList,
  discountLimitsSet,
  itemsFindByCode,
  itemsNames,
  itemsPackaging,
  itemsPick,
  packagingsList,
  priceListRulesDelete,
  priceListRulesSave,
  priceListsArchive,
  priceListsGet,
  priceListsList,
  priceListsPreview,
  priceListsSave,
  pricesForLine,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, int, jsonOf, ok, str } from '../rows.js';

const col = (rows: Record<string, unknown>[], name: string): unknown => rows[0]?.[name] ?? null;
const listOf = (rows: Record<string, unknown>[]): unknown[] => (Array.isArray(rows[0]?.list) ? (rows[0]!.list as unknown[]) : []);
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export const WHOLESALE_ENTRIES = [
  // ---- G1 -----------------------------------------------------------------------------------------
  registerOp(itemsPackaging, {
    sql: `SELECT (SELECT json_build_object(
                    'itemId', i.id, 'baseUnitId', i.base_unit_id, 'baseUnitCode', u.code, 'weightGrams', i.weight_grams,
                    'packagings', coalesce((
                      SELECT json_agg(json_build_object('unitId', c.unit_id, 'unitCode', cu.code, 'factorToBase', c.factor_to_base::text,
                                                        'label', c.label, 'forSale', c.for_sale, 'forPurchase', c.for_purchase)
                                      ORDER BY c.factor_to_base, cu.code)
                        FROM public.item_unit_conversions c
                        JOIN public.units cu ON cu.company_id = c.company_id AND cu.id = c.unit_id
                       WHERE c.company_id = i.company_id AND c.item_id = i.id), '[]'::json),
                    'barcodes', coalesce((
                      SELECT json_agg(json_build_object('code', b.code, 'unitId', b.unit_id) ORDER BY b.code)
                        FROM public.item_barcodes b WHERE b.company_id = i.company_id AND b.item_id = i.id), '[]'::json))
                    FROM public.items i
                    JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
                   WHERE i.company_id = app.current_company_id() AND i.id = $1) AS v`,
    params: (i) => [i.itemId],
    guard: 'member',
    map: (rows) => col(rows, 'v') as never,
  }),
  // GA-04 / GA-05 (W3-C, 0721): the product picker of the document lines. A few ACTIVE items (limit $2), every
  // word of $1 in the code or name with accents and case ignored, or one of its barcodes, each with its
  // packaging (the items.packaging answer, so a picked line asks nothing more).
  registerOp(itemsPick, {
    sql: `WITH hit AS (
            SELECT i.id, i.code, i.name, i.base_unit_id, i.weight_grams, i.company_id,
                   row_number() OVER (ORDER BY
                     EXISTS (SELECT 1 FROM public.item_barcodes b0
                              WHERE b0.company_id = i.company_id AND b0.item_id = i.id AND lower(b0.code) = lower($1::text)) DESC,
                     (lower(i.code) = lower($1::text)) DESC,
                     (strpos(app.search_fold(i.code), app.search_fold($1::text)) = 1) DESC,
                     (strpos(app.search_fold(i.name), app.search_fold($1::text)) = 1) DESC,
                     lower(i.name), i.id) AS rn
              FROM public.items i
             WHERE i.company_id = app.current_company_id() AND i.active
               AND (app.search_match(i.code || ' ' || i.name, $1::text)
                    OR EXISTS (SELECT 1 FROM public.item_barcodes b1
                                WHERE b1.company_id = i.company_id AND b1.item_id = i.id AND lower(b1.code) = lower($1::text)))
          ),
          top AS MATERIALIZED (SELECT h.* FROM hit h WHERE h.rn <= $2::int)
          SELECT (SELECT coalesce(json_agg(json_build_object(
                    'id', t.id, 'code', t.code, 'name', t.name, 'baseUnitId', t.base_unit_id,
                    'packaging', json_build_object(
                      'itemId', t.id, 'baseUnitId', t.base_unit_id, 'baseUnitCode', u.code, 'weightGrams', t.weight_grams,
                      'packagings', coalesce((
                        SELECT json_agg(json_build_object('unitId', c.unit_id, 'unitCode', cu.code, 'factorToBase', c.factor_to_base::text,
                                                          'label', c.label, 'forSale', c.for_sale, 'forPurchase', c.for_purchase)
                                        ORDER BY c.factor_to_base, cu.code)
                          FROM public.item_unit_conversions c
                          JOIN public.units cu ON cu.company_id = c.company_id AND cu.id = c.unit_id
                         WHERE c.company_id = t.company_id AND c.item_id = t.id), '[]'::json),
                      'barcodes', coalesce((
                        SELECT json_agg(json_build_object('code', b.code, 'unitId', b.unit_id) ORDER BY b.code)
                          FROM public.item_barcodes b WHERE b.company_id = t.company_id AND b.item_id = t.id), '[]'::json)))
                    ORDER BY t.rn), '[]'::json)
                    FROM top t JOIN public.units u ON u.company_id = t.company_id AND u.id = t.base_unit_id) AS list`,
    params: (i) => [i.text, i.limit],
    guard: 'member',
    map: (rows) => listOf(rows) as never,
  }),
  // GA-04: the names of a saved document's items, one call for all its lines (archived items too).
  registerOp(itemsNames, {
    sql: `SELECT (SELECT coalesce(json_agg(json_build_object('id', i.id, 'code', i.code, 'name', i.name) ORDER BY i.code, i.id), '[]'::json)
                    FROM public.items i
                   WHERE i.company_id = app.current_company_id() AND i.id = ANY ($1::uuid[])) AS list`,
    params: (i) => [i.ids],
    guard: 'member',
    map: (rows) => listOf(rows) as never,
  }),
  registerOp(packagingsList, {
    sql: `SELECT c.item_id::text AS item_id, i.code AS item_code, i.name AS item_name, c.unit_id::text AS unit_id, cu.code AS unit_code,
                 c.factor_to_base::text AS factor, c.label, c.for_sale, c.for_purchase,
                 coalesce((SELECT array_agg(b.code ORDER BY b.code) FROM public.item_barcodes b
                            WHERE b.company_id = c.company_id AND b.item_id = c.item_id AND b.unit_id = c.unit_id), '{}') AS barcodes
            FROM public.item_unit_conversions c
            JOIN public.items i ON i.company_id = c.company_id AND i.id = c.item_id
            JOIN public.units cu ON cu.company_id = c.company_id AND cu.id = c.unit_id
           WHERE c.company_id = app.current_company_id()
           ORDER BY i.name, i.id, c.factor_to_base, cu.code`,
    params: () => [],
    guard: 'member',
    map: (rows) =>
      rows.map((r) => ({
        itemId: str(r.item_id),
        itemCode: str(r.item_code),
        itemName: str(r.item_name),
        unitId: str(r.unit_id),
        unitCode: str(r.unit_code),
        factorToBase: str(r.factor),
        label: r.label === null || r.label === undefined ? null : str(r.label),
        forSale: r.for_sale === true,
        forPurchase: r.for_purchase === true,
        barcodes: Array.isArray(r.barcodes) ? r.barcodes.map(String) : [],
      })),
  }),
  registerOp(barcodesList, {
    sql: `SELECT b.code, b.item_id::text AS item_id, i.code AS item_code, i.name AS item_name, b.unit_id::text AS unit_id,
                 coalesce(bu.code, u.code) AS unit_code
            FROM public.item_barcodes b
            JOIN public.items i ON i.company_id = b.company_id AND i.id = b.item_id
            JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
            LEFT JOIN public.units bu ON bu.company_id = b.company_id AND bu.id = b.unit_id
           WHERE b.company_id = app.current_company_id()
           ORDER BY i.name, i.id, b.code`,
    params: () => [],
    guard: 'member',
    map: (rows) =>
      rows.map((r) => ({
        code: str(r.code),
        itemId: str(r.item_id),
        itemCode: str(r.item_code),
        itemName: str(r.item_name),
        unitId: r.unit_id === null || r.unit_id === undefined ? null : str(r.unit_id),
        unitCode: str(r.unit_code),
      })),
  }),
  registerOp(itemsFindByCode, {
    sql: `SELECT f.item_id::text AS item_id, i.code AS item_code, i.name AS item_name, i.photo_path, f.unit_id::text AS unit_id,
                 u.code AS unit_code, f.factor_to_base::numeric(18,6)::text AS factor
            FROM app.find_item_by_code($1) f
            JOIN public.items i ON i.company_id = app.current_company_id() AND i.id = f.item_id
            JOIN public.units u ON u.company_id = i.company_id AND u.id = f.unit_id`,
    params: (i) => [i.code],
    guard: 'member',
    map: (rows) => {
      const r = rows[0] ?? {};
      return {
        itemId: str(r.item_id),
        itemCode: str(r.item_code),
        itemName: str(r.item_name),
        photoPath: str(r.photo_path),
        unitId: str(r.unit_id),
        unitCode: str(r.unit_code),
        factorToBase: str(r.factor),
      };
    },
  }),

  // ---- G2 reads -----------------------------------------------------------------------------------
  registerOp(priceListsList, {
    sql: `WITH g AS (SELECT app.require_permission('sale_prices.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_agg(json_build_object(
                           'id', l.id, 'name', l.name, 'active', l.active, 'isDefault', l.is_default,
                           'pricesIncludeVat', l.prices_include_vat, 'validFrom', l.valid_from, 'validTo', l.valid_to,
                           'ruleCount', (SELECT count(*) FROM public.price_list_rules r
                                          WHERE r.company_id = l.company_id AND r.price_list_id = l.id AND r.deleted_at IS NULL))
                         ORDER BY l.is_default DESC, l.active DESC, lower(l.name), l.id)
                    FROM public.price_lists l WHERE l.company_id = app.current_company_id()) AS list
            FROM g`,
    params: () => [],
    guard: { permission: 'sale_prices.view' },
    map: (rows) => listOf(rows) as never,
  }),
  registerOp(priceListsGet, {
    sql: `WITH g AS (SELECT app.require_permission('sale_prices.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', l.id, 'name', l.name, 'active', l.active, 'isDefault', l.is_default,
                           'pricesIncludeVat', l.prices_include_vat, 'validFrom', l.valid_from, 'validTo', l.valid_to,
                           'ruleCount', (SELECT count(*) FROM public.price_list_rules r
                                          WHERE r.company_id = l.company_id AND r.price_list_id = l.id AND r.deleted_at IS NULL),
                           'rules', coalesce((
                             SELECT json_agg(json_build_object(
                                      'id', r.id, 'itemId', r.item_id, 'itemName', i.name, 'unitId', r.unit_id, 'unitCode', u.code,
                                      'minQty', r.min_qty::text, 'fixedPriceCentimes', r.fixed_price_centimes, 'discountBp', r.discount_bp,
                                      'validFrom', r.valid_from, 'validTo', r.valid_to, 'position', r.position)
                                    ORDER BY (r.item_id IS NOT NULL) DESC, i.name, r.item_id, (r.unit_id IS NOT NULL) DESC, r.min_qty DESC,
                                             r.position, r.id)
                               FROM public.price_list_rules r
                               LEFT JOIN public.items i ON i.company_id = r.company_id AND i.id = r.item_id
                               LEFT JOIN public.units u ON u.company_id = r.company_id AND u.id = r.unit_id
                              WHERE r.company_id = l.company_id AND r.price_list_id = l.id AND r.deleted_at IS NULL), '[]'::json))
                    FROM public.price_lists l WHERE l.company_id = app.current_company_id() AND l.id = $1) AS v
            FROM g`,
    params: (i) => [i.id],
    guard: { permission: 'sale_prices.view' },
    map: (rows) => col(rows, 'v') as never,
  }),
  registerOp(priceListsPreview, {
    sql: `SELECT p.rule_id::text AS rule_id, p.item_id::text AS item_id, p.unit_id::text AS unit_id, p.min_qty::text AS min_qty,
                 p.fixed_price_centimes, p.discount_bp, p.valid_from::text AS valid_from, p.valid_to::text AS valid_to,
                 p.item_price_centimes, p.price_centimes
            FROM app.price_list_preview($1) p`,
    params: (i) => [i.id],
    guard: { permission: 'sale_prices.view' },
    map: (rows) =>
      rows.map((r) => ({
        ruleId: str(r.rule_id),
        itemId: r.item_id === null || r.item_id === undefined ? null : str(r.item_id),
        unitId: r.unit_id === null || r.unit_id === undefined ? null : str(r.unit_id),
        minQty: str(r.min_qty),
        fixedPriceCentimes: numOrNull(r.fixed_price_centimes),
        discountBp: numOrNull(r.discount_bp),
        validFrom: r.valid_from === null || r.valid_from === undefined ? null : str(r.valid_from),
        validTo: r.valid_to === null || r.valid_to === undefined ? null : str(r.valid_to),
        itemPriceCentimes: numOrNull(r.item_price_centimes),
        priceCentimes: numOrNull(r.price_centimes),
      })),
  }),
  registerOp(customerPricesList, {
    sql: `WITH g AS (SELECT app.require_permission('sale_prices.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'customerId', c.id, 'priceListId', c.price_list_id,
                           'priceListName', (SELECT l.name FROM public.price_lists l WHERE l.company_id = c.company_id AND l.id = c.price_list_id),
                           'prices', coalesce((
                             SELECT json_agg(json_build_object(
                                      'id', x.id, 'itemId', x.item_id, 'itemName', i.name, 'unitId', x.unit_id,
                                      'unitCode', coalesce(xu.code, bu.code),
                                      -- in the company's current mode (null when it cannot be converted: no sale VAT rate)
                                      'priceCentimes', app.item_sale_price_now(x.price_centimes,
                                                         (SELECT sp.vat_rate_bp FROM public.item_sale_prices sp
                                                           WHERE sp.company_id = x.company_id AND sp.item_id = x.item_id),
                                                         x.price_includes_vat),
                                      'validTo', x.valid_to, 'updatedAt', x.updated_at)
                                    ORDER BY i.name, x.item_id, xu.code NULLS FIRST)
                               FROM public.customer_item_prices x
                               JOIN public.items i ON i.company_id = x.company_id AND i.id = x.item_id
                               JOIN public.units bu ON bu.company_id = i.company_id AND bu.id = i.base_unit_id
                               LEFT JOIN public.units xu ON xu.company_id = x.company_id AND xu.id = x.unit_id
                              WHERE x.company_id = c.company_id AND x.customer_id = c.id), '[]'::json))
                    FROM public.customers c WHERE c.company_id = app.current_company_id() AND c.id = $1) AS v
            FROM g`,
    params: (i) => [i.customerId],
    guard: { permission: 'sale_prices.view' },
    map: (rows) => col(rows, 'v') as never,
  }),
  // $1 customer (null = none), $2 date (null = today), $3 lines json [{itemId, unitId, qty}], $4 document VAT mode (null = current).
  registerOp(pricesForLine, {
    sql: `WITH g AS (SELECT app.require_permission('sale_prices.view') AS ok),
          l AS (
            SELECT e.ord, (e.v ->> 'itemId')::uuid AS item_id, (e.v ->> 'unitId')::uuid AS unit_id, (e.v ->> 'qty')::numeric AS qty
              FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS e (v, ord)
          ),
          a AS (
            SELECT l.ord, l.item_id, l.qty,
                   coalesce(l.unit_id, (SELECT i.base_unit_id FROM public.items i
                                         WHERE i.company_id = app.current_company_id() AND i.id = l.item_id)) AS unit_id,
                   app.sales_line_proposal($1::uuid, l.item_id, l.unit_id, l.qty, $2::date, $4::boolean) AS p
              FROM l, g
          )
          SELECT g.ok IS NULL AS checked, app.my_max_discount_bp() AS max_bp,
                 (SELECT json_agg(json_build_object(
                           'itemId', a.item_id, 'unitId', a.unit_id, 'qty', round(a.qty, 3)::numeric(14,3)::text,
                           'priceCentimes', (a.p).price_centimes, 'listPriceCentimes', (a.p).list_price_centimes,
                           'discountBp', (a.p).discount_bp, 'source', (a.p).source, 'priceRuleId', (a.p).rule_id,
                           'priceListId', (a.p).price_list_id, 'vatRateBp', (a.p).vat_rate_bp,
                           'vatModeSkipped', coalesce((a.p).vat_mode_skipped, false))
                         ORDER BY a.ord)
                    FROM a) AS lines
            FROM g`,
    params: (i) => [i.customerId, i.date, JSON.stringify(i.lines), i.pricesIncludeVat ?? null],
    guard: { permission: 'sale_prices.view' },
    map: (rows) => ({ maxDiscountBp: int(col(rows, 'max_bp') ?? 0), lines: (col(rows, 'lines') ?? []) as never }),
  }),
  registerOp(discountLimitsList, {
    sql: `SELECT o.kind, o.role_id::text AS role_id, o.user_id::text AS user_id, o.name, o.max_discount_bp, o.effective_bp
            FROM app.discount_limits_overview() o`,
    params: () => [],
    guard: { permission: 'pricelists.manage' },
    map: (rows) => ({
      roles: rows
        .filter((r) => r.kind === 'role')
        .map((r) => ({ roleId: str(r.role_id), roleName: str(r.name), maxDiscountBp: numOrNull(r.max_discount_bp) })),
      people: rows
        .filter((r) => r.kind === 'person')
        .map((r) => ({
          userId: str(r.user_id),
          name: str(r.name),
          roleId: str(r.role_id),
          maxDiscountBp: numOrNull(r.max_discount_bp),
          effectiveBp: int(r.effective_bp),
        })),
    }),
  }),

  // ---- G2 writes (pricelists.manage) --------------------------------------------------------------
  registerOp(priceListsSave, {
    sql: `SELECT app.save_price_list($1::jsonb)::text AS id`,
    params: (i) => [jsonOf(i)],
    guard: { permission: 'pricelists.manage' },
    map: idOf,
  }),
  registerOp(priceListsArchive, {
    sql: `SELECT app.archive_price_list($1) AS done`,
    params: (i) => [i.id],
    guard: { permission: 'pricelists.manage' },
    map: ok,
  }),
  registerOp(priceListRulesSave, {
    sql: `SELECT app.save_price_list_rule($1::jsonb)::text AS id`,
    params: (i) => [jsonOf(i)],
    guard: { permission: 'pricelists.manage' },
    map: idOf,
  }),
  registerOp(priceListRulesDelete, {
    sql: `SELECT app.delete_price_list_rule($1) AS done`,
    params: (i) => [i.id],
    guard: { permission: 'pricelists.manage' },
    map: ok,
  }),
  registerOp(customerPricesSave, {
    sql: `SELECT app.save_customer_price($1::jsonb)::text AS id`,
    params: (i) => [jsonOf(i)],
    guard: { permission: 'pricelists.manage' },
    map: idOf,
  }),
  registerOp(customerPricesDelete, {
    sql: `SELECT app.delete_customer_price($1) AS done`,
    params: (i) => [i.id],
    guard: { permission: 'pricelists.manage' },
    map: ok,
  }),
  registerOp(customersSetPriceList, {
    sql: `SELECT app.set_customer_price_list($1, $2) AS done`,
    params: (i) => [i.customerId, i.priceListId],
    guard: { permission: 'pricelists.manage' },
    map: ok,
  }),
  registerOp(discountLimitsSet, {
    sql: `SELECT app.set_discount_limit($1, $2, $3) AS done`,
    params: (i) => [i.roleId, i.userId, i.maxDiscountBp],
    guard: { permission: 'pricelists.manage' },
    map: ok,
  }),
];
