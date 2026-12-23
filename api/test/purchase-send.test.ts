// Real tenant, permission, PDF and outbox handling. No external delivery from the test process.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { recordingMailer } from '../src/mail/mailer.js';
import { PurchaseSendPrepared } from '@erp/contract';
import { purchasePdfDoc, type PoHeader } from '../src/pdf/routes.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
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
type Res = { status: number; body: { data?: Record<string, unknown>; code?: string } };
async function op(name: string, token: string, payload: object = {}): Promise<Res> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Res['body'] };
}
const sql = <T>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T & Record<string, unknown>>(text, params));
const mailer = recordingMailer(true);
const deliver = mailer.send.bind(mailer);
let failure: string | null = null;
mailer.send = async (m) => {
  if (failure) throw new Error(failure);
  await deliver(m);
};
const base = '/v1/purchases/send-document';
const dest = 'supplier@example.test';
const prepare = (id: string, kind = 'rfq', role: Role = 'achats') =>
  app.inject({ method: 'POST', url: base + '/prepare', headers: bearer(tok(L, role)), payload: { kind, id } });
const send = (id: string, patch: object = {}, role: Role = 'achats') =>
  app.inject({ method: 'POST', url: base, headers: bearer(tok(L, role)), payload: {
    id, kind: 'rfq', language: 'fr', message: 'Demande TEST', to: dest, clientEventId: randomUUID(), ...patch,
  } });
