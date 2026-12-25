// Issue #344 (1450): the finance alert A4_stock stores a manufactured item's loss value next to its loss quantity
// (value / quantity = the item's unit cost, which carries the runs' labour). On an AI channel (app.ai_channel = '1', or a
// connector device) the alert projection, the visibility check and the overflow count must not show it, for the items
// app.ai_cost_hidden_items() hides (1340: every produced item). The owner on a web session still sees every figure.
//
// Scene (alerts recorded as the nightly engine does, with finance._record_alert):
//   SCREW is made (a product points at it, no run yet), WOOD is only bought.
//   M1  SCREW, quantity AND value triggers, loss value 777 700 centimes, 15 %   (stored severity 'high')
//   M2  SCREW, value trigger only (quantity 1 %), loss value 555 500 centimes   (existence = a lower bound of the value)
//   P1  WOOD, quantity AND value triggers, 200 000 centimes                      (purchased: unchanged on AI)
//   12 value-only WOOD alerts on another night: 10 rows + 2 overflow (value-only extras, not quantity ones)
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, type SeededCatalog, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { expectNoMoney } from '../../api/test/helpers/no-money.js';

let t: TestDb;
let A: SeededCompany;
let cat: SeededCatalog;
let connector = '';
let m1 = '';
let m2 = '';
let p1 = '';

type Alert = {
  id: string; rule: string; severity: string; itemId: string; amountCentimes: number | null;
  metrics: { triggerMode?: string; lossValueCentimes?: number; lossQtyBase?: string; pctLoss?: string };
};
type Page = { rows: Alert[]; total: number; overflow: { rule: string; extraCount: number }[] };

const web = (): UserCtx => ({ userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId });
const conn = (): UserCtx => ({ userId: A.userIds.owner, companyId: A.companyId, deviceId: connector });
type Q = Parameters<Parameters<TestDb['asUser']>[1]>[0];
const run = <T>(ctx: UserCtx, ai: boolean, fn: (q: Q) => Promise<T>): Promise<T> =>
  t.asUser(ctx, async (q) => { if (ai) await q("SET LOCAL app.ai_channel = '1'"); return fn(q); });
const list = async (ctx: UserCtx, ai: boolean, rule: string | null = 'A4_stock'): Promise<Page> =>
  (await run(ctx, ai, (q) => q<{ v: Page }>(`SELECT app.finance_alerts_list('test', $1, NULL, 50, 0) AS v`, [rule])))[0]!.v;
const get = async (ctx: UserCtx, ai: boolean, id: string): Promise<Alert> =>
  (await run(ctx, ai, (q) => q<{ v: Alert }>(`SELECT app.finance_alert_get('test', $1::uuid) AS v`, [id])))[0]!.v;
const count = async (ctx: UserCtx, ai: boolean): Promise<number> =>
  (await run(ctx, ai, (q) => q<{ n: number }>(`SELECT app.finance_alerts_count('test') AS n`)))[0]!.n;

