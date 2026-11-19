// Gemini money / stock review, group C (0140-0142). One test per confirmed finding:
//   H7  stock.post: idempotent wrapper; no project on opening / receipt; no manual adjustment in a site store
//   H8  a transfer into a 'direct' site store is used at once by the project; no suivi -> direct with stock
//   H9  site stores, their levels and movements are read only by who may see the site
//   H12 a step event older than one already in the sequence waits for the office (past_event)
//   H13 line amounts and stock values capped at 1e12 centimes
//   H15 item unit / batch rule and product item fixed once used
//   M6b scrap needs an ACTIVE damaged location
//   M11a margin in basis points clamped instead of an integer overflow
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { createInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let C: InvoicingCo;
let Z: InvoicingCo;

const uuid = () => crypto.randomUUID();
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const owner = () => C.as('owner');

const createSite = (who: UserCtx, name: string, mode: 'suivi' | 'direct') =>
  val<string>(who, `SELECT app.create_chantier_once($1, NULL, $2, NULL, '{}'::jsonb, $3, NULL)::text AS v`, [uuid(), name, mode]);
const store = async (project: string) =>
  (await admin<{ id: string }>('SELECT site_location_id::text AS id FROM chantiers WHERE project_id = $1', [project]))[0]!.id;
const level = async (item: string, location: string) =>
  (await admin<{ q: string }>('SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1 AND location_id = $2', [item, location]))[0]!.q;
const materials = async (project: string) => Number(await val<string>(owner(), 'SELECT (app.project_actuals($1)).materials_centimes::text AS v', [project]));
const transferToSite = async (site: string, qty: number) => {
  const req = await val<string>(owner(), `SELECT app.draft_site_request_once($1, $2, NULL, 'urgent', $3::jsonb)::text AS v`, [
    uuid(),
    site,
    JSON.stringify([{ item_id: C.cat.wood, qty, unit_id: C.cat.piece }]),
  ]);
  await t.asUser(owner(), (q) =>
    q(`SELECT app.site_request_to_transfer_once($1, $2, $3, $4::jsonb)`, [uuid(), req, C.cat.warehouse, JSON.stringify([{ item_id: C.cat.wood, qty_base: qty }])]),
  );
};
const postOnce = (who: UserCtx, event: string, type: string, location: string, qty: number, total: number | null, project: string | null = null, item = C.cat.wood) =>
  val<string>(who, `SELECT app.post_stock_movement_once($1, $2, $3, NULL, $4::app.movement_type, $5::numeric, $6::bigint, 'manual', $7::uuid, 0)::text AS v`, [
    event,
    item,
    location,
    type,
    qty,
    total,
    project,
  ]);

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Gemini C');
  Z = await seedInvoicing(t, 'Gemini C bis');
  // 100 WOOD in the depot at 10.00 each.
  await t.asUser(owner(), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 100, 100000, 'test', NULL)`, [C.cat.wood, C.cat.warehouse]));
}, 400_000);

afterAll(async () => {
  await t?.db.close();
});

describe('H7 stock.post', () => {
  it('the same event twice posts once (same id); the same event with other content -> invalid_event', async () => {
    const e = uuid();
    const before = await level(C.cat.wood, C.cat.warehouse);
    const a = await postOnce(owner(), e, 'opening', C.cat.warehouse, 5, 5000);
    const b = await postOnce(owner(), e, 'opening', C.cat.warehouse, 5, 5000);
    expect(b).toBe(a);
    expect(Number(await level(C.cat.wood, C.cat.warehouse)) - Number(before)).toBe(5);
    await expect(postOnce(owner(), e, 'opening', C.cat.warehouse, 6, 5000)).rejects.toThrow('invalid_event');
  });

  it('an opening or a receipt with a project -> invalid_movement (no negative project cost); an issue with a project still posts', async () => {
    const prj = await val<string>(owner(), `SELECT app.create_project('Gemini H7', 'test/p.jpg')::text AS v`);
    await expect(postOnce(owner(), uuid(), 'receipt', C.cat.warehouse, 1, 1000, prj)).rejects.toThrow('invalid_movement');
    await expect(postOnce(owner(), uuid(), 'opening', C.cat.warehouse, 1, 1000, prj)).rejects.toThrow('invalid_movement');
    await expect(
      t.asUser(owner(), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 1, 1000, 'test', NULL, $3)`, [C.cat.wood, C.cat.warehouse, prj])),
    ).rejects.toThrow('invalid_movement');
    expect(await materials(prj)).toBe(0);
    await t.asUser(owner(), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'issue_production', 1, NULL, 'test', NULL, $3)`, [C.cat.wood, C.cat.warehouse, prj]));
    expect(await materials(prj)).toBe(1000);
  });

  it('a manual adjustment in a site store -> invalid_movement; site_stock.count still adjusts it with the project', async () => {
    const site = await createSite(owner(), 'Gemini H7d', 'suivi');
    const loc = await store(site);
    await transferToSite(site, 4);
    await expect(postOnce(owner(), uuid(), 'adjustment', loc, -1, null)).rejects.toThrow('invalid_movement');
    await expect(postOnce(owner(), uuid(), 'adjustment', loc, -1, null, site)).rejects.toThrow('invalid_movement');
    // A count source with another (or no) project is refused by the posting.
    await expect(
      t.asUser(owner(), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'adjustment', -1, NULL, 'site_count', NULL, NULL)`, [C.cat.wood, loc])),
    ).rejects.toThrow('invalid_movement');
    const adj = await val<string>(owner(), `SELECT app.site_stock_count_once($1, $2, $3, NULL, 3)::text AS v`, [uuid(), site, C.cat.wood]);
    expect(adj).not.toBeNull();
    expect(await level(C.cat.wood, loc)).toBe('3.000');
  });
});

