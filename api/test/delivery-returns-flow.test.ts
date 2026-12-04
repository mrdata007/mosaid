// Bon de retour (G6, 0168) through the API: delivery_returns.create / get / update / post (step-up,
// replay-safe) / cancel / list, deliveries.get returned quantities per line, the invoice from the note
// net of the return, over_returned (400), return_invoiced (409), company wall, read-only company, PDF.
// Test values only.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
let dir: string;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  return { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) };
};
const tok = (c: InvoicingCo, role: Role, fresh = true): string => {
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

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Grossiste Retour');
  B = await seedInvoicing(t, 'Grossiste Voisin');
  await t.asUser(L.as('owner'), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 100, 3800000, 'test', NULL)`, [L.chair, L.cat.warehouse]));
  pool = poolFor(t, 4);
  dir = mkdtempSync(join(tmpdir(), 'erp-br-'));
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir }), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** An order of `qty` chairs and a posted note of all of it (through the API); the note line id. */
async function delivered(qty: number): Promise<{ order: string; dn: string; line: string }> {
  const order = (
    await t.asUser(L.as('ventes'), (q) =>
      q<{ v: string }>('SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
        L.p.customer,
        JSON.stringify([{ item_id: L.chair, qty, unit_price_centimes: 40000, vat_rate_bp: 2000 }]),
      ]),
    )
  )[0]!.v;
  const ol = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1', [order])))[0]!.id;
  const k = tok(L, 'ventes');
  const { id: dn } = await data<{ id: string }>('deliveries.create', k, {
    clientEventId: randomUUID(),
    customerId: L.p.customer,
    salesOrderId: order,
    locationId: L.cat.warehouse,
    lines: [{ itemId: L.chair, qty, salesOrderLineId: ol }],
  });
  await data('deliveries.post', k, { clientEventId: randomUUID(), deliveryNoteId: dn });
  const got = await data<{ lines: { id: string }[] }>('deliveries.get', k, { deliveryNoteId: dn });
  return { order, dn, line: got.lines[0]!.id };
}

describe('bon de retour through the API', () => {
  it('note of 10, return 3: create, update, post (PIN), deliveries.get shows it, the invoice from the note is 7', async () => {
    const k = tok(L, 'ventes');
    const d = await delivered(10);
    expect(await data('deliveries.get', k, { deliveryNoteId: d.dn })).toMatchObject({
      lines: [{ id: d.line, qty: '10.000', returnedQty: '0.000', draftReturnQty: '0.000' }],
      returns: [],
    });
    const ev = randomUUID();
    const body = { clientEventId: ev, deliveryNoteId: d.dn, reason: 'refus', lines: [{ deliveryNoteLineId: d.line, qty: 2 }] };
    const { id } = await data<{ id: string }>('delivery_returns.create', k, body);
    expect(await data('delivery_returns.create', k, body)).toEqual({ id }); // replay
    expect(await data('delivery_returns.update', k, { deliveryReturnId: id, reason: 'abime', note: 'Cartons écrasés', lines: [{ deliveryNoteLineId: d.line, qty: 3 }] })).toEqual({
      ok: true,
    });
    expect(await data('delivery_returns.get', k, { deliveryReturnId: id })).toMatchObject({
      id,
      status: 'draft',
      displayNumber: null,
      reason: 'abime',
      note: 'Cartons écrasés',
      deliveryNoteId: d.dn,
      deliveryNoteNumber: expect.stringMatching(/^BL-\d{4}-\d{4,}$/),
      customerName: expect.any(String),
      locationId: L.cat.warehouse,
      lines: [{ position: 1, deliveryNoteLineId: d.line, itemId: L.chair, qty: '3.000', returnTo: 'stock', batchId: null, deliveredQty: '10.000', returnedQty: '0.000' }],
    });
    expect(await data('deliveries.get', k, { deliveryNoteId: d.dn })).toMatchObject({ lines: [{ returnedQty: '0.000', draftReturnQty: '3.000' }] });

    // step-up: a PIN older than the window -> 401 pin_required
    expect(await call('delivery_returns.post', tok(L, 'ventes', false), { clientEventId: randomUUID(), deliveryReturnId: id })).toEqual({
      status: 401,
      body: { code: 'pin_required' },
    });
    const pev = randomUUID();
    const { number } = await data<{ number: number }>('delivery_returns.post', k, { clientEventId: pev, deliveryReturnId: id });
    expect(await data('delivery_returns.post', k, { clientEventId: pev, deliveryReturnId: id })).toEqual({ number }); // replay
    const year = (await dbYearMonth(t)).y;
    const display = `BR-${year}-${String(number).padStart(4, '0')}`;
    expect(await data('delivery_returns.get', k, { deliveryReturnId: id })).toMatchObject({ status: 'posted', displayNumber: display, lines: [{ returnedQty: '3.000' }] });
    expect(await data('deliveries.get', k, { deliveryNoteId: d.dn })).toMatchObject({
      toInvoice: true,
      lines: [{ returnedQty: '3.000', draftReturnQty: '0.000' }],
      returns: [{ id, displayNumber: display, status: 'posted' }],
    });

    const list = await data<{ rows: { id: string; displayNumber: string | null }[]; total: number }>('delivery_returns.list', k, {
      search: { field: 'number', text: display },
    });
    expect(list.rows.map((r) => r.id)).toEqual([id]);
    const groups = await data<{ groups: { key: string; count: number }[] }>('delivery_returns.list', k, { filters: ['posted'], groupBy: 'reason' });
    expect(groups.groups.find((g) => g.key === 'abime')?.count).toBeGreaterThanOrEqual(1);

    const { id: inv } = await data<{ id: string }>('invoices.create_from_deliveries', k, { clientEventId: randomUUID(), deliveryNoteIds: [d.dn] });
    expect(await data('invoices.get', k, { invoiceId: inv })).toMatchObject({ lines: [{ qty: '7.000' }] });

    // after the invoice: a return is refused (use a credit note)
    const { id: late } = await data<{ id: string }>('delivery_returns.create', k, {
      clientEventId: randomUUID(),
      deliveryNoteId: d.dn,
      reason: 'erreur',
      lines: [{ deliveryNoteLineId: d.line, qty: 1 }],
    });
    expect(await call('delivery_returns.post', k, { clientEventId: randomUUID(), deliveryReturnId: late })).toEqual({ status: 409, body: { code: 'return_invoiced' } });
    expect(await data('delivery_returns.cancel', k, { clientEventId: randomUUID(), deliveryReturnId: late })).toEqual({ ok: true });
    expect(await call('delivery_returns.cancel', k, { clientEventId: randomUUID(), deliveryReturnId: id })).toEqual({ status: 409, body: { code: 'invalid_transition' } });
  });

  it('over-return -> 400 over_returned; a line of another note -> 400 invalid_event', async () => {
    const k = tok(L, 'ventes');
    const d = await delivered(2);
    const e = await delivered(1);
    const mk = (line: string, qty: number) =>
      call('delivery_returns.create', k, { clientEventId: randomUUID(), deliveryNoteId: d.dn, reason: 'refus', lines: [{ deliveryNoteLineId: line, qty }] });
    expect(await mk(d.line, 3)).toEqual({ status: 400, body: { code: 'over_returned' } });
    expect(await mk(e.line, 1)).toEqual({ status: 400, body: { code: 'invalid_event' } });
    expect((await call('delivery_returns.create', k, { clientEventId: randomUUID(), deliveryNoteId: d.dn, reason: 'colère', lines: [{ deliveryNoteLineId: d.line, qty: 1 }] })).status).toBe(400);
  });

  it('PDF: Bon de retour with its BR number and the BL it comes from, quantities only', async () => {
    const k = tok(L, 'ventes');
    const d = await delivered(4);
    const { id } = await data<{ id: string }>('delivery_returns.create', k, {
      clientEventId: randomUUID(),
      deliveryNoteId: d.dn,
      reason: 'perime',
      lines: [{ deliveryNoteLineId: d.line, qty: 1, returnTo: 'damaged' }],
    });
    await data('delivery_returns.post', k, { clientEventId: randomUUID(), deliveryReturnId: id });
    const r = await app.inject({ method: 'POST', url: `/v1/documents/delivery_return/${id}/pdf`, headers: bearer(k) });
    expect(r.statusCode).toBe(200);
    const { fileId } = r.json() as { fileId: string };
    const f = await app.inject({ method: 'GET', url: `/v1/files/${fileId}`, headers: bearer(k) });
    expect(f.statusCode).toBe(200);
    expect(f.rawPayload.subarray(0, 4).toString('latin1')).toBe('%PDF');
    expect((await app.inject({ method: 'POST', url: `/v1/documents/delivery_return/${id}/pdf`, headers: bearer(tok(B, 'owner')) })).statusCode).toBe(404);
  });

  it('company wall and rights: another company gets null / 404; checker reads, cannot write (403)', async () => {
    const k = tok(L, 'ventes');
    const d = await delivered(2);
    const { id } = await data<{ id: string }>('delivery_returns.create', k, {
      clientEventId: randomUUID(),
      deliveryNoteId: d.dn,
      reason: 'refus',
      lines: [{ deliveryNoteLineId: d.line, qty: 1 }],
    });
    const b = tok(B, 'owner');
    expect(await data('delivery_returns.get', b, { deliveryReturnId: id })).toBeNull();
    expect((await data<{ total: number }>('delivery_returns.list', b)).total).toBe(0);
    expect(await call('delivery_returns.post', b, { clientEventId: randomUUID(), deliveryReturnId: id })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect(
      await call('delivery_returns.create', b, { clientEventId: randomUUID(), deliveryNoteId: d.dn, reason: 'refus', lines: [{ deliveryNoteLineId: d.line, qty: 1 }] }),
    ).toEqual({ status: 404, body: { code: 'not_found' } });
    const checker = tok(L, 'checker');
    expect((await data<{ id: string }>('delivery_returns.get', checker, { deliveryReturnId: id })).id).toBe(id);
    expect((await call('delivery_returns.post', checker, { clientEventId: randomUUID(), deliveryReturnId: id })).status).toBe(403);
    expect((await call('delivery_returns.cancel', checker, { clientEventId: randomUUID(), deliveryReturnId: id })).status).toBe(403);
  });

  it('read-only company (trial ended): reads answer, every bon de retour write -> 403 account_read_only', async () => {
    const k = tok(L, 'owner');
    const d = await delivered(2);
    const { id } = await data<{ id: string }>('delivery_returns.create', k, {
      clientEventId: randomUUID(),
      deliveryNoteId: d.dn,
      reason: 'refus',
      lines: [{ deliveryNoteLineId: d.line, qty: 1 }],
    });
    const setEnd = (days: number) =>
      t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1`, [L.co.companyId, days]));
    const writes: [string, object][] = [
      ['delivery_returns.create', { clientEventId: randomUUID(), deliveryNoteId: d.dn, reason: 'refus', lines: [{ deliveryNoteLineId: d.line, qty: 1 }] }],
      ['delivery_returns.update', { deliveryReturnId: id, reason: 'erreur', lines: [{ deliveryNoteLineId: d.line, qty: 1 }] }],
      ['delivery_returns.post', { clientEventId: randomUUID(), deliveryReturnId: id }],
      ['delivery_returns.cancel', { clientEventId: randomUUID(), deliveryReturnId: id }],
    ];
    try {
      await setEnd(-5);
      expect((await call('delivery_returns.list', k)).status).toBe(200);
      expect((await call('delivery_returns.get', k, { deliveryReturnId: id })).status).toBe(200);
      for (const [name, body] of writes) {
        expect([name, await call(name, k, body)]).toEqual([name, { status: 403, body: { code: 'account_read_only' } }]);
      }
    } finally {
      await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'active' WHERE id = $1`, [L.co.companyId]));
    }
    expect(await data('delivery_returns.get', k, { deliveryReturnId: id })).toMatchObject({ status: 'draft', reason: 'refus' });
  });
});
