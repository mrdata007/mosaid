// 0058 (verdict V4 addendum A2 + A3):
//   app.cancel_sales_order / app.close_sales_order cancel the order's DRAFT delivery notes in the same
//   transaction (one audit_log line per note, as deliveries.cancel); posted notes untouched; cancel with
//   a posted note -> document_linked and nothing changed; another company's draft never touched; a
//   failing step rolls the whole cancel back; second call -> invalid_transition.
//   app._order_list_match p_hide_cancelled: no status filter + true -> cancelled out; a status filter
//   wins; false -> every status (orders.list / orders.calendar).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier 58');
  B = await seedInvoicing(t, 'Atelier 58 B');
  for (const c of [L, B]) {
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 1000, 100000, 'test', NULL)`, [c.cat.wood, c.cat.warehouse]));
  }
});
afterAll(async () => {
  await t.db.close();
});

const val = async <T>(c: InvoicingCo, sql: string, params: unknown[]): Promise<T> =>
  (await t.asUser(c.as('owner'), (q) => q<{ v: T }>(sql, params)))[0]!.v;
const order = (c: InvoicingCo, qty = 10) =>
  val<string>(c, 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
    c.p.customer,
    JSON.stringify([{ item_id: c.cat.wood, qty, unit_price_centimes: 1000, vat_rate_bp: 2000 }]),
  ]);
const orderLine = async (o: string) =>
  (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM sales_order_lines WHERE sales_order_id = $1', [o])))[0]!.id;
const draftDn = async (c: InvoicingCo, o: string, qty = 1) =>
  val<string>(c, 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL)::text AS v', [
    c.p.customer,
    JSON.stringify([{ item_id: c.cat.wood, qty, sales_order_line_id: await orderLine(o) }]),
    o,
  ]);
const post = (c: InvoicingCo, dn: string) => t.asUser(c.as('owner'), (q) => q('SELECT app.post_delivery_note($1)', [dn]));
const run = (c: InvoicingCo, fn: 'cancel_sales_order' | 'close_sales_order', o: string) =>
  t.asUser(c.as('ventes'), (q) => q(`SELECT app.${fn}($1)`, [o]));
type Note = { s: string; reason: string | null; by: string | null; at: boolean; n: number | null };
const note = async (id: string): Promise<Note> =>
  (
    await t.asAdmin((q) =>
      q<Note>('SELECT status::text AS s, cancel_reason AS reason, cancelled_by::text AS by, cancelled_at IS NOT NULL AS at, number AS n FROM delivery_notes WHERE id = $1', [id]),
    )
  )[0]!;
const orderStatus = async (id: string) => (await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM sales_orders WHERE id = $1', [id])))[0]!.s;
const auditLines = async (id: string) =>
  (await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'delivery_notes' AND row_id = $1 AND action = 'update'`, [id])))[0]!.n;

