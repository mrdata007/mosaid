// 1608 through the API: the five drafts give their revision when asked, take it back on the save and on the commit, and refuse an
// old one with 409 draft_changed. A page opened before the update, Mosaid IA and the connector send none: same answers as before.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { DRAFTS } from '../../db/test/fixtures/drafts.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let c: InvoicingCo;
let other: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const s = contexts.get(token);
  return s ? { ...s, pinVerifiedAt: new Date() } : null;
};
type Res = { status: number; body: { data?: Record<string, unknown> | null; code?: string } };
async function op(co: InvoicingCo, role: Role, name: string, payload: object): Promise<Res> {
  const k = `${co.co.companyId}.${role}`;
  contexts.set(k, { userId: co.co.userIds[role], companyId: co.co.companyId, deviceId: co.co.deviceId, isShop: false });
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(k), payload });
  return { status: res.statusCode, body: res.json() as Res['body'] };
}

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Atelier API');
  other = await seedInvoicing(t, 'Autre API');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

const service = (n: number) => [{ description: 'Pose', qty: 1, unitPriceCentimes: n * 1000, vatRateBp: 2000 }];
const wood = (n: number) => [{ itemId: c.cat.wood, unitId: c.cat.piece, qty: n }];
/** The ops of each draft: key = the record's id in their input; `body` = a save's content; `event` = the commit takes a clientEventId. */
const OPS: Record<string, { get: string; save: string; commit: string; key: string; body: (n: number) => object; event: boolean }> = {
  quote: { get: 'quotes.get', save: 'quotes.update', commit: 'quotes.confirm', key: 'quoteId', body: (n) => ({ lines: service(n) }), event: false },
  invoice: { get: 'invoices.get', save: 'invoices.update', commit: 'invoices.post', key: 'invoiceId', body: (n) => ({ lines: service(n) }), event: false },
  bill: {
    get: 'bills.get', save: 'bills.update', commit: 'bills.confirm', key: 'billId', event: true,
    body: (n) => ({ header: { totalCentimes: n * 1200, vatCentimes: n * 200 }, lines: [{ description: 'Transport', lineTotalCentimes: n * 1200, vatCentimes: n * 200, vatRateBp: 2000 }] }),
  },
  purchase_order: {
    get: 'purchase_orders.get', save: 'purchase_orders.update', commit: 'purchase_orders.send', key: 'purchaseOrderId', event: true,
    body: (n) => ({ lines: wood(n).map((l) => ({ ...l, unitPriceCentimes: 1000, vatRateBp: 2000 })) }),
  },
  receipt: {
    get: 'receipts.get', save: 'receipts.update', commit: 'receipts.post', key: 'receiptId', event: true,
    body: (n) => ({ lines: wood(n).map((l) => ({ ...l, lineTotalCentimes: n * 1200, vatCentimes: n * 200 })) }),
  },
};

describe.each(DRAFTS.map((d) => [d.kind, d, OPS[d.kind]!] as const))('%s', (_kind, d, o) => {
  const [first, second] = d.editors;
  const get = (id: string, co = c, role: Role = 'admin', extra: object = { withRevision: true }) => op(co, role, o.get, { [o.key]: id, ...extra });
  const save = (id: string, n: number, extra: object = {}, role: Role = first, co = c) =>
    op(co, role, o.save, { [o.key]: id, ...o.body(n), clientEventId: randomUUID(), ...extra });
  const commit = (id: string, extra: object = {}, role: Role = d.committer, co = c) =>
    op(co, role, o.commit, { [o.key]: id, ...(o.event ? { clientEventId: randomUUID() } : {}), ...extra });
  const revisionOf = async (id: string) => (await get(id)).body.data!.revision as string;

  it('an old copy is refused on the save and on the commit; the reader of the latest one goes on', async () => {
    const id = await d.make(t, c);
    const rev = await revisionOf(id);
    const mine = await save(id, 5, { expectedRevision: rev });
    expect(mine).toMatchObject({ status: 200, body: { data: { ok: true } } });
    const next = mine.body.data!.revision;
    expect(next).toBe(await revisionOf(id));

    expect(await save(id, 9, { expectedRevision: rev }, second)).toEqual({ status: 409, body: { code: 'draft_changed' } });
    expect(await commit(id, { expectedRevision: rev })).toEqual({ status: 409, body: { code: 'draft_changed' } });
    expect(await revisionOf(id)).toBe(next);

    expect((await commit(id, { expectedRevision: next })).status).toBe(200);
    // decided: no revision any more, even asked for
    expect((await get(id)).body.data).not.toHaveProperty('revision');
  });

  it('a page from before the update: no key it does not know, and its save and commit still go through', async () => {
    const id = await d.make(t, c);
    expect((await get(id, c, 'admin', {})).body.data).not.toHaveProperty('revision');
    const event = o.event ? { clientEventId: randomUUID() } : {};
    expect(await op(c, first, o.save, { [o.key]: id, ...o.body(5), ...event })).toEqual({ status: 200, body: { data: { ok: true } } });
    expect((await commit(id)).status).toBe(200);
  });

  it('the same request twice: the same yes, written once', async () => {
    const id = await d.make(t, c);
    const again = { expectedRevision: await revisionOf(id), clientEventId: randomUUID() };
    const one = await save(id, 5, again);
    expect(await save(id, 5, again)).toEqual({ status: 200, body: { data: { ok: true, revision: one.body.data!.revision } } });
    expect(await revisionOf(id)).toBe(one.body.data!.revision);
  });

  it('another company: 404; without the right: 403; whatever revision is sent', async () => {
    const id = await d.make(t, c);
    const rev = await revisionOf(id);
    expect((await get(id, other)).body.data).toBeNull();
    for (const expectedRevision of [rev, 'f'.repeat(64)]) {
      expect(await save(id, 5, { expectedRevision }, 'admin', other)).toEqual({ status: 404, body: { code: 'not_found' } });
      expect(await commit(id, { expectedRevision }, 'admin', other)).toEqual({ status: 404, body: { code: 'not_found' } });
      expect(await save(id, 5, { expectedRevision }, d.stranger)).toEqual({ status: 403, body: { code: 'forbidden_role' } });
      expect(await commit(id, { expectedRevision }, d.stranger)).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    }
    expect(await get(id, c, d.stranger)).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await revisionOf(id)).toBe(rev);
  });
});

