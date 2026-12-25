// 0079 (REVIEW STOP: the row rule "a site chief sees only his sites", a stock location tied to a
// project). DB lines of plan-construction §8 that concern sites, lots, requests and the site store:
//   - row rule: the chief of site A reads nothing of site B (site, lots, members, requests, request
//     lines) and every write on B answers not_found; owner and sites.view_all pass; company wall on
//     every table; app_user writes nothing directly
//   - no price / cost for the chief: planned amount not granted, lot_planned_amount NULL, cost tags
//     need costs.view
//   - the site phone (shop account, draft-only role + site_requests.draft, member) drafts and never
//     decides; a draft-only role cannot hold sites.view
//   - site store: one site location per project, never the default warehouse, never made or changed
//     into another kind by save_location / app_user
//   - 'direct' store: a receipt of 10 m3 posts in and out at the receipt price in one transaction
//     (item totals back where they were, project materials = the receipt value) or none (closed
//     project); a later bill price change goes to the item, not the project; cancel needs the
//     direct use reversed first
//   - 'suivi' store: depot -> site transfer costs the project nothing; use at CMUP; count adjusts
//   - requests: number, replay, immutable, refuse / order / transfer once
//   - lots: names, planned amount needs costs.view, progress by chef / conducteur only, progress
//     weighted; cost tags; budget lines by lot only before the freeze (0009 trigger unchanged)
//   - create: Drive folders, existing project, closed project, twice, replay
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let C: InvoicingCo;
let Z: InvoicingCo; // another company
let siteA = '';
let siteB = '';
let chiefA = '';
let chiefB = '';
let phone = '';
let phoneRole = '';

const uuid = () => crypto.randomUUID();
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const rows = (who: UserCtx, sql: string, params: unknown[] = []) => t.asUser(who, (q) => q<Record<string, unknown>>(sql, params));
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));

const createSite = (who: UserCtx, name: string, mode: 'suivi' | 'direct' = 'suivi', details: object = {}, lots: string[] | null = null, event = uuid()) =>
  val<string>(who, `SELECT app.create_chantier_once($1, NULL, $2, NULL, $3::jsonb, $4, $5::text[])::text AS v`, [
    event,
    name,
    JSON.stringify(details),
    mode,
    lots,
  ]);
const setMembers = (who: UserCtx, project: string, members: { user_id: string; role: string }[]) =>
  t.asUser(who, (q) => q('SELECT app.set_chantier_members($1, $2::jsonb)', [project, JSON.stringify(members)]));
const draftRequest = (who: UserCtx, project: string, lines: object[] = [{ text: 'Ciment 50 kg', qty: 20 }], event = uuid()) =>
  val<string>(who, `SELECT app.draft_site_request_once($1, $2, NULL, 'urgent', $3::jsonb)::text AS v`, [event, project, JSON.stringify(lines)]);
const store = async (project: string) =>
  (await admin<{ id: string }>('SELECT site_location_id::text AS id FROM chantiers WHERE project_id = $1', [project]))[0]!.id;
const actuals = async (project: string) =>
  Number(await val<string>(C.as('owner'), 'SELECT (app.project_actuals($1)).materials_centimes::text AS v', [project]));
const itemCosts = async (item: string) =>
  (await admin<{ qty: string; value: string }>('SELECT total_qty_base::text AS qty, total_value_centimes::text AS value FROM item_costs WHERE item_id = $1', [item]))[0]!;
const level = async (item: string, location: string) =>
  (await admin<{ q: string }>('SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1 AND location_id = $2', [item, location]))[0]!.q;

/** A posted receipt of `qty` WOOD at `total` (VAT 0) into `location`. */
async function receive(qty: number, total: number, location: string): Promise<{ receipt: string; line: string }> {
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
  await t.asUser(C.as('owner'), (q) => q('SELECT app.post_receipt($1)', [receipt]));
  const line = (await admin<{ id: string }>('SELECT id::text FROM receipt_lines WHERE receipt_id = $1', [receipt]))[0]!.id;
  return { receipt, line };
}

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'BTP Atlas');
  Z = await seedInvoicing(t, 'BTP Rif');
  // 100 WOOD in the depot at 10.00 each.
  await t.asUser(C.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 100, 100000, 'test', NULL)`, [C.cat.wood, C.cat.warehouse]));
  siteA = await createSite(C.as('admin'), 'Villa Benali', 'suivi', { city: 'Fès', address: '12 rue des Oliviers' }, ['Gros œuvre', 'Électricité']);
  siteB = await createSite(C.as('admin'), 'Immeuble Saïss', 'suivi', { city: 'Meknès' });
  chiefA = C.co.userIds.chef_chantier;
  // A second chef (a custom copy of the template) for site B.
  chiefB = await val<string>(C.as('owner'), `SELECT app.create_member('Chef B', '+212600000901', $1, $2)::text AS v`, [
    C.co.roleIds.chef_chantier,
    `file:${uuid()}`,
  ]);
  // The site phone: a shop account on a draft-only role holding site_requests.draft.
  phoneRole = await val<string>(C.as('owner'), `SELECT app.create_role('Téléphone chantier')::text AS v`);
  await t.asUser(C.as('owner'), (q) => q(`SELECT app.set_role_permissions($1, '{site_requests.draft}')`, [phoneRole]));
  await admin('UPDATE company_roles SET draft_only = true WHERE id = $1', [phoneRole]);
  phone = (await admin<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Chantier A', true) RETURNING id::text AS id`))[0]!.id;
  await admin('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [C.co.companyId, phone, phoneRole]);
  await setMembers(C.as('admin'), siteA, [
    { user_id: chiefA, role: 'chef' },
    { user_id: phone, role: 'lecture' },
  ]);
  await setMembers(C.as('admin'), siteB, [{ user_id: chiefB, role: 'chef' }]);
});

afterAll(async () => {
  await t.db.close();
});

const chief = (u: string): UserCtx => ({ userId: u, companyId: C.co.companyId });

