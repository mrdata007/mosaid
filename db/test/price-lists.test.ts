// 0089 (wholesale G2, REVIEW STOP money): price lists, quantity rules, customer prices, the line discount
// columns and the discount limit. Every expected price below is worked out by hand from the setup.
// Test values only (prices, rates).
//
// Setup (company first WITHOUT VAT in prices = HT):
//   item Carreau: base unit piece, packaging box = 12 pieces; sale price 1 000 / piece HT, VAT 2000 bp.
//   list "Gros" (made HT), customer A's list:
//     R1  item, unit box, min 0     fixed 11 000 / box
//     R2  item, unit box, min 10    discount 1500 bp (off 1 000 x 12 = 12 000 -> 10 200)
//     R3  item, no unit, min 0      fixed 900 / piece, valid_to = yesterday (ended)
//     R4  item, no unit, min 50     discount 1000 bp (min in pieces)
//   customer B: own price 950 / piece (no unit), no list. customer C: nothing.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { seedEstimateFixture } from './fixtures/estimate.js';
import { seedChair, seedCompany, seedPartners, type Role } from '../src/seed.js';

let t: TestDb;
let c: InvoicingCo;
let other: InvoicingCo;
let item = '';
let gros = '';
let A = '';
let B = '';
let C = '';
const rules: Record<string, string> = {};

async function val<T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(who, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
const owner = () => c.as('owner');
const json = (o: unknown) => JSON.stringify(o);
const saveList = (p: object, who: UserCtx = owner()) => val<string>(who, 'SELECT app.save_price_list($1::jsonb)::text AS v', [json(p)]);
const saveRule = (p: object, who: UserCtx = owner()) => val<string>(who, 'SELECT app.save_price_list_rule($1::jsonb)::text AS v', [json(p)]);
const saveCustomerPrice = (p: object, who: UserCtx = owner()) =>
  val<string>(who, 'SELECT app.save_customer_price($1::jsonb)::text AS v', [json(p)]);
const newCustomer = (name: string, co: InvoicingCo = c) =>
  val<string>(co.as('owner'), 'SELECT app.create_customer($1, $2)::text AS v', [name, `file:${randomUUID()}`]);
const setMode = (incl: boolean) => t.asUser(owner(), (q) => q('SELECT app.set_company_prices_include_vat($1)', [incl]));

type Answer = { price: number | null; list: number | null; discount: number | null; source: string | null; rule: string | null };
async function price(customer: string | null, unit: string | null, qty: number, who: UserCtx = owner(), on: string | null = null): Promise<Answer> {
  const rows = await t.asUser(who, (q) =>
    q<{ price: string | null; list: string | null; discount: number | null; source: string | null; rule: string | null }>(
      `SELECT (a).price_centimes::text AS price, (a).list_price_centimes::text AS list, (a).discount_bp AS discount, (a).source,
              (a).rule_id::text AS rule
         FROM (SELECT app.price_for($1, $2, $3, $4, $5::date) AS a) x`,
      [customer, item, unit, qty, on],
    ),
  );
  const r = rows[0]!;
  return { price: r.price === null ? null : Number(r.price), list: r.list === null ? null : Number(r.list), discount: r.discount, source: r.source, rule: r.rule };
}
const box = () => c.cat.box;
const piece = () => c.cat.piece;

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Grossiste G2');
  other = await seedInvoicing(t, 'Grossiste Voisin G2');
  await setMode(false);
  item = await val<string>(owner(), 'SELECT app.save_item($1::jsonb)::text AS v', [
    json({
      name: 'Carreau 60x60',
      base_unit_id: c.cat.piece,
      sale_price_centimes: 1000,
      sale_vat_rate_bp: 2000,
      packagings: [{ unit_id: c.cat.box, factor_to_base: 12, label: 'Carton de 12' }],
    }),
  ]);
  gros = await saveList({ name: 'Gros' });
  const yesterday = await val<string>(owner(), `SELECT (app.today() - 1)::text AS v`);
  rules.R1 = await saveRule({ price_list_id: gros, item_id: item, unit_id: c.cat.box, fixed_price_centimes: 11000 });
  rules.R2 = await saveRule({ price_list_id: gros, item_id: item, unit_id: c.cat.box, min_qty: 10, discount_bp: 1500 });
  rules.R3 = await saveRule({ price_list_id: gros, item_id: item, fixed_price_centimes: 900, valid_to: yesterday });
  rules.R4 = await saveRule({ price_list_id: gros, item_id: item, min_qty: 50, discount_bp: 1000 });
  A = await newCustomer('Client A');
  B = await newCustomer('Client B');
  C = await newCustomer('Client C');
  await t.asUser(owner(), (q) => q('SELECT app.set_customer_price_list($1, $2)', [A, gros]));
  await saveCustomerPrice({ customer_id: B, item_id: item, price_centimes: 950 });
});
afterAll(async () => {
  await t.db.close();
});

