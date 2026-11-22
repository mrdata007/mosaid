// Inventaire writes through the API (0054 wrappers over app.transfer_stock / revalue_item /
// reverse_stock_movement): levels move once per clientEventId, other content -> invalid_event,
// step-up, insufficient_stock, batches in FEFO order, scrap into the damaged location, another
// company's ids refused, roles without the code -> 403.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { mapDbError } from '../src/errors.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let glue = '';
let early = '';
let late = '';

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) } : null;
};
const tok = (c: InvoicingCo, role: Role, fresh = true) => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};
type Res = { status: number; body: { data?: Record<string, unknown>; code?: string } };
async function op(name: string, token: string, payload: object = {}): Promise<Res> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Res['body'] };
}
const sql = <T>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T & Record<string, unknown>>(text, params));
const level = async (item: string, loc: string, batch: string | null = null) =>
  (
    await sql<{ q: string }>(
      'SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1 AND location_id = $2 AND batch_id IS NOT DISTINCT FROM $3::uuid',
      [item, loc, batch],
    )
  )[0]!.q;
const moves = async () => (await sql<{ n: number }>('SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1', [L.co.companyId]))[0]!.n;
const code = (r: Res) => [r.status, r.body.code];

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier L');
  B = await seedInvoicing(t, 'Atelier B');
  await t.asUser(L.as('owner'), (q) =>
    q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 10, 100000, 'test', NULL)`, [L.cat.wood, L.cat.warehouse]),
  );
  glue = (
    await sql<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches) VALUES ($1, 'GLUE', 'Colle', 'test/g.jpg', $2, true) RETURNING id::text AS id`,
      [L.co.companyId, L.cat.piece],
    )
  )[0]!.id;
  const batch = `INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, $3, $4::date) RETURNING id::text AS id`;
  late = (await sql<{ id: string }>(batch, [L.co.companyId, glue, 'LOT-B', '2031-01-01']))[0]!.id;
  early = (await sql<{ id: string }>(batch, [L.co.companyId, glue, 'LOT-A', '2030-01-01']))[0]!.id;
  await t.asUser(L.as('owner'), async (q) => {
    await q(`SELECT app.post_stock_movement($1, $2, $3, 'opening', 5, 5000, 'test', NULL)`, [glue, L.cat.warehouse, late]);
    await q(`SELECT app.post_stock_movement($1, $2, $3, 'opening', 4, 4000, 'test', NULL)`, [glue, L.cat.warehouse, early]);
  });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('stock.transfer / stock.scrap', () => {
  it('moves once per clientEventId; other content -> invalid_event; stale PIN -> 401; too much -> insufficient_stock; same place -> invalid_movement', async () => {
    const who = tok(L, 'production');
    const body = { clientEventId: randomUUID(), itemId: L.cat.wood, fromLocationId: L.cat.warehouse, toLocationId: L.cat.vehicle, qtyBase: 3 };
    expect(code(await op('stock.transfer', tok(L, 'production', false), body))).toEqual([401, 'pin_required']);
    const a = await op('stock.transfer', who, body);
    expect(a.status).toBe(200);
    const n = await moves();
    expect(await op('stock.transfer', who, body)).toEqual(a);
    expect(await moves()).toBe(n);
    expect([await level(L.cat.wood, L.cat.warehouse), await level(L.cat.wood, L.cat.vehicle)]).toEqual(['7.000', '3.000']);
    expect(code(await op('stock.transfer', who, { ...body, qtyBase: 2 }))).toEqual([400, 'invalid_event']);
    expect((await op('stock.transfer', who, { ...body, qtyBase: 3.0 })).body).toEqual(a.body); // same content at 3 decimals
    expect(code(await op('stock.transfer', who, { ...body, clientEventId: randomUUID(), qtyBase: 100 }))[1]).toBe('insufficient_stock');
    expect(code(await op('stock.transfer', who, { ...body, clientEventId: randomUUID(), toLocationId: L.cat.warehouse }))[1]).toBe('invalid_movement');
    expect(await moves()).toBe(n);
  });

  it('batches: FEFO suggestion then one transfer per batch; no batch on a tracked item -> batch_required (0102); more than the batch holds -> insufficient_stock', async () => {
    const who = tok(L, 'owner');
    const s = (await op('batches.suggest', who, { itemId: glue, locationId: L.cat.warehouse, qtyBase: 6 })).body.data as unknown as { batchId: string; qtyBase: string }[];
    expect(s.map((x) => [x.batchId, x.qtyBase])).toEqual([
      [early, '4.000'],
      [late, '2.000'],
    ]);
    for (const x of s) {
      const r = await op('stock.transfer', who, { clientEventId: randomUUID(), itemId: glue, fromLocationId: L.cat.warehouse, toLocationId: L.cat.vehicle, batchId: x.batchId, qtyBase: Number(x.qtyBase) });
      expect(r.status).toBe(200);
    }
    expect([await level(glue, L.cat.warehouse, early), await level(glue, L.cat.warehouse, late), await level(glue, L.cat.vehicle, early), await level(glue, L.cat.vehicle, late)]).toEqual([
      '0.000', '3.000', '4.000', '2.000',
    ]);
    const base = { itemId: glue, fromLocationId: L.cat.warehouse, toLocationId: L.cat.vehicle };
    expect(code(await op('stock.transfer', who, { ...base, clientEventId: randomUUID(), qtyBase: 1 }))[1]).toBe('batch_required');
    expect(code(await op('stock.transfer', who, { ...base, clientEventId: randomUUID(), batchId: late, qtyBase: 4 }))[1]).toBe('insufficient_stock');
    expect(code(await op('stock.transfer', who, { ...base, clientEventId: randomUUID(), itemId: L.cat.wood, batchId: late, qtyBase: 1 }))[1]).toBe('invalid_movement');
  });

  it('stock.scrap: reason required, on both rows and in transfers.list; replay once; other reason -> invalid_event; typed to_damaged', async () => {
    const who = tok(L, 'ventes'); // ventes holds stock.post
    const body = { clientEventId: randomUUID(), itemId: L.cat.wood, fromLocationId: L.cat.warehouse, qtyBase: 1, reason: 'planche fendue' };
    const { reason: _r, ...noReason } = body;
    expect(code(await op('stock.scrap', who, { ...noReason, clientEventId: randomUUID() }))).toEqual([400, 'invalid_input']);
    expect(code(await op('stock.scrap', who, { ...body, clientEventId: randomUUID(), reason: '  ' }))).toEqual([400, 'invalid_input']);
    const r = await op('stock.scrap', who, body);
    expect(r.status).toBe(200);
    expect(await op('stock.scrap', who, body)).toEqual(r);
    expect(await level(L.cat.wood, L.cat.damaged)).toBe('1.000');
    const legs = await sql<{ t: string; l: string; why: string }>(
      'SELECT movement_type::text AS t, location_id::text AS l, reason AS why FROM stock_movements WHERE transfer_id = $1 ORDER BY qty_base',
      [r.body.data!.transferId],
    );
    expect(legs).toEqual([
      { t: 'to_damaged', l: L.cat.warehouse, why: 'planche fendue' },
      { t: 'to_damaged', l: L.cat.damaged, why: 'planche fendue' },
    ]);
    expect(code(await op('stock.scrap', who, { ...body, reason: 'autre raison' }))).toEqual([400, 'invalid_event']);
    const list = (await op('transfers.list', who, { filters: ['to_damaged'] })).body.data as unknown as { rows: { id: string; reason: string | null }[] };
    expect(list.rows.map((x) => [x.id, x.reason])).toEqual([[r.body.data!.transferId, 'planche fendue']]);
    // A mistaken scrap is undone with a plain transfer back (stock.post): no reason, allowed.
    const back = await op('stock.transfer', who, { clientEventId: randomUUID(), itemId: L.cat.wood, fromLocationId: L.cat.damaged, toLocationId: L.cat.warehouse, qtyBase: 1 });
    expect(back.status).toBe(200);
    expect(await level(L.cat.wood, L.cat.damaged)).toBe('0.000');
    // Re-scrap so the later counts stay as they were.
    expect((await op('stock.scrap', who, { ...body, clientEventId: randomUUID() })).status).toBe(200);
  });

  it('a quantity too big for the ledger -> 400 invalid_input (contract bound), never a 500', async () => {
    const r = await op('stock.transfer', tok(L, 'owner'), { clientEventId: randomUUID(), itemId: L.cat.wood, fromLocationId: L.cat.warehouse, toLocationId: L.cat.vehicle, qtyBase: 1e20 });
    expect(code(r)).toEqual([400, 'invalid_input']);
    const p = await op('stock.post', tok(L, 'owner'), { itemId: L.cat.wood, locationId: L.cat.warehouse, type: 'adjustment', qtyBase: -1e20 });
    expect(code(p)).toEqual([400, 'invalid_input']);
  });
});