describe('create a chantier', () => {
  it('project + site store (suivi) + Drive Chantiers / <year> / <label> / 6 sub-folders + lots 1..n', async () => {
    const p = (await admin<{ year: number; number: number; name: string; status: string }>('SELECT year, number, name, status::text FROM projects WHERE id = $1', [siteA]))[0]!;
    expect(p).toMatchObject({ name: 'Villa Benali', status: 'draft' });
    const label = `${p.year}-${String(p.number).padStart(4, '0')} Villa Benali`;
    const loc = await admin<{ kind: string; name: string; project_id: string; site_mode: string; is_default: boolean }>(
      'SELECT kind::text, name, project_id::text, site_mode, is_default FROM locations WHERE id = $1',
      [await store(siteA)],
    );
    expect(loc).toEqual([{ kind: 'site', name: `Chantier ${label}`, project_id: siteA, site_mode: 'suivi', is_default: false }]);
    const folder = (await admin<{ id: string; name: string; parent: string }>(
      `SELECT f.id::text, f.name, p.name AS parent FROM chantiers c JOIN drive_folders f ON f.id = c.drive_folder_id JOIN drive_folders p ON p.id = f.parent_id WHERE c.project_id = $1`,
      [siteA],
    ))[0]!;
    expect(folder).toMatchObject({ name: label, parent: String(p.year) });
    const subs = await admin<{ name: string }>('SELECT name FROM drive_folders WHERE parent_id = $1 ORDER BY position', [folder.id]);
    expect(subs.map((s) => s.name)).toEqual(['1 Contrat', '2 Plans', '3 Situations', '4 Sous-traitants', '5 Journal et photos', '6 Réception']);
    const root = await admin<{ n: number }>(`SELECT count(*)::int AS n FROM drive_folders WHERE company_id = $1 AND system_key = 'chantiers'`, [C.co.companyId]);
    expect(root[0]!.n).toBe(1);
    const years = await admin<{ n: number }>(
      `SELECT count(*)::int AS n FROM drive_folders y JOIN drive_folders r ON r.id = y.parent_id WHERE r.company_id = $1 AND r.system_key = 'chantiers'`,
      [C.co.companyId],
    );
    expect(years[0]!.n).toBe(1); // site B reused the year folder
    const lots = await admin<{ no: number; name: string }>('SELECT no, name FROM project_lots WHERE project_id = $1 ORDER BY no', [siteA]);
    expect(lots).toEqual([{ no: 1, name: 'Gros œuvre' }, { no: 2, name: 'Électricité' }]);
    expect((await admin<{ city: string }>('SELECT city FROM chantiers WHERE project_id = $1', [siteA]))[0]!.city).toBe('Fès');
  });

  it('the workshop company (no chantier) has no Chantiers folder', async () => {
    const root = await admin<{ n: number }>(`SELECT count(*)::int AS n FROM drive_folders WHERE company_id = $1 AND system_key = 'chantiers'`, [Z.co.companyId]);
    expect(root[0]!.n).toBe(0);
  });

  it('replay: same event + same content -> same project; other content -> invalid_event', async () => {
    const e = uuid();
    const a = await createSite(C.as('owner'), 'Rejeu', 'direct', {}, null, e);
    expect(await createSite(C.as('owner'), 'Rejeu', 'direct', {}, null, e)).toBe(a);
    await expect(createSite(C.as('owner'), 'Rejeu 2', 'direct', {}, null, e)).rejects.toThrow('invalid_event');
  });

  it('on an existing project; twice -> invalid_transition; closed project -> project_closed; other company -> not_found', async () => {
    const owner = C.as('owner');
    const p = await val<string>(owner, `SELECT app.create_project('Dépôt', 'test/p.jpg')::text AS v`);
    const make = (project: string, who = owner) =>
      val<string>(who, `SELECT app.create_chantier_once($1, $2, NULL, NULL, '{}'::jsonb, NULL, NULL)::text AS v`, [uuid(), project]);
    expect(await make(p)).toBe(p);
    expect((await admin<{ m: string }>('SELECT site_mode AS m FROM locations WHERE project_id = $1', [p]))[0]!.m).toBe('direct');
    await expect(make(p)).rejects.toThrow('invalid_transition');
    const q = await val<string>(owner, `SELECT app.create_project('Annulé', 'test/p.jpg')::text AS v`);
    await t.asUser(owner, (x) => x(`SELECT app.cancel_project($1, 'test')`, [q]));
    await expect(make(q)).rejects.toThrow('project_closed');
    await expect(make(q, Z.as('owner'))).rejects.toThrow('not_found');
  });

  it('needs sites.manage (chef -> forbidden_role); a new project needs projects.manage too; bad mode / lots -> invalid_event', async () => {
    await expect(createSite(chief(chiefA), 'X')).rejects.toThrow('forbidden_role');
    await expect(createSite(C.as('ventes'), 'X')).rejects.toThrow('forbidden_role');
    await expect(createSite(C.as('owner'), 'X', 'oops' as 'suivi')).rejects.toThrow('invalid_event');
    await expect(createSite(C.as('owner'), 'X', 'suivi', {}, ['A', 'a'])).rejects.toThrow('invalid_event');
    await expect(createSite(C.as('owner'), 'X', 'suivi', { site_mode: 'direct' })).rejects.toThrow('invalid_event');
    await expect(createSite(C.as('owner'), 'X', 'suivi', { latitude: 34.0 })).rejects.toThrow('invalid_event');
  });
});

