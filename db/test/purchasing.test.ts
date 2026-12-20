// Plan 3 Task 7: buying — purchase orders and receipts.
//   PO: draft -> sent (numbered) -> closed / cancelled. Posts nothing.
//   Receipt: a shop phone drafts it (photo, items, quantities, NO price); purchases.post posts it:
//   one `receipt` movement per line (TTC line total + the VAT part as printed; the ledger value
//   follows the company basis), source 'receipt_line', never a project (D2); number at posting.
//   A line without its own price takes its PO line's price pro rata. cancel_receipt mirrors every
//   movement.
// Basis ttc unless said. Each block uses its own company.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, type Role, type SeededCatalog, type SeededCompany, type SeededPartners } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { useSeedCostBasis } from '../src/seed.js';

// S4: new companies are 'ht' (0727). This suite models an outside-VAT company, stock valued TTC: its pinned
// numbers include the VAT, so it seeds 'ttc' explicitly (the HT behaviour is in cost-basis-default.test.ts).
useSeedCostBasis('ttc');

let t: TestDb;
let B: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  B = await seedCompany(t, 'Atelier B');
  await seedCatalog(t, B.companyId);
  await seedPartners(t, B);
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
async function fresh(basis: 'ttc' | 'ht' = 'ttc'): Promise<Co> {
  n += 1;
  const co = await seedCompany(t, `Atelier P${n}`);
  const cat = await seedCatalog(t, co.companyId);
  const p = await seedPartners(t, co);
  const as = (role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
  if (basis === 'ht') await t.asUser(as('owner'), (q) => q(`SELECT app.set_company_cost_basis('ht')`));
  return { co, cat, p, as };
}

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

const createPo = (c: UserCtx, supplier: string, lines: object[]): Promise<string> =>
  val<string>(c, 'SELECT app.create_purchase_order($1, $2::jsonb)::text AS v', [supplier, JSON.stringify(lines)]);

const sendPo = (c: UserCtx, po: string): Promise<number> => val<number>(c, 'SELECT app.send_purchase_order($1) AS v', [po]);

async function poLines(po: string): Promise<string[]> {
  const rows = await t.asAdmin((q) =>
    q<{ id: string }>('SELECT id::text FROM purchase_order_lines WHERE purchase_order_id = $1 ORDER BY position', [po]),
  );
  return rows.map((r) => r.id);
}

const draft = (c: UserCtx, event: string, supplier: string | null, lines: object[], po: string | null = null): Promise<string> =>
  val<string>(c, `SELECT app.draft_receipt($1, $2, 'test/bl.jpg', NULL, $3::jsonb, $4)::text AS v`, [
    event,
    supplier,
    JSON.stringify(lines),
    po,
  ]);

const updateDraft = (c: UserCtx, id: string, header: object, lines: object[] | null): Promise<unknown> =>
  t.asUser(c, (q) =>
    q('SELECT app.update_receipt_draft($1, $2::jsonb, $3::jsonb)', [id, JSON.stringify(header), lines === null ? null : JSON.stringify(lines)]),
  );

const postReceipt = (c: UserCtx, id: string): Promise<number> => val<number>(c, 'SELECT app.post_receipt($1) AS v', [id]);

interface Move {
  type: string;
  qty: string;
  value: number;
  vat: number;
  source_type: string;
  project: string | null;
  batch: string | null;
}
async function movesOf(receipt: string): Promise<Move[]> {
  const rows = await t.asAdmin((q) =>
    q<Omit<Move, 'value' | 'vat'> & { value: string; vat: string }>(
      `SELECT m.movement_type::text AS type, m.qty_base::text AS qty, m.value_centimes::text AS value,
              m.vat_centimes::text AS vat, m.source_type, m.project_id::text AS project, m.batch_id::text AS batch
         FROM stock_movements m JOIN receipt_lines l ON l.id = m.source_id
        WHERE l.receipt_id = $1 ORDER BY m.seq`,
      [receipt],
    ),
  );
  return rows.map((r) => ({ ...r, value: Number(r.value), vat: Number(r.vat) }));
}

async function level(item: string, location: string): Promise<string> {
  const rows = await t.asAdmin((q) =>
    q<{ qty: string }>(`SELECT coalesce(sum(qty_base), 0)::text AS qty FROM stock_levels WHERE item_id = $1 AND location_id = $2`, [
      item,
      location,
    ]),
  );
  return rows[0]!.qty;
}

async function header(id: string): Promise<{ status: string; number: number | null; year: number | null; needs_check: boolean; check_reason: string | null }> {
  const rows = await t.asAdmin((q) =>
    q<{ status: string; number: number | null; year: number | null; needs_check: boolean; check_reason: string | null }>(
      'SELECT status::text, number, year, needs_check, check_reason FROM receipts WHERE id = $1',
      [id],
    ),
  );
  return rows[0]!;
}

async function thisYear(): Promise<number> {
  const rows = await t.asAdmin((q) => q<{ y: number }>('SELECT extract(year FROM app.today())::int AS y'));
  return rows[0]!.y;
}

const WOOD10 = (c: Co) => [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 10, line_total_centimes: 120000, vat_centimes: 20000 }];

