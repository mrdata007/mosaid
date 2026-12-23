// Step A3b through the API (REVIEW STOP: money; migration 0076):
//   - invoices.update: draft only, the order's to-invoice quantity as the ceiling (over_invoiced)
//   - invoices.aggregate: shape of orders.aggregate, credit notes negative, cancelled left out
//   - suppliers.get / create / update (the customer ops' twins)
//   - checks.get: the Checker reads the bill there, and nowhere else of purchasing
//   - checks.decide: self-approval of a bill refused to a non-owner, allowed + flagged for the owner
//   - accounting.dashboard: sections per permission, figures equal to the lists'
//   - invoices.list / bills.list: openCentimes in totals and group sums (null without the view codes)
//   - units.save: duplicate code -> 409 duplicate_unit
//   - invoices.create: 8 parallel calls with one clientEventId -> one draft (real Postgres: a pool)
// Prices typed without VAT (company switched to HT), test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { dbToday } from '../../db/test/fixtures/db-day.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let shopUser = '';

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
type Body = { data?: unknown; code?: string };
async function op(name: string, token: string, payload: object = {}): Promise<{ status: number; body: Body }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Body };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

const LINE = { description: 'Pose', qty: 2, unitPriceCentimes: 50000, vatRateBp: 2000 };

async function postedInvoice(c: InvoicingCo, lines: object[] = [LINE], date: string | null = null, due: string | null = null): Promise<string> {
  const v = tok(c, 'ventes');
  const { id } = await data<{ id: string }>('invoices.create', v, { clientEventId: randomUUID(), customerId: c.p.customer, lines, invoiceDate: date, dueDate: due });
  const { checkId } = await data<{ checkId: string }>('invoices.request_check', v, { invoiceId: id });
  await data('checks.decide', tok(c, 'checker'), { checkId, approve: true });
  await data('invoices.post', v, { invoiceId: id });
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier L3b', { live: true });
  B = await seedInvoicing(t, 'Atelier B3b', { live: true });
  for (const c of [L, B]) await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  await t.asAdmin(async (q) => {
    const u = await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('shop L', true) RETURNING id::text AS id`);
    shopUser = u[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [L.co.companyId, shopUser, L.co.roleIds.worker]);
  });
  contexts.set('shop', { userId: shopUser, companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: true });
  pool = poolFor(t, 8);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('invoices.update', () => {
  let order = '';
  let line = '';
  const orderLine = (qty: number) => ({ ...LINE, qty, salesOrderLineId: line });

  beforeAll(async () => {
    order = (await t.asUser(L.as('ventes'), (q) =>
      q<{ id: string }>('SELECT app.create_sales_order($1, $2::jsonb)::text AS id', [
        L.p.customer,
        JSON.stringify([{ description: 'Pose', qty: 3, unit_price_centimes: 50000, vat_rate_bp: 2000 }]),
      ]),
    ))[0]!.id;
    line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM sales_order_lines WHERE sales_order_id = $1', [order])))[0]!.id;
  });

  it('dates and lines of a draft; the order ceiling (3) -> 400 over_invoiced, nothing changed; header only keeps the lines', async () => {
    const v = tok(L, 'ventes');
    const { id } = await data<{ id: string }>('invoices.create', v, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      salesOrderId: order,
      lines: [orderLine(1)],
    });
    expect(await data('invoices.update', v, { invoiceId: id, lines: [orderLine(3)], invoiceDate: '2026-02-01', dueDate: '2026-03-03' })).toEqual({ ok: true });
    const g = await data<{ ttcCentimes: number; invoiceDate: string; dueDate: string; lines: { qty: string }[] }>('invoices.get', v, { invoiceId: id });
    expect(g).toMatchObject({ ttcCentimes: 180000, invoiceDate: '2026-02-01', dueDate: '2026-03-03', lines: [{ qty: '3.000' }] });
    expect(await op('invoices.update', v, { invoiceId: id, lines: [orderLine(4)] })).toEqual({ status: 400, body: { code: 'over_invoiced' } });
    expect(await data('invoices.update', v, { invoiceId: id, dueDate: null })).toEqual({ ok: true });
    expect(await data<{ ttcCentimes: number; dueDate: string | null }>('invoices.get', v, { invoiceId: id })).toMatchObject({ ttcCentimes: 180000, dueDate: null });
    // A second draft on the same order line: nothing left. 0077: refused at create, no draft left.
    expect(await op('invoices.create', v, { clientEventId: randomUUID(), customerId: L.p.customer, salesOrderId: order, lines: [orderLine(1)] })).toEqual({
      status: 400,
      body: { code: 'over_invoiced' },
    });
    expect((await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM invoices WHERE sales_order_id = $1 AND status <> 'cancelled'`, [order])))[0]!.n).toBe(1);
    // ... and a draft made while room was left cannot be raised over it.
    await data('invoices.update', v, { invoiceId: id, lines: [orderLine(2)] });
    const second = await data<{ id: string }>('invoices.create', v, { clientEventId: randomUUID(), customerId: L.p.customer, salesOrderId: order, lines: [orderLine(1)] });
    expect(await op('invoices.update', v, { invoiceId: second.id, lines: [orderLine(2)] })).toEqual({ status: 400, body: { code: 'over_invoiced' } });
    await data('invoices.cancel_draft', v, { invoiceId: second.id });
    await data('invoices.cancel_draft', v, { invoiceId: id });
  });

  it('posted -> 409 already_decided; checker -> 403; another company -> 404; empty lines -> 400 invalid_input', async () => {
    const inv = await postedInvoice(L);
    expect(await op('invoices.update', tok(L, 'ventes'), { invoiceId: inv, dueDate: '2027-01-01' })).toEqual({ status: 409, body: { code: 'already_decided' } });
    const { id } = await data<{ id: string }>('invoices.create', tok(L, 'ventes'), { clientEventId: randomUUID(), customerId: L.p.customer, lines: [LINE] });
    expect((await op('invoices.update', tok(L, 'checker'), { invoiceId: id, dueDate: '2027-01-01' })).status).toBe(403);
    expect(await op('invoices.update', tok(B, 'ventes'), { invoiceId: id, dueDate: '2027-01-01' })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect(await op('invoices.update', tok(L, 'ventes'), { invoiceId: id, lines: [] })).toEqual({ status: 400, body: { code: 'invalid_input' } });
  });
});