describe('0058 cancel / close with draft delivery notes', () => {
  it('cancel with one draft -> order and draft cancelled (reason, who, when); one audit line on the note; second call -> invalid_transition', async () => {
    const o = await order(L);
    const dn = await draftDn(L, o);
    expect(await auditLines(dn)).toBe(0);
    await run(L, 'cancel_sales_order', o);
    expect(await orderStatus(o)).toBe('cancelled');
    expect(await note(dn)).toEqual({ s: 'cancelled', reason: 'commande annulée', by: L.co.userIds.ventes, at: true, n: null });
    expect(await auditLines(dn)).toBe(1);
    await expect(run(L, 'cancel_sales_order', o)).rejects.toThrow('invalid_transition');
    await expect(run(L, 'close_sales_order', o)).rejects.toThrow('invalid_transition');
    expect(await auditLines(dn)).toBe(1);
  });

  it('cancel with two drafts -> both cancelled, one audit line each', async () => {
    const o = await order(L);
    const a = await draftDn(L, o, 1);
    const b = await draftDn(L, o, 2);
    await run(L, 'cancel_sales_order', o);
    expect(await orderStatus(o)).toBe('cancelled');
    for (const id of [a, b]) {
      expect((await note(id)).s).toBe('cancelled');
      expect(await auditLines(id)).toBe(1);
    }
  });

  it('close with a draft -> draft cancelled, posted note untouched (no audit line added) and still invoiceable', async () => {
    const o = await order(L);
    const posted = await draftDn(L, o, 3);
    await post(L, posted);
    const before = await note(posted);
    const postedAudit = await auditLines(posted);
    const dn = await draftDn(L, o, 1);
    await run(L, 'close_sales_order', o);
    expect(await orderStatus(o)).toBe('closed');
    expect(await note(dn)).toMatchObject({ s: 'cancelled', reason: 'commande clôturée' });
    expect(await auditLines(dn)).toBe(1);
    expect(await note(posted)).toEqual(before);
    expect(before.s).toBe('posted');
    expect(await auditLines(posted)).toBe(postedAudit);
    const inv = await val<string>(L, 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [[posted]]);
    expect(inv).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('cancel with a posted note -> document_linked; nothing changed (the draft beside it stays a draft, no audit line)', async () => {
    const o = await order(L);
    const posted = await draftDn(L, o, 1);
    await post(L, posted);
    const dn = await draftDn(L, o, 1);
    await expect(run(L, 'cancel_sales_order', o)).rejects.toThrow('document_linked');
    expect(await orderStatus(o)).toBe('open');
    expect(await note(dn)).toEqual({ s: 'draft', reason: null, by: null, at: false, n: null });
    expect(await auditLines(dn)).toBe(0);
    expect((await note(posted)).s).toBe('posted');
  });

  it("another company's draft is never touched (its order id from L -> not_found; L's cancel leaves B's drafts)", async () => {
    const ob = await order(B);
    const dnB = await draftDn(B, ob);
    await expect(run(L, 'cancel_sales_order', ob)).rejects.toThrow('not_found');
    await expect(run(L, 'close_sales_order', ob)).rejects.toThrow('not_found');
    expect(await note(dnB)).toMatchObject({ s: 'draft' });
    expect(await orderStatus(ob)).toBe('open');
    const oL = await order(L);
    await draftDn(L, oL);
    await run(L, 'cancel_sales_order', oL);
    expect(await note(dnB)).toMatchObject({ s: 'draft' });
    expect(await auditLines(dnB)).toBe(0);
  });

  it('a failing step rolls the whole cancel back (first draft, order and audit unchanged)', async () => {
    const o = await order(L);
    const a = await draftDn(L, o, 1);
    const b = await draftDn(L, o, 1);
    await t.asAdmin(async (q) => {
      await q(`CREATE FUNCTION public.t58_fail() RETURNS trigger LANGUAGE plpgsql AS $$
                 BEGIN IF NEW.id = '${b}'::uuid THEN RAISE EXCEPTION 't58_boom'; END IF; RETURN NEW; END $$`);
      await q('CREATE TRIGGER t58_fail BEFORE UPDATE ON public.delivery_notes FOR EACH ROW EXECUTE FUNCTION public.t58_fail()');
    });
    try {
      await expect(run(L, 'cancel_sales_order', o)).rejects.toThrow('t58_boom');
      await expect(run(L, 'close_sales_order', o)).rejects.toThrow('t58_boom');
    } finally {
      await t.asAdmin(async (q) => {
        await q('DROP TRIGGER t58_fail ON public.delivery_notes');
        await q('DROP FUNCTION public.t58_fail()');
      });
    }
    expect(await orderStatus(o)).toBe('open');
    for (const id of [a, b]) {
      expect((await note(id)).s).toBe('draft');
      expect(await auditLines(id)).toBe(0);
    }
    await run(L, 'cancel_sales_order', o);
    expect((await note(a)).s).toBe('cancelled');
    expect((await note(b)).s).toBe('cancelled');
  });

  it('permission unchanged: sales.post is not needed (ventes), a role without sales.manage -> forbidden_role and the draft stays', async () => {
    const o = await order(L);
    const dn = await draftDn(L, o);
    await expect(t.asUser(L.as('worker'), (q) => q('SELECT app.cancel_sales_order($1)', [o]))).rejects.toThrow('forbidden_role');
    expect((await note(dn)).s).toBe('draft');
  });
});

describe('0058 _order_list_match p_hide_cancelled', () => {
  const m = (status: string, filters: string[], hide: boolean | null) =>
    t.asUser(L.as('owner'), (q) =>
      q<{ v: boolean }>('SELECT app._order_list_match($1, NULL, 2026, 1, $2, true, $3::text[], NULL, NULL, $4) AS v', [status, 'X', filters, hide]),
    ).then((r) => r[0]!.v);
  it('no status filter: true hides cancelled only; false / NULL show every status; a status filter wins', async () => {
    expect(await m('cancelled', [], true)).toBe(false);
    expect(await m('open', [], true)).toBe(true);
    expect(await m('closed', [], true)).toBe(true);
    expect(await m('cancelled', [], false)).toBe(true);
    expect(await m('cancelled', [], null)).toBe(true);
    expect(await m('cancelled', ['cancelled'], true)).toBe(true);
    expect(await m('open', ['cancelled'], true)).toBe(false);
    expect(await m('open', ['open'], true)).toBe(true);
    expect(await m('cancelled', ['open'], false)).toBe(false);
  });
  it('the 9-argument form is gone; the helper is not granted to app_user', async () => {
    const r = await t.asAdmin((q) =>
      q<{ n: number; g: boolean }>(
        `SELECT (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace WHERE s.nspname = 'app' AND p.proname = '_order_list_match') AS n,
                has_function_privilege('app_user', 'app._cancel_order_draft_notes(uuid, text)', 'EXECUTE') AS g`,
      ),
    );
    expect(r[0]).toEqual({ n: 1, g: false });
  });
});
