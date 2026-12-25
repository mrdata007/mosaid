// Issue #281 (1340): a manufactured item's cost / value never leaves the database on an AI channel. A produced item
// enters stock at materials + labour, so its stock value, unit cost (CMUP), catalogue cost or the value of its
// movements gives the runs' labour back (output value - materials; / minutes = an hourly rate; on a single-worker run,
// the worker's wage). Lead rule 2026-12-02: aggregate labour is pay data. Each op runs through the executor with the AI
// marker (deps.aiChannel: app.ai_channel = '1', what MCP, voice and text chat set), so the RAW op output is checked,
// before any tool-host filter (api/src/mcp/tools-read.ts hideMfgCosts stays as a second layer).
//
// Scene: 20 WOOD bought at 100 DH (CMUP 10 000); run 1 of product P (makes CHAIR): E1 60 min at 60 DH/h + E2 30 min at
// 40 DH/h (labour 8 000), 4 WOOD used (40 000), closed with 2 CHAIR -> 48 000 (24 000 / chair). CHAIR has a catalogue
// cost. Run 2 of P uses 1 CHAIR as a component (a produced component's usage value).
//   - AI channel (owner, every right): items.get / stock.items / stock.moves / runs.get show no value, unit cost or
//     catalogue cost of CHAIR; WOOD (purchased, never produced) keeps its value and unit cost (a purchase price is not
//     pay data: decision for #281).
//   - Web (owner, finance): every cost as before.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import { runOp, type ExecDeps } from '../src/executor.js';
import { REGISTRY } from '../src/registry/index.js';
import { fakeSessions, poolFor } from './helpers.js';

let t: TestDb;
let W: InvoicingCo;
let pool: DbPool;
let web: ExecDeps;
let ai: ExecDeps;
let run1 = '';
let run2 = '';

type Item = { id: string; valueCentimes?: number | null; unitCostCentimes?: number | null; costCentimes?: number | null };
type Page<T> = { rows: T[] };
type Move = { itemId: string; type: string; valueCentimes: number | null };
type Run = { outputValueCentimes: number | null; labourCentimes: number | null; usages: { itemId: string; valueCentimes: number | null }[] };

async function op<T>(deps: ExecDeps, name: string, token: string, input: unknown): Promise<T> {
  const e = REGISTRY.get(name)!;
  return (await runOp(deps, e, token, e.op.input.parse(input))) as T;
}
const list = { filters: [], search: null, offset: 0, limit: 80 };
const stockItems = (deps: ExecDeps, token = 'owner') => op<Page<Item>>(deps, 'stock.items', token, list);
const moves = (deps: ExecDeps, token = 'owner') => op<Page<Move>>(deps, 'stock.moves', token, list);
const byId = <T extends { id: string }>(rows: T[], id: string): T => rows.find((r) => r.id === id)!;

