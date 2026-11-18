// 0055, PG 16 ONLY: two people change the status of the same cheque at the same moment (different
// client events). app.set_payment_status locks the payment row, so the second waits and then sees the
// first one's status:
//   - bounced + bounced, or cleared + cleared: exactly one wins, the other gets invalid_transition;
//   - cleared + bounced: never a lost update. Either bounced came first (cleared is then refused), or
//     cleared came first and bounced still applies (a cleared cheque may bounce, 0035). Either way
//     the cheque ends bounced, its history follows the order that won, and no "cleared" lands after
//     the bounce.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany, seedPartners, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('cheque status under 2 parallel callers (real Postgres)', () => {
  let t: TestDb;
  let A: SeededCompany;
  let customer = '';
  const conns: Db[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Atelier cheques');
    customer = (await seedPartners(t, A)).customer;
    for (let i = 0; i < 2; i++) conns.push(await openPg(t.url as string));
  });
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  const cheque = async (): Promise<string> =>
    (
      await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) =>
        q<{ v: string }>(
          `SELECT app.record_customer_payment_once($1, $2, 'cheque', 1000, current_date, '{"number": "C-1"}'::jsonb, NULL, '[]'::jsonb)::text AS v`,
          [randomUUID(), customer],
        ),
      )
    )[0]!.v;

  /** Both connections call set_payment_status_once at once; returns 'ok' or the error code per caller. */
  async function race(payment: string, statuses: [string, string]): Promise<string[]> {
    await Promise.all(
      conns.map(async (c) => {
        await c.exec('BEGIN');
        await c.exec('SET LOCAL ROLE app_user');
        await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.owner, A.companyId]);
      }),
    );
    return Promise.all(
      conns.map(async (c, i) => {
        try {
          await c.query(`SELECT app.set_payment_status_once($1, $2, 'in', $3::app.payment_status, current_date)`, [randomUUID(), payment, statuses[i]]);
          await c.exec('COMMIT');
          return 'ok';
        } catch (e) {
          await c.exec('ROLLBACK');
          return String((e as Error).message);
        }
      }),
    );
  }
  const history = async (payment: string) =>
    (
      await t.asAdmin((q) =>
        q<{ s: string }>(`SELECT status::text AS s FROM payment_status_history WHERE payment_id = $1 ORDER BY seq`, [payment]),
      )
    ).map((r) => r.s);
  const status = async (payment: string) =>
    (await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM payments WHERE id = $1', [payment])))[0]!.s;

  it('bounced + bounced: exactly one wins', async () => {
    const p = await cheque();
    const r = await race(p, ['bounced', 'bounced']);
    expect(r.sort()).toEqual(['invalid_transition', 'ok']);
    expect(await status(p)).toBe('bounced');
    expect(await history(p)).toEqual(['recorded', 'bounced']);
  });

  it('cleared + cleared: exactly one wins', async () => {
    const p = await cheque();
    const r = await race(p, ['cleared', 'cleared']);
    expect(r.sort()).toEqual(['invalid_transition', 'ok']);
    expect(await status(p)).toBe('cleared');
    expect(await history(p)).toEqual(['recorded', 'cleared']);
  });

  it('cleared + bounced (10 rounds): serial outcome every time, ends bounced, nothing cleared after the bounce', async () => {
    for (let i = 0; i < 10; i++) {
      const p = await cheque();
      const order: [string, string] = i % 2 === 0 ? ['cleared', 'bounced'] : ['bounced', 'cleared'];
      const r = await race(p, order);
      const res = Object.fromEntries(order.map((s, k) => [s, r[k]]));
      expect(res.bounced).toBe('ok');
      expect(await status(p)).toBe('bounced');
      if (res.cleared === 'ok') expect(await history(p)).toEqual(['recorded', 'cleared', 'bounced']);
      else {
        expect(res.cleared).toBe('invalid_transition');
        expect(await history(p)).toEqual(['recorded', 'bounced']);
      }
    }
  });
});
