// 0911 (MONEY, issues #151 and #153).
//   #151 a credit note's "Retour en stock" goes back to a store that still has goods out on that sale: what a
//        delivery-note return (bon de retour) or an earlier credit note already brought back no longer counts.
//        Scenario A: order 10 -> BL1 5 from the warehouse (A), BL2 5 from store B -> bon de retour 5 on BL2 into B
//        -> order invoice for the remaining 5 -> credit note returning 5 -> back into A (B untouched).
//        Scenario B: order 10 -> BL3 5 from A, BL4 5 from B -> order invoice 10 -> CN1 returns 5 (into B, the
//        latest delivery) -> CN2 returns the other 5 -> into A (never 10 into B).
//        A bon de retour counts against the store its delivery note left from (lead decision on the Fable review),
//        even when it lands in the damaged store or another store.
//   #153 credit_notes.create (app.create_credit_note_once with the lots): the lots are in the replay
//        fingerprint. Identical replay -> the same id, nothing written; same event id with other lots, without
//        the lots or with lots added -> invalid_event, the chosen lot untouched.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { expectStockInvariants, levelOf, makeLotItem } from './stock-count-invariants.js';

let t: TestDb;
let L: InvoicingCo;
let storeB = '';

const uuid = () => crypto.randomUUID();
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> =>
  (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const owner = () => L.as('owner');

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier 0911');
  storeB = (await admin<{ id: string }>(
    `INSERT INTO locations (company_id, kind, name, active, is_default) VALUES ($1, 'warehouse', 'Dépôt B', true, false) RETURNING id::text AS id`,
    [L.co.companyId],
  ))[0]!.id;
}, 120_000);
afterAll(async () => {
  await t.db.close();
});

