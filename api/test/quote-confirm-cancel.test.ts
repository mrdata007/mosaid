// quotes.confirm / quotes.cancel (0049, W-D4b §5): Confirmer turns a draft or sent quote into an order
// in one transaction; a failure leaves the draft untouched (no number used); a replay creates no
// second order; Annuler on draft / sent only; another company -> 404; roles without sales.manage -> 403.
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
  return { status: res.statusCode, body: res.json() as { data?: { orderId?: string; ok?: true }; code?: string } };
}

const LINES = JSON.stringify([{ description: 'Pose', qty: 1, unit_price_centimes: 15000, vat_rate_bp: 2000 }]);
const one = async (sql: string, params: unknown[]) =>
  (await t.asUser(L.as('owner'), (q) => q<{ v: string }>(sql, params)))[0]!.v;
const draft = (project: string | null = null) => one('SELECT app.create_quote($1, $2::jsonb, $3)::text AS v', [L.p.customer, LINES, project]);
const sent = async () => {
  const q = await draft();
  await one('SELECT app.send_quote($1)::text AS v', [q]);
  return q;
};
type QuoteRow = { status: string; number: number | null; year: number | null; quote_date: string | null };
const quote = async (id: string) =>
  (await t.asAdmin((q) => q<QuoteRow>('SELECT status::text, number, year, quote_date::text FROM quotes WHERE id = $1', [id])))[0]!;
