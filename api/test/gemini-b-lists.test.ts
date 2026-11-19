// 0130 review fixes, group B, through the API:
//   H14 list totals: credit notes negative; cancelled / rejected documents listed but not summed;
//       bills.list HT with an unknown VAT; payments lists without bounced / cancelled payments;
//       accounting.dashboard toValidate with credit notes negative.
//   H6  vat.summary answers a line whose VAT rate is unknown (vatRateBp null), not a 500.
//   H3  bills.get gives each line's receiptLineId / unitId / returnQty / projectId; receipts.get
//       gives each line's id.
// Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, chairLine, seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role) => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: never; code?: string } };
}
const data = async <T = Record<string, unknown>>(name: string, token: string, payload: object = {}): Promise<T> => {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
};
const one = async <T>(c: InvoicingCo, role: Role, sql: string, params: unknown[] = []): Promise<T> =>
  (await t.asUser(c.as(role), (q) => q<{ v: T }>(sql, params)))[0]!.v;

let n = 0;
const fresh = async () => {
  n += 1;
  const c = await seedInvoicing(t, `Listes ${n}`, { live: true });
  await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  return c;
};

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

type Totals = { count: number; htCentimes: number | null; ttcCentimes: number };
type Group = { key: string; count: number; htCentimes: number | null; ttcCentimes: number };

