// PR #84 review edges, PG 16 ONLY: no-expiry lots last, exact decimal split, 0.0004 refused, concurrent picks of one lot.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { expectStockInvariants, levelOf, makeLotItem } from './stock-count-invariants.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('review #84 edges', () => {
  let t: TestDb;
  let L: InvoicingCo;
  let dest = '';
  const conns: Db[] = [];
  const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));

  async function lot(item: string, number: string, daysOffset: number | null, qty: number): Promise<string> {
    const id = (await admin<{ id: string }>(
      `INSERT INTO batches (company_id, item_id, batch_number, expiry_date)
       VALUES ($1, $2, $3, CASE WHEN $4::int IS NULL THEN NULL ELSE app.today() + $4::int END) RETURNING id::text AS id`,
      [L.co.companyId, item, number, daysOffset],
    ))[0]!.id;
    await t.asUser(L.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'receipt', $4, 1000, 'test', NULL)`, [item, L.cat.warehouse, id, qty]),
    );
    return id;
  }
  const begin = async (c: Db, role: 'owner' | 'office') => {
    await c.exec('BEGIN');
    await c.exec('SET LOCAL ROLE app_user');
    await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [L.co.userIds[role], L.co.companyId]);
  };
  const run = async (c: Db, role: 'owner' | 'office', sql: string, params: unknown[]) => {
    await begin(c, role);
    try {
      await c.query(sql, params);
      await c.exec('COMMIT');
      return 'ok';
    } catch (e) {
      await c.exec('ROLLBACK');
      const err = e as Error & { code?: string };
      return `${err.code ?? ''} ${err.message}`;
    }
  };

  beforeAll(async () => {
    t = await createTestDb();
    L = await seedInvoicing(t, 'Review 84');
    dest = (await admin<{ id: string }>(`INSERT INTO locations (company_id, kind, name) VALUES ($1, 'warehouse', 'R84') RETURNING id::text AS id`, [L.co.companyId]))[0]!.id;
    for (let i = 0; i < 2; i++) conns.push(await openPg(t.url as string));
  }, 120_000);
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  it('NULL expiry last, fractional split exact', async () => {
    const item = await makeLotItem(t, L, 'R84-FRAC');
    const noExp = await lot(item, 'R-NOEXP', null, 5);
    const a = await lot(item, 'R-A', 10, 0.333);
    const b = await lot(item, 'R-B', 20, 0.667);
    await t.asUser(L.as('office'), (q) => q('SELECT app.transfer_stock_once($1, $2, $3, $4, NULL, $5)', [randomUUID(), item, L.cat.warehouse, dest, 1.5]));
    expect([await levelOf(t, item, dest, a), await levelOf(t, item, dest, b), await levelOf(t, item, dest, noExp)]).toEqual(['0.333', '0.667', '0.500']);
    await t.asUser(L.as('office'), (q) => q('SELECT app.transfer_stock_once($1, $2, $3, $4, NULL, $5)', [randomUUID(), item, L.cat.warehouse, dest, 0.0004]))
      .then(() => 'ok', (e: Error) => e.message)
      .then((r) => expect(r).toContain('invalid_movement'));
    await expectStockInvariants(t, L.co.companyId);
  });

  it('two concurrent FEFO transfers on the same lots never oversell', async () => {
    const item = await makeLotItem(t, L, 'R84-RACE');
    await lot(item, 'RC-SOON', 5, 6);
    await lot(item, 'RC-LATE', 50, 4);
    const out: string[] = [];
    for (let round = 0; round < 1; round++) {
      const sql = 'SELECT app.transfer_stock_once($1, $2, $3, $4, NULL, 6)';
      out.push(...(await Promise.all([
        run(conns[0]!, 'office', sql, [randomUUID(), item, L.cat.warehouse, dest]),
        run(conns[1]!, 'office', sql, [randomUUID(), item, L.cat.warehouse, dest]),
      ])));
    }
    expect(out.filter((o) => o === 'ok').length).toBe(1);
    expect(out.filter((o) => o.includes('insufficient_stock')).length).toBe(1);
    const lv = await admin<{ n: number }>('SELECT count(*)::int AS n FROM stock_levels WHERE item_id = $1 AND qty_base < 0', [item]);
    expect(lv[0]!.n).toBe(0);
    await expectStockInvariants(t, L.co.companyId);
  });
});
