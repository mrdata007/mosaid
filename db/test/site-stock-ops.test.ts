// 0104 (REVIEW STOP: stock moves). app.cancel_direct_receipt_once and app.require_stock_location:
//   - happy path: a receipt into a 'direct' site store is cancelled in one step: its uses reversed,
//     the receipt cancelled, level / item totals / project materials back to before
//   - replay: same event + same content -> the receipt id; other content -> invalid_event; a new
//     event on the cancelled receipt -> already_decided
//   - the store moved after (a count, a hand reversal of the use) -> stock_moved_after, nothing
//     changed; a later receipt of the same item alone does not block
//   - not a direct store (suivi, depot) -> invalid_movement; a draft -> invalid_transition
//   - company wall and row rule -> not_found; stock.correct without purchases.post (and the reverse)
//     -> forbidden_role
//   - require_stock_location: NULL passes, own location passes, another company's / an unseen site's
//     store -> not_found
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let C: InvoicingCo;
let Z: InvoicingCo;
let site = '';
let loc = '';
let suivi = '';
let suiviLoc = '';
let correctOnly: UserCtx; // stock.correct, no purchases.post
let postOnly: UserCtx; // purchases.post, no stock.correct
let bothNoSite: UserCtx; // both codes, not a member of the site, no sites.view_all

const uuid = () => crypto.randomUUID();
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const createSite = (who: UserCtx, name: string, mode: 'suivi' | 'direct') =>
  val<string>(who, `SELECT app.create_chantier_once($1, NULL, $2, NULL, '{}'::jsonb, $3, NULL)::text AS v`, [uuid(), name, mode]);
const store = async (project: string) => (await admin<{ id: string }>('SELECT site_location_id::text AS id FROM chantiers WHERE project_id = $1', [project]))[0]!.id;
const actuals = async (project: string) => Number(await val<string>(C.as('owner'), 'SELECT (app.project_actuals($1)).materials_centimes::text AS v', [project]));
const itemCosts = async (item: string) =>
  (await admin<{ qty: string; value: string }>('SELECT total_qty_base::text AS qty, total_value_centimes::text AS value FROM item_costs WHERE item_id = $1', [item]))[0]!;
const level = async (item: string, location: string) =>
  (await admin<{ q: string }>('SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1 AND location_id = $2', [item, location]))[0]!.q;
const status = async (receipt: string) => (await admin<{ s: string }>('SELECT status::text AS s FROM receipts WHERE id = $1', [receipt]))[0]!.s;
const moveCount = async () => (await admin<{ n: number }>('SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1', [C.co.companyId]))[0]!.n;
const cancel = (who: UserCtx, receipt: string, reason = 'erreur de chantier', event = uuid()) =>
  val<string>(who, `SELECT app.cancel_direct_receipt_once($1, $2, $3)::text AS v`, [event, receipt, reason]);

/** A receipt of `qty` WOOD at `total` (VAT 0) into `location`; posted unless `post` is false. */
async function receive(qty: number, total: number, location: string, post = true): Promise<string> {
  const receipt = await val<string>(C.as('owner'), `SELECT app.draft_receipt($1, $2, 'test/bl.jpg', NULL, $3::jsonb)::text AS v`, [
    uuid(),
    C.p.supplier,
    JSON.stringify([{ item_id: C.cat.wood, unit_id: C.cat.piece, qty }]),
  ]);
  await t.asUser(C.as('owner'), (q) =>
    q('SELECT app.update_receipt_draft($1, $2::jsonb, $3::jsonb)', [
      receipt,
      JSON.stringify({ location_id: location }),
      JSON.stringify([{ item_id: C.cat.wood, unit_id: C.cat.piece, qty, line_total_centimes: total, vat_centimes: 0 }]),
    ]),
  );
  if (post) await t.asUser(C.as('owner'), (q) => q('SELECT app.post_receipt($1)', [receipt]));
  return receipt;
}

