// Wholesale G5 (0167) through the API: instruments.list, bank_deposits.* (save, get, list, cancel,
// done with PIN + clientEventId replay), customers.statement, bills.late_list,
// company.set_late_bill_days; 409 instrument_unavailable; other company 404; read-only company
// (trial ended) reads and cannot write. Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) } : null;
};
const tok = (c: InvoicingCo, role: Role, fresh = true) => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};
async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

const cheque = (instrumentNumber: string, dueDate?: string) => ({ instrumentNumber, bankName: 'Banque Test', drawerName: 'Client Test', ...(dueDate ? { dueDate } : {}) });
const payIn = async (method: string, amountCentimes: number, paidOn: string, instrument: object = {}) =>
  (
    await data<{ id: string }>('payments.record', tok(L, 'finance'), {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method,
      amountCentimes,
      paidOn,
      instrument,
    })
  ).id;

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Grossiste G5 L');
  B = await seedInvoicing(t, 'Grossiste G5 B');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('portfolio and deposit slip', () => {
  let c1 = '';
  let c2 = '';
  let slip = '';

  it('instruments.list: depositable cheques in; out needs supplier_payments.view', async () => {
    c1 = await payIn('cheque', 15000, '2025-06-02', cheque('CH-1'));
    c2 = await payIn('lcn', 2550, '2025-06-02', cheque('LCN-1', '2025-07-31'));
    await payIn('transfer', 1000, '2025-06-02');
    const rows = await data<{ paymentId: string; dueDate: string; agreedDueDate: string | null; partnerName: string; bankDepositId: string | null }[]>(
      'instruments.list',
      tok(L, 'ventes'),
      { depositable: true },
    );
    expect(rows.map((r) => r.paymentId)).toEqual([c1, c2]);
    expect(rows[0]).toMatchObject({ dueDate: '2025-06-02', agreedDueDate: null, bankDepositId: null, status: 'recorded', method: 'cheque', amountCentimes: 15000 });
    expect(rows[1]).toMatchObject({ dueDate: '2025-07-31', agreedDueDate: '2025-07-31', method: 'lcn' });
    expect(await call('instruments.list', tok(L, 'ventes'), { direction: 'out' })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await data('instruments.list', tok(L, 'achats'), { direction: 'out' })).toEqual([]);
    expect(await data('instruments.list', tok(B, 'finance'))).toEqual([]);
  });

  it('bank_deposits.save / get / list; a cheque on a live slip -> 409 instrument_unavailable; cancel frees it', async () => {
    ({ id: slip } = await data<{ id: string }>('bank_deposits.save', tok(L, 'finance'), { paymentIds: [c1, c2], bankName: 'Banque Remise' }));
    expect(await call('bank_deposits.save', tok(L, 'finance'), { paymentIds: [c1] })).toEqual({ status: 409, body: { code: 'instrument_unavailable' } });
    const { id: other } = await data<{ id: string }>('bank_deposits.save', tok(L, 'finance'), {});
    await data('bank_deposits.cancel', tok(L, 'finance'), { id: other });
    expect(await call('bank_deposits.cancel', tok(L, 'finance'), { id: other })).toEqual({ status: 409, body: { code: 'invalid_transition' } });
    const got = await data<Record<string, unknown>>('bank_deposits.get', tok(L, 'ventes'), { id: slip });
    expect(got).toMatchObject({ status: 'draft', displayNumber: null, bankName: 'Banque Remise', totalCentimes: 17550, depositedOn: null });
    expect((got.lines as { paymentId: string }[]).map((l) => l.paymentId).sort()).toEqual([c1, c2].sort());
    const list = await data<{ id: string; status: string; lineCount: number }[]>('bank_deposits.list', tok(L, 'finance'), {});
    expect(list.map((r) => [r.id, r.status, r.lineCount])).toEqual([
      [other, 'cancelled', 0],
      [slip, 'draft', 2],
    ]);
    expect((await data<unknown[]>('bank_deposits.list', tok(L, 'finance'), { status: 'draft' })).length).toBe(1);
    const inList = await data<{ paymentId: string; bankDepositId: string | null; bankDepositStatus: string | null }[]>('instruments.list', tok(L, 'finance'));
    expect(inList.find((r) => r.paymentId === c1)).toMatchObject({ bankDepositId: slip, bankDepositStatus: 'draft' });
    // Company wall.
    expect(await call('bank_deposits.get', tok(B, 'owner'), { id: slip })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect(await call('bank_deposits.save', tok(B, 'finance'), { paymentIds: [c1] })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect(await data('bank_deposits.list', tok(B, 'finance'), {})).toEqual([]);
    expect(await call('bank_deposits.get', tok(L, 'checker'), { id: slip })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  });

  it('bank_deposits.done: PIN required; numbered REM-; cheques deposited; replay = same id; second event -> 409', async () => {
    const body = { clientEventId: randomUUID(), id: slip, depositedOn: '2025-06-05' };
    expect(await call('bank_deposits.done', tok(L, 'finance', false), body)).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    expect(await call('bank_deposits.done', tok(L, 'checker'), body)).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await data('bank_deposits.done', tok(L, 'finance'), body)).toEqual({ id: slip });
    expect(await data('bank_deposits.done', tok(L, 'finance'), body)).toEqual({ id: slip });
    expect(await call('bank_deposits.done', tok(L, 'finance'), { ...body, depositedOn: '2025-06-06' })).toEqual({ status: 400, body: { code: 'invalid_event' } });
    expect(await call('bank_deposits.done', tok(L, 'finance'), { ...body, clientEventId: randomUUID() })).toEqual({ status: 409, body: { code: 'already_decided' } });
    expect(await data('bank_deposits.get', tok(L, 'finance'), { id: slip })).toMatchObject({ status: 'done', displayNumber: 'REM-2025-0001', depositedOn: '2025-06-05' });
    const rows = await data<{ paymentId: string; status: string; statusChangedOn: string }[]>('instruments.list', tok(L, 'finance'), { statuses: ['deposited'] });
    expect(rows.map((r) => [r.paymentId, r.status, r.statusChangedOn]).sort()).toEqual(
      [
        [c1, 'deposited', '2025-06-05'],
        [c2, 'deposited', '2025-06-05'],
      ].sort(),
    );
    const { id: empty } = await data<{ id: string }>('bank_deposits.save', tok(L, 'finance'), {});
    expect(await call('bank_deposits.done', tok(L, 'finance'), { clientEventId: randomUUID(), id: empty, depositedOn: '2025-06-05' })).toEqual({
      status: 400,
      body: { code: 'empty_document' },
    });
  });
});

describe('statement and late bills', () => {
  it('customers.statement: opening, lines, running balance (payments.view); other company 404', async () => {
    const st = await data<{ openingCentimes: number; closingCentimes: number; lines: { kind: string; balanceCentimes: number }[] }>(
      'customers.statement',
      tok(L, 'ventes'),
      { customerId: L.p.customer, from: '2025-06-03', to: '2025-12-31' },
    );
    // Before 2025-06-03: 15000 + 2550 + 1000 received (no invoice) -> the customer has 18550 in credit.
    expect(st).toMatchObject({ customerId: L.p.customer, openingCentimes: -18550, closingCentimes: -18550, lines: [] });
    expect(await call('customers.statement', tok(L, 'achats'), { customerId: L.p.customer, from: '2025-01-01', to: '2025-12-31' })).toEqual({
      status: 403,
      body: { code: 'forbidden_role' },
    });
    expect(await call('customers.statement', tok(B, 'owner'), { customerId: L.p.customer, from: '2025-01-01', to: '2025-12-31' })).toEqual({
      status: 404,
      body: { code: 'not_found' },
    });
  });

  it('bills.late_list with the company settings; company.set_late_bill_days (company.edit)', async () => {
    const bill = await t.asUser(L.as('admin'), (q) =>
      q<{ v: string }>(`SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice')::text AS v`, [
        randomUUID(),
        JSON.stringify({ supplier_id: L.p.supplier, supplier_ref: 'F-LATE', invoice_date: '2025-01-01', total_centimes: 12000, vat_centimes: 2000 }),
        JSON.stringify([{ description: 'Marchandise', line_total_centimes: 12000, vat_centimes: 2000, vat_rate_bp: 2000 }]),
      ]),
    );
    const id = bill[0]!.v;
    await t.asUser(L.as('admin'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [id]));
    const r = await data<{ asOf: string; firstDays: number; secondDays: number; rows: { billId: string; daysToPay: number; band: string; settledOn: string | null }[] }>(
      'bills.late_list',
      tok(L, 'achats'),
      { asOf: '2025-03-03' },
    );
    expect(r).toMatchObject({ asOf: '2025-03-03', firstDays: 60, secondDays: 120 });
    expect(r.rows).toEqual([expect.objectContaining({ billId: id, daysToPay: 61, band: 'over_first', settledOn: null, openCentimes: 12000, supplierRef: 'F-LATE' })]);
    expect((await data<{ rows: unknown[] }>('bills.late_list', tok(L, 'achats'), { asOf: '2025-03-02' })).rows).toEqual([]);
    expect(await call('bills.late_list', tok(L, 'ventes'), {})).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await call('company.set_late_bill_days', tok(L, 'achats'), { firstDays: 30, secondDays: 90 })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await call('company.set_late_bill_days', tok(L, 'owner'), { firstDays: 90, secondDays: 30 })).toEqual({ status: 400, body: { code: 'invalid_event' } });
    await data('company.set_late_bill_days', tok(L, 'owner'), { firstDays: 30, secondDays: 50 });
    expect((await data<{ rows: { band: string }[] }>('bills.late_list', tok(L, 'finance'), { asOf: '2025-03-03' })).rows.map((x) => x.band)).toEqual(['over_second']);
    expect(await data('bills.late_list', tok(B, 'finance'), { asOf: '2025-03-03' })).toMatchObject({ firstDays: 60, rows: [] });
  });
});

describe('plan gate', () => {
  it('read-only company (trial ended) reads every G5 list; every G5 write -> 403 account_read_only, nothing written', async () => {
    const setEnd = (days: number) =>
      t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1`, [L.co.companyId, days]));
    const chq = await payIn('cheque', 500, '2025-07-01', cheque('CH-RO'));
    const { id: draft } = await data<{ id: string }>('bank_deposits.save', tok(L, 'finance'), { paymentIds: [chq] });
    const count = async () => (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM bank_deposits WHERE company_id = $1', [L.co.companyId])))[0]!.n;
    const before = await count();
    try {
      await setEnd(-5);
      for (const [name, body] of [
        ['instruments.list', {}],
        ['bank_deposits.list', {}],
        ['bank_deposits.get', { id: draft }],
        ['customers.statement', { customerId: L.p.customer, from: '2025-01-01', to: '2025-12-31' }],
        ['bills.late_list', {}],
      ] as [string, object][]) {
        expect([name, (await call(name, tok(L, 'owner'), body)).status]).toEqual([name, 200]);
      }
      for (const [name, body] of [
        ['bank_deposits.save', { paymentIds: [] }],
        ['bank_deposits.cancel', { id: draft }],
        ['bank_deposits.done', { clientEventId: randomUUID(), id: draft, depositedOn: '2025-07-02' }],
        ['company.set_late_bill_days', { firstDays: 10, secondDays: 20 }],
      ] as [string, object][]) {
        expect([name, await call(name, tok(L, 'owner'), body)]).toEqual([name, { status: 403, body: { code: 'account_read_only' } }]);
      }
    } finally {
      await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'active' WHERE id = $1`, [L.co.companyId]));
    }
    expect(await count()).toBe(before);
    expect(await data('bank_deposits.get', tok(L, 'owner'), { id: draft })).toMatchObject({ status: 'draft' });
  });
});
