// 0104 through the API (gaps M-CW-00 items 2-3):
//   - site_stock.cancel_direct_receipt: one step (uses reversed + receipt cancelled), PIN step-up,
//     replay (same body -> same id, other body -> invalid_event), stock_moved_after, company wall,
//     no permission (admin / chief -> 403), plan gate read-only / blocked -> 403 and nothing changes
//   - stock.on_hand / stock.moves locationId: that location only (exact id); another company's /
//     an unseen site's store -> 404; stock.moves without stock.view_movements -> 403
//   - chantiers.list stays closed to the site phone (least privilege; it uses attendance.my_sites)
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let C: InvoicingCo;
let Z: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let site = '';
let store = '';
let other = '';
let otherStore = '';
let phone = '';

const contexts = new Map<string, { s: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  return { ...c.s, pinVerifiedAt: c.s.isShop ? null : new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) };
};
const tokFor = (c: InvoicingCo, userId: string, opts: { fresh?: boolean; shop?: boolean } = {}) => {
  const k = `${c.co.companyId}.${userId}.${opts.fresh ?? true}.${opts.shop ?? false}`;
  contexts.set(k, { s: { userId, companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: opts.shop ?? false }, fresh: opts.fresh ?? true });
  return k;
};
const tok = (c: InvoicingCo, role: Role, fresh = true) => tokFor(c, c.co.userIds[role], { fresh });
async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const err = (status: number, code: string) => ({ status, body: { code } });
type Page<R> = { rows: R[]; total: number };
const materials = async (project: string) =>
  Number((await t.asUser(C.as('owner'), (q) => q<{ v: string }>('SELECT (app.project_actuals($1)).materials_centimes::text AS v', [project])))[0]!.v);