describe('stock.revalue / stock.reverse (stock.correct)', () => {
  it('revalue: total value set once; replay; other content -> invalid_event; no change -> invalid_movement; admin (no stock.correct) -> 403', async () => {
    const who = tok(L, 'owner');
    const seen = Number((await sql<{ v: string }>('SELECT total_value_centimes::text AS v FROM item_costs WHERE item_id = $1', [L.cat.wood]))[0]!.v);
    const body = { clientEventId: randomUUID(), itemId: L.cat.wood, expectedTotalValueCentimes: seen, newTotalValueCentimes: 50000, reason: 'inventaire' };
    const r = await op('stock.revalue', who, body);
    expect(r.status).toBe(200);
    expect(await op('stock.revalue', who, body)).toEqual(r);
    expect(await sql('SELECT total_value_centimes::text AS v FROM item_costs WHERE item_id = $1', [L.cat.wood])).toEqual([{ v: '50000' }]);
    expect(code(await op('stock.revalue', who, { ...body, newTotalValueCentimes: 40000 }))).toEqual([400, 'invalid_event']);
    expect(code(await op('stock.revalue', who, { ...body, clientEventId: randomUUID(), expectedTotalValueCentimes: 50000 }))[1]).toBe('invalid_movement');
    expect(code(await op('stock.revalue', tok(L, 'admin'), { ...body, clientEventId: randomUUID() }))).toEqual([403, 'forbidden_role']);
    expect(code(await op('stock.revalue', tok(L, 'owner', false), { ...body, clientEventId: randomUUID() }))).toEqual([401, 'pin_required']);
  });

  it('revalue refuses with value_changed when a receipt was posted after the user read the value; nothing written', async () => {
    const who = tok(L, 'owner');
    const read = async () => Number((await sql<{ v: string }>('SELECT total_value_centimes::text AS v FROM item_costs WHERE item_id = $1', [L.cat.wood]))[0]!.v);
    const seen = await read();
    await t.asUser(L.as('owner'), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 2, 3000, 'test', NULL)`, [L.cat.wood, L.cat.warehouse]));
    const now = await read();
    expect(now).not.toBe(seen);
    const n = await moves();
    const body = { clientEventId: randomUUID(), itemId: L.cat.wood, expectedTotalValueCentimes: seen, newTotalValueCentimes: 1000, reason: 'inventaire' };
    expect(code(await op('stock.revalue', who, body))).toEqual([409, 'value_changed']);
    expect([await read(), await moves()]).toEqual([now, n]);
    // Read again, ask again: done.
    expect((await op('stock.revalue', who, { ...body, clientEventId: randomUUID(), expectedTotalValueCentimes: now })).status).toBe(200);
    expect(await read()).toBe(1000);
  });

  it('reverse: a manual movement mirrored once; a transfer leg is refused; replay returns the reversal', async () => {
    const who = tok(L, 'owner');
    const adj = (await op('stock.post', who, { itemId: L.cat.screw, locationId: L.cat.warehouse, type: 'opening', qtyBase: 5, totalValueCentimes: 500 })).body.data!.id as string;
    const body = { clientEventId: randomUUID(), movementId: adj, reason: 'saisie en double' };
    const r = await op('stock.reverse', who, body);
    expect(r.status).toBe(200);
    expect(await op('stock.reverse', who, body)).toEqual(r);
    expect(await level(L.cat.screw, L.cat.warehouse)).toBe('0.000');
    expect(code(await op('stock.reverse', who, { ...body, clientEventId: randomUUID() }))).toEqual([409, 'already_reversed']);
    const leg = (await sql<{ id: string }>(`SELECT id::text FROM stock_movements WHERE company_id = $1 AND transfer_id IS NOT NULL LIMIT 1`, [L.co.companyId]))[0]!.id;
    const refused = await op('stock.reverse', who, { clientEventId: randomUUID(), movementId: leg, reason: 'x' });
    expect(refused.body.code).toBe('invalid_movement'); // transfers are never reversed (0020)
  });

  it('another company: B cannot move, revalue or reverse L stock; roles without stock.post -> 403', async () => {
    const n = await moves();
    const bt = await op('stock.transfer', tok(B, 'owner'), { clientEventId: randomUUID(), itemId: L.cat.wood, fromLocationId: L.cat.warehouse, toLocationId: L.cat.vehicle, qtyBase: 1 });
    expect(bt.body.code).toBe('invalid_movement'); // L item / locations are not B's (0011)
    expect(code(await op('stock.revalue', tok(B, 'owner'), { clientEventId: randomUUID(), itemId: L.cat.wood, expectedTotalValueCentimes: 0, newTotalValueCentimes: 1, reason: 'x' }))).toEqual([404, 'not_found']);
    const mv = (await sql<{ id: string }>('SELECT id::text FROM stock_movements WHERE company_id = $1 LIMIT 1', [L.co.companyId]))[0]!.id;
    expect(code(await op('stock.reverse', tok(B, 'owner'), { clientEventId: randomUUID(), movementId: mv, reason: 'x' }))).toEqual([404, 'not_found']);
    expect(await moves()).toBe(n);
    for (const role of ['magasin', 'worker', 'finance'] as const) {
      expect([role, code(await op('stock.scrap', tok(L, role), { clientEventId: randomUUID(), itemId: L.cat.wood, fromLocationId: L.cat.warehouse, qtyBase: 1, reason: 'x' }))]).toEqual([
        role,
        [403, 'forbidden_role'],
      ]);
    }
  });
});

describe('error map', () => {
  it('SQLSTATE 22003 (number out of range for its column) -> 400 invalid_input', () => {
    expect(mapDbError({ code: '22003', message: 'numeric field overflow' })).toEqual({ status: 400, code: 'invalid_input' });
  });
});

describe('0236: inactive locations refused on stock.post / transfer / scrap / count', () => {
  it('refuses movements and counts on archived locations with 400 invalid_movement while allowing stock.reverse', async () => {
    const who = tok(L, 'owner');
    const archived = (
      await sql<{ id: string }>(
        `INSERT INTO locations (company_id, kind, name, active) VALUES ($1, 'warehouse', 'Dépôt archivé API', true) RETURNING id::text AS id`,
        [L.co.companyId],
      )
    )[0]!.id;
    const hist = await op('stock.post', who, {
      itemId: L.cat.screw,
      locationId: archived,
      type: 'opening',
      qtyBase: 3,
      totalValueCentimes: 300,
    });
    expect(hist.status).toBe(200);
    const histId = hist.body.data!.id as string;

    await sql('UPDATE locations SET active = false WHERE id = $1', [archived]);
    const n = await moves();

    expect(
      code(
        await op('stock.post', who, {
          itemId: L.cat.screw,
          locationId: archived,
          type: 'receipt',
          qtyBase: 2,
          totalValueCentimes: 200,
        }),
      ),
    ).toEqual([400, 'invalid_movement']);
    expect(
      code(
        await op('stock.transfer', who, {
          clientEventId: randomUUID(),
          itemId: L.cat.wood,
          fromLocationId: L.cat.warehouse,
          toLocationId: archived,
          qtyBase: 1,
        }),
      ),
    ).toEqual([400, 'invalid_movement']);
    expect(
      code(
        await op('stock.transfer', who, {
          clientEventId: randomUUID(),
          itemId: L.cat.screw,
          fromLocationId: archived,
          toLocationId: L.cat.warehouse,
          qtyBase: 1,
        }),
      ),
    ).toEqual([400, 'invalid_movement']);
    expect(
      code(
        await op('stock.scrap', who, {
          clientEventId: randomUUID(),
          itemId: L.cat.screw,
          fromLocationId: archived,
          qtyBase: 1,
          reason: 'cassé',
        }),
      ),
    ).toEqual([400, 'invalid_movement']);
    expect(
      code(
        await op('stock.count', who, {
          clientEventId: randomUUID(),
          itemId: L.cat.screw,
          locationId: archived,
          batchId: null,
          countedQtyBase: 5,
        }),
      ),
    ).toEqual([400, 'invalid_movement']);
    expect(
      code(
        await op('stock.count', who, {
          clientEventId: randomUUID(),
          itemId: L.cat.screw,
          locationId: archived,
          batchId: null,
          countedQtyBase: 3,
        }),
      ),
    ).toEqual([400, 'invalid_movement']);
    expect(await moves()).toBe(n);

    // Reversing a historical movement on an archived location still works.
    const rev = await op('stock.reverse', who, {
      clientEventId: randomUUID(),
      movementId: histId,
      reason: 'correction historique',
    });
    expect(rev.status).toBe(200);
    expect(await level(L.cat.screw, archived)).toBe('0.000');
  });
});
