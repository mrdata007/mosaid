// Wholesale G3 (0165, warn only) through the API: customers.exposure / credit_check / credit_colour,
// customers.set_credit (credit.manage, fresh PIN, replay-safe), company.set_credit_warn_pct, and
// customers.update refusing the credit keys. Company with prices INCLUDING VAT: amounts are TTC.
// Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, seedInvoicing, serviceLine, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

const DH = 100;
let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let K = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'> & { fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: c.fresh ? new Date() : new Date(Date.now() - 61 * 60_000) } : null;
};
const tok = (c: InvoicingCo, role: Role, fresh = true) => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false, fresh });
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

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Grossiste Crédit API');
  B = await seedInvoicing(t, 'Grossiste Voisin API');
  K = L.p.customer;
  // one open invoice of 60 000 DH TTC
  const inv = (
    await t.asUser(L.as('office'), (q) =>
      q<{ v: string }>('SELECT app.create_invoice($1, $2::jsonb, NULL, NULL)::text AS v', [K, JSON.stringify([serviceLine(60_000 * DH)])]),
    )
  )[0]!.v;
  await approveInvoiceText(t, L, inv);
  await t.asUser(L.as('office'), (q) => q('SELECT app.post_invoice($1, $2)', [inv, L.cat.warehouse]));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('G3 credit, warn only', () => {
  it('no limit: exposure figures, green, no warning', async () => {
    expect(await data('customers.exposure', tok(L, 'ventes'), { customerId: K })).toEqual({
      customerId: K,
      creditLimitCentimes: null,
      maxOverdueDays: null,
      warnPct: 80,
      invoicesOpenCentimes: 60_000 * DH,
      pendingInstrumentsCentimes: 0,
      onAccountCentimes: 0,
      receivableCentimes: 60_000 * DH,
      deliveredNotInvoicedCentimes: 0,
      openOrdersCentimes: 0,
      exposureCentimes: 60_000 * DH,
      oldestOverdueDays: null,
      bouncedCount: 0,
      bouncedCentimes: 0,
      bouncedUnsettled: false,
      colour: 'green',
    });
    expect(await data('customers.credit_check', tok(L, 'ventes'), { customerId: K, extraCentimes: 1_000_000 * DH })).toMatchObject({
      warn: false,
      overLimit: false,
    });
  });

  it('customers.set_credit: credit.manage, replay returns the first answer; no limit -> 100 000 DH is a lowering: no PIN (2026-12-04)', async () => {
    const body = { clientEventId: randomUUID(), customerId: K, creditLimitCentimes: 100_000 * DH, maxOverdueDays: null };
    expect(await call('customers.set_credit', tok(L, 'ventes'), body)).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await call('customers.set_credit', tok(L, 'finance', false), body)).toEqual({ status: 200, body: { data: { id: K } } });
    expect(await call('customers.set_credit', tok(L, 'finance'), body)).toEqual({ status: 200, body: { data: { id: K } } });
    expect(await call('customers.set_credit', tok(L, 'finance'), body)).toEqual({ status: 200, body: { data: { id: K } } });
    expect(await call('customers.set_credit', tok(L, 'finance'), { ...body, creditLimitCentimes: 1 })).toEqual({
      status: 400,
      body: { code: 'invalid_event' },
    });
    expect(await call('customers.set_credit', tok(B, 'owner'), { ...body, clientEventId: randomUUID() })).toEqual({
      status: 404,
      body: { code: 'not_found' },
    });
  });

  it('the warning: 40 000 more is exactly the limit (not over), one centime more is over; the warning % sets orange', async () => {
    expect(await data('customers.credit_check', tok(L, 'ventes'), { customerId: K, extraCentimes: 40_000 * DH })).toMatchObject({
      exposureCentimes: 60_000 * DH,
      totalAfterCentimes: 100_000 * DH,
      overLimit: false,
      warn: false,
      colour: 'orange',
    });
    expect(await data('customers.credit_check', tok(L, 'ventes'), { customerId: K, extraCentimes: 40_000 * DH + 1 })).toMatchObject({
      overLimit: true,
      warn: true,
      colour: 'red',
    });
    // 60 % of the limit: green until the warning % is lowered to 50
    expect(await data('customers.credit_colour', tok(L, 'checker'), { customerId: K })).toEqual({ colour: 'green' });
    expect(await call('company.set_credit_warn_pct', tok(L, 'ventes'), { pct: 50 })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    // PIN reduction 2026-12-04: a colour threshold, no PIN
    expect(await call('company.set_credit_warn_pct', tok(L, 'finance', false), { pct: 50 })).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(await call('company.set_credit_warn_pct', tok(L, 'finance'), { pct: 50 })).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(await data('customers.credit_colour', tok(L, 'checker'), { customerId: K })).toEqual({ colour: 'orange' });
    expect((await call('company.set_credit_warn_pct', tok(L, 'finance'), { pct: 0 })).status).toBe(400);
  });

  it('rights: exposure needs payments.view, the colour sales.view; other company -> 404', async () => {
    expect(await call('customers.exposure', tok(L, 'checker'), { customerId: K })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await call('customers.credit_colour', tok(L, 'rep'), { customerId: K })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await call('customers.exposure', tok(B, 'owner'), { customerId: K })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect(await call('customers.credit_check', tok(L, 'ventes'), { customerId: K, extraCentimes: -1 })).toMatchObject({ status: 400 });
  });

  it('customers.update cannot carry the credit keys (the contract and the database both refuse)', async () => {
    expect(await call('customers.update', tok(L, 'owner'), { customerId: K, fields: { creditLimitCentimes: 1 } })).toEqual({
      status: 400,
      body: { code: 'invalid_input' },
    });
    expect(await data<{ creditLimitCentimes: number }>('customers.exposure', tok(L, 'owner'), { customerId: K })).toMatchObject({
      creditLimitCentimes: 100_000 * DH,
    });
  });
});
