// 0740-0742 through the API: the first count of an imported company (stock_counts.area_options, start with an area,
// stock_counts.lines paged, get withLines false + summary, unit costs with costs.view only, post with PIN opening the
// stock, stock.first_count_progress) and official invoicing switching on by itself (me.company.invoicingAutoNotice,
// company.ack_invoicing_notice). Answers parse against the contract (the executor checks every output). Test data only.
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
const items: Record<string, string> = {};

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
type Line = { id: string; itemCode: string; firstCount?: boolean; unitCostCentimes?: number | null; costFlagged?: boolean; countedQtyBase: string | null };

async function importedItem(code: string, name: string, category: string, cost: number | null): Promise<string> {
  const id = (await sql<{ id: string }>(
    `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, $2, $3, 'test/odoo.jpg', $4) RETURNING id::text AS id`,
    [L.co.companyId, code, name, L.cat.piece]))[0]!.id;
  await sql(
    `INSERT INTO import_refs (company_id, source, entity, external_ref, target_id, data, imported_by) VALUES ($1, 'odoo', 'product', $2, $3, $4::jsonb, $5)`,
    [L.co.companyId, `odoo:${code}`, id, JSON.stringify({ cost_centimes: cost, category }), L.co.userIds.owner]);
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier import API', { live: false });
  await sql(`UPDATE companies SET cost_basis = 'ht' WHERE id = $1`, [L.co.companyId]);
  await sql('UPDATE invoice_mention_rules SET verified = true WHERE required');
  items.a = await importedItem('ETA-001', 'Étagère haute', 'Mobilier', 4500);
  items.b = await importedItem('ETA-002', 'Étagère basse', 'Mobilier', 3000);
  items.c = await importedItem('VIS-001', 'Vis 4x40', 'Quincaillerie', 5);
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 180_000);
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('first count through the API', () => {
  it('area options, start one area, page its lines, count without costs, cost by the owner, post with PIN', async () => {
    const keeper = tok(L, 'production');
    const opts = await data<{ matching: number | null; categories: { value: string; count: number }[] }>('stock_counts.area_options', keeper, { area: { category: 'Mobilier' } });
    expect(opts.matching).toBe(2);
    expect(opts.categories).toEqual(expect.arrayContaining([{ value: 'Mobilier', count: 2 }, { value: 'Quincaillerie', count: 1 }]));
    // An empty area is refused by the contract; area and items together too.
    expect(code(await op('stock_counts.area_options', keeper, { area: {} }))).toEqual([400, 'invalid_input']);
    expect(code(await op('stock_counts.start', keeper, { clientEventId: randomUUID(), locationId: L.cat.warehouse, itemIds: [items.a], area: { category: 'Mobilier' } }))).toEqual([400, 'invalid_input']);

    const body = { clientEventId: randomUUID(), locationId: L.cat.warehouse, area: { category: 'Mobilier' } };
    const { countId } = await data<{ countId: string }>('stock_counts.start', keeper, body);
    expect(await data('stock_counts.start', keeper, body)).toEqual({ countId });
    const head = await data<{ area: object; summary: { total: number; firstCount: number }; lines: Line[] }>('stock_counts.get', keeper, { countId, withLines: false });
    expect(head).toMatchObject({ area: { category: 'Mobilier', codePrefix: null, search: null }, summary: { total: 2, firstCount: 2 }, lines: [] });
    // Paged: one line per page, in the sheet's order (name), search by name.
    const p1 = await data<{ total: number; rows: Line[] }>('stock_counts.lines', keeper, { countId, limit: 1 });
    const p2 = await data<{ total: number; rows: Line[] }>('stock_counts.lines', keeper, { countId, offset: 1, limit: 1 });
    expect([p1.total, p1.rows[0]!.itemCode, p2.rows[0]!.itemCode]).toEqual([2, 'ETA-002', 'ETA-001']);
    expect((await data<{ rows: Line[] }>('stock_counts.lines', keeper, { countId, search: 'haute' })).rows.map((r) => r.itemCode)).toEqual(['ETA-001']);
    expect(code(await op('stock_counts.lines', keeper, { countId, limit: 81 }))).toEqual([400, 'invalid_input']);
    // The keeper sees no cost and his count flags the line; typing a cost: forbidden_role.
    const low = p1.rows[0]!;
    expect([low.firstCount, low.unitCostCentimes]).toEqual([true, null]);
    expect(await data('stock_counts.save_lines', keeper, { countId, lines: [{ lineId: low.id, countedQtyBase: 3 }] })).toEqual({ ok: true });
    expect(code(await op('stock_counts.save_lines', keeper, { countId, lines: [{ lineId: low.id, unitCostCentimes: 1 }] }))).toEqual([403, 'forbidden_role']);
    const flagged = await data<{ total: number; rows: Line[] }>('stock_counts.lines', tok(L, 'owner'), { countId, filter: 'flagged' });
    expect(flagged.rows.map((r) => [r.itemCode, r.unitCostCentimes, r.costFlagged])).toEqual([['ETA-002', 3000, true]]);
    // The owner checks the cost (typed), counts the other one; validation needs a fresh PIN.
    expect(await data('stock_counts.save_lines', tok(L, 'owner'), { countId, lines: [{ lineId: low.id, unitCostCentimes: 3200 }, { lineId: p2.rows[0]!.id, countedQtyBase: 1 }] })).toEqual({ ok: true });
    const post = { clientEventId: randomUUID(), countId };
    // PIN reduction 2026-12-04: the PIN only when the differences at cost pass 5 000 DH; these two openings stay under it,
    // so a 61-minute-old PIN posts; the same event with a fresh PIN answers the same count.
    expect(await data<{ posted: { movements: number } }>('stock_counts.post', tok(L, 'owner', false), post)).toMatchObject({ posted: { countId, movements: 2 } });
    expect(await data<{ posted: { movements: number } }>('stock_counts.post', tok(L, 'owner'), post)).toMatchObject({ posted: { countId, movements: 2 } });
    const moves = await sql<{ code: string; type: string; value: string }>(
      `SELECT i.code, m.movement_type::text AS type, m.value_centimes::text AS value FROM stock_movements m JOIN items i ON i.id = m.item_id
        WHERE m.company_id = $1 AND i.code LIKE 'ETA-%' ORDER BY i.code`, [L.co.companyId]);
    expect(moves).toEqual([{ code: 'ETA-001', type: 'opening', value: '4500' }, { code: 'ETA-002', type: 'opening', value: '9600' }]);
    // Progress: 2 counted out of every active stock item; value for stock_value.view only.
    const prog = await data<{ countedItems: number; totalItems: number; valueCentimes: number | null }>('stock.first_count_progress', tok(L, 'owner'));
    expect(prog.countedItems).toBe(2);
    expect(prog.totalItems).toBeGreaterThanOrEqual(3);
    expect(prog.valueCentimes).not.toBeNull();
    expect((await data<{ valueCentimes: number | null }>('stock.first_count_progress', keeper)).valueCentimes).toBeNull();
    expect(code(await op('stock.first_count_progress', tok(L, 'rep')))).toEqual([403, 'forbidden_role']);
  });
});

