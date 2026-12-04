// QA: a role without contracts.view on a company with NO contract rows.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb; let E: SeededCompany; let pool: DbPool; let app: ReturnType<typeof buildServer>;
const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const x = contexts.get(token);
  return x ? { ...x, pinVerifiedAt: new Date() } : null;
};
const tok = (role: Role) => { const k = `E.${role}`; contexts.set(k, { userId: E.userIds[role], companyId: E.companyId, deviceId: E.deviceId, isShop: false }); return k; };
async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { code?: string } };
}
beforeAll(async () => {
  t = await createTestDb(); E = await seedCompany(t, 'Empty Co');
  pool = poolFor(t, 2); app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) }); await app.ready();
});
afterAll(async () => { await app.close(); await pool.end(); await t.db.close(); });

describe('empty company, worker (no contracts.view)', () => {
  for (const [name, body] of [
    ['contracts.list', {}], ['decomptes.list', {}], ['contract_term_sets.list', {}], ['holdbacks.list', { contractId: null, state: 'all' }],
    ['public_payments.list', { contractId: null, state: 'all' }],
  ] as const) {
    it(name, async () => { const r = await op(name, tok('worker'), body); expect([name, r.status, r.body.code]).toEqual([name, 403, 'forbidden_role']); });
  }
});
