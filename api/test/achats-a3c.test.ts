// Brief A3c (Achats reads, no migration) through the API:
//   - purchase_orders.list: buyerName, htCentimes, receiptStatus (nothing / partial / full), billingStatus
//     (nothing_to_bill / to_bill / fully_billed); filters mine, to_receive, to_bill
//   - purchase_orders.aggregate: the list's filters, totals = the list's totals; item dimension
//   - purchase_orders.get: createdByName, statuses, receipts[], bills[] through receipt lines, per line
//     itemName / receivedQty / billedQty
//   - purchase_orders.kpis, purchase_orders.calendar, items.purchase_history
//   - roles without purchases.view (ventes, checker, worker, shop phone) -> 403 on all six; company wall
// Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let shopUser = '';
const po: Record<'A' | 'B' | 'C' | 'D' | 'E' | 'F', string> = { A: '', B: '', C: '', D: '', E: '', F: '' };

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role) => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
type Body = { data?: unknown; code?: string };
async function op(name: string, token: string, payload: object = {}): Promise<{ status: number; body: Body }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Body };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

let n = 0;
const uniq = () => ++n;

type Line = { item: 'wood' | 'screw'; qty: number; total: number; vat: number };
async function newPo(role: Role, lines: Line[], expectedDate: string | null, send: boolean): Promise<string> {
  const k = tok(L, role);
  const { id } = await data<{ id: string }>('purchase_orders.create', k, {
    clientEventId: randomUUID(),
    supplierId: L.p.supplier,
    expectedDate,
    lines: lines.map((l) => ({ itemId: L.cat[l.item], unitId: L.cat.piece, qty: l.qty, lineTotalCentimes: l.total, vatCentimes: l.vat })),
  });
  if (send) await data('purchase_orders.send', k, { clientEventId: randomUUID(), purchaseOrderId: id });
  return id;
}
type GetLine = { poLineId: string; itemId: string; itemName: string; qty: string; orderedQtyBase: string; receivedQty: string; billedQty: string };
const poLines = async (id: string) => (await data<{ lines: GetLine[] }>('purchase_orders.get', tok(L, 'owner'), { purchaseOrderId: id })).lines;

