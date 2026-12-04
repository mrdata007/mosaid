// FW1 (UX audit MOS-UX-004, migration 0946): invoices.next_number, the printed number a draft would get if confirmed
// now, shown on the confirmation sheet. A read: the counter is never taken or moved. sales.post only; a posted,
// cancelled or unknown document gives no number. Mock company only (no real legal data).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { dbYearMonth } from '../../db/test/fixtures/db-day.js';

let t: TestDb;
let co: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let year: number;
let customer: string;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (role: Role) => {
  const k = `${co.companyId}.${role}`;
  contexts.set(k, { userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId, isShop: false });
  return k;
};
async function raw(name: string, token: string, payload: object = {}): Promise<{ status: number; body: { data?: unknown; code?: string } }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() };
}
async function op<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await raw(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const draft = async (invoiceDate: string | null = null) =>
  (await op<{ id: string }>('invoices.create', tok('ventes'), { clientEventId: randomUUID(), customerId: customer, invoiceDate, lines: [{ description: 'Pose', qty: 1, unitPriceCentimes: 10000, vatRateBp: 2000 }] })).id;
const counter = async (docType: string, y: number) =>
  (await t.asAdmin((q) => q<{ n: number }>(`SELECT last_number AS n FROM public.document_counters WHERE company_id = $1 AND doc_type = $2 AND year = $3`, [co.companyId, docType, y])))[0]?.n ?? null;

beforeAll(async () => {
  t = await createTestDb();
  co = await seedCompany(t, 'FW1 Next Number Mock');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig({}), sessions: mirrorSessions(sessions) });
  await app.ready();
  year = (await dbYearMonth(t)).y;
  customer = (await op<{ id: string }>('customers.create', tok('owner'), { name: 'Client FW1', legal: { city: 'Rabat', paymentTermsDays: 30 } })).id;
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('invoices.next_number (0946)', () => {
  it('a first draft of the year -> number 1 in the company format; asking takes no number', async () => {
    const id = await draft();
    expect(await op('invoices.next_number', tok('ventes'), { invoiceId: id })).toEqual({ displayNumber: `FA-${year}-0001` });
    expect(await op('invoices.next_number', tok('ventes'), { invoiceId: id })).toEqual({ displayNumber: `FA-${year}-0001` });
    expect(await counter('sales_invoice', year)).toBeNull();
  });

  it('follows the counter of the year of the draft date (else today)', async () => {
    await t.asAdmin((q) => q(`INSERT INTO public.document_counters (company_id, doc_type, year, last_number) VALUES ($1, 'sales_invoice', $2, 6)`, [co.companyId, year]));
    expect(await op('invoices.next_number', tok('ventes'), { invoiceId: await draft() })).toEqual({ displayNumber: `FA-${year}-0007` });
    expect(await op('invoices.next_number', tok('ventes'), { invoiceId: await draft(`${year - 1}-12-31`) })).toEqual({ displayNumber: `FA-${year - 1}-0001` });
    expect(await counter('sales_invoice', year)).toBe(6);
  });

  it('a cancelled draft gives no number; an unknown id is not found', async () => {
    const id = await draft();
    await op('invoices.cancel_draft', tok('ventes'), { invoiceId: id });
    expect(await op('invoices.next_number', tok('ventes'), { invoiceId: id })).toEqual({ displayNumber: null });
    expect((await raw('invoices.next_number', tok('ventes'), { invoiceId: randomUUID() })).status).toBe(404);
  });

  it('needs sales.post', async () => {
    const id = await draft();
    const r = await raw('invoices.next_number', tok('rh'), { invoiceId: id });
    expect([r.status, r.body.code]).toEqual([403, 'forbidden_role']);
  });
});