describe('invoices.aggregate', () => {
  let C: InvoicingCo;
  beforeAll(async () => {
    C = await seedInvoicing(t, 'Atelier Agg', { live: true });
    await t.asUser(C.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
    const inv = await postedInvoice(C, [LINE]); // 100000 HT / 120000 TTC
    await postedInvoice(C, [{ ...LINE, qty: 1 }]); // 50000 / 60000
    const lineId = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
    const cn = (await t.asUser(C.as('ventes'), (q) =>
      q<{ id: string }>('SELECT app.create_credit_note($1, $2::jsonb)::text AS id', [inv, JSON.stringify([{ invoice_line_id: lineId, qty: 1 }])]),
    ))[0]!.id;
    await t.asUser(C.as('ventes'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn])); // -50000 / -60000
    const draft = await data<{ id: string }>('invoices.create', tok(C, 'ventes'), { clientEventId: randomUUID(), customerId: C.p.customer, lines: [LINE] });
    const cancelled = await data<{ id: string }>('invoices.create', tok(C, 'ventes'), { clientEventId: randomUUID(), customerId: C.p.customer, lines: [LINE] });
    await data('invoices.cancel_draft', tok(C, 'ventes'), { invoiceId: cancelled.id });
    void draft;
  });

  type Agg = { cells: { rowKey: string | null; colKey: string | null; count: number; htCentimes: number; ttcCentimes: number }[]; truncated: boolean; totals: { count: number; htCentimes: number; vatCentimes: number; ttcCentimes: number } };

  it('by status: credit note negative, cancelled left out by default; totals = the cells', async () => {
    const a = await data<Agg>('invoices.aggregate', tok(C, 'ventes'), { rows: 'status' });
    const by = Object.fromEntries(a.cells.map((c) => [c.rowKey, [c.count, c.htCentimes, c.ttcCentimes]]));
    expect(by).toEqual({ posted: [3, 100000, 120000], draft: [1, 100000, 120000] });
    expect(a.totals).toEqual({ count: 4, htCentimes: 200000, vatCentimes: 40000, ttcCentimes: 240000 });
    expect(a.truncated).toBe(false);
  });

  it('filters: credit_notes only; cancelled asked explicitly; posted by month x status', async () => {
    expect((await data<Agg>('invoices.aggregate', tok(C, 'ventes'), { rows: 'status', filters: ['credit_notes'] })).totals).toEqual({
      count: 1,
      htCentimes: -50000,
      vatCentimes: -10000,
      ttcCentimes: -60000,
    });
    expect((await data<Agg>('invoices.aggregate', tok(C, 'ventes'), { rows: 'status', filters: ['cancelled'] })).totals.count).toBe(1);
    const m = await data<Agg>('invoices.aggregate', tok(C, 'ventes'), { rows: 'month', cols: 'status', filters: ['posted'] });
    expect(m.cells.every((c) => c.colKey === 'posted' && /^\d{4}-\d{2}$/.test(c.rowKey ?? ''))).toBe(true);
    expect(m.totals.htCentimes).toBe(100000);
  });

  it('sales.view only: achats -> 403; another company sees its own (nothing here)', async () => {
    expect((await op('invoices.aggregate', tok(C, 'achats'), { rows: 'status' })).status).toBe(403);
    expect((await data<Agg>('invoices.aggregate', tok(B, 'ventes'), { rows: 'status', search: { field: 'customer', text: 'zzz-nobody' } })).totals.count).toBe(0);
  });
});

