// 0168 (REVIEW STOP: stock + invoiceable quantity): bon de retour, goods back BEFORE the invoice
// (plan 2026-11-18-plan-wholesale.md G-10, §8 "Return"). Hand-checked cases:
//   note of 10, return 3 -> 7 invoiceable under BOTH policies ('order' and 'delivery');
//   a return once the line is invoiced -> return_invoiced (use a credit note);
//   returned + credited never above delivered (over_returned at post, over_credit at the credit note);
//   the stock comes back at the cost the delivery left at (CMUP rule of the credit-note return);
//   'damaged' lines go to the damaged location; batches spread in the order they left;
//   replay of create / post / cancel returns the first result; company wall; no direct write.
// Amounts are test values only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { dbYearMonth } from './fixtures/db-day.js';

let t: TestDb;
let c: InvoicingCo;
let other: InvoicingCo;

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Négoce Retour');
  other = await seedInvoicing(t, 'Négoce Voisin');
  await t.asUser(c.as('owner'), async (q) => {
    await q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 200, 7600000, 'test', NULL)`, [c.chair, c.cat.warehouse]);
  });
  await t.asUser(other.as('owner'), async (q) => {
    await q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 20, 760000, 'test', NULL)`, [other.chair, other.cat.warehouse]);
  });
});
afterAll(async () => {
  await t.db.close();
});

async function val<T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(who, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R>(sql, params));

const setPolicy = (item: string, policy: 'order' | 'delivery') =>
  val<string>(c.as('owner'), 'SELECT app.save_item($1::jsonb)::text AS v', [JSON.stringify({ id: item, invoice_policy: policy })]);

async function order(qty: number, co: InvoicingCo = c): Promise<{ id: string; line: string }> {
  const id = await val<string>(co.as('ventes'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
    co.p.customer,
    JSON.stringify([{ item_id: co.chair, qty, unit_price_centimes: 40000, vat_rate_bp: 2000 }]),
  ]);
  const rows = await admin<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [id]);
  return { id, line: rows[0]!.id };
}

/** A posted note; returns the note id and its first line id. */
async function deliver(o: { id: string; line: string } | null, qty: number, co: InvoicingCo = c, item = co.chair): Promise<{ dn: string; dnl: string }> {
  const lines = [{ item_id: item, qty, ...(o ? { sales_order_line_id: o.line } : {}) }];
  const dn = await val<string>(co.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
    co.p.customer,
    JSON.stringify(lines),
    o?.id ?? null,
    co.cat.warehouse,
  ]);
  await t.asUser(co.as('ventes'), (q) => q('SELECT app.post_delivery_note($1)', [dn]));
  const dnl = (await admin<{ id: string }>('SELECT id::text FROM delivery_note_lines WHERE delivery_note_id = $1 ORDER BY position', [dn]))[0]!.id;
  return { dn, dnl };
}

type BrLine = { delivery_note_line_id: string; qty: number; return_to?: string; batch_id?: string };
const createBr = (
  dn: string,
  lines: BrLine[],
  opts: { reason?: string; date?: string | null; location?: string | null; who?: UserCtx } = {},
) =>
  val<string>(opts.who ?? c.as('ventes'), 'SELECT app.create_delivery_return($1, $2::jsonb, $3, $4::date, $5, $6)::text AS v', [
    dn,
    JSON.stringify(lines),
    opts.reason ?? 'refus',
    opts.date ?? null,
    opts.location ?? null,
    null,
  ]);
const postBr = (id: string, who: UserCtx = c.as('ventes')) => val<number>(who, 'SELECT app.post_delivery_return($1) AS v', [id]);
const returnNow = async (dnl: { dn: string; dnl: string }, qty: number, extra: Partial<BrLine> = {}) => {
  const id = await createBr(dnl.dn, [{ delivery_note_line_id: dnl.dnl, qty, ...extra }]);
  await postBr(id);
  return id;
};

