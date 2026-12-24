// The offline engine without a browser: a server that can be cut, a store in memory, one or two people on a phone.
import { attendanceSheetGet, itemsList, siteRequestsDraft, siteStockCount, siteStockUse, stockCountsLines, stockCountsSaveLines, stockOnHand, stockTransfer, type OpDef, type OpInput } from '@erp/contract';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ApiClient } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { createEngine, KEEPABLE, type Engine } from '../engine';
import { copyOf, KEEP_MS, READS } from '../policy';
import { memoryStore, type OfflineStore } from '../store';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STORE = id(1);
const DEPOT = id(2);
const SITE = id(3);
const CEMENT = id(4);
const row = (qty: string, itemId = CEMENT, locationId = STORE) => ({ itemId, itemName: 'Ciment', itemCode: 'CIM', locationId, batchId: null, batchNumber: null, expiryDate: null, qtyBase: qty, unitCode: 'sac', valueCentimes: 125000 });
const stockInput = { filters: ['in_stock' as const], sort: { field: 'item' as const, dir: 'asc' as const }, groupBy: null, search: null, groupKey: null, offset: 0, limit: 80, locationId: STORE };

let store: OfflineStore;
let engine: Engine;
let cut = false;
let clock = Date.parse('2026-12-24T09:00:00Z');
let calls: { op: string; input: Record<string, unknown> }[] = [];
let answer: (op: string, input: Record<string, unknown>) => unknown = () => ({ ok: true });
let news: { sent: number; refused: number }[] = [];

const server: ApiClient = {
  callOp: async (op: OpDef, input: unknown) => {
    if (cut) throw new ApiFailure(0, 'network');
    calls.push({ op: op.name, input: input as Record<string, unknown> });
    return answer(op.name, input as Record<string, unknown>) as never;
  },
} as unknown as ApiClient;

const make = (over: Partial<Parameters<typeof createEngine>[0]> = {}) =>
  createEngine({ store, background: server, online: () => true, now: () => clock, slowMs: 30, sendMs: 30, onNews: (n) => news.push(n), ...over });
const read = <T extends OpDef>(op: T, input: OpInput<T>) => engine.through(op.name, op.input.parse(input), () => server.callOp(op, input));
const use = (n: number, event = crypto.randomUUID()) =>
  engine.send(server, siteStockUse, { clientEventId: event, projectId: SITE, itemId: CEMENT, batchId: null, qtyBase: n }, { kind: 'use', title: 'Ciment', path: '/', locationId: STORE, seen: '10.000' });
const count = (n: number, seen = '10.000') =>
  engine.send(server, siteStockCount, { clientEventId: crypto.randomUUID(), projectId: SITE, itemId: CEMENT, batchId: null, countedQtyBase: n }, { kind: 'count', title: 'Ciment', path: '/', locationId: STORE, seen, key: 'count:cement' });
const line = (n: number, seen: string | null) =>
  engine.send(server, stockCountsSaveLines, { countId: id(8), lines: [{ lineId: id(9), countedQtyBase: n }] }, { kind: 'line', title: 'Ciment', path: '/', seen, key: 'line:9' });

beforeEach(async () => {
  store = memoryStore();
  cut = false;
  calls = [];
  news = [];
  clock = Date.parse('2026-12-24T09:00:00Z');
  answer = (op) => (op === stockOnHand.name ? { rows: [row('10.000')], total: 1, groups: [], totals: null } : { movementId: id(50), transferId: id(51) });
  engine = make();
  await engine.start({ key: 'ali', name: 'Ali' }, { copies: true, unconfirmed: false });
});

