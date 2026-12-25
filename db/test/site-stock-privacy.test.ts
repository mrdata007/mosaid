// 0170 (REVIEW STOP: stock reads). Site store quantities follow the site row rule:
//   - site-scoped callers (a site code without sites.view_all: site chief template, site phone) read
//     stock_levels / stock_movements of their own sites' stores and of non-site stores, never of another
//     site's store; stock money (item_costs, stock_movement_values) only of their own sites' stores
//   - Ali 2026-11-19: chantier membership alone never removes access (a member without a site code reads
//     like an office role); a transfer with one end in the caller's own site store is shown (both legs)
//   - office roles (owner, admin, achats, ventes, magasin, production, checker, office, finance, rh,
//     worker) read exactly what the admin connection reads (unchanged)
//   - the invoker functions on top follow (app.low_stock_items here; app.suggest_batches in the API test)
//   - a chief given sites.view_all sees every store again; writes are not affected
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let C: InvoicingCo;
let siteA = '';
let storeA = '';
let siteB = '';
let storeB = '';
let phone: UserCtx; // draft-only role, site_requests.draft only, member of A
let memberOnly: UserCtx; // stock.view_movements + stock_value.view, no site code, member of A: NOT scoped
let valuesChief: UserCtx; // sites.view + stock.view_movements + stock_value.view, member of A

const uuid = () => crypto.randomUUID();
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const createSite = (name: string) =>
  val<string>(C.as('owner'), `SELECT app.create_chantier_once($1, NULL, $2, NULL, '{}'::jsonb, 'suivi', NULL)::text AS v`, [uuid(), name]);
const storeOf = async (project: string) => (await admin<{ id: string }>('SELECT site_location_id::text AS id FROM chantiers WHERE project_id = $1', [project]))[0]!.id;

/** Location ids of the rows the caller reads (sorted, distinct). */
const levelLocs = async (who: UserCtx) =>
  (await t.asUser(who, (q) => q<{ l: string }>('SELECT DISTINCT location_id::text AS l FROM stock_levels ORDER BY 1'))).map((r) => r.l);
const moveLocs = async (who: UserCtx) =>
  (await t.asUser(who, (q) => q<{ l: string }>('SELECT DISTINCT location_id::text AS l FROM stock_movements ORDER BY 1'))).map((r) => r.l);
const valueIds = async (who: UserCtx) =>
  (await t.asUser(who, (q) => q<{ id: string }>('SELECT id::text FROM stock_movement_values ORDER BY 1'))).map((r) => r.id);
const allLevelLocs = async () =>
  (await admin<{ l: string }>('SELECT DISTINCT location_id::text AS l FROM stock_levels WHERE company_id = $1 ORDER BY 1', [C.co.companyId])).map((r) => r.l);
const allMoveLocs = async () =>
  (await admin<{ l: string }>('SELECT DISTINCT location_id::text AS l FROM stock_movements WHERE company_id = $1 ORDER BY 1', [C.co.companyId])).map((r) => r.l);
const woodTotal = async (who: UserCtx) => val<string>(who, 'SELECT coalesce(sum(qty_base), 0)::text AS v FROM stock_levels WHERE item_id = $1', [C.cat.wood]);

async function member(name: string, phoneNo: string, codes: string, opts: { draftOnly?: boolean } = {}): Promise<UserCtx> {
  const role = await val<string>(C.as('owner'), `SELECT app.create_role($1)::text AS v`, [name]);
  await t.asUser(C.as('owner'), (q) => q(`SELECT app.set_role_permissions($1, $2::text[])`, [role, codes]));
  if (opts.draftOnly) await admin('UPDATE company_roles SET draft_only = true WHERE id = $1', [role]);
  const user = await val<string>(C.as('owner'), `SELECT app.create_member($1, $2, $3, $4)::text AS v`, [name, phoneNo, role, `file:${uuid()}`]);
  return { userId: user, companyId: C.co.companyId };
}