beforeAll(async () => {
  t = await createTestDb();
  W = await seedInvoicing(t, 'Atelier Couts IA (test)');
  pool = poolFor(t, 2);
  const shopUser = (await t.asUser(W.as('owner'), (q) =>
    q<{ id: string }>(`SELECT app.create_shop_account('Atelier', $1)::text AS id`, [W.co.roleIds.worker])))[0]!.id;
  const sessions = fakeSessions({
    owner: { userId: W.co.userIds.owner, companyId: W.co.companyId, deviceId: W.co.deviceId, pinVerifiedAt: new Date() },
    finance: { userId: W.co.userIds.finance, companyId: W.co.companyId, deviceId: W.co.deviceId, pinVerifiedAt: new Date() },
    production: { userId: W.co.userIds.production, companyId: W.co.companyId, deviceId: W.co.deviceId, pinVerifiedAt: new Date() },
    shop: { userId: shopUser, companyId: W.co.companyId, deviceId: W.co.deviceId, isShop: true },
  });
  web = { pool, sessions, now: () => new Date() };
  ai = { ...web, aiChannel: true };

  await t.asUser(W.as('owner'), (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 20, 200000, 'test', NULL)`, [W.cat.wood, W.cat.warehouse]));
  await t.asAdmin((q) => q('INSERT INTO item_catalog_costs (company_id, item_id, cost_centimes) VALUES ($1, $2, 23500)',
    [W.co.companyId, W.chair]));

  const t0 = Date.now() - 3 * 3600_000;
  const at = (m: number) => new Date(t0 + m * 60_000).toISOString();
  run1 = (await op<{ id: string }>(web, 'runs.create', 'production', { clientEventId: randomUUID(), productId: W.prod.product, quantity: 2 })).id;
  const rec = (name: string, input: object) => op(web, name, 'shop', { clientEventId: randomUUID(), runId: run1, ...input });
  await rec('steps.record', { stepId: W.prod.s1, employeeId: W.prod.e1, kind: 'start', deviceAt: at(0) });
  await rec('steps.done', { stepId: W.prod.s1, employeeId: W.prod.e1, deviceAt: at(60) });
  await rec('steps.record', { stepId: W.prod.s2, employeeId: W.prod.e2, kind: 'start', deviceAt: at(60) });
  await rec('steps.done', { stepId: W.prod.s2, employeeId: W.prod.e2, deviceAt: at(90) });
  const pending = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM step_events WHERE run_id = $1 AND needs_check', [run1]));
  for (const ev of pending) await op(web, 'steps.decide', 'production', { eventId: ev.id, accept: true });
  const use = async (runId: string, itemId: string, qty: number) => {
    const { id } = await op<{ id: string }>(web, 'usages.propose', 'shop', {
      clientEventId: randomUUID(), runId, itemId, unitId: W.cat.piece, qty, direction: 'used', employeeId: W.prod.e1 });
    await op(web, 'usages.confirm', 'production', { usageId: id });
  };
  await use(run1, W.cat.wood, 4);
  await op(web, 'runs.close', 'production', { runId: run1, outputQty: 2 });

  // Run 2 uses one CHAIR (a produced component) and stays open.
  run2 = (await op<{ id: string }>(web, 'runs.create', 'production', { clientEventId: randomUUID(), productId: W.prod.product, quantity: 1 })).id;
  await use(run2, W.chair, 1);
}, 300_000);

afterAll(async () => {
  await pool?.end();
  await t?.db.close();
});

describe('#281 control: humans with the rights still see every cost (web session)', () => {
  it('owner and finance: CHAIR value 24 000 left (one used by run 2), unit cost 24 000, catalogue cost 23 500; WOOD 160 000 / 10 000', async () => {
    for (const who of ['owner', 'finance']) {
      expect(await op<Item>(web, 'items.get', who, { itemId: W.chair }))
        .toMatchObject({ valueCentimes: 24000, unitCostCentimes: 24000, costCentimes: 23500 });
      const rows = (await stockItems(web, who)).rows;
      expect(byId(rows, W.chair)).toMatchObject({ valueCentimes: 24000, unitCostCentimes: 24000 });
      expect(byId(rows, W.cat.wood)).toMatchObject({ valueCentimes: 160000, unitCostCentimes: 10000 });
    }
  });

  it('owner: the CHAIR output move is valued 48 000; run 1 output value and labour; run 2 CHAIR usage -24 000', async () => {
    const m = (await moves(web)).rows;
    expect(m.find((r) => r.itemId === W.chair && r.type === 'production_output')!.valueCentimes).toBe(48000);
    expect((await op<Run>(web, 'runs.get', 'owner', { runId: run1 }))).toMatchObject({ outputValueCentimes: 48000, labourCentimes: 8000 });
    const r2 = await op<Run>(web, 'runs.get', 'owner', { runId: run2 });
    expect(r2.usages.find((u) => u.itemId === W.chair)!.valueCentimes).toBe(-24000);
  });
});

describe('#281 AI channel (owner, every right): no cost or value of a manufactured item; purchased items unchanged', () => {
  it('items.get: CHAIR value, unit cost and catalogue cost null; WOOD keeps value and unit cost', async () => {
    const chair = await op<Item>(ai, 'items.get', 'owner', { itemId: W.chair });
    expect(chair).toMatchObject({ id: W.chair, qtyBase: '1.000' });
    expect(chair.valueCentimes ?? null).toBeNull();
    expect(chair.unitCostCentimes ?? null).toBeNull();
    expect(chair.costCentimes ?? null).toBeNull();
    expect(await op<Item>(ai, 'items.get', 'owner', { itemId: W.cat.wood }))
      .toMatchObject({ valueCentimes: 160000, unitCostCentimes: 10000 });
  });

  it('stock.items: the CHAIR row has no value / unit cost; WOOD row keeps them', async () => {
    const rows = (await stockItems(ai)).rows;
    expect(byId(rows, W.chair).valueCentimes ?? null).toBeNull();
    expect(byId(rows, W.chair).unitCostCentimes ?? null).toBeNull();
    expect(byId(rows, W.cat.wood)).toMatchObject({ valueCentimes: 160000, unitCostCentimes: 10000 });
  });

  it('stock.moves: every CHAIR move (output, usage) without a value; WOOD moves keep theirs', async () => {
    const m = (await moves(ai)).rows;
    const chair = m.filter((r) => r.itemId === W.chair);
    expect(chair.length).toBeGreaterThanOrEqual(2);
    expect(chair.map((r) => r.valueCentimes ?? null)).toEqual(chair.map(() => null));
    const wood = m.filter((r) => r.itemId === W.cat.wood);
    expect(wood.find((r) => r.type === 'opening')!.valueCentimes).toBe(200000);
    expect(wood.find((r) => r.type === 'issue_production')!.valueCentimes).toBe(-40000);
  });

  it('runs.get: output value and labour null (1136); a produced component\'s usage value null; WOOD usage value kept', async () => {
    const r1 = await op<Run>(ai, 'runs.get', 'owner', { runId: run1 });
    expect(r1.outputValueCentimes).toBeNull();
    expect(r1.labourCentimes).toBeNull();
    expect(r1.usages.find((u) => u.itemId === W.cat.wood)!.valueCentimes).toBe(-40000);
    const r2 = await op<Run>(ai, 'runs.get', 'owner', { runId: run2 });
    expect(r2.usages.find((u) => u.itemId === W.chair)!.valueCentimes ?? null).toBeNull();
  });

  it('the helper: produced items on the AI channel, none on the web session', async () => {
    const hidden = (aiMarker: boolean) => t.asUser(W.as('owner'), async (q) => {
      if (aiMarker) await q("SET LOCAL app.ai_channel = '1'");
      return (await q<{ id: string }>('SELECT x::text AS id FROM app.ai_cost_hidden_items() x')).map((r) => r.id);
    });
    expect(await hidden(true)).toContain(W.chair);
    expect(await hidden(true)).not.toContain(W.cat.wood);
    expect(await hidden(false)).toEqual([]);
  });
});