describe('purchase orders', () => {
  it('create (WOOD 10, 120000 / VAT 20000) -> draft, no number; send -> 1, this year; then frozen', async () => {
    const c = await fresh();
    const po = await createPo(c.as('admin'), c.p.supplier, WOOD10(c));
    const h = await t.asAdmin((q) => q<{ status: string; number: number | null }>('SELECT status::text, number FROM purchase_orders WHERE id = $1', [po]));
    expect(h[0]).toEqual({ status: 'draft', number: null });
    expect(await sendPo(c.as('admin'), po)).toBe(1);
    const s = await t.asAdmin((q) =>
      q<{ status: string; number: number; year: number; order_date: string | null }>(
        'SELECT status::text, number, year, order_date::text FROM purchase_orders WHERE id = $1',
        [po],
      ),
    );
    expect(s[0]).toMatchObject({ status: 'sent', number: 1, year: await thisYear() });
    await expect(sendPo(c.as('admin'), po)).rejects.toThrow('already_decided');
    await expect(
      t.asUser(c.as('admin'), (q) => q('SELECT app.update_purchase_order($1, $2::jsonb, NULL)', [po, JSON.stringify(WOOD10(c))])),
    ).rejects.toThrow('invalid_transition');
    const asAppOwner = (sql: string, params: unknown[]): Promise<unknown> =>
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_owner');
        return q(sql, params);
      });
    await expect(asAppOwner('UPDATE purchase_order_lines SET qty = 1 WHERE purchase_order_id = $1', [po])).rejects.toThrow('immutable_row');
    await expect(asAppOwner('UPDATE purchase_orders SET supplier_id = supplier_id, number = 9 WHERE id = $1', [po])).rejects.toThrow(
      'immutable_row',
    );
    await t.asUser(c.as('admin'), (q) => q('SELECT app.close_purchase_order($1)', [po]));
    await expect(t.asUser(c.as('admin'), (q) => q('SELECT app.cancel_purchase_order($1)', [po]))).rejects.toThrow('invalid_transition');
  });

  it('soft removal is limited to a draft, replayable, company scoped and separate from a normal cancellation', async () => {
    const c = await fresh();
    const admin = c.as('admin');
    const draft = await createPo(admin, c.p.supplier, WOOD10(c));
    const sent = await createPo(admin, c.p.supplier, WOOD10(c));
    await sendPo(admin, sent);
    const remove = (who: UserCtx, id: string, event = crypto.randomUUID()) =>
      val<string>(who, 'SELECT app.cancel_purchase_order_once($1, $2, true) AS v', [event, id]);
    await expect(remove(c.as('office'), draft)).rejects.toThrow('forbidden_role');
    await expect(remove((await fresh()).as('owner'), draft)).rejects.toThrow('not_found');
    const event = crypto.randomUUID();
    expect(await remove(admin, draft, event)).toBe(draft);
    expect(await remove(admin, draft, event)).toBe(draft);
    await expect(remove(admin, draft)).rejects.toThrow('invalid_transition');
    await expect(val(admin, 'SELECT app.cancel_purchase_order_once($1, $2, false) AS v', [event, draft])).rejects.toThrow('invalid_event');
    await expect(remove(admin, sent)).rejects.toThrow('invalid_transition');
    expect(await val(admin, 'SELECT app.cancel_purchase_order_once($1, $2, false) AS v', [crypto.randomUUID(), sent])).toBe(sent);
  });

  it('bad lines: unknown key / price key missing VAT / VAT above total -> invalid_event / invalid_amount; empty PO cannot be sent', async () => {
    const c = await fresh();
    const admin = c.as('admin');
    await expect(createPo(admin, c.p.supplier, [{ ...WOOD10(c)[0], colour: 'red' }])).rejects.toThrow('invalid_event');
    await expect(createPo(admin, c.p.supplier, [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 1, line_total_centimes: 100 }])).rejects.toThrow(
      'invalid_event',
    );
    await expect(
      createPo(admin, c.p.supplier, [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 1, line_total_centimes: 100, vat_centimes: 101 }]),
    ).rejects.toThrow('invalid_amount');
    const empty = await createPo(admin, c.p.supplier, []);
    await expect(sendPo(admin, empty)).rejects.toThrow('empty_document');
    await t.asUser(admin, (q) => q('SELECT app.cancel_purchase_order($1)', [empty]));
    await expect(createPo(admin, B.companyId, [])).rejects.toThrow('not_found');
    await expect(createPo(c.as('office'), c.p.supplier, [])).rejects.toThrow('forbidden_role');
  });
});

