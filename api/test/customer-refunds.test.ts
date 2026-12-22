// MONEY (1601): money given back to a customer, over the real API: invoice paid -> credit note -> refund -> cancelled, with
// the books on and off. Every answer goes through its contract schema, strict, as the web client reads it. The rules
// themselves are tested on the database (db/test/customer-refunds.test.ts). Fixed past dates, made-up amounts in centimes.
import { randomUUID } from 'node:crypto';
import {
  cashRegisters, customerRefundsCancel, customerRefundsList, customerRefundsOptions, customerRefundsRecord, customersStatement,
  invoicesGet, paymentsAllocate, paymentsGet, paymentsList, paymentsReleaseAllocation, receivablesAging, type OpDef, type OpOutput,
} from '@erp/contract';
import { readSheet } from 'read-excel-file/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

type Invoice = NonNullable<OpOutput<typeof invoicesGet>>;

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
const contexts = new Map<string, Session>();
const sessions: SessionResolver = async (_conn, token) => contexts.get(token) ?? null;
/** A signed-in person; `pin: false` = no PIN typed in this session. */
const tok = (c: InvoicingCo, role: Role, pin = true): string => {
  const k = `${c.co.companyId}.${role}.${pin}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false, pinVerifiedAt: pin ? new Date() : null });
  return k;
};
const post = (name: string, token: string, payload: object) => app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const res = await post(name, token, payload);
  if (res.statusCode !== 200) throw new Error(`${name} ${res.statusCode} ${res.body}`);
  return (res.json() as { data: T }).data;
}
/** One call, its answer read by the operation's own schema (an unknown key fails, as on the web). */
const ask = async <T extends OpDef>(op: T, token: string, payload: object = {}): Promise<OpOutput<T>> => op.output.parse(await data(op.name, token, payload)) as OpOutput<T>;
const refusal = async (op: OpDef, token: string, payload: object): Promise<string> => {
  const res = await post(op.name, token, payload);
  return `${res.statusCode} ${(res.json() as { code?: string }).code ?? ''}`;
};

interface Co extends InvoicingCo { box: string; fin: string }
let n = 0;
async function company(books = false): Promise<Co> {
  const c = await seedInvoicing(t, `Atelier Rendu ${++n}`, { live: true });
  await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  const { id: box } = await data<{ id: string }>('cash.create_register', tok(c, 'owner'), { clientEventId: randomUUID(), name: 'Caisse' });
  if (books) await data('ledger.activate', tok(c, 'owner'), { clientEventId: randomUUID(), booksStart: '2026-01-01', recoversVat: true });
  return { ...c, box, fin: tok(c, 'finance') };
}
const invoiceOf = async (c: Co, id: string): Promise<Invoice> => (await ask(invoicesGet, c.fin, { invoiceId: id }))!;
/** A posted invoice, one unit per line, prices without VAT (20 %). */
async function invoice(c: Co, lines: [description: string, ht: number][], on: string): Promise<string> {
  const ventes = tok(c, 'ventes');
  const { id } = await data<{ id: string }>('invoices.create', ventes, {
    clientEventId: randomUUID(), customerId: c.p.customer, invoiceDate: on, lines: lines.map(([description, ht]) => ({ description, qty: 1, unitPriceCentimes: ht, vatRateBp: 2000 })),
  });
  const { checkId } = await data<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: id });
  await data('checks.decide', tok(c, 'checker'), { checkId, approve: true });
  await data('invoices.post', ventes, { invoiceId: id });
  return id;
}
const pay = async (c: Co, amountCentimes: number, on: string, invoiceId: string | null): Promise<string> =>
  (await data<{ id: string }>('payments.record', c.fin, {
    clientEventId: randomUUID(), customerId: c.p.customer, method: 'cash', cashRegisterId: c.box, amountCentimes, paidOn: on,
    allocations: invoiceId ? [{ documentId: invoiceId, amountCentimes }] : [],
  })).id;
async function creditNote(c: Co, invoiceId: string, description: string, on: string): Promise<string> {
  const line = (await invoiceOf(c, invoiceId)).lines.find((l) => l.description === description)!;
  const { id } = await data<{ id: string }>('credit_notes.create', tok(c, 'ventes'), { clientEventId: randomUUID(), invoiceId, lines: [{ invoiceLineId: line.lineId, qty: 1 }], date: on });
  await data('credit_notes.post', tok(c, 'ventes'), { clientEventId: randomUUID(), creditNoteId: id });
  return id;
}
const giveBack = (c: Co, amountCentimes: number, on: string, creditNoteId: string | null = null, more: object = {}) =>
  ({ clientEventId: randomUUID(), customerId: c.p.customer, creditNoteId, method: 'cash', amountCentimes, refundedOn: on, cashRegisterId: c.box, bankAccountId: null, ...more });
const boxOf = async (c: Co): Promise<number> => (await ask(cashRegisters, tok(c, 'owner')))[0]!.balanceCentimes;

/** What a person gets by adding up the lines of the invoice's screen: total - credit notes - payments + what was given back. */
const addsUpTo = (r: Invoice): number =>
  r.ttcCentimes
  - (r.creditNotes ?? []).reduce((s, x) => s + x.ttcCentimes, 0)
  - r.payments.filter((p) => !p.released).reduce((s, p) => s + p.amountCentimes + (p.withheldCentimes ?? 0), 0)
  + (r.refunds ?? []).reduce((s, x) => s + x.amountCentimes, 0);

/** The rows of the accountant's « Remboursements clients » sheet of a period, amounts in centimes. */
async function sheet(c: Co, from: string, to: string): Promise<{ on: string; type: string; client: string; credit: string; from: string; amount: number }[]> {
  const res = await app.inject({ method: 'POST', url: '/v1/export/accountant', headers: bearer(tok(c, 'owner')), payload: { from, to, lang: 'fr' } });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  const [head, ...rows] = await readSheet(res.rawPayload, 'Remboursements clients') as (string | number | Date | null)[][];
  const at = (name: string) => head!.indexOf(name);
  return rows.filter((r) => r[at('Identifiant')] != null).map((r) => ({
    on: (r[at('Date')] as Date).toISOString().slice(0, 10), type: String(r[at('Type')]), client: String(r[at('Client')]), credit: String(r[at('Avoir')]),
    from: String(r[at('Caisse ou banque')]), amount: Math.round(Number(r[at('Montant')]) * 100),
  }));
}

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 300_000);
afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('customer_refunds over the API', () => {
  it.each([true, false])('1 500 paid, 300 credited, 300 given back: the invoice adds up to 0, the box is 300 down, the customer is owed nothing (books on: %s)', async (books) => {
    const c = await company(books);
    const inv = await invoice(c, [['Pose', 100_000], ['Livraison', 25_000]], '2026-03-03');
    const payment = await pay(c, 150_000, '2026-03-10', inv);
    const credit = await creditNote(c, inv, 'Livraison', '2026-04-05');

    // before: the credit is there, nothing was given back, and the answer has no new key (an older open tab reads it)
    const before = await invoiceOf(c, inv);
    expect(before).toMatchObject({ ttcCentimes: 150_000, openCentimes: 0, creditCentimes: 30_000 });
    expect(before).not.toHaveProperty('refunds');
    expect(addsUpTo(before)).toBe(-30_000);
    expect(await ask(customerRefundsOptions, c.fin, { customerId: c.p.customer, creditNoteId: credit })).toMatchObject({
      creditCentimes: 30_000, refundableCentimes: 30_000, waitingCentimes: 0, owedCentimes: 0, since: '2026-04-05', openCentimes: 0,
      cashRegisters: [{ id: c.box, name: 'Caisse', balanceCentimes: 150_000 }], bankAccounts: [],
    });
    const vat = () => Promise.all([3, 4].map((month) => data<{ settled: object[] }>('vat.summary', c.fin, { year: 2026, month })));
    const vatBefore = await vat();

    const input = giveBack(c, 30_000, '2026-04-10', credit);
    const { id } = await ask(customerRefundsRecord, c.fin, input);
    expect(await ask(customerRefundsRecord, c.fin, input)).toEqual({ id }); // a double tap: the same answer, one refund

    const after = await invoiceOf(c, inv);
    expect(after).toMatchObject({ openCentimes: 0, creditCentimes: 0, refunds: [{ refundId: id, number: '2026/0001', refundedOn: '2026-04-10', amountCentimes: 30_000 }] });
    expect(addsUpTo(after)).toBe(0);
    expect(await boxOf(c)).toBe(120_000);
    expect(await ask(customerRefundsOptions, c.fin, { customerId: c.p.customer })).toMatchObject({ creditCentimes: 0, refundableCentimes: 0, since: null });
    const account = await ask(customersStatement, c.fin, { customerId: c.p.customer, from: '2026-04-01', to: '2026-04-30' });
    expect(account).toMatchObject({ openingCentimes: 0, closingCentimes: 0 });
    expect(account.lines.map((l) => [l.kind, l.debitCentimes, l.creditCentimes])).toEqual([['credit_note', 0, 30_000], ['refund', 30_000, 0]]);
    expect((await ask(receivablesAging, c.fin, { asOf: '2026-04-30' })).filter((r) => r.partnerId === c.p.customer)).toEqual([]);
    expect(await vat()).toEqual(vatBefore); // the credit note gave the VAT back on its day: the refund changes none
    // the refund was taken from the invoice's credit: nothing changes on the payment itself
    expect(await ask(paymentsGet, c.fin, { paymentId: payment })).not.toHaveProperty('refundedCentimes');
    // a person who sees invoices and not payments sees no refund figure
    expect(await ask(invoicesGet, tok(c, 'checker'), { invoiceId: inv })).not.toHaveProperty('refunds');
    if (books) {
      const checks = await data<{ code: string; blocking: boolean; diffCentimes: string }[]>('ledger.checks', tok(c, 'owner'), { asOf: '2026-04-30' });
      expect(checks.length).toBeGreaterThan(0);
      expect(checks.filter((x) => Number(x.diffCentimes) !== 0)).toEqual([]);
    }

    // cancelled in May: the credit, the cash and the invoice are as before; the accountant's sheets say what moved, each month
    await ask(customerRefundsCancel, c.fin, { clientEventId: randomUUID(), refundId: id, cancelledOn: '2026-05-04', reason: 'Erreur de client' });
    expect(await invoiceOf(c, inv)).toEqual(before);
    expect(await boxOf(c)).toBe(150_000);
    expect(await ask(customerRefundsList, c.fin, { creditNoteId: credit })).toEqual([expect.objectContaining({
      id, number: '2026/0001', customerId: c.p.customer, creditNoteId: credit, method: 'cash', amountCentimes: 30_000, refundedOn: '2026-04-10',
      cashRegisterName: 'Caisse', bankAccountLabel: null, cancelledOn: '2026-05-04', cancelReason: 'Erreur de client',
    })]);
    const number = (await invoiceOf(c, credit)).displayNumber!;
    const row = { client: before.customerName, credit: number, from: 'Caisse' };
    const [april, may] = [{ ...row, on: '2026-04-10', type: 'Remboursement au client', amount: 30_000 }, { ...row, on: '2026-05-04', type: 'Remboursement annulé', amount: -30_000 }];
    expect(await sheet(c, '2026-04-01', '2026-04-30')).toEqual([april]);
    expect(await sheet(c, '2026-05-01', '2026-05-31')).toEqual([may]);
    expect(await sheet(c, '2026-03-01', '2026-03-31')).toEqual([]);
  });

  it('an overpayment: the part given back is named on the payment, and only the rest can pay another invoice', async () => {
    const c = await company();
    const payment = await pay(c, 50_000, '2026-03-10', null);
    await ask(customerRefundsRecord, c.fin, giveBack(c, 20_000, '2026-03-12'));
    expect(await ask(paymentsGet, c.fin, { paymentId: payment })).toMatchObject({ amountCentimes: 50_000, allocatedCentimes: 0, refundedCentimes: 20_000 });
    expect((await ask(paymentsList, c.fin)).rows).toEqual([expect.objectContaining({ id: payment, refundedCentimes: 20_000 })]);
    const inv = await invoice(c, [['Pose', 100_000]], '2026-03-15');
    const use = (amountCentimes: number) => ({ clientEventId: randomUUID(), paymentId: payment, documentId: inv, amountCentimes });
    expect(await refusal(paymentsAllocate, c.fin, use(30_001))).toBe('400 over_allocated');
    await ask(paymentsAllocate, c.fin, use(30_000));
    expect(await invoiceOf(c, inv)).toMatchObject({ openCentimes: 90_000, creditCentimes: 0 });
    expect(await ask(customerRefundsOptions, c.fin, { customerId: c.p.customer })).toMatchObject({ creditCentimes: 0, openCentimes: 90_000 });
    // a payment nothing was given back from answers as before
    const plain = await pay(c, 1_000, '2026-03-16', null);
    expect(await ask(paymentsGet, c.fin, { paymentId: plain })).not.toHaveProperty('refundedCentimes');
    expect((await ask(paymentsList, c.fin)).rows.find((r) => r.id === plain)).not.toHaveProperty('refundedCentimes');
  });

  it('the bank returns the cheque after its credit was given back: the invoice owes that money again, and still adds up', async () => {
    const c = await company();
    const inv = await invoice(c, [['Pose', 100_000], ['Livraison', 25_000]], '2026-03-03');
    const { id: cheque } = await data<{ id: string }>('payments.record', c.fin, {
      clientEventId: randomUUID(), customerId: c.p.customer, method: 'cheque', amountCentimes: 150_000, paidOn: '2026-03-10',
      instrument: { instrumentNumber: 'CH-1', bankName: 'Banque fictive' }, allocations: [{ documentId: inv, amountCentimes: 150_000 }],
    });
    const status = (to: string, on: string) => data('payments.set_status', c.fin, { clientEventId: randomUUID(), paymentId: cheque, status: to, statusOn: on });
    const credit = await creditNote(c, inv, 'Livraison', '2026-03-15');
    const options = () => ask(customerRefundsOptions, c.fin, { customerId: c.p.customer, creditNoteId: credit });
    expect(await options()).toMatchObject({ creditCentimes: 30_000, refundableCentimes: 0, waitingCentimes: 30_000, since: null });
    await status('cleared', '2026-03-20');
    expect(await options()).toMatchObject({ refundableCentimes: 30_000, waitingCentimes: 0, since: '2026-03-20' });
    await data('cash.move', tok(c, 'owner'), { clientEventId: randomUUID(), registerId: c.box, kind: 'opening', amountCentimes: 100_000, occurredOn: '2026-01-02' });
    await ask(customerRefundsRecord, c.fin, giveBack(c, 30_000, '2026-03-21', credit));
    expect(addsUpTo(await invoiceOf(c, inv))).toBe(0);

    await status('bounced', '2026-03-25');
    const after = await invoiceOf(c, inv);
    expect(after).toMatchObject({ ttcCentimes: 150_000, openCentimes: 150_000, creditCentimes: 0, refunds: [{ amountCentimes: 30_000 }] });
    expect(addsUpTo(after)).toBe(150_000); // 1 500 - 300 credited - 0 kept of the cheque + 300 given back
  });

  it('every refusal has its own code, and nothing is written', async () => {
    const c = await company();
    const inv = await invoice(c, [['Pose', 1_000_000]], '2026-03-03');
    await pay(c, 1_200_000, '2026-03-10', inv);
    const credit = await creditNote(c, inv, 'Pose', '2026-04-05');
    const record = (who: string, amount: number, on = '2026-04-10', more: object = {}) => refusal(customerRefundsRecord, who, giveBack(c, amount, on, credit, more));
    expect(await record(c.fin, 1_200_001)).toBe('409 refund_above_credit');
    expect(await record(c.fin, 10_000, '2026-04-04')).toBe('400 refund_before_credit');
    expect(await record(tok(c, 'ventes'), 10_000)).toBe('403 forbidden_role');
    expect(await record(tok(c, 'finance', false), 500_001)).toBe('401 pin_required');
    expect(await record(c.fin, 10_000, '2026-04-10', { cashRegisterId: null })).toBe('400 invalid_event');
    expect(await record(c.fin, 10_000, '2026-04-10', { method: 'cheque' })).toBe('400 invalid_input');
    const other = await company();
    expect(await record(c.fin, 10_000, '2026-04-10', { cashRegisterId: other.box })).toBe('404 not_found');
    expect(await refusal(customerRefundsOptions, other.fin, { customerId: c.p.customer })).toBe('404 not_found');
    expect([await boxOf(c), (await ask(customerRefundsList, c.fin)).length]).toEqual([1_200_000, 0]);

    const { id } = await ask(customerRefundsRecord, c.fin, giveBack(c, 10_000, '2026-04-10', credit));
    // the payment it was taken from is held until the refund is cancelled
    const { allocationId } = (await invoiceOf(c, inv)).payments[0]!;
    expect(await refusal(paymentsReleaseAllocation, c.fin, { clientEventId: randomUUID(), allocationId })).toBe('409 refund_linked');
    const undo = (who: string, more: object = {}) => refusal(customerRefundsCancel, who, { clientEventId: randomUUID(), refundId: id, cancelledOn: '2026-04-12', reason: 'Erreur', ...more });
    expect(await undo(other.fin)).toBe('404 not_found');
    expect(await undo(c.fin, { reason: '  ' })).toBe('400 invalid_input');
    expect(await undo(c.fin, { cancelledOn: '2026-04-09' })).toBe('400 invalid_date');
    expect(await undo(c.fin)).toBe('200 ');
    expect(await undo(c.fin)).toBe('409 already_decided');
    expect(await boxOf(c)).toBe(1_200_000);
  });
});