describe('H13 caps', () => {
  it('a sales line above 1e12 centimes (price or total) -> invalid_amount', async () => {
    await expect(createInvoice(t, owner(), C.p.customer, [serviceLine(1_000_000_000_001)])).rejects.toThrow('invalid_amount');
    await expect(createInvoice(t, owner(), C.p.customer, [{ ...serviceLine(600_000_000_000), qty: 2 }])).rejects.toThrow('invalid_amount');
    expect(await createInvoice(t, owner(), C.p.customer, [serviceLine(1_000_000_000_000)])).toMatch(/[0-9a-f-]{36}/);
  });

  it('a stock value above 1e12 centimes -> invalid_movement', async () => {
    await expect(postOnce(owner(), uuid(), 'receipt', C.cat.warehouse, 0.001, 1_000_000_000_001)).rejects.toThrow('invalid_movement');
  });
});

describe('H8 direct site store', () => {
  it('a transfer into a direct store is used at once: store empty, project charged the transfer value, item totals down', async () => {
    const site = await createSite(owner(), 'Gemini H8 direct', 'direct');
    const loc = await store(site);
    const before = (await admin<{ qty: string; value: string }>('SELECT total_qty_base::text AS qty, total_value_centimes::text AS value FROM item_costs WHERE item_id = $1', [C.cat.wood]))[0]!;
    await transferToSite(site, 10);
    expect(await level(C.cat.wood, loc)).toBe('0.000');
    const inRow = (await admin<{ value: string }>(`SELECT value_centimes::text AS value FROM stock_movements WHERE location_id = $1 AND movement_type = 'transfer_in'`, [loc]))[0]!;
    expect(Number(inRow.value)).toBeGreaterThan(0);
    expect(await materials(site)).toBe(Number(inRow.value));
    const use = await admin<{ source: string; project: string }>(
      `SELECT source_type AS source, project_id::text AS project FROM stock_movements WHERE location_id = $1 AND movement_type = 'issue_production'`,
      [loc],
    );
    expect(use).toEqual([{ source: 'site_direct', project: site }]);
    const after = (await admin<{ qty: string; value: string }>('SELECT total_qty_base::text AS qty, total_value_centimes::text AS value FROM item_costs WHERE item_id = $1', [C.cat.wood]))[0]!;
    expect(Number(before.qty) - Number(after.qty)).toBe(10);
    expect(Number(before.value) - Number(after.value)).toBe(Number(inRow.value));
  });

  it('suivi -> direct while the store holds stock -> invalid_transition; an empty suivi store switches', async () => {
    const full = await createSite(owner(), 'Gemini H8 suivi plein', 'suivi');
    await transferToSite(full, 2);
    await expect(t.asUser(owner(), (q) => q(`SELECT app.update_chantier($1, '{"site_mode": "direct"}'::jsonb)`, [full]))).rejects.toThrow('invalid_transition');
    const empty = await createSite(owner(), 'Gemini H8 suivi vide', 'suivi');
    await t.asUser(owner(), (q) => q(`SELECT app.update_chantier($1, '{"site_mode": "direct"}'::jsonb)`, [empty]));
    expect((await admin<{ m: string }>('SELECT site_mode AS m FROM locations WHERE id = $1', [await store(empty)]))[0]!.m).toBe('direct');
  });
});

