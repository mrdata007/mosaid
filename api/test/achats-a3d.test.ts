// Brief A3d (0099) through the API:
//   - purchase_orders.create / update: priced lines (unitPriceCentimes + vatRateBp), amounts from the database;
//     supplierRef; purchase_orders.set_supplier_ref; typed lines still accepted
//   - displayNumber BCF- / BRF- on list, get, calendar, receipts; number search with the printed form
//   - activityState on purchase_orders.list (one call per page); filters waiting / late = the KPI counts
//   - receipts.list purchaseOrderId
//   - bills.propose with purchaseOrderId (received - billed), replay-safe
//   - PDFs purchase_order / rfq
//   - permissions and company wall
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
import { dbToday } from '../../db/test/fixtures/db-day.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let dir: string;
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
type Body = { data?: unknown; code?: string };
async function op(name: string, token: string, payload: object = {}): Promise<{ status: number; body: Body }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Body };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

const WIN = new Map([[0x97, '—'], [0x96, '–'], [0x92, '’'], [0x80, '€']]);
function pdfText(buf: Buffer): string {
  const s = buf.toString('latin1');
  const pieces: string[] = [];
  for (const m of s.matchAll(/\[((?:<[0-9a-fA-F]*>\s*-?[\d.]*\s*)+)\]\s*TJ/g)) {
    let piece = '';
    for (const h of m[1]!.matchAll(/<([0-9a-fA-F]*)>/g)) for (const b of Buffer.from(h[1]!, 'hex')) piece += WIN.get(b) ?? String.fromCharCode(b);
    pieces.push(piece);
  }
  return pieces.join('\n');
}
async function pdfOf(token: string, kind: string, id: string): Promise<{ status: number; fileId?: string; text?: string }> {
  const r = await app.inject({ method: 'POST', url: `/v1/documents/${kind}/${id}/pdf`, headers: bearer(token) });
  if (r.statusCode !== 200) return { status: r.statusCode };
  const { fileId } = r.json() as { fileId: string };
  const f = await app.inject({ method: 'GET', url: `/v1/files/${fileId}`, headers: bearer(token) });
  return { status: 200, fileId, text: pdfText(f.rawPayload) };
}

const priced = (c: InvoicingCo, qty: number, price: number, rate = 2000, item: 'wood' | 'screw' = 'wood', unit: 'piece' | 'box' = 'piece') => ({
  itemId: c.cat[item],
  unitId: c.cat[unit],
  qty,
  unitPriceCentimes: price,
  vatRateBp: rate,
});
async function newPo(c: InvoicingCo, lines: object[], extra: object = {}, send = false): Promise<string> {
  const k = tok(c, 'achats');
  const { id } = await data<{ id: string }>('purchase_orders.create', k, { clientEventId: randomUUID(), supplierId: c.p.supplier, lines, ...extra });
  if (send) await data('purchase_orders.send', k, { clientEventId: randomUUID(), purchaseOrderId: id });
  return id;
}
type GetLine = {
  poLineId: string;
  priceSource: string;
  unitPriceCentimes: number | null;
  vatRateBp: number | null;
  htCentimes: number;
  lineTotalCentimes: number;
  vatCentimes: number;
};
type Po = {
  displayNumber: string | null;
  supplierRef: string | null;
  pricesIncludeVat: boolean;
  createdAt: string;
  htCentimes: number;
  vatCentimes: number;
  totalCentimes: number;
  receipts: { id: string; displayNumber: string | null }[];
  lines: GetLine[];
};
const getPo = (c: InvoicingCo, id: string) => data<Po>('purchase_orders.get', tok(c, 'achats'), { purchaseOrderId: id });
type Row = { id: string; displayNumber: string | null; supplierRef: string | null; activityState: string };
type Page = { rows: Row[]; total: number };