describe('H14 list totals', () => {
  it('invoices.list: invoice 12000 + full credit note -> 0; a cancelled draft is counted but not summed', async () => {
    const c = await fresh();
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 10, 380000, 'test', NULL)`, [c.chair, c.cat.warehouse]));
    const inv = await one<string>(c, 'office', 'SELECT app.create_invoice($1, $2::jsonb, $3::date)::text AS v', [
      c.p.customer,
      JSON.stringify([chairLine(c, 1, 10000)]),
      '2026-01-10',
    ]);
    await approveInvoiceText(t, c, inv);
    await t.asUser(c.as('office'), (q) => q('SELECT app.post_invoice($1, $2)', [inv, c.cat.warehouse]));
    const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
    const cn = await one<string>(c, 'office', `SELECT app.create_credit_note($1, $2::jsonb, '2026-01-12')::text AS v`, [
      inv,
      JSON.stringify([{ invoice_line_id: line, qty: 1 }]),
    ]);
    await t.asUser(c.as('office'), (q) => q('SELECT app.post_credit_note($1)', [cn]));
    const dr = await one<string>(c, 'office', 'SELECT app.create_invoice($1, $2::jsonb, NULL)::text AS v', [
      c.p.customer,
      JSON.stringify([chairLine(c, 1, 50000)]),
    ]);
    await t.asUser(c.as('office'), (q) => q('SELECT app.cancel_draft_invoice($1)', [dr]));

    const list = await data<{ totals: Totals }>('invoices.list', tok(c, 'owner'), {});
    expect(list.totals).toMatchObject({ count: 3, htCentimes: 0, ttcCentimes: 0 });
    const g = await data<{ groups: Group[] }>('invoices.list', tok(c, 'owner'), { groupBy: 'status' });
    expect(g.groups.find((x) => x.key === 'cancelled')).toMatchObject({ count: 1, htCentimes: 0, ttcCentimes: 0 });
    expect(g.groups.find((x) => x.key === 'posted')).toMatchObject({ count: 2, htCentimes: 0, ttcCentimes: 0 });
  });

  it('bills.list: bill 12000 / 2000, credit note 6000 / 1000, rejected 5000, proposal 3000 with no VAT -> TTC 9000, HT 8000', async () => {
    const c = await fresh();
    const propose = (ref: string, total: number, vat: number | null, kind = 'invoice', extra: object = {}) =>
      one<string>(c, 'achats', `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, $4::app.payable_kind)::text AS v`, [
        randomUUID(),
        JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: ref, invoice_date: '2026-01-10', total_centimes: total, vat_centimes: vat, ...extra }),
        JSON.stringify([{ description: 'Service', line_total_centimes: total, ...(vat === null ? {} : { vat_centimes: vat }) }]),
        kind,
      ]);
    const b = await propose('F-1', 12000, 2000);
    await t.asUser(c.as('admin'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [b]));
    const cn = await propose('AV-1', 6000, 1000, 'credit_note', { corrects_id: b });
    await t.asUser(c.as('admin'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [cn]));
    const r = await propose('F-2', 5000, 0);
    await t.asUser(c.as('admin'), (q) => q('SELECT app.reject_supplier_invoice($1)', [r]));
    await propose('F-3', 3000, null);

    const list = await data<{ totals: Totals }>('bills.list', tok(c, 'owner'), {});
    expect(list.totals).toMatchObject({ count: 4, htCentimes: 8000, ttcCentimes: 9000 });
    const g = await data<{ groups: Group[] }>('bills.list', tok(c, 'owner'), { groupBy: 'status' });
    expect(g.groups.find((x) => x.key === 'rejected')).toMatchObject({ count: 1, htCentimes: 0, ttcCentimes: 0 });
    expect(g.groups.find((x) => x.key === 'confirmed')).toMatchObject({ count: 2, htCentimes: 5000, ttcCentimes: 6000 });

    // Dashboard: to validate = the proposal 3000 and a credit note proposal of 1000 -> 2000.
    await propose('AV-2', 1000, 0, 'credit_note');
    const d = await data<{ bills: { toValidate: { count: number; centimes: number } } }>('accounting.dashboard', tok(c, 'owner'), {});
    expect(d.bills.toValidate).toEqual({ count: 2, centimes: 2000 });
  });

  it('payments.list / supplier_payments.list: bounced and cancelled payments listed, not summed', async () => {
    const c = await fresh();
    await one(c, 'owner', `SELECT app.record_customer_payment($1, 'transfer', 50000, '2026-01-05', '{}'::jsonb, NULL, '[]'::jsonb)::text AS v`, [c.p.customer]);
    const ch = await one<string>(
      c,
      'owner',
      `SELECT app.record_customer_payment($1, 'cheque', 30000, '2026-01-06', '{"number": "CH-1"}'::jsonb, NULL, '[]'::jsonb)::text AS v`,
      [c.p.customer],
    );
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.set_payment_status($1, 'bounced', '2026-01-08')`, [ch]));
    const list = await data<{ totals: Totals }>('payments.list', tok(c, 'owner'), {});
    expect(list.totals).toEqual({ count: 2, htCentimes: null, ttcCentimes: 50000 });
    const g = await data<{ groups: Group[] }>('payments.list', tok(c, 'owner'), { groupBy: 'status' });
    expect(g.groups.find((x) => x.key === 'bounced')).toMatchObject({ count: 1, ttcCentimes: 0 });

    await one(c, 'owner', `SELECT app.record_supplier_payment($1, 'transfer', 20000, '2026-01-05', '{}'::jsonb, NULL, '[]'::jsonb)::text AS v`, [c.p.supplier]);
    const tr = await one<string>(c, 'owner', `SELECT app.record_supplier_payment($1, 'transfer', 7000, '2026-01-06', '{}'::jsonb, NULL, '[]'::jsonb)::text AS v`, [
      c.p.supplier,
    ]);
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.set_payment_status($1, 'cancelled', '2026-01-07')`, [tr]));
    const sl = await data<{ totals: Totals }>('supplier_payments.list', tok(c, 'owner'), {});
    expect(sl.totals).toEqual({ count: 2, htCentimes: null, ttcCentimes: 20000 });
  });
});

describe('H6 vat.summary with an unknown rate', () => {
  it('a confirmed bill line without vatRateBp this month -> 200 with vatRateBp null', async () => {
    const c = await fresh();
    const today = (await t.asAdmin((q) => q<{ d: string }>(`SELECT app.today()::text AS d`)))[0]!.d;
    const b = await one<string>(c, 'achats', `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb)::text AS v`, [
      randomUUID(),
      JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: 'F-NR', invoice_date: today, total_centimes: 1200, vat_centimes: 200 }),
      JSON.stringify([{ description: 'Service', line_total_centimes: 1200, vat_centimes: 200 }]),
    ]);
    await t.asUser(c.as('admin'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [b]));
    const [y, m] = today.split('-').map(Number) as [number, number];
    const r = await op('vat.summary', tok(c, 'owner'), { year: y, month: m });
    expect(r.status).toBe(200);
    expect((r.body.data as unknown as { lines: { vatRateBp: number | null; vatCentimes: number }[] }).lines).toContainEqual(
      expect.objectContaining({ vatRateBp: null, vatCentimes: 200 }),
    );
  });
});

describe('H3 line links readable', () => {
  it('receipts.get gives line ids; bills.get gives receiptLineId, unitId, returnQty, projectId', async () => {
    const c = await fresh();
    const r = await one<string>(c, 'magasin', `SELECT app.draft_receipt($1, $2, 'test/bl.jpg', NULL, $3::jsonb)::text AS v`, [
      randomUUID(),
      c.p.supplier,
      JSON.stringify([{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 2 }]),
    ]);
    await t.asUser(c.as('admin'), (q) =>
      q('SELECT app.update_receipt_draft($1, $2, $3::jsonb)', [
        r,
        '{}',
        JSON.stringify([{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 2, line_total_centimes: 2000, vat_centimes: 0 }]),
      ]),
    );
    await t.asUser(c.as('admin'), (q) => q('SELECT app.post_receipt($1)', [r]));
    const rl = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM receipt_lines WHERE receipt_id = $1', [r])))[0]!.id;
    const got = await data<{ lines: { id: string }[] }>('receipts.get', tok(c, 'owner'), { receiptId: r });
    expect(got.lines.map((l) => l.id)).toEqual([rl]);

    const b = await one<string>(c, 'achats', `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb)::text AS v`, [
      randomUUID(),
      JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: 'F-L', invoice_date: '2026-01-10', total_centimes: 2000, vat_centimes: 0 }),
      JSON.stringify([{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 2, line_total_centimes: 2000, vat_centimes: 0, receipt_line_id: rl }]),
    ]);
    const bill = await data<{ lines: Record<string, unknown>[] }>('bills.get', tok(c, 'owner'), { billId: b });
    expect(bill.lines[0]).toMatchObject({ receiptLineId: rl, unitId: c.cat.piece, returnQty: null, projectId: null });
  });
});
