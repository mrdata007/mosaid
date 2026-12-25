// 0901 (issue #152), PG 16 ONLY: the five multi-line stock posts / cancels 0756 left in line order now lock in the
// one global order (company row, then item_costs by item_id; receipt lines by id), so none of them deadlocks with
// a transfer batch (item_id order since 0746) or with itself on lines listed the other way round.
// Every document lists its lines in DESCENDING item_id order; the transfer batch goes ascending (the bill pair: one
// bill ascending, one descending). Each pair runs CHOREO forced rounds, then FREE free-running rounds:
//   - forced: a third connection holds the MIDDLE row (item_costs / receipt line); the first write starts and waits
//     on it, the second write starts and waits, then the middle row is released. In line order the first holds
//     the rows above the middle and the second the rows below it: 40P01 every round before 0901. In one global
//     order the second simply queues behind the first;
//   - free: both writes start at the same moment.
// Both writes must succeed every round (no 40P01). Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { expectStockInvariants } from './stock-count-invariants.js';

const url = process.env.TEST_DATABASE_URL;
const ITEMS = 24;
const CHOREO = 3;
const FREE = 5;

type Role = 'owner' | 'office' | 'admin';
type Write = [role: Role, sql: string, params: unknown[]];
/** The middle row a third connection holds in a forced round. */
type Block = [sql: string, params: unknown[]];
interface Round { a: Write; b: Write; block: Block }

