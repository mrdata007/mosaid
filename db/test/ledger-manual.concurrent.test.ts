// Ledger Task 11 (0309), PG 16 ONLY (skipped on PGlite): two reversals of the same entry at once, from two connections.
// One succeeds, the other answers already_reversed (never a unique-violation 500); one mirror entry exists. Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, ledgerOn, type TestDb } from '../src/testing.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('concurrent reversal (real Postgres)', () => {
  let t: TestDb;
  let A: SeededCompany;
  const conns: Db[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Reverse concurrent');
    await ledgerOn(t, A.companyId);
    for (let i = 0; i < 2; i++) conns.push(await openPg(t.url as string));
  }, 300_000);
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  it('two reversals at once -> one mirror, the other already_reversed', async () => {
    const ctx = { userId: A.userIds.owner, companyId: A.companyId };
    const orig = (
      await t.asUser(ctx, (q) =>
        q<{ id: string }>(`SELECT app.post_ledger_entry_once($1, 'OD', '2025-03-10'::date, 'Frais', '', $2::jsonb)::text AS id`, [
          randomUUID(),
          JSON.stringify([{ account: '6147', debit: 100 }, { account: '5141', credit: 100 }]),
        ]),
      )
    )[0]!.id;
    const begin = async (c: Db) => {
      await c.exec('BEGIN');
      await c.exec('SET LOCAL ROLE app_user');
      await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [ctx.userId, ctx.companyId]);
    };
    await Promise.all(conns.map(begin));
    const attempt = async (c: Db): Promise<string> => {
      try {
        await c.query(`SELECT app.reverse_ledger_entry_once($1, $2, '2025-03-11'::date, 'Double')`, [randomUUID(), orig]);
        await c.exec('COMMIT');
        return 'ok';
      } catch (e) {
        await c.exec('ROLLBACK');
        return (e as Error).message;
      }
    };
    const res = await Promise.all(conns.map(attempt));
    expect(res.filter((r) => r === 'ok')).toHaveLength(1);
    expect(res.filter((r) => /already_reversed/.test(r))).toHaveLength(1);
    const n = await t.asAdmin((q) => q<{ n: string }>(`SELECT count(*)::text AS n FROM ledger_entries WHERE reverses_id = $1`, [orig]));
    expect(n[0]!.n).toBe('1');
  });
});
