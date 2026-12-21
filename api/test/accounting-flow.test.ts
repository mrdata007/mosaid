// Comptabilité reads through the API: every number equals what the database functions / tables give
// to the same person; per-direction payment rules; another company's ids; roles without the codes.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { dbYearMonth } from '../../db/test/fixtures/db-day.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let inv = '';
let pay = '';
let display = '';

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

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier L', { live: true });
  B = await seedInvoicing(t, 'Atelier B', { live: true });
  await t.asUser(L.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  const ventes = tok(L, 'ventes');
  inv = (await data<{ id: string }>('invoices.create', ventes, { clientEventId: randomUUID(),
    customerId: L.p.customer,
    lines: [{ description: 'Pose', qty: 1, unitPriceCentimes: 100000, vatRateBp: 2000 }],
  })).id;
  const { checkId } = await data<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: inv });
  await data('checks.decide', tok(L, 'checker'), { checkId, approve: true });
  await data('invoices.post', ventes, { invoiceId: inv });
  display = (await data<{ displayNumber: string }>('invoices.get', ventes, { invoiceId: inv })).displayNumber;
  pay = (
    await t.asUser(L.as('owner'), (q) =>
      q<{ v: string }>(`SELECT app.record_customer_payment($1, 'transfer', 50000, current_date, '{}'::jsonb, NULL, $2::jsonb)::text AS v`, [
        L.p.customer,
        JSON.stringify([{ document_id: inv, amount_centimes: 50000 }]),
      ]),
    )
  )[0]!.v;
  await t.asUser(L.as('owner'), (q) => q(`SELECT app.create_cash_register('Caisse atelier')`));
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('Comptabilité reads', () => {
  it('a 7,788 DH transfer settles its invoice, leaving the cash drawer and manual bank balance separate', async () => {
    const c = await seedInvoicing(t, 'Virement fictif');
    const owner = tok(c, 'owner');
    await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
    const { id } = await data<{ id: string }>('invoices.create', owner, {
      clientEventId: randomUUID(), customerId: c.p.customer,
      lines: [{ description: 'Prestation test', qty: 1, unitPriceCentimes: 649000, vatRateBp: 2000 }],
    });
    const { checkId } = await data<{ checkId: string }>('invoices.request_check', owner, { invoiceId: id });
    await data('checks.decide', tok(c, 'checker'), { checkId, approve: true });
    await data('invoices.post', owner, { invoiceId: id });
    const dashboard = () => data('accounting.dashboard', owner);
    expect(await dashboard()).toMatchObject({ sales: { unpaid: { centimes: 778800 } } });
    await t.asUser(c.as('owner'), (q) => q(
      "SELECT app.record_customer_payment($1, 'transfer', 778800, app.today(), '{}', NULL, $2::jsonb)",
      [c.p.customer, JSON.stringify([{ document_id: id, amount_centimes: 778800 }])]));
    expect(await dashboard()).toMatchObject({ sales: { unpaid: { centimes: 0 } }, cash: { cashCentimes: 0, bankCentimes: null } });
    const key = randomUUID();
    await t.asAdmin((q) => q('INSERT INTO public.company_file_keys(id, company_id, wrapped_key) VALUES ($1,$2,$3)',
      [key, c.co.companyId, 'test:' + Buffer.alloc(60, 65).toString('base64')]));
    await t.asUser(c.as('owner'), (q) => q("SELECT app.bank_account_add_once($1,$2,'Compte test','Banque test',$3,$4,'6789',$5)",
      [randomUUID(), randomUUID(), key, Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56, 70)]), 'f'.repeat(64)]));
    expect(await dashboard()).toMatchObject({ cash: { cashCentimes: 0, bankCentimes: null } });
    await t.asUser(c.as('owner'), (q) => q('SELECT app.set_bank_balance(app.today(), 123400)'));
    expect(await dashboard()).toMatchObject({ cash: { cashCentimes: 0, bankCentimes: 123400 } });
  });

  it('a posted but unallocated transfer is a customer credit while the invoice is still a draft', async () => {
    const c = await seedInvoicing(t, 'Virement non lettré');
    const owner = tok(c, 'owner');
    await data('invoices.create', owner, {
      clientEventId: randomUUID(), customerId: c.p.customer,
      lines: [{ description: 'Prestation', qty: 1, unitPriceCentimes: 649000, vatRateBp: 2000 }],
    });
    await t.asUser(c.as('owner'), (q) => q(
      "SELECT app.record_customer_payment($1, 'transfer', 778800, app.today(), '{}', NULL, '[]'::jsonb)",
      [c.p.customer]));
    expect(await data('accounting.dashboard', owner)).toMatchObject({
      sales: { unpaid: { centimes: 0 } }, cash: { cashCentimes: 0, bankCentimes: null },
    });
    expect(await data('receivables.aging', owner, {})).toEqual(expect.arrayContaining([
      expect.objectContaining({ partnerId: c.p.customer, unallocatedCentimes: 778800 }),
    ]));
  });

  it('finds a copied inbound or outbound payment number with the year, a legacy hyphen or the original integer', async () => {
    const c = await seedInvoicing(t, 'TEST payment references', { live: true });
    const owner = tok(c, 'owner');
    for (const incoming of [true, false]) {
      // 1593: the supplier body is no longer callable by app_user; the outgoing payment goes through its _once wrapper.
      const insert = incoming ? 'app.record_customer_payment(' : 'app.record_supplier_payment_once(gen_random_uuid(), ';
      const partner = incoming ? c.p.customer : c.p.supplier;
      const list = incoming ? 'payments.list' : 'supplier_payments.list';
      const ids: string[] = [];
      for (const year of [2025, 2026]) {
        const rows = await t.asUser(c.as('owner'), (q) => q<{ id: string }>(
          `SELECT ${insert}$1, 'transfer', 50000, $2::date, '{}'::jsonb, NULL, '[]'::jsonb)::text AS id`, [partner, `${year}-01-05`],
        ));
        ids.push(rows[0]!.id);
      }
      const find = async (text: string) => (await data<{ rows: { id: string }[] }>(list, owner, { search: { field: 'number', text } })).rows.map((r) => r.id);
      expect(await find('2026/0001')).toEqual([ids[1]]);
      expect(await find('2025-0001')).toEqual([ids[0]]);
      expect(await find('1')).toHaveLength(2);
      expect(await find('2024/0001')).toEqual([]);
      expect(await find('2026/000')).toEqual([]);
    }
  });

  it('payments.list / payments.get: amount, allocation to the posted invoice, totals, groupKey; supplier_payments.get of it -> null', async () => {
    const owner = tok(L, 'owner');
    const list = await data<{ rows: { id: string; amountCentimes: number; allocatedCentimes: number }[]; totals: { count: number; ttcCentimes: number } }>(
      'payments.list',
      owner,
      {},
    );
    expect(list.rows).toEqual([expect.objectContaining({ id: pay, amountCentimes: 50000, allocatedCentimes: 50000 })]);
    expect(list.totals).toEqual({ count: 1, htCentimes: null, ttcCentimes: 50000 });
    expect((await data<{ total: number }>('payments.list', owner, { groupBy: 'method', groupKey: { value: 'cash' } })).total).toBe(0);
    expect((await data<{ total: number }>('payments.list', owner, { groupBy: 'method', groupKey: { value: 'transfer' } })).total).toBe(1);
    const p = await data<{ direction: string; allocations: { documentId: string; displayNumber: string; amountCentimes: number }[] }>('payments.get', owner, {
      paymentId: pay,
    });
    expect(p.direction).toBe('in');
    expect(p.allocations).toEqual([{ documentId: inv, displayNumber: display, amountCentimes: 50000, released: false }]);
    expect(await data('supplier_payments.get', owner, { paymentId: pay })).toBeNull();
    expect((await data<{ total: number }>('supplier_payments.list', owner, {})).total).toBe(0);
  });

  it('receivables.aging = app.receivables_aging for the same person; payables.aging empty', async () => {
    const sql = await t.asUser(L.as('finance'), (q) => q<{ customer_id: string; total_open_centimes: string }>('SELECT * FROM app.receivables_aging(app.today())'));
    const api = await data<{ partnerId: string; partnerName: string; totalOpenCentimes: number }[]>('receivables.aging', tok(L, 'finance'), {});
    expect(api.map((r) => [r.partnerId, r.totalOpenCentimes])).toEqual(sql.map((r) => [r.customer_id, Number(r.total_open_centimes)]));
    expect(api.find((r) => r.partnerId === L.p.customer)).toMatchObject({ partnerName: 'Client 1', totalOpenCentimes: 120000 - 50000 });
    expect(await data('payables.aging', tok(L, 'finance'), {})).toEqual([]);
  });

  it('vat.summary = app.vat_summary / vat_settled_summary of this month', async () => {
    const { y, m } = await dbYearMonth(t);
    const sql = await t.asUser(L.as('finance'), (q) => q<{ vat_centimes: string }>('SELECT * FROM app.vat_summary($1, $2)', [y, m]));
    const api = await data<{ lines: { vatCentimes: number }[]; settled: unknown[] }>('vat.summary', tok(L, 'finance'), { year: y, month: m });
    expect(api.lines.map((l) => l.vatCentimes).sort()).toEqual(sql.map((r) => Number(r.vat_centimes)).sort());
    expect(api.lines.reduce((n, l) => n + l.vatCentimes, 0)).toBeGreaterThan(0);
  });

  it('bills.list = the supplier_invoices of the company; bills.get unknown -> null; cash.registers with balance', async () => {
    const sql = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM supplier_invoices WHERE company_id = $1', [L.co.companyId]));
    const bills = await data<{ total: number; totals: { count: number } }>('bills.list', tok(L, 'achats'), {});
    expect(bills.total).toBe(sql[0]!.n);
    expect(await data('bills.list', tok(L, 'achats'), { supplierId: inv, limit: 1 })).toMatchObject({ total: 0, rows: [] });
    expect(bills.totals.count).toBe(sql[0]!.n);
    expect(await data('bills.get', tok(L, 'achats'), { billId: inv })).toBeNull();
    const regs = await data<{ name: string; balanceCentimes: number }[]>('cash.registers', tok(L, 'finance'));
    expect(regs).toEqual([expect.objectContaining({ name: 'Caisse atelier', balanceCentimes: 0 })]);
  });

  it('customer invoices list: totals and groupKey on status', async () => {
    const r = await data<{ total: number; totals: { count: number; ttcCentimes: number } }>('invoices.list', tok(L, 'finance'), {
      filters: ['invoices'],
      groupBy: 'status',
      groupKey: { value: 'posted' },
    });
    expect(r).toMatchObject({ total: 1, totals: { count: 1, ttcCentimes: 120000 } });
  });

  it("company B with L's ids -> null / nothing; roles without the codes -> 403", async () => {
    const b = tok(B, 'owner');
    expect(await data('payments.get', b, { paymentId: pay })).toBeNull();
    expect((await data<{ rows: { id: string }[] }>('payments.list', b, {})).rows.some((r) => r.id === pay)).toBe(false);
    expect((await data<{ partnerId: string }[]>('receivables.aging', b, {})).some((r) => r.partnerId === L.p.customer)).toBe(false);
    for (const [name, body] of [
      ['payments.list', {}],
      ['payments.get', { paymentId: pay }],
      ['bills.list', {}],
      ['receivables.aging', {}],
      ['vat.summary', { year: 2026, month: 1 }],
      ['cash.registers', {}],
    ] as const) {
      expect(await op(name, tok(L, 'worker'), body), name).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    }
    expect(await op('bills.list', tok(L, 'ventes'), {})).toMatchObject({ status: 403 });
    expect(await op('vat.summary', tok(L, 'ventes'), { year: 2026, month: 1 })).toMatchObject({ status: 403 });
  });

  it('keeps the service project through a description edit, approval and actual costing', async () => {
    const c = await seedInvoicing(t, 'Projet de transport');
    const buyer = tok(c, 'achats');
    const { id: projectId } = await data<{ id: string }>('chantiers.create', tok(c, 'owner'), {
      clientEventId: randomUUID(), name: 'Chantier transport', siteMode: 'suivi', lots: [],
    });
    const today = (await t.asUser(c.as('owner'), q => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
    const { id: billId } = await data<{ id: string }>('bills.propose', buyer, {
      clientEventId: randomUUID(),
      header: { supplierId: c.p.supplier, supplierRef: 'TRANSPORT', invoiceDate: today, totalCentimes: 25000, vatCentimes: 0 },
      lines: [{ description: 'Route', projectId, lineTotalCentimes: 25000, vatCentimes: 0 }],
    });
    const read = () => data<{ lines: { projectId: string; description: string; lineTotalCentimes: number }[] }>('bills.get', buyer, { billId });
    const line = (await read()).lines[0]!;
    expect(line.projectId).toBe(projectId);
    await data('bills.update', buyer, { billId, header: {}, lines: [
      { description: 'Transport', projectId: line.projectId, lineTotalCentimes: line.lineTotalCentimes, vatCentimes: 0 },
    ] });
    expect((await read()).lines[0]).toMatchObject({ projectId, description: 'Transport' });
    const { checkId } = await data<{ checkId: string }>('bills.request_check', buyer, { billId });
    await data('checks.decide', tok(c, 'checker'), { checkId, approve: true });
    await data('bills.confirm', buyer, { clientEventId: randomUUID(), billId });
    expect(await t.asUser(c.as('owner'), q => q('SELECT total_cost_centimes::int AS cost FROM app.project_actuals($1)', [projectId]))).toEqual([{ cost: 25000 }]);
  });

  it('vat.summary returns 200 with a vatRateBp: null row when a confirmed supplier bill line has no VAT rate', async () => {
    const today = (await t.asUser(L.as('owner'), (q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
    const achats = tok(L, 'achats');
    const { id: billId } = await data<{ id: string }>('bills.propose', achats, {
      clientEventId: randomUUID(),
      header: { supplierId: L.p.supplier, supplierRef: 'VAT-NULL-1', invoiceDate: today, totalCentimes: 25000, vatCentimes: 3000 },
      lines: [{ description: 'Frais sans taux', lineTotalCentimes: 25000, vatCentimes: 3000 }],
    });
    const { checkId } = await data<{ checkId: string }>('bills.request_check', achats, { billId });
    await data('checks.decide', tok(L, 'checker'), { checkId, approve: true });
    await data('bills.confirm', achats, { clientEventId: randomUUID(), billId });

    const y = Number(today.slice(0, 4));
    const m = Number(today.slice(5, 7));
    const summary = await data<{
      lines: { side: string; source: string; vatRateBp: number | null; baseHtCentimes: number; vatCentimes: number }[];
      settled: unknown[];
    }>('vat.summary', tok(L, 'finance'), { year: y, month: m });
    expect(summary.lines).toContainEqual({
      side: 'deductible',
      source: 'supplier_invoice',
      vatRateBp: null,
      baseHtCentimes: 22000,
      vatCentimes: 3000,
    });
  });
});
