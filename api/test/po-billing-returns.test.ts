// PR #63 review S1 (STK-04.3): a purchase order whose received goods are all billed or sent back is no longer
// "à facturer": receive 15, return 2 (posted supplier return), bill 13 -> fully_billed in list, get and kpis.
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
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role) => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  if (res.statusCode !== 200) throw new Error(`${name} ${res.statusCode} ${res.body}`);
  return (res.json() as { data: T }).data;
}
const sql = async <T>(role: Role, q: string, p: unknown[]) => (await t.asUser(L.as(role), (x) => x<{ v: T }>(q, p)))[0]!.v;

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier Bois S1', { live: true });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 400_000);
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('purchase order billing status after a supplier return', () => {
  it('receive 15, return 2, bill 13: not "à facturer" any more; a second bill -> empty_document', async () => {
    const po = await sql<string>('achats', 'SELECT app.create_purchase_order_once($1, $2, $3::jsonb, NULL, NULL)::text AS v', [
      randomUUID(), L.p.supplier, JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, qty: 15, unit_price_centimes: 18_000, vat_rate_bp: 2000 }]),
    ]);
    await sql('achats', 'SELECT app.send_purchase_order($1) AS v', [po]);
    const pl = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM purchase_order_lines WHERE purchase_order_id = $1', [po])))[0]!.id;
    const r = await sql<string>('magasin', 'SELECT app.draft_receipt($1, $2, $3, NULL, $4::jsonb, $5)::text AS v', [
      randomUUID(), L.p.supplier, `test/bl-${randomUUID()}.jpg`, JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, qty: 15, po_line_id: pl }]), po,
    ]);
    await t.asUser(L.as('admin'), (q) => q('SELECT app.post_receipt($1)', [r]));
    const rl = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM receipt_lines WHERE receipt_id = $1', [r])))[0]!.id;
    const ret = await sql<string>('achats', 'SELECT app.supplier_return_create_once($1, $2, NULL, $3::jsonb, NULL)::text AS v', [
      randomUUID(), r, JSON.stringify([{ receipt_line_id: rl, qty_base: 2 }]),
    ]);
    await sql('achats', 'SELECT app.supplier_return_post_once($1, $2) AS v', [randomUUID(), ret]);

    const achats = tok(L, 'achats');
    type Row = { id: string; billingStatus: string };
    const status = async () => ({
      get: (await data<Row>('purchase_orders.get', achats, { purchaseOrderId: po })).billingStatus,
      list: (await data<{ rows: Row[] }>('purchase_orders.list', achats, {})).rows.find((x) => x.id === po)?.billingStatus,
    });
    expect(await status()).toEqual({ get: 'to_bill', list: 'to_bill' });

    // a scanned bill (a 'document' file), so the confirmation needs no Checker
    const fileId = randomUUID();
    await t.asAdmin((q) => q(`INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1, $2, 'document', 'application/pdf', 1, $3, $4)`,
      [fileId, L.co.companyId, randomUUID().replace(/-/g, '').padEnd(64, '0'), L.co.userIds.achats]));
    const bill = await data<{ id: string }>('bills.propose', achats, {
      clientEventId: randomUUID(), purchaseOrderId: po, fileId, kind: 'invoice',
      header: { supplierId: L.p.supplier, supplierRef: 'FA-S1', invoiceDate: '2026-01-15', dueDate: null, totalCentimes: null, vatCentimes: null, correctsId: null },
      lines: [],
    });
    const qty = await t.asAdmin((q) => q<{ q: string }>('SELECT qty::text AS q FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [bill.id]));
    expect(qty.map((x) => x.q)).toEqual(['13.000']);
    await t.asUser(L.as('admin'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [bill.id]));
    // 15 received - 2 returned = 13 billed: nothing left
    expect(await status()).toEqual({ get: 'fully_billed', list: 'fully_billed' });
    const again = await app.inject({ method: 'POST', url: '/v1/op/bills.propose', headers: bearer(achats), payload: {
      clientEventId: randomUUID(), purchaseOrderId: po, fileId: null, kind: 'invoice',
      header: { supplierId: L.p.supplier, supplierRef: null, invoiceDate: null, dueDate: null, totalCentimes: null, vatCentimes: null, correctsId: null },
      lines: [],
    } });
    expect(again.json()).toMatchObject({ code: 'empty_document' });
  });
});
