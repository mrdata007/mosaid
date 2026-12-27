// 0175 the construction pack through the API:
//   - the op list: every prefix catches at least one registry op; the general ops (projects, workers
//     list / save, the switch itself, me.*) are never pack ops
//   - company.set_construction_pack: owner only (admin -> 403 forbidden_role), fresh PIN (401
//     pin_required), shop phone refused
//   - off: me.company says so, me.permissions drops the 9 pack codes (and only them); every pack op
//     answers 403 pack_off (chantiers, site stock, requests, Pointage, Marchés, worker proposals) while
//     projects / workers.list still answer; the other company is untouched
//   - on again: the chantier, its lots and its store come back exactly as they were (nothing deleted)
//   - Mosaid staff (admin dashboard, 0207 staff.set_construction_pack_once) turns it off: the same
//     pack_off for the customer, the rows still there; on again: as they were
import { randomUUID } from 'node:crypto';
import { CONSTRUCTION_PACK_CHECK_SUBJECTS, CONSTRUCTION_PACK_CODES, CONSTRUCTION_PACK_RECORD_TYPES, CONSTRUCTION_PACK_IMPORT_TARGETS, CONSTRUCTION_PACK_OPS, CONSTRUCTION_PACK_PREFIXES, isConstructionPackCall, isConstructionPackOp } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { testTarget } from './fixtures/import-test-target.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { adminApp, call as adminCall, login as staffLogin, newStaff } from './admin-helpers.js';

let t: TestDb;
let C: InvoicingCo;
let Z: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let site = '';
let tenderCheck = '';

const PACK_CODES = ['attendance.approve', 'attendance.draft', 'site_requests.draft', 'sites.manage', 'sites.view', 'sites.view_all', 'tenders.manage', 'tenders.submit', 'tenders.view', 'contracts.view', 'contracts.manage', 'contracts.post'];

