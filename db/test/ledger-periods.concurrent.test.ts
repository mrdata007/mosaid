// Ledger Task 10 (0238), PG 16 ONLY (skipped on PGlite, which has one connection):
//   1. a posting and a lock of the same month: the posting read the month as open, waits for the lock, and fails period_locked
//      (the guard trigger of 0238); never an unnumbered entry in a locked month;
//   3. a lock of month N+1 and an unlock of month N: serialised, the lock then fails invalid_transition.
//   2. a stock movement that commits while the lock has already computed its target: the month stays at zero difference (the
//      check keeps only what the lock's snapshot saw) and the next month's entry carries the movement.
// Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, ledgerOn, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('month lock against concurrent writers (real Postgres)', () => {
  let t: TestDb;
  let C: InvoicingCo;
  const conns: Db[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    C = await seedInvoicing(t, 'Verrou mois');
    await ledgerOn(t, C.co.companyId, '2025-03-01');
    for (let i = 0; i < 3; i++) conns.push(await openPg(t.url as string));
  }, 300_000);
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  const asOwner = async (c: Db): Promise<void> => {
    await c.exec('BEGIN');
    await c.exec('SET LOCAL ROLE app_user');
    await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [C.co.userIds.owner, C.co.companyId]);
  };
  const lockSql = `SELECT app.lock_period_once($1, $2, $3)::text AS v`;
  const rows = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => t.asAdmin((q) => q<T>(sql, params));
  const od = async (): Promise<string> =>
    (await rows<{ id: string }>(`SELECT id::text FROM ledger_journals WHERE company_id = $1 AND code = 'OD'`, [C.co.companyId]))[0]!.id;
  const acc = async (code: string): Promise<string> =>
    (await rows<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = $2`, [C.co.companyId, code]))[0]!.id;

  it('a posting that waits for the lock is refused period_locked, and no unnumbered entry sits in a locked month', async () => {
    const [locker, poster] = [conns[0]!, conns[1]!];
    const lines = JSON.stringify([{ account_id: await acc('3488'), debit: 500 }, { account_id: await acc('4488'), credit: 500 }]);
    await asOwner(locker);
    await locker.query(lockSql, [randomUUID(), 2025, 3]); // holds the month FOR UPDATE, flipped to locked, not committed
    await poster.exec('BEGIN');
    const waiting = poster
      .query(`SELECT app._ledger_post($1, 'OD', '2025-03-10', '2025-03-10', 'auto', 'test', $2, 'late', 'tardive', $3::jsonb, 'refuse')`, [C.co.companyId, randomUUID(), lines])
      .then(
        () => 'posted',
        (e: Error) => String(e.message),
      );
    await new Promise((r) => setTimeout(r, 500)); // the poster is now blocked on the month row
    await locker.exec('COMMIT');
    const outcome = await waiting;
    await poster.exec('ROLLBACK');
    expect(outcome).toContain('period_locked');
    const bad = await rows<{ n: string }>(
      `SELECT count(*)::text AS n FROM ledger_entries e JOIN fiscal_periods p ON p.company_id = e.company_id AND e.entry_date BETWEEN p.start_date AND p.end_date
        WHERE e.company_id = $1 AND p.status = 'locked' AND e.number IS NULL`,
      [C.co.companyId],
    );
    expect(bad[0]!.n).toBe('0');
  });

  it('a stock movement committing after the lock computed its target never makes the month differ; April carries it', async () => {
    const [mover, locker] = [conns[1]!, conns[2]!];
    const item = await rows<{ id: string }>(`SELECT id::text FROM items WHERE company_id = $1 LIMIT 1`, [C.co.companyId]);
    // the movement is inserted, not committed
    await mover.exec('BEGIN');
    await mover.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [C.co.userIds.owner, C.co.companyId]);
    await mover.query(
      `SELECT app._post_stock_movement($1, $2, NULL, 'receipt'::app.movement_type, 3::numeric, 30000::bigint, 'test', NULL, NULL, '2025-04-10T10:00:00Z'::timestamptz, 0::bigint)`,
      [item[0]!.id, C.cat.warehouse],
    );
    // April is locked meanwhile (March already is): the lock does not see the movement
    await asOwner(locker);
    await locker.query(lockSql, [randomUUID(), 2025, 4]);
    await locker.exec('COMMIT');
    await mover.exec('COMMIT');
    const diffs = await t.asUser(C.as('owner'), (q) =>
      q<{ code: string; diff: string }>(`SELECT code, diff_centimes::text AS diff FROM app.ledger_checks('2025-04-30') WHERE blocking AND diff_centimes <> 0`),
    );
    expect(diffs).toEqual([]);
    // May's entry carries the movement dated in April
    await t.asUser(C.as('owner'), (q) => q(lockSql, [randomUUID(), 2025, 5]));
    const may = await rows<{ total: string }>(
      `SELECT total_centimes::text AS total FROM ledger_entries WHERE company_id = $1 AND source_type = 'stock_month' AND entry_date = '2025-05-31'`,
      [C.co.companyId],
    );
    expect(may.map((r) => r.total)).toEqual(['30000']);
    expect(await od()).toEqual(expect.any(String));
  });

  it('M1: the lock of month N+1 and the unlock of month N never run side by side', async () => {
    const [unlocker, locker] = [conns[0]!, conns[1]!];
    await asOwner(unlocker);
    await unlocker.query(`SELECT app.unlock_period_once($1, 2025, 5, 'test')::text AS v`, [randomUUID()]); // May open again, not committed
    await locker.exec('BEGIN');
    await locker.exec('SET LOCAL ROLE app_user');
    await locker.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [C.co.userIds.owner, C.co.companyId]);
    const waiting = locker.query(lockSql, [randomUUID(), 2025, 6]).then(
      () => 'locked',
      (e: Error) => String(e.message),
    );
    await new Promise((r) => setTimeout(r, 500)); // June waits on the company's period lock
    await unlocker.exec('COMMIT');
    expect(await waiting).toContain('invalid_transition'); // May is open now: June is no longer the oldest open month
    await locker.exec('ROLLBACK');
    const june = await rows<{ status: string }>(`SELECT status FROM fiscal_periods WHERE company_id = $1 AND start_date = '2025-06-01'`, [C.co.companyId]);
    expect(june.map((r) => r.status)).toEqual(['open']);
  });
});
