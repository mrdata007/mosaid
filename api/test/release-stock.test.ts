// Release-bar API flow tests: STOCK
// Covers workflow catalogue gaps for:
//   - Lot/expiry tracking & FEFO delivery deduction excluding expired lots
//   - Concurrent zone stock counts through HTTP API (PostgreSQL)
//   - Opening stock & HT vs TTC valuation & usable vs damaged separation
//   - Open bug marked it.fails with strict assertion: #98
// Synthetic Moroccan test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, onPg, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let HT: InvoicingCo;
let TTC: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  return { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) };
};
const tok = (c: InvoicingCo, role: Role, fresh = true): string => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};
const tokUser = (c: InvoicingCo, userId: string): string => {
  const k = `${c.co.companyId}.u.${userId}`;
  contexts.set(k, { ctx: { userId, companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh: true });
  return k;
};

async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const level = async (itemId: string, locId: string, batchId: string | null = null) =>
  (
    await t.asAdmin((q) =>
      q<{ q: string }>(
        'SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1 AND location_id = $2 AND batch_id IS NOT DISTINCT FROM $3::uuid',
        [itemId, locId, batchId],
      ),
    )
  )[0]!.q;

beforeAll(async () => {
  t = await createTestDb();
  HT = await seedInvoicing(t, 'Grossiste Stock HT (test wholesaler)', { live: true });
  TTC = await seedInvoicing(t, 'Atelier Stock TTC (test workshop)', { live: true });
  await t.asAdmin((q) => q(`UPDATE companies SET cost_basis = 'ttc' WHERE id = $1`, [TTC.co.companyId]));
  pool = poolFor(t, 6);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('release-stock: lots/FEFO, concurrent zone counts, and HT/TTC valuation', () => {
  it('FEFO delivery deduction skips expired lot, depletes earliest valid lot first, and takes remainder from next lot', async () => {
    const owner = tok(HT, 'owner');
    const ventes = tok(HT, 'ventes');

    const { id: glue } = await data<{ id: string }>('items.save', owner, {
      name: 'Colle industrielle FEFO',
      baseUnitId: HT.cat.piece,
      tracksBatches: true,
      salePriceCentimes: 5000,
      saleVatRateBp: 2000,
    });
    const mkBatch = async (num: string, exp: string) =>
      (
        await t.asAdmin((q) =>
          q<{ id: string }>(`INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, $3, $4::date) RETURNING id::text AS id`, [
            HT.co.companyId,
            glue,
            num,
            exp,
          ]),
        )
      )[0]!.id;

    const expiredLot = await mkBatch('LOT-EXP', '2020-01-15');
    const earlyLot = await mkBatch('LOT-EARLY', '2030-03-01');
    const lateLot = await mkBatch('LOT-LATE', '2031-06-01');

    // Stock opening: 5 expired, 4 early, 6 late
    await data('stock.post', owner, { clientEventId: randomUUID(), itemId: glue, locationId: HT.cat.warehouse, batchId: expiredLot, type: 'opening', qtyBase: 5, totalValueCentimes: 5000 });
    await data('stock.post', owner, { clientEventId: randomUUID(), itemId: glue, locationId: HT.cat.warehouse, batchId: earlyLot, type: 'opening', qtyBase: 4, totalValueCentimes: 4000 });
    await data('stock.post', owner, { clientEventId: randomUUID(), itemId: glue, locationId: HT.cat.warehouse, batchId: lateLot, type: 'opening', qtyBase: 6, totalValueCentimes: 6000 });

    // Deliver 7 units via HTTP delivery note -> must take 4 from earlyLot + 3 from lateLot, leaving expiredLot at 5!
    const { id: dnId } = await data<{ id: string }>('deliveries.create', ventes, {
      clientEventId: randomUUID(),
      customerId: HT.p.customer,
      locationId: HT.cat.warehouse,
      lines: [{ itemId: glue, qty: 7 }],
    });
    await data('deliveries.post', ventes, { deliveryNoteId: dnId });

    expect(await level(glue, HT.cat.warehouse, expiredLot)).toBe('5.000');
    expect(await level(glue, HT.cat.warehouse, earlyLot)).toBe('0.000');
    expect(await level(glue, HT.cat.warehouse, lateLot)).toBe('3.000');

    // Asking for 5 more (only 3 non-expired left, even though 5 expired sit on shelf) -> insufficient_stock
    const { id: dnTooMuch } = await data<{ id: string }>('deliveries.create', ventes, {
      clientEventId: randomUUID(),
      customerId: HT.p.customer,
      locationId: HT.cat.warehouse,
      lines: [{ itemId: glue, qty: 5 }],
    });
    expect(await op('deliveries.post', ventes, { deliveryNoteId: dnTooMuch })).toMatchObject({ status: 409, body: { code: 'insufficient_stock' } });
  });

  it('opening stock valuation HT vs TTC and usable vs damaged separation', async () => {
    const htOwner = tok(HT, 'owner');
    const ttcOwner = tok(TTC, 'owner');

    const mkAndBuy = async (c: InvoicingCo, ownerToken: string, itemName: string) => {
      const { id: itemId } = await data<{ id: string }>('items.save', ownerToken, {
        name: itemName,
        baseUnitId: c.cat.piece,
        minQtyBase: 10,
      });
      const { id: poId } = await data<{ id: string }>('purchase_orders.create', ownerToken, {
        clientEventId: randomUUID(),
        supplierId: c.p.supplier,
        lines: [{ itemId, unitId: c.cat.piece, qty: 10, lineTotalCentimes: 120000, vatCentimes: 20000 }],
      });
      await data('purchase_orders.send', ownerToken, { clientEventId: randomUUID(), purchaseOrderId: poId });
      const poLineId = (await data<{ poLineId: string }[]>('purchase_orders.remaining', ownerToken, { purchaseOrderId: poId }))[0]!.poLineId;
      const { id: rcId } = await data<{ id: string }>('receipts.draft', ownerToken, {
        clientEventId: randomUUID(),
        supplierId: c.p.supplier,
        purchaseOrderId: poId,
        lines: [{ itemId, unitId: c.cat.piece, qty: 10, poLineId }],
      });
      await data('receipts.post', ownerToken, { clientEventId: randomUUID(), receiptId: rcId });
      return itemId;
    };

    const htItem = await mkAndBuy(HT, htOwner, 'Acier HT');
    const ttcItem = await mkAndBuy(TTC, ttcOwner, 'Acier TTC');

    // HT company values stock excluding recoverable VAT: 100 000 total / 10 000 unit
    const htLoc = await data<{ valueCentimes: number; unitCostCentimes: number; qtyBase: string }[]>('stock.by_location', htOwner, { itemIds: [htItem] });
    expect(htLoc[0]).toMatchObject({ qtyBase: '10.000', valueCentimes: 100000, unitCostCentimes: 10000 });

    // TTC company values stock including VAT: 120 000 total / 12 000 unit
    const ttcLoc = await data<{ valueCentimes: number; unitCostCentimes: number; qtyBase: string }[]>('stock.by_location', ttcOwner, { itemIds: [ttcItem] });
    expect(ttcLoc[0]).toMatchObject({ qtyBase: '10.000', valueCentimes: 120000, unitCostCentimes: 12000 });

    // Scrap 3 units of htItem into damaged store -> total qty = 10, usable qty = 7 (< min 10 -> belowMin & reorder = 3)
    await data('stock.scrap', htOwner, {
      clientEventId: randomUUID(),
      itemId: htItem,
      fromLocationId: HT.cat.warehouse,
      qtyBase: 3,
      reason: 'oxydation',
    });
    const itemPage = await data<{ rows: { id: string; qtyBase: string; usableQtyBase: string; belowMin: boolean }[] }>('stock.items', htOwner, {
      search: { field: 'name', text: 'Acier HT' },
    });
    expect(itemPage.rows[0]).toMatchObject({ id: htItem, qtyBase: '10.000', usableQtyBase: '7.000', belowMin: true });
    const reorder = await data<{ itemId: string; qtyBase: string; suggestedQtyBase: string }[]>('stock.reorder', tok(HT, 'magasin'));
    expect(reorder.find((r) => r.itemId === htItem)).toMatchObject({ qtyBase: '7.000', suggestedQtyBase: '3.000' });
  });

  it.skipIf(!onPg)('zone counts: disjoint sheets can coexist, overlapping sheets are refused, and concurrent posts update both depots', async () => {
    const owner = tok(HT, 'owner');
    const mkZoneItem = async (code: string, name: string, category: string) => {
      const { id } = await data<{ id: string }>('items.save', owner, { code, name, baseUnitId: HT.cat.piece });
      await t.asAdmin((q) =>
        q(
          `INSERT INTO import_refs (company_id, source, entity, external_ref, target_id, data, imported_by) VALUES ($1, 'odoo', 'product', $2, $3, $4::jsonb, $5)`,
          [HT.co.companyId, `odoo:${code}`, id, JSON.stringify({ cost_centimes: 2500, category }), HT.co.userIds.owner],
        ),
      );
      return id;
    };

    const itemA = await mkZoneItem('ZA-01', 'Zone A Article', 'ZoneAlpha');
    const itemB = await mkZoneItem('ZB-01', 'Zone B Article', 'ZoneBeta');
    const secondDepot = (
      await t.asAdmin((q) =>
        q<{ id: string }>(
          `INSERT INTO locations (company_id, name, kind) VALUES ($1, 'Dépôt Annexe Nord', 'warehouse') RETURNING id::text AS id`,
          [HT.co.companyId],
        ),
      )
    )[0]!.id;

    // Disjoint zones can stay open at the same depot.
    const cA = await data<{ countId: string }>('stock_counts.start', owner, {
      clientEventId: randomUUID(),
      locationId: HT.cat.warehouse,
      area: { category: 'ZoneAlpha' },
    });
    const disjoint = await data<{ countId: string }>('stock_counts.start', owner, {
      clientEventId: randomUUID(),
      locationId: HT.cat.warehouse,
      area: { category: 'ZoneBeta' },
    });
    expect(disjoint.countId).not.toBe(cA.countId);
    const overlap = await op('stock_counts.start', owner, {
      clientEventId: randomUUID(),
      locationId: HT.cat.warehouse,
      area: { category: 'ZoneAlpha' },
    });
    expect(overlap).toMatchObject({ status: 409, body: { code: 'stock_count_overlap' } });

    // The same zone can also be counted concurrently at a separate depot.
    const cB = await data<{ countId: string }>('stock_counts.start', owner, {
      clientEventId: randomUUID(),
      locationId: secondDepot,
      area: { category: 'ZoneBeta' },
    });

    const [linesA, linesB, disjointLines] = await Promise.all([
      data<{ rows: { id: string; itemId: string }[] }>('stock_counts.lines', owner, { countId: cA.countId }),
      data<{ rows: { id: string; itemId: string }[] }>('stock_counts.lines', owner, { countId: cB.countId }),
      data<{ rows: { id: string; itemId: string }[] }>('stock_counts.lines', owner, { countId: disjoint.countId }),
    ]);
    expect(linesA.rows.map((r) => r.itemId)).toEqual([itemA]);
    expect(linesB.rows.map((r) => r.itemId)).toEqual([itemB]);
    expect(disjointLines.rows.map((r) => r.itemId)).toEqual([itemB]);
    await Promise.all([
      data('stock_counts.save_lines', owner, { countId: cA.countId, lines: [{ lineId: linesA.rows[0]!.id, countedQtyBase: 12, reason: 'count' }] }),
      data('stock_counts.save_lines', owner, { countId: cB.countId, lines: [{ lineId: linesB.rows[0]!.id, countedQtyBase: 8, reason: 'count' }] }),
      data('stock_counts.save_lines', owner, { countId: disjoint.countId, lines: [{ lineId: disjointLines.rows[0]!.id, countedQtyBase: 5, reason: 'count' }] }),
    ]);

    const [postA, postB, postDisjoint] = await Promise.all([
      data<{ posted: { countId: string; movements: number } }>('stock_counts.post', owner, { clientEventId: randomUUID(), countId: cA.countId }),
      data<{ posted: { countId: string; movements: number } }>('stock_counts.post', owner, { clientEventId: randomUUID(), countId: cB.countId }),
      data<{ posted: { countId: string; movements: number } }>('stock_counts.post', owner, { clientEventId: randomUUID(), countId: disjoint.countId }),
    ]);
    expect(postA.posted.movements).toBe(1);
    expect(postB.posted.movements).toBe(1);
    expect(postDisjoint.posted.movements).toBe(1);
    expect(await level(itemA, HT.cat.warehouse)).toBe('12.000');
    expect(await level(itemB, secondDepot)).toBe('8.000');
    expect(await level(itemB, HT.cat.warehouse)).toBe('5.000');
    const byStore = await data<{ itemId: string; locationId: string; qtyBase: string }[]>('stock.by_location', owner, {
      itemIds: [itemA, itemB],
    });
    expect(byStore).toEqual(expect.arrayContaining([
      expect.objectContaining({ itemId: itemA, locationId: HT.cat.warehouse, qtyBase: '12.000' }),
      expect.objectContaining({ itemId: itemB, locationId: secondDepot, qtyBase: '8.000' }),
      expect.objectContaining({ itemId: itemB, locationId: HT.cat.warehouse, qtyBase: '5.000' }),
    ]));
  });
});

describe('release-stock: open release-bar bugs (strict assertions)', () => {
  // GitHub #98 [S3]: app.scrap_stock_once (0755) omits can_see_stock_location before _fefo_pick, leaking hidden site store stock levels
  describe('issue #98', () => {
    let rejectionAbove: { status: number; code: string | undefined };
    let rejectionBelow: { status: number; code: string | undefined };
    let untrackedAbove: { status: number; code: string | undefined };
    let untrackedBelow: { status: number; code: string | undefined };
    let visibleScrapStatus: number;

    beforeAll(async () => {
      const owner = tok(HT, 'owner');
      const { id: hiddenSite } = await data<{ id: string }>('chantiers.create', owner, {
        clientEventId: randomUUID(),
        name: 'Chantier Secret Stock',
        siteMode: 'suivi',
        lots: [],
      });
      const siteStore = (await data<{ siteLocationId: string }>('chantiers.get', owner, { projectId: hiddenSite })).siteLocationId;

      const { id: visibleSite } = await data<{ id: string }>('chantiers.create', owner, {
        clientEventId: randomUUID(),
        name: 'Chantier Visible Stock',
        siteMode: 'suivi',
        lots: [],
      });
      const visibleStore = (await data<{ siteLocationId: string }>('chantiers.get', owner, { projectId: visibleSite })).siteLocationId;

      // Lot-tracked item with 5 units in the hidden site store and 5 in the visible site store
      const { id: tracked } = await data<{ id: string }>('items.save', owner, {
        name: 'Résine Lot Secret',
        baseUnitId: HT.cat.piece,
        tracksBatches: true,
      });
      const batchId = (
        await t.asAdmin((q) =>
          q<{ id: string }>(`INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, 'LOT-SEC', '2031-01-01') RETURNING id::text AS id`, [
            HT.co.companyId,
            tracked,
          ]),
        )
      )[0]!.id;
      await data('stock.post', owner, { clientEventId: randomUUID(), itemId: tracked, locationId: siteStore, batchId, type: 'opening', qtyBase: 5, totalValueCentimes: 5000 });
      await data('stock.post', owner, { clientEventId: randomUUID(), itemId: tracked, locationId: visibleStore, batchId, type: 'opening', qtyBase: 5, totalValueCentimes: 5000 });

      // Untracked item with 5 units in the hidden site store
      const { id: untracked } = await data<{ id: string }>('items.save', owner, {
        name: 'Ciment Secret Sans Lot',
        baseUnitId: HT.cat.piece,
        tracksBatches: false,
      });
      await data('stock.post', owner, { clientEventId: randomUUID(), itemId: untracked, locationId: siteStore, type: 'opening', qtyBase: 5, totalValueCentimes: 5000 });

      // Site-scoped user holding stock.post + sites.view (NO sites.view_all, member of visibleSite ONLY)
      const roleId = (await t.asUser(HT.as('owner'), (q) => q<{ id: string }>(`SELECT app.create_role('Stock site-scoped')::text AS id`)))[0]!.id;
      await t.asUser(HT.as('owner'), (q) => q(`SELECT app.set_role_permissions($1, ARRAY['stock.post', 'sites.view'])`, [roleId]));
      const scopedUserId = (
        await t.asUser(HT.as('owner'), (q) =>
          q<{ id: string }>(`SELECT app.create_member('Magasinier Chantier A', '+212600088101', $1, $2)::text AS id`, [roleId, `file:${randomUUID()}`]),
        )
      )[0]!.id;
      await data('chantiers.set_members', owner, { projectId: visibleSite, members: [{ userId: scopedUserId, role: 'chef' }] });

      const scopedTok = tokUser(HT, scopedUserId);
      const rAbove = await op('stock.scrap', scopedTok, {
        clientEventId: randomUUID(),
        itemId: tracked,
        fromLocationId: siteStore,
        batchId: null,
        qtyBase: 10,
        reason: 'probe',
      });
      const rBelow = await op('stock.scrap', scopedTok, {
        clientEventId: randomUUID(),
        itemId: tracked,
        fromLocationId: siteStore,
        batchId: null,
        qtyBase: 3,
        reason: 'probe',
      });
      const uAbove = await op('stock.scrap', scopedTok, {
        clientEventId: randomUUID(),
        itemId: untracked,
        fromLocationId: siteStore,
        batchId: null,
        qtyBase: 10,
        reason: 'probe',
      });
      const uBelow = await op('stock.scrap', scopedTok, {
        clientEventId: randomUUID(),
        itemId: untracked,
        fromLocationId: siteStore,
        batchId: null,
        qtyBase: 3,
        reason: 'probe',
      });
      const visibleRes = await op('stock.scrap', scopedTok, {
        clientEventId: randomUUID(),
        itemId: tracked,
        fromLocationId: visibleStore,
        batchId: null,
        qtyBase: 2,
        reason: 'casse chantier',
      });

      rejectionAbove = { status: rAbove.status, code: rAbove.body.code };
      rejectionBelow = { status: rBelow.status, code: rBelow.body.code };
      untrackedAbove = { status: uAbove.status, code: uAbove.body.code };
      untrackedBelow = { status: uBelow.status, code: uBelow.body.code };
      visibleScrapStatus = visibleRes.status;
    });

    it('#98: stock.scrap on a hidden building-site store rejects immediately with invalid_movement/not_found instead of insufficient_stock oracle', () => {
      // Every hidden-site probe (lot-tracked or untracked, qty > stock or qty <= stock) must return the exact same invalid_movement
      expect(rejectionAbove).toEqual({ status: 400, code: 'invalid_movement' });
      expect(rejectionBelow).toEqual({ status: 400, code: 'invalid_movement' });
      expect(untrackedAbove).toEqual({ status: 400, code: 'invalid_movement' });
      expect(untrackedBelow).toEqual({ status: 400, code: 'invalid_movement' });
      // Legitimate FEFO scrap on the user's own assigned site store still succeeds
      expect(visibleScrapStatus).toBe(200);
    });
  });
});
