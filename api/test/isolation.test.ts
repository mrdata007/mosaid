// Task 2: context never leaks between requests. PG 16 ONLY (needs a real pool and real
// concurrency): skipped on PGlite, which has one connection. Run with TEST_DATABASE_URL.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { defineOp, z } from '@erp/contract';
import { pgPool, type DbPool } from '../src/db.js';
import { registerOp, REGISTRY, type Registry } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, onPg, testConfig } from './helpers.js';

const probe = defineOp({ name: 'test.companies', input: z.strictObject({}), output: z.unknown() });

describe.skipIf(!onPg)('isolation (PG 16)', () => {
  let t: TestDb;
  let A: SeededCompany;
  let B: SeededCompany;

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Atelier A');
    B = await seedCompany(t, 'Atelier B');
  });
  afterAll(async () => {
    await t.db.close();
  });

  describe.each([1, 4])('pool size %i', (size) => {
    it('200 interleaved requests: each answer holds only its own company', async () => {
      const pool: DbPool = pgPool(t.url as string, size);
      const registry: Registry = new Map(REGISTRY);
      // Every company row the session can see (RLS decides), plus the context the statement saw.
      registry.set(
        probe.name,
        registerOp(probe, {
          sql: `SELECT c.id::text AS id, current_setting('app.company_id', true) AS ctx FROM public.companies c`,
          params: () => [],
          guard: 'member',
          map: (r) => r,
        }),
      );
      const app = buildServer({
        db: pool,
        config: testConfig(),
        registry,
        sessions: fakeSessions({
          a: { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId },
          b: { userId: B.userIds.owner, companyId: B.companyId, deviceId: B.deviceId },
        }),
      });
      await app.ready();
      try {
        const reqs = Array.from({ length: 200 }, (_, i) => (i % 2 === 0 ? 'a' : 'b'));
        const answers = await Promise.all(
          reqs.map(async (who) => {
            const res = await app.inject({ method: 'POST', url: '/v1/op/test.companies', headers: bearer(who), payload: {} });
            return { who, status: res.statusCode, rows: (res.json() as { data: { id: string; ctx: string }[] }).data };
          }),
        );
        for (const a of answers) {
          const mine = a.who === 'a' ? A.companyId : B.companyId;
          expect(a.status).toBe(200);
          expect(a.rows).toEqual([{ id: mine, ctx: mine }]);
        }
      } finally {
        await app.close();
        await pool.end();
      }
    });
  });
});