describe('reads', () => {
  it('answers from the copy when nothing answers, without the money', async () => {
    await read(stockOnHand, stockInput);
    cut = true;
    const page = await read(stockOnHand, stockInput);
    expect(page.rows[0]!.qtyBase).toBe('10.000');
    expect(JSON.stringify(await store.all('copies'))).not.toContain('125000');
    expect(engine.state().reachable).toBe(false);
  });
  it('answers from the copy when the server is too slow, and never keeps a read that is not listed', async () => {
    await read(stockOnHand, stockInput);
    const page = await engine.through(stockOnHand.name, stockOnHand.input.parse(stockInput), () => new Promise<{ rows: unknown[] }>(() => undefined));
    expect(page.rows).toHaveLength(1);
    await engine.through('invoices.list', {}, async () => ({ rows: [] }));
    expect((await store.all<{ op: string }>('copies')).map((c) => c.op)).toEqual([stockOnHand.name]);
    cut = true;
    await expect(engine.through('invoices.list', {}, () => server.callOp(itemsList, {}))).rejects.toMatchObject({ code: 'network' });
  });
  it('a refusal of the server is never hidden by a copy', async () => {
    await read(stockOnHand, stockInput);
    answer = () => {
      throw new ApiFailure(403, 'forbidden_role');
    };
    await expect(read(stockOnHand, stockInput)).rejects.toMatchObject({ status: 403 });
  });
  it('a copy older than seven days is not shown, and prune erases it', async () => {
    await read(stockOnHand, stockInput);
    clock += KEEP_MS + 1;
    cut = true;
    await expect(read(stockOnHand, stockInput)).rejects.toMatchObject({ code: 'network' });
    await engine.prune();
    expect(await store.all('copies')).toEqual([]);
  });
  it('answers another page, the lots of an item and a day never opened from what was read ahead', async () => {
    await engine.saveWhole(stockOnHand.name, STORE, [row('10.000'), row('4.000', id(5))]);
    await engine.save(attendanceSheetGet.name, { projectId: SITE, workDate: '2026-12-23' }, { projectId: SITE, workDate: '2026-12-23', sheet: { id: id(7) }, days: [{}], roster: [{ employeeId: id(6) }], proposals: [] });
    cut = true;
    expect((await read(stockOnHand, { ...stockInput, offset: 1, limit: 1 })).rows[0]!.itemId).toBe(id(5));
    expect((await read(stockOnHand, { ...stockInput, groupBy: 'item', groupKey: { value: CEMENT } })).total).toBe(1);
    const sheet = await read(attendanceSheetGet, { projectId: SITE, workDate: '2026-12-24' });
    expect(sheet).toMatchObject({ workDate: '2026-12-24', sheet: null, days: [], roster: [{ employeeId: id(6) }] });
  });
  it('searches and filters a count sheet', async () => {
    const l = (n: number, name: string, counted: string | null) => ({ id: id(n), itemName: name, itemCode: `C${n}`, batchNumber: null, expectedQtyBase: '5.000', countedQtyBase: counted, differenceQtyBase: counted === null ? null : '0.000' });
    await engine.saveWhole(stockCountsLines.name, id(8), [l(9, 'Câble électrique', null), l(10, 'Vis', '5.000')]);
    cut = true;
    const ask = (search: string | null, filter: 'all' | 'todo' | 'counted') => read(stockCountsLines, { countId: id(8), search, filter, offset: 0, limit: 40 });
    expect((await ask('cable', 'all')).rows.map((r) => r.id)).toEqual([id(9)]);
    expect((await ask(null, 'counted')).rows.map((r) => r.id)).toEqual([id(10)]);
  });
});

