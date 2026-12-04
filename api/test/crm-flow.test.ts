// CR1 CRM (0145) through the API. Every op x every template role is the setup-ops matrix; here:
//   - a card made (replay-safe), listed, grouped by stage (board order) and close month, read
//   - the own-cards rule: a rep lists / reads only his cards; another's card is null / 404
//   - the board: aggregate sums = list totals for a filter x search matrix; drag (server positions)
//   - won / lost / reopen through the API; lost hidden by default, shown by the 'lost' filter
//   - "Nouveau devis": 409 customer_required, then the quote with the link; get lists it (sales.view)
//   - contact personal data never reaches a role without crm.view; the company wall; the shop phone
// Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany, type SeededPartners } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let partners: SeededPartners;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: SeededCompany, role: Role) => {
  const k = `${c.companyId}.${role}`;
  contexts.set(k, { userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, isShop: false });
  return k;
};
type Body = { data?: unknown; code?: string };
async function op(name: string, token: string, payload: object = {}): Promise<{ status: number; body: Body }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Body };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

type Stage = { id: string; name: string; position: number; isWon: boolean };
type Card = {
  id: string;
  name: string;
  stageId: string;
  position: number;
  state: string;
  contactName: string;
  phone: string;
  customerName: string | null;
  expectedRevenueCentimes: number;
  activityState: string;
  nextActivity: unknown;
};
type Page<R> = { rows: R[]; total: number; groups: { key: string | null; label: string | null; count: number; htCentimes: number | null }[]; totals: { count: number; htCentimes: number | null } };
type Agg = { byStage: { stageId: string; count: number; expectedRevenueCentimes: number; overdue: number; today: number; planned: number; none: number }[]; total: { count: number; expectedRevenueCentimes: number } };

