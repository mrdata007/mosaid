// 0220: app.delivery_note_invoices(ids), the live invoices (not cancelled, drafts included) holding a
// line of each note given (deliveries.list / deliveries.get "invoices"). Read-only; own company only.
// Amounts are test values only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg } from '../src/db.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, postInvoice, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let c: InvoicingCo;
let other: InvoicingCo;

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Atelier Lien Facture');
  other = await seedInvoicing(t, 'Atelier Voisin Lien');
  await t.asUser(c.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 50, 1900000, 'test', NULL)`, [c.chair, c.cat.warehouse]));
});
afterAll(async () => {
  await t.db.close();
});

async function val<T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(who, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

/** A posted delivery note of `qty` chairs from a new order. */
async function postedNote(qty: number, ordered = qty): Promise<string> {
  const o = await val<string>(c.as('ventes'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
    c.p.customer,
    JSON.stringify([{ item_id: c.chair, qty: ordered, unit_price_centimes: 40000, vat_rate_bp: 2000 }]),
  ]);
  const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1', [o])))[0]!.id;
  const dn = await val<string>(c.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
    c.p.customer,
    JSON.stringify([{ item_id: c.chair, qty, sales_order_line_id: line }]),
    o,
    c.cat.warehouse,
  ]);
  await t.asUser(c.as('ventes'), (q) => q('SELECT app.post_delivery_note($1)', [dn]));
  return dn;
}

const fromNotes = (ids: string[]) =>
  val<string>(c.as('ventes'), 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [ids]);

type Row = { note_id: string; invoice_id: string; invoice_display_number: string | null; invoice_status: string };
const linked = (ids: string[], who: UserCtx = c.as('ventes')) =>
  t.asUser(who, (q) =>
    q<Row>(
      `SELECT note_id::text, invoice_id::text, invoice_display_number, invoice_status
         FROM app.delivery_note_invoices($1::uuid[]) ORDER BY invoice_created_at, invoice_id`,
      [ids],
    ),
  );

describe('0220 delivery note -> its live invoices', () => {
  it('none before invoicing; the draft once invoiced; none after the draft is cancelled', async () => {
    const dn = await postedNote(2);
    expect(await linked([dn])).toEqual([]);
    const inv = await fromNotes([dn]);
    expect(await linked([dn])).toEqual([{ note_id: dn, invoice_id: inv, invoice_display_number: null, invoice_status: 'draft' }]);
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.cancel_draft_invoice($1)', [inv]));
    expect(await linked([dn])).toEqual([]);
  });

  it('two notes on one invoice: one row per note; posted -> the printed number', async () => {
    const a = await postedNote(1);
    const b = await postedNote(1);
    const inv = await fromNotes([a, b]);
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('office'), inv);
    const printed = (await t.asAdmin((q) => q<{ n: string }>('SELECT display_number AS n FROM invoices WHERE id = $1', [inv])))[0]!.n;
    expect(printed).toBeTruthy();
    const rows = await linked([a, b]);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.note_id))).toEqual(new Set([a, b]));
    for (const r of rows) expect(r).toMatchObject({ invoice_id: inv, invoice_display_number: printed, invoice_status: 'posted' });
    // Only the notes asked for.
    expect((await linked([a])).map((r) => r.note_id)).toEqual([a]);
  });

  it("another company's caller gets no row for this company's invoiced note", async () => {
    const dn = await postedNote(1);
    await fromNotes([dn]);
    expect(await linked([dn])).toHaveLength(1);
    expect(await linked([dn], other.as('owner'))).toEqual([]);
  });

  it('app_user may call it; PUBLIC may not; owned by app_owner; invoker (not SECURITY DEFINER)', async () => {
    const r = await t.asAdmin((q) =>
      q<{ u: boolean; p: boolean; owner: string; definer: boolean }>(
        `SELECT has_function_privilege('app_user', 'app.delivery_note_invoices(uuid[])', 'EXECUTE') AS u,
                EXISTS (SELECT 1 FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = 'app.delivery_note_invoices(uuid[])'::regprocedure)) a
                         WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS p,
                (SELECT r.rolname FROM pg_proc f JOIN pg_roles r ON r.oid = f.proowner
                  WHERE f.oid = 'app.delivery_note_invoices(uuid[])'::regprocedure) AS owner,
                (SELECT prosecdef FROM pg_proc WHERE oid = 'app.delivery_note_invoices(uuid[])'::regprocedure) AS definer`,
      ),
    );
    expect(r).toEqual([{ u: true, p: false, owner: 'app_owner', definer: false }]);
  });
});

it.each([false, true])('prices a carton across three single-piece deliveries (separate = %s)', async separate => {
  const { c2, notes, orderLineId } = await cartonDeliveries('Cartons ' + separate, 30000);
  const { as } = c2;
  for (const group of separate ? notes.map(id => [id]) : [notes]) {
    const id = await val<string>(as('ventes'), 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [group]);
    await approveInvoiceText(t, c2, id);
    await postInvoice(t, as('office'), id);
  }
  expect(await t.asAdmin(q => q(`SELECT sum(x.ht_centimes)::int ht, sum(x.vat_centimes)::int vat,
    sum(x.ttc_centimes)::int ttc, sum(x.qty_base)::int pieces FROM invoice_lines x WHERE sales_order_line_id=$1`, [orderLineId])))
    // Rate rounding is per issued document. Three independent TTC invoices each owe 1,667 VAT.
    .toEqual([{ ht: separate ? 24999 : 25000, vat: separate ? 5001 : 5000, ttc: 30000, pieces: 3 }]);
});

it.skipIf(!process.env.TEST_DATABASE_URL)('only one independent draft can claim a delivery even when the order has spare quantity', async () => {
  const dn = await postedNote(1, 3);
  const conns = await Promise.all([openPg(t.url!), openPg(t.url!)]);
  try {
    const results = await Promise.allSettled(conns.map(async conn => {
      await conn.exec('BEGIN');
      try {
        await conn.exec('SET LOCAL ROLE app_user');
        await conn.query("SELECT set_config('app.user_id',$1,true), set_config('app.company_id',$2,true)", [c.co.userIds.ventes, c.co.companyId]);
        const result = await conn.query('SELECT app.create_invoice_from_delivery_notes($1::uuid[])', [[dn]]);
        await conn.exec('COMMIT');
        return result;
      } catch (error) {
        await conn.exec('ROLLBACK');
        throw error;
      }
    }));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(r => r.status === 'rejected')).toMatchObject([{ reason: { message: 'document_linked' } }]);
    expect(await linked([dn])).toHaveLength(1);
  } finally { await Promise.all(conns.map(conn => conn.close())); }
});

async function cartonDeliveries(name: string, price: number, discount = false) {
  const c2 = await seedInvoicing(t, name);
  const { co, cat, chair, as, p } = c2;
  await t.asAdmin(q => q('INSERT INTO item_unit_conversions (company_id,item_id,unit_id,factor_to_base) VALUES ($1,$2,$3,3)', [co.companyId, chair, cat.box]));
  await t.asUser(as('owner'), q => q("SELECT app.post_stock_movement_once(NULL, $1,$2,NULL,'opening',3,15000,'test',NULL)", [chair, cat.warehouse]));
  const order = await val<string>(as(discount ? 'owner' : 'ventes'), 'SELECT app.create_sales_order($1,$2::jsonb)::text AS v',
    [p.customer, JSON.stringify([{ item_id: chair, unit_id: cat.box, qty: 1, unit_price_centimes: price, vat_rate_bp: 2000,
      ...(discount && { list_price_centimes: 12500, discount_bp: 2000, price_source: 'manual' }) }])]);
  const [ol] = await t.asAdmin(q => q<{ id: string }>('SELECT id FROM sales_order_lines WHERE sales_order_id=$1', [order]));
  const notes: string[] = [];
  for (let i = 0; i < 3; i++) {
    const dn = await val<string>(as('ventes'), 'SELECT app.create_delivery_note($1,$2::jsonb,$3,NULL,$4)::text AS v',
      [p.customer, JSON.stringify([{ item_id: chair, unit_id: cat.piece, qty: 1, sales_order_line_id: ol!.id }]), order, cat.warehouse]);
    await t.asUser(as('ventes'), q => q('SELECT app.post_delivery_note($1)', [dn]));
    notes.push(dn);
  }
  return { c2, notes, orderLineId: ol!.id };
}

it('reallocates the exact discounted centimes when the middle mixed-unit draft is cancelled', async () => {
  const { c2, notes, orderLineId } = await cartonDeliveries('Carton remise', 10000, true);
  const create = (dn: string) => val<string>(c2.as('ventes'), 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [[dn]]);
  const drafts: string[] = [];
  for (const dn of notes) drafts.push(await create(dn));
  await t.asUser(c2.as('ventes'), q => q('SELECT app.cancel_draft_invoice($1)', [drafts[1]]));
  drafts[1] = await create(notes[1]!);
  for (const id of drafts) {
    await approveInvoiceText(t, c2, id);
    await postInvoice(t, c2.as('office'), id);
  }
  expect(await t.asAdmin(q => q(`SELECT sum(x.ttc_centimes)::int total, sum(x.qty_base)::int pieces,
    min(x.discount_bp) discount FROM invoice_lines x JOIN invoices i ON i.id=x.invoice_id
    WHERE x.sales_order_line_id=$1 AND i.status='posted'`, [orderLineId]))).toEqual([{ total: 10000, pieces: 3, discount: 2000 }]);
});

it('deducts a returned piece before allocating the discounted carton and its VAT', async () => {
  const { c2, notes, orderLineId } = await cartonDeliveries('Carton retour', 10000, true);
  const [line] = await t.asAdmin(q => q<{ id: string }>('SELECT id FROM delivery_note_lines WHERE delivery_note_id=$1', [notes[1]]));
  const returned = await val<string>(c2.as('ventes'), "SELECT app.create_delivery_return($1,$2::jsonb,'refus',NULL,NULL,NULL)::text AS v",
    [notes[1], JSON.stringify([{ delivery_note_line_id: line!.id, qty: 1 }])]);
  await t.asUser(c2.as('ventes'), q => q('SELECT app.post_delivery_return($1)', [returned]));
  const id = await val<string>(c2.as('ventes'), 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [notes]);
  await approveInvoiceText(t, c2, id);
  await postInvoice(t, c2.as('office'), id);
  expect(await t.asAdmin(q => q(`SELECT count(*)::int AS lines, sum(qty_base)::int AS pieces,
    sum(ht_centimes)::int AS ht, sum(vat_centimes)::int AS vat, sum(ttc_centimes)::int AS ttc,
    bool_or(delivery_note_line_id=$3) AS charged_return
    FROM invoice_lines WHERE invoice_id=$1 AND sales_order_line_id=$2`, [id, orderLineId, line!.id])))
    .toEqual([{ lines: 2, pieces: 2, ht: 5556, vat: 1111, ttc: 6667, charged_return: false }]);
});
