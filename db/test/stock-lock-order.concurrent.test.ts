// 0756, PG 16 ONLY: a transfer batch, a delivery post and a receipt post on overlapping items no longer deadlock.
// The transfer batch locks item_costs in item_id order (0746); the delivery and receipt posts used line order,
// so lines listed in the opposite order made 40P01 possible. Each round starts all three at the same moment
// from three connections: every one must succeed (no 40P01). Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { expectStockInvariants } from './stock-count-invariants.js';

const url = process.env.TEST_DATABASE_URL;
const ITEMS = 60;
const ROUNDS = 8;

describe.skipIf(!url)('stock lock order under concurrent posts (real Postgres)', () => {
  let t: TestDb;
  let L: InvoicingCo;
  let dest = '';
  let items: string[] = [];
  const conns: Db[] = [];

  const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));

  beforeAll(async () => {
    t = await createTestDb();
    L = await seedInvoicing(t, 'Verrou ordre stock');
    dest = (await admin<{ id: string }>(`INSERT INTO locations (company_id, kind, name) VALUES ($1, 'warehouse', 'Dépôt verrou') RETURNING id::text AS id`, [L.co.companyId]))[0]!.id;
    for (let i = 0; i < ITEMS; i++) {
      const id = (await admin<{ id: string }>(
        `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, $2, $2, 'test/p.jpg', $3) RETURNING id::text AS id`,
        [L.co.companyId, `LOCK-${String(i).padStart(2, '0')}`, L.cat.piece],
      ))[0]!.id;
      await t.asUser(L.as('owner'), (q) =>
        q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 1000, 1000000, 'test', NULL)`, [id, L.cat.warehouse]),
      );
      items.push(id);
    }
    for (let i = 0; i < 3; i++) conns.push(await openPg(t.url as string));
  }, 120_000);
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  const begin = async (c: Db, role: 'owner' | 'office') => {
    await c.exec('BEGIN');
    await c.exec('SET LOCAL ROLE app_user');
    await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [L.co.userIds[role], L.co.companyId]);
  };
  /** Run one write on a connection; the outcome ('ok' or the error text / SQLSTATE). */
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

  it('transfer (ascending) vs delivery (descending) vs receipt (descending) on the same items: no 40P01', async () => {
    const asc = [...items].sort();
    const desc = [...asc].reverse();
    const outcomes: string[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      const dn = await t.asUser(L.as('office'), (q) =>
        q<{ v: string }>('SELECT app.create_delivery_note_once($1, $2, $3::jsonb, NULL, NULL, NULL)::text AS v', [
          randomUUID(), L.p.customer, JSON.stringify(desc.map((id) => ({ item_id: id, unit_id: L.cat.piece, qty: 1 }))),
        ]),
      ).then((r) => r[0]!.v);
      const rcLines = desc.map((id) => ({ item_id: id, unit_id: L.cat.piece, qty: 1 }));
      const rc = await t.asUser(L.as('admin'), (q) =>
        q<{ v: string }>('SELECT app.draft_receipt($1, $2, $3, NULL, $4::jsonb, NULL)::text AS v', [
          randomUUID(), L.p.supplier, 'test/bl.jpg', JSON.stringify(rcLines),
        ]),
      ).then((r) => r[0]!.v);
      // A manager's edit adds the prices (a shop draft has none).
      await t.asUser(L.as('admin'), (q) =>
        q('SELECT app.update_receipt_draft($1, $2::jsonb, $3::jsonb)', [
          rc, '{}', JSON.stringify(rcLines.map((x) => ({ ...x, line_total_centimes: 1000, vat_centimes: 167 }))),
        ]),
      );
      const res = await Promise.all([
        run(conns[0]!, 'office', 'SELECT app.transfer_stock_batch_once($1, $2, $3, $4::jsonb, NULL)', [
          randomUUID(), L.cat.warehouse, dest, JSON.stringify(asc.map((id) => ({ item_id: id, qty_base: 1 }))),
        ]),
        run(conns[1]!, 'office', 'SELECT app.post_delivery_note_once($1, $2)', [randomUUID(), dn]),
        run(conns[2]!, 'owner', 'SELECT app.post_receipt_once($1, $2)', [randomUUID(), rc]),
      ]);
      outcomes.push(...res);
    }
    expect(outcomes.filter((o) => o.includes('40P01') || o.includes('deadlock'))).toEqual([]);
    expect(outcomes.filter((o) => o !== 'ok')).toEqual([]);
    await expectStockInvariants(t, L.co.companyId);
  }, 120_000);
});