async function member(name: string, phone: string, codes: string): Promise<UserCtx> {
  const role = await val<string>(C.as('owner'), `SELECT app.create_role($1)::text AS v`, [name]);
  await t.asUser(C.as('owner'), (q) => q(`SELECT app.set_role_permissions($1, $2::text[])`, [role, codes]));
  const user = await val<string>(C.as('owner'), `SELECT app.create_member($1, $2, $3, $4)::text AS v`, [name, phone, role, `file:${uuid()}`]);
  return { userId: user, companyId: C.co.companyId };
}

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'BTP Tadla');
  Z = await seedInvoicing(t, 'BTP Ziz');
  await t.asUser(C.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 100, 100000, 'test', NULL)`, [C.cat.wood, C.cat.warehouse]));
  site = await createSite(C.as('owner'), 'Villa Béni Mellal', 'direct');
  loc = await store(site);
  suivi = await createSite(C.as('owner'), 'Dépôt Kasba', 'suivi');
  suiviLoc = await store(suivi);
  correctOnly = await member('Correcteur', '+212600000951', '{stock.correct,stock.post,stock_value.view,purchase_prices.view,stock.view_movements,sites.view,sites.view_all}');
  postOnly = await member('Réception', '+212600000952', '{purchases.post,purchases.manage,stock.post,stock.view_movements,sites.view,sites.view_all}');
  bothNoSite = await member(
    'Sans chantier',
    '+212600000953',
    '{stock.correct,stock.post,stock_value.view,purchase_prices.view,stock.view_movements,purchases.post,purchases.manage,sites.view}',
  );
});

afterAll(async () => {
  await t.db.close();
});

describe('cancel_direct_receipt_once', () => {
  it('happy path: uses reversed + receipt cancelled in one step; level, item totals and project materials back', async () => {
    const before = { costs: await itemCosts(C.cat.wood), materials: await actuals(site) };
    const r = await receive(10, 150000, loc);
    expect(await actuals(site)).toBe(before.materials + 150000);
    expect(await cancel(C.as('owner'), r)).toBe(r);
    expect(await status(r)).toBe('cancelled');
    expect(await level(C.cat.wood, loc)).toBe('0.000');
    expect(await itemCosts(C.cat.wood)).toEqual(before.costs);
    expect(await actuals(site)).toBe(before.materials);
    const rows = await admin<{ type: string; qty: string; source: string; reason: string | null }>(
      `SELECT movement_type::text AS type, qty_base::text AS qty, source_type AS source, reason FROM stock_movements
        WHERE location_id = $1 AND (id IN (SELECT stock_movement_id FROM receipt_lines WHERE receipt_id = $2)
              OR source_id IN (SELECT id FROM receipt_lines WHERE receipt_id = $2)
              OR source_id IN (SELECT stock_movement_id FROM receipt_lines WHERE receipt_id = $2)) ORDER BY seq`,
      [loc, r],
    );
    expect(rows).toEqual([
      { type: 'receipt', qty: '10.000', source: 'receipt_line', reason: null },
      { type: 'issue_production', qty: '-10.000', source: 'site_direct', reason: null },
      { type: 'reversal', qty: '10.000', source: 'receipt_line', reason: 'erreur de chantier' },
      { type: 'reversal', qty: '-10.000', source: 'receipt_line', reason: 'erreur de chantier' },
    ]);
  });

  it('double submit: same event + content -> the receipt id, nothing moves twice; other content -> invalid_event; new event -> already_decided', async () => {
    const r = await receive(3, 30000, loc);
    const e = uuid();
    expect(await cancel(C.as('owner'), r, 'double', e)).toBe(r);
    const n = await moveCount();
    expect(await cancel(C.as('owner'), r, 'double', e)).toBe(r);
    expect(await moveCount()).toBe(n);
    await expect(cancel(C.as('owner'), r, 'autre raison', e)).rejects.toThrow('invalid_event');
    await expect(cancel(C.as('owner'), r, 'double')).rejects.toThrow('already_decided');
    await expect(cancel(C.as('owner'), r, '   ')).rejects.toThrow('invalid_event');
  });

  it('the store moved after the receipt (a count, a hand reversal of its use) -> stock_moved_after, nothing changed', async () => {
    const r = await receive(5, 50000, loc);
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.site_stock_count_once($1, $2, $3, NULL, 2)`, [uuid(), site, C.cat.wood]));
    const n = await moveCount();
    await expect(cancel(C.as('owner'), r)).rejects.toThrow('stock_moved_after');
    expect([await status(r), await moveCount()]).toEqual(['posted', n]);

    const r2 = await receive(4, 40000, loc);
    const use = (
      await admin<{ id: string }>(
        `SELECT u.id::text FROM stock_movements u JOIN receipt_lines l ON l.stock_movement_id = u.source_id WHERE u.source_type = 'site_direct' AND l.receipt_id = $1`,
        [r2],
      )
    )[0]!.id;
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.reverse_stock_movement($1, 'retour')`, [use]));
    await expect(cancel(C.as('owner'), r2)).rejects.toThrow('stock_moved_after');
    expect(await status(r2)).toBe('posted');
  });

  it('a later receipt of the same item alone does not block (its rows net to zero)', async () => {
    const s = await createSite(C.as('owner'), 'Dalle Azilal', 'direct');
    const l = await store(s);
    const r1 = await receive(2, 20000, l);
    const r2 = await receive(6, 60000, l);
    expect(await cancel(C.as('owner'), r1)).toBe(r1);
    expect(await actuals(s)).toBe(60000);
    expect(await cancel(C.as('owner'), r2)).toBe(r2);
    expect(await actuals(s)).toBe(0);
    expect(await level(C.cat.wood, l)).toBe('0.000');
  });

  it('not a direct store -> invalid_movement; a draft -> invalid_transition', async () => {
    await expect(cancel(C.as('owner'), await receive(1, 1000, suiviLoc))).rejects.toThrow('invalid_movement');
    await expect(cancel(C.as('owner'), await receive(1, 1000, C.cat.warehouse))).rejects.toThrow('invalid_movement');
    await expect(cancel(C.as('owner'), await receive(1, 1000, loc, false))).rejects.toThrow('invalid_transition');
  });

  it('closed project -> project_closed', async () => {
    const s = await createSite(C.as('owner'), 'Clos Afourer', 'direct');
    const r = await receive(1, 1000, await store(s));
    await admin(`UPDATE projects SET status = 'closed' WHERE id = $1`, [s]);
    await expect(cancel(C.as('owner'), r)).rejects.toThrow('project_closed');
    expect(await status(r)).toBe('posted');
  });

  it('company wall, row rule, both codes needed', async () => {
    const r = await receive(1, 1000, loc);
    await expect(cancel(Z.as('owner'), r)).rejects.toThrow('not_found');
    await expect(cancel(C.as('owner'), uuid())).rejects.toThrow('not_found');
    await expect(cancel(bothNoSite, r)).rejects.toThrow('not_found');
    await expect(cancel(correctOnly, r)).rejects.toThrow('forbidden_role');
    await expect(cancel(postOnly, r)).rejects.toThrow('forbidden_role');
    await expect(cancel(C.as('admin'), r)).rejects.toThrow('forbidden_role'); // admin template: no stock.correct (0037)
    await expect(cancel(C.as('chef_chantier'), r)).rejects.toThrow('forbidden_role');
    expect(await status(r)).toBe('posted');
  });
});

describe('require_stock_location', () => {
  const check = (who: UserCtx, id: string | null) => val<boolean>(who, 'SELECT app.require_stock_location($1) AS v', [id]);
  it('NULL and own locations pass; another company / unknown / an unseen site store -> not_found', async () => {
    expect(await check(C.as('owner'), null)).toBe(true);
    expect(await check(C.as('owner'), C.cat.warehouse)).toBe(true);
    expect(await check(C.as('owner'), loc)).toBe(true);
    await expect(check(Z.as('owner'), C.cat.warehouse)).rejects.toThrow('not_found');
    await expect(check(C.as('owner'), uuid())).rejects.toThrow('not_found');
    await expect(check(C.as('chef_chantier'), loc)).rejects.toThrow('not_found'); // not a member of that site
    expect(await check(C.as('chef_chantier'), C.cat.warehouse)).toBe(true);
  });
});
