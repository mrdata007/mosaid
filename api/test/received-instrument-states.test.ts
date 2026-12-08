// 1485 through the API: payments.endorse / payments.protest / payments.settle_bounced, their refusals, and the follow-up
// the two payment reads carry. The database rules themselves are in db/test/received-instrument-states.test.ts.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { instrumentBill } from '../../db/test/fixtures/issued-instruments.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
const day = '2026-09-10';
const later = '2026-09-12';

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  return { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) };
};
const tok = (role: Role, fresh = true): string => {
  const k = `${L.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: L.co.userIds[role], companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: false }, fresh });
  return k;
};
async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const receive = async (method: 'cheque' | 'lcn', amountCentimes: number, number: string, paidOn = day) =>
  (
    await data<{ id: string }>('payments.record', tok('finance'), {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method,
      amountCentimes,
      paidOn,
      instrument: { instrumentNumber: number, bankName: 'Banque Atlas', drawerName: 'Client 1', ...(method === 'lcn' ? { dueDate: '2026-10-30' } : {}) },
      allocations: [],
    })
  ).id;
const setStatus = (paymentId: string, status: string, statusOn: string) =>
  data('payments.set_status', tok('finance'), { clientEventId: randomUUID(), paymentId, status, statusOn });
const endorse = (role: Role, body: object) => op('payments.endorse', tok(role), { clientEventId: randomUUID(), endorsedOn: day, supplierId: L.p.supplier, allocations: [], ...body });

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'API Etats Instruments', { live: true });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('payments.endorse', () => {
  it('hands a received cheque on, pays the supplier bill, and both payment reads carry the link', async () => {
    const paper = await receive('cheque', 150000, 'API-CHQ-1');
    const bill = await instrumentBill(t, L, 150000, 25000);
    const r = await op('payments.endorse', tok('owner'), {
      clientEventId: randomUUID(), paymentId: paper, supplierId: L.p.supplier, endorsedOn: day,
      allocations: [{ documentId: bill, amountCentimes: 150000 }], note: 'Règlement du lot 12',
    });
    expect(r.status).toBe(200);
    const supplierPayment = (r.body.data as { id: string }).id;

    const received = await data<{ status: string; followUp: { endorsement: { supplierPaymentId: string; supplierName: string; endorsedOn: string } } }>('payments.get', tok('finance'), { paymentId: paper });
    expect(received.status).toBe('endorsed');
    expect(received.followUp.endorsement).toMatchObject({ supplierPaymentId: supplierPayment, supplierName: 'Fournisseur 1', endorsedOn: day });

    const out = await data<{ status: string; method: string; allocatedCentimes: number; followUp: { endorsedFrom: { paymentId: string } } }>('supplier_payments.get', tok('owner'), { paymentId: supplierPayment });
    expect(out).toMatchObject({ status: 'endorsed', method: 'cheque', allocatedCentimes: 150000 });
    expect(out.followUp.endorsedFrom.paymentId).toBe(paper);

    // the lists show the new status and the new filter works
    const list = await data<{ rows: { id: string }[] }>('supplier_payments.list', tok('owner'), { filters: ['endorsed'], groupBy: null, groupKey: null, search: null, sort: { field: 'date', dir: 'desc' }, offset: 0, limit: 50 });
    expect(list.rows.map((x) => x.id)).toContain(supplierPayment);
    const customers = await data<{ rows: { id: string }[] }>('payments.list', tok('finance'), { filters: ['endorsed'], groupBy: null, groupKey: null, search: null, sort: { field: 'date', dir: 'desc' }, offset: 0, limit: 50 });
    expect(customers.rows.map((x) => x.id)).toContain(paper);
  });

  it('answers 409 invalid_transition for a deposited / cleared / bounced / cancelled / already endorsed paper', async () => {
    for (const s of ['deposited', 'cleared', 'bounced', 'cancelled'] as const) {
      const p = await receive('cheque', 10000, `API-CHQ-${s}`);
      await setStatus(p, s, day);
      expect(await endorse('owner', { paymentId: p })).toMatchObject({ status: 409, body: { code: 'invalid_transition' } });
    }
    const e = await receive('lcn', 10000, 'API-LCN-E');
    expect((await endorse('owner', { paymentId: e })).status).toBe(200);
    expect(await endorse('owner', { paymentId: e })).toMatchObject({ status: 409, body: { code: 'invalid_transition' } });
    // and the status op cannot take it anywhere
    expect(await op('payments.set_status', tok('finance'), { clientEventId: randomUUID(), paymentId: e, status: 'cleared', statusOn: later })).toMatchObject({ status: 409, body: { code: 'invalid_transition' } });
  });

  it('asks both rights, refuses bad input, and the PIN above 10 000 DH', async () => {
    const p = await receive('cheque', 20000, 'API-CHQ-RIGHTS');
    expect((await endorse('office', { paymentId: p })).status).toBe(403);        // the office records customer payments, not supplier ones
    expect((await endorse('magasin', { paymentId: p })).status).toBe(403);
    expect((await endorse('owner', { paymentId: p, endorsedOn: '2999-01-01' })).body.code).toBe('invalid_date');
    expect((await endorse('owner', { paymentId: p, supplierId: randomUUID() })).status).toBe(404);
    expect((await op('payments.endorse', tok('owner'), { clientEventId: randomUUID(), paymentId: p, supplierId: L.p.supplier, endorsedOn: day, extra: 1 })).status).toBe(400);
    const big = await receive('cheque', 2_000_000, 'API-CHQ-BIG');
    const stale = await op('payments.endorse', tok('owner', false), { clientEventId: randomUUID(), paymentId: big, supplierId: L.p.supplier, endorsedOn: day, allocations: [] });
    expect(stale.status).toBe(401);
    expect((await endorse('owner', { paymentId: big })).status).toBe(200);        // a fresh PIN
  });
});

describe('payments.protest and payments.settle_bounced', () => {
  it('records the protest of a bounced LCN, refuses a second one and a protest on a cheque', async () => {
    const lcn = await receive('lcn', 70000, 'API-LCN-P');
    await setStatus(lcn, 'bounced', day);
    const ok = await op('payments.protest', tok('finance'), { clientEventId: randomUUID(), paymentId: lcn, protestOn: later, costCentimes: 9500 });
    expect(ok.status).toBe(200);
    expect((await data<{ followUp: { protest: { protestOn: string; costCentimes: number } } }>('payments.get', tok('finance'), { paymentId: lcn })).followUp.protest).toMatchObject({ protestOn: later, costCentimes: 9500 });
    expect(await op('payments.protest', tok('finance'), { clientEventId: randomUUID(), paymentId: lcn, protestOn: later, costCentimes: 100 })).toMatchObject({ status: 409, body: { code: 'already_decided' } });
    const cheque = await receive('cheque', 10000, 'API-CHQ-P');
    await setStatus(cheque, 'bounced', day);
    expect(await op('payments.protest', tok('finance'), { clientEventId: randomUUID(), paymentId: cheque, protestOn: later, costCentimes: 100 })).toMatchObject({ status: 409, body: { code: 'invalid_transition' } });
    expect((await op('payments.protest', tok('finance'), { clientEventId: randomUUID(), paymentId: lcn, protestOn: later, costCentimes: -5 })).status).toBe(400);
    expect((await op('payments.protest', tok('magasin'), { clientEventId: randomUUID(), paymentId: lcn, protestOn: later, costCentimes: 5 })).status).toBe(403);
  });

  it('links a new payment to the bounced one: settled, replay-safe, refused when already settled', async () => {
    const bounced = await receive('cheque', 45000, 'API-CHQ-S');
    await setStatus(bounced, 'bounced', day);
    const repay = await receive('cheque', 45000, 'API-CHQ-S2', later);
    const ev = randomUUID();
    const first = await op('payments.settle_bounced', tok('finance'), { clientEventId: ev, paymentId: bounced, settledByPaymentId: repay });
    expect(first.status).toBe(200);
    expect(await op('payments.settle_bounced', tok('finance'), { clientEventId: ev, paymentId: bounced, settledByPaymentId: repay })).toMatchObject({ status: 200, body: { data: first.body.data } });
    const again = await receive('cheque', 45000, 'API-CHQ-S3', later);
    expect(await op('payments.settle_bounced', tok('finance'), { clientEventId: randomUUID(), paymentId: bounced, settledByPaymentId: again })).toMatchObject({ status: 409, body: { code: 'already_decided' } });
    const f = await data<{ status: string; followUp: { settlement: { settledByPaymentId: string; effective: boolean } } }>('payments.get', tok('finance'), { paymentId: bounced });
    expect(f.status).toBe('bounced');
    expect(f.followUp.settlement).toMatchObject({ settledByPaymentId: repay, effective: true });
    expect((await data<{ followUp: { settles: unknown[] } }>('payments.get', tok('finance'), { paymentId: repay })).followUp.settles).toHaveLength(1);
    const live = await receive('cheque', 1000, 'API-CHQ-LIVE');
    expect(await op('payments.settle_bounced', tok('finance'), { clientEventId: randomUUID(), paymentId: live, settledByPaymentId: again })).toMatchObject({ status: 409, body: { code: 'invalid_transition' } });
  });
});
