// Plan 3 Task 9: quotes (by hand or from the cost estimate + a margin), sales orders, delivery notes.
//   app._line_amounts is the only place a sales amount is split (D4): price with VAT inside ->
//   ttc = round(qty x price), vat = round(ttc x rate / (10000 + rate)), ht = ttc - vat; price without
//   VAT -> ht = round(qty x price), vat = round(ht x rate / 10000), ttc = ht + vat.
//   Quote from the estimate: HT = round(cost x 10000 / (10000 - margin)), so the margin read later
//   ((sale - VAT - cost) / (sale - VAT)) is the one asked for.
//   Delivery notes carry no price; posting writes `delivery` movements at CMUP (FEFO for batches);
//   the project goes on the movement only for an item the company BUYS (D2).
// Test VAT rate 2000 bp (a test value only); the customer is approved (seedPartners).
//
// Hand-computed numbers:
//   (3, 10000, 2000, incl) -> ttc 30000, vat round(30000 x 2000 / 12000) = 5000, ht 25000
//   (1, 9999, 2000, incl)  -> ttc 9999, vat round(1666.5) = 1667, ht 8332
//   (3, 3333, 2000, excl)  -> ht 9999, vat round(1999.8) = 2000, ttc 11999
//   estimate(P, 10) = 380000 (test/fixtures/estimate.ts); margin 2000 -> HT 380000 x 10000 / 8000
//   = 475000; VAT 95000; TTC 570000 -> unit price 57000 with VAT, 47500 without.
//   CHAIR opening 10 for 380000 -> CMUP 38000; deliver 4 -> -4 / -152000.
//   WOOD receipt 10 for 120000 -> CMUP 12000; deliver 2 -> -24000.
//   VARNISH B1 5 (expires first), B2 10; deliver 8 -> B1 -5, B2 -3.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  seedCatalog,
  seedChair,
  seedCompany,
  seedPartners,
  seedProduction,
  type Role,
  type SeededCatalog,
  type SeededCompany,
  type SeededPartners,
  type SeededProduction,
} from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedEstimateFixture } from './fixtures/estimate.js';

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
  prod: SeededProduction;
  p: SeededPartners;
  chair: string;
  as: (role: Role) => UserCtx;
}

let n = 0;
async function fresh(): Promise<Co> {
  n += 1;
  const co = await seedCompany(t, `Atelier S${n}`);
  const cat = await seedCatalog(t, co.companyId);
  const prod = await seedProduction(t, co.companyId);
  const chair = await seedChair(t, co.companyId, cat, prod.product);
  const p = await seedPartners(t, co);
  return { co, cat, prod, p, chair, as: (role) => ({ userId: co.userIds[role], companyId: co.companyId }) };
}

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

async function adminRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return t.asAdmin((q) => q<T>(sql, params));
}

const chairLine = (c: Co, qty: number, price: number, extra: object = {}) => ({
  item_id: c.chair,
  qty,
  unit_price_centimes: price,
  vat_rate_bp: 2000,
  ...extra,
});

const createQuote = (c: UserCtx, customer: string, lines: object[], project: string | null = null): Promise<string> =>
  val<string>(c, 'SELECT app.create_quote($1, $2::jsonb, $3)::text AS v', [customer, JSON.stringify(lines), project]);

async function totals(table: string, id: string): Promise<[number, number, number]> {
  const r = (
    await adminRows<{ ht: string; vat: string; ttc: string }>(
      `SELECT ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc FROM ${table} WHERE id = $1`,
      [id],
    )
  )[0]!;
  return [Number(r.ht), Number(r.vat), Number(r.ttc)];
}

interface Move {
  type: string;
  qty: string;
  value: number;
  project: string | null;
  batch: string | null;
  source_type: string;
}
async function moves(company: string, item: string): Promise<Move[]> {
  const rows = await adminRows<Omit<Move, 'value'> & { value: string }>(
    `SELECT movement_type::text AS type, qty_base::text AS qty, value_centimes::text AS value, project_id::text AS project,
            batch_id::text AS batch, source_type
       FROM stock_movements WHERE company_id = $1 AND item_id = $2 ORDER BY seq`,
    [company, item],
  );
  return rows.map((r) => ({ ...r, value: Number(r.value) }));
}

async function level(item: string, batch: string | null = null): Promise<string> {
  const rows = await adminRows<{ q: string }>(
    'SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1 AND batch_id IS NOT DISTINCT FROM $2::uuid',
    [item, batch],
  );
  return rows[0]!.q;
}