describe('H9 site stock reads', () => {
  it('a site chief reads his site store, its levels and movements, never those of another site; the owner reads both', async () => {
    const mine = await createSite(owner(), 'Gemini H9 A', 'suivi');
    const other = await createSite(owner(), 'Gemini H9 B', 'suivi');
    const chief = C.co.userIds.chef_chantier;
    await t.asUser(owner(), (q) => q('SELECT app.set_chantier_members($1, $2::jsonb)', [mine, JSON.stringify([{ user_id: chief, role: 'chef' }])]));
    await transferToSite(mine, 1);
    await transferToSite(other, 1);
    const [locMine, locOther] = [await store(mine), await store(other)];
    const ch = C.as('chef_chantier');
    const count = async (who: UserCtx, sql: string, loc: string) => Number(await val<string>(who, sql, [loc]));
    const qLoc = 'SELECT count(*)::text AS v FROM locations WHERE id = $1';
    const qLvl = 'SELECT count(*)::text AS v FROM stock_levels WHERE location_id = $1';
    const qMov = 'SELECT count(*)::text AS v FROM stock_movements WHERE location_id = $1';
    for (const sql of [qLoc, qLvl, qMov]) {
      expect(await count(ch, sql, locMine)).toBeGreaterThan(0);
      expect(await count(ch, sql, locOther)).toBe(0);
      expect(await count(owner(), sql, locOther)).toBeGreaterThan(0);
    }
    // Depot rows stay readable.
    expect(await count(ch, qLoc, C.cat.warehouse)).toBe(1);
  });
});

describe('H12 step events out of order', () => {
  it('a start sent after a later start / finish waits as past_event; rejected, nothing stays open', async () => {
    const worker: UserCtx = { userId: C.co.userIds.worker, companyId: C.co.companyId, deviceId: C.co.deviceId };
    const run = await val<string>(C.as('office'), 'SELECT app.create_production_run($1, 1)::text AS v', [C.prod.product]);
    const now = Date.now();
    const at = (min: number) => new Date(now - min * 60_000).toISOString();
    const rec = (kind: string, min: number) =>
      val<string>(worker, 'SELECT app.record_step_event($1, $2, $3, $4, $5::app.step_event_kind, $6::timestamptz)::text AS v', [
        uuid(),
        run,
        C.prod.s1,
        C.prod.e1,
        kind,
        at(min),
      ]);
    await rec('start', 60);
    await rec('finish', 30);
    const late = await rec('start', 90);
    const row = (await admin<{ reason: string | null; needs: boolean }>('SELECT check_reason AS reason, needs_check AS needs FROM step_events WHERE id = $1', [late]))[0]!;
    expect(row).toEqual({ reason: 'past_event', needs: true });
    await t.asUser(C.as('office'), (q) => q('SELECT app.decide_step_event($1, false)', [late]));
    const open = await admin<{ n: number }>('SELECT count(*)::int AS n FROM app._step_intervals($1) WHERE run_id = $2 AND ended_at IS NULL', [C.co.companyId, run]);
    expect(open[0]!.n).toBe(0);
  });
});

