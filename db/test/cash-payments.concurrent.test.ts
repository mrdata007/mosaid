// Real concurrency checks for the cash ledger (0032) and payment allocation (0033), on two
// connections. PGlite has one connection, so this runs only against a real Postgres
// (TEST_DATABASE_URL, see db/README.md Docker section). Plan 3 Task 14 Step 4 race tests for cash and
// allocation.
//
// What must hold:
//   - two cash moves out of one register can never take it below 0 (the register row lock queues
//     them; the second sees the first's row and gets insufficient_cash);
//   - two allocations on one invoice can never exceed its open amount (the invoice row lock queues
//     them; the second gets over_allocated).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { approveInvoiceText, chairLine, seedInvoicing } from './fixtures/invoicing.js';

const url = process.env.TEST_DATABASE_URL;
const ROUNDS = 10;

describe.skipIf(!url)('cash and allocation races on two connections (real Postgres)', () => {
  let t: TestDb;
  let c1: Db;
  let c2: Db;
  let pid2: number;

  beforeAll(async () => {
    t = await createTestDb();
    c1 = await openPg(t.url as string);
    c2 = await openPg(t.url as string);
    pid2 = Number((await c2.query<{ p: number }>('SELECT pg_backend_pid() AS p'))[0]?.p);
  });

  afterAll(async () => {
    await c1?.close();
    await c2?.close();
    await t?.db.close();
  });

  async function begin(c: Db, C: SeededCompany, role: Role): Promise<void> {
    await c.exec('BEGIN');
    await c.exec('SET LOCAL ROLE app_user');
    await c.query(`SELECT set_config('app.user_id', $1, true)`, [C.userIds[role]]);
    await c.query(`SELECT set_config('app.company_id', $1, true)`, [C.companyId]);
    await c.query(`SELECT set_config('app.device_id', '', true)`);
  }

  async function waitUntilBlocked(pid: number): Promise<void> {
    for (let i = 0; i < 200; i++) {
      const rows = await t.db.query<{ w: string | null }>('SELECT wait_event_type AS w FROM pg_stat_activity WHERE pid = $1', [pid]);
      if (rows[0]?.w === 'Lock') return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`backend ${pid} never waited on a lock`);
  }

  /** Ends the transaction as soon as the call settles: commit on success, roll back on error. */
  const settle = (c: Db, call: Promise<unknown>): Promise<string> =>
    call.then(
      async () => {
        await c.exec('COMMIT');
        return 'ok';
      },
      async (e: unknown) => {
        await c.exec('ROLLBACK');
        return e instanceof Error ? e.message : String(e);
      },
    );

  const balance = async (register: string): Promise<number> =>
    Number(
      (await t.db.query<{ b: string }>('SELECT coalesce(sum(amount_centimes), 0)::text AS b FROM cash_movements WHERE register_id = $1', [register]))[0]
        ?.b,
    );

  /** A company with a register holding 100000 and one supplier. */
  async function cashCompany(name: string): Promise<{ C: SeededCompany; register: string; supplier: string }> {
    const C = await seedCompany(t, name);
    const owner = { userId: C.userIds.owner, companyId: C.companyId };
    const register = (await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_cash_register('Caisse')::text AS id`)))[0]!.id;
    await t.asUser(owner, (q) => q(`SELECT app.post_cash_movement($1, 'opening', 100000, '2025-01-01')`, [register]));
    const supplier = (
      await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_supplier('Fournisseur', 'test/f.jpg')::text AS id`))
    )[0]!.id;
    return { C, register, supplier };
  }

  const cashOut = (c: Db, supplier: string, register: string): Promise<unknown> =>
    c.query(`SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'cash', 60000, '2025-02-01', '{}'::jsonb, $2, '[]'::jsonb)`, [supplier, register]);
  const toBank = (c: Db, register: string): Promise<unknown> =>
    c.query(`SELECT app.post_cash_movement($1, 'to_bank', 60000, '2025-02-01')`, [register]);

  it('runs on a real server (version printed)', async () => {
    const v = await t.db.query<{ v: string }>(`SELECT current_setting('server_version') AS v`);
    console.log(`real Postgres server_version = ${v[0]?.v}`);
    expect(v[0]?.v).toBeTruthy();
  });

  it('to_bank 60000 twice on a register of 100000: the second waits on the register, then insufficient_cash; balance 40000', async () => {
    const { C, register } = await cashCompany('Course caisse banque');
    await begin(c1, C, 'admin');
    await begin(c2, C, 'admin');
    await toBank(c1, register);
    const second = settle(c2, toBank(c2, register));
    await waitUntilBlocked(pid2);
    await c1.exec('COMMIT');
    expect(await second).toBe('insufficient_cash');
    expect(await balance(register)).toBe(40000);
  });

  it('two cash supplier payments of 60000 out of 100000: the second waits, then insufficient_cash; one payment, balance 40000', async () => {
    const { C, register, supplier } = await cashCompany('Course caisse paiements');
    await begin(c1, C, 'admin');
    await begin(c2, C, 'admin');
    await cashOut(c1, supplier, register);
    const second = settle(c2, cashOut(c2, supplier, register));
    await waitUntilBlocked(pid2);
    await c1.exec('COMMIT');
    expect(await second).toBe('insufficient_cash');
    expect(await balance(register)).toBe(40000);
    const n = await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM payments WHERE company_id = $1', [C.companyId]);
    expect(n[0]!.n).toBe(1);
  });

  it(`${ROUNDS} free races (payment vs to_bank): exactly one wins, the balance is always 40000`, async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const { C, register, supplier } = await cashCompany(`Course libre caisse ${i}`);
      await begin(c1, C, 'admin');
      await begin(c2, C, 'admin');
      const results = await Promise.all([settle(c1, cashOut(c1, supplier, register)), settle(c2, toBank(c2, register))]);
      expect([...results].sort()).toEqual(['insufficient_cash', 'ok']);
      expect(await balance(register)).toBe(40000);
    }
  });

  it('two allocations of 20000 on one invoice of 30000 from two payments: the second waits, then over_allocated', async () => {
    const c = await seedInvoicing(t, 'Course allocation');
    await t.asUser(c.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 10, 380000, 'test', NULL)`, [c.chair, c.cat.warehouse]),
    );
    const inv = (
      await t.asUser(c.as('office'), (q) =>
        q<{ id: string }>(`SELECT app.create_invoice($1, $2::jsonb, '2025-03-01')::text AS id`, [c.p.customer, JSON.stringify([chairLine(c, 3, 10000)])]),
      )
    )[0]!.id;
    await approveInvoiceText(t, c, inv);
    await t.asUser(c.as('office'), (q) => q('SELECT app.post_invoice($1, $2)', [inv, c.cat.warehouse]));
    const pay = async (): Promise<string> =>
      (
        await t.asUser(c.as('office'), (q) =>
          q<{ id: string }>(`SELECT app.record_customer_payment($1, 'transfer', 20000, '2025-03-10')::text AS id`, [c.p.customer]),
        )
      )[0]!.id;
    const allocate = (conn: Db, payment: string): Promise<unknown> =>
      conn.query('SELECT app.allocate_payment($1, $2, 20000)', [payment, inv]);

    // Forced order, then free races, each on fresh payments (the invoice keeps 10000 open after round 1).
    const p1 = await pay();
    const p2 = await pay();
    await begin(c1, c.co, 'office');
    await begin(c2, c.co, 'office');
    await allocate(c1, p1);
    const second = settle(c2, allocate(c2, p2));
    await waitUntilBlocked(pid2);
    await c1.exec('COMMIT');
    expect(await second).toBe('over_allocated');
    const live = async (): Promise<number> =>
      Number(
        (
          await t.db.query<{ s: string }>(
            'SELECT coalesce(sum(amount_centimes), 0)::text AS s FROM payment_allocations WHERE invoice_id = $1 AND released_at IS NULL',
            [inv],
          )
        )[0]?.s,
      );
    expect(await live()).toBe(20000);

    for (let i = 0; i < ROUNDS; i++) {
      // Free the invoice again: release everything, then race two allocations of 20000.
      const ids = await t.db.query<{ id: string }>('SELECT id::text FROM payment_allocations WHERE invoice_id = $1 AND released_at IS NULL', [inv]);
      for (const a of ids) await t.asUser(c.as('office'), (q) => q('SELECT app.release_allocation($1)', [a.id]));
      const a1 = await pay();
      const a2 = await pay();
      await begin(c1, c.co, 'office');
      await begin(c2, c.co, 'office');
      const results = await Promise.all([settle(c1, allocate(c1, a1)), settle(c2, allocate(c2, a2))]);
      expect([...results].sort()).toEqual(['ok', 'over_allocated']);
      expect(await live()).toBe(20000);
    }
  });
});
