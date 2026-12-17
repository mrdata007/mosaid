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

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'TEST Directory A');
  B = await seedCompany(t, 'TEST Directory B');
  partners = await seedPartners(t, A);
  contexts.set('shop', { userId: A.userIds.worker, companyId: A.companyId, deviceId: A.deviceId, isShop: true });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

const target = { id: null, revision: null };
const blank = { tagIds: [], titleId: null, industryId: null, countryId: null, regionId: null, bankId: null };
const denied = { status: 403, body: { code: 'forbidden_role' } };
const absent = { status: 404, body: { code: 'not_found' } };
const makeTag = () => ({
  clientEventId: randomUUID(), target,
  entry: { name: 'Fidèle TEST', details: { kind: 'tag', color: 4 }, active: true },
});

describe('Contact directory and classifications through the API', () => {
  it('round trips both partner kinds, rejects stale edits and preserves company isolation', async () => {
    const owner = tok(A, 'owner');
    const outside = tok(B, 'owner');
    const tag = makeTag();
    const { id } = await data<{ id: string }>('contact_directory.save', owner, tag);
    expect(await data('contact_directory.save', owner, tag)).toEqual({ id });
    const entry = { ...tag.entry, id, revision: 1 };
    expect(await data('contact_directory.list', owner)).toContainEqual(entry);
    expect(await data('contact_directory.list', outside)).not.toContainEqual(entry);
    for (const kind of ['customer', 'supplier'] as const) {
      const partner = { kind, id: partners[kind] };
      const classification = { ...blank, tagIds: [id] };
      const input = { clientEventId: randomUUID(), partner, revision: null, classification };
      expect(await data('contact_classification.get', owner, partner)).toEqual({ revision: null, classification: blank });
      await data('contact_classification.save', owner, input);
      await data('contact_classification.save', owner, input);
      const stale = await op('contact_classification.save', owner, {
        ...input, clientEventId: randomUUID(), classification: blank,
      });
      expect(stale).toEqual({ status: 409, body: { code: 'stale' } });
      expect(await data('contact_classification.get', owner, partner)).toEqual({ revision: 1, classification });
      expect(await op('contact_classification.get', outside, partner)).toEqual(absent);
    }
  });

  it('requires purchases.view for supplier records even for an editor who can see customers', async () => {
    const sales = tok(A, 'ventes');
    const supplier = { kind: 'supplier', id: partners.supplier };
    const customer = { kind: 'customer', id: partners.customer };
    expect((await op('contact_directory.list', sales)).status).toBe(200);
    expect((await op('contact_classification.get', sales, customer)).status).toBe(200);
    for (const partner of [supplier, { ...supplier, id: randomUUID() }]) {
      expect(await op('contact_classification.get', sales, partner)).toEqual(denied);
      expect(await op('contact_classification.save', sales, {
        clientEventId: randomUUID(), partner, revision: null, classification: blank,
      })).toEqual(denied);
    }
  });

  it('denies unauthorised readers and writes and prevents account data entering the directory', async () => {
    const partner = { id: partners.customer, kind: 'customer' };
    const edit = { clientEventId: randomUUID(), partner, revision: null, classification: blank };
    for (const token of ['shop', tok(A, 'worker'), tok(A, 'rep')]) {
      expect(await op('contact_directory.list', token)).toEqual(denied);
      expect(await op('contact_directory.save', token, makeTag())).toEqual(denied);
      expect(await op('contact_classification.get', token, partner)).toEqual(denied);
      expect(await op('contact_classification.save', token, edit)).toEqual(denied);
    }
    const entry = {
      name: 'TEST Directory bank', active: true,
      details: { kind: 'bank', bic: null, countryId: randomUUID(), rib: 'TEST' },
    };
    const invalid = await op('contact_directory.save', tok(A, 'owner'), { clientEventId: randomUUID(), target, entry });
    expect(invalid.status).toBe(400);
  });
});

describe('CRM teams through the API', () => {
  it('maintains the owner roster without disclosing opportunities to teammates', async () => {
    const owner = tok(A, 'owner');
    const sales = tok(A, 'ventes');
    const rep = tok(A, 'rep');
    const { id: opportunityId } = await data<{ id: string }>('opportunities.create', sales, {
      clientEventId: randomUUID(), name: 'TEST assigned to sales',
    });
    const team = {
      name: 'TEST sales', leaderId: A.userIds.ventes, memberIds: [A.userIds.ventes, A.userIds.rep], active: true,
    };
    const input = { clientEventId: randomUUID(), target, team };
    const { id } = await data<{ id: string }>('crm_teams.save', owner, input);
    expect(await data('crm_teams.save', owner, input)).toEqual({ id });
    const listed = await data<{ teams: { id: string }[] }>('crm_teams.list', owner);
    expect(listed.teams.filter((row) => row.id === id)).toEqual([{
      ...team, memberIds: expect.arrayContaining(team.memberIds), id, openCount: 1, revision: 1,
    }]);
    expect(await data('opportunities.get', rep, { opportunityId })).toBeNull();
    expect(await data('opportunities.get', sales, { opportunityId })).toMatchObject({ salespersonUserId: A.userIds.ventes });
    for (const token of [sales, rep, 'shop']) {
      expect(await op('crm_teams.list', token)).toEqual(denied);
      expect(await op('crm_teams.save', token, input)).toEqual(denied);
    }
    const outside = await data<{ teams: { id: string }[] }>('crm_teams.list', tok(B, 'owner'));
    expect(outside.teams.some((row) => row.id === id)).toBe(false);
    const invalid = await op('crm_teams.save', owner, {
      clientEventId: randomUUID(), target, team: { ...team, memberIds: [A.userIds.rep] },
    });
    expect(invalid.status).toBe(400);
  });
});