/** Draft + post a receipt of `qty` pieces on order line `poLine` (API: receipts.draft, receipts.post). */
async function receive(c: InvoicingCo, po: string, poLine: string, qty: number): Promise<string> {
  const { id } = await data<{ id: string }>('receipts.draft', tok(c, 'magasin'), {
    clientEventId: randomUUID(),
    supplierId: c.p.supplier,
    purchaseOrderId: po,
    lines: [{ itemId: c.cat.wood, unitId: c.cat.piece, qty, poLineId: poLine }],
  });
  await data('receipts.post', tok(c, 'admin'), { clientEventId: randomUUID(), receiptId: id });
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Achats A3d');
  B = await seedInvoicing(t, 'Achats A3d-B');
  await t.asAdmin(async (q) => {
    for (const c of [L, B]) {
      await q('UPDATE companies SET prices_include_vat = false WHERE id = $1', [c.co.companyId]);
      await q(`INSERT INTO vat_rates (company_id, rate_bp, label) VALUES ($1, 1000, 'dix') ON CONFLICT DO NOTHING`, [c.co.companyId]);
    }
  });
  pool = poolFor(t, 4);
  dir = mkdtempSync(join(tmpdir(), 'erp-a3d-'));
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir }), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('priced order lines, supplier reference, printed numbers', () => {
  it('create: amounts made by the database to the centime; get shows price, rate, HT, the setting; send -> BCF number', async () => {
    const id = await newPo(L, [priced(L, 3, 1250), priced(L, 2, 333, 1000, 'screw', 'box'), priced(L, 2.5, 333)], { supplierRef: ' CF-1 ' });
    const d = await getPo(L, id);
    expect(d.displayNumber).toBeNull();
    expect(d.supplierRef).toBe('CF-1');
    expect(d.pricesIncludeVat).toBe(false);
    expect(d.lines.map((l) => [l.priceSource, l.unitPriceCentimes, l.vatRateBp, l.htCentimes, l.vatCentimes, l.lineTotalCentimes])).toEqual([
      ['unit_price', 1250, 2000, 3750, 750, 4500],
      ['unit_price', 333, 1000, 666, 67, 733],
      ['unit_price', 333, 2000, 833, 167, 1000],
    ]);
    expect([d.htCentimes, d.vatCentimes, d.totalCentimes]).toEqual([5249, 984, 6233]);
    const { number } = await data<{ number: number }>('purchase_orders.send', tok(L, 'achats'), { clientEventId: randomUUID(), purchaseOrderId: id });
    const sent = await getPo(L, id);
    expect(sent.displayNumber).toMatch(new RegExp(`^BCF-\\d{4}-${String(number).padStart(4, '0')}$`));
    expect(sent.displayNumber!.slice(4, 8)).toMatch(/^20\d\d$/);
    // Number search with the printed form, and the list row.
    const page = await data<Page>('purchase_orders.list', tok(L, 'achats'), { search: { field: 'number', text: sent.displayNumber } });
    expect(page.rows.map((r) => [r.id, r.displayNumber, r.supplierRef, r.activityState])).toEqual([[id, sent.displayNumber, 'CF-1', 'none']]);
    const bc = await data<Page>('purchase_orders.list', tok(L, 'achats'), { search: { field: 'number', text: sent.displayNumber!.slice(1) } });
    expect(bc.total).toBe(0); // 'CF-…' is not this kind's prefix
  });

  it('a client cannot send amounts with a price (strict union); a bad rate / inactive rate -> 400 invalid_rate; typed lines still work', async () => {
    const r1 = await op('purchase_orders.create', tok(L, 'achats'), {
      clientEventId: randomUUID(),
      supplierId: L.p.supplier,
      lines: [{ ...priced(L, 1, 100), lineTotalCentimes: 1 }],
    });
    expect([r1.status, r1.body.code]).toEqual([400, 'invalid_input']);
    const r2 = await op('purchase_orders.create', tok(L, 'achats'), { clientEventId: randomUUID(), supplierId: L.p.supplier, lines: [priced(L, 1, 100, 1900)] });
    expect([r2.status, r2.body.code]).toEqual([400, 'invalid_rate']);
    const typed = await newPo(L, [{ itemId: L.cat.wood, unitId: L.cat.piece, qty: 3, lineTotalCentimes: 1000, vatCentimes: 167 }]);
    expect((await getPo(L, typed)).lines.map((l) => [l.priceSource, l.unitPriceCentimes, l.vatRateBp, l.htCentimes])).toEqual([['typed_total', null, null, 833]]);
  });

  it('update replaces the reference; set_supplier_ref on a sent order; closed -> 409; magasin / ventes -> 403; other company -> 404', async () => {
    const id = await newPo(L, [priced(L, 1, 100)], { supplierRef: 'A' });
    await data('purchase_orders.update', tok(L, 'achats'), { clientEventId: randomUUID(), purchaseOrderId: id, lines: [priced(L, 2, 100)], supplierRef: 'B' });
    expect((await getPo(L, id)).supplierRef).toBe('B');
    await data('purchase_orders.send', tok(L, 'achats'), { clientEventId: randomUUID(), purchaseOrderId: id });
    await data('purchase_orders.set_supplier_ref', tok(L, 'achats'), { purchaseOrderId: id, supplierRef: 'CONF-9' });
    expect((await getPo(L, id)).supplierRef).toBe('CONF-9');
    for (const role of ['magasin', 'ventes', 'checker'] as const) {
      expect([role, (await op('purchase_orders.set_supplier_ref', tok(L, role), { purchaseOrderId: id, supplierRef: 'X' })).status]).toEqual([role, 403]);
    }
    expect((await op('purchase_orders.set_supplier_ref', tok(B, 'achats'), { purchaseOrderId: id, supplierRef: 'X' })).status).toBe(404);
    expect((await op('purchase_orders.set_supplier_ref', tok(L, 'achats'), { purchaseOrderId: id, supplierRef: '  ' })).status).toBe(400);
    await data('purchase_orders.close', tok(L, 'achats'), { purchaseOrderId: id });
    const r = await op('purchase_orders.set_supplier_ref', tok(L, 'achats'), { purchaseOrderId: id, supplierRef: 'Y' });
    expect([r.status, r.body.code]).toEqual([409, 'invalid_transition']);
  });
});

