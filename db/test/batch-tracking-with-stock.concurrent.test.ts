// 1606, two connections (real PostgreSQL only: PGlite has one connection). A stock movement and a switch of the item's batch
// tracking at the same moment: whoever comes second sees what the first one did, and they never deadlock.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { expectStockInvariants } from './stock-count-invariants.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('batch tracking and stock on two connections (real Postgres)', () => {
  let t: TestDb;
  let c: InvoicingCo;
  let c1: Db;
  let c2: Db;
  let pid2: number;
  let n = 0;

  beforeAll(async () => {
    t = await createTestDb();
    c = await seedInvoicing(t, 'Course lots');
    c1 = await openPg(t.url as string);
    c2 = await openPg(t.url as string);
    pid2 = Number((await c2.query<{ p: number }>('SELECT pg_backend_pid() AS p'))[0]?.p);
  }, 300_000);
  afterAll(async () => {
    await c1?.close();
    await c2?.close();
    await t?.db.close();
  });

  const newItem = async (): Promise<string> =>
    (await t.asUser(c.as('owner'), (q) => q<{ v: string }>('SELECT app.save_item($1::jsonb)::text AS v', [JSON.stringify({ code: `CL-${++n}`, name: `Course ${n}`, base_unit_id: c.cat.piece })])))[0]!.v;
  async function begin(conn: Db): Promise<void> {
    await conn.exec('BEGIN');
    await conn.exec('SET LOCAL ROLE app_user');
    await conn.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', '', true)`, [c.co.userIds.owner, c.co.companyId]);
  }
  async function waitUntilBlocked(pid: number): Promise<void> {
    for (let i = 0; i < 500; i++) {
      const rows = await t.db.query<{ w: string | null }>('SELECT wait_event_type AS w FROM pg_stat_activity WHERE pid = $1', [pid]);
      if (rows[0]?.w === 'Lock') return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`backend ${pid} never waited on a lock`);
  }
  /** Ends the transaction as soon as the call settles: commit on success, roll back on error. */
  const settle = (conn: Db, call: Promise<unknown>): Promise<string> => call.then(
    async () => { await conn.exec('COMMIT'); return 'ok'; },
    async (e: unknown) => { await conn.exec('ROLLBACK'); return e instanceof Error ? e.message : String(e); });

  const receive = (conn: Db, item: string) => conn.query(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 5, 500, 'test', NULL)`, [item, c.cat.warehouse]);
  const SWITCHES: [string, (conn: Db, item: string) => Promise<unknown>][] = [
    ['app.save_item', (conn, item) => conn.query('SELECT app.save_item($1::jsonb)', [JSON.stringify({ id: item, tracks_batches: true })])],
    ['app.set_item_stock_settings', (conn, item) => conn.query('SELECT app.set_item_stock_settings($1, NULL, true)', [item])],
  ];
  const state = async (item: string) => (await t.asAdmin((q) => q<{ tracks: boolean; qty: number }>(
    `SELECT i.tracks_batches AS tracks, coalesce((SELECT sum(l.qty_base) FROM stock_levels l WHERE l.item_id = i.id), 0)::int AS qty FROM items i WHERE i.id = $1`, [item])))[0]!;

  describe.each(SWITCHES)('%s', (_name, flip) => {
    it('a receipt not committed yet: the switch waits for it, then is refused', async () => {
      const item = await newItem();
      await begin(c1);
      await begin(c2);
      await receive(c1, item);
      const second = settle(c2, flip(c2, item));
      await waitUntilBlocked(pid2);
      await c1.exec('COMMIT');
      expect(await second).toContain('invalid_transition');
      expect(await state(item)).toEqual({ tracks: false, qty: 5 });
    });

    it('a switch not committed yet: a receipt without a batch waits for it, then is refused', async () => {
      const item = await newItem();
      await begin(c1);
      await begin(c2);
      await flip(c1, item);
      const second = settle(c2, receive(c2, item));
      await waitUntilBlocked(pid2);
      await c1.exec('COMMIT');
      expect(await second).toContain('invalid_movement');
      expect(await state(item)).toEqual({ tracks: true, qty: 0 });
    });
  });

  it('a receipt not committed yet: turning the product into a service waits for it, then is refused', async () => {
    const item = await newItem();
    await begin(c1);
    await begin(c2);
    await receive(c1, item);
    const second = settle(c2, c2.query('SELECT app.save_item($1::jsonb)', [JSON.stringify({ id: item, item_type: 'service' })]));
    await waitUntilBlocked(pid2);
    await c1.exec('COMMIT');
    expect(await second).toContain('item_type_in_use');
  });

  it('1622: the settings of an item wait for the stock without holding the item: a document that has not come to its line goes through', async () => {
    const item = await newItem();
    await t.db.query('INSERT INTO item_costs (company_id, item_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [c.co.companyId, item]);
    await begin(c1);
    await c1.exec('RESET ROLE');
    await c1.query('SELECT app._lock_stock_items($1, ARRAY[$2]::uuid[])', [c.co.companyId, item]);
    await c1.exec('SET LOCAL ROLE app_user');
    await begin(c2);
    const second = settle(c2, SWITCHES[1]![1](c2, item));
    await waitUntilBlocked(pid2);
    expect(await settle(c1, receive(c1, item))).toBe('ok'); // before 1622: a deadlock
    expect(await second).toContain('invalid_transition');
    expect(await state(item)).toEqual({ tracks: false, qty: 5 });
    await expectStockInvariants(t, c.co.companyId);
  });

  it('a document that already holds the stock of the item and has not come to its line: the switch gives up at once, the document goes through', async () => {
    const item = await newItem();
    // what app._post_delivery_note, app._post_receipt and the counts do first (0756, 0901)
    await t.db.query('INSERT INTO item_costs (company_id, item_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [c.co.companyId, item]);
    await begin(c1);
    await c1.exec('RESET ROLE');
    await c1.query('SELECT app._lock_stock_items($1, ARRAY[$2]::uuid[])', [c.co.companyId, item]);
    await c1.exec('SET LOCAL ROLE app_user');
    await begin(c2);
    expect(await settle(c2, SWITCHES[0]![1](c2, item))).toContain('could not obtain lock');
    expect(await settle(c1, receive(c1, item))).toBe('ok');
    expect(await state(item)).toEqual({ tracks: false, qty: 5 });
    await expectStockInvariants(t, c.co.companyId);
  });
});