describe('receipts against a PO (basis ttc)', () => {
  let c: Co;
  let po: string;
  let r1: string;
  const event = crypto.randomUUID();

  beforeAll(async () => {
    c = await fresh();
    po = await createPo(c.as('admin'), c.p.supplier, WOOD10(c));
    await sendPo(c.as('admin'), po);
  });

  it('warehouse drafts (photo, WOOD 6, the PO): draft, stock unchanged, idempotent; price key refused; cannot read or post', async () => {
    const wh = { ...c.as('magasin'), deviceId: c.co.deviceId };
    const [line] = await poLines(po);
    const lines = [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 6, po_line_id: line }];
    r1 = await draft(wh, event, c.p.supplier, lines, po);
    expect(await header(r1)).toMatchObject({ status: 'draft', number: null, needs_check: false });
    expect(await level(c.cat.wood, c.cat.warehouse)).toBe('0');
    expect(await draft(wh, event, c.p.supplier, lines, po)).toBe(r1);
    const count = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM receipts WHERE company_id = $1', [c.co.companyId]));
    expect(count[0]!.n).toBe(1);
    await expect(
      draft(wh, crypto.randomUUID(), c.p.supplier, [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 6, line_total_centimes: 72000 }]),
    ).rejects.toThrow('invalid_event');
    expect((await t.asUser(wh, (q) => q('SELECT id FROM receipts'))).length).toBe(0);
    expect((await t.asUser(wh, (q) => q('SELECT id FROM receipt_lines'))).length).toBe(0);
    await expect(postReceipt(wh, r1)).rejects.toThrow('forbidden_role');
    await expect(postReceipt(c.as('office'), r1)).rejects.toThrow('forbidden_role');
    await expect(postReceipt({ userId: B.userIds.admin, companyId: B.companyId }, r1)).rejects.toThrow('not_found');
  });

  it('a draft with unknown content is kept with needs_check, never refused', async () => {
    const wh = c.as('magasin');
    const r = await draft(wh, crypto.randomUUID(), B.companyId, [{ item_id: crypto.randomUUID(), qty: 2 }]);
    expect(await header(r)).toMatchObject({ status: 'draft', needs_check: true, check_reason: 'no_supplier' });
    await t.asUser(c.as('admin'), (q) => q(`SELECT app.cancel_receipt_once(gen_random_uuid(), $1, 'erreur')`, [r]));
  });

  it('admin posts -> number 1; receipt +6 / 72000 / VAT 12000, no project; po_remaining 4', async () => {
    expect(await postReceipt(c.as('admin'), r1)).toBe(1);
    expect(await header(r1)).toMatchObject({ status: 'posted', number: 1, year: await thisYear() });
    expect(await movesOf(r1)).toEqual([
      { type: 'receipt', qty: '6.000', value: 72000, vat: 12000, source_type: 'receipt_line', project: null, batch: null },
    ]);
    expect(await level(c.cat.wood, c.cat.warehouse)).toBe('6.000');
    const rem = await t.asUser(c.as('admin'), (q) =>
      q<{ ordered: string; received: string; remaining: string }>(
        'SELECT ordered_qty_base::text AS ordered, received_qty_base::text AS received, remaining_qty_base::text AS remaining FROM app.po_remaining($1)',
        [po],
      ),
    );
    expect(rem).toEqual([{ ordered: '10.000', received: '6.000', remaining: '4.000' }]);
    await expect(t.asUser(c.as('office'), (q) => q('SELECT * FROM app.po_remaining($1)', [po]))).rejects.toThrow('forbidden_role');
  });

  it('posted is immutable: update lines as app_owner -> immutable_row; post again -> already_decided', async () => {
    const asAppOwner = (sql: string): Promise<unknown> =>
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_owner');
        return q(sql, [r1]);
      });
    await expect(asAppOwner('UPDATE receipt_lines SET qty = 5 WHERE receipt_id = $1')).rejects.toThrow('immutable_row');
    await expect(asAppOwner(`UPDATE receipts SET supplier_ref = 'x' WHERE id = $1`)).rejects.toThrow('immutable_row');
    await expect(asAppOwner(`UPDATE receipts SET status = 'draft' WHERE id = $1`)).rejects.toThrow('immutable_row');
    await expect(asAppOwner('DELETE FROM receipt_lines WHERE receipt_id = $1')).rejects.toThrow('immutable_row');
    await expect(postReceipt(c.as('admin'), r1)).rejects.toThrow('already_decided');
    await expect(updateDraft(c.as('admin'), r1, { supplier_ref: 'x' }, null)).rejects.toThrow('already_decided');
  });

  it('second receipt, 4 WOOD typed at 50000 / VAT 8333 -> CMUP 12200, last purchase price 12500', async () => {
    const r2 = await draft(c.as('magasin'), crypto.randomUUID(), c.p.supplier, [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 4 }]);
    await updateDraft(c.as('admin'), r2, { supplier_ref: 'BL-2' }, [
      { item_id: c.cat.wood, unit_id: c.cat.piece, qty: 4, line_total_centimes: 50000, vat_centimes: 8333 },
    ]);
    expect(await postReceipt(c.as('admin'), r2)).toBe(2);
    expect(Number(await val<string>(c.as('owner'), 'SELECT cmup_centimes::text AS v FROM item_cmup WHERE item_id = $1', [c.cat.wood]))).toBe(
      12200,
    );
    expect(Number(await val<string>(c.as('admin'), 'SELECT app.item_last_purchase_price($1)::text AS v', [c.cat.wood]))).toBe(12500);
  });

  it('cancel_receipt -> reversal -6 / -72000, status cancelled, level back; twice -> already_decided', async () => {
    await expect(t.asUser(c.as('admin'), (q) => q(`SELECT app.cancel_receipt_once(gen_random_uuid(), $1, ' ')`, [r1]))).rejects.toThrow('invalid_event');
    await t.asUser(c.as('admin'), (q) => q(`SELECT app.cancel_receipt_once(gen_random_uuid(), $1, 'mauvais fournisseur')`, [r1]));
    const h = await t.asAdmin((q) =>
      q<{ status: string; reason: string; number: number }>('SELECT status::text, cancel_reason AS reason, number FROM receipts WHERE id = $1', [r1]),
    );
    expect(h[0]).toEqual({ status: 'cancelled', reason: 'mauvais fournisseur', number: 1 });
    const ms = await movesOf(r1);
    expect(ms.map((m) => [m.type, m.qty, m.value])).toEqual([
      ['receipt', '6.000', 72000],
      ['reversal', '-6.000', -72000],
    ]);
    expect(await level(c.cat.wood, c.cat.warehouse)).toBe('4.000');
    await expect(t.asUser(c.as('admin'), (q) => q(`SELECT app.cancel_receipt_once(gen_random_uuid(), $1, 'x')`, [r1]))).rejects.toThrow('already_decided');
    const rem = await val<string>(c.as('admin'), 'SELECT remaining_qty_base::text AS v FROM app.po_remaining($1)', [po]);
    expect(rem).toBe('10.000');
  });
});

