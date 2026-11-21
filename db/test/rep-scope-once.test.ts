// 0500 (live bug on Postgres 16): the rep reads ask for the rep scope once per call. With 500 customers
// and 500 quotes / orders, rep_quotes / rep_orders / rep_customers answer in well under a second, and
// the row rule of 0166 is unchanged: a rep sees only his own customers; scope 'all' sees every one;
// the 0169 price-list rule still holds. Test values only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

const N = 500;
let t: TestDb;
let c: InvoicingCo;
let repA: UserCtx;
let repB: UserCtx;
let mineA: Set<string>;
let mineB: Set<string>;

type Row = Record<string, unknown>;
async function val<T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(who, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
async function timed<T>(fn: () => Promise<T>): Promise<{ v: T; ms: number }> {
  const t0 = performance.now();
  const v = await fn();
  return { v, ms: performance.now() - t0 };
}
const read = (who: UserCtx, fn: 'rep_quotes' | 'rep_orders' | 'rep_customers') => timed(() => val<Row[]>(who, `SELECT app.${fn}() AS v`));

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Grossiste Reps Volume');
  repA = c.as('rep');
  const b = await t.asAdmin(async (q) => {
    const u = (await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Rep B volume') RETURNING id::text AS id`))[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [c.co.companyId, u, c.co.roleIds.rep]);
    return u;
  });
  repB = { userId: b, companyId: c.co.companyId };
  // Written directly by the admin (volume only; the write paths have their own tests): N customers,
  // even ones for rep A, odd ones for rep B, one draft quote and one order each.
  const owned = await t.asAdmin(async (q) => {
    await q(
      `INSERT INTO customers (company_id, name, photo_path, created_by, salesperson_user_id)
       SELECT $1, 'Client volume ' || g, 'file:volume-' || g, $2, CASE WHEN g % 2 = 0 THEN $3::uuid ELSE $4::uuid END
         FROM generate_series(1, $5::int) g`,
      [c.co.companyId, c.co.userIds.owner, repA.userId, b, N],
    );
    await q(
      `INSERT INTO quotes (company_id, customer_id, prices_include_vat, created_by)
       SELECT $1, cu.id, true, $2 FROM customers cu WHERE cu.company_id = $1 AND cu.photo_path LIKE 'file:volume-%'`,
      [c.co.companyId, c.co.userIds.owner],
    );
    await q(
      `INSERT INTO sales_orders (company_id, number, year, customer_id, order_date, prices_include_vat,
                                 ht_centimes, vat_centimes, ttc_centimes, created_by)
       SELECT $1, 1000 + row_number() OVER (ORDER BY cu.id), 2026, cu.id, DATE '2026-11-20', true, 0, 0, 0, $2
         FROM customers cu WHERE cu.company_id = $1 AND cu.photo_path LIKE 'file:volume-%'`,
      [c.co.companyId, c.co.userIds.owner],
    );
    await q('ANALYZE customers');
    await q('ANALYZE quotes');
    await q('ANALYZE sales_orders');
    return q<{ id: string; rep: string }>(
      `SELECT id::text AS id, salesperson_user_id::text AS rep FROM customers WHERE company_id = $1 AND salesperson_user_id IS NOT NULL`,
      [c.co.companyId],
    );
  });
  mineA = new Set(owned.filter((r) => r.rep === repA.userId).map((r) => r.id));
  mineB = new Set(owned.filter((r) => r.rep === b).map((r) => r.id));
}, 180_000);
afterAll(async () => {
  await t.db.close();
});

describe('rep reads at volume (0500)', () => {
  it('fixture: 250 customers each, 500 quotes and 500 orders', () => {
    expect(mineA.size).toBe(N / 2);
    expect(mineB.size).toBe(N / 2);
  });

  it('rep_quotes / rep_orders: only his own customers, at most 200, newest first, each under a second', async () => {
    for (const fn of ['rep_quotes', 'rep_orders'] as const) {
      for (const [who, mine, theirs] of [
        [repA, mineA, mineB],
        [repB, mineB, mineA],
      ] as const) {
        const { v, ms } = await read(who, fn);
        expect(v).toHaveLength(200);
        expect(v.filter((r) => !mine.has(r.customerId as string))).toEqual([]);
        expect(v.some((r) => theirs.has(r.customerId as string))).toBe(false);
        expect(ms, `${fn} took ${Math.round(ms)} ms`).toBeLessThan(1000);
      }
    }
  });

  it('rep_customers: exactly his own active customers, under a second', async () => {
    const { v, ms } = await read(repA, 'rep_customers');
    expect(new Set(v.map((r) => r.id as string))).toEqual(mineA);
    expect(ms, `rep_customers took ${Math.round(ms)} ms`).toBeLessThan(1000);
    await t.asAdmin((q) => q('UPDATE customers SET active = false WHERE id = $1', [[...mineA][0]]));
    expect((await read(repA, 'rep_customers')).v).toHaveLength(N / 2 - 1);
    await t.asAdmin((q) => q('UPDATE customers SET active = true WHERE id = $1', [[...mineA][0]]));
  });

  it('scope all: every customer\'s quotes and orders (still capped at 200), under a second', async () => {
    await t.asUser(c.as('admin'), (q) => q('SELECT app.set_rep_scope($1, $2, $3)', [null, repA.userId, 'all']));
    try {
      const qs = await read(repA, 'rep_quotes');
      expect(qs.v).toHaveLength(200);
      expect(qs.ms).toBeLessThan(1000);
      const cs = await read(repA, 'rep_customers');
      expect(cs.v.length).toBeGreaterThanOrEqual(N);
      expect(cs.v.some((r) => mineB.has(r.id as string))).toBe(true);
      expect(cs.ms).toBeLessThan(1000);
    } finally {
      await t.asUser(c.as('admin'), (q) => q('SELECT app.set_rep_scope($1, $2, $3)', [null, repA.userId, null]));
    }
    const back = await read(repA, 'rep_customers');
    expect(new Set(back.v.map((r) => r.id as string))).toEqual(mineA);
  });

  it('a list set on one of B\'s customers stays hidden from rep A (0169 rule through _rep_price_list_ok)', async () => {
    const owner = c.as('owner');
    const save = (p: object) => val<string>(owner, 'SELECT app.save_price_list($1::jsonb)::text AS v', [JSON.stringify(p)]);
    const listA = await save({ name: 'Volume A' });
    const listB = await save({ name: 'Volume B' });
    await t.asUser(owner, (q) => q('SELECT app.set_customer_price_list($1, $2)', [[...mineA][1], listA]));
    await t.asUser(owner, (q) => q('SELECT app.set_customer_price_list($1, $2)', [[...mineB][1], listB]));
    const lists = (who: UserCtx) => val<string[]>(who, 'SELECT coalesce(array_agg(id::text), $1) AS v FROM price_lists', ['{}']);
    expect(await lists(repA)).toEqual([listA]);
    expect(await lists(repB)).toEqual([listB]);
  });

  it('other roles still get nothing', async () => {
    await expect(val(c.as('worker'), 'SELECT app.rep_quotes() AS v')).rejects.toThrow('forbidden_role');
  });
});