describe('work kept on the phone', () => {
  it('is kept, shows in the quantities, then leaves in order with its first event id, once', async () => {
    await read(stockOnHand, stockInput);
    cut = true;
    const event = crypto.randomUUID();
    expect(await use(3, event)).toEqual({ kept: true });
    expect(await count(6, '7.000')).toEqual({ kept: true });
    expect((await read(stockOnHand, stockInput)).rows[0]!.qtyBase).toBe('6.000');
    cut = false;
    calls = [];
    await Promise.all([engine.flush(), engine.flush()]);
    expect(calls.map((c) => c.op)).toEqual([siteStockUse.name, siteStockCount.name]);
    expect(calls[0]!.input).toMatchObject({ clientEventId: event, qtyBase: 3 });
    expect(calls[1]!.input).toMatchObject({ countedQtyBase: 6, seenQtyBase: 7 });
    expect(engine.state().kept).toEqual([]);
    expect(news.at(-1)).toEqual({ sent: 2, refused: 0 });
  });
  it('sends at once with a connection, without the seen quantity', async () => {
    expect(await count(6)).toMatchObject({ kept: false });
    expect(calls[0]!.input).not.toHaveProperty('seenQtyBase');
  });
  it('a send without an answer is kept with the same event id', async () => {
    const event = crypto.randomUUID();
    engine = make({ background: { callOp: (_o: unknown, _i: unknown, s: AbortSignal) => new Promise((_, no) => s.addEventListener('abort', () => no(new ApiFailure(0, 'network', undefined, 'cancelled')))) } as unknown as ApiClient });
    await engine.start({ key: 'ali', name: 'Ali' }, { copies: true, unconfirmed: false });
    expect(await use(3, event)).toEqual({ kept: true });
    expect(engine.state().kept[0]).toMatchObject({ input: { clientEventId: event }, tried: true });
  });
  it('a refusal online stays on the screen, as before', async () => {
    answer = () => {
      throw new ApiFailure(409, 'insufficient_stock');
    };
    await expect(use(99)).rejects.toMatchObject({ code: 'insufficient_stock' });
    expect(engine.state().kept).toEqual([]);
  });
  it('a refusal later waits for a decision and does not stop the rest; "keep my figure" drops the check', async () => {
    cut = true;
    await count(6);
    await use(1);
    cut = false;
    answer = (op, input) => {
      if (op === siteStockCount.name && 'seenQtyBase' in input) throw new ApiFailure(409, 'stale');
      return { movementId: id(50) };
    };
    await engine.flush();
    expect(engine.state().kept.map((k) => [k.op, k.status, k.code])).toEqual([[siteStockCount.name, 'check', 'stale']]);
    await engine.resend(server, engine.state().kept[0]!.id, true);
    expect(engine.state().kept).toEqual([]);
  });
  it('counting again replaces the refused count', async () => {
    cut = true;
    await count(6);
    cut = false;
    answer = () => {
      throw new ApiFailure(409, 'stale');
    };
    await engine.flush();
    expect(engine.state().kept).toHaveLength(1);
    cut = true;
    await engine.probe();
    await count(8, '9.000');
    expect(engine.state().kept.map((k) => [k.status, k.input.countedQtyBase])).toEqual([['waiting', 8]]);
  });
  it('one line typed several times is one entry, compared with the first figure seen', async () => {
    engine = make({ online: () => false });
    await engine.start({ key: 'ali', name: 'Ali' }, { copies: true, unconfirmed: false });
    await line(1, null);
    await line(12, '1.000');
    expect(engine.state().kept.map((k) => k.input.lines)).toEqual([[{ lineId: id(9), countedQtyBase: 12, seenCountedQtyBase: null }]]);
  });
  it('nothing is merged into a line that may already be written', async () => {
    cut = true;
    await line(1, null);
    await line(12, '1.000');
    expect(engine.state().kept).toHaveLength(2);
    cut = false;
    await engine.flush();
    expect(calls.map((c) => (c.input.lines as { seenCountedQtyBase: number | null }[])[0]!.seenCountedQtyBase)).toEqual([null, 1]);
  });
  it('a server error is tried again, and after five the person decides', async () => {
    cut = true;
    await use(1);
    cut = false;
    answer = () => {
      throw new ApiFailure(500, 'internal');
    };
    for (let i = 0; i < 4; i++) await engine.flush();
    expect(engine.state().kept[0]!.status).toBe('waiting');
    await engine.flush();
    expect(engine.state().kept[0]!.status).toBe('check');
  });
  it('signed out or paused: the work waits', async () => {
    cut = true;
    await use(1);
    cut = false;
    for (const [status, code] of [[401, 'no_session'], [403, 'account_read_only'], [429, 'rate_limited']] as const) {
      answer = () => {
        throw new ApiFailure(status, code);
      };
      await engine.flush();
      expect(engine.state().kept[0]!.status).toBe('waiting');
    }
  });
  it("another person neither sends nor deletes it, and finds none of the first one's copies", async () => {
    await read(stockOnHand, stockInput);
    cut = true;
    await use(1);
    await engine.forget();
    cut = false;
    calls = [];
    await engine.start({ key: 'sara', name: 'Sara' }, { copies: true, unconfirmed: false });
    await engine.flush();
    await engine.discard(engine.state().kept[0]!.id);
    expect(calls).toEqual([]);
    expect(engine.state().kept).toMatchObject([{ who: 'ali', whoName: 'Ali' }]);
    expect(await store.all('copies')).toEqual([]);
    await engine.start({ key: 'ali', name: 'Ali' }, { copies: true, unconfirmed: false });
    await engine.flush();
    expect(engine.state().kept).toEqual([]);
  });
  it('opened without a connection: everything is kept until the server said who it is', async () => {
    await engine.start({ key: 'ali', name: 'Ali' }, { copies: true, unconfirmed: true });
    expect(await use(1)).toEqual({ kept: true });
    await engine.flush();
    expect(calls).toEqual([]);
  });
  it('a shared phone keeps the work, not the copies; switched off, nothing new is kept', async () => {
    await engine.start({ key: 'ali', name: 'Ali' }, { copies: false, unconfirmed: false });
    await read(stockOnHand, stockInput);
    expect(await store.all('copies')).toEqual([]);
    cut = true;
    expect(await use(1)).toEqual({ kept: true });
    await engine.start({ key: 'ali', name: 'Ali' }, { copies: false, unconfirmed: false, keeps: false });
    await expect(use(1)).rejects.toMatchObject({ code: 'network' });
  });
  it('a full phone says so: the form stays with the network error', async () => {
    cut = true;
    store.put = () => Promise.reject(new Error('full'));
    await expect(use(1)).rejects.toMatchObject({ code: 'network' });
  });
  it('a request and a transfer are kept too', async () => {
    cut = true;
    await engine.send(server, siteRequestsDraft, { clientEventId: crypto.randomUUID(), projectId: SITE, neededOn: null, note: '', lines: [{ itemId: null, text: 'Sable', qty: 2, unitId: null, photoPath: null }] } as OpInput<typeof siteRequestsDraft>, { kind: 'request', title: 'Sable', path: '/' });
    await engine.send(server, stockTransfer, { clientEventId: crypto.randomUUID(), itemId: CEMENT, fromLocationId: DEPOT, toLocationId: STORE, batchId: null, qtyBase: 4 }, { kind: 'transfer', title: 'Ciment', path: '/' });
    cut = false;
    await read(stockOnHand, stockInput);
    await engine.flush();
    expect(engine.state().kept).toEqual([]);
  });
});