describe('list: activityState, waiting / late = the KPI counts; calendar and receipts numbers', () => {
  it('waiting / late filter exactly the orders the tiles count (mine too); activityState from planned activities', async () => {
    const late = await newPo(L, [priced(L, 1, 100)], { expectedDate: '2020-01-01' }, true);
    const today = await newPo(L, [priced(L, 1, 100)], { expectedDate: '2099-01-01' }, true);
    const none = await newPo(L, [priced(L, 1, 100)], {}, true);
    await newPo(L, [priced(L, 1, 100)], { expectedDate: '2020-01-01' }); // draft: neither
    const k = tok(L, 'achats');
    const kpis = await data<{ waiting: number; late: number; mine: { waiting: number; late: number } }>('purchase_orders.kpis', k);
    const w = await data<Page>('purchase_orders.list', k, { filters: ['waiting'] });
    const l = await data<Page>('purchase_orders.list', k, { filters: ['late'] });
    expect([w.total, l.total]).toEqual([kpis.waiting, kpis.late]);
    expect(w.rows.map((r) => r.id)).toEqual(expect.arrayContaining([today, none]));
    expect(l.rows.map((r) => r.id)).toContain(late);
    expect(l.rows.map((r) => r.id)).not.toContain(today);
    const mw = await data<Page>('purchase_orders.list', k, { filters: ['waiting', 'mine'] });
    const ml = await data<Page>('purchase_orders.list', k, { filters: ['late', 'mine'] });
    expect([mw.total, ml.total]).toEqual([kpis.mine.waiting, kpis.mine.late]);
    // Aggregate and calendar take the same filters.
    const agg = await data<{ totals: { count: number } }>('purchase_orders.aggregate', k, { rows: 'status', filters: ['late'] });
    expect(agg.totals.count).toBe(kpis.late);

    const todo = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM activity_types WHERE company_id = $1 AND key = 'todo'`, [L.co.companyId])))[0]!.id;
    await t.asUser(L.as('owner'), (q) =>
      q(`SELECT app.plan_activity('purchase_order', $1, $2, 's', '', app.today() - 1, $3, $4)`, [late, todo, L.co.userIds.achats, randomUUID()]),
    );
    const again = await data<Page>('purchase_orders.list', k, { filters: ['late'] });
    expect(again.rows.find((r) => r.id === late)!.activityState).toBe('overdue');
  });

  it('receipts: BRF number on list / get / the order; receipts.list purchaseOrderId = the order receipts; calendar displayNumber', async () => {
    const po = await newPo(L, [priced(L, 5, 1000)], {}, true);
    const other = await newPo(L, [priced(L, 5, 1000)], {}, true);
    const [line] = (await getPo(L, po)).lines;
    const [oline] = (await getPo(L, other)).lines;
    const r1 = await receive(L, po, line!.poLineId, 2);
    const r2 = await receive(L, po, line!.poLineId, 1);
    await receive(L, other, oline!.poLineId, 1);
    // A draft receipt with no header link, only a line on the order (header link cleared by hand).
    const { id: r3 } = await data<{ id: string }>('receipts.draft', tok(L, 'magasin'), {
      clientEventId: randomUUID(),
      supplierId: L.p.supplier,
      purchaseOrderId: po,
      lines: [{ itemId: L.cat.wood, unitId: L.cat.piece, qty: 1, poLineId: line!.poLineId }],
    });
    await t.asAdmin((q) => q('UPDATE receipts SET purchase_order_id = NULL WHERE id = $1', [r3]));
    type RP = { rows: { id: string; displayNumber: string | null }[]; total: number };
    const page = await data<RP>('receipts.list', tok(L, 'achats'), { purchaseOrderId: po });
    expect(page.rows.map((r) => r.id).sort()).toEqual([r1, r2, r3].sort());
    expect(page.rows.find((r) => r.id === r3)!.displayNumber).toBeNull();
    const posted = page.rows.find((r) => r.id === r1)!.displayNumber!;
    expect(posted).toMatch(/^BRF-\d{4}-\d{4}$/);
    expect((await data<{ displayNumber: string }>('receipts.get', tok(L, 'achats'), { receiptId: r1 })).displayNumber).toBe(posted);
    expect((await getPo(L, po)).receipts.find((r) => r.id === r1)!.displayNumber).toBe(posted);
    const s = await data<RP>('receipts.list', tok(L, 'achats'), { search: { field: 'number', text: posted } });
    expect(s.rows.map((r) => r.id)).toEqual([r1]);
    expect((await data<RP>('receipts.list', tok(B, 'achats'), { purchaseOrderId: po })).total).toBe(0);
    const d = await dbToday(t);
    const cal = await data<{ rows: { id: string; displayNumber: string | null }[] }>('purchase_orders.calendar', tok(L, 'achats'), { dateFrom: d, dateTo: d });
    expect(cal.rows.find((r) => r.id === po)!.displayNumber).toBe((await getPo(L, po)).displayNumber);
  });
});

describe('bills.propose with purchaseOrderId', () => {
  type Bill = { status: string; totalCentimes: number | null; vatCentimes: number | null; lines: { description: string | null; qty: string; lineTotalCentimes: number; vatCentimes: number }[] };
  it('lines from what was received and not billed, shares to the centime; replay -> same bill; second click -> empty_document', async () => {
    const po = await newPo(L, [priced(L, 10, 1250)], {}, true);
    const [line] = (await getPo(L, po)).lines;
    await receive(L, po, line!.poLineId, 4);
    await receive(L, po, line!.poLineId, 6);
    const ev = randomUUID();
    const body = { clientEventId: ev, purchaseOrderId: po, header: { supplierId: L.p.supplier, supplierRef: 'FA-77', invoiceDate: '2026-01-15' } };
    const { id } = await data<{ id: string }>('bills.propose', tok(L, 'achats'), body);
    expect((await data<{ id: string }>('bills.propose', tok(L, 'achats'), body)).id).toBe(id);
    const b = await data<Bill>('bills.get', tok(L, 'achats'), { billId: id });
    expect(b.lines.map((l) => [l.description, l.qty, l.lineTotalCentimes, l.vatCentimes])).toEqual([
      ['Planche bois', '4.000', 6000, 1000],
      ['Planche bois', '6.000', 9000, 1500],
    ]);
    expect([b.totalCentimes, b.vatCentimes]).toEqual([15000, 2500]);
    const again = await op('bills.propose', tok(L, 'achats'), { ...body, clientEventId: randomUUID() });
    expect([again.status, again.body.code]).toEqual([400, 'empty_document']);
    const changed = await op('bills.propose', tok(L, 'achats'), { ...body, header: { ...body.header, supplierRef: 'FA-78' } });
    expect([changed.status, changed.body.code]).toEqual([400, 'invalid_event']);
  });

  it('refusals: lines with an order / credit note -> 400 invalid_input; draft -> 409; other supplier -> 400; magasin -> 403; other company -> 404', async () => {
    const draft = await newPo(L, [priced(L, 1, 100)]);
    const sent = await newPo(L, [priced(L, 1, 100)], {}, true);
    const base = (po: string, extra: object = {}) => ({ clientEventId: randomUUID(), purchaseOrderId: po, header: { supplierId: L.p.supplier }, ...extra });
    const st = async (token: string, body: object) => {
      const r = await op('bills.propose', token, body);
      return [r.status, r.body.code];
    };
    expect(await st(tok(L, 'achats'), base(sent, { lines: [{ description: 'x' }] }))).toEqual([400, 'invalid_input']);
    expect(await st(tok(L, 'achats'), base(sent, { kind: 'credit_note' }))).toEqual([400, 'invalid_input']);
    expect(await st(tok(L, 'achats'), base(draft))).toEqual([409, 'invalid_transition']);
    expect(await st(tok(L, 'achats'), base(sent))).toEqual([400, 'empty_document']);
    expect(await st(tok(L, 'achats'), { ...base(sent), header: { supplierId: B.p.supplier } })).toEqual([400, 'invalid_event']);
    expect((await st(tok(L, 'magasin'), base(sent)))[0]).toBe(403);
    expect(await st(tok(B, 'achats'), { ...base(sent), header: { supplierId: B.p.supplier } })).toEqual([404, 'not_found']);
  });
});

describe('PDFs purchase_order / rfq', () => {
  it('draft: rfq without prices nor draft mark; purchase_order with the draft mark; sent: BCF number, prices, DH totals; same content -> same file', async () => {
    const id = await newPo(L, [priced(L, 3, 1250)], { supplierRef: 'CF-PDF', expectedDate: '2099-03-01' });
    const k = tok(L, 'achats');
    const rfq = await pdfOf(k, 'rfq', id);
    expect(rfq.status).toBe(200);
    expect(rfq.text).toContain('Demande de prix');
    expect(rfq.text).toContain('Planche bois');
    expect(rfq.text).toContain('Fournisseur 1 SARL');
    expect(rfq.text).toContain('01/03/2099');
    expect(rfq.text).toContain('CF-PDF');
    expect(rfq.text).not.toContain('BROUILLON');
    expect(rfq.text).not.toContain('Total TTC');
    expect(rfq.text).not.toContain('Prix unitaire');
    const draft = await pdfOf(k, 'purchase_order', id);
    expect(draft.text).toContain('BROUILLON — sans valeur');
    expect(draft.text).not.toMatch(/BCF-/);
    await data('purchase_orders.send', k, { clientEventId: randomUUID(), purchaseOrderId: id });
    const num = (await getPo(L, id)).displayNumber!;
    const sent = await pdfOf(k, 'purchase_order', id);
    expect(sent.text).toContain(`Bon de commande ${num}`);
    expect(sent.text).not.toContain('BROUILLON');
    expect(sent.text).toContain('12,50'); // unit price HT
    expect(sent.text).toContain('Prix unitaire HT');
    expect(sent.text).toContain('37,50 DH'); // HT
    expect(sent.text).toContain('7,50 DH'); // VAT
    expect(sent.text).toContain('45,00 DH'); // TTC
    expect((await pdfOf(k, 'purchase_order', id)).fileId).toBe(sent.fileId);
    const rfq2 = await pdfOf(k, 'rfq', id);
    expect(rfq2.text).toContain(`Demande de prix ${num}`);
    expect(rfq2.fileId).not.toBe(sent.fileId);
    await data('purchase_orders.cancel', k, { clientEventId: randomUUID(), purchaseOrderId: id });
    const cancelled = await pdfOf(k, 'purchase_order', id);
    expect(cancelled.text).toContain('ANNULÉ');
    expect(cancelled.fileId).not.toBe(sent.fileId);
  });

  it('a typed line prints a dash for price and rate; roles without purchases.view -> 403; other company -> 404', async () => {
    const id = await newPo(L, [{ itemId: L.cat.wood, unitId: L.cat.piece, qty: 3, lineTotalCentimes: 1000, vatCentimes: 167 }], {}, true);
    const p = await pdfOf(tok(L, 'achats'), 'purchase_order', id);
    expect(p.text).toContain('—');
    expect(p.text).toContain('8,33 DH');
    for (const role of ['ventes', 'magasin', 'checker'] as const) expect([role, (await pdfOf(tok(L, role), 'purchase_order', id)).status]).toEqual([role, 403]);
    expect((await pdfOf(tok(B, 'achats'), 'rfq', id)).status).toBe(404);
  });
});
