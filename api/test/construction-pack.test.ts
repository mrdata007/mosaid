// 0175 the construction pack through the API:
//   - the op list: every prefix catches at least one registry op; the general ops (projects, workers
//     list / save, the switch itself, me.*) are never pack ops
//   - company.set_construction_pack: owner only (admin -> 403 forbidden_role), fresh PIN (401
//     pin_required), shop phone refused
//   - off: me.company says so, me.permissions drops the 9 pack codes (and only them); every pack op
//     answers 403 pack_off (chantiers, site stock, requests, Pointage, Marchés, worker proposals) while
//     projects / workers.list still answer; the other company is untouched
//   - on again: the chantier, its lots and its store come back exactly as they were (nothing deleted)
import { randomUUID } from 'node:crypto';
import { CONSTRUCTION_PACK_CHECK_SUBJECTS, CONSTRUCTION_PACK_CODES, CONSTRUCTION_PACK_IMPORT_TARGETS, CONSTRUCTION_PACK_OPS, CONSTRUCTION_PACK_PREFIXES, isConstructionPackCall, isConstructionPackOp } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { testTarget } from './fixtures/import-test-target.js';
import { bearer, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let C: InvoicingCo;
let Z: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let site = '';
let tenderCheck = '';

const PACK_CODES = ['attendance.approve', 'attendance.draft', 'site_requests.draft', 'sites.manage', 'sites.view', 'sites.view_all', 'tenders.manage', 'tenders.submit', 'tenders.view'];

const contexts = new Map<string, { s: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  return { ...c.s, pinVerifiedAt: c.s.isShop ? null : new Date(Date.now() - (c.fresh ? 0 : 10 * 60_000)) };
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
    // chatter: refused only on a pack record type
    expect(isConstructionPackCall('chatter.thread', { recordType: 'tender', recordId: randomUUID() })).toBe(true);
    expect(isConstructionPackCall('chatter.thread', { recordType: 'guarantee', recordId: randomUUID() })).toBe(true);
    expect(isConstructionPackCall('chatter.thread', { recordType: 'invoice', recordId: randomUUID() })).toBe(false);
    expect(isConstructionPackCall('quotes.list', { recordType: 'tender' })).toBe(false);
    // imports (0195): an imports.* call naming a pack target
    for (const target of CONSTRUCTION_PACK_IMPORT_TARGETS) expect(isConstructionPackCall('imports.precheck', { id: randomUUID(), target }), target).toBe(true);
    expect(isConstructionPackCall('imports.precheck', { id: randomUUID(), target: 'customers' })).toBe(false);
  });

  it('the contract import target list = the database one (app.import_pack_targets)', async () => {
    const r = await t.asAdmin((q) => q<{ v: string[] }>('SELECT app.import_pack_targets() AS v'));
    expect([...r[0]!.v].sort()).toEqual([...CONSTRUCTION_PACK_IMPORT_TARGETS].sort());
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

  it('owner only, fresh PIN, never from a shop phone', async () => {
    expect(await call('company.set_construction_pack', tok(C, 'admin'), { on: false })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await call('company.set_construction_pack', tok(C, 'ventes'), { on: false })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await call('company.set_construction_pack', tok(C, 'owner', { fresh: false }), { on: false })).toEqual({ status: 401, body: { code: 'pin_required' } });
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
    expect(await call('vault.expiring', owner, {})).toEqual(PACK_OFF);
    expect(await call('workers.proposals', owner, {})).toEqual(PACK_OFF);
    // main after 0175: public tender notices (0135) and the Marchés AI proposals (0141)
    expect(await call('tender_notices.list', owner, {})).toEqual(PACK_OFF);
    expect(await call('tenders.create_from_notice', owner, { clientEventId: randomUUID(), noticeId: randomUUID() })).toEqual(PACK_OFF);
    expect(await call('ai_proposals.list', owner, { tenderId: randomUUID() })).toEqual(PACK_OFF);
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

describe('checker subjects', () => {
  it('the checks.waiting SQL filter names exactly CONSTRUCTION_PACK_CHECK_SUBJECTS', () => {
    const sql = REGISTRY.get('checks.waiting')!.sql;
    const listed = [...(/subject_type NOT IN \(([^)]*)\)/.exec(sql)?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(listed.sort()).toEqual([...CONSTRUCTION_PACK_CHECK_SUBJECTS].sort());
  });
});
