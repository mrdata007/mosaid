// L3 Stock, PG 16 ONLY (real parallel sessions). Spec docs/specs/2026-11-25/L3-stock.md invariants 8 and 10:
//   8  a count post in parallel with a delivery and a receipt on the same items (their lines in the REVERSE item
//      order of the count's): no deadlock (40P01) ever; the count either posts or reports the moved lines
//      (staleLines / stale), the documents post; stock invariants 1-3 hold after every round.
//   10 two supplier returns posted at once on one receipt line: never more than received (one gets over_returned).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { expectStockInvariants } from './stock-count-invariants.js';

const url = process.env.TEST_DATABASE_URL;
const ROUNDS = 6;

describe.skipIf(!url)('count sheets and returns under parallel sessions (real Postgres)', () => {
  let t: TestDb;
  let L: InvoicingCo;
  const conns: Db[] = [];
  let first = '';
  let second = '';

  beforeAll(async () => {
    t = await createTestDb();
    L = await seedInvoicing(t, 'Atelier concurrent L3');
    for (let i = 0; i < 3; i++) conns.push(await openPg(t.url as string));
    for (const item of [L.cat.wood, L.cat.screw]) {
      await t.asUser(L.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 1000, 1000000, 'test', NULL)`, [item, L.cat.warehouse]));
    }
    // The documents list their lines in the reverse of the count's (item id) order.
    const sorted = [L.cat.wood, L.cat.screw].sort();
    first = sorted[0]!;
    second = sorted[1]!;
  }, 180_000);
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  async function as(c: Db, role: 'owner' | 'admin' | 'ventes'): Promise<void> {
    await c.exec('BEGIN');
    await c.exec('SET LOCAL ROLE app_user');
    await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [L.co.userIds[role], L.co.companyId]);
  }
  async function run<T>(c: Db, role: 'owner' | 'admin' | 'ventes', fn: () => Promise<T>): Promise<{ ok: T } | { err: string; code?: string }> {
    await as(c, role);
    try {
      const v = await fn();
      await c.exec('COMMIT');
      return { ok: v };
    } catch (e) {
      await c.exec('ROLLBACK');
      return { err: (e as Error).message, code: (e as { code?: string }).code };
    }
  }

  it('count post || delivery || receipt: no deadlock, invariants hold (8)', async () => {
    let posted = 0;
    for (let round = 0; round < ROUNDS; round++) {
      const count = (await t.asUser(L.as('owner'), (q) =>
        q<{ v: string }>('SELECT app.stock_count_start_once($1, $2, $3::uuid[], NULL)::text AS v', [randomUUID(), L.cat.warehouse, [first, second]])))[0]!.v;
      const ls = await t.asAdmin((q) => q<{ id: string; expected: string }>('SELECT id::text, expected_qty_base::text AS expected FROM stock_count_lines WHERE count_id = $1', [count]));
      await t.asUser(L.as('owner'), (q) => q('SELECT app.stock_count_save_lines($1, $2::jsonb)', [count,
        JSON.stringify(ls.map((l) => ({ line_id: l.id, counted_qty_base: Number(l.expected) - 1, reason: 'count' })))]));
      const dn = (await t.asUser(L.as('ventes'), (q) =>
        q<{ v: string }>('SELECT app.create_delivery_note_once($1, $2, $3::jsonb, NULL, NULL, $4)::text AS v',
          [randomUUID(), L.p.customer, JSON.stringify([{ item_id: second, qty: 2 }, { item_id: first, qty: 2 }]), L.cat.warehouse])))[0]!.v;
      const rc = (await t.asAdmin((q) => q<{ id: string }>(
        `INSERT INTO receipts (company_id, supplier_id, receipt_date, location_id, drafted_by) VALUES ($1, $2, app.today(), $3, $4) RETURNING id::text AS id`,
        [L.co.companyId, L.p.supplier, L.cat.warehouse, L.co.userIds.owner])))[0]!.id;
      await t.asAdmin(async (q) => {
        let pos = 0;
        for (const item of [second, first]) {
          pos += 1;
          await q(`INSERT INTO receipt_lines (company_id, receipt_id, position, item_id, unit_id, qty, line_total_centimes, vat_centimes)
                   VALUES ($1, $2, $3, $4, $5, 3, 3000, 0)`, [L.co.companyId, rc, pos, item, L.cat.piece]);
        }
      });
      const order = [0, 1, 2].sort(() => Math.random() - 0.5);
      const jobs = [
        () => run(conns[order[0]!]!, 'owner', async () => (await conns[order[0]!]!.query<{ v: unknown }>('SELECT app.stock_count_post_once($1, $2) AS v', [randomUUID(), count]))[0]!.v),
        () => run(conns[order[1]!]!, 'ventes', async () => (await conns[order[1]!]!.query<{ v: unknown }>('SELECT app.post_delivery_note_once($1, $2) AS v', [randomUUID(), dn]))[0]!.v),
        () => run(conns[order[2]!]!, 'admin', async () => (await conns[order[2]!]!.query<{ v: unknown }>('SELECT app.post_receipt($1) AS v', [rc]))[0]!.v),
      ];
      const [c, d, r] = await Promise.all(jobs.map((j) => j()));
      for (const x of [c, d, r]) expect('code' in x! ? x.code : null).not.toBe('40P01');
      expect(d).toHaveProperty('ok');
      expect(r).toHaveProperty('ok');
      if ('ok' in c!) {
        const v = c.ok as { posted?: unknown; staleLines?: string[] };
        if (v.posted) posted += 1;
        else expect(v.staleLines!.length).toBeGreaterThan(0);
      } else {
        expect(c!.err).toBe('stale');
      }
      await t.asAdmin((q) => q(`UPDATE stock_counts SET status = 'cancelled', cancelled_by = started_by, cancelled_at = now() WHERE id = $1 AND status = 'draft'`, [count]));
      await expectStockInvariants(t, L.co.companyId);
    }
    // How many rounds the count won depends on timing; each outcome above is checked.
    void posted;
  }, 180_000);

  it('two returns posted at once on one receipt line: received never exceeded (10)', async () => {
    const rc = (await t.asAdmin((q) => q<{ id: string }>(
      `INSERT INTO receipts (company_id, supplier_id, receipt_date, location_id, drafted_by) VALUES ($1, $2, app.today(), $3, $4) RETURNING id::text AS id`,
      [L.co.companyId, L.p.supplier, L.cat.warehouse, L.co.userIds.owner])))[0]!.id;
    const rl = (await t.asAdmin((q) => q<{ id: string }>(
      `INSERT INTO receipt_lines (company_id, receipt_id, position, item_id, unit_id, qty, line_total_centimes, vat_centimes)
       VALUES ($1, $2, 1, $3, $4, 5, 5000, 0) RETURNING id::text AS id`, [L.co.companyId, rc, L.cat.wood, L.cat.piece])))[0]!.id;
    await t.asUser(L.as('admin'), (q) => q('SELECT app.post_receipt($1)', [rc]));
    const mk = async () => (await t.asUser(L.as('admin'), (q) => q<{ v: string }>(
      'SELECT app.supplier_return_create_once($1, $2, NULL, $3::jsonb, NULL)::text AS v', [randomUUID(), rc, JSON.stringify([{ receipt_line_id: rl, qty_base: 3 }])])))[0]!.v;
    const a = await mk();
    const b = await mk();
    const [x, y] = await Promise.all([a, b].map((id, i) =>
      run(conns[i]!, 'admin', async () => (await conns[i]!.query<{ v: number }>('SELECT app.supplier_return_post_once($1, $2) AS v', [randomUUID(), id]))[0]!.v)));
    const results = [x!, y!];
    expect(results.filter((r) => 'ok' in r).length).toBe(1);
    expect(results.find((r) => 'err' in r)).toMatchObject({ err: 'over_returned' });
    const returned = (await t.asAdmin((q) => q<{ q: string }>(
      `SELECT coalesce(sum(l.qty_base), 0)::text AS q FROM supplier_return_lines l JOIN supplier_returns r ON r.id = l.supplier_return_id
        WHERE l.receipt_line_id = $1 AND r.status = 'posted'`, [rl])))[0]!.q;
    expect(returned).toBe('3.000');
    await expectStockInvariants(t, L.co.companyId);
  }, 120_000);

  it('C1: two concurrent zone starts with overlap -> exactly one wins, other gets stock_count_overlap; disjoint starts both win', async () => {
    const [a, b] = await Promise.all([
      run(conns[0]!, 'owner', async () =>
        (await conns[0]!.query<{ v: string }>('SELECT app.stock_count_start_once($1, $2, $3::uuid[], $4)::text AS v', [randomUUID(), L.cat.warehouse, [first, second], 'Zone A']))[0]!.v),
      run(conns[1]!, 'owner', async () =>
        (await conns[1]!.query<{ v: string }>('SELECT app.stock_count_start_once($1, $2, $3::uuid[], $4)::text AS v', [randomUUID(), L.cat.warehouse, [second], 'Zone B']))[0]!.v),
    ]);
    for (const x of [a, b]) expect('code' in x! ? x.code : null).not.toBe('40P01');
    const results = [a!, b!];
    expect(results.filter((r) => 'ok' in r)).toHaveLength(1);
    expect(results.find((r) => 'err' in r)).toMatchObject({ err: 'stock_count_overlap' });
    const winner = (results.find((r) => 'ok' in r) as { ok: string }).ok;
    await t.asUser(L.as('owner'), (q) => q('SELECT app.stock_count_cancel($1)', [winner]));

    const [d1, d2] = await Promise.all([
      run(conns[0]!, 'owner', async () =>
        (await conns[0]!.query<{ v: string }>('SELECT app.stock_count_start_once($1, $2, $3::uuid[], $4)::text AS v', [randomUUID(), L.cat.warehouse, [first], 'Zone 1']))[0]!.v),
      run(conns[1]!, 'owner', async () =>
        (await conns[1]!.query<{ v: string }>('SELECT app.stock_count_start_once($1, $2, $3::uuid[], $4)::text AS v', [randomUUID(), L.cat.warehouse, [second], 'Zone 2']))[0]!.v),
    ]);
    expect(d1).toHaveProperty('ok');
    expect(d2).toHaveProperty('ok');
    await t.asUser(L.as('owner'), (q) => q('SELECT app.stock_count_cancel($1)', [(d1 as { ok: string }).ok]));
    await t.asUser(L.as('owner'), (q) => q('SELECT app.stock_count_cancel($1)', [(d2 as { ok: string }).ok]));
  }, 120_000);
});
