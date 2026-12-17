// Achats writes through the API (0025 functions, 0052 replay): draft order -> send (number) -> draft
// receipt from the order -> post (stock in, step-up) -> cancel (stock mirrored, step-up). Replays with
// the same clientEventId change nothing; other content -> invalid_event; state errors; another
// company -> 404; roles without the code -> 403.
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
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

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
const woodQty = async () =>
  (await sql<{ q: string }>('SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1', [L.cat.wood]))[0]!.q;
const count = async (table: string) =>
  (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE company_id = $1`, [L.co.companyId]))[0]!.n;

const LINES = () => [
  { itemId: L.cat.wood, unitId: L.cat.piece, qty: 10, lineTotalCentimes: 12000, vatCentimes: 2000 },
  { itemId: L.cat.screw, unitId: L.cat.piece, qty: 5, lineTotalCentimes: 600, vatCentimes: 100 },
];

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier L');
  B = await seedInvoicing(t, 'Atelier B');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('Achats writes', () => {
  let po = '';
  let receipt = '';

  it('purchase_orders.create: replay -> same id, one order; other content with the same event -> invalid_event', async () => {
    const ev = randomUUID();
    const body = { clientEventId: ev, supplierId: L.p.supplier, lines: LINES() };
    const a = await op('purchase_orders.create', tok(L, 'achats'), body);
    expect(a.status).toBe(200);
    po = a.body.data!.id as string;
    const before = await count('purchase_orders');
    expect(await op('purchase_orders.create', tok(L, 'achats'), body)).toEqual(a);
    expect(await count('purchase_orders')).toBe(before);
    expect(await op('purchase_orders.create', tok(L, 'achats'), { ...body, lines: LINES().slice(0, 1) })).toMatchObject({
      status: 400,
      body: { code: 'invalid_event' },
    });
  });

  it('update (draft only), send -> number, replay of send -> same number, second send event -> already_decided', async () => {
    const up = await op('purchase_orders.update', tok(L, 'achats'), { clientEventId: randomUUID(), purchaseOrderId: po, lines: LINES(), expectedDate: '2026-12-01' });
    expect(up.status).toBe(200);
    const ev = randomUUID();
    const s = await op('purchase_orders.send', tok(L, 'achats'), { clientEventId: ev, purchaseOrderId: po });
    expect(s.status).toBe(200);
    const n = (await sql<{ n: number }>('SELECT number AS n FROM purchase_orders WHERE id = $1', [po]))[0]!.n;
    expect(s.body.data).toEqual({ number: n });
    expect(await op('purchase_orders.send', tok(L, 'achats'), { clientEventId: ev, purchaseOrderId: po })).toEqual(s);
    expect(await op('purchase_orders.send', tok(L, 'achats'), { clientEventId: randomUUID(), purchaseOrderId: po })).toMatchObject({
      status: 409,
      body: { code: 'already_decided' },
    });
    expect(await op('purchase_orders.update', tok(L, 'achats'), { clientEventId: randomUUID(), purchaseOrderId: po, lines: LINES() })).toMatchObject({
      status: 409,
      body: { code: 'invalid_transition' },
    });
  });

  it('receive: draft from the order lines, set a price-less draft right, post (step-up) -> stock in; replay -> same number, stock once', async () => {
    const rem = (await op('purchase_orders.remaining', tok(L, 'achats'), { purchaseOrderId: po })).body.data as unknown as { poLineId: string; itemId: string; remainingQtyBase: string }[];
    expect(rem.map((r) => r.remainingQtyBase)).toEqual(['10.000', '5.000']);
    const ev = randomUUID();
    const draft = { clientEventId: ev, purchaseOrderId: po, lines: rem.map((r) => ({ itemId: r.itemId, qty: Number(r.remainingQtyBase), poLineId: r.poLineId })) };
    const d = await op('receipts.draft', tok(L, 'achats'), draft);
    expect(d.status).toBe(200);
    receipt = d.body.data!.id as string;
    expect((await op('receipts.get', tok(L, 'achats'), { receiptId: receipt })).body.data).toMatchObject({ valuation: null });
    expect(await op('receipts.draft', tok(L, 'achats'), draft)).toEqual(d);
    expect(await count('receipts')).toBe(1);
    expect((await op('receipts.update', tok(L, 'achats'), { clientEventId: randomUUID(), receiptId: receipt, header: { supplierRef: 'BL-77' } })).status).toBe(200);

    const before = Number(await woodQty());
    // PIN reduction 2026-12-04: posting a receipt asks no PIN: a 61-minute-old PIN posts it
    const pev = randomUUID();
    const p = await op('receipts.post', tok(L, 'achats', false), { clientEventId: pev, receiptId: receipt });
    expect(p.status).toBe(200);
    expect(Number(await woodQty())).toBe(before + 10);
    expect(await op('receipts.post', tok(L, 'achats'), { clientEventId: pev, receiptId: receipt })).toEqual(p);
    expect(Number(await woodQty())).toBe(before + 10);
    expect(await op('receipts.post', tok(L, 'achats'), { clientEventId: randomUUID(), receiptId: receipt })).toMatchObject({
      status: 409,
      body: { code: 'already_decided' },
    });
    const left = (await op('purchase_orders.remaining', tok(L, 'achats'), { purchaseOrderId: po })).body.data as unknown as { remainingQtyBase: string }[];
    expect(left.map((r) => r.remainingQtyBase)).toEqual(['0.000', '0.000']);
    // The posted lines took the order's prices pro rata: 12000 for 10 wood (0025).
    const v = await sql<{ v: string }>(
      `SELECT sum(m.value_centimes)::text AS v FROM stock_movements m WHERE m.company_id = $1 AND m.item_id = $2 AND m.movement_type = 'receipt'`,
      [L.co.companyId, L.cat.wood],
    );
    expect(Number(v[0]!.v)).toBeGreaterThan(0);
  });

  it('receipts.cancel (step-up): stock mirrored once; replay -> ok, nothing more; blank reason refused by the contract', async () => {
    const before = Number(await woodQty());
    expect(await op('receipts.cancel', tok(L, 'achats'), { clientEventId: randomUUID(), receiptId: receipt, reason: ' ' })).toMatchObject({ status: 400 });
    expect(await op('receipts.cancel', tok(L, 'achats', false), { clientEventId: randomUUID(), receiptId: receipt, reason: 'erreur' })).toMatchObject({
      status: 401,
    });
    const ev = randomUUID();
    const c = await op('receipts.cancel', tok(L, 'achats'), { clientEventId: ev, receiptId: receipt, reason: 'erreur' });
    expect(c).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(Number(await woodQty())).toBe(before - 10);
    expect(await op('receipts.cancel', tok(L, 'achats'), { clientEventId: ev, receiptId: receipt, reason: 'erreur' })).toEqual(c);
    expect(Number(await woodQty())).toBe(before - 10);
    expect(await op('receipts.cancel', tok(L, 'achats'), { clientEventId: randomUUID(), receiptId: receipt, reason: 'erreur' })).toMatchObject({
      status: 409,
      body: { code: 'already_decided' },
    });
    // PIN reduction 2026-12-04 (WHEN): a DRAFT receipt is cancelled without a PIN (only a posted one asks it, above)
    const rem = (await op('purchase_orders.remaining', tok(L, 'achats'), { purchaseOrderId: po })).body.data as unknown as { poLineId: string; itemId: string; remainingQtyBase: string }[];
    const lines = rem.filter((r) => Number(r.remainingQtyBase) > 0).map((r) => ({ itemId: r.itemId, qty: Number(r.remainingQtyBase), poLineId: r.poLineId }));
    const d2 = await op('receipts.draft', tok(L, 'achats'), { clientEventId: randomUUID(), purchaseOrderId: po, lines });
    expect(d2.status).toBe(200);
    expect(await op('receipts.cancel', tok(L, 'achats', false), { clientEventId: randomUUID(), receiptId: d2.body.data!.id as string, reason: 'brouillon inutile' }))
      .toEqual({ status: 200, body: { data: { ok: true } } });
  });

  it('purchase_orders.cancel: sent -> cancelled; then invalid_transition; draft cancel keeps no number', async () => {
    expect(await op('purchase_orders.cancel', tok(L, 'achats'), { clientEventId: randomUUID(), purchaseOrderId: po, draftOnly: true })).toMatchObject({
      status: 409, body: { code: 'invalid_transition' },
    });
    expect((await op('purchase_orders.cancel', tok(L, 'achats'), { clientEventId: randomUUID(), purchaseOrderId: po })).status).toBe(200);
    expect(await op('purchase_orders.cancel', tok(L, 'achats'), { clientEventId: randomUUID(), purchaseOrderId: po })).toMatchObject({
      status: 409,
      body: { code: 'invalid_transition' },
    });
    const d = (await op('purchase_orders.create', tok(L, 'owner'), { clientEventId: randomUUID(), supplierId: L.p.supplier, lines: LINES() })).body.data!.id as string;
    const other = (await op('purchase_orders.create', tok(L, 'achats'), { clientEventId: randomUUID(), supplierId: L.p.supplier, lines: LINES() })).body.data!.id as string;
    const remove = { clientEventId: randomUUID(), purchaseOrderId: other, draftOnly: true };
    expect((await op('purchase_orders.cancel', tok(L, 'achats'), remove)).status).toBe(200);
    expect((await op('purchase_orders.cancel', tok(L, 'achats'), remove)).status).toBe(200);
    expect(await sql('SELECT status::text AS s, number AS n FROM purchase_orders WHERE id = $1 AND company_id = $2', [other, L.co.companyId])).toEqual([{ s: 'cancelled', n: null }]);
    expect((await op('purchase_orders.cancel', tok(L, 'owner'), { clientEventId: randomUUID(), purchaseOrderId: d })).status).toBe(200);
    expect(await sql('SELECT status::text AS s, number AS n FROM purchase_orders WHERE id = $1 AND company_id = $2', [d, L.co.companyId])).toEqual([{ s: 'cancelled', n: null }]);
    expect(await op('purchase_orders.send', tok(L, 'owner'), { clientEventId: randomUUID(), purchaseOrderId: d })).toMatchObject({
      status: 409,
      body: { code: 'already_decided' },
    });
  });

  it('routes an unpriced draft to the owner until priced without exposing prices to the buyer', async () => {
    const buyer = tok(L, 'achats');
    const owner = tok(L, 'owner');
    const queue = async (token: string) => (await op('receipts.list', token, { filters: ['my_valuations'] })).body.data;
    const line = { itemId: L.cat.wood, qty: 8 };
    const draft = await op('receipts.draft', buyer, { clientEventId: randomUUID(), supplierId: L.p.supplier, lines: [line] });
    const receiptId = draft.body.data!.id;
    const read = async (token: string) => (await op('receipts.get', token, { receiptId })).body.data;
    expect(await read(buyer)).toMatchObject({ status: 'draft', valuation: { mine: false, assigneeName: expect.any(String) } });
    expect(await queue(owner)).toMatchObject({ total: 1, rows: [{ id: receiptId, valuation: { mine: true } }] });
    expect(await queue(buyer)).toMatchObject({ total: 0 });
    expect(await queue(tok(B, 'owner'))).toMatchObject({ total: 0 });
    const priced = { ...line, lineTotalCentimes: 96000, vatCentimes: 16000 };
    const price = (lines: object[]) => op('receipts.update', owner, { receiptId, clientEventId: randomUUID(), lines });
    expect((await price([priced, { itemId: L.cat.screw, qty: 1 }])).status).toBe(200);
    expect(await queue(owner)).toMatchObject({ total: 1 });
    expect((await price([priced])).status).toBe(200);
    expect(await read(owner)).toMatchObject({ valuation: null, lines: [{ lineTotalCentimes: 96000, vatCentimes: 16000 }] });
    expect(await read(buyer)).toMatchObject({ valuation: null, lines: [{ lineTotalCentimes: null, vatCentimes: null }] });
    expect(await queue(owner)).toMatchObject({ total: 0 });
    const before = Number(await woodQty());
    expect((await op('receipts.post', owner, { receiptId, clientEventId: randomUUID() })).status).toBe(200);
    expect(Number(await woodQty())).toBe(before + 8);
  });

  it('refuses a direct receipts.post by Achats on an unpriced standalone receipt without moving stock', async () => {
    const buyer = tok(L, 'achats');
    const draft = await op('receipts.draft', buyer, {
      clientEventId: randomUUID(), supplierId: L.p.supplier, lines: [{ itemId: L.cat.wood, qty: 4 }],
    });
    expect(draft.status).toBe(200);
    const receiptId = draft.body.data!.id;
    const before = await woodQty();
    expect(await op('receipts.post', buyer, { receiptId, clientEventId: randomUUID() })).toMatchObject({
      status: 400, body: { code: 'price_required' },
    });
    expect(await woodQty()).toBe(before);
    expect((await op('receipts.get', buyer, { receiptId })).body.data).toMatchObject({
      status: 'draft', number: null, purchaseOrderId: null, valuation: { mine: false },
      lines: [{ lineTotalCentimes: null, vatCentimes: null }],
    });
    expect((await op('receipts.cancel', buyer, { clientEventId: randomUUID(), receiptId, reason: 'TEST' })).status).toBe(200);
  });

  it('intersects my_valuations and draft, excluding priced drafts and receipts assigned to someone else', async () => {
    const owner = tok(L, 'owner');
    const buyer = tok(L, 'achats');
    const line = { itemId: L.cat.wood, qty: 1 };
    const make = async () => {
      const result = await op('receipts.draft', buyer, {
        clientEventId: randomUUID(), supplierId: L.p.supplier, lines: [line],
      });
      expect(result.status).toBe(200);
      return result.body.data!.id;
    };
    const first = await make();
    const priced = await make();
    const second = await make();
    expect((await op('receipts.update', owner, {
      clientEventId: randomUUID(), receiptId: priced, lines: [{ ...line, lineTotalCentimes: 1200, vatCentimes: 200 }],
    })).status).toBe(200);
    const list = async (token: string, filters: string[]) => {
      const result = await op('receipts.list', token, { filters });
      expect(result.status).toBe(200);
      return result.body.data;
    };
    expect((await list(owner, ['draft']))!.rows).toContainEqual(expect.objectContaining({ id: priced, valuation: null }));
    const queue = await list(owner, ['my_valuations', 'draft']);
    expect(queue).toMatchObject({ total: 2, totals: { count: 2 } });
    expect(queue!.rows).toEqual(expect.arrayContaining([first, second].map(id =>
      expect.objectContaining({ id, status: 'draft', valuation: expect.objectContaining({ mine: true }) }))));
    expect(await list(owner, ['draft', 'my_valuations'])).toEqual(queue);
    expect(await list(buyer, ['draft', 'my_valuations'])).toMatchObject({ total: 0, rows: [] });
    expect(await list(owner, ['posted', 'my_valuations'])).toMatchObject({ total: 0, rows: [] });
    for (const receiptId of [first, priced, second]) {
      expect((await op('receipts.cancel', owner, { clientEventId: randomUUID(), receiptId, reason: 'TEST' })).status).toBe(200);
    }
    expect(await list(owner, ['draft', 'my_valuations'])).toMatchObject({ total: 0, rows: [] });
  });

  it('another company -> 404 on every write; an event id of company L reused in B is B’s own; roles without the code -> 403', async () => {
    const d = (await op('purchase_orders.create', tok(L, 'achats'), { clientEventId: randomUUID(), supplierId: L.p.supplier, lines: LINES() })).body.data!.id as string;
    const r = (await op('receipts.draft', tok(L, 'achats'), { clientEventId: randomUUID(), supplierId: L.p.supplier, lines: [{ itemId: L.cat.wood, qty: 1 }] })).body.data!.id as string;
    const nf = { status: 404, body: { code: 'not_found' } };
    expect(await op('purchase_orders.create', tok(B, 'owner'), { clientEventId: randomUUID(), supplierId: L.p.supplier, lines: [] })).toEqual(nf);
    expect(await op('purchase_orders.update', tok(B, 'owner'), { clientEventId: randomUUID(), purchaseOrderId: d, lines: [] })).toEqual(nf);
    expect(await op('purchase_orders.send', tok(B, 'owner'), { clientEventId: randomUUID(), purchaseOrderId: d })).toEqual(nf);
    expect(await op('purchase_orders.cancel', tok(B, 'owner'), { clientEventId: randomUUID(), purchaseOrderId: d })).toEqual(nf);
    expect(await op('purchase_orders.remaining', tok(B, 'owner'), { purchaseOrderId: d })).toEqual(nf);
    expect(await op('receipts.update', tok(B, 'owner'), { clientEventId: randomUUID(), receiptId: r })).toEqual(nf);
    expect(await op('receipts.post', tok(B, 'owner'), { clientEventId: randomUUID(), receiptId: r })).toEqual(nf);
    expect(await op('receipts.cancel', tok(B, 'owner'), { clientEventId: randomUUID(), receiptId: r, reason: 'x' })).toEqual(nf);
    // B's own draft with L's line item: kept as needs_check (shop rule), never L's item.
    const bd = await op('receipts.draft', tok(B, 'owner'), { clientEventId: randomUUID(), lines: [{ itemId: L.cat.wood, qty: 1 }] });
    expect(bd.status).toBe(200);
    expect(await sql('SELECT item_id, needs_check FROM receipt_lines l JOIN receipts r ON r.id = l.receipt_id WHERE r.id = $1', [bd.body.data!.id])).toEqual([
      { item_id: null, needs_check: true },
    ]);
    expect(await sql('SELECT status::text AS s FROM purchase_orders WHERE id = $1', [d])).toEqual([{ s: 'draft' }]);
    for (const [name, role, body] of [
      ['purchase_orders.create', 'ventes', { clientEventId: randomUUID(), supplierId: L.p.supplier, lines: [] }],
      ['purchase_orders.send', 'magasin', { clientEventId: randomUUID(), purchaseOrderId: d }],
      ['receipts.draft', 'ventes', { clientEventId: randomUUID(), lines: [] }],
      ['receipts.post', 'finance', { clientEventId: randomUUID(), receiptId: r }],
      ['receipts.cancel', 'magasin', { clientEventId: randomUUID(), receiptId: r, reason: 'x' }],
    ] as const) {
      expect([name, role, await op(name, tok(L, role), body)]).toEqual([name, role, { status: 403, body: { code: 'forbidden_role' } }]);
    }
  });
});

describe('Achats review fixes (Fable 2026-11-18)', () => {
  const shopTok = async (role: Role) => {
    const u = (await sql<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ($1, true) RETURNING id::text AS id`, [`shop ${role}`]))[0]!.id;
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [L.co.companyId, u, L.co.roleIds[role]]);
    const k = `shop.${role}`;
    contexts.set(k, { ctx: { userId: u, companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: true }, fresh: true });
    return k;
  };

  it('receipts.draft from a shop phone: Magasin -> saved; worker -> 403; a price in a line -> refused', async () => {
    const mag = await shopTok('magasin');
    const ok = await op('receipts.draft', mag, { clientEventId: randomUUID(), supplierId: L.p.supplier, lines: [{ itemId: L.cat.wood, qty: 3 }] });
    expect(ok.status).toBe(200);
    expect(await sql('SELECT status::text AS s, needs_check FROM receipts WHERE id = $1', [ok.body.data!.id])).toEqual([{ s: 'draft', needs_check: false }]);
    // The shop cannot read it back (purchases.view) and cannot post it.
    expect(await op('receipts.get', mag, { receiptId: ok.body.data!.id })).toMatchObject({ status: 403 });
    const wrk = await shopTok('worker');
    expect(await op('receipts.draft', wrk, { clientEventId: randomUUID(), lines: [{ itemId: L.cat.wood, qty: 1 }] })).toEqual({
      status: 403,
      body: { code: 'forbidden_role' },
    });
    const priced = await op('receipts.draft', mag, { clientEventId: randomUUID(), lines: [{ itemId: L.cat.wood, qty: 1, lineTotalCentimes: 500 }] });
    expect(priced).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    // And the database refuses a price key on its own (0025), whatever the API lets through.
    await expect(
      t.asUser({ userId: L.co.userIds.magasin, companyId: L.co.companyId }, (q) =>
        q(`SELECT app.draft_receipt($1, NULL, NULL, NULL, $2::jsonb)`, [randomUUID(), JSON.stringify([{ item_id: L.cat.wood, qty: 1, line_total_centimes: 500 }])]),
      ),
    ).rejects.toThrow(/invalid_event/);
  });

  it('receipts.draft replay with OTHER content returns the first receipt, unchanged (accepted rule: a draft moves nothing)', async () => {
    const ev = randomUUID();
    const a = await op('receipts.draft', tok(L, 'achats'), { clientEventId: ev, supplierId: L.p.supplier, lines: [{ itemId: L.cat.wood, qty: 2 }] });
    const b = await op('receipts.draft', tok(L, 'achats'), { clientEventId: ev, supplierId: L.p.supplier, lines: [{ itemId: L.cat.screw, qty: 9 }] });
    expect(b).toEqual(a);
    expect(await sql('SELECT item_id::text AS i, qty::text AS q FROM receipt_lines WHERE receipt_id = $1', [a.body.data!.id])).toEqual([{ i: L.cat.wood, q: '2.000' }]);
  });

  it('over-receipt: receipts.get shows the excess and other drafts; posting writes one history note; extra enters at the order line price (CMUP)', async () => {
    const C = await seedInvoicing(t, 'Atelier C');
    const own = tok(C, 'owner');
    const po = (await op('purchase_orders.create', own, {
      clientEventId: randomUUID(),
      supplierId: C.p.supplier,
      lines: [{ itemId: C.cat.wood, unitId: C.cat.piece, qty: 10, lineTotalCentimes: 12000, vatCentimes: 2000 }],
    })).body.data!.id as string;
    await op('purchase_orders.send', own, { clientEventId: randomUUID(), purchaseOrderId: po });
    const line = ((await op('purchase_orders.remaining', own, { purchaseOrderId: po })).body.data as unknown as { poLineId: string }[])[0]!.poLineId;
    const draft = async (qty: number) =>
      (await op('receipts.draft', own, { clientEventId: randomUUID(), purchaseOrderId: po, lines: [{ itemId: C.cat.wood, qty, poLineId: line }] })).body.data!.id as string;
    const big = await draft(12);
    const other = await draft(3);
    type G = { lines: { overQtyBase: string | null; openDrafts: { receiptId: string; qtyBase: string }[] }[] };
    const g = (await op('receipts.get', own, { receiptId: big })).body.data as unknown as G;
    expect(g.lines[0]).toMatchObject({ overQtyBase: '2.000', openDrafts: [{ receiptId: other, qtyBase: '3.000' }] });

    const ev = randomUUID();
    // 0732 (GA-03): over without the yes -> 409, nothing written; the same event with the yes posts
    expect(await op('receipts.post', own, { clientEventId: ev, receiptId: big })).toMatchObject({ status: 409, body: { code: 'over_receipt_unconfirmed' } });
    expect((await op('receipts.post', own, { clientEventId: ev, receiptId: big, confirmOver: true })).status).toBe(200);
    await op('receipts.post', own, { clientEventId: ev, receiptId: big, confirmOver: true }); // replay: no second note
    const notes = await t.asAdmin((q) =>
      q<{ body: string; author: string }>(`SELECT body, author_user_id::text AS author FROM record_notes WHERE record_type = 'receipt' AND record_id = $1`, [big]),
    );
    expect(notes).toEqual([{ body: 'Reçu au-delà de la commande : WOOD +2 (commandé 10)', author: C.co.userIds.owner }]);
    const g2 = (await op('receipts.get', own, { receiptId: big })).body.data as unknown as G;
    expect(g2.lines[0]!.overQtyBase).toBe('2.000'); // posted: this receipt is not counted twice
    // The other draft would now be all over: 12 already posted + 3 - 10.
    expect(((await op('receipts.get', own, { receiptId: other })).body.data as unknown as G).lines[0]!.overQtyBase).toBe('5.000');

    // Price: the 12 enter at the line's own unit price, pro rata (0025): TTC 14400, VAT 2400.
    const basis = (await sql<{ b: string }>('SELECT cost_basis::text AS b FROM companies WHERE id = $1', [C.co.companyId]))[0]!.b;
    const unit = basis === 'ht' ? 1000 : 1200;
    const m = await sql<{ v: string; vat: string }>(
      `SELECT value_centimes::text AS v, vat_centimes::text AS vat FROM stock_movements WHERE company_id = $1 AND item_id = $2 AND movement_type = 'receipt'`,
      [C.co.companyId, C.cat.wood],
    );
    expect(m).toEqual([{ v: String(12 * unit), vat: '2400' }]);
    const cm = await sql<{ q: string; v: string }>('SELECT total_qty_base::text AS q, total_value_centimes::text AS v FROM item_costs WHERE item_id = $1', [C.cat.wood]);
    expect(Number(cm[0]!.v) / Number(cm[0]!.q)).toBe(unit);
  });
});