describe.skipIf(!url)('multi-line stock lock order under concurrent posts and cancels (real Postgres)', () => {
  let t: TestDb;
  let L: InvoicingCo;
  let dest = '';
  let asc: string[] = [];
  let desc: string[] = [];
  const conns: Db[] = [];
  const pids: number[] = [];
  let blocker: Db;
  let watch: Db;

  const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
  const val = async <T>(role: Role, sql: string, params: unknown[] = []) =>
    (await t.asUser(L.as(role), (q) => q<{ v: T }>(sql, params)))[0]!.v;

  beforeAll(async () => {
    t = await createTestDb();
    L = await seedInvoicing(t, 'Verrou ordre multi-lignes');
    dest = (await admin<{ id: string }>(`INSERT INTO locations (company_id, kind, name) VALUES ($1, 'warehouse', 'Dépôt verrou') RETURNING id::text AS id`, [L.co.companyId]))[0]!.id;
    const items: string[] = [];
    for (let i = 0; i < ITEMS; i++) {
      const id = (await admin<{ id: string }>(
        `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, $2, $2, 'test/p.jpg', $3) RETURNING id::text AS id`,
        [L.co.companyId, `MLOCK-${String(i).padStart(2, '0')}`, L.cat.piece],
      ))[0]!.id;
      await t.asUser(L.as('owner'), (q) =>
        q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 1000, 1000000, 'test', NULL)`, [id, L.cat.warehouse]),
      );
      items.push(id);
    }
    // Lower-case hex uuid text sorts like Postgres' uuid order.
    asc = [...items].sort();
    desc = [...asc].reverse();
    for (let i = 0; i < 2; i++) {
      const c = await openPg(t.url as string);
      conns.push(c);
      pids.push((await c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))[0]!.pid);
    }
    blocker = await openPg(t.url as string);
    watch = await openPg(t.url as string);
  }, 180_000);
  afterAll(async () => {
    await Promise.all([...conns, blocker, watch].filter(Boolean).map((c) => c.close()));
    await t?.db.close();
  });

  /** Run one write in its own transaction on a connection; the outcome ('ok' or SQLSTATE + message). */
  const run = async (c: Db, [role, sql, params]: Write) => {
    await c.exec('BEGIN');
    await c.exec('SET LOCAL ROLE app_user');
    // 1580: the cancel writes go through their _once wrappers (PIN gate on a posted document): the operator's own tool,
    // as db/src/testing.ts asUser does by default.
    await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.pin_operator', 'on', true)`, [L.co.userIds[role], L.co.companyId]);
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
  const transferAsc = (): Write => [
    'owner',
    'SELECT app.transfer_stock_batch_once($1, $2, $3, $4::jsonb, NULL)',
    [randomUUID(), L.cat.warehouse, dest, JSON.stringify(asc.map((id) => ({ item_id: id, qty_base: 1 })))],
  ];
  /** Wait until the backend `pid` is waiting on a lock. */
  async function waitLocked(pid: number): Promise<void> {
    for (let i = 0; i < 400; i++) {
      const r = await watch.query<{ w: string | null }>('SELECT wait_event_type AS w FROM pg_stat_activity WHERE pid = $1', [pid]);
      if (r[0]?.w === 'Lock') return;
      await new Promise((res) => setTimeout(res, 25));
    }
    throw new Error(`backend ${pid} never waited on a lock`);
  }
  /** CHOREO forced rounds then FREE free rounds of `prepare` (one session, before) and the two writes it returns. */
  async function race(prepare: () => Promise<Round>): Promise<string[]> {
    const outcomes: string[] = [];
    for (let round = 0; round < CHOREO + FREE; round++) {
      const { a, b, block } = await prepare();
      if (round < CHOREO) {
        await blocker.exec('BEGIN');
        await blocker.query(block[0], block[1]);
        const first = run(conns[0]!, a);
        await waitLocked(pids[0]!);
        const second = run(conns[1]!, b);
        await waitLocked(pids[1]!);
        await blocker.exec('COMMIT');
        outcomes.push(...(await Promise.all([first, second])));
      } else {
        outcomes.push(...(await Promise.all([run(conns[0]!, a), run(conns[1]!, b)])));
      }
    }
    return outcomes;
  }
  const middleItem = (): Block => ['SELECT 1 FROM public.item_costs WHERE item_id = $1 FOR UPDATE', [asc[ITEMS >> 1]]];
  const expectNoDeadlock = async (outcomes: string[]) => {
    expect(outcomes.filter((o) => o.includes('40P01') || o.includes('deadlock'))).toEqual([]);
    expect(outcomes.filter((o) => o !== 'ok')).toEqual([]);
    await expectStockInvariants(t, L.co.companyId);
  };

  /** A posted delivery note of 1 of every item, lines in descending item_id order. */
  async function postedDeliveryNote(): Promise<string> {
    const dn = await val<string>('office', 'SELECT app.create_delivery_note_once($1, $2, $3::jsonb, NULL, NULL, NULL)::text AS v', [
      randomUUID(), L.p.customer, JSON.stringify(desc.map((id) => ({ item_id: id, unit_id: L.cat.piece, qty: 1 }))),
    ]);
    await val('office', 'SELECT app.post_delivery_note_once($1, $2) AS v', [randomUUID(), dn]);
    return dn;
  }
  /** A posted direct receipt (no order) of `qty` of every item at 1000 TTC / 167 VAT a piece, descending lines. */
  async function postedReceipt(qty = 1): Promise<{ rc: string; lines: { id: string; item: string }[] }> {
    const lines = desc.map((id) => ({ item_id: id, unit_id: L.cat.piece, qty }));
    const rc = await val<string>('admin', 'SELECT app.draft_receipt($1, $2, $3, NULL, $4::jsonb, NULL)::text AS v', [
      randomUUID(), L.p.supplier, `test/bl-${randomUUID()}.jpg`, JSON.stringify(lines),
    ]);
    await val('admin', 'SELECT app.update_receipt_draft($1, $2::jsonb, $3::jsonb) AS v', [
      rc, '{}', JSON.stringify(lines.map((x) => ({ ...x, line_total_centimes: 1000 * qty, vat_centimes: 167 * qty }))),
    ]);
    await val('owner', 'SELECT app.post_receipt_once($1, $2) AS v', [randomUUID(), rc]);
    const rows = await admin<{ id: string; item: string }>(
      'SELECT id::text AS id, item_id::text AS item FROM receipt_lines WHERE receipt_id = $1 ORDER BY position', [rc]);
    return { rc, lines: rows };
  }
  /** A proposed bill (with a photo: no Checker) of 1 piece per receipt line, in the given line order. */
  const proposedBill = (lines: { id: string; item: string }[], lineTotal: number, vat: number) =>
    val<string>('admin', `SELECT app.propose_supplier_invoice($1, $2, NULL, $3::jsonb, $4::jsonb, 'invoice')::text AS v`, [
      randomUUID(),
      `test/f-${randomUUID()}.jpg`,
      JSON.stringify({
        supplier_id: L.p.supplier, supplier_ref: `ML-${randomUUID()}`, invoice_date: '2026-01-15',
        total_centimes: lines.length * lineTotal, vat_centimes: lines.length * vat,
      }),
      JSON.stringify(lines.map((l) => ({
        item_id: l.item, unit_id: L.cat.piece, qty: 1, line_total_centimes: lineTotal, vat_centimes: vat, receipt_line_id: l.id,
      }))),
    ]);

  it('post_credit_note (descending returns) vs transfer batch (ascending): no 40P01', async () => {
    const outcomes = await race(async () => {
      const inv = await createInvoice(t, L.as('office'), L.p.customer,
        desc.map((id) => ({ item_id: id, qty: 1, unit_price_centimes: 1000, vat_rate_bp: 2000 })));
      await approveInvoiceText(t, L, inv);
      await postInvoice(t, L.as('office'), inv, L.cat.warehouse);
      const lines = await admin<{ id: string }>('SELECT id::text AS id FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv]);
      const cn = await val<string>('office', 'SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [
        inv, JSON.stringify(lines.map((l) => ({ invoice_line_id: l.id, qty: 1, return_to: 'stock' }))),
      ]);
      return { a: ['owner', 'SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]], b: transferAsc(), block: middleItem() };
    });
    await expectNoDeadlock(outcomes);
  }, 240_000);

  it('confirm_supplier_invoice price differences (descending) vs transfer batch (ascending): no 40P01', async () => {
    const outcomes = await race(async () => {
      const { lines } = await postedReceipt();
      // 1200 TTC / 200 VAT a piece against a receipt at 1000 / 167: a price difference on every line.
      const bill = await proposedBill(lines, 1200, 200);
      return { a: ['owner', 'SELECT app.confirm_supplier_invoice($1)', [bill]], b: transferAsc(), block: middleItem() };
    });
    await expectNoDeadlock(outcomes);
    const diffs = await admin<{ n: string }>(
      `SELECT count(*)::text AS n FROM supplier_invoice_lines l JOIN supplier_invoices s ON s.id = l.supplier_invoice_id
        WHERE s.company_id = $1 AND s.status = 'confirmed' AND l.price_diff_centimes <> 0`, [L.co.companyId]);
    expect(Number(diffs[0]!.n)).toBe((CHOREO + FREE) * ITEMS);
  }, 240_000);

  it('confirm_supplier_invoice vs confirm_supplier_invoice on the same receipt lines, opposite orders: no 40P01', async () => {
    const outcomes = await race(async () => {
      const { lines } = await postedReceipt(2);
      const byId = [...lines].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      // 1 of the 2 received per line at the receipt's own price (no price difference): only the receipt lines race.
      const up = await proposedBill(byId, 1000, 167);
      const down = await proposedBill([...byId].reverse(), 1000, 167);
      return {
        a: ['owner', 'SELECT app.confirm_supplier_invoice($1)', [up]],
        b: ['owner', 'SELECT app.confirm_supplier_invoice($1)', [down]],
        block: ['SELECT 1 FROM public.receipt_lines WHERE id = $1 FOR UPDATE', [byId[ITEMS >> 1]!.id]],
      };
    });
    await expectNoDeadlock(outcomes);
  }, 240_000);

  it('post_delivery_return (descending) vs transfer batch (ascending): no 40P01', async () => {
    const outcomes = await race(async () => {
      const dn = await postedDeliveryNote();
      const dnl = await admin<{ id: string }>('SELECT id::text AS id FROM delivery_note_lines WHERE delivery_note_id = $1 ORDER BY position', [dn]);
      const br = await val<string>('office', 'SELECT app.create_delivery_return($1, $2::jsonb, $3, NULL, NULL, NULL)::text AS v', [
        dn, JSON.stringify(dnl.map((l) => ({ delivery_note_line_id: l.id, qty: 1 }))), 'refus',
      ]);
      return { a: ['owner', 'SELECT app.post_delivery_return($1)', [br]], b: transferAsc(), block: middleItem() };
    });
    await expectNoDeadlock(outcomes);
  }, 240_000);

  it('cancel_delivery_note (descending movements) vs transfer batch (ascending): no 40P01', async () => {
    const outcomes = await race(async () => {
      const dn = await postedDeliveryNote();
      return { a: ['owner', `SELECT app.cancel_delivery_note_once(NULL, $1, 'erreur de saisie')`, [dn]], b: transferAsc(), block: middleItem() };
    });
    await expectNoDeadlock(outcomes);
  }, 240_000);

  it('cancel_receipt (descending movements) vs transfer batch (ascending): no 40P01', async () => {
    const outcomes = await race(async () => {
      const { rc } = await postedReceipt();
      return { a: ['owner', `SELECT app.cancel_receipt_once(gen_random_uuid(), $1, 'erreur de saisie')`, [rc]], b: transferAsc(), block: middleItem() };
    });
    await expectNoDeadlock(outcomes);
  }, 240_000);
});
