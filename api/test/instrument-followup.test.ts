// Instrument follow-up through the API (GCE gap rows 22, 27, 30, 37, 39; migration 1486): the portfolio
// filters of instruments.list, instruments.totals (integer centimes by status), the issued follow-up carried by
// instruments.alerts. (The Excel/CSV export has its own file: instrument-export.test.ts.)
// Read only: nothing here changes a payment state. Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (role: Role) => {
  const k = `${L.co.companyId}.${role}`;
  contexts.set(k, { userId: L.co.userIds[role], companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: false });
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
const pay = async (method: string, amountCentimes: number, paidOn: string, number: string, bankName: string, dueDate?: string) =>
  (
    await data<{ id: string }>('payments.record', tok('finance'), {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method,
      amountCentimes,
      paidOn,
      instrument: { instrumentNumber: number, bankName, drawerName: 'Client Test', ...(dueDate ? { dueDate } : {}) },
    })
  ).id;

type Row = { paymentId: string; amountCentimes: number; bankName: string | null; depositedOn?: string | null; bankAccountId?: string | null };
type Totals = { rows: { status: string; count: number; totalCentimes: number }[] };

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Suivi effets API');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  await pay('cheque', 100000, '2025-06-01', 'A-1', 'BMCE', '2025-06-05');
  await pay('cheque', 250000, '2025-06-02', 'A-2', 'CIH', '2025-06-10');
  await pay('lcn', 400000, '2025-06-03', 'A-3', 'BMCE', '2025-07-01');
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('instruments.list filters', () => {
  it('no filter answers the whole portfolio, with the new depositedOn / bankAccountId keys', async () => {
    const rows = await data<Row[]>('instruments.list', tok('ventes'));
    expect(rows.map((r) => r.amountCentimes)).toEqual([100000, 250000, 400000]);
    expect(rows[0]).toMatchObject({ depositedOn: null, bankAccountId: null });
  });

  it('filters by bank, amount range and day ranges, all on the server', async () => {
    const ask = async (f: object) => (await data<Row[]>('instruments.list', tok('ventes'), f)).map((r) => r.amountCentimes);
    expect(await ask({ bankName: 'bmce' })).toEqual([100000, 400000]);
    expect(await ask({ minCentimes: 200000 })).toEqual([250000, 400000]);
    expect(await ask({ minCentimes: 100000, maxCentimes: 250000 })).toEqual([100000, 250000]);
    expect(await ask({ issueFrom: '2025-06-02', issueTo: '2025-06-02' })).toEqual([250000]);
    expect(await ask({ dueFrom: '2025-06-06', dueTo: '2025-06-30' })).toEqual([250000]);
    expect(await ask({ depositFrom: '2025-06-01' })).toEqual([]);
    expect(await ask({ bankAccountId: randomUUID() })).toEqual([]);
    expect(await ask({ statuses: ['cleared'] })).toEqual([]);
  });

  it('refuses a malformed filter (strict input), and money out keeps its right', async () => {
    expect((await call('instruments.list', tok('ventes'), { minCentimes: -5 })).status).toBe(400);
    expect((await call('instruments.list', tok('ventes'), { minCentimes: 1.5 })).status).toBe(400);
    expect((await call('instruments.list', tok('ventes'), { issueFrom: 'hier' })).status).toBe(400);
    expect((await call('instruments.list', tok('ventes'), { colour: 'red' })).status).toBe(400);
    expect(await call('instruments.list', tok('ventes'), { direction: 'out' })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  });
});

describe('instruments.totals', () => {
  it('integer centimes by status, all six statuses, following the filters', async () => {
    const all = await data<Totals>('instruments.totals', tok('ventes'));
    expect(all.rows.map((r) => r.status)).toEqual(['recorded', 'deposited', 'cleared', 'bounced', 'cancelled', 'endorsed']);
    expect(all.rows[0]).toEqual({ status: 'recorded', count: 3, totalCentimes: 750000 });
    expect(all.rows.slice(1).every((r) => r.count === 0 && r.totalCentimes === 0)).toBe(true);
    const bmce = await data<Totals>('instruments.totals', tok('ventes'), { bankName: 'BMCE' });
    expect(bmce.rows[0]).toEqual({ status: 'recorded', count: 2, totalCentimes: 500000 });
    expect(Number.isInteger(bmce.rows[0]!.totalCentimes)).toBe(true);
  });

  it('keeps the rights of instruments.list; an unknown key is refused', async () => {
    expect(await call('instruments.totals', tok('ventes'), { direction: 'out' })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect((await call('instruments.totals', tok('ventes'), { statuses: ['recorded'] })).status).toBe(400);
    expect((await data<Totals>('instruments.totals', tok('achats'), { direction: 'out' })).rows.every((r) => r.count === 0)).toBe(true);
  });
});

describe('instruments.alerts issuedFollowup', () => {
  it('is carried for supplier_payments.view, empty here, and null without it', async () => {
    const out = await data<{ issuedFollowup: { inCirculation: { count: number }; dueSoon: { items: unknown[] }; cashedThisMonth: { count: number } } | null }>(
      'instruments.alerts',
      tok('achats'),
    );
    expect(out.issuedFollowup).toMatchObject({ inCirculation: { count: 0 }, dueSoon: { items: [] }, cashedThisMonth: { count: 0 } });
    const ventes = await data<{ issuedFollowup: unknown }>('instruments.alerts', tok('ventes'));
    expect(ventes.issuedFollowup ?? null).toBeNull();
  });
});