describe('suppliers.get / create / update', () => {
  type Sup = { id: string; name: string; photoPath: string; city: string | null; phone: string | null; checkStatus: string; purchaseOrderCount: number | null; billCount: number | null; activityState: string };

  it('create without photo -> placeholder, a waiting check; get with counters for achats, null for ventes; update', async () => {
    const { id } = await data<{ id: string }>('suppliers.create', tok(L, 'ventes'), { name: 'Bois du Nord', legal: { city: 'Tanger' } });
    const g = await data<Sup>('suppliers.get', tok(L, 'achats'), { supplierId: id });
    expect(g).toMatchObject({ id, name: 'Bois du Nord', photoPath: 'placeholder:web', city: 'Tanger', checkStatus: 'waiting', purchaseOrderCount: 0, billCount: 0, activityState: 'none' });
    expect(await data<Sup>('suppliers.get', tok(L, 'ventes'), { supplierId: id })).toMatchObject({ purchaseOrderCount: null, billCount: null });
    expect(await data('suppliers.update', tok(L, 'ventes'), { supplierId: id, fields: { phone: '0539000000' } })).toEqual({ ok: true });
    expect((await data<Sup>('suppliers.get', tok(L, 'achats'), { supplierId: id })).phone).toBe('0539000000');
  });

  it('records and clears supplier certificate dates with the usual partner rights', async () => {
    const { today } = (await t.asAdmin((q) => q<{ today: string }>(
      "SELECT to_char((now() AT TIME ZONE 'Africa/Casablanca')::date, 'YYYY-MM-DD') AS today",
    )))[0]!;
    const { id } = await data<{ id: string }>('suppliers.create', tok(L, 'ventes'), {
      name: 'Atelier test attestation', legal: { taxCertificateDate: '2024-08-31' },
    });
    const get = () => data('suppliers.get', tok(L, 'achats'), { supplierId: id });
    const update = (fields: object, co = L, role: Role = 'ventes') => op('suppliers.update', tok(co, role), { supplierId: id, fields });
    expect(await get()).toMatchObject({ taxCertificateDate: '2024-08-31', taxCertificateExpiresOn: '2025-02-28', taxCertificateStatus: 'expired' });
    expect((await update({ taxCertificateDate: '2025-02-30' })).status).toBe(400);
    expect((await update({ taxCertificateDate: '9999-12-31' })).status).toBe(400);
    expect((await update({ taxCertificateDate: today }, L, 'achats')).status).toBe(403);
    expect((await update({ taxCertificateDate: today }, B)).status).toBe(404);
    expect(await data('suppliers.get', tok(B, 'achats'), { supplierId: id })).toBeNull();
    expect(await update({ taxCertificateDate: today })).toMatchObject({ status: 400, body: { code: 'arf_change_reason_required' } });
    expect((await update({ taxCertificateDate: today, taxCertificateChange: 'renewal' })).status).toBe(200);
    expect((await update({ phone: '0539000002' })).status).toBe(200);
    expect(await get()).toMatchObject({ phone: '0539000002', taxCertificateDate: today, taxCertificateStatus: 'valid' });
    expect((await update({ taxCertificateDate: null, taxCertificateChange: 'correction' })).status).toBe(200);
    expect(await get()).toMatchObject({ taxCertificateDate: null, taxCertificateWasRecorded: true, taxCertificateExpiresOn: null, taxCertificateStatus: 'missing' });
  });

  it('shows the certificate a payment of today would use, not only the current date (1613)', async () => {
    const [d] = await t.asAdmin((q) => q<{ older: string; renewed: string; expires: string }>(
      `SELECT to_char(x.day - 40, 'YYYY-MM-DD') AS older, to_char(x.day - 1, 'YYYY-MM-DD') AS renewed,
              to_char(c.expires_on, 'YYYY-MM-DD') AS expires
         FROM (SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date AS day) x
         CROSS JOIN LATERAL app.supplier_tax_certificate(x.day - 40, x.day) c`,
    ));
    const { id } = await data<{ id: string }>('suppliers.create', tok(L, 'ventes'), {
      name: 'Atelier renouvellement test', legal: { taxCertificateDate: d!.older },
    });
    const update = (fields: object) => op('suppliers.update', tok(L, 'ventes'), { supplierId: id, fields });
    expect((await update({ taxCertificateDate: d!.renewed, taxCertificateChange: 'renewal' })).status).toBe(200);
    // The renewal was entered by mistake and is taken back: the older certificate still counts.
    expect((await update({ taxCertificateDate: null, taxCertificateChange: 'correction' })).status).toBe(200);
    expect(await data('suppliers.get', tok(L, 'achats'), { supplierId: id })).toMatchObject({
      taxCertificateDate: null, taxCertificateExpiresOn: d!.expires, taxCertificateStatus: 'valid',
    });
  });

  it('roles and walls: achats cannot create (partners.edit) -> 403; unknown / other company -> null; duplicate ICE -> 409', async () => {
    expect((await op('suppliers.create', tok(L, 'achats'), { name: 'X' })).status).toBe(403);
    expect(await data('suppliers.get', tok(B, 'achats'), { supplierId: L.p.supplier })).toBeNull();
    expect(await data('suppliers.get', tok(L, 'achats'), { supplierId: randomUUID() })).toBeNull();
    await data('suppliers.create', tok(L, 'ventes'), { name: 'ICE 1', legal: { ice: '000000000000077' } });
    expect(await op('suppliers.create', tok(L, 'ventes'), { name: 'ICE 2', legal: { ice: '000000000000077' } })).toEqual({ status: 409, body: { code: 'duplicate_partner' } });
    expect((await op('suppliers.update', tok(B, 'ventes'), { supplierId: L.p.supplier, fields: { phone: '0612345678' } })).status).toBe(404);
  });
});

