// 0220: app.delivery_note_invoices(ids), the live invoices (not cancelled, drafts included) holding a
// line of each note given (deliveries.list / deliveries.get "invoices"). Read-only; own company only.
// Amounts are test values only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, postInvoice, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let c: InvoicingCo;
let other: InvoicingCo;

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Atelier Lien Facture');
  other = await seedInvoicing(t, 'Atelier Voisin Lien');
  await t.asUser(c.as('owner'), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 50, 1900000, 'test', NULL)`, [c.chair, c.cat.warehouse]));
});
afterAll(async () => {
  await t.db.close();
});

async function val<T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(who, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

/** A posted delivery note of `qty` chairs from a new order. */
async function postedNote(qty: number): Promise<string> {
  const o = await val<string>(c.as('ventes'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
    c.p.customer,
    JSON.stringify([{ item_id: c.chair, qty, unit_price_centimes: 40000, vat_rate_bp: 2000 }]),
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
