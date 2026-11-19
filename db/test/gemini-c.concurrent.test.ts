// Gemini review group C, PG 16 ONLY (two real connections):
//   H12  two 'start' taps of the same worker on the same step at the same moment: the second waits for
//        the first (advisory lock), then sees it -> already_started (was: two starts, one open forever).
//   M11b two "default" price lists saved at the same moment: the second waits, then both commit, one
//        default left (was: unique_violation on price_lists_one_default -> 500).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('group C races (real Postgres)', () => {
  let t: TestDb;
  let c: InvoicingCo;
  const conns: Db[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    c = await seedInvoicing(t, 'Gemini C course');
    for (let i = 0; i < 2; i++) conns.push(await openPg(t.url as string));
  }, 400_000);
  afterAll(async () => {
    await Promise.all(conns.map((x) => x.close()));
    await t?.db.close();
  });

  async function begin(x: Db, user: string, device = ''): Promise<void> {
    await x.exec('BEGIN');
    await x.exec('SET LOCAL ROLE app_user');
    await x.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', $3, true)`, [
      user,
      c.co.companyId,
      device,
    ]);
  }

  async function waitForLock(fragment: string): Promise<number> {
    let waiting = 0;
    for (let i = 0; i < 100 && waiting === 0; i++) {
      const r = await t.asAdmin((q) =>
        q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type IN ('Lock', 'Advisory') AND query LIKE $1`, [`%${fragment}%`]),
      );
      waiting = r[0]!.n;
      if (waiting === 0) await new Promise((r2) => setTimeout(r2, 50));
    }
    return waiting;
  }

  it('H12: two concurrent starts -> the second is already_started', async () => {
    const run = (await t.asUser(c.as('office'), (q) => q<{ v: string }>('SELECT app.create_production_run($1, 1)::text AS v', [c.prod.product])))[0]!.v;
    const [a, b] = conns as [Db, Db];
    for (const x of [a, b]) await begin(x, c.co.userIds.worker, c.co.deviceId);
    const rec = (x: Db, minutesAgo: number) =>
      x.query<{ v: string }>('SELECT app.record_step_event($1, $2, $3, $4, \'start\', $5::timestamptz)::text AS v', [
        crypto.randomUUID(),
        run,
        c.prod.s1,
        c.prod.e1,
        new Date(Date.now() - minutesAgo * 60_000).toISOString(),
      ]);
    const first = (await rec(a, 10))[0]!.v;
    const second = rec(b, 5);
    expect(await waitForLock('app.record_step_event')).toBeGreaterThan(0);
    await a.exec('COMMIT');
    const id = (await second)[0]!.v;
    await b.exec('COMMIT');
    const rows = await t.asAdmin((q) =>
      q<{ id: string; reason: string | null }>('SELECT id::text, check_reason AS reason FROM step_events WHERE run_id = $1 ORDER BY device_at', [run]),
    );
    expect(rows).toEqual([
      { id: first, reason: null },
      { id, reason: 'already_started' },
    ]);
  });

  it('M11b: two default price lists at once -> both saved, one default', async () => {
    const [a, b] = conns as [Db, Db];
    for (const x of [a, b]) await begin(x, c.co.userIds.owner);
    const save = (x: Db, name: string) => x.query<{ v: string }>('SELECT app.save_price_list($1::jsonb)::text AS v', [JSON.stringify({ name, is_default: true })]);
    await save(a, 'Gros');
    const second = save(b, 'Détail').then(
      () => 'saved',
      (e: Error) => e.message,
    );
    expect(await waitForLock('app.save_price_list')).toBeGreaterThan(0);
    await a.exec('COMMIT');
    expect(await second).toBe('saved');
    await b.exec('COMMIT');
    const d = await t.asAdmin((q) => q<{ name: string }>('SELECT name FROM price_lists WHERE company_id = $1 AND is_default', [c.co.companyId]));
    expect(d).toEqual([{ name: 'Détail' }]);
  });
});