describe('the row rule: a site chief sees only his sites', () => {
  const visible = async (who: UserCtx) => ({
    sites: (await rows(who, 'SELECT project_id::text AS p FROM chantiers ORDER BY 1')).map((r) => r.p),
    lots: (await rows(who, 'SELECT DISTINCT project_id::text AS p FROM project_lots ORDER BY 1')).map((r) => r.p),
    members: (await rows(who, 'SELECT DISTINCT project_id::text AS p FROM chantier_members ORDER BY 1')).map((r) => r.p),
    requests: (await rows(who, 'SELECT DISTINCT project_id::text AS p FROM site_requests ORDER BY 1')).map((r) => r.p),
    lines: (await rows(who, 'SELECT count(*)::int AS n FROM site_request_lines'))[0]!.n,
  });
  let reqA = '';
  let reqB = '';

  beforeAll(async () => {
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.save_project_lot($1, '{"name": "Plomberie"}'::jsonb)`, [siteB]));
    reqA = await draftRequest(chief(chiefA), siteA);
    reqB = await draftRequest(chief(chiefB), siteB, [{ text: 'Fer 12', qty: 3 }, { item_id: C.cat.wood, qty: 4, unit_id: C.cat.piece }]);
  });

  it('chief A: site A only (site, lots, members, requests, request lines); chief B: site B only', async () => {
    const a = await visible(chief(chiefA));
    expect(a.sites).toEqual([siteA]);
    expect(a.lots).toEqual([siteA]);
    expect(a.members).toEqual([siteA]);
    expect(a.requests).toEqual([siteA]);
    const linesA = await rows(chief(chiefA), 'SELECT request_id::text AS r FROM site_request_lines');
    expect(new Set(linesA.map((r) => r.r))).toEqual(new Set([reqA]));
    const b = await visible(chief(chiefB));
    expect(b.sites).toEqual([siteB]);
    expect(b.requests).toEqual([siteB]);
    expect(b.lines).toBe(2);
  });

  it('owner, admin and achats (sites.view_all) see both; ventes / checker / worker / production (not members) see none', async () => {
    for (const r of ['owner', 'admin', 'achats'] as const) {
      const v = await visible(C.as(r));
      expect([r, v.sites.includes(siteA) && v.sites.includes(siteB), v.requests.length]).toEqual([r, true, 2]);
    }
    for (const r of ['ventes', 'checker', 'worker', 'production'] as const) {
      expect([r, await visible(C.as(r))]).toEqual([r, { sites: [], lots: [], members: [], requests: [], lines: 0 }]);
    }
  });

  it('a member without any site code still reads his site (the membership is the grant)', async () => {
    const v = await visible(chief(phone));
    expect(v.sites).toEqual([siteA]);
  });

  it('chief A writing on site B: every function -> not_found', async () => {
    const a = chief(chiefA);
    await expect(draftRequest(a, siteB)).rejects.toThrow('not_found');
    const lotB = (await admin<{ id: string }>('SELECT id::text FROM project_lots WHERE project_id = $1 LIMIT 1', [siteB]))[0]!.id;
    await expect(t.asUser(a, (q) => q('SELECT app.set_lot_progress($1, 5000)', [lotB]))).rejects.toThrow('not_found');
    await expect(t.asUser(a, (q) => q('SELECT * FROM app.chantier_progress($1)', [siteB]))).rejects.toThrow('not_found');
  });

  it('company wall: the other company owner sees nothing of C on any site table; its functions answer not_found', async () => {
    const z = Z.as('owner');
    for (const tb of ['chantiers', 'project_lots', 'project_cost_lots', 'chantier_members', 'site_requests', 'site_request_lines']) {
      expect([tb, (await rows(z, `SELECT 1 FROM ${tb}`)).length]).toEqual([tb, 0]);
    }
    await expect(t.asUser(z, (q) => q('SELECT * FROM app.chantier_progress($1)', [siteA]))).rejects.toThrow('not_found');
    await expect(t.asUser(z, (q) => q(`SELECT app.update_chantier($1, '{"city": "X"}'::jsonb)`, [siteA]))).rejects.toThrow('not_found');
    await expect(setMembers(z, siteA, [])).rejects.toThrow('not_found');
    await expect(draftRequest(z, siteA)).rejects.toThrow('not_found');
    await expect(t.asUser(z, (q) => q(`SELECT app.refuse_site_request($1, 'non')`, [reqA]))).rejects.toThrow('not_found');
    expect(await val<boolean>(z, 'SELECT app.can_see_site($1) AS v', [siteA])).toBe(false);
  });

  it('app_user writes nothing directly (no INSERT / UPDATE / DELETE on any site table)', async () => {
    const o = C.as('owner');
    await expect(t.asUser(o, (q) => q(`UPDATE chantiers SET city = 'X' WHERE project_id = $1`, [siteA]))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(o, (q) => q(`DELETE FROM chantier_members WHERE project_id = $1`, [siteA]))).rejects.toThrow(/permission denied/);
    await expect(
      t.asUser(o, (q) => q(`INSERT INTO chantier_members (company_id, project_id, user_id, role, added_by) VALUES ($1, $2, $3, 'chef', $3)`, [C.co.companyId, siteB, chiefA])),
    ).rejects.toThrow(/permission denied/);
    await expect(t.asUser(o, (q) => q(`UPDATE site_requests SET status = 'refuse' WHERE id = $1`, [reqA]))).rejects.toThrow(/permission denied/);
  });

  it('removing chief A from site A hides it at once; adding him back shows it again (audited)', async () => {
    await setMembers(C.as('admin'), siteA, [{ user_id: phone, role: 'lecture' }]);
    expect((await visible(chief(chiefA))).sites).toEqual([]);
    await setMembers(C.as('admin'), siteA, [
      { user_id: chiefA, role: 'chef' },
      { user_id: phone, role: 'lecture' },
    ]);
    expect((await visible(chief(chiefA))).sites).toEqual([siteA]);
    const audit = await admin<{ action: string }>(
      `SELECT action FROM audit_log WHERE table_name = 'chantier_members' AND row_id = $1 ORDER BY id`,
      [`${siteA}:${chiefA}`],
    );
    expect(audit.map((a) => a.action)).toEqual(['insert', 'delete', 'insert']);
  });

  it('set_members: unknown user -> not_found, twice the same user / bad role -> invalid_event, chef -> forbidden_role', async () => {
    await expect(setMembers(C.as('admin'), siteA, [{ user_id: uuid(), role: 'chef' }])).rejects.toThrow('not_found');
    await expect(setMembers(C.as('admin'), siteA, [{ user_id: Z.co.userIds.owner, role: 'chef' }])).rejects.toThrow('not_found');
    await expect(setMembers(C.as('admin'), siteA, [{ user_id: chiefA, role: 'chef' }, { user_id: chiefA, role: 'lecture' }])).rejects.toThrow('invalid_event');
    await expect(setMembers(C.as('admin'), siteA, [{ user_id: chiefA, role: 'boss' }])).rejects.toThrow('invalid_event');
    await expect(setMembers(chief(chiefA), siteA, [])).rejects.toThrow('forbidden_role');
  });
});

describe('no price, no cost for the site chief', () => {
  it('planned amount: chief and admin cannot select the column; lot_planned_amount NULL without costs.view; owner reads it', async () => {
    const lot = (await admin<{ id: string }>('SELECT id::text FROM project_lots WHERE project_id = $1 AND no = 1', [siteA]))[0]!.id;
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.save_project_lot($1, $2::jsonb)`, [siteA, JSON.stringify({ id: lot, planned_amount_centimes: 5000000 })]));
    for (const who of [chief(chiefA), C.as('admin')]) {
      await expect(t.asUser(who, (q) => q('SELECT planned_amount_centimes FROM project_lots'))).rejects.toThrow(/permission denied/);
      expect(await val<string | null>(who, 'SELECT app.lot_planned_amount($1)::text AS v', [lot])).toBeNull();
    }
    expect(await val<string>(C.as('owner'), 'SELECT app.lot_planned_amount($1)::text AS v', [lot])).toBe('5000000');
    expect(await val<string>(C.as('finance'), 'SELECT app.lot_planned_amount($1)::text AS v', [lot])).toBeNull(); // finance: costs.view but not a member, no view_all
    // Writing a planned amount needs costs.view: admin (sites.manage, no costs.view) -> forbidden_role, nothing saved.
    await expect(
      t.asUser(C.as('admin'), (q) => q(`SELECT app.save_project_lot($1, $2::jsonb)`, [siteA, JSON.stringify({ id: lot, name: 'Renommé', planned_amount_centimes: 1 })])),
    ).rejects.toThrow('forbidden_role');
    expect((await admin<{ name: string }>('SELECT name FROM project_lots WHERE id = $1', [lot]))[0]!.name).toBe('Gros œuvre');
  });

  it('chief: no item_costs, no movement values, no budget lines', async () => {
    const c = chief(chiefA);
    expect((await rows(c, 'SELECT 1 FROM item_costs')).length).toBe(0);
    expect((await rows(c, 'SELECT 1 FROM project_budget_lines')).length).toBe(0);
    await expect(t.asUser(c, (q) => q('SELECT value_centimes FROM stock_movements'))).rejects.toThrow(/permission denied/);
  });
});

describe('site phone: drafts, never decides', () => {
  it('a member shop account drafts a request; refuse / order / transfer / use -> forbidden_role', async () => {
    const p = chief(phone);
    const r = await draftRequest(p, siteA);
    await expect(t.asUser(p, (q) => q(`SELECT app.refuse_site_request($1, 'non')`, [r]))).rejects.toThrow('forbidden_role');
    await expect(
      t.asUser(p, (q) => q(`SELECT app.site_request_to_po_once($1, $2, $3, '[]'::jsonb, NULL)`, [uuid(), r, C.p.supplier])),
    ).rejects.toThrow('forbidden_role');
    await expect(
      t.asUser(p, (q) => q(`SELECT app.site_request_to_transfer_once($1, $2, $3, '[]'::jsonb)`, [uuid(), r, C.cat.warehouse])),
    ).rejects.toThrow('forbidden_role');
    await expect(
      t.asUser(p, (q) => q(`SELECT app.site_stock_use_once($1, $2, $3, NULL, 1)`, [uuid(), siteA, C.cat.wood])),
    ).rejects.toThrow('forbidden_role');
    await expect(t.asUser(p, (q) => q(`SELECT app.update_chantier($1, '{}'::jsonb)`, [siteA]))).rejects.toThrow('forbidden_role');
  });

  it('a draft-only role cannot be given sites.view (not shop-safe)', async () => {
    await expect(t.asUser(C.as('owner'), (q) => q(`SELECT app.set_role_permissions($1, '{site_requests.draft,sites.view}')`, [phoneRole]))).rejects.toThrow(
      'draft_only_role',
    );
  });
});

