// 0732 (GA-03, trade swarm 2026-11-26): receiving more than what is still open on an order line needs an explicit
// yes (app.post_receipt_once(event, receipt, p_confirm_over)). Without it -> over_receipt_unconfirmed, nothing
// posted, no stock, no event row; with it -> posted, the 0053 history note written once (a replay writes nothing).
// Open = ordered - posted receipts of that order line, in base units. No hard block, no tolerance.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, type Role, type SeededCatalog, type SeededCompany, type SeededPartners } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

interface Co {
  co: SeededCompany;
  cat: SeededCatalog;
  p: SeededPartners;
  as: (role: Role) => UserCtx;
}

let n = 0;
async function fresh(): Promise<Co> {
  n += 1;
  const co = await seedCompany(t, `Grossiste O${n}`);
  const cat = await seedCatalog(t, co.companyId);
  const p = await seedPartners(t, co);
  return { co, cat, p, as: (role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId }) };
}

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

/** A sent order of one line: `qty` of `item` in `unit`, 12,00 DH TTC per unit. */
async function order(c: Co, item: string, unit: string, qty: number): Promise<{ po: string; line: string }> {
  const admin = c.as('admin');
  const po = await val<string>(admin, 'SELECT app.create_purchase_order($1, $2::jsonb)::text AS v', [
    c.p.supplier,
    JSON.stringify([{ item_id: item, unit_id: unit, qty, line_total_centimes: 1200 * qty, vat_centimes: 200 * qty }]),
  ]);
  await val<number>(admin, 'SELECT app.send_purchase_order($1) AS v', [po]);
  const rows = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM purchase_order_lines WHERE purchase_order_id = $1', [po]));
  return { po, line: rows[0]!.id };
}

const draft = (c: Co, po: string, lines: object[]): Promise<string> =>
  val<string>(c.as('admin'), `SELECT app.draft_receipt($1, $2, NULL, NULL, $3::jsonb, $4)::text AS v`, [crypto.randomUUID(), c.p.supplier, JSON.stringify(lines), po]);

const post = (c: Co, event: string, receipt: string, yes?: boolean): Promise<number> =>
  yes === undefined
    ? val<number>(c.as('admin'), 'SELECT app.post_receipt_once($1, $2) AS v', [event, receipt])
    : val<number>(c.as('admin'), 'SELECT app.post_receipt_once($1, $2, $3) AS v', [event, receipt, yes]);

async function state(receipt: string): Promise<{ status: string; number: number | null }> {
  const rows = await t.asAdmin((q) => q<{ status: string; number: number | null }>('SELECT status::text, number FROM receipts WHERE id = $1', [receipt]));
  return rows[0]!;
}
async function stock(item: string): Promise<string> {
  const rows = await t.asAdmin((q) => q<{ q: string }>('SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1', [item]));
  return rows[0]!.q;
}
async function events(event: string): Promise<number> {
  const rows = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM client_events WHERE client_event_id = $1', [event]));
  return rows[0]!.n;
}
async function notes(receipt: string): Promise<string[]> {
  const rows = await t.asAdmin((q) => q<{ body: string }>(`SELECT body FROM record_notes WHERE record_type = 'receipt' AND record_id = $1 ORDER BY created_at`, [receipt]));
  return rows.map((r) => r.body);
}
async function remaining(c: Co, po: string): Promise<{ received: string; remaining: string }> {
  const rows = await t.asUser(c.as('admin'), (q) =>
    q<{ received: string; remaining: string }>('SELECT received_qty_base::text AS received, remaining_qty_base::text AS remaining FROM app.po_remaining($1)', [po]),
  );
  return rows[0]!;
}