describe('receipts: basis ht, prices, batches, units, dates', () => {
  it('basis ht: same receipt -> value 60000, VAT 12000', async () => {
    const c = await fresh('ht');
    const po = await createPo(c.as('admin'), c.p.supplier, WOOD10(c));
    await sendPo(c.as('admin'), po);
    const [line] = await poLines(po);
    const r = await draft(c.as('magasin'), crypto.randomUUID(), c.p.supplier, [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 6, po_line_id: line }], po);
    await postReceipt(c.as('admin'), r);
    expect((await movesOf(r)).map((m) => [m.qty, m.value, m.vat])).toEqual([['6.000', 60000, 12000]]);
  });

  it('no price and no PO -> price_required, nothing posted', async () => {
    const c = await fresh();
    const r = await draft(c.as('magasin'), crypto.randomUUID(), c.p.supplier, [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 3 }]);
    await expect(postReceipt(c.as('admin'), r)).rejects.toThrow('price_required');
    expect(await header(r)).toMatchObject({ status: 'draft', number: null });
    expect(await level(c.cat.wood, c.cat.warehouse)).toBe('0');
    // A failed posting gave its number back: the next receipt is still number 1.
    await updateDraft(c.as('admin'), r, {}, [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 3, line_total_centimes: 3000, vat_centimes: 500 }]);
    expect(await postReceipt(c.as('admin'), r)).toBe(1);
  });

  it('no supplier / no line -> invalid_event / empty_document', async () => {
    const c = await fresh();
    const r = await draft(c.as('magasin'), crypto.randomUUID(), null, []);
    await expect(postReceipt(c.as('admin'), r)).rejects.toThrow('invalid_event');
    await updateDraft(c.as('admin'), r, { supplier_id: c.p.supplier }, null);
    await expect(postReceipt(c.as('admin'), r)).rejects.toThrow('empty_document');
  });

  it("VARNISH (batches) without a batch -> batch_required; with 'L1', 2027-01-31 -> batch created, level on that batch", async () => {
    const c = await fresh();
    const varnish = await t.asAdmin(async (q) => {
      const rows = await q<{ id: string }>(
        `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches)
         VALUES ($1, 'VARNISH', 'Vernis', 'test/v.jpg', $2, true) RETURNING id::text AS id`,
        [c.co.companyId, c.cat.piece],
      );
      return rows[0]!.id;
    });
    const priced = { item_id: varnish, unit_id: c.cat.piece, qty: 5, line_total_centimes: 25000, vat_centimes: 4167 };
    const r = await draft(c.as('magasin'), crypto.randomUUID(), c.p.supplier, [{ item_id: varnish, unit_id: c.cat.piece, qty: 5 }]);
    await updateDraft(c.as('admin'), r, {}, [priced]);
    await expect(postReceipt(c.as('admin'), r)).rejects.toThrow('batch_required');
    await updateDraft(c.as('admin'), r, {}, [{ ...priced, batch_number: 'L1', expiry_date: '2027-01-31' }]);
    await postReceipt(c.as('admin'), r);
    const b = await t.asAdmin((q) =>
      q<{ id: string; expiry: string }>(`SELECT id::text, expiry_date::text AS expiry FROM batches WHERE item_id = $1 AND batch_number = 'L1'`, [
        varnish,
      ]),
    );
    expect(b[0]!.expiry).toBe('2027-01-31');
    const lv = await t.asAdmin((q) =>
      q<{ qty: string }>('SELECT qty_base::text AS qty FROM stock_levels WHERE item_id = $1 AND batch_id = $2', [varnish, b[0]!.id]),
    );
    expect(lv[0]!.qty).toBe('5.000');
    expect((await movesOf(r))[0]!.batch).toBe(b[0]!.id);
  });

  it('SCREW 2 boxes -> qty_base 200', async () => {
    const c = await fresh();
    const r = await draft(c.as('magasin'), crypto.randomUUID(), c.p.supplier, [{ item_id: c.cat.screw, unit_id: c.cat.box, qty: 2 }]);
    await updateDraft(c.as('admin'), r, {}, [{ item_id: c.cat.screw, unit_id: c.cat.box, qty: 2, line_total_centimes: 2400, vat_centimes: 400 }]);
    await postReceipt(c.as('admin'), r);
    expect((await movesOf(r)).map((m) => [m.qty, m.value])).toEqual([['200.000', 2400]]);
  });

  it('date tomorrow -> invalid_date; a date in last year -> numbered in that year', async () => {
    const c = await fresh();
    const r = await draft(c.as('magasin'), crypto.randomUUID(), c.p.supplier, [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 1 }]);
    const tomorrow = await val<string>(c.as('admin'), `SELECT (app.today() + 1)::text AS v`);
    await expect(updateDraft(c.as('admin'), r, { receipt_date: tomorrow }, null)).rejects.toThrow('invalid_date');
    const lastYear = `${(await thisYear()) - 1}-12-30`;
    await updateDraft(c.as('admin'), r, { receipt_date: lastYear }, [
      { item_id: c.cat.wood, unit_id: c.cat.piece, qty: 1, line_total_centimes: 1200, vat_centimes: 200 },
    ]);
    expect(await postReceipt(c.as('admin'), r)).toBe(1);
    expect((await header(r)).year).toBe((await thisYear()) - 1);
  });

  it("B's admin cannot see, edit or cancel A's receipt", async () => {
    const c = await fresh();
    const r = await draft(c.as('magasin'), crypto.randomUUID(), c.p.supplier, [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 1 }]);
    const bAdmin = { userId: B.userIds.admin, companyId: B.companyId };
    expect((await t.asUser(bAdmin, (q) => q('SELECT id FROM receipts WHERE id = $1', [r]))).length).toBe(0);
    await expect(updateDraft(bAdmin, r, {}, null)).rejects.toThrow('not_found');
    await expect(t.asUser(bAdmin, (q) => q(`SELECT app.cancel_receipt_once(gen_random_uuid(), $1, 'x')`, [r]))).rejects.toThrow('not_found');
    await expect(t.asUser(bAdmin, (q) => q('SELECT * FROM app.po_remaining($1)', [r]))).rejects.toThrow('not_found');
  });

  it('update_receipt_draft with location_id null keeps active default warehouse; posting with no active default raises no_default_location (BUG-036)', async () => {
    const c = await fresh();
    const r = await draft(c.as('magasin'), crypto.randomUUID(), c.p.supplier, [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 2 }]);
    await updateDraft(c.as('admin'), r, { location_id: null }, [{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 2, line_total_centimes: 2000, vat_centimes: 400 }]);
    const loc = await t.asAdmin((q) => q<{ loc: string | null }>('SELECT location_id::text AS loc FROM receipts WHERE id = $1', [r]));
    expect(loc[0]!.loc).toBe(c.cat.warehouse);

    // Deactivate default warehouse and clear receipt location -> posting raises no_default_location (not invalid_event)
    await t.asAdmin(async (q) => {
      await q('UPDATE locations SET active = false WHERE company_id = $1 AND is_default', [c.co.companyId]);
      await q('UPDATE receipts SET location_id = NULL WHERE id = $1', [r]);
    });
    await expect(postReceipt(c.as('admin'), r)).rejects.toThrow('no_default_location');
  });

  it('a custom purchase manager drafts standalone and PO receipts without acquiring manual bill or credit rights', async () => {
    const c = await fresh();
    const roleId = await val<string>(c.as('owner'), `SELECT app.create_role('Magasinier personnalisé')::text AS v`);
    const finalCodes = await val<string[]>(c.as('owner'), `SELECT app.set_role_permissions($1, ARRAY['purchases.manage', 'purchases.post']) AS v`, [roleId]);
    expect(finalCodes).not.toContain('purchases.draft');
    await t.asUser(c.as('owner'), (q) => q('SELECT app.set_member_role($1,$2)', [c.co.userIds.office, roleId]));
    const who = c.as('office');
    const po = await createPo(c.as('admin'), c.p.supplier, WOOD10(c));
    await sendPo(c.as('admin'), po);
    const line = { item_id: c.cat.wood, qty: 1 };
    const receipt = await draft(who, crypto.randomUUID(), c.p.supplier, [line]);
    await updateDraft(who, receipt, { supplier_ref: 'R-1' }, [line]);
    await draft(who, crypto.randomUUID(), c.p.supplier, [line], po);
    for (const kind of ['invoice', 'credit_note']) {
      await expect(t.asUser(who, (q) => q("SELECT app.propose_supplier_bill_once($1,NULL,$2::app.payable_kind,'{}','[]')", [crypto.randomUUID(), kind]))).rejects.toThrow('forbidden_role');
    }
  });
});