type Fig = { delivered: string | null; invoiced: string; basis: string; to_invoice: string };
const figures = async (line: string): Promise<Fig> =>
  (
    await t.asUser(c.as('ventes'), (q) =>
      q<Fig>(
        `SELECT delivered::numeric(14,3)::text AS delivered, invoiced::numeric(14,3)::text AS invoiced,
                basis::numeric(14,3)::text AS basis, to_invoice::numeric(14,3)::text AS to_invoice
           FROM app.order_line_invoicing(ARRAY[$1::uuid])`,
        [line],
      ),
    )
  )[0]!;

const chairLine = (line: string, qty: number) => ({ item_id: c.chair, qty, unit_price_centimes: 40000, vat_rate_bp: 2000, sales_order_line_id: line });
const draftInvoice = (o: { id: string }, qty: number, line: string) =>
  val<string>(c.as('ventes'), 'SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)::text AS v', [c.p.customer, JSON.stringify([chairLine(line, qty)]), o.id]);
const fromNotes = (ids: string[]) => val<string>(c.as('ventes'), 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [ids]);
let approved = false;
async function postInvoice(inv: string): Promise<void> {
  if (!approved) {
    await approveInvoiceText(t, c, inv);
    approved = true;
  }
  await t.asUser(c.as('office'), (q) => q('SELECT app.post_invoice($1, NULL)', [inv]));
}
async function creditNote(inv: string, qty: number, returnTo: string | null): Promise<string> {
  const line = (await admin<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv]))[0]!.id;
  return val<string>(c.as('office'), 'SELECT app.create_credit_note($1, $2::jsonb, NULL)::text AS v', [
    inv,
    JSON.stringify([{ invoice_line_id: line, qty, ...(returnTo ? { return_to: returnTo } : {}) }]),
  ]);
}
const notesToInvoice = async (ids: string[]) =>
  (await t.asUser(c.as('ventes'), (q) => q<{ v: string }>('SELECT v::text FROM app.delivery_notes_to_invoice($1::uuid[]) v', [ids]))).map((r) => r.v);
const levelAt = async (item: string, loc: string) =>
  (await admin<{ v: string }>('SELECT coalesce(sum(qty_base), 0)::numeric(14,3)::text AS v FROM stock_levels WHERE item_id = $1 AND location_id = $2', [item, loc]))[0]!.v;
const brMoves = (br: string) =>
  admin<{ location_id: string; batch_id: string | null; qty: string; value: string; type: string }>(
    `SELECT m.location_id::text, m.batch_id::text, m.qty_base::numeric(14,3)::text AS qty, m.value_centimes::text AS value, m.movement_type::text AS type
       FROM stock_movements m JOIN delivery_return_lines rl ON rl.id = m.source_id
      WHERE m.source_type = 'delivery_return_line' AND rl.delivery_return_id = $1 ORDER BY m.seq`,
    [br],
  );

describe('hand-checked: note of 10, return 3 -> 7 invoiceable', () => {
  for (const policy of ['order', 'delivery'] as const) {
    it(`policy '${policy}': delivered 7, basis 7, to invoice 7; 8 by hand -> over_invoiced; from the note -> one line of 7`, async () => {
      await setPolicy(c.chair, policy);
      const o = await order(10);
      const d = await deliver(o, 10);
      expect(await figures(o.line)).toMatchObject({ delivered: '10.000', basis: '10.000', to_invoice: '10.000' });
      await returnNow(d, 3);
      expect(await figures(o.line)).toEqual({ delivered: '7.000', invoiced: '0.000', basis: '7.000', to_invoice: '7.000' });
      await expect(draftInvoice(o, 8, o.line)).rejects.toThrow('over_invoiced');
      expect(await notesToInvoice([d.dn])).toEqual([d.dn]);
      const inv = await fromNotes([d.dn]);
      const lines = await admin<{ qty: string; qty_base: string }>('SELECT qty::text, qty_base::text FROM invoice_lines WHERE invoice_id = $1', [inv]);
      expect(lines).toEqual([{ qty: '7.000', qty_base: '7.000' }]);
      expect(await figures(o.line)).toMatchObject({ invoiced: '7.000', to_invoice: '0.000' });
      expect(await notesToInvoice([d.dn])).toEqual([]);
    });
  }

  it('a fully returned note has nothing to invoice (not listed, from-notes -> empty_document)', async () => {
    await setPolicy(c.chair, 'delivery');
    const o = await order(2);
    const d = await deliver(o, 2);
    await returnNow(d, 2);
    expect(await figures(o.line)).toMatchObject({ delivered: '0.000', basis: '0.000', to_invoice: '0.000' });
    expect(await notesToInvoice([d.dn])).toEqual([]);
    await expect(fromNotes([d.dn])).rejects.toThrow('empty_document');
  });

  it('a returned quantity is not delivered again on the same order line (over_delivered)', async () => {
    const o = await order(10);
    const d = await deliver(o, 10);
    await returnNow(d, 3);
    await expect(deliver(o, 1)).rejects.toThrow('over_delivered');
  });
});