describe('Checker: checks.get, and the self-approval guard', () => {
  const propose = async (role: Role, ref: string) =>
    (
      await data<{ id: string }>('bills.propose', tok(L, role), {
        clientEventId: randomUUID(),
        header: { supplierId: L.p.supplier, supplierRef: ref, invoiceDate: '2026-01-10', dueDate: '2026-02-10', totalCentimes: 120000, vatCentimes: 20000 },
        lines: [{ description: 'Sous-traitance', qty: 2, lineTotalCentimes: 120000, vatCentimes: 20000, vatRateBp: 2000 }],
      })
    ).id;
  const ask = async (bill: string, role: Role) => (await data<{ checkId: string }>('bills.request_check', tok(L, role), { billId: bill })).checkId;

  it('confirms a hand-entered bill created with its registered PDF without requesting a Checker review', async () => {
    const fileId = randomUUID();
    const buyer = tok(L, 'achats');
    await t.asUser(L.as('achats'), (q) => q("SELECT app.register_file($1, 'document', 'application/pdf', 1000, $2)", [fileId, 'a'.repeat(64)]));
    const { id } = await data<{ id: string }>('bills.propose', buyer, {
      clientEventId: randomUUID(), fileId, kind: 'invoice',
      header: { supplierId: L.p.supplier, supplierRef: 'MANUAL-PDF', invoiceDate: '2026-01-10', totalCentimes: 12000, vatCentimes: 2000 },
      lines: [{ description: 'Pose', qty: 1, lineTotalCentimes: 12000, vatCentimes: 2000, vatRateBp: 2000 }],
    });
    await data('bills.confirm', buyer, { clientEventId: randomUUID(), billId: id });
    expect(await data('bills.get', buyer, { billId: id })).toMatchObject({
      status: 'confirmed', photoPath: `file:${fileId}`, madeWithoutFile: false, fromPurchaseOrder: false, fileCheck: null,
    });
  });

  it('the Checker reads the bill only through checks.get: bills.get / bills.list / purchase_orders.list -> 403', async () => {
    const bill = await propose('achats', 'CK-1');
    const chk = await ask(bill, 'achats');
    const g = await data<{ subjectType: string; bill: { supplierRef: string; contentChanged: boolean; lines: { unitPriceCentimes: number }[] } }>('checks.get', tok(L, 'checker'), { checkId: chk });
    expect(g).toMatchObject({ subjectType: 'supplier_invoice', bill: { supplierRef: 'CK-1', contentChanged: false, lines: [{ unitPriceCentimes: 60000 }] } });
    for (const [name, body] of [
      ['bills.get', { billId: bill }],
      ['bills.list', {}],
      ['purchase_orders.list', {}],
      ['receipts.list', {}],
    ] as const) {
      expect([name, (await op(name, tok(L, 'checker'), body)).status]).toEqual([name, 403]);
    }
    expect((await op('checks.get', tok(L, 'achats'), { checkId: chk })).status).toBe(403);
    expect(await data('checks.get', tok(B, 'checker'), { checkId: chk })).toBeNull();
    await data('bills.update', tok(L, 'achats'), { billId: bill, header: { supplierRef: 'CK-1b' } });
    expect(await data('checks.get', tok(L, 'checker'), { checkId: chk })).toMatchObject({ bill: { supplierRef: 'CK-1b', contentChanged: true } });
  });

  it('a non-owner approving a bill he entered and sent -> 403 forbidden_role; the owner -> 200 and selfApproved on bills.get / checks.get', async () => {
    const own = await propose('admin', 'SA-A');
    const chk = await ask(own, 'admin');
    expect(await op('checks.decide', tok(L, 'admin'), { checkId: chk, approve: true })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await data('checks.decide', tok(L, 'checker'), { checkId: chk, approve: true })).toEqual({ ok: true });
    const byOwner = await propose('owner', 'SA-O');
    const chk2 = await ask(byOwner, 'owner');
    expect(await data('checks.decide', tok(L, 'owner'), { checkId: chk2, approve: true })).toEqual({ ok: true });
    expect(await data('bills.get', tok(L, 'owner'), { billId: byOwner })).toMatchObject({ fileCheck: { status: 'approved', selfApproved: true, matchesCurrent: true } });
    expect(await data('checks.get', tok(L, 'owner'), { checkId: chk2 })).toMatchObject({ selfApproved: true });
    expect(await data('bills.get', tok(L, 'owner'), { billId: own })).toMatchObject({ fileCheck: { selfApproved: false } });
  });

  it('0231 (T15-002): non-owner cannot self-approve customer, supplier, invoice, or company_legal checks (403 forbidden_role)', async () => {
    const waitingFor = async (subjectType: string, subjectId: string) => {
      const list = await data<{ id: string; subjectType: string; subjectId: string }[]>('checks.waiting', tok(L, 'checker'), {});
      const row = list.find((r) => r.subjectType === subjectType && r.subjectId === subjectId);
      if (!row) throw new Error(`no waiting check for ${subjectType} ${subjectId}`);
      return row.id;
    };

    // customer
    const cust = await data<{ id: string }>('customers.create', tok(L, 'admin'), { name: 'Client FourEyes' });
    const custChk = await waitingFor('customer', cust.id);
    expect(await op('checks.decide', tok(L, 'admin'), { checkId: custChk, approve: true })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await data('checks.decide', tok(L, 'checker'), { checkId: custChk, approve: true })).toEqual({ ok: true });

    // supplier
    const sup = await data<{ id: string }>('suppliers.create', tok(L, 'admin'), { name: 'Fournisseur FourEyes' });
    const supChk = await waitingFor('supplier', sup.id);
    expect(await op('checks.decide', tok(L, 'admin'), { checkId: supChk, approve: true })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await data('checks.decide', tok(L, 'checker'), { checkId: supChk, approve: true })).toEqual({ ok: true });

    // invoice
    const inv = await data<{ id: string }>('invoices.create', tok(L, 'admin'), {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      lines: [LINE],
    });
    const { checkId: invChk } = await data<{ checkId: string }>('invoices.request_check', tok(L, 'admin'), { invoiceId: inv.id });
    expect(await op('checks.decide', tok(L, 'admin'), { checkId: invChk, approve: true })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await data('checks.decide', tok(L, 'checker'), { checkId: invChk, approve: true })).toEqual({ ok: true });

    // company_legal
    await data('company.set_legal_details', tok(L, 'admin'), { city: 'Meknès' });
    const legalChk = await waitingFor('company_legal', L.co.companyId);
    // BUG-008: Checker reads companyLegal fields directly from checks.get
    expect(await data('checks.get', tok(L, 'checker'), { checkId: legalChk })).toMatchObject({
      subjectType: 'company_legal',
      companyLegal: { contentChanged: false, asked: { city: 'Meknès' }, current: { city: 'Meknès' } },
    });
    // BUG-018: me.company surfaces invoicingStatus with waitingCheckId (only for text.check callers)
    expect(await data('me.company', tok(L, 'owner'), {})).toMatchObject({
      invoicingStatus: { legalCheckStatus: 'waiting', waitingCheckId: legalChk },
    });
    expect(await data('me.company', tok(L, 'achats'), {})).toMatchObject({
      invoicingStatus: { legalCheckStatus: 'waiting', waitingCheckId: null },
    });
    expect(await op('checks.decide', tok(L, 'admin'), { checkId: legalChk, approve: true })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await data('checks.decide', tok(L, 'checker'), { checkId: legalChk, approve: true })).toEqual({ ok: true });
    expect(await data('me.company', tok(L, 'owner'), {})).toMatchObject({
      invoicingStatus: { legalCheckStatus: 'approved', waitingCheckId: null },
    });

    // owner may still self-approve (solo-owner rule)
    await data('company.set_legal_details', tok(L, 'owner'), { city: 'Casablanca' });
    const ownerLegalChk = await waitingFor('company_legal', L.co.companyId);
    expect(await data('checks.decide', tok(L, 'owner'), { checkId: ownerLegalChk, approve: true })).toEqual({ ok: true });
  });

  it('T15-003: checks.decide refuses approving a supplier_invoice check with 409 stale after bills.update', async () => {
    const bill = await propose('admin', 'STALE-API-1');
    const chk = await ask(bill, 'admin');
    await data('bills.update', tok(L, 'admin'), {
      billId: bill,
      header: { totalCentimes: 180000, vatCentimes: 30000 },
      lines: [{ description: 'Sous-traitance modifiée', qty: 3, lineTotalCentimes: 180000, vatCentimes: 30000, vatRateBp: 2000 }],
    });
    expect(await data('checks.get', tok(L, 'checker'), { checkId: chk })).toMatchObject({
      status: 'waiting',
      subjectRev: 1,
      bill: { totalCentimes: 180000, contentChanged: true },
    });
    expect(await op('checks.decide', tok(L, 'checker'), { checkId: chk, approve: true, note: null, expectedRev: 1 })).toEqual({
      status: 409,
      body: { code: 'stale' },
    });
    expect(await op('checks.decide', tok(L, 'checker'), { checkId: chk, approve: true })).toEqual({
      status: 409,
      body: { code: 'stale' },
    });
    expect(await op('checks.decide', tok(L, 'checker'), { checkId: chk, approve: false, note: 'Modifié', expectedRev: 1 })).toEqual({
      status: 409,
      body: { code: 'stale' },
    });
    expect(await data('checks.get', tok(L, 'checker'), { checkId: chk })).toMatchObject({ status: 'waiting' });
    // Rejecting without expectedRev (as the UI does when contentChanged is true) succeeds
    expect(await data('checks.decide', tok(L, 'checker'), { checkId: chk, approve: false, note: 'Modifié' })).toEqual({ ok: true });
    // Requesting a fresh check on the updated bill allows approval
    const chk2 = await ask(bill, 'admin');
    expect(await data('checks.decide', tok(L, 'checker'), { checkId: chk2, approve: true, expectedRev: 2 })).toEqual({ ok: true });
  });
});

