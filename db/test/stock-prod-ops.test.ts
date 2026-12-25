// 0102 (REVIEW STOP: stock moves). The SP1 wrappers, at the database:
//   - runs: create once per event (same content -> same run, other -> invalid_event), production.manage
//   - product + steps in one write: both or none (a bad step leaves no product), replay never adds a
//     step twice, other content -> invalid_event, catalog.edit
//   - delivery notes: create / post / cancel once (stock out once), replayed post -> the same number
//   - transfer / scrap of a batch-tracked item with no batch -> FEFO pick (0755; short stock -> insufficient_stock); a batch of another
//     item or company -> invalid_movement; a batch not in the from location -> insufficient_stock
//   - count in a depot: one adjustment of (counted - level) once; same count -> NULL; a site store or
//     another company's location refused; batch_required
//   - company wall: the same event id in another company is another event
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, chairLine, createInvoice, postInvoice, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let glue = '';
let lotA = '';
let lotB = '';
let otherBatch = '';

const uuid = () => crypto.randomUUID();
const photo = () => `file:${uuid()}`;
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const level = async (item: string, location: string, batch: string | null = null) =>
  (
    await admin<{ q: string }>(
      'SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1 AND location_id = $2 AND batch_id IS NOT DISTINCT FROM $3::uuid',
      [item, location, batch],
    )
  )[0]!.q;