describe('refusals', () => {
  it('a return once the line is invoiced -> return_invoiced; a partial invoice leaves room for the rest only', async () => {
    await setPolicy(c.chair, 'delivery');
    const o = await order(10);
    const d = await deliver(o, 10);
    const inv = await fromNotes([d.dn]); // a draft is a live invoice
    const br = await createBr(d.dn, [{ delivery_note_line_id: d.dnl, qty: 1 }]);
    await expect(postBr(br)).rejects.toThrow('return_invoiced');
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.cancel_draft_invoice($1)', [inv]));
    const part = await draftInvoice(o, 6, o.line);
    const four = await createBr(d.dn, [{ delivery_note_line_id: d.dnl, qty: 5 }]);
    await expect(postBr(four)).rejects.toThrow('return_invoiced'); // 6 invoiced > 10 - 5
    const ok = await createBr(d.dn, [{ delivery_note_line_id: d.dnl, qty: 4 }]);
    await postBr(ok);
    expect(await figures(o.line)).toMatchObject({ delivered: '6.000', invoiced: '6.000', to_invoice: '0.000' });
    expect(part).toBeTruthy();
  });

  it('issue #93: multi-BL on same order line refuses return on invoiced DN-1, allows return + invoicing of un-invoiced DN-2', async () => {
    await setPolicy(c.chair, 'delivery');
    const o = await order(100);
    const dn1 = await deliver(o, 50);
    const inv1 = await fromNotes([dn1.dn]); // draft invoice linked to DN-1
    const dn2 = await deliver(o, 50); // un-invoiced second BL on same order line

    // Returning against DN-1 while INV-1 is draft -> return_invoiced
    const brDraftInv = await createBr(dn1.dn, [{ delivery_note_line_id: dn1.dnl, qty: 20 }]);
    await expect(postBr(brDraftInv)).rejects.toThrow('return_invoiced');
    expect(await brMoves(brDraftInv)).toEqual([]);

    // Post INV-1: returning against DN-1 STILL -> return_invoiced (must not deadlock DN-2 invoicing)
    await postInvoice(inv1);
    await expect(postBr(brDraftInv)).rejects.toThrow('return_invoiced');
    expect(await brMoves(brDraftInv)).toEqual([]);
    expect((await admin<{ s: string }>('SELECT status::text AS s FROM delivery_returns WHERE id = $1', [brDraftInv]))[0]!.s).toBe('draft');
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.cancel_delivery_return($1)', [brDraftInv]));

    // Un-invoiced DN-2 can still be returned normally
    await returnNow(dn2, 20);
    expect(await figures(o.line)).toEqual({ delivered: '80.000', invoiced: '50.000', basis: '80.000', to_invoice: '30.000' });
    expect(await notesToInvoice([dn1.dn, dn2.dn])).toEqual([dn2.dn]);

    // And DN-2 remains invoiceable for its remaining 30 (no over_invoiced deadlock)
    const inv2 = await fromNotes([dn2.dn]);
    const inv2Lines = await admin<{ qty: string; qty_base: string }>('SELECT qty::text, qty_base::text FROM invoice_lines WHERE invoice_id = $1', [inv2]);
    expect(inv2Lines).toEqual([{ qty: '30.000', qty_base: '30.000' }]);
    expect(await figures(o.line)).toEqual({ delivered: '80.000', invoiced: '80.000', basis: '80.000', to_invoice: '0.000' });

    // Cancelling a draft invoice on DN-1 re-allows returning DN-1
    const o2 = await order(10);
    const d1 = await deliver(o2, 5);
    const draftInv = await fromNotes([d1.dn]);
    await deliver(o2, 5);
    const brBlocked = await createBr(d1.dn, [{ delivery_note_line_id: d1.dnl, qty: 2 }]);
    await expect(postBr(brBlocked)).rejects.toThrow('return_invoiced');
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.cancel_draft_invoice($1)', [draftInv]));
    await postBr(brBlocked);
    expect(await figures(o2.line)).toMatchObject({ delivered: '8.000', invoiced: '0.000', to_invoice: '8.000' });
  });

  it('over-return: above the note line at create, two returns together above it at post', async () => {
    const d = await deliver(null, 5);
    await expect(createBr(d.dn, [{ delivery_note_line_id: d.dnl, qty: 6 }])).rejects.toThrow('over_returned');
    await expect(
      createBr(d.dn, [
        { delivery_note_line_id: d.dnl, qty: 3 },
        { delivery_note_line_id: d.dnl, qty: 3, return_to: 'damaged' },
      ]),
    ).rejects.toThrow('over_returned');
    const a = await createBr(d.dn, [{ delivery_note_line_id: d.dnl, qty: 3 }]);
    const b = await createBr(d.dn, [{ delivery_note_line_id: d.dnl, qty: 3 }]);
    await postBr(a);
    await expect(postBr(b)).rejects.toThrow('over_returned');
    expect((await admin<{ s: string }>('SELECT status::text AS s FROM delivery_returns WHERE id = $1', [b]))[0]!.s).toBe('draft');
  });

  it('return + credit note together: credited-with-return 4 of 10 -> a BR of 7 is over_returned, 6 passes', async () => {
    await setPolicy(c.chair, 'delivery');
    const o = await order(10);
    const d = await deliver(o, 10);
    const inv = await draftInvoice(o, 4, o.line);
    await postInvoice(inv);
    const cn = await creditNote(inv, 4, 'stock');
    await t.asUser(c.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]));
    const seven = await createBr(d.dn, [{ delivery_note_line_id: d.dnl, qty: 7 }]);
    await expect(postBr(seven)).rejects.toThrow('over_returned');
    await returnNow(d, 6);
  });

  it('credit note after a BR: returned + credited-with-return above delivered -> over_credit', async () => {
    await setPolicy(c.chair, 'order');
    const o = await order(10);
    const d = await deliver(o, 5);
    await returnNow(d, 2);
    expect(await figures(o.line)).toMatchObject({ delivered: '3.000', basis: '8.000', to_invoice: '8.000' });
    const inv = await draftInvoice(o, 8, o.line); // 'order' policy: invoiced before delivery
    await postInvoice(inv);
    await expect(creditNote(inv, 4, 'stock')).rejects.toThrow('over_credit'); // 2 + 4 > 5 delivered
    await creditNote(inv, 3, 'stock'); // 2 + 3 = 5
    await creditNote(inv, 2, null); // no goods back: not counted by this rule
  });

  it('R2-T02-001: order-linked invoice without BR caps return_to stock/damaged at delivered qty, while billing-only credit note passes', async () => {
    await setPolicy(c.chair, 'order');

    // 1. 10 ordered, 0 delivered: return_to 'stock' and 'damaged' refused; return_to null (billing credit only) succeeds
    const o0 = await order(10);
    const inv0 = await draftInvoice(o0, 10, o0.line);
    await postInvoice(inv0);
    await expect(creditNote(inv0, 1, 'stock')).rejects.toThrow('over_credit');
    await expect(creditNote(inv0, 1, 'damaged')).rejects.toThrow('over_credit');
    const cnBilling = await creditNote(inv0, 4, null);
    await t.asUser(c.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cnBilling]));

    // 2. 10 ordered, 3 delivered: return_to 'stock' for 4 refused; for 3 succeeds; additional 1 refused
    const o3 = await order(10);
    await deliver(o3, 3);
    const inv3 = await draftInvoice(o3, 10, o3.line);
    await postInvoice(inv3);
    await expect(creditNote(inv3, 4, 'stock')).rejects.toThrow('over_credit');
    const cn3 = await creditNote(inv3, 3, 'stock');
    await expect(creditNote(inv3, 1, 'stock')).rejects.toThrow('over_credit');
    await t.asUser(c.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn3]));

    // 3. post_credit_note guard: draft created when 3 delivered, then DN cancelled (0 delivered) -> post refused over_credit
    const oCancel = await order(10);
    const dCancel = await deliver(oCancel, 3);
    const invCancel = await draftInvoice(oCancel, 10, oCancel.line);
    await postInvoice(invCancel);
    const cnDraft = await creditNote(invCancel, 3, 'stock');
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.cancel_delivery_note_once(NULL, $1, $2)', [dCancel.dn, 'erreur']));
    await expect(t.asUser(c.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cnDraft]))).rejects.toThrow('over_credit');
  });

  it('dates, note state, reason, location, lines of another note', async () => {
    const d = await deliver(null, 2);
    const line = [{ delivery_note_line_id: d.dnl, qty: 1 }];
    await expect(createBr(d.dn, line, { date: '2999-01-01' })).rejects.toThrow('invalid_date');
    await expect(createBr(d.dn, line, { date: '2000-01-01' })).rejects.toThrow('invalid_date');
    await expect(createBr(d.dn, line, { reason: 'colere' })).rejects.toThrow('invalid_event');
    await expect(createBr(d.dn, line, { location: c.cat.damaged })).rejects.toThrow('invalid_event');
    const e = await deliver(null, 1);
    await expect(createBr(d.dn, [{ delivery_note_line_id: e.dnl, qty: 1 }])).rejects.toThrow('invalid_event');
    await expect(createBr(d.dn, [])).rejects.toThrow('empty_document');
    await expect(createBr(d.dn, [{ delivery_note_line_id: d.dnl, qty: 0 }])).rejects.toThrow('invalid_quantity');
    const draftDn = await val<string>(c.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb, NULL, NULL, $3)::text AS v', [
      c.p.customer,
      JSON.stringify([{ item_id: c.chair, qty: 1 }]),
      c.cat.warehouse,
    ]);
    const dl = (await admin<{ id: string }>('SELECT id::text FROM delivery_note_lines WHERE delivery_note_id = $1', [draftDn]))[0]!.id;
    await expect(createBr(draftDn, [{ delivery_note_line_id: dl, qty: 1 }])).rejects.toThrow('invalid_transition');
  });

  it('0169: an inactive location is refused (given, or the note\'s own); active again -> accepted', async () => {
    const d = await deliver(null, 1);
    const line = [{ delivery_note_line_id: d.dnl, qty: 1 }];
    const old = (
      await admin<{ id: string }>(
        `INSERT INTO locations (company_id, kind, name, active) VALUES ($1, 'warehouse', 'Ancien dépôt', false) RETURNING id::text AS id`,
        [c.co.companyId],
      )
    )[0]!.id;
    await expect(createBr(d.dn, line, { location: old })).rejects.toThrow('invalid_event');
    await admin('UPDATE locations SET active = true WHERE id = $1', [old]);
    const br = await createBr(d.dn, line, { location: old });
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.cancel_delivery_return($1)', [br]));
    // the note's own location archived since the delivery: refused unless an active one is given
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 1, 38000, 'test', NULL)`, [c.chair, old]));
    const dn = await val<string>(c.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb, NULL, NULL, $3)::text AS v', [
      c.p.customer,
      JSON.stringify([{ item_id: c.chair, qty: 1 }]),
      old,
    ]);
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.post_delivery_note($1)', [dn]));
    const dnl = (await admin<{ id: string }>('SELECT id::text FROM delivery_note_lines WHERE delivery_note_id = $1', [dn]))[0]!.id;
    await admin('UPDATE locations SET active = false WHERE id = $1', [old]);
    await expect(createBr(dn, [{ delivery_note_line_id: dnl, qty: 1 }])).rejects.toThrow('invalid_event');
    const br2 = await createBr(dn, [{ delivery_note_line_id: dnl, qty: 1 }], { location: c.cat.warehouse });
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.cancel_delivery_return($1)', [br2]));
  });
});

describe('stock', () => {
  it('back at the cost the delivery left at (CMUP), into the note location; damaged lines into the damaged location', async () => {
    const d = await deliver(null, 10);
    const out = (
      await admin<{ q: string; v: string }>(
        `SELECT qty_base::text AS q, value_centimes::text AS v FROM stock_movements WHERE source_type = 'delivery_note_line' AND source_id = $1`,
        [d.dnl],
      )
    )[0]!;
    const perUnit = -Number(out.v) / -Number(out.q);
    const wh = Number(await levelAt(c.chair, c.cat.warehouse));
    const dmg = Number(await levelAt(c.chair, c.cat.damaged));
    const br = await createBr(d.dn, [
      { delivery_note_line_id: d.dnl, qty: 3 },
      { delivery_note_line_id: d.dnl, qty: 2, return_to: 'damaged' },
    ], { reason: 'abime' });
    await postBr(br);
    expect(await brMoves(br)).toEqual([
      { location_id: c.cat.warehouse, batch_id: null, qty: '3.000', value: String(3 * perUnit), type: 'customer_return' },
      { location_id: c.cat.damaged, batch_id: null, qty: '2.000', value: String(2 * perUnit), type: 'customer_return' },
    ]);
    expect(Number(await levelAt(c.chair, c.cat.warehouse))).toBe(wh + 3);
    expect(Number(await levelAt(c.chair, c.cat.damaged))).toBe(dmg + 2);
  });

  it('batches: no batch -> spread in the order they left (B1 then B2); a named batch above what it took -> over_returned', async () => {
    const v = await t.asAdmin(async (q) => {
      const item = (
        await q<{ id: string }>(
          `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches)
           VALUES ($1, 'VARNISH', 'Vernis', 'test/varnish.jpg', $2, true) RETURNING id::text AS id`,
          [c.co.companyId, c.cat.piece],
        )
      )[0]!.id;
      const batch = async (num: string, days: number) =>
        (
          await q<{ id: string }>(
            `INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, $3, app.today() + $4::int) RETURNING id::text AS id`,
            [c.co.companyId, item, num, days],
          )
        )[0]!.id;
      return { item, b1: await batch('B1', 75), b2: await batch('B2', 225), b3: await batch('B3', 300) };
    });
    await t.asUser(c.as('owner'), async (q) => {
      await q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'opening', 5, 50000, 'test', NULL)`, [v.item, c.cat.warehouse, v.b1]);
      await q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'opening', 10, 100000, 'test', NULL)`, [v.item, c.cat.warehouse, v.b2]);
    });
    const d = await deliver(null, 8, c, v.item); // B1 5, B2 3
    const br = await returnNow(d, 6);
    expect((await brMoves(br)).map((m) => [m.batch_id, m.qty])).toEqual([
      [v.b1, '5.000'],
      [v.b2, '1.000'],
    ]);
    await expect(createBr(d.dn, [{ delivery_note_line_id: d.dnl, qty: 1, batch_id: v.b3 }])).rejects.toThrow('invalid_event');
    const tooMuch = await createBr(d.dn, [{ delivery_note_line_id: d.dnl, qty: 2, batch_id: v.b1 }]);
    await expect(postBr(tooMuch)).rejects.toThrow('over_returned');
    const named = await returnNow(d, 2, { batch_id: v.b2 });
    expect((await brMoves(named)).map((m) => [m.batch_id, m.qty])).toEqual([[v.b2, '2.000']]);
  });

  it('a posted note with a posted return cannot be cancelled (document_linked)', async () => {
    const d = await deliver(null, 3);
    await returnNow(d, 1);
    await expect(t.asUser(c.as('ventes'), (q) => q('SELECT app.cancel_delivery_note_once(NULL, $1, $2)', [d.dn, 'erreur']))).rejects.toThrow('document_linked');
    // a draft return does not block it
    const e = await deliver(null, 3);
    await createBr(e.dn, [{ delivery_note_line_id: e.dnl, qty: 1 }]);
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.cancel_delivery_note_once(NULL, $1, $2)', [e.dn, 'erreur']));
  });
});

describe('lifecycle, numbers, reads', () => {
  it('draft unnumbered; post numbers BR-YYYY-NNNN; update only while draft; cancel drafts only', async () => {
    const d = await deliver(null, 4);
    const br = await createBr(d.dn, [{ delivery_note_line_id: d.dnl, qty: 1 }]);
    const row = async () =>
      (
        await t.asUser(c.as('ventes'), (q) =>
          q<{ s: string; n: number | null; p: string | null; loc: string }>(
            'SELECT status::text AS s, number AS n, app._dr_display_number(year, number) AS p, location_id::text AS loc FROM delivery_returns WHERE id = $1',
            [br],
          ),
        )
      )[0]!;
    expect(await row()).toEqual({ s: 'draft', n: null, p: null, loc: c.cat.warehouse });
    await t.asUser(c.as('ventes'), (q) =>
      q('SELECT app.update_delivery_return($1, $2::jsonb, $3, NULL, $4, $5)', [br, JSON.stringify([{ delivery_note_line_id: d.dnl, qty: 2 }]), 'erreur', c.cat.vehicle, 'Mauvaise teinte']),
    );
    const n = await postBr(br);
    const r = await row();
    expect(r.s).toBe('posted');
    expect(r.loc).toBe(c.cat.vehicle);
    const year = (await dbYearMonth(t)).y; // the database's year, not the machine clock's
    expect(r.p).toBe(`BR-${year}-${String(n).padStart(4, '0')}`);
    expect(await val<boolean>(c.as('ventes'), 'SELECT app._dr_number_matches(year, number, $2) AS v FROM delivery_returns WHERE id = $1', [br, r.p!.toLowerCase()])).toBe(true);
    expect(await val<boolean>(c.as('ventes'), 'SELECT app._dr_number_matches(year, number, $2) AS v FROM delivery_returns WHERE id = $1', [br, `BL-${r.p!.slice(3)}`])).toBe(false);
    await expect(
      t.asUser(c.as('ventes'), (q) => q('SELECT app.update_delivery_return($1, $2::jsonb, $3)', [br, JSON.stringify([{ delivery_note_line_id: d.dnl, qty: 1 }]), 'refus'])),
    ).rejects.toThrow('invalid_transition');
    await expect(t.asUser(c.as('ventes'), (q) => q('SELECT app.cancel_delivery_return($1)', [br]))).rejects.toThrow('invalid_transition');
    await expect(postBr(br)).rejects.toThrow('already_decided');
    const dr = await createBr(d.dn, [{ delivery_note_line_id: d.dnl, qty: 1 }]);
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.cancel_delivery_return($1)', [dr]));
    await expect(t.asUser(c.as('ventes'), (q) => q('SELECT app.cancel_delivery_return($1)', [dr]))).rejects.toThrow('already_decided');
    await expect(postBr(dr)).rejects.toThrow('already_decided');
  });

  it('delivery_note_line_returns: posted and draft quantities per note line', async () => {
    const d = await deliver(null, 6);
    await returnNow(d, 2);
    await createBr(d.dn, [{ delivery_note_line_id: d.dnl, qty: 1 }]);
    const r = await t.asUser(c.as('ventes'), (q) =>
      q('SELECT delivery_note_line_id::text AS l, returned_qty::text AS p, returned_qty_base::text AS pb, draft_qty::text AS d FROM app.delivery_note_line_returns($1::uuid[])', [[d.dnl]]),
    );
    expect(r).toEqual([{ l: d.dnl, p: '2.000', pb: '2.000', d: '1.000' }]);
  });

  it('audited rows (insert / update)', async () => {
    const d = await deliver(null, 2);
    const br = await returnNow(d, 1);
    const rows = await admin<{ action: string }>(`SELECT action FROM audit_log WHERE table_name = 'delivery_returns' AND row_id = $1 ORDER BY id`, [br]);
    expect(rows.map((x) => x.action)).toEqual(['insert', 'update']);
  });
});

describe('replay (client event id)', () => {
  it('create / post / cancel: the same event returns the first result and writes nothing more', async () => {
    const d = await deliver(null, 5);
    const ev = crypto.randomUUID();
    const lines = JSON.stringify([{ delivery_note_line_id: d.dnl, qty: 1 }]);
    const create = (e: string, l = lines) =>
      val<string>(c.as('ventes'), 'SELECT app.create_delivery_return_once($1, $2, $3::jsonb, $4, NULL, NULL, NULL)::text AS v', [e, d.dn, l, 'refus']);
    const a = await create(ev);
    expect(await create(ev)).toBe(a);
    await expect(create(ev, JSON.stringify([{ delivery_note_line_id: d.dnl, qty: 2 }]))).rejects.toThrow('invalid_event');
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM delivery_returns WHERE delivery_note_id = $1', [d.dn]))[0]!.n).toBe(1);

    const pev = crypto.randomUUID();
    const post = () => val<number>(c.as('ventes'), 'SELECT app.post_delivery_return_once($1, $2) AS v', [pev, a]);
    const n = await post();
    expect(await post()).toBe(n);
    expect(await brMoves(a)).toHaveLength(1);

    const b = await create(crypto.randomUUID());
    const cev = crypto.randomUUID();
    const cancel = () => val<string>(c.as('ventes'), 'SELECT app.cancel_delivery_return_once($1, $2)::text AS v', [cev, b]);
    expect(await cancel()).toBe(b);
    expect(await cancel()).toBe(b);
  });
});

describe('company wall and rights', () => {
  it("another company reads nothing, cannot post, cannot return from this company's note", async () => {
    const d = await deliver(null, 2);
    const br = await createBr(d.dn, [{ delivery_note_line_id: d.dnl, qty: 1 }]);
    expect(await t.asUser(other.as('owner'), (q) => q('SELECT id FROM delivery_returns'))).toEqual([]);
    expect(await t.asUser(other.as('owner'), (q) => q('SELECT id FROM delivery_return_lines'))).toEqual([]);
    await expect(postBr(br, other.as('ventes'))).rejects.toThrow('not_found');
    await expect(createBr(d.dn, [{ delivery_note_line_id: d.dnl, qty: 1 }], { who: other.as('ventes') })).rejects.toThrow('not_found');
    const od = await deliver(null, 1, other);
    await expect(createBr(d.dn, [{ delivery_note_line_id: od.dnl, qty: 1 }])).rejects.toThrow('invalid_event');
  });

  it('checker (sales.view) reads but cannot write; app_user cannot insert directly', async () => {
    const d = await deliver(null, 2);
    const br = await createBr(d.dn, [{ delivery_note_line_id: d.dnl, qty: 1 }]);
    expect(await t.asUser(c.as('checker'), (q) => q('SELECT id::text FROM delivery_returns WHERE id = $1', [br]))).toHaveLength(1);
    await expect(createBr(d.dn, [{ delivery_note_line_id: d.dnl, qty: 1 }], { who: c.as('checker') })).rejects.toThrow('forbidden_role');
    await expect(postBr(br, c.as('checker'))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(c.as('checker'), (q) => q('SELECT app.cancel_delivery_return($1)', [br]))).rejects.toThrow('forbidden_role');
    await expect(
      t.asUser(c.as('owner'), (q) =>
        q(
          `INSERT INTO delivery_returns (company_id, delivery_note_id, customer_id, reason, return_date, location_id, created_by)
           VALUES ($1, $2, $3, 'refus', app.today(), $4, $5)`,
          [c.co.companyId, d.dn, c.p.customer, c.cat.warehouse, c.co.userIds.owner],
        ),
      ),
    ).rejects.toThrow();
  });

  it('grants: app_user calls the writes and the read, not the internals', async () => {
    const r = await admin<{ w: boolean; r: boolean; i: boolean; h: boolean }>(
      `SELECT has_function_privilege('app_user', 'app.post_delivery_return_once(uuid, uuid)', 'EXECUTE') AS w,
              has_function_privilege('app_user', 'app.delivery_note_line_returns(uuid[])', 'EXECUTE') AS r,
              has_function_privilege('app_user', 'app._dr_write_lines(uuid, uuid, jsonb)', 'EXECUTE') AS i,
              has_function_privilege('app_user', 'app._order_line_on_documents(uuid, app.receivable_kind, boolean)', 'EXECUTE') AS h`,
    );
    expect(r).toEqual([{ w: true, r: true, i: false, h: false }]);
  });
});
