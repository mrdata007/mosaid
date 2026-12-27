// 0079 chantiers through the API (plan-construction §8 API lines for sites, lots, requests and the
// site store; the every-op x every-template-role matrix, Chef de chantier included, is setup-ops):
//   - office day: create (default lots, direct store) -> members -> lots / progress -> request from the
//     chief -> transfer to the site store (PIN) -> use (PIN) -> count (PIN) -> order from a request
//   - row rule: the chief of site A lists / gets / drafts only on A (B -> absent, null, 404); the
//     other company's owner sees nothing
//   - no price for the chief: plannedAmountCentimes null for him, a number for the owner
//   - site phone (shop session, draft-only role + site_requests.draft, member): list / get / draft
//     work; every other chantier op -> 403 from the API
//   - replays: same clientEventId + same body -> same id, other body -> invalid_event (create, draft,
//     transfer, use, count)
//   - step-up: use / count / transfer without a fresh PIN -> 401 pin_required
//   - read-only company (trial ended): lists and gets work, a draft is refused (account_read_only)
//   - direct store through the receipt ops: receipts.update to the site store + receipts.post -> the
//     project's materials = the receipt value, store level 0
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
let siteA = '';
let siteB = '';
let chiefB = '';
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
const OK = { status: 200, body: { data: { ok: true } } };
type Page<R> = { rows: R[]; total: number };
type SiteRow = { projectId: string; name: string; myRole: string | null; siteMode: string; siteLocationId: string; openRequests: number };
type Lot = { id: string; no: number; name: string; plannedAmountCentimes: number | null; progressBp: number | null };
type SiteDetail = SiteRow & { lots: Lot[]; members: { userId: string; role: string }[]; progress: { physicalBp: number | null } };
const materials = async (project: string) =>
  Number(
    (
      await t.asUser(C.as('owner'), (q) => q<{ v: string }>('SELECT (app.project_actuals($1)).materials_centimes::text AS v', [project]))
    )[0]!.v,
  );