describe('accounting.dashboard and the open sums of the lists', () => {
  let D: InvoicingCo;
  type CS = { count: number; centimes: number };
  type Dash = { sales: { draft: CS; unpaid: CS; overdue: CS } | null; bills: { toValidate: CS; unpaid: CS | null; overdue: CS | null } | null; cash: { cashCentimes: number; bankCentimes: number | null; bankAsOf: string | null } | null };

  beforeAll(async () => {
    D = await seedInvoicing(t, 'Atelier Dash', { live: true });
    await t.asUser(D.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
    await postedInvoice(D, [LINE], '2026-01-01', '2026-01-31'); // 120000, overdue
    const paid = await postedInvoice(D, [{ ...LINE, qty: 1 }]); // 60000, paid 20000 -> 40000 open
    await data('payments.record', tok(D, 'finance'), {
      clientEventId: randomUUID(),
      customerId: D.p.customer,
      method: 'transfer',
      amountCentimes: 20000,
      paidOn: '2026-01-15',
      allocations: [{ documentId: paid, amountCentimes: 20000 }],
    });
    await data('invoices.create', tok(D, 'ventes'), { clientEventId: randomUUID(), customerId: D.p.customer, lines: [LINE] }); // draft 120000
    await data('bills.propose', tok(D, 'achats'), {
      clientEventId: randomUUID(),
      header: { supplierId: D.p.supplier, supplierRef: 'D-1', totalCentimes: 36000, vatCentimes: 6000 },
    });
  });

  it('owner: every section; the figures equal invoices.list totals', async () => {
    const d = await data<Dash>('accounting.dashboard', tok(D, 'owner'));
    const today = await dbToday(t);
    const late = today > '2026-01-31';
    expect(d.sales).toEqual({
      draft: { count: 1, centimes: 120000 },
      unpaid: { count: 2, centimes: 160000 },
      overdue: late ? { count: 1, centimes: 120000 } : { count: 0, centimes: 0 },
    });
    expect(d.bills).toEqual({ toValidate: { count: 1, centimes: 36000 }, unpaid: { count: 0, centimes: 0 }, overdue: { count: 0, centimes: 0 } });
    expect(d.cash).toEqual({ cashCentimes: 0, bankCentimes: null, bankAsOf: null, bankAccounts: [] });
    const list = await data<{ totals: { openCentimes: number | null } }>('invoices.list', tok(D, 'owner'), { filters: ['unpaid'] });
    expect(list.totals.openCentimes).toBe(160000);
  });

  it('keeps charts opt-in and totals the same outstanding centimes for each authorized side', async () => {
    type Due = Record<string, string>;
    type Point = { asOf: string; cashCentimes: string | null; bankCentimes: string | null; bankAsOf: string | null };
    type Figures = { charts: { sales: Due | null; bills: Due | null; positions: Point[] | null } };
    const read = (role: Role) => data<Figures>('accounting.dashboard', tok(D, role), { includeCharts: true });
    const total = (series: Due) => Object.values(series).reduce((sum, value) => sum + BigInt(value), 0n);
    expect(await data('accounting.dashboard', tok(D, 'owner'))).not.toHaveProperty('charts');
    const { charts } = await read('owner');
    expect(total(charts.sales!)).toBe(160000n); // one partial settlement, no draft
    expect(total(charts.bills!)).toBe(0n); // the only bill is proposed
    expect(charts.positions).toHaveLength(6);
    expect(charts.positions?.at(-1)).toEqual({
      asOf: await dbToday(t), cashCentimes: null, bankCentimes: null, bankAsOf: null,
    });
    expect((await read('finance')).charts.positions).toEqual(charts.positions);
    expect((await read('ventes')).charts).toMatchObject({ sales: charts.sales, bills: null, positions: null });
    expect((await read('achats')).charts).toMatchObject({ sales: null, bills: charts.bills, positions: null });
    expect((await read('checker')).charts).toMatchObject({ sales: null, bills: null, positions: null });
    expect((await op('accounting.dashboard', 'shop', { includeCharts: true })).status).toBe(403);
  });

  it('uses each Monday boundary, the prior Sunday and the actual posted date after applying customer terms', async () => {
    const company = await seedInvoicing(t, 'TEST Dashboard dates', { live: true });
    await t.asUser(company.as('owner'), q => q('SELECT app.set_company_prices_include_vat(false)'));
    const today = new Date(`${await dbToday(t)}T00:00:00Z`);
    const monday = today.getTime() - ((today.getUTCDay() + 6) % 7) * 86400000;
    const day = (offset: number) => new Date(monday + offset * 86400000).toISOString().slice(0, 10);
    const dates = [-8, -7, -1, 0, 6, 7, 13, 14, 20, 21];
    for (const [i, offset] of dates.entries()) {
      await postedInvoice(company, [{ ...LINE, qty: i + 1 }], day(-9), day(offset));
    }
    const read = () => data('accounting.dashboard', tok(company, 'owner'), { includeCharts: true });
    expect(await read()).toMatchObject({
      sales: { unpaid: { count: 10, centimes: 3300000 } },
      charts: { sales: {
        earlier: '60000', lastWeek: '300000', thisWeek: '540000', nextWeek: '780000',
        week2: '1020000', later: '600000', undated: '0',
      } },
    });
    // seedInvoicing gives the customer 30 days. An omitted due date resolves to Monday + 21 on posting.
    const finalId = await postedInvoice(company, [{ ...LINE, qty: 11 }], day(-9), null);
    await t.asAdmin(async q => {
      expect(await q('SELECT due_date::text AS due FROM invoices WHERE company_id=$1 AND id=$2',
        [company.co.companyId, finalId])).toEqual([{ due: day(21) }]);
    });
    const buyer = tok(company, 'achats');
    for (const [index, dueDate] of [null, day(7)].entries()) {
      const fileId = randomUUID();
      await t.asUser(company.as('achats'), q => q("SELECT app.register_file($1, 'document', 'application/pdf', 1000, $2)",
        [fileId, String(index + 1).repeat(64)]));
      const { id } = await data<{ id: string }>('bills.propose', buyer, {
        clientEventId: randomUUID(), fileId, kind: 'invoice',
        header: { supplierId: company.p.supplier, supplierRef: 'DUE-' + index, invoiceDate: day(-9), dueDate,
          totalCentimes: 12000, vatCentimes: 2000 },
        lines: [{ description: 'TEST', qty: 1, lineTotalCentimes: 12000, vatCentimes: 2000, vatRateBp: 2000 }],
      });
      await data('bills.confirm', buyer, { clientEventId: randomUUID(), billId: id });
    }
    const dashboard = await data('accounting.dashboard', tok(company, 'owner'), { includeCharts: true });
    expect(dashboard).toMatchObject({
      sales: { unpaid: { count: 11, centimes: 3960000 } },
      charts: { sales: {
        earlier: '60000', lastWeek: '300000', thisWeek: '540000', nextWeek: '780000',
        week2: '1020000', later: '1260000', undated: '0',
      }, bills: {
        earlier: '12000', lastWeek: '0', thisWeek: '0', nextWeek: '12000', week2: '0', later: '0', undated: '0',
      } },
    });
  });

  it('sections follow the permissions: ventes (sales only), achats (bills only), checker (none), finance (all); shop -> 403', async () => {
    const shape = async (role: Role) => {
      const d = await data<Dash>('accounting.dashboard', tok(D, role));
      return [d.sales !== null, d.bills !== null, d.bills?.unpaid !== null && d.bills !== null, d.cash !== null];
    };
    expect(await shape('ventes')).toEqual([true, false, false, false]);
    expect(await shape('achats')).toEqual([false, true, true, false]);
    expect(await shape('checker')).toEqual([false, false, false, false]);
    expect(await shape('finance')).toEqual([true, true, true, true]);
    expect((await op('accounting.dashboard', 'shop')).status).toBe(403);
  });

  it('invoices.list / bills.list: openCentimes in totals and groups; null (not 0) without the payment view codes', async () => {
    type Page = { totals: { openCentimes?: number | null }; groups: { key: string | null; openCentimes?: number | null }[] };
    const byStatus = await data<Page>('invoices.list', tok(D, 'finance'), { groupBy: 'status' });
    expect(byStatus.totals.openCentimes).toBe(160000);
    expect(Object.fromEntries(byStatus.groups.map((g) => [g.key, g.openCentimes]))).toEqual({ draft: 0, posted: 160000 });
    const checker = await data<Page>('invoices.list', tok(D, 'checker'), { groupBy: 'status' });
    expect(checker.totals.openCentimes).toBeNull();
    expect(checker.groups.every((g) => g.openCentimes === null)).toBe(true);
    const bills = await data<Page>('bills.list', tok(D, 'achats'), { groupBy: 'status' });
    expect(bills.totals.openCentimes).toBe(0);
    expect(bills.groups.map((g) => g.openCentimes)).toEqual([0]);
  });
});

describe('units.save and invoices.create in parallel', () => {
  it('units.save: a code already used -> 409 duplicate_unit', async () => {
    const k = tok(L, 'owner');
    await data('units.save', k, { code: 'palette' });
    expect(await op('units.save', k, { code: 'palette' })).toEqual({ status: 409, body: { code: 'duplicate_unit' } });
  });

  it('invoices.create x 8 at once with one clientEventId -> one id, one draft', async () => {
    const before = (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM invoices WHERE company_id = $1', [B.co.companyId])))[0]!.n;
    const body = { clientEventId: randomUUID(), customerId: B.p.customer, lines: [LINE] };
    const all = await Promise.all(Array.from({ length: 8 }, () => op('invoices.create', tok(B, 'ventes'), body)));
    expect(all.map((r) => r.status)).toEqual(Array(8).fill(200));
    expect(new Set(all.map((r) => (r.body.data as { id: string }).id)).size).toBe(1);
    const after = (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM invoices WHERE company_id = $1', [B.co.companyId])))[0]!.n;
    expect(after).toBe(before + 1);
  });
});
