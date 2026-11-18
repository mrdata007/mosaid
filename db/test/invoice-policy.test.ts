// 0077 (REVIEW STOP: money): invoice policy per item (Ali 2026-11-18, like Odoo) and ONE ceiling
// (app._invoice_over_order over app.order_line_invoicing) at create, create from delivery notes,
// update and post.
//   'order'    up to the ordered quantity, delivered or not (the default, Odoo 17's default)
//   'delivery' up to the quantity delivered on posted notes
// Invoiced = live invoices (drafts included) minus POSTED credit notes, in the base unit.
// Amounts are test values only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let c: InvoicingCo;
let other: InvoicingCo;

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Atelier Politique');
  other = await seedInvoicing(t, 'Atelier Voisin');
  await t.asUser(c.as('owner'), async (q) => {
    await q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 50, 1900000, 'test', NULL)`, [c.chair, c.cat.warehouse]);
    await q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 1000, 100000, 'test', NULL)`, [c.cat.screw, c.cat.warehouse]);
  });
});
afterAll(async () => {
  await t.db.close();
});

async function val<T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(who, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

const saveItem = (p: object, who: UserCtx = c.as('owner')) => val<string>(who, 'SELECT app.save_item($1::jsonb)::text AS v', [JSON.stringify(p)]);
const setPolicy = (item: string, policy: 'order' | 'delivery') => saveItem({ id: item, invoice_policy: policy });
const policyOf = async (item: string) =>
  (await t.asAdmin((q) => q<{ v: string }>('SELECT invoice_policy AS v FROM items WHERE id = $1', [item])))[0]!.v;

/** A new open order; returns the order and its line ids in position order. */
async function order(lines: object[]): Promise<{ id: string; lines: string[] }> {
  const id = await val<string>(c.as('ventes'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify(lines)]);
  const rows = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [id]));
  return { id, lines: rows.map((r) => r.id) };
}

async function deliver(o: { id: string }, lines: object[]): Promise<string> {
  const dn = await val<string>(c.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
    c.p.customer,
    JSON.stringify(lines),
    o.id,
    c.cat.warehouse,
  ]);
  await t.asUser(c.as('ventes'), (q) => q('SELECT app.post_delivery_note($1)', [dn]));
  return dn;
}

const draft = (o: { id: string }, lines: object[], who: UserCtx = c.as('ventes')) =>
  val<string>(who, 'SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)::text AS v', [c.p.customer, JSON.stringify(lines), o.id]);
const update = (id: string, lines: object[]) =>
  t.asUser(c.as('ventes'), (q) => q('SELECT app.update_invoice_draft($1, NULL, $2::jsonb)', [id, JSON.stringify(lines)]));