const status = async (receipt: string) => (await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM receipts WHERE id = $1', [receipt])))[0]!.s;

/** A posted receipt of `qty` WOOD at `total` into `location`, through the receipt ops. */
async function receive(qty: number, total: number, location: string): Promise<string> {
  const k = tok(C, 'owner');
  const rid = (await data<{ id: string }>('receipts.draft', k, { clientEventId: randomUUID(), supplierId: C.p.supplier, lines: [{ itemId: C.cat.wood, qty }] })).id;
  await data('receipts.update', k, {
    clientEventId: randomUUID(),
    receiptId: rid,
    header: { locationId: location },
    lines: [{ itemId: C.cat.wood, unitId: C.cat.piece, qty, lineTotalCentimes: total, vatCentimes: 0 }],
  });
  await data('receipts.post', k, { clientEventId: randomUUID(), receiptId: rid });
  return rid;
}

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'BTP Ouarzazate');
  Z = await seedInvoicing(t, 'BTP Errachidia');
  await t.asUser(C.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 100, 100000, 'test', NULL)`, [C.cat.wood, C.cat.warehouse]));
  const phoneRole = (await t.asUser(C.as('owner'), (q) => q<{ id: string }>(`SELECT app.create_role('Tél chantier')::text AS id`)))[0]!.id;
  await t.asUser(C.as('owner'), (q) => q(`SELECT app.set_role_permissions($1, '{site_requests.draft}')`, [phoneRole]));
  await t.asAdmin(async (q) => {
    await q('UPDATE company_roles SET draft_only = true WHERE id = $1', [phoneRole]);
    phone = (await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Tél O', true) RETURNING id::text AS id`))[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [C.co.companyId, phone, phoneRole]);
  });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  const o = tok(C, 'owner');
  site = (await data<{ id: string }>('chantiers.create', o, { clientEventId: randomUUID(), name: 'Kasbah Taourirt', lots: [] })).id;
  other = (await data<{ id: string }>('chantiers.create', o, { clientEventId: randomUUID(), name: 'Riad Skoura', siteMode: 'suivi', lots: [] })).id;
  store = (await data<{ siteLocationId: string }>('chantiers.get', o, { projectId: site })).siteLocationId;
  otherStore = (await data<{ siteLocationId: string }>('chantiers.get', o, { projectId: other })).siteLocationId;
  await data('chantiers.set_members', o, {
    projectId: site,
    members: [
      { userId: C.co.userIds.chef_chantier, role: 'chef' },
      { userId: phone, role: 'lecture' },
    ],
  });
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('site_stock.cancel_direct_receipt', () => {
  it('one step: project materials back, receipt cancelled; replay; other body -> invalid_event; stale PIN -> 401', async () => {
    const before = await materials(site);
    const rid = await receive(10, 150000, store);
    expect(await materials(site)).toBe(before + 150000);
    const body = { clientEventId: randomUUID(), receiptId: rid, reason: 'Livré au mauvais chantier' };
    expect(await call('site_stock.cancel_direct_receipt', tok(C, 'owner', false), body)).toEqual(err(401, 'pin_required'));
    expect(await data('site_stock.cancel_direct_receipt', tok(C, 'owner'), body)).toEqual({ id: rid });
    expect(await data('site_stock.cancel_direct_receipt', tok(C, 'owner'), body)).toEqual({ id: rid });
    expect(await call('site_stock.cancel_direct_receipt', tok(C, 'owner'), { ...body, reason: 'autre' })).toEqual(err(400, 'invalid_event'));
    expect(await call('site_stock.cancel_direct_receipt', tok(C, 'owner'), { ...body, clientEventId: randomUUID() })).toEqual(err(409, 'already_decided'));
    expect(await status(rid)).toBe('cancelled');
    expect(await materials(site)).toBe(before);
  });

  it('store moved after (a count) -> 409 stock_moved_after; other company -> 404; admin / chief -> 403; nothing changed', async () => {
    const rid = await receive(5, 50000, store);
    const body = () => ({ clientEventId: randomUUID(), receiptId: rid, reason: 'erreur' });
    expect(await call('site_stock.cancel_direct_receipt', tok(Z, 'owner'), body())).toEqual(err(404, 'not_found'));
    expect(await call('site_stock.cancel_direct_receipt', tok(C, 'admin'), body())).toEqual(err(403, 'forbidden_role'));
    expect(await call('site_stock.cancel_direct_receipt', tok(C, 'chef_chantier'), body())).toEqual(err(403, 'forbidden_role'));
    expect(await status(rid)).toBe('posted');
    await data('site_stock.count', tok(C, 'owner'), { clientEventId: randomUUID(), projectId: site, itemId: C.cat.wood, countedQtyBase: 1 });
    expect(await call('site_stock.cancel_direct_receipt', tok(C, 'owner'), body())).toEqual(err(409, 'stock_moved_after'));
    expect(await status(rid)).toBe('posted');
  });

  it('1618: a count made without internet is refused when the stock moved meanwhile, and a repeat answers the first result', async () => {
    const s = (await data<{ id: string }>('chantiers.create', tok(C, 'owner'), { clientEventId: randomUUID(), name: 'Hors ligne Tinghir', siteMode: 'suivi', lots: [] })).id;
    const l = (await data<{ siteLocationId: string }>('chantiers.get', tok(C, 'owner'), { projectId: s })).siteLocationId;
    await receive(5, 50000, l);
    const count = (countedQtyBase: number, seenQtyBase: number | undefined, clientEventId: string = randomUUID()) =>
      call('site_stock.count', tok(C, 'owner'), { clientEventId, projectId: s, itemId: C.cat.wood, countedQtyBase, ...(seenQtyBase === undefined ? {} : { seenQtyBase }) });
    expect(await count(4, 9)).toEqual(err(409, 'stale'));
    const event = randomUUID();
    const first = await count(4, 5, event);
    expect(first.status).toBe(200);
    expect(await count(4, 5, event)).toEqual(first);
    expect((await count(3, undefined)).status).toBe(200);
  });

  it('plan gate: read-only (-5 days) and blocked (-31 days) refuse, nothing changes', async () => {
    const s = (await data<{ id: string }>('chantiers.create', tok(C, 'owner'), { clientEventId: randomUUID(), name: 'Gate Zagora', lots: [] })).id;
    const l = (await data<{ siteLocationId: string }>('chantiers.get', tok(C, 'owner'), { projectId: s })).siteLocationId;
    const rid = await receive(2, 20000, l);
    const before = await materials(s);
    try {
      for (const [days, code] of [[-5, 'account_read_only'], [-31, 'account_blocked']] as const) {
        await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1`, [C.co.companyId, days]));
        expect([days, await call('site_stock.cancel_direct_receipt', tok(C, 'owner'), { clientEventId: randomUUID(), receiptId: rid, reason: 'x' })]).toEqual([
          days,
          err(403, code),
        ]);
      }
    } finally {
      await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'active', trial_ends_on = NULL WHERE id = $1`, [C.co.companyId]));
    }
    expect([await status(rid), await materials(s)]).toEqual(['posted', before]);
    expect(await data('site_stock.cancel_direct_receipt', tok(C, 'owner'), { clientEventId: randomUUID(), receiptId: rid, reason: 'après' })).toEqual({ id: rid });
  });
});