const contexts = new Map<string, { s: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  return { ...c.s, pinVerifiedAt: c.s.isShop ? null : new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) };
};
const tok = (c: InvoicingCo, role: Role, opts: { fresh?: boolean; shop?: boolean } = {}) => {
  const k = `${c.co.companyId}.${role}.${opts.fresh ?? true}.${opts.shop ?? false}`;
  contexts.set(k, { s: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: opts.shop ?? false }, fresh: opts.fresh ?? true });
  return k;
};
async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const PACK_OFF = { status: 403, body: { code: 'pack_off' } };

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Atelier Fès');
  Z = await seedInvoicing(t, 'BTP Oujda');
  pool = poolFor(t, 4);
  // 0195: the pack's import targets, as test-only targets (S1 registers no real one yet)
  app = buildServer({
    db: pool,
    config: testConfig(),
    sessions,
    importTargets: new Map([
      ['tender_lines', testTarget('tender_lines', { pack: true })],
      ['site_opening_stock', testTarget('site_opening_stock', { pack: true })],
      ['customers', testTarget('customers')],
    ]),
  });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('the pack op list', () => {
  it('every prefix and single op names real registry ops; general ops are never pack ops', () => {
    const names = [...REGISTRY.keys()];
    for (const p of CONSTRUCTION_PACK_PREFIXES) expect(names.some((n) => n.startsWith(p)), p).toBe(true);
    for (const o of CONSTRUCTION_PACK_OPS) expect(REGISTRY.has(o) || INTERNAL_REGISTRY.has(o), o).toBe(true);
    for (const o of ['ai.budget', 'ai.usage_summary', 'ai.finish', 'shopfloor.board', 'me.permissions', 'me.company', 'plan.status', 'company.set_construction_pack', 'projects.list', 'projects.get', 'tasks.list', 'workers.list', 'workers.save', 'stock.transfer', 'receipts.post']) {
      expect(isConstructionPackOp(o), o).toBe(false);
    }
    // what the gate covers today (a new op of the pack shows up here once its prefix is listed)
    expect(names.filter(isConstructionPackOp).length).toBeGreaterThanOrEqual(70);
    // record-linked ops (chatter, notes, activities, followers, drive): refused only on a pack record type
    for (const op of ['chatter.thread', 'chatter.summary', 'notes.post', 'activities.for_record', 'activities.plan', 'followers.list', 'followers.follow', 'followers.unfollow', 'followers.add', 'followers.remove', 'drive.record_documents', 'drive_documents.link']) {
      expect(isConstructionPackCall(op, { recordType: 'tender', recordId: randomUUID() }), `${op}:tender`).toBe(true);
      expect(isConstructionPackCall(op, { recordType: 'guarantee', recordId: randomUUID() }), `${op}:guarantee`).toBe(true);
      expect(isConstructionPackCall(op, { recordType: 'public_contract', recordId: randomUUID() }), `${op}:public_contract`).toBe(true);
      expect(isConstructionPackCall(op, { recordType: 'decompte', recordId: randomUUID() }), `${op}:decompte`).toBe(true);
      expect(isConstructionPackCall(op, { recordType: 'invoice', recordId: randomUUID() }), `${op}:invoice`).toBe(false);
    }
    for (const op of ['drive_documents.create', 'drive_documents.list']) {
      expect(isConstructionPackCall(op, { linked: { recordType: 'tender', recordId: randomUUID() } }), `${op}:tender`).toBe(true);
      expect(isConstructionPackCall(op, { linked: { recordType: 'guarantee', recordId: randomUUID() } }), `${op}:guarantee`).toBe(true);
      expect(isConstructionPackCall(op, { linked: { recordType: 'customer', recordId: randomUUID() } }), `${op}:customer`).toBe(false);
      expect(isConstructionPackCall(op, { linked: null }), `${op}:null`).toBe(false);
    }
    expect(isConstructionPackCall('quotes.list', {})).toBe(false);
    // imports (0195): an imports.* call naming a pack target
    for (const target of CONSTRUCTION_PACK_IMPORT_TARGETS) expect(isConstructionPackCall('imports.precheck', { id: randomUUID(), target }), target).toBe(true);
    expect(isConstructionPackCall('imports.precheck', { id: randomUUID(), target: 'customers' })).toBe(false);
    // 0222: the re-pick (imports.restage) names its target too
    for (const target of CONSTRUCTION_PACK_IMPORT_TARGETS) expect(isConstructionPackCall('imports.restage', { id: randomUUID(), target }), target).toBe(true);
    expect(isConstructionPackCall('imports.restage', { id: randomUUID(), target: 'customers' })).toBe(false);
  });

  it('the contract import target list = the database one (app.import_pack_targets)', async () => {
    const r = await t.asAdmin((q) => q<{ v: string[] }>('SELECT app.import_pack_targets() AS v'));
    expect([...r[0]!.v].sort()).toEqual([...CONSTRUCTION_PACK_IMPORT_TARGETS].sort());
  });

  it('the contract record type list = the database one (1631)', async () => {
    const r = await t.asAdmin((q) => q<{ v: string[] }>('SELECT app.construction_pack_record_types() AS v'));
    expect([...r[0]!.v].sort()).toEqual([...CONSTRUCTION_PACK_RECORD_TYPES].sort());
  });

  it('the contract code list = the database one', async () => {
    const r = await t.asAdmin((q) => q<{ c: string[] }>('SELECT app.construction_pack_codes() AS c'));
    expect([...r[0]!.c].sort()).toEqual([...CONSTRUCTION_PACK_CODES].sort());
    expect([...PACK_CODES].sort()).toEqual([...CONSTRUCTION_PACK_CODES].sort());
  });
});