describe('0732 GA-03: an over-receipt needs the yes (receipts.post confirmOver)', () => {
  it('999 on 60 ordered: 409 without confirmOver, posted with it; the order shows 0 left, +939 over, fully received; replay safe', async () => {
    const C = await seedInvoicing(t, 'Grossiste G');
    const own = tok(C, 'owner');
    const po = (await op('purchase_orders.create', own, {
      clientEventId: randomUUID(),
      supplierId: C.p.supplier,
      lines: [{ itemId: C.cat.wood, unitId: C.cat.piece, qty: 60, lineTotalCentimes: 72000, vatCentimes: 12000 }],
    })).body.data!.id as string;
    await op('purchase_orders.send', own, { clientEventId: randomUUID(), purchaseOrderId: po });
    type Rem = { poLineId: string; orderedQtyBase: string; receivedQtyBase: string; remainingQtyBase: string; overQtyBase: string };
    const remaining = async () => (await op('purchase_orders.remaining', own, { purchaseOrderId: po })).body.data as unknown as Rem[];
    const line = (await remaining())[0]!.poLineId;
    expect((await remaining())[0]).toMatchObject({ orderedQtyBase: '60.000', receivedQtyBase: '0.000', remainingQtyBase: '60.000', overQtyBase: '0.000' });
    const id = (await op('receipts.draft', own, { clientEventId: randomUUID(), purchaseOrderId: po, lines: [{ itemId: C.cat.wood, qty: 999, poLineId: line }] })).body.data!.id as string;
    type G = { lines: { orderLineQtyBase: string; orderedQtyBase: string | null; receivedQtyBase: string | null; overQtyBase: string | null }[] };
    expect(((await op('receipts.get', own, { receiptId: id })).body.data as unknown as G).lines[0]).toMatchObject({
      orderLineQtyBase: '999.000',
      orderedQtyBase: '60.000',
      receivedQtyBase: '0.000',
      overQtyBase: '939.000',
    });

    const ev = randomUUID();
    expect(await op('receipts.post', own, { clientEventId: ev, receiptId: id, confirmOver: false })).toMatchObject({ status: 409, body: { code: 'over_receipt_unconfirmed' } });
    expect((await sql<{ s: string }>('SELECT status::text AS s FROM receipts WHERE id = $1', [id]))[0]!.s).toBe('draft');
    const ok = await op('receipts.post', own, { clientEventId: ev, receiptId: id, confirmOver: true });
    expect(ok.status).toBe(200);
    expect(await op('receipts.post', own, { clientEventId: ev, receiptId: id, confirmOver: true })).toEqual(ok);
    expect(await op('receipts.post', own, { clientEventId: ev, receiptId: id })).toEqual(ok);
    const stock = await sql<{ q: string }>('SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1', [C.cat.wood]);
    expect(stock[0]!.q).toBe('999.000');

    expect((await remaining())[0]).toMatchObject({ orderedQtyBase: '60.000', receivedQtyBase: '999.000', remainingQtyBase: '0.000', overQtyBase: '939.000' });
    type P = { receiptStatus: string; lines: { receivedQty: string; remainingQtyBase: string; overQtyBase: string }[] };
    const got = (await op('purchase_orders.get', own, { purchaseOrderId: po })).body.data as unknown as P;
    expect(got.receiptStatus).toBe('full');
    expect(got.lines[0]).toMatchObject({ receivedQty: '999.000', remainingQtyBase: '0.000', overQtyBase: '939.000' });
    // posted: receipts.get still says the excess, the question's figures leave this receipt out
    expect(((await op('receipts.get', own, { receiptId: id })).body.data as unknown as G).lines[0]).toMatchObject({ receivedQtyBase: '0.000', overQtyBase: '939.000' });
  });

  it('review S1: two lots of 40 on 60 ordered: each line reads the order line\'s +20; 409 without the yes; one note "+20"', async () => {
    const C = await seedInvoicing(t, 'Grossiste K');
    const own = tok(C, 'owner');
    const po = (await op('purchase_orders.create', own, {
      clientEventId: randomUUID(),
      supplierId: C.p.supplier,
      lines: [{ itemId: C.cat.wood, unitId: C.cat.piece, qty: 60, lineTotalCentimes: 72000, vatCentimes: 12000 }],
    })).body.data!.id as string;
    await op('purchase_orders.send', own, { clientEventId: randomUUID(), purchaseOrderId: po });
    const line = ((await op('purchase_orders.remaining', own, { purchaseOrderId: po })).body.data as unknown as { poLineId: string }[])[0]!.poLineId;
    const lot = (n: string) => ({ itemId: C.cat.wood, qty: 40, poLineId: line, batchNumber: null, description: n });
    const id = (await op('receipts.draft', own, { clientEventId: randomUUID(), purchaseOrderId: po, lines: [lot('A'), lot('B')] })).body.data!.id as string;
    type G = { lines: { orderLineQtyBase: string; orderedQtyBase: string; receivedQtyBase: string; overQtyBase: string }[] };
    const g = (await op('receipts.get', own, { receiptId: id })).body.data as unknown as G;
    const fig = { orderLineQtyBase: '80.000', orderedQtyBase: '60.000', receivedQtyBase: '0.000', overQtyBase: '20.000' };
    expect(g.lines).toMatchObject([fig, fig]);
    const ev = randomUUID();
    expect(await op('receipts.post', own, { clientEventId: ev, receiptId: id })).toMatchObject({ status: 409, body: { code: 'over_receipt_unconfirmed' } });
    expect((await op('receipts.post', own, { clientEventId: ev, receiptId: id, confirmOver: true })).status).toBe(200);
    const notes = await sql<{ body: string }>(`SELECT body FROM record_notes WHERE record_type = 'receipt' AND record_id = $1`, [id]);
    expect(notes).toEqual([{ body: 'Reçu au-delà de la commande : WOOD +20 (commandé 60)' }]);
  });

  it('exact and under receipts need no yes; a line without an order line has null figures', async () => {
    const C = await seedInvoicing(t, 'Grossiste H');
    const own = tok(C, 'owner');
    const po = (await op('purchase_orders.create', own, {
      clientEventId: randomUUID(),
      supplierId: C.p.supplier,
      lines: [{ itemId: C.cat.wood, unitId: C.cat.piece, qty: 60, lineTotalCentimes: 72000, vatCentimes: 12000 }],
    })).body.data!.id as string;
    await op('purchase_orders.send', own, { clientEventId: randomUUID(), purchaseOrderId: po });
    const line = ((await op('purchase_orders.remaining', own, { purchaseOrderId: po })).body.data as unknown as { poLineId: string }[])[0]!.poLineId;
    for (const qty of [40, 20]) {
      const id = (await op('receipts.draft', own, { clientEventId: randomUUID(), purchaseOrderId: po, lines: [{ itemId: C.cat.wood, qty, poLineId: line }] })).body.data!.id as string;
      expect((await op('receipts.post', own, { clientEventId: randomUUID(), receiptId: id })).status).toBe(200);
    }
    type P = { receiptStatus: string; lines: { remainingQtyBase: string; overQtyBase: string }[] };
    const got = (await op('purchase_orders.get', own, { purchaseOrderId: po })).body.data as unknown as P;
    expect(got).toMatchObject({ receiptStatus: 'full', lines: [{ remainingQtyBase: '0.000', overQtyBase: '0.000' }] });
    const free = (await op('receipts.draft', own, { clientEventId: randomUUID(), supplierId: C.p.supplier, lines: [{ itemId: C.cat.wood, qty: 3 }] })).body.data!.id as string;
    type G = { lines: { orderedQtyBase: string | null; receivedQtyBase: string | null; overQtyBase: string | null }[] };
    expect(((await op('receipts.get', own, { receiptId: free })).body.data as unknown as G).lines[0]).toMatchObject({ orderedQtyBase: null, receivedQtyBase: null, overQtyBase: null });
  });
});