describe('0732 over-receipt needs a yes', () => {
  it('60 ordered, 999 received: refused without the yes (nothing posted, no stock, no event); accepted with it, one note, replay safe', async () => {
    const c = await fresh();
    const { po, line } = await order(c, c.cat.wood, c.cat.piece, 60);
    const r = await draft(c, po, [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 999, po_line_id: line }]);

    const ev = crypto.randomUUID();
    await expect(post(c, ev, r, false)).rejects.toThrow('over_receipt_unconfirmed');
    await expect(post(c, ev, r)).rejects.toThrow('over_receipt_unconfirmed'); // the old 2-argument call: the same refusal
    await expect(post(c, ev, r, null as unknown as boolean)).rejects.toThrow('over_receipt_unconfirmed');
    expect(await state(r)).toEqual({ status: 'draft', number: null });
    expect(await stock(c.cat.wood)).toBe('0');
    expect(await events(ev)).toBe(0);
    expect(await notes(r)).toEqual([]);

    // the same event id comes back with the yes: it is the one event
    const number = await post(c, ev, r, true);
    expect(number).toBeGreaterThan(0);
    expect(await state(r)).toEqual({ status: 'posted', number });
    expect(await stock(c.cat.wood)).toBe('999.000');
    expect(await events(ev)).toBe(1);
    expect(await notes(r)).toEqual(['Reçu au-delà de la commande : WOOD +939 (commandé 60)']);
    expect(await remaining(c, po)).toEqual({ received: '999.000', remaining: '-939.000' }); // po_remaining unchanged: the clamp is the read's

    // replays (with or without the yes) answer the same number, write no second note, move no more stock
    expect(await post(c, ev, r, true)).toBe(number);
    expect(await post(c, ev, r, false)).toBe(number);
    expect(await post(c, ev, r)).toBe(number);
    expect(await notes(r)).toHaveLength(1);
    expect(await stock(c.cat.wood)).toBe('999.000');
    // a new event on the posted receipt: already_decided as before (the check is for drafts only)
    await expect(post(c, crypto.randomUUID(), r, false)).rejects.toThrow('already_decided');
  });

  it('60 ordered, 40 already posted: 20 needs no yes, 21 does; exact and under receipts unchanged', async () => {
    const c = await fresh();
    const { po, line } = await order(c, c.cat.wood, c.cat.piece, 60);
    const wood = (qty: number) => [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty, po_line_id: line }];
    const under = await draft(c, po, wood(40));
    await post(c, crypto.randomUUID(), under); // under: no yes, 2-argument call
    expect(await notes(under)).toEqual([]);

    const r21 = await draft(c, po, wood(21));
    await expect(post(c, crypto.randomUUID(), r21, false)).rejects.toThrow('over_receipt_unconfirmed');
    const r20 = await draft(c, po, wood(20));
    await post(c, crypto.randomUUID(), r20, false); // exactly what is left
    expect(await notes(r20)).toEqual([]);
    expect(await remaining(c, po)).toEqual({ received: '60.000', remaining: '0.000' });
    // now anything more is over: the 21 still needs the yes, then is noted with its full excess
    await expect(post(c, crypto.randomUUID(), r21, false)).rejects.toThrow('over_receipt_unconfirmed');
    await post(c, crypto.randomUUID(), r21, true);
    expect(await notes(r21)).toEqual(['Reçu au-delà de la commande : WOOD +21 (commandé 60)']);
  });

  it('two lines on the same order line are added up; a line without an order line never needs the yes', async () => {
    const c = await fresh();
    const { po, line } = await order(c, c.cat.wood, c.cat.piece, 10);
    const r = await draft(c, po, [
      { item_id: c.cat.wood, unit_id: c.cat.piece, qty: 6, po_line_id: line },
      { item_id: c.cat.wood, unit_id: c.cat.piece, qty: 6, po_line_id: line },
    ]);
    await expect(post(c, crypto.randomUUID(), r, false)).rejects.toThrow('over_receipt_unconfirmed');
    // the question's figures: one row per order line (receipts.get reads the same sum)
    const rows = await t.asUser(c.as('admin'), (q) =>
      q<{ ordered: string; received: string; here: string; over: string }>(
        'SELECT ordered_qty_base::text AS ordered, received_qty_base::text AS received, receipt_qty_base::text AS here, over_qty_base::text AS over FROM app.receipt_po_lines($1)',
        [r],
      ),
    );
    expect(rows).toEqual([{ ordered: '10.000', received: '0.000', here: '12.000', over: '2.000' }]);

    const free = await val<string>(c.as('admin'), `SELECT app.draft_receipt($1, $2, NULL, NULL, $3::jsonb, NULL)::text AS v`, [
      crypto.randomUUID(),
      c.p.supplier,
      JSON.stringify([{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 500 }]),
    ]);
    await t.asUser(c.as('admin'), (q) =>
      q('SELECT app.update_receipt_draft($1, $2::jsonb, $3::jsonb)', [free, '{}', JSON.stringify([{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 500, line_total_centimes: 6000, vat_centimes: 1000 }])]),
    );
    expect(await post(c, crypto.randomUUID(), free, false)).toBeGreaterThan(0);
    // the other draft of the order (12, never posted) does not count: 10 on 10 open needs no yes
    const mixed = await draft(c, po, [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 10, po_line_id: line }]);
    expect(await post(c, crypto.randomUUID(), mixed, false)).toBeGreaterThan(0);
  });

  it('S1: 60 ordered received as two lots of 40: refused without the yes; the note says +20 once (per order line)', async () => {
    const c = await fresh();
    const { po, line } = await order(c, c.cat.wood, c.cat.piece, 60);
    const r = await draft(c, po, [
      { item_id: c.cat.wood, unit_id: c.cat.piece, qty: 40, po_line_id: line },
      { item_id: c.cat.wood, unit_id: c.cat.piece, qty: 40, po_line_id: line },
    ]);
    await expect(post(c, crypto.randomUUID(), r, false)).rejects.toThrow('over_receipt_unconfirmed');
    await post(c, crypto.randomUUID(), r, true);
    expect(await notes(r)).toEqual(['Reçu au-delà de la commande : WOOD +20 (commandé 60)']);
    expect(await stock(c.cat.wood)).toBe('80.000');
  });

  it('S2: the base quantity is computed at posting, not read from the draft (50 cartons typed before carton = 20 existed)', async () => {
    const c = await fresh();
    const { po, line } = await order(c, c.cat.wood, c.cat.piece, 60);
    // WOOD has no box conversion yet: the draft keeps unit and quantity, qty_base NULL
    const r = await draft(c, po, [{ item_id: c.cat.wood, unit_id: c.cat.box, qty: 50, po_line_id: line }]);
    const kept = await t.asAdmin((q) => q<{ b: string | null }>('SELECT qty_base::text AS b FROM receipt_lines WHERE receipt_id = $1', [r]));
    expect(kept).toEqual([{ b: null }]);
    // the read does not fail on a line it cannot convert
    const before = await t.asUser(c.as('admin'), (q) => q<{ here: string; over: string }>('SELECT receipt_qty_base::text AS here, over_qty_base::text AS over FROM app.receipt_po_lines($1)', [r]));
    expect(before).toEqual([{ here: '0.000', over: '0.000' }]);
    await t.asAdmin((q) => q('INSERT INTO item_unit_conversions (company_id, item_id, unit_id, factor_to_base) VALUES ($1, $2, $3, 20)', [c.co.companyId, c.cat.wood, c.cat.box]));
    // 50 x 20 = 1000 on 60 ordered: refused without the yes (qty_base is still NULL on the draft)
    await expect(post(c, crypto.randomUUID(), r, false)).rejects.toThrow('over_receipt_unconfirmed');
    expect(await state(r)).toEqual({ status: 'draft', number: null });
    await post(c, crypto.randomUUID(), r, true);
    expect(await stock(c.cat.wood)).toBe('1000.000');
    expect(await notes(r)).toEqual(['Reçu au-delà de la commande : WOOD +940 (commandé 60)']);
  });

  it('S3: a second post of the same draft (another event) answers already_decided and moves nothing more', async () => {
    const c = await fresh();
    const { po, line } = await order(c, c.cat.wood, c.cat.piece, 10);
    const r = await draft(c, po, [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 10, po_line_id: line }]);
    await post(c, crypto.randomUUID(), r, false);
    await expect(post(c, crypto.randomUUID(), r, true)).rejects.toThrow('already_decided');
    await expect(post(c, crypto.randomUUID(), r, false)).rejects.toThrow('already_decided');
    expect(await stock(c.cat.wood)).toBe('10.000');
  });

  it('a line in another unit is compared in base units (1 box = 100 pieces)', async () => {
    const c = await fresh();
    const { po, line } = await order(c, c.cat.screw, c.cat.piece, 250);
    const boxes = (qty: number) => [{ item_id: c.cat.screw, unit_id: c.cat.box, qty, po_line_id: line }];
    const two = await draft(c, po, boxes(2)); // 200 of 250
    expect(await post(c, crypto.randomUUID(), two, false)).toBeGreaterThan(0);
    const one = await draft(c, po, boxes(1)); // 100 on 50 left
    await expect(post(c, crypto.randomUUID(), one, false)).rejects.toThrow('over_receipt_unconfirmed');
    await post(c, crypto.randomUUID(), one, true);
    expect(await notes(one)).toEqual(['Reçu au-delà de la commande : SCREW +50 (commandé 250)']);
  });

  it('the yes needs the same right as posting (purchases.post)', async () => {
    const c = await fresh();
    const { po, line } = await order(c, c.cat.wood, c.cat.piece, 1);
    const r = await draft(c, po, [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 5, po_line_id: line }]);
    await expect(t.asUser(c.as('office'), (q) => q('SELECT app.post_receipt_once($1, $2, true)', [crypto.randomUUID(), r]))).rejects.toThrow('forbidden_role');
    expect(await state(r)).toEqual({ status: 'draft', number: null });
  });
  it('N2 (0758): after a supplier return, a replacement of the returned quantity needs no yes; one more does', async () => {
    const c = await fresh();
    const { po, line } = await order(c, c.cat.wood, c.cat.piece, 60);
    const wood = (qty: number) => [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty, po_line_id: line }];
    const first = await draft(c, po, wood(60));
    await post(c, crypto.randomUUID(), first, false);
    const rl = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM receipt_lines WHERE receipt_id = $1', [first])))[0]!.id;

    // before any return: 60 on 60 received, one more is over (unchanged)
    const extra = await draft(c, po, wood(1));
    await expect(post(c, crypto.randomUUID(), extra, false)).rejects.toThrow('over_receipt_unconfirmed');

    // 20 sent back: 60 - 20 = 40 held, 20 open again
    const ret = await val<string>(c.as('admin'), 'SELECT app.supplier_return_create_once($1, $2, NULL, $3::jsonb, NULL)::text AS v', [
      crypto.randomUUID(), first, JSON.stringify([{ receipt_line_id: rl, qty_base: 20 }]),
    ]);
    await val<number>(c.as('admin'), 'SELECT app.supplier_return_post_once($1, $2) AS v', [crypto.randomUUID(), ret]);
    expect(await stock(c.cat.wood)).toBe('40.000');

    const over = await draft(c, po, wood(21));
    await expect(post(c, crypto.randomUUID(), over, false)).rejects.toThrow('over_receipt_unconfirmed'); // 40 + 21 = 61 on 60
    const rows = await t.asUser(c.as('admin'), (q) =>
      q<{ received: string; over: string }>('SELECT received_qty_base::text AS received, over_qty_base::text AS over FROM app.receipt_po_lines($1)', [over]));
    expect(rows).toEqual([{ received: '40.000', over: '1.000' }]);

    const replacement = await draft(c, po, wood(20));
    expect(await post(c, crypto.randomUUID(), replacement, false)).toBeGreaterThan(0); // no yes, no note
    expect(await notes(replacement)).toEqual([]);
    expect(await stock(c.cat.wood)).toBe('60.000');
    // and now the order is full again: anything more is a real over-receipt
    await expect(post(c, crypto.randomUUID(), extra, false)).rejects.toThrow('over_receipt_unconfirmed');
  });
});