describe('switching the pack', () => {
  it('on by default: a chantier with its lots, the pack codes in me.permissions', async () => {
    const owner = tok(C, 'owner');
    expect(await data<{ constructionPack: boolean }>('me.company', owner)).toMatchObject({ constructionPack: true });
    expect(await data<string[]>('me.permissions', owner)).toEqual(expect.arrayContaining(PACK_CODES));
    site = (await data<{ id: string }>('chantiers.create', owner, { clientEventId: randomUUID(), name: 'Villa Saïss', lots: ['Gros œuvre', 'Peinture'] })).id;
  });

  it('owner only, no PIN (2026-12-04), never from a shop phone', async () => {
    expect(await call('company.set_construction_pack', tok(C, 'admin'), { on: false })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await call('company.set_construction_pack', tok(C, 'ventes'), { on: false })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    // PIN reduction 2026-12-04: a feature switch, owner only, no PIN: a 61-minute-old PIN sets it (to its current value here).
    expect(await call('company.set_construction_pack', tok(C, 'owner', { fresh: false }), { on: true })).toEqual({ status: 200, body: { data: { on: true } } });
    expect((await call('company.set_construction_pack', tok(C, 'owner', { shop: true }), { on: false })).status).toBe(403);
    expect(await data<{ constructionPack: boolean }>('me.company', tok(C, 'owner'))).toMatchObject({ constructionPack: true });
  });

  it('off: codes dropped, every pack op -> 403 pack_off, the rest works, the other company untouched', async () => {
    const owner = tok(C, 'owner');
    const before = await data<string[]>('me.permissions', owner);
    expect(await data('company.set_construction_pack', owner, { on: false })).toEqual({ on: false });
    expect(await data<{ constructionPack: boolean }>('me.company', owner)).toMatchObject({ constructionPack: false });
    const after = await data<string[]>('me.permissions', owner);
    expect(after).toEqual(before.filter((c) => !PACK_CODES.includes(c)));
    expect(after).toContain('sales.view');
    // a chief keeps nothing of the pack
    expect((await data<string[]>('me.permissions', tok(C, 'chef_chantier'))).filter((c) => PACK_CODES.includes(c))).toEqual([]);

    expect(await call('chantiers.list', owner, {})).toEqual(PACK_OFF);
    expect(await call('chantiers.get', owner, { projectId: site })).toEqual(PACK_OFF);
    expect(await call('chantiers.create', owner, { clientEventId: randomUUID(), name: 'Refusé' })).toEqual(PACK_OFF);
    expect(await call('project_lots.list', owner, { projectId: site })).toEqual(PACK_OFF);
    expect(await call('site_requests.list', owner, {})).toEqual(PACK_OFF);
    expect(await call('attendance.my_sites', tok(C, 'chef_chantier'), {})).toEqual(PACK_OFF);
    expect(await call('tenders.list', owner, {})).toEqual(PACK_OFF);
    // Real-tenders fixes (0214): the buyer link
    expect(await call('tenders.set_buyer', owner, { tenderId: randomUUID(), customerId: null })).toEqual(PACK_OFF);
    // Marchés MP3 (0176): contracts, décomptes, payments, the invoice from a décompte
    expect(await call('contracts.list', owner, {})).toEqual(PACK_OFF);
    expect(await call('decomptes.list', owner, {})).toEqual(PACK_OFF);
    expect(await call('public_payments.list', owner, {})).toEqual(PACK_OFF);
    // Dossier du marché (0185)
    expect(await call('contracts.dossier', owner, { contractId: randomUUID() })).toEqual(PACK_OFF);
    expect(await call('decomptes.create_invoice', owner, { clientEventId: randomUUID(), decompteId: randomUUID(), invoiceDate: '2026-03-15' })).toEqual(PACK_OFF);
    expect(await call('vault.expiring', owner, {})).toEqual(PACK_OFF);
    expect(await call('workers.proposals', owner, {})).toEqual(PACK_OFF);
    // main after 0175: public tender notices (0135) and the Marchés AI proposals (0141)
    expect(await call('tender_notices.list', owner, {})).toEqual(PACK_OFF);
    expect(await call('tenders.create_from_notice', owner, { clientEventId: randomUUID(), noticeId: randomUUID() })).toEqual(PACK_OFF);
    expect(await call('ai_proposals.list', owner, { tenderId: randomUUID() })).toEqual(PACK_OFF);
    for (const [op, input] of [
      ['project_lots.seed_from_calc', { id: randomUUID() }],
      ['tender_lines.to_calc', { tenderId: randomUUID() }],
      ['tender_lines.cost_from_calc', { tenderId: randomUUID(), id: randomUUID(), revision: 1 }],
      ['tender_lines.price_from_calc', { lineId: randomUUID(), marginBp: 0 }],
    ] as const) expect(await call(op, owner, input)).toEqual(PACK_OFF);
    // tender agent V1 (0697)
    expect(await call('notice_ai.get', owner, { noticeId: randomUUID() })).toEqual(PACK_OFF);
    expect(await call('notice_ai.report', owner, { noticeId: randomUUID(), itemKey: 'trade:voirie:-', reason: 'autre' })).toEqual(PACK_OFF);
    // Marchés > Analyse, the full picture (1626)
    for (const op of ['marches_reco.overview', 'marches_reco.market', 'marches_reco.contracts']) expect(await call(op, owner, {})).toEqual(PACK_OFF);
    // Marchés > Dossiers (1627)
    const folderId = randomUUID();
    expect(await call('marche_folders.list', owner, {})).toEqual(PACK_OFF);
    expect(await call('marche_folders.get', owner, { folderId })).toEqual(PACK_OFF);
    expect(await call('marche_folders.save', owner, { clientEventId: randomUUID(), fields: { code: 'D-1', title: 'Refusé', customerId: randomUUID() } })).toEqual(PACK_OFF);
    expect(await call('marche_folders.archive', owner, { folderId, archived: true })).toEqual(PACK_OFF);
    // the Checker: a tender check leaves the waiting list and is refused by id; a customer check is untouched
    const check = async (subjectType: string) =>
      (
        await t.asAdmin((q) =>
          q<{ id: string }>(
            `INSERT INTO text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, requested_by)
             VALUES ($1, $2, gen_random_uuid(), 1, '{}'::jsonb, $3) RETURNING id::text AS id`,
            [C.co.companyId, subjectType, C.co.userIds.owner],
          ),
        )
      )[0]!.id;
    tenderCheck = await check('tender_bid');
    const customerCheck = await check('customer');
    const waitingIds = async () => (await data<{ id: string }[]>('checks.waiting', tok(C, 'checker'))).map((w) => w.id);
    expect(await waitingIds()).toContain(customerCheck);
    expect(await waitingIds()).not.toContain(tenderCheck);
    expect(await call('checks.get', tok(C, 'checker'), { checkId: tenderCheck })).toEqual(PACK_OFF);
    expect(await call('checks.decide', tok(C, 'checker'), { checkId: tenderCheck, approve: true, note: null })).toEqual(PACK_OFF);
    expect((await call('checks.get', tok(C, 'checker'), { checkId: customerCheck })).status).toBe(200);
    // no text.check: still the op's own refusal, not pack_off
    expect((await call('checks.get', tok(C, 'ventes'), { checkId: tenderCheck })).body).toEqual({ code: 'forbidden_role' });
    // general AI cost reads stay open
    expect((await call('ai.budget', owner, {})).status).toBe(200);

    // the bordereau PDF route (internal op through runOp) and a tender's chatter thread are refused too
    const pdf = await app.inject({ method: 'POST', url: `/v1/documents/tender/${randomUUID()}/pdf`, headers: bearer(owner) });
    expect({ status: pdf.statusCode, code: (pdf.json() as { code?: string }).code }).toEqual({ status: 403, code: 'pack_off' });
    expect(await call('chatter.thread', owner, { recordType: 'tender', recordId: randomUUID() })).toEqual(PACK_OFF);
    expect(await call('chatter.summary', owner, { recordType: 'guarantee', recordId: randomUUID() })).toEqual(PACK_OFF);
    // T01-002 / X1-003: notes, activities, followers, and drive record-linked ops also enforce pack_off on pack record types
    const actTypeId = (await data<{ id: string }[]>('activity_types.list', owner))[0]!.id;
    for (const recordType of ['tender', 'guarantee', 'marche_folder'] as const) {
      const ref = { recordType, recordId: randomUUID() };
      expect(await call('notes.post', owner, { ...ref, body: 'Note bloquée', clientEventId: randomUUID() }), `notes.post:${recordType}`).toEqual(PACK_OFF);
      expect(await call('activities.for_record', owner, ref), `activities.for_record:${recordType}`).toEqual(PACK_OFF);
      expect(
        await call('activities.plan', owner, { ...ref, activityTypeId: actTypeId, dueDate: '2026-06-15', assignedUserId: C.co.userIds.owner, clientEventId: randomUUID() }),
        `activities.plan:${recordType}`,
      ).toEqual(PACK_OFF);
      expect(await call('team_chat.work_people', owner, ref), `team_chat.work_people:${recordType}`).toEqual(PACK_OFF);
      expect(await call('team_chat.work_read', owner, ref), `team_chat.work_read:${recordType}`).toEqual(PACK_OFF);
      expect(await call('followers.list', owner, ref), `followers.list:${recordType}`).toEqual(PACK_OFF);
      expect(await call('followers.follow', owner, ref), `followers.follow:${recordType}`).toEqual(PACK_OFF);
      expect(await call('followers.unfollow', owner, ref), `followers.unfollow:${recordType}`).toEqual(PACK_OFF);
      expect(await call('followers.add', owner, { ...ref, userId: C.co.userIds.admin }), `followers.add:${recordType}`).toEqual(PACK_OFF);
      expect(await call('followers.remove', owner, { ...ref, userId: C.co.userIds.admin }), `followers.remove:${recordType}`).toEqual(PACK_OFF);
      expect(await call('drive.record_documents', owner, ref), `drive.record_documents:${recordType}`).toEqual(PACK_OFF);
      expect(await call('drive_documents.link', owner, { id: randomUUID(), ...ref }), `drive_documents.link:${recordType}`).toEqual(PACK_OFF);
      expect(
        await call('drive_documents.create', owner, { clientEventId: randomUUID(), folderId: randomUUID(), name: 'Doc.pdf', fileId: randomUUID(), linked: ref }),
        `drive_documents.create:${recordType}`,
      ).toEqual(PACK_OFF);
      expect(await call('drive_documents.list', owner, { linked: ref }), `drive_documents.list:${recordType}`).toEqual(PACK_OFF);
    }
    // Non-construction record types (e.g. customer) still succeed while the pack is off
    const custRef = { recordType: 'customer' as const, recordId: C.p.customer };
    expect((await call('notes.post', owner, { ...custRef, body: 'Note client OK', clientEventId: randomUUID() })).status).toBe(200);
    expect((await call('activities.for_record', owner, custRef)).status).toBe(200);
    expect((await call('activities.plan', owner, { ...custRef, activityTypeId: actTypeId, dueDate: '2026-06-15', assignedUserId: C.co.userIds.owner, clientEventId: randomUUID() })).status).toBe(200);
    expect((await call('followers.list', owner, custRef)).status).toBe(200);
    expect((await call('followers.follow', owner, custRef)).status).toBe(200);
    expect((await call('followers.unfollow', owner, custRef)).status).toBe(200);
    expect((await call('followers.add', owner, { ...custRef, userId: C.co.userIds.admin })).status).toBe(200);
    expect((await call('followers.remove', owner, { ...custRef, userId: C.co.userIds.admin })).status).toBe(200);
    expect((await call('drive.record_documents', owner, custRef)).status).toBe(200);
    expect((await call('drive_documents.list', owner, { linked: custRef })).status).toBe(200);
    // plan.status and the other general reads still answer
    expect((await call('plan.status', owner, {})).status).toBe(200);
    expect((await call('projects.list', owner, {})).status).toBe(200);
    expect((await call('projects.get', owner, { projectId: site })).status).toBe(200);
    expect((await call('workers.list', owner, {})).status).toBe(200);
    // the other company keeps its pack
    expect((await call('chantiers.list', tok(Z, 'owner'), {})).status).toBe(200);
    expect(await data<string[]>('me.permissions', tok(Z, 'owner'))).toEqual(expect.arrayContaining(PACK_CODES));
  });

  it('imports (0195): pack targets -> pack_off on upload, template, check, run, report; a pack job hidden; other targets unchanged', async () => {
    const owner = tok(C, 'owner');
    // pack on again for the set-up, off for the checks
    expect(await data('company.set_construction_pack', owner, { on: true })).toEqual({ on: true });
    const file = Buffer.from('Nom;ICE;CIN\r\nLigne Un;;\r\n', 'utf8');
    const up = (target: string, id = randomUUID()) =>
      app.inject({ method: 'POST', url: `/v1/imports?id=${id}&target=${target}`, headers: { ...bearer(owner), 'content-type': 'text/csv' }, payload: file });
    const jobId = randomUUID();
    expect((await up('tender_lines', jobId)).statusCode).toBe(200);
    const hash = (await data<{ mappingHash: string }>('imports.set_mapping', owner, { jobId, mapping: { name: 0 }, options: {} })).mappingHash;
    expect(await data('company.set_construction_pack', owner, { on: false })).toEqual({ on: false });
    const codeOf = (r: { statusCode: number; json: () => unknown }) => [r.statusCode, (r.json() as { code?: string }).code];
    for (const target of CONSTRUCTION_PACK_IMPORT_TARGETS) expect([target, codeOf(await up(target))]).toEqual([target, [403, 'pack_off']]);
    expect(codeOf(await app.inject({ method: 'GET', url: '/v1/imports/templates/site_opening_stock', headers: bearer(owner) }))).toEqual([403, 'pack_off']);
    expect(codeOf(await app.inject({ method: 'POST', url: `/v1/imports/${jobId}/check`, headers: bearer(owner), payload: { fromRow: 0 } }))).toEqual([403, 'pack_off']);
    expect(codeOf(await app.inject({ method: 'POST', url: `/v1/imports/${jobId}/run`, headers: bearer(owner), payload: { fromRow: 0, mappingHash: hash } }))).toEqual([403, 'pack_off']);
    expect(codeOf(await app.inject({ method: 'GET', url: `/v1/imports/${jobId}/report`, headers: bearer(owner) }))).toEqual([403, 'pack_off']);
    expect((await data<{ id: string }[]>('imports.list', owner)).map((j) => j.id)).not.toContain(jobId);
    expect((await call('imports.get', owner, { jobId })).status).toBe(404);
    // a general target is unchanged
    const other = randomUUID();
    expect((await up('customers', other)).statusCode).toBe(200);
    await data('imports.cancel', owner, { jobId: other });
    // back on: the job is there again as it was
    expect(await data('company.set_construction_pack', owner, { on: true })).toEqual({ on: true });
    expect(await data<{ id: string; status: string }>('imports.get', owner, { jobId })).toMatchObject({ id: jobId, status: 'mapped' });
    await data('imports.cancel', owner, { jobId });
    expect(await data('company.set_construction_pack', owner, { on: false })).toEqual({ on: false });
  });

  it('on again: the chantier, its lots and its store as they were', async () => {
    const owner = tok(C, 'owner');
    expect(await data('company.set_construction_pack', owner, { on: true })).toEqual({ on: true });
    const g = await data<{ name: string; siteLocationId: string; lots: { name: string }[] }>('chantiers.get', owner, { projectId: site });
    expect(g.name).toBe('Villa Saïss');
    expect(g.lots.map((l) => l.name)).toEqual(['Gros œuvre', 'Peinture']);
    expect(g.siteLocationId).toEqual(expect.any(String));
    expect(await data<string[]>('me.permissions', owner)).toEqual(expect.arrayContaining(PACK_CODES));
    expect((await data<{ id: string }[]>('checks.waiting', tok(C, 'checker'))).map((w) => w.id)).toContain(tenderCheck);
    expect((await call('checks.get', tok(C, 'checker'), { checkId: tenderCheck })).status).toBe(200);
  });
});

describe('staff switch (admin dashboard, 0207)', () => {
  it('staff turns the pack off: a pack op answers pack_off for the customer, rows intact; on again: as they were', async () => {
    const A = await adminApp(pool);
    try {
      const s = await newStaff(t, 'pack_expl', 'exploitation', { temporary: false });
      const cookie = await staffLogin(A.app, t, s);
      const owner = tok(C, 'owner');
      const rows = async () =>
        (
          await t.asAdmin((q) =>
            q<{ n: string }>(
              `SELECT ((SELECT count(*) FROM public.projects WHERE company_id = $1) + (SELECT count(*) FROM public.project_lots WHERE company_id = $1)
                     + (SELECT count(*) FROM public.text_checks WHERE company_id = $1))::text AS n`,
              [C.co.companyId],
            ),
          )
        )[0]!.n;
      const before = await rows();
      expect((await call('chantiers.list', owner, {})).status).toBe(200);
      const pack = (on: boolean) =>
        adminCall(A.app, 'POST', `/admin/v1/companies/${C.co.companyId}/pack`, {
          cookie,
          body: { clientEventId: randomUUID(), reason: 'le client ne fait pas de chantier', on },
        });
      expect((await pack(false)).body).toEqual({ data: { companyId: C.co.companyId, constructionPack: false } });
      expect(await call('chantiers.list', owner, {})).toEqual(PACK_OFF);
      expect(await call('tenders.list', owner, {})).toEqual(PACK_OFF);
      expect(await data<{ constructionPack: boolean }>('me.company', owner)).toMatchObject({ constructionPack: false });
      expect((await call('projects.list', owner, {})).status).toBe(200);
      expect(await rows()).toBe(before);
      expect((await pack(true)).status).toBe(200);
      const g = await data<{ name: string; lots: { name: string }[] }>('chantiers.get', owner, { projectId: site });
      expect(g.name).toBe('Villa Saïss');
      expect(g.lots.map((l) => l.name)).toEqual(['Gros œuvre', 'Peinture']);
      expect(await rows()).toBe(before);
    } finally {
      await A.app.close();
    }
  });
});

describe('checker subjects', () => {
  it('the checks.waiting SQL filter names exactly CONSTRUCTION_PACK_CHECK_SUBJECTS', () => {
    const sql = REGISTRY.get('checks.waiting')!.sql;
    const listed = [...(/subject_type NOT IN \(([^)]*)\)/.exec(sql)?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(listed.sort()).toEqual([...CONSTRUCTION_PACK_CHECK_SUBJECTS].sort());
  });
});

describe('the real bordereau import target (T7, tender_lines)', () => {
  it('pack off: pack_off on upload, template, check, run, and on the op; hidden from imports.targets; a general target unchanged; on again: the run works', async () => {
    const { IMPORT_TARGETS } = await import('../src/imports/targets/index.js');
    const real = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions), importTargets: IMPORT_TARGETS });
    await real.ready();
    try {
      const owner = tok(Z, 'owner');
      const call2 = async (name: string, payload: object = {}) => {
        const res = await real.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(owner), payload });
        return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
      };
      const tender = (await call2('tenders.create', { clientEventId: randomUUID(), reference: 'AO 77/2031', buyerName: 'Commune Test', object: 'Pistes rurales', nature: 'travaux' })).body
        .data as { id: string };
      const file = Buffer.from('N° prix;Désignation;Unité;Quantité;Prix unitaire HT;TVA %\r\n1;Décapage;m2;100;12;20\r\n', 'utf8');
      const up = (id = randomUUID()) =>
        real.inject({ method: 'POST', url: `/v1/imports?id=${id}&target=tender_lines`, headers: { ...bearer(owner), 'content-type': 'text/csv' }, payload: file });
      const codeOf = (r: { statusCode: number; json: () => unknown }) => [r.statusCode, (r.json() as { code?: string }).code];
      const jobId = randomUUID();
      expect((await up(jobId)).statusCode).toBe(200);
      const mapping = { priceNo: 0, designation: 1, unit: 2, quantity: 3, unitPrice: 4, vatRate: 5 };
      const hash = ((await call2('imports.set_mapping', { jobId, mapping, options: { tenderId: tender.id } })).body.data as { mappingHash: string }).mappingHash;
      const check = await real.inject({ method: 'POST', url: `/v1/imports/${jobId}/check`, headers: bearer(owner), payload: { fromRow: 0 } });
      expect(check.statusCode).toBe(200);
      expect((await call2('company.set_construction_pack', { on: false })).body.data).toEqual({ on: false });
      try {
        expect(codeOf(await up())).toEqual([403, 'pack_off']);
        // 0222: a re-pick (same file, same job) while off: pack_off too
        expect(
          codeOf(await real.inject({ method: 'POST', url: `/v1/imports?id=${jobId}&target=tender_lines&repick=1&headerRow=1`, headers: { ...bearer(owner), 'content-type': 'text/csv' }, payload: file })),
        ).toEqual([403, 'pack_off']);
        expect(codeOf(await real.inject({ method: 'GET', url: '/v1/imports/templates/tender_lines', headers: bearer(owner) }))).toEqual([403, 'pack_off']);
        expect(codeOf(await real.inject({ method: 'POST', url: `/v1/imports/${jobId}/check`, headers: bearer(owner), payload: { fromRow: 0 } }))).toEqual([403, 'pack_off']);
        expect(codeOf(await real.inject({ method: 'POST', url: `/v1/imports/${jobId}/run`, headers: bearer(owner), payload: { fromRow: 0, mappingHash: hash } }))).toEqual([403, 'pack_off']);
        expect(await call2('tender_lines.import', { tenderId: tender.id, lines: [{ designation: 'X' }] })).toEqual(PACK_OFF);
        const targets = (await call2('imports.targets')).body.data as { key: string }[];
        expect(targets.map((x) => x.key)).not.toContain('tender_lines');
        expect(targets.map((x) => x.key)).toContain('customer_open_items');
        expect((await real.inject({ method: 'GET', url: '/v1/imports/templates/customer_open_items', headers: bearer(owner) })).statusCode).toBe(200);
      } finally {
        expect((await call2('company.set_construction_pack', { on: true })).body.data).toEqual({ on: true });
      }
      const run = await real.inject({ method: 'POST', url: `/v1/imports/${jobId}/run`, headers: bearer(owner), payload: { fromRow: 0, mappingHash: hash } });
      expect([run.statusCode, (run.json() as { counts: unknown }).counts]).toEqual([200, { created: 1 }]);
    } finally {
      await real.close();
    }
  });
});