describe('H15 item and product fixed once used', () => {
  it('base unit or batch tracking of an item with stock -> invalid_event', async () => {
    const save = (p: object) => t.asUser(owner(), (q) => q('SELECT app.save_item($1::jsonb)', [JSON.stringify(p)]));
    await expect(save({ id: C.cat.wood, tracks_batches: true })).rejects.toThrow('invalid_event');
    await expect(save({ id: C.cat.wood, base_unit_id: C.cat.box })).rejects.toThrow('invalid_event');
    await save({ id: C.cat.wood, tracks_batches: false, name: 'Planche' }); // no change of rule: fine
  });

  it('an item only on an invoice line: unit change refused; an unused item changes freely', async () => {
    const save = (p: object) => val<string>(owner(), 'SELECT app.save_item($1::jsonb)::text AS v', [JSON.stringify(p)]);
    const used = await save({ code: 'GEM-H15-A', name: 'Utilisé', base_unit_id: C.cat.piece });
    await createInvoice(t, owner(), C.p.customer, [{ item_id: used, qty: 1, unit_price_centimes: 100, vat_rate_bp: 2000 }]);
    await expect(save({ id: used, base_unit_id: C.cat.box })).rejects.toThrow('invalid_event');
    await expect(save({ id: used, tracks_batches: true })).rejects.toThrow('invalid_event');
    const free = await save({ code: 'GEM-H15-B', name: 'Libre', base_unit_id: C.cat.piece });
    await save({ id: free, base_unit_id: C.cat.box, tracks_batches: true });
    expect((await admin<{ t: boolean }>('SELECT tracks_batches AS t FROM items WHERE id = $1', [free]))[0]!.t).toBe(true);
  });

  it('QA-L3 an item named only by a budget line, a tender line, a price list rule, a customer price or a sale price: unit change refused', async () => {
    const save = (p: object) => val<string>(owner(), 'SELECT app.save_item($1::jsonb)::text AS v', [JSON.stringify(p)]);
    const fake = uuid(); // parent rows are not needed: foreign keys are off for the insert (admin, replica)
    const co = C.co.companyId;
    const by = C.co.userIds.owner;
    const refs: [string, (item: string) => [string, unknown[]]][] = [
      ['budget', (i) => [`INSERT INTO project_budget_lines (company_id, project_id, kind, item_id, planned_centimes) VALUES ($1, $2, 'material', $3, 100)`, [co, fake, i]]],
      ['tender', (i) => [`INSERT INTO tender_price_lines (company_id, tender_id, position, kind, designation, item_id) VALUES ($1, $2, 1, 'prix', 'Ligne', $3)`, [co, fake, i]]],
      ['rule', (i) => [`INSERT INTO price_list_rules (company_id, price_list_id, item_id, discount_bp, created_by) VALUES ($1, $2, $3, 100, $4)`, [co, fake, i, by]]],
      ['customer', (i) => [`INSERT INTO customer_item_prices (company_id, customer_id, item_id, price_centimes, price_includes_vat, updated_by) VALUES ($1, $2, $3, 100, false, $4)`, [co, fake, i, by]]],
      ['sale', (i) => [`INSERT INTO item_sale_prices (company_id, item_id, price_centimes, vat_rate_bp, price_includes_vat, updated_by) VALUES ($1, $2, 100, 2000, false, $3)`, [co, i, by]]],
    ];
    for (const [name, row] of refs) {
      const item = await save({ code: `GEM-L3-${name}`, name: `L3 ${name}`, base_unit_id: C.cat.piece });
      const [sql, params] = row(item);
      await t.asAdmin(async (q) => {
        await q('SET LOCAL session_replication_role = replica');
        await q(sql, params);
      });
      await expect(save({ id: item, base_unit_id: C.cat.box }), name).rejects.toThrow('invalid_event');
    }
  });

  it("a product's stock item cannot change once it has a run", async () => {
    const other = await val<string>(owner(), 'SELECT app.save_item($1::jsonb)::text AS v', [JSON.stringify({ code: 'GEM-H15-C', name: 'Autre', base_unit_id: C.cat.piece })]);
    await val<string>(C.as('office'), 'SELECT app.create_production_run($1, 1)::text AS v', [C.prod.product]);
    await expect(
      t.asUser(owner(), (q) => q('SELECT app.save_product($1::jsonb)', [JSON.stringify({ id: C.prod.product, stock_item_id: other })])),
    ).rejects.toThrow('invalid_event');
    await t.asUser(owner(), (q) => q('SELECT app.save_product($1::jsonb)', [JSON.stringify({ id: C.prod.product, name: 'P renommé' })]));
  });
});

describe('M11a margin overflow', () => {
  it('QA-L1 app._clamp_bp(NULL) is NULL; values outside the range are clamped', async () => {
    const r = await admin<{ n: number | null; hi: number; lo: number; mid: number }>(
      'SELECT app._clamp_bp(NULL) AS n, app._clamp_bp(1e15) AS hi, app._clamp_bp(-1e15) AS lo, app._clamp_bp(12.5) AS mid',
    );
    expect(r[0]).toEqual({ n: null, hi: 1_000_000_000, lo: -1_000_000_000, mid: 13 });
  });

  it('a 1 DH sale with a 5 bn DH cost: margin clamped, no integer overflow', async () => {
    const prj = await val<string>(owner(), `SELECT app.create_project('Gemini M11', 'test/p.jpg')::text AS v`);
    await t.asUser(owner(), (q) => q('SELECT app.accept_project($1, 100, 0)', [prj]));
    await t.asUser(owner(), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 1, 500000000000, 'test', NULL)`, [C.cat.screw, C.cat.warehouse]));
    await t.asUser(owner(), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'issue_production', 1, NULL, 'test', NULL, $3)`, [C.cat.screw, C.cat.warehouse, prj]));
    const bp = await val<number>(owner(), 'SELECT (app.project_actuals($1)).gross_margin_bp AS v', [prj]);
    expect(bp).toBe(-1_000_000_000);
  });
});

describe('M6b scrap', () => {
  it('an archived damaged location is not used: not_found', async () => {
    await t.asUser(Z.as('owner'), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 5, 5000, 'test', NULL)`, [Z.cat.wood, Z.cat.warehouse]));
    await admin('UPDATE locations SET active = false WHERE id = $1', [Z.cat.damaged]);
    await expect(
      t.asUser(Z.as('owner'), (q) => q(`SELECT app.scrap_stock_once($1, $2, $3, NULL, 1, 'cassé')`, [uuid(), Z.cat.wood, Z.cat.warehouse])),
    ).rejects.toThrow('not_found');
  });
});