describe('the proposed price, hand-checked (HT company, then TTC)', () => {
  it('HT: eight calls to the centime', async () => {
    // 1. A, 1 piece: no rule reached (R3 ended, R4 needs 50 pieces, R1 / R2 are box rules) -> item price.
    expect(await price(A, piece(), 1)).toEqual({ price: 1000, list: 1000, discount: null, source: 'item', rule: null });
    // 2. A, 1 box: R1 (box rule, min 0).
    expect(await price(A, box(), 1)).toEqual({ price: 11000, list: 11000, discount: null, source: 'rule', rule: rules.R1 });
    // 3. A, 10 boxes: R2 (highest min reached) -> 12 000 - 15 % = 10 200.
    expect(await price(A, box(), 10)).toEqual({ price: 10200, list: 12000, discount: 1500, source: 'rule', rule: rules.R2 });
    // 4. A, 60 pieces: R4 (min 50 pieces) -> 1 000 - 10 % = 900.
    expect(await price(A, piece(), 60)).toEqual({ price: 900, list: 1000, discount: 1000, source: 'rule', rule: rules.R4 });
    // 5. A, 5 boxes (= 60 pieces): a rule naming the unit beats a rule without one -> R1.
    expect(await price(A, box(), 5)).toEqual({ price: 11000, list: 11000, discount: null, source: 'rule', rule: rules.R1 });
    // 6. B, own price: 950 / piece; 2 boxes -> 950 x 12 = 11 400 per box.
    expect(await price(B, piece(), 1)).toEqual({ price: 950, list: 950, discount: null, source: 'customer', rule: null });
    expect(await price(B, box(), 2)).toEqual({ price: 11400, list: 11400, discount: null, source: 'customer', rule: null });
    // 7. C, no list, no default list: 1 000 x 12 per box.
    expect(await price(C, box(), 10)).toEqual({ price: 12000, list: 12000, discount: null, source: 'item', rule: null });
    // 8. "Gros" becomes the default list: C, 10 boxes -> R2.
    await saveList({ id: gros, is_default: true });
    expect(await price(C, box(), 10)).toEqual({ price: 10200, list: 12000, discount: 1500, source: 'rule', rule: rules.R2 });
    // no customer at all: default list too
    expect(await price(null, box(), 10)).toMatchObject({ price: 10200, rule: rules.R2 });
    // R3 still applies on a date inside its validity
    const yesterday = await val<string>(owner(), `SELECT (app.today() - 1)::text AS v`);
    expect(await price(A, piece(), 1, owner(), yesterday)).toEqual({ price: 900, list: 900, discount: null, source: 'rule', rule: rules.R3 });
  });

  it('TTC: the same calls after the company switches to prices with VAT (stored rows untouched)', async () => {
    await setMode(true);
    try {
      // item 1 000 HT -> 1 200 TTC
      expect(await price(A, piece(), 1)).toMatchObject({ price: 1200, source: 'item' });
      // R1 fixed 11 000 in a HT list -> 13 200
      expect(await price(A, box(), 1)).toMatchObject({ price: 13200, list: 13200, rule: rules.R1 });
      // R2: list 12 000 HT -> 14 400 TTC, net round(14 400 x 0.85) = 12 240
      expect(await price(A, box(), 10)).toEqual({ price: 12240, list: 14400, discount: 1500, source: 'rule', rule: rules.R2 });
      // R4: 1 200 - 10 % = 1 080
      expect(await price(A, piece(), 60)).toMatchObject({ price: 1080, list: 1200, discount: 1000 });
      // B: 950 HT -> 1 140; per box 11 400 HT -> 13 680
      expect(await price(B, piece(), 1)).toMatchObject({ price: 1140, source: 'customer' });
      expect(await price(B, box(), 2)).toMatchObject({ price: 13680, source: 'customer' });
      expect(await price(C, box(), 10)).toMatchObject({ price: 12240, rule: rules.R2 });
      // a customer price typed now (TTC) is converted back when the company returns to HT:
      // 1 500 TTC -> 1 500 - round(1 500 x 2000 / 12000) = 1 250 HT
      const D = await newCustomer('Client D');
      await saveCustomerPrice({ customer_id: D, item_id: item, price_centimes: 1500 });
      expect(await price(D, piece(), 1)).toMatchObject({ price: 1500 });
      await setMode(false);
      expect(await price(D, piece(), 1)).toMatchObject({ price: 1250 });
    } finally {
      await setMode(false);
    }
  });

  it('customer price on the box beats the per-piece one; an ended customer price is ignored', async () => {
    const E = await newCustomer('Client E');
    await saveCustomerPrice({ customer_id: E, item_id: item, price_centimes: 800 });
    const onBox = await saveCustomerPrice({ customer_id: E, item_id: item, unit_id: box(), price_centimes: 9000 });
    expect(await price(E, box(), 1)).toMatchObject({ price: 9000, source: 'customer' });
    expect(await price(E, piece(), 3)).toMatchObject({ price: 800, source: 'customer' });
    const yesterday = await val<string>(owner(), `SELECT (app.today() - 1)::text AS v`);
    await saveCustomerPrice({ id: onBox, valid_to: yesterday });
    expect(await price(E, box(), 1)).toMatchObject({ price: 9600, source: 'customer' });
  });

  it('an item without a sale price: discount rules skipped, fixed rules apply, else null (no proposal)', async () => {
    const bare = await val<string>(owner(), 'SELECT app.save_item($1::jsonb)::text AS v', [json({ name: 'Sans prix', base_unit_id: piece() })]);
    const list = await saveList({ name: 'Bare' });
    const F = await newCustomer('Client F');
    await t.asUser(owner(), (q) => q('SELECT app.set_customer_price_list($1, $2)', [F, list]));
    await saveRule({ price_list_id: list, item_id: bare, min_qty: 1, discount_bp: 500 });
    const ask = async () =>
      (await t.asUser(owner(), (q) => q<{ p: string | null }>('SELECT (app.price_for($1, $2, NULL, 1)).price_centimes::text AS p', [F, bare])))[0]!.p;
    expect(await ask()).toBeNull();
    // the discount rule (min 1) would come first but cannot apply: the fixed one (min 0) does
    await saveRule({ price_list_id: list, item_id: bare, fixed_price_centimes: 777 });
    expect(await ask()).toBe('777');
  });

  it('a rule / customer price in the other VAT mode for an item without a sale rate: skipped and flagged, never converted', async () => {
    const bare = await val<string>(owner(), 'SELECT app.save_item($1::jsonb)::text AS v', [json({ name: 'Sans taux', base_unit_id: piece() })]);
    const K = await newCustomer('Client K');
    await saveCustomerPrice({ customer_id: K, item_id: bare, price_centimes: 300 }); // typed HT
    const ask = async () =>
      (
        await t.asUser(owner(), (q) =>
          q<{ p: string | null; f: boolean }>('SELECT (a).price_centimes::text AS p, (a).vat_mode_skipped AS f FROM (SELECT app.price_for($1, $2, NULL, 1) AS a) x', [K, bare]),
        )
      )[0]!;
    expect(await ask()).toEqual({ p: '300', f: false });
    await setMode(true);
    try {
      expect(await ask()).toEqual({ p: null, f: true });
    } finally {
      await setMode(false);
    }
  });

  it('an archived or out-of-date customer list falls back to the default list', async () => {
    const old = await saveList({ name: 'Ancienne', valid_to: '2020-01-01' });
    const G = await newCustomer('Client G');
    await t.asUser(owner(), (q) => q('SELECT app.set_customer_price_list($1, $2)', [G, old]));
    await saveRule({ price_list_id: old, item_id: item, fixed_price_centimes: 1 });
    expect(await price(G, box(), 10)).toMatchObject({ price: 10200, rule: rules.R2 });
  });

  it('deleted rule no longer applies; errors: unknown / other company item or customer -> not_found, unit not packaged -> no_conversion', async () => {
    const list = await saveList({ name: 'Temp' });
    const H = await newCustomer('Client H');
    await t.asUser(owner(), (q) => q('SELECT app.set_customer_price_list($1, $2)', [H, list]));
    const r = await saveRule({ price_list_id: list, item_id: item, fixed_price_centimes: 5 });
    expect(await price(H, piece(), 1)).toMatchObject({ price: 5, rule: r });
    await t.asUser(owner(), (q) => q('SELECT app.delete_price_list_rule($1)', [r]));
    expect(await price(H, piece(), 1)).toMatchObject({ price: 1000, source: 'item' });
    await expect(t.asUser(owner(), (q) => q('SELECT app.delete_price_list_rule($1)', [r]))).rejects.toThrow('not_found');
    const otherCustomer = await newCustomer('Voisin', other);
    await expect(price(otherCustomer, piece(), 1)).rejects.toThrow('not_found');
    await expect(t.asUser(owner(), (q) => q('SELECT app.price_for(NULL, $1, NULL, 1)', [other.cat.wood]))).rejects.toThrow('not_found');
    await expect(t.asUser(owner(), (q) => q('SELECT app.price_for(NULL, $1, $2, 1)', [c.cat.wood, box()]))).rejects.toThrow('no_conversion');
  });

  it('rights: sale_prices.view to read (checker yes, worker / magasin no)', async () => {
    expect(await price(A, box(), 10, c.as('checker'))).toMatchObject({ price: 10200 });
    await expect(price(A, box(), 10, c.as('worker'))).rejects.toThrow('forbidden_role');
    await expect(price(A, box(), 10, c.as('magasin'))).rejects.toThrow('forbidden_role');
  });
});