describe('locationId on stock.on_hand / stock.moves', () => {
  it('exact id: only that location; no name matching', async () => {
    await data('site_requests.to_transfer', tok(C, 'owner'), {
      clientEventId: randomUUID(),
      requestId: (await data<{ id: string }>('site_requests.draft', tok(C, 'owner'), { clientEventId: randomUUID(), projectId: other, lines: [{ itemId: C.cat.wood, qty: 3, unitId: C.cat.piece }] })).id,
      fromLocationId: C.cat.warehouse,
      lines: [{ itemId: C.cat.wood, qtyBase: 3 }],
    });
    const k = tok(C, 'owner');
    const onHand = await data<Page<{ locationId: string; qtyBase: string }>>('stock.on_hand', k, { locationId: otherStore });
    expect(onHand.rows.map((r) => [r.locationId, r.qtyBase])).toEqual([[otherStore, '3.000']]);
    const moves = await data<Page<{ locationId: string; type: string }>>('stock.moves', k, { locationId: otherStore });
    expect(moves.total).toBe(1);
    expect(moves.rows.map((r) => [r.locationId, r.type])).toEqual([[otherStore, 'transfer_in']]);
    const all = await data<Page<{ locationId: string }>>('stock.moves', k, {});
    expect(new Set(all.rows.map((r) => r.locationId)).size).toBeGreaterThan(1);
    const depot = await data<Page<{ locationId: string }>>('stock.on_hand', k, { locationId: C.cat.warehouse });
    expect(depot.rows.every((r) => r.locationId === C.cat.warehouse)).toBe(true);
  });

  it('receiptId: set on the receipt rows and their site_direct uses of a receipt, null otherwise, no leak across companies', async () => {
    const k = tok(C, 'owner');
    const direct = await receive(4, 40000, store);
    const depot = await receive(2, 20000, C.cat.warehouse);
    type Row = { type: string; sourceType: string; receiptId: string | null };
    const inSite = (await data<Page<Row>>('stock.moves', k, { locationId: store })).rows.filter((r) => r.type === 'receipt' || r.sourceType === 'site_direct');
    expect(inSite.length).toBeGreaterThanOrEqual(2);
    const mine = (await data<Page<Row & { id: string }>>('stock.moves', k, { locationId: store })).rows.filter((r) => r.receiptId === direct);
    expect(mine.map((r) => r.sourceType).sort()).toEqual(['receipt_line', 'site_direct']);
    const wh = (await data<Page<Row>>('stock.moves', k, { locationId: C.cat.warehouse })).rows.filter((r) => r.receiptId === depot);
    expect(wh.map((r) => r.sourceType)).toEqual(['receipt_line']);
    const receiptQuery = { picking: { kind: 'receipt', id: depot } };
    expect(await data('stock.moves', tok(C, 'achats'), receiptQuery)).toMatchObject({
      total: 1, rows: [{ receiptId: depot, valueCentimes: null }],
    });
    expect(await data('stock.moves', k, receiptQuery)).toMatchObject({ rows: [{ valueCentimes: expect.any(Number) }] });
    const all = (await data<Page<Row>>('stock.moves', k, {})).rows;
    expect(all.filter((r) => r.receiptId === null).every((r) => !['site_direct'].includes(r.sourceType))).toBe(true);
    expect(all.filter((r) => r.type === 'transfer_in' || r.type === 'transfer_out').every((r) => r.receiptId === null)).toBe(true);
    // the site chief reads the store (stock.view_movements) but holds no purchases.view: no receipt id at all
    const chiefRows = (await data<Page<Row>>('stock.moves', tok(C, 'chef_chantier'), { locationId: store })).rows;
    expect(chiefRows.some((r) => r.sourceType === 'site_direct')).toBe(true);
    expect(chiefRows.every((r) => r.receiptId === null)).toBe(true);
    const other = (await data<Page<Row>>('stock.moves', tok(Z, 'owner'), {})).rows;
    expect(other.some((r) => r.receiptId === direct || r.receiptId === depot)).toBe(false);
    const picking = { kind: 'receipt', id: direct };
    const page = await data<Page<Row>>('stock.moves', k, { picking, limit: 1 });
    expect(page.total).toBe(2);
    expect(page.rows.map(r => r.receiptId)).toEqual([direct]);
    expect((await data<Page<Row>>('stock.moves', k, { picking, filters: ['incoming'] })).rows.map(r => r.sourceType)).toEqual(['receipt_line']);
    for (const caller of [tok(Z, 'owner'), tok(C, 'chef_chantier')]) {
      expect(await data('stock.moves', caller, { picking })).toMatchObject({ total: 0, rows: [] });
    }
  });

  it('forbidden: other company -> 404, an unseen site store -> 404 (chief of another site), no stock.view_movements -> 403', async () => {
    expect(await call('stock.on_hand', tok(Z, 'owner'), { locationId: store })).toEqual(err(404, 'not_found'));
    expect(await call('stock.moves', tok(Z, 'owner'), { locationId: store })).toEqual(err(404, 'not_found'));
    const chief = tok(C, 'chef_chantier');
    expect(await call('stock.moves', chief, { locationId: otherStore })).toEqual(err(404, 'not_found'));
    expect((await call('stock.moves', chief, { locationId: store })).status).toBe(200);
    expect(await call('stock.moves', tok(C, 'rh'), { locationId: store })).toEqual(err(403, 'forbidden_role'));
    expect(await call('stock.moves', tok(C, 'rh'), { locationId: randomUUID() })).toEqual(err(403, 'forbidden_role'));
    expect(await call('stock.on_hand', tok(C, 'owner'), { locationId: 'not-a-uuid' })).toEqual(expect.objectContaining({ status: 400 }));
  });
});

describe('chantiers.list on the site phone', () => {
  it('stays closed to the shop session (403); the phone lists its site with attendance.my_sites', async () => {
    const p = tokFor(C, phone, { shop: true });
    expect(await call('chantiers.list', p)).toEqual(err(403, 'forbidden_role'));
    expect(await call('chantiers.list', tok(C, 'ventes'))).toEqual(err(403, 'forbidden_role'));
  });
});