it('a quote is not marked as sent, nor confirmed with only an event id, from an old copy', async () => {
  const id = await DRAFTS[0]!.make(t, c);
  const rev = (await op(c, 'ventes', 'quotes.get', { quoteId: id, withRevision: true })).body.data!.revision;
  await op(c, 'admin', 'quotes.update', { quoteId: id, lines: service(5) });
  expect(await op(c, 'ventes', 'quotes.send', { quoteId: id, expectedRevision: rev })).toEqual({ status: 409, body: { code: 'draft_changed' } });
  // Mosaid IA's own call (1541) keeps its word, and an event without what was read stays refused
  expect(await op(c, 'ventes', 'quotes.confirm', { quoteId: id, clientEventId: randomUUID(), expectedRevision: rev })).toEqual({ status: 409, body: { code: 'value_changed' } });
  expect(await op(c, 'ventes', 'quotes.confirm', { quoteId: id, clientEventId: randomUUID() })).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
});

it('a sales rep\'s phone does not overwrite what the office changed', async () => {
  await t.asUser(c.as('owner'), (q) => q('SELECT app.set_customer_salesperson($1, $2)', [c.p.customer, c.co.userIds.rep]));
  await t.asUser(c.as('owner'), (q) => q('SELECT app.save_item($1::jsonb)', [JSON.stringify({ id: c.chair, sale_price_centimes: 50000, sale_vat_rate_bp: 2000 })]));
  const deviceAt = new Date().toISOString();
  const lines = (qty: number) => [{ itemId: c.chair, qty, unitPriceCentimes: 50000, vatRateBp: 2000 }];
  const made = await op(c, 'rep', 'rep.quote_create', { clientEventId: randomUUID(), customerId: c.p.customer, lines: lines(1), deviceAt });
  const quoteId = made.body.data!.id;
  const read = await op(c, 'rep', 'rep.quote_get', { quoteId, withRevision: true });
  const mine = await op(c, 'rep', 'rep.quote_update', { clientEventId: randomUUID(), quoteId, lines: lines(2), deviceAt, expectedRevision: read.body.data!.revision });
  expect(mine).toMatchObject({ status: 200, body: { data: { id: quoteId } } });
  expect((await op(c, 'ventes', 'quotes.update', { quoteId, lines: service(5) })).status).toBe(200);
  const late = { quoteId, lines: lines(3), deviceAt };
  expect(await op(c, 'rep', 'rep.quote_update', { ...late, clientEventId: randomUUID(), expectedRevision: mine.body.data!.revision })).toEqual({ status: 409, body: { code: 'draft_changed' } });
  // « Envoyer au bureau » from the old copy
  const submit = { quoteId, deviceAt };
  expect(await op(c, 'rep', 'rep.quote_submit', { ...submit, clientEventId: randomUUID(), expectedRevision: mine.body.data!.revision })).toEqual({ status: 409, body: { code: 'draft_changed' } });
  // a phone still on the page from before the update
  expect((await op(c, 'rep', 'rep.quote_get', { quoteId })).body.data).not.toHaveProperty('revision');
  expect(await op(c, 'rep', 'rep.quote_update', { ...late, clientEventId: randomUUID() })).toEqual({ status: 200, body: { data: { id: quoteId } } });
  expect(await op(c, 'rep', 'rep.quote_submit', { ...submit, clientEventId: randomUUID() })).toEqual({ status: 200, body: { data: { id: quoteId } } });
});
