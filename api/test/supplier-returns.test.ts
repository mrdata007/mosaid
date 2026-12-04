// L3 Stock through the API (docs/specs/2026-11-25/L3-stock.md part B): supplier_returns.* (remaining, create,
// update, post without PIN, get, list, cancel, link_credit_note). Answers parse against the contract.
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
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let receipt = '';
let receiptLine = '';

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
type Res = { status: number; body: { data?: unknown; code?: string } };
async function op(name: string, token: string, payload: object = {}): Promise<Res> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Res['body'] };
}
const data = async <T>(name: string, token: string, payload: object = {}): Promise<T> => {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${r.body.code}`);
  return r.body.data as T;
};
const code = (r: Res) => [r.status, r.body.code];
const sql = <T>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T & Record<string, unknown>>(text, params));
const level = async (item: string, loc: string) =>
  (await sql<{ q: string }>('SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1 AND location_id = $2', [item, loc]))[0]!.q;

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier L3 retours API');
  B = await seedInvoicing(t, 'Autre L3 retours API');
  receipt = (await sql<{ id: string }>(
    `INSERT INTO receipts (company_id, supplier_id, receipt_date, location_id, drafted_by) VALUES ($1, $2, app.today(), $3, $4) RETURNING id::text AS id`,
    [L.co.companyId, L.p.supplier, L.cat.warehouse, L.co.userIds.owner]))[0]!.id;
  receiptLine = (await sql<{ id: string }>(
    `INSERT INTO receipt_lines (company_id, receipt_id, position, item_id, unit_id, qty, line_total_centimes, vat_centimes)
     VALUES ($1, $2, 1, $3, $4, 10, 120000, 20000) RETURNING id::text AS id`, [L.co.companyId, receipt, L.cat.wood, L.cat.piece]))[0]!.id;
  await t.asUser(L.as('admin'), (q) => q('SELECT app.post_receipt($1)', [receipt]));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 180_000);
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('supplier_returns', () => {
  it('remaining -> create -> update -> post (no PIN) -> get / list; replay; cancel restores the stock', async () => {
    const buyer = tok(L, 'achats', false); // a stale PIN: posting a return asks for none
    const left = await data<{ receiptLineId: string; remainingQtyBase: string }[]>('supplier_returns.remaining', buyer, { receiptId: receipt });
    expect(left).toEqual([expect.objectContaining({ receiptLineId: receiptLine, remainingQtyBase: '10.000' })]);
    const ev = randomUUID();
    const body = { clientEventId: ev, receiptId: receipt, lines: [{ receiptLineId: receiptLine, qtyBase: 2 }] };
    const { returnId } = await data<{ returnId: string }>('supplier_returns.create', buyer, body);
    expect(await data('supplier_returns.create', buyer, body)).toEqual({ returnId });
    expect(await data('supplier_returns.update', buyer, { returnId, lines: [{ receiptLineId: receiptLine, qtyBase: 3.25 }], note: 'cassé au déballage' })).toEqual({ ok: true });
    const pe = randomUUID();
    const posted = await data<{ number: number }>('supplier_returns.post', buyer, { clientEventId: pe, returnId });
    expect(posted.number).toBe(1);
    expect(await data('supplier_returns.post', buyer, { clientEventId: pe, returnId })).toEqual(posted);
    expect(await level(L.cat.wood, L.cat.warehouse)).toBe('6.750');
    const got = await data<{ status: string; displayNumber: string; note: string; lines: { qtyBase: string; movementId: string | null }[]; creditNoteLinked: boolean }>(
      'supplier_returns.get', buyer, { returnId });
    expect(got).toMatchObject({ status: 'posted', displayNumber: expect.stringMatching(/^RTF-\d{4}-0001$/), note: 'cassé au déballage', creditNoteLinked: false });
    expect(got.lines[0]!.qtyBase).toBe('3.250');
    const page = await data<{ rows: { id: string; receiptDisplayNumber: string }[] }>('supplier_returns.list', buyer, { receiptId: receipt });
    expect(page.rows.map((r) => r.id)).toEqual([returnId]);
    expect(page.rows[0]!.receiptDisplayNumber).toMatch(/^BRF-/);
    expect(code(await op('supplier_returns.create', buyer, { clientEventId: randomUUID(), receiptId: receipt, lines: [{ receiptLineId: receiptLine, qtyBase: 7 }] })))
      .toEqual([400, 'over_returned']);
    expect(await data('supplier_returns.cancel', buyer, { clientEventId: randomUUID(), returnId, reason: 'erreur' })).toEqual({ ok: true });
    expect(await level(L.cat.wood, L.cat.warehouse)).toBe('10.000');
  });

  it('walls and rights: magasin 403; another company 404 / null', async () => {
    const body = { clientEventId: randomUUID(), receiptId: receipt, lines: [{ receiptLineId: receiptLine, qtyBase: 1 }] };
    expect(code(await op('supplier_returns.create', tok(L, 'magasin'), body))).toEqual([403, 'forbidden_role']);
    expect(code(await op('supplier_returns.create', tok(B, 'owner'), body))).toEqual([404, 'not_found']);
    expect(await data('supplier_returns.remaining', tok(B, 'owner'), { receiptId: receipt })).toBeNull();
    expect(code(await op('supplier_returns.list', tok(L, 'magasin'), {}))).toEqual([403, 'forbidden_role']);
  });

  it('link_credit_note: purchases.manage; an invalid link -> 409 supplier_return_link_invalid', async () => {
    const bill = (await sql<{ id: string }>(
      `INSERT INTO supplier_invoices (company_id, kind, supplier_id, supplier_ref, invoice_date, total_centimes, vat_centimes, photo_path, proposed_by)
       VALUES ($1, 'credit_note', $2, 'AV-API', app.today(), 1200, 200, 'test/f.jpg', $3) RETURNING id::text AS id`,
      [L.co.companyId, L.p.supplier, L.co.userIds.owner]))[0]!.id;
    const line = (await sql<{ id: string }>(
      `INSERT INTO supplier_invoice_lines (company_id, supplier_invoice_id, position, item_id, unit_id, line_total_centimes, vat_centimes, return_qty)
       VALUES ($1, $2, 1, $3, $4, 1200, 200, 1) RETURNING id::text AS id`, [L.co.companyId, bill, L.cat.wood, L.cat.piece]))[0]!.id;
    const draftReturn = (await data<{ returnId: string }>('supplier_returns.create', tok(L, 'achats'), {
      clientEventId: randomUUID(), receiptId: receipt, lines: [{ receiptLineId: receiptLine, qtyBase: 1 }] })).returnId;
    const rl = (await sql<{ id: string }>('SELECT id::text FROM supplier_return_lines WHERE supplier_return_id = $1', [draftReturn]))[0]!.id;
    const links = { billId: bill, links: [{ lineId: line, supplierReturnLineId: rl }] };
    expect(code(await op('supplier_returns.link_credit_note', tok(L, 'achats'), links))).toEqual([409, 'supplier_return_link_invalid']);
    await data('supplier_returns.post', tok(L, 'achats'), { clientEventId: randomUUID(), returnId: draftReturn });
    expect(await data('supplier_returns.link_credit_note', tok(L, 'achats'), links)).toEqual({ ok: true });
    expect((await data<{ creditNoteLinked: boolean }>('supplier_returns.get', tok(L, 'achats'), { returnId: draftReturn })).creditNoteLinked).toBe(true);
    const picker = await data<{ lineId: string; supplierReturnLineId: string | null; candidates: { returnLineId: string }[] }[]>('supplier_returns.credit_links', tok(L, 'achats'), { billId: bill });
    expect(picker).toEqual([expect.objectContaining({ lineId: line, supplierReturnLineId: rl, returnQtyBase: '1.000' })]);
    expect(picker[0]!.candidates.map((c) => c.returnLineId)).toContain(rl);
    expect(await data('supplier_returns.credit_links', tok(B, 'owner'), { billId: bill })).toBeNull();
    expect(code(await op('supplier_returns.link_credit_note', tok(L, 'magasin'), links))).toEqual([403, 'forbidden_role']);
  });
});