const level = async (item: string, location: string) =>
  (await t.asAdmin((q) => q<{ q: string }>('SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1 AND location_id = $2', [item, location])))[0]!.q;

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'BTP Souss');
  Z = await seedInvoicing(t, 'BTP Draa');
  await t.asUser(C.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 100, 100000, 'test', NULL)`, [C.cat.wood, C.cat.warehouse]));
  chiefB = (
    await t.asUser(C.as('owner'), (q) =>
      q<{ id: string }>(`SELECT app.create_member('Chef B', '+212600000902', $1, $2)::text AS id`, [C.co.roleIds.chef_chantier, `file:${randomUUID()}`]),
    )
  )[0]!.id;
  const phoneRole = (await t.asUser(C.as('owner'), (q) => q<{ id: string }>(`SELECT app.create_role('Tél chantier')::text AS id`)))[0]!.id;
  await t.asUser(C.as('owner'), (q) => q(`SELECT app.set_role_permissions($1, '{site_requests.draft}')`, [phoneRole]));
  await t.asAdmin(async (q) => {
    await q('UPDATE company_roles SET draft_only = true WHERE id = $1', [phoneRole]);
    phone = (await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Tél A', true) RETURNING id::text AS id`))[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [C.co.companyId, phone, phoneRole]);
  });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('office day', () => {
  it('create: default lots, direct store, replay; get shows the site to the creator (sites.view_all)', async () => {
    const e = randomUUID();
    const body = { clientEventId: e, name: 'Villa Tiznit', details: { city: 'Tiznit', architect: 'Cabinet Nour' } };
    siteA = (await data<{ id: string }>('chantiers.create', tok(C, 'admin'), body)).id;
    expect((await data<{ id: string }>('chantiers.create', tok(C, 'admin'), body)).id).toBe(siteA);
    expect(await call('chantiers.create', tok(C, 'admin'), { ...body, name: 'Autre' })).toEqual(err(400, 'invalid_event'));
    const g = await data<SiteDetail>('chantiers.get', tok(C, 'admin'), { projectId: siteA });
    expect(g).toMatchObject({ name: 'Villa Tiznit', siteMode: 'direct', myRole: null, architect: 'Cabinet Nour', city: 'Tiznit' });
    expect(g.lots.map((l) => l.name)).toEqual(['Terrassement', 'Gros œuvre', 'Étanchéité', 'Menuiserie', 'Électricité', 'Plomberie', 'Revêtements', 'Peinture', 'VRD']);
    siteB = (await data<{ id: string }>('chantiers.create', tok(C, 'owner'), { clientEventId: randomUUID(), name: 'Immeuble Agadir', siteMode: 'suivi', lots: [] })).id;
    expect(await call('chantiers.update', tok(C, 'admin'), { projectId: siteA, fields: { siteMode: 'suivi', plannedStart: '2026-12-01', plannedEnd: '2027-06-30' } })).toEqual(OK);
    expect(await call('chantiers.update', tok(C, 'admin'), { projectId: siteA, fields: { plannedStart: '2027-12-01' } })).toEqual(err(400, 'invalid_event'));
  });

  it('members: chief A on A, chief B on B, the site phone on A; ventes -> 403', async () => {
    expect(
      await call('chantiers.set_members', tok(C, 'admin'), {
        projectId: siteA,
        members: [
          { userId: C.co.userIds.chef_chantier, role: 'chef' },
          { userId: phone, role: 'lecture' },
        ],
      }),
    ).toEqual(OK);
    expect(await call('chantiers.set_members', tok(C, 'admin'), { projectId: siteB, members: [{ userId: chiefB, role: 'chef' }] })).toEqual(OK);
    expect(await call('chantiers.set_members', tok(C, 'ventes'), { projectId: siteB, members: [] })).toEqual(err(403, 'forbidden_role'));
  });

  it('lots: owner sets a planned amount (admin -> 403), the chief types progress; progress weighted; chief never gets the amount', async () => {
    const lots = await data<Lot[]>('project_lots.list', tok(C, 'owner'), { projectId: siteA });
    const go = lots.find((l) => l.name === 'Gros œuvre')!;
    expect(await call('project_lots.save', tok(C, 'admin'), { projectId: siteA, id: go.id, plannedAmountCentimes: 1 })).toEqual(err(403, 'forbidden_role'));
    for (const l of lots) {
      await data('project_lots.save', tok(C, 'owner'), { projectId: siteA, id: l.id, plannedAmountCentimes: l.id === go.id ? 900_000 : 12_500 });
    }
    expect(await call('project_lots.set_progress', tok(C, 'chef_chantier'), { lotId: go.id, progressBp: 5000 })).toEqual(OK);
    const asChief = await data<SiteDetail>('chantiers.get', tok(C, 'chef_chantier'), { projectId: siteA });
    expect(asChief.myRole).toBe('chef');
    expect(asChief.lots.every((l) => l.plannedAmountCentimes === null)).toBe(true);
    // 900 000 x 50 % / (900 000 + 8 x 12 500) = 4 500 bp
    expect(asChief.progress).toEqual({ physicalBp: 4500, financialBp: null, physicalSource: 'lots' });
    const asOwner = await data<SiteDetail>('chantiers.get', tok(C, 'owner'), { projectId: siteA });
    expect(asOwner.lots.find((l) => l.id === go.id)!.plannedAmountCentimes).toBe(900_000);
    expect(await data('chantiers.progress', tok(C, 'chef_chantier'), { projectId: siteA })).toEqual({ physicalBp: 4500, financialBp: null, physicalSource: 'lots' });
    expect(await call('project_lots.save', tok(C, 'owner'), { projectId: siteA, name: 'gros œuvre' })).toEqual(err(409, 'code_taken'));
  });

  it('financial lot read returns actual and planned costs only to a costs reader who sees the site', async () => {
    const costCompany = await seedInvoicing(t, 'BTP Coûts fictifs');
    const owner = tok(costCompany, 'owner');
    await t.asUser(costCompany.as('owner'), (q) => q(
      `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 100, 100000, 'test', NULL)`,
      [costCompany.cat.wood, costCompany.cat.warehouse]));
    const projectId = (await data<{ id: string }>('chantiers.create', owner, {
      clientEventId: randomUUID(), name: 'Coûts fictifs', siteMode: 'suivi', lots: ['Gros œuvre', 'Électricité'],
    })).id;
    await data('chantiers.set_members', owner, {
      projectId, members: [{ userId: costCompany.co.userIds.chef_chantier, role: 'chef' }],
    });
    const [first, second] = await data<Lot[]>('project_lots.list', owner, { projectId });
    await data('project_lots.save', owner, { projectId, id: first!.id, plannedAmountCentimes: 20_000 });
    const [movement] = await t.asUser(costCompany.as('owner'), (q) => q<{ id: string }>(
      `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'issue_production', 2, NULL, 'test', NULL, $3)::text AS id`,
      [costCompany.cat.wood, costCompany.cat.warehouse, projectId]));
    await data('chantiers.assign_lot', owner, { projectId, source: 'stock_movement', sourceId: movement!.id, lotId: first!.id });
    expect(await data('chantiers.costs_by_lot', owner, { projectId })).toEqual({
      lots: [
        { lotId: first!.id, name: 'Gros œuvre', plannedAmountCentimes: 20_000, actualCentimes: 2_000 },
        { lotId: second!.id, name: 'Électricité', plannedAmountCentimes: null, actualCentimes: 0 },
      ],
      unassignedCentimes: 0, totalCentimes: 2_000,
    });
    const proposeBill = async (kind: 'invoice' | 'credit_note', centimes: number, correctsId: string | null) => {
      const fileId = randomUUID();
      await t.asAdmin((q) => q(
        `INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by)
         VALUES ($1, $2, 'document', 'application/pdf', 128, $3, $4)`,
        [fileId, costCompany.co.companyId, fileId.replace(/-/g, '').padEnd(64, '0'), costCompany.co.userIds.owner]));
      const { id: billId } = await data<{ id: string }>('bills.propose', owner, {
        clientEventId: randomUUID(), fileId, kind,
        header: { supplierId: costCompany.p.supplier, supplierRef: kind + '-lot', invoiceDate: '2026-01-15', dueDate: null,
          totalCentimes: centimes, vatCentimes: 0, correctsId },
        lines: [{ projectId, description: 'Prestation fictive', lineTotalCentimes: centimes, vatCentimes: 0, vatRateBp: 0 }],
      });
      const [line] = await t.asAdmin((q) => q<{ id: string }>(
        'SELECT id::text AS id FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [billId]));
      await data('chantiers.assign_lot', owner, { projectId, source: 'supplier_invoice_line', sourceId: line!.id, lotId: second!.id });
      return billId;
    };
    const billId = await proposeBill('invoice', 500, null);
    expect(await data('chantiers.costs_by_lot', owner, { projectId })).toMatchObject({ totalCentimes: 2_000 });
    await data('bills.confirm', owner, { clientEventId: randomUUID(), billId });
    const creditId = await proposeBill('credit_note', 120, billId);
    await data('bills.confirm', owner, { clientEventId: randomUUID(), billId: creditId });
    expect(await data('chantiers.costs_by_lot', owner, { projectId })).toEqual({
      lots: [
        { lotId: first!.id, name: 'Gros œuvre', plannedAmountCentimes: 20_000, actualCentimes: 2_000 },
        { lotId: second!.id, name: 'Électricité', plannedAmountCentimes: null, actualCentimes: 380 },
      ],
      unassignedCentimes: 0, totalCentimes: 2_380,
    });
    const { id: registerId } = await data<{ id: string }>('cash.create_register', owner, {
      clientEventId: randomUUID(), name: 'Caisse répartition fictive',
    });
    await data('cash.move', owner, { clientEventId: randomUUID(), registerId, kind: 'opening',
      amountCentimes: 10_000, occurredOn: '2026-01-15' });
    const [expense] = await t.asUser(costCompany.as('driver'), (q) => q<{ id: string }>(
      `SELECT app.propose_expense($1, 'test/fictitious-ticket.jpg', NULL, '{"total_centimes": 70}'::jsonb)::text AS id`, [randomUUID()]));
    await data('expenses.confirm', owner, { clientEventId: randomUUID(), expenseId: expense!.id,
      fields: { totalCentimes: 70, vatCentimes: 0, vatRateBp: 0, expenseDate: '2026-01-15', projectId,
        paidFrom: 'cash', cashRegisterId: registerId } });
    expect(await data('chantiers.costs_by_lot', owner, { projectId })).toMatchObject({
      unassignedCentimes: 70, totalCentimes: 2_450,
    });
    await data('chantiers.assign_lot', owner, { projectId, source: 'expense', sourceId: expense!.id, lotId: second!.id });
    expect(await data('chantiers.costs_by_lot', owner, { projectId })).toEqual({
      lots: [
        { lotId: first!.id, name: 'Gros œuvre', plannedAmountCentimes: 20_000, actualCentimes: 2_000 },
        { lotId: second!.id, name: 'Électricité', plannedAmountCentimes: null, actualCentimes: 450 },
      ],
      unassignedCentimes: 0, totalCentimes: 2_450,
    });
    const options = { projectId, includeAssignable: true };
    const assignable = () => data<{ assignableCosts: { source: string; sourceId: string; label: string | null;
      occurredOn: string; actualCentimes: number; lotId: string | null }[] }>('chantiers.costs_by_lot', owner, options);
    const ledger = (await assignable()).assignableCosts;
    expect(ledger).toEqual(expect.arrayContaining([
      { source: 'stock_movement', sourceId: movement!.id, label: 'Planche bois', occurredOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        actualCentimes: 2_000, lotId: first!.id },
      { source: 'expense', sourceId: expense!.id, label: null, occurredOn: '2026-01-15', actualCentimes: 70, lotId: second!.id },
      expect.objectContaining({ source: 'supplier_invoice_line', label: 'Prestation fictive', occurredOn: '2026-01-15',
        actualCentimes: 500, lotId: second!.id }),
      expect.objectContaining({ source: 'supplier_invoice_line', label: 'Prestation fictive', actualCentimes: -120, lotId: second!.id }),
    ]));
    expect(ledger).toHaveLength(4);
    await data('chantiers.assign_lot', owner, { projectId, source: 'stock_movement', sourceId: movement!.id, lotId: second!.id });
    expect((await assignable()).assignableCosts.find((row) => row.sourceId === movement!.id)?.lotId).toBe(second!.id);
    await data('chantiers.assign_lot', owner, { projectId, source: 'stock_movement', sourceId: movement!.id, lotId: null });
    expect((await assignable()).assignableCosts.find((row) => row.sourceId === movement!.id)?.lotId).toBeNull();
    expect(await call('chantiers.costs_by_lot', tok(costCompany, 'chef_chantier'), { projectId })).toEqual(err(403, 'forbidden_role'));
    expect(await call('chantiers.costs_by_lot', tok(costCompany, 'finance'), { projectId })).toEqual(err(404, 'not_found'));
    expect(await call('chantiers.costs_by_lot', tok(Z, 'owner'), { projectId })).toEqual(err(404, 'not_found'));
  });

  it('request from the chief -> transfer to the store (PIN) -> use (PIN) -> count (PIN); replays; stale PIN -> 401', async () => {
    const chief = tok(C, 'chef_chantier');
    const e = randomUUID();
    const body = { clientEventId: e, projectId: siteA, neededOn: '2026-12-02', lines: [{ itemId: C.cat.wood, qty: 10, unitId: C.cat.piece }, { text: 'Gants', qty: 4 }] };
    const req = (await data<{ id: string }>('site_requests.draft', chief, body)).id;
    expect((await data<{ id: string }>('site_requests.draft', chief, body)).id).toBe(req);
    expect(await call('site_requests.draft', chief, { ...body, note: 'autre' })).toEqual(err(400, 'invalid_event'));
    const got = await data<{ displayNumber: string; status: string; lines: { qty: string; itemName: string | null; text: string }[] }>('site_requests.get', chief, { requestId: req });
    expect(got.displayNumber).toMatch(/^DM-\d{4}-\d{4}$/);
    expect(got.status).toBe('demande');
    expect(got.lines.map((l) => [l.qty, l.itemName, l.text])).toEqual([
      ['10.000', 'Planche bois', ''],
      ['4.000', null, 'Gants'],
    ]);
    const store = (await data<SiteDetail>('chantiers.get', tok(C, 'owner'), { projectId: siteA })).siteLocationId;
    const tr = { clientEventId: randomUUID(), requestId: req, fromLocationId: C.cat.warehouse, lines: [{ itemId: C.cat.wood, qtyBase: 10 }] };
    expect(await call('site_requests.to_transfer', chief, tr)).toEqual(err(403, 'forbidden_role'));
    // PIN reduction 2026-12-04: site work asks no PIN: a 61-minute-old PIN transfers; the same event again -> the same id.
    expect((await data<{ id: string }>('site_requests.to_transfer', tok(C, 'admin', false), tr)).id).toBe(req);
    expect((await data<{ id: string }>('site_requests.to_transfer', tok(C, 'admin'), tr)).id).toBe(req);
    expect((await data<{ id: string }>('site_requests.to_transfer', tok(C, 'admin'), tr)).id).toBe(req); // replay
    expect(await level(C.cat.wood, store)).toBe('10.000');
    expect(await materials(siteA)).toBe(0);
    const use = { clientEventId: randomUUID(), projectId: siteA, itemId: C.cat.wood, qtyBase: 4 };
    // PIN reduction 2026-12-04: daily site work asks no PIN: a 61-minute-old PIN uses the stock
    const m = (await data<{ id: string }>('site_stock.use', tok(C, 'admin', false), use)).id;
    expect((await data<{ id: string }>('site_stock.use', tok(C, 'admin'), use)).id).toBe(m);
    expect(await call('site_stock.use', tok(C, 'admin'), { ...use, qtyBase: 5 })).toEqual(err(400, 'invalid_event'));
    expect(await materials(siteA)).toBe(4000); // 4 x CMUP 10.00
    const count = { clientEventId: randomUUID(), projectId: siteA, itemId: C.cat.wood, countedQtyBase: 5 };
    // PIN reduction 2026-12-04: a site count asks the PIN only above 5 000 DH at cost; 1 plank (10 DH) passes with a stale PIN
    const adj = await data<{ movementId: string | null }>('site_stock.count', tok(C, 'admin', false), count);
    expect(adj.movementId).not.toBeNull();
    expect(await data('site_stock.count', tok(C, 'admin'), count)).toEqual(adj);
    expect(await data('site_stock.count', tok(C, 'admin'), { ...count, clientEventId: randomUUID() })).toEqual({ movementId: null });
    expect(await level(C.cat.wood, store)).toBe('5.000');
    expect(await materials(siteA)).toBe(5000);
    const list = await data<Page<{ id: string; status: string }>>('site_requests.list', chief, { projectId: siteA, filters: ['transfere'] });
    expect(list.rows.map((r) => r.id)).toContain(req);
  });

  it('order from a request (purchases.manage), refuse another (sites.manage)', async () => {
    const chief = tok(C, 'chef_chantier');
    const r1 = (await data<{ id: string }>('site_requests.draft', chief, { clientEventId: randomUUID(), projectId: siteA, lines: [{ text: 'Ciment CPJ45', qty: 20 }] })).id;
    const po = (
      await data<{ id: string }>('site_requests.to_purchase_order', tok(C, 'admin'), {
        clientEventId: randomUUID(),
        requestId: r1,
        supplierId: C.p.supplier,
        lines: [{ itemId: C.cat.wood, unitId: C.cat.piece, qty: 20, lineTotalCentimes: 20000, vatCentimes: 0 }],
      })
    ).id;
    expect(await data('site_requests.get', chief, { requestId: r1 })).toMatchObject({ status: 'commande', purchaseOrderId: po });
    const r2 = (await data<{ id: string }>('site_requests.draft', chief, { clientEventId: randomUUID(), projectId: siteA, lines: [{ text: 'Grue', qty: 1 }] })).id;
    expect(await call('site_requests.decide', chief, { requestId: r2, decision: 'refuse', note: 'non' })).toEqual(err(403, 'forbidden_role'));
    expect(await call('site_requests.decide', tok(C, 'admin'), { requestId: r2, decision: 'refuse', note: 'Louer chez Atlas' })).toEqual(OK);
    expect(await call('site_requests.decide', tok(C, 'admin'), { requestId: r2, decision: 'refuse', note: 'encore' })).toEqual(err(409, 'invalid_transition'));
    expect(await data('site_requests.get', chief, { requestId: r2 })).toMatchObject({ status: 'refuse', decisionNote: 'Louer chez Atlas' });
  });
});

describe('row rule through the API', () => {
  it('chief A: list / get / requests on A only; B -> absent, null, 404; chief B mirrors it', async () => {
    const a = tok(C, 'chef_chantier');
    const b = tokFor(C, chiefB);
    expect((await data<Page<SiteRow>>('chantiers.list', a)).rows.map((r) => r.projectId)).toEqual([siteA]);
    expect((await data<Page<SiteRow>>('chantiers.list', b)).rows.map((r) => r.projectId)).toEqual([siteB]);
    expect(await data('chantiers.get', a, { projectId: siteB })).toBeNull();
    expect(await call('chantiers.progress', a, { projectId: siteB })).toEqual(err(404, 'not_found'));
    expect(await call('project_lots.list', a, { projectId: siteB })).toEqual({ status: 200, body: { data: [] } });
    const reqB = (await data<{ id: string }>('site_requests.draft', b, { clientEventId: randomUUID(), projectId: siteB, lines: [{ text: 'Fer', qty: 2 }] })).id;
    expect(await data('site_requests.get', a, { requestId: reqB })).toBeNull();
    expect((await data<Page<{ projectId: string }>>('site_requests.list', a)).rows.every((r) => r.projectId === siteA)).toBe(true);
    expect(await call('site_requests.draft', a, { clientEventId: randomUUID(), projectId: siteB, lines: [{ text: 'Fer', qty: 2 }] })).toEqual(err(404, 'not_found'));
    // owner sees both; aggregate counts what the list shows
    expect((await data<Page<SiteRow>>('chantiers.list', tok(C, 'owner'))).total).toBe(2);
    expect(await data('chantiers.aggregate', a, { rows: 'status' })).toEqual({ total: 1, groups: [{ key: 'draft', label: 'draft', count: 1 }] });
  });

  it('"En cours", "Brouillons", "Clôturés": the list and the aggregate follow the project status', async () => {
    const owner = tok(C, 'owner');
    const count = async (filters: string[]) => (await data<Page<SiteRow>>('chantiers.list', owner, { filters })).total;
    // both sites are drafts: a draft site is not in progress
    expect([await count(['draft']), await count(['ongoing']), await count(['closed']), await count(['draft', 'ongoing'])]).toEqual([2, 0, 0, 2]);
    expect(await data('chantiers.aggregate', owner, { rows: 'status', filters: ['ongoing'] })).toEqual({ total: 0, groups: [] });
    expect(await data('chantiers.aggregate', owner, { rows: 'status', filters: ['draft'] })).toMatchObject({ total: 2 });
  });

  it('other company: nothing listed, get null, writes 404', async () => {
    const z = tok(Z, 'owner');
    expect((await data<Page<SiteRow>>('chantiers.list', z)).total).toBe(0);
    expect(await data('chantiers.get', z, { projectId: siteA })).toBeNull();
    expect((await data<Page<unknown>>('site_requests.list', z)).total).toBe(0);
    expect(await call('chantiers.update', z, { projectId: siteA, fields: { city: 'X' } })).toEqual(err(404, 'not_found'));
    expect(await call('site_requests.draft', z, { clientEventId: randomUUID(), projectId: siteA, lines: [{ text: 'x', qty: 1 }] })).toEqual(err(404, 'not_found'));
  });
});

describe('site phone (shop session)', () => {
  it('list / get / draft work on its site; every other chantier op -> 403 from the API', async () => {
    const p = tokFor(C, phone, { shop: true });
    const r = (await data<{ id: string }>('site_requests.draft', p, { clientEventId: randomUUID(), projectId: siteA, lines: [{ text: 'Sable', qty: 3 }] })).id;
    expect(await data('site_requests.get', p, { requestId: r })).toMatchObject({ status: 'demande', askedBy: phone });
    expect((await data<Page<{ id: string }>>('site_requests.list', p, { filters: ['mine'] })).rows.map((x) => x.id)).toEqual([r]);
    for (const [name, body] of [
      ['chantiers.list', {}],
      ['chantiers.get', { projectId: siteA }],
      ['site_requests.decide', { requestId: r, decision: 'refuse', note: 'x' }],
      ['site_stock.use', { clientEventId: randomUUID(), projectId: siteA, itemId: C.cat.wood, qtyBase: 1 }],
      ['project_lots.set_progress', { lotId: randomUUID(), progressBp: 1 }],
    ] as const) {
      expect([name, await call(name, p, body)]).toEqual([name, err(403, 'forbidden_role')]);
    }
  });
});

describe('direct store through the receipt ops', () => {
  it('receipts.update to the site store + receipts.post: in and out at the receipt price, project materials = receipt value', async () => {
    const site = (await data<{ id: string }>('chantiers.create', tok(C, 'owner'), { clientEventId: randomUUID(), name: 'Dalle Aït Melloul', lots: [] })).id;
    const store = (await data<SiteDetail>('chantiers.get', tok(C, 'owner'), { projectId: site })).siteLocationId;
    const k = tok(C, 'owner');
    const rid = (await data<{ id: string }>('receipts.draft', k, { clientEventId: randomUUID(), supplierId: C.p.supplier, lines: [{ itemId: C.cat.wood, qty: 10 }] })).id;
    await data('receipts.update', k, {
      clientEventId: randomUUID(),
      receiptId: rid,
      header: { locationId: store },
      lines: [{ itemId: C.cat.wood, unitId: C.cat.piece, qty: 10, lineTotalCentimes: 150000, vatCentimes: 0 }],
    });
    await data('receipts.post', k, { clientEventId: randomUUID(), receiptId: rid });
    expect(await materials(site)).toBe(150000);
    expect(await level(C.cat.wood, store)).toBe('0.000');
    const locs = await data<{ id: string; kind: string }[]>('locations.list', k);
    expect(locs.find((l) => l.id === store)?.kind).toBe('site');
    const onHand = await data<Page<{ locationKind: string }>>('stock.on_hand', k, { filters: ['site'] });
    expect(onHand.rows.every((r) => r.locationKind === 'site')).toBe(true);
  });
});

describe('plan gate on every chantier write: read-only and blocked refuse, nothing changes', () => {
  const setEnd = (days: number) =>
    t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1`, [C.co.companyId, days]));
  it('to_transfer, use, count, to_purchase_order, chantiers.create / update, draft -> account_read_only (-5 days) and account_blocked (-31 days)', async () => {
    const chief = tok(C, 'chef_chantier');
    const req = (await data<{ id: string }>('site_requests.draft', chief, { clientEventId: randomUUID(), projectId: siteA, lines: [{ text: 'Gate', qty: 1 }] })).id;
    const bodies: [string, object][] = [
      ['site_requests.to_transfer', { clientEventId: randomUUID(), requestId: req, fromLocationId: C.cat.warehouse, lines: [{ itemId: C.cat.wood, qtyBase: 1 }] }],
      ['site_stock.use', { clientEventId: randomUUID(), projectId: siteA, itemId: C.cat.wood, qtyBase: 1 }],
      ['site_stock.count', { clientEventId: randomUUID(), projectId: siteA, itemId: C.cat.wood, countedQtyBase: 0 }],
      [
        'site_requests.to_purchase_order',
        { clientEventId: randomUUID(), requestId: req, supplierId: C.p.supplier, lines: [{ itemId: C.cat.wood, unitId: C.cat.piece, qty: 1, lineTotalCentimes: 100, vatCentimes: 0 }] },
      ],
      ['chantiers.create', { clientEventId: randomUUID(), name: 'Gate', lots: [] }],
      ['chantiers.update', { projectId: siteA, fields: { city: 'Gate' } }],
      ['site_requests.draft', { clientEventId: randomUUID(), projectId: siteA, lines: [{ text: 'x', qty: 1 }] }],
    ];
    const snapshot = async () =>
      (
        await t.asAdmin((q) =>
          q<{ v: string }>(
            `SELECT (SELECT count(*) FROM chantiers WHERE company_id = $1)::text || '/' || (SELECT count(*) FROM site_requests WHERE company_id = $1)::text || '/' ||
                    (SELECT count(*) FROM stock_movements WHERE company_id = $1)::text || '/' || (SELECT count(*) FROM purchase_orders WHERE company_id = $1)::text || '/' ||
                    (SELECT city FROM chantiers WHERE project_id = $2) AS v`,
            [C.co.companyId, siteA],
          ),
        )
      )[0]!.v;
    const before = await snapshot();
    try {
      for (const [days, code] of [[-5, 'account_read_only'], [-31, 'account_blocked']] as const) {
        await setEnd(days);
        for (const [name, body] of bodies) {
          const who = name === 'site_requests.draft' ? chief : tok(C, 'owner');
          expect([days, name, await call(name, who, body)]).toEqual([days, name, err(403, code)]);
        }
      }
    } finally {
      await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'active', trial_ends_on = NULL WHERE id = $1`, [C.co.companyId]));
    }
    expect(await snapshot()).toBe(before);
    expect(await data('site_requests.get', chief, { requestId: req })).toMatchObject({ status: 'demande' });
  });
});

describe('read-only company (trial ended)', () => {
  it('lists and gets work; a draft is refused with account_read_only', async () => {
    await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) - 5 WHERE id = $1`, [C.co.companyId]));
    try {
      const chief = tok(C, 'chef_chantier');
      expect((await data<Page<SiteRow>>('chantiers.list', chief)).total).toBe(1);
      expect(await data('chantiers.get', chief, { projectId: siteA })).not.toBeNull();
      expect((await call('site_requests.list', chief)).status).toBe(200);
      expect(await call('site_requests.draft', chief, { clientEventId: randomUUID(), projectId: siteA, lines: [{ text: 'x', qty: 1 }] })).toEqual(
        err(403, 'account_read_only'),
      );
    } finally {
      await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'active', trial_ends_on = NULL WHERE id = $1`, [C.co.companyId]));
    }
  });
});