describe('writes and their checks', () => {
  it('pricelists.manage: admin (and the owner) may; ventes (Verdict F2), checker, finance may not', async () => {
    await saveList({ name: 'Admin' }, c.as('admin'));
    await expect(saveList({ name: 'Non' }, c.as('ventes'))).rejects.toThrow('forbidden_role');
    await expect(saveList({ name: 'Non' }, c.as('checker'))).rejects.toThrow('forbidden_role');
    await expect(saveList({ name: 'Non' }, c.as('finance'))).rejects.toThrow('forbidden_role');
    await expect(saveRule({ price_list_id: gros, item_id: item, fixed_price_centimes: 1 }, c.as('checker'))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(c.as('checker'), (q) => q('SELECT app.set_customer_price_list($1, NULL)', [A]))).rejects.toThrow('forbidden_role');
  });

  it('one default list per company; archiving clears it; prices_include_vat copied at creation', async () => {
    const x = await saveList({ name: 'Défaut 2', is_default: true });
    const rows = await t.asAdmin((q) =>
      q<{ id: string; is_default: boolean }>('SELECT id::text, is_default FROM price_lists WHERE company_id = $1 AND is_default', [c.co.companyId]),
    );
    expect(rows).toEqual([{ id: x, is_default: true }]);
    await t.asUser(owner(), (q) => q('SELECT app.archive_price_list($1)', [x]));
    const after = await t.asAdmin((q) => q<{ active: boolean; is_default: boolean; incl: boolean }>(
      'SELECT active, is_default, prices_include_vat AS incl FROM price_lists WHERE id = $1', [x]));
    expect(after).toEqual([{ active: false, is_default: false, incl: false }]);
    await expect(saveList({ id: x, is_default: true })).rejects.toThrow('invalid_event');
    await saveList({ id: gros, is_default: true });
  });

  it('rule checks: one of fixed / discount, unit needs item, packaging only, duplicate, bad numbers and dates', async () => {
    const L = await saveList({ name: 'Checks' });
    await expect(saveRule({ price_list_id: L, item_id: item })).rejects.toThrow('invalid_event');
    await expect(saveRule({ price_list_id: L, item_id: item, fixed_price_centimes: 1, discount_bp: 1 })).rejects.toThrow('invalid_event');
    await expect(saveRule({ price_list_id: L, unit_id: box(), fixed_price_centimes: 1 })).rejects.toThrow('invalid_event');
    // F3: a fixed price on every item is refused (function and table); a discount on every item is fine
    await expect(saveRule({ price_list_id: L, fixed_price_centimes: 500 })).rejects.toThrow('invalid_event');
    await expect(
      t.asAdmin((q) =>
        q(`INSERT INTO price_list_rules (company_id, price_list_id, fixed_price_centimes, created_by) VALUES ($1, $2, 500, $3)`, [
          c.co.companyId,
          L,
          c.co.userIds.owner,
        ]),
      ),
    ).rejects.toThrow();
    await saveRule({ price_list_id: L, discount_bp: 100 });
    await expect(saveRule({ price_list_id: L, item_id: c.cat.wood, unit_id: box(), fixed_price_centimes: 1 })).rejects.toThrow('no_conversion');
    await expect(saveRule({ price_list_id: L, item_id: item, discount_bp: 10001 })).rejects.toThrow('invalid_amount');
    await expect(saveRule({ price_list_id: L, item_id: item, fixed_price_centimes: -1 })).rejects.toThrow('invalid_amount');
    await expect(saveRule({ price_list_id: L, item_id: item, min_qty: -1, fixed_price_centimes: 1 })).rejects.toThrow('invalid_quantity');
    await expect(saveRule({ price_list_id: L, item_id: item, fixed_price_centimes: 1, valid_from: '2026-02-01', valid_to: '2026-01-01' })).rejects.toThrow(
      'invalid_date',
    );
    await expect(saveRule({ price_list_id: other.cat.wood, item_id: item, fixed_price_centimes: 1 })).rejects.toThrow('not_found');
    await expect(saveRule({ price_list_id: L, item_id: other.cat.wood, fixed_price_centimes: 1 })).rejects.toThrow('not_found');
    // base unit sent = stored as no unit -> same key as the rule without unit
    await saveRule({ price_list_id: L, item_id: item, unit_id: piece(), fixed_price_centimes: 1 });
    await expect(saveRule({ price_list_id: L, item_id: item, fixed_price_centimes: 2 })).rejects.toThrow('duplicate_rule');
    // switching a rule from fixed to discount on update
    const r = await saveRule({ price_list_id: L, item_id: item, min_qty: 5, fixed_price_centimes: 3 });
    await saveRule({ id: r, discount_bp: 250 });
    const row = await t.asAdmin((q) => q<{ f: string | null; d: number | null }>('SELECT fixed_price_centimes::text AS f, discount_bp AS d FROM price_list_rules WHERE id = $1', [r]));
    expect(row).toEqual([{ f: null, d: 250 }]);
    await expect(saveRule({ id: r, price_list_id: gros })).rejects.toThrow('invalid_event');
  });

  it('customer price checks: duplicate key, unit, amount; delete; other company', async () => {
    await expect(saveCustomerPrice({ customer_id: B, item_id: item, price_centimes: 1 })).rejects.toThrow('duplicate_rule');
    await expect(saveCustomerPrice({ customer_id: B, item_id: c.cat.wood, unit_id: box(), price_centimes: 1 })).rejects.toThrow('no_conversion');
    await expect(saveCustomerPrice({ customer_id: B, item_id: c.cat.wood, price_centimes: -5 })).rejects.toThrow('invalid_amount');
    await expect(saveCustomerPrice({ customer_id: B, item_id: other.cat.wood, price_centimes: 5 })).rejects.toThrow('not_found');
    const id = await saveCustomerPrice({ customer_id: B, item_id: c.cat.wood, price_centimes: 5 });
    await expect(t.asUser(other.as('owner'), (q) => q('SELECT app.delete_customer_price($1)', [id]))).rejects.toThrow('not_found');
    await t.asUser(owner(), (q) => q('SELECT app.delete_customer_price($1)', [id]));
    await expect(t.asUser(owner(), (q) => q('SELECT app.delete_customer_price($1)', [id]))).rejects.toThrow('not_found');
  });

  it('no direct write; RLS hides lists from a member without sale_prices.view and from another company; audited', async () => {
    await expect(t.asUser(owner(), (q) => q(`UPDATE price_lists SET name = 'x' WHERE id = $1`, [gros]))).rejects.toThrow();
    await expect(t.asUser(owner(), (q) => q(`DELETE FROM price_list_rules WHERE id = $1`, [rules.R1]))).rejects.toThrow();
    const n = async (who: UserCtx) => (await t.asUser(who, (q) => q<{ n: number }>('SELECT count(*)::int AS n FROM price_lists')))[0]!.n;
    expect(await n(c.as('worker'))).toBe(0);
    expect(await n(other.as('owner'))).toBe(0);
    expect(await n(c.as('checker'))).toBeGreaterThan(0);
    const audit = await t.asAdmin((q) =>
      q<{ table_name: string }>(`SELECT DISTINCT table_name FROM audit_log WHERE table_name IN ('price_lists', 'price_list_rules', 'customer_item_prices') ORDER BY 1`),
    );
    expect(audit.map((r) => r.table_name)).toEqual(['customer_item_prices', 'price_list_rules', 'price_lists']);
  });

  it('preview: each live rule with the price it gives its own item', async () => {
    const rows = await t.asUser(owner(), (q) =>
      q<{ rule_id: string; item_price: string | null; price: string | null }>(
        'SELECT rule_id::text, item_price_centimes::text AS item_price, price_centimes::text AS price FROM app.price_list_preview($1)',
        [gros],
      ),
    );
    const by = Object.fromEntries(rows.map((r) => [r.rule_id, [r.item_price, r.price]]));
    expect(by[rules.R1!]).toEqual(['12000', '11000']);
    expect(by[rules.R2!]).toEqual(['12000', '10200']);
    expect(by[rules.R3!]).toEqual(['1000', '900']);
    expect(by[rules.R4!]).toEqual(['1000', '900']);
  });
});

