// 1593 through the API, on the real database: credit_notes.post (5 000 DH TTC) and supplier_payments.record (10 000 DH)
// answer 401 pin_required above their threshold without a fresh PIN (the code the web client turns into the PIN dialog
// and one retry), pass with it, and pass at the threshold without it. The API's own database role (app_user, as
// setUserContext sets it) can no longer reach the two bodies that skip the gate. Gate mechanics: db/test/pin-gates.test.ts;
// the bodies' privileges: db/test/pin-gated-money-bodies.test.ts. Test values only.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, seedInvoicing, serviceLine, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import { inTransaction, setUserContext, type Session, type SessionResolver } from '../src/executor.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

type Pin = 'fresh' | 'stale' | 'none';
let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; pin: Pin }>();
const raw: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  const at = c.pin === 'fresh' ? new Date() : c.pin === 'stale' ? new Date(Date.now() - 61 * 60_000) : null;
  return { ...c.ctx, pinVerifiedAt: at };
};
const sessions = mirrorSessions(raw);
/** fresh: PIN typed now; stale: typed 61 minutes ago; none: never typed on this session. */
const tok = (role: Role, pin: Pin): string => {
  const k = `${L.co.companyId}.${role}.${pin}`;
  contexts.set(k, { ctx: { userId: L.co.userIds[role], companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: false }, pin });
  return k;
};

type Body = { data?: unknown; code?: string };
async function op(name: string, token: string, payload: object = {}): Promise<{ status: number; body: Body }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Body };
}
const status = (r: { status: number; body: Body }) => (r.status === 200 ? 200 : `${r.status} ${r.body.code}`);
const PIN = { status: 401, body: { code: 'pin_required' } };

/** A posted service invoice (HT `ht` centimes, 20 % VAT) and, through the API, a draft credit note of all of it. */
async function draftCreditNote(ht: number): Promise<string> {
  const office = L.as('office');
  const inv = (
    await t.asUser(office, (q) =>
      q<{ v: string }>('SELECT app.create_invoice($1, $2::jsonb, $3::date, $4::date)::text AS v', [
        L.p.customer, JSON.stringify([serviceLine(ht, 'Pose PIN')]), '2026-12-01', '2026-12-31',
      ]),
    )
  )[0]!.v;
  await approveInvoiceText(t, L, inv);
  await t.asUser(office, (q) => q('SELECT app.post_invoice($1, NULL)', [inv]));
  const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
  const r = await op('credit_notes.create', tok('office', 'none'), { clientEventId: randomUUID(), invoiceId: inv, lines: [{ invoiceLineId: line, qty: 1 }], date: '2026-12-02' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (r.body.data as { id: string }).id;
}
const statusOf = async (id: string) => (await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM invoices WHERE id = $1', [id])))[0]!.s;
const supplierPayment = (amountCentimes: number) => ({
  clientEventId: randomUUID(), supplierId: L.p.supplier, method: 'transfer', amountCentimes, paidOn: '2026-12-03', allocations: [],
});

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier Avoir PIN API', { live: true });
  await t.asAdmin(async (q) => {
    await q(`INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, false) ON CONFLICT DO NOTHING`,
      [L.co.deviceId, createHash('sha256').update(L.co.deviceId).digest('hex')]);
    await q('INSERT INTO auth.credentials (user_id) SELECT m.user_id FROM memberships m WHERE m.company_id = $1 ON CONFLICT DO NOTHING', [L.co.companyId]);
  });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('the registry: both ops are AMOUNT ops decided by the database (no executor stepUp)', () => {
  it('pinGate amount, stepUp false', () => {
    for (const name of ['credit_notes.post', 'supplier_payments.record']) {
      expect(REGISTRY.get(name)?.op.pinGate, name).toBe('amount');
      expect(REGISTRY.get(name)?.op.stepUp, name).toBe(false);
    }
  });
});

describe('credit_notes.post: 401 pin_required above 5 000 DH TTC without a fresh PIN', () => {
  it('none / stale -> 401 pin_required and still a draft; fresh -> posted', async () => {
    const cn = await draftCreditNote(1_000_000); // 12 000 DH TTC
    expect(await op('credit_notes.post', tok('office', 'none'), { clientEventId: randomUUID(), creditNoteId: cn })).toEqual(PIN);
    expect(await op('credit_notes.post', tok('office', 'stale'), { clientEventId: randomUUID(), creditNoteId: cn })).toEqual(PIN);
    expect(await statusOf(cn)).toBe('draft');
    expect(status(await op('credit_notes.post', tok('office', 'fresh'), { clientEventId: randomUUID(), creditNoteId: cn }))).toBe(200);
    expect(await statusOf(cn)).toBe('posted');
  });

  it('at or below 5 000 DH TTC no PIN is asked', async () => {
    const cn = await draftCreditNote(400_000); // 4 800 DH TTC
    expect(status(await op('credit_notes.post', tok('office', 'none'), { clientEventId: randomUUID(), creditNoteId: cn }))).toBe(200);
  });
});

describe('supplier_payments.record: 401 pin_required above 10 000 DH without a fresh PIN', () => {
  it('none -> 401; fresh -> recorded; at the threshold without a PIN -> recorded', async () => {
    await t.asAdmin((q) => q('DELETE FROM public.pin_free_totals WHERE company_id = $1', [L.co.companyId]));
    expect(await op('supplier_payments.record', tok('owner', 'none'), supplierPayment(1_000_001))).toEqual(PIN);
    expect(status(await op('supplier_payments.record', tok('owner', 'fresh'), supplierPayment(1_000_001)))).toBe(200);
    expect(status(await op('supplier_payments.record', tok('owner', 'none'), supplierPayment(1_000_000)))).toBe(200);
  });
});

describe('the API role cannot reach the ungated bodies', () => {
  it('as setUserContext binds a request (app_user, operator off): a direct body call -> permission denied, even with a fresh PIN', async () => {
    const cn = await draftCreditNote(1_000_000);
    const direct = (sql: string, params: unknown[]) =>
      inTransaction(pool, async (conn) => {
        await setUserContext(conn, { userId: L.co.userIds.owner, companyId: L.co.companyId, deviceId: L.co.deviceId, pinVerifiedAt: new Date(), isShop: false });
        await conn.query(sql, params);
      }).then(() => 'ok', (e: unknown) => String((e as Error).message));
    expect(await direct('SELECT app.post_credit_note($1)', [cn])).toMatch(/permission denied/i);
    expect(await direct(`SELECT app.record_supplier_payment($1, 'transfer', 5000000, '2026-12-03')`, [L.p.supplier])).toMatch(/permission denied/i);
    expect(await statusOf(cn)).toBe('draft');
  });
});