describe('official invoicing switches on by itself through the API', () => {
  it('owner saves, Checker approves -> me.company invoicingLive + notice for the owner only; ack closes it', async () => {
    const owner = tok(L, 'owner');
    expect(await data<{ invoicingLive: boolean; invoicingAutoNotice: boolean }>('me.company', owner)).toMatchObject({ invoicingLive: false, invoicingAutoNotice: false });
    const legal = await data<Record<string, unknown>>('company.legal_get', owner);
    expect(legal).toBeTruthy();
    await t.asUser(L.as('owner'), (q) => q(`SELECT app.set_company_legal_details('{"phone": "0522112233"}'::jsonb)`));
    const check = (await sql<{ id: string }>(`SELECT id::text FROM text_checks WHERE company_id = $1 AND subject_type = 'company_legal' AND status = 'waiting'`, [L.co.companyId]))[0]!.id;
    await t.asUser(L.as('checker'), (q) => q('SELECT app.decide_text_check($1, true)', [check]));
    expect(await data('me.company', owner)).toMatchObject({ invoicingLive: true, invoicingAutoNotice: true });
    expect(await data('me.company', tok(L, 'admin'))).toMatchObject({ invoicingLive: true, invoicingAutoNotice: false });
    expect(code(await op('company.ack_invoicing_notice', tok(L, 'admin')))).toEqual([403, 'forbidden_role']);
    expect(await data('company.ack_invoicing_notice', owner)).toEqual({ ok: true });
    expect(await data('company.ack_invoicing_notice', owner)).toEqual({ ok: true });
    expect(await data('me.company', owner)).toMatchObject({ invoicingLive: true, invoicingAutoNotice: false });
  });
});