describe('site store location', () => {
  it('one site location per project, never default, never through save_location or a direct insert', async () => {
    const o = C.as('owner');
    const loc = await store(siteA);
    await expect(
      admin(`INSERT INTO locations (company_id, kind, name, project_id, site_mode) VALUES ($1, 'site', 'Bis', $2, 'suivi')`, [C.co.companyId, siteA]),
    ).rejects.toThrow(/locations_one_site_per_project/);
    await expect(admin(`UPDATE locations SET is_default = true WHERE id = $1`, [loc])).rejects.toThrow(/check constraint/);
    await expect(t.asUser(o, (q) => q(`SELECT app.save_location($1::jsonb)`, [JSON.stringify({ kind: 'site', name: 'S' })]))).rejects.toThrow('invalid_event');
    await expect(t.asUser(o, (q) => q(`SELECT app.save_location($1::jsonb)`, [JSON.stringify({ id: loc, kind: 'warehouse' })]))).rejects.toThrow('invalid_event');
    await expect(t.asUser(o, (q) => q(`SELECT app.save_location($1::jsonb)`, [JSON.stringify({ id: loc, is_default: true })]))).rejects.toThrow('invalid_event');
    await expect(
      t.asUser(o, (q) => q(`INSERT INTO locations (company_id, kind, name, project_id, site_mode) VALUES ($1, 'site', 'X', $2, 'suivi')`, [C.co.companyId, siteB])),
    ).rejects.toThrow(/permission denied/);
    await expect(t.asUser(o, (q) => q(`UPDATE locations SET kind = 'warehouse' WHERE id = $1`, [loc]))).rejects.toThrow(/check constraint/);
    // A rename stays possible (catalog.edit), the tie to the project does not move.
    await t.asUser(o, (q) => q(`SELECT app.save_location($1::jsonb)`, [JSON.stringify({ id: loc, name: 'Magasin villa' })]));
    expect((await admin<{ p: string }>('SELECT project_id::text AS p FROM locations WHERE id = $1', [loc]))[0]!.p).toBe(siteA);
  });
});

describe("'direct' site store (bulk materials)", () => {
  let site = '';
  let loc = '';
  beforeAll(async () => {
    site = await createSite(C.as('owner'), 'Dalle Zitoune', 'direct');
    loc = await store(site);
  });

  it('receipt of 10 at 1 500.00 into the store: in and out at the receipt price, item totals unchanged, project materials = 150 000', async () => {
    const before = await itemCosts(C.cat.wood);
    await receive(10, 150000, loc);
    const m = await admin<{ type: string; qty: string; value: string; source: string; project: string | null }>(
      `SELECT movement_type::text AS type, qty_base::text AS qty, value_centimes::text AS value, source_type AS source, project_id::text AS project
         FROM stock_movements WHERE location_id = $1 ORDER BY seq`,
      [loc],
    );
    expect(m).toEqual([
      { type: 'receipt', qty: '10.000', value: '150000', source: 'receipt_line', project: null },
      { type: 'issue_production', qty: '-10.000', value: '-150000', source: 'site_direct', project: site },
    ]);
    expect(await itemCosts(C.cat.wood)).toEqual(before);
    expect(await level(C.cat.wood, loc)).toBe('0.000');
    expect(await actuals(site)).toBe(150000);
  });

  it('closed / cancelled project: the receipt is refused, nothing posted (both rows or none)', async () => {
    const s = await createSite(C.as('owner'), 'Annulé direct', 'direct');
    const l = await store(s);
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.cancel_project($1, 'test')`, [s]));
    const before = await itemCosts(C.cat.wood);
    await expect(receive(5, 50000, l)).rejects.toThrow('project_closed');
    expect((await admin('SELECT 1 FROM stock_movements WHERE location_id = $1', [l])).length).toBe(0);
    expect(await itemCosts(C.cat.wood)).toEqual(before);
  });

  it('a later price change on the bill (0026): revaluation of the ITEM (stock in the depot), the project keeps the receipt price', async () => {
    const { line } = await receive(10, 100000, loc);
    expect(await actuals(site)).toBe(250000);
    const before = await itemCosts(C.cat.wood);
    const bill = await val<string>(
      C.as('owner'),
      `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice')::text AS v`,
      [
        uuid(),
        JSON.stringify({ supplier_id: C.p.supplier, supplier_ref: 'F-DIRECT', invoice_date: '2026-01-15', total_centimes: 120000, vat_centimes: 0 }),
        JSON.stringify([{ item_id: C.cat.wood, unit_id: C.cat.piece, qty: 10, line_total_centimes: 120000, vat_centimes: 0, receipt_line_id: line }]),
      ],
    );
    await t.asUser(C.as('owner'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [bill]));
    const diff = await admin<{ diff: string; posted: boolean }>('SELECT price_diff_centimes::text AS diff, price_diff_posted AS posted FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [bill]);
    expect(diff).toEqual([{ diff: '20000', posted: true }]);
    expect(await actuals(site)).toBe(250000);
    const after = await itemCosts(C.cat.wood);
    expect([after.qty, Number(after.value) - Number(before.value)]).toEqual([before.qty, 20000]);
  });

  it('cancel a direct receipt: insufficient_stock until its use is reversed (stock.reverse), then it cancels; project back', async () => {
    const { receipt } = await receive(4, 40000, loc);
    expect(await actuals(site)).toBe(290000);
    await expect(t.asUser(C.as('owner'), (q) => q(`SELECT app.cancel_receipt_once(gen_random_uuid(), $1, 'erreur')`, [receipt]))).rejects.toThrow('insufficient_stock');
    const use = (
      await admin<{ id: string }>(
        `SELECT u.id::text FROM stock_movements u JOIN receipt_lines l ON l.stock_movement_id = u.source_id WHERE u.source_type = 'site_direct' AND l.receipt_id = $1`,
        [receipt],
      )
    )[0]!.id;
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.reverse_stock_movement($1, 'retour')`, [use]));
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.cancel_receipt_once(gen_random_uuid(), $1, 'erreur')`, [receipt]));
    expect(await actuals(site)).toBe(250000);
    expect(await level(C.cat.wood, loc)).toBe('0.000');
  });
});

describe("'suivi' site store: transfer, use, count", () => {
  it('depot -> site transfer costs nothing; use 3 at CMUP costs the project; count 5 of 7 -> adjustment -2 with the project; same count again -> nothing', async () => {
    const site = await createSite(C.as('owner'), 'Suivi Agdal', 'suivi');
    const loc = await store(site);
    const o = C.as('owner');
    const req = await draftRequest(o, site, [{ item_id: C.cat.wood, qty: 10, unit_id: C.cat.piece }]);
    await t.asUser(o, (q) =>
      q(`SELECT app.site_request_to_transfer_once($1, $2, $3, $4::jsonb)`, [uuid(), req, C.cat.warehouse, JSON.stringify([{ item_id: C.cat.wood, qty_base: 10 }])]),
    );
    expect(await level(C.cat.wood, loc)).toBe('10.000');
    expect(await actuals(site)).toBe(0);
    const cmup = await val<string>(o, 'SELECT round(total_value_centimes::numeric / total_qty_base)::text AS v FROM item_costs WHERE item_id = $1', [C.cat.wood]);
    const use = await val<string>(o, `SELECT app.site_stock_use_once($1, $2, $3, NULL, 3)::text AS v`, [uuid(), site, C.cat.wood]);
    const used = await admin<{ value: string; project: string; source: string }>(
      'SELECT value_centimes::text AS value, project_id::text AS project, source_type AS source FROM stock_movements WHERE id = $1',
      [use],
    );
    expect(used[0]).toMatchObject({ project: site, source: 'site_use' });
    expect(Math.abs(Number(used[0]!.value))).toBe(3 * Number(cmup));
    expect(await actuals(site)).toBe(-Number(used[0]!.value));
    await expect(t.asUser(o, (q) => q(`SELECT app.site_stock_use_once($1, $2, $3, NULL, 100)`, [uuid(), site, C.cat.wood]))).rejects.toThrow('insufficient_stock');
    const e = uuid();
    const adj = await val<string>(o, `SELECT app.site_stock_count_once($1, $2, $3, NULL, 5)::text AS v`, [e, site, C.cat.wood]);
    const a = await admin<{ qty: string; project: string }>('SELECT qty_base::text AS qty, project_id::text AS project FROM stock_movements WHERE id = $1', [adj]);
    expect(a).toEqual([{ qty: '-2.000', project: site }]);
    expect(await val<string>(o, `SELECT app.site_stock_count_once($1, $2, $3, NULL, 5)::text AS v`, [e, site, C.cat.wood])).toBe(adj); // replay
    expect(await val<string | null>(o, `SELECT app.site_stock_count_once($1, $2, $3, NULL, 5)::text AS v`, [uuid(), site, C.cat.wood])).toBeNull();
    expect(await level(C.cat.wood, loc)).toBe('5.000');
  });
});

