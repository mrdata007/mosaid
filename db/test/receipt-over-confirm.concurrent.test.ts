// 0732 review S3, PG 16 ONLY: app.post_receipt_once locks the receipt row, then its order lines, before the over check.
//   - the same draft posted at once from two connections (two events): one posted, the other already_decided;
//   - two drafts of 40 on one order line of 60, posted at once without the yes: each alone fits, together they do not:
//     one posted, the other over_receipt_unconfirmed (it waits for the first, then sees it posted).
// Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('over-receipt check under concurrent posts (real Postgres)', () => {
  let t: TestDb;
  let L: InvoicingCo;
  const conns: Db[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    L = await seedInvoicing(t, 'Réception verrou');
    for (let i = 0; i < 2; i++) conns.push(await openPg(t.url as string));
  });
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  const v = async <T>(role: 'achats' | 'admin', sql: string, params: unknown[]) =>
    (await t.asUser(L.as(role), (q) => q<{ v: T }>(sql, params)))[0]!.v;
  const begin = async (c: Db) => {
    await c.exec('BEGIN');
    await c.exec('SET LOCAL ROLE app_user');
    await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [L.co.userIds.admin, L.co.companyId]);
  };

  /** A sent order of `qty` wood; returns the order and its line. */
  async function order(qty: number): Promise<{ po: string; line: string }> {
    const po = await v<string>('achats', 'SELECT app.create_purchase_order_once($1, $2, $3::jsonb, NULL, NULL)::text AS v', [
      randomUUID(),
      L.p.supplier,
      JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, qty, unit_price_centimes: 1000, vat_rate_bp: 2000 }]),
    ]);
    await v('achats', 'SELECT app.send_purchase_order($1) AS v', [po]);
    const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM purchase_order_lines WHERE purchase_order_id = $1', [po])))[0]!.id;
    return { po, line };
  }
  const draft = (po: string, line: string, qty: number) =>
    v<string>('admin', 'SELECT app.draft_receipt($1, $2, NULL, NULL, $3::jsonb, $4)::text AS v', [
      randomUUID(),
      L.p.supplier,
      JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, qty, po_line_id: line }]),
      po,
    ]);
  /** Posts each receipt from its own connection at the same moment (no yes); the outcome of each. */
  const postAtOnce = (receipts: string[]) =>
    Promise.all(
      receipts.map(async (r, i) => {
        const c = conns[i]!;
        await begin(c);
        try {
          await c.query('SELECT app.post_receipt_once($1, $2, false)', [randomUUID(), r]);
          await c.exec('COMMIT');
          return 'ok';
        } catch (e) {
          await c.exec('ROLLBACK');
          return (e as Error).message;
        }
      }),
    );

  it('the same draft posted twice at once: one posted, the other already_decided', async () => {
    const { po, line } = await order(10);
    const r = await draft(po, line, 10);
    expect((await postAtOnce([r, r])).sort()).toEqual(['already_decided', 'ok']);
    const n = await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM stock_movements WHERE source_type = 'receipt_line' AND source_id IN (SELECT id FROM receipt_lines WHERE receipt_id = $1)`, [r]));
    expect(n[0]!.n).toBe(1);
  });

  it('two drafts of 40 on 60 ordered, posted at once without the yes: one posted, the other over_receipt_unconfirmed', async () => {
    const { po, line } = await order(60);
    const a = await draft(po, line, 40);
    const b = await draft(po, line, 40);
    expect((await postAtOnce([a, b])).sort()).toEqual(['ok', 'over_receipt_unconfirmed']);
    const st = await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM receipts WHERE id = ANY($1::uuid[])', [[a, b]]));
    expect(st.map((x) => x.s).sort()).toEqual(['draft', 'posted']);
  });
});