const OFFICE: Role[] = ['owner', 'admin', 'achats', 'ventes', 'magasin', 'production', 'checker', 'office', 'finance', 'rh', 'worker'];

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'BTP Azilal');
  await seedInvoicing(t, 'BTP Tinghir'); // a second company: the company wall stays
  await t.asUser(C.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 100, 100000, 'test', NULL)`, [C.cat.wood, C.cat.warehouse]));
  siteA = await createSite('Villa Ait Bouguemez');
  siteB = await createSite('Barrage Bin El Ouidane');
  storeA = await storeOf(siteA);
  storeB = await storeOf(siteB);
  await t.asUser(C.as('owner'), async (q) => {
    await q('SELECT app.transfer_stock($1, $2, $3, NULL, 7)', [C.cat.wood, C.cat.warehouse, storeA]);
    await q('SELECT app.transfer_stock($1, $2, $3, NULL, 11)', [C.cat.wood, C.cat.warehouse, storeB]);
  });
  phone = await member('Tél chantier A', '+212600000971', '{site_requests.draft}', { draftOnly: true });
  memberOnly = await member('Pointeur A', '+212600000972', '{stock.view_movements,stock_value.view}');
  valuesChief = await member('Chef valeurs A', '+212600000973', '{sites.view,stock.view_movements,stock_value.view}');
  const members = [C.co.userIds.chef_chantier, phone.userId, memberOnly.userId, valuesChief.userId].map((userId) => ({ user_id: userId, role: 'chef' }));
  await t.asUser(C.as('owner'), (q) => q('SELECT app.set_chantier_members($1, $2::jsonb)', [siteA, JSON.stringify(members)]));
});

afterAll(async () => {
  await t.db.close();
});

describe('who is site-scoped', () => {
  it('chief, site phone -> true; a member without a site code and every office template -> false', async () => {
    const scoped = (who: UserCtx) => val<boolean>(who, 'SELECT app.stock_site_scoped() AS v');
    expect(await scoped(C.as('chef_chantier'))).toBe(true);
    expect(await scoped(phone)).toBe(true);
    expect(await scoped(memberOnly)).toBe(false); // membership never removes access
    expect(await scoped(valuesChief)).toBe(true);
    for (const r of OFFICE) expect([r, await scoped(C.as(r))]).toEqual([r, false]);
  });
});

describe('locations (0230)', () => {
  const locIds = async (who: UserCtx) =>
    (await t.asUser(who, (q) => q<{ id: string }>('SELECT id::text FROM locations ORDER BY 1'))).map((r) => r.id);
  const allLocIds = async () =>
    (await admin<{ id: string }>('SELECT id::text FROM locations WHERE company_id = $1 ORDER BY 1', [C.co.companyId])).map((r) => r.id);

  it('site-scoped: own site + non-site stores, never the hidden site store', async () => {
    const all = await allLocIds();
    expect(all).toContain(C.cat.warehouse);
    expect(all).toContain(storeA);
    expect(all).toContain(storeB);
    const want = all.filter((id) => id !== storeB);
    for (const who of [C.as('chef_chantier'), phone, valuesChief]) {
      expect(await locIds(who)).toEqual(want);
    }
  });

  it('office roles and a member without a site code: unchanged (every company location)', async () => {
    const all = await allLocIds();
    for (const r of OFFICE) {
      expect([r, await locIds(C.as(r))]).toEqual([r, all]);
    }
    expect(await locIds(memberOnly)).toEqual(all);
  });

  it('0410 (undoes 0402 part 4): driver and rep, not site-scoped, read every location, both chantier stores included', async () => {
    const all = await allLocIds();
    for (const r of ['driver', 'rep'] as const) {
      const got = await locIds(C.as(r));
      expect([r, got]).toEqual([r, all]);
      expect([r, got.includes(storeA) && got.includes(storeB)]).toEqual([r, true]);
    }
  });
});

describe('stock_levels', () => {
  it('site-scoped: own site + depot rows, never the other site; totals are over what it may see', async () => {
    const all = await allLevelLocs();
    expect(all).toContain(storeA);
    expect(all).toContain(storeB);
    const want = all.filter((l) => l !== storeB);
    for (const who of [C.as('chef_chantier'), phone, valuesChief]) {
      expect(await levelLocs(who)).toEqual(want);
      expect(await woodTotal(who)).toBe('89.000'); // 82 depot + 7 site A, not the 11 of site B
    }
  });

  it('office roles and a member without a site code: unchanged (every location the admin connection sees)', async () => {
    const all = await allLevelLocs();
    for (const r of OFFICE) {
      expect([r, await levelLocs(C.as(r))]).toEqual([r, all]);
      expect([r, await woodTotal(C.as(r))]).toEqual([r, '100.000']);
    }
    expect(await levelLocs(memberOnly)).toEqual(all);
    expect(await woodTotal(memberOnly)).toBe('100.000');
  });
});

describe('stock_movements', () => {
  it('site-scoped with stock.view_movements: own site + depot moves, never the other site', async () => {
    const all = await allMoveLocs();
    expect(all).toContain(storeB);
    for (const who of [C.as('chef_chantier'), valuesChief]) expect(await moveLocs(who)).toEqual(all.filter((l) => l !== storeB));
    expect(await moveLocs(memberOnly)).toEqual(all);
    expect(await moveLocs(phone)).toEqual([]); // no stock.view_movements at all
  });

  it('office roles with stock.view_movements: unchanged', async () => {
    const all = await allMoveLocs();
    for (const r of ['owner', 'admin', 'achats', 'ventes', 'magasin', 'production', 'checker', 'office'] as Role[]) {
      expect([r, await moveLocs(C.as(r))]).toEqual([r, all]);
    }
  });
});

describe('stock_movement_values (owner-rights view)', () => {
  it('site-scoped with stock_value.view: values of its own site store only (depot = quantities, no money); office unchanged', async () => {
    const idsAt = async (loc: string) => (await admin<{ id: string }>('SELECT id::text FROM stock_movements WHERE location_id = $1', [loc])).map((r) => r.id);
    const bIds = await idsAt(storeB);
    const aIds = await idsAt(storeA);
    const depotIds = await idsAt(C.cat.warehouse);
    // stock_value.view requires purchase_prices.view (0012): the depot RECEIPT values show (explicit price
    // right wins, Ali 2026-11-19); every other depot value (transfers out) stays hidden
    const depotReceipts = (await admin<{ id: string }>(`SELECT id::text FROM stock_movements WHERE location_id = $1 AND movement_type = 'receipt'`, [C.cat.warehouse])).map((r) => r.id);
    const depotOther = depotIds.filter((id) => !depotReceipts.includes(id));
    expect(bIds.length).toBeGreaterThan(0);
    expect(depotOther.length).toBeGreaterThan(0);
    const chief = await valueIds(valuesChief);
    expect(chief.some((id) => bIds.includes(id))).toBe(false);
    expect(chief.some((id) => depotOther.includes(id))).toBe(false);
    expect(depotReceipts.every((id) => chief.includes(id))).toBe(true);
    expect(aIds.every((id) => chief.includes(id))).toBe(true);
    for (const who of [C.as('owner'), memberOnly]) {
      const ids = await valueIds(who);
      expect([...bIds, ...depotIds].every((id) => ids.includes(id))).toBe(true);
    }
  });

  it('item_costs (the item value over every store): never for a site-scoped caller; office and member-only unchanged', async () => {
    const costs = async (who: UserCtx) => (await t.asUser(who, (q) => q<{ i: string }>('SELECT item_id::text AS i FROM item_costs'))).map((r) => r.i);
    expect(await costs(valuesChief)).toEqual([]);
    expect(await costs(C.as('owner'))).toContain(C.cat.wood);
    expect(await costs(memberOnly)).toContain(C.cat.wood);
    expect(await val<boolean>(valuesChief, 'SELECT app.can_see_stock_value() AS v')).toBe(false);
    expect(await val<boolean>(memberOnly, 'SELECT app.can_see_stock_value() AS v')).toBe(true);
  });
});

describe('invoker functions on top', () => {
  it('app.low_stock_items: sums over what the caller sees', async () => {
    await admin('UPDATE items SET min_qty_base = 95 WHERE id = $1', [C.cat.wood]);
    try {
      const low = async (who: UserCtx) =>
        (await t.asUser(who, (q) => q<{ item_id: string; qty: string }>('SELECT item_id::text, qty_base::text AS qty FROM app.low_stock_items()'))).find(
          (r) => r.item_id === C.cat.wood,
        )?.qty ?? null;
      expect(await low(C.as('owner'))).toBeNull(); // 100 >= 95
      expect(await low(C.as('magasin'))).toBeNull();
      expect(await low(C.as('chef_chantier'))).toBe('89.000');
    } finally {
      await admin('UPDATE items SET min_qty_base = 0 WHERE id = $1', [C.cat.wood]);
    }
  });
});

describe('app.require_stock_location (locationId filter)', () => {
  it('site-scoped: other site store -> not_found, own store and depot pass; office without sites.view_all: every store passes', async () => {
    const check = (who: UserCtx, id: string) => val<boolean>(who, 'SELECT app.require_stock_location($1) AS v', [id]);
    for (const who of [C.as('chef_chantier'), phone]) {
      await expect(check(who, storeB)).rejects.toThrow('not_found');
      expect(await check(who, storeA)).toBe(true);
      expect(await check(who, C.cat.warehouse)).toBe(true);
    }
    for (const r of ['magasin', 'ventes', 'production', 'checker'] as Role[]) expect([r, await check(C.as(r), storeB)]).toEqual([r, true]);
    expect(await check(memberOnly, storeB)).toBe(true);
    await expect(check(C.as('magasin'), uuid())).rejects.toThrow('not_found');
  });
});

describe('receipts / receipt_lines (purchases.view)', () => {
  it('a site-scoped role with purchases.view: no receipt into site B nor its lines; office (achats, owner) unchanged', async () => {
    const buyer = await member('Acheteur chantier A', '+212600000974', '{sites.view,purchases.view,purchase_prices.view,partners.view}');
    await t.asUser(C.as('owner'), (q) =>
      q('SELECT app.set_chantier_members($1, $2::jsonb)', [
        siteA,
        JSON.stringify([C.co.userIds.chef_chantier, phone.userId, memberOnly.userId, valuesChief.userId, buyer.userId].map((u) => ({ user_id: u, role: 'chef' }))),
      ]),
    );
    const receive = async (location: string) => {
      const r = await val<string>(C.as('owner'), `SELECT app.draft_receipt($1, $2, 'test/bl.jpg', NULL, $3::jsonb)::text AS v`, [
        uuid(),
        C.p.supplier,
        JSON.stringify([{ item_id: C.cat.wood, unit_id: C.cat.piece, qty: 2 }]),
      ]);
      await t.asUser(C.as('owner'), async (q) => {
        await q('SELECT app.update_receipt_draft($1, $2::jsonb, $3::jsonb)', [
          r,
          JSON.stringify({ location_id: location }),
          JSON.stringify([{ item_id: C.cat.wood, unit_id: C.cat.piece, qty: 2, line_total_centimes: 2000, vat_centimes: 0 }]),
        ]);
        await q('SELECT app.post_receipt($1)', [r]);
      });
      return r;
    };
    const inA = await receive(storeA);
    const inB = await receive(storeB);
    const seen = async (who: UserCtx) => ({
      receipts: (await t.asUser(who, (q) => q<{ id: string }>('SELECT id::text FROM receipts'))).map((r) => r.id),
      lines: (await t.asUser(who, (q) => q<{ r: string }>('SELECT receipt_id::text AS r FROM receipt_lines'))).map((r) => r.r),
    });
    const b = await seen(buyer);
    expect([b.receipts.includes(inA), b.receipts.includes(inB), b.lines.includes(inA), b.lines.includes(inB)]).toEqual([true, false, true, false]);
    for (const r of ['owner', 'achats'] as Role[]) {
      const o = await seen(C.as(r));
      expect([r, o.receipts.includes(inB), o.lines.includes(inB)]).toEqual([r, true, true]);
    }
  });
});

describe('sites.view_all and writes', () => {
  it('the chief given sites.view_all sees every store; a definer write into site B still works, the chief totals unchanged after', async () => {
    const role = (await admin<{ id: string }>('SELECT role_id::text AS id FROM memberships WHERE company_id = $1 AND user_id = $2', [C.co.companyId, C.co.userIds.chef_chantier]))[0]!.id;
    await admin(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'sites.view_all')`, [C.co.companyId, role]);
    try {
      expect(await levelLocs(C.as('chef_chantier'))).toEqual(await allLevelLocs());
    } finally {
      await admin(`DELETE FROM role_permissions WHERE company_id = $1 AND role_id = $2 AND permission_code = 'sites.view_all'`, [C.co.companyId, role]);
    }
    expect(await levelLocs(C.as('chef_chantier'))).not.toContain(storeB);
    // a write by the definer functions still reads the full ledger: owner counts site B, chief's view unchanged after
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.site_stock_count_once($1, $2, $3, NULL, 10)`, [uuid(), siteB, C.cat.wood]));
    expect((await admin<{ q: string }>('SELECT qty_base::text AS q FROM stock_levels WHERE location_id = $1', [storeB]))[0]!.q).toBe('10.000');
    const notB = (await admin<{ q: string }>('SELECT sum(qty_base)::text AS q FROM stock_levels WHERE item_id = $1 AND location_id <> $2', [C.cat.wood, storeB]))[0]!.q;
    expect(await woodTotal(C.as('chef_chantier'))).toBe(notB);
  });
});

describe('transfers with one end in a site of the caller (Ali 2026-11-19)', () => {
  it('site A -> site B: both legs readable by the chief of A (no value on the B leg); depot -> B stays hidden', async () => {
    await t.asUser(C.as('owner'), (q) => q('SELECT app.transfer_stock($1, $2, $3, NULL, 2)', [C.cat.wood, storeA, storeB]));
    const legs = await admin<{ id: string }>(
      `SELECT id::text FROM stock_movements WHERE transfer_id IS NOT NULL AND location_id = $1 ORDER BY seq`,
      [storeB],
    );
    const depotB = legs[0]!; // the depot -> B leg in B
    const ab = legs.at(-1)!; // the A -> B leg in B
    const visible = async (who: UserCtx) =>
      (await t.asUser(who, (q) => q<{ id: string }>('SELECT id::text FROM stock_movements WHERE location_id = $1', [storeB]))).map((r) => r.id);
    for (const who of [C.as('chef_chantier'), valuesChief]) {
      const ids = await visible(who);
      expect(ids).toContain(ab.id);
      expect(ids).not.toContain(depotB.id);
    }
    expect(await valueIds(valuesChief)).not.toContain(ab.id);
    expect(await visible(C.as('magasin'))).toEqual(expect.arrayContaining(legs.map((l) => l.id)));
    expect(await levelLocs(C.as('chef_chantier'))).not.toContain(storeB); // the quantities of B stay hidden
    const chiefLocs = (await t.asUser(C.as('chef_chantier'), (q) => q<{ id: string }>('SELECT id::text FROM locations'))).map((r) => r.id);
    expect(chiefLocs).not.toContain(storeB); // locations stays hidden even when a transfer exists
    const abTid = (await admin<{ t: string }>('SELECT transfer_id::text AS t FROM stock_movements WHERE id = $1', [ab.id]))[0]!.t;
    const depotBTid = (await admin<{ t: string }>('SELECT transfer_id::text AS t FROM stock_movements WHERE id = $1', [depotB.id]))[0]!.t;
    expect(await val<string | null>(C.as('chef_chantier'), 'SELECT app.shown_transfer_location_name($1, $2) AS v', [abTid, storeB])).toMatch(/Barrage Bin El Ouidane/);
    expect(await val<string | null>(C.as('chef_chantier'), 'SELECT app.shown_transfer_location_name($1, $2) AS v', [depotBTid, storeB])).toBeNull();
  });
});

describe('explicit price rights win (Ali 2026-11-19)', () => {
  it('a site role with purchase_prices.view: depot receipt values yes, other site receipt values no, no stock value', async () => {
    const pricer = await member('Chef prix A', '+212600000975', '{sites.view,stock.view_movements,purchase_prices.view}');
    await t.asUser(C.as('owner'), (q) =>
      q('SELECT app.set_chantier_members($1, $2::jsonb)', [siteA, JSON.stringify([C.co.userIds.chef_chantier, pricer.userId].map((u) => ({ user_id: u, role: 'chef' })))]),
    );
    const at = async (loc: string, type: string) =>
      (await admin<{ id: string }>('SELECT id::text FROM stock_movements WHERE location_id = $1 AND movement_type = $2', [loc, type])).map((r) => r.id);
    const depotReceipts = await at(C.cat.warehouse, 'receipt');
    const bReceipts = await at(storeB, 'receipt');
    const aTransfers = await at(storeA, 'transfer_in');
    expect(depotReceipts.length).toBeGreaterThan(0);
    expect(bReceipts.length).toBeGreaterThan(0); // the receipt into B of the receipts test
    const ids = await valueIds(pricer);
    expect(depotReceipts.every((id) => ids.includes(id))).toBe(true);
    expect(ids.some((id) => bReceipts.includes(id))).toBe(false);
    expect(ids.some((id) => aTransfers.includes(id))).toBe(false); // no stock_value.view
  });
});

describe('#150: stock-count reads show money only when app.can_see_stock_value()', () => {
  it('site-scoped with stock_value.view: first_count_progress, stock_count_sheet and stock_count_lines_page carry no money; owner and a non-scoped stock_value.view user unchanged', async () => {
    const countId = await val<string>(
      C.as('owner'),
      `SELECT app.stock_count_start_once($1, $2, NULL, NULL)::text AS v`, [uuid(), C.cat.warehouse]);
    type Progress = { valueCentimes: number | null; damagedValueCentimes: number | null };
    type Sheet = { lines: { valueCentimes: number | null }[] };
    const progress = (who: UserCtx) => val<Progress>(who, 'SELECT app.first_count_progress() AS v');
    const sheet = (who: UserCtx) => val<Sheet>(who, 'SELECT app.stock_count_sheet($1, true) AS v', [countId]);
    const page = (who: UserCtx) => val<{ rows: { valueCentimes: number | null }[] }>(who, 'SELECT app.stock_count_lines_page($1, NULL, $2, 0, 50) AS v', [countId, 'all']);

    expect(await val<boolean>(valuesChief, 'SELECT app.has_permission($1) AS v', ['stock_value.view'])).toBe(true);
    const sp = await progress(valuesChief);
    expect(sp.valueCentimes).toBeNull();
    expect(sp.damagedValueCentimes).toBeNull();
    expect((await sheet(valuesChief)).lines.every((l) => l.valueCentimes === null)).toBe(true);
    expect((await page(valuesChief)).rows.every((l) => l.valueCentimes === null)).toBe(true);

    for (const who of [C.as('owner'), memberOnly]) {
      const p = await progress(who);
      expect(p.valueCentimes).not.toBeNull();
      expect(p.damagedValueCentimes).not.toBeNull();
    }
    const ownerValue = (await progress(C.as('owner'))).valueCentimes;
    expect(ownerValue).toBeGreaterThan(0);
    expect((await progress(memberOnly)).valueCentimes).toBe(ownerValue);
    await t.asUser(C.as('owner'), (q) => q('SELECT app.stock_count_cancel($1)', [countId]));
  });
});