const orders = async (id: string) =>
  (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM sales_orders WHERE quote_id = $1', [id])))[0]!.n;
const counter = async () =>
  (
    await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT coalesce(max(last_number), 0)::int AS n FROM document_counters WHERE company_id = $1 AND doc_type = 'quote'`, [L.co.companyId]),
    )
  )[0]!.n;

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier L');
  B = await seedInvoicing(t, 'Atelier B');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('quotes.confirm', () => {
  it('draft -> numbered, dated today and accepted with one order, in one call; a replay -> 409, still one order', async () => {
    const q = await draft();
    const before = await counter();
    const r = await op('quotes.confirm', tok(L, 'ventes'), { quoteId: q });
    expect(r.status).toBe(200);
    const today = (await t.asAdmin((x) => x<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
    expect(await quote(q)).toEqual({ status: 'accepted', number: before + 1, year: Number(today.slice(0, 4)), quote_date: today });
    const o = await t.asAdmin((x) => x<{ id: string }>('SELECT id::text FROM sales_orders WHERE quote_id = $1', [q]));
    expect(o.map((x) => x.id)).toEqual([r.body.data!.orderId]);
    expect(await op('quotes.confirm', tok(L, 'ventes'), { quoteId: q })).toEqual({ status: 409, body: { code: 'already_decided' } });
    expect(await orders(q)).toBe(1);
    expect(await counter()).toBe(before + 1);
  });

  it('sent -> accepted, number kept', async () => {
    const q = await sent();
    const n = (await quote(q)).number;
    expect((await op('quotes.confirm', tok(L, 'owner'), { quoteId: q })).status).toBe(200);
    expect(await quote(q)).toMatchObject({ status: 'accepted', number: n });
    expect(await orders(q)).toBe(1);
  });

  it('a failure in the accept step leaves the draft untouched and uses no number', async () => {
    // A draft project on the quote: accepting it needs projects.manage, which ventes lacks.
    const prj = await one(`SELECT app.create_project('Bureau', 'test/prj.jpg')::text AS v`, []);
    const q = await draft(prj);
    const before = await counter();
    expect(await op('quotes.confirm', tok(L, 'ventes'), { quoteId: q })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await quote(q)).toEqual({ status: 'draft', number: null, year: null, quote_date: null });
    expect(await counter()).toBe(before);
    expect(await orders(q)).toBe(0);
    // The owner may: same call goes through.
    expect((await op('quotes.confirm', tok(L, 'owner'), { quoteId: q })).status).toBe(200);
  });

  it('refused -> 409 already_decided; other company -> 404; no sales.manage -> 403', async () => {
    const refused = await sent();
    await one('SELECT app.refuse_quote($1)::text AS v', [refused]);
    expect(await op('quotes.confirm', tok(L, 'owner'), { quoteId: refused })).toEqual({ status: 409, body: { code: 'already_decided' } });
    const q = await draft();
    expect(await op('quotes.confirm', tok(B, 'owner'), { quoteId: q })).toEqual({ status: 404, body: { code: 'not_found' } });
    for (const role of ['finance', 'checker', 'worker', 'achats'] as const) {
      expect([role, await op('quotes.confirm', tok(L, role), { quoteId: q })]).toEqual([role, { status: 403, body: { code: 'forbidden_role' } }]);
    }
    expect(await quote(q)).toMatchObject({ status: 'draft' });
  });
});

describe('quotes.cancel', () => {
  it('draft -> cancelled without a number; sent -> cancelled keeping its number; listed with status cancelled', async () => {
    const d = await draft();
    expect(await op('quotes.cancel', tok(L, 'ventes'), { quoteId: d })).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(await quote(d)).toEqual({ status: 'cancelled', number: null, year: null, quote_date: null });
    const s = await sent();
    const n = (await quote(s)).number;
    expect((await op('quotes.cancel', tok(L, 'ventes'), { quoteId: s })).status).toBe(200);
    expect(await quote(s)).toMatchObject({ status: 'cancelled', number: n });
    const list = await op('quotes.list', tok(L, 'ventes'), { filters: ['cancelled'] });
    expect(list.status).toBe(200);
    expect((list.body.data as unknown as { rows: { id: string; status: string }[] }).rows.map((r) => r.id).sort()).toEqual([d, s].sort());
    // A cancelled quote is decided: no confirm, no second cancel, no send, no edit of its lines.
    expect(await op('quotes.confirm', tok(L, 'ventes'), { quoteId: d })).toEqual({ status: 409, body: { code: 'already_decided' } });
    expect(await op('quotes.cancel', tok(L, 'ventes'), { quoteId: d })).toEqual({ status: 409, body: { code: 'already_decided' } });
    expect(await op('quotes.send', tok(L, 'ventes'), { quoteId: d })).toEqual({ status: 409, body: { code: 'already_decided' } });
  });

  it('accepted -> 409 already_decided; other company -> 404; no sales.manage -> 403', async () => {
    const q = await sent();
    await one('SELECT app.accept_quote($1)::text AS v', [q]);
    expect(await op('quotes.cancel', tok(L, 'owner'), { quoteId: q })).toEqual({ status: 409, body: { code: 'already_decided' } });
    const d = await draft();
    expect(await op('quotes.cancel', tok(B, 'owner'), { quoteId: d })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect(await op('quotes.cancel', tok(L, 'checker'), { quoteId: d })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await quote(d)).toMatchObject({ status: 'draft' });
  });
});

describe('quotes.cancel with draftOnly', () => {
  it('archives the draft only and refuses a stale removal after send', async () => {
    const id = await draft();
    const remove = (quoteId: string) => op('quotes.cancel', tok(L, 'ventes'), { quoteId, draftOnly: true });
    expect((await remove(id)).status).toBe(200);
    expect(await quote(id)).toMatchObject({ status: 'cancelled', number: null });
    const issued = await sent();
    const before = await quote(issued);
    expect(await remove(issued)).toEqual({ status: 409, body: { code: 'already_decided' } });
    expect(await quote(issued)).toEqual(before);
  });
});

describe('review fixes (Fable 2026-11-18)', () => {
  type Got = { orderId: string | null; cancelledAt: string | null; status: string };
  it('quotes.get gives the order id of an accepted quote (the web app opens it after a 409 replay), null otherwise', async () => {
    const q = await draft();
    expect(((await op('quotes.get', tok(L, 'ventes'), { quoteId: q })).body.data as unknown as Got).orderId).toBeNull();
    const r = await op('quotes.confirm', tok(L, 'ventes'), { quoteId: q });
    expect(await op('quotes.confirm', tok(L, 'ventes'), { quoteId: q })).toMatchObject({ status: 409 });
    const g = (await op('quotes.get', tok(L, 'ventes'), { quoteId: q })).body.data as unknown as Got;
    expect(g).toMatchObject({ status: 'accepted', orderId: r.body.data!.orderId, cancelledAt: null });
  });

  it('cancel records who and when, and the quote chatter shows the status change', async () => {
    const q = await sent();
    expect((await op('quotes.cancel', tok(L, 'ventes'), { quoteId: q })).status).toBe(200);
    const row = await t.asAdmin((x) => x<{ by: string; at: string | null }>('SELECT cancelled_by::text AS by, cancelled_at::text AS at FROM quotes WHERE id = $1', [q]));
    expect(row[0]!.by).toBe(L.co.userIds.ventes);
    expect(row[0]!.at).not.toBeNull();
    expect(((await op('quotes.get', tok(L, 'ventes'), { quoteId: q })).body.data as unknown as Got).cancelledAt).not.toBeNull();
    const th = (await op('chatter.thread', tok(L, 'ventes'), { recordType: 'quote', recordId: q })).body.data as unknown as {
      items: { kind: string; labelKey: string | null; oldValue: string | null; newValue: string | null }[];
    };
    expect(th.items).toContainEqual(expect.objectContaining({ kind: 'tracking', labelKey: 'status', oldValue: 'sent', newValue: 'cancelled' }));
  });

  it('quotes.aggregate and quotes.margin_analysis leave cancelled quotes out unless the cancelled filter is chosen', async () => {
    const count = async (filters: string[]) =>
      ((await op('quotes.aggregate', tok(L, 'owner'), { rows: 'status', filters })).body.data as unknown as { cells: { rowKey: string; count: number }[] }).cells;
    const all = await count([]);
    expect(all.map((c) => c.rowKey)).not.toContain('cancelled');
    const n = await t.asAdmin((x) => x<{ n: number }>(`SELECT count(*)::int AS n FROM quotes WHERE company_id = $1 AND status = 'cancelled'`, [L.co.companyId]));
    expect(n[0]!.n).toBeGreaterThan(0);
    expect((await count(['cancelled'])).find((c) => c.rowKey === 'cancelled')?.count).toBe(n[0]!.n);
    const m = await op('quotes.margin_analysis', tok(L, 'owner'), { rows: 'status' });
    expect(m.status).toBe(200);
    expect((m.body.data as unknown as { cells: { rowKey: string }[] }).cells.map((c) => c.rowKey)).not.toContain('cancelled');
  });
});