const companyEmail = (v: string | null) => sql('UPDATE company_legal_details SET email=$2 WHERE company_id=$1', [L.co.companyId, v]);
const get = async (id: string) => (await op('purchase_orders.get', tok(L, 'achats'), { purchaseOrderId: id })).body.data!;
async function draft(): Promise<string> {
  const res = await op('purchase_orders.create', tok(L, 'achats'), {
    clientEventId: randomUUID(), supplierId: L.p.supplier,
    lines: [{ itemId: L.cat.wood, unitId: L.cat.piece, qty: 10, lineTotalCentimes: 12000, vatCentimes: 2000 }],
  });
  expect(res.status).toBe(200);
  return res.body.data!.id as string;
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'TEST Message fournisseur', { live: true });
  await companyEmail('buyer@example.test');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions), mailer });
  await app.ready();
}, 180_000);
afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('supplier mail', () => {
  it('requires the buyer permission and only accepts a single address and a sendable kind', async () => {
    const id = await draft();
    expect((await prepare(id, 'rfq', 'magasin')).statusCode).toBe(403);
    expect((await send(id, {}, 'magasin')).statusCode).toBe(403);
    expect((await send(id, { kind: 'purchase_order' })).statusCode).toBe(409);
    expect((await send(id, { to: 'one@example.test,two@example.test' })).statusCode).toBe(400);
    expect((await send(id, { message: '  ' })).statusCode).toBe(400);
    await companyEmail(null);
    try {
      expect((await send(id)).json()).toEqual({ code: 'company_email_missing' });
    } finally {
      await companyEmail('buyer@example.test');
    }
    expect(mailer.sent).toHaveLength(0);
    expect(await get(id)).toMatchObject({ status: 'draft', rfqSentAt: null, number: null });
  });

  it('previews, sends a price-free RFQ once, then emails the confirmed order in Arabic without changing it', async () => {
    const id = await draft();
    const preview = await prepare(id);
    expect(preview.statusCode).toBe(200);
    const data = PurchaseSendPrepared.parse(preview.json());
    expect(data).toMatchObject({ id, kind: 'rfq', companyEmail: 'buyer@example.test', supplierEmail: null, lastSentAt: null, displayNumber: null });
    expect(mailer.sent).toHaveLength(0);
    const po = await get(id) as unknown as PoHeader;
    const legal = { companyName: 'TEST', company: null, supplier: null };
    const rfq = purchasePdfDoc('rfq', po, legal, 'ar');
    expect(rfq.title).toBe('طلب عرض سعر');
    expect(rfq.lines).toEqual(po.lines.map(l => ({ description: l.itemName, qty: l.qty })));
    expect(rfq.totals).toBeNull();
    const toSend = async () => {
      const counts = (await op('purchase_orders.kpis', tok(L, 'achats'))).body.data!;
      const list = (await op('purchase_orders.list', tok(L, 'achats'), { filters: ['to_send'] })).body.data!;
      expect(list.total).toBe(counts.toSend);
      return counts.toSend as number;
    };
    const initial = await toSend();
    const attempts = await Promise.all([send(id), send(id)]);
    expect(attempts.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect(attempts.find(r => r.statusCode === 409)!.json()).toEqual({ code: 'send_in_progress' });
    expect(attempts.find(r => r.statusCode === 200)!.json()).toMatchObject({ recorded: true });
    expect(mailer.sent).toHaveLength(1);
    const m = mailer.sent[0]!;
    expect(m).toMatchObject({ to: dest, replyTo: 'buyer@example.test', text: 'Demande TEST', fromName: data.companyName + ' via Mosaid' });
    expect(m.subject).toBe('Demande de prix — ' + data.companyName);
    expect(m.attachments![0]!.name).toBe('Demande-de-prix.pdf');
    expect(Buffer.from(m.attachments![0]!.content, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    expect(await get(id)).toMatchObject({ status: 'draft', number: null, rfqSentAt: expect.any(String) });
    expect(await toSend()).toBe(initial - 1);
    expect((await prepare(id)).json()).toMatchObject({ supplierEmail: null, lastSentAt: expect.any(String) });
    expect((await op('purchase_orders.send', tok(L, 'achats'), { purchaseOrderId: id, clientEventId: randomUUID() })).status).toBe(200);
    const confirmed = await get(id);
    expect(confirmed.status).toBe('sent');
    expect(confirmed.displayNumber).toMatch(/^BCF-/);
    expect((await prepare(id)).statusCode).toBe(409);
    const order = PurchaseSendPrepared.parse((await prepare(id, 'purchase_order')).json());
    expect(order.displayNumber).toBe(confirmed.displayNumber);
    expect(order.lastSentAt).toBeNull();
    const orderDoc = purchasePdfDoc('purchase_order', confirmed as unknown as PoHeader, legal, 'ar');
    expect(orderDoc.title).toBe('أمر شراء');
    expect(orderDoc.totals).toEqual({ ht: 10000, vat: 2000, ttc: 12000 });
    const sent = await send(id, { language: 'ar', kind: 'purchase_order', message: 'يرجى تأكيد الاستلام', to: 'edited@example.test' });
    expect(sent.statusCode).toBe(200);
    expect(sent.json()).toMatchObject({ recorded: true });
    const last = mailer.sent.at(-1)!;
    expect(last.subject).toBe('أمر شراء ' + confirmed.displayNumber + ' — ' + data.companyName);
    expect(last.to).toBe('edited@example.test');
    expect(last.attachments![0]!.name).toBe(order.displayNumber + '.pdf');
    expect(Buffer.from(last.attachments![0]!.content, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    expect(await get(id)).toEqual(confirmed);
    expect((await sql('SELECT id FROM record_notes WHERE record_id=$1 AND kind=$2', [id, 'note']))).toHaveLength(2);
  });

  it('a draft order changed since the buyer read it (1608): refused, nothing leaves; the latest version goes, and so does a page that sends no revision', async () => {
    const id = await draft();
    const revision = async () => (await op('purchase_orders.get', tok(L, 'achats'), { purchaseOrderId: id, withRevision: true })).body.data!.revision;
    const read = await revision();
    const change = await op('purchase_orders.update', tok(L, 'admin'), {
      clientEventId: randomUUID(), purchaseOrderId: id, lines: [{ itemId: L.cat.wood, unitId: L.cat.piece, qty: 12, unitPriceCentimes: 1000, vatRateBp: 2000 }],
    });
    expect(change.status).toBe(200);
    const before = mailer.sent.length;
    const late = await send(id, { expectedRevision: read });
    expect({ status: late.statusCode, body: late.json() }).toEqual({ status: 409, body: { code: 'draft_changed' } });
    expect(mailer.sent).toHaveLength(before);
    expect((await get(id)).rfqSentAt).toBeNull();
    expect((await send(id, { expectedRevision: await revision() })).statusCode).toBe(200);
    expect(mailer.sent).toHaveLength(before + 1);
    expect((await send(await draft())).statusCode).toBe(200);
  });

  it('preserves a draft on a provider refusal and permits an explicit retry with a new event', async () => {
    const id = await draft();
    const before = mailer.sent.length;
    failure = 'mail_send_status:503';
    try {
      expect((await send(id)).json()).toEqual({ code: 'mail_send_failed' });
    } finally {
      failure = null;
    }
    expect(mailer.sent).toHaveLength(before);
    expect(await get(id)).toMatchObject({ rfqSentAt: null, status: 'draft' });
    expect((await send(id, { saveToSupplier: true }, 'owner')).statusCode).toBe(200);
    expect((await prepare(id)).json()).toMatchObject({ supplierEmail: dest });
    expect(mailer.sent).toHaveLength(before + 1);
  });

  it('does not retry an uncertain delivery or mark the RFQ as sent', async () => {
    const id = await draft();
    failure = 'network_failure';
    try {
      expect((await send(id)).statusCode).toBe(502);
    } finally {
      failure = null;
    }
    expect((await send(id)).json()).toEqual({ code: 'send_in_progress' });
    expect(await get(id)).toMatchObject({ rfqSentAt: null, status: 'draft' });
  });
});