let stages: Stage[] = [];
const S = (name: string) => stages.find((s) => s.name === name)!.id;
const create = async (role: Role, name: string, extra: object = {}) =>
  (await data<{ id: string }>('opportunities.create', tok(A, role), { clientEventId: randomUUID(), name, ...extra })).id;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  partners = await seedPartners(t, A);
  contexts.set('shop', { userId: A.userIds.worker, companyId: A.companyId, deviceId: A.deviceId, isShop: true });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  stages = await data<Stage[]>('crm_stages.list', tok(A, 'admin'));
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('cards', () => {
  it('create (replay-safe) -> list grouped by stage in board order -> get; bodies outside the contract never reach the database', async () => {
    expect(stages.map((s) => [s.name, s.isWon])).toEqual([
      ['Nouveau', false],
      ['Qualifié', false],
      ['Proposition', false],
      ['Gagné', true],
    ]);
    const ventes = tok(A, 'ventes');
    const tag = (await data<{ id: string }>('crm_tags.save', ventes, { name: 'Cuisine', color: 2 })).id;
    const body = {
      clientEventId: randomUUID(),
      name: 'Cuisine Riad',
      contactName: 'Karim Test',
      partnerName: 'Riad Test',
      phone: '0600000001',
      email: 'karim@test.ma',
      city: 'Fès',
      expectedRevenueCentimes: 45_000_00,
      expectedClose: '2026-12-20',
      priority: 2,
      source: 'whatsapp',
      tagIds: [tag],
    };
    const id = (await data<{ id: string }>('opportunities.create', ventes, body)).id;
    expect((await data<{ id: string }>('opportunities.create', ventes, body)).id).toBe(id);
    expect((await op('opportunities.create', ventes, { ...body, name: 'Autre' })).body.code).toBe('invalid_event');
    expect((await op('opportunities.create', ventes, { ...body, priority: 5 })).status).toBe(400);
    expect((await op('opportunities.create', ventes, { ...body, extra: 1 })).body.code).toBe('invalid_input');

    await create('ventes', 'Second', { stageId: S('Qualifié'), expectedRevenueCentimes: 10_000_00, expectedClose: '2027-01-05' });
    const page = await data<Page<Card>>('opportunities.list', ventes, { groupBy: 'stage' });
    expect(page.groups.map((g) => [g.label, g.count, g.htCentimes])).toEqual([
      ['Nouveau', 1, 45_000_00],
      ['Qualifié', 1, 10_000_00],
    ]);
    expect(page.totals).toEqual({ count: 2, htCentimes: 55_000_00, ttcCentimes: null });
    const months = await data<Page<Card>>('opportunities.list', ventes, { groupBy: 'close_month' });
    expect(months.groups.map((g) => [g.key, g.count])).toEqual([
      ['2026-12', 1],
      ['2027-01', 1],
    ]);
    const col = await data<Page<Card>>('opportunities.list', ventes, { groupBy: 'stage', groupKey: { value: S('Nouveau') } });
    expect(col.rows.map((r) => r.name)).toEqual(['Cuisine Riad']);
    const g = await data<Record<string, unknown>>('opportunities.get', ventes, { opportunityId: id });
    expect(g).toMatchObject({
      name: 'Cuisine Riad',
      contactName: 'Karim Test',
      email: 'karim@test.ma',
      stageName: 'Nouveau',
      salespersonUserId: A.userIds.ventes,
      tagIds: [tag],
      state: 'open',
      activityState: 'none',
      nextActivity: null,
      quotes: [],
      canManage: true,
      canCreateQuote: true,
      canLinkCustomer: true,
      expectedClose: '2026-12-20',
    });
  });

  it('own cards: the rep sees his own only; another card is null on get and 404 on writes; admin sees all', async () => {
    const mine = await create('rep', 'Rep only');
    const other = await create('ventes', 'Not for the rep');
    const rep = tok(A, 'rep');
    const names = (await data<Page<Card>>('opportunities.list', rep)).rows.map((r) => r.name);
    expect(names).toEqual(['Rep only']);
    expect(await data('opportunities.get', rep, { opportunityId: other })).toBeNull();
    expect(await op('opportunities.update', rep, { opportunityId: other, fields: { name: 'x' } })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect(await op('opportunities.set_stage', rep, { opportunityId: other, stageId: S('Qualifié') })).toEqual({ status: 404, body: { code: 'not_found' } });
    const all = (await data<Page<Card>>('opportunities.list', tok(A, 'admin'))).rows.map((r) => r.name);
    expect(all).toEqual(expect.arrayContaining(['Rep only', 'Not for the rep', 'Cuisine Riad']));
    // The rep cannot link a customer (no partners.view) and makes no quote (no sales.manage).
    const g = await data<Record<string, unknown>>('opportunities.get', rep, { opportunityId: mine });
    expect(g).toMatchObject({ canManage: true, canCreateQuote: false, canLinkCustomer: false, quotes: null });
    expect(await op('opportunities.update', rep, { opportunityId: mine, fields: { customerId: partners.customer } })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  });

  it('contact data stays behind crm.view; the shop phone and another company see nothing', async () => {
    const id = await create('admin', 'Private contact', { contactName: 'Nadia Test', phone: '0611111111' });
    for (const role of ['worker', 'achats', 'finance', 'magasin', 'rh'] as const) {
      expect([role, await op('opportunities.list', tok(A, role))]).toEqual([role, { status: 403, body: { code: 'forbidden_role' } }]);
      expect([role, (await op('opportunities.get', tok(A, role), { opportunityId: id })).status]).toEqual([role, 403]);
    }
    expect(await op('opportunities.list', 'shop')).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect((await data<Page<Card>>('opportunities.list', tok(B, 'owner'))).rows).toEqual([]);
    expect(await data('opportunities.get', tok(B, 'owner'), { opportunityId: id })).toBeNull();
    expect(await op('opportunities.mark_won', tok(B, 'owner'), { opportunityId: id })).toEqual({ status: 404, body: { code: 'not_found' } });
  });
});

describe('the board', () => {
  it('aggregate sums = list totals, for every filter x search case', async () => {
    const admin = tok(A, 'admin');
    await create('admin', 'Search me', { contactName: 'Zineb Probe', expectedRevenueCentimes: 7_00, stageId: S('Proposition') });
    const lost = await create('admin', 'Lost one', { expectedRevenueCentimes: 3_00 });
    const reason = (await data<{ id: string; active: boolean }[]>('crm_lost_reasons.list', admin)).find((r) => r.active)!.id;
    await data('opportunities.mark_lost', admin, { opportunityId: lost, lostReasonId: reason, note: 'test' });
    const filters = [[], ['lost'], ['open', 'won', 'lost'], ['mine'], ['unassigned'], ['my_activities'], ['overdue'], ['archived']];
    const searches = [null, { field: 'contact', text: 'zineb' }, { field: 'name', text: 'o' }, { field: 'customer', text: 'client' }];
    for (const f of filters) {
      for (const s of searches) {
        const page = await data<Page<Card>>('opportunities.list', admin, { filters: f, search: s });
        const agg = await data<Agg>('opportunities.aggregate', admin, { filters: f, search: s });
        expect([f, s, agg.total]).toEqual([f, s, { count: page.totals.count, expectedRevenueCentimes: page.totals.htCentimes }]);
        expect(agg.byStage.reduce((n, x) => n + x.count, 0)).toBe(page.total);
        expect(agg.byStage.map((x) => x.stageId)).toEqual(stages.map((x) => x.id));
      }
    }
    const visible = await data<Page<Card>>('opportunities.list', admin, { limit: 80 });
    expect(visible.rows.map((r) => r.name)).not.toContain('Lost one');
    expect((await data<Page<Card>>('opportunities.list', admin, { filters: ['lost'] })).rows.map((r) => r.name)).toEqual(['Lost one']);
  });

  it('drag: positions from the server; into Gagné wins; a lost card -> 409 invalid_transition', async () => {
    const owner = tok(B, 'owner');
    const st = await data<Stage[]>('crm_stages.list', owner);
    const mk = async (name: string) => (await data<{ id: string }>('opportunities.create', owner, { clientEventId: randomUUID(), name })).id;
    const a = await mk('a');
    const b = await mk('b');
    const c = await mk('c');
    await data('opportunities.set_stage', owner, { opportunityId: c, stageId: st[0]!.id, afterId: a });
    const col = await data<Page<Card>>('opportunities.list', owner, { groupBy: 'stage', groupKey: { value: st[0]!.id } });
    expect(col.rows.map((r) => [r.name, r.position])).toEqual([
      ['a', 1],
      ['c', 2],
      ['b', 3],
    ]);
    await data('opportunities.set_stage', owner, { opportunityId: a, stageId: st[3]!.id });
    expect(await data('opportunities.get', owner, { opportunityId: a })).toMatchObject({ state: 'won', stageId: st[3]!.id, probabilityBp: 10000 });
    await data('opportunities.reopen', owner, { opportunityId: a });
    expect(await data('opportunities.get', owner, { opportunityId: a })).toMatchObject({ state: 'open', stageId: st[2]!.id });
    const reason = (await data<{ id: string }[]>('crm_lost_reasons.list', owner))[0]!.id;
    await data('opportunities.mark_lost', owner, { opportunityId: b, lostReasonId: reason });
    expect(await op('opportunities.set_stage', owner, { opportunityId: b, stageId: st[1]!.id })).toEqual({ status: 409, body: { code: 'invalid_transition' } });
    expect(await op('opportunities.mark_won', owner, { opportunityId: b })).toEqual({ status: 409, body: { code: 'already_decided' } });
    expect(await data('opportunities.get', owner, { opportunityId: b })).toMatchObject({ state: 'lost', lostReasonId: reason, probabilityBp: 0 });
    const used = (await data<{ id: string; useCount: number }[]>('crm_lost_reasons.list', owner)).find((r) => r.id === reason)!;
    expect(used.useCount).toBe(1);
  });
});

describe('Nouveau devis', () => {
  it('409 customer_required, then a linked draft quote that get lists; replay gives the same quote', async () => {
    const ventes = tok(A, 'ventes');
    const id = await create('ventes', 'Needs a quote');
    expect(await op('opportunities.create_quote', ventes, { clientEventId: randomUUID(), opportunityId: id })).toEqual({ status: 409, body: { code: 'customer_required' } });
    await data('opportunities.update', ventes, { opportunityId: id, fields: { customerId: partners.customer } });
    const ev = randomUUID();
    const q = (await data<{ id: string }>('opportunities.create_quote', ventes, { clientEventId: ev, opportunityId: id })).id;
    expect((await data<{ id: string }>('opportunities.create_quote', ventes, { clientEventId: ev, opportunityId: id })).id).toBe(q);
    const g = await data<{ customerName: string; quotes: { id: string; status: string; displayNumber: string | null; ordered: boolean }[] }>('opportunities.get', ventes, {
      opportunityId: id,
    });
    expect(g.customerName).toBe('Client 1');
    expect(g.quotes).toEqual([expect.objectContaining({ id: q, status: 'draft', displayNumber: null, ordered: false, ttcCentimes: 0 })]);
    expect(await data('quotes.get', ventes, { quoteId: q })).toMatchObject({ id: q, customerId: partners.customer, lines: [] });
    await data('quotes.update', ventes, { quoteId: q, lines: [{ description: 'Pose sur mesure', qty: 1, unitPriceCentimes: 15000, vatRateBp: 2000 }] });
    expect(await data('quotes.get', ventes, { quoteId: q })).toMatchObject({ lines: [{ priceSource: 'manual', unitPriceCentimes: 15000 }] });
    // office (legacy) holds sales.manage but no crm code: refused by the guard.
    expect(await op('opportunities.create_quote', tok(A, 'office'), { clientEventId: randomUUID(), opportunityId: id })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  });
});
