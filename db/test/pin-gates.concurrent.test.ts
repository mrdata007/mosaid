// 1320 (PIN reduction): two concurrent calls of the same person cannot both pass under the daily PIN-free ceiling.
// PGlite has one connection, so this runs only against a real Postgres 16 (CI's postgres16 job, or Docker:
//   TEST_DATABASE_URL=postgres://postgres:dev@localhost:54329/postgres npx vitest run test/pin-gates.concurrent.test.ts).
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('app.pin_gate_amount under two parallel callers of the same person (real Postgres)', () => {
  let t: TestDb;
  let A: SeededCompany;
  let hash = '';
  const conns: Db[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Atelier PIN concurrence');
    hash = createHash('sha256').update(randomUUID()).digest('hex');
    await t.asAdmin((q) => q(
      `INSERT INTO auth.sessions (token_hash, company_id, user_id, device_id, expires_at) VALUES ($1, $2, $3, $4, now() + interval '1 hour')`,
      [hash, A.companyId, A.userIds.finance, A.deviceId]));
    for (let i = 0; i < 2; i++) conns.push(await openPg(t.url as string));
  });

  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  it('1 500 DH + 1 500 DH of expenses at once, no PIN: exactly one passes, the other gets pin_required; the total is 1 500 DH', async () => {
    for (const c of conns) {
      await c.exec('BEGIN');
      await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', $3, true),
                            set_config('app.pin_session_hash', $4, true)`, [A.userIds.finance, A.companyId, A.deviceId, hash]);
    }
    // The first takes the day's row lock and holds it; the second waits for its commit, then sees the new total.
    const first = await conns[0]!.query("SELECT app.pin_gate_amount('expense', 150000)").then(() => 'ok', (e: Error) => e.message);
    const second = conns[1]!.query("SELECT app.pin_gate_amount('expense', 150000)").then(() => 'ok', (e: Error) => e.message);
    await new Promise((r) => setTimeout(r, 300));
    await conns[0]!.exec('COMMIT');
    const outcome = await second;
    await conns[1]!.exec(outcome === 'ok' ? 'COMMIT' : 'ROLLBACK');
    expect([first, outcome]).toEqual(['ok', 'pin_required']);
    const r = await t.asAdmin((q) => q<{ n: string }>(
      "SELECT total_centimes::text AS n FROM public.pin_free_totals WHERE company_id = $1 AND user_id = $2 AND family = 'expense'",
      [A.companyId, A.userIds.finance]));
    expect(r).toEqual([{ n: '150000' }]);
  });
});