describe('material requests', () => {
  it('number per year, replay, immutable lines, refuse once; lines need an item, a text or a photo', async () => {
    const a = chief(chiefA);
    const e = uuid();
    const r1 = await draftRequest(a, siteA, [{ text: 'Sable', qty: 6 }], e);
    expect(await draftRequest(a, siteA, [{ text: 'Sable', qty: 6 }], e)).toBe(r1);
    await expect(draftRequest(a, siteA, [{ text: 'Gravette', qty: 6 }], e)).rejects.toThrow('invalid_event');
    const n = await admin<{ number: number; status: string; asked_by: string }>('SELECT number, status, asked_by::text FROM site_requests WHERE id = $1', [r1]);
    expect(n[0]).toMatchObject({ status: 'demande', asked_by: chiefA });
    expect(n[0]!.number).toBeGreaterThan(0);
    await expect(draftRequest(a, siteA, [{ qty: 1 }])).rejects.toThrow('invalid_event');
    await expect(draftRequest(a, siteA, [{ text: 'x', qty: 0 }])).rejects.toThrow('invalid_quantity');
    await expect(draftRequest(a, siteA, [{ text: 'x', qty: 1, photo_path: 'http://x' }])).rejects.toThrow('invalid_event');
    await expect(draftRequest(a, siteA, [])).rejects.toThrow('invalid_event');
    await expect(admin(`UPDATE site_request_lines SET qty = 1 WHERE request_id = $1`, [r1])).rejects.toThrow('immutable_row');
    await expect(t.asUser(C.as('admin'), (q) => q(`SELECT app.refuse_site_request($1, ' ')`, [r1]))).rejects.toThrow('invalid_event');
    await t.asUser(C.as('admin'), (q) => q(`SELECT app.refuse_site_request($1, 'Déjà livré')`, [r1]));
    await expect(t.asUser(C.as('admin'), (q) => q(`SELECT app.refuse_site_request($1, 'encore')`, [r1]))).rejects.toThrow('invalid_transition');
    await expect(admin(`UPDATE site_requests SET note = 'x' WHERE id = $1`, [r1])).rejects.toThrow('immutable_row');
  });

  it('to purchase order (purchases.manage): a draft PO, status commande, once; chef -> forbidden_role', async () => {
    const r = await draftRequest(chief(chiefA), siteA, [{ item_id: C.cat.wood, qty: 8, unit_id: C.cat.piece }]);
    const lines = JSON.stringify([{ item_id: C.cat.wood, unit_id: C.cat.piece, qty: 8, line_total_centimes: 80000, vat_centimes: 0 }]);
    await expect(
      t.asUser(chief(chiefA), (q) => q(`SELECT app.site_request_to_po_once($1, $2, $3, $4::jsonb, NULL)`, [uuid(), r, C.p.supplier, lines])),
    ).rejects.toThrow('forbidden_role');
    const e = uuid();
    const po = await val<string>(C.as('admin'), `SELECT app.site_request_to_po_once($1, $2, $3, $4::jsonb, NULL)::text AS v`, [e, r, C.p.supplier, lines]);
    expect(await val<string>(C.as('admin'), `SELECT app.site_request_to_po_once($1, $2, $3, $4::jsonb, NULL)::text AS v`, [e, r, C.p.supplier, lines])).toBe(po);
    const s = await admin<{ status: string; po: string }>('SELECT status, purchase_order_id::text AS po FROM site_requests WHERE id = $1', [r]);
    expect(s).toEqual([{ status: 'commande', po }]);
    expect((await admin<{ s: string }>('SELECT status::text AS s FROM purchase_orders WHERE id = $1', [po]))[0]!.s).toBe('draft');
    await expect(
      t.asUser(C.as('admin'), (q) => q(`SELECT app.site_request_to_po_once($1, $2, $3, $4::jsonb, NULL)`, [uuid(), r, C.p.supplier, lines])),
    ).rejects.toThrow('invalid_transition');
  });

  it('a buyer role without the site codes (purchases.manage only, not a member) cannot see the request -> not_found', async () => {
    const r = await draftRequest(chief(chiefA), siteA);
    const role = await val<string>(C.as('owner'), `SELECT app.create_role('Acheteur sans chantier')::text AS v`);
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.set_role_permissions($1, '{purchases.manage}')`, [role]));
    const buyer = await val<string>(C.as('owner'), `SELECT app.create_member('Acheteur', '+212600000903', $1, $2)::text AS v`, [role, `file:${uuid()}`]);
    await expect(
      t.asUser(chief(buyer), (q) => q(`SELECT app.site_request_to_po_once($1, $2, $3, '[]'::jsonb, NULL)`, [uuid(), r, C.p.supplier])),
    ).rejects.toThrow('not_found');
  });

  it('achats template (sites.view_all) orders from a request', async () => {
    const r = await draftRequest(chief(chiefA), siteA);
    const lines = JSON.stringify([{ item_id: C.cat.wood, unit_id: C.cat.piece, qty: 1, line_total_centimes: 1000, vat_centimes: 0 }]);
    await t.asUser(C.as('achats'), (q) => q(`SELECT app.site_request_to_po_once($1, $2, $3, $4::jsonb, NULL)`, [uuid(), r, C.p.supplier, lines]));
    expect((await admin<{ s: string }>('SELECT status AS s FROM site_requests WHERE id = $1', [r]))[0]!.s).toBe('commande');
  });

  it('order / transfer refused on a cancelled project or an archived site (project_closed)', async () => {
    const o = C.as('owner');
    const lines = JSON.stringify([{ item_id: C.cat.wood, unit_id: C.cat.piece, qty: 1, line_total_centimes: 1000, vat_centimes: 0 }]);
    const tr = JSON.stringify([{ item_id: C.cat.wood, qty_base: 1 }]);
    const s1 = await createSite(o, 'A annuler', 'suivi');
    const r1 = await draftRequest(o, s1);
    await t.asUser(o, (q) => q(`SELECT app.cancel_project($1, 'test')`, [s1]));
    await expect(t.asUser(o, (q) => q(`SELECT app.site_request_to_po_once($1, $2, $3, $4::jsonb, NULL)`, [uuid(), r1, C.p.supplier, lines]))).rejects.toThrow('project_closed');
    const s2 = await createSite(o, 'A archiver', 'suivi');
    const r2 = await draftRequest(o, s2);
    const r3 = await draftRequest(o, s2);
    await t.asUser(o, (q) => q(`SELECT app.update_chantier($1, '{"archived": true}'::jsonb)`, [s2]));
    await expect(t.asUser(o, (q) => q(`SELECT app.site_request_to_po_once($1, $2, $3, $4::jsonb, NULL)`, [uuid(), r2, C.p.supplier, lines]))).rejects.toThrow('project_closed');
    await expect(t.asUser(o, (q) => q(`SELECT app.site_request_to_transfer_once($1, $2, $3, $4::jsonb)`, [uuid(), r3, C.cat.warehouse, tr]))).rejects.toThrow('project_closed');
    const st = await admin<{ s: string }>('SELECT DISTINCT status AS s FROM site_requests WHERE id = ANY($1::uuid[])', [[r1, r2, r3]]);
    expect(st.map((x) => x.s)).toEqual(['demande']);
  });

  it('closed project or archived site: no new request (project_closed)', async () => {
    const s = await createSite(C.as('owner'), 'Archivé', 'suivi');
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.update_chantier($1, '{"archived": true}'::jsonb)`, [s]));
    await expect(draftRequest(C.as('owner'), s)).rejects.toThrow('project_closed');
  });
});

