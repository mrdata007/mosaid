// Read-only company (trial over, 0060): drive_folders.set_access reaches its row lock
// (SELECT … FOR UPDATE) inside the READ ONLY transaction; PostgreSQL answers SQLSTATE 25006 and the
// API must give 403 account_read_only, never 500. 20 calls, each on a fresh folder, both through the
// executor's own path (raw SQLSTATE) and through HTTP.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import { mapDbError } from '../src/errors.js';
import { applyPlanGate, inTransaction, setUserContext, type Session, type SessionResolver } from '../src/executor.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const folder = async () =>
  (await t.asUser(A.as('owner'), (q) => q<{ id: string }>(`SELECT app.drive_save_folder_once(gen_random_uuid(), NULL, NULL, $1, '', 0)::text AS id`, [`P ${randomUUID()}`])))[0]!.id;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Atelier RO');
  contexts.set('owner', { userId: A.co.userIds.owner, companyId: A.co.companyId, deviceId: A.co.deviceId, isShop: false });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) - 5 WHERE id = $1`, [A.co.companyId]));
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('read-only company: drive_folders.set_access', () => {
  it('20 times: the database refuses with 25006 and the API answers 403 account_read_only; no rule written', async () => {
    const e = REGISTRY.get('drive_folders.set_access')!;
    const rules = [{ roleId: A.co.roleIds.ventes, level: 'read' }];
    const raw = new Set<string>();
    const api = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const f = await folder();
      try {
        await inTransaction(pool, async (conn) => {
          await setUserContext(conn, { ...contexts.get('owner')!, pinVerifiedAt: new Date() });
          await applyPlanGate(conn, e.op.name);
          return conn.query(e.sql, e.params({ folderId: f, rules } as never));
        });
        raw.add('ok');
      } catch (err) {
        raw.add(`${(err as { code?: string }).code}:${JSON.stringify(mapDbError(err))}`);
      }
      const res = await app.inject({ method: 'POST', url: '/v1/op/drive_folders.set_access', headers: bearer('owner'), payload: { folderId: f, rules } });
      api.add(`${res.statusCode}:${res.body}`);
    }
    expect([...raw]).toEqual(['25006:{"status":403,"code":"account_read_only"}']);
    expect([...api]).toEqual(['403:{"code":"account_read_only"}']);
    const n = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM drive_folder_access WHERE company_id = $1 AND role_id = $2', [A.co.companyId, A.co.roleIds.ventes]));
    expect(n[0]!.n).toBe(0);
  });
});