const post = (id: string, loc: string | null = c.cat.warehouse) => t.asUser(c.as('office'), (q) => q('SELECT app.post_invoice($1, $2)', [id, loc]));
const cancelDraft = (id: string) => t.asUser(c.as('ventes'), (q) => q('SELECT app.cancel_draft_invoice($1)', [id]));
const invoiceCount = async (o: { id: string }) =>
  (await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM invoices WHERE sales_order_id = $1 AND kind = 'invoice' AND status <> 'cancelled'`, [o.id])))[0]!.n;

type Fig = { ordered: string; delivered: string | null; invoiced: string; basis: string; to_invoice: string; invoice_policy: string | null };
const figures = async (line: string, who: UserCtx = c.as('ventes')): Promise<Fig | undefined> =>
  (
    await t.asUser(who, (q) =>
      q<Fig>(
        `SELECT invoice_policy, ordered::numeric(14,3)::text AS ordered, delivered::numeric(14,3)::text AS delivered,
                invoiced::numeric(14,3)::text AS invoiced, basis::numeric(14,3)::text AS basis, to_invoice::numeric(14,3)::text AS to_invoice
           FROM app.order_line_invoicing(ARRAY[$1::uuid])`,
        [line],
      ),
    )
  )[0];

const chair = (line: string, qty: number) => ({ item_id: c.chair, qty, unit_price_centimes: 40000, vat_rate_bp: 2000, sales_order_line_id: line });

let firstPosted = false;
async function approveOnce(inv: string): Promise<void> {
  if (firstPosted) return;
  await approveInvoiceText(t, c, inv);
  firstPosted = true;
}

describe('items.invoice_policy (save_item, audit)', () => {
  it("a new item gets 'order' (Odoo's default); 'delivery' can be set and back; a name edit keeps it", async () => {
    const id = await saveItem({ name: 'Table', base_unit_id: c.cat.piece });
    expect(await policyOf(id)).toBe('order');
    await setPolicy(id, 'delivery');
    expect(await policyOf(id)).toBe('delivery');
    await saveItem({ id, name: 'Table ronde' });
    expect(await policyOf(id)).toBe('delivery');
    const created = await saveItem({ name: 'Banc', base_unit_id: c.cat.piece, invoice_policy: 'delivery' });
    expect(await policyOf(created)).toBe('delivery');
    await setPolicy(id, 'order');
    expect(await policyOf(id)).toBe('order');
  });

  it('a bad value (unknown, null, a number) -> invalid_event, nothing written', async () => {
    const id = await saveItem({ name: 'Tabouret', base_unit_id: c.cat.piece });
    for (const bad of ['ordered', null, 1, '']) {
      await expect(saveItem({ id, name: 'X', invoice_policy: bad })).rejects.toThrow('invalid_event');
    }
    const r = await t.asAdmin((q) => q<{ name: string; invoice_policy: string }>('SELECT name, invoice_policy FROM items WHERE id = $1', [id]));
    expect(r).toEqual([{ name: 'Tabouret', invoice_policy: 'order' }]);
  });

  it('audited: one line per policy change (old and new, who); none on create, on a name-only edit or on the same value', async () => {
    const id = await saveItem({ name: 'Armoire', base_unit_id: c.cat.piece });
    await saveItem({ id, name: 'Armoire 2' });
    await setPolicy(id, 'delivery');
    await setPolicy(id, 'delivery'); // no change -> no line
    const rows = await t.asAdmin((q) =>
      q<{ action: string; old_p: string | null; new_p: string; user_id: string }>(
        `SELECT action, old_row ->> 'invoice_policy' AS old_p, new_row ->> 'invoice_policy' AS new_p, user_id::text
           FROM audit_log WHERE table_name = 'items' AND row_id = $1 ORDER BY id`,
        [id],
      ),
    );
    expect(rows).toEqual([{ action: 'update', old_p: 'order', new_p: 'delivery', user_id: c.co.userIds.owner }]);
  });

  it('without catalog.edit -> forbidden_role; another company -> not_found; app_user cannot write the column', async () => {
    await expect(saveItem({ id: c.chair, invoice_policy: 'delivery' }, c.as('checker'))).rejects.toThrow('forbidden_role');
    await expect(saveItem({ id: c.chair, invoice_policy: 'delivery' }, other.as('owner'))).rejects.toThrow('not_found');
    await expect(t.asUser(c.as('owner'), (q) => q(`UPDATE items SET invoice_policy = 'delivery' WHERE id = $1`, [c.chair]))).rejects.toThrow();
    expect(await policyOf(c.chair)).toBe('order');
  });
});

describe("policy 'order': up to the ordered quantity, delivered or not", () => {
  it('nothing delivered: 4 of 4 at create; a second draft -> over_invoiced and no draft left; update above -> over_invoiced', async () => {
    await setPolicy(c.chair, 'order');
    const o = await order([{ item_id: c.chair, qty: 4, unit_price_centimes: 40000, vat_rate_bp: 2000 }]);
    const a = await draft(o, [chair(o.lines[0]!, 4)]);
    expect(await figures(o.lines[0]!)).toMatchObject({ invoice_policy: 'order', ordered: '4.000', delivered: '0.000', invoiced: '4.000', to_invoice: '0.000' });
    await expect(draft(o, [chair(o.lines[0]!, 1)])).rejects.toThrow('over_invoiced');
    expect(await invoiceCount(o)).toBe(1);
    await expect(update(a, [chair(o.lines[0]!, 5)])).rejects.toThrow('over_invoiced');
    await update(a, [chair(o.lines[0]!, 3)]);
    // posting delivers the goods with the invoice (0029) and passes the ceiling
    await approveOnce(a);
    await post(a);
    expect(await figures(o.lines[0]!)).toMatchObject({ delivered: '3.000', invoiced: '3.000', to_invoice: '1.000' });
  });

  it('a CLOSED order (undelivered rest closed): item lines up to the delivered quantity whatever the policy', async () => {
    const o = await order([{ item_id: c.chair, qty: 5, unit_price_centimes: 40000, vat_rate_bp: 2000 }]);
    await deliver(o, [{ item_id: c.chair, qty: 3, sales_order_line_id: o.lines[0] }]);
    expect(await figures(o.lines[0]!)).toMatchObject({ basis: '5.000', to_invoice: '5.000' });
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.close_sales_order($1)', [o.id]));
    expect(await figures(o.lines[0]!)).toMatchObject({ invoice_policy: 'order', delivered: '3.000', basis: '3.000', to_invoice: '3.000' });
    await expect(draft(o, [chair(o.lines[0]!, 4)])).rejects.toThrow('over_invoiced');
    await draft(o, [chair(o.lines[0]!, 3)]);
  });

  it('service line: always the ordered quantity', async () => {
    const o = await order([{ description: 'Pose', qty: 2, unit_price_centimes: 10000, vat_rate_bp: 2000 }]);
    const svc = (qty: number) => ({ description: 'Pose', qty, unit_price_centimes: 10000, vat_rate_bp: 2000, sales_order_line_id: o.lines[0] });
    await expect(draft(o, [svc(3)])).rejects.toThrow('over_invoiced');
    expect(await invoiceCount(o)).toBe(0);
    await draft(o, [svc(2)]);
    expect(await figures(o.lines[0]!)).toMatchObject({ invoice_policy: null, delivered: null, basis: '2.000', to_invoice: '0.000' });
  });

  it('unit conversion: 2 boxes ordered = 200 pieces; 150 pieces + 1 box -> over_invoiced; + 50 pieces fits', async () => {
    const o = await order([{ item_id: c.cat.screw, unit_id: c.cat.box, qty: 2, unit_price_centimes: 5000, vat_rate_bp: 2000 }]);
    const screw = (unit: string, qty: number) => ({ item_id: c.cat.screw, unit_id: unit, qty, unit_price_centimes: 50, vat_rate_bp: 2000, sales_order_line_id: o.lines[0] });
    await draft(o, [screw(c.cat.piece, 150)]);
    await expect(draft(o, [screw(c.cat.box, 1)])).rejects.toThrow('over_invoiced');
    await draft(o, [screw(c.cat.piece, 50)]);
    expect(await figures(o.lines[0]!)).toMatchObject({ ordered: '200.000', invoiced: '200.000', to_invoice: '0.000' });
  });
});

describe("policy 'delivery': up to the delivered quantity", () => {
  beforeAll(async () => {
    await setPolicy(c.chair, 'delivery');
  });
  afterAll(async () => {
    await setPolicy(c.chair, 'order');
  });

  it('nothing delivered -> over_invoiced at create, no draft; 2 delivered -> 2 fits, 3 does not (create and update)', async () => {
    const o = await order([{ item_id: c.chair, qty: 4, unit_price_centimes: 40000, vat_rate_bp: 2000 }]);
    await expect(draft(o, [chair(o.lines[0]!, 1)])).rejects.toThrow('over_invoiced');
    expect(await invoiceCount(o)).toBe(0);
    await deliver(o, [{ item_id: c.chair, qty: 2, sales_order_line_id: o.lines[0] }]);
    await expect(draft(o, [chair(o.lines[0]!, 3)])).rejects.toThrow('over_invoiced');
    const a = await draft(o, [chair(o.lines[0]!, 1)]);
    await update(a, [chair(o.lines[0]!, 2)]);
    await expect(update(a, [chair(o.lines[0]!, 3)])).rejects.toThrow('over_invoiced');
    expect(await figures(o.lines[0]!)).toMatchObject({ invoice_policy: 'delivery', delivered: '2.000', invoiced: '2.000', basis: '2.000', to_invoice: '0.000' });
  });

  it('post refuses a draft that went over after a delivery note was cancelled; reduced back under, it is accepted', async () => {
    const o = await order([{ item_id: c.chair, qty: 4, unit_price_centimes: 40000, vat_rate_bp: 2000 }]);
    await deliver(o, [{ item_id: c.chair, qty: 2, sales_order_line_id: o.lines[0] }]);
    const dn2 = await deliver(o, [{ item_id: c.chair, qty: 1, sales_order_line_id: o.lines[0] }]);
    const a = await draft(o, [chair(o.lines[0]!, 3)]);
    await approveOnce(a);
    await t.asUser(c.as('office'), (q) => q('SELECT app.cancel_delivery_note($1, $2)', [dn2, 'erreur']));
    await expect(post(a)).rejects.toThrow('over_invoiced');
    const st = await t.asAdmin((q) => q<{ status: string }>('SELECT status::text FROM invoices WHERE id = $1', [a]));
    expect(st).toEqual([{ status: 'draft' }]);
    await update(a, [chair(o.lines[0]!, 2)]);
    expect(await figures(o.lines[0]!)).toMatchObject({ delivered: '2.000', invoiced: '2.000' });
    await cancelDraft(a);
  });

  it('from delivery notes: the same ceiling (a draft by hand already took the delivered quantity)', async () => {
    const o = await order([{ item_id: c.chair, qty: 4, unit_price_centimes: 40000, vat_rate_bp: 2000 }]);
    const dn = await deliver(o, [{ item_id: c.chair, qty: 2, sales_order_line_id: o.lines[0] }]);
    const hand = await draft(o, [chair(o.lines[0]!, 2)]);
    const fromDn = (ids: string[]) =>
      val<string>(c.as('ventes'), 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [ids]);
    await expect(fromDn([dn])).rejects.toThrow('over_invoiced');
    await cancelDraft(hand);
    const inv = await fromDn([dn]);
    expect(inv).toMatch(/^[0-9a-f-]{36}$/);
    expect(await figures(o.lines[0]!)).toMatchObject({ invoiced: '2.000', to_invoice: '0.000' });
  });
});

describe('credit notes: only posted ones lower "invoiced"', () => {
  it('3 of 3 posted; a draft credit note of 1 changes nothing; once posted, 1 more can be invoiced', async () => {
    const o = await order([{ item_id: c.chair, qty: 3, unit_price_centimes: 40000, vat_rate_bp: 2000 }]);
    const inv = await draft(o, [chair(o.lines[0]!, 3)]);
    await approveOnce(inv);
    await post(inv);
    const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
    const cn = await val<string>(c.as('office'), 'SELECT app.create_credit_note($1, $2::jsonb, NULL)::text AS v', [
      inv,
      JSON.stringify([{ invoice_line_id: line, qty: 1 }]),
    ]);
    expect(await figures(o.lines[0]!)).toMatchObject({ invoiced: '3.000', to_invoice: '0.000' });
    await expect(draft(o, [chair(o.lines[0]!, 1)])).rejects.toThrow('over_invoiced');
    await t.asUser(c.as('office'), (q) => q('SELECT app.post_credit_note($1)', [cn]));
    expect(await figures(o.lines[0]!)).toMatchObject({ invoiced: '2.000', to_invoice: '1.000' });
    await draft(o, [chair(o.lines[0]!, 1)]);
    await expect(draft(o, [chair(o.lines[0]!, 1)])).rejects.toThrow('over_invoiced');
  });
});

describe('company wall and grants', () => {
  it("another company's order lines give no figures; its own call sees only its lines", async () => {
    const o = await order([{ item_id: c.chair, qty: 1, unit_price_centimes: 40000, vat_rate_bp: 2000 }]);
    expect(await figures(o.lines[0]!, other.as('owner'))).toBeUndefined();
    expect(await figures(o.lines[0]!)).toMatchObject({ ordered: '1.000' });
  });

  it("an invoice naming another company's order -> not_found (create)", async () => {
    const o = await order([{ item_id: c.chair, qty: 1, unit_price_centimes: 40000, vat_rate_bp: 2000 }]);
    await expect(
      val(other.as('ventes'), 'SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)::text AS v', [other.p.customer, JSON.stringify([chair(o.lines[0]!, 1)]), o.id]),
    ).rejects.toThrow('not_found');
  });

  it('app_user: may call order_line_invoicing, not _invoice_over_order, no longer app.update_invoice', async () => {
    const r = await t.asAdmin((q) =>
      q<{ a: boolean; b: boolean; u: boolean; d: boolean }>(
        `SELECT has_function_privilege('app_user', 'app.order_line_invoicing(uuid[])', 'EXECUTE') AS a,
                has_function_privilege('app_user', 'app._invoice_over_order(uuid)', 'EXECUTE') AS b,
                has_function_privilege('app_user', 'app.update_invoice(uuid, jsonb, jsonb)', 'EXECUTE') AS u,
                has_function_privilege('app_user', 'app.update_invoice_draft(uuid, jsonb, jsonb)', 'EXECUTE') AS d`,
      ),
    );
    expect(r).toEqual([{ a: true, b: false, u: false, d: true }]);
  });
});
