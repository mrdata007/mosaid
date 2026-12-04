// Achats reads through the API: a purchase order's totals equal its stored lines; suppliers list;
// another company's ids -> null; roles without purchases.view -> 403.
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
let po = '';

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
async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: never; code?: string } };
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier L');
  B = await seedInvoicing(t, 'Atelier B');
  po = (
    await t.asUser(L.as('owner'), (q) =>
      q<{ v: string }>(`SELECT app.create_purchase_order($1, $2::jsonb)::text AS v`, [
        L.p.supplier,
        JSON.stringify([
          { item_id: L.cat.wood, unit_id: L.cat.piece, qty: 10, line_total_centimes: 12000, vat_centimes: 2000 },
          { item_id: L.cat.screw, unit_id: L.cat.piece, qty: 5, line_total_centimes: 600, vat_centimes: 100 },
        ]),
      ]),
    )
  )[0]!.v;
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('Achats reads', () => {
  it('purchase_orders.list / get: totals = sum of the stored lines; groupKey on status', async () => {
    const r = (await op('purchase_orders.list', tok(L, 'achats'), { groupBy: 'status', groupKey: { value: 'draft' } })).body.data as unknown as {
      rows: { id: string; totalCentimes: number; vatCentimes: number }[];
      totals: { count: number; htCentimes: number; ttcCentimes: number };
    };
    expect(r.rows).toEqual([expect.objectContaining({ id: po, totalCentimes: 12600, vatCentimes: 2100 })]);
    expect(r.totals).toEqual({ count: 1, htCentimes: 10500, ttcCentimes: 12600 });
    const g = (await op('purchase_orders.get', tok(L, 'achats'), { purchaseOrderId: po })).body.data as unknown as { lines: { qty: string }[]; supplierName: string };
    expect(g.lines.map((l) => l.qty)).toEqual(['10.000', '5.000']);
    expect(g.supplierName).toBe('Fournisseur 1');
  });

  it('suppliers.list and receipts.list answer; another company -> null / empty; ventes / worker -> 403', async () => {
    const s = (await op('suppliers.list', tok(L, 'achats'), { search: { field: 'name', text: 'fourn' } })).body.data as unknown as { total: number };
    expect(s.total).toBe(1);
    const rc = (await op('receipts.list', tok(L, 'achats'), {})).body.data as unknown as { total: number };
    const sql = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM receipts WHERE company_id = $1', [L.co.companyId]));
    expect(rc.total).toBe(sql[0]!.n);
    expect((await op('purchase_orders.get', tok(B, 'owner'), { purchaseOrderId: po })).body.data).toBeNull();
    expect(((await op('purchase_orders.list', tok(B, 'owner'), {})).body.data as unknown as { total: number }).total).toBe(0);
    expect(await op('purchase_orders.list', tok(L, 'ventes'), {})).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('receipts.get', tok(L, 'worker'), { receiptId: po })).toMatchObject({ status: 403 });
  });

  it('vat.rates: achats and non-shop members read their own company rates; shop session -> 403 forbidden_role (T04-001)', async () => {
    await t.asAdmin((q) =>
      q(`INSERT INTO vat_rates (company_id, rate_bp, label, active) VALUES ($1, 1400, 'TVA 14 %', true) ON CONFLICT DO NOTHING`, [L.co.companyId]),
    );
    await t.asAdmin((q) =>
      q(`INSERT INTO vat_rates (company_id, rate_bp, label, active) VALUES ($1, 1234, 'TVA 12,34 %', true) ON CONFLICT DO NOTHING`, [B.co.companyId]),
    );

    const achatsRes = await op('vat.rates', tok(L, 'achats'));
    expect(achatsRes.status).toBe(200);
    const rates = achatsRes.body.data as unknown as { rateBp: number; label: string | null; active: boolean }[];
    expect(rates.map((r) => r.rateBp)).toContain(1400);
    expect(rates.map((r) => r.rateBp)).not.toContain(1234);

    const workerRes = await op('vat.rates', tok(L, 'worker'));
    expect(workerRes.status).toBe(200);
    expect(workerRes.body.data).toEqual(achatsRes.body.data);

    const shopTok = `${L.co.companyId}.shop`;
    contexts.set(shopTok, { userId: L.co.userIds.worker, companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: true });
    expect(await op('vat.rates', shopTok)).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  });
});