it('rounds box quantities before conversion, then enforces supplier and PO links', async () => {
  const c = await fresh();
  const who = c.as('owner');
  const item = { item_id: c.cat.screw, unit_id: c.cat.box };
  const line = (qty: number) => ({ ...item, qty, unit_price_centimes: 10000, vat_rate_bp: 2000 });
  await expect(createPo(who, c.p.supplier, [line(0.0004)])).rejects.toThrow('invalid_quantity');
  const po = await createPo(who, c.p.supplier, [line(1.2344), line(1.2345)]);
  await sendPo(who, po);
  expect(await t.asAdmin(q => q('SELECT qty::text, qty_base::text FROM purchase_order_lines WHERE purchase_order_id=$1 ORDER BY position', [po])))
    .toEqual([{ qty: '1.234', qty_base: '123.400' }, { qty: '1.235', qty_base: '123.500' }]);
  const [other] = await t.asAdmin(q => q<{ id: string }>("INSERT INTO suppliers (company_id, name, created_by, photo_path) VALUES ($1, 'Autre', $2, 'test/other.jpg') RETURNING id", [c.co.companyId, who.userId]));
  const lines = [{ ...item, qty: 1.2344, po_line_id: (await poLines(po))[0] }];
  await expect(draft(who, crypto.randomUUID(), other!.id, lines, po)).rejects.toThrow('partner_mismatch');
  const id = await draft(who, crypto.randomUUID(), c.p.supplier, lines, po);
  await expect(updateDraft(who, id, { supplier_id: other!.id }, null)).rejects.toThrow('partner_mismatch');
  await expect(updateDraft(who, id, { purchase_order_id: null }, null)).rejects.toThrow('invalid_event');
  await postReceipt(who, id);
  expect(await movesOf(id)).toMatchObject([{ qty: '123.400' }]);
});
