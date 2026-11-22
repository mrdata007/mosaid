// Ledger Task 1: the ledger's error codes reach the client as their own status, not as 500 internal.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { defineOp, z } from '@erp/contract';
import type { DbPool } from '../src/db.js';
import { registerOp, REGISTRY, type Registry } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const CODES: [string, number][] = [
  ['period_locked', 409],
  ['year_closed', 409],
  ['ledger_mismatch', 409],
  ['ledger_not_live', 409],
  ['unbalanced_entry', 400],
  ['account_not_postable', 400],
  ['account_in_use', 409],
  ['rule_missing', 400],
  ['basis_conflict', 400],
  ['control_account', 400],
];

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  pool = poolFor(t, 1);
  const registry: Registry = new Map(REGISTRY);
  for (const [code] of CODES) {
    const def = defineOp({ name: `test.raise_${code}`, input: z.strictObject({}), output: z.unknown() });
    registry.set(def.name, registerOp(def, { sql: `DO $$ BEGIN RAISE EXCEPTION '${code}'; END $$`, params: () => [], guard: 'member', map: (r) => r }));
  }
  app = buildServer({
    db: pool,
    config: testConfig(),
    registry,
    sessions: fakeSessions({ 'tok-owner-a': { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId } }),
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('ledger error codes', () => {
  for (const [code, status] of CODES) {
    it(`a function raising ${code} -> HTTP ${status} with that code, not 500`, async () => {
      const res = await app.inject({ method: 'POST', url: `/v1/op/test.raise_${code}`, headers: bearer('tok-owner-a'), payload: {} });
      expect(res.statusCode).toBe(status);
      expect(res.json()).toMatchObject({ code });
    });
  }
});
