// L3 Stock: the stock invariants every count / return test ends with (docs/specs/2026-11-25/L3-stock.md 1-3),
// plus small helpers. Read as the admin (no RLS), exact numeric comparison in SQL (never floats).
import { expect } from 'vitest';
import type { TestDb } from '../src/testing.js';
import type { InvoicingCo } from './fixtures/invoicing.js';

/**
 * 1. every (item, location, batch) level = the sum of its movements;
 * 2. per item: item_costs quantity = sum of levels = sum of movements, item_costs value = sum of movement values;
 * 3. no level, no item quantity and no item value below zero; an item with quantity 0 has value 0.
 */
export async function expectStockInvariants(t: TestDb, companyId: string): Promise<void> {
  const bad = await t.asAdmin((q) =>
    q<{ kind: string; key: string }>(
      `WITH mv AS (
         SELECT item_id, location_id, batch_id, sum(qty_base) AS q FROM stock_movements WHERE company_id = $1
          GROUP BY item_id, location_id, batch_id
       ),
       lv AS (SELECT item_id, location_id, batch_id, qty_base AS q FROM stock_levels WHERE company_id = $1)
       SELECT 'level' AS kind, coalesce(lv.item_id, mv.item_id)::text || '/' || coalesce(lv.location_id, mv.location_id)::text AS key
         FROM lv FULL JOIN mv ON mv.item_id = lv.item_id AND mv.location_id = lv.location_id AND mv.batch_id IS NOT DISTINCT FROM lv.batch_id
        WHERE coalesce(lv.q, 0) <> coalesce(mv.q, 0)
       UNION ALL
       SELECT 'item', ic.item_id::text
         FROM item_costs ic
        WHERE ic.company_id = $1
          AND (ic.total_qty_base <> coalesce((SELECT sum(l.qty_base) FROM stock_levels l WHERE l.item_id = ic.item_id), 0)
               OR ic.total_qty_base <> coalesce((SELECT sum(m.qty_base) FROM stock_movements m WHERE m.item_id = ic.item_id), 0)
               OR ic.total_value_centimes <> coalesce((SELECT sum(m.value_centimes) FROM stock_movements m WHERE m.item_id = ic.item_id), 0)
               OR (ic.total_qty_base = 0 AND ic.total_value_centimes <> 0))
       UNION ALL
       SELECT 'negative', item_id::text FROM stock_levels WHERE company_id = $1 AND qty_base < 0
       UNION ALL
       SELECT 'negative', item_id::text FROM item_costs WHERE company_id = $1 AND (total_qty_base < 0 OR total_value_centimes < 0)`,
      [companyId],
    ),
  );
  expect(bad).toEqual([]);
}

/** The level of one (item, location, batch), as text with 3 decimals ('0.000' when no row). */
export async function levelOf(t: TestDb, item: string, location: string, batch: string | null = null): Promise<string> {
  const rows = await t.asAdmin((q) =>
    q<{ q: string }>(
      `SELECT coalesce(sum(qty_base), 0)::numeric(14,3)::text AS q FROM stock_levels
        WHERE item_id = $1 AND location_id = $2 AND batch_id IS NOT DISTINCT FROM $3::uuid`,
      [item, location, batch],
    ),
  );
  return rows[0]!.q;
}

/** A lot-tracked item of the company (base unit piece). */
export async function makeLotItem(t: TestDb, c: InvoicingCo, code: string): Promise<string> {
  const rows = await t.asAdmin((q) =>
    q<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches) VALUES ($1, $2, $2, 'test/lot.jpg', $3, true)
       RETURNING id::text AS id`,
      [c.co.companyId, code, c.cat.piece],
    ),
  );
  return rows[0]!.id;
}