describe("the real site opening stock import target (T3b, site_opening_stock)", () => {
  it('pack off: pack_off on upload, template, check, run; absent from imports.targets and imports.list; stock_opening unchanged; on again: the run works', async () => {
    const { IMPORT_TARGETS } = await import('../src/imports/targets/index.js');
    const real = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions), importTargets: IMPORT_TARGETS });
    await real.ready();
    try {
      const owner = tok(Z, 'owner');
      const call2 = async (name: string, payload: object = {}) => {
        const res = await real.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(owner), payload });
        return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
      };
      expect((await call2('company.set_construction_pack', { on: true })).body.data).toEqual({ on: true });
      const projectId = ((await call2('chantiers.create', { clientEventId: randomUUID(), name: 'Pack Stock Suivi', siteMode: 'suivi', lots: [] })).body.data as { id: string }).id;
      const store = ((await call2('chantiers.get', { projectId })).body.data as { siteLocationId: string }).siteLocationId;
      const file = Buffer.from('Chantier;Code article;Quantité;Coût unitaire\r\nPack Stock Suivi;WOOD;4;2,50\r\n', 'utf8');
      const up = (target = 'site_opening_stock', id = randomUUID()) =>
        real.inject({ method: 'POST', url: `/v1/imports?id=${id}&target=${target}`, headers: { ...bearer(owner), 'content-type': 'text/csv' }, payload: file });
      const codeOf = (r: { statusCode: number; json: () => unknown }) => [r.statusCode, (r.json() as { code?: string }).code];
      const jobId = randomUUID();
      expect((await up('site_opening_stock', jobId)).statusCode).toBe(200);
      const hash = ((await call2('imports.set_mapping', { jobId, mapping: { site: 0, item: 1, qty: 2, unitCost: 3 }, options: {} })).body.data as { mappingHash: string }).mappingHash;
      const check = await real.inject({ method: 'POST', url: `/v1/imports/${jobId}/check`, headers: bearer(owner), payload: { fromRow: 0 } });
      expect([check.statusCode, (check.json() as { counts: unknown }).counts]).toEqual([200, { ok: 1 }]);
      expect((await call2('company.set_construction_pack', { on: false })).body.data).toEqual({ on: false });
      try {
        expect(codeOf(await up())).toEqual([403, 'pack_off']);
        expect(codeOf(await real.inject({ method: 'GET', url: '/v1/imports/templates/site_opening_stock', headers: bearer(owner) }))).toEqual([403, 'pack_off']);
        expect(codeOf(await real.inject({ method: 'POST', url: `/v1/imports/${jobId}/check`, headers: bearer(owner), payload: { fromRow: 0 } }))).toEqual([403, 'pack_off']);
        expect(codeOf(await real.inject({ method: 'POST', url: `/v1/imports/${jobId}/run`, headers: bearer(owner), payload: { fromRow: 0, mappingHash: hash } }))).toEqual([403, 'pack_off']);
        const targets = (await call2('imports.targets')).body.data as { key: string }[];
        expect(targets.map((x) => x.key)).not.toContain('site_opening_stock');
        expect(targets.map((x) => x.key)).toContain('stock_opening');
        expect(((await call2('imports.list')).body.data as { id: string }[]).map((j) => j.id)).not.toContain(jobId);
        expect((await call2('imports.get', { jobId })).status).toBe(404);
        // the general opening stock target is unchanged
        expect((await real.inject({ method: 'GET', url: '/v1/imports/templates/stock_opening', headers: bearer(owner) })).statusCode).toBe(200);
        const general = randomUUID();
        expect((await up('stock_opening', general)).statusCode).toBe(200);
        await call2('imports.cancel', { jobId: general });
      } finally {
        expect((await call2('company.set_construction_pack', { on: true })).body.data).toEqual({ on: true });
      }
      const run = await real.inject({ method: 'POST', url: `/v1/imports/${jobId}/run`, headers: bearer(owner), payload: { fromRow: 0, mappingHash: hash } });
      expect([run.statusCode, (run.json() as { counts: unknown }).counts]).toEqual([200, { created: 1 }]);
      const level = await t.asAdmin((q) => q<{ q: string }>('SELECT qty_base::text AS q FROM stock_levels WHERE location_id = $1', [store]));
      expect(level.map((l) => Number(l.q))).toEqual([4]);
    } finally {
      await real.close();
    }
  });
});
