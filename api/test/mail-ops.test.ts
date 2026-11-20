// Automatic e-mails through the API (plan Tasks 5 and 6): the customer's mail fields, the company's
// switches, the member's own digests, the outbox log.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let customer = '';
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
async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  customer = (await seedPartners(t, A)).customer;
  app = buildServer({ db: poolFor(t), config: testConfig(), sessions });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await t.db.close();
});

describe('customers.set_mail / customers.get_mail', () => {
  it('a seller sets and reads the e-mail, language and opt-out', async () => {
    const set = await call('customers.set_mail', tok(A, 'ventes'), { customerId: customer, email: 'client@exemple.ma', language: 'ar', optedOut: false });
    expect(set.status).toBe(200);
    const got = await call('customers.get_mail', tok(A, 'ventes'), { customerId: customer });
    expect(got.body.data).toEqual({ email: 'client@exemple.ma', language: 'ar', optedOut: false });
  });
  it('a bad address: invalid_input; no right: forbidden; another company: not_found', async () => {
    expect((await call('customers.set_mail', tok(A, 'owner'), { customerId: customer, email: 'nope', language: 'fr', optedOut: false })).body.code).toBe('invalid_input');
    expect((await call('customers.set_mail', tok(A, 'worker'), { customerId: customer, email: null, language: 'fr', optedOut: false })).body.code).toBe('forbidden_role');
    expect((await call('customers.get_mail', tok(B, 'owner'), { customerId: customer })).body.code).toBe('not_found');
  });
});