describe('W2-C review S4: receipt line amounts with costs.view only', () => {
  it('receipts.get nulls them without costs.view; a line sent back without them keeps the saved amounts (0667)', async () => {
    const has = async (role: Role, code: string) =>
      (await t.asUser({ userId: L.co.userIds[role], companyId: L.co.companyId }, (q) => q<{ v: boolean }>('SELECT app.has_permission($1) AS v', [code])))[0]!.v;
    const roles: Role[] = ['achats', 'magasin', 'office', 'owner'];
    const blind: Role[] = [];
    for (const r of roles) if ((await has(r, 'purchases.manage')) && !(await has(r, 'costs.view'))) blind.push(r);
    const seeing: Role[] = [];
    for (const r of roles) if ((await has(r, 'purchases.manage')) && (await has(r, 'costs.view'))) seeing.push(r);
    expect(blind.length, 'a role with purchases.manage and without costs.view').toBeGreaterThan(0);
    expect(seeing.length).toBeGreaterThan(0);
    const who = blind[0]!;
    const boss = seeing[0]!;
    const d = await op('receipts.draft', tok(L, boss), { clientEventId: randomUUID(), supplierId: L.p.supplier, lines: LINES().map(({ lineTotalCentimes: _t, vatCentimes: _v, ...l }) => l) });
    expect(d.status).toBe(200);
    const id = d.body.data!.id as string;
    expect((await op('receipts.update', tok(L, boss), { clientEventId: randomUUID(), receiptId: id, lines: LINES() })).status).toBe(200);
    type Line = { itemId: string; unitId: string; qty: string; lineTotalCentimes: number | null; vatCentimes: number | null };
    const get = async (role: Role) => (await op('receipts.get', tok(L, role), { receiptId: id })).body.data as unknown as { lines: Line[] };
    expect((await get(boss)).lines.map((l) => [l.lineTotalCentimes, l.vatCentimes])).toEqual([[12000, 2000], [600, 100]]);
    const seen = await get(who);
    expect(seen.lines.map((l) => [l.lineTotalCentimes, l.vatCentimes])).toEqual([[null, null], [null, null]]);
    // the blind person changes a quantity and sends the lines as read (amounts null): the saved amounts stay
    const sent = seen.lines.map((l, i) => ({ itemId: l.itemId, unitId: l.unitId, qty: i === 1 ? 6 : Number(l.qty), lineTotalCentimes: null, vatCentimes: null }));
    expect((await op('receipts.update', tok(L, who), { clientEventId: randomUUID(), receiptId: id, lines: sent })).status).toBe(200);
    const after = await get(boss);
    expect(after.lines.map((l) => [l.qty, l.lineTotalCentimes, l.vatCentimes])).toEqual([['10.000', 12000, 2000], ['6.000', 600, 100]]);
  });
});