describe('lots, progress, cost tags, budget lines', () => {
  it('names unique per site (code_taken); progress by a chef member, not by a lecture member (forbidden_role)', async () => {
    const o = C.as('owner');
    await expect(t.asUser(o, (q) => q(`SELECT app.save_project_lot($1, '{"name": "gros ŒUVRE"}'::jsonb)`, [siteA]))).rejects.toThrow('code_taken');
    const lot = await val<string>(o, `SELECT app.save_project_lot($1, '{"name": "Peinture"}'::jsonb)::text AS v`, [siteA]);
    expect((await admin<{ no: number }>('SELECT no FROM project_lots WHERE id = $1', [lot]))[0]!.no).toBe(3);
    await t.asUser(chief(chiefA), (q) => q('SELECT app.set_lot_progress($1, 4000)', [lot]));
    await expect(t.asUser(chief(phone), (q) => q('SELECT app.set_lot_progress($1, 4000)', [lot]))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(chief(chiefA), (q) => q('SELECT app.set_lot_progress($1, 10001)', [lot]))).rejects.toThrow('invalid_event');
    const r = await admin<{ bp: number; by: string }>('SELECT progress_bp AS bp, progress_by::text AS by FROM project_lots WHERE id = $1', [lot]);
    expect(r).toEqual([{ bp: 4000, by: chiefA }]);
  });

  it('chantier_progress: weighted by planned amounts when every lot has one, else equal weights; none without lots', async () => {
    const o = C.as('owner');
    const s = await createSite(o, 'Progrès', 'suivi', {}, ['A', 'B']);
    const ids = (await admin<{ id: string }>('SELECT id::text FROM project_lots WHERE project_id = $1 ORDER BY no', [s])).map((x) => x.id);
    await t.asUser(o, (q) => q('SELECT app.set_lot_progress($1, 10000)', [ids[0]]));
    const prog = async () => (await rows(o, 'SELECT physical_bp, financial_bp, physical_source FROM app.chantier_progress($1)', [s]))[0];
    expect(await prog()).toEqual({ physical_bp: 5000, financial_bp: null, physical_source: 'lots' });
    await t.asUser(o, (q) => q(`SELECT app.save_project_lot($1, $2::jsonb)`, [s, JSON.stringify({ id: ids[0], planned_amount_centimes: 300 })]));
    expect((await prog())!.physical_bp).toBe(5000); // B has no amount yet: still equal weights
    await t.asUser(o, (q) => q(`SELECT app.save_project_lot($1, $2::jsonb)`, [s, JSON.stringify({ id: ids[1], planned_amount_centimes: 100 })]));
    expect((await prog())!.physical_bp).toBe(7500);
    const empty = await createSite(o, 'Sans lots', 'suivi');
    expect((await rows(o, 'SELECT physical_bp, physical_source FROM app.chantier_progress($1)', [empty]))[0]).toEqual({ physical_bp: null, physical_source: null });
  });

  it('cost tags: a cost row of the project gets one lot, moves to another, comes back to none; foreign rows refused; sites.manage needed; read with costs.view or sites.manage', async () => {
    const o = C.as('owner');
    const site = await createSite(o, 'Tags', 'suivi', {}, ['L1', 'L2']);
    const [l1, l2] = (await admin<{ id: string }>('SELECT id::text FROM project_lots WHERE project_id = $1 ORDER BY no', [site])).map((x) => x.id);
    const m = await val<string>(o, `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'issue_production', 1, NULL, 'test', NULL, $3)::text AS v`, [C.cat.wood, C.cat.warehouse, site]);
    const other = await val<string>(o, `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'issue_production', 1, NULL, 'test', NULL, $3)::text AS v`, [C.cat.wood, C.cat.warehouse, siteA]);
    const tag = (who: UserCtx, src: string, lot: string | null, project = site) =>
      t.asUser(who, (q) => q(`SELECT app.assign_cost_lot($1, 'stock_movement', $2, $3)`, [project, src, lot]));
    await tag(o, m, l1!);
    await tag(o, m, l2!);
    expect(await admin<{ lot: string }>(`SELECT lot_id::text AS lot FROM project_cost_lots WHERE source_id = $1`, [m])).toEqual([{ lot: l2 }]);
    await expect(tag(o, other, l1!)).rejects.toThrow('not_found');
    await expect(tag(o, m, (await admin<{ id: string }>('SELECT id::text FROM project_lots WHERE project_id = $1 LIMIT 1', [siteA]))[0]!.id)).rejects.toThrow('not_found');
    await expect(tag(C.as('finance'), m, l1!)).rejects.toThrow('forbidden_role'); // costs.view alone does not tag
    await expect(t.asUser(o, (q) => q(`SELECT app.assign_cost_lot($1, 'timesheet_line', $2, $3)`, [site, uuid(), l1]))).rejects.toThrow('not_found');
    expect((await rows(C.as('finance'), 'SELECT 1 FROM project_cost_lots')).length).toBe(0); // costs.view, not on the site
    expect((await rows(o, 'SELECT 1 FROM project_cost_lots WHERE source_id = $1', [m])).length).toBe(1);
    expect((await rows(C.as('admin'), 'SELECT 1 FROM project_cost_lots WHERE source_id = $1', [m])).length).toBe(1); // sites.manage
    expect((await rows(chief(chiefA), 'SELECT 1 FROM project_cost_lots')).length).toBe(0); // the chief: neither
    await tag(o, m, null);
    expect((await admin('SELECT 1 FROM project_cost_lots WHERE source_id = $1', [m])).length).toBe(0);
  });

  it('reconciles tagged lot costs and nets stock reversals in the original bucket', async () => {
    const owner = C.as('owner');
    const project = await createSite(owner, 'Répartition fictive', 'suivi', {}, ['A', 'B']);
    const [a, b] = await admin<{ id: string }>('SELECT id::text FROM project_lots WHERE project_id = $1 ORDER BY no', [project]);
    const movement = await val<string>(owner, `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL,
      'issue_production', 1, NULL, 'test', NULL, $3)::text AS v`, [C.cat.wood, C.cat.warehouse, project]);
    const cost = await actuals(project);
    expect(cost).toBeGreaterThan(0);
    const tag = (lot: string | null) => rows(owner, "SELECT app.assign_cost_lot($1, 'stock_movement', $2, $3)",
      [project, movement, lot]);
    const sql = 'SELECT app.chantier_costs_by_lot($1) AS v';
    const get = () => val(owner, sql, [project]);
    const expected = (first: number, second: number, unassigned: number, total = cost) => ({
      lots: [
        { lotId: a!.id, name: 'A', plannedAmountCentimes: 20_000, actualCentimes: first },
        { lotId: b!.id, name: 'B', plannedAmountCentimes: null, actualCentimes: second },
      ],
      unassignedCentimes: unassigned, totalCentimes: total,
    });
    await rows(owner, 'SELECT app.save_project_lot($1, $2::jsonb)', [project,
      JSON.stringify({ id: a!.id, planned_amount_centimes: 20_000 })]);
    await tag(a!.id);
    expect(await get()).toEqual(expected(cost, 0, 0));
    await tag(b!.id);
    expect(await get()).toEqual(expected(0, cost, 0));
    const reversal = await val<string>(owner, 'SELECT app.reverse_stock_movement($1, $2)::text AS v', [movement, 'Correction fictive']);
    expect(await get()).toEqual(expected(0, 0, 0, 0));
    const reversalTag = (lot: string | null, target = project) => rows(owner,
      "SELECT app.assign_cost_lot($1, 'stock_movement', $2, $3)", [target, reversal, lot]);
    const tags = () => admin('SELECT source_id, lot_id FROM project_cost_lots WHERE company_id = $1 AND source_id = ANY($2::uuid[])',
      [C.co.companyId, [movement, reversal]]);
    await expect(reversalTag(null, siteA)).rejects.toThrow('not_found');
    expect(await tags()).toEqual([{ source_id: movement, lot_id: b!.id }]);
    await reversalTag(a!.id);
    expect(await tags()).toEqual([{ source_id: movement, lot_id: a!.id }]);
    expect(await get()).toEqual(expected(0, 0, 0, 0));
    await reversalTag(null);
    expect(await tags()).toEqual([]);
    expect(await get()).toEqual(expected(0, 0, 0, 0));
    const untagged = await val<string>(owner, `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL,
      'issue_production', 1, NULL, 'test', NULL, $3)::text AS v`, [C.cat.wood, C.cat.warehouse, project]);
    expect(await get()).toEqual(expected(0, 0, cost));
    await rows(owner, 'SELECT app.reverse_stock_movement($1, $2)', [untagged, 'Correction sans lot']);
    expect(await get()).toEqual(expected(0, 0, 0, 0));

    // The tag is only attribution. Draft hours are excluded until validated.
    const log = await val<string>(owner, 'SELECT app.timesheet_log_once($1, $2, $3, NULL, $4, $5, NULL)::text AS v',
      [uuid(), C.prod.e1, project, '2026-01-15', 60]);
    await rows(owner, "SELECT app.assign_cost_lot($1, 'timesheet_line', $2, $3)", [project, log, a!.id]);
    expect(await get()).toEqual(expected(0, 0, 0, 0));
    await rows(owner, 'SELECT app.timesheet_validate($1::uuid[])', [[log]]);
    expect(await get()).toEqual(expected(6_000, 0, 0, 6_000));
    await rows(owner, "SELECT app.assign_cost_lot($1, 'timesheet_line', $2, NULL)", [project, log]);
    expect(await get()).toEqual(expected(0, 0, 6_000, 6_000));
    const optionsSql = 'SELECT app.chantier_costs_by_lot($1, true) AS v';
    const timeCost = { source: 'timesheet_line', sourceId: log, label: null, occurredOn: '2026-01-15',
      actualCentimes: null, lotId: null };
    expect(await val(owner, optionsSql, [project])).toMatchObject({ assignableCosts: [timeCost] });
    const stockId = await val<string>(owner, `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL,
      'issue_production', 1, NULL, 'test', NULL, $3)::text AS v`, [C.cat.wood, C.cat.warehouse, project]);

    const role = await val<string>(owner, "SELECT app.create_role('Coûts sans accès chantier')::text AS v");
    await rows(owner, "SELECT app.set_role_permissions($1, '{costs.view}')", [role]);
    const analyst = await val<string>(owner, "SELECT app.create_member('Analyste fictif', '+212600000902', $1, $2)::text AS v",
      [role, `file:${uuid()}`]);
    await setMembers(owner, project, [{ user_id: analyst, role: 'lecture' }]);
    const manager = chief(analyst);
    await expect(rows(manager, sql, [project])).rejects.toThrow('forbidden_role');
    await rows(owner, "SELECT app.set_role_permissions($1, '{costs.view,sites.view}')", [role]);
    expect(await val(manager, sql, [project])).not.toHaveProperty('assignableCosts');
    await expect(rows(manager, optionsSql, [project])).rejects.toThrow('forbidden_role');
    const stockCost = expect.objectContaining({ source: 'stock_movement', sourceId: stockId });
    await rows(owner, "SELECT app.set_role_permissions($1, '{costs.view,sites.manage}')", [role]);
    expect(await val(manager, optionsSql, [project])).toMatchObject({ assignableCosts: [stockCost] });
    await rows(owner, "SELECT app.set_role_permissions($1, '{costs.view,sites.manage,timesheets.log}')", [role]);
    expect(await val(manager, optionsSql, [project])).toMatchObject({ assignableCosts: [stockCost] });
    await rows(owner, "SELECT app.set_role_permissions($1, '{costs.view,sites.manage,timesheets.approve}')", [role]);
    expect(await val(manager, optionsSql, [project])).toMatchObject({ assignableCosts: [stockCost, timeCost] });
    await expect(rows(C.as('admin'), sql, [project])).rejects.toThrow('forbidden_role');
    await expect(rows(C.as('finance'), sql, [project])).rejects.toThrow('not_found');
    await expect(rows(Z.as('owner'), sql, [project])).rejects.toThrow('not_found');
    await expect(t.asUser(owner, async (q) => {
      await q("SELECT set_config('app.ai_channel', '1', true)");
      return q(sql, [project]);
    })).rejects.toThrow('forbidden_role');
    const [connector] = await admin<{ id: string }>(`INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by, kind)
      VALUES ($1, 'Connecteur fictif', $2, $2, 'connector') RETURNING id::text AS id`, [C.co.companyId, owner.userId]);
    await expect(rows({ ...owner, deviceId: connector!.id }, sql, [project])).rejects.toThrow('forbidden_role');
  });

  it('attributes tagged timesheets by the canonical project delta when attendance already covers the day', async () => {
    const owner = C.as('owner');
    const signer = C.as('chef_chantier');
    const project = await createSite(owner, 'Attribution du temps fictive', 'suivi', {}, ['Gros œuvre']);
    const [lot] = await admin<{ id: string }>('SELECT id::text AS id FROM project_lots WHERE project_id = $1', [project]);
    await setMembers(owner, project, [{ user_id: C.co.userIds.chef_chantier, role: 'chef' }]);
    const employee = await val<string>(owner, 'SELECT app.save_employee($1::jsonb)::text AS v', [JSON.stringify({
      display_name: 'Journalier fictif pour la répartition', face_photo_path: `file:${uuid()}`,
      worker_kind: 'journalier', pay_basis: 'jour', day_rate_centimes: 12_000,
    })]);
    await rows(owner, 'SELECT app.set_employee_hourly_cost($1, $2)', [employee, 6_000]);

    const [dates] = await admin<{ attended: string; next: string }>(
      'SELECT (app.today() - 1)::text AS attended, app.today()::text AS next');
    const { attended, next } = dates!;
    const sheet = await val<string>(signer,
      'SELECT app.attendance_sheet_save_once($1, $2, $3::date, now(), NULL, $4::jsonb)::text AS v',
      [uuid(), project, attended, JSON.stringify([{ employee_id: employee, state: 'present' }])]);
    await rows(signer, 'SELECT app.attendance_sheet_sign_once($1, $2)', [uuid(), sheet]);
    await rows(owner, 'SELECT app.attendance_sheet_validate($1)', [sheet]);

    const total = () => val<number>(owner, 'SELECT total_cost_centimes::int AS v FROM app.project_actuals($1)', [project]);
    const split = () => val(owner, 'SELECT app.chantier_costs_by_lot($1) AS v', [project]);
    const addTime = async (date: string) => {
      const id = await val<string>(owner, 'SELECT app.timesheet_log_once($1, $2, $3, NULL, $4, 60, NULL)::text AS v',
        [uuid(), employee, project, date]);
      await rows(owner, 'SELECT app.timesheet_validate($1::uuid[])', [[id]]);
      await rows(owner, "SELECT app.assign_cost_lot($1, 'timesheet_line', $2, $3)", [project, id, lot!.id]);
    };
    const expected = (assigned: number, unassigned: number, totalCentimes: number) => ({
      lots: [{ lotId: lot!.id, name: 'Gros œuvre', plannedAmountCentimes: null, actualCentimes: assigned }],
      unassignedCentimes: unassigned, totalCentimes,
    });

    expect(await split()).toEqual(expected(0, 12_000, 12_000));
    await addTime(attended);
    expect(await total()).toBe(12_000);
    expect(await split()).toEqual(expected(0, 12_000, 12_000));
    await addTime(next);
    expect(await total()).toBe(18_000);
    expect(await split()).toEqual(expected(6_000, 12_000, 18_000));
  });

  it('budget line by lot: allowed before the freeze, budget_frozen after (0009 trigger unchanged, every role)', async () => {
    const site = await createSite(C.as('owner'), 'Budget', 'suivi', {}, ['GO']);
    const lot = (await admin<{ id: string }>('SELECT id::text FROM project_lots WHERE project_id = $1', [site]))[0]!.id;
    await admin(`INSERT INTO project_budgets (project_id, company_id) VALUES ($1, $2)`, [site, C.co.companyId]);
    await admin(`INSERT INTO project_budget_lines (company_id, project_id, kind, planned_centimes, lot_id) VALUES ($1, $2, 'other', 1000, $3)`, [
      C.co.companyId,
      site,
      lot,
    ]);
    await expect(
      admin(`INSERT INTO project_budget_lines (company_id, project_id, kind, planned_centimes, lot_id) VALUES ($1, $2, 'other', 1000, $3)`, [
        C.co.companyId,
        siteA,
        lot,
      ]),
    ).rejects.toThrow(/foreign key/);
    await admin(`UPDATE project_budgets SET frozen_at = now() WHERE project_id = $1`, [site]);
    await expect(admin(`UPDATE project_budget_lines SET lot_id = NULL WHERE project_id = $1`, [site])).rejects.toThrow('budget_frozen');
  });
});