describe('lines: list price, discount, rule (G-2) and the discount limit', () => {
  const line = (unitPrice: number, extra: object = {}) => ({ item_id: item, unit_id: box(), qty: 10, unit_price_centimes: unitPrice, vat_rate_bp: 2000, ...extra });
  const quote = (lines: object[], who: UserCtx = owner(), customer = A) =>
    val<string>(who, 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [customer, json(lines)]);

  const fields = (table: 'quote_lines' | 'sales_order_lines', col: 'quote_id' | 'sales_order_id', id: string) =>
    t.asAdmin((x) =>
      x<{ l: string | null; d: number | null; r: string | null }>(
        `SELECT list_price_centimes::text AS l, discount_bp AS d, price_rule_id::text AS r FROM ${table} WHERE ${col} = $1 ORDER BY position`,
        [id],
      ),
    );

  it('the server fills list price / discount / rule from its own proposal; client list price and rule id are ignored', async () => {
    const q1 = await quote([line(10200, { list_price_centimes: 12000, discount_bp: 1500, price_rule_id: rules.R2 })]);
    expect(await fields('quote_lines', 'quote_id', q1)).toEqual([{ l: '12000', d: 1500, r: rules.R2 }]);
    const ht = await t.asAdmin((x) => x<{ ht: string }>('SELECT ht_centimes::text AS ht FROM quotes WHERE id = $1', [q1]));
    expect(ht[0]!.ht).toBe('102000');
    // An explicitly supplied amount is manual even when it equals the proposal.
    expect(await fields('quote_lines', 'quote_id', await quote([line(10200)]))).toEqual([{ l: '10200', d: null, r: null }]);
    // a lying list price and an unknown rule id are ignored
    expect(await fields('quote_lines', 'quote_id', await quote([line(10200, { list_price_centimes: 99, price_rule_id: randomUUID() })]))).toEqual([
      { l: '12000', d: 1500, r: rules.R2 },
    ]);
    const staleRule = await quote([line(11300, { price_rule_id: rules.R2 })]);
    const stale = await t.asAdmin(x => x('SELECT price_source, price_rule_id FROM quote_lines WHERE quote_id=$1', [staleRule]));
    expect(stale).toEqual([{ price_source: 'manual', price_rule_id: null }]);
    // a Rem.% typed by the person: 12 000 - 20 % = 9 600
    expect(await fields('quote_lines', 'quote_id', await quote([line(9600, { discount_bp: 2000 })]))).toEqual([{ l: '12000', d: 2000, r: null }]);
    // a typed price that is neither: nothing shown
    expect(await fields('quote_lines', 'quote_id', await quote([line(10201, { list_price_centimes: 12000, discount_bp: 1500 })]))).toEqual([
      { l: null, d: null, r: null },
    ]);
    // a free-text line: nothing
    expect(
      await fields('quote_lines', 'quote_id', await quote([{ description: 'Pose', qty: 1, unit_price_centimes: 5, vat_rate_bp: 2000, discount_bp: 100 }])),
    ).toEqual([{ l: null, d: null, r: null }]);
    await expect(quote([line(10200, { discount_bp: 10001 })])).rejects.toThrow('invalid_event');
    await expect(quote([line(10200, { discount_bp: '15' })])).rejects.toThrow('invalid_event');
    // the net rule also holds on UPDATE (no writer updates; a direct change is refused)
    await expect(t.asAdmin((x) => x('UPDATE quote_lines SET discount_bp = 1 WHERE quote_id = $1', [q1]))).rejects.toThrow('invalid_event');
  });

  it('the order made from the quote copies the three; a direct order gets them from the server too', async () => {
    const q = await quote([line(9600, { discount_bp: 2000 })]);
    const order = await val<string>(owner(), 'SELECT app.confirm_quote($1)::text AS v', [q]);
    expect(await fields('sales_order_lines', 'sales_order_id', order)).toEqual([{ l: '12000', d: 2000, r: null }]);
    const direct = await val<string>(owner(), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
      A,
      json([line(10200, { price_source: 'rule', list_price_centimes: 1 }), line(9000),
        { item_id: item, unit_id: box(), qty: 10, vat_rate_bp: 2000 }]),
    ]);
    expect(await fields('sales_order_lines', 'sales_order_id', direct)).toEqual([
      { l: '12000', d: 1500, r: rules.R2 },
      { l: '9000', d: null, r: null },
      { l: '12000', d: 1500, r: rules.R2 },
    ]);
    const sources = await t.asAdmin(x => x<{ price_source: string }>(
      'SELECT price_source FROM sales_order_lines WHERE sales_order_id=$1 ORDER BY position', [direct]));
    expect(sources.map(l => l.price_source)).toEqual(['rule', 'manual', 'catalog']);
  });

  it('keeps the exact discounted unit for the limit calculation, including fractional centimes', async () => {
    const rows = await t.asAdmin((q) => q<{ scaled: number }>(`
      SELECT (app._limit_net(net, list, discount) * 10000)::integer AS scaled
      FROM (VALUES (1, 6, 7, 900), (2, 7, NULL, NULL), (3, 7, 7, 0), (4, 0, 7, 10000))
        AS inputs(position, net, list, discount) ORDER BY position
    `));
    expect(rows.map((r) => r.scaled)).toEqual([63_700, 70_000, 70_000, 0]);
  });

  it('keeps both individually approved prices when the editor reorders two existing lines', async () => {
    const id = await quote([line(6000), line(6500)]);
    const saved = await t.asAdmin(q => q<{ id: string }>('SELECT id FROM quote_lines WHERE quote_id=$1 ORDER BY position', [id]));
    const reordered = [line(6500, { quote_line_id: saved[1]!.id }), line(6000, { quote_line_id: saved[0]!.id })];
    await t.asUser(c.as('ventes'), q => q('SELECT app.update_quote($1, $2::jsonb, NULL)', [id, json(reordered)]));
    const rows = await t.asAdmin(q => q<{ id: string; price: number }>(
      'SELECT id, unit_price_centimes::int AS price FROM quote_lines WHERE quote_id=$1 ORDER BY position', [id]));
    expect(rows).toEqual([{ id: saved[1]!.id, price: 6500 }, { id: saved[0]!.id, price: 6000 }]);
  });

  it('F4: a quote edit does not judge again a line nobody touched; a touched line is judged', async () => {
    const ventes = c.as('ventes');
    // the owner grants 50 % on one line
    const q = await quote([line(6000), { item_id: c.cat.wood, qty: 1, unit_price_centimes: 100, vat_rate_bp: 2000 }]);
    // ventes changes the other line only: the 50 % line passes untouched
    await t.asUser(ventes, (x) =>
      x('SELECT app.update_quote($1, $2::jsonb, NULL)', [q, json([line(6000), { item_id: c.cat.wood, qty: 2, unit_price_centimes: 100, vat_rate_bp: 2000 }])]),
    );
    // ventes changes the quantity of the 50 % line: judged, refused
    await expect(
      t.asUser(ventes, (x) => x('SELECT app.update_quote($1, $2::jsonb, NULL)', [q, json([{ ...line(6000), qty: 11 }])])),
    ).rejects.toThrow('discount_over_limit');
    // the customer or the VAT mode changes (no op does it today; admin here): every line is judged again
    const edit = () =>
      t.asUser(ventes, (x) =>
        x('SELECT app.update_quote($1, $2::jsonb, NULL)', [q, json([line(6000), { item_id: c.cat.wood, qty: 3, unit_price_centimes: 100, vat_rate_bp: 2000 }])]),
      );
    await edit(); // same basis: the 50 % line is skipped
    await t.asAdmin((x) => x('UPDATE quotes SET customer_id = $2 WHERE id = $1', [q, B]));
    await expect(edit()).rejects.toThrow('discount_over_limit');
    await t.asAdmin((x) => x('UPDATE quotes SET customer_id = $2, prices_include_vat = NOT prices_include_vat WHERE id = $1', [q, A]));
    await expect(edit()).rejects.toThrow('discount_over_limit');
  });

  it('sales_order_lines have no update path (the limit trigger is INSERT-only): written-once trigger, no app.* function updates them', async () => {
    const order = await val<string>(owner(), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [A, json([line(10200)])]);
    await expect(t.asAdmin((x) => x('UPDATE sales_order_lines SET unit_price_centimes = 1 WHERE sales_order_id = $1', [order]))).rejects.toThrow();
    const writers = await t.asAdmin((x) =>
      x<{ f: string }>(`SELECT p.proname AS f FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                         WHERE n.nspname = 'app' AND p.prosrc ~* $1`, ['update\\s+public\\.sales_order_lines']),
    );
    expect(writers).toEqual([]);
    // the same search does find the functions that update quotes (the pattern works)
    const quoteWriters = await t.asAdmin((x) =>
      x<{ n: number }>(`SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                         WHERE n.nspname = 'app' AND p.prosrc ~* $1`, ['update\\s+public\\.quotes\\M']),
    );
    expect(quoteWriters[0]!.n).toBeGreaterThan(0);
  });

  it('F1: invoices are limited too (direct, update, order-tied); credit notes and invoices from delivery notes are not re-judged', async () => {
    const ventes = c.as('ventes');
    const inv = (who: UserCtx, lines: object[], order: string | null = null) =>
      val<string>(who, 'SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)::text AS v', [A, json(lines), order]);
    // direct invoice: one centime under the proposal -> refused for ventes, fine for the owner
    await expect(inv(ventes, [line(10199)])).rejects.toThrow('discount_over_limit');
    await inv(owner(), [line(10199)]);
    const draft = await inv(ventes, [line(10200)]);
    // update_invoice_draft: same check
    await expect(t.asUser(ventes, (x) => x('SELECT app.update_invoice_draft($1, NULL, $2::jsonb)', [draft, json([line(100)])]))).rejects.toThrow(
      'discount_over_limit',
    );
    // an order the owner sold at 9 000 a box: ventes invoices it at the order's net (under today's proposal)
    const order = await val<string>(owner(), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [A, json([line(9000)])]);
    const ol = (await t.asAdmin((x) => x<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1', [order])))[0]!.id;
    await inv(ventes, [{ ...line(9000), qty: 2, sales_order_line_id: ol }], order);
    // under the order's net -> judged against the proposal -> refused
    await expect(inv(ventes, [{ ...line(8999), qty: 2, sales_order_line_id: ol }], order)).rejects.toThrow('discount_over_limit');
    // the list price rises after the order: invoicing at the order's price still passes
    const order2 = await val<string>(ventes, 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [A, json([line(10200)])]);
    const ol2 = (await t.asAdmin((x) => x<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1', [order2])))[0]!.id;
    await val(owner(), 'SELECT app.save_item($1::jsonb)::text AS v', [json({ id: item, sale_price_centimes: 2000, sale_vat_rate_bp: 2000 })]);
    try {
      await inv(ventes, [{ ...line(10200), qty: 1, sales_order_line_id: ol2 }], order2);
      // invoice from a delivery note of the 9 000 order (price copied from the order line)
      await t.asUser(owner(), (x) => x(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 120, 120000, 'test', NULL)`, [item, c.cat.warehouse]));
      const dn = await val<string>(ventes, 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
        A,
        json([{ item_id: item, unit_id: box(), qty: 3, sales_order_line_id: ol }]),
        order,
        c.cat.warehouse,
      ]);
      await t.asUser(ventes, (x) => x('SELECT app.post_delivery_note($1)', [dn]));
      const fromNotes = await val<string>(ventes, 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [[dn]]);
      const p = await t.asAdmin((x) => x<{ p: string }>('SELECT unit_price_centimes::text AS p FROM invoice_lines WHERE invoice_id = $1', [fromNotes]));
      expect(p).toEqual([{ p: '9000' }]);
    } finally {
      await val(owner(), 'SELECT app.save_item($1::jsonb)::text AS v', [json({ id: item, sale_price_centimes: 1000, sale_vat_rate_bp: 2000 })]);
    }
    // a free-text invoice line is never limited
    await inv(ventes, [{ description: 'Transport', qty: 1, unit_price_centimes: 1, vat_rate_bp: 2000 }]);
  });

  it('limit 0 by default for every role but the owner: at the proposal ok, one centime under -> discount_over_limit (nothing written)', async () => {
    const ventes = c.as('ventes');
    const before = (await t.asAdmin((x) => x<{ n: number }>('SELECT count(*)::int AS n FROM quotes WHERE company_id = $1', [c.co.companyId])))[0]!.n;
    await quote([line(10200)], ventes);
    await expect(quote([line(10199)], ventes)).rejects.toThrow('discount_over_limit');
    await expect(quote([line(10199, { list_price_centimes: 10199 })], ventes)).rejects.toThrow('discount_over_limit');
    const after = (await t.asAdmin((x) => x<{ n: number }>('SELECT count(*)::int AS n FROM quotes WHERE company_id = $1', [c.co.companyId])))[0]!.n;
    expect(after).toBe(before + 1);
    // above the proposal, a service line, an item without any price: never limited
    await quote([line(20000), { description: 'Pose', qty: 1, unit_price_centimes: 1, vat_rate_bp: 2000 }], ventes);
    await quote([{ item_id: c.cat.wood, qty: 1, unit_price_centimes: 1, vat_rate_bp: 2000 }], ventes);
    // the owner has no limit
    await quote([line(1)], owner());
    // also on quotes.update and on a direct order
    const q = await quote([line(10200)], ventes);
    await expect(t.asUser(ventes, (x) => x('SELECT app.update_quote($1, $2::jsonb, NULL)', [q, json([line(100)])]))).rejects.toThrow('discount_over_limit');
    await expect(val(ventes, 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [A, json([line(100)])])).rejects.toThrow('discount_over_limit');
  });

  it('role limit 5 %, person override, guards on who sets what', async () => {
    const ventes = c.as('ventes');
    const set = (role: string | null, user: string | null, bp: number | null, who: UserCtx = owner()) =>
      t.asUser(who, (x) => x('SELECT app.set_discount_limit($1, $2, $3)', [role, user, bp]));
    await set(c.co.roleIds.ventes, null, 500);
    // 10 200 x 0.95 = 9 690 (quote and invoice alike)
    await quote([line(9690)], ventes);
    await val(ventes, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [A, json([line(9690)])]);
    await expect(val(ventes, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [A, json([line(9689)])])).rejects.toThrow('discount_over_limit');
    await expect(quote([line(9689)], ventes)).rejects.toThrow('discount_over_limit');
    const mine = async (who: UserCtx) => val<number>(who, 'SELECT app.my_max_discount_bp() AS v');
    expect(await mine(ventes)).toBe(500);
    expect(await mine(owner())).toBe(10000);
    expect(await mine(c.as('rep'))).toBe(0);
    // person row beats the role row
    await set(null, c.co.userIds.ventes, 0);
    await expect(quote([line(9690)], ventes)).rejects.toThrow('discount_over_limit');
    await set(null, c.co.userIds.ventes, null);
    expect(await mine(ventes)).toBe(500);
    // guards
    await expect(set(c.co.roleIds.ventes, null, 10000, ventes)).rejects.toThrow('forbidden_role');
    await expect(set(null, c.co.userIds.ventes, 10000, ventes)).rejects.toThrow('forbidden_role');
    await expect(set(c.co.roleIds.owner, null, 100, c.as('admin'))).rejects.toThrow('owner_role_locked');
    await expect(set(null, c.co.userIds.owner, 100, c.as('admin'))).rejects.toThrow('owner_role_locked');
    await expect(set(c.co.roleIds.rep, null, 100, c.as('checker'))).rejects.toThrow('forbidden_role');
    await expect(set(c.co.roleIds.rep, c.co.userIds.rep, 100)).rejects.toThrow('invalid_event');
    await expect(set(c.co.roleIds.rep, null, 10001)).rejects.toThrow('invalid_amount');
    await expect(set(other.co.roleIds.rep, null, 100)).rejects.toThrow('not_found');
    await set(c.co.roleIds.rep, null, 300, c.as('admin')); // admin may set another role
    await set(c.co.roleIds.ventes, null, 700, c.as('admin')); // admin sets ventes
    expect(await mine(ventes)).toBe(700);
    const audit = await t.asAdmin((x) => x<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'discount_limits'`));
    expect(audit[0]!.n).toBeGreaterThan(0);
  });
});

// #100 / #101 (0860). These fail on the code before 0860 (the seller gets through) and pass after it.
describe('discount limit after per-line rounding (#100), on duplicated approved lines (#101), at a rounded proposal (F1)', () => {
  const ventes = () => c.as('ventes');
  const newItem = (name: string, price: number) =>
    val<string>(owner(), 'SELECT app.save_item($1::jsonb)::text AS v', [
      json({ name, base_unit_id: c.cat.piece, sale_price_centimes: price, sale_vat_rate_bp: 2000 }),
    ]);
  const pieceLine = (id: string, qty: number, unitPrice: number, extra: object = {}) =>
    ({ item_id: id, unit_id: piece(), qty, unit_price_centimes: unitPrice, vat_rate_bp: 2000, ...extra });
  const quoteAs = (who: UserCtx, customer: string, lines: object[]) =>
    val<string>(who, 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [customer, json(lines)]);
  const orderAs = (who: UserCtx, customer: string, lines: object[]) =>
    val<string>(who, 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [customer, json(lines)]);
  const invoiceAs = (who: UserCtx, customer: string, lines: object[]) =>
    val<string>(who, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [customer, json(lines)]);
  const quoteHt = async (id: string) =>
    (await t.asAdmin((x) => x<{ ht: string }>('SELECT ht_centimes::text AS ht FROM quotes WHERE id = $1', [id])))[0]!.ht;

  beforeAll(async () => {
    // the earlier test leaves ventes at 7 %: back to limit 0
    await t.asUser(owner(), (x) => x('SELECT app.set_discount_limit($1, NULL, 0)', [c.co.roleIds.ventes]));
    expect(await val<number>(ventes(), 'SELECT app.my_max_discount_bp() AS v')).toBe(0);
    await setMode(false);
  });

  it('#100: a discount that rounds back to the full unit price is refused at limit 0 (10 centimes, 4.99 %)', async () => {
    const ten = await newItem('Rondelle 10 c', 10);
    // _discounted(10, 499) = 10 but the line total is 10 000 x 9.501 = 95 010, not 100 000
    const sneaky = [pieceLine(ten, 10000, 10, { list_price_centimes: 10, discount_bp: 499 })];
    await expect(orderAs(ventes(), C, sneaky)).rejects.toThrow('discount_over_limit');
    await expect(quoteAs(ventes(), C, sneaky)).rejects.toThrow('discount_over_limit');
    // the same line from the owner is stored as discounted: the 4.99 % really comes off the total
    const q = await quoteAs(owner(), C, sneaky);
    const stored = await t.asAdmin((x) =>
      x<{ l: string | null; d: number | null }>('SELECT list_price_centimes::text AS l, discount_bp AS d FROM quote_lines WHERE quote_id = $1', [q]));
    expect(stored).toEqual([{ l: '10', d: 499 }]);
    expect(await quoteHt(q)).toBe('95010');
    // at the full price, ventes passes
    await quoteAs(ventes(), C, [pieceLine(ten, 10000, 10)]);
  });

  it('#100: same at 1 centime with 49.99 %', async () => {
    const one = await newItem('Clou 1 c', 1);
    // _discounted(1, 4999) = 1 but the line total is 10 000 x 0.5001 = 5 001
    const sneaky = [pieceLine(one, 10000, 1, { list_price_centimes: 1, discount_bp: 4999 })];
    await expect(orderAs(ventes(), C, sneaky)).rejects.toThrow('discount_over_limit');
    await expect(quoteAs(ventes(), C, sneaky)).rejects.toThrow('discount_over_limit');
    expect(await quoteHt(await quoteAs(owner(), C, sneaky))).toBe('5001');
    await orderAs(ventes(), C, [pieceLine(one, 10000, 1)]);
  });

  it('#101: copying a line the owner approved at 50 % is refused; resending it alone with its ID passes; changing its quantity is refused', async () => {
    const boxLine = (unitPrice: number, extra: object = {}) =>
      ({ item_id: item, unit_id: box(), qty: 10, unit_price_centimes: unitPrice, vat_rate_bp: 2000, ...extra });
    // proposal for A, 10 boxes: 10 200 (R2); the owner grants 5 100 = 50 %
    const q = await quoteAs(owner(), A, [boxLine(5100)]);
    const id = (await t.asAdmin((x) => x<{ id: string }>('SELECT id::text FROM quote_lines WHERE quote_id = $1', [q])))[0]!.id;
    const edit = (lines: object[]) => t.asUser(ventes(), (x) => x('SELECT app.update_quote($1, $2::jsonb, NULL)', [q, json(lines)]));
    await expect(edit([boxLine(5100), boxLine(5100)])).rejects.toThrow('discount_over_limit');
    await expect(edit([boxLine(5100, { quote_line_id: id }), boxLine(5100)])).rejects.toThrow('discount_over_limit');
    const lines = () => t.asAdmin((x) =>
      x<{ id: string; p: string; qty: string }>('SELECT id::text, unit_price_centimes::text AS p, qty::text FROM quote_lines WHERE quote_id = $1', [q]));
    expect((await lines()).map((l) => l.id)).toEqual([id]);
    await edit([boxLine(5100, { quote_line_id: id })]);
    expect((await lines()).map((l) => [l.id, l.p])).toEqual([[id, '5100']]);
    await expect(edit([boxLine(5100, { quote_line_id: id, qty: 11 })])).rejects.toThrow('discount_over_limit');
    expect((await lines()).map((l) => Number(l.qty))).toEqual([10]);
  });

  it('F1: a percentage rule with a fractional net: limit 0 passes at the rounded proposal (direct invoice, manual quote and order line), one centime under is refused', async () => {
    const tile = await newItem('Plinthe 12,99', 1299);
    await saveRule({ price_list_id: gros, item_id: tile, discount_bp: 500 });
    // 1 299 - 5 % = 1 234.05, proposed 1 234
    const proposal = await t.asUser(owner(), (x) =>
      x<{ p: string; l: string; d: number }>(
        `SELECT (a).price_centimes::text AS p, (a).list_price_centimes::text AS l, (a).discount_bp AS d
           FROM (SELECT app.price_for($1, $2, $3, 1, NULL::date) AS a) s`, [A, tile, piece()]));
    expect(proposal).toEqual([{ p: '1234', l: '1299', d: 500 }]);
    // direct invoice (no discount fields are ever stored on it)
    await invoiceAs(ventes(), A, [pieceLine(tile, 1, 1234)]);
    await expect(invoiceAs(ventes(), A, [pieceLine(tile, 1, 1233)])).rejects.toThrow('discount_over_limit');
    // hand-typed quote price: the web sends list = typed price
    await quoteAs(ventes(), A, [pieceLine(tile, 1, 1234, { list_price_centimes: 1234 })]);
    await expect(quoteAs(ventes(), A, [pieceLine(tile, 1, 1233, { list_price_centimes: 1233 })])).rejects.toThrow('discount_over_limit');
    // hand-typed order price
    await orderAs(ventes(), A, [pieceLine(tile, 1, 1234, { list_price_centimes: 1234 })]);
    await expect(orderAs(ventes(), A, [pieceLine(tile, 1, 1233, { list_price_centimes: 1233 })])).rejects.toThrow('discount_over_limit');
    // the rule's own discounted line (exact 1 234.05 against exact 1 234.05) passes too
    await quoteAs(ventes(), A, [{ item_id: tile, unit_id: piece(), qty: 1, vat_rate_bp: 2000 }]);
  });
});

describe('a quote from the estimate is limited like any quote line (security review)', () => {
  it('ventes holding costs.view under the item sale price -> discount_over_limit; the owner passes', async () => {
    const co = await seedCompany(t, 'Atelier Estimation');
    const fx = await seedEstimateFixture(t, co.companyId);
    const chair = await seedChair(t, co.companyId, fx.catalog, fx.product);
    const p = await seedPartners(t, co);
    const as = (role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
    await t.asAdmin((q) =>
      q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'costs.view'), ($1, $2, 'wages.view'), ($1, $2, 'purchase_prices.view')`, [
        co.companyId,
        co.roleIds.ventes,
      ]),
    );
    await val(as('owner'), 'SELECT app.save_item($1::jsonb)::text AS v', [json({ id: chair, sale_price_centimes: 100000, sale_vat_rate_bp: 2000 })]);
    const est = (who: UserCtx) => val<string>(who, 'SELECT app.create_quote_from_estimate($1, $2, 10, 2000, 2000)::text AS v', [p.customer, fx.product]);
    // estimate price 57 000 a unit, under the 100 000 sale price
    await expect(est(as('ventes'))).rejects.toThrow('discount_over_limit');
    await est(as('owner'));
  });
});