async function opening(c: Co, item: string, qty: string, value: number, batch: string | null = null): Promise<void> {
  await t.asUser(c.as('owner'), (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'opening', $4::numeric, $5::bigint, 'test', NULL)`, [item, c.cat.warehouse, batch, qty, value]),
  );
}

const createDn = (c: UserCtx, customer: string, lines: object[], order: string | null = null, project: string | null = null): Promise<string> =>
  val<string>(c, 'SELECT app.create_delivery_note($1, $2::jsonb, $3, $4)::text AS v', [customer, JSON.stringify(lines), order, project]);

const postDn = (c: UserCtx, id: string): Promise<number> => val<number>(c, 'SELECT app.post_delivery_note($1) AS v', [id]);

async function newProject(c: Co, name = 'PRJ'): Promise<string> {
  return val<string>(c.as('office'), `SELECT app.create_project($1, 'test/prj.jpg')::text AS v`, [name]);
}

describe('app._line_amounts — the one place amounts are split (D4)', () => {
  const amounts = async (qty: string, price: number, rate: number, incl: boolean) =>
    (
      await adminRows<{ ht: string; vat: string; ttc: string }>(
        'SELECT ht::text, vat::text, ttc::text FROM app._line_amounts($1::numeric, $2::bigint, $3::integer, $4::boolean)',
        [qty, price, rate, incl],
      )
    ).map((r) => [Number(r.ht), Number(r.vat), Number(r.ttc)])[0];

  it('(3, 10000, 2000, incl) -> 25000 / 5000 / 30000', async () => {
    expect(await amounts('3', 10000, 2000, true)).toEqual([25000, 5000, 30000]);
  });
  it('(1, 9999, 2000, incl) -> 8332 / 1667 / 9999', async () => {
    expect(await amounts('1', 9999, 2000, true)).toEqual([8332, 1667, 9999]);
  });
  it('(3, 3333, 2000, excl) -> 9999 / 2000 / 11999', async () => {
    expect(await amounts('3', 3333, 2000, false)).toEqual([9999, 2000, 11999]);
  });
  it('rate 0 -> VAT 0 both ways', async () => {
    expect(await amounts('3', 10000, 0, true)).toEqual([30000, 0, 30000]);
    expect(await amounts('3', 10000, 0, false)).toEqual([30000, 0, 30000]);
  });
});

describe('quotes by hand', () => {
  let c: Co;
  beforeAll(async () => {
    c = await fresh();
  });

  it('create_quote CHAIR 3 at 10000 -> 25000 / 5000 / 30000, draft, number NULL; the line keeps the same split', async () => {
    const q = await createQuote(c.as('office'), c.p.customer, [chairLine(c, 3, 10000)]);
    expect(await totals('quotes', q)).toEqual([25000, 5000, 30000]);
    const h = (await adminRows<{ status: string; number: number | null; incl: boolean }>(
      'SELECT status::text, number, prices_include_vat AS incl FROM quotes WHERE id = $1',
      [q],
    ))[0]!;
    expect(h).toEqual({ status: 'draft', number: null, incl: true });
    const l = await adminRows<{ d: string; ht: string; vat: string; ttc: string }>(
      'SELECT description AS d, ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc FROM quote_lines WHERE quote_id = $1',
      [q],
    );
    expect(l).toEqual([{ d: 'Chaise', ht: '25000', vat: '5000', ttc: '30000' }]);
  });

  it('a rate not in the company list (1234) -> invalid_rate; an unknown key -> invalid_event', async () => {
    await expect(createQuote(c.as('office'), c.p.customer, [chairLine(c, 3, 10000, { vat_rate_bp: 1234 })])).rejects.toThrow('invalid_rate');
    await expect(createQuote(c.as('office'), c.p.customer, [chairLine(c, 3, 10000, { discount: 5 })])).rejects.toThrow('invalid_event');
  });

  it('a line without an item needs a description; price < 0 -> invalid_amount; qty 0 -> invalid_quantity', async () => {
    await expect(createQuote(c.as('office'), c.p.customer, [{ qty: 1, unit_price_centimes: 100, vat_rate_bp: 2000 }])).rejects.toThrow(
      'invalid_event',
    );
    await expect(createQuote(c.as('office'), c.p.customer, [chairLine(c, 1, -1)])).rejects.toThrow('invalid_amount');
    await expect(createQuote(c.as('office'), c.p.customer, [chairLine(c, 0, 100)])).rejects.toThrow('invalid_quantity');
    const q = await createQuote(c.as('office'), c.p.customer, [
      { description: 'Pose', qty: 1, unit_price_centimes: 12000, vat_rate_bp: 2000 },
    ]);
    expect(await totals('quotes', q)).toEqual([10000, 2000, 12000]);
  });

  it('send_quote -> number 1 of the current year; update_quote afterwards -> already_decided; line UPDATE as app_owner -> immutable_row', async () => {
    const q = await createQuote(c.as('office'), c.p.customer, [chairLine(c, 3, 10000)]);
    expect(await val<number>(c.as('office'), 'SELECT app.send_quote($1) AS v', [q])).toBe(1);
    const h = (await adminRows<{ year: number; same: boolean }>(
      'SELECT year, quote_date = app.today() AS same FROM quotes WHERE id = $1',
      [q],
    ))[0]!;
    expect(h.same).toBe(true);
    expect(h.year).toBe(Number((await adminRows<{ y: number }>('SELECT extract(year FROM app.today())::int AS y'))[0]!.y));
    await expect(
      t.asUser(c.as('office'), (q2) => q2('SELECT app.update_quote($1, $2::jsonb, NULL)', [q, JSON.stringify([chairLine(c, 1, 1)])])),
    ).rejects.toThrow('already_decided');
    await expect(
      t.asAdmin(async (q2) => {
        await q2('SET LOCAL ROLE app_owner');
        await q2('UPDATE quote_lines SET qty = 4 WHERE quote_id = $1', [q]);
      }),
    ).rejects.toThrow('immutable_row');
    await expect(
      t.asAdmin(async (q2) => {
        await q2('SET LOCAL ROLE app_owner');
        await q2('UPDATE quotes SET ttc_centimes = 1 WHERE id = $1', [q]);
      }),
    ).rejects.toThrow('immutable_row');
    await expect(val(c.as('office'), 'SELECT app.send_quote($1) AS v', [q])).rejects.toThrow('already_decided');
  });

  it('update_quote on a draft replaces the lines and the totals; send with no line -> empty_document', async () => {
    const q = await createQuote(c.as('office'), c.p.customer, []);
    await expect(val(c.as('office'), 'SELECT app.send_quote($1) AS v', [q])).rejects.toThrow('empty_document');
    await t.asUser(c.as('office'), (q2) => q2(`SELECT app.update_quote($1, $2::jsonb, '2026-01-31')`, [q, JSON.stringify([chairLine(c, 1, 9999)])]));
    expect(await totals('quotes', q)).toEqual([8332, 1667, 9999]);
  });

  it('refuse_quote: sent -> refused; again -> already_decided; a draft -> invalid_transition', async () => {
    const q = await createQuote(c.as('office'), c.p.customer, [chairLine(c, 1, 100)]);
    await expect(t.asUser(c.as('office'), (q2) => q2('SELECT app.refuse_quote($1)', [q]))).rejects.toThrow('invalid_transition');
    await val(c.as('office'), 'SELECT app.send_quote($1) AS v', [q]);
    await t.asUser(c.as('office'), (q2) => q2('SELECT app.refuse_quote($1)', [q]));
    await expect(t.asUser(c.as('office'), (q2) => q2('SELECT app.refuse_quote($1)', [q]))).rejects.toThrow('already_decided');
    await expect(t.asUser(c.as('office'), (q2) => q2('SELECT app.accept_quote($1)', [q]))).rejects.toThrow('already_decided');
  });

  it('a quote on a closed project -> project_closed', async () => {
    const prj = await newProject(c, 'Fermé');
    await t.asUser(c.as('owner'), (q) => q('SELECT app.accept_project($1, 1000, 0)', [prj]));
    await t.asUser(c.as('owner'), (q) => q('SELECT app.close_project($1)', [prj]));
    await expect(createQuote(c.as('office'), c.p.customer, [chairLine(c, 1, 100)], prj)).rejects.toThrow('project_closed');
  });

  it('checker reads quotes but create_quote -> forbidden_role; worker reads 0 rows; B -> not_found', async () => {
    const q = await createQuote(c.as('office'), c.p.customer, [chairLine(c, 1, 100)]);
    const seen = await t.asUser(c.as('checker'), (x) => x<{ id: string }>('SELECT id::text FROM quotes WHERE id = $1', [q]));
    expect(seen.length).toBe(1);
    await expect(createQuote(c.as('checker'), c.p.customer, [chairLine(c, 1, 100)])).rejects.toThrow('forbidden_role');
    expect((await t.asUser(c.as('worker'), (x) => x('SELECT id FROM quotes'))).length).toBe(0);
    expect((await t.asUser(c.as('worker'), (x) => x('SELECT id FROM quote_lines'))).length).toBe(0);
    const bAdmin = { userId: B.userIds.admin, companyId: B.companyId };
    await expect(val(bAdmin, 'SELECT app.send_quote($1) AS v', [q])).rejects.toThrow('not_found');
    await expect(createQuote(bAdmin, c.p.customer, [])).rejects.toThrow('not_found');
    expect((await t.asUser(bAdmin, (x) => x('SELECT id FROM quotes WHERE id = $1', [q]))).length).toBe(0);
  });

  it('company setting prices_include_vat: default true; office cannot change it (company.edit); owner can', async () => {
    expect(await val<boolean>(c.as('worker'), 'SELECT app.company_prices_include_vat() AS v')).toBe(true);
    await expect(t.asUser(c.as('office'), (q) => q('SELECT app.set_company_prices_include_vat(false)'))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(NULL)'))).rejects.toThrow('invalid_event');
    await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
    const q = await createQuote(c.as('office'), c.p.customer, [chairLine(c, 3, 3333)]);
    expect(await totals('quotes', q)).toEqual([9999, 2000, 11999]);
    await t.asUser(c.as('owner'), (q2) => q2('SELECT app.set_company_prices_include_vat(true)'));
  });

  it('units.ubl_code: catalog.edit may set it (office), worker may not', async () => {
    const r = await t.asUser(c.as('office'), (q) => q(`UPDATE units SET ubl_code = 'H87' WHERE id = $1 RETURNING id`, [c.cat.piece]));
    expect(r.length).toBe(1);
    const w = await t.asUser(c.as('worker'), (q) => q(`UPDATE units SET ubl_code = 'XX' WHERE id = $1 RETURNING id`, [c.cat.piece]));
    expect(w.length).toBe(0);
  });
});

describe('quote from the estimate, accept, order, delivery notes', () => {
  let c: Co;
  let prj: string;
  let quote: string;
  let order: string;
  let orderLine: string;

  beforeAll(async () => {
    n += 1;
    const co = await seedCompany(t, `Atelier E${n}`);
    const fx = await seedEstimateFixture(t, co.companyId);
    // CHAIR is linked only now, after the fixture closed its runs (no finished goods posted).
    const chair = await seedChair(t, co.companyId, fx.catalog, fx.product);
    const p = await seedPartners(t, co);
    c = { co, cat: fx.catalog, prod: fx.production, p, chair, as: (role) => ({ userId: co.userIds[role], companyId: co.companyId }) };
    prj = await newProject(c);
  });

  const fromEstimate = (who: UserCtx, margin: number, product?: string, project: string | null = null) =>
    val<string>(who, 'SELECT app.create_quote_from_estimate($1, $2, 10, $3, 2000, $4)::text AS v', [
      c.p.customer,
      product ?? c.prod.product,
      margin,
      project,
    ]);

  it('create_quote_from_estimate(C1, P, 10, 2000, 2000) -> unit price 57000, 475000 / 95000 / 570000; quote_margin 380000, 2000', async () => {
    quote = await fromEstimate(c.as('owner'), 2000, undefined, prj);
    expect(await totals('quotes', quote)).toEqual([475000, 95000, 570000]);
    const l = await adminRows<{ item: string; qty: string; price: string; rate: number; price_source: string }>(
      'SELECT item_id::text AS item, qty::text, unit_price_centimes::text AS price, vat_rate_bp AS rate, price_source FROM quote_lines WHERE quote_id = $1',
      [quote],
    );
    expect(l).toEqual([{ item: c.chair, qty: '10.000', price: '57000', rate: 2000, price_source: 'manual' }]);
    const m = await t.asUser(c.as('owner'), (q) =>
      q<{ cost: string; margin: number }>('SELECT estimate_cost_centimes::text AS cost, margin_bp AS margin FROM app.quote_margin($1)', [quote]),
    );
    expect(m).toEqual([{ cost: '380000', margin: 2000 }]);
  });

  it('with prices_include_vat = false -> unit price 47500, same totals', async () => {
    await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
    try {
      const q2 = await fromEstimate(c.as('owner'), 2000);
      expect(await totals('quotes', q2)).toEqual([475000, 95000, 570000]);
      const l = await adminRows<{ price: string }>('SELECT unit_price_centimes::text AS price FROM quote_lines WHERE quote_id = $1', [q2]);
      expect(l).toEqual([{ price: '47500' }]);
    } finally {
      await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(true)'));
    }
  });

  it('office -> forbidden_role (no costs.view); office cannot select margin_bp; margin 10000 -> invalid_amount; no stock item -> no_stock_item', async () => {
    await expect(fromEstimate(c.as('office'), 2000)).rejects.toThrow('forbidden_role');
    await expect(t.asUser(c.as('office'), (q) => q('SELECT margin_bp FROM quotes'))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(c.as('office'), (q) => q('SELECT estimate_cost_centimes FROM quotes'))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(c.as('office'), (q) => q('SELECT * FROM app.quote_margin($1)', [quote]))).rejects.toThrow('forbidden_role');
    await expect(fromEstimate(c.as('owner'), 10000)).rejects.toThrow('invalid_amount');
    await expect(fromEstimate(c.as('owner'), -1)).rejects.toThrow('invalid_amount');
    const bare = (
      await adminRows<{ id: string }>(`INSERT INTO products (company_id, name, photo_path) VALUES ($1, 'Q', 'test/q.jpg') RETURNING id::text AS id`, [
        c.co.companyId,
      ])
    )[0]!.id;
    await expect(fromEstimate(c.as('owner'), 2000, bare)).rejects.toThrow('no_stock_item');
  });

  it('a product with a stock item but no closed run -> no_estimate', async () => {
    const q = (
      await adminRows<{ id: string }>(`INSERT INTO products (company_id, name, photo_path, stock_item_id) VALUES ($1, 'R', 'test/r.jpg', $2) RETURNING id::text AS id`, [
        c.co.companyId,
        c.cat.wood,
      ])
    )[0]!.id;
    await expect(fromEstimate(c.as('owner'), 2000, q)).rejects.toThrow('no_estimate');
  });

  it('accept_quote with draft project PRJ -> an order of 570000; PRJ accepted at 570000 / 95000, budget frozen; again -> already_decided', async () => {
    await expect(val(c.as('office'), 'SELECT app.accept_quote($1)::text AS v', [quote])).rejects.toThrow('invalid_transition');
    expect(await val<number>(c.as('office'), 'SELECT app.send_quote($1) AS v', [quote])).toBe(1);
    order = await val<string>(c.as('office'), 'SELECT app.accept_quote($1)::text AS v', [quote]);
    expect(await totals('sales_orders', order)).toEqual([475000, 95000, 570000]);
    const o = (await adminRows<{ status: string; number: number; quote: string; project: string }>(
      'SELECT status::text, number, quote_id::text AS quote, project_id::text AS project FROM sales_orders WHERE id = $1',
      [order],
    ))[0]!;
    expect(o).toEqual({ status: 'open', number: 1, quote, project: prj });
    const ol = await adminRows<{ id: string; qty: string; qb: string; ql: string }>(
      'SELECT id::text, qty::text, qty_base::text AS qb, quote_line_id::text AS ql FROM sales_order_lines WHERE sales_order_id = $1',
      [order],
    );
    expect(ol.length).toBe(1);
    expect(ol[0]!.qb).toBe('10.000');
    orderLine = ol[0]!.id;
    const p = (await adminRows<{ status: string; sale: string; vat: string; frozen: boolean }>(
      `SELECT p.status::text, p.sale_price_centimes::text AS sale, p.sale_vat_centimes::text AS vat, b.frozen_at IS NOT NULL AS frozen
         FROM projects p JOIN project_budgets b ON b.project_id = p.id WHERE p.id = $1`,
      [prj],
    ))[0]!;
    expect(p).toEqual({ status: 'accepted', sale: '570000', vat: '95000', frozen: true });
    expect((await adminRows<{ s: string }>('SELECT status::text AS s FROM quotes WHERE id = $1', [quote]))[0]!.s).toBe('accepted');
    await expect(val(c.as('office'), 'SELECT app.accept_quote($1)::text AS v', [quote])).rejects.toThrow('already_decided');
  });

  it('CHAIR opening 10 for 380000; delivery note from the order, 4 CHAIR on PRJ -> delivery -4 / -152000, project NULL (made item); order_progress 4', async () => {
    await opening(c, c.chair, '10', 380000);
    const dn = await createDn(c.as('office'), c.p.customer, [{ item_id: c.chair, qty: 4, sales_order_line_id: orderLine }], order, prj);
    const before = await moves(c.co.companyId, c.chair);
    expect(await postDn(c.as('office'), dn)).toBe(1);
    const after = (await moves(c.co.companyId, c.chair)).slice(before.length);
    expect(after).toEqual([{ type: 'delivery', qty: '-4.000', value: -152000, project: null, batch: null, source_type: 'delivery_note_line' }]);
    const prog = await t.asUser(c.as('checker'), (q) =>
      q<{ line: string; ordered: string; delivered: string; invoiced: string }>(
        'SELECT order_line_id::text AS line, ordered_qty_base::text AS ordered, delivered_qty_base::text AS delivered, invoiced_qty::text AS invoiced FROM app.order_progress($1)',
        [order],
      ),
    );
    expect(prog.map((r) => [r.line, Number(r.ordered), Number(r.delivered), Number(r.invoiced)])).toEqual([[orderLine, 10, 4, 0]]);
    expect(await level(c.chair)).toBe('6.000');
  });

  it('7 more on the order -> over_delivered, nothing posted', async () => {
    const dn = await createDn(c.as('office'), c.p.customer, [{ item_id: c.chair, qty: 7, sales_order_line_id: orderLine }], order);
    const before = (await moves(c.co.companyId, c.chair)).length;
    await expect(postDn(c.as('office'), dn)).rejects.toThrow('over_delivered');
    expect((await moves(c.co.companyId, c.chair)).length).toBe(before);
  });

  it('a delivery note on the order for another customer -> partner_mismatch', async () => {
    const other = await val<string>(c.as('office'), `SELECT app.create_customer('Autre', 'test/c2.jpg')::text AS v`);
    await expect(createDn(c.as('office'), other, [{ item_id: c.chair, qty: 1 }], order)).rejects.toThrow('partner_mismatch');
  });
});

describe('delivery notes: stock checks, FEFO, cancel, access', () => {
  let c: Co;
  let prj: string;
  let varnish: { item: string; b1: string; b2: string };

  beforeAll(async () => {
    c = await fresh();
    prj = await newProject(c);
    await t.asUser(c.as('owner'), (q) => q('SELECT app.accept_project($1, 100000, 0)', [prj]));
    await opening(c, c.chair, '10', 380000);
    await t.asUser(c.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 120000, 'test', NULL)`, [c.cat.wood, c.cat.warehouse]),
    );
    varnish = await t.asAdmin(async (q) => {
      const item = (
        await q<{ id: string }>(
          `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches)
           VALUES ($1, 'VARNISH', 'Vernis', 'test/varnish.jpg', $2, true) RETURNING id::text AS id`,
          [c.co.companyId, c.cat.piece],
        )
      )[0]!.id;
      // Expiry relative to app.today(): never expired whatever day the suite runs; B1 first.
      const batch = async (num: string, days: number) =>
        (
          await q<{ id: string }>(
            `INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, $3, app.today() + $4::int) RETURNING id::text AS id`,
            [c.co.companyId, item, num, days],
          )
        )[0]!.id;
      const b2 = await batch('B2', 225);
      const b1 = await batch('B1', 75);
      return { item, b1, b2 };
    });
    await opening(c, varnish.item, '5', 50000, varnish.b1);
    await opening(c, varnish.item, '10', 100000, varnish.b2);
  });

  it('20 CHAIR (6 + 10 short) -> insufficient_stock, 0 movements, status still draft, number NULL', async () => {
    const dn = await createDn(c.as('office'), c.p.customer, [{ item_id: c.chair, qty: 20 }]);
    const before = (await moves(c.co.companyId, c.chair)).length;
    await expect(postDn(c.as('office'), dn)).rejects.toThrow('insufficient_stock');
    expect((await moves(c.co.companyId, c.chair)).length).toBe(before);
    expect((await adminRows<{ s: string; n: number | null }>('SELECT status::text AS s, number AS n FROM delivery_notes WHERE id = $1', [dn]))[0]).toEqual({
      s: 'draft',
      n: null,
    });
  });

  it('a mixed note whose second line is short writes nothing for the first line either', async () => {
    const dn = await createDn(c.as('office'), c.p.customer, [
      { item_id: c.cat.wood, qty: 1 },
      { item_id: c.chair, qty: 11 },
    ]);
    const before = (await moves(c.co.companyId, c.cat.wood)).length;
    await expect(postDn(c.as('office'), dn)).rejects.toThrow('insufficient_stock');
    expect((await moves(c.co.companyId, c.cat.wood)).length).toBe(before);
  });

  it('8 VARNISH (batches) -> 2 movements: B1 -5, B2 -3', async () => {
    const dn = await createDn(c.as('office'), c.p.customer, [{ item_id: varnish.item, qty: 8 }]);
    await postDn(c.as('office'), dn);
    const m = (await moves(c.co.companyId, varnish.item)).filter((x) => x.type === 'delivery');
    expect(m.map((x) => [x.batch, x.qty, x.value])).toEqual([
      [varnish.b1, '-5.000', -50000],
      [varnish.b2, '-3.000', -30000],
    ]);
    expect(await level(varnish.item, varnish.b1)).toBe('0.000');
    expect(await level(varnish.item, varnish.b2)).toBe('7.000');
  });

  it('delivery note 2 WOOD (bought, CMUP 12000) on PRJ -> -24000 WITH project_id = PRJ', async () => {
    const dn = await createDn(c.as('office'), c.p.customer, [{ item_id: c.cat.wood, qty: 2 }], null, prj);
    const before = (await moves(c.co.companyId, c.cat.wood)).length;
    await postDn(c.as('office'), dn);
    const after = (await moves(c.co.companyId, c.cat.wood)).slice(before);
    expect(after).toEqual([{ type: 'delivery', qty: '-2.000', value: -24000, project: prj, batch: null, source_type: 'delivery_note_line' }]);
  });

  it('cancel_delivery_note -> one reversal per movement, levels back; again -> already_decided; blank reason -> invalid_event', async () => {
    const woodBefore = await level(c.cat.wood);
    const dn = await createDn(c.as('office'), c.p.customer, [{ item_id: varnish.item, qty: 6 }, { item_id: c.cat.wood, qty: 2 }], null, prj);
    await postDn(c.as('office'), dn);
    expect(await level(varnish.item, varnish.b2)).toBe('1.000');
    const revBefore = (
      await adminRows<{ n: number }>(`SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1 AND movement_type = 'reversal'`, [
        c.co.companyId,
      ])
    )[0]!.n;
    await expect(t.asUser(c.as('office'), (q) => q(`SELECT app.cancel_delivery_note_once(NULL, $1, ' ')`, [dn]))).rejects.toThrow('invalid_event');
    await t.asUser(c.as('office'), (q) => q(`SELECT app.cancel_delivery_note_once(NULL, $1, 'erreur')`, [dn]));
    expect(await level(varnish.item, varnish.b2)).toBe('7.000');
    expect(await level(c.cat.wood)).toBe(woodBefore);
    const rev = await adminRows<{ type: string; qty: string; value: string; project: string | null; st: string }>(
      `SELECT movement_type::text AS type, qty_base::text AS qty, value_centimes::text AS value, project_id::text AS project, source_type AS st
         FROM stock_movements WHERE company_id = $1 AND movement_type = 'reversal' ORDER BY seq`,
      [c.co.companyId],
    );
    expect(rev.slice(revBefore)).toEqual([
      { type: 'reversal', qty: '6.000', value: '60000', project: prj, st: 'delivery_note_line' },
      { type: 'reversal', qty: '2.000', value: '24000', project: prj, st: 'delivery_note_line' },
    ]);
    expect((await adminRows<{ s: string }>('SELECT status::text AS s FROM delivery_notes WHERE id = $1', [dn]))[0]!.s).toBe('cancelled');
    await expect(t.asUser(c.as('office'), (q) => q(`SELECT app.cancel_delivery_note_once(NULL, $1, 'x')`, [dn]))).rejects.toThrow('already_decided');
  });

  it('posted delivery note immutable for app_owner (header and lines); post again -> already_decided', async () => {
    const dn = await createDn(c.as('office'), c.p.customer, [{ item_id: c.cat.wood, qty: 1 }]);
    await postDn(c.as('office'), dn);
    await expect(postDn(c.as('office'), dn)).rejects.toThrow('already_decided');
    for (const sql of [
      'UPDATE delivery_note_lines SET qty = 2 WHERE delivery_note_id = $1',
      'DELETE FROM delivery_note_lines WHERE delivery_note_id = $1',
      'UPDATE delivery_notes SET delivery_date = delivery_date - 1 WHERE id = $1',
    ]) {
      await expect(
        t.asAdmin(async (q) => {
          await q('SET LOCAL ROLE app_owner');
          await q(sql, [dn]);
        }),
      ).rejects.toThrow('immutable_row');
    }
  });

  it('delivery note has no price column', async () => {
    const cols = await adminRows<{ c: string }>(
      `SELECT column_name AS c FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name IN ('delivery_notes', 'delivery_note_lines') AND column_name LIKE '%centimes%'`,
    );
    expect(cols).toEqual([]);
  });

  it('sales orders by hand: numbered at creation; close / cancel; a delivered order cannot be cancelled', async () => {
    const so = await val<string>(c.as('office'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
      c.p.customer,
      JSON.stringify([chairLine(c, 2, 10000)]),
    ]);
    const h = (await adminRows<{ status: string; number: number }>('SELECT status::text, number FROM sales_orders WHERE id = $1', [so]))[0]!;
    expect(h.status).toBe('open');
    expect(h.number).toBeGreaterThanOrEqual(1);
    expect(await totals('sales_orders', so)).toEqual([16667, 3333, 20000]);
    await expect(val(c.as('office'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [c.p.customer, '[]'])).rejects.toThrow(
      'empty_document',
    );
    // A line delivered from the order (matched to its only CHAIR line), then cancel -> document_linked.
    const dn = await createDn(c.as('office'), c.p.customer, [{ item_id: c.chair, qty: 1 }], so);
    await postDn(c.as('office'), dn);
    const linked = await adminRows<{ ol: string | null }>('SELECT sales_order_line_id::text AS ol FROM delivery_note_lines WHERE delivery_note_id = $1', [
      dn,
    ]);
    expect(linked[0]!.ol).not.toBeNull();
    await expect(t.asUser(c.as('office'), (q) => q('SELECT app.cancel_sales_order($1)', [so]))).rejects.toThrow('document_linked');
    await t.asUser(c.as('office'), (q) => q('SELECT app.close_sales_order($1)', [so]));
    await expect(t.asUser(c.as('office'), (q) => q('SELECT app.close_sales_order($1)', [so]))).rejects.toThrow('invalid_transition');
    await expect(createDn(c.as('office'), c.p.customer, [{ item_id: c.chair, qty: 1 }], so)).rejects.toThrow('invalid_transition');
    await expect(
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_owner');
        await q('UPDATE sales_order_lines SET qty = 9 WHERE sales_order_id = $1', [so]);
      }),
    ).rejects.toThrow('immutable_row');
  });

  it('access: warehouse cannot post (forbidden_role) nor read; office posts; B -> not_found', async () => {
    const dn = await createDn(c.as('office'), c.p.customer, [{ item_id: c.cat.wood, qty: 1 }]);
    await expect(postDn(c.as('magasin'), dn)).rejects.toThrow('forbidden_role');
    await expect(postDn(c.as('checker'), dn)).rejects.toThrow('forbidden_role');
    expect((await t.asUser(c.as('magasin'), (q) => q('SELECT id FROM delivery_notes'))).length).toBe(0);
    const bAdmin = { userId: B.userIds.admin, companyId: B.companyId };
    await expect(postDn(bAdmin, dn)).rejects.toThrow('not_found');
    await expect(t.asUser(bAdmin, (q) => q(`SELECT app.cancel_delivery_note_once(NULL, $1, 'x')`, [dn]))).rejects.toThrow('not_found');
    await expect(t.asUser(bAdmin, (q) => q('SELECT * FROM app.order_progress($1)', [dn]))).rejects.toThrow('not_found');
    await expect(createDn(bAdmin, c.p.customer, [{ item_id: c.cat.wood, qty: 1 }])).rejects.toThrow('not_found');
  });

  it('audit rows for quote, order and delivery note writes', async () => {
    await createQuote(c.as('office'), c.p.customer, [chairLine(c, 1, 100)]);
    const rows = await adminRows<{ tbl: string }>(
      `SELECT DISTINCT table_name AS tbl FROM audit_log WHERE company_id = $1
          AND table_name IN ('quotes', 'quote_lines', 'sales_orders', 'sales_order_lines', 'delivery_notes', 'delivery_note_lines')
        ORDER BY 1`,
      [c.co.companyId],
    );
    expect(rows.map((r) => r.tbl)).toEqual(['delivery_note_lines', 'delivery_notes', 'quote_lines', 'quotes', 'sales_order_lines', 'sales_orders']);
  });

  it('creating a delivery note without an active default warehouse raises no_default_location, not invalid_event (BUG-014)', async () => {
    const f = await fresh();
    await t.asAdmin((q) => q('UPDATE locations SET active = false WHERE company_id = $1 AND is_default', [f.co.companyId]));
    await expect(createDn(f.as('office'), f.p.customer, [{ item_id: f.cat.wood, qty: 1 }])).rejects.toThrow('no_default_location');
  });
});