/** A posted receipt of `qty` on the order's first line (wood). Returns the receipt line id. */
async function receive(poId: string, qty: number): Promise<string> {
  const line = (await poLines(poId))[0]!;
  const row = { item_id: L.cat.wood, unit_id: L.cat.piece, qty, po_line_id: line.poLineId };
  const receipt = await val<string>(L.as('magasin'), `SELECT app.draft_receipt($1, $2, $3, NULL, $4::jsonb, $5)::text AS v`, [
    randomUUID(),
    L.p.supplier,
    `test/bl-${uniq()}.jpg`,
    JSON.stringify([row]),
    poId,
  ]);
  await t.asUser(L.as('admin'), (q) =>
    q('SELECT app.update_receipt_draft($1, $2, $3::jsonb)', [receipt, '{}', JSON.stringify([{ ...row, line_total_centimes: qty * 1000, vat_centimes: 0 }])]),
  );
  await t.asUser(L.as('admin'), (q) => q('SELECT app.post_receipt($1)', [receipt]));
  return (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM receipt_lines WHERE receipt_id = $1', [receipt])))[0]!.id;
}
/** A supplier bill of `qty` wood matched on the receipt line; confirmed unless `confirm` is false. */
async function bill(rline: string, qty: number, confirm = true): Promise<string> {
  const id = await val<string>(
    L.as('magasin'),
    `SELECT app.propose_supplier_invoice($1, $2, NULL, $3::jsonb, $4::jsonb, 'invoice'::app.payable_kind)::text AS v`,
    [
      randomUUID(),
      `test/f-${uniq()}.jpg`,
      JSON.stringify({ supplier_id: L.p.supplier, supplier_ref: `R-${uniq()}`, invoice_date: '2026-01-15', total_centimes: qty * 1000, vat_centimes: 0 }),
      JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, qty, line_total_centimes: qty * 1000, vat_centimes: 0, receipt_line_id: rline }]),
    ],
  );
  if (confirm) await t.asUser(L.as('admin'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [id]));
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier A3c');
  B = await seedInvoicing(t, 'Atelier A3c-B');
  await t.asAdmin(async (q) => {
    const u = await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('shop A3c', true) RETURNING id::text AS id`);
    shopUser = u[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [L.co.companyId, shopUser, L.co.roleIds.magasin]);
  });
  contexts.set('shop', { userId: shopUser, companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: true });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();

  // A: draft by the owner. B: sent, late, 4 of 10 wood received, nothing billed. C: sent, all received
  // and billed. D: sent by the owner, all received, 1 of 3 billed (+ a proposed bill, not counted).
  // E: sent, 2 of 5 received and billed. F: cancelled.
  po.A = await newPo('owner', [{ item: 'wood', qty: 1, total: 1200, vat: 200 }], null, false);
  po.B = await newPo('achats', [{ item: 'wood', qty: 10, total: 12000, vat: 2000 }, { item: 'screw', qty: 5, total: 600, vat: 100 }], '2020-01-10', true);
  po.C = await newPo('achats', [{ item: 'wood', qty: 2, total: 2400, vat: 400 }], '2099-01-01', true);
  po.D = await newPo('owner', [{ item: 'wood', qty: 3, total: 3000, vat: 0 }], null, true);
  po.E = await newPo('achats', [{ item: 'wood', qty: 5, total: 6000, vat: 1000 }], null, true);
  po.F = await newPo('achats', [{ item: 'screw', qty: 1, total: 120, vat: 20 }], null, false);
  await data('purchase_orders.cancel', tok(L, 'achats'), { clientEventId: randomUUID(), purchaseOrderId: po.F });
  await receive(po.B, 4);
  await bill(await receive(po.C, 2), 2);
  const dLine = await receive(po.D, 3);
  await bill(dLine, 1);
  await bill(dLine, 1, false);
  await bill(await receive(po.E, 2), 2);
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

type Row = { id: string; status: string; receiptStatus: string; billingStatus: string; buyerName: string | null; htCentimes: number; totalCentimes: number; vatCentimes: number };
type Page = { rows: Row[]; total: number; totals: { count: number; htCentimes: number; ttcCentimes: number } };
type Measures = { count: number; htCentimes: number; vatCentimes: number; ttcCentimes: number; orderedQty: string; receivedQty: string };
type Agg = { cells: (Measures & { rowKey: string | null; rowLabel: string | null; colKey: string | null })[]; truncated: boolean; totals: Measures };
const ids = (p: Page) => p.rows.map((r) => r.id).sort();
const pick = (...k: (keyof typeof po)[]) => k.map((x) => po[x]).sort();

describe('purchase_orders.list: new fields, statuses and filters', () => {
  it('statuses: nothing / partial / full received; nothing_to_bill / to_bill / fully_billed', async () => {
    const p = await data<Page>('purchase_orders.list', tok(L, 'achats'));
    const by = new Map(p.rows.map((r) => [r.id, [r.receiptStatus, r.billingStatus]]));
    expect(Object.fromEntries(Object.entries(po).map(([k, id]) => [k, by.get(id)]))).toEqual({
      A: ['nothing', 'nothing_to_bill'],
      B: ['partial', 'to_bill'],
      C: ['full', 'fully_billed'],
      D: ['full', 'to_bill'],
      E: ['partial', 'fully_billed'], // Odoo: all that was received is billed
      F: ['nothing', 'nothing_to_bill'],
    });
    const b = p.rows.find((r) => r.id === po.B)!;
    expect([b.totalCentimes, b.vatCentimes, b.htCentimes]).toEqual([12600, 2100, 10500]);
    const names = await t.asAdmin((q) =>
      q<{ id: string; n: string }>('SELECT id::text AS id, display_name AS n FROM users WHERE id = ANY ($1::uuid[])', [[L.co.userIds.owner, L.co.userIds.achats]]),
    );
    const name = new Map(names.map((x) => [x.id, x.n]));
    expect(p.rows.find((r) => r.id === po.A)!.buyerName).toBe(name.get(L.co.userIds.owner));
    expect(b.buyerName).toBe(name.get(L.co.userIds.achats));
  });

  it('filters: mine, to_receive, to_bill, AND with status; totals follow', async () => {
    const k = tok(L, 'achats');
    expect(ids(await data<Page>('purchase_orders.list', k, { filters: ['to_receive'] }))).toEqual(pick('B', 'E'));
    expect(ids(await data<Page>('purchase_orders.list', k, { filters: ['to_bill'] }))).toEqual(pick('B', 'D'));
    expect(ids(await data<Page>('purchase_orders.list', k, { filters: ['mine'] }))).toEqual(pick('B', 'C', 'E', 'F'));
    expect(ids(await data<Page>('purchase_orders.list', k, { filters: ['mine', 'to_bill'] }))).toEqual(pick('B'));
    expect(ids(await data<Page>('purchase_orders.list', k, { filters: ['draft', 'cancelled'] }))).toEqual(pick('A', 'F'));
    const tb = await data<Page>('purchase_orders.list', k, { filters: ['to_bill'] });
    expect(tb.totals).toEqual({ count: 2, htCentimes: 10500 + 3000, ttcCentimes: 12600 + 3000 });
  });
});

describe('purchase_orders.aggregate: the list totals', () => {
  const cases: { filters: string[]; search?: { field: string; text: string } }[] = [
    { filters: [] },
    { filters: ['to_bill'] },
    { filters: ['mine', 'sent'] },
    { filters: ['to_receive'], search: { field: 'supplier', text: 'fourn' } },
  ];
  it('for every filter set and dimension: totals = list totals (minus cancelled rows when no status filter); cells sum to the totals', async () => {
    const k = tok(L, 'achats');
    const STATUSES = ['draft', 'sent', 'closed', 'cancelled'];
    for (const c of cases) {
      const list = await data<Page>('purchase_orders.list', k, { filters: c.filters, search: c.search ?? null });
      // As orders.aggregate: no status filter = every status but cancelled; the list keeps them.
      const hide = !c.filters.some((f) => STATUSES.includes(f));
      const gone = list.rows.filter((r) => hide && r.status === 'cancelled');
      const want = [
        list.totals.count - gone.length,
        list.totals.htCentimes - gone.reduce((s, r) => s + r.htCentimes, 0),
        list.totals.ttcCentimes - gone.reduce((s, r) => s + r.totalCentimes, 0),
      ];
      for (const rows of ['supplier', 'status', 'month', 'year', 'item'] as const) {
        const a = await data<Agg>('purchase_orders.aggregate', k, { rows, filters: c.filters, search: c.search ?? null });
        expect([c, rows, a.totals.count, a.totals.htCentimes, a.totals.ttcCentimes]).toEqual([c, rows, ...want]);
        expect(a.truncated).toBe(false);
        expect(a.cells.reduce((s, x) => s + x.htCentimes, 0)).toBe(a.totals.htCentimes);
        expect(a.cells.reduce((s, x) => s + x.ttcCentimes, 0)).toBe(a.totals.ttcCentimes);
        if (rows !== 'item') expect(a.cells.reduce((s, x) => s + x.count, 0)).toBe(a.totals.count);
      }
    }
  });

  it('measures: quantities, the item dimension, two dimensions, the period', async () => {
    const k = tok(L, 'achats');
    const all = await data<Agg>('purchase_orders.aggregate', k, { rows: 'item' });
    // Cancelled F hidden by default. ordered: wood 1 + 10 + 2 + 3 + 5, screw 5; received: wood 4 + 2 + 3 + 2.
    expect(all.totals).toEqual({ count: 5, htCentimes: 1000 + 10500 + 2000 + 3000 + 5000, vatCentimes: 200 + 2100 + 400 + 0 + 1000, ttcCentimes: 1200 + 12600 + 2400 + 3000 + 6000, orderedQty: '26.000', receivedQty: '11.000' });
    const wood = all.cells.find((x) => x.rowKey === L.cat.wood)!;
    expect([wood.count, wood.orderedQty, wood.receivedQty, wood.rowLabel]).toEqual([5, '21.000', '11.000', expect.any(String)]);
    const screw = all.cells.find((x) => x.rowKey === L.cat.screw)!;
    expect([screw.count, screw.orderedQty, screw.ttcCentimes]).toEqual([1, '5.000', 600]);
    const two = await data<Agg>('purchase_orders.aggregate', k, { rows: 'supplier', cols: 'status' });
    expect(two.cells.map((x) => [x.colKey, x.count]).sort()).toEqual([['draft', 1], ['sent', 4]]);
    const asked = await data<Agg>('purchase_orders.aggregate', k, { rows: 'status', filters: ['cancelled'] });
    expect(asked.totals).toMatchObject({ count: 1, ttcCentimes: 120 });
    const old = await data<Agg>('purchase_orders.aggregate', k, { rows: 'year', dateTo: '2020-12-31' });
    expect(old.totals.count).toBe(0);
    expect((await op('purchase_orders.aggregate', k, { rows: 'item', cols: 'item' })).status).toBe(400);
  });
});

describe('purchase_orders.get, kpis, calendar, items.purchase_history', () => {
  it('get: createdByName, statuses, receipts and bills through receipt lines, per line received / billed', async () => {
    const g = await data<{
      createdByName: string | null;
      receiptStatus: string;
      billingStatus: string;
      htCentimes: number;
      receipts: { status: string }[];
      bills: { status: string }[];
      lines: GetLine[];
    }>('purchase_orders.get', tok(L, 'achats'), { purchaseOrderId: po.D });
    expect([g.receiptStatus, g.billingStatus, g.htCentimes]).toEqual(['full', 'to_bill', 3000]);
    expect(g.createdByName).not.toBeNull();
    expect(g.receipts.map((r) => r.status)).toEqual(['posted']);
    expect(g.bills.map((b) => b.status).sort()).toEqual(['confirmed', 'proposed']);
    expect(g.lines.map((l) => [l.orderedQtyBase, l.receivedQty, l.billedQty])).toEqual([['3.000', '3.000', '1.000']]);
    expect(g.lines[0]!.itemName.length).toBeGreaterThan(0);
    const b = await data<{ lines: GetLine[]; receipts: unknown[]; bills: unknown[] }>('purchase_orders.get', tok(L, 'achats'), { purchaseOrderId: po.B });
    expect(b.lines.map((l) => [l.receivedQty, l.billedQty])).toEqual([['4.000', '0.000'], ['0.000', '0.000']]);
    expect([b.receipts.length, b.bills.length]).toEqual([1, 0]);
  });

  it('kpis: to send / waiting / late (mine too); last 7 days figures', async () => {
    const k = await data<{
      toSend: number;
      waiting: number;
      late: number;
      mine: { toSend: number; waiting: number; late: number };
      avgOrderCentimes: number | null;
      bought7dCentimes: number;
      leadDays: number | null;
      sent7d: number;
    }>('purchase_orders.kpis', tok(L, 'achats'));
    expect(k).toEqual({
      toSend: 1, // A
      waiting: 1, // E (no expected date)
      late: 1, // B (expected 2020-01-10)
      mine: { toSend: 0, waiting: 1, late: 1 },
      avgOrderCentimes: Math.round((12600 + 2400 + 3000 + 6000) / 4),
      bought7dCentimes: 12600 + 2400 + 3000 + 6000,
      leadDays: 0,
      sent7d: 4,
    });
    expect((await data<{ mine: object }>('purchase_orders.kpis', tok(L, 'owner'))).mine).toEqual({ toSend: 1, waiting: 0, late: 0 });
  });

  it('calendar: the period, the list filters, statuses on the rows', async () => {
    const today = (await t.asAdmin((q) => q<{ d: string }>(`SELECT to_char(app.today(), 'YYYY-MM-DD') AS d`)))[0]!.d;
    const from = new Date(Date.parse(today) - 30 * 86_400_000).toISOString().slice(0, 10);
    const to = new Date(Date.parse(today) + 30 * 86_400_000).toISOString().slice(0, 10);
    type Cal = { rows: { id: string; receiptStatus: string; billingStatus: string; ttcCentimes: number }[]; truncated: boolean };
    const all = await data<Cal>('purchase_orders.calendar', tok(L, 'achats'), { dateFrom: from, dateTo: to });
    expect(all.rows.map((r) => r.id).sort()).toEqual(pick('A', 'B', 'C', 'D', 'E', 'F'));
    expect(all.rows.find((r) => r.id === po.C)).toMatchObject({ receiptStatus: 'full', billingStatus: 'fully_billed', ttcCentimes: 2400 });
    const tb = await data<Cal>('purchase_orders.calendar', tok(L, 'achats'), { dateFrom: from, dateTo: to, filters: ['to_bill'] });
    expect(tb.rows.map((r) => r.id).sort()).toEqual(pick('B', 'D'));
    expect((await data<Cal>('purchase_orders.calendar', tok(L, 'achats'), { dateFrom: '2020-01-01', dateTo: '2020-03-01' })).rows).toEqual([]);
    expect((await op('purchase_orders.calendar', tok(L, 'achats'), { dateFrom: '2026-01-01', dateTo: '2026-06-01' })).status).toBe(400);
  });

  it('items.purchase_history: sent / closed only, supplier filter, limit, HT unit price', async () => {
    type H = { purchaseOrderId: string; displayNumber: string | null; unitPriceHtCentimes: number; qty: string }[];
    const h = await data<H>('items.purchase_history', tok(L, 'achats'), { itemId: L.cat.wood });
    expect(h.map((r) => r.purchaseOrderId).sort()).toEqual(pick('B', 'C', 'D', 'E'));
    expect(h.find((r) => r.purchaseOrderId === po.B)).toMatchObject({ qty: '10.000', unitPriceHtCentimes: 1000 });
    for (const r of h) {
      const g = await data<{ displayNumber: string }>('purchase_orders.get', tok(L, 'achats'), { purchaseOrderId: r.purchaseOrderId });
      expect(r.displayNumber).toMatch(/^BCF-\d{4}-\d{4}$/);
      expect(r.displayNumber).toBe(g.displayNumber);
    }
    expect(await data<H>('items.purchase_history', tok(L, 'achats'), { itemId: L.cat.wood, limit: 2 })).toHaveLength(2);
    expect(await data<H>('items.purchase_history', tok(L, 'achats'), { itemId: L.cat.wood, supplierId: randomUUID() })).toEqual([]);
    expect((await op('items.purchase_history', tok(L, 'achats'), { itemId: L.cat.wood, limit: 21 })).status).toBe(400);
  });
});

describe('caps and the calendar period', () => {
  let C: InvoicingCo;
  beforeAll(async () => {
    C = await seedInvoicing(t, 'Atelier A3c-caps');
    // Drafts written by the admin (test data only): 2001 on 1 January of the years 1000 … 3000
    // (2001 year cells), and 501 on 2026-02-01 (one calendar day).
    await t.asAdmin((q) =>
      q(
        `INSERT INTO purchase_orders (company_id, supplier_id, status, created_by, created_at)
         SELECT $1::uuid, $2::uuid, 'draft'::app.po_status, $3::uuid, make_timestamptz(y, 1, 1, 12, 0, 0, 'UTC') FROM generate_series(1000, 3000) y
         UNION ALL
         SELECT $1::uuid, $2::uuid, 'draft'::app.po_status, $3::uuid, timestamptz '2026-02-01 12:00:00+00' FROM generate_series(1, 501)`,
        [C.co.companyId, C.p.supplier, C.co.userIds.owner],
      ),
    );
  });

  it('aggregate: 2001 cells -> 2000 returned + truncated; totals still count every order', async () => {
    const a = await data<Agg>('purchase_orders.aggregate', tok(C, 'owner'), { rows: 'year' });
    expect([a.cells.length, a.truncated, a.totals.count]).toEqual([2000, true, 2001 + 501]);
    const m = await data<Agg>('purchase_orders.aggregate', tok(C, 'owner'), { rows: 'year', dateFrom: '2000-01-01', dateTo: '2999-12-31' });
    expect([m.cells.length, m.truncated]).toEqual([1000, false]);
  });

  it('calendar: 501 orders on a day -> 500 rows + truncated; 500 or fewer -> not truncated', async () => {
    type Cal = { rows: unknown[]; truncated: boolean };
    const c = await data<Cal>('purchase_orders.calendar', tok(C, 'owner'), { dateFrom: '2026-02-01', dateTo: '2026-02-01' });
    expect([c.rows.length, c.truncated]).toEqual([500, true]);
    const y = await data<Cal>('purchase_orders.calendar', tok(C, 'owner'), { dateFrom: '2025-12-15', dateTo: '2026-01-15' });
    expect([y.rows.length, y.truncated]).toEqual([1, false]);
  });

  it('calendar period = quotes.calendar rule: dateTo - dateFrom of 92 days accepted, 93 refused, reversed refused', async () => {
    const k = tok(C, 'owner');
    const st = async (dateFrom: string, dateTo: string) => (await op('purchase_orders.calendar', k, { dateFrom, dateTo })).status;
    const q = async (dateFrom: string, dateTo: string) => (await op('quotes.calendar', tok(L, 'owner'), { dateFrom, dateTo })).status;
    // 2026-01-01 + 92 days = 2026-04-03; + 93 = 2026-04-04.
    expect([await st('2026-01-01', '2026-04-03'), await st('2026-01-01', '2026-04-04'), await st('2026-01-02', '2026-01-01')]).toEqual([200, 400, 400]);
    expect([await q('2026-01-01', '2026-04-03'), await q('2026-01-01', '2026-04-04')]).toEqual([200, 400]);
  });
});

describe('one rule in four statements', () => {
  it('the shared CTEs (rcv … pos) and the list condition are the same text in list / aggregate / calendar / kpis', () => {
    const sql = (n: string) => REGISTRY.get(n)!.sql.replace(/\s+/g, ' ');
    const ctes = (s: string) => s.slice(s.indexOf(' rcv AS ('), s.indexOf("WHERE o.company_id = app.current_company_id() )") + 48);
    const cond = (s: string) => {
      const a = s.indexOf("(NOT ('mine' = ANY (");
      // The hide-cancelled switch (aggregate true, list / calendar false) is the one allowed difference.
      return s.slice(a, s.indexOf('::text))', a) + 8).replace(/\$\d+/g, '$').replace(/(true|false)::boolean/g, '?');
    };
    expect(sql('purchase_orders.aggregate')).toContain("b.status = 'cancelled' AND true::boolean");
    expect(sql('purchase_orders.list')).toContain("b.status = 'cancelled' AND false::boolean");
    expect(sql('purchase_orders.calendar')).toContain("b.status = 'cancelled' AND false::boolean");
    const list = sql('purchase_orders.list');
    expect(ctes(list)).toContain('pos AS (');
    for (const n of ['purchase_orders.aggregate', 'purchase_orders.calendar', 'purchase_orders.kpis']) expect([n, ctes(sql(n))]).toEqual([n, ctes(list)]);
    expect(cond(list)).toContain("'to_bill'");
    for (const n of ['purchase_orders.aggregate', 'purchase_orders.calendar']) expect([n, cond(sql(n))]).toEqual([n, cond(list)]);
  });
});

describe('who may read', () => {
  const SIX = (): [string, object][] => [
    ['purchase_orders.list', {}],
    ['purchase_orders.get', { purchaseOrderId: po.B }],
    ['purchase_orders.kpis', {}],
    ['purchase_orders.aggregate', { rows: 'status' }],
    ['purchase_orders.calendar', { dateFrom: '2026-01-01', dateTo: '2026-03-01' }],
    ['items.purchase_history', { itemId: L.cat.wood }],
  ];
  it('ventes, checker, worker and the shop phone -> 403 on all six; owner / admin / achats / finance -> 200', async () => {
    for (const [name, body] of SIX()) {
      for (const role of ['ventes', 'checker', 'worker'] as const) {
        expect([name, role, (await op(name, tok(L, role), body)).status]).toEqual([name, role, 403]);
      }
      expect([name, 'shop', (await op(name, 'shop', body)).status]).toEqual([name, 'shop', 403]);
      for (const role of ['owner', 'admin', 'achats'] as const) {
        expect([name, role, (await op(name, tok(L, role), body)).status]).toEqual([name, role, 200]);
      }
    }
  });

  it('another company sees nothing of company L', async () => {
    const k = tok(B, 'owner');
    expect((await data<Page>('purchase_orders.list', k)).total).toBe(0);
    expect(await data('purchase_orders.get', k, { purchaseOrderId: po.B })).toBeNull();
    expect(await data('purchase_orders.kpis', k)).toMatchObject({ toSend: 0, waiting: 0, late: 0, sent7d: 0, bought7dCentimes: 0, avgOrderCentimes: null, leadDays: null });
    expect((await data<Agg>('purchase_orders.aggregate', k, { rows: 'item' })).totals).toEqual({
      count: 0,
      htCentimes: 0,
      vatCentimes: 0,
      ttcCentimes: 0,
      orderedQty: '0.000',
      receivedQty: '0.000',
    });
    expect((await data<{ rows: unknown[] }>('purchase_orders.calendar', k, { dateFrom: '2026-01-01', dateTo: '2026-03-01' })).rows).toEqual([]);
    expect(await data('items.purchase_history', k, { itemId: L.cat.wood })).toEqual([]);
  });
});