async function record(key: string, move: string, item: string, facts: object, severity: string, day = 'app.today()'): Promise<string> {
  return t.asAdmin(async (q) => {
    await q(
      `SELECT finance._record_alert($1, ${day}, 'A4_stock', $2, 'stock_movement', ARRAY[$3::uuid], ARRAY[$4::uuid], $5::uuid, NULL, NULL, $6::uuid, $7::jsonb, $8)`,
      [A.companyId, key, move, A.userIds.owner, cat.warehouse, item, JSON.stringify(facts), severity]);
    // The 11th and later alerts of a night are counted in the overflow, not stored: no row, no id.
    return (await q<{ id: string }>('SELECT id::text AS id FROM public.finance_alerts WHERE company_id = $1 AND dedupe_key = $2', [A.companyId, key]))[0]?.id ?? '';
  });
}
const facts = (loss: number, qty: number, pct: number, qtyTrig: boolean) => ({
  month: '2026-12', loss_qty_base: qty, on_hand_before_base: 100, pct_loss: pct, unit_code: 'pce', loss_value_centimes: loss,
  qty_triggered: qtyTrig, val_triggered: true, trigger_mode: qtyTrig ? 'both' : 'value',
});

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier Alertes IA (test)');
  cat = await seedCatalog(t, A.companyId);
  await t.asAdmin(async (q) => {
    await q(`INSERT INTO app.test_companies (company_id, origin) VALUES ($1, 'seed')`, [A.companyId]);
    await q(`SELECT app.admin_set_finance_rollout($1, true, false, 'ai wall test')`, [A.companyId]);
    await q(`INSERT INTO products (company_id, name, photo_path, stock_item_id) VALUES ($1, 'Vis maison', 'p/v.jpg', $2)`, [A.companyId, cat.screw]);
    connector = (await q<{ id: string }>(
      `INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by, kind) VALUES ($1, 'Claude — x', $2, $2, 'connector') RETURNING id::text AS id`,
      [A.companyId, A.userIds.owner]))[0]!.id;
  });
  await t.asUser(web(), (q) => q(`SELECT app.set_company_finance_agent(true, '2026-11-27', 'test', false)`));
  const move = async (item: string) => (await t.asUser(web(), (q) =>
    q<{ id: string }>(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 50, 50000, 'test', NULL)::text AS id`, [item, cat.warehouse])))[0]!.id;
  const screwMove = await move(cat.screw);
  const woodMove = await move(cat.wood);
  m1 = await record('m1', screwMove, cat.screw, facts(777700, 15, 15, true), 'high');
  m2 = await record('m2', screwMove, cat.screw, facts(555500, 1, 1, false), 'high');
  p1 = await record('p1', woodMove, cat.wood, facts(200000, 15, 15, true), 'high');
  for (let i = 0; i < 12; i++) await record(`ov${i}`, woodMove, cat.wood, facts(300000 + i, 1, 1, false), 'high', 'app.today() - 2');
}, 400_000);

afterAll(async () => { await t?.db.close(); });

describe('#344 control: the owner on a web session still sees every figure', () => {
  it('list and get show the made item\'s loss value, the real severity, and the value-only alert; the overflow counts value extras', async () => {
    const page = await list(web(), false);
    const byId = (id: string) => page.rows.find((r) => r.id === id)!;
    expect(byId(m1)).toMatchObject({ amountCentimes: 777700, severity: 'high', metrics: { lossValueCentimes: 777700, triggerMode: 'both' } });
    expect(byId(m2)).toMatchObject({ amountCentimes: 555500, metrics: { lossValueCentimes: 555500, triggerMode: 'value' } });
    expect(byId(p1)).toMatchObject({ amountCentimes: 200000 });
    expect(await get(web(), false, m2)).toMatchObject({ amountCentimes: 555500 });
    expect(page.overflow.some((o) => o.rule === 'A4_stock' && o.extraCount >= 2)).toBe(true);
    expect(await count(web(), false)).toBeGreaterThanOrEqual(13);
  });
});

{
  const [ctx, ai] = [web, true] as const;
  describe('#344 AI marker (owner, every right, web device): no loss value of a manufactured item in an A4_stock alert', () => {
    it('list: the SCREW alert has no amount, no lossValueCentimes, qty-only trigger mode and the quantity-only severity', async () => {
      const page = await list(ctx(), ai);
      const a = page.rows.find((r) => r.id === m1)!;
      expect(a).toBeDefined();
      expect(a.amountCentimes ?? null).toBeNull();
      expect(a.metrics.lossValueCentimes).toBeUndefined();
      expect(a.metrics.triggerMode).toBe('qty');
      expect(a.severity).toBe('warning'); // 15 % < 25 %: a stored 'high' would reveal that the value trigger fired
      expect(a.metrics.lossQtyBase).toBeDefined(); // a quantity is not a cost
    });

    it('list: the value-only SCREW alert is not visible at all; get answers not_found; the count leaves it out', async () => {
      const page = await list(ctx(), ai);
      expect(page.rows.map((r) => r.id)).not.toContain(m2);
      await expect(get(ctx(), ai, m2)).rejects.toThrow('not_found');
      const web0 = await count(web(), false);
      expect(await count(ctx(), ai)).toBe(web0 - 1);
    });

    it('get: the SCREW alert has no value either', async () => {
      const a = await get(ctx(), ai, m1);
      expect(a.amountCentimes ?? null).toBeNull();
      expect(a.metrics.lossValueCentimes).toBeUndefined();
      expect(a.severity).toBe('warning');
    });

    it('no figure of the SCREW alerts appears anywhere in the raw output of list (A4 and all rules) and get', async () => {
      const text = JSON.stringify([await list(ctx(), ai), await list(ctx(), ai, null), await get(ctx(), ai, m1)]);
      expectNoMoney(JSON.parse(text), { amounts: [777700, 555500], label: 'screw alerts' });
    });

    it('a purchased item keeps its alert value (as stock.items keeps its cost): decision for #281', async () => {
      const a = (await list(ctx(), ai)).rows.find((r) => r.id === p1)!;
      expect(a).toMatchObject({ amountCentimes: 200000, severity: 'high', metrics: { lossValueCentimes: 200000 } });
    });

    it('overflow: A4_stock extras are the quantity-only count (the value-only extras of the night are not shown)', async () => {
      expect((await list(ctx(), ai)).overflow.filter((o) => o.rule === 'A4_stock')).toEqual([]);
    });
  });
}


describe('#344 connector device (no marker: the second layer)', () => {
  it('the wall helper is true for the made item and false for the purchased one on a connector device alone; false for a human web session', async () => {
    const walled = async (ctx: UserCtx, ai: boolean, item: string) =>
      (await run(ctx, ai, (q) => q<{ v: boolean }>('SELECT app._finance_ai_walled_item($1::uuid) AS v', [item])))[0]!.v;
    expect(await walled(conn(), false, cat.screw)).toBe(true);
    expect(await walled(conn(), false, cat.wood)).toBe(false);
    expect(await walled(web(), true, cat.screw)).toBe(true);
    expect(await walled(web(), false, cat.screw)).toBe(false);
    expect(await walled(conn(), false, null as unknown as string)).toBe(false);
  });

  it('a connector device sees no A4_stock alert (stock.correct is not connector-safe); nothing of SCREW leaks', async () => {
    const page = await list(conn(), false, null);
    // If a change ever makes A4 visible to connectors, this fails and forces a real projection test for that layer.
    expect(page.rows.filter((r) => r.rule === 'A4_stock')).toEqual([]);
    for (const r of page.rows.filter((x) => x.itemId === cat.screw)) {
      expect(r.amountCentimes ?? null).toBeNull();
      expect(r.metrics.lossValueCentimes).toBeUndefined();
    }
    await expect(get(conn(), false, m2)).rejects.toThrow('not_found');
    expectNoMoney(page, { amounts: [777700, 555500], label: 'screw page' });
  });
});

describe('#344 the wall follows the item, not the person', () => {
  it('an item a product points at is hidden before any production run', async () => {
    const runs = await t.asAdmin((q) => q<{ n: string }>(
      `SELECT count(*)::text AS n FROM stock_movements WHERE company_id = $1 AND movement_type = 'production_output'`, [A.companyId]));
    expect(runs[0]!.n).toBe('0');
    expect((await list(web(), true)).rows.find((r) => r.id === m1)!.amountCentimes ?? null).toBeNull();
  });
});