describe('what may be kept', () => {
  it('no listed read keeps an amount, and only these six writes wait', () => {
    expect(copyOf(stockOnHand.name, { rows: [row('1')], totals: { valueCentimes: 5 } })).toMatchObject({ rows: [{ valueCentimes: null }], totals: { valueCentimes: null } });
    expect(copyOf('plan.status', { state: 'active', access: 'full', daysLeft: 3, isOwner: true, subscriptionPayment: { paymentRef: 'X' } })).toEqual({ state: 'active', access: 'full', daysLeft: null, trialEndsOn: null, isOwner: true });
    for (const name of READS.keys()) expect(name).not.toMatch(/invoice|quote|payroll|payment|purchase|bank|customers|suppliers/);
    expect([...KEEPABLE.keys()].sort()).toEqual(['site_requests.draft', 'site_stock.count', 'site_stock.use', 'stock.transfer', 'stock.transfer_batch', 'stock_counts.save_lines']);
  });
  it('no other money field in the answers of the listed reads', () => {
    // a name like "price", "amount" or "salary" that does not end in Centimes would slip through noMoney
    const names = (schema: unknown, seen = new Set<unknown>()): string[] => {
      if (typeof schema !== 'object' || schema === null || seen.has(schema)) return [];
      seen.add(schema);
      const def = (schema as { _zod?: { def: Record<string, unknown> } })._zod?.def;
      if (!def) return Array.isArray(schema) ? schema.flatMap((x) => names(x, seen)) : [];
      const shape = (def.shape ?? {}) as Record<string, unknown>;
      return [...Object.keys(shape), ...[...Object.values(shape), ...Object.values(def)].flatMap((x) => names(x, seen))];
    };
    expect(copyOf('items.list', [{ id: CEMENT, saleVatRateBp: 2000 }])).toEqual([{ id: CEMENT, saleVatRateBp: null }]);
    const left: [string, string][] = [];
    for (const { op } of READS.values()) {
      if (op.name === 'plan.status') continue; // rebuilt from five named fields (policy.ts)
      const all = names(op.output);
      for (const n of all) if (/price|amount|salary|wage|pay|cost|value|ttc|rate/i.test(n) && !/centimes$/i.test(n)) left.push([op.name, n]);
    }
    // emptied by its rule; the four others are a word, a number of lines and two yes / no
    expect(left.map((x) => x.join('.'))).toEqual(['items.list.saleVatRateBp', 'stock_counts.get.costBasis', 'stock_counts.get.zeroCostCounted', 'stock_counts.get.costFlagged', 'stock_counts.lines.costFlagged']);
    expect(names(stockOnHand.output)).toContain('qtyBase');
  });
});