const moves = async (c: InvoicingCo) => (await admin<{ n: number }>('SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1', [c.co.companyId]))[0]!.n;

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier SP1');
  B = await seedInvoicing(t, 'Autre SP1');
  await t.asUser(L.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 20, 200000, 'test', NULL)`, [L.cat.wood, L.cat.warehouse]));
  glue = (
    await admin<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches) VALUES ($1, 'GLUE', 'Colle', 'test/g.jpg', $2, true) RETURNING id::text AS id`,
      [L.co.companyId, L.cat.piece],
    )
  )[0]!.id;
  const batch = `INSERT INTO batches (company_id, item_id, batch_number) VALUES ($1, $2, $3) RETURNING id::text AS id`;
  lotA = (await admin<{ id: string }>(batch, [L.co.companyId, glue, 'LOT-A']))[0]!.id;
  lotB = (await admin<{ id: string }>(batch, [L.co.companyId, glue, 'LOT-B']))[0]!.id;
  otherBatch = (await admin<{ id: string }>(batch, [L.co.companyId, L.cat.screw, 'LOT-S']))[0]!.id;
  await t.asUser(L.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'opening', 6, 6000, 'test', NULL)`, [glue, L.cat.warehouse, lotA]));
});
afterAll(async () => {
  await t.db.close();
});

describe('runs: create once', () => {
  const create = (who: UserCtx, e: string | null, qty: number, product = L.prod.product) =>
    val<string>(who, 'SELECT app.create_production_run_once($1, $2, $3, NULL)::text AS v', [e, product, qty]);

  it('same event + same content -> the same run; other content -> invalid_event; quantity hashed at 3 decimals', async () => {
    const o = L.as('production');
    const e = uuid();
    const n0 = (await admin<{ n: number }>('SELECT count(*)::int AS n FROM production_runs WHERE company_id = $1', [L.co.companyId]))[0]!.n;
    const r = await create(o, e, 4);
    expect(await create(o, e, 4)).toBe(r);
    expect(await create(o, e, 4.0004)).toBe(r);
    await expect(create(o, e, 5)).rejects.toThrow('invalid_event');
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM production_runs WHERE company_id = $1', [L.co.companyId]))[0]!.n).toBe(n0 + 1);
    // No event (older callers): the plain function, a new run each time.
    expect(await create(o, null, 4)).not.toBe(r);
  });

  it('permission first; another company: its own event space, L product not found', async () => {
    await expect(create(L.as('magasin'), uuid(), 1)).rejects.toThrow('forbidden_role');
    await expect(create(L.as('magasin'), null, 1)).rejects.toThrow('forbidden_role');
    const e = uuid();
    const r = await create(L.as('owner'), e, 1);
    await expect(create(B.as('owner'), e, 1)).rejects.toThrow('not_found');
    const rb = await create(B.as('owner'), e, 1, B.prod.product);
    expect(rb).not.toBe(r);
  });
});

describe('products: product + steps in one write', () => {
  const save = (who: UserCtx, e: string, product: object, steps: object[] | null) =>
    val<string>(who, 'SELECT product_id::text AS v FROM app.save_product_with_steps_once($1, $2::jsonb, $3::jsonb)', [e, JSON.stringify(product), steps === null ? null : JSON.stringify(steps)]);
  const steps = (p: string) =>
    admin<{ name: string; position: number; active: boolean }>('SELECT name, position, active FROM product_steps WHERE product_id = $1 ORDER BY position', [p]);

  it('new product with two steps; a replay adds nothing; other content -> invalid_event', async () => {
    const o = L.as('owner');
    const e = uuid();
    const body = { name: 'Table', photo_path: photo() };
    const st = [{ name: 'Couper', photo_path: photo() }, { name: 'Poncer', photo_path: photo() }];
    const p = await save(o, e, body, st);
    expect(await save(o, e, body, st)).toBe(p);
    const ids = await t.asUser(o, (q) => q<{ ids: string[] }>('SELECT step_ids::text[] AS ids FROM app.save_product_with_steps_once($1, $2::jsonb, $3::jsonb)', [e, JSON.stringify(body), JSON.stringify(st)]));
    const real = await admin<{ id: string }>('SELECT id::text AS id FROM product_steps WHERE product_id = $1 AND active ORDER BY position', [p]);
    expect(ids[0]!.ids).toEqual(real.map((r) => r.id));
    expect(await steps(p)).toEqual([
      { name: 'Couper', position: 1, active: true },
      { name: 'Poncer', position: 2, active: true },
    ]);
    await expect(save(o, e, body, st.slice(0, 1))).rejects.toThrow('invalid_event');
    expect((await admin<{ n: number }>("SELECT count(*)::int AS n FROM products WHERE company_id = $1 AND name = 'Table'", [L.co.companyId]))[0]!.n).toBe(1);
  });

  it('both or none: a bad step leaves no new product and no event; steps null leaves the steps alone', async () => {
    const o = L.as('owner');
    const e = uuid();
    await expect(save(o, e, { name: 'Chaise bancale', photo_path: photo() }, [{ name: 'Sans photo' }])).rejects.toThrow('invalid_event');
    expect((await admin<{ n: number }>("SELECT count(*)::int AS n FROM products WHERE name = 'Chaise bancale'"))[0]!.n).toBe(0);
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM client_events WHERE client_event_id = $1', [e]))[0]!.n).toBe(0);
    // The same event can be used again once the first try rolled back.
    const p = await save(o, e, { name: 'Chaise bancale', photo_path: photo() }, [{ name: 'Monter', photo_path: photo() }]);
    const before = await steps(p);
    await save(o, uuid(), { id: p, name: 'Chaise droite' }, null);
    expect(await steps(p)).toEqual(before);
    expect((await admin<{ name: string }>('SELECT name FROM products WHERE id = $1', [p]))[0]!.name).toBe('Chaise droite');
  });

  it('catalog.edit; another company cannot touch L product', async () => {
    await expect(save(L.as('worker'), uuid(), { name: 'X', photo_path: photo() }, [])).rejects.toThrow('forbidden_role');
    await expect(save(B.as('owner'), uuid(), { id: L.prod.product, name: 'Volé' }, null)).rejects.toThrow('not_found');
  });
});

describe('delivery notes: create / post / cancel once', () => {
  const lines = () => JSON.stringify([{ item_id: L.cat.wood, qty: 2 }]);
  const create = (who: UserCtx, e: string, l = lines()) =>
    val<string>(who, 'SELECT app.create_delivery_note_once($1, $2, $3::jsonb, NULL, NULL, $4)::text AS v', [e, L.p.customer, l, L.cat.warehouse]);

  it('create once, post once (stock out once, same number), cancel once (stock back once)', async () => {
    const o = L.as('ventes');
    const e = uuid();
    const dn = await create(o, e);
    expect(await create(o, e)).toBe(dn);
    await expect(create(o, e, JSON.stringify([{ item_id: L.cat.wood, qty: 3 }]))).rejects.toThrow('invalid_event');
    const before = await level(L.cat.wood, L.cat.warehouse);
    const pe = uuid();
    const n = await val<number>(o, 'SELECT app.post_delivery_note_once($1, $2) AS v', [pe, dn]);
    expect(await val<number>(o, 'SELECT app.post_delivery_note_once($1, $2) AS v', [pe, dn])).toBe(n);
    expect(Number(await level(L.cat.wood, L.cat.warehouse))).toBe(Number(before) - 2);
    // Another event on a posted note: the original rule answers.
    await expect(val(o, 'SELECT app.post_delivery_note_once($1, $2) AS v', [uuid(), dn])).rejects.toThrow();
    // The post event id cannot be reused for a cancel (another kind).
    await expect(val(o, 'SELECT app.cancel_delivery_note_once($1, $2, $3)::text AS v', [pe, dn, 'erreur'])).rejects.toThrow('invalid_event');
    const ce = uuid();
    expect(await val<string>(o, 'SELECT app.cancel_delivery_note_once($1, $2, $3)::text AS v', [ce, dn, 'erreur'])).toBe(dn);
    expect(await val<string>(o, 'SELECT app.cancel_delivery_note_once($1, $2, $3)::text AS v', [ce, dn, 'erreur'])).toBe(dn);
    await expect(val(o, 'SELECT app.cancel_delivery_note_once($1, $2, $3)::text AS v', [ce, dn, 'autre'])).rejects.toThrow('invalid_event');
    expect(await level(L.cat.wood, L.cat.warehouse)).toBe(before);
  });

  it('permissions: create needs sales.manage, post / cancel sales.post; another company: not found', async () => {
    await expect(create(L.as('worker'), uuid())).rejects.toThrow('forbidden_role');
    const dn = await create(L.as('ventes'), uuid());
    await expect(val(L.as('worker'), 'SELECT app.post_delivery_note_once($1, $2) AS v', [uuid(), dn])).rejects.toThrow('forbidden_role');
    await expect(val(B.as('owner'), 'SELECT app.post_delivery_note_once($1, $2) AS v', [uuid(), dn])).rejects.toThrow('not_found');
    await expect(val(B.as('owner'), 'SELECT app.cancel_delivery_note_once($1, $2, $3)::text AS v', [uuid(), dn, 'x'])).rejects.toThrow('not_found');
  });
});

describe('batches on transfer / scrap', () => {
  const transfer = (who: UserCtx, item: string, batch: string | null, qty: number, e = uuid()) =>
    val<string>(who, 'SELECT app.transfer_stock_once($1, $2, $3, $4, $5, $6)::text AS v', [e, item, L.cat.warehouse, L.cat.vehicle, batch, qty]);
  const scrap = (who: UserCtx, item: string, batch: string | null, qty: number, e = uuid()) =>
    val<string>(who, 'SELECT app.scrap_stock_once($1, $2, $3, $4, $5, $6)::text AS v', [e, item, L.cat.warehouse, batch, qty, 'cassé']);

  it('no batch on a tracked item -> FEFO pick, short stock refused (0755); batch of another item -> invalid_movement; batch not here -> insufficient_stock', async () => {
    const o = L.as('owner');
    const n = await moves(L);
    await expect(transfer(o, glue, null, 100)).rejects.toThrow('insufficient_stock');
    await expect(scrap(o, glue, null, 100)).rejects.toThrow('insufficient_stock');
    await expect(transfer(o, glue, otherBatch, 1)).rejects.toThrow('invalid_movement');
    await expect(transfer(o, L.cat.wood, lotA, 1)).rejects.toThrow('invalid_movement');
    await expect(transfer(o, glue, lotB, 1)).rejects.toThrow('insufficient_stock');
    expect(await moves(L)).toBe(n);
    const e = uuid();
    const tr = await transfer(o, glue, lotA, 2, e);
    expect(await transfer(o, glue, lotA, 2, e)).toBe(tr);
    expect([await level(glue, L.cat.warehouse, lotA), await level(glue, L.cat.vehicle, lotA)]).toEqual(['4.000', '2.000']);
    await scrap(o, glue, lotA, 1);
    expect(await level(glue, L.cat.damaged, lotA)).toBe('1.000');
  });

  it('another company: L batch refused for B (invalid_movement), L levels unchanged', async () => {
    const n = await moves(L);
    await expect(
      val(B.as('owner'), 'SELECT app.transfer_stock_once($1, $2, $3, $4, $5, 1)::text AS v', [uuid(), glue, B.cat.warehouse, B.cat.vehicle, lotA]),
    ).rejects.toThrow('invalid_movement');
    expect(await moves(L)).toBe(n);
  });
});

describe('stock count in a depot', () => {
  const count = (who: UserCtx, e: string, item: string, location: string, batch: string | null, counted: number) =>
    val<string | null>(who, 'SELECT app.count_stock_once($1, $2, $3, $4, $5)::text AS v', [e, item, location, batch, counted]);

  it('one adjustment of (counted - level) once; same count -> NULL; replay of a no-move -> NULL; other content -> invalid_event', async () => {
    const o = L.as('owner');
    const lvl = Number(await level(L.cat.wood, L.cat.warehouse));
    const e = uuid();
    const m = await count(o, e, L.cat.wood, L.cat.warehouse, null, lvl - 3);
    expect(m).not.toBeNull();
    const row = await admin<{ t: string; q: string; s: string }>('SELECT movement_type::text AS t, qty_base::text AS q, source_type AS s FROM stock_movements WHERE id = $1', [m]);
    expect(row).toEqual([{ t: 'adjustment', q: '-3.000', s: 'stock_count' }]);
    const n = await moves(L);
    expect(await count(o, e, L.cat.wood, L.cat.warehouse, null, lvl - 3)).toBe(m);
    await expect(count(o, e, L.cat.wood, L.cat.warehouse, null, lvl)).rejects.toThrow('invalid_event');
    const same = uuid();
    expect(await count(o, same, L.cat.wood, L.cat.warehouse, null, lvl - 3)).toBeNull();
    expect(await count(o, same, L.cat.wood, L.cat.warehouse, null, lvl - 3)).toBeNull();
    expect(await moves(L)).toBe(n);
    expect(Number(await level(L.cat.wood, L.cat.warehouse))).toBe(lvl - 3);
  });

  it('batches: tracked item needs one; a new batch counted in -> its level; negative -> invalid_quantity', async () => {
    const o = L.as('owner');
    await expect(count(o, uuid(), glue, L.cat.warehouse, null, 1)).rejects.toThrow('batch_required');
    await expect(count(o, uuid(), glue, L.cat.warehouse, otherBatch, 1)).rejects.toThrow('invalid_movement');
    await count(o, uuid(), glue, L.cat.warehouse, lotB, 5);
    expect(await level(glue, L.cat.warehouse, lotB)).toBe('5.000');
    await expect(count(o, uuid(), L.cat.wood, L.cat.warehouse, null, -1)).rejects.toThrow('invalid_quantity');
  });

  it('stock.post needed; another company location / item -> not_found; a site store -> invalid_movement', async () => {
    await expect(count(L.as('magasin'), uuid(), L.cat.wood, L.cat.warehouse, null, 1)).rejects.toThrow('forbidden_role');
    await expect(count(B.as('owner'), uuid(), B.cat.wood, L.cat.warehouse, null, 1)).rejects.toThrow('not_found');
    await expect(count(B.as('owner'), uuid(), L.cat.wood, B.cat.warehouse, null, 1)).rejects.toThrow('not_found');
    const site = await val<string>(L.as('owner'), `SELECT app.create_chantier_once($1, NULL, 'Villa', NULL, '{}'::jsonb, 'suivi', NULL)::text AS v`, [uuid()]);
    const store = (await admin<{ id: string }>('SELECT site_location_id::text AS id FROM chantiers WHERE project_id = $1', [site]))[0]!.id;
    await expect(count(L.as('owner'), uuid(), L.cat.wood, store, null, 1)).rejects.toThrow('invalid_movement');
  });
});

describe('0236: inactive locations refused on post / transfer / scrap / count', () => {
  it('rejects inactive locations (from, to, count, scrap, post) while allowing reversal of historical movements', async () => {
    const o = L.as('owner');
    const archived = (
      await admin<{ id: string }>(
        `INSERT INTO locations (company_id, kind, name, active) VALUES ($1, 'warehouse', 'Dépôt archivé', true) RETURNING id::text AS id`,
        [L.co.companyId],
      )
    )[0]!.id;
    // Seed a historical movement before archiving so we can test outbound transfer, scrap, count, and reversal.
    const histMove = await val<string>(
      o,
      `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 4, 4000, 'test', NULL)::text AS v`,
      [L.cat.screw, archived],
    );
    await admin('UPDATE locations SET active = false WHERE id = $1', [archived]);

    const n = await moves(L);
    // post_stock_movement into inactive location -> invalid_movement
    await expect(
      val(o, `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 2, 2000, 'test', NULL)::text AS v`, [L.cat.screw, archived]),
    ).rejects.toThrow('invalid_movement');
    // transfer into inactive location -> invalid_movement
    await expect(
      val(o, `SELECT app.transfer_stock_once($1, $2, $3, $4, NULL, 1)::text AS v`, [uuid(), L.cat.wood, L.cat.warehouse, archived]),
    ).rejects.toThrow('invalid_movement');
    // transfer out of inactive location -> invalid_movement
    await expect(
      val(o, `SELECT app.transfer_stock_once($1, $2, $3, $4, NULL, 1)::text AS v`, [uuid(), L.cat.screw, archived, L.cat.warehouse]),
    ).rejects.toThrow('invalid_movement');
    // scrap out of inactive location -> invalid_movement
    await expect(
      val(o, `SELECT app.scrap_stock_once($1, $2, $3, NULL, 1, 'cassé')::text AS v`, [uuid(), L.cat.screw, archived]),
    ).rejects.toThrow('invalid_movement');
    // count on inactive location (different qty AND same qty) -> invalid_movement
    await expect(
      val(o, `SELECT app.count_stock_once($1, $2, $3, NULL, 10)::text AS v`, [uuid(), L.cat.screw, archived]),
    ).rejects.toThrow('invalid_movement');
    await expect(
      val(o, `SELECT app.count_stock_once($1, $2, $3, NULL, 4)::text AS v`, [uuid(), L.cat.screw, archived]),
    ).rejects.toThrow('invalid_movement');
    // scrap when the company's damaged location is inactive -> not_found
    await admin('UPDATE locations SET active = false WHERE id = $1', [L.cat.damaged]);
    try {
      await expect(
        val(o, `SELECT app.scrap_stock_once($1, $2, $3, NULL, 1, 'cassé')::text AS v`, [uuid(), L.cat.wood, L.cat.warehouse]),
      ).rejects.toThrow('not_found');
    } finally {
      await admin('UPDATE locations SET active = true WHERE id = $1', [L.cat.damaged]);
    }
    expect(await moves(L)).toBe(n);

    // Reversing a historical movement posted before the location was archived still works.
    const rev = await val<string>(o, `SELECT app.reverse_stock_movement_once($1, $2, 'erreur historique')::text AS v`, [uuid(), histMove]);
    expect(rev).toBeTruthy();
    expect(await level(L.cat.screw, archived)).toBe('0.000');

    // Re-activating the location allows movements again.
    await admin('UPDATE locations SET active = true WHERE id = $1', [archived]);
    const tr = await val<string>(o, `SELECT app.transfer_stock_once($1, $2, $3, $4, NULL, 1)::text AS v`, [uuid(), L.cat.wood, L.cat.warehouse, archived]);
    expect(tr).toBeTruthy();
    expect(await level(L.cat.wood, archived)).toBe('1.000');
  });
});

describe('0407: document postings refuse inactive locations inside _post_stock_movement (R2-T05-001)', () => {
  it('refuses post_invoice, confirm_supplier_invoice, post_delivery_note, post_receipt on inactive location; reversal on now-inactive location still succeeds', async () => {
    const o = L.as('owner');
    const archived = (
      await admin<{ id: string }>(
        `INSERT INTO locations (company_id, kind, name, active) VALUES ($1, 'warehouse', 'Dépôt doc archivé', true) RETURNING id::text AS id`,
        [L.co.companyId],
      )
    )[0]!.id;

    // Seed stock on the location while it is still active so outbound document flows have sufficient stock,
    // and post a delivery note before archiving so we can verify historical document cancellation too.
    const histMove = await val<string>(
      o,
      `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 5, 50000, 'test', NULL)::text AS v`,
      [L.chair, archived],
    );
    const preDn = await val<string>(
      o,
      'SELECT app.create_delivery_note_once($1, $2, $3::jsonb, NULL, NULL, $4)::text AS v',
      [uuid(), L.p.customer, JSON.stringify([{ item_id: L.chair, qty: 1 }]), archived],
    );
    await val<number>(o, 'SELECT app.post_delivery_note($1) AS v', [preDn]);
    expect(await level(L.chair, archived)).toBe('4.000');

    // Prepare draft documents targeting the location while active (or targeting it explicitly on post).
    const inv = await createInvoice(t, L.as('office'), L.p.customer, [chairLine(L, 1, 10000)]);
    await approveInvoiceText(t, L, inv);

    const dn = await val<string>(
      o,
      'SELECT app.create_delivery_note_once($1, $2, $3::jsonb, NULL, NULL, $4)::text AS v',
      [uuid(), L.p.customer, JSON.stringify([{ item_id: L.chair, qty: 1 }]), archived],
    );

    const rcpt = await val<string>(
      L.as('magasin'),
      `SELECT app.draft_receipt($1, $2, 'test/bl-arch.jpg', NULL, $3::jsonb)::text AS v`,
      [uuid(), L.p.supplier, JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, qty: 2 }])],
    );
    await t.asUser(o, (q) =>
      q('SELECT app.update_receipt_draft($1, $2::jsonb, $3::jsonb)', [
        rcpt,
        JSON.stringify({ location_id: archived }),
        JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, qty: 2, line_total_centimes: 20000, vat_centimes: 0 }]),
      ]),
    );

    const bill = await val<string>(
      o,
      `SELECT app.propose_supplier_invoice($1, 'test/bill-arch.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice'::app.payable_kind)::text AS v`,
      [
        uuid(),
        JSON.stringify({
          supplier_id: L.p.supplier,
          supplier_ref: 'F-ARCH-0407',
          invoice_date: '2026-01-15',
          total_centimes: 20000,
          vat_centimes: 0,
        }),
        JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, qty: 2, line_total_centimes: 20000, vat_centimes: 0 }]),
      ],
    );

    // Archive the location.
    await admin('UPDATE locations SET active = false WHERE id = $1', [archived]);
    const n = await moves(L);

    // 1. Counter-sale invoice auto-delivery targeting inactive location -> invalid_movement
    await expect(postInvoice(t, L.as('office'), inv, archived)).rejects.toThrow('invalid_movement');

    // 2. Supplier bill confirm with direct stock receipt into inactive location -> invalid_movement
    await expect(val(o, 'SELECT app.confirm_supplier_invoice($1, $2) AS v', [bill, archived])).rejects.toThrow('invalid_movement');

    // 3. Delivery note post out of inactive location -> invalid_movement
    await expect(val(o, 'SELECT app.post_delivery_note($1) AS v', [dn])).rejects.toThrow('invalid_movement');

    // 4. Receipt post into inactive location -> invalid_movement
    await expect(val(o, 'SELECT app.post_receipt($1) AS v', [rcpt])).rejects.toThrow('invalid_movement');

    // No stock movements were created by any of the refused document postings.
    expect(await moves(L)).toBe(n);
    expect(await level(L.chair, archived)).toBe('4.000');

    // 5. Reversing a historical movement on the now-inactive location (both document cancel and manual reversal) STILL succeeds.
    await val(o, 'SELECT app.cancel_delivery_note_once(NULL, $1, $2)', [preDn, 'annulation historique']);
    expect(await level(L.chair, archived)).toBe('5.000');
    const rev = await val<string>(o, `SELECT app.reverse_stock_movement_once($1, $2, 'correction historique')::text AS v`, [uuid(), histMove]);
    expect(rev).toBeTruthy();
    expect(await level(L.chair, archived)).toBe('0.000');
  });
});