it('reconciles a committed 5-unit draft to 2 units after a lost reply and posts one movement', async () => {
  const buyer = tok(B, 'achats');
  const po = await op('purchase_orders.create', buyer, { clientEventId: randomUUID(), supplierId: B.p.supplier,
    lines: [{ itemId: B.cat.wood, unitId: B.cat.piece, qty: 5, lineTotalCentimes: 6000, vatCentimes: 1000 }] });
  expect(po.status).toBe(200);
  const purchaseOrderId = po.body.data!.id;
  expect((await op('purchase_orders.send', buyer, { clientEventId: randomUUID(), purchaseOrderId })).status).toBe(200);
  const [orderLine] = await sql<{ id: string }>('SELECT id FROM purchase_order_lines WHERE purchase_order_id=$1', [purchaseOrderId]);
  const line = { itemId: B.cat.wood, poLineId: orderLine!.id, qty: 5 };
  const create = { clientEventId: randomUUID(), supplierId: B.p.supplier, purchaseOrderId, lines: [line] };
  expect((await op('receipts.draft', buyer, create)).status).toBe(200);
  const [committed] = await sql<{ id: string }>('SELECT id FROM receipts WHERE company_id=$1 AND client_event_id=$2',
    [B.co.companyId, create.clientEventId]);
  const edited = [{ ...line, qty: 2 }];
  const retry = await op('receipts.draft', buyer, { ...create, lines: edited });
  expect(retry.body.data?.id).toBe(committed!.id);
  const receiptId = retry.body.data!.id;
  const update = { clientEventId: randomUUID(), receiptId, header: {}, lines: edited };
  expect((await op('receipts.update', buyer, update)).status).toBe(200);
  expect((await op('receipts.update', buyer, update)).status).toBe(200);
  const post = { clientEventId: randomUUID(), receiptId };
  const result = await op('receipts.post', buyer, post);
  expect(result.status).toBe(200);
  expect(await op('receipts.post', buyer, post)).toEqual(result);
  const [company] = await sql<{ basis: string }>('SELECT cost_basis::text AS basis FROM companies WHERE id=$1', [B.co.companyId]);
  expect(await sql(`SELECT qty_base::text qty, value_centimes::int cost, vat_centimes::int vat FROM stock_movements
    WHERE company_id=$1 AND item_id=$2 AND movement_type='receipt'`, [B.co.companyId, B.cat.wood])).toEqual([{ qty: '2.000', cost: company!.basis === 'ht' ? 2000 : 2400, vat: 400 }]);
});