describe('#151 credit note return store after BL returns and earlier credit notes', () => {
  let n = 0;
  let item = '';

  /** A fresh plain item with 10 in the warehouse (A) and 10 in store B. */
  async function freshItem() {
    n += 1;
    item = (await admin<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, $2, $2, 'test/0911.jpg', $3) RETURNING id::text AS id`,
      [L.co.companyId, `PLANCHE-${n}`, L.cat.piece],
    ))[0]!.id;
    for (const loc of [L.cat.warehouse, storeB]) {
      await t.asUser(owner(), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 100000, 'test', NULL)`, [item, loc]));
    }
  }
  async function order10() {
    const order = await val<string>(L.as('ventes'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
      L.p.customer, JSON.stringify([{ item_id: item, description: 'Planche', unit_id: L.cat.piece, qty: 10, unit_price_centimes: 20000, vat_rate_bp: 2000 }]),
    ]);
    const ol = (await admin<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1', [order]))[0]!.id;
    return { order, ol };
  }
  async function deliver5(order: string, ol: string, location: string) {
    const dn = await val<string>(L.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
      L.p.customer, JSON.stringify([{ sales_order_line_id: ol, item_id: item, qty: 5 }]), order, location,
    ]);
    await t.asUser(L.as('ventes'), (q) => q('SELECT app.post_delivery_note($1)', [dn]));
    const dnl = (await admin<{ id: string }>('SELECT id::text FROM delivery_note_lines WHERE delivery_note_id = $1', [dn]))[0]!.id;
    return { dn, dnl };
  }
  async function orderInvoice(order: string, ol: string, qty: number) {
    const inv = await createInvoice(t, L.as('office'), L.p.customer,
      [{ item_id: item, sales_order_line_id: ol, description: 'Planche', unit_id: L.cat.piece, qty, unit_price_centimes: 20000, vat_rate_bp: 2000 }],
      null, order);
    await approveInvoiceText(t, L, inv);
    await postInvoice(t, L.as('office'), inv);
    const line = (await admin<{ id: string; d: string | null }>('SELECT id::text, delivery_note_line_id::text AS d FROM invoice_lines WHERE invoice_id = $1', [inv]))[0]!;
    expect(line.d).toBeNull(); // the order-line path (no note line on the invoice)
    return { inv, line: line.id };
  }
  async function creditReturn(inv: string, line: string, qty: number) {
    const cn = await val<string>(L.as('office'), 'SELECT app.create_credit_note_once($1, $2, $3::jsonb, NULL, $4::jsonb)::text AS v', [
      uuid(), inv, JSON.stringify([{ invoice_line_id: line, qty, return_to: 'stock' }]), '[]',
    ]);
    await t.asUser(L.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]));
    return admin<{ loc: string; q: string }>(
      `SELECT m.location_id::text AS loc, m.qty_base::text AS q FROM stock_movements m JOIN invoice_lines l ON l.id = m.source_id
        WHERE m.source_type = 'invoice_line' AND m.movement_type = 'customer_return' AND l.invoice_id = $1`, [cn]);
  }
  const levels = async () => [await levelOf(t, item, L.cat.warehouse), await levelOf(t, item, storeB)];

  it('scenario A: BL2 (store B) fully back by a bon de retour -> the credit note returns into the warehouse, store B untouched', async () => {
    await freshItem();
    const { order, ol } = await order10();
    await deliver5(order, ol, L.cat.warehouse);
    const dn2 = await deliver5(order, ol, storeB);
    const br = await val<string>(L.as('ventes'), 'SELECT app.create_delivery_return($1, $2::jsonb, $3, NULL, $4, NULL)::text AS v', [
      dn2.dn, JSON.stringify([{ delivery_note_line_id: dn2.dnl, qty: 5 }]), 'refus', storeB,
    ]);
    await t.asUser(L.as('ventes'), (q) => q('SELECT app.post_delivery_return($1)', [br]));
    expect(await levels()).toEqual(['5.000', '10.000']);

    const { inv, line } = await orderInvoice(order, ol, 5);
    expect(await creditReturn(inv, line, 5)).toEqual([{ loc: L.cat.warehouse, q: '5.000' }]);
    expect(await levels()).toEqual(['10.000', '10.000']);
    await expectStockInvariants(t, L.co.companyId);
  });

  it('scenario B: CN1 returns 5 into store B (latest delivery), CN2 returns the other 5 into the warehouse', async () => {
    await freshItem();
    const { order, ol } = await order10();
    await deliver5(order, ol, L.cat.warehouse);
    await deliver5(order, ol, storeB);
    expect(await levels()).toEqual(['5.000', '5.000']);
    const { inv, line } = await orderInvoice(order, ol, 10);

    expect(await creditReturn(inv, line, 5)).toEqual([{ loc: storeB, q: '5.000' }]);
    expect(await levels()).toEqual(['5.000', '10.000']);
    expect(await creditReturn(inv, line, 5)).toEqual([{ loc: L.cat.warehouse, q: '5.000' }]);
    expect(await levels()).toEqual(['10.000', '10.000']);
    await expectStockInvariants(t, L.co.companyId);
  });

  it('two order invoices on one order line share the deliveries: the second invoice credit note sees the first one return', async () => {
    await freshItem();
    const { order, ol } = await order10();
    await deliver5(order, ol, L.cat.warehouse);
    await deliver5(order, ol, storeB);
    const a = await orderInvoice(order, ol, 5);
    const b = await orderInvoice(order, ol, 5);
    expect(await creditReturn(a.inv, a.line, 5)).toEqual([{ loc: storeB, q: '5.000' }]);
    expect(await creditReturn(b.inv, b.line, 5)).toEqual([{ loc: L.cat.warehouse, q: '5.000' }]);
    expect(await levels()).toEqual(['10.000', '10.000']);
    await expectStockInvariants(t, L.co.companyId);
  });

  /** BL1 5 from the warehouse, BL2 5 from store B, then a bon de retour of all of BL2 (return_to, into `into`). */
  async function scenarioAReturn(returnTo: 'stock' | 'damaged', into: string) {
    await freshItem();
    const { order, ol } = await order10();
    await deliver5(order, ol, L.cat.warehouse);
    const dn2 = await deliver5(order, ol, storeB);
    const br = await val<string>(L.as('ventes'), 'SELECT app.create_delivery_return($1, $2::jsonb, $3, NULL, $4, NULL)::text AS v', [
      dn2.dn, JSON.stringify([{ delivery_note_line_id: dn2.dnl, qty: 5, return_to: returnTo }]), 'refus', into,
    ]);
    await t.asUser(L.as('ventes'), (q) => q('SELECT app.post_delivery_return($1)', [br]));
    return orderInvoice(order, ol, 5);
  }

  it('Fable review: BL2 returned into the DAMAGED store still closes BL2 -> the credit note returns into the warehouse, store B unchanged', async () => {
    const damaged = (await admin<{ id: string }>(
      `SELECT id::text FROM locations WHERE company_id = $1 AND kind = 'damaged' AND active ORDER BY created_at LIMIT 1`, [L.co.companyId]))[0]!.id;
    const { inv, line } = await scenarioAReturn('damaged', storeB);
    expect(await levels()).toEqual(['5.000', '5.000']);
    expect(await levelOf(t, item, damaged)).toBe('5.000');
    expect(await creditReturn(inv, line, 5)).toEqual([{ loc: L.cat.warehouse, q: '5.000' }]);
    expect(await levels()).toEqual(['10.000', '5.000']);
    await expectStockInvariants(t, L.co.companyId);
  });

  it('Fable review: BL2 (left from store B) returned INTO the warehouse counts against store B, the store its note left from', async () => {
    // Lead rule: a bon de retour closes the delivery of the store its delivery note left from, wherever it lands.
    // So store B has nothing out any more (5 left, 5 back by the return) and the warehouse still has its 5 out:
    // the credit note returns into the warehouse (which also got BL2's goods: 10 - 5 + 5 + 5 = 15), B stays at 5.
    const { inv, line } = await scenarioAReturn('stock', L.cat.warehouse);
    expect(await levels()).toEqual(['10.000', '5.000']);
    expect(await creditReturn(inv, line, 5)).toEqual([{ loc: L.cat.warehouse, q: '5.000' }]);
    expect(await levels()).toEqual(['15.000', '5.000']);
    await expectStockInvariants(t, L.co.companyId);
  });

  it('lot-tracked: same lot in both stores, BL2 (store B) back by a bon de retour -> the credit note (no lot chosen) returns that lot into the warehouse', async () => {
    n += 1;
    item = await makeLotItem(t, L, `COLLE-${n}`);
    const lot = (await admin<{ id: string }>(
      `INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, $3, app.today() + 60) RETURNING id::text AS id`,
      [L.co.companyId, item, `COL-${n}`]))[0]!.id;
    for (const loc of [L.cat.warehouse, storeB]) {
      await t.asUser(owner(), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'receipt', 10, 100000, 'test', NULL)`, [item, loc, lot]));
    }
    const { order, ol } = await order10();
    await deliver5(order, ol, L.cat.warehouse);
    const dn2 = await deliver5(order, ol, storeB);
    const br = await val<string>(L.as('ventes'), 'SELECT app.create_delivery_return($1, $2::jsonb, $3, NULL, $4, NULL)::text AS v', [
      dn2.dn, JSON.stringify([{ delivery_note_line_id: dn2.dnl, qty: 5, batch_id: lot }]), 'refus', storeB,
    ]);
    await t.asUser(L.as('ventes'), (q) => q('SELECT app.post_delivery_return($1)', [br]));
    const { inv, line } = await orderInvoice(order, ol, 5);
    const cn = await val<string>(L.as('office'), 'SELECT app.create_credit_note_once($1, $2, $3::jsonb, NULL, $4::jsonb)::text AS v', [
      uuid(), inv, JSON.stringify([{ invoice_line_id: line, qty: 5, return_to: 'stock' }]), '[]',
    ]);
    await t.asUser(L.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]));
    expect(await admin<{ loc: string; b: string; q: string }>(
      `SELECT m.location_id::text AS loc, m.batch_id::text AS b, m.qty_base::text AS q FROM stock_movements m JOIN invoice_lines l ON l.id = m.source_id
        WHERE m.source_type = 'invoice_line' AND m.movement_type = 'customer_return' AND l.invoice_id = $1`, [cn])).toEqual([{ loc: L.cat.warehouse, b: lot, q: '5.000' }]);
    expect([await levelOf(t, item, L.cat.warehouse, lot), await levelOf(t, item, storeB, lot)]).toEqual(['10.000', '10.000']);
    await expectStockInvariants(t, L.co.companyId);
  });

  it('note-based invoice (one line per delivery note): each line returns into its own note store; an earlier credit note on the line leaves the rest there', async () => {
    await freshItem();
    const { order, ol } = await order10();
    const dn1 = await deliver5(order, ol, L.cat.warehouse);
    const dn2 = await deliver5(order, ol, storeB);
    const inv = await val<string>(L.as('ventes'), 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [[dn1.dn, dn2.dn]]);
    await approveInvoiceText(t, L, inv);
    await postInvoice(t, L.as('office'), inv);
    const byNote = new Map((await admin<{ id: string; d: string }>(
      'SELECT id::text, delivery_note_line_id::text AS d FROM invoice_lines WHERE invoice_id = $1', [inv])).map((r) => [r.d, r.id]));
    expect(byNote.size).toBe(2);
    expect(await levels()).toEqual(['5.000', '5.000']);
    expect(await creditReturn(inv, byNote.get(dn2.dnl)!, 3)).toEqual([{ loc: storeB, q: '3.000' }]);
    expect(await creditReturn(inv, byNote.get(dn2.dnl)!, 2)).toEqual([{ loc: storeB, q: '2.000' }]);
    expect(await creditReturn(inv, byNote.get(dn1.dnl)!, 5)).toEqual([{ loc: L.cat.warehouse, q: '5.000' }]);
    expect(await levels()).toEqual(['10.000', '10.000']);
    await expectStockInvariants(t, L.co.companyId);
  });
});

describe('#153 credit_notes.create replay: the lots are in the fingerprint', () => {
  let oil = '';
  let lotA = '';
  let lotB = '';
  let n = 0;

  const batch = async (number: string, days: number) =>
    (await admin<{ id: string }>(
      `INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, $3, app.today() + $4::int) RETURNING id::text AS id`,
      [L.co.companyId, oil, number, days],
    ))[0]!.id;
  const create = (e: string, inv: string, lns: object[], batches: object[] | null) =>
    val<string>(L.as('office'), 'SELECT app.create_credit_note_once($1, $2, $3::jsonb, NULL, $4::jsonb)::text AS v', [
      e, inv, JSON.stringify(lns), batches === null ? null : JSON.stringify(batches),
    ]);
  const lotOf = async (cn: string) => (await admin<{ b: string | null }>('SELECT return_batch_id::text AS b FROM invoice_lines WHERE invoice_id = $1', [cn]))[0]!.b;
  const creditNotesOf = async (inv: string) =>
    Number((await admin<{ c: string }>(`SELECT count(*)::text AS c FROM invoices WHERE corrects_invoice_id = $1 AND kind = 'credit_note'`, [inv]))[0]!.c);
  async function counterSale() {
    n += 1;
    const inv = await createInvoice(t, L.as('office'), L.p.customer, [{ item_id: oil, qty: 2, unit_price_centimes: 6000, vat_rate_bp: 2000 }]);
    await approveInvoiceText(t, L, inv);
    await postInvoice(t, L.as('office'), inv, L.cat.warehouse);
    const line = (await admin<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv]))[0]!.id;
    return { inv, line };
  }

  beforeAll(async () => {
    oil = await makeLotItem(t, L, 'HUILE-0911');
    lotA = await batch('H911-A', 40);
    lotB = await batch('H911-B', 90);
    await t.asUser(owner(), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'receipt', 20, 20000, 'test', NULL)`, [oil, L.cat.warehouse, lotA]));
  });

  it('identical replay -> the same id, one credit note, the lot unchanged (draft and posted)', async () => {
    const { inv, line } = await counterSale();
    const e = uuid();
    const lns = [{ invoice_line_id: line, qty: 1, return_to: 'stock' }];
    const cn = await create(e, inv, lns, [{ invoice_line_id: line, batch_id: lotA }]);
    expect(await lotOf(cn)).toBe(lotA);
    expect(await create(e, inv, lns, [{ invoice_line_id: line, batch_id: lotA }])).toBe(cn);
    expect(await creditNotesOf(inv)).toBe(1);
    await t.asUser(L.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]));
    expect(await create(e, inv, lns, [{ invoice_line_id: line, batch_id: lotA }])).toBe(cn);
    expect(await lotOf(cn)).toBe(lotA);
    // no lots: [] and null are the same request
    const e2 = uuid();
    const plain = await create(e2, inv, [{ invoice_line_id: line, qty: 1 }], []);
    expect(await create(e2, inv, [{ invoice_line_id: line, qty: 1 }], null)).toBe(plain);
  });

  it('same event id with other lots, without the lots, or with lots added -> invalid_event, nothing written', async () => {
    const { inv, line } = await counterSale();
    const lns = [{ invoice_line_id: line, qty: 1, return_to: 'stock' }];
    const e = uuid();
    const cn = await create(e, inv, lns, [{ invoice_line_id: line, batch_id: lotA }]);
    await expect(create(e, inv, lns, [{ invoice_line_id: line, batch_id: lotB }])).rejects.toThrow('invalid_event');
    await expect(create(e, inv, lns, [])).rejects.toThrow('invalid_event');
    expect(await lotOf(cn)).toBe(lotA);
    expect(await creditNotesOf(inv)).toBe(1);
    // the draft posts into the lot of the first request
    await t.asUser(L.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]));
    expect((await admin<{ b: string }>(
      `SELECT m.batch_id::text AS b FROM stock_movements m JOIN invoice_lines l ON l.id = m.source_id
        WHERE m.source_type = 'invoice_line' AND m.movement_type = 'customer_return' AND l.invoice_id = $1`, [cn]))).toEqual([{ b: lotA }]);
    await expect(create(e, inv, lns, [{ invoice_line_id: line, batch_id: lotB }])).rejects.toThrow('invalid_event');

    const e2 = uuid();
    const cn2 = await create(e2, inv, lns, []);
    await expect(create(e2, inv, lns, [{ invoice_line_id: line, batch_id: lotB }])).rejects.toThrow('invalid_event');
    expect(await lotOf(cn2)).toBeNull();
  });

  it('an event recorded by the 0047 create (no lots) still replays through the new one; rights; a bad lot rolls the create back', async () => {
    const { inv, line } = await counterSale();
    const lns = [{ invoice_line_id: line, qty: 1, return_to: 'stock' }];
    const e = uuid();
    const old = await val<string>(L.as('office'), 'SELECT app.create_credit_note_once($1, $2, $3::jsonb, NULL)::text AS v', [e, inv, JSON.stringify(lns)]);
    expect(await create(e, inv, lns, [])).toBe(old);
    await expect(t.asUser(L.as('worker'), (q) => q('SELECT app.create_credit_note_once($1, $2, $3::jsonb, NULL, $4::jsonb)', [uuid(), inv, JSON.stringify(lns), '[]'])))
      .rejects.toThrow('forbidden_role');
    const salt = await makeLotItem(t, L, 'SEL-0911');
    const foreign = (await admin<{ id: string }>(
      `INSERT INTO batches (company_id, item_id, batch_number) VALUES ($1, $2, 'SEL-911') RETURNING id::text AS id`, [L.co.companyId, salt]))[0]!.id;
    const before = await creditNotesOf(inv);
    const e3 = uuid();
    await expect(create(e3, inv, lns, [{ invoice_line_id: line, batch_id: foreign }])).rejects.toThrow('invalid_event');
    expect(await creditNotesOf(inv)).toBe(before);
    // the failed event is not recorded: the same id with good content goes through
    const ok = await create(e3, inv, lns, [{ invoice_line_id: line, batch_id: lotA }]);
    expect(await lotOf(ok)).toBe(lotA);
  });
});