describe('the site wall on every stock write (Sonnet review)', () => {
  // production: stock.post, not a member, no sites.view_all. A custom role with purchases.post only
  // posts receipts. Neither sees the site; owner / admin (view_all) and a member pass.
  let site = '';
  let store = '';
  let poster = '';
  const prod = () => C.as('production');
  beforeAll(async () => {
    site = await createSite(C.as('owner'), 'Mur', 'suivi');
    store = (await admin<{ id: string }>('SELECT site_location_id::text AS id FROM chantiers WHERE project_id = $1', [site]))[0]!.id;
    const role = await val<string>(C.as('owner'), `SELECT app.create_role('Reception seule')::text AS v`);
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.set_role_permissions($1, '{purchases.post}')`, [role]));
    poster = await val<string>(C.as('owner'), `SELECT app.create_member('Recep', '+212600000904', $1, $2)::text AS v`, [role, `file:${uuid()}`]);
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 5, 5000, 'test', NULL)`, [C.cat.wood, store]));
  });
  const moves = async () => (await admin<{ n: number }>('SELECT count(*)::int AS n FROM stock_movements WHERE location_id = $1', [store]))[0]!.n;

  it('stock.post (receipt / adjustment) into the store, transfer in and out of it: not_found for a non-member, nothing posted', async () => {
    const n = await moves();
    await expect(t.asUser(prod(), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 1, 100, 'test', NULL)`, [C.cat.wood, store]))).rejects.toThrow('not_found');
    await expect(t.asUser(prod(), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'adjustment', -1, NULL, 'test', NULL)`, [C.cat.wood, store]))).rejects.toThrow('not_found');
    await expect(t.asUser(prod(), (q) => q(`SELECT app.transfer_stock($1, $2, $3, NULL, 1)`, [C.cat.wood, C.cat.warehouse, store]))).rejects.toThrow('not_found');
    await expect(t.asUser(prod(), (q) => q(`SELECT app.transfer_stock($1, $2, $3, NULL, 1)`, [C.cat.wood, store, C.cat.warehouse]))).rejects.toThrow('not_found');
    expect(await moves()).toBe(n);
    expect(await level(C.cat.wood, store)).toBe('5.000');
  });

  it('receipts post into the store by a receipt poster who does not see the site: not_found, the receipt stays a draft; admin posts it', async () => {
    const r = await val<string>(C.as('owner'), `SELECT app.draft_receipt($1, $2, 'test/bl.jpg', NULL, $3::jsonb)::text AS v`, [
      uuid(),
      C.p.supplier,
      JSON.stringify([{ item_id: C.cat.wood, unit_id: C.cat.piece, qty: 1 }]),
    ]);
    await t.asUser(C.as('owner'), (q) =>
      q('SELECT app.update_receipt_draft($1, $2::jsonb, $3::jsonb)', [
        r,
        JSON.stringify({ location_id: store }),
        JSON.stringify([{ item_id: C.cat.wood, unit_id: C.cat.piece, qty: 1, line_total_centimes: 100, vat_centimes: 0 }]),
      ]),
    );
    await expect(t.asUser(chief(poster), (q) => q('SELECT app.post_receipt($1)', [r]))).rejects.toThrow('not_found');
    expect((await admin<{ s: string }>('SELECT status::text AS s FROM receipts WHERE id = $1', [r]))[0]!.s).toBe('draft');
    await t.asUser(C.as('admin'), (q) => q('SELECT app.post_receipt($1)', [r]));
    expect(await level(C.cat.wood, store)).toBe('6.000');
  });

  it('a member (production user added to the site), owner and admin pass', async () => {
    await setMembers(C.as('admin'), site, [{ user_id: C.co.userIds.production, role: 'magasinier' }]);
    await t.asUser(prod(), (q) => q(`SELECT app.transfer_stock($1, $2, $3, NULL, 1)`, [C.cat.wood, store, C.cat.warehouse]));
    await t.asUser(C.as('admin'), (q) => q(`SELECT app.transfer_stock($1, $2, $3, NULL, 1)`, [C.cat.wood, C.cat.warehouse, store]));
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'adjustment', -1, NULL, 'test', NULL)`, [C.cat.wood, store]));
    expect(await level(C.cat.wood, store)).toBe('5.000');
  });
});