it('separates physical PO quantities from allocated drafts and rejects a stale release', async () => {
  const company = await seedInvoicing(t, 'TEST purchase draft allocation');
  const buyer = tok(company, 'achats');
  const po = (await op('purchase_orders.create', buyer, {
    clientEventId: randomUUID(), supplierId: company.p.supplier,
    lines: [{ itemId: company.cat.wood, unitId: company.cat.piece, qty: 10, lineTotalCentimes: 12000, vatCentimes: 2000 }],
  })).body.data!.id as string;
  expect((await op('purchase_orders.send', buyer, { clientEventId: randomUUID(), purchaseOrderId: po })).status).toBe(200);
  const remaining = async () => (await op('purchase_orders.remaining', buyer, { purchaseOrderId: po })).body.data as unknown as { poLineId: string }[];
  const line = (await remaining())[0]!.poLineId;
  const id = (await op('receipts.draft', buyer, { clientEventId: randomUUID(), supplierId: company.p.supplier,
    purchaseOrderId: po, lines: [{ itemId: company.cat.wood, qty: 6, poLineId: line }] })).body.data!.id as string;
  const receipt = async () => (await op('receipts.get', buyer, { receiptId: id })).body.data;
  expect(await receipt()).toMatchObject({ allocationReleased: false, allocationVersion: 0, lines: [{ allocatedQtyBase: '6.000' }] });
  expect(await remaining()).toMatchObject([{ receivedQtyBase: '0.000', remainingQtyBase: '10.000', availableQtyBase: '4.000' }]);
  const release = { clientEventId: randomUUID(), drafts: [{ id, version: 0 }], allocate: false };
  expect((await op('receipts.set_allocation', tok(company, 'worker'), release)).status).toBe(403);
  expect(await op('receipts.set_allocation', buyer, release)).toMatchObject({ status: 200, body: { data: { id } } });
  expect(await receipt()).toMatchObject({ status: 'draft', allocationReleased: true, allocationVersion: 1 });
  expect(await remaining()).toMatchObject([{ receivedQtyBase: '0.000', remainingQtyBase: '10.000', availableQtyBase: '10.000' }]);
  expect(await op('receipts.set_allocation', buyer, { ...release, clientEventId: randomUUID() })).toMatchObject({
    status: 409, body: { code: 'value_changed' },
  });
});
